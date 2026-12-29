package excel

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strings"

	"bucket-list/backend/internal/model"

	"github.com/xuri/excelize/v2"
)

const (
	SheetFeedback   = "Feedback"
	SheetStatus     = "Status Artikel"
	SheetGuide      = "Petunjuk"
	SheetReference  = "Referensi"
	SheetMetadata   = "Metadata"
	SheetFileErrors = "Kesalahan File"

	MaxProgressiveRows  = 251
	MaxProgressiveCells = 50000
)

var FeedbackHeadersV2 = []string{
	"ID",
	"Store Code",
	"Batch",
	"SKU",
	"SKU Name",
	"Qty Incomplete",
	"Jumlah Kejadian",
	"TP Sloc",
	"Qty TP",
	"No. Article Document",
	"Reason Tidak di TP",
	"Receipt Sudah Terjual",
	"Tujuan TP Sebelumnya",
	"Dokumen TP Sebelumnya",
	"Detail Reason",
}

var StatusHeadersV2 = []string{
	"ID",
	"Toko",
	"Batch",
	"SKU",
	"Nama Artikel",
	"Qty Incomplete",
	"Status",
}

var allowedSheetNames = map[string]bool{
	SheetFeedback:   true,
	SheetStatus:     true,
	SheetGuide:      true,
	SheetReference:  true,
	SheetMetadata:   true,
	SheetFileErrors: true,
}

type ProgressiveFeedbackRow struct {
	ID            string
	StoreCode     string
	Batch         string
	SKU           string
	SKUName       string
	QtyIncomplete string
	Occurrence    string
	TPSloc        string
	QtyTP         string
	ArticleDoc    string
	NotTPReason   string
	Receipt       string
	PrevDest      string
	PrevDoc       string
	DetailReason  string
	ErrorText     string
}

type ProgressiveStatusRow struct {
	ID            string
	StoreCode     string
	Batch         string
	SKU           string
	SKUName       string
	QtyIncomplete string
	Status        string
}

type ProgressiveWorkbookSpec struct {
	ExportID     string
	TPSlocs      []string
	Reasons      []string
	FeedbackRows []ProgressiveFeedbackRow
	StatusRows   []ProgressiveStatusRow
	IncludeError bool
	FileErrors   []string
}

type ParsedFeedbackRowV2 struct {
	RowNumber int
	Values    [15]string
}

type ParsedWorkbookV2 struct {
	TemplateVersion string
	ExportID        string
	Rows            []ParsedFeedbackRowV2
}

