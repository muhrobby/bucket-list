package domain

import (
	"context"
	"fmt"
	"strconv"
	"sync"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/google/uuid"
)

const (
	ProgressiveExportTTL  = 7 * 24 * time.Hour
	ProgressivePreviewTTL = 15 * time.Minute
	MaxArticlesPerPart    = 250
	MaxExportParts        = 40
	MaxTotalSnapshotBytes = 8 * 1024 * 1024
)

type ProgressiveExportPackage struct {
	Data          []byte
	ContentType   string
	Filename      string
	ExportCount   int
	EditableCount int
	OperatorCount int
	PartCount     int
}

type ProgressiveValidateOutcome struct {
	Preview      *model.ProgressivePreview
	NoWrite      *model.ProgressiveNoWrite
	RejectedXLSX []byte
}

type progressiveExportItem struct {
	ID            string `json:"id"`
	StoreCode     string `json:"storeCode"`
	Batch         string `json:"batch"`
	SKU           string `json:"sku"`
	SKUName       string `json:"skuName"`
	QtyIncomplete string `json:"qtyIncomplete"`
	Occurrence    int    `json:"occurrence"`
	SourceVersion string `json:"sourceVersion"`
	Status        string `json:"status"` // EDITABLE | OPERATOR | DONE | REVIEW
}

type progressiveExportRecord struct {
	ExportID       string                  `json:"exportId"`
	ActorID        string                  `json:"actorId"`
	Pic            string                  `json:"pic"`
	StoreCode      string                  `json:"storeCode"`
	CreatedAt      string                  `json:"createdAt"`
	ExpiresAt      string                  `json:"expiresAt"`
	PartCount      int                     `json:"partCount"`
	EditableCount  int                     `json:"editableCount"`
	OperatorCount  int                     `json:"operatorCount"`
	TotalCount     int                     `json:"totalCount"`
	Items          []progressiveExportItem `json:"items,omitempty"`
	CorrectionID   string                  `json:"correctionId,omitempty"`
	PartIDs        []string                `json:"partIds"`
	StatusRows     []progressiveExportItem `json:"statusRows,omitempty"`
}

type progressivePartRecord struct {
	ExportID  string                  `json:"exportId"`
	PartIndex int                     `json:"partIndex"`
	Items     []progressiveExportItem `json:"items"`
}

type progressivePreviewItem struct {
	GroupID       string             `json:"groupId"`
	SKU           string             `json:"sku"`
	SKUName       string             `json:"skuName"`
	Batch         string             `json:"batch"`
	SourceVersion string             `json:"sourceVersion"`
	SourceRows    int                `json:"sourceRows"`
	Normalized    NormalizedFeedback `json:"normalized"`
}

type progressivePreviewRecord struct {
	PreviewID         string                       `json:"previewId"`
	ExportID          string                       `json:"exportId"`
	ActorID           string                       `json:"actorId"`
	Pic               string                       `json:"pic"`
	StoreCode         string                       `json:"storeCode"`
	ExpiresAt         string                       `json:"expiresAt"`
	RecoveryExpiresAt string                       `json:"recoveryExpiresAt"`
	CreatedAt         string                       `json:"createdAt"`
	Counts            model.ProgressiveRoundCounts `json:"counts"`
	Ready             []progressivePreviewItem     `json:"ready"`
	Remaining         []excel.ProgressiveFeedbackRow `json:"remaining"`
	StatusRows        []excel.ProgressiveStatusRow   `json:"statusRows"`
	CorrectionID      *string                      `json:"correctionId"`
	Options           model.FeedbackOptionsSnapshot `json:"options"`
}

type progressiveCorrectionRecord struct {
	CorrectionID      string                         `json:"correctionId"`
	ExportID          string                         `json:"exportId"`
	PreviewID         string                         `json:"previewId"`
	ActorID           string                         `json:"actorId"`
	StoreCode         string                         `json:"storeCode"`
	RecoveryExpiresAt string                         `json:"recoveryExpiresAt"`
	PartCount         int                            `json:"partCount"`
	EditableCount     int                            `json:"editableCount"`
	OperatorCount     int                            `json:"operatorCount"`
	TotalCount        int                            `json:"totalCount"`
	StatusRows        []excel.ProgressiveStatusRow   `json:"statusRows"`
	Options           model.FeedbackOptionsSnapshot  `json:"options"`
	RequiresCommit    bool                           `json:"requiresCommit"`
}

