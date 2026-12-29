package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/gofiber/fiber/v3"
	"github.com/redis/go-redis/v9"
)

func newTestMiddlewareEnv(t *testing.T) (*config.Config, *storage.Store, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		JWTSecret:      "0123456789abcdef0123456789abcdef",
		AllowedOrigins: map[string]struct{}{"https://app.example.com": {}},
		RedisKeyPrefix: "bucket-list:",
		RedisTTL: config.RedisTTLConfig{
			Master: 15 * time.Minute,
		},
		RateLimits: config.RateLimitConfig{
			APIIP:       config.RateLimitRule{Limit: 100, Window: time.Minute},
			ReadAccount: config.RateLimitRule{Limit: 100, Window: time.Minute},
			FileAccount: config.RateLimitRule{Limit: 10, Window: time.Minute},
			FileStore:   config.RateLimitRule{Limit: 20, Window: time.Minute},
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return cfg, storage.NewStoreWithClient(cfg, client), mr
}

func seedMasterAndToken(t *testing.T, cfg *config.Config, store *storage.Store, roleID, password string) (string, *model.Claims) {
	t.Helper()
	hash := auth.HashPasswordForCache(cfg.JWTSecret, "1001", password)
	master := &model.MasterAuthData{
		Accounts: []model.StoredAuthUser{
			{ID: "u1", NIK: "1001", Name: "Ani", PasswordHash: hash, RoleID: roleID, StoreID: "S1"},
		},
		RoleIDs: map[string]struct{}{"1": {}, "2": {}, "3": {}},
		Stores:  map[string]model.Store{"S1": {Site: "S1", SiteName: "Store 1"}},
	}
	if err := store.SaveMasterAuth(context.Background(), master); err != nil {
		t.Fatalf("seed master error: %v", err)
	}
	u := model.User{ID: "u1", NIK: "1001", Name: "Ani", RoleID: roleID, StoreCode: "S1", StoreName: "Store 1"}
	tok, _, err := auth.SignToken(cfg.JWTSecret, u, hash, time.Hour)
	if err != nil {
		t.Fatalf("SignToken error: %v", err)
	}
	claims, _ := auth.ParseToken(cfg.JWTSecret, tok)
	return tok, claims
}

func TestCORSAndRequestID(t *testing.T) {
	cfg, store, _ := newTestMiddlewareEnv(t)
	app := fiber.New()
	app.Use(RequestID(), NoStore(), CORS(cfg), APIIPRateLimit(cfg, store))
	app.Get("/ping", func(c fiber.Ctx) error { return c.SendString("ok") })

	// Allowed OPTIONS preflight returns 204
	req := httptest.NewRequest(http.MethodOptions, "/ping", nil)
	req.Header.Set("Origin", "https://app.example.com")
	resp, err := app.Test(req)
	if err != nil || resp.StatusCode != 204 {
		t.Fatalf("expected 204 preflight, got %v err=%v", resp, err)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "https://app.example.com" || resp.Header.Get("Vary") != "Origin" {
		t.Fatalf("unexpected CORS headers: %+v", resp.Header)
	}
	if !strings.Contains(resp.Header.Get("Access-Control-Expose-Headers"), "X-Feedback-Result") {
		t.Fatalf("missing expose headers: %q", resp.Header.Get("Access-Control-Expose-Headers"))
	}

	// Disallowed origin -> 403
	req2 := httptest.NewRequest(http.MethodGet, "/ping", nil)
	req2.Header.Set("Origin", "https://evil.example.com")
	resp2, err := app.Test(req2)
	if err != nil || resp2.StatusCode != 403 {
		t.Fatalf("expected 403 for disallowed origin, got %v err=%v", resp2, err)
	}
}

func TestRequireAuthLiveRevalidation(t *testing.T) {
	cfg, store, mr := newTestMiddlewareEnv(t)
	tok, claims := seedMasterAndToken(t, cfg, store, "3", "Pass123!")

	app := fiber.New()
	app.Get("/me", RequireAuth(cfg, store), func(c fiber.Ctx) error {
		p, _, ok := GetPrincipal(c)
		if !ok || p.ID != "u1" || p.StoreCode != "S1" || p.SessionID == "" {
			return c.SendStatus(500)
		}
		return c.SendStatus(200)
	})

	// Valid request
	req := httptest.NewRequest(http.MethodGet, "/me", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := app.Test(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200, got %v err=%v", resp, err)
	}

	// Password change invalidates immediately
	newHash := auth.HashPasswordForCache(cfg.JWTSecret, "1001", "NewPass456!")
	_ = store.SaveMasterAuth(context.Background(), &model.MasterAuthData{
		Accounts: []model.StoredAuthUser{{ID: "u1", NIK: "1001", Name: "Ani", PasswordHash: newHash, RoleID: "3", StoreID: "S1"}},
		RoleIDs:  map[string]struct{}{"3": {}},
		Stores:   map[string]model.Store{"S1": {Site: "S1", SiteName: "Store 1"}},
	})
	resp, _ = app.Test(req)
	if resp.StatusCode != 401 {
		t.Fatalf("expected 401 after password change, got %d", resp.StatusCode)
	}

	// Revoked jti -> 401
	tok2, claims2 := seedMasterAndToken(t, cfg, store, "3", "Pass123!")
	_ = claims
	_ = store.RevokeJTI(context.Background(), claims2.ID, time.Minute)
	reqRev := httptest.NewRequest(http.MethodGet, "/me", nil)
	reqRev.Header.Set("Authorization", "Bearer "+tok2)
	resp, _ = app.Test(reqRev)
	if resp.StatusCode != 401 {
		t.Fatalf("expected 401 after jti revocation, got %d", resp.StatusCode)
	}

	// Redis closed -> 503 fail-closed
	mr.Close()
	resp, _ = app.Test(reqRev)
	if resp.StatusCode != 503 {
		t.Fatalf("expected 503 fail-closed when redis down, got %d", resp.StatusCode)
	}
}

func TestAdminRoleRejectQueryAndFileRateLimits(t *testing.T) {
	cfg, store, _ := newTestMiddlewareEnv(t)
	tokRole3, _ := seedMasterAndToken(t, cfg, store, "3", "Pass123!")

	app := fiber.New()
	app.Get("/admin", RequireAuth(cfg, store), RequireAdminRole(), RejectQuery(), func(c fiber.Ctx) error {
		return c.SendStatus(200)
	})
	app.Post("/file", RequireAuth(cfg, store), FileRateLimits(cfg, store), func(c fiber.Ctx) error {
		return c.SendStatus(200)
	})

	// Role 3 rejected on admin route
	req := httptest.NewRequest(http.MethodGet, "/admin", nil)
	req.Header.Set("Authorization", "Bearer "+tokRole3)
	resp, _ := app.Test(req)
	if resp.StatusCode != 403 {
		t.Fatalf("expected 403 for role 3, got %d", resp.StatusCode)
	}

	// Role 1 allowed, query string rejected with 400
	tokRole1, _ := seedMasterAndToken(t, cfg, store, "1", "Pass123!")
	reqQ := httptest.NewRequest(http.MethodGet, "/admin?foo=bar", nil)
	reqQ.Header.Set("Authorization", "Bearer "+tokRole1)
	resp, _ = app.Test(reqQ)
	if resp.StatusCode != 400 {
		t.Fatalf("expected 400 for query string, got %d", resp.StatusCode)
	}

	// 11th file request hits 429 RATE_LIMITED + Retry-After
	for i := 1; i <= 11; i++ {
		r := httptest.NewRequest(http.MethodPost, "/file", nil)
		r.Header.Set("Authorization", "Bearer "+tokRole1)
		rs, _ := app.Test(r)
		if i <= 10 && rs.StatusCode != 200 {
			t.Fatalf("request %d expected 200, got %d", i, rs.StatusCode)
		}
		if i == 11 && (rs.StatusCode != 429 || rs.Header.Get("Retry-After") == "") {
			t.Fatalf("request 11 expected 429 with Retry-After, got %d (%q)", rs.StatusCode, rs.Header.Get("Retry-After"))
		}
	}
}
