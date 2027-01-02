package handler

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

func TestProgressiveRoutesAndRemovedLegacy(t *testing.T) {
	cfg, store, _ := newHandlerTestEnv(t)
	h := auth.HashPasswordForCache(cfg.JWTSecret, "1001", "Pass123!")
	seedUsers(t, cfg, store, model.StoredAuthUser{ID: "u1", NIK: "1001", Name: "Ani", PasswordHash: h, RoleID: "3", StoreID: "S1"})
	tok, _, _ := auth.SignToken(cfg.JWTSecret, model.User{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1", StoreName: "Store S1"}, h, time.Hour)

	sh := &handlerSheetsMock{
		dataRows: [][]string{
			domain.DataHeaders,
			makeHandlerDataRow("1", "S1", "SKU1", "S1:SKU1:24-11-2026", "Batch : 24-11-2026", "KD-1"),
		},
		inputRows: [][]string{domain.InputHeaders},
		tpRows: [][]string{
			{"id", "TP Sloc"},
			{"1", "Tidak di TP"},
			{"2", "1001 (Barang Rusak/ADF)"},
		},
		reasonRows: [][]string{
			{"id", "Tidak di TP List"},
			{"6", "Sudah terjual"},
			{"8", "Sudah di TP sebelumnya"},
			{"16", "Lainnya"},
		},
	}
	writer := domain.NewSheetsFeedbackWriter(cfg, sh, store)
	sem := excel.NewSemaphore(1)
	progSvc := domain.NewProgressiveFeedbackService(cfg, sh, store, writer, sem, nil)
	ph := NewProgressiveHandler(cfg, progSvc)

	app := fiber.New()
	prog := app.Group("/api/v1/feedback-exports/progressive", middleware.RequireAuth(cfg, store), middleware.FileRateLimits(cfg, store))
	prog.Post("/", ph.ExportAll)
	prog.Post("/validate", ph.ValidateAll)
	prog.Post("/operations/:previewId/confirm", ph.ConfirmRound)
	prog.Get("/operations/:previewId/status", ph.RoundStatus)
	prog.Get("/corrections/:correctionId", ph.DownloadCorrection)

	// Export returns 201 + X-Export-* headers
	req := httptest.NewRequest(http.MethodPost, "/api/v1/feedback-exports/progressive", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := app.Test(req)
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("expected 201 export, got %v err=%v", resp, err)
	}
	if resp.Header.Get("X-Export-Count") != "1" || resp.Header.Get("X-Export-Part-Count") != "1" {
		t.Fatalf("unexpected export headers: %+v", resp.Header)
	}

	// Semaphore full -> 429 FILE_PROCESSING_BUSY + Retry-After: 5
	sem.TryAcquire()
	reqBusy := httptest.NewRequest(http.MethodPost, "/api/v1/feedback-exports/progressive", bytes.NewReader([]byte(`{}`)))
	reqBusy.Header.Set("Authorization", "Bearer "+tok)
	reqBusy.Header.Set("Content-Type", "application/json")
	resp, _ = app.Test(reqBusy)
	sem.Release()
	if resp.StatusCode != 429 || resp.Header.Get("Retry-After") != "5" {
		t.Fatalf("expected 429 Retry-After: 5, got %d (%q)", resp.StatusCode, resp.Header.Get("Retry-After"))
	}

	// Removed legacy v1 route returns 404
	reqLegacy := httptest.NewRequest(http.MethodPost, "/api/v1/feedback-exports", bytes.NewReader([]byte(`{}`)))
	reqLegacy.Header.Set("Authorization", "Bearer "+tok)
	resp, _ = app.Test(reqLegacy)
	if resp.StatusCode != 404 {
		t.Fatalf("expected 404 for removed legacy v1 route, got %d", resp.StatusCode)
	}
}
