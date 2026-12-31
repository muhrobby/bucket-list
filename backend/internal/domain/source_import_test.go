package domain

import (
	"context"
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
)

type sourceImportSheetsMock struct {
	dataRows [][]string
	appended [][]string
	failApp  bool
}

func (m *sourceImportSheetsMock) ReadMasterAuth(context.Context) ([][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil
}
func (m *sourceImportSheetsMock) ReadBucketSource(context.Context) ([][]string, [][]string, error) {
	return cloneMatrix(m.dataRows), nil, nil
}
func (m *sourceImportSheetsMock) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	return nil, nil, nil
}
func (m *sourceImportSheetsMock) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil, nil
}
func (m *sourceImportSheetsMock) ReadAuditJournal(context.Context) ([][]string, error) {
	return nil, nil
}
func (m *sourceImportSheetsMock) GetSpreadsheetSheetIDs(context.Context) (map[string]int64, error) {
	return nil, nil
}
func (m *sourceImportSheetsMock) BatchUpdate(context.Context, any) error { return nil }
func (m *sourceImportSheetsMock) ReadSourceDataRows(context.Context) ([][]string, error) {
	return cloneMatrix(m.dataRows), nil
}
func (m *sourceImportSheetsMock) AppendSourceDataRows(_ context.Context, rows [][]string) error {
	if m.failApp {
		return model.Fault("SERVICE_UNAVAILABLE")
	}
	m.appended = append(m.appended, rows...)
	m.dataRows = append(m.dataRows, rows...)
	return nil
}

// Wrap with google.SheetsClient signature cleanly.
type sourceImportClientAdapter struct {
	*statefulWriterSheets
	failAppend bool
	appended   [][]string
}

func (a *sourceImportClientAdapter) AppendSourceDataRows(_ context.Context, rows [][]string) error {
	if a.failAppend {
		return model.Fault("SERVICE_UNAVAILABLE")
	}
	a.appended = append(a.appended, rows...)
	a.dataRows = append(a.dataRows, rows...)
	return nil
}

func newSourceImportTestEnv(t *testing.T, existing [][]string) (*SourceImportService, *sourceImportClientAdapter, *atomic.Int32) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		RedisKeyPrefix:   "bucket-list:",
		BusinessTimezone: "Asia/Jakarta",
		BusinessLocation: time.FixedZone("WIB", 7*3600),
		BucketSheets: config.BucketSheetsConfig{
			SpreadsheetID: "b1",
			DataSheet:     "Bucket List Data",
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	store := storage.NewStoreWithClient(cfg, client)
	adapter := &sourceImportClientAdapter{
		statefulWriterSheets: &statefulWriterSheets{
			dataRows: existing,
		},
	}
	var invalidated atomic.Int32
	svc := NewSourceImportService(cfg, adapter, store, excel.NewSemaphore(2), func(context.Context) {
		invalidated.Add(1)
	})
	return svc, adapter, &invalidated
}

