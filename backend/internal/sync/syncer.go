package sync

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/google/uuid"
)

var (
	ErrSyncBusy      = errors.New("master auth sync lock is held by another instance")
	ErrEmptySnapshot = errors.New("master auth snapshot is empty; keeping existing cache")
)

const (
	defaultLockTTL                = 90 * time.Second
	defaultLeaseRenewInterval     = 30 * time.Second
	defaultBootstrapRetryInterval = 10 * time.Second
)

type Service struct {
	cfg    *config.Config
	store  *storage.Store
	sheets google.SheetsClient

	lockTTL                time.Duration
	leaseRenewInterval     time.Duration
	bootstrapRetryInterval time.Duration

	bootstrapped atomic.Bool
	wg           sync.WaitGroup
}

func NewService(cfg *config.Config, store *storage.Store, sheets google.SheetsClient) *Service {
	return &Service{
		cfg:                    cfg,
		store:                  store,
		sheets:                 sheets,
		lockTTL:                defaultLockTTL,
		leaseRenewInterval:     defaultLeaseRenewInterval,
		bootstrapRetryInterval: defaultBootstrapRetryInterval,
	}
}

func (s *Service) IsBootstrapped() bool {
	return s.bootstrapped.Load()
}

func (s *Service) Start(ctx context.Context) {
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.run(ctx)
	}()
}

func (s *Service) Wait() {
	s.wg.Wait()
}

func (s *Service) run(ctx context.Context) {
	// If Redis already holds a valid snapshot from another instance or restart, mark bootstrapped immediately.
	if has, err := s.store.HasMasterAuth(ctx); err == nil && has {
		s.bootstrapped.Store(true)
	}

	// Bootstrap loop until first successful sync or context cancellation.
	for !s.bootstrapped.Load() {
		if err := s.SyncOnce(ctx); err == nil {
			s.bootstrapped.Store(true)
			break
		} else if errors.Is(err, ErrSyncBusy) {
			if has, herr := s.store.HasMasterAuth(ctx); herr == nil && has {
				s.bootstrapped.Store(true)
				break
			}
		} else {
			log.Printf("master auth bootstrap sync error: %v", err)
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(s.bootstrapRetryInterval):
		}
	}

	ticker := time.NewTicker(s.cfg.RedisSyncInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.SyncOnce(ctx); err != nil && !errors.Is(err, ErrSyncBusy) {
				log.Printf("master auth periodic sync error: %v", err)
			}
		}
	}
}

func (s *Service) SyncOnce(ctx context.Context) error {
	lockKey := s.cfg.RedisKey("sync", "lock")
	owner := uuid.NewString()

	acquired, err := s.store.AcquireLock(ctx, lockKey, owner, s.lockTTL)
	if err != nil {
		return fmt.Errorf("acquire sync lock: %w", err)
	}
	if !acquired {
		return ErrSyncBusy
	}

	renewCtx, renewCancel := context.WithCancel(ctx)
	renewDone := make(chan struct{})
	go func() {
		defer close(renewDone)
		ticker := time.NewTicker(s.leaseRenewInterval)
		defer ticker.Stop()
		for {
			select {
			case <-renewCtx.Done():
				return
			case <-ticker.C:
				_, _ = s.store.RenewLock(renewCtx, lockKey, owner, s.lockTTL)
			}
		}
	}()
	defer func() {
		renewCancel()
		<-renewDone
		relCtx, relCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer relCancel()
		_ = s.store.ReleaseLock(relCtx, lockKey, owner)
	}()

	userRows, roleRows, storeRows, err := s.sheets.ReadMasterAuth(ctx)
	if err != nil {
		return fmt.Errorf("read master auth sheets: %w", err)
	}
	data, err := ParseMasterAuth(userRows, roleRows, storeRows, s.cfg.PasswordCacheSecret())
	if err != nil {
		return fmt.Errorf("parse master auth: %w", err)
	}

	// Empty-snapshot guard: protect existing valid cache from accidental blank sheet reads.
	if len(data.Accounts) == 0 || len(data.Stores) == 0 {
		if has, herr := s.store.HasMasterAuth(ctx); herr == nil && has {
			return ErrEmptySnapshot
		}
		return ErrEmptySnapshot
	}

	if err := s.store.SaveMasterAuth(ctx, data); err != nil {
		return fmt.Errorf("save master auth to redis: %w", err)
	}
	s.bootstrapped.Store(true)
	return nil
}

