package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"

	"github.com/redis/go-redis/v9"
)

const MaxRedisRecordBytes = 512 * 1024

var (
	renewLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return 0`)

	releaseLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`)

	rateLimitScript = redis.NewScript(`
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}`)
)

type RateLimitResult struct {
	Allowed    bool
	Count      int64
	RetryAfter int
}

type Store struct {
	cfg    *config.Config
	client *redis.Client
}

func NewStore(cfg *config.Config) (*Store, error) {
	opts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		return nil, fmt.Errorf("parse REDIS_URL: %w", err)
	}
	client := redis.NewClient(opts)
	return &Store{cfg: cfg, client: client}, nil
}

func NewStoreWithClient(cfg *config.Config, client *redis.Client) *Store {
	return &Store{cfg: cfg, client: client}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.client.Ping(ctx).Err()
}

func (s *Store) Close() error {
	return s.client.Close()
}

func (s *Store) Config() *config.Config {
	return s.cfg
}

// --- Master Auth ---

func (s *Store) masterAuthKey() string {
	return s.cfg.RedisKey("master", "auth")
}

func (s *Store) SaveMasterAuth(ctx context.Context, data *model.MasterAuthData) error {
	b, err := json.Marshal(data)
	if err != nil {
		return fmt.Errorf("marshal master auth: %w", err)
	}
	return s.client.Set(ctx, s.masterAuthKey(), b, s.cfg.RedisTTL.Master).Err()
}

func (s *Store) GetMasterAuth(ctx context.Context) (*model.MasterAuthData, error) {
	raw, err := s.client.Get(ctx, s.masterAuthKey()).Bytes()
	if err != nil {
		return nil, err
	}
	var out model.MasterAuthData
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("unmarshal master auth: %w", err)
	}
	if out.RoleIDs == nil {
		out.RoleIDs = make(map[string]struct{})
	}
	if out.Stores == nil {
		out.Stores = make(map[string]model.Store)
	}
	return &out, nil
}

