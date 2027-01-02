package auth

import (
	"crypto/rand"
	"crypto/rsa"
	"testing"
	"time"

	"bucket-list/backend/internal/model"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

func TestSignAndParseTokenRoundTrip(t *testing.T) {
	u := model.User{
		ID:        "u-101",
		NIK:       "12345",
		Name:      "Budi Santoso",
		Password:  "should-not-appear",
		RoleID:    "3",
		StoreCode: "A492",
		StoreName: "Store A492",
	}
	cachedHash := HashPasswordForCache(testAuthSecret, u.NIK, u.Password)

	before := time.Now().UnixMilli()
	tokenStr, expiresAtMs, err := SignToken(testAuthSecret, u, cachedHash, time.Hour)
	if err != nil {
		t.Fatalf("SignToken failed: %v", err)
	}
	if expiresAtMs <= before {
		t.Fatalf("expected expiresAtMs > now, got %d <= %d", expiresAtMs, before)
	}

	claims, err := ParseToken(testAuthSecret, tokenStr)
	if err != nil {
		t.Fatalf("ParseToken failed: %v", err)
	}
	if claims.Subject != u.ID || claims.NIK != u.NIK || claims.Name != u.Name {
		t.Fatalf("unexpected identity claims: %+v", claims)
	}
	if claims.RoleID != u.RoleID || claims.StoreCode != u.StoreCode || claims.StoreName != u.StoreName {
		t.Fatalf("unexpected role/store claims: %+v", claims)
	}
	parsedJTI, err := uuid.Parse(claims.ID)
	if err != nil || parsedJTI.Version() != 4 {
		t.Fatalf("expected UUID v4 jti, got %q (err=%v)", claims.ID, err)
	}
	wantPV := PasswordVersion(testAuthSecret, u.NIK, cachedHash)
	if claims.PwdVer != wantPV {
		t.Fatalf("expected pv=%q, got %q", wantPV, claims.PwdVer)
	}
}

func TestParseTokenRejectsInvalid(t *testing.T) {
	u := model.User{ID: "u1", NIK: "1001", Name: "A", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}

	// Expired token
	expired, _, err := SignToken(testAuthSecret, u, "hash", -time.Minute)
	if err != nil {
		t.Fatalf("SignToken failed: %v", err)
	}
	if _, err := ParseToken(testAuthSecret, expired); err == nil {
		t.Fatalf("expected expired token rejected")
	}

	// Wrong secret
	valid, _, err := SignToken(testAuthSecret, u, "hash", time.Hour)
	if err != nil {
		t.Fatalf("SignToken failed: %v", err)
	}
	if _, err := ParseToken("different-secret-0123456789abcdef", valid); err == nil {
		t.Fatalf("expected wrong secret rejected")
	}

	// alg: none
	noneTok, err := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.MapClaims{
		"sub": "u1",
		"exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("none sign error: %v", err)
	}
	if _, err := ParseToken(testAuthSecret, noneTok); err == nil {
		t.Fatalf("expected alg=none rejected")
	}

	// RS256 token rejected
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa gen error: %v", err)
	}
	rsTok, err := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"sub": "u1",
		"exp": time.Now().Add(time.Hour).Unix(),
	}).SignedString(rsaKey)
	if err != nil {
		t.Fatalf("rs256 sign error: %v", err)
	}
	if _, err := ParseToken(testAuthSecret, rsTok); err == nil {
		t.Fatalf("expected RS256 rejected")
	}
}
