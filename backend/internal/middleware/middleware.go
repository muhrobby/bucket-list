package middleware

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
)

const (
	localRequestID = "requestID"
	localPrincipal = "principal"
	localExpiresAt = "expiresAt"
	exposeHeaders  = "Retry-After, Content-Disposition, X-Export-Count, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result"
)

func sendFault(c fiber.Ctx, code string) error {
	pf := model.Fault(code)
	c.Set("Cache-Control", "no-store")
	return c.Status(pf.Status).JSON(fiber.Map{
		"error": pf,
	})
}

func RequestID() fiber.Handler {
	return func(c fiber.Ctx) error {
		id := strings.TrimSpace(c.Get("X-Request-ID"))
		if id == "" || len(id) > 128 {
			id = uuid.NewString()
		}
		c.Locals(localRequestID, id)
		c.Set("X-Request-ID", id)
		return c.Next()
	}
}

func GetRequestID(c fiber.Ctx) string {
	if v, ok := c.Locals(localRequestID).(string); ok {
		return v
	}
	return ""
}

func NoStore() fiber.Handler {
	return func(c fiber.Ctx) error {
		c.Set("Cache-Control", "no-store")
		return c.Next()
	}
}

func CORS(cfg *config.Config) fiber.Handler {
	return func(c fiber.Ctx) error {
		origin := strings.TrimSpace(c.Get("Origin"))
		if origin == "" {
			return c.Next()
		}
		if !cfg.IsAllowedOrigin(origin) {
			return sendFault(c, "ACCESS_DENIED")
		}
		c.Set("Access-Control-Allow-Origin", origin)
		c.Set("Vary", "Origin")
		c.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		c.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Request-ID")
		c.Set("Access-Control-Expose-Headers", exposeHeaders)
		c.Set("Access-Control-Max-Age", "600")
		if c.Method() == fiber.MethodOptions {
			return c.SendStatus(fiber.StatusNoContent)
		}
		return c.Next()
	}
}

func APIIPRateLimit(cfg *config.Config, store *storage.Store) fiber.Handler {
	return func(c fiber.Ctx) error {
		if c.Method() == fiber.MethodOptions {
			return c.Next()
		}
		rule := cfg.RateLimits.APIIP
		res, err := store.ConsumeRateLimit(c.Context(), "api-ip", c.IP(), rule.Limit, rule.Window)
		if err != nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}
		if !res.Allowed {
			c.Set("Retry-After", strconv.Itoa(res.RetryAfter))
			return sendFault(c, "RATE_LIMITED")
		}
		return c.Next()
	}
}

func ParseBearer(c fiber.Ctx) (string, error) {
	raw := strings.TrimSpace(c.Get("Authorization"))
	if raw == "" {
		return "", model.Fault("SESSION_INVALID")
	}
	scheme, token, ok := strings.Cut(raw, " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") || strings.TrimSpace(token) == "" {
		return "", model.Fault("SESSION_INVALID")
	}
	return strings.TrimSpace(token), nil
}

func SessionIDFromToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func RequireAuth(cfg *config.Config, store *storage.Store) fiber.Handler {
	return func(c fiber.Ctx) error {
		tokenStr, err := ParseBearer(c)
		if err != nil {
			return sendFault(c, "SESSION_INVALID")
		}
		claims, err := auth.ParseToken(cfg.JWTSecret, tokenStr)
		if err != nil {
			return sendFault(c, "SESSION_INVALID")
		}

		ctx := c.Context()
		revoked, err := store.IsJTIRevoked(ctx, claims.ID)
		if err != nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}
		if revoked {
			return sendFault(c, "SESSION_INVALID")
		}

		master, err := store.GetMasterAuth(ctx)
		if err != nil || master == nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}

		// Live revalidation against master:auth in Redis.
		var acc *model.StoredAuthUser
		for i := range master.Accounts {
			if master.Accounts[i].ID == claims.Subject {
				acc = &master.Accounts[i]
				break
			}
		}
		if acc == nil {
			return sendFault(c, "SESSION_INVALID")
		}
		if acc.RoleID != claims.RoleID || acc.StoreID != claims.StoreCode {
			return sendFault(c, "SESSION_INVALID")
		}
		if _, roleOK := master.RoleIDs[acc.RoleID]; !roleOK {
			return sendFault(c, "ACCESS_DENIED")
		}
		st, storeOK := master.Stores[acc.StoreID]
		if !storeOK {
			return sendFault(c, "ACCESS_DENIED")
		}
		currentPV := auth.PasswordVersion(cfg.JWTSecret, acc.NIK, acc.PasswordHash)
		if currentPV != claims.PwdVer {
			return sendFault(c, "SESSION_INVALID")
		}

		readRule := cfg.RateLimits.ReadAccount
		rl, err := store.ConsumeRateLimit(ctx, "read-account", acc.ID, readRule.Limit, readRule.Window)
		if err != nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}
		if !rl.Allowed {
			c.Set("Retry-After", strconv.Itoa(rl.RetryAfter))
			return sendFault(c, "RATE_LIMITED")
		}

		var expMs int64
		if claims.ExpiresAt != nil {
			expMs = claims.ExpiresAt.Time.UnixMilli()
		}
		principal := model.Principal{
			ID:        acc.ID,
			NIK:       acc.NIK,
			Name:      acc.Name,
			RoleID:    acc.RoleID,
			StoreCode: st.Site,
			StoreName: st.SiteName,
			SessionID: SessionIDFromToken(tokenStr),
		}
		c.Locals(localPrincipal, principal)
		c.Locals(localExpiresAt, expMs)
		return c.Next()
	}
}

func GetPrincipal(c fiber.Ctx) (model.Principal, int64, bool) {
	p, ok1 := c.Locals(localPrincipal).(model.Principal)
	exp, ok2 := c.Locals(localExpiresAt).(int64)
	return p, exp, ok1 && ok2
}

func RequireAdminRole() fiber.Handler {
	return func(c fiber.Ctx) error {
		p, _, ok := GetPrincipal(c)
		if !ok {
			return sendFault(c, "SESSION_INVALID")
		}
		if p.RoleID != "1" && p.RoleID != "2" {
			return sendFault(c, "ACCESS_DENIED")
		}
		return c.Next()
	}
}

func RejectQuery() fiber.Handler {
	return func(c fiber.Ctx) error {
		if len(c.Queries()) > 0 || len(c.Request().URI().QueryString()) > 0 {
			return sendFault(c, "INVALID_REQUEST")
		}
		return c.Next()
	}
}

func FileRateLimits(cfg *config.Config, store *storage.Store) fiber.Handler {
	return func(c fiber.Ctx) error {
		p, _, ok := GetPrincipal(c)
		if !ok {
			return sendFault(c, "SESSION_INVALID")
		}
		ctx := c.Context()

		accRule := cfg.RateLimits.FileAccount
		accRL, err := store.ConsumeRateLimit(ctx, "file-account", p.ID, accRule.Limit, accRule.Window)
		if err != nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}
		if !accRL.Allowed {
			c.Set("Retry-After", strconv.Itoa(accRL.RetryAfter))
			return sendFault(c, "RATE_LIMITED")
		}

		storeRule := cfg.RateLimits.FileStore
		storeRL, err := store.ConsumeRateLimit(ctx, "file-store", p.StoreCode, storeRule.Limit, storeRule.Window)
		if err != nil {
			return sendFault(c, "SERVICE_UNAVAILABLE")
		}
		if !storeRL.Allowed {
			c.Set("Retry-After", strconv.Itoa(storeRL.RetryAfter))
			return sendFault(c, "RATE_LIMITED")
		}
		return c.Next()
	}
}
