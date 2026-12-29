package config

import (
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/joho/godotenv"
)

type RedisTTLConfig struct {
	Master    time.Duration
	Bucket    time.Duration
	Options   time.Duration
	LoginFail time.Duration
}

type RateLimitRule struct {
	Limit  int
	Window time.Duration
}

type RateLimitConfig struct {
	APIIP           RateLimitRule
	LoginIP         RateLimitRule
	LoginIdentityIP RateLimitRule
	LoginIdentity   RateLimitRule
	ReadAccount     RateLimitRule
	SubmitAccount   RateLimitRule
	SubmitGroup     RateLimitRule
	FileAccount     RateLimitRule
	FileStore       RateLimitRule
}

type AuthSheetsConfig struct {
	SpreadsheetID string
	UserSheet     string
	RoleSheet     string
	StoreSheet    string
}

type BucketSheetsConfig struct {
	SpreadsheetID string
	DataSheet     string
	InputSheet    string
	TPSheet       string
	ReasonSheet   string
	AuditSheet    string
}

type Config struct {
	AppEnv                string
	Port                  int
	JWTSecret             string
	AuthHMACKey           string
	JWTTTL                time.Duration
	AllowedOrigins        map[string]struct{}
	TrustedProxies        []string
	EnableSwagger         bool
	BusinessTimezone      string
	BusinessLocation      *time.Location
	FileJobMaxConcurrency int
	JSONBodyLimitBytes    int
	LoginNIKMaxLength     int
	LoginPasswordMaxLen   int

	RedisURL          string
	RedisKeyPrefix    string
	RedisSyncInterval time.Duration
	RedisTTL          RedisTTLConfig

	GoogleServiceAccountEmail string
	GooglePrivateKey          string
	SheetsTimeout             time.Duration

	AuthSheets   AuthSheetsConfig
	BucketSheets BucketSheetsConfig
	RateLimits   RateLimitConfig
}