type NamedFile struct {
	Name string
	Data []byte
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func BuildProgressiveWorkbook(spec ProgressiveWorkbookSpec) ([]byte, error) {
	f := excelize.NewFile()
	defer func() { _ = f.Close() }()

	headerStyle, err := f.NewStyle(&excelize.Style{
		Font:         &excelize.Font{Bold: true},
		CustomNumFmt: strPtr("@"),
		Protection:   &excelize.Protection{Locked: true},
		Fill:         excelize.Fill{Type: "pattern", Color: []string{"#F1F5F9"}, Pattern: 1},
	})
	if err != nil {
		return nil, err
	}
	lockedTextStyle, err := f.NewStyle(&excelize.Style{
		CustomNumFmt: strPtr("@"),
		Protection:   &excelize.Protection{Locked: true},
	})
	if err != nil {
		return nil, err
	}
	unlockedTextStyle, err := f.NewStyle(&excelize.Style{
		CustomNumFmt: strPtr("@"),
		Protection:   &excelize.Protection{Locked: false},
	})
	if err != nil {
		return nil, err
	}
	errorStyle, err := f.NewStyle(&excelize.Style{
		CustomNumFmt: strPtr("@"),
		Font:         &excelize.Font{Color: "#B91C1C"},
		Protection:   &excelize.Protection{Locked: false},
	})
	if err != nil {
		return nil, err
	}

	// Default sheet becomes Status Artikel when read-only (no Feedback rows & empty ExportID),
	// otherwise Feedback is the first active sheet.
	readOnly := spec.ExportID == "" && len(spec.FeedbackRows) == 0

	if !readOnly {
		_ = f.SetSheetName("Sheet1", SheetFeedback)
		headers := append([]string{}, FeedbackHeadersV2...)
		if spec.IncludeError {
			headers = append(headers, "Kesalahan")
		}
		for c, h := range headers {
			ref, _ := excelize.CoordinatesToCellName(c+1, 1)
			_ = f.SetCellStr(SheetFeedback, ref, h)
			_ = f.SetCellStyle(SheetFeedback, ref, ref, headerStyle)
		}
		for r, row := range spec.FeedbackRows {
			rn := r + 2
			vals := []string{
				row.ID, row.StoreCode, row.Batch, row.SKU, row.SKUName, row.QtyIncomplete, row.Occurrence,
				row.TPSloc, row.QtyTP, row.ArticleDoc, row.NotTPReason, row.Receipt, row.PrevDest, row.PrevDoc, row.DetailReason,
			}
			for c, v := range vals {
				ref, _ := excelize.CoordinatesToCellName(c+1, rn)
				_ = f.SetCellStr(SheetFeedback, ref, v)
				if c < 7 {
					_ = f.SetCellStyle(SheetFeedback, ref, ref, lockedTextStyle)
				} else {
					_ = f.SetCellStyle(SheetFeedback, ref, ref, unlockedTextStyle)
				}
			}
			if spec.IncludeError {
				ref, _ := excelize.CoordinatesToCellName(16, rn)
				_ = f.SetCellStr(SheetFeedback, ref, row.ErrorText)
				_ = f.SetCellStyle(SheetFeedback, ref, ref, errorStyle)
			}
		}

		lastCol := "O"
		if spec.IncludeError {
			lastCol = "P"
		}
		lastRow := len(spec.FeedbackRows) + 1
		if lastRow < 2 {
			lastRow = 2
		}
		_ = f.SetPanes(SheetFeedback, &excelize.Panes{Freeze: true, Split: false, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"})
		_ = f.AutoFilter(SheetFeedback, fmt.Sprintf("A1:%s%d", lastCol, lastRow), nil)

		// Reference sheet (veryHidden)
		_, _ = f.NewSheet(SheetReference)
		_ = f.SetCellStr(SheetReference, "A1", "TP Sloc")
		_ = f.SetCellStr(SheetReference, "B1", "Tidak di TP List")
		for i, tp := range spec.TPSlocs {
			_ = f.SetCellStr(SheetReference, fmt.Sprintf("A%d", i+2), tp)
		}
		for i, rs := range spec.Reasons {
			_ = f.SetCellStr(SheetReference, fmt.Sprintf("B%d", i+2), rs)
		}
		if len(spec.TPSlocs) > 0 {
			_ = f.SetDefinedName(&excelize.DefinedName{
				Name:     "TP_OPTIONS",
				RefersTo: fmt.Sprintf("%s!$A$2:$A$%d", SheetReference, len(spec.TPSlocs)+1),
			})
			dvTP := excelize.NewDataValidation(true)
			dvTP.Sqref = fmt.Sprintf("H2:H%d", lastRow)
			dvTP.SetSqrefDropList("=TP_OPTIONS")
			dvTP.SetError(excelize.DataValidationErrorStyleStop, "Pilihan tidak valid", "Pilih TP/SLoc dari daftar.")
			_ = f.AddDataValidation(SheetFeedback, dvTP)
		}
		if len(spec.Reasons) > 0 {
			_ = f.SetDefinedName(&excelize.DefinedName{
				Name:     "REASON_OPTIONS",
				RefersTo: fmt.Sprintf("%s!$B$2:$B$%d", SheetReference, len(spec.Reasons)+1),
			})
			dvReason := excelize.NewDataValidation(true)
			dvReason.Sqref = fmt.Sprintf("K2:K%d", lastRow)
			dvReason.SetSqrefDropList("=REASON_OPTIONS")
			dvReason.SetError(excelize.DataValidationErrorStyleStop, "Pilihan tidak valid", "Pilih Reason dari daftar.")
			_ = f.AddDataValidation(SheetFeedback, dvReason)
		}
		_ = f.SetSheetVisible(SheetReference, false, true)

		_ = f.ProtectSheet(SheetFeedback, &excelize.SheetProtectionOptions{
			Password:            randomHex(16),
			SelectLockedCells:   true,
			SelectUnlockedCells: true,
			AutoFilter:          true,
			Sort:                true,
		})

		_, _ = f.NewSheet(SheetStatus)
	} else {
		_ = f.SetSheetName("Sheet1", SheetStatus)
	}

	// Status Artikel (locked)
	for c, h := range StatusHeadersV2 {
		ref, _ := excelize.CoordinatesToCellName(c+1, 1)
		_ = f.SetCellStr(SheetStatus, ref, h)
		_ = f.SetCellStyle(SheetStatus, ref, ref, headerStyle)
	}
	for r, row := range spec.StatusRows {
		rn := r + 2
		vals := []string{row.ID, row.StoreCode, row.Batch, row.SKU, row.SKUName, row.QtyIncomplete, row.Status}
		for c, v := range vals {
			ref, _ := excelize.CoordinatesToCellName(c+1, rn)
			_ = f.SetCellStr(SheetStatus, ref, v)
			_ = f.SetCellStyle(SheetStatus, ref, ref, lockedTextStyle)
		}
	}
	_ = f.ProtectSheet(SheetStatus, &excelize.SheetProtectionOptions{
		Password:          randomHex(16),
		SelectLockedCells: true,
	})

	// Petunjuk
	_, _ = f.NewSheet(SheetGuide)
	_ = f.SetCellStr(SheetGuide, "A1", "Petunjuk Pengisian Offline Feedback Bucket List v2")
	_ = f.SetCellStr(SheetGuide, "A2", "Isi hanya kolom H sampai O pada sheet Feedback. Jangan mengubah kolom A sampai G atau struktur sheet.")

	// File Errors sheet (optional)
	if len(spec.FileErrors) > 0 {
		_, _ = f.NewSheet(SheetFileErrors)
		_ = f.SetCellStr(SheetFileErrors, "A1", "Kesalahan File")
		for i, msg := range spec.FileErrors {
			_ = f.SetCellStr(SheetFileErrors, fmt.Sprintf("A%d", i+2), msg)
		}
	}

	// Metadata (veryHidden)
	_, _ = f.NewSheet(SheetMetadata)
	_ = f.SetCellStr(SheetMetadata, "A1", "templateVersion")
	_ = f.SetCellStr(SheetMetadata, "B1", "2")
	_ = f.SetCellStr(SheetMetadata, "A2", "exportId")
	_ = f.SetCellStr(SheetMetadata, "B2", spec.ExportID)
	_ = f.SetSheetVisible(SheetMetadata, false, true)

	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func ParseProgressiveWorkbook(ctx context.Context, raw []byte) (*ParsedWorkbookV2, error) {
	if err := PreflightZip(ctx, raw); err != nil {
		return nil, err
	}

	f, err := excelize.OpenReader(bytes.NewReader(raw), excelize.Options{
		UnzipSizeLimit:    MaxZipTotalBytes,
		UnzipXMLSizeLimit: MaxZipEntryBytes,
	})
	if err != nil {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	defer func() { _ = f.Close() }()

	sheetList := f.GetSheetList()
	hasFeedback, hasMetadata := false, false
	for _, name := range sheetList {
		if !allowedSheetNames[name] {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		if name == SheetFeedback {
			hasFeedback = true
		}
		if name == SheetMetadata {
			hasMetadata = true
		}
	}

	tv, _ := f.GetCellValue(SheetMetadata, "B1")
	expID, _ := f.GetCellValue(SheetMetadata, "B2")
	if !hasMetadata || tv != "2" {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	if !hasFeedback && strings.TrimSpace(expID) == "" {
		return nil, model.Fault("READ_ONLY_WORKBOOK")
	}
	if !hasFeedback || strings.TrimSpace(expID) == "" {
		return nil, model.Fault("INVALID_WORKBOOK")
	}

	merges, err := f.GetMergeCells(SheetFeedback, true)
	if err != nil || len(merges) > 0 {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	for c := 1; c <= 16; c++ {
		colName, _ := excelize.ColumnNumberToName(c)
		visible, err := f.GetColVisible(SheetFeedback, colName)
		if err != nil || !visible {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
	}

	rowsIter, err := f.Rows(SheetFeedback)
	if err != nil {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	defer func() { _ = rowsIter.Close() }()

	var parsedRows []ParsedFeedbackRowV2
	rowNum := 0
	totalCells := 0

	for rowsIter.Next() {
		rowNum++
		if rowNum > MaxProgressiveRows {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		opts := rowsIter.GetRowOpts()
		if opts.Hidden {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		cols, err := rowsIter.Columns(excelize.Options{RawCellValue: true})
		if err != nil {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		if len(cols) > 16 {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		totalCells += len(cols)
		if totalCells > MaxProgressiveCells {
			return nil, model.Fault("INVALID_WORKBOOK")
		}

		if rowNum == 1 {
			if len(cols) < len(FeedbackHeadersV2) {
				return nil, model.Fault("INVALID_WORKBOOK")
			}
			for i, want := range FeedbackHeadersV2 {
				if cols[i] != want {
					return nil, model.Fault("INVALID_WORKBOOK")
				}
			}
			if len(cols) == 16 && cols[15] != "Kesalahan" {
				return nil, model.Fault("INVALID_WORKBOOK")
			}
			continue
		}

		var vals [15]string
		allEmpty := true
		for c := 0; c < 15; c++ {
			ref, _ := excelize.CoordinatesToCellName(c+1, rowNum)
			ct, err := f.GetCellType(SheetFeedback, ref)
			if err != nil {
				return nil, model.Fault("INVALID_WORKBOOK")
			}
			switch ct {
			case excelize.CellTypeFormula, excelize.CellTypeBool, excelize.CellTypeDate, excelize.CellTypeError:
				return nil, model.Fault("INVALID_WORKBOOK")
			case excelize.CellTypeNumber:
				// Numeric cells are allowed ONLY on col I (index 8, Qty TP).
				if c != 8 {
					return nil, model.Fault("INVALID_WORKBOOK")
				}
			}
			val := ""
			if c < len(cols) {
				val = cols[c]
			}
			if val != "" {
				allEmpty = false
			}
			vals[c] = val
		}
		if !allEmpty {
			parsedRows = append(parsedRows, ParsedFeedbackRowV2{
				RowNumber: rowNum,
				Values:    vals,
			})
		}
	}

	return &ParsedWorkbookV2{
		TemplateVersion: tv,
		ExportID:        strings.TrimSpace(expID),
		Rows:            parsedRows,
	}, nil
}

func BuildZipPackage(ctx context.Context, files []NamedFile) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, nf := range files {
		if err := ctx.Err(); err != nil {
			_ = zw.Close()
			return nil, err
		}
		h := &zip.FileHeader{
			Name:   nf.Name,
			Method: zip.Store,
		}
		w, err := zw.CreateHeader(h)
		if err != nil {
			_ = zw.Close()
			return nil, err
		}
		if _, err := w.Write(nf.Data); err != nil {
			_ = zw.Close()
			return nil, err
		}
		if buf.Len() > MaxZipPackageBytes {
			_ = zw.Close()
			return nil, model.Fault("EXPORT_PACKAGE_TOO_LARGE")
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	if buf.Len() > MaxZipPackageBytes {
		return nil, model.Fault("EXPORT_PACKAGE_TOO_LARGE")
	}
	return buf.Bytes(), nil
}

func strPtr(s string) *string { return &s }
