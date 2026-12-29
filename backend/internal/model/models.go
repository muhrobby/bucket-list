package model

import (
	"errors"

	"github.com/golang-jwt/jwt/v5"
)

type PublicError struct {
	Code    string `json:"code"`
	Status  int    `json:"-"`
	Message string `json:"message"`
}

func (e *PublicError) Error() string {
	return e.Message
}

type faultDef struct {
	status  int
	message string
}

var faultCatalog = map[string]faultDef{
	"INVALID_REQUEST":          {400, "Permintaan tidak valid."},
	"INVALID_WORKBOOK":         {400, "File tidak dapat dibaca dengan aman. Gunakan template export asli."},
	"READ_ONLY_WORKBOOK":       {400, "File ini hanya untuk dibaca dan tidak dapat diunggah."},
	"INVALID_CREDENTIALS":      {401, "NIK atau password tidak valid."},
	"SESSION_INVALID":          {401, "Sesi tidak valid atau sudah berakhir."},
	"ACCESS_DENIED":            {403, "Akses tidak diizinkan."},
	"NOT_FOUND":                {404, "Data tidak ditemukan."},
	"SOURCE_CHANGED":           {409, "Data sumber berubah. Muat ulang artikel."},
	"FEEDBACK_EXISTS":          {409, "Feedback sudah tersimpan. Muat hasil feedback."},
	"REVIEW_REQUIRED":          {409, "Data perlu review melalui AppSheet."},
	"WRITE_BUSY":               {409, "Penulisan sedang berlangsung atau menunggu pemeriksaan operator."},
	"PAYLOAD_TOO_LARGE":        {413, "Permintaan terlalu besar."},
	"EXPORT_PACKAGE_TOO_LARGE": {413, "Paket toko melebihi ukuran unduhan. Hubungi operator untuk pembagian file."},
	"BATCH_LIMIT_EXCEEDED":     {400, "Jumlah artikel dalam satu file melebihi batas."},
	"EXPORT_LIMIT_EXCEEDED":    {400, "Pilihan export melebihi batas artikel atau baris sumber."},
	"NO_PENDING_ARTICLES":      {409, "Tidak ada artikel PENDING untuk diekspor."},
	"NO_STORE_ARTICLES":        {409, "Belum ada artikel untuk diunduh."},
	"EXPORT_EXPIRED":           {410, "File export sudah kedaluwarsa. Export ulang artikel."},
	"PREVIEW_EXPIRED":          {409, "Preview sudah kedaluwarsa. Validasi ulang file."},
	"PREVIEW_CHANGED":          {409, "Jumlah kejadian baru berubah. Preview ulang file."},
	"IMPORT_PREVIEW_STALE":     {409, "Data sumber atau pilihan master berubah. Validasi ulang file yang sama."},
	"RATE_LIMITED":             {429, "Terlalu banyak permintaan. Coba lagi nanti."},
	"FILE_PROCESSING_BUSY":     {429, "File sedang diproses. Coba lagi sebentar."},
	"SERVICE_UNAVAILABLE":      {503, "Layanan sementara tidak tersedia."},
	"WRITE_UNCONFIRMED":        {503, "Hasil simpan belum terkonfirmasi. Periksa hasil sebelum mencoba lagi."},
	"INTERNAL_ERROR":           {500, "Terjadi kesalahan."},
}

func Fault(code string) *PublicError {
	def, ok := faultCatalog[code]
	if !ok {
		code = "INTERNAL_ERROR"
		def = faultCatalog[code]
	}
	return &PublicError{
		Code:    code,
		Status:  def.status,
		Message: def.message,
	}
}

func IsPublicFault(err error) (*PublicError, bool) {
	if err == nil {
		return nil, false
	}
	var pf *PublicError
	if errors.As(err, &pf) && pf != nil {
		return pf, true
	}
	return nil, false
}

// --- Auth & Master ---

type User struct {
	ID        string `json:"id"`
	NIK       string `json:"nik"`
	Name      string `json:"name"`
	Password  string `json:"-"`
	RoleID    string `json:"roleId"`
	StoreCode string `json:"storeCode"`
	StoreName string `json:"storeName"`
}