func Load() (*Config, error) {
	// Optional for local development; never fail if .env is absent.
	_ = godotenv.Load()

	appEnv := strings.ToLower(getEnvDefault("APP_ENV", "development"))
	switch appEnv {
	case "development", "staging", "production":
	default:
		return nil, fmt.Errorf("APP_ENV must be development, staging, or production")
	}

	port, err := getEnvIntRange("PORT", 8080, 1, 65535)
	if err != nil {
		return nil, err
	}

	jwtSecret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	if len(jwtSecret) < 32 {
		return nil, fmt.Errorf("JWT_SECRET must be at least 32 characters")
	}

	authHMACKey := strings.TrimSpace(os.Getenv("AUTH_HMAC_KEY"))
	if authHMACKey != "" && len(authHMACKey) < 32 {
		return nil, fmt.Errorf("AUTH_HMAC_KEY must be at least 32 characters when set")
	}

	jwtTTL, err := getEnvDuration("JWT_TTL", 8*time.Hour)
	if err != nil || jwtTTL <= 0 {
		return nil, fmt.Errorf("JWT_TTL must be a positive duration")
	}

	allowedOrigins, err := parseAllowedOrigins(os.Getenv("ALLOWED_ORIGIN"), appEnv == "production")
	if err != nil {
		return nil, err
	}

	trustedProxies, err := parseTrustedProxies(os.Getenv("TRUSTED_PROXIES"))
	if err != nil {
		return nil, err
	}

	enableSwagger, err := getEnvBool("ENABLE_SWAGGER", false)
	if err != nil {
		return nil, err
	}

	businessTZ := getEnvDefault("BUSINESS_TIMEZONE", "Asia/Jakarta")
	businessLoc, err := time.LoadLocation(businessTZ)
	if err != nil {
		return nil, fmt.Errorf("invalid BUSINESS_TIMEZONE %q: %w", businessTZ, err)
	}

	concurrency, err := getEnvIntRange("FILE_JOB_MAX_CONCURRENCY", 3, 1, 16)
	if err != nil {
		return nil, err
	}

	jsonBodyLimit, err := getEnvIntRange("JSON_BODY_LIMIT_BYTES", 65536, 1024, 1024*1024)
	if err != nil {
		return nil, err
	}

	nikMaxLen, err := getEnvIntRange("LOGIN_NIK_MAX_LENGTH", 64, 1, 256)
	if err != nil {
		return nil, err
	}

	pwdMaxLen, err := getEnvIntRange("LOGIN_PASSWORD_MAX_LENGTH", 128, 1, 1024)
	if err != nil {
		return nil, err
	}

	redisURL := strings.TrimSpace(os.Getenv("REDIS_URL"))
	if err := validateRedisURL(redisURL); err != nil {
		return nil, err
	}

	redisPrefix := getEnvDefault("REDIS_KEY_PREFIX", "bucket-list:")
	if !strings.HasSuffix(redisPrefix, ":") {
		return nil, fmt.Errorf("REDIS_KEY_PREFIX must end with ':'")
	}

	ttlMaster, err := getEnvDuration("REDIS_TTL_MASTER", 15*time.Minute)
	if err != nil || ttlMaster <= 0 {
		return nil, fmt.Errorf("REDIS_TTL_MASTER must be a positive duration")
	}

	syncInterval, err := getEnvDuration("REDIS_SYNC_INTERVAL", 5*time.Minute)
	if err != nil || syncInterval <= 0 {
		return nil, fmt.Errorf("REDIS_SYNC_INTERVAL must be a positive duration")
	}
	if syncInterval >= ttlMaster {
		return nil, fmt.Errorf("REDIS_SYNC_INTERVAL (%s) must be shorter than REDIS_TTL_MASTER (%s)", syncInterval, ttlMaster)
	}

	ttlBucket, err := getEnvDuration("REDIS_TTL_BUCKET", 30*time.Second)
	if err != nil || ttlBucket <= 0 {
		return nil, fmt.Errorf("REDIS_TTL_BUCKET must be a positive duration")
	}

	ttlOptions, err := getEnvDuration("REDIS_TTL_OPTIONS", 5*time.Minute)
	if err != nil || ttlOptions <= 0 {
		return nil, fmt.Errorf("REDIS_TTL_OPTIONS must be a positive duration")
	}

	ttlLoginFail, err := getEnvDuration("REDIS_TTL_LOGIN_FAIL", 15*time.Minute)
	if err != nil || ttlLoginFail <= 0 {
		return nil, fmt.Errorf("REDIS_TTL_LOGIN_FAIL must be a positive duration")
	}

	saEmail := strings.TrimSpace(os.Getenv("GOOGLE_SERVICE_ACCOUNT_EMAIL"))
	if saEmail == "" {
		return nil, fmt.Errorf("GOOGLE_SERVICE_ACCOUNT_EMAIL is required")
	}

	privateKey := strings.ReplaceAll(os.Getenv("GOOGLE_PRIVATE_KEY"), `\n`, "\n")
	if strings.TrimSpace(privateKey) == "" {
		return nil, fmt.Errorf("GOOGLE_PRIVATE_KEY is required")
	}

	sheetsTimeout, err := getEnvDuration("SHEETS_TIMEOUT", 15*time.Second)
	if err != nil || sheetsTimeout <= 0 {
		return nil, fmt.Errorf("SHEETS_TIMEOUT must be a positive duration")
	}

	authSpreadsheetID := strings.TrimSpace(os.Getenv("AUTH_SPREADSHEET_ID"))
	if authSpreadsheetID == "" {
		return nil, fmt.Errorf("AUTH_SPREADSHEET_ID is required")
	}
	authSheets := AuthSheetsConfig{
		SpreadsheetID: authSpreadsheetID,
		UserSheet:     getEnvDefault("SHEET_NAME_AUTH", "user"),
		RoleSheet:     getEnvDefault("SHEET_NAME_ROLE", "role"),
		StoreSheet:    getEnvDefault("SHEET_NAME_STORE", "store"),
	}
	if err := ensureUniqueNames("auth", authSheets.UserSheet, authSheets.RoleSheet, authSheets.StoreSheet); err != nil {
		return nil, err
	}

	bucketSpreadsheetID := strings.TrimSpace(os.Getenv("BUCKET_SPREADSHEET_ID"))
	if bucketSpreadsheetID == "" {
		return nil, fmt.Errorf("BUCKET_SPREADSHEET_ID is required")
	}
	bucketSheets := BucketSheetsConfig{
		SpreadsheetID: bucketSpreadsheetID,
		DataSheet:     getEnvDefault("SHEET_NAME_BUCKET_DATA", "Bucket List Data"),
		InputSheet:    getEnvDefault("SHEET_NAME_BUCKET_INPUT", "Bucket List Input"),
		TPSheet:       getEnvDefault("SHEET_NAME_BUCKET_TP", "TP"),
		ReasonSheet:   getEnvDefault("SHEET_NAME_BUCKET_REASON", "Reason"),
		AuditSheet:    getEnvDefault("SHEET_NAME_BUCKET_AUDIT", "Bucket List Audit"),
	}
	if err := ensureUniqueNames(
		"bucket",
		bucketSheets.DataSheet,
		bucketSheets.InputSheet,
		bucketSheets.TPSheet,
		bucketSheets.ReasonSheet,
		bucketSheets.AuditSheet,
	); err != nil {
		return nil, err
	}

	rateLimits, err := loadRateLimits(ttlLoginFail)
	if err != nil {
		return nil, err
	}

	return &Config{
		AppEnv:                    appEnv,
		Port:                      port,
		JWTSecret:                 jwtSecret,
		AuthHMACKey:               authHMACKey,
		JWTTTL:                    jwtTTL,
		AllowedOrigins:            allowedOrigins,
		TrustedProxies:            trustedProxies,
		EnableSwagger:             enableSwagger,
		BusinessTimezone:          businessTZ,
		BusinessLocation:          businessLoc,
		FileJobMaxConcurrency:     concurrency,
		JSONBodyLimitBytes:        jsonBodyLimit,
		LoginNIKMaxLength:         nikMaxLen,
		LoginPasswordMaxLen:       pwdMaxLen,
		RedisURL:                  redisURL,
		RedisKeyPrefix:            redisPrefix,
		RedisSyncInterval:         syncInterval,
		RedisTTL:                  RedisTTLConfig{Master: ttlMaster, Bucket: ttlBucket, Options: ttlOptions, LoginFail: ttlLoginFail},
		GoogleServiceAccountEmail: saEmail,
		GooglePrivateKey:          privateKey,
		SheetsTimeout:             sheetsTimeout,
		AuthSheets:                authSheets,
		BucketSheets:              bucketSheets,
		RateLimits:                rateLimits,
	}, nil
}