type progressiveCorrectionPartRecord struct {
	Rows []excel.ProgressiveFeedbackRow `json:"rows"`
}

type ProgressiveFeedbackService struct {
	cfg              *config.Config
	sheets           google.SheetsClient
	store            *storage.Store
	writer           *SheetsFeedbackWriter
	sem              *excel.Semaphore
	invalidateBucket func(ctx context.Context)
	now              func() time.Time
}

func NewProgressiveFeedbackService(
	cfg *config.Config,
	sheets google.SheetsClient,
	store *storage.Store,
	writer *SheetsFeedbackWriter,
	sem *excel.Semaphore,
	invalidateBucket func(ctx context.Context),
) *ProgressiveFeedbackService {
	if sem == nil {
		sem = excel.NewSemaphore(3)
	}
	return &ProgressiveFeedbackService{
		cfg:              cfg,
		sheets:           sheets,
		store:            store,
		writer:           writer,
		sem:              sem,
		invalidateBucket: invalidateBucket,
		now:              time.Now,
	}
}

func (s *ProgressiveFeedbackService) exportKey(id string) string {
	return s.cfg.RedisKey("prog", "exp", id)
}
func (s *ProgressiveFeedbackService) exportPartKey(id string, idx int) string {
	return s.cfg.RedisKey("prog", "exp", id, "p", strconv.Itoa(idx))
}
func (s *ProgressiveFeedbackService) previewKey(id string) string {
	return s.cfg.RedisKey("prog", "prev", id)
}
func (s *ProgressiveFeedbackService) correctionKey(id string) string {
	return s.cfg.RedisKey("prog", "corr", id)
}
func (s *ProgressiveFeedbackService) correctionPartKey(id string, idx int) string {
	return s.cfg.RedisKey("prog", "corr", id, "p", strconv.Itoa(idx))
}

func optionLabels(list []model.FeedbackOption) []string {
	out := make([]string, len(list))
	for i, o := range list {
		out[i] = o.Label
	}
	return out
}

func (s *ProgressiveFeedbackService) buildWorkbooksAndPackage(ctx context.Context, exportID string, opts model.FeedbackOptionsSnapshot, parts [][]excel.ProgressiveFeedbackRow, statusRows []excel.ProgressiveStatusRow) ([]byte, string, string, error) {
	if len(parts) == 0 {
		raw, err := excel.BuildProgressiveWorkbook(excel.ProgressiveWorkbookSpec{
			ExportID:   exportID,
			TPSlocs:    optionLabels(opts.TPSlocs),
			Reasons:    optionLabels(opts.Reasons),
			StatusRows: statusRows,
		})
		if err != nil {
			return nil, "", "", model.Fault("INTERNAL_ERROR")
		}
		return raw, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "feedback-toko.xlsx", nil
	}

	if len(parts) == 1 {
		raw, err := excel.BuildProgressiveWorkbook(excel.ProgressiveWorkbookSpec{
			ExportID:     exportID,
			TPSlocs:      optionLabels(opts.TPSlocs),
			Reasons:      optionLabels(opts.Reasons),
			FeedbackRows: parts[0],
			StatusRows:   statusRows,
		})
		if err != nil {
			return nil, "", "", model.Fault("INTERNAL_ERROR")
		}
		return raw, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "feedback-toko.xlsx", nil
	}

	// Bounded parallel multi-part build (max 2 goroutines per job).
	files := make([]excel.NamedFile, len(parts))
	workerLimit := 2
	sem := make(chan struct{}, workerLimit)
	var wg sync.WaitGroup
	var firstErr error
	var errOnce sync.Once
	tpLabels := optionLabels(opts.TPSlocs)
	reasonLabels := optionLabels(opts.Reasons)

	for i, p := range parts {
		wg.Add(1)
		sem <- struct{}{}
		go func(idx int, rows []excel.ProgressiveFeedbackRow) {
			defer wg.Done()
			defer func() { <-sem }()
			raw, err := excel.BuildProgressiveWorkbook(excel.ProgressiveWorkbookSpec{
				ExportID:     exportID,
				TPSlocs:      tpLabels,
				Reasons:      reasonLabels,
				FeedbackRows: rows,
				StatusRows:   statusRows,
			})
			if err != nil {
				errOnce.Do(func() { firstErr = err })
				return
			}
			files[idx] = excel.NamedFile{
				Name: fmt.Sprintf("part-%02d.xlsx", idx+1),
				Data: raw,
			}
		}(i, p)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, "", "", model.Fault("INTERNAL_ERROR")
	}

	pkg, err := excel.BuildZipPackage(ctx, files)
	if err != nil {
		return nil, "", "", err
	}
	return pkg, "application/zip", "feedback-toko.zip", nil
}

