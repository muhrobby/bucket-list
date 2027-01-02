package handler

import (
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
)

type ArticlesHandler struct {
	svc *domain.ArticleService
}

func NewArticlesHandler(svc *domain.ArticleService) *ArticlesHandler {
	return &ArticlesHandler{svc: svc}
}

func (h *ArticlesHandler) List(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	q, err := domain.ParseArticleQuery(queryParamsMap(c))
	if err != nil {
		return SendError(c, err)
	}
	res, err := h.svc.List(c.Context(), p, q)
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}

func (h *ArticlesHandler) Detail(c fiber.Ctx) error {
	p, _, ok := middleware.GetPrincipal(c)
	if !ok {
		return SendError(c, model.Fault("SESSION_INVALID"))
	}
	res, err := h.svc.Detail(c.Context(), p, pathParamID(c))
	if err != nil {
		return SendError(c, err)
	}
	return c.Status(fiber.StatusOK).JSON(res)
}