func (c *Config) RedisKey(parts ...string) string {
	if len(parts) == 0 {
		return c.RedisKeyPrefix
	}
	escaped := make([]string, len(parts))
	for i, part := range parts {
		p := strings.ReplaceAll(part, "%", "%25")
		p = strings.ReplaceAll(p, ":", "%3A")
		escaped[i] = p
	}
	return c.RedisKeyPrefix + strings.Join(escaped, ":")
}

func (c *Config) PasswordCacheSecret() string {
	if c.AuthHMACKey != "" {
		return c.AuthHMACKey
	}
	return c.JWTSecret
}

func (c *Config) IsAllowedOrigin(origin string) bool {
	if origin == "" {
		return false
	}
	_, ok := c.AllowedOrigins[strings.TrimSpace(origin)]
	return ok
}

func (c *Config) TrustedProxyList() []string {
	out := make([]string, len(c.TrustedProxies))
	copy(out, c.TrustedProxies)
	return out
}

func getEnvDefault(key, fallback string) string {
	if val, ok := os.LookupEnv(key); ok && strings.TrimSpace(val) != "" {
		return strings.TrimSpace(val)
	}
	return fallback
}

func getEnvIntRange(key string, fallback, minVal, maxVal int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	val, err := strconv.Atoi(raw)
	if err != nil || val < minVal || val > maxVal {
		return 0, fmt.Errorf("%s must be an integer between %d and %d", key, minVal, maxVal)
	}
	return val, nil
}

func getEnvBool(key string, fallback bool) (bool, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	val, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return val, nil
}

func getEnvDuration(key string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	return time.ParseDuration(raw)
}

func validateRedisURL(raw string) error {
	if raw == "" {
		return fmt.Errorf("REDIS_URL is required")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("invalid REDIS_URL: %w", err)
	}
	if u.Scheme != "redis" && u.Scheme != "rediss" {
		return fmt.Errorf("REDIS_URL scheme must be redis or rediss")
	}
	if u.Host == "" {
		return fmt.Errorf("REDIS_URL host is required")
	}
	return nil
}

