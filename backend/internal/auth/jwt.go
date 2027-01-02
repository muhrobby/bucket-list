package auth

import (
	"fmt"
	"time"

	"bucket-list/backend/internal/model"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func SignToken(secret string, u model.User, storedPassword string, ttl time.Duration) (string, int64, error) {
	if len(secret) == 0 {
		return "", 0, fmt.Errorf("jwt secret is empty")
	}
	now := time.Now().UTC()
	exp := now.Add(ttl)

	claims := model.Claims{
		NIK:       u.NIK,
		Name:      u.Name,
		RoleID:    u.RoleID,
		StoreCode: u.StoreCode,
		StoreName: u.StoreName,
		PwdVer:    PasswordVersion(secret, u.NIK, storedPassword),
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        uuid.NewString(),
			Subject:   u.ID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(exp),
		},
	}

	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	signed, err := tok.SignedString([]byte(secret))
	if err != nil {
		return "", 0, fmt.Errorf("sign jwt: %w", err)
	}
	return signed, exp.UnixMilli(), nil
}

func ParseToken(secret, tokenStr string) (*model.Claims, error) {
	if tokenStr == "" || secret == "" {
		return nil, fmt.Errorf("missing token or secret")
	}
	claims := &model.Claims{}
	parsed, err := jwt.ParseWithClaims(
		tokenStr,
		claims,
		func(t *jwt.Token) (any, error) {
			if t.Method.Alg() != jwt.SigningMethodHS256.Alg() {
				return nil, fmt.Errorf("unexpected signing method: %s", t.Method.Alg())
			}
			return []byte(secret), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(),
	)
	if err != nil || !parsed.Valid {
		return nil, fmt.Errorf("invalid token: %w", err)
	}
	if claims.Subject == "" || claims.ID == "" {
		return nil, fmt.Errorf("missing required claims")
	}
	return claims, nil
}
