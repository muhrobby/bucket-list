package domain

import (
	"context"
	"fmt"
	"strings"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"golang.org/x/sync/singleflight"
)

var (
	tpHeader     = []string{"id", "TP Sloc"}
	reasonHeader = []string{"id", "Tidak di TP List"}

	tpKinds = map[string]string{
		"Tidak di TP":             "NOT_TP",
		"1001 (Barang Rusak/ADF)": "TP",
		"1009 (Barang Cycle count)": "TP",
		"1018 (Pesanan Customer)": "TP",
	}

	reasonKinds = map[string]string{
		"Sudah terjual":          "SOLD",
		"Sudah di TP sebelumnya": "PREVIOUS_TP",
		"Lainnya":                "OTHER",
	}
)

func ParseFeedbackOptions(tpRows, reasonRows [][]string) (*model.FeedbackOptionsSnapshot, error) {
	if err := validateExactHeaders(tpRows, tpHeader, "TP"); err != nil {
		return nil, err
	}
	if err := validateExactHeaders(reasonRows, reasonHeader, "Reason"); err != nil {
		return nil, err
	}

	seenTPID := make(map[string]struct{}, len(tpRows))
	seenTPLabel := make(map[string]struct{}, len(tpRows))
	tpOpts := make([]model.FeedbackOption, 0, len(tpRows)-1)
	hasNotTP, hasTP := false, false

	for i := 1; i < len(tpRows); i++ {
		if isEmptyRow(tpRows[i]) {
			continue
		}
		id := strings.TrimSpace(cell(tpRows[i], 0))
		label := cell(tpRows[i], 1)
		if id == "" || label == "" {
			return nil, fmt.Errorf("TP row %d missing id or label", i+1)
		}
		if _, dup := seenTPID[id]; dup {
			return nil, fmt.Errorf("duplicate TP id %q", id)
		}
		if _, dup := seenTPLabel[label]; dup {
			return nil, fmt.Errorf("duplicate TP label %q", label)
		}
		kind, ok := tpKinds[label]
		if !ok {
			return nil, fmt.Errorf("unknown TP label %q", label)
		}
		seenTPID[id] = struct{}{}
		seenTPLabel[label] = struct{}{}
		if kind == "NOT_TP" {
			hasNotTP = true
		} else {
			hasTP = true
		}
		tpOpts = append(tpOpts, model.FeedbackOption{ID: id, Label: label, Kind: kind})
	}
	if !hasNotTP || !hasTP {
		return nil, fmt.Errorf("TP master must include NOT_TP and TP options")
	}

	seenReasonID := make(map[string]struct{}, len(reasonRows))
	seenReasonLabel := make(map[string]struct{}, len(reasonRows))
	reasonOpts := make([]model.FeedbackOption, 0, len(reasonRows)-1)
	hasSold, hasPrev, hasOther := false, false, false

	for i := 1; i < len(reasonRows); i++ {
		if isEmptyRow(reasonRows[i]) {
			continue
		}
		id := strings.TrimSpace(cell(reasonRows[i], 0))
		label := cell(reasonRows[i], 1)
		if id == "" || label == "" {
			return nil, fmt.Errorf("Reason row %d missing id or label", i+1)
		}
		if _, dup := seenReasonID[id]; dup {
			return nil, fmt.Errorf("duplicate Reason id %q", id)
		}
		if _, dup := seenReasonLabel[label]; dup {
			return nil, fmt.Errorf("duplicate Reason label %q", label)
		}
		kind, ok := reasonKinds[label]
		if !ok {
			kind = "GENERAL"
		}
		seenReasonID[id] = struct{}{}
		seenReasonLabel[label] = struct{}{}
		switch kind {
		case "SOLD":
			hasSold = true
		case "PREVIOUS_TP":
			hasPrev = true
		case "OTHER":
			hasOther = true
		}
		reasonOpts = append(reasonOpts, model.FeedbackOption{ID: id, Label: label, Kind: kind})
	}
	if !hasSold || !hasPrev || !hasOther {
		return nil, fmt.Errorf("Reason master must include SOLD, PREVIOUS_TP, and OTHER options")
	}

	return &model.FeedbackOptionsSnapshot{
		TPSlocs:   tpOpts,
		Reasons:   reasonOpts,
		FetchedAt: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

type CachedOptionsLoader struct {
	cfg    *config.Config
	store  *storage.Store
	sheets google.SheetsClient
	sf     singleflight.Group
}

func NewCachedOptionsLoader(cfg *config.Config, store *storage.Store, sheets google.SheetsClient) *CachedOptionsLoader {
	return &CachedOptionsLoader{cfg: cfg, store: store, sheets: sheets}
}

func (l *CachedOptionsLoader) cacheKey() string {
	return l.cfg.RedisKey("cache", "feedback-options")
}

func (l *CachedOptionsLoader) Load(ctx context.Context) (*model.FeedbackOptionsSnapshot, error) {
	if l.store != nil {
		var cached model.FeedbackOptionsSnapshot
		if found, err := l.store.GetJSON(ctx, l.cacheKey(), &cached); err == nil && found {
			return &cached, nil
		}
	}
	v, err, _ := l.sf.Do("feedback-options", func() (any, error) {
		snap, err := l.LoadFresh(ctx)
		if err != nil {
			return nil, err
		}
		if l.store != nil {
			_ = l.store.SetJSON(ctx, l.cacheKey(), snap, l.cfg.RedisTTL.Options)
		}
		return snap, nil
	})
	if err != nil {
		return nil, err
	}
	return v.(*model.FeedbackOptionsSnapshot), nil
}

func (l *CachedOptionsLoader) LoadFresh(ctx context.Context) (*model.FeedbackOptionsSnapshot, error) {
	tpRows, reasonRows, err := l.sheets.ReadFeedbackOptions(ctx)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	opts, err := ParseFeedbackOptions(tpRows, reasonRows)
	if err != nil {
		return nil, model.Fault("SERVICE_UNAVAILABLE")
	}
	opts.BusinessTimezone = l.cfg.BusinessTimezone
	return opts, nil
}