func (s *Store) HasMasterAuth(ctx context.Context) (bool, error) {
	n, err := s.client.Exists(ctx, s.masterAuthKey()).Result()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// --- Generic TTL Cache ---

func (s *Store) GetJSON(ctx context.Context, key string, dst any) (bool, error) {
	return s.GetJSONKey(ctx, key, dst)
}

func (s *Store) SetJSON(ctx context.Context, key string, val any, ttl time.Duration) error {
	b, err := json.Marshal(val)
	if err != nil {
		return fmt.Errorf("marshal json cache: %w", err)
	}
	return s.client.Set(ctx, key, b, ttl).Err()
}

func (s *Store) DeleteKey(ctx context.Context, key string) error {
	return s.client.Del(ctx, key).Err()
}

func (s *Store) DeleteKeys(ctx context.Context, keys ...string) error {
	if len(keys) == 0 {
		return nil
	}
	return s.client.Del(ctx, keys...).Err()
}

// --- Atomic Lua Locks ---

func (s *Store) AcquireLock(ctx context.Context, key, owner string, ttl time.Duration) (bool, error) {
	return s.client.SetNX(ctx, key, owner, ttl).Result()
}

func (s *Store) RenewLock(ctx context.Context, key, owner string, ttl time.Duration) (bool, error) {
	res, err := renewLockScript.Run(ctx, s.client, []string{key}, owner, ttl.Milliseconds()).Int64()
	if err != nil {
		return false, err
	}
	return res == 1, nil
}

func (s *Store) ReleaseLock(ctx context.Context, key, owner string) error {
	return releaseLockScript.Run(ctx, s.client, []string{key}, owner).Err()
}

func (s *Store) LockOwner(ctx context.Context, key string) (string, error) {
	val, err := s.client.Get(ctx, key).Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return val, err
}

// --- JWT Revocation ---

func (s *Store) RevokeJTI(ctx context.Context, jti string, ttl time.Duration) error {
	if ttl <= 0 {
		return nil
	}
	return s.client.Set(ctx, s.cfg.RedisKey("revoked", "jti", jti), "1", ttl).Err()
}

func (s *Store) IsJTIRevoked(ctx context.Context, jti string) (bool, error) {
	n, err := s.client.Exists(ctx, s.cfg.RedisKey("revoked", "jti", jti)).Result()
	if err != nil {
		return false, err
	}
	return n > 0, nil
}

// --- Fail-Closed Rate Limiter ---

func (s *Store) ConsumeRateLimit(ctx context.Context, bucket, key string, limit int, window time.Duration) (RateLimitResult, error) {
	windowSec := int64(math.Ceil(window.Seconds()))
	if windowSec < 1 {
		windowSec = 1
	}
	rk := s.cfg.RedisKey("rl", bucket, key)
	res, err := rateLimitScript.Run(ctx, s.client, []string{rk}, windowSec).Int64Slice()
	if err != nil {
		return RateLimitResult{}, err
	}
	if len(res) != 2 {
		return RateLimitResult{}, fmt.Errorf("unexpected rate limit script result length %d", len(res))
	}
	count, ttl := res[0], res[1]
	allowed := count <= int64(limit)
	retryAfter := 0
	if !allowed {
		if ttl < 1 {
			ttl = 1
		}
		retryAfter = int(ttl)
	}
	return RateLimitResult{
		Allowed:    allowed,
		Count:      count,
		RetryAfter: retryAfter,
	}, nil
}

// --- Progressive v2 Store (TxPipeline + 512 KiB record cap) ---

func marshalCapped(val any) ([]byte, error) {
	b, err := json.Marshal(val)
	if err != nil {
		return nil, fmt.Errorf("marshal progressive record: %w", err)
	}
	if len(b) > MaxRedisRecordBytes {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	return b, nil
}

func (s *Store) CreateExportsTx(ctx context.Context, records map[string]any, ttl time.Duration) error {
	if len(records) == 0 {
		return nil
	}
	encoded := make(map[string][]byte, len(records))
	for k, v := range records {
		b, err := marshalCapped(v)
		if err != nil {
			return err
		}
		encoded[k] = b
	}
	pipe := s.client.TxPipeline()
	for k, b := range encoded {
		pipe.Set(ctx, k, b, ttl)
	}
	_, err := pipe.Exec(ctx)
	return err
}

func (s *Store) GetJSONKey(ctx context.Context, key string, dst any) (bool, error) {
	raw, err := s.client.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) CreateOperationNX(ctx context.Context, key string, val any, ttl time.Duration) error {
	b, err := marshalCapped(val)
	if err != nil {
		return err
	}
	ok, err := s.client.SetNX(ctx, key, b, ttl).Result()
	if err != nil {
		return err
	}
	if !ok {
		return model.Fault("WRITE_BUSY")
	}
	return nil
}

func (s *Store) SaveCorrectionBundleTx(ctx context.Context, indexKey string, indexVal any, partRecords map[string]any, ttl time.Duration) error {
	idxBytes, err := marshalCapped(indexVal)
	if err != nil {
		return err
	}
	encoded := make(map[string][]byte, len(partRecords))
	for k, v := range partRecords {
		b, err := marshalCapped(v)
		if err != nil {
			return err
		}
		encoded[k] = b
	}
	pipe := s.client.TxPipeline()
	pipe.Set(ctx, indexKey, idxBytes, ttl)
	for k, b := range encoded {
		pipe.Set(ctx, k, b, ttl)
	}
	_, err = pipe.Exec(ctx)
	return err
}

// --- Admin Source Import Store (TxPipeline) ---

func (s *Store) sourcePreviewKey(id string) string {
	return s.cfg.RedisKey("source-import", "preview", id)
}

func (s *Store) sourceOpKey(id string) string {
	return s.cfg.RedisKey("source-import", "op", id)
}

func (s *Store) CreateSourcePreview(ctx context.Context, id string, val any, expiresAt time.Time) error {
	b, err := json.Marshal(val)
	if err != nil {
		return fmt.Errorf("marshal source preview: %w", err)
	}
	ttl := time.Until(expiresAt)
	if ttl <= 0 {
		ttl = time.Second
	}
	return s.client.Set(ctx, s.sourcePreviewKey(id), b, ttl).Err()
}

func (s *Store) GetSourcePreview(ctx context.Context, id string, dst any) (bool, error) {
	return s.GetJSONKey(ctx, s.sourcePreviewKey(id), dst)
}

func (s *Store) CreateSourceOperation(ctx context.Context, id string, val any) error {
	b, err := json.Marshal(val)
	if err != nil {
		return fmt.Errorf("marshal source op: %w", err)
	}
	ok, err := s.client.SetNX(ctx, s.sourceOpKey(id), b, 0).Result()
	if err != nil {
		return err
	}
	if !ok {
		return model.Fault("WRITE_BUSY")
	}
	return nil
}

func (s *Store) UpdateSourceOperation(ctx context.Context, id string, val any) error {
	b, err := json.Marshal(val)
	if err != nil {
		return fmt.Errorf("marshal source op: %w", err)
	}
	return s.client.Set(ctx, s.sourceOpKey(id), b, 0).Err()
}

func (s *Store) GetSourceOperation(ctx context.Context, id string, dst any) (bool, error) {
	return s.GetJSONKey(ctx, s.sourceOpKey(id), dst)
}

// ReserveSourceKeysTx atomically attempts permanent SetNX reservation for every Key D.
// Returns false without overwriting existing reservations if any key is already taken.
func (s *Store) ReserveSourceKeysTx(ctx context.Context, keys []string, opID string) (bool, error) {
	if len(keys) == 0 {
		return true, nil
	}
	pipe := s.client.TxPipeline()
	cmds := make([]*redis.BoolCmd, len(keys))
	for i, k := range keys {
		cmds[i] = pipe.SetNX(ctx, k, opID, 0)
	}
	if _, err := pipe.Exec(ctx); err != nil {
		return false, err
	}
	allReserved := true
	for _, cmd := range cmds {
		if !cmd.Val() {
			allReserved = false
			break
		}
	}
	return allReserved, nil
}
