package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"golang.org/x/sync/singleflight"
)

var DataHeaders = []string{
	"ID",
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
	"Status",
	"Created at",
	"Upload By",
	"Key Unique",
	"Batch",
	"Key D",
	"Status Download",
}

var InputHeaders = []string{
	"id",
	"Key",
	"Batch",
	"Status Pengerjaan",
	"Store",
	"Invoice",
	"SKU",
	"SKU Name",
	"Qty Incomplete",
	"Reason",
	"TP Sloc",
	"Qty TP",
	"No. Article Document",
	"Reason Tidak di TP",
	"Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual",
	"Sudah di TP Sebelumnya kemana?",
	"Silahkan input nomor Article Dokumen TP",
	"Detail Reason",
	"Pic",
	"Created at",
}

var (
	batchRegex           = regexp.MustCompile(`^Batch : (\d{2})-(\d{2})-(\d{4})$`)
	timestampRegex       = regexp.MustCompile(`^(\d{1,2})/(\d{1,2})/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$`)
	positiveDecimalRegex = regexp.MustCompile(`^\d+(\.\d+)?$`)
)

func ValidCalendarDate(year, month, day int) bool {
	if month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2999 {
		return false
	}
	t := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	return t.Year() == year && int(t.Month()) == month && t.Day() == day
}

func ValidBatch(value string) bool {
	m := batchRegex.FindStringSubmatch(value)
	if m == nil {
		return false
	}
	day, _ := strconv.Atoi(m[1])
	month, _ := strconv.Atoi(m[2])
	year, _ := strconv.Atoi(m[3])
	return ValidCalendarDate(year, month, day)
}

func BatchSortKey(batch string) string {
	m := batchRegex.FindStringSubmatch(batch)
	if m == nil {
		return "00000000"
	}
	return m[3] + m[2] + m[1]
}

func ValidTimestamp(value string) bool {
	m := timestampRegex.FindStringSubmatch(value)
	if m == nil {
		return false
	}
	month, _ := strconv.Atoi(m[1])
	day, _ := strconv.Atoi(m[2])
	year, _ := strconv.Atoi(m[3])
	hour, _ := strconv.Atoi(m[4])
	minute, _ := strconv.Atoi(m[5])
	second, _ := strconv.Atoi(m[6])
	if !ValidCalendarDate(year, month, day) {
		return false
	}
	return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59
}

func ValidPositiveDecimal(value string) bool {
	if !positiveDecimalRegex.MatchString(value) {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] >= '1' && value[i] <= '9' {
			return true
		}
	}
	return false
}

func SumDecimals(values []string) string {
	if len(values) == 0 {
		return "0"
	}
	scale := 0
	for _, v := range values {
		if idx := strings.IndexByte(v, '.'); idx >= 0 {
			if fracLen := len(v) - idx - 1; fracLen > scale {
				scale = fracLen
			}
		}
	}
	total := new(big.Int)
	term := new(big.Int)
	for _, v := range values {
		whole, frac, _ := strings.Cut(v, ".")
		if len(frac) < scale {
			frac += strings.Repeat("0", scale-len(frac))
		}
		term.SetString(whole+frac, 10)
		total.Add(total, term)
	}
	if scale == 0 {
		return total.String()
	}
	digits := total.String()
	if len(digits) <= scale {
		digits = strings.Repeat("0", scale+1-len(digits)) + digits
	}
	whole := digits[:len(digits)-scale]
	frac := strings.TrimRight(digits[len(digits)-scale:], "0")
	if frac == "" {
		return whole
	}
	return whole + "." + frac
}

