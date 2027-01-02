package domain

import (
	"context"
	"sort"
	"strconv"
	"strings"

	"bucket-list/backend/internal/model"
)

type ArticleGroup struct {
	ID            string
	StoreCode     string
	StoreName     string
	SKU           string
	SKUName       string
	Batch         string
	Rows          []model.BucketDataRow
	Feedback      *model.BucketInputRow
	Status        string
	TotalQty      string
	InvoiceCount  int
	SourceVersion string
}

type ArticleQuery struct {
	Batch    string
	Status   string
	Q        string
	Page     int
	PageSize int
}

type ArticleListResult struct {
	Items            []model.ArticleSummary `json:"items"`
	Batches          []string               `json:"batches"`
	StoreSummary     model.StoreSummary     `json:"storeSummary"`
	Total            int                    `json:"total"`
	Page             int                    `json:"page"`
	PageSize         int                    `json:"pageSize"`
	FetchedAt        string                 `json:"fetchedAt"`
	BusinessTimezone string                 `json:"businessTimezone"`
}

type ArticleDetailResult struct {
	Article          model.ArticleSummary `json:"article"`
	Lines            []model.ArticleLine  `json:"lines"`
	SourceVersion    string               `json:"sourceVersion"`
	FetchedAt        string               `json:"fetchedAt"`
	BusinessTimezone string               `json:"businessTimezone"`
}

func ValidateArticleID(id string) error {
	if id == "" || len(id) > 256 || strings.ContainsAny(id, "/\\?#\x00") {
		return model.Fault("INVALID_REQUEST")
	}
	return nil
}

func ParseArticleQuery(params map[string]string) (ArticleQuery, error) {
	for k := range params {
		switch k {
		case "batch", "status", "q", "page", "pageSize":
		default:
			return ArticleQuery{}, model.Fault("INVALID_REQUEST")
		}
	}
	q := ArticleQuery{
		Batch:    strings.TrimSpace(params["batch"]),
		Status:   strings.ToUpper(strings.TrimSpace(params["status"])),
		Q:        strings.TrimSpace(params["q"]),
		Page:     1,
		PageSize: 20,
	}
	if q.Batch != "" && !ValidBatch(q.Batch) {
		return ArticleQuery{}, model.Fault("INVALID_REQUEST")
	}
	if q.Status == "" {
		q.Status = "ALL"
	}
	switch q.Status {
	case "ALL", "PENDING", "DONE", "REVIEW":
	default:
		return ArticleQuery{}, model.Fault("INVALID_REQUEST")
	}
	if len(q.Q) > 120 {
		return ArticleQuery{}, model.Fault("INVALID_REQUEST")
	}
	if raw := params["page"]; raw != "" {
		p, err := strconv.Atoi(raw)
		if err != nil || p < 1 || p > 100000 {
			return ArticleQuery{}, model.Fault("INVALID_REQUEST")
		}
		q.Page = p
	}
	if raw := params["pageSize"]; raw != "" {
		ps, err := strconv.Atoi(raw)
		if err != nil || ps < 1 || ps > 100 {
			return ArticleQuery{}, model.Fault("INVALID_REQUEST")
		}
		q.PageSize = ps
	}
	return q, nil
}

func resolveGroupStatus(rows []model.BucketDataRow, fb *model.BucketInputRow) string {
	allPending := true
	allDone := true
	for _, r := range rows {
		if r.SourceStatus != "Not Done" || r.DownloadStatus != "" {
			allPending = false
		}
		if r.SourceStatus != "Done" || r.DownloadStatus != "NO" {
			allDone = false
		}
	}
	if fb == nil && allPending {
		return "PENDING"
	}
	if fb != nil && fb.WorkStatus == "Not Done" && allDone {
		return "DONE"
	}
	return "REVIEW"
}

func buildGroups(snap *model.BucketSnapshot, storeFilter string, includeSourceVersion bool) []*ArticleGroup {
	byID := make(map[string][]model.BucketDataRow)
	for _, r := range snap.DataRows {
		if storeFilter != "" && r.StoreCode != storeFilter {
			continue
		}
		byID[r.GroupID] = append(byID[r.GroupID], r)
	}
	groups := make([]*ArticleGroup, 0, len(byID))
	for id, rows := range byID {
		sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
		first := rows[0]
		qtys := make([]string, len(rows))
		invoices := make(map[string]struct{}, len(rows))
		for i, r := range rows {
			qtys[i] = r.QtyIncomplete
			if r.InvoiceNo != "" {
				invoices[r.InvoiceNo] = struct{}{}
			}
		}
		fb := snap.InputByID[id]
		var sourceVersion string
		if includeSourceVersion {
			sourceVersion = SourceVersion(rows)
		}
		groups = append(groups, &ArticleGroup{
			ID:            id,
			StoreCode:     first.StoreCode,
			StoreName:     first.StoreName,
			SKU:           first.SKU,
			SKUName:       first.SKUName,
			Batch:         first.Batch,
			Rows:          rows,
			Feedback:      fb,
			Status:        resolveGroupStatus(rows, fb),
			TotalQty:      SumDecimals(qtys),
			InvoiceCount:  len(invoices),
			SourceVersion: sourceVersion,
		})
	}
	sort.Slice(groups, func(i, j int) bool {
		bi, bj := BatchSortKey(groups[i].Batch), BatchSortKey(groups[j].Batch)
		if bi != bj {
			return bi > bj
		}
		if groups[i].SKU != groups[j].SKU {
			return groups[i].SKU < groups[j].SKU
		}
		return groups[i].ID < groups[j].ID
	})
	return groups
}

