package domain

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"testing"

	"bucket-list/backend/internal/model"
)

// Exercise a multi-part export through confirmation and a second correction round.
func TestProgressiveMultipartTwoRoundsIsolated(t *testing.T) {
	ctx := context.Background()
	principal := model.Principal{ID: "u1", NIK: "1001", Name: "Ani", RoleID: "3", StoreCode: "S1", StoreName: "Store 1"}
	svc, sheets, _, _ := newProgressiveTestEnv(t, 260, 0)
	pkg, err := svc.ExportAll(ctx, principal)
	if err != nil {
		t.Fatalf("multipart export: %v", err)
	}
	if pkg.PartCount != 2 || pkg.ContentType != "application/zip" {
		t.Fatalf("multipart export: parts=%d type=%s", pkg.PartCount, pkg.ContentType)
	}
	zr, err := zip.NewReader(bytes.NewReader(pkg.Data), int64(len(pkg.Data)))
	if err != nil || len(zr.File) != 2 {
		t.Fatalf("zip parts: err=%v", err)
	}
	parts := make([][]byte, len(zr.File))
	for i, file := range zr.File {
		r, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		parts[i], err = io.ReadAll(r)
		_ = r.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	first, err := svc.ValidateAll(ctx, principal, fillWorkbookRows(t, parts[0], 101))
	if err != nil || first.Preview == nil {
		t.Fatalf("round 1 preview: %+v %v", first, err)
	}
	if p := first.Preview; p.ReadyCount != 100 || p.DeferredCount != 1 || p.BlankCount != 149 || p.RemainingCount != 150 {
		t.Fatalf("round 1 counts: %+v", p)
	}
	r1, err := svc.ConfirmRound(ctx, principal, first.Preview.PreviewID)
	if err != nil || r1.CommittedCount != 100 || r1.CorrectionID == nil {
		t.Fatalf("round 1 confirm: %+v %v", r1, err)
	}
	corr, err := svc.DownloadCorrection(ctx, principal, *r1.CorrectionID)
	if err != nil {
		t.Fatalf("correction: %v", err)
	}
	if corr.EditableCount != 150 || corr.PartCount != 1 {
		t.Fatalf("correction counts: %+v", corr)
	}
	second, err := svc.ValidateAll(ctx, principal, fillWorkbookRows(t, corr.Data, 1))
	if err != nil || second.Preview == nil {
		t.Fatalf("round 2 preview: %+v %v", second, err)
	}
	if p := second.Preview; p.ReadyCount != 1 || p.BlankCount != 149 || p.RemainingCount != 149 {
		t.Fatalf("round 2 counts: %+v", p)
	}
	r2, err := svc.ConfirmRound(ctx, principal, second.Preview.PreviewID)
	if err != nil || r2.CommittedCount != 1 || r2.CorrectionID == nil {
		t.Fatalf("round 2 confirm: %+v %v", r2, err)
	}
	third, err := svc.ValidateAll(ctx, principal, fillWorkbookRows(t, parts[1], 1))
	if err != nil || third.Preview == nil {
		t.Fatalf("part 2 preview: %+v %v", third, err)
	}
	if p := third.Preview; p.ReadyCount != 1 || p.BlankCount != 9 {
		t.Fatalf("part 2 counts: %+v", p)
	}
	r3, err := svc.ConfirmRound(ctx, principal, third.Preview.PreviewID)
	if err != nil || r3.CommittedCount != 1 {
		t.Fatalf("part 2 confirm: %+v %v", r3, err)
	}
	if len(sheets.inputRows) != 103 || len(sheets.auditRows) != 103 {
		t.Fatalf("expected 102 inputs and audit entries, got input=%d audit=%d", len(sheets.inputRows)-1, len(sheets.auditRows)-1)
	}
}
