package domain

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"github.com/xuri/excelize/v2"
)

func newProgressiveTestEnv(t *testing.T, count int, extraRowsPerSKU int) (*ProgressiveFeedbackService, *statefulWriterSheets, *excel.Semaphore, *atomic.Int32) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		RedisKeyPrefix:   "bucket-list:",
		BusinessTimezone: "Asia/Jakarta",
		BusinessLocation: time.FixedZone("WIB", 7*3600),
		BucketSheets: config.BucketSheetsConfig{
			SpreadsheetID: "b1",
			DataSheet:     "Bucket List Data",
			InputSheet:    "Bucket List Input",
			TPSheet:       "TP",
			ReasonSheet:   "Reason",
			AuditSheet:    "Bucket List Audit",
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	store := storage.NewStoreWithClient(cfg, client)

	tp, reason := testTPAndReasonRows()
	sh := &statefulWriterSheets{
		sheetIDs: map[string]int64{
			"Bucket List Data":  1,
			"Bucket List Input": 2,
			"Bucket List Audit": 3,
		},
		dataRows:  [][]string{DataHeaders},
		inputRows: [][]string{InputHeaders},
		auditRows: [][]string{AuditHeaders},
	}
	idCounter := 1
	for i := 0; i < count; i++ {
		sku := fmt.Sprintf("SKU%04d", i+1)
		gid := fmt.Sprintf("S1:%s:24-11-2026", sku)
		rows := 1
		if i == 0 && extraRowsPerSKU > 0 {
			rows = extraRowsPerSKU
		}
		for j := 0; j < rows; j++ {
			id := fmt.Sprintf("R%06d", idCounter)
			idCounter++
			kd := fmt.Sprintf("KD%06d", idCounter)
			sh.dataRows = append(sh.dataRows, makeDataRow(
				id, "11/21/2026 10:00:00", "S1", "Store 1",
				fmt.Sprintf("INV-%d-%d", i+1, j+1), sku, fmt.Sprintf("Article %d", i+1),
				"Kosong", "1", "Not Done", gid, "Batch : 24-11-2026", kd, "",
			))
		}
	}

	wrapped := &progressiveSheetsWrapper{statefulWriterSheets: sh, tpRows: tp, reasonRows: reason}
	writer := NewSheetsFeedbackWriter(cfg, wrapped, store)
	sem := excel.NewSemaphore(2)
	var invalidated atomic.Int32
	svc := NewProgressiveFeedbackService(cfg, wrapped, store, writer, sem, func(context.Context) {
		invalidated.Add(1)
	})
	return svc, sh, sem, &invalidated
}

type progressiveSheetsWrapper struct {
	*statefulWriterSheets
	tpRows     [][]string
	reasonRows [][]string
}

func (w *progressiveSheetsWrapper) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	return cloneMatrix(w.tpRows), cloneMatrix(w.reasonRows), nil
}

func (w *progressiveSheetsWrapper) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	return cloneMatrix(w.dataRows), cloneMatrix(w.inputRows), cloneMatrix(w.tpRows), cloneMatrix(w.reasonRows), nil
}

func fillWorkbookRows(t *testing.T, xlsxBytes []byte, fillCount int) []byte {
	t.Helper()
	f, err := excelize.OpenReader(bytes.NewReader(xlsxBytes))
	if err != nil {
		t.Fatalf("open xlsx: %v", err)
	}
	defer func() { _ = f.Close() }()
	for i := 0; i < fillCount; i++ {
		rn := i + 2
		_ = f.SetCellStr(excel.SheetFeedback, fmt.Sprintf("H%d", rn), "1001 (Barang Rusak/ADF)")
		_ = f.SetCellStr(excel.SheetFeedback, fmt.Sprintf("I%d", rn), "1")
		_ = f.SetCellStr(excel.SheetFeedback, fmt.Sprintf("J%d", rn), fmt.Sprintf("DOC-%03d", i+1))
	}
	var out bytes.Buffer
	if err := f.Write(&out); err != nil {
		t.Fatalf("write xlsx: %v", err)
	}
	return out.Bytes()
}

