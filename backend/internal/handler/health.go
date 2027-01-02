package handler

import (
	"bucket-list/backend/internal/storage"

	"github.com/gofiber/fiber/v3"
)

type ReadinessChecker interface {
	IsBootstrapped() bool
}

type HealthHandler struct {
	store  *storage.Store
	syncer ReadinessChecker
}

func NewHealthHandler(store *storage.Store, syncer ReadinessChecker) *HealthHandler {
	return &HealthHandler{store: store, syncer: syncer}
}

func (h *HealthHandler) Root(c fiber.Ctx) error {
	return c.Status(fiber.StatusOK).JSON(fiber.Map{"status": "ok"})
}

func (h *HealthHandler) Healthz(c fiber.Ctx) error {
	return c.Status(fiber.StatusOK).JSON(fiber.Map{"status": "ok"})
}

func (h *HealthHandler) Readyz(c fiber.Ctx) error {
	if h.store == nil {
		return c.Status(fiber.StatusServiceUnavailable).JSON(fiber.Map{"status": "unavailable"})
	}
	if err := h.store.Ping(c.Context()); err != nil {
		return c.Status(fiber.StatusServiceUnavailable).JSON(fiber.Map{"status": "redis_unavailable"})
	}
	if h.syncer != nil && !h.syncer.IsBootstrapped() {
		return c.Status(fiber.StatusServiceUnavailable).JSON(fiber.Map{"status": "auth_sync_pending"})
	}
	has, err := h.store.HasMasterAuth(c.Context())
	if err != nil || !has {
		return c.Status(fiber.StatusServiceUnavailable).JSON(fiber.Map{"status": "auth_cache_empty"})
	}
	return c.Status(fiber.StatusOK).JSON(fiber.Map{"status": "ready"})
}
