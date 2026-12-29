package domain

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/google/uuid"
)

const (
	SourcePreviewTTL       = 15 * time.Minute
	MaxSourceAppendBytes   = 1024 * 1024
)

type HistoricalSourceRow struct {
	RowIndex int
	ID       string
	KeyD     string
	Values   [12]string
}

type SourceClassificationResult struct {
	Rows          []model.ParsedSourceRow
	NewRows       []model.ParsedSourceRow
	NewCount      int
	ExistingCount int
	ConflictCount int
	InvalidCount  int
	HistoryIssues []model.SourceHistoryIssue
}

type sourcePreviewRecord struct {
	PreviewID string                  `json:"previewId"`
	ActorID   string                  `json:"actorId"`
	SessionID string                  `json:"sessionId"`
	Pic       string                  `json:"pic"`
	CreatedAt string                  `json:"createdAt"`
	ExpiresAt string                  `json:"expiresAt"`
	NewKeys   []string                `json:"newKeys"`
	NewRows   []model.ParsedSourceRow `json:"newRows"`
	Counts    sourceCounts            `json:"counts"`
}

type sourceCounts struct {
	TotalRows     int `json:"totalRows"`
	NewCount      int `json:"newCount"`
	ExistingCount int `json:"existingCount"`
	ConflictCount int `json:"conflictCount"`
	InvalidCount  int `json:"invalidCount"`
}

type sourceOperationRecord struct {
	PreviewID      string               `json:"previewId"`
	ActorID        string               `json:"actorId"`
	SessionID      string               `json:"sessionId"`
	State          string               `json:"state"` // RESERVING | PREPARED | COMMITTED | UNCONFIRMED
	Phase          string               `json:"phase"` // queued | checking | preparing | writing | committed | unconfirmed
	CompletedSteps int                  `json:"completedSteps"`
	ExpectedIDs    []string             `json:"expectedIds"`
	ExpectedKeys   []string             `json:"expectedKeys"`
	Receipt        *model.SourceReceipt `json:"receipt"`
}

type SourceImportService struct {
	cfg              *config.Config
	sheets           google.SheetsClient
	store            *storage.Store
	sem              *excel.Semaphore
	invalidateBucket func(ctx context.Context)
	now              func() time.Time
}

func NewSourceImportService(
	cfg *config.Config,
	sheets google.SheetsClient,
	store *storage.Store,
	sem *excel.Semaphore,
	invalidateBucket func(ctx context.Context),
) *SourceImportService {
	if sem == nil {
		sem = excel.NewSemaphore(3)
	}
	return &SourceImportService{
		cfg:              cfg,
		sheets:           sheets,
		store:            store,
		sem:              sem,
		invalidateBucket: invalidateBucket,
		now:              time.Now,
	}
}

func ComputeSourceKeyD(values [12]string) string {
	inc := values[0]
	if len(inc) >= 2 {
		inc = inc[:len(inc)-2] + "00"
	}
	return values[4] + values[7] + inc
}

