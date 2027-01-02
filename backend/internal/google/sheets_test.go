package google

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"bucket-list/backend/internal/config"

	"google.golang.org/api/option"
	"google.golang.org/api/sheets/v4"
)

func testConfig() *config.Config {
	return &config.Config{
		SheetsTimeout: 5 * time.Second,
		AuthSheets: config.AuthSheetsConfig{
			SpreadsheetID: "auth-sheet-1",
			UserSheet:     "user",
			RoleSheet:     "role",
			StoreSheet:    "store",
		},
		BucketSheets: config.BucketSheetsConfig{
			SpreadsheetID: "bucket-sheet-1",
			DataSheet:     "Bucket List Data",
			InputSheet:    "Bucket List Input",
			TPSheet:       "TP",
			ReasonSheet:   "Reason",
			AuditSheet:    "Bucket List Audit",
		},
	}
}

func TestSafeCellValueAndQuoteSheetRange(t *testing.T) {
	cases := map[string]string{
		"=SUM(A1)":    "'=SUM(A1)",
		"+cmd":        "'+cmd",
		"-1+1":        "'-1+1",
		"@SUM":        "'@SUM",
		"\t=1":        "'\t=1",
		"\r=1":        "'\r=1",
		"  =leading":  "'  =leading",
		"000123":      "000123",
		"1.5":         "1.5",
		"Normal Text": "Normal Text",
		"":            "",
	}
	for in, want := range cases {
		if got := SafeCellValue(in); got != want {
			t.Fatalf("SafeCellValue(%q) = %q, want %q", in, got, want)
		}
	}
	if got := QuoteSheetRange("Sheet'Name", "A:T"); got != "'Sheet''Name'!A:T" {
		t.Fatalf("unexpected quoted range: %q", got)
	}
}

func TestReadMasterAuthAndBucketAndOptions(t *testing.T) {
	var authPath, authQuery, bucketQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(r.URL.Path, "/auth-sheet-1/values:batchGet"):
			authPath = r.URL.Path
			authQuery = r.URL.RawQuery
			_ = json.NewEncoder(w).Encode(map[string]any{
				"valueRanges": []map[string]any{
					{"values": [][]any{{"id", "user"}, {"u1", "1001"}}},
					{"values": [][]any{{"id", "roles"}, {"3", "Store"}}},
					{"values": [][]any{{"site", "site_name"}, {"S1", "Store 1"}}},
				},
			})
		case strings.Contains(r.URL.Path, "/bucket-sheet-1/values:batchGet"):
			bucketQuery = r.URL.RawQuery
			_ = json.NewEncoder(w).Encode(map[string]any{
				"valueRanges": []map[string]any{
					{"values": [][]any{{"ID"}, {"1"}}},
					{"values": [][]any{{"id"}, {"S1:SKU:01-01-2026"}}},
					{"values": [][]any{{"id", "TP Sloc"}, {"1", "Tidak di TP"}}},
					{"values": [][]any{{"id", "Tidak di TP List"}, {"1", "Sudah terjual"}}},
				},
			})
		default:
			http.Error(w, "unexpected path "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer srv.Close()

	ctx := context.Background()
	authSvc, err := sheets.NewService(ctx, option.WithEndpoint(srv.URL), option.WithoutAuthentication(), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatalf("new authSvc: %v", err)
	}
	bucketSvc, err := sheets.NewService(ctx, option.WithEndpoint(srv.URL), option.WithoutAuthentication(), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatalf("new bucketSvc: %v", err)
	}
	client := NewClientWithServices(testConfig(), authSvc, bucketSvc)

	users, roles, stores, err := client.ReadMasterAuth(ctx)
	if err != nil {
		t.Fatalf("ReadMasterAuth error: %v", err)
	}
	if !strings.Contains(authPath, "auth-sheet-1") || !strings.Contains(authQuery, "valueRenderOption=FORMATTED_VALUE") {
		t.Fatalf("unexpected auth request: path=%q query=%q", authPath, authQuery)
	}
	if len(users) != 2 || len(roles) != 2 || len(stores) != 2 {
		t.Fatalf("unexpected master lengths: %d %d %d", len(users), len(roles), len(stores))
	}

	dataRows, inputRows, tpRows, reasonRows, err := client.ReadBucketAndOptions(ctx)
	if err != nil {
		t.Fatalf("ReadBucketAndOptions error: %v", err)
	}
	if !strings.Contains(bucketQuery, "A%3AT") || !strings.Contains(bucketQuery, "A%3AB") {
		t.Fatalf("expected 4-range A:T and A:B query, got %q", bucketQuery)
	}
	if len(dataRows) != 2 || len(inputRows) != 2 || len(tpRows) != 2 || len(reasonRows) != 2 {
		t.Fatalf("unexpected 4-sheet lengths: %d %d %d %d", len(dataRows), len(inputRows), len(tpRows), len(reasonRows))
	}
}

func TestBatchUpdateNoRetryAndAppendAnchored(t *testing.T) {
	var batchAttempts atomic.Int32
	var appendPath, appendQuery string
	var appendBody map[string]any

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, ":batchUpdate"):
			batchAttempts.Add(1)
			http.Error(w, `{"error":{"code":500,"message":"boom"}}`, http.StatusInternalServerError)
		case strings.Contains(r.URL.Path, ":append"):
			appendPath = r.URL.Path
			appendQuery = r.URL.RawQuery
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &appendBody)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"updates":{"updatedRows":1}}`))
		default:
			http.Error(w, "not found", http.StatusNotFound)
		}
	}))
	defer srv.Close()

	ctx := context.Background()
	bucketSvc, err := sheets.NewService(ctx, option.WithEndpoint(srv.URL), option.WithoutAuthentication(), option.WithHTTPClient(&http.Client{Timeout: 5 * time.Second}))
	if err != nil {
		t.Fatalf("new bucketSvc: %v", err)
	}
	client := NewClientWithServices(testConfig(), bucketSvc, bucketSvc)

	if err := client.BatchUpdate(ctx, &sheets.BatchUpdateSpreadsheetRequest{}); err == nil {
		t.Fatalf("expected error on 500 batchUpdate")
	}
	if batchAttempts.Load() != 1 {
		t.Fatalf("expected exactly 1 batchUpdate attempt (no retry), got %d", batchAttempts.Load())
	}

	row := []string{"1", "=bad", "val", "", "001", "Store", "INV", "000123", "SKU", "Reason", "100", "1", "Not Done", "12/05/2026 09:00:00", "admin", "k", "b", "kd", "", ""}
	if err := client.AppendSourceDataRows(ctx, [][]string{row}); err != nil {
		t.Fatalf("AppendSourceDataRows error: %v", err)
	}
	if !strings.Contains(appendPath, "Bucket List Data") || !strings.HasSuffix(appendPath, "!A:A:append") {
		t.Fatalf("unexpected append path: %q", appendPath)
	}
	if !strings.Contains(appendQuery, "insertDataOption=INSERT_ROWS") || !strings.Contains(appendQuery, "valueInputOption=RAW") {
		t.Fatalf("unexpected append query: %q", appendQuery)
	}
	vals := appendBody["values"].([]any)
	firstRow := vals[0].([]any)
	gotCell := firstRow[1].(string)
	if !reflect.DeepEqual(gotCell, "'=bad") {
		t.Fatalf("expected formula cell neutralized to '=bad, got %q", gotCell)
	}
	if got := firstRow[7].(string); got != "000123" {
		t.Fatalf("expected leading zeros preserved, got %q", got)
	}
}