// StoredAuthUser is serialized ONLY inside Redis master:auth cache, never in HTTP responses.
type StoredAuthUser struct {
	ID           string `json:"id"`
	NIK          string `json:"nik"`
	Name         string `json:"name"`
	PasswordHash string `json:"passwordHash"`
	RoleID       string `json:"roleId"`
	StoreID      string `json:"storeId"`
}

type Store struct {
	Site     string `json:"site"`
	SiteName string `json:"siteName"`
}

type MasterAuthData struct {
	Accounts []StoredAuthUser    `json:"accounts"`
	RoleIDs  map[string]struct{} `json:"roleIds"`
	Stores   map[string]Store    `json:"stores"`
}

type Claims struct {
	NIK       string `json:"nik"`
	Name      string `json:"name"`
	RoleID    string `json:"role_id"`
	StoreCode string `json:"store_code"`
	StoreName string `json:"store_name"`
	PwdVer    string `json:"pv"`
	jwt.RegisteredClaims
}

type Principal struct {
	ID        string `json:"id"`
	NIK       string `json:"nik"`
	Name      string `json:"name"`
	RoleID    string `json:"roleId"`
	StoreCode string `json:"storeCode"`
	StoreName string `json:"storeName"`
	SessionID string `json:"-"`
}

// --- Bucket Source & Articles ---

type BucketDataRow struct {
	RowIndex       int    `json:"rowIndex"`
	ID             string `json:"id"`
	IncompleteDate string `json:"incompleteDate"`
	InvoiceDate    string `json:"invoiceDate"`
	Channel        string `json:"channel"`
	StoreCode      string `json:"storeCode"`
	StoreName      string `json:"storeName"`
	InvoiceNo      string `json:"invoiceNo"`
	SKU            string `json:"sku"`
	SKUName        string `json:"skuName"`
	Reason         string `json:"reason"`
	QtyIncomplete  string `json:"qtyIncomplete"`
	SourceStatus   string `json:"sourceStatus"`
	CreatedAt      string `json:"createdAt"`
	GroupID        string `json:"groupId"`
	Batch          string `json:"batch"`
	KeyD           string `json:"keyD"`
	DownloadStatus string `json:"downloadStatus"`
}

type BucketInputRow struct {
	RowIndex         int    `json:"rowIndex"`
	ID               string `json:"id"`
	Key              string `json:"key"`
	Batch            string `json:"batch"`
	WorkStatus       string `json:"workStatus"`
	Store            string `json:"store"`
	Invoice          string `json:"invoice"`
	SKU              string `json:"sku"`
	SKUName          string `json:"skuName"`
	QtyIncomplete    string `json:"qtyIncomplete"`
	Reason           string `json:"reason"`
	TPSloc           string `json:"tpSloc"`
	QtyTP            string `json:"qtyTp"`
	ArticleDocument  string `json:"articleDocument"`
	NotTPReason      string `json:"notTpReason"`
	Receipt          string `json:"receipt"`
	PreviousDest     string `json:"previousDestination"`
	PreviousDocument string `json:"previousDocument"`
	DetailReason     string `json:"detailReason"`
	Pic              string `json:"pic"`
	CreatedAt        string `json:"createdAt"`
}

type BucketSnapshot struct {
	DataRows  []BucketDataRow            `json:"dataRows"`
	InputByID map[string]*BucketInputRow `json:"inputById"`
	FetchedAt string                     `json:"fetchedAt"`
}

type ArticleSummary struct {
	ID              string `json:"id"`
	StoreCode       string `json:"storeCode"`
	StoreName       string `json:"storeName"`
	SKU             string `json:"sku"`
	SKUName         string `json:"skuName"`
	Batch           string `json:"batch"`
	Status          string `json:"status"`
	TotalQty        string `json:"totalQtyIncomplete"`
	InvoiceCount    int    `json:"invoiceCount"`
	OccurrenceCount int    `json:"occurrenceCount"`
}

