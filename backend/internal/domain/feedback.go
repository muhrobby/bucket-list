package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/model"
)

var sha256HexRegex = regexp.MustCompile(`^[0-9a-f]{64}$`)

type NormalizedFeedback struct {
	SourceVersion    string `json:"sourceVersion"`
	TPSlocID         string `json:"tpSlocId"`
	TPSlocLabel      string `json:"tpSlocLabel"`
	TPSlocKind       string `json:"tpSlocKind"`
	QtyTP            string `json:"qtyTp"`
	ArticleDocument  string `json:"articleDocument"`
	ReasonID         string `json:"reasonId"`
	ReasonLabel      string `json:"reasonLabel"`
	ReasonKind       string `json:"reasonKind"`
	Receipt          string `json:"receipt"`
	PreviousDest     string `json:"previousDestination"`
	PreviousDocument string `json:"previousDocument"`
	DetailReason     string `json:"detailReason"`
}

func (n NormalizedFeedback) PayloadHash() string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(n)
	raw := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

type WritePlan struct {
	OperationID   string
	GroupID       string
	ActorID       string
	Pic           string
	CreatedAt     string
	SourceVersion string
	SourceIDs     []string
	RowIndices    []int
	PayloadHash   string
	InputCells    []string
}

type CommitResult struct {
	Feedback *model.FeedbackView
	Replayed bool
}

type FeedbackWriter interface {
	Commit(ctx context.Context, prepareFn func(ctx context.Context) (*WritePlan, error)) (*CommitResult, error)
}

func ValidateFeedbackBodyShape(body model.SubmitFeedbackRequest) (model.SubmitFeedbackRequest, error) {
	out := model.SubmitFeedbackRequest{
		SourceVersion:    strings.TrimSpace(body.SourceVersion),
		TPSlocID:         strings.TrimSpace(body.TPSlocID),
		QtyTP:            strings.TrimSpace(body.QtyTP),
		ArticleDocument:  strings.TrimSpace(body.ArticleDocument),
		ReasonID:         strings.TrimSpace(body.ReasonID),
		Receipt:          strings.TrimSpace(body.Receipt),
		PreviousDest:     strings.TrimSpace(body.PreviousDest),
		PreviousDocument: strings.TrimSpace(body.PreviousDocument),
		DetailReason:     strings.TrimSpace(body.DetailReason),
	}
	if !sha256HexRegex.MatchString(out.SourceVersion) {
		return model.SubmitFeedbackRequest{}, model.Fault("INVALID_REQUEST")
	}
	if out.TPSlocID == "" || len(out.TPSlocID) > 64 {
		return model.SubmitFeedbackRequest{}, model.Fault("INVALID_REQUEST")
	}
	if len(out.ReasonID) > 64 || len(out.QtyTP) > 32 ||
		len(out.ArticleDocument) > 256 || len(out.Receipt) > 256 ||
		len(out.PreviousDest) > 256 || len(out.PreviousDocument) > 256 ||
		len(out.DetailReason) > 2000 {
		return model.SubmitFeedbackRequest{}, model.Fault("INVALID_REQUEST")
	}
	return out, nil
}

func findOptionByID(list []model.FeedbackOption, id string) (model.FeedbackOption, bool) {
	for _, opt := range list {
		if opt.ID == id {
			return opt, true
		}
	}
	return model.FeedbackOption{}, false
}

