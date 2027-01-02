package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"bucket-list/backend/internal/apidocs"
	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/domain"
	"bucket-list/backend/internal/excel"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/handler"
	"bucket-list/backend/internal/middleware"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"
	syncsvc "bucket-list/backend/internal/sync"

	"github.com/gofiber/fiber/v3"
	"github.com/gofiber/fiber/v3/middleware/helmet"
	"github.com/gofiber/fiber/v3/middleware/recover"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

	rootCtx, cancel := context.WithCancel(context.Background())
	defer cancel()

	store, err := storage.NewStore(cfg)
	if err != nil {
		log.Fatalf("init redis: %v", err)
	}
	defer func() { _ = store.Close() }()

	sheetsClient, err := google.NewClient(rootCtx, cfg)
	if err != nil {
		log.Fatalf("init google sheets client: %v", err)
	}

	syncer := syncsvc.NewService(cfg, store, sheetsClient)
	syncer.Start(rootCtx)

	bucketLoader := domain.NewCachedBucketLoader(cfg, store, sheetsClient)
	optionsLoader := domain.NewCachedOptionsLoader(cfg, store, sheetsClient)
	writer := domain.NewSheetsFeedbackWriter(cfg, sheetsClient, store)
	fileSem := excel.NewSemaphore(cfg.FileJobMaxConcurrency)

	articleSvc := domain.NewArticleService(bucketLoader)
	feedbackSvc := domain.NewFeedbackService(cfg, bucketLoader, optionsLoader, writer)
	monitoringSvc := domain.NewMonitoringService(bucketLoader)
	progressiveSvc := domain.NewProgressiveFeedbackService(cfg, sheetsClient, store, writer, fileSem, bucketLoader.Invalidate)
	sourceImportSvc := domain.NewSourceImportService(cfg, sheetsClient, store, fileSem, bucketLoader.Invalidate)

	healthH := handler.NewHealthHandler(store, syncer)
	authH := handler.NewAuthHandler(cfg, store)
	articlesH := handler.NewArticlesHandler(articleSvc)
	feedbackH := handler.NewFeedbackHandler(cfg, store, feedbackSvc)
	progressiveH := handler.NewProgressiveHandler(cfg, progressiveSvc)
	monitoringH := handler.NewMonitoringHandler(monitoringSvc)
	sourceImportH := handler.NewSourceImportHandler(cfg, sourceImportSvc)

	fiberCfg := fiber.Config{
		AppName:   "bucket-list-api",
		BodyLimit: excel.MaxUploadBytes + 64*1024,
		ErrorHandler: func(c fiber.Ctx, err error) error {
			var fe *fiber.Error
			if errors.As(err, &fe) {
				if fe.Code == fiber.StatusRequestEntityTooLarge {
					return handler.SendError(c, model.Fault("PAYLOAD_TOO_LARGE"))
				}
				if fe.Code == fiber.StatusNotFound {
					return handler.SendError(c, model.Fault("NOT_FOUND"))
				}
			}
			return handler.SendError(c, err)
		},
	}
	if proxies := cfg.TrustedProxyList(); len(proxies) > 0 {
		fiberCfg.TrustProxy = true
		fiberCfg.TrustProxyConfig = fiber.TrustProxyConfig{
			Proxies: proxies,
		}
	}

	app := fiber.New(fiberCfg)
	app.Use(recover.New())
	app.Use(helmet.New(helmet.Config{
		XFrameOptions: "DENY",
	}))
	app.Use(middleware.RequestID())
	app.Use(middleware.NoStore())
	app.Use(middleware.CORS(cfg))
	app.Use(middleware.APIIPRateLimit(cfg, store))

	app.Get("/", healthH.Root)
	app.Get("/healthz", healthH.Healthz)
	app.Get("/readyz", healthH.Readyz)
	if cfg.EnableSwagger {
		apidocs.Register(app)
	}

	v1 := app.Group("/api/v1")
	v1.Post("/auth/login", authH.Login)
	v1.Post("/auth/logout", authH.Logout)
	v1.Get("/auth/me", middleware.RequireAuth(cfg, store), authH.Me)

	authed := v1.Group("", middleware.RequireAuth(cfg, store))
	authed.Get("/articles", articlesH.List)
	authed.Get("/articles/:id", middleware.RejectQuery(), articlesH.Detail)
	authed.Get("/feedback-options", middleware.RejectQuery(), feedbackH.Options)
	authed.Get("/articles/:id/feedback", middleware.RejectQuery(), feedbackH.Read)
	authed.Post("/articles/:id/feedback", middleware.RejectQuery(), feedbackH.Submit)

	prog := authed.Group("/feedback-exports/progressive", middleware.FileRateLimits(cfg, store))
	prog.Post("/", middleware.RejectQuery(), progressiveH.ExportAll)
	prog.Post("/validate", middleware.RejectQuery(), progressiveH.ValidateAll)
	prog.Post("/operations/:previewId/confirm", middleware.RejectQuery(), progressiveH.ConfirmRound)
	prog.Get("/operations/:previewId/status", middleware.RejectQuery(), progressiveH.RoundStatus)
	prog.Get("/corrections/:correctionId", middleware.RejectQuery(), progressiveH.DownloadCorrection)

	mon := authed.Group("/monitoring", middleware.RequireAdminRole())
	mon.Head("/summary", monitoringH.RejectHead)
	mon.Get("/summary", monitoringH.Summary)
	mon.Head("/articles", monitoringH.RejectHead)
	mon.Get("/articles", monitoringH.List)
	mon.Head("/articles/:id", monitoringH.RejectHead)
	mon.Get("/articles/:id", monitoringH.Detail)

	si := authed.Group("/source-import", middleware.RequireAdminRole(), middleware.RejectQuery(), middleware.FileRateLimits(cfg, store))
	si.Post("/preview", sourceImportH.Preview)
	si.Post("/confirm", sourceImportH.Confirm)
	si.Get("/operations/:previewId/status", sourceImportH.Status)

	app.Use(func(c fiber.Ctx) error {
		return handler.SendError(c, model.Fault("NOT_FOUND"))
	})

	addr := fmt.Sprintf(":%d", cfg.Port)
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		if err := app.Listen(addr); err != nil {
			log.Printf("server stopped: %v", err)
		}
	}()

	<-sigCh
	log.Println("shutting down gracefully...")
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := app.ShutdownWithContext(shutdownCtx); err != nil {
		log.Printf("fiber shutdown error: %v", err)
	}
	cancel()
	syncer.Wait()
	log.Println("shutdown complete")
}
