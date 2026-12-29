package excel

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"bucket-list/backend/internal/model"
)

const (
	MaxSourceCSVCells   = 50000
	MaxSourceCellLength = 2000
)

var SourceHeaders = []string{
	"Incomplete Date",
	"Invoice Date",
	"BU",
	"Channel",
	"Store Code",
	"Store Name",
	"Invoice No",
	"SKU",
	"SKU Name",
	"Reason",
	"Total Unrealized Sales",
	"QTY Incomplete",
}

var (
	sourceDateRegex     = regexp.MustCompile(`^(\d{1,2})/(\d{1,2})/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$`)
	nonNegDecimalRegex  = regexp.MustCompile(`^\d+(\.\d+)?$`)
	posDecimalSrcRegex  = regexp.MustCompile(`^\d+(\.\d+)?$`)
)

func hasXMLControlChar(s string) bool {
	for _, r := range s {
		if r == 0 || (r < 0x20 && r != '\t' && r != '\n' && r != '\r') {
			return true
		}
	}
	return false
}

func validCalDate(year, month, day int) bool {
	if month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2999 {
		return false
	}
	t := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	return t.Year() == year && int(t.Month()) == month && t.Day() == day
}

func normalizeSourceDate(raw string) (string, bool) {
	m := sourceDateRegex.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return "", false
	}
	month, _ := strconv.Atoi(m[1])
	day, _ := strconv.Atoi(m[2])
	year, _ := strconv.Atoi(m[3])
	hour, _ := strconv.Atoi(m[4])
	minute, _ := strconv.Atoi(m[5])
	second := 0
	if m[6] != "" {
		second, _ = strconv.Atoi(m[6])
	}
	if !validCalDate(year, month, day) || hour > 23 || minute > 59 || second > 59 {
		return "", false
	}
	return fmt.Sprintf("%02d/%02d/%04d %02d:%02d:%02d", month, day, year, hour, minute, second), true
}

func isPositiveDecimal(v string) bool {
	if !posDecimalSrcRegex.MatchString(v) {
		return false
	}
	for i := 0; i < len(v); i++ {
		if v[i] >= '1' && v[i] <= '9' {
			return true
		}
	}
	return false
}

func ReadSourceCSV(raw []byte) ([]model.ParsedSourceRow, error) {
	if len(raw) > MaxUploadBytes {
		return nil, model.Fault("PAYLOAD_TOO_LARGE")
	}
	if len(raw) == 0 {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	// Reject XLSX / ZIP magic bytes.
	if len(raw) >= 2 && raw[0] == 'P' && raw[1] == 'K' {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	if !utf8.Valid(raw) {
		return nil, model.Fault("INVALID_WORKBOOK")
	}

	// Strip optional UTF-8 BOM.
	clean := bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})

	reader := csv.NewReader(bytes.NewReader(clean))
	reader.FieldsPerRecord = -1
	reader.LazyQuotes = false

	records, err := reader.ReadAll()
	if err != nil || len(records) == 0 {
		return nil, model.Fault("INVALID_WORKBOOK")
	}

	header := records[0]
	if len(header) != len(SourceHeaders) {
		return nil, model.Fault("INVALID_WORKBOOK")
	}
	for i, want := range SourceHeaders {
		if strings.TrimSpace(header[i]) != want {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
	}

	totalCells := len(header)
	out := make([]model.ParsedSourceRow, 0, len(records)-1)

	for r := 1; r < len(records); r++ {
		rec := records[r]
		allEmpty := true
		for _, c := range rec {
			if strings.TrimSpace(c) != "" {
				allEmpty = false
				break
			}
		}
		if allEmpty {
			continue
		}
		if len(rec) != len(SourceHeaders) {
			return nil, model.Fault("INVALID_WORKBOOK")
		}
		totalCells += len(rec)
		if totalCells > MaxSourceCSVCells {
			return nil, model.Fault("INVALID_WORKBOOK")
		}

		var vals [12]string
		issues := make([]model.SourceRowIssue, 0)
		rn := r + 1
		rowNumPtr := func() *int { v := rn; return &v }
		for c := 0; c < 12; c++ {
			v := rec[c]
			if hasXMLControlChar(v) || len(v) > MaxSourceCellLength {
				issues = append(issues, model.SourceRowIssue{
					RowNumber: rowNumPtr(),
					Column:    SourceHeaders[c],
					Code:      "INVALID_CELL",
					Reason:    fmt.Sprintf("Kolom %s mengandung karakter tidak valid atau terlalu panjang.", SourceHeaders[c]),
				})
			}
			// Preserve leading zeros on Store Code (4) and SKU (7) and Invoice No (6).
			vals[c] = strings.TrimSpace(v)
		}

		// Required dates: Incomplete Date (0), Invoice Date (1)
		for _, idx := range []int{0, 1} {
			norm, ok := normalizeSourceDate(vals[idx])
			if !ok {
				issues = append(issues, model.SourceRowIssue{
					RowNumber: rowNumPtr(),
					Column:    SourceHeaders[idx],
					Code:      "INVALID_CELL",
					Reason:    fmt.Sprintf("Format tanggal %s tidak valid (MM/DD/YYYY HH:mm:ss).", SourceHeaders[idx]),
				})
			} else {
				vals[idx] = norm
			}
		}

		// Required identifiers: Store Code (4), Invoice No (6), SKU (7)
		for _, idx := range []int{4, 6, 7} {
			if vals[idx] == "" {
				issues = append(issues, model.SourceRowIssue{
					RowNumber: rowNumPtr(),
					Column:    SourceHeaders[idx],
					Code:      "INVALID_CELL",
					Reason:    fmt.Sprintf("Kolom %s wajib diisi.", SourceHeaders[idx]),
				})
			}
		}

		// Total Unrealized Sales (10): non-negative decimal (allow empty)
		if vals[10] != "" && !nonNegDecimalRegex.MatchString(vals[10]) {
			issues = append(issues, model.SourceRowIssue{
				RowNumber: rowNumPtr(),
				Column:    SourceHeaders[10],
				Code:      "INVALID_CELL",
				Reason:    "Total Unrealized Sales harus angka non-negatif.",
			})
		}

		// QTY Incomplete (11): positive decimal required
		if !isPositiveDecimal(vals[11]) {
			issues = append(issues, model.SourceRowIssue{
				RowNumber: rowNumPtr(),
				Column:    SourceHeaders[11],
				Code:      "INVALID_CELL",
				Reason:    "QTY Incomplete harus angka positif.",
			})
		}

		classification := "fresh"
		reason := ""
		if len(issues) > 0 {
			classification = "invalid"
			reason = issues[0].Reason
		}
		out = append(out, model.ParsedSourceRow{
			RowNumber:      rn,
			Values:         vals,
			Issues:         issues,
			Classification: classification,
			Reason:         reason,
		})
	}

	return out, nil
}
