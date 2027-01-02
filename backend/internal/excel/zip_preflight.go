package excel

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"path"
	"strings"
	"time"

	"bucket-list/backend/internal/model"
)

const (
	MaxUploadBytes     = 2 * 1024 * 1024
	MaxZipEntries      = 256
	MaxZipEntryBytes   = 4 * 1024 * 1024
	MaxZipTotalBytes   = 16 * 1024 * 1024
	MaxZipPackageBytes = 16 * 1024 * 1024
	zipPreflightWindow = 5 * time.Second
)

var forbiddenZipSubstrings = []string{
	"vbaproject",
	"xl/embeddings/",
	"xl/externallinks/",
	"xl/media/",
	"xl/activex/",
}

// PreflightZip inspects an uploaded XLSX archive before excelize.OpenReader touches it.
// Protects against zip bombs, XXE/DTD, macros, external links/targets, encryption, and path traversal.
func PreflightZip(ctx context.Context, raw []byte) error {
	if len(raw) > MaxUploadBytes {
		return model.Fault("PAYLOAD_TOO_LARGE")
	}
	if len(raw) == 0 {
		return model.Fault("INVALID_WORKBOOK")
	}

	pctx, cancel := context.WithTimeout(ctx, zipPreflightWindow)
	defer cancel()

	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return model.Fault("INVALID_WORKBOOK")
	}
	if len(zr.File) == 0 || len(zr.File) > MaxZipEntries {
		return model.Fault("INVALID_WORKBOOK")
	}

	var totalDecoded int64
	hasContentTypes := false
	hasWorkbook := false

	for _, f := range zr.File {
		if err := pctx.Err(); err != nil {
			return model.Fault("INVALID_WORKBOOK")
		}
		if f.Flags&0x1 != 0 {
			return model.Fault("INVALID_WORKBOOK")
		}
		if f.Method != zip.Store && f.Method != zip.Deflate {
			return model.Fault("INVALID_WORKBOOK")
		}
		if f.UncompressedSize64 > MaxZipEntryBytes || f.CompressedSize64 > MaxUploadBytes {
			return model.Fault("INVALID_WORKBOOK")
		}

		name := f.Name
		if name == "" || strings.HasPrefix(name, "/") || strings.Contains(name, `\`) || strings.ContainsRune(name, '\x00') {
			return model.Fault("INVALID_WORKBOOK")
		}
		clean := path.Clean(name)
		if clean == ".." || strings.HasPrefix(clean, "../") || strings.Contains(name, "..") {
			return model.Fault("INVALID_WORKBOOK")
		}
		lower := strings.ToLower(clean)
		for _, bad := range forbiddenZipSubstrings {
			if strings.Contains(lower, bad) {
				return model.Fault("INVALID_WORKBOOK")
			}
		}
		if clean == "[Content_Types].xml" {
			hasContentTypes = true
		}
		if clean == "xl/workbook.xml" {
			hasWorkbook = true
		}

		rc, err := f.Open()
		if err != nil {
			return model.Fault("INVALID_WORKBOOK")
		}
		limit := int64(MaxZipEntryBytes) + 1
		data, readErr := io.ReadAll(io.LimitReader(rc, limit))
		_ = rc.Close()
		if readErr != nil || int64(len(data)) > MaxZipEntryBytes {
			return model.Fault("INVALID_WORKBOOK")
		}
		totalDecoded += int64(len(data))
		if totalDecoded > MaxZipTotalBytes {
			return model.Fault("INVALID_WORKBOOK")
		}

		if strings.HasSuffix(lower, ".xml") || strings.HasSuffix(lower, ".rels") {
			upper := bytes.ToUpper(data)
			if bytes.Contains(upper, []byte("<!DOCTYPE")) || bytes.Contains(upper, []byte("<!ENTITY")) {
				return model.Fault("INVALID_WORKBOOK")
			}
			if strings.HasSuffix(lower, ".rels") && bytes.Contains(bytes.ToLower(data), []byte(`targetmode="external"`)) {
				return model.Fault("INVALID_WORKBOOK")
			}
			if clean == "[Content_Types].xml" && bytes.Contains(bytes.ToLower(data), []byte("macroenabled")) {
				return model.Fault("INVALID_WORKBOOK")
			}
		}
	}

	if !hasContentTypes || !hasWorkbook {
		return model.Fault("INVALID_WORKBOOK")
	}
	return nil
}