func TestSourceImportPreviewRedactionAndConfirm(t *testing.T) {
	existing := [][]string{
		DataHeaders,
		makeDataRow("1", "11/20/2026 08:00:00", "S1", "Store 1", "INV-1", "SKU1", "Alpha", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "S1SKU111/20/2026 08:00:00", ""),
	}
	svc, adapter, invalidated := newSourceImportTestEnv(t, existing)
	principal := model.Principal{ID: "admin-1", NIK: "9001", Name: "Admin", RoleID: "1", StoreCode: "HO", SessionID: "sess-1"}

	csvData := strings.Join(excel.SourceHeaders, ",") + "\n" +
		"11/21/2026 10:15:30,11/20/2026 09:00:00,BU1,Online,0012,Store 12,INV-2,000987,Bolt M6,Kosong,99999,2\n"

	preview, err := svc.Preview(context.Background(), principal, []byte(csvData))
	if err != nil {
		t.Fatalf("Preview error: %v", err)
	}
	if !preview.CanConfirm || preview.Fresh != 1 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	// Total Unrealized Sales MUST be redacted in public preview response.
	if preview.Rows[0].Values[10] != "" {
		t.Fatalf("expected values[10] redacted in public preview, got %q", preview.Rows[0].Values[10])
	}

	queued, err := svc.Status(context.Background(), principal, preview.PreviewID)
	if err != nil || queued.Phase != "queued" || queued.CompletedSteps != 0 {
		t.Fatalf("expected owner-bound queued status before confirm, got %+v err=%v", queued, err)
	}
	otherQueued := principal
	otherQueued.SessionID = "another-session"
	if _, err := svc.Status(context.Background(), otherQueued, preview.PreviewID); err == nil {
		t.Fatal("queued status must not be accessible to another session")
	}

	// Confirm appends 20 columns with Key D seconds zeroed and invalidates cache.
	receipt, err := svc.Confirm(context.Background(), principal, preview.PreviewID)
	if err != nil {
		t.Fatalf("Confirm error: %v", err)
	}
	if receipt.Inserted != 1 || receipt.Batch == "" {
		t.Fatalf("unexpected receipt: %+v", receipt)
	}
	if len(adapter.appended) != 1 || len(adapter.appended[0]) != 20 {
		t.Fatalf("expected 1 row x 20 cols appended, got %+v", adapter.appended)
	}
	if adapter.appended[0][11] != "99999" {
		t.Fatalf("expected full Total Unrealized Sales written to sheet, got %q", adapter.appended[0][11])
	}
	if adapter.appended[0][18] != "001200098711/21/2026 10:15:00" {
		t.Fatalf("unexpected Key D formula result: %q", adapter.appended[0][18])
	}
	if invalidated.Load() != 1 {
		t.Fatalf("expected bucket cache invalidated once, got %d", invalidated.Load())
	}

	// Status 4-phase committed
	st, err := svc.Status(context.Background(), principal, preview.PreviewID)
	if err != nil || st.CompletedSteps != 4 || st.TotalSteps != 4 || st.Phase != "committed" || st.Receipt == nil {
		t.Fatalf("unexpected status: %+v err=%v", st, err)
	}

	// Wrong session cannot read status
	other := principal
	other.SessionID = "sess-2"
	if _, err := svc.Status(context.Background(), other, preview.PreviewID); err == nil {
		t.Fatal("expected NOT_FOUND for wrong session")
	}
}

func TestSourceImportHistoryGapAndFailedAppend(t *testing.T) {
	// Gap in column A blocks confirm
	gapped := [][]string{
		DataHeaders,
		{"", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""},
		makeDataRow("2", "11/20/2026 08:00:00", "S1", "Store 1", "INV-1", "SKU1", "Alpha", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "S1SKU111/20/2026 08:00:00", ""),
	}
	svc, _, _ := newSourceImportTestEnv(t, gapped)
	principal := model.Principal{ID: "admin-1", NIK: "9001", Name: "Admin", RoleID: "1", StoreCode: "HO", SessionID: "sess-1"}
	csvData := strings.Join(excel.SourceHeaders, ",") + "\n" +
		"11/21/2026 10:15:30,11/20/2026 09:00:00,BU1,Online,0012,Store 12,INV-2,000987,Bolt M6,Kosong,100,1\n"

	preview, err := svc.Preview(context.Background(), principal, []byte(csvData))
	if err != nil {
		t.Fatalf("Preview error: %v", err)
	}
	if preview.CanConfirm || len(preview.HistoryIssues) == 0 {
		t.Fatalf("expected history gap to block canConfirm, got %+v", preview)
	}

	// Failed append persists phase=unconfirmed and returns WRITE_UNCONFIRMED
	cleanSvc, cleanAdapter, _ := newSourceImportTestEnv(t, [][]string{DataHeaders})
	cleanAdapter.failAppend = true
	p2, err := cleanSvc.Preview(context.Background(), principal, []byte(csvData))
	if err != nil || !p2.CanConfirm {
		t.Fatalf("preview 2 error: %v %+v", err, p2)
	}
	_, err = cleanSvc.Confirm(context.Background(), principal, p2.PreviewID)
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "WRITE_UNCONFIRMED" {
		t.Fatalf("expected WRITE_UNCONFIRMED, got %v", err)
	}
	st, err := cleanSvc.Status(context.Background(), principal, p2.PreviewID)
	if err != nil || st.Phase != "unconfirmed" || st.CompletedSteps != 3 {
		t.Fatalf("expected unconfirmed status at step 3, got %+v err=%v", st, err)
	}
}
