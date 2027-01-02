package excel

import (
	"archive/zip"
	"bytes"
	"context"
	"strings"
	"testing"

	"bucket-list/backend/internal/model"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"
)

func TestSemaphoreBoundedConcurrency(t *testing.T) {
	sem := NewSemaphore(2)
	if !sem.TryAcquire() || !sem.TryAcquire() {
		t.Fatal("expected first 2 acquires to succeed")
	}
	if sem.TryAcquire() {
		t.Fatal("expected 3rd acquire to fail when full")
	}
	sem.Release()
	if !sem.TryAcquire() {
		t.Fatal("expected acquire to succeed after release")
	}
	sem.Release()
	sem.Release()
}

func makeRawZip(t *testing.T, entries map[string]string, modifyHeader func(name string, h *zip.FileHeader)) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range entries {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if modifyHeader != nil {
			modifyHeader(name, h)
		}
		w, err := zw.CreateHeader(h)
		if err != nil {
			t.Fatalf("create zip header %q: %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("write zip entry %q: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func TestPreflightZipSecurity(t *testing.T) {
	ctx := context.Background()

	// Oversized raw payload
	if err := PreflightZip(ctx, make([]byte, MaxUploadBytes+1)); err == nil {
		t.Fatal("expected PAYLOAD_TOO_LARGE")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "PAYLOAD_TOO_LARGE" {
		t.Fatalf("expected PAYLOAD_TOO_LARGE, got %v", err)
	}

	// Non-ZIP bytes
	if err := PreflightZip(ctx, []byte("not a zip")); err == nil {
		t.Fatal("expected INVALID_WORKBOOK")
	}

	// Path traversal
	trav := makeRawZip(t, map[string]string{
		"[Content_Types].xml": "<Types/>",
		"xl/workbook.xml":     "<workbook/>",
		"../evil.xml":         "<evil/>",
	}, nil)
	if err := PreflightZip(ctx, trav); err == nil {
		t.Fatal("expected path traversal rejected")
	}

	// Macro / vbaProject
	macro := makeRawZip(t, map[string]string{
		"[Content_Types].xml": "<Types/>",
		"xl/workbook.xml":     "<workbook/>",
		"xl/vbaProject.bin":   "macro",
	}, nil)
	if err := PreflightZip(ctx, macro); err == nil {
		t.Fatal("expected vbaProject rejected")
	}

	// External link
	extLink := makeRawZip(t, map[string]string{
		"[Content_Types].xml":        "<Types/>",
		"xl/workbook.xml":            "<workbook/>",
		"xl/externalLinks/link1.xml": "<ext/>",
	}, nil)
	if err := PreflightZip(ctx, extLink); err == nil {
		t.Fatal("expected externalLinks rejected")
	}

	// XXE DOCTYPE/ENTITY
	xxe := makeRawZip(t, map[string]string{
		"[Content_Types].xml": "<!DOCTYPE foo [<!ENTITY x 'y'>]><Types/>",
		"xl/workbook.xml":     "<workbook/>",
	}, nil)
	if err := PreflightZip(ctx, xxe); err == nil {
		t.Fatal("expected XXE DOCTYPE rejected")
	}

	// External relationship target
	extRel := makeRawZip(t, map[string]string{
		"[Content_Types].xml":         "<Types/>",
		"xl/workbook.xml":             "<workbook/>",
		"xl/_rels/workbook.xml.rels":  `<Relationships><Relationship TargetMode="External" Target="https://evil.com"/></Relationships>`,
	}, nil)
	if err := PreflightZip(ctx, extRel); err == nil {
		t.Fatal("expected TargetMode=External rejected")
	}

	// Encrypted flag
	enc := makeRawZip(t, map[string]string{
		"[Content_Types].xml": "<Types/>",
		"xl/workbook.xml":     "<workbook/>",
	}, func(_ string, h *zip.FileHeader) {
		h.Flags |= 0x1
	})
	if err := PreflightZip(ctx, enc); err == nil {
		t.Fatal("expected encrypted zip entry rejected")
	}

	// Too many entries
	many := make(map[string]string, MaxZipEntries+3)
	many["[Content_Types].xml"] = "<Types/>"
	many["xl/workbook.xml"] = "<workbook/>"
	for i := 0; i < MaxZipEntries+1; i++ {
		many["xl/extra/"+uuid.NewString()+".xml"] = "<x/>"
	}
	if err := PreflightZip(ctx, makeRawZip(t, many, nil)); err == nil {
		t.Fatal("expected too many entries rejected")
	}

	// Single entry expanding > 4 MiB
	bomb := makeRawZip(t, map[string]string{
		"[Content_Types].xml": "<Types/>",
		"xl/workbook.xml":     "<workbook/>",
		"xl/big.xml":          strings.Repeat("a", MaxZipEntryBytes+1),
	}, nil)
	if err := PreflightZip(ctx, bomb); err == nil {
		t.Fatal("expected zip bomb entry rejected")
	}
}

func TestBuildAndParseProgressiveWorkbookRoundTrip(t *testing.T) {
	exportID := uuid.NewString()
	spec := ProgressiveWorkbookSpec{
		ExportID: exportID,
		TPSlocs:  []string{"Tidak di TP", "1001 (Barang Rusak/ADF)"},
		Reasons:  []string{"Sudah terjual", "Sudah di TP sebelumnya", "Lainnya"},
		FeedbackRows: []ProgressiveFeedbackRow{
			{
				ID:            "S1:SKU1:24-11-2026",
				StoreCode:     "S1",
				Batch:         "Batch : 24-11-2026",
				SKU:           "000123",
				SKUName:       "Bolt M6",
				QtyIncomplete: "2",
				Occurrence:    "2",
				TPSloc:        "1001 (Barang Rusak/ADF)",
				QtyTP:         "2",
				ArticleDoc:    "DOC-01",
			},
			{
				ID:            "S1:SKU2:24-11-2026",
				StoreCode:     "S1",
				Batch:         "Batch : 24-11-2026",
				SKU:           "000456",
				SKUName:       "Nut M6",
				QtyIncomplete: "1",
				Occurrence:    "1",
			},
		},
		StatusRows: []ProgressiveStatusRow{
			{
				ID:            "S1:SKU3:24-11-2026",
				StoreCode:     "S1",
				Batch:         "Batch : 24-11-2026",
				SKU:           "000789",
				SKUName:       "Washer",
				QtyIncomplete: "501",
				Status:        "Perlu penanganan operator",
			},
		},
	}

	raw, err := BuildProgressiveWorkbook(spec)
	if err != nil {
		t.Fatalf("BuildProgressiveWorkbook error: %v", err)
	}
	if err := PreflightZip(context.Background(), raw); err != nil {
		t.Fatalf("generated workbook failed own PreflightZip: %v", err)
	}

	parsed, err := ParseProgressiveWorkbook(context.Background(), raw)
	if err != nil {
		t.Fatalf("ParseProgressiveWorkbook error: %v", err)
	}
	if parsed.TemplateVersion != "2" || parsed.ExportID != exportID {
		t.Fatalf("unexpected metadata: %+v", parsed)
	}
	if len(parsed.Rows) != 2 {
		t.Fatalf("expected 2 feedback rows, got %d", len(parsed.Rows))
	}
	if parsed.Rows[0].Values[0] != "S1:SKU1:24-11-2026" || parsed.Rows[0].Values[7] != "1001 (Barang Rusak/ADF)" || parsed.Rows[0].Values[8] != "2" {
		t.Fatalf("unexpected row 0: %+v", parsed.Rows[0])
	}

	// Read-only workbook (no Feedback sheet and empty exportId) returns READ_ONLY_WORKBOOK
	roSpec := spec
	roSpec.ExportID = ""
	roSpec.FeedbackRows = nil
	roRaw, err := BuildProgressiveWorkbook(roSpec)
	if err != nil {
		t.Fatalf("build read-only workbook error: %v", err)
	}
	if _, err := ParseProgressiveWorkbook(context.Background(), roRaw); err == nil {
		t.Fatal("expected READ_ONLY_WORKBOOK error")
	} else if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "READ_ONLY_WORKBOOK" {
		t.Fatalf("expected READ_ONLY_WORKBOOK, got %v", err)
	}

	// Formula cell injection inside Feedback sheet rejected
	f, err := excelize.OpenReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("open generated xlsx: %v", err)
	}
	_ = f.SetCellFormula("Feedback", "J2", "=1+1")
	var mutated bytes.Buffer
	_ = f.Write(&mutated)
	_ = f.Close()
	if _, err := ParseProgressiveWorkbook(context.Background(), mutated.Bytes()); err == nil {
		t.Fatal("expected formula cell rejected")
	}
}

func TestBuildZipPackageStore(t *testing.T) {
	files := []NamedFile{
		{Name: "part-01.xlsx", Data: []byte("part-one-data")},
		{Name: "part-02.xlsx", Data: []byte("part-two-data")},
		{Name: "part-03.xlsx", Data: []byte("part-three-data")},
	}
	pkg, err := BuildZipPackage(context.Background(), files)
	if err != nil {
		t.Fatalf("BuildZipPackage error: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(pkg), int64(len(pkg)))
	if err != nil {
		t.Fatalf("open zip package: %v", err)
	}
	if len(zr.File) != 3 {
		t.Fatalf("expected 3 files in zip, got %d", len(zr.File))
	}
	for i, zf := range zr.File {
		if zf.Method != zip.Store {
			t.Fatalf("expected zip.Store method for %s, got %d", zf.Name, zf.Method)
		}
		if zf.Name != files[i].Name {
			t.Fatalf("expected name %s, got %s", files[i].Name, zf.Name)
		}
	}
}