func BuildStoreGroups(snap *model.BucketSnapshot, storeCode string) []*ArticleGroup {
	return buildGroups(snap, storeCode, true)
}

func BuildMonitoringGroups(snap *model.BucketSnapshot) []*ArticleGroup {
	return buildGroups(snap, "", false)
}

func ToArticleSummary(g *ArticleGroup) model.ArticleSummary {
	return model.ArticleSummary{
		ID:              g.ID,
		StoreCode:       g.StoreCode,
		StoreName:       g.StoreName,
		SKU:             g.SKU,
		SKUName:         g.SKUName,
		Batch:           g.Batch,
		Status:          g.Status,
		TotalQty:        g.TotalQty,
		InvoiceCount:    g.InvoiceCount,
		OccurrenceCount: len(g.Rows),
	}
}

func ToArticleLines(rows []model.BucketDataRow) []model.ArticleLine {
	lines := make([]model.ArticleLine, len(rows))
	for i, r := range rows {
		lines[i] = model.ArticleLine{
			ID:             r.ID,
			InvoiceNo:      r.InvoiceNo,
			InvoiceDate:    r.InvoiceDate,
			IncompleteDate: r.IncompleteDate,
			Channel:        r.Channel,
			Reason:         r.Reason,
			QtyIncomplete:  r.QtyIncomplete,
		}
	}
	return lines
}

func collectSortedBatches(groups []*ArticleGroup) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	for _, g := range groups {
		if _, ok := seen[g.Batch]; !ok {
			seen[g.Batch] = struct{}{}
			out = append(out, g.Batch)
		}
	}
	sort.Slice(out, func(i, j int) bool { return BatchSortKey(out[i]) > BatchSortKey(out[j]) })
	return out
}

type ArticleService struct {
	loader *CachedBucketLoader
}

func NewArticleService(loader *CachedBucketLoader) *ArticleService {
	return &ArticleService{loader: loader}
}

func (s *ArticleService) List(ctx context.Context, principal model.Principal, q ArticleQuery) (*ArticleListResult, error) {
	snap, err := s.loader.Load(ctx)
	if err != nil {
		return nil, err
	}
	groups := BuildStoreGroups(snap, principal.StoreCode)
	batches := collectSortedBatches(groups)

	var summary model.StoreSummary
	for _, g := range groups {
		summary.Total++
		switch g.Status {
		case "DONE":
			summary.Done++
		case "PENDING":
			summary.Pending++
		default:
			summary.Review++
		}
	}

	needle := strings.ToLower(q.Q)
	filtered := make([]*ArticleGroup, 0, len(groups))
	for _, g := range groups {
		if q.Batch != "" && g.Batch != q.Batch {
			continue
		}
		if q.Status != "ALL" && g.Status != q.Status {
			continue
		}
		if needle != "" && !strings.Contains(strings.ToLower(g.SKU), needle) && !strings.Contains(strings.ToLower(g.SKUName), needle) {
			continue
		}
		filtered = append(filtered, g)
	}

	total := len(filtered)
	start := (q.Page - 1) * q.PageSize
	if start > total {
		start = total
	}
	end := start + q.PageSize
	if end > total {
		end = total
	}
	items := make([]model.ArticleSummary, 0, end-start)
	for _, g := range filtered[start:end] {
		items = append(items, ToArticleSummary(g))
	}

	return &ArticleListResult{
		Items:            items,
		Batches:          batches,
		StoreSummary:     summary,
		Total:            total,
		Page:             q.Page,
		PageSize:         q.PageSize,
		FetchedAt:        snap.FetchedAt,
		BusinessTimezone: s.loader.cfg.BusinessTimezone,
	}, nil
}

func (s *ArticleService) Detail(ctx context.Context, principal model.Principal, id string) (*ArticleDetailResult, error) {
	if err := ValidateArticleID(id); err != nil {
		return nil, err
	}
	snap, err := s.loader.Load(ctx)
	if err != nil {
		return nil, err
	}
	for _, g := range BuildStoreGroups(snap, principal.StoreCode) {
		if g.ID == id {
			return &ArticleDetailResult{
				Article:          ToArticleSummary(g),
				Lines:            ToArticleLines(g.Rows),
				SourceVersion:    g.SourceVersion,
				FetchedAt:        snap.FetchedAt,
				BusinessTimezone: s.loader.cfg.BusinessTimezone,
			}, nil
		}
	}
	return nil, model.Fault("NOT_FOUND")
}
