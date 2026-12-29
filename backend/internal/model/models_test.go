package model

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestUserPasswordNeverSerialized(t *testing.T) {
	u := User{
		ID:        "u1",
		NIK:       "12345",
		Name:      "Budi",
		Password:  "super-secret-value",
		RoleID:    "3",
		StoreCode: "S001",
		StoreName: "Store 001",
	}
	b, err := json.Marshal(u)
	if err != nil {
		t.Fatalf("marshal error: %v", err)
	}
	if strings.Contains(string(b), "super-secret-value") || strings.Contains(string(b), "password") {
		t.Fatalf("password leaked in JSON: %s", string(b))
	}
}

func TestFaultCatalog(t *testing.T) {
	err := Fault("WRITE_UNCONFIRMED")
	pf, ok := IsPublicFault(err)
	if !ok || pf.Status != 503 || pf.Code != "WRITE_UNCONFIRMED" {
		t.Fatalf("unexpected fault: %+v", pf)
	}
	unknown := Fault("NON_EXISTENT_CODE")
	if unknown.Code != "INTERNAL_ERROR" || unknown.Status != 500 {
		t.Fatalf("unknown code should map to INTERNAL_ERROR 500, got %+v", unknown)
	}
}
