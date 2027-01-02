package domain

import (
	"context"
	"sort"
	"strconv"
	"strings"

	"bucket-list/backend/internal/model"
)

type MonitoringQuery struct {
	Batch     string
	StoreCode string
	Status    string
	Q         string
	Page      int
	PageSize  int
}

type MonitoringStoreProgress struct {
	StoreCode string `json:"storeCode"`
	StoreName string `json:"storeName"`
	Total     int    `json:"total"`
	Done      int    `json:"done"`
	Pending   int    `json:"pending"`
	Review    int    `json:"review"`
}

type MonitoringSummaryResult struct {
	Batches          []string                  `json:"batches"`
	ActiveBatch      *string                   `json:"activeBatch"`
	Stores           []MonitoringStoreProgress `json:"stores"`
	FetchedAt        string                    `json:"fetchedAt"`
	BusinessTimezone string                    `json:"businessTimezone"`
}

type MonitoringListResult struct {
	Items            []model.ArticleSummary `json:"items"`
	Total            int                    `json:"total"`
	Page             int                    `json:"page"`
	PageSize         int                    `json:"pageSize"`
	FetchedAt        string                 `json:"fetchedAt"`
	BusinessTimezone string                 `json:"businessTimezone"`
}

type MonitoringDetailResult struct {
	Article          model.ArticleSummary `json:"article"`
	Lines            []model.ArticleLine  `json:"lines"`
	Feedback         *model.FeedbackView  `json:"feedback"`
	FetchedAt        string               `json:"fetchedAt"`
	BusinessTimezone string               `json:"businessTimezone"`
}

func ParseMonitoringQuery(kind string, params map[string]string) (MonitoringQuery, error) {
	allowed := map[string]bool{}
	switch kind {
	case "summary":
		allowed["batch"] = true
	case "articles":
		allowed["batch"] = true
		allowed["storeCode"] = true
		allowed["status"] = true
		allowed["q"] = true
		allowed["page"] = true
		allowed["pageSize"] = true
	case "detail":
		allowed["batch"] = true
		allowed["storeCode"] = true
	default:
		return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
	}
	for k := range params {
		if !allowed[k] {
			return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
		}
	}

	q := MonitoringQuery{
		Batch:     strings.TrimSpace(params["batch"]),
		StoreCode: strings.TrimSpace(params["storeCode"]),
		Status:    strings.ToUpper(strings.TrimSpace(params["status"])),
		Q:         strings.TrimSpace(params["q"]),
		Page:      1,
		PageSize:  20,
	}
	if q.Batch != "" && !ValidBatch(q.Batch) {
		return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
	}
	if kind == "articles" || kind == "detail" {
		if q.Batch == "" || q.StoreCode == "" {
			return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
		}
	}
	if len(q.StoreCode) > 64 {
		return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
	}
	if q.Status == "" {
		q.Status = "ALL"
	}
	switch q.Status {
	case "ALL", "DONE", "PENDING":
	default:
		return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
	}
	if len(q.Q) > 120 {
		return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
	}
	if raw := params["page"]; raw != "" {
		p, err := strconv.Atoi(raw)
		if err != nil || p < 1 || p > 100000 {
			return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
		}
		q.Page = p
	}
	if raw := params["pageSize"]; raw != "" {
		ps, err := strconv.Atoi(raw)
		if err != nil || ps < 1 || ps > 100 {
			return MonitoringQuery{}, model.Fault("INVALID_REQUEST")
		}
		q.PageSize = ps
	}
	return q, nil
}

type MonitoringService struct {
	loader *CachedBucketLoader
}

func NewMonitoringService(loader *CachedBucketLoader) *MonitoringService {
	return &MonitoringService{loader: loader}
}

