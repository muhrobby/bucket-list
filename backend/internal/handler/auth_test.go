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
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/gofiber/fiber/v3"
	"github.com/redis/go-redis/v9"
)

func newHandlerTestEnv(t *testing.T) (*config.Config, *storage.Store, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		JWTSecret:           "0123456789abcdef0123456789abcdef",
		JWTTTL:              time.Hour,
		JSONBodyLimitBytes:  65536,
		LoginNIKMaxLength:   64,
		LoginPasswordMaxLen: 128,
		BusinessTimezone:    "Asia/Jakarta",
		BusinessLocation:    time.FixedZone("WIB", 7*3600),
		RedisKeyPrefix:      "bucket-list:",
		RedisTTL: config.RedisTTLConfig{
			Master:    15 * time.Minute,
			Bucket:    30 * time.Second,
			Options:   5 * time.Minute,
			LoginFail: 15 * time.Minute,
		},
		BucketSheets: config.BucketSheetsConfig{
			SpreadsheetID: "b1",
			DataSheet:     "Bucket List Data",
			InputSheet:    "Bucket List Input",
			TPSheet:       "TP",
			ReasonSheet:   "Reason",
			AuditSheet:    "Bucket List Audit",
		},
		RateLimits: config.RateLimitConfig{
			APIIP:           config.RateLimitRule{Limit: 300, Window: time.Minute},
			LoginIP:         config.RateLimitRule{Limit: 3, Window: time.Minute},
			LoginIdentityIP: config.RateLimitRule{Limit: 10, Window: time.Minute},
			LoginIdentity:   config.RateLimitRule{Limit: 10, Window: time.Minute},
			ReadAccount:     config.RateLimitRule{Limit: 120, Window: time.Minute},
			SubmitAccount:   config.RateLimitRule{Limit: 30, Window: time.Minute},
			SubmitGroup:     config.RateLimitRule{Limit: 10, Window: time.Minute},
			FileAccount:     config.RateLimitRule{Limit: 10, Window: time.Minute},
			FileStore:       config.RateLimitRule{Limit: 20, Window: time.Minute},
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return cfg, storage.NewStoreWithClient(cfg, client), mr
}

func seedUsers(t *testing.T, cfg *config.Config, store *storage.Store, users ...model.StoredAuthUser) {
	t.Helper()
	err := store.SaveMasterAuth(context.Background(), &model.MasterAuthData{
		Accounts: users,
		RoleIDs:  map[string]struct{}{"1": {}, "2": {}, "3": {}},
		Stores: map[string]model.Store{
			"S1": {Site: "S1", SiteName: "Store 1"},
			"HO": {Site: "HO", SiteName: "Head Office"},
		},
	})
	if err != nil {
		t.Fatalf("seed master error: %v", err)
	}
}

func TestAuthLoginMeLogoutAndDuplicateNIK(t *testing.T) {
	cfg, store, mr := newHandlerTestEnv(t)
	h := auth.HashPasswordForCache(cfg.JWTSecret, "1001", "Pass123!")
	hDup := auth.HashPasswordForCache(cfg.JWTSecret, "2002", "SamePass!")
	seedUsers(t, cfg, store,
		model.StoredAuthUser{ID: "u1", NIK: "1001", Name: "Ani", PasswordHash: h, RoleID: "3", StoreID: "S1"},
		model.StoredAuthUser{ID: "u2", NIK: "2002", Name: "Dup A", PasswordHash: hDup, RoleID: "3", StoreID: "S1"},
		model.StoredAuthUser{ID: "u3", NIK: "2002", Name: "Dup B", PasswordHash: hDup, RoleID: "3", StoreID: "S1"},
	)

	ah := NewAuthHandler(cfg, store)
	app := fiber.New()
	app.Post("/api/v1/auth/login", ah.Login)
	app.Get("/api/v1/auth/me", middleware.RequireAuth(cfg, store), ah.Me)
	app.Post("/api/v1/auth/logout", ah.Logout)

	// Valid login
	body, _ := json.Marshal(map[string]string{"nik": "1001", "password": "Pass123!"})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := app.Test(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 login, got %v err=%v", resp, err)
	}
	var loginRes struct {
		Token     string     `json:"token"`
		User      model.User `json:"user"`
		ExpiresAt int64      `json:"expiresAt"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&loginRes)
	if loginRes.Token == "" || loginRes.User.StoreCode != "S1" || loginRes.ExpiresAt == 0 {
		t.Fatalf("unexpected login response: %+v", loginRes)
	}

	// /me succeeds
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+loginRes.Token)
	resp, _ = app.Test(meReq)
	if resp.StatusCode != 200 {
		t.Fatalf("expected 200 /me, got %d", resp.StatusCode)
	}

	// Logout revokes jti -> 204, next /me -> 401
	loReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", nil)
	loReq.Header.Set("Authorization", "Bearer "+loginRes.Token)
	resp, _ = app.Test(loReq)
	if resp.StatusCode != 204 {
		t.Fatalf("expected 204 logout, got %d", resp.StatusCode)
	}
	resp, _ = app.Test(meReq)
	if resp.StatusCode != 401 {
		t.Fatalf("expected 401 after logout, got %d", resp.StatusCode)
	}

	// Duplicate NIK with 2 matching passwords rejected (401)
	dupBody, _ := json.Marshal(map[string]string{"nik": "2002", "password": "SamePass!"})
	dupReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(dupBody))
	dupReq.Header.Set("Content-Type", "application/json")
	resp, _ = app.Test(dupReq)
	if resp.StatusCode != 401 {
		t.Fatalf("expected 401 for ambiguous duplicate NIK, got %d", resp.StatusCode)
	}

	// 3rd attempt allowed, 4th attempt hits LoginIP limit (3/min) -> 429
	req3 := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(dupBody))
	req3.Header.Set("Content-Type", "application/json")
	_, _ = app.Test(req3)
	req4 := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(dupBody))
	req4.Header.Set("Content-Type", "application/json")
	resp, _ = app.Test(req4)
	if resp.StatusCode != 429 || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After, got %d (%q)", resp.StatusCode, resp.Header.Get("Retry-After"))
	}

	// Redis closed -> 503 fail-closed
	mr.Close()
	req5 := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(body))
	req5.Header.Set("Content-Type", "application/json")
	resp, _ = app.Test(req5)
	if resp.StatusCode != 503 {
		t.Fatalf("expected 503 fail-closed when redis down, got %d", resp.StatusCode)
	}
}
