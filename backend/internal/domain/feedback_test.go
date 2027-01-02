package domain

import (
	"context"
	"strings"
	"testing"
	"time"

	"bucket-list/backend/internal/model"
)

type fakeFeedbackWriter struct {
	calls int
	err   error
	res   *CommitResult
}

func (w *fakeFeedbackWriter) Commit(ctx context.Context, prepareFn func(ctx context.Context) (*WritePlan, error)) (*CommitResult, error) {
	w.calls++
	if w.err != nil {
		return nil, w.err
	}
	plan, err := prepareFn(ctx)
	if err != nil {
		return nil, err
	}
	if w.res != nil {
		return w.res, nil
	}
	return &CommitResult{
		Feedback: ToFeedbackView(inputRowFromCells(plan.InputCells)),
	}, nil
}

func testTPAndReasonRows() ([][]string, [][]string) {
	tp := [][]string{
		{"id", "TP Sloc"},
		{"1", "Tidak di TP"},
		{"2", "1001 (Barang Rusak/ADF)"},
		{"3", "1009 (Barang Cycle count)"},
		{"4", "1018 (Pesanan Customer)"},
	}
	reason := [][]string{
		{"id", "Tidak di TP List"},
		{"1", "Product ditemukan di gudang"},
		{"6", "Sudah terjual"},
		{"8", "Sudah di TP sebelumnya"},
		{"16", "Lainnya"},
	}
	return tp, reason
}

func TestParseFeedbackOptions(t *testing.T) {
	tp, reason := testTPAndReasonRows()
	opts, err := ParseFeedbackOptions(tp, reason)
	if err != nil {
		t.Fatalf("ParseFeedbackOptions error: %v", err)
	}
	if len(opts.TPSlocs) != 4 || opts.TPSlocs[0].Kind != "NOT_TP" || opts.TPSlocs[1].Kind != "TP" {
		t.Fatalf("unexpected TP options: %+v", opts.TPSlocs)
	}
	if len(opts.Reasons) != 4 || opts.Reasons[1].Kind != "SOLD" || opts.Reasons[2].Kind != "PREVIOUS_TP" || opts.Reasons[3].Kind != "OTHER" {
		t.Fatalf("unexpected Reason options: %+v", opts.Reasons)
	}

	// Reject unknown TP label
	badTP := [][]string{{"id", "TP Sloc"}, {"1", "Tidak di TP"}, {"2", "9999 (Unknown)"}}
	if _, err := ParseFeedbackOptions(badTP, reason); err == nil {
		t.Fatalf("expected unknown TP label rejected")
	}

	// Reject duplicate TP id
	dupTP := [][]string{{"id", "TP Sloc"}, {"1", "Tidak di TP"}, {"1", "1001 (Barang Rusak/ADF)"}}
	if _, err := ParseFeedbackOptions(dupTP, reason); err == nil {
		t.Fatalf("expected duplicate TP id rejected")
	}
}