// SourceVersion produces the exact SHA-256 digest matching Node.js JSON.stringify parity:
// tuples sorted by ID asc, SetEscapeHTML(false), no trailing newline.
func SourceVersion(rows []model.BucketDataRow) string {
	sorted := make([]model.BucketDataRow, len(rows))
	copy(sorted, rows)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })

	tuples := make([][]string, len(sorted))
	for i, r := range sorted {
		tuples[i] = []string{
			r.ID, r.KeyD, r.GroupID, r.StoreCode, r.SKU, r.SKUName,
			r.StoreName, r.Batch, r.InvoiceNo, r.InvoiceDate, r.IncompleteDate,
			r.Channel, r.Reason, r.QtyIncomplete, r.SourceStatus, r.DownloadStatus,
		}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(tuples)
	raw := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func validateExactHeaders(rows [][]string, expected []string, label string) error {
	if len(rows) == 0 {
		return fmt.Errorf("%s sheet is empty", label)
	}
	header := rows[0]
	if len(header) != len(expected) {
		return fmt.Errorf("%s header count mismatch: got %d want %d", label, len(header), len(expected))
	}
	for i, want := range expected {
		if header[i] != want {
			return fmt.Errorf("%s header col %d mismatch: got %q want %q", label, i+1, header[i], want)
		}
	}
	return nil
}

func cell(row []string, idx int) string {
	if idx < 0 || idx >= len(row) {
		return ""
	}
	return row[idx]
}

func isEmptyRow(row []string) bool {
	for _, c := range row {
		if c != "" {
			return false
		}
	}
	return true
}

func ParseBucketSource(dataRows, inputRows [][]string) (*model.BucketSnapshot, error) {
	if err := validateExactHeaders(dataRows, DataHeaders, "Bucket List Data"); err != nil {
		return nil, err
	}
	if err := validateExactHeaders(inputRows, InputHeaders, "Bucket List Input"); err != nil {
		return nil, err
	}

	seenIDs := make(map[string]struct{}, len(dataRows))
	seenKeyDs := make(map[string]struct{}, len(dataRows))
	parsedData := make([]model.BucketDataRow, 0, len(dataRows))

	for i := 1; i < len(dataRows); i++ {
		raw := dataRows[i]
		if isEmptyRow(raw) {
			continue
		}
		id := cell(raw, 0)
		incompleteDate := cell(raw, 1)
		invoiceDate := cell(raw, 2)
		channel := cell(raw, 4)
		storeCode := cell(raw, 5)
		storeName := cell(raw, 6)
		invoiceNo := cell(raw, 7)
		sku := cell(raw, 8)
		skuName := cell(raw, 9)
		reason := cell(raw, 10)
		qty := cell(raw, 12)
		sourceStatus := cell(raw, 13)
		createdAt := cell(raw, 14)
		groupID := cell(raw, 16)
		batch := cell(raw, 17)
		keyD := cell(raw, 18)
		downloadStatus := cell(raw, 19)

		if id == "" || storeCode == "" || sku == "" || groupID == "" || keyD == "" {
			return nil, fmt.Errorf("data row %d missing required identifier", i+1)
		}
		if _, dup := seenIDs[id]; dup {
			return nil, fmt.Errorf("duplicate data ID %q at row %d", id, i+1)
		}
		seenIDs[id] = struct{}{}
		if _, dup := seenKeyDs[keyD]; dup {
			return nil, fmt.Errorf("duplicate Key D %q at row %d", keyD, i+1)
		}
		seenKeyDs[keyD] = struct{}{}

		if !ValidBatch(batch) {
			return nil, fmt.Errorf("invalid Batch %q at row %d", batch, i+1)
		}
		expectedGroup := storeCode + ":" + sku + ":" + strings.TrimPrefix(batch, "Batch : ")
		if groupID != expectedGroup {
			return nil, fmt.Errorf("Key Unique %q does not match expected %q at row %d", groupID, expectedGroup, i+1)
		}
		if incompleteDate != "" && !ValidTimestamp(incompleteDate) {
			return nil, fmt.Errorf("invalid Incomplete Date %q at row %d", incompleteDate, i+1)
		}
		if invoiceDate != "" && !ValidTimestamp(invoiceDate) {
			return nil, fmt.Errorf("invalid Invoice Date %q at row %d", invoiceDate, i+1)
		}
		if !ValidPositiveDecimal(qty) {
			return nil, fmt.Errorf("invalid QTY Incomplete %q at row %d", qty, i+1)
		}

		parsedData = append(parsedData, model.BucketDataRow{
			RowIndex:       i + 1,
			ID:             id,
			IncompleteDate: incompleteDate,
			InvoiceDate:    invoiceDate,
			Channel:        channel,
			StoreCode:      storeCode,
			StoreName:      storeName,
			InvoiceNo:      invoiceNo,
			SKU:            sku,
			SKUName:        skuName,
			Reason:         reason,
			QtyIncomplete:  qty,
			SourceStatus:   sourceStatus,
			CreatedAt:      createdAt,
			GroupID:        groupID,
			Batch:          batch,
			KeyD:           keyD,
			DownloadStatus: downloadStatus,
		})
	}

	inputByID := make(map[string]*model.BucketInputRow, len(inputRows))
	for i := 1; i < len(inputRows); i++ {
		raw := inputRows[i]
		if isEmptyRow(raw) {
			continue
		}
		id := cell(raw, 0)
		if id == "" {
			return nil, fmt.Errorf("input row %d missing id", i+1)
		}
		if _, dup := inputByID[id]; dup {
			return nil, fmt.Errorf("duplicate input id %q at row %d", id, i+1)
		}
		inputByID[id] = &model.BucketInputRow{
			RowIndex:         i + 1,
			ID:               id,
			Key:              cell(raw, 1),
			Batch:            cell(raw, 2),
			WorkStatus:       cell(raw, 3),
			Store:            cell(raw, 4),
			Invoice:          cell(raw, 5),
			SKU:              cell(raw, 6),
			SKUName:          cell(raw, 7),
			QtyIncomplete:    cell(raw, 8),
			Reason:           cell(raw, 9),
			TPSloc:           cell(raw, 10),
			QtyTP:            cell(raw, 11),
			ArticleDocument:  cell(raw, 12),
			NotTPReason:      cell(raw, 13),
			Receipt:          cell(raw, 14),
			PreviousDest:     cell(raw, 15),
			PreviousDocument: cell(raw, 16),
			DetailReason:     cell(raw, 17),
			Pic:              cell(raw, 18),
			CreatedAt:        cell(raw, 19),
		}
	}

	return &model.BucketSnapshot{
		DataRows:  parsedData,
		InputByID: inputByID,
		FetchedAt: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func ToFeedbackView(rec *model.BucketInputRow) *model.FeedbackView {
	if rec == nil {
		return nil
	}
	return &model.FeedbackView{
		ID:               rec.ID,
		Batch:            rec.Batch,
		WorkStatus:       rec.WorkStatus,
		Store:            rec.Store,
		Invoice:          rec.Invoice,
		SKU:              rec.SKU,
		SKUName:          rec.SKUName,
		QtyIncomplete:    rec.QtyIncomplete,
		Reason:           rec.Reason,
		TPSloc:           rec.TPSloc,
		QtyTP:            rec.QtyTP,
		ArticleDocument:  rec.ArticleDocument,
		NotTPReason:      rec.NotTPReason,
		Receipt:          rec.Receipt,
		PreviousDest:     rec.PreviousDest,
		PreviousDocument: rec.PreviousDocument,
		DetailReason:     rec.DetailReason,
		Pic:              rec.Pic,
		CreatedAt:        rec.CreatedAt,
	}
}

// --- Cached Bucket Loader (Redis TTL + singleflight) ---

type CachedBucketLoader struct {
	cfg    *config.Config
	store  *storage.Store
	sheets google.SheetsClient
	sf     singleflight.Group
}

func NewCachedBucketLoader(cfg *config.Config, store *storage.Store, sheets google.SheetsClient) *CachedBucketLoader {
	return &CachedBucketLoader{cfg: cfg, store: store, sheets: sheets}
}

func (l *CachedBucketLoader) cacheKey() string {
	return l.cfg.RedisKey("cache", "bucket-source")
}

func (l *CachedBucketLoader) Load(ctx context.Context) (*model.BucketSnapshot, error) {
	if l.store != nil {
		var cached model.BucketSnapshot
		if found, err := l.store.GetJSON(ctx, l.cacheKey(), &cached); err == nil && found {
			return &cached, nil
		}
	}

	v, err, _ := l.sf.Do("bucket-source", func() (any, error) {
		snap, err := l.LoadFresh(ctx)
		if err != nil {
			return nil, err
		}
		if l.store != nil {
			_ = l.store.SetJSON(ctx, l.cacheKey(), snap, l.cfg.RedisTTL.Bucket)
		}
		return snap, nil
	})
	if err != nil {
		return nil, err
	}
	return v.(*model.BucketSnapshot), nil
}

func (l *CachedBucketLoader) LoadFresh(ctx context.Context) (*model.BucketSnapshot, error) {
	dataRows, inputRows, err := l.sheets.ReadBucketSource(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	snap, err := ParseBucketSource(dataRows, inputRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	return snap, nil
}

func (l *CachedBucketLoader) Invalidate(ctx context.Context) {
	if l.store != nil {
		_ = l.store.DeleteKey(ctx, l.cacheKey())
	}
}