type StoreSummary struct {
	Total   int `json:"total"`
	Done    int `json:"done"`
	Pending int `json:"pending"`
	Review  int `json:"review"`
}

type ArticleLine struct {
	ID             string `json:"id"`
	InvoiceNo      string `json:"invoiceNo"`
	InvoiceDate    string `json:"invoiceDate"`
	IncompleteDate string `json:"incompleteDate"`
	Channel        string `json:"channel"`
	Reason         string `json:"reason"`
	QtyIncomplete  string `json:"qtyIncomplete"`
}

// --- Feedback ---

type FeedbackOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
}

type FeedbackOptionsSnapshot struct {
	TPSlocs          []FeedbackOption `json:"tpSlocs"`
	Reasons          []FeedbackOption `json:"reasons"`
	FetchedAt        string           `json:"fetchedAt"`
	BusinessTimezone string           `json:"businessTimezone"`
}

type FeedbackView struct {
	ID               string `json:"id"`
	Batch            string `json:"batch,omitempty"`
	WorkStatus       string `json:"workStatus"`
	Store            string `json:"store,omitempty"`
	Invoice          string `json:"invoice,omitempty"`
	SKU              string `json:"sku,omitempty"`
	SKUName          string `json:"skuName,omitempty"`
	QtyIncomplete    string `json:"qtyIncomplete,omitempty"`
	Reason           string `json:"reason,omitempty"`
	TPSloc           string `json:"tpSloc"`
	QtyTP            string `json:"qtyTp"`
	ArticleDocument  string `json:"articleDocument"`
	NotTPReason      string `json:"reasonNotTp"`
	Receipt          string `json:"receipt"`
	PreviousDest     string `json:"previousDestination"`
	PreviousDocument string `json:"previousDocument"`
	DetailReason     string `json:"detailReason"`
	Pic              string `json:"pic"`
	CreatedAt        string `json:"createdAt"`
}

type SubmitFeedbackRequest struct {
	SourceVersion    string `json:"sourceVersion"`
	TPSlocID         string `json:"tpSlocId"`
	QtyTP            string `json:"qtyTp"`
	ArticleDocument  string `json:"articleDocument"`
	ReasonID         string `json:"reasonId"`
	Receipt          string `json:"receipt"`
	PreviousDest     string `json:"previousDestination"`
	PreviousDocument string `json:"previousDocument"`
	DetailReason     string `json:"detailReason"`
}

// --- Progressive Offline Excel v2 ---

type ProgressiveRoundCounts struct {
	ArticleCount   int `json:"articleCount"`
	EditableCount  int `json:"editableCount"`
	ReadyCount     int `json:"readyCount"`
	BlankCount     int `json:"blankCount"`
	InvalidCount   int `json:"invalidCount"`
	DeferredCount  int `json:"deferredCount"`
	SkippedCount   int `json:"skippedCount"`
	OperatorCount  int `json:"operatorCount"`
	RemainingCount int `json:"remainingCount"`
}

type ProgressivePreviewArticle struct {
	ID            string `json:"id"`
	SKU           string `json:"sku"`
	SKUName       string `json:"skuName"`
	Batch         string `json:"batch"`
	TPSloc        string `json:"tpSloc"`
	Status        string `json:"status"`
	ReasonSummary string `json:"reasonSummary"`
	SourceRows    int    `json:"sourceRows"`
}

type ProgressivePreview struct {
	State             string                      `json:"state"`
	PreviewID         string                      `json:"previewId"`
	ExpiresAt         int64                       `json:"expiresAt"`
	RecoveryExpiresAt int64                       `json:"recoveryExpiresAt"`
	ArticleCount      int                         `json:"articleCount"`
	ReadyCount        int                         `json:"readyCount"`
	BlankCount        int                         `json:"blankCount"`
	InvalidCount      int                         `json:"invalidCount"`
	DeferredCount     int                         `json:"deferredCount"`
	SkippedCount      int                         `json:"skippedCount"`
	OperatorCount     int                         `json:"operatorCount"`
	RemainingCount    int                         `json:"remainingCount"`
	Articles          []ProgressivePreviewArticle `json:"articles"`
}

