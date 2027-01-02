package domain

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"google.golang.org/api/sheets/v4"
)

type fakeDomainSheets struct {
	mu          sync.Mutex
	readCount   atomic.Int32
	dataRows    [][]string
	inputRows   [][]string
	tpRows      [][]string
	reasonRows  [][]string
	auditRows   [][]string
	delay       time.Duration
	readErr     error
	sheetIDs    map[string]int64
	batchUpdate func(ctx context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error
}

func (f *fakeDomainSheets) ReadMasterAuth(context.Context) ([][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil
}
func (f *fakeDomainSheets) ReadBucketSource(ctx context.Context) ([][]string, [][]string, error) {
	f.readCount.Add(1)
	if f.delay > 0 {
		time.Sleep(f.delay)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.readErr != nil {
		return nil, nil, f.readErr
	}
	return f.dataRows, f.inputRows, nil
}
func (f *fakeDomainSheets) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tpRows, f.reasonRows, f.readErr
}
func (f *fakeDomainSheets) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	f.readCount.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.dataRows, f.inputRows, f.tpRows, f.reasonRows, f.readErr
}
func (f *fakeDomainSheets) ReadAuditJournal(context.Context) ([][]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.auditRows, f.readErr
}
func (f *fakeDomainSheets) GetSpreadsheetSheetIDs(context.Context) (map[string]int64, error) {
	return f.sheetIDs, f.readErr
}
func (f *fakeDomainSheets) BatchUpdate(ctx context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error {
	if f.batchUpdate != nil {
		return f.batchUpdate(ctx, req)
	}
	return nil
}
func (f *fakeDomainSheets) ReadSourceDataRows(context.Context) ([][]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.dataRows, f.readErr
}
func (f *fakeDomainSheets) AppendSourceDataRows(context.Context, [][]string) error { return nil }

func makeDataRow(id, incompleteDate, storeCode, storeName, invoiceNo, sku, skuName, reason, qty, status, groupID, batch, keyD, downloadStatus string) []string {
	return []string{
		id, incompleteDate, "11/20/2026 09:00:00", "BU1", "Ace Online",
		storeCode, storeName, invoiceNo, sku, skuName, reason, "1000", qty,
		status, "11/23/2026 08:00:00", "admin", groupID, batch, keyD, downloadStatus,
	}
}

func makeInputRow(id, key, batch, workStatus, store, sku, skuName, tpSloc string) []string {
	return []string{
		id, key, batch, workStatus, store, "INV-1", sku, skuName, "1", "Stok kosong",
		tpSloc, "1", "DOC-1", "", "", "", "", "", "1001", "11/23/2026 10:00:00",
	}
}

func newTestDomainStore(t *testing.T) (*config.Config, *storage.Store) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		RedisKeyPrefix:   "bucket-list:",
		BusinessTimezone: "Asia/Jakarta",
		BusinessLocation: time.FixedZone("WIB", 7*3600),
		RedisTTL: config.RedisTTLConfig{
			Bucket:  30 * time.Second,
			Options: 5 * time.Minute,
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return cfg, storage.NewStoreWithClient(cfg, client)
}

func TestSourceVersionMatchesJS(t *testing.T) {
	rows := []model.BucketDataRow{
		{
			ID: "b", KeyD: "KD-2", GroupID: "S1:SKU1:23-11-2026", StoreCode: "S1", SKU: "SKU1",
			SKUName: "Bolt & Nut <M6> > 5mm", StoreName: "Store 1", Batch: "Batch : 23-11-2026",
			InvoiceNo: "INV-2", InvoiceDate: "11/20/2026 09:00:00", IncompleteDate: "11/21/2026 10:00:00",
			Channel: "Online", Reason: "Kosong", QtyIncomplete: "2", SourceStatus: "Not Done", DownloadStatus: "",
		},
		{
			ID: "a", KeyD: "KD-1", GroupID: "S1:SKU1:23-11-2026", StoreCode: "S1", SKU: "SKU1",
			SKUName: "Bolt & Nut <M6> > 5mm", StoreName: "Store 1", Batch: "Batch : 23-11-2026",
			InvoiceNo: "INV-1", InvoiceDate: "11/20/2026 09:00:00", IncompleteDate: "11/21/2026 09:00:00",
			Channel: "Online", Reason: "Kosong", QtyIncomplete: "1", SourceStatus: "Not Done", DownloadStatus: "",
		},
	}
	got := SourceVersion(rows)

	// Reference JSON.stringify parity: sorted by ID asc, no HTML escaping, no trailing newline.
	expectedRaw := `[["a","KD-1","S1:SKU1:23-11-2026","S1","SKU1","Bolt & Nut <M6> > 5mm","Store 1","Batch : 23-11-2026","INV-1","11/20/2026 09:00:00","11/21/2026 09:00:00","Online","Kosong","1","Not Done",""],["b","KD-2","S1:SKU1:23-11-2026","S1","SKU1","Bolt & Nut <M6> > 5mm","Store 1","Batch : 23-11-2026","INV-2","11/20/2026 09:00:00","11/21/2026 10:00:00","Online","Kosong","2","Not Done",""]]`
	if !json.Valid([]byte(expectedRaw)) {
		t.Fatal("invalid expected json")
	}
	sum := sha256.Sum256([]byte(expectedRaw))
	want := hex.EncodeToString(sum[:])
	if got != want {
		t.Fatalf("SourceVersion mismatch:\ngot:  %s\nwant: %s", got, want)
	}
}

func TestSumDecimalsArbitraryPrecision(t *testing.T) {
	if got := SumDecimals([]string{"0.1", "0.2", "1.70"}); got != "2" {
		t.Fatalf("expected 2, got %q", got)
	}
	if got := SumDecimals([]string{"1.25", "2.500"}); got != "3.75" {
		t.Fatalf("expected 3.75, got %q", got)
	}
	if got := SumDecimals([]string{"100000000000000000000.0001", "0.0009"}); got != "100000000000000000000.001" {
		t.Fatalf("unexpected big decimal sum: %q", got)
	}
}

func TestParseBucketSourceValidation(t *testing.T) {
	data := [][]string{
		DataHeaders,
		makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-1", ""),
	}
	input := [][]string{InputHeaders}

	snap, err := ParseBucketSource(data, input)
	if err != nil || len(snap.DataRows) != 1 {
		t.Fatalf("expected valid snapshot, got %+v err=%v", snap, err)
	}

	// Duplicate ID rejected
	dupID := [][]string{
		DataHeaders,
		makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-1", ""),
		makeDataRow("1", "11/21/2026 11:00:00", "S1", "Store 1", "INV-2", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-2", ""),
	}
	if _, err := ParseBucketSource(dupID, input); err == nil {
		t.Fatalf("expected duplicate ID error")
	}

	// Duplicate Key D rejected
	dupKD := [][]string{
		DataHeaders,
		makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-1", ""),
		makeDataRow("2", "11/21/2026 11:00:00", "S1", "Store 1", "INV-2", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-1", ""),
	}
	if _, err := ParseBucketSource(dupKD, input); err == nil {
		t.Fatalf("expected duplicate Key D error")
	}

	// Invalid calendar date rejected
	if ValidTimestamp("02/30/2026 10:00:00") {
		t.Fatalf("expected 02/30/2026 invalid")
	}
	if ValidBatch("Batch : 31-02-2026") {
		t.Fatalf("expected Batch : 31-02-2026 invalid")
	}
}

func TestArticleServiceSingleflightAndIsolation(t *testing.T) {
	cfg, store := newTestDomainStore(t)
	sheetsMock := &fakeDomainSheets{
		delay: 30 * time.Millisecond,
		dataRows: [][]string{
			DataHeaders,
			makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Alpha Lamp", "Kosong", "1.5", "Not Done", "S1:SKU1:23-11-2026", "Batch : 23-11-2026", "KD-1", ""),
			makeDataRow("2", "11/22/2026 10:00:00", "S1", "Store 1", "INV-2", "SKU2", "Beta Pipe", "Kosong", "2", "Done", "S1:SKU2:24-11-2026", "Batch : 24-11-2026", "KD-2", "NO"),
			makeDataRow("3", "11/22/2026 11:00:00", "S1", "Store 1", "INV-3", "SKU3", "Gamma Tile", "Kosong", "1", "Not Done", "S1:SKU3:24-11-2026", "Batch : 24-11-2026", "KD-3", "NO"),
			makeDataRow("4", "11/22/2026 12:00:00", "S2", "Store 2", "INV-4", "SKU9", "Other Store", "Kosong", "1", "Not Done", "S2:SKU9:24-11-2026", "Batch : 24-11-2026", "KD-4", ""),
		},
		inputRows: [][]string{
			InputHeaders,
			makeInputRow("S1:SKU2:24-11-2026", "KD-2", "Batch : 24-11-2026", "Not Done", "S1", "SKU2", "Beta Pipe", "1001 (Barang Rusak/ADF)"),
		},
	}

	loader := NewCachedBucketLoader(cfg, store, sheetsMock)
	articleSvc := NewArticleService(loader)
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}

	// Concurrent cache misses deduplicated via singleflight to 1 Sheets read.
	var wg sync.WaitGroup
	errs := make(chan error, 5)
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := articleSvc.List(context.Background(), principal, ArticleQuery{Page: 1, PageSize: 20, Status: "ALL"})
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent List error: %v", err)
		}
	}
	if sheetsMock.readCount.Load() != 1 {
		t.Fatalf("expected singleflight to issue 1 Sheets read, got %d", sheetsMock.readCount.Load())
	}

	res, err := articleSvc.List(context.Background(), principal, ArticleQuery{Page: 1, PageSize: 20, Status: "PENDING"})
	if err != nil {
		t.Fatalf("List error: %v", err)
	}
	if res.StoreSummary.Total != 3 || res.StoreSummary.Done != 1 || res.StoreSummary.Pending != 1 || res.StoreSummary.Review != 1 {
		t.Fatalf("unexpected storeSummary (must be computed before filtering): %+v", res.StoreSummary)
	}
	if len(res.Items) != 1 || res.Items[0].SKU != "SKU1" {
		t.Fatalf("expected filtered PENDING item SKU1, got %+v", res.Items)
	}
	if len(res.Batches) != 2 || res.Batches[0] != "Batch : 24-11-2026" {
		t.Fatalf("expected batches newest-first, got %+v", res.Batches)
	}

	// Store isolation: cannot read S2 article
	_, err = articleSvc.Detail(context.Background(), principal, "S2:SKU9:24-11-2026")
	pf, ok := model.IsPublicFault(err)
	if !ok || pf.Code != "NOT_FOUND" {
		t.Fatalf("expected NOT_FOUND for cross-store detail, got %v", err)
	}
}

func TestMonitoringService(t *testing.T) {
	cfg, store := newTestDomainStore(t)
	sheetsMock := &fakeDomainSheets{
		dataRows: [][]string{
			DataHeaders,
			makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Alpha", "Kosong", "1", "Not Done", "S1:SKU1:24-11-2026", "Batch : 24-11-2026", "KD-1", ""),
			makeDataRow("2", "11/21/2026 11:00:00", "S1", "Store 1", "INV-2", "SKU2", "Beta", "Kosong", "1", "Done", "S1:SKU2:24-11-2026", "Batch : 24-11-2026", "KD-2", "NO"),
			makeDataRow("3", "11/21/2026 12:00:00", "S1", "Store 1", "INV-3", "SKU3", "Gamma", "Kosong", "1", "Not Done", "S1:SKU3:24-11-2026", "Batch : 24-11-2026", "KD-3", "NO"),
			makeDataRow("4", "11/21/2026 12:30:00", "S2", "Store 2", "INV-4", "SKU4", "Delta", "Kosong", "2", "Not Done", "S2:SKU4:24-11-2026", "Batch : 24-11-2026", "KD-4", ""),
		},
		inputRows: [][]string{
			InputHeaders,
			makeInputRow("S1:SKU2:24-11-2026", "KD-2", "Batch : 24-11-2026", "Not Done", "S1", "SKU2", "Beta", "1001 (Barang Rusak/ADF)"),
		},
	}

	loader := NewCachedBucketLoader(cfg, store, sheetsMock)
	mon := NewMonitoringService(loader)

	sum, err := mon.Summary(context.Background(), MonitoringQuery{})
	if err != nil {
		t.Fatalf("Summary error: %v", err)
	}
	if sum.ActiveBatch == nil || *sum.ActiveBatch != "Batch : 24-11-2026" || len(sum.Stores) != 2 {
		t.Fatalf("unexpected monitoring summary: %+v", sum)
	}

	// status=PENDING includes BOTH PENDING and REVIEW in monitoring list
	q, err := ParseMonitoringQuery("articles", map[string]string{"batch": "Batch : 24-11-2026", "storeCode": "S1", "status": "PENDING", "page": "1", "pageSize": "20"})
	if err != nil {
		t.Fatalf("ParseMonitoringQuery error: %v", err)
	}
	list, err := mon.List(context.Background(), q)
	if err != nil {
		t.Fatalf("List error: %v", err)
	}
	if list.Total != 2 {
		t.Fatalf("expected PENDING+REVIEW count=2 for S1, got %d (%+v)", list.Total, list.Items)
	}

	// Detail cross-store works for matching batch+storeCode
	dq, err := ParseMonitoringQuery("detail", map[string]string{"batch": "Batch : 24-11-2026", "storeCode": "S1"})
	if err != nil {
		t.Fatalf("ParseMonitoringQuery detail error: %v", err)
	}
	detail, err := mon.Detail(context.Background(), dq, "S1:SKU2:24-11-2026")
	if err != nil || detail.Feedback == nil || detail.Feedback.TPSloc != "1001 (Barang Rusak/ADF)" {
		t.Fatalf("unexpected monitoring detail: %+v err=%v", detail, err)
	}

	// Mismatched storeCode -> NOT_FOUND
	badQ, _ := ParseMonitoringQuery("detail", map[string]string{"batch": "Batch : 24-11-2026", "storeCode": "S2"})
	_, err = mon.Detail(context.Background(), badQ, "S1:SKU2:24-11-2026")
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "NOT_FOUND" || !strings.Contains(pf.Message, "tidak ditemukan") {
		t.Fatalf("expected NOT_FOUND on mismatched storeCode, got %v", err)
	}
}
