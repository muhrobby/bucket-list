package handler

import (
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

type MonitoringHandler struct {
	svc *domain.MonitoringService
}

func NewMonitoringHandler(svc *domain.MonitoringService) *MonitoringHandler {
	return &MonitoringHandler{svc: svc}
}

func (h *MonitoringHandler) RejectHead(c fiber.Ctx) error {
	return SendError(c, model.Fault("NOT_FOUND"))
}

func (h *MonitoringHandler) Summary(c fiber.Ctx) error {
	q, err := domain.ParseMonitoringQuery("summary", queryParamsMap(c))
	if err != nil {
		return SendError(c, err)
	}
	res, err := h.svc.Summary(c.Context(), q)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *MonitoringHandler) List(c fiber.Ctx) error {
	q, err := domain.ParseMonitoringQuery("articles", queryParamsMap(c))
	if err != nil {
		return SendError(c, err)
	}
	res, err := h.svc.List(c.Context(), q)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *MonitoringHandler) Detail(c fiber.Ctx) error {
	q, err := domain.ParseMonitoringQuery("detail", queryParamsMap(c))
	if err != nil {
		return SendError(c, err)
	}
	res, err := h.svc.Detail(c.Context(), q, pathParamID(c))
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}