func headerIndexMap(rows [][]string, required ...string) (map[string]int, error) {
	if len(rows) == 0 {
		return nil, fmt.Errorf("sheet is empty (missing header row)")
	}
	idx := make(map[string]int, len(rows[0]))
	for i, h := range rows[0] {
		name := strings.TrimSpace(h)
		if name != "" {
			if _, dup := idx[name]; !dup {
				idx[name] = i
			}
		}
	}
	for _, req := range required {
		if _, ok := idx[req]; !ok {
			return nil, fmt.Errorf("missing required header %q", req)
		}
	}
	return idx, nil
}

func cellAt(row []string, idx int) string {
	if idx < 0 || idx >= len(row) {
		return ""
	}
	return row[idx]
}

// ParseMasterAuth parses user, role, and store sheets into Redis-ready MasterAuthData.
// Plain-text passwords are ALWAYS hashed into $hmac-sha256$ before returning.
// Per-user role_id/store validity is checked at login/auth time so non-store rows
// in the shared auth spreadsheet do not break global sync.
func ParseMasterAuth(userRows, roleRows, storeRows [][]string, cacheSecret string) (*model.MasterAuthData, error) {
	roleIdx, err := headerIndexMap(roleRows, "id", "roles")
	if err != nil {
		return nil, fmt.Errorf("role sheet: %w", err)
	}
	roleIDs := make(map[string]struct{}, len(roleRows)-1)
	for r := 1; r < len(roleRows); r++ {
		id := strings.TrimSpace(cellAt(roleRows[r], roleIdx["id"]))
		if id == "" {
			continue
		}
		if _, dup := roleIDs[id]; dup {
			return nil, fmt.Errorf("duplicate role.id %q at row %d", id, r+1)
		}
		roleIDs[id] = struct{}{}
	}

	storeIdx, err := headerIndexMap(storeRows, "site", "site_name")
	if err != nil {
		return nil, fmt.Errorf("store sheet: %w", err)
	}
	stores := make(map[string]model.Store, len(storeRows)-1)
	for r := 1; r < len(storeRows); r++ {
		site := strings.TrimSpace(cellAt(storeRows[r], storeIdx["site"]))
		if site == "" {
			continue
		}
		if _, dup := stores[site]; dup {
			return nil, fmt.Errorf("duplicate store.site %q at row %d", site, r+1)
		}
		stores[site] = model.Store{
			Site:     site,
			SiteName: strings.TrimSpace(cellAt(storeRows[r], storeIdx["site_name"])),
		}
	}

	userIdx, err := headerIndexMap(userRows, "id", "user", "Nama", "password", "role_id", "store")
	if err != nil {
		return nil, fmt.Errorf("user sheet: %w", err)
	}
	seenUserIDs := make(map[string]struct{}, len(userRows)-1)
	accounts := make([]model.StoredAuthUser, 0, len(userRows)-1)
	for r := 1; r < len(userRows); r++ {
		row := userRows[r]
		id := strings.TrimSpace(cellAt(row, userIdx["id"]))
		nik := strings.TrimSpace(cellAt(row, userIdx["user"]))
		if id == "" && nik == "" {
			continue
		}
		if id == "" {
			return nil, fmt.Errorf("empty user.id at row %d", r+1)
		}
		if _, dup := seenUserIDs[id]; dup {
			return nil, fmt.Errorf("duplicate user.id %q at row %d", id, r+1)
		}
		seenUserIDs[id] = struct{}{}

		// Do NOT trim password.
		rawPassword := cellAt(row, userIdx["password"])
		passwordHash := ""
		if rawPassword != "" {
			passwordHash = auth.HashPasswordForCache(cacheSecret, nik, rawPassword)
		}
		accounts = append(accounts, model.StoredAuthUser{
			ID:           id,
			NIK:          nik,
			Name:         strings.TrimSpace(cellAt(row, userIdx["Nama"])),
			PasswordHash: passwordHash,
			RoleID:       strings.TrimSpace(cellAt(row, userIdx["role_id"])),
			StoreID:      strings.TrimSpace(cellAt(row, userIdx["store"])),
		})
	}

	return &model.MasterAuthData{
		Accounts: accounts,
		RoleIDs:  roleIDs,
		Stores:   stores,
	}, nil
}
