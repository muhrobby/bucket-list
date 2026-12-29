package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
	"google.golang.org/api/sheets/v4"
)

type handlerSheetsMock struct {
	readCount  int
	dataRows   [][]string
	inputRows  [][]string
	tpRows     [][]string
	reasonRows [][]string
	auditRows  [][]string
	sheetIDs   map[string]int64
}

func (m *handlerSheetsMock) ReadMasterAuth(context.Context) ([][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil
}
func (m *handlerSheetsMock) ReadBucketSource(context.Context) ([][]string, [][]string, error) {
	m.readCount++
	return m.dataRows, m.inputRows, nil
}
func (m *handlerSheetsMock) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	return m.tpRows, m.reasonRows, nil
}
func (m *handlerSheetsMock) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	m.readCount++
	return m.dataRows, m.inputRows, m.tpRows, m.reasonRows, nil
}
func (m *handlerSheetsMock) ReadAuditJournal(context.Context) ([][]string, error) {
	return m.auditRows, nil
}
func (m *handlerSheetsMock) GetSpreadsheetSheetIDs(context.Context) (map[string]int64, error) {
	return m.sheetIDs, nil
}
func (m *handlerSheetsMock) BatchUpdate(context.Context, *sheets.BatchUpdateSpreadsheetRequest) error {
	return nil
}
func (m *handlerSheetsMock) ReadSourceDataRows(context.Context) ([][]string, error) {
	m.readCount++
	return m.dataRows, nil
}
func (m *handlerSheetsMock) AppendSourceDataRows(context.Context, [][]string) error { return nil }

func makeHandlerDataRow(id, storeCode, sku, groupID, batch, keyD string) []string {
	return []string{
		id, "11/21/2026 10:00:00", "11/20/2026 09:00:00", "BU1", "Online",
		storeCode, "Store " + storeCode, "INV-" + id, sku, "Item " + sku, "Kosong", "100", "1",
		"Not Done", "11/23/2026 08:00:00", "admin", groupID, batch, keyD, "",
	}
}

func TestArticlesAndFeedbackRoutes(t *testing.T) {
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
	bLoader := domain.NewCachedBucketLoader(cfg, store, sh)
	oLoader := domain.NewCachedOptionsLoader(cfg, store, sh)
	aHandler := NewArticlesHandler(domain.NewArticleService(bLoader))
	fHandler := NewFeedbackHandler(cfg, store, domain.NewFeedbackService(cfg, bLoader, oLoader, nil))

	app := fiber.New()
	v1 := app.Group("/api/v1", middleware.RequireAuth(cfg, store))
	v1.Get("/articles", aHandler.List)
	v1.Get("/articles/:id", middleware.RejectQuery(), aHandler.Detail)
	v1.Get("/feedback-options", middleware.RejectQuery(), fHandler.Options)
	v1.Get("/articles/:id/feedback", middleware.RejectQuery(), fHandler.Read)
	v1.Post("/articles/:id/feedback", middleware.RejectQuery(), fHandler.Submit)

	// GET /articles
	req := httptest.NewRequest(http.MethodGet, "/api/v1/articles", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := app.Test(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 /articles, got %v err=%v", resp, err)
	}

	// GET /feedback-options
	reqOpts := httptest.NewRequest(http.MethodGet, "/api/v1/feedback-options", nil)
	reqOpts.Header.Set("Authorization", "Bearer "+tok)
	resp, _ = app.Test(reqOpts)
	if resp.StatusCode != 200 {
		t.Fatalf("expected 200 /feedback-options, got %d", resp.StatusCode)
	}

	// Strict 9-key JSON enforcement on POST feedback (extra key -> 400)
	badBody, _ := json.Marshal(map[string]string{"sourceVersion": "x", "extra": "nope"})
	reqBad := httptest.NewRequest(http.MethodPost, "/api/v1/articles/S1:SKU1:24-11-2026/feedback", bytes.NewReader(badBody))
	reqBad.Header.Set("Authorization", "Bearer "+tok)
	reqBad.Header.Set("Content-Type", "application/json")
	resp, _ = app.Test(reqBad)
	if resp.StatusCode != 400 {
		t.Fatalf("expected 400 for non-strict feedback body, got %d", resp.StatusCode)
	}
}
