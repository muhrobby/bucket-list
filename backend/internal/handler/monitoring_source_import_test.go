package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

func TestMonitoringAndSourceImportRBAC(t *testing.T) {
	cfg, store, _ := newHandlerTestEnv(t)
	h3 := auth.HashPasswordForCache(cfg.JWTSecret, "3001", "Pass123!")
	h1 := auth.HashPasswordForCache(cfg.JWTSecret, "1001", "Pass123!")
	seedUsers(t, cfg, store,
		model.StoredAuthUser{ID: "u3", NIK: "3001", Name: "Store User", PasswordHash: h3, RoleID: "3", StoreID: "S1"},
		model.StoredAuthUser{ID: "u1", NIK: "1001", Name: "Admin User", PasswordHash: h1, RoleID: "1", StoreID: "HO"},
	)
	tok3, _, _ := auth.SignToken(cfg.JWTSecret, model.User{ID: "u3", NIK: "3001", Name: "Store User", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}, h3, time.Hour)
	tok1, _, _ := auth.SignToken(cfg.JWTSecret, model.User{ID: "u1", NIK: "1001", Name: "Admin User", RoleID: "1", StoreCode: "HO", StoreName: "Head Office"}, h1, time.Hour)

	sh := &handlerSheetsMock{
		dataRows:  [][]string{domain.DataHeaders},
		inputRows: [][]string{domain.InputHeaders},
	}
	bLoader := domain.NewCachedBucketLoader(cfg, store, sh)
	mh := NewMonitoringHandler(domain.NewMonitoringService(bLoader))
	sih := NewSourceImportHandler(cfg, domain.NewSourceImportService(cfg, sh, store, excel.NewSemaphore(2), nil))

	app := fiber.New()
	mon := app.Group("/api/v1/monitoring", middleware.RequireAuth(cfg, store), middleware.RequireAdminRole())
	mon.Head("/summary", mh.RejectHead)
	mon.Get("/summary", mh.Summary)
	mon.Head("/articles", mh.RejectHead)
	mon.Get("/articles", mh.List)
	mon.Head("/articles/:id", mh.RejectHead)
	mon.Get("/articles/:id", mh.Detail)

	si := app.Group("/api/v1/source-import", middleware.RequireAuth(cfg, store), middleware.RequireAdminRole(), middleware.RejectQuery(), middleware.FileRateLimits(cfg, store))
	si.Post("/preview", sih.Preview)
	si.Post("/confirm", sih.Confirm)
	si.Get("/operations/:previewId/status", sih.Status)

	// Role 3 rejected with 0 Sheets read calls on monitoring & source-import (even with invalid Content-Type!)
	reqMon := httptest.NewRequest(http.MethodGet, "/api/v1/monitoring/summary", nil)
	reqMon.Header.Set("Authorization", "Bearer "+tok3)
	resp, _ := app.Test(reqMon)
	if resp.StatusCode != 403 || sh.readCount != 0 {
		t.Fatalf("expected 403 with 0 reads on monitoring, got status=%d reads=%d", resp.StatusCode, sh.readCount)
	}

	reqSI3 := httptest.NewRequest(http.MethodPost, "/api/v1/source-import/preview", bytes.NewReader([]byte("bad")))
	reqSI3.Header.Set("Authorization", "Bearer "+tok3)
	reqSI3.Header.Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	resp, _ = app.Test(reqSI3)
	if resp.StatusCode != 403 || sh.readCount != 0 {
		t.Fatalf("expected 403 BEFORE body/content-type check, got status=%d reads=%d", resp.StatusCode, sh.readCount)
	}

	// HEAD monitoring -> 404
	reqHead := httptest.NewRequest(http.MethodHead, "/api/v1/monitoring/summary", nil)
	reqHead.Header.Set("Authorization", "Bearer "+tok1)
	resp, _ = app.Test(reqHead)
	if resp.StatusCode != 404 {
		t.Fatalf("expected 404 HEAD monitoring, got %d", resp.StatusCode)
	}

	// Source Import rejects XLSX Content-Type for admin with 400
	reqXLSX := httptest.NewRequest(http.MethodPost, "/api/v1/source-import/preview", bytes.NewReader([]byte("PK")))
	reqXLSX.Header.Set("Authorization", "Bearer "+tok1)
	reqXLSX.Header.Set("Content-Type", xlsxContentType)
	resp, _ = app.Test(reqXLSX)
	if resp.StatusCode != 400 {
		t.Fatalf("expected 400 rejecting XLSX on source-import, got %d", resp.StatusCode)
	}

	// Source Import accepts text/csv and redacts Total Unrealized Sales
	csvData := strings.Join(excel.SourceHeaders, ",") + "\n" +
		"11/21/2026 10:15:30,11/20/2026 09:00:00,BU1,Online,0012,Store 12,INV-2,000987,Bolt M6,Kosong,55555,2\n"
	reqCSV := httptest.NewRequest(http.MethodPost, "/api/v1/source-import/preview", bytes.NewReader([]byte(csvData)))
	reqCSV.Header.Set("Authorization", "Bearer "+tok1)
	reqCSV.Header.Set("Content-Type", "text/csv; charset=utf-8")
	resp, err := app.Test(reqCSV)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 CSV preview, got %v err=%v", resp, err)
	}
	var prev model.SourcePreview
	_ = json.NewDecoder(resp.Body).Decode(&prev)
	if !prev.CanConfirm || prev.Rows[0].Values[10] != "" {
		t.Fatalf("expected redacted preview with canConfirm=true, got %+v", prev)
	}
}