func TestValidateFeedbackBodyBranches(t *testing.T) {
	tp, reason := testTPAndReasonRows()
	opts, err := ParseFeedbackOptions(tp, reason)
	if err != nil {
		t.Fatalf("opts error: %v", err)
	}

	// Valid TP branch
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion:   strings.Repeat("a", 64),
		TPSlocID:        "2",
		QtyTP:           "5",
		ArticleDocument: "000123",
	}, opts); err != nil {
		t.Fatalf("expected valid TP branch, got %v", err)
	}
	// TP branch forbids reasonId
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion:   strings.Repeat("a", 64),
		TPSlocID:        "2",
		QtyTP:           "5",
		ArticleDocument: "DOC1",
		ReasonID:        "1",
	}, opts); err == nil {
		t.Fatalf("expected TP with reasonId rejected")
	}

	// NOT_TP + SOLD requires receipt
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "6",
	}, opts); err == nil {
		t.Fatalf("expected SOLD without receipt rejected")
	}
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "6",
		Receipt:       "RCP-001",
	}, opts); err != nil {
		t.Fatalf("expected valid SOLD branch, got %v", err)
	}

	// NOT_TP + PREVIOUS_TP requires previousDestination + previousDocument
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "8",
		PreviousDest:  "DC",
	}, opts); err == nil {
		t.Fatalf("expected PREVIOUS_TP missing previousDocument rejected")
	}
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion:    strings.Repeat("a", 64),
		TPSlocID:         "1",
		ReasonID:         "8",
		PreviousDest:     "DC",
		PreviousDocument: "DOC-TP-001",
	}, opts); err != nil {
		t.Fatalf("expected valid PREVIOUS_TP branch, got %v", err)
	}

	// NOT_TP + OTHER requires detailReason
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "16",
	}, opts); err == nil {
		t.Fatalf("expected OTHER missing detailReason rejected")
	}
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "16",
		DetailReason:  "Keterangan tambahan",
	}, opts); err != nil {
		t.Fatalf("expected valid OTHER branch, got %v", err)
	}

	// NOT_TP + GENERAL allows empty detailReason, forbids TP fields
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "1",
	}, opts); err != nil {
		t.Fatalf("expected valid GENERAL branch, got %v", err)
	}
	if _, err := ValidateFeedbackBody(model.SubmitFeedbackRequest{
		SourceVersion: strings.Repeat("a", 64),
		TPSlocID:      "1",
		ReasonID:      "1",
		QtyTP:         "1",
	}, opts); err == nil {
		t.Fatalf("expected GENERAL with qtyTp rejected")
	}
}

func TestFormatFeedbackCreatedAtAndBuildInputCells(t *testing.T) {
	ts := time.Date(2026, 12, 5, 2, 5, 9, 0, time.UTC)
	got, err := FormatFeedbackCreatedAt(ts, "Asia/Jakarta")
	if err != nil || got != "12/5/2026 9:05:09" {
		t.Fatalf("expected 12/5/2026 9:05:09, got %q err=%v", got, err)
	}

	rows := []model.BucketDataRow{
		{ID: "20", KeyD: "KD-20", InvoiceNo: "INV-20", Reason: "R2", QtyIncomplete: "1.5", Batch: "Batch : 23-11-2026", StoreCode: "S1", SKU: "SKU1", SKUName: "Item 1"},
		{ID: "10", KeyD: "KD-10", InvoiceNo: "INV-10", Reason: "R1", QtyIncomplete: "0.5", Batch: "Batch : 23-11-2026", StoreCode: "S1", SKU: "SKU1", SKUName: "Item 1"},
	}
	group := &ArticleGroup{
		ID:        "S1:SKU1:23-11-2026",
		StoreCode: "S1",
		SKU:       "SKU1",
		SKUName:   "Item 1",
		Batch:     "Batch : 23-11-2026",
		Rows:      rows,
	}
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1"}
	norm := NormalizedFeedback{
		TPSlocLabel:     "1001 (Barang Rusak/ADF)",
		QtyTP:           "2",
		ArticleDocument: "DOC-99",
	}
	cells, err := BuildInputCells(group, rows, norm, principal, got)
	if err != nil {
		t.Fatalf("BuildInputCells error: %v", err)
	}
	if len(cells) != 20 {
		t.Fatalf("expected 20 cells, got %d", len(cells))
	}
	if cells[1] != "KD-10" || cells[5] != "INV-10" || cells[9] != "R1" {
		t.Fatalf("expected min-ID row (10) selected for legacy fields, got key=%q inv=%q reason=%q", cells[1], cells[5], cells[9])
	}
	if cells[3] != "Not Done" || cells[8] != "2" || cells[18] != "1001" || cells[19] != "12/5/2026 9:05:09" {
		t.Fatalf("unexpected cells: status=%q qty=%q pic=%q createdAt=%q", cells[3], cells[8], cells[18], cells[19])
	}
}