func (s *MonitoringService) Summary(ctx context.Context, q MonitoringQuery) (*MonitoringSummaryResult, error) {
	snap, err := s.loader.Load(ctx)
	if err != nil {
		return nil, err
	}
	groups := BuildMonitoringGroups(snap)
	batches := collectSortedBatches(groups)
	activeBatch := q.Batch
	if activeBatch == "" && len(batches) > 0 {
		activeBatch = batches[0]
	}

	byStore := make(map[string]*MonitoringStoreProgress)
	for _, g := range groups {
		if g.Batch != activeBatch {
			continue
		}
		sp, ok := byStore[g.StoreCode]
		if !ok {
			sp = &MonitoringStoreProgress{StoreCode: g.StoreCode, StoreName: g.StoreName}
			byStore[g.StoreCode] = sp
		}
		sp.Total++
		switch g.Status {
		case "DONE":
			sp.Done++
		case "PENDING":
			sp.Pending++
		default:
			sp.Review++
		}
	}
	stores := make([]MonitoringStoreProgress, 0, len(byStore))
	for _, sp := range byStore {
		stores = append(stores, *sp)
	}
	sort.Slice(stores, func(i, j int) bool { return stores[i].StoreCode < stores[j].StoreCode })

	var activeBatchPtr *string
	if activeBatch != "" {
		b := activeBatch
		activeBatchPtr = &b
	}

	return &MonitoringSummaryResult{
		Batches:          batches,
		ActiveBatch:      activeBatchPtr,
		Stores:           stores,
		FetchedAt:        snap.FetchedAt,
		BusinessTimezone: s.loader.cfg.BusinessTimezone,
	}, nil
}

func monitoringListGroups(snap *model.BucketSnapshot, q MonitoringQuery) []*ArticleGroup {
	candidates := make(map[string]struct{})
	for _, row := range snap.DataRows {
		if row.Batch == q.Batch && row.StoreCode == q.StoreCode {
			candidates[row.GroupID] = struct{}{}
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	scoped := *snap
	scoped.DataRows = nil
	for _, row := range snap.DataRows {
		if _, ok := candidates[row.GroupID]; ok {
			scoped.DataRows = append(scoped.DataRows, row)
		}
	}
	return BuildMonitoringGroups(&scoped)
}

func monitoringDetailGroups(snap *model.BucketSnapshot, id string) []*ArticleGroup {
	scoped := *snap
	scoped.DataRows = nil
	for _, row := range snap.DataRows {
		if row.GroupID == id {
			scoped.DataRows = append(scoped.DataRows, row)
		}
	}
	return BuildMonitoringGroups(&scoped)
}

func (s *MonitoringService) List(ctx context.Context, q MonitoringQuery) (*MonitoringListResult, error) {
	snap, err := s.loader.Load(ctx)
	if err != nil {
		return nil, err
	}
	groups := monitoringListGroups(snap, q)
	needle := strings.ToLower(q.Q)

	filtered := make([]*ArticleGroup, 0)
	for _, g := range groups {
		if g.Batch != q.Batch || g.StoreCode != q.StoreCode {
			continue
		}
		if q.Status == "DONE" && g.Status != "DONE" {
			continue
		}
		if q.Status == "PENDING" && g.Status == "DONE" {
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

	return &MonitoringListResult{
		Items:            items,
		Total:            total,
		Page:             q.Page,
		PageSize:         q.PageSize,
		FetchedAt:        snap.FetchedAt,
		BusinessTimezone: s.loader.cfg.BusinessTimezone,
	}, nil
}

func (s *MonitoringService) Detail(ctx context.Context, q MonitoringQuery, id string) (*MonitoringDetailResult, error) {
	if err := ValidateArticleID(id); err != nil {
		return nil, err
	}
	snap, err := s.loader.Load(ctx)
	if err != nil {
		return nil, err
	}
	for _, g := range monitoringDetailGroups(snap, id) {
		if g.ID == id && g.Batch == q.Batch && g.StoreCode == q.StoreCode {
			return &MonitoringDetailResult{
				Article:          ToArticleSummary(g),
				Lines:            ToArticleLines(g.Rows),
				Feedback:         ToFeedbackView(g.Feedback),
				FetchedAt:        snap.FetchedAt,
				BusinessTimezone: s.loader.cfg.BusinessTimezone,
			}, nil
		}
	}
	return nil, model.Fault("NOT_FOUND")
}
