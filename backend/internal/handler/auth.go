package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"
	"time"

	"bucket-list/backend/internal/auth"
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/gofiber/fiber/v3"
)

type loginRequest struct {
	NIK      string `json:"nik"`
	Password string `json:"password"`
}

type AuthHandler struct {
	cfg   *config.Config
	store *storage.Store
}

func NewAuthHandler(cfg *config.Config, store *storage.Store) *AuthHandler {
	return &AuthHandler{cfg: cfg, store: store}
}

func hashIdentity(nik string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(nik))))
	return hex.EncodeToString(sum[:16])
}

func (h *AuthHandler) Login(c fiber.Ctx) error {
	if !HasMediaType(c, "application/json") {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if err := CheckJSONBodyLimit(raw, h.cfg.JSONBodyLimitBytes); err != nil {
		return SendError(c, err)
	}
	var req loginRequest
	if err := DecodeStrictJSON(raw, &req, []string{"nik", "password"}); err != nil {
		return SendError(c, err)
	}

	nik := strings.TrimSpace(req.NIK)
	// Do NOT trim password.
	password := req.Password
	if nik == "" || password == "" || len(nik) > h.cfg.LoginNIKMaxLength || len(password) > h.cfg.LoginPasswordMaxLen {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}

	ctx := c.Context()
	ip := c.IP()
	idHash := hashIdentity(nik)

	// 3-tier fail-closed rate limiting: IP, NIK+IP, NIK global.
	checks := []struct {
		bucket string
		key    string
		rule   config.RateLimitRule
	}{
		{"login-ip", ip, h.cfg.RateLimits.LoginIP},
		{"login-nik-ip", idHash + "|" + ip, h.cfg.RateLimits.LoginIdentityIP},
		{"login-nik", idHash, h.cfg.RateLimits.LoginIdentity},
	}
	for _, ch := range checks {
		rl, err := h.store.ConsumeRateLimit(ctx, ch.bucket, ch.key, ch.rule.Limit, ch.rule.Window)
		if err != nil {
			return SendError(c, model.Fault("SERVICE_UNAVAILABLE"))
		}
		if !rl.Allowed {
			c.Set("Retry-After", strconv.Itoa(rl.RetryAfter))
			return SendError(c, model.Fault("RATE_LIMITED"))
		}
	}

	master, err := h.store.GetMasterAuth(ctx)
	if err != nil || master == nil {
		return SendError(c, model.Fault("SERVICE_UNAVAILABLE"))
	}

	normNIK := strings.ToLower(nik)
	var candidates []model.StoredAuthUser
	for _, acc := range master.Accounts {
		if strings.ToLower(strings.TrimSpace(acc.NIK)) == normNIK {
			candidates = append(candidates, acc)
		}
	}
	if len(candidates) == 0 {
		auth.DummyVerifyPassword(password)
		return SendError(c, model.Fault("INVALID_CREDENTIALS"))
	}

	// Evaluate all duplicate-NIK candidates; allow login ONLY when exactly 1 matches.
	var matched []model.StoredAuthUser
	for _, acc := range candidates {
		if auth.VerifyPasswordForUser(h.cfg.PasswordCacheSecret(), acc.NIK, acc.PasswordHash, password) {
			matched = append(matched, acc)
		}
	}
	if len(matched) != 1 {
		return SendError(c, model.Fault("INVALID_CREDENTIALS"))
	}

	acc := matched[0]
	if _, ok := master.RoleIDs[acc.RoleID]; !ok {
		return SendError(c, model.Fault("ACCESS_DENIED"))
	}
	st, ok := master.Stores[acc.StoreID]
	if !ok {
		return SendError(c, model.Fault("ACCESS_DENIED"))
	}

	user := model.User{
		ID:        acc.ID,
		NIK:       acc.NIK,
		Name:      acc.Name,
		RoleID:    acc.RoleID,
		StoreCode: st.Site,
		StoreName: st.SiteName,
	}
	tok, expMs, err := auth.SignToken(h.cfg.JWTSecret, user, acc.PasswordHash, h.cfg.JWTTTL)
	if err != nil {
		return SendError(c, model.Fault("INTERNAL_ERROR"))
	}
	return c.Status(fiber.StatusOK).JSON(fiber.Map{
		"token":     tok,
		"user":      user,
		"expiresAt": expMs,
	})
}

func (h *AuthHandler) Me(c fiber.Ctx) error {
	p, expMs, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	return c.Status(fiber.StatusOK).JSON(fiber.Map{
		"user": model.User{
			ID:        p.ID,
			NIK:       p.NIK,
			Name:      p.Name,
			RoleID:    p.RoleID,
			StoreCode: p.StoreCode,
			StoreName: p.StoreName,
		},
		"expiresAt": expMs,
	})
}

func (h *AuthHandler) Logout(c fiber.Ctx) error {
	tokenStr, err := middleware.ParseBearer(c)
	if err == nil {
		if claims, perr := auth.ParseToken(h.cfg.JWTSecret, tokenStr); perr == nil && claims.ExpiresAt != nil {
			ttl := time.Until(claims.ExpiresAt.Time)
			if ttl > 0 {
				_ = h.store.RevokeJTI(c.Context(), claims.ID, ttl)
			}
		}
	}
	return c.SendStatus(fiber.StatusNoContent)
}