func TestFeedbackServiceSubmitGuards(t *testing.T) {
	cfg, store := newTestDomainStore(t)
	tp, reason := testTPAndReasonRows()
	sheetsMock := &fakeDomainSheets{
		tpRows:     tp,
		reasonRows: reason,
		dataRows: [][]string{
			DataHeaders,
			makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Alpha", "Kosong", "1", "Not Done", "S1:SKU1:24-11-2026", "Batch : 24-11-2026", "KD-1", ""),
			makeDataRow("2", "11/21/2026 11:00:00", "S1", "Store 1", "INV-2", "SKU2", "Beta", "Kosong", "1", "Done", "S1:SKU2:24-11-2026", "Batch : 24-11-2026", "KD-2", "NO"),
			makeDataRow("3", "11/21/2026 12:00:00", "S1", "Store 1", "INV-3", "SKU3", "Gamma", "Kosong", "1", "Not Done", "S1:SKU3:24-11-2026", "Batch : 24-11-2026", "KD-3", "NO"),
		},
		inputRows: [][]string{
			InputHeaders,
			makeInputRow("S1:SKU2:24-11-2026", "KD-2", "Batch : 24-11-2026", "Not Done", "S1", "SKU2", "Beta", "1001 (Barang Rusak/ADF)"),
		},
	}
	bucketLoader := NewCachedBucketLoader(cfg, store, sheetsMock)
	optsLoader := NewCachedOptionsLoader(cfg, store, sheetsMock)
	writer := &fakeFeedbackWriter{}
	svc := NewFeedbackService(cfg, bucketLoader, optsLoader, writer)
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1"}

	// Seed bucket cache to verify invalidation after successful submit
	snap, err := bucketLoader.Load(context.Background())
	if err != nil {
		t.Fatalf("seed cache error: %v", err)
	}
	var validVersion string
	for _, g := range BuildStoreGroups(snap, "S1") {
		if g.ID == "S1:SKU1:24-11-2026" {
			validVersion = g.SourceVersion
		}
	}

	// DONE -> FEEDBACK_EXISTS
	_, err = svc.Submit(context.Background(), principal, "S1:SKU2:24-11-2026", model.SubmitFeedbackRequest{
		SourceVersion:   strings.Repeat("a", 64),
		TPSlocID:        "2",
		QtyTP:           "1",
		ArticleDocument: "DOC",
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "FEEDBACK_EXISTS" {
		t.Fatalf("expected FEEDBACK_EXISTS, got %v", err)
	}

	// REVIEW -> REVIEW_REQUIRED
	_, err = svc.Submit(context.Background(), principal, "S1:SKU3:24-11-2026", model.SubmitFeedbackRequest{
		SourceVersion:   strings.Repeat("a", 64),
		TPSlocID:        "2",
		QtyTP:           "1",
		ArticleDocument: "DOC",
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "REVIEW_REQUIRED" {
		t.Fatalf("expected REVIEW_REQUIRED, got %v", err)
	}

	// Stale sourceVersion -> SOURCE_CHANGED
	_, err = svc.Submit(context.Background(), principal, "S1:SKU1:24-11-2026", model.SubmitFeedbackRequest{
		SourceVersion:   strings.Repeat("b", 64),
		TPSlocID:        "2",
		QtyTP:           "1",
		ArticleDocument: "DOC",
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "SOURCE_CHANGED" {
		t.Fatalf("expected SOURCE_CHANGED, got %v", err)
	}

	// Valid submit calls writer once and invalidates bucket cache
	res, err := svc.Submit(context.Background(), principal, "S1:SKU1:24-11-2026", model.SubmitFeedbackRequest{
		SourceVersion:   validVersion,
		TPSlocID:        "2",
		QtyTP:           "1",
		ArticleDocument: "DOC-1",
	})
	if err != nil || res == nil || res.Feedback == nil {
		t.Fatalf("expected submit success, got %+v err=%v", res, err)
	}
	if writer.calls != 4 {
		t.Fatalf("expected writer invoked on valid + 3 in-lock checks, got %d", writer.calls)
	}
	var cached model.BucketSnapshot
	found, _ := store.GetJSON(context.Background(), cfg.RedisKey("cache", "bucket-source"), &cached)
	if found {
		t.Fatalf("expected bucket-source cache invalidated after submit")
	}
}
