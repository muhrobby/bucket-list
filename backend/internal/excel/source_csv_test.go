package excel

import (
	"strings"
	"testing"

	"bucket-list/backend/internal/model"
)

func TestReadSourceCSVValidAndLeadingZeros(t *testing.T) {
	header := strings.Join(SourceHeaders, ",")
	// Include UTF-8 BOM and leading zeros in Store Code (0012) & SKU (00098765)
	content := "\xEF\xBB\xBF" + header + "\n" +
		"11/21/2026 9:05,11/20/2026 10:00:00,BU1,Online,0012,Store 12,000INV1,00098765,Bolt M6,Kosong,15000,2.5\n"

	rows, err := ReadSourceCSV([]byte(content))
	if err != nil {
		t.Fatalf("ReadSourceCSV error: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("expected 1 row, got %d", len(rows))
	}
	r := rows[0]
	if r.Classification != "fresh" || len(r.Issues) != 0 {
		t.Fatalf("expected clean fresh row, got %+v", r)
	}
	if r.Values[0] != "11/21/2026 09:05:00" {
		t.Fatalf("expected normalized date, got %q", r.Values[0])
	}
	if r.Values[4] != "0012" || r.Values[7] != "00098765" || r.Values[6] != "000INV1" {
		t.Fatalf("expected leading zeros preserved, got store=%q sku=%q inv=%q", r.Values[4], r.Values[7], r.Values[6])
	}
}

func TestReadSourceCSVRejections(t *testing.T) {
	// Oversized
	if _, err := ReadSourceCSV(make([]byte, MaxUploadBytes+1)); err == nil {
		t.Fatal("expected PAYLOAD_TOO_LARGE")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "PAYLOAD_TOO_LARGE" {
		t.Fatalf("expected PAYLOAD_TOO_LARGE, got %v", err)
	}

	// XLSX magic bytes PK
	if _, err := ReadSourceCSV([]byte("PK\x03\x04fake-xlsx")); err == nil {
		t.Fatal("expected XLSX rejected")
	}

	// Invalid UTF-8
	if _, err := ReadSourceCSV([]byte{0xff, 0xfe, 0xfd}); err == nil {
		t.Fatal("expected invalid UTF-8 rejected")
	}

	// Wrong header
	if _, err := ReadSourceCSV([]byte("Wrong,Header\n1,2\n")); err == nil {
		t.Fatal("expected wrong header rejected")
	}

	// Invalid calendar date becomes row issue INVALID_CELL
	header := strings.Join(SourceHeaders, ",")
	badDate := header + "\n02/30/2026 10:00:00,11/20/2026 10:00:00,BU1,Online,0012,Store 12,INV1,SKU1,Item,Kosong,100,1\n"
	rows, err := ReadSourceCSV([]byte(badDate))
	if err != nil {
		t.Fatalf("unexpected fatal error for row issue: %v", err)
	}
	if len(rows) != 1 || rows[0].Classification != "invalid" || len(rows[0].Issues) == 0 || rows[0].Issues[0].Code != "INVALID_CELL" {
		t.Fatalf("expected INVALID_CELL row issue, got %+v", rows)
	}

	// Zero QTY Incomplete rejected
	badQty := header + "\n11/21/2026 10:00:00,11/20/2026 10:00:00,BU1,Online,0012,Store 12,INV1,SKU1,Item,Kosong,100,0\n"
	rows, err = ReadSourceCSV([]byte(badQty))
	if err != nil || rows[0].Classification != "invalid" {
		t.Fatalf("expected zero qty invalid, got %+v err=%v", rows, err)
	}
}