func parseHistoricalSource(dataRows [][]string) (map[string]HistoricalSourceRow, int, []model.SourceHistoryIssue, error) {
	if err := validateExactHeaders(dataRows, DataHeaders, "Bucket List Data"); err != nil {
		return nil, 0, nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	existing := make(map[string]HistoricalSourceRow, len(dataRows))
	var issues []model.SourceHistoryIssue
	maxID := 0
	sawBlank := false

	for i := 1; i < len(dataRows); i++ {
		raw := dataRows[i]
		id := strings.TrimSpace(cell(raw, 0))
		if id == "" {
			if !isEmptyRow(raw) {
				issues = append(issues, model.SourceHistoryIssue{
					RowIndex: i + 1,
					Code:     "BLANK_ID",
					Message:  fmt.Sprintf("Baris %d tidak memiliki ID pada kolom A.", i+1),
				})
			} else {
				sawBlank = true
			}
			continue
		}
		if sawBlank {
			issues = append(issues, model.SourceHistoryIssue{
				RowIndex: i + 1,
				Code:     "GAP_IN_COLUMN_A",
				Message:  fmt.Sprintf("Terdapat baris kosong sebelum ID pada baris %d kolom A.", i+1),
			})
		}
		if n, err := strconv.Atoi(id); err == nil && n > maxID {
			maxID = n
		}
		kd := strings.TrimSpace(cell(raw, 18))
		if kd == "" {
			issues = append(issues, model.SourceHistoryIssue{
				RowIndex: i + 1,
				Code:     "BLANK_KEY_D",
				Message:  fmt.Sprintf("Baris %d memiliki Key D kosong.", i+1),
			})
			continue
		}
		var vals [12]string
		for c := 0; c < 12; c++ {
			vals[c] = strings.TrimSpace(cell(raw, c+1))
		}
		existing[kd] = HistoricalSourceRow{
			RowIndex: i + 1,
			ID:       id,
			KeyD:     kd,
			Values:   vals,
		}
	}
	return existing, maxID, issues, nil
}

func ClassifySourceRows(rows []model.ParsedSourceRow, existing map[string]HistoricalSourceRow) SourceClassificationResult {
	var res SourceClassificationResult
	seenInFile := make(map[string][12]string, len(rows))
	res.Rows = make([]model.ParsedSourceRow, len(rows))

	for i, row := range rows {
		r := row
		if r.Status == "INVALID" {
			res.InvalidCount++
			res.Rows[i] = r
			continue
		}
		kd := ComputeSourceKeyD(r.Values)
		r.KeyD = kd

		if prev, dup := seenInFile[kd]; dup {
			if prev == r.Values {
				r.Status = "EXISTING"
				res.ExistingCount++
			} else {
				r.Status = "CONFLICT"
				r.Issues = append(r.Issues, model.SourceRowIssue{
					Column:  "Key D",
					Code:    "DUPLICATE_CONFLICT",
					Message: "Key D duplikat di dalam file dengan nilai berbeda.",
				})
				res.ConflictCount++
			}
			res.Rows[i] = r
			continue
		}
		seenInFile[kd] = r.Values

		if hist, ok := existing[kd]; ok {
			if hist.Values == r.Values {
				r.Status = "EXISTING"
				res.ExistingCount++
			} else {
				r.Status = "CONFLICT"
				r.Issues = append(r.Issues, model.SourceRowIssue{
					Column:  "Key D",
					Code:    "HISTORY_CONFLICT",
					Message: "Key D sudah ada di sheet dengan isi berbeda.",
				})
				res.ConflictCount++
			}
			res.Rows[i] = r
			continue
		}

		r.Status = "NEW"
		res.NewCount++
		res.NewRows = append(res.NewRows, r)
		res.Rows[i] = r
	}
	return res
}

func redactSourceRows(rows []model.ParsedSourceRow) []model.ParsedSourceRow {
	out := make([]model.ParsedSourceRow, len(rows))
	for i, r := range rows {
		cp := r
		cp.Values[10] = "" // Redact Total Unrealized Sales in public preview
		out[i] = cp
	}
	return out
}

func (s *SourceImportService) Preview(ctx context.Context, principal model.Principal, csvBytes []byte) (*model.SourcePreview, error) {
	if !s.sem.TryAcquire() {
		return nil, model.Fault("FILE_PROCESSING_BUSY")
	}
	defer s.sem.Release()

	parsed, err := excel.ReadSourceCSV(csvBytes)
	if err != nil {
		return nil, err
	}
	dataRows, err := s.sheets.ReadSourceDataRows(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	existing, _, histIssues, err := parseHistoricalSource(dataRows)
	if err != nil {
		return nil, err
	}
	classified := ClassifySourceRows(parsed, existing)
	classified.HistoryIssues = histIssues

	canConfirm := len(histIssues) == 0 && classified.InvalidCount == 0 && classified.ConflictCount == 0
	previewID := uuid.NewString()
	now := s.now().UTC()
	expiresAt := now.Add(SourcePreviewTTL)

	newKeys := make([]string, len(classified.NewRows))
	for i, r := range classified.NewRows {
		newKeys[i] = r.KeyD
	}
	if canConfirm {
		rec := sourcePreviewRecord{
			PreviewID: previewID,
			ActorID:   principal.ID,
			SessionID: principal.SessionID,
			Pic:       principal.NIK,
			CreatedAt: now.Format(time.RFC3339),
			ExpiresAt: expiresAt.Format(time.RFC3339),
			NewKeys:   newKeys,
			NewRows:   classified.NewRows,
			Counts: sourceCounts{
				TotalRows:     len(classified.Rows),
				NewCount:      classified.NewCount,
				ExistingCount: classified.ExistingCount,
				ConflictCount: classified.ConflictCount,
				InvalidCount:  classified.InvalidCount,
			},
		}
		if err := s.store.CreateSourcePreview(ctx, previewID, rec, expiresAt); err != nil {
			return nil, model.Fault("SERVICE_UNAVAILABLE")
		}
	}

	return &model.SourcePreview{
		PreviewID:     previewID,
		ExpiresAt:     expiresAt.Format(time.RFC3339),
		CanConfirm:    canConfirm,
		TotalRows:     len(classified.Rows),
		NewCount:      classified.NewCount,
		ExistingCount: classified.ExistingCount,
		ConflictCount: classified.ConflictCount,
		InvalidCount:  classified.InvalidCount,
		HistoryIssues: histIssues,
		Rows:          redactSourceRows(classified.Rows),
	}, nil
}

func (s *SourceImportService) Confirm(ctx context.Context, principal model.Principal, previewID string) (*model.SourceReceipt, error) {
	var rec sourcePreviewRecord
	found, err := s.store.GetSourcePreview(ctx, previewID, &rec)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || rec.ActorID != principal.ID || rec.SessionID != principal.SessionID {
		return nil, model.Fault("NOT_FOUND")
	}
	expTime, err := time.Parse(time.RFC3339, rec.ExpiresAt)
	if err != nil || s.now().UTC().After(expTime) {
		return nil, model.Fault("PREVIEW_EXPIRED")
	}

	// Acquire spreadsheet-wide writer gate.
	lockKey := s.cfg.RedisKey("feedback-writer")
	owner := uuid.NewString()
	ok, err := s.store.AcquireLock(ctx, lockKey, owner, writerLockTTL)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !ok {
		return nil, model.Fault("WRITE_BUSY")
	}
	defer func() {
		relCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = s.store.ReleaseLock(relCtx, lockKey, owner)
	}()

	// All duplicates -> receipt without writing.
	if len(rec.NewRows) == 0 {
		receipt := &model.SourceReceipt{
			PreviewID:     previewID,
			State:         "COMMITTED",
			CommittedAt:   s.now().UTC().Format(time.RFC3339),
			AppendedCount: 0,
			ExistingCount: rec.Counts.ExistingCount,
		}
		_ = s.store.CreateSourceOperation(ctx, previewID, sourceOperationRecord{
			PreviewID:      previewID,
			ActorID:        principal.ID,
			SessionID:      principal.SessionID,
			State:          "COMMITTED",
			Phase:          "committed",
			CompletedSteps: 4,
			Receipt:        receipt,
		})
		return receipt, nil
	}

	op := sourceOperationRecord{
		PreviewID:      previewID,
		ActorID:        principal.ID,
		SessionID:      principal.SessionID,
		State:          "RESERVING",
		Phase:          "checking",
		CompletedSteps: 1,
		ExpectedKeys:   rec.NewKeys,
	}
	if err := s.store.CreateSourceOperation(ctx, previewID, op); err != nil {
		return nil, err
	}

	dataRows, err := s.sheets.ReadSourceDataRows(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	existing, maxID, histIssues, err := parseHistoricalSource(dataRows)
	if err != nil {
		return nil, err
	}
	if len(histIssues) > 0 {
		return nil, model.Fault("PREVIEW_CHANGED")
	}
	reclassified := ClassifySourceRows(rec.NewRows, existing)
	if reclassified.NewCount != len(rec.NewRows) || reclassified.ConflictCount > 0 || reclassified.InvalidCount > 0 {
		return nil, model.Fault("PREVIEW_CHANGED")
	}

	// Reserve Key D permanently via TxPipeline.
	resKeys := make([]string, len(rec.NewKeys))
	for i, kd := range rec.NewKeys {
		resKeys[i] = s.cfg.RedisKey("source-import", "keyd", kd)
	}
	reserved, err := s.store.ReserveSourceKeysTx(ctx, resKeys, previewID)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !reserved {
		return nil, model.Fault("PREVIEW_CHANGED")
	}

	now := s.now()
	createdAt, err := FormatFeedbackCreatedAt(now, s.cfg.BusinessTimezone)
	if err != nil {
		return nil, model.Fault("INTERNAL_ERROR")
	}
	local := now.In(s.cfg.BusinessLocation)
	batchDate := fmt.Sprintf("%02d-%02d-%04d", local.Day(), int(local.Month()), local.Year())
	batchLabel := "Batch : " + batchDate

	appendRows := make([][]string, len(rec.NewRows))
	expectedIDs := make([]string, len(rec.NewRows))
	for i, r := range rec.NewRows {
		newID := strconv.Itoa(maxID + i + 1)
		expectedIDs[i] = newID
		keyUnique := r.Values[4] + ":" + r.Values[7] + ":" + batchDate
		appendRows[i] = []string{
			newID,
			r.Values[0], r.Values[1], r.Values[2], r.Values[3], r.Values[4],
			r.Values[5], r.Values[6], r.Values[7], r.Values[8], r.Values[9],
			r.Values[10], r.Values[11],
			"Not Done",
			createdAt,
			principal.Name,
			keyUnique,
			batchLabel,
			r.KeyD,
			"",
		}
	}
	if b, _ := json.Marshal(appendRows); len(b) > MaxSourceAppendBytes {
		return nil, model.Fault("BATCH_LIMIT_EXCEEDED")
	}

	op.State = "PREPARED"
	op.Phase = "preparing"
	op.CompletedSteps = 2
	op.ExpectedIDs = expectedIDs
	if err := s.store.UpdateSourceOperation(ctx, previewID, op); err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}

	op.Phase = "writing"
	op.CompletedSteps = 3
	_ = s.store.UpdateSourceOperation(ctx, previewID, op)

	if err := s.sheets.AppendSourceDataRows(ctx, appendRows); err != nil {
		op.State = "UNCONFIRMED"
		op.Phase = "unconfirmed"
		_ = s.store.UpdateSourceOperation(ctx, previewID, op)
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}

	// Single-pass proof read-back.
	afterRows, err := s.sheets.ReadSourceDataRows(ctx)
	if err != nil || !proofAppendedRows(afterRows, expectedIDs, rec.NewKeys) {
		op.State = "UNCONFIRMED"
		op.Phase = "unconfirmed"
		_ = s.store.UpdateSourceOperation(ctx, previewID, op)
		return nil, model.Fault("WRITE_UNCONFIRMED")
	}

	receipt := &model.SourceReceipt{
		PreviewID:     previewID,
		State:         "COMMITTED",
		CommittedAt:   s.now().UTC().Format(time.RFC3339),
		AppendedCount: len(appendRows),
		ExistingCount: rec.Counts.ExistingCount,
	}
	op.State = "COMMITTED"
	op.Phase = "committed"
	op.CompletedSteps = 4
	op.Receipt = receipt
	_ = s.store.UpdateSourceOperation(ctx, previewID, op)

	if s.invalidateBucket != nil {
		s.invalidateBucket(ctx)
	}
	return receipt, nil
}

func proofAppendedRows(afterRows [][]string, expectedIDs, expectedKeys []string) bool {
	if len(afterRows) <= 1 || len(expectedIDs) != len(expectedKeys) {
		return false
	}
	byID := make(map[string]string, len(afterRows))
	for i := 1; i < len(afterRows); i++ {
		id := strings.TrimSpace(cell(afterRows[i], 0))
		if id != "" {
			byID[id] = strings.TrimSpace(cell(afterRows[i], 18))
		}
	}
	for i, id := range expectedIDs {
		gotKD, ok := byID[id]
		if !ok || gotKD != expectedKeys[i] {
			return false
		}
	}
	return true
}

func (s *SourceImportService) Status(ctx context.Context, principal model.Principal, previewID string) (*model.SourceStatus, error) {
	var op sourceOperationRecord
	found, err := s.store.GetSourceOperation(ctx, previewID, &op)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || op.ActorID != principal.ID || op.SessionID != principal.SessionID {
		return nil, model.Fault("NOT_FOUND")
	}
	return &model.SourceStatus{
		CompletedSteps: op.CompletedSteps,
		TotalSteps:     4,
		Phase:          op.Phase,
		Receipt:        op.Receipt,
	}, nil
}