func TestProgressiveExportAllSingleAndMultiPart(t *testing.T) {
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}

	// 0 articles -> NO_STORE_ARTICLES
	emptySvc, _, _, _ := newProgressiveTestEnv(t, 0, 0)
	if _, err := emptySvc.ExportAll(context.Background(), principal); err == nil {
		t.Fatal("expected NO_STORE_ARTICLES")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "NO_STORE_ARTICLES" {
		t.Fatalf("expected NO_STORE_ARTICLES, got %v", err)
	}

	// 1 article with >500 source rows -> operatorCount == 1, editableCount == 0
	opSvc, _, _, _ := newProgressiveTestEnv(t, 1, 501)
	pkg, err := opSvc.ExportAll(context.Background(), principal)
	if err != nil {
		t.Fatalf("ExportAll operator article error: %v", err)
	}
	if pkg.OperatorCount != 1 || pkg.EditableCount != 0 || pkg.PartCount != 1 {
		t.Fatalf("unexpected operator export counts: %+v", pkg)
	}

	// Semaphore full -> FILE_PROCESSING_BUSY
	_, _, sem, _ := newProgressiveTestEnv(t, 2, 0)
	sem.TryAcquire()
	sem.TryAcquire()
	busySvc, _, _, _ := newProgressiveTestEnv(t, 2, 0)
	busySvc.sem = sem
	if _, err := busySvc.ExportAll(context.Background(), principal); err == nil {
		t.Fatal("expected FILE_PROCESSING_BUSY")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "FILE_PROCESSING_BUSY" {
		t.Fatalf("expected FILE_PROCESSING_BUSY, got %v", err)
	}

	// 260 editable articles -> 2-part ZIP
	multiSvc, _, _, _ := newProgressiveTestEnv(t, 260, 0)
	multiPkg, err := multiSvc.ExportAll(context.Background(), principal)
	if err != nil {
		t.Fatalf("ExportAll multi-part error: %v", err)
	}
	if multiPkg.PartCount != 2 || multiPkg.Filename != "feedback-toko.zip" || multiPkg.ContentType != "application/zip" {
		t.Fatalf("unexpected multi-part pkg: part=%d file=%q type=%q", multiPkg.PartCount, multiPkg.Filename, multiPkg.ContentType)
	}
	zr, err := zip.NewReader(bytes.NewReader(multiPkg.Data), int64(len(multiPkg.Data)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("expected valid 2-file zip, got len=%d err=%v", len(zr.File), err)
	}
}

func TestProgressiveValidateConfirmCorrectionAndStatus(t *testing.T) {
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}
	otherPrincipal := model.Principal{ID: "u2", NIK: "1002", Name: "Budi", RoleID: "3", StoreCode: "S2", StoreName: "Store 2"}

	// 150 editable articles: fill 120 valid -> ready=100, deferred=20, blank=30, remaining=50
	svc, _, _, invalidated := newProgressiveTestEnv(t, 150, 0)
	pkg, err := svc.ExportAll(context.Background(), principal)
	if err != nil {
		t.Fatalf("ExportAll error: %v", err)
	}
	if pkg.PartCount != 1 || pkg.Filename != "feedback-toko.xlsx" {
		t.Fatalf("expected single xlsx, got %+v", pkg)
	}

	// All blank -> NO_WRITE with correctionId
	noWriteOut, err := svc.ValidateAll(context.Background(), principal, pkg.Data)
	if err != nil || noWriteOut.NoWrite == nil {
		t.Fatalf("expected NO_WRITE, got out=%+v err=%v", noWriteOut, err)
	}
	if noWriteOut.NoWrite.Counts.BlankCount != 150 || noWriteOut.NoWrite.CorrectionID == nil {
		t.Fatalf("unexpected NO_WRITE counts: %+v", noWriteOut.NoWrite)
	}

	// Wrong owner cannot validate another user's export
	if _, err := svc.ValidateAll(context.Background(), otherPrincipal, pkg.Data); err == nil {
		t.Fatal("expected NOT_FOUND for wrong owner")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "NOT_FOUND" {
		t.Fatalf("expected NOT_FOUND, got %v", err)
	}

	// Fill 120 valid rows -> PREVIEW (ready=100, deferred=20, blank=30, remaining=50)
	filled := fillWorkbookRows(t, pkg.Data, 120)
	out, err := svc.ValidateAll(context.Background(), principal, filled)
	if err != nil || out.Preview == nil {
		t.Fatalf("expected PREVIEW, got out=%+v err=%v", out, err)
	}
	c := out.Preview.Counts
	if c.ReadyCount != 100 || c.DeferredCount != 20 || c.BlankCount != 30 || c.RemainingCount != 50 {
		t.Fatalf("unexpected preview counts: %+v", c)
	}
	if c.ArticleCount != c.ReadyCount+c.BlankCount+c.InvalidCount+c.DeferredCount+c.SkippedCount {
		t.Fatalf("count invariant broken: %+v", c)
	}

	// Status before confirm -> NOT_COMMITTED
	st, err := svc.RoundStatus(context.Background(), principal, out.Preview.PreviewID)
	if err != nil || st.State != "NOT_COMMITTED" {
		t.Fatalf("expected NOT_COMMITTED before confirm, got %+v err=%v", st, err)
	}

	// Confirm round 1
	committed, err := svc.ConfirmRound(context.Background(), principal, out.Preview.PreviewID)
	if err != nil {
		t.Fatalf("ConfirmRound error: %v", err)
	}
	if committed.State != "COMMITTED" || committed.CommittedCount != 100 || committed.CorrectionID == nil {
		t.Fatalf("unexpected committed receipt: %+v", committed)
	}
	if invalidated.Load() != 1 {
		t.Fatalf("expected bucket cache invalidated once, got %d", invalidated.Load())
	}

	// Status after confirm -> COMMITTED
	st, err = svc.RoundStatus(context.Background(), principal, out.Preview.PreviewID)
	if err != nil || st.State != "COMMITTED" || st.CommittedCount != 100 {
		t.Fatalf("expected COMMITTED status, got %+v err=%v", st, err)
	}

	// Download correction workbook for remaining 50 articles
	corrPkg, err := svc.DownloadCorrection(context.Background(), principal, *committed.CorrectionID)
	if err != nil {
		t.Fatalf("DownloadCorrection error: %v", err)
	}
	if corrPkg.EditableCount != 50 || corrPkg.PartCount != 1 {
		t.Fatalf("unexpected correction package counts: %+v", corrPkg)
	}
	if !strings.HasSuffix(corrPkg.Filename, ".xlsx") {
		t.Fatalf("expected xlsx correction filename, got %q", corrPkg.Filename)
	}

	// Round 2: fill remaining 50 rows and confirm -> correctionId nil!
	filled2 := fillWorkbookRows(t, corrPkg.Data, 50)
	out2, err := svc.ValidateAll(context.Background(), principal, filled2)
	if err != nil || out2.Preview == nil {
		t.Fatalf("round 2 validate error: %v out=%+v", err, out2)
	}
	committed2, err := svc.ConfirmRound(context.Background(), principal, out2.Preview.PreviewID)
	if err != nil {
		t.Fatalf("round 2 confirm error: %v", err)
	}
	if committed2.CommittedCount != 50 || committed2.CorrectionID != nil {
		t.Fatalf("expected final round with nil correctionId, got %+v", committed2)
	}
}
