package handler

import (
	"strconv"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/gofiber/fiber/v3"
)

var submitFeedbackKeys = []string{
	"sourceVersion",
	"tpSlocId",
	"qtyTp",
	"articleDocument",
	"reasonId",
	"receipt",
	"previousDestination",
	"previousDocument",
	"detailReason",
}

type FeedbackHandler struct {
	cfg   *config.Config
	store *storage.Store
	svc   *domain.FeedbackService
}

func NewFeedbackHandler(cfg *config.Config, store *storage.Store, svc *domain.FeedbackService) *FeedbackHandler {
	return &FeedbackHandler{cfg: cfg, store: store, svc: svc}
}

func (h *FeedbackHandler) Options(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	opts, err := h.svc.Options(c.Context(), p)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(opts)
}

func (h *FeedbackHandler) Read(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	res, err := h.svc.Read(c.Context(), p, pathParamID(c))
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *FeedbackHandler) Submit(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	id := pathParamID(c)
	if err := domain.ValidateArticleID(id); err != nil {
		return SendError(c, err)
	}

	ctx := c.Context()
	accRule := h.cfg.RateLimits.SubmitAccount
	accRL, err := h.store.ConsumeRateLimit(ctx, "submit-account", p.ID, accRule.Limit, accRule.Window)
	if err != nil {
		return SendError(c, model.Fault("SERVICE_UNAVAILABLE"))
	}
	if !accRL.Allowed {
		c.Set("Retry-After", strconv.Itoa(accRL.RetryAfter))
		return SendError(c, model.Fault("RATE_LIMITED"))
	}

	grpRule := h.cfg.RateLimits.SubmitGroup
	grpRL, err := h.store.ConsumeRateLimit(ctx, "submit-group", id, grpRule.Limit, grpRule.Window)
	if err != nil {
		return SendError(c, model.Fault("SERVICE_UNAVAILABLE"))
	}
	if !grpRL.Allowed {
		c.Set("Retry-After", strconv.Itoa(grpRL.RetryAfter))
		return SendError(c, model.Fault("RATE_LIMITED"))
	}

	if !HasMediaType(c, "application/json") {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if err := CheckJSONBodyLimit(raw, h.cfg.JSONBodyLimitBytes); err != nil {
		return SendError(c, err)
	}
	var body model.SubmitFeedbackRequest
	if err := DecodeStrictJSON(raw, &body, submitFeedbackKeys); err != nil {
		return SendError(c, err)
	}

	res, err := h.svc.Submit(ctx, p, id, body)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}
