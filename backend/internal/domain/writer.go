package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/google/uuid"
	"google.golang.org/api/sheets/v4"
)

const (
	MaxBatchGroups       = 100
	MaxBatchSourceRows   = 500
	MaxBatchRequestBytes = 1024 * 1024
	writerLockTTL        = 60 * time.Second
)

var AuditHeaders = []string{
	"operationId",
	"groupId",
	"actorId",
	"pic",
	"createdAt",
	"sourceVersion",
	"sourceIdsJson",
	"payloadHash",
	"inputCellsJson",
	"state",
}

type AuditEntry struct {
	RowIndex      int
	OperationID   string
	GroupID       string
	ActorID       string
	Pic           string
	CreatedAt     string
	SourceVersion string
	SourceIDs     []string
	PayloadHash   string
	InputCells    []string
	State         string
}

type CommitManyResult struct {
	Feedbacks []*model.FeedbackView
	Replayed  bool
}

type InspectManyRequest struct {
	OperationID   string
	ExpectedCount int
	ActorID       string
	Pic           string
}

type InspectManyResult struct {
	State          string // NOT_COMMITTED | COMMITTED | UNCONFIRMED
	ArticleCount   int
	CommittedCount int
	Feedbacks      []*model.FeedbackView
}

type SheetsFeedbackWriter struct {
	cfg    *config.Config
	sheets google.SheetsClient
	store  *storage.Store
}

func NewSheetsFeedbackWriter(cfg *config.Config, sheets google.SheetsClient, store *storage.Store) *SheetsFeedbackWriter {
	return &SheetsFeedbackWriter{
		cfg:    cfg,
		sheets: sheets,
		store:  store,
	}
}

func (w *SheetsFeedbackWriter) lockKey() string {
	return w.cfg.RedisKey("feedback-writer")
}

func ParseAuditJournal(rows [][]string) ([]AuditEntry, error) {
	if err := validateExactHeaders(rows, AuditHeaders, "Bucket List Audit"); err != nil {
		return nil, err
	}
	entries := make([]AuditEntry, 0, len(rows)-1)
	seenOps := make(map[string]struct{}, len(rows))
	for i := 1; i < len(rows); i++ {
		if isEmptyRow(rows[i]) {
			continue
		}
		opID := cell(rows[i], 0)
		groupID := cell(rows[i], 1)
		state := cell(rows[i], 9)
		if opID == "" || groupID == "" || (state != "PREPARED" && state != "COMMITTED") {
			return nil, fmt.Errorf("invalid audit row %d", i+1)
		}
		if _, dup := seenOps[opID]; dup {
			return nil, fmt.Errorf("duplicate audit operationId %q", opID)
		}
		seenOps[opID] = struct{}{}

		var srcIDs []string
		if err := json.Unmarshal([]byte(cell(rows[i], 6)), &srcIDs); err != nil {
			return nil, fmt.Errorf("invalid sourceIdsJson at row %d: %w", i+1, err)
		}
		var inputCells []string
		if err := json.Unmarshal([]byte(cell(rows[i], 8)), &inputCells); err != nil || len(inputCells) != 20 {
			return nil, fmt.Errorf("invalid inputCellsJson at row %d", i+1)
		}
		entries = append(entries, AuditEntry{
			RowIndex:      i + 1,
			OperationID:   opID,
			GroupID:       groupID,
			ActorID:       cell(rows[i], 2),
			Pic:           cell(rows[i], 3),
			CreatedAt:     cell(rows[i], 4),
			SourceVersion: cell(rows[i], 5),
			SourceIDs:     srcIDs,
			PayloadHash:   cell(rows[i], 7),
			InputCells:    inputCells,
			State:         state,
		})
	}
	return entries, nil
}

func stringCell(v string) *sheets.CellData {
	safe := google.SafeCellValue(v)
	return &sheets.CellData{
		UserEnteredValue: &sheets.ExtendedValue{StringValue: &safe},
	}
}

