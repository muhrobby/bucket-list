package domain

import (
	"fmt"
	"reflect"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

func TestMonitoringScopedGroupingContract(t *testing.T) {
	const batch = "Batch : 24-11-2026"
	const older = "Batch : 23-11-2026"
	const article = "S1:SKU1:24-11-2026"
	const done = "S1:SKU2:24-11-2026"
	const collision = "S2:X:Y:24-11-2026"
	cfg, store := newTestDomainStore(t)
	loader := NewCachedBucketLoader(cfg, store, &fakeDomainSheets{})
	snap := model.BucketSnapshot{
		FetchedAt: "2026-11-24T00:00:00Z",
		DataRows: []model.BucketDataRow{
			{ID: "2", GroupID: article, StoreCode: "S1", StoreName: "Later", Batch: batch, SKU: "SKU1", SKUName: "Later", InvoiceNo: "INV-1", QtyIncomplete: "2", SourceStatus: "Not Done", DownloadStatus: "NO"},
			{ID: "1", GroupID: article, StoreCode: "S1", StoreName: "Store 1", Batch: batch, SKU: "SKU1", SKUName: "Alpha", InvoiceNo: "INV-1", QtyIncomplete: "1", SourceStatus: "Not Done"},
			{ID: "3", GroupID: done, StoreCode: "S1", Batch: batch, SKU: "SKU2", SKUName: "Beta", QtyIncomplete: "1", SourceStatus: "Done", DownloadStatus: "NO"},
			{ID: "4", GroupID: "S1:SKU0:24-11-2026", StoreCode: "S1", StoreName: "Store 1", Batch: batch, SKU: "SKU0", SKUName: "Alpha Pending", QtyIncomplete: "1", SourceStatus: "Not Done"},
			{ID: "5", GroupID: "S1:SKU1:23-11-2026", StoreCode: "S1", Batch: older, SKU: "SKU1", SKUName: "Old Alpha", QtyIncomplete: "1", SourceStatus: "Not Done"},
			{ID: "6", GroupID: collision, StoreCode: "S2", Batch: batch, SKU: "X:Y", QtyIncomplete: "1", SourceStatus: "Not Done"},
			{ID: "7", GroupID: collision, StoreCode: "S2:X", Batch: batch, SKU: "Y", QtyIncomplete: "2", SourceStatus: "Not Done"},
		},
		InputByID: map[string]*model.BucketInputRow{
			done: {ID: done, WorkStatus: "Not Done", TPSloc: "1001"},
		},
	}
	if err := store.SetJSON(t.Context(), loader.cacheKey(), &snap, cfg.RedisTTL.Bucket); err != nil {
		t.Fatal(err)
	}
	mon := NewMonitoringService(loader)
	summary, err := mon.Summary(t.Context(), MonitoringQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(summary.Batches, []string{batch, older}) || summary.ActiveBatch == nil || *summary.ActiveBatch != batch || len(summary.Stores) != 2 || summary.Stores[0] != (MonitoringStoreProgress{StoreCode: "S1", StoreName: "Store 1", Total: 3, Done: 1, Pending: 1, Review: 1}) || summary.FetchedAt != snap.FetchedAt || summary.BusinessTimezone != "Asia/Jakarta" {
		t.Fatalf("summary = %+v", summary)
	}
	q := MonitoringQuery{Batch: batch, StoreCode: "S1", Status: "PENDING", Q: "aLpHa", Page: 2, PageSize: 1}
	list, err := mon.List(t.Context(), q)
	if err != nil {
		t.Fatal(err)
	}
	if list.Total != 2 || list.Page != 2 || list.PageSize != 1 || list.FetchedAt != snap.FetchedAt || len(list.Items) != 1 || list.Items[0].ID != article || list.Items[0].Status != "REVIEW" || list.Items[0].TotalQty != "3" || list.Items[0].InvoiceCount != 1 {
		t.Fatalf("list = %+v", list)
	}
	q.Page = 3
	list, err = mon.List(t.Context(), q)
	if err != nil || list.Total != 2 || list.Items == nil || len(list.Items) != 0 {
		t.Fatalf("empty page = %+v; err = %v", list, err)
	}
	detail, err := mon.Detail(t.Context(), q, article)
	if err != nil || len(detail.Lines) != 2 || detail.Lines[0].ID != "1" || detail.Lines[1].ID != "2" || detail.Article.SKUName != "Alpha" || detail.Feedback != nil {
		t.Fatalf("detail = %+v; err = %v", detail, err)
	}
	detail, err = mon.Detail(t.Context(), q, done)
	if err != nil || detail.Feedback == nil || detail.Feedback.TPSloc != "1001" {
		t.Fatalf("done detail = %+v; err = %v", detail, err)
	}
	legacyQuery := MonitoringQuery{Batch: batch, StoreCode: "S2", Status: "ALL", Page: 1, PageSize: 20}
	list, err = mon.List(t.Context(), legacyQuery)
	if err != nil || len(list.Items) != 1 || list.Items[0].TotalQty != "3" || list.Items[0].OccurrenceCount != 2 {
		t.Fatalf("legacy list = %+v; err = %v", list, err)
	}
	legacyQuery.StoreCode = "S2:X"
	for _, check := range []struct {
		query MonitoringQuery
		id    string
	}{
		{MonitoringQuery{Batch: older, StoreCode: "S1"}, article},
		{MonitoringQuery{Batch: batch, StoreCode: "S2"}, article},
		{legacyQuery, collision},
	} {
		_, err = mon.Detail(t.Context(), check.query, check.id)
		fault, ok := model.IsPublicFault(err)
		if !ok || fault.Code != "NOT_FOUND" {
			t.Fatalf("detail %q for %+v: got %v; want NOT_FOUND", check.id, check.query, err)
		}
	}
}

func BenchmarkMonitoringWarmSnapshot(b *testing.B) {
	mr := miniredis.RunT(b)
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	b.Cleanup(func() { _ = client.Close() })
	cfg := &config.Config{
		RedisKeyPrefix: "monitoring-bench:", BusinessTimezone: "Asia/Jakarta",
		RedisTTL: config.RedisTTLConfig{Bucket: time.Hour},
	}
	store := storage.NewStoreWithClient(cfg, client)
	source := &fakeDomainSheets{}
	loader := NewCachedBucketLoader(cfg, store, source)
	mon := NewMonitoringService(loader)
	const batch = "Batch : 24-11-2026"
	for _, size := range []int{2500, 25000} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			snap := model.BucketSnapshot{DataRows: make([]model.BucketDataRow, size)}
			for i := range snap.DataRows {
				storeCode := fmt.Sprintf("S%03d", (i/2)%100)
				sku := fmt.Sprintf("SKU%05d", i/2)
				snap.DataRows[i] = model.BucketDataRow{
					ID: fmt.Sprintf("ROW%05d", i), GroupID: storeCode + ":" + sku + ":24-11-2026",
					Batch: batch, StoreCode: storeCode, StoreName: "Synthetic Store", SKU: sku, SKUName: "Synthetic Article",
					InvoiceNo: fmt.Sprintf("INV%05d", i), QtyIncomplete: "2", SourceStatus: "Not Done",
				}
			}
			if err := store.SetJSON(b.Context(), loader.cacheKey(), &snap, cfg.RedisTTL.Bucket); err != nil {
				b.Fatal(err)
			}
			q := MonitoringQuery{Batch: batch, StoreCode: "S000", Status: "ALL", Page: 1, PageSize: 20}
			b.Run("summary", func(b *testing.B) {
				for b.Loop() {
					result, err := mon.Summary(b.Context(), MonitoringQuery{})
					if err != nil || len(result.Stores) != 100 {
						b.Fatalf("summary: %v", err)
					}
				}
			})
			b.Run("list", func(b *testing.B) {
				for b.Loop() {
					result, err := mon.List(b.Context(), q)
					if err != nil || result.Total == 0 {
						b.Fatalf("list: %v", err)
					}
				}
			})
			b.Run("detail", func(b *testing.B) {
				for b.Loop() {
					result, err := mon.Detail(b.Context(), q, "S000:SKU00000:24-11-2026")
					if err != nil || len(result.Lines) != 2 {
						b.Fatalf("detail: %v", err)
					}
				}
			})
			if source.readCount.Load() != 0 {
				b.Fatal("benchmark tidak boleh membaca Sheets")
			}
		})
	}
}
