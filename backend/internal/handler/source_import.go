package handler

import (
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

type sourceConfirmRequest struct {
	PreviewID string `json:"previewId"`
}

type SourceImportHandler struct {
	cfg *config.Config
	svc *domain.SourceImportService
}

func NewSourceImportHandler(cfg *config.Config, svc *domain.SourceImportService) *SourceImportHandler {
	return &SourceImportHandler{cfg: cfg, svc: svc}
}

// Preview runs ONLY after RequireAuth + RequireAdminRole + RejectQuery + FileRateLimits.
func (h *SourceImportHandler) Preview(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	if !HasMediaType(c, "text/csv", "application/csv") {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if len(raw) > excel.MaxUploadBytes {
		return SendError(c, model.Fault("PAYLOAD_TOO_LARGE"))
	}

	res, err := h.svc.Preview(c.Context(), p, raw)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *SourceImportHandler) Confirm(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	if !HasMediaType(c, "application/json") {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if err := CheckJSONBodyLimit(raw, h.cfg.JSONBodyLimitBytes); err != nil {
		return SendError(c, err)
	}
	var req sourceConfirmRequest
	if err := DecodeStrictJSON(raw, &req, []string{"previewId"}); err != nil {
		return SendError(c, err)
	}
	if !IsUUIDv4(req.PreviewID) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}

	res, err := h.svc.Confirm(c.Context(), p, req.PreviewID)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *SourceImportHandler) Status(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	previewID := c.Params("previewId")
	if !IsUUIDv4(previewID) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	res, err := h.svc.Status(c.Context(), p, previewID)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}