func buildBusinessBatchRequest(sheetIDs map[string]int64, dataSheet, inputSheet, auditSheet string, plans []WritePlan, auditStartRow int) *sheets.BatchUpdateSpreadsheetRequest {
	dataID := sheetIDs[dataSheet]
	inputID := sheetIDs[inputSheet]
	auditID := sheetIDs[auditSheet]

	reqs := make([]*sheets.Request, 0, len(plans)*3)
	for i, p := range plans {
		inputVals := make([]*sheets.CellData, len(p.InputCells))
		for ci, v := range p.InputCells {
			inputVals[ci] = stringCell(v)
		}
		reqs = append(reqs, &sheets.Request{
			AppendCells: &sheets.AppendCellsRequest{
				SheetId: inputID,
				Rows:    []*sheets.RowData{{Values: inputVals}},
				Fields:  "userEnteredValue",
			},
		})
		for _, rIdx := range p.RowIndices {
			// Status (col 13 = N) = "Done"
			reqs = append(reqs, &sheets.Request{
				UpdateCells: &sheets.UpdateCellsRequest{
					Start: &sheets.GridCoordinate{SheetId: dataID, RowIndex: int64(rIdx - 1), ColumnIndex: 13},
					Rows:  []*sheets.RowData{{Values: []*sheets.CellData{stringCell("Done")}}},
					Fields: "userEnteredValue",
				},
			})
			// Status Download (col 19 = T) = "NO"
			reqs = append(reqs, &sheets.Request{
				UpdateCells: &sheets.UpdateCellsRequest{
					Start: &sheets.GridCoordinate{SheetId: dataID, RowIndex: int64(rIdx - 1), ColumnIndex: 19},
					Rows:  []*sheets.RowData{{Values: []*sheets.CellData{stringCell("NO")}}},
					Fields: "userEnteredValue",
				},
			})
		}
		// Audit state (col 9 = J) = "COMMITTED"
		reqs = append(reqs, &sheets.Request{
			UpdateCells: &sheets.UpdateCellsRequest{
				Start:  &sheets.GridCoordinate{SheetId: auditID, RowIndex: int64(auditStartRow + i - 1), ColumnIndex: 9},
				Rows:   []*sheets.RowData{{Values: []*sheets.CellData{stringCell("COMMITTED")}}},
				Fields: "userEnteredValue",
			},
		})
	}
	return &sheets.BatchUpdateSpreadsheetRequest{Requests: reqs}
}

func EstimateBusinessBatchBytes(plans []WritePlan) int {
	req := buildBusinessBatchRequest(
		map[string]int64{"d": 1, "i": 2, "a": 3},
		"d", "i", "a", plans, 2,
	)
	b, err := json.Marshal(req)
	if err != nil {
		return MaxBatchRequestBytes + 1
	}
	return len(b)
}

func validatePlans(plans []WritePlan) error {
	if len(plans) == 0 {
		return model.Fault("INVALID_REQUEST")
	}
	if len(plans) > MaxBatchGroups {
		return model.Fault("BATCH_LIMIT_EXCEEDED")
	}
	seenGroups := make(map[string]struct{}, len(plans))
	seenSources := make(map[string]struct{})
	seenRows := make(map[int]struct{})
	totalRows := 0
	actorID, pic, createdAt := plans[0].ActorID, plans[0].Pic, plans[0].CreatedAt

	for _, p := range plans {
		if p.GroupID == "" || len(p.InputCells) != 20 || len(p.SourceIDs) == 0 || len(p.SourceIDs) != len(p.RowIndices) {
			return model.Fault("INVALID_REQUEST")
		}
		if p.ActorID != actorID || p.Pic != pic || p.CreatedAt != createdAt {
			return model.Fault("INVALID_REQUEST")
		}
		if _, dup := seenGroups[p.GroupID]; dup {
			return model.Fault("INVALID_REQUEST")
		}
		seenGroups[p.GroupID] = struct{}{}
		for _, sid := range p.SourceIDs {
			if _, dup := seenSources[sid]; dup {
				return model.Fault("INVALID_REQUEST")
			}
			seenSources[sid] = struct{}{}
		}
		for _, ri := range p.RowIndices {
			if ri < 2 {
				return model.Fault("INVALID_REQUEST")
			}
			if _, dup := seenRows[ri]; dup {
				return model.Fault("INVALID_REQUEST")
			}
			seenRows[ri] = struct{}{}
		}
		totalRows += len(p.SourceIDs)
		if totalRows > MaxBatchSourceRows {
			return model.Fault("BATCH_LIMIT_EXCEEDED")
		}
	}
	if EstimateBusinessBatchBytes(plans) > MaxBatchRequestBytes {
		return model.Fault("BATCH_LIMIT_EXCEEDED")
	}
	return nil
}

func (w *SheetsFeedbackWriter) Commit(ctx context.Context, prepareFn func(ctx context.Context) (*WritePlan, error)) (*CommitResult, error) {
	opID := uuid.NewString()
	res, err := w.CommitMany(ctx, opID, func(pctx context.Context) ([]WritePlan, error) {
		p, err := prepareFn(pctx)
		if err != nil {
			return nil, err
		}
		return []WritePlan{*p}, nil
	}, nil)
	if err != nil {
		return nil, err
	}
	return &CommitResult{Feedback: res.Feedbacks[0], Replayed: res.Replayed}, nil
}