func parseAllowedOrigins(raw string, requireHTTPS bool) (map[string]struct{}, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, fmt.Errorf("ALLOWED_ORIGIN is required")
	}
	origins := make(map[string]struct{})
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		u, err := url.Parse(entry)
		if err != nil || u.Scheme == "" || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
			return nil, fmt.Errorf("invalid ALLOWED_ORIGIN entry %q", entry)
		}
		if u.Scheme != "http" && u.Scheme != "https" {
			return nil, fmt.Errorf("ALLOWED_ORIGIN scheme must be http or https: %q", entry)
		}
		if requireHTTPS && u.Scheme != "https" {
			return nil, fmt.Errorf("ALLOWED_ORIGIN must use https in production: %q", entry)
		}
		origins[u.Scheme+"://"+u.Host] = struct{}{}
	}
	if len(origins) == 0 {
		return nil, fmt.Errorf("ALLOWED_ORIGIN must contain at least one origin")
	}
	return origins, nil
}

func parseTrustedProxies(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	var proxies []string
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if _, err := netip.ParseAddr(entry); err != nil {
			if _, cidrErr := netip.ParsePrefix(entry); cidrErr != nil {
				return nil, fmt.Errorf("invalid TRUSTED_PROXIES entry %q", entry)
			}
		}
		proxies = append(proxies, entry)
	}
	return proxies, nil
}

func ensureUniqueNames(group string, names ...string) error {
	seen := make(map[string]struct{}, len(names))
	for _, n := range names {
		if strings.TrimSpace(n) == "" {
			return fmt.Errorf("%s sheet name cannot be empty", group)
		}
		if _, exists := seen[n]; exists {
			return fmt.Errorf("duplicate %s sheet name %q", group, n)
		}
		seen[n] = struct{}{}
	}
	return nil
}

func loadRateLimits(loginFailWindow time.Duration) (RateLimitConfig, error) {
	apiLimit, err := getEnvIntRange("RATE_LIMIT_API_IP", 300, 1, 100000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	apiWindow, err := getEnvDuration("RATE_LIMIT_API_IP_WINDOW", 60*time.Second)
	if err != nil || apiWindow <= 0 {
		return RateLimitConfig{}, fmt.Errorf("RATE_LIMIT_API_IP_WINDOW must be a positive duration")
	}
	loginIPLimit, err := getEnvIntRange("RATE_LIMIT_LOGIN_IP", 30, 1, 10000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	loginIdentityIPLimit, err := getEnvIntRange("RATE_LIMIT_LOGIN_IDENTITY_IP", 10, 1, 10000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	loginIdentityLimit, err := getEnvIntRange("RATE_LIMIT_LOGIN_IDENTITY", 15, 1, 10000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	readAccountLimit, err := getEnvIntRange("RATE_LIMIT_READ_ACCOUNT", 120, 1, 100000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	submitAccountLimit, err := getEnvIntRange("RATE_LIMIT_SUBMIT_ACCOUNT", 30, 1, 10000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	submitGroupLimit, err := getEnvIntRange("RATE_LIMIT_SUBMIT_GROUP", 10, 1, 1000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	fileAccountLimit, err := getEnvIntRange("RATE_LIMIT_FILE_ACCOUNT", 10, 1, 1000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	fileStoreLimit, err := getEnvIntRange("RATE_LIMIT_FILE_STORE", 20, 1, 1000)
	if err != nil {
		return RateLimitConfig{}, err
	}
	return RateLimitConfig{
		APIIP:           RateLimitRule{Limit: apiLimit, Window: apiWindow},
		LoginIP:         RateLimitRule{Limit: loginIPLimit, Window: loginFailWindow},
		LoginIdentityIP: RateLimitRule{Limit: loginIdentityIPLimit, Window: loginFailWindow},
		LoginIdentity:   RateLimitRule{Limit: loginIdentityLimit, Window: loginFailWindow},
		ReadAccount:     RateLimitRule{Limit: readAccountLimit, Window: 60 * time.Second},
		SubmitAccount:   RateLimitRule{Limit: submitAccountLimit, Window: 60 * time.Second},
		SubmitGroup:     RateLimitRule{Limit: submitGroupLimit, Window: 60 * time.Second},
		FileAccount:     RateLimitRule{Limit: fileAccountLimit, Window: 60 * time.Second},
		FileStore:       RateLimitRule{Limit: fileStoreLimit, Window: 60 * time.Second},
	}, nil
}
