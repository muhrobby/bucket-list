package handler

import (
	"fmt"
	"strconv"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

const xlsxContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

type ProgressiveHandler struct {
	cfg *config.Config
	svc *domain.ProgressiveFeedbackService
}

func NewProgressiveHandler(cfg *config.Config, svc *domain.ProgressiveFeedbackService) *ProgressiveHandler {
	return &ProgressiveHandler{cfg: cfg, svc: svc}
}

func sendExportPackage(c fiber.Ctx, status int, pkg *domain.ProgressiveExportPackage) error {
	c.Set("Cache-Control", "no-store")
	c.Set("Content-Type", pkg.ContentType)
	c.Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, pkg.Filename))
	c.Set("X-Export-Count", strconv.Itoa(pkg.ExportCount))
	c.Set("X-Export-Editable-Count", strconv.Itoa(pkg.EditableCount))
	c.Set("X-Export-Operator-Count", strconv.Itoa(pkg.OperatorCount))
	c.Set("X-Export-Part-Count", strconv.Itoa(pkg.PartCount))
	return c.Status(status).Send(pkg.Data)
}

func (h *ProgressiveHandler) ExportAll(c fiber.Ctx) error {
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
	if err := DecodeStrictJSON(raw, nil, []string{}); err != nil {
		return SendError(c, err)
	}

	pkg, err := h.svc.ExportAll(c.Context(), p)
	if err != nil {
		return SendError(c, err)
	}
	return sendExportPackage(c, fiber.StatusCreated, pkg)
}

func (h *ProgressiveHandler) ValidateAll(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	if !HasMediaType(c, xlsxContentType) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if len(raw) > excel.MaxUploadBytes {
		return SendError(c, model.Fault("PAYLOAD_TOO_LARGE"))
	}

	out, err := h.svc.ValidateAll(c.Context(), p, raw)
	if err != nil {
		return SendError(c, err)
	}
	if len(out.RejectedXLSX) > 0 {
		c.Set("Cache-Control", "no-store")
		c.Set("Content-Type", xlsxContentType)
		c.Set("Content-Disposition", `attachment; filename="feedback-koreksi.xlsx"`)
		c.Set("X-Feedback-Result", "rejected")
		return c.Status(fiber.StatusUnprocessableEntity).Send(out.RejectedXLSX)
	}
	if out.NoWrite != nil {
		return c.Status(fiber.StatusOK).JSON(out.NoWrite)
	}
	return c.Status(fiber.StatusOK).JSON(out.Preview)
}

func (h *ProgressiveHandler) ConfirmRound(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	previewID := c.Params("previewId")
	if !IsUUIDv4(previewID) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	if !HasMediaType(c, "application/json") {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	raw := c.Body()
	if err := CheckJSONBodyLimit(raw, h.cfg.JSONBodyLimitBytes); err != nil {
		return SendError(c, err)
	}
	if err := DecodeStrictJSON(raw, nil, []string{}); err != nil {
		return SendError(c, err)
	}

	res, err := h.svc.ConfirmRound(c.Context(), p, previewID)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *ProgressiveHandler) RoundStatus(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	previewID := c.Params("previewId")
	if !IsUUIDv4(previewID) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	res, err := h.svc.RoundStatus(c.Context(), p, previewID)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *ProgressiveHandler) DownloadCorrection(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	corrID := c.Params("correctionId")
	if !IsUUIDv4(corrID) {
		return SendError(c, model.Fault("INVALID_REQUEST"))
	}
	pkg, err := h.svc.DownloadCorrection(c.Context(), p, corrID)
	if err != nil {
		return SendError(c, err)
	}
	return sendExportPackage(c, fiber.StatusOK, pkg)
}