func (w *SheetsFeedbackWriter) CommitMany(
	ctx context.Context,
	opID string,
	preparePlansFn func(ctx context.Context) ([]WritePlan, error),
	inspectCommittedFn func(feedbacks []*model.FeedbackView) error,
) (*CommitManyResult, error) {
	if w.store == nil || w.sheets == nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	owner := uuid.NewString()
	acquired, err := w.store.AcquireLock(ctx, w.lockKey(), owner, writerLockTTL)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !acquired {
		return nil, model.Fault("WRITE_BUSY")
	}
	defer func() {
		relCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = w.store.ReleaseLock(relCtx, w.lockKey(), owner)
	}()

	// 1. Check audit journal for foreign unresolved entries or committed replay of this operation.
	auditRows, err := w.sheets.ReadAuditJournal(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	entries, err := ParseAuditJournal(auditRows)
	if err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}

	prefix := opID + ":"
	var matching []AuditEntry
	for _, e := range entries {
		if opID != "" && strings.HasPrefix(e.OperationID, prefix) {
			matching = append(matching, e)
			continue
		}
		if e.State == "PREPARED" {
			return nil, model.Fault("WRITE_UNCONFIRMED")
		}
	}

	if len(matching) > 0 {
		fbs, ok := w.verifyExactOperationSet(ctx, matching, len(matching))
		if !ok {
			return nil, model.Fault("WRITE_UNCONFIRMED")
		}
		if inspectCommittedFn != nil {
			if err := inspectCommittedFn(fbs); err != nil {
				return nil, err
			}
		}
		return &CommitManyResult{Feedbacks: fbs, Replayed: true}, nil
	}

	// 2. Prepare plans inside the lock (caller bypasses cache).
	plans, err := preparePlansFn(ctx)
	if err != nil {
		return nil, err
	}
	if err := validatePlans(plans); err != nil {
		return nil, err
	}

	sheetIDs, err := w.sheets.GetSpreadsheetSheetIDs(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	dataSheet := w.cfg.BucketSheets.DataSheet
	inputSheet := w.cfg.BucketSheets.InputSheet
	auditSheet := w.cfg.BucketSheets.AuditSheet
	if _, ok := sheetIDs[dataSheet]; !ok {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if _, ok := sheetIDs[inputSheet]; !ok {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	auditID, ok := sheetIDs[auditSheet]
	if !ok {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}

	// Assign deterministic operation IDs.
	for i := range plans {
		if plans[i].OperationID == "" {
			plans[i].OperationID = fmt.Sprintf("%s:%d", opID, i)
		}
	}

	// 3. Phase 1: Append PREPARED audit rows in a single batch.
	auditStartRow := len(auditRows) + 1
	preparedRows := make([]*sheets.RowData, len(plans))
	for i, p := range plans {
		srcJSON, _ := json.Marshal(p.SourceIDs)
		safeCells := make([]string, len(p.InputCells))
		for ci, v := range p.InputCells {
			safeCells[ci] = google.SafeCellValue(v)
		}
		cellsJSON, _ := json.Marshal(safeCells)
		preparedRows[i] = &sheets.RowData{
			Values: []*sheets.CellData{
				stringCell(p.OperationID),
				stringCell(p.GroupID),
				stringCell(p.ActorID),
				stringCell(p.Pic),
				stringCell(p.CreatedAt),
				stringCell(p.SourceVersion),
				stringCell(string(srcJSON)),
				stringCell(p.PayloadHash),
				stringCell(string(cellsJSON)),
				stringCell("PREPARED"),
			},
		}
	}
	prepReq := &sheets.BatchUpdateSpreadsheetRequest{
		Requests: []*sheets.Request{
			{
				AppendCells: &sheets.AppendCellsRequest{
					SheetId: auditID,
					Rows:    preparedRows,
					Fields:  "userEnteredValue",
				},
			},
		},
	}
	if err := w.sheets.BatchUpdate(ctx, prepReq); err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}

	// 4. Phase 2: Single atomic business batchUpdate (no auto-retry).
	bizReq := buildBusinessBatchRequest(sheetIDs, dataSheet, inputSheet, auditSheet, plans, auditStartRow)
	if err := w.sheets.BatchUpdate(ctx, bizReq); err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}

	// 5. Phase 3: Read-back verification of Audit, Input (20 cells), and Data (Done/NO + sourceVersion).
	afterAuditRows, err := w.sheets.ReadAuditJournal(ctx)
	if err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}
	afterEntries, err := ParseAuditJournal(afterAuditRows)
	if err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}
	expectedOpSet := make(map[string]struct{}, len(plans))
	for _, p := range plans {
		expectedOpSet[p.OperationID] = struct{}{}
	}
	var committedEntries []AuditEntry
	for _, e := range afterEntries {
		if _, ok := expectedOpSet[e.OperationID]; ok {
			committedEntries = append(committedEntries, e)
		}
	}
	fbs, ok := w.verifyExactOperationSet(ctx, committedEntries, len(plans))
	if !ok {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}
	return &CommitManyResult{Feedbacks: fbs, Replayed: false}, nil
}