func ValidateFeedbackBody(raw model.SubmitFeedbackRequest, opts *model.FeedbackOptionsSnapshot) (NormalizedFeedback, error) {
	body, err := ValidateFeedbackBodyShape(raw)
	if err != nil {
		return NormalizedFeedback{}, err
	}
	tp, ok := findOptionByID(opts.TPSlocs, body.TPSlocID)
	if !ok {
		return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
	}

	norm := NormalizedFeedback{
		SourceVersion: body.SourceVersion,
		TPSlocID:      tp.ID,
		TPSlocLabel:   tp.Label,
		TPSlocKind:    tp.Kind,
	}

	if tp.Kind == "TP" {
		if !ValidPositiveDecimal(body.QtyTP) || body.ArticleDocument == "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
		if body.ReasonID != "" || body.Receipt != "" || body.PreviousDest != "" || body.PreviousDocument != "" || body.DetailReason != "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
		norm.QtyTP = body.QtyTP
		norm.ArticleDocument = body.ArticleDocument
		return norm, nil
	}

	// NOT_TP branch
	if body.QtyTP != "" || body.ArticleDocument != "" {
		return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
	}
	if body.ReasonID == "" {
		return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
	}
	reason, ok := findOptionByID(opts.Reasons, body.ReasonID)
	if !ok {
		return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
	}
	norm.ReasonID = reason.ID
	norm.ReasonLabel = reason.Label
	norm.ReasonKind = reason.Kind
	norm.DetailReason = body.DetailReason

	switch reason.Kind {
	case "SOLD":
		if body.Receipt == "" || body.PreviousDest != "" || body.PreviousDocument != "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
		norm.Receipt = body.Receipt
	case "PREVIOUS_TP":
		if body.PreviousDest == "" || body.PreviousDocument == "" || body.Receipt != "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
		norm.PreviousDest = body.PreviousDest
		norm.PreviousDocument = body.PreviousDocument
	case "OTHER":
		if body.DetailReason == "" || body.Receipt != "" || body.PreviousDest != "" || body.PreviousDocument != "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
	default: // GENERAL
		if body.Receipt != "" || body.PreviousDest != "" || body.PreviousDocument != "" {
			return NormalizedFeedback{}, model.Fault("INVALID_REQUEST")
		}
	}
	return norm, nil
}

func FormatFeedbackCreatedAt(t time.Time, tz string) (string, error) {
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return "", err
	}
	local := t.In(loc)
	return fmt.Sprintf("%d/%d/%d %d:%02d:%02d",
		int(local.Month()), local.Day(), local.Year(),
		local.Hour(), local.Minute(), local.Second(),
	), nil
}

func BuildInputCells(group *ArticleGroup, rows []model.BucketDataRow, norm NormalizedFeedback, principal model.Principal, createdAt string) ([]string, error) {
	if group == nil || len(rows) == 0 {
		return nil, model.Fault("INVALID_REQUEST")
	}
	sorted := make([]model.BucketDataRow, len(rows))
	copy(sorted, rows)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })
	minRow := sorted[0]

	qtys := make([]string, len(sorted))
	for i, r := range sorted {
		qtys[i] = r.QtyIncomplete
	}

	return []string{
		group.ID,
		minRow.KeyD,
		group.Batch,
		"Not Done",
		group.StoreCode,
		minRow.InvoiceNo,
		group.SKU,
		group.SKUName,
		SumDecimals(qtys),
		minRow.Reason,
		norm.TPSlocLabel,
		norm.QtyTP,
		norm.ArticleDocument,
		norm.ReasonLabel,
		norm.Receipt,
		norm.PreviousDest,
		norm.PreviousDocument,
		norm.DetailReason,
		principal.NIK,
		createdAt,
	}, nil
}

func inputRowFromCells(cells []string) *model.BucketInputRow {
	if len(cells) < 20 {
		return nil
	}
	return &model.BucketInputRow{
		ID:               cells[0],
		Key:              cells[1],
		Batch:            cells[2],
		WorkStatus:       cells[3],
		Store:            cells[4],
		Invoice:          cells[5],
		SKU:              cells[6],
		SKUName:          cells[7],
		QtyIncomplete:    cells[8],
		Reason:           cells[9],
		TPSloc:           cells[10],
		QtyTP:            cells[11],
		ArticleDocument:  cells[12],
		NotTPReason:      cells[13],
		Receipt:          cells[14],
		PreviousDest:     cells[15],
		PreviousDocument: cells[16],
		DetailReason:     cells[17],
		Pic:              cells[18],
		CreatedAt:        cells[19],
	}
}

type FeedbackReadResult struct {
	Feedback         *model.FeedbackView `json:"feedback"`
	ArticleStatus    string              `json:"articleStatus"`
	FetchedAt        string              `json:"fetchedAt"`
	BusinessTimezone string              `json:"businessTimezone"`
}

type FeedbackSubmitResult struct {
	Feedback         *model.FeedbackView `json:"feedback"`
	ArticleStatus    string              `json:"articleStatus"`
	FetchedAt        string              `json:"fetchedAt"`
	BusinessTimezone string              `json:"businessTimezone"`
}

