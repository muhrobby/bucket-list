package auth

import (
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

const testAuthSecret = "0123456789abcdef0123456789abcdef"

func TestHashPasswordForCachePreservesBcryptAndHashesPlain(t *testing.T) {
	bHash, err := bcrypt.GenerateFromPassword([]byte("Secret123!"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("bcrypt gen error: %v", err)
	}
	if got := HashPasswordForCache(testAuthSecret, "12345", string(bHash)); got != string(bHash) {
		t.Fatalf("expected bcrypt hash preserved verbatim, got %q", got)
	}

	plainCached := HashPasswordForCache(testAuthSecret, " 12345 ", "MyPass123")
	if !strings.HasPrefix(plainCached, "$hmac-sha256$") || len(plainCached) != len("$hmac-sha256$")+64 {
		t.Fatalf("unexpected cached hmac hash format: %q", plainCached)
	}
	if strings.Contains(plainCached, "MyPass123") {
		t.Fatalf("plaintext leaked in cached hash")
	}

	// Normalization of NIK matches consistently.
	if plainCached != HashPasswordForCache(testAuthSecret, "12345", "MyPass123") {
		t.Fatalf("expected trimmed lower NIK to produce identical hash")
	}
	// Different NIK yields different hash (per-user salt).
	if plainCached == HashPasswordForCache(testAuthSecret, "99999", "MyPass123") {
		t.Fatalf("expected different NIK to produce different hash")
	}
}

func TestVerifyPasswordForUser(t *testing.T) {
	bHash, err := bcrypt.GenerateFromPassword([]byte("BcryptPass1"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("bcrypt gen error: %v", err)
	}
	if !VerifyPasswordForUser(testAuthSecret, "1001", string(bHash), "BcryptPass1") {
		t.Fatalf("expected valid bcrypt password to verify")
	}
	if VerifyPasswordForUser(testAuthSecret, "1001", string(bHash), "WrongPass") {
		t.Fatalf("expected wrong bcrypt password to fail")
	}

	cached := HashPasswordForCache(testAuthSecret, "UserA", "PlainPass!")
	if !VerifyPasswordForUser(testAuthSecret, "usera", cached, "PlainPass!") {
		t.Fatalf("expected valid hmac-sha256 password to verify")
	}
	if VerifyPasswordForUser(testAuthSecret, "userb", cached, "PlainPass!") {
		t.Fatalf("expected wrong NIK to fail verification")
	}
	if VerifyPasswordForUser(testAuthSecret, "usera", cached, "WrongPass") {
		t.Fatalf("expected wrong password to fail verification")
	}
	// Fail-closed on raw plaintext stored in Redis.
	if VerifyPasswordForUser(testAuthSecret, "usera", "PlainPass!", "PlainPass!") {
		t.Fatalf("expected raw plaintext in Redis to be rejected")
	}
	// Empty inputs rejected.
	if VerifyPasswordForUser(testAuthSecret, "usera", "", "") {
		t.Fatalf("expected empty password to fail")
	}
}

func TestDummyVerifyPasswordDoesNotPanic(t *testing.T) {
	DummyVerifyPassword("nonexistent-user-password")
}

func TestPasswordVersion(t *testing.T) {
	v1 := PasswordVersion(testAuthSecret, "12345", "hashA")
	v2 := PasswordVersion(testAuthSecret, "12345", "hashB")
	v3 := PasswordVersion(testAuthSecret, "67890", "hashA")
	if len(v1) != 16 {
		t.Fatalf("expected 16-hex PasswordVersion, got %q (len %d)", v1, len(v1))
	}
	if v1 == v2 || v1 == v3 {
		t.Fatalf("expected PasswordVersion to change when hash or NIK changes")
	}
	if v1 != PasswordVersion(testAuthSecret, " 12345 ", "hashA") {
		t.Fatalf("expected normalized NIK to match PasswordVersion")
	}
}
