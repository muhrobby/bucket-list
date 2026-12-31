package storage

import (
	"context"
	"strings"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

func newTestStore(t *testing.T) (*Store, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		RedisKeyPrefix: "bucket-list:",
		RedisTTL: config.RedisTTLConfig{
			Master:    15 * time.Minute,
			Bucket:    30 * time.Second,
			Options:   5 * time.Minute,
			LoginFail: 15 * time.Minute,
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return NewStoreWithClient(cfg, client), mr
}

func TestMasterAuthRoundTripAndTTL(t *testing.T) {
	store, mr := newTestStore(t)
	ctx := context.Background()

	has, err := store.HasMasterAuth(ctx)
	if err != nil || has {
		t.Fatalf("expected HasMasterAuth=false, got %v err=%v", has, err)
	}

	data := &model.MasterAuthData{
		Accounts: []model.StoredAuthUser{
			{ID: "u1", NIK: "1001", Name: "Budi", PasswordHash: "$hmac-sha256$abc", RoleID: "3", StoreID: "S1"},
		},
		RoleIDs: map[string]struct{}{"3": {}},
		Stores:  map[string]model.Store{"S1": {Site: "S1", SiteName: "Store 1"}},
	}
	if err := store.SaveMasterAuth(ctx, data); err != nil {
		t.Fatalf("SaveMasterAuth error: %v", err)
	}
	has, err = store.HasMasterAuth(ctx)
	if err != nil || !has {
		t.Fatalf("expected HasMasterAuth=true, got %v err=%v", has, err)
	}
	got, err := store.GetMasterAuth(ctx)
	if err != nil || len(got.Accounts) != 1 || got.Stores["S1"].SiteName != "Store 1" {
		t.Fatalf("unexpected GetMasterAuth result: %+v err=%v", got, err)
	}

	mr.FastForward(16 * time.Minute)
	has, err = store.HasMasterAuth(ctx)
	if err != nil || has {
		t.Fatalf("expected master auth expired after TTL, got %v err=%v", has, err)
	}
}

func TestAtomicLuaLocks(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()
	key := store.cfg.RedisKey("feedback-writer")

	ok, err := store.AcquireLock(ctx, key, "owner-1", 30*time.Second)
	if err != nil || !ok {
		t.Fatalf("expected lock acquired, got %v err=%v", ok, err)
	}
	ok, err = store.AcquireLock(ctx, key, "owner-2", 30*time.Second)
	if err != nil || ok {
		t.Fatalf("expected contention to fail, got %v err=%v", ok, err)
	}
	owner, err := store.LockOwner(ctx, key)
	if err != nil || owner != "owner-1" {
		t.Fatalf("expected owner-1, got %q err=%v", owner, err)
	}

	renewed, err := store.RenewLock(ctx, key, "owner-2", 60*time.Second)
	if err != nil || renewed {
		t.Fatalf("expected wrong owner renew false, got %v err=%v", renewed, err)
	}
	renewed, err = store.RenewLock(ctx, key, "owner-1", 60*time.Second)
	if err != nil || !renewed {
		t.Fatalf("expected matching owner renew true, got %v err=%v", renewed, err)
	}

	if err := store.ReleaseLock(ctx, key, "owner-2"); err != nil {
		t.Fatalf("unexpected release error: %v", err)
	}
	owner, _ = store.LockOwner(ctx, key)
	if owner != "owner-1" {
		t.Fatalf("non-owner should not release lock, owner=%q", owner)
	}
	if err := store.ReleaseLock(ctx, key, "owner-1"); err != nil {
		t.Fatalf("release error: %v", err)
	}
	owner, err = store.LockOwner(ctx, key)
	if err != nil || owner != "" {
		t.Fatalf("expected empty owner after release, got %q err=%v", owner, err)
	}
}

func TestRevokeJTIAndRateLimitFailClosed(t *testing.T) {
	store, mr := newTestStore(t)
	ctx := context.Background()

	if err := store.RevokeJTI(ctx, "jti-123", 10*time.Minute); err != nil {
		t.Fatalf("RevokeJTI error: %v", err)
	}
	revoked, err := store.IsJTIRevoked(ctx, "jti-123")
	if err != nil || !revoked {
		t.Fatalf("expected jti revoked, got %v err=%v", revoked, err)
	}
	mr.FastForward(11 * time.Minute)
	revoked, err = store.IsJTIRevoked(ctx, "jti-123")
	if err != nil || revoked {
		t.Fatalf("expected jti revocation expired, got %v err=%v", revoked, err)
	}

	r1, err := store.ConsumeRateLimit(ctx, "login-ip", "1.2.3.4", 2, time.Minute)
	if err != nil || !r1.Allowed || r1.Count != 1 {
		t.Fatalf("unexpected r1: %+v err=%v", r1, err)
	}
	r2, err := store.ConsumeRateLimit(ctx, "login-ip", "1.2.3.4", 2, time.Minute)
	if err != nil || !r2.Allowed || r2.Count != 2 {
		t.Fatalf("unexpected r2: %+v err=%v", r2, err)
	}
	r3, err := store.ConsumeRateLimit(ctx, "login-ip", "1.2.3.4", 2, time.Minute)
	if err != nil || r3.Allowed || r3.RetryAfter <= 0 {
		t.Fatalf("expected r3 blocked with RetryAfter>0, got %+v err=%v", r3, err)
	}

	mr.Close()
	if _, err := store.ConsumeRateLimit(ctx, "login-ip", "1.2.3.4", 2, time.Minute); err == nil {
		t.Fatalf("expected fail-closed error when redis unavailable")
	}
}

func TestProgressiveTxAndSizeCap(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()

	records := map[string]any{
		store.cfg.RedisKey("prog", "exp-1"):       map[string]string{"id": "exp-1"},
		store.cfg.RedisKey("prog", "exp-1", "p1"): map[string]string{"part": "1"},
	}
	if err := store.CreateExportsTx(ctx, records, time.Hour); err != nil {
		t.Fatalf("CreateExportsTx error: %v", err)
	}
	var out map[string]string
	found, err := store.GetJSONKey(ctx, store.cfg.RedisKey("prog", "exp-1", "p1"), &out)
	if err != nil || !found || out["part"] != "1" {
		t.Fatalf("unexpected part read: found=%v out=%+v err=%v", found, out, err)
	}

	oversized := map[string]any{
		store.cfg.RedisKey("prog", "big"): strings.Repeat("x", MaxRedisRecordBytes+1),
	}
	err = store.CreateExportsTx(ctx, oversized, time.Hour)
	pf, ok := model.IsPublicFault(err)
	if !ok || pf.Code != "SERVICE_UNAVAILABLE" {
		t.Fatalf("expected SERVICE_UNAVAILABLE for oversized record, got %v", err)
	}
}

func TestReserveSourceKeysTx(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()

	k1 := store.cfg.RedisKey("src-key", "KD1")
	k2 := store.cfg.RedisKey("src-key", "KD2")
	k3 := store.cfg.RedisKey("src-key", "KD3")

	ok, err := store.ReserveSourceKeysTx(ctx, []string{k1, k2}, "op-1")
	if err != nil || !ok {
		t.Fatalf("expected initial reservation ok, got %v err=%v", ok, err)
	}
	ok, err = store.ReserveSourceKeysTx(ctx, []string{k2, k3}, "op-2")
	if err != nil || ok {
		t.Fatalf("expected overlapping reservation rejected, got %v err=%v", ok, err)
	}
	owner3, err := store.LockOwner(ctx, k3)
	if err != nil || owner3 != "" {
		t.Fatalf("rejected reservation must not reserve k3, got %q err=%v", owner3, err)
	}
	owner, err := store.LockOwner(ctx, k2)
	if err != nil || owner != "op-1" {
		t.Fatalf("expected k2 to remain owned by op-1, got %q err=%v", owner, err)
	}
}
