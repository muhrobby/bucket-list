package apidocs

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gofiber/fiber/v3"
)

func TestOpenAPIAndSwaggerUI(t *testing.T) {
	app := fiber.New()
	Register(app)

	reqYAML := httptest.NewRequest(http.MethodGet, "/openapi.yaml", nil)
	resp, err := app.Test(reqYAML)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 /openapi.yaml, got %v err=%v", resp, err)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("expected no-store on /openapi.yaml, got %q", resp.Header.Get("Cache-Control"))
	}
	yamlBytes, _ := io.ReadAll(resp.Body)
	yamlStr := string(yamlBytes)
	for _, must := range []string{
		"openapi: 3.1.0",
		"version: 1.0.0",
		"/api/v1/auth/login:",
		"/api/v1/auth/me:",
		"/api/v1/auth/logout:",
		"/api/v1/articles:",
		"/api/v1/articles/{id}:",
		"/api/v1/feedback-options:",
		"/api/v1/articles/{id}/feedback:",
		"/api/v1/feedback-exports/progressive:",
		"/api/v1/feedback-exports/progressive/validate:",
		"/api/v1/feedback-exports/progressive/operations/{previewId}/confirm:",
		"/api/v1/feedback-exports/progressive/operations/{previewId}/status:",
		"/api/v1/feedback-exports/progressive/corrections/{correctionId}:",
		"/api/v1/monitoring/summary:",
		"/api/v1/monitoring/articles:",
		"/api/v1/monitoring/articles/{id}:",
		"/api/v1/source-import/preview:",
		"/api/v1/source-import/confirm:",
		"/api/v1/source-import/operations/{previewId}/status:",
	} {
		if !strings.Contains(yamlStr, must) {
			t.Fatalf("openapi.yaml missing %q", must)
		}
	}
	if strings.Contains(yamlStr, "/api/v1/feedback-exports/{exportId}") {
		t.Fatalf("openapi.yaml must not contain removed legacy v1 route")
	}

	reqDocs := httptest.NewRequest(http.MethodGet, "/docs", nil)
	resp, err = app.Test(reqDocs)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("expected 200 /docs, got %v err=%v", resp, err)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("expected no-store on /docs, got %q", resp.Header.Get("Cache-Control"))
	}
	htmlBytes, _ := io.ReadAll(resp.Body)
	htmlStr := string(htmlBytes)
	for _, must := range []string{
		"swagger-ui-dist@5.36.0",
		`integrity="sha384-`,
		`crossorigin="anonymous"`,
		"persistAuthorization: false",
	} {
		if !strings.Contains(htmlStr, must) {
			t.Fatalf("/docs html missing %q", must)
		}
	}
}
