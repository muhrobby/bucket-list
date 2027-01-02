package config

import (
	"testing"
	"time"
)

func setValidEnv(t *testing.T) {
	t.Helper()
	envs := map[string]string{
		"APP_ENV":                      "production",
		"PORT":                         "8080",
		"JWT_SECRET":                   "0123456789abcdef0123456789abcdef",
		"JWT_TTL":                      "8h",
		"ALLOWED_ORIGIN":               "https://bucket.example.com,https://sites.google.com",
		"TRUSTED_PROXIES":              "127.0.0.1,10.0.0.0/8",
		"BUSINESS_TIMEZONE":            "Asia/Jakarta",
		"REDIS_URL":                    "redis://:secret@bucket-redis:6379/0",
		"REDIS_KEY_PREFIX":             "bucket-list:",
		"REDIS_TTL_MASTER":             "15m",
		"REDIS_SYNC_INTERVAL":          "5m",
		"REDIS_TTL_BUCKET":             "30s",
		"REDIS_TTL_OPTIONS":            "5m",
		"REDIS_TTL_LOGIN_FAIL":         "15m",
		"GOOGLE_SERVICE_ACCOUNT_EMAIL": "svc@example.iam.gserviceaccount.com",
		"GOOGLE_PRIVATE_KEY":           "-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n",
		"SHEETS_TIMEOUT":               "15s",
		"AUTH_SPREADSHEET_ID":          "auth-sheet-id",
		"SHEET_NAME_AUTH":              "user",
		"SHEET_NAME_ROLE":              "role",
		"SHEET_NAME_STORE":             "store",
		"BUCKET_SPREADSHEET_ID":        "bucket-sheet-id",
		"SHEET_NAME_BUCKET_DATA":       "Bucket List Data",
		"SHEET_NAME_BUCKET_INPUT":      "Bucket List Input",
		"SHEET_NAME_BUCKET_TP":         "TP",
		"SHEET_NAME_BUCKET_REASON":     "Reason",
		"SHEET_NAME_BUCKET_AUDIT":      "Bucket List Audit",
		"FILE_JOB_MAX_CONCURRENCY":     "3",
	}
	for k, v := range envs {
		t.Setenv(k, v)
	}
}

func TestLoadValidAndHelpers(t *testing.T) {
	setValidEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("expected valid config, got %v", err)
	}
	if cfg.RedisKey("user", "a:b%c") != "bucket-list:user:a%3Ab%25c" {
		t.Fatalf("unexpected redis key escaping: %s", cfg.RedisKey("user", "a:b%c"))
	}
	if !cfg.IsAllowedOrigin("https://bucket.example.com") || cfg.IsAllowedOrigin("https://evil.com") {
		t.Fatalf("origin allowlist mismatch")
	}
	if cfg.RedisTTL.Master != 15*time.Minute || cfg.RedisTTL.Bucket != 30*time.Second {
		t.Fatalf("unexpected TTLs: %+v", cfg.RedisTTL)
	}
	if cfg.FileJobMaxConcurrency != 3 {
		t.Fatalf("unexpected concurrency: %d", cfg.FileJobMaxConcurrency)
	}
	if cfg.PasswordCacheSecret() == "" {
		t.Fatalf("expected non-empty fallback PasswordCacheSecret")
	}
}

func TestLoadValidationErrors(t *testing.T) {
	cases := []struct {
		name string
		key  string
		val  string
	}{
		{"short_jwt_secret", "JWT_SECRET", "short"},
		{"sync_not_shorter_than_ttl", "REDIS_SYNC_INTERVAL", "15m"},
		{"duplicate_auth_sheets", "SHEET_NAME_ROLE", "user"},
		{"duplicate_bucket_sheets", "SHEET_NAME_BUCKET_INPUT", "Bucket List Data"},
		{"invalid_timezone", "BUSINESS_TIMEZONE", "Mars/Olympus"},
		{"http_origin_in_prod", "ALLOWED_ORIGIN", "http://bucket.example.com"},
		{"invalid_concurrency", "FILE_JOB_MAX_CONCURRENCY", "0"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			setValidEnv(t)
			t.Setenv(tc.key, tc.val)
			if _, err := Load(); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
		})
	}
}
