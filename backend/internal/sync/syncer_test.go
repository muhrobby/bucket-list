package sync

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/api/sheets/v4"
)

type fakeSheets struct {
	fn func(ctx context.Context) ([][]string, [][]string, [][]string, error)
}

func (f *fakeSheets) ReadMasterAuth(ctx context.Context) ([][]string, [][]string, [][]string, error) {
	return f.fn(ctx)
}
func (f *fakeSheets) ReadBucketSource(context.Context) ([][]string, [][]string, error) {
	return nil, nil, nil
}
func (f *fakeSheets) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	return nil, nil, nil
}
func (f *fakeSheets) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil, nil
}
func (f *fakeSheets) ReadAuditJournal(context.Context) ([][]string, error)          { return nil, nil }
func (f *fakeSheets) GetSpreadsheetSheetIDs(context.Context) (map[string]int64, error) { return nil, nil }
func (f *fakeSheets) BatchUpdate(context.Context, *sheets.BatchUpdateSpreadsheetRequest) error {
	return nil
}
func (f *fakeSheets) ReadSourceDataRows(context.Context) ([][]string, error)    { return nil, nil }
func (f *fakeSheets) AppendSourceDataRows(context.Context, [][]string) error      { return nil }

func newTestSyncDeps(t *testing.T, sheetsFn func(context.Context) ([][]string, [][]string, [][]string, error)) (*config.Config, *storage.Store, *fakeSheets, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		JWTSecret:         "0123456789abcdef0123456789abcdef",
		RedisKeyPrefix:    "bucket-list:",
		RedisSyncInterval: 5 * time.Minute,
		RedisTTL: config.RedisTTLConfig{
			Master: 15 * time.Minute,
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	return cfg, storage.NewStoreWithClient(cfg, client), &fakeSheets{fn: sheetsFn}, mr
}

func TestParseMasterAuthHashesPlainAndPreservesBcrypt(t *testing.T) {
	bHash, err := bcrypt.GenerateFromPassword([]byte("SecretBcrypt1"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("bcrypt gen error: %v", err)
	}
	userRows := [][]string{
		{"id", "user", "Nama", "password", "role_id", "store"},
		{"u1", "1001", "Ani", "PlainSecret!", "3", "S001"},
		{"u2", "1001", "Budi", string(bHash), "3", ""},
	}
	roleRows := [][]string{
		{"id", "roles"},
		{"1", "Admin"},
		{"3", "Store"},
	}
	storeRows := [][]string{
		{"site", "site_name"},
		{"S001", "Store 001"},
	}

	data, err := ParseMasterAuth(userRows, roleRows, storeRows, "0123456789abcdef0123456789abcdef")
	if err != nil {
		t.Fatalf("ParseMasterAuth error: %v", err)
	}
	if len(data.Accounts) != 2 {
		t.Fatalf("expected 2 accounts (duplicate NIK allowed with distinct id), got %d", len(data.Accounts))
	}
	if !strings.HasPrefix(data.Accounts[0].PasswordHash, "$hmac-sha256$") {
		t.Fatalf("expected plaintext hashed to $hmac-sha256$, got %q", data.Accounts[0].PasswordHash)
	}
	if data.Accounts[1].PasswordHash != string(bHash) {
		t.Fatalf("expected bcrypt hash preserved verbatim")
	}
	if _, ok := data.RoleIDs["3"]; !ok || data.Stores["S001"].SiteName != "Store 001" {
		t.Fatalf("unexpected roles/stores parsed: %+v", data)
	}

	// Reject duplicate user.id
	dupUsers := [][]string{
		{"id", "user", "Nama", "password", "role_id", "store"},
		{"u1", "1001", "Ani", "p1", "3", "S001"},
		{"u1", "1002", "Budi", "p2", "3", "S001"},
	}
	if _, err := ParseMasterAuth(dupUsers, roleRows, storeRows, "secret"); err == nil {
		t.Fatalf("expected duplicate user.id rejected")
	}

	// Reject duplicate role.id
	dupRoles := [][]string{{"id", "roles"}, {"1", "A"}, {"1", "B"}}
	if _, err := ParseMasterAuth(userRows, dupRoles, storeRows, "secret"); err == nil {
		t.Fatalf("expected duplicate role.id rejected")
	}

	// Reject duplicate store.site
	dupStores := [][]string{{"site", "site_name"}, {"S001", "A"}, {"S001", "B"}}
	if _, err := ParseMasterAuth(userRows, roleRows, dupStores, "secret"); err == nil {
		t.Fatalf("expected duplicate store.site rejected")
	}

	// Reject missing required header
	badUsers := [][]string{{"id", "user", "Nama", "role_id", "store"}}
	if _, err := ParseMasterAuth(badUsers, roleRows, storeRows, "secret"); err == nil {
		t.Fatalf("expected missing password header rejected")
	}
}

func TestSyncOnceEmptySnapshotGuard(t *testing.T) {
	cfg, store, sheetsMock, _ := newTestSyncDeps(t, func(context.Context) ([][]string, [][]string, [][]string, error) {
		return [][]string{{"id", "user", "Nama", "password", "role_id", "store"}},
			[][]string{{"id", "roles"}, {"3", "Store"}},
			[][]string{{"site", "site_name"}, {"S001", "Store 001"}},
			nil
	})
	ctx := context.Background()
	existing := &model.MasterAuthData{
		Accounts: []model.StoredAuthUser{{ID: "u1", NIK: "1001", Name: "Ani", PasswordHash: "$hmac-sha256$x", RoleID: "3", StoreID: "S001"}},
		RoleIDs:  map[string]struct{}{"3": {}},
		Stores:   map[string]model.Store{"S001": {Site: "S001", SiteName: "Store 001"}},
	}
	if err := store.SaveMasterAuth(ctx, existing); err != nil {
		t.Fatalf("seed error: %v", err)
	}

	svc := NewService(cfg, store, sheetsMock)
	err := svc.SyncOnce(ctx)
	if !errors.Is(err, ErrEmptySnapshot) {
		t.Fatalf("expected ErrEmptySnapshot, got %v", err)
	}
	got, err := store.GetMasterAuth(ctx)
	if err != nil || len(got.Accounts) != 1 {
		t.Fatalf("expected existing cache intact, got %+v err=%v", got, err)
	}
}

func TestSyncOnceLockContention(t *testing.T) {
	cfg, store, sheetsMock, _ := newTestSyncDeps(t, func(context.Context) ([][]string, [][]string, [][]string, error) {
		t.Fatal("sheets should not be called when lock is held")
		return nil, nil, nil, nil
	})
	ctx := context.Background()
	ok, err := store.AcquireLock(ctx, cfg.RedisKey("sync", "lock"), "other-instance", time.Minute)
	if err != nil || !ok {
		t.Fatalf("lock seed failed: %v %v", ok, err)
	}
	svc := NewService(cfg, store, sheetsMock)
	if err := svc.SyncOnce(ctx); !errors.Is(err, ErrSyncBusy) {
		t.Fatalf("expected ErrSyncBusy, got %v", err)
	}
}

func TestStartBootstrapRetryAndShutdown(t *testing.T) {
	var calls atomic.Int32
	cfg, store, sheetsMock, _ := newTestSyncDeps(t, func(context.Context) ([][]string, [][]string, [][]string, error) {
		if calls.Add(1) == 1 {
			return nil, nil, nil, errors.New("temporary network error")
		}
		return [][]string{{"id", "user", "Nama", "password", "role_id", "store"}, {"u1", "1001", "Ani", "pw", "3", "S1"}},
			[][]string{{"id", "roles"}, {"3", "Store"}},
			[][]string{{"site", "site_name"}, {"S1", "Store 1"}},
			nil
	})
	svc := NewService(cfg, store, sheetsMock)
	svc.bootstrapRetryInterval = 25 * time.Millisecond

	ctx, cancel := context.WithCancel(context.Background())
	svc.Start(ctx)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if svc.IsBootstrapped() {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if !svc.IsBootstrapped() {
		cancel()
		svc.Wait()
		t.Fatalf("expected service to bootstrap after retry")
	}

	cancel()
	done := make(chan struct{})
	go func() {
		svc.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("expected Wait() to return promptly on ctx cancel")
	}
}