type ProgressiveNoWrite struct {
	State          string  `json:"state"`
	CorrectionID   *string `json:"correctionId"`
	ArticleCount   int     `json:"articleCount"`
	ReadyCount     int     `json:"readyCount"`
	BlankCount     int     `json:"blankCount"`
	InvalidCount   int     `json:"invalidCount"`
	DeferredCount  int     `json:"deferredCount"`
	SkippedCount   int     `json:"skippedCount"`
	OperatorCount  int     `json:"operatorCount"`
	RemainingCount int     `json:"remainingCount"`
}

type ProgressiveCommitted struct {
	State            string  `json:"state"`
	PreviewID        string  `json:"previewId"`
	CorrectionID     *string `json:"correctionId"`
	CommittedCount   int     `json:"committedCount"`
	FetchedAt        string  `json:"fetchedAt"`
	BusinessTimezone string  `json:"businessTimezone"`
	ArticleCount     int     `json:"articleCount"`
	ReadyCount       int     `json:"readyCount"`
	BlankCount       int     `json:"blankCount"`
	InvalidCount     int     `json:"invalidCount"`
	DeferredCount    int     `json:"deferredCount"`
	SkippedCount     int     `json:"skippedCount"`
	OperatorCount    int     `json:"operatorCount"`
	RemainingCount   int     `json:"remainingCount"`
}

type ProgressiveStatus struct {
	State            string  `json:"state"`
	PreviewID        string  `json:"previewId"`
	CorrectionID     *string `json:"correctionId,omitempty"`
	CommittedCount   int     `json:"committedCount,omitempty"`
	FetchedAt        string  `json:"fetchedAt,omitempty"`
	BusinessTimezone string  `json:"businessTimezone,omitempty"`
	ArticleCount     int     `json:"articleCount,omitempty"`
	ReadyCount       int     `json:"readyCount,omitempty"`
	BlankCount       int     `json:"blankCount,omitempty"`
	InvalidCount     int     `json:"invalidCount,omitempty"`
	DeferredCount    int     `json:"deferredCount,omitempty"`
	SkippedCount     int     `json:"skippedCount,omitempty"`
	OperatorCount    int     `json:"operatorCount,omitempty"`
	RemainingCount   int     `json:"remainingCount,omitempty"`
}

// --- Admin Source Import (CSV-Only) ---

type SourceRowIssue struct {
	RowNumber *int   `json:"rowNumber"`
	Column    string `json:"column"`
	Code      string `json:"code"`
	Reason    string `json:"reason"`
}

type ParsedSourceRow struct {
	RowNumber      int              `json:"rowNumber"`
	Values         [12]string       `json:"values"`
	Issues         []SourceRowIssue `json:"issues"`
	Classification string           `json:"classification"`
	Reason         string           `json:"reason"`
	KeyD           string           `json:"keyD,omitempty"`
	Batch          *string          `json:"batch,omitempty"`
}

type SourceHistoryIssue struct {
	RowNumber *int   `json:"rowNumber"`
	Code      string `json:"code"`
	Reason    string `json:"reason"`
}

type SourcePreview struct {
	Total         int                  `json:"total"`
	Fresh         int                  `json:"fresh"`
	Duplicate     int                  `json:"duplicate"`
	Invalid       int                  `json:"invalid"`
	CanConfirm    bool                 `json:"canConfirm"`
	HistoryIssues []SourceHistoryIssue `json:"historyIssues"`
	Rows          []ParsedSourceRow    `json:"rows"`
	PreviewID     string               `json:"previewId"`
	Batch         string               `json:"batch"`
}

type SourceReceipt struct {
	Inserted int    `json:"inserted"`
	Skipped  int    `json:"skipped"`
	Batch    string `json:"batch"`
}

type SourceStatus struct {
	CompletedSteps int            `json:"completedSteps"`
	TotalSteps     int            `json:"totalSteps"`
	Phase          string         `json:"phase"`
	Receipt        *SourceReceipt `json:"receipt"`
}