type FeedbackService struct {
	cfg          *config.Config
	bucketLoader *CachedBucketLoader
	optsLoader   *CachedOptionsLoader
	writer       FeedbackWriter
	now          func() time.Time
}

func NewFeedbackService(cfg *config.Config, bucketLoader *CachedBucketLoader, optsLoader *CachedOptionsLoader, writer FeedbackWriter) *FeedbackService {
	return &FeedbackService{
		cfg:          cfg,
		bucketLoader: bucketLoader,
		optsLoader:   optsLoader,
		writer:       writer,
		now:          time.Now,
	}
}

func (s *FeedbackService) Options(ctx context.Context, _ model.Principal) (*model.FeedbackOptionsSnapshot, error) {
	return s.optsLoader.Load(ctx)
}

func (s *FeedbackService) Read(ctx context.Context, principal model.Principal, id string) (*FeedbackReadResult, error) {
	if err := ValidateArticleID(id); err != nil {
		return nil, err
	}
	snap, err := s.bucketLoader.Load(ctx)
	if err != nil {
		return nil, err
	}
	for _, g := range BuildStoreGroups(snap, principal.StoreCode) {
		if g.ID == id {
			return &FeedbackReadResult{
				Feedback:         ToFeedbackView(g.Feedback),
				ArticleStatus:    g.Status,
				FetchedAt:        snap.FetchedAt,
				BusinessTimezone: s.cfg.BusinessTimezone,
			}, nil
		}
	}
	return nil, model.Fault("NOT_FOUND")
}

func (s *FeedbackService) Submit(ctx context.Context, principal model.Principal, id string, body model.SubmitFeedbackRequest) (*FeedbackSubmitResult, error) {
	if err := ValidateArticleID(id); err != nil {
		return nil, err
	}
	body, err := ValidateFeedbackBodyShape(body)
	if err != nil {
		return nil, err
	}
	if s.writer == nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}

	res, err := s.writer.Commit(ctx, func(pctx context.Context) (*WritePlan, error) {
		// Always bypass cache inside the writer gate.
		snap, err := s.bucketLoader.LoadFresh(pctx)
		if err != nil {
			return nil, err
		}
		var group *ArticleGroup
		for _, g := range BuildStoreGroups(snap, principal.StoreCode) {
			if g.ID == id {
				group = g
				break
			}
		}
		if group == nil {
			return nil, model.Fault("NOT_FOUND")
		}
		switch group.Status {
		case "DONE":
			return nil, model.Fault("FEEDBACK_EXISTS")
		case "REVIEW":
			return nil, model.Fault("REVIEW_REQUIRED")
		}
		if group.SourceVersion != body.SourceVersion {
			return nil, model.Fault("SOURCE_CHANGED")
		}

		opts, err := s.optsLoader.LoadFresh(pctx)
		if err != nil {
			return nil, err
		}
		norm, err := ValidateFeedbackBody(body, opts)
		if err != nil {
			return nil, err
		}
		createdAt, err := FormatFeedbackCreatedAt(s.now(), s.cfg.BusinessTimezone)
		if err != nil {
			return nil, model.Fault("INTERNAL_ERROR")
		}
		inputCells, err := BuildInputCells(group, group.Rows, norm, principal, createdAt)
		if err != nil {
			return nil, err
		}
		sourceIDs := make([]string, len(group.Rows))
		rowIndices := make([]int, len(group.Rows))
		for i, r := range group.Rows {
			sourceIDs[i] = r.ID
			rowIndices[i] = r.RowIndex
		}
		return &WritePlan{
			GroupID:       group.ID,
			ActorID:       principal.ID,
			Pic:           principal.NIK,
			CreatedAt:     createdAt,
			SourceVersion: group.SourceVersion,
			SourceIDs:     sourceIDs,
			RowIndices:    rowIndices,
			PayloadHash:   norm.PayloadHash(),
			InputCells:    inputCells,
		}, nil
	})
	if err != nil {
		return nil, err
	}

	s.bucketLoader.Invalidate(ctx)
	return &FeedbackSubmitResult{
		Feedback:         res.Feedback,
		ArticleStatus:    "DONE",
		FetchedAt:        s.now().UTC().Format(time.RFC3339),
		BusinessTimezone: s.cfg.BusinessTimezone,
	}, nil
}