// InspectMany is strictly read-only: it never acquires the Redis lock or writes to Sheets.
func (w *SheetsFeedbackWriter) InspectMany(ctx context.Context, req InspectManyRequest) (*InspectManyResult, error) {
	auditRows, err := w.sheets.ReadAuditJournal(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	entries, err := ParseAuditJournal(auditRows)
	if err != nil {
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}
	prefix := req.OperationID + ":"
	var matching []AuditEntry
	for _, e := range entries {
		if strings.HasPrefix(e.OperationID, prefix) {
			matching = append(matching, e)
		}
	}
	if len(matching) == 0 {
		return &InspectManyResult{
			State:        "NOT_COMMITTED",
			ArticleCount: req.ExpectedCount,
		}, nil
	}
	for _, e := range matching {
		if req.ActorID != "" && e.ActorID != req.ActorID {
			return &InspectManyResult{State: "UNCONFIRMED", ArticleCount: req.ExpectedCount}, nil
		}
		if req.Pic != "" && e.Pic != req.Pic {
			return &InspectManyResult{State: "UNCONFIRMED", ArticleCount: req.ExpectedCount}, nil
		}
	}
	fbs, ok := w.verifyExactOperationSet(ctx, matching, req.ExpectedCount)
	if !ok {
		return &InspectManyResult{
			State:          "UNCONFIRMED",
			ArticleCount:   req.ExpectedCount,
			CommittedCount: countCommitted(matching),
		}, nil
	}
	return &InspectManyResult{
		State:          "COMMITTED",
		ArticleCount:   req.ExpectedCount,
		CommittedCount: len(fbs),
		Feedbacks:      fbs,
	}, nil
}

func countCommitted(entries []AuditEntry) int {
	n := 0
	for _, e := range entries {
		if e.State == "COMMITTED" {
			n++
		}
	}
	return n
}

func (w *SheetsFeedbackWriter) verifyExactOperationSet(ctx context.Context, entries []AuditEntry, expectedCount int) ([]*model.FeedbackView, bool) {
	if expectedCount <= 0 || len(entries) != expectedCount {
		return nil, false
	}
	for _, e := range entries {
		if e.State != "COMMITTED" {
			return nil, false
		}
	}
	dataRows, inputRows, err := w.sheets.ReadBucketSource(ctx)
	if err != nil {
		return nil, false
	}
	snap, err := ParseBucketSource(dataRows, inputRows)
	if err != nil {
		return nil, false
	}
	dataByID := make(map[string]model.BucketDataRow, len(snap.DataRows))
	for _, r := range snap.DataRows {
		dataByID[r.ID] = r
	}

	sort.Slice(entries, func(i, j int) bool { return entries[i].OperationID < entries[j].OperationID })
	feedbacks := make([]*model.FeedbackView, 0, len(entries))
	for _, e := range entries {
		fb := snap.InputByID[e.GroupID]
		if fb == nil {
			return nil, false
		}
		if !inputRowMatchesCells(fb, e.InputCells) {
			return nil, false
		}
		reverted := make([]model.BucketDataRow, 0, len(e.SourceIDs))
		for _, sid := range e.SourceIDs {
			r, ok := dataByID[sid]
			if !ok || r.GroupID != e.GroupID || r.SourceStatus != "Done" || r.DownloadStatus != "NO" {
				return nil, false
			}
			// Revert Done/NO back to Not Done/"" to verify pre-commit sourceVersion.
			r.SourceStatus = "Not Done"
			r.DownloadStatus = ""
			reverted = append(reverted, r)
		}
		if SourceVersion(reverted) != e.SourceVersion {
			return nil, false
		}
		feedbacks = append(feedbacks, ToFeedbackView(fb))
	}
	return feedbacks, true
}

func inputRowMatchesCells(fb *model.BucketInputRow, cells []string) bool {
	if len(cells) != 20 {
		return false
	}
	got := []string{
		fb.ID, fb.Key, fb.Batch, fb.WorkStatus, fb.Store, fb.Invoice, fb.SKU, fb.SKUName,
		fb.QtyIncomplete, fb.Reason, fb.TPSloc, fb.QtyTP, fb.ArticleDocument, fb.NotTPReason,
		fb.Receipt, fb.PreviousDest, fb.PreviousDocument, fb.DetailReason, fb.Pic, fb.CreatedAt,
	}
	for i := 0; i < 20; i++ {
		if got[i] != cells[i] {
			return false
		}
	}
	return true
}