func (s *ProgressiveFeedbackService) ExportAll(ctx context.Context, principal model.Principal) (*ProgressiveExportPackage, error) {
	if !s.sem.TryAcquire() {
		return nil, model.Fault("FILE_PROCESSING_BUSY")
	}
	defer s.sem.Release()

	// Single 4-sheet batchGet
	dataRows, inputRows, tpRows, reasonRows, err := s.sheets.ReadBucketAndOptions(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	snap, err := ParseBucketSource(dataRows, inputRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	opts, err := ParseFeedbackOptions(tpRows, reasonRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}

	groups := BuildStoreGroups(snap, principal.StoreCode)
	if len(groups) == 0 {
		return nil, model.Fault("NO_STORE_ARTICLES")
	}

	var editableRows []excel.ProgressiveFeedbackRow
	var editableItems []progressiveExportItem
	var statusRows []excel.ProgressiveStatusRow
	operatorCount := 0

	for _, g := range groups {
		if g.Status == "PENDING" {
			if len(g.Rows) > MaxBatchSourceRows {
				operatorCount++
				statusRows = append(statusRows, excel.ProgressiveStatusRow{
					ID: g.ID, StoreCode: g.StoreCode, Batch: g.Batch, SKU: g.SKU,
					SKUName: g.SKUName, QtyIncomplete: g.TotalQty, Status: "Perlu penanganan operator",
				})
				continue
			}
			editableRows = append(editableRows, excel.ProgressiveFeedbackRow{
				ID: g.ID, StoreCode: g.StoreCode, Batch: g.Batch, SKU: g.SKU,
				SKUName: g.SKUName, QtyIncomplete: g.TotalQty, Occurrence: strconv.Itoa(len(g.Rows)),
			})
			editableItems = append(editableItems, progressiveExportItem{
				ID: g.ID, StoreCode: g.StoreCode, Batch: g.Batch, SKU: g.SKU,
				SKUName: g.SKUName, QtyIncomplete: g.TotalQty, Occurrence: len(g.Rows),
				SourceVersion: g.SourceVersion, Status: "EDITABLE",
			})
		} else {
			label := "Selesai"
			if g.Status == "REVIEW" {
				label = "Perlu Review"
			}
			statusRows = append(statusRows, excel.ProgressiveStatusRow{
				ID: g.ID, StoreCode: g.StoreCode, Batch: g.Batch, SKU: g.SKU,
				SKUName: g.SKUName, QtyIncomplete: g.TotalQty, Status: label,
			})
		}
	}

	var feedbackParts [][]excel.ProgressiveFeedbackRow
	var itemParts [][]progressiveExportItem
	for start := 0; start < len(editableRows); start += MaxArticlesPerPart {
		end := start + MaxArticlesPerPart
		if end > len(editableRows) {
			end = len(editableRows)
		}
		feedbackParts = append(feedbackParts, editableRows[start:end])
		itemParts = append(itemParts, editableItems[start:end])
	}
	if len(feedbackParts) > MaxExportParts {
		return nil, model.Fault("EXPORT_PACKAGE_TOO_LARGE")
	}

	exportID := uuid.NewString()
	now := s.now().UTC()
	expiresAt := now.Add(ProgressiveExportTTL)
	partCount := len(feedbackParts)
	if partCount == 0 {
		partCount = 1
	}

	raw, contentType, filename, err := s.buildWorkbooksAndPackage(ctx, exportID, *opts, feedbackParts, statusRows)
	if err != nil {
		return nil, err
	}

	records := make(map[string]any, len(itemParts)+1)
	partIDs := make([]string, len(itemParts))
	for i, ip := range itemParts {
		pk := s.exportPartKey(exportID, i)
		partIDs[i] = pk
		records[pk] = progressivePartRecord{
			ExportID:  exportID,
			PartIndex: i,
			Items:     ip,
		}
	}
	records[s.exportKey(exportID)] = progressiveExportRecord{
		ExportID:      exportID,
		ActorID:       principal.ID,
		Pic:           principal.NIK,
		StoreCode:     principal.StoreCode,
		CreatedAt:     now.Format(time.RFC3339),
		ExpiresAt:     expiresAt.Format(time.RFC3339),
		PartCount:     partCount,
		EditableCount: len(editableItems),
		OperatorCount: operatorCount,
		TotalCount:    len(groups),
		PartIDs:       partIDs,
	}

	if err := s.store.CreateExportsTx(ctx, records, ProgressiveExportTTL); err != nil {
		return nil, err
	}

	return &ProgressiveExportPackage{
		Data:          raw,
		ContentType:   contentType,
		Filename:      filename,
		ExportCount:   len(groups),
		EditableCount: len(editableItems),
		OperatorCount: operatorCount,
		PartCount:     partCount,
	}, nil
}

func (s *ProgressiveFeedbackService) ValidateAll(ctx context.Context, principal model.Principal, xlsxBytes []byte) (*ProgressiveValidateOutcome, error) {
	if !s.sem.TryAcquire() {
		return nil, model.Fault("FILE_PROCESSING_BUSY")
	}
	defer s.sem.Release()

	parsed, err := excel.ParseProgressiveWorkbook(ctx, xlsxBytes)
	if err != nil {
		return nil, err
	}

	var exp progressiveExportRecord
	found, err := s.store.GetJSONKey(ctx, s.exportKey(parsed.ExportID), &exp)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || exp.ActorID != principal.ID || exp.StoreCode != principal.StoreCode {
		return nil, model.Fault("NOT_FOUND")
	}
	expTime, err := time.Parse(time.RFC3339, exp.ExpiresAt)
	if err != nil || s.now().UTC().After(expTime) {
		return nil, model.Fault("EXPORT_EXPIRED")
	}

	// Single 4-sheet batchGet
	dataRows, inputRows, tpRows, reasonRows, err := s.sheets.ReadBucketAndOptions(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	snap, err := ParseBucketSource(dataRows, inputRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	opts, err := ParseFeedbackOptions(tpRows, reasonRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}

	groupByID := make(map[string]*ArticleGroup)
	for _, g := range BuildStoreGroups(snap, principal.StoreCode) {
		groupByID[g.ID] = g
	}

	var ready []progressivePreviewItem
	var remaining []excel.ProgressiveFeedbackRow
	var rejected []excel.ProgressiveFeedbackRow
	var counts model.ProgressiveRoundCounts
	counts.ArticleCount = len(parsed.Rows)
	counts.EditableCount = len(parsed.Rows)

	totalSourceRows := 0
	for _, row := range parsed.Rows {
		id := row.Values[0]
		g := groupByID[id]
		if g == nil {
			rejected = append(rejected, toFeedbackRowWithError(row.Values, "ID artikel tidak ditemukan atau bukan milik toko ini."))
			counts.InvalidCount++
			continue
		}
		if g.Status != "PENDING" {
			counts.SkippedCount++
			continue
		}
		if len(g.Rows) > MaxBatchSourceRows {
			counts.SkippedCount++
			counts.OperatorCount++
			continue
		}
		// Verify A:G immutable columns match live snapshot
		if row.Values[1] != g.StoreCode || row.Values[2] != g.Batch || row.Values[3] != g.SKU {
			rejected = append(rejected, toFeedbackRowWithError(row.Values, "Kolom sumber (Toko/Batch/SKU) berubah atau dimodifikasi."))
			counts.InvalidCount++
			continue
		}

		var editable [8]string
		copy(editable[:], row.Values[7:15])
		norm, issues := CollectFeedbackIssues(editable, opts)
		if len(issues) > 0 {
			counts.InvalidCount++
			rejected = append(rejected, toFeedbackRowWithError(row.Values, formatFeedbackIssues(issues)))
			continue
		}
		if norm == nil {
			counts.BlankCount++
			remaining = append(remaining, toFeedbackRowWithError(row.Values, ""))
			continue
		}

		// Defer rows exceeding round caps (100 groups / 500 source rows)
		if len(ready) >= MaxBatchGroups || totalSourceRows+len(g.Rows) > MaxBatchSourceRows {
			counts.DeferredCount++
			remaining = append(remaining, toFeedbackRowWithError(row.Values, ""))
			continue
		}

		norm.SourceVersion = g.SourceVersion
		totalSourceRows += len(g.Rows)
		counts.ReadyCount++
		ready = append(ready, progressivePreviewItem{
			GroupID:       g.ID,
			SKU:           g.SKU,
			SKUName:       g.SKUName,
			Batch:         g.Batch,
			SourceVersion: g.SourceVersion,
			SourceRows:    len(g.Rows),
			Normalized:    *norm,
		})
	}
	counts.RemainingCount = counts.BlankCount + counts.InvalidCount + counts.DeferredCount

	if len(rejected) > 0 {
		raw, err := excel.BuildProgressiveWorkbook(excel.ProgressiveWorkbookSpec{
			ExportID:     exp.ExportID,
			TPSlocs:      optionLabels(opts.TPSlocs),
			Reasons:      optionLabels(opts.Reasons),
			FeedbackRows: rejected,
			IncludeError: true,
			FileErrors:   []string{"Terdapat baris tidak valid. Perbaiki kolom yang ditandai lalu unggah ulang."},
		})
		if err != nil {
			return nil, model.Fault("INTERNAL_ERROR")
		}
		return &ProgressiveValidateOutcome{RejectedXLSX: raw}, nil
	}

	var corrIDPtr *string
	if counts.RemainingCount > 0 {
		cid := uuid.NewString()
		corrIDPtr = &cid
	}

	if counts.ReadyCount == 0 {
		if corrIDPtr != nil {
			if err := s.saveCorrectionBundle(ctx, *corrIDPtr, exp.ExportID, "", principal, exp.ExpiresAt, remaining, nil, *opts, false); err != nil {
				return nil, err
			}
		}
		return &ProgressiveValidateOutcome{
			NoWrite: &model.ProgressiveNoWrite{
				State:          "NO_WRITE",
				CorrectionID:   corrIDPtr,
				ArticleCount:   counts.ArticleCount,
				ReadyCount:     counts.ReadyCount,
				BlankCount:     counts.BlankCount,
				InvalidCount:   counts.InvalidCount,
				DeferredCount:  counts.DeferredCount,
				SkippedCount:   counts.SkippedCount,
				OperatorCount:  counts.OperatorCount,
				RemainingCount: counts.RemainingCount,
			},
		}, nil
	}

	previewID := uuid.NewString()
	now := s.now().UTC()
	prevExpires := now.Add(ProgressivePreviewTTL)
	if prevExpires.After(expTime) {
		prevExpires = expTime
	}

	previewArticles := make([]model.ProgressivePreviewArticle, len(ready))
	for i, it := range ready {
		summary := it.Normalized.TPSlocLabel
		if it.Normalized.ReasonLabel != "" {
			summary += " - " + it.Normalized.ReasonLabel
		}
		previewArticles[i] = model.ProgressivePreviewArticle{
			ID:            it.GroupID,
			SKU:           it.SKU,
			SKUName:       it.SKUName,
			Batch:         it.Batch,
			TPSloc:        it.Normalized.TPSlocLabel,
			Status:        "READY",
			ReasonSummary: summary,
			SourceRows:    it.SourceRows,
		}
	}

	rec := progressivePreviewRecord{
		PreviewID:         previewID,
		ExportID:          exp.ExportID,
		ActorID:           principal.ID,
		Pic:               principal.NIK,
		StoreCode:         principal.StoreCode,
		ExpiresAt:         prevExpires.Format(time.RFC3339),
		RecoveryExpiresAt: exp.ExpiresAt,
		CreatedAt:         now.Format(time.RFC3339),
		Counts:            counts,
		Ready:             ready,
		Remaining:         remaining,
		CorrectionID:      corrIDPtr,
		Options:           *opts,
	}
	if err := s.store.CreateOperationNX(ctx, s.previewKey(previewID), rec, time.Until(prevExpires)); err != nil {
		return nil, err
	}

	return &ProgressiveValidateOutcome{
		Preview: &model.ProgressivePreview{
			State:             "PREVIEW",
			PreviewID:         previewID,
			ExpiresAt:         prevExpires.UnixMilli(),
			RecoveryExpiresAt: expTime.UnixMilli(),
			ArticleCount:      counts.ArticleCount,
			ReadyCount:        counts.ReadyCount,
			BlankCount:        counts.BlankCount,
			InvalidCount:      counts.InvalidCount,
			DeferredCount:     counts.DeferredCount,
			SkippedCount:      counts.SkippedCount,
			OperatorCount:     counts.OperatorCount,
			RemainingCount:    counts.RemainingCount,
			Articles:          previewArticles,
		},
	}, nil
}

func (s *ProgressiveFeedbackService) saveCorrectionBundle(
	ctx context.Context,
	corrID, exportID, previewID string,
	principal model.Principal,
	recoveryExpiresAt string,
	remaining []excel.ProgressiveFeedbackRow,
	statusRows []excel.ProgressiveStatusRow,
	opts model.FeedbackOptionsSnapshot,
	requiresCommit bool,
) error {
	partRecords := make(map[string]any)
	partCount := 0
	for start := 0; start < len(remaining); start += MaxArticlesPerPart {
		end := start + MaxArticlesPerPart
		if end > len(remaining) {
			end = len(remaining)
		}
		pk := s.correctionPartKey(corrID, partCount)
		partRecords[pk] = progressiveCorrectionPartRecord{Rows: remaining[start:end]}
		partCount++
	}
	if partCount == 0 {
		partCount = 1
	}
	idxRec := progressiveCorrectionRecord{
		CorrectionID:      corrID,
		ExportID:          exportID,
		PreviewID:         previewID,
		ActorID:           principal.ID,
		StoreCode:         principal.StoreCode,
		RecoveryExpiresAt: recoveryExpiresAt,
		PartCount:         partCount,
		EditableCount:     len(remaining),
		TotalCount:        len(remaining) + len(statusRows),
		StatusRows:        statusRows,
		Options:           opts,
		RequiresCommit:    requiresCommit,
	}
	ttl := ProgressiveExportTTL
	if t, err := time.Parse(time.RFC3339, recoveryExpiresAt); err == nil {
		if d := time.Until(t); d > 0 {
			ttl = d
		}
	}
	return s.store.SaveCorrectionBundleTx(ctx, s.correctionKey(corrID), idxRec, partRecords, ttl)
}

func (s *ProgressiveFeedbackService) ConfirmRound(ctx context.Context, principal model.Principal, previewID string) (*model.ProgressiveCommitted, error) {
	var rec progressivePreviewRecord
	found, err := s.store.GetJSONKey(ctx, s.previewKey(previewID), &rec)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || rec.ActorID != principal.ID || rec.StoreCode != principal.StoreCode {
		return nil, model.Fault("NOT_FOUND")
	}
	expTime, err := time.Parse(time.RFC3339, rec.ExpiresAt)
	if err != nil || s.now().UTC().After(expTime) {
		return nil, model.Fault("PREVIEW_EXPIRED")
	}

	res, err := s.writer.CommitMany(ctx, previewID, func(pctx context.Context) ([]WritePlan, error) {
		dataRows, inputRows, tpRows, reasonRows, err := s.sheets.ReadBucketAndOptions(pctx)
		if err != nil {
			return nil, model.Fault("SERVICE_UNAVAILABLE")
		}
		snap, err := ParseBucketSource(dataRows, inputRows)
		if err != nil {
			return nil, model.Fault("SERVICE_UNAVAILABLE")
		}
		if _, err := ParseFeedbackOptions(tpRows, reasonRows); err != nil {
			return nil, model.Fault("SERVICE_UNAVAILABLE")
		}
		groupByID := make(map[string]*ArticleGroup)
		for _, g := range BuildStoreGroups(snap, principal.StoreCode) {
			groupByID[g.ID] = g
		}
		createdAt, err := FormatFeedbackCreatedAt(s.now(), s.cfg.BusinessTimezone)
		if err != nil {
			return nil, model.Fault("INTERNAL_ERROR")
		}

		plans := make([]WritePlan, 0, len(rec.Ready))
		for i, item := range rec.Ready {
			g := groupByID[item.GroupID]
			if g == nil || g.Status != "PENDING" || g.SourceVersion != item.SourceVersion {
				return nil, model.Fault("IMPORT_PREVIEW_STALE")
			}
			inputCells, err := BuildInputCells(g, g.Rows, item.Normalized, principal, createdAt)
			if err != nil {
				return nil, err
			}
			srcIDs := make([]string, len(g.Rows))
			rowIdx := make([]int, len(g.Rows))
			for j, r := range g.Rows {
				srcIDs[j] = r.ID
				rowIdx[j] = r.RowIndex
			}
			plans = append(plans, WritePlan{
				OperationID:   fmt.Sprintf("%s:%d", previewID, i),
				GroupID:       g.ID,
				ActorID:       principal.ID,
				Pic:           principal.NIK,
				CreatedAt:     createdAt,
				SourceVersion: g.SourceVersion,
				SourceIDs:     srcIDs,
				RowIndices:    rowIdx,
				PayloadHash:   item.Normalized.PayloadHash(),
				InputCells:    inputCells,
			})
		}
		return plans, nil
	}, nil)
	if err != nil {
		return nil, err
	}

	if rec.CorrectionID != nil {
		if err := s.saveCorrectionBundle(ctx, *rec.CorrectionID, rec.ExportID, previewID, principal, rec.RecoveryExpiresAt, rec.Remaining, rec.StatusRows, rec.Options, true); err != nil {
			return nil, err
		}
	}
	if s.invalidateBucket != nil {
		s.invalidateBucket(ctx)
	}

	return &model.ProgressiveCommitted{
		State:            "COMMITTED",
		PreviewID:        previewID,
		CorrectionID:     rec.CorrectionID,
		CommittedCount:   len(res.Feedbacks),
		FetchedAt:        s.now().UTC().Format(time.RFC3339),
		BusinessTimezone: s.cfg.BusinessTimezone,
		ArticleCount:     rec.Counts.ArticleCount,
		ReadyCount:       rec.Counts.ReadyCount,
		BlankCount:       rec.Counts.BlankCount,
		InvalidCount:     rec.Counts.InvalidCount,
		DeferredCount:    rec.Counts.DeferredCount,
		SkippedCount:     rec.Counts.SkippedCount,
		OperatorCount:    rec.Counts.OperatorCount,
		RemainingCount:   rec.Counts.RemainingCount,
	}, nil
}

func (s *ProgressiveFeedbackService) RoundStatus(ctx context.Context, principal model.Principal, previewID string) (*model.ProgressiveStatus, error) {
	var rec progressivePreviewRecord
	found, err := s.store.GetJSONKey(ctx, s.previewKey(previewID), &rec)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || rec.ActorID != principal.ID || rec.StoreCode != principal.StoreCode {
		return nil, model.Fault("NOT_FOUND")
	}

	insp, err := s.writer.InspectMany(ctx, InspectManyRequest{
		OperationID:   previewID,
		ExpectedCount: len(rec.Ready),
		ActorID:       principal.ID,
		Pic:           principal.NIK,
	})
	if err != nil {
		return nil, err
	}

	if insp.State == "COMMITTED" {
		return &model.ProgressiveStatus{
			State:            "COMMITTED",
			PreviewID:        previewID,
			CorrectionID:     rec.CorrectionID,
			CommittedCount:   insp.CommittedCount,
			FetchedAt:        s.now().UTC().Format(time.RFC3339),
			BusinessTimezone: s.cfg.BusinessTimezone,
			ArticleCount:     rec.Counts.ArticleCount,
			ReadyCount:       rec.Counts.ReadyCount,
			BlankCount:       rec.Counts.BlankCount,
			InvalidCount:     rec.Counts.InvalidCount,
			DeferredCount:    rec.Counts.DeferredCount,
			SkippedCount:     rec.Counts.SkippedCount,
			OperatorCount:    rec.Counts.OperatorCount,
			RemainingCount:   rec.Counts.RemainingCount,
		}, nil
	}
	return &model.ProgressiveStatus{
		State:     insp.State,
		PreviewID: previewID,
	}, nil
}

func (s *ProgressiveFeedbackService) DownloadCorrection(ctx context.Context, principal model.Principal, correctionID string) (*ProgressiveExportPackage, error) {
	if !s.sem.TryAcquire() {
		return nil, model.Fault("FILE_PROCESSING_BUSY")
	}
	defer s.sem.Release()

	var corr progressiveCorrectionRecord
	found, err := s.store.GetJSONKey(ctx, s.correctionKey(correctionID), &corr)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	if !found || corr.ActorID != principal.ID || corr.StoreCode != principal.StoreCode {
		return nil, model.Fault("NOT_FOUND")
	}

	if corr.RequiresCommit && corr.PreviewID != "" {
		var rec progressivePreviewRecord
		if pFound, _ := s.store.GetJSONKey(ctx, s.previewKey(corr.PreviewID), &rec); pFound {
			insp, err := s.writer.InspectMany(ctx, InspectManyRequest{
				OperationID:   corr.PreviewID,
				ExpectedCount: len(rec.Ready),
				ActorID:       principal.ID,
				Pic:           principal.NIK,
			})
			if err != nil || insp.State != "COMMITTED" {
				return nil, model.Fault("WRITE_UNCONFIRMED")
			}
		}
	}

	var parts [][]excel.ProgressiveFeedbackRow
	for i := 0; i < corr.PartCount; i++ {
		var part progressiveCorrectionPartRecord
		pFound, err := s.store.GetJSONKey(ctx, s.correctionPartKey(correctionID, i), &part)
		if err != nil {
			return nil, model.Fault("SERVICE_UNAVAILABLE")
		}
		if pFound && len(part.Rows) > 0 {
			parts = append(parts, part.Rows)
		}
	}

	raw, contentType, filename, err := s.buildWorkbooksAndPackage(ctx, corr.ExportID, corr.Options, parts, corr.StatusRows)
	if err != nil {
		return nil, err
	}
	return &ProgressiveExportPackage{
		Data:          raw,
		ContentType:   contentType,
		Filename:      filename,
		ExportCount:   corr.TotalCount,
		EditableCount: corr.EditableCount,
		OperatorCount: corr.OperatorCount,
		PartCount:     corr.PartCount,
	}, nil
}

func toFeedbackRowWithError(vals [15]string, errText string) excel.ProgressiveFeedbackRow {
	return excel.ProgressiveFeedbackRow{
		ID:            vals[0],
		StoreCode:     vals[1],
		Batch:         vals[2],
		SKU:           vals[3],
		SKUName:       vals[4],
		QtyIncomplete: vals[5],
		Occurrence:    vals[6],
		TPSloc:        vals[7],
		QtyTP:         vals[8],
		ArticleDoc:    vals[9],
		NotTPReason:   vals[10],
		Receipt:       vals[11],
		PrevDest:      vals[12],
		PrevDoc:       vals[13],
		DetailReason:  vals[14],
		ErrorText:     errText,
	}
}
