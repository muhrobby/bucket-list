package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"sync"

	"golang.org/x/crypto/bcrypt"
)

const (
	hmacCachePrefix = "$hmac-sha256$"
	cacheDomainTag  = "bucket-list:redis-auth-cache:v1"
	pwdVerDomainTag = "bucket-list:pwd-ver:v1\x00"
)

var (
	dummyOnce sync.Once
	dummyHash []byte
)

func initDummyHash() {
	dummyOnce.Do(func() {
		h, err := bcrypt.GenerateFromPassword([]byte("dummy-timing-equalizer-password"), bcrypt.DefaultCost)
		if err == nil {
			dummyHash = h
		}
	})
}

func isBcryptHash(s string) bool {
	return strings.HasPrefix(s, "$2a$") || strings.HasPrefix(s, "$2b$") || strings.HasPrefix(s, "$2y$")
}

func normalizeNIK(nik string) string {
	return strings.ToLower(strings.TrimSpace(nik))
}

func deriveCacheMACKey(secret string) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(cacheDomainTag))
	return mac.Sum(nil)
}

func computeCachedHMAC(secret, nik, rawPassword string) string {
	key := deriveCacheMACKey(secret)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(normalizeNIK(nik)))
	mac.Write([]byte{0})
	mac.Write([]byte(rawPassword))
	return hmacCachePrefix + hex.EncodeToString(mac.Sum(nil))
}

// HashPasswordForCache preserves bcrypt hashes verbatim and converts plain-text
// sheet passwords into a per-user domain-separated HMAC-SHA256 digest before Redis storage.
func HashPasswordForCache(secret, nik, rawPassword string) string {
	if isBcryptHash(rawPassword) {
		return rawPassword
	}
	return computeCachedHMAC(secret, nik, rawPassword)
}

// VerifyPasswordForUser validates provided against stored (bcrypt or $hmac-sha256$).
// Raw plaintext values in Redis are rejected fail-closed.
func VerifyPasswordForUser(secret, nik, stored, provided string) bool {
	if stored == "" || provided == "" {
		return false
	}
	if isBcryptHash(stored) {
		return bcrypt.CompareHashAndPassword([]byte(stored), []byte(provided)) == nil
	}
	if strings.HasPrefix(stored, hmacCachePrefix) {
		expected := computeCachedHMAC(secret, nik, provided)
		return hmac.Equal([]byte(stored), []byte(expected))
	}
	return false
}

// DummyVerifyPassword performs a constant-shape bcrypt comparison to equalize timing
// when a login NIK does not exist.
func DummyVerifyPassword(provided string) {
	initDummyHash()
	_ = bcrypt.CompareHashAndPassword(dummyHash, []byte(provided))
}

// PasswordVersion computes a 16-hex token binding tag (pv) derived from the user's
// normalized NIK and current stored password hash.
func PasswordVersion(secret, nik, storedPassword string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(pwdVerDomainTag))
	mac.Write([]byte(normalizeNIK(nik)))
	mac.Write([]byte{0})
	mac.Write([]byte(storedPassword))
	sum := mac.Sum(nil)
	return hex.EncodeToString(sum[:8])
}
