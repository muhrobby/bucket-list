# Golang Backend Rewrite & Standardization Implementation Plan (`bucket-list`)

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rewrite backend `bucket-list` dari Node.js/Express menjadi single monolithic Go 1.27.5 + Fiber v3.8 + Redis 8.6 binary yang seragam dengan `retur-app`, `packing-app`, dan `komplain-web` (API `/api/v1`, hybrid auth, atomic Sheets writer, Offline Feedback Excel Progressive v2 teroptimasi, Monitoring Batch, Admin Source Import CSV-only, OpenAPI opt-in, Docker Compose prod/stg, CI, docs, dan skills lokal/global/CLI).

**Architecture:** Satu binary Go (`backend/cmd/api/main.go`) menggunakan struktur paket `backend/internal/{apidocs,auth,config,domain,excel,google,handler,middleware,model,storage,sync}`. Master Auth (`user`, `role`, `store`) di-sync periodik oleh background syncer dengan distributed lease lock dan hashing `$hmac-sha256$`/`bcrypt` di Redis; Bucket Data/Input (`30s`) dan TP/Reason (`5m`) memakai on-demand TTL cache + `singleflight` + fresh read dalam Redis lock saat mutasi + invalidasi pasca-commit. Offline Feedback Excel hanya mendukung Progressive v2 (`excelize/v2` + `archive/zip` + bounded semaphore + streaming `Rows` + single `batchGet` + `TxPipeline`), dan Admin Source Import hanya menerima CSV UTF-8 (`encoding/csv`).

**Tech Stack:** Go `1.27.5`, Go Fiber `v3.8.0` (`github.com/gofiber/fiber/v3`), `github.com/redis/go-redis/v9` (`v9.24.1`), `github.com/golang-jwt/jwt/v5` (`v5.4.0`), `google.golang.org/api` (`v0.319.0`), `github.com/xuri/excelize/v2`, `golang.org/x/crypto`, `golang.org/x/oauth2`, `golang.org/x/sync`, `github.com/google/uuid`, `github.com/joho/godotenv`, `github.com/alicebob/miniredis/v2`, Redis `8.6-alpine`, Vite 8 + React 19 + Tailwind CSS v4 + `shadcn/ui` + `@tanstack/react-table@9.3.1`.

**Spec:** [docs/superpowers/specs/2026-12-29-golang-backend-rewrite-design.md](../specs/2026-12-29-golang-backend-rewrite-design.md), [AGENTS.md](../../../AGENTS.md).

**Release Metadata:**
- Base branch / SHA: `stg` @ `00791530cdf2d8e85430b4d40e0389cb8f753552`
- Target working branch: `feat/golang-backend-rewrite-v1.0.0` (buat dari `stg`, **DILARANG `git worktree`**)
- Current version (`frontend/package.json` & `frontend/package-lock.json`): `0.0.1`
- Version bump: `major` (full Go backend rewrite + hapus jalur Excel v1 legacy + CSV-only source import + env standardization)
- Target version & tag (hanya pada tahap rilis akhir setelah seluruh validasi lulus & persetujuan eksplisit user): `1.0.0` (`v1.0.0`) — **JANGAN** bump per task/commit dan **JANGAN** push/deploy tanpa instruksi eksplisit user.

## Global Constraints

- **Strict Git Rule:** DILARANG keras menggunakan `git worktree` dalam kondisi apa pun.
- **Strict Staging Rule:** Setiap task diakhiri `git commit` dengan me-stage HANYA file milik task tersebut (dilarang `git add -A` atau `git add .`). Jangan menghapus `backend/.env` lokal jika ada (gitignored).
- **Mandatory Context7 & MCP Check:** Sebelum menulis kode versi-sensitif untuk `github.com/gofiber/fiber/v3`, `github.com/redis/go-redis/v9`, `github.com/golang-jwt/jwt/v5`, `google.golang.org/api`, atau `github.com/xuri/excelize/v2`, cek dokumentasi via Context7 MCP bila perlu. Note Fiber v3: handler signature adalah `func(c fiber.Ctx) error` (bukan `*fiber.Ctx`), memakai `c.Context()`, `c.Bind().Body(&req)`, `c.Params(...)`, `c.Query(...)`.
- **Zero Fiber Context in Goroutines:** Jangan pernah meneruskan `fiber.Ctx` ke goroutine; ekstrak `c.Context()` dan nilai string sebelum async.
- **AppSheet Schema Invariant:** Nama 5 sheet (`Bucket List Data`, `Bucket List Input`, `TP`, `Reason`, `Bucket List Audit`), kapitalisasi, spasi, dan urutan kolom TIDAK BOLEH diubah. `Status Download`: kosong = wajib feedback, `NO` = selesai. `Input.Status Pengerjaan` = `Not Done`.
- **Exact JSON Parity:** `sourceVersion` wajib memakai `json.NewEncoder` dengan `SetEscapeHTML(false)` (trim trailing `\n`) agar identik byte-per-byte dengan `JSON.stringify` Node.js. Semua respons error wajib `{"error":{"code":"<CODE>","message":"<MESSAGE>"}}` dengan `Cache-Control: no-store`.
- **No Secret Leakage:** Jangan pernah log/simpan `JWT_SECRET`, `AUTH_HMAC_KEY`, `GOOGLE_PRIVATE_KEY`, `REDIS_PASSWORD`, `REDIS_URL`, password user, atau Bearer token mentah. Field password wajib `json:"-"`.
- **Frontend Rules:** Gunakan `shadcn` MCP + `shadcn` skill + `docs/llms.txt` pada setiap perubahan UI frontend; pertahankan `shadcn/ui`, tombol rounded, TanStack Table `9.3.1`, dan `frontend/public/_headers`.

## File Structure Map

| Path | Responsibility |
| :--- | :--- |
| `.agents/skills/*`, `skills-lock.json` | 5 project skills (`copywriting`, `golang-backend-development`, `shadcn`, `tailwind-v4-shadcn`, `vercel-react-best-practices`) |
| `docs/memory.md`, `docs/prd.md`, `docs/system-design.md`, `docs/security-design.md` | Project memory (lowercase) & aligned product/system/security docs |
| `backend/go.mod`, `backend/go.sum` | Go `1.27.5` module & pinned dependencies |
| `backend/cmd/api/main.go` | Fiber v3 entrypoint, routes, middleware chain, syncer start, graceful shutdown |
| `backend/internal/config/config.go` | Strict env loader/validator, `RedisKey(...)`, `PasswordCacheSecret()`, `IsAllowedOrigin()` |
| `backend/internal/model/models.go` | Domain models, DTOs, `PublicError` catalog (all error codes + HTTP status + ID messages) |
| `backend/internal/auth/{password.go,jwt.go}` | Hybrid `bcrypt` + `$hmac-sha256$`, `DummyVerifyPassword`, `PasswordVersion`, JWT HS256 (`jti`+`pv`) |
| `backend/internal/google/sheets.go` | Dual Google Sheets v4 clients (auth readonly + bucket rw), `SafeCellValue`, `batchGet`/`batchUpdate` (`retry: false`) |
| `backend/internal/storage/redis.go` | `go-redis/v9` client, master auth, TTL cache, atomic Lua locks, fail-closed rate limit, `TxPipeline` progressive & source-import stores |
| `backend/internal/sync/syncer.go` | Background periodic Master Auth syncer (bootstrap retry `10s`, lease lock `90s`, empty-snapshot guard) |
| `backend/internal/domain/bucket_source.go` | 20-col Data/Input parser, `ValidBatch`, `ValidTimestamp`, `SumDecimals` (`math/big`), `SourceVersion` |
| `backend/internal/domain/{articles.go,monitoring.go}` | Grouping store–SKU–batch, `singleflight` bucket cache, Store Articles (`storeSummary`), Monitoring Batch |
| `backend/internal/domain/{feedback_options.go,feedback.go}` | TP/Reason parser + `singleflight` cache, conditional feedback validation, `FormatFeedbackCreatedAt`, `BuildInputCells`, online submit |
| `backend/internal/domain/writer.go` | Gated atomic Sheets writer (`PREPARED` -> single `batchUpdate` -> `COMMITTED` + read-back verification + `InspectMany`) |
| `backend/internal/excel/{semaphore.go,zip_preflight.go,workbook_v2.go}` | Bounded semaphore, `archive/zip` security preflight, Progressive v2 XLSX generator/streaming parser (`excelize/v2`), `zip.Store` bundler |
| `backend/internal/excel/source_csv.go` | Streaming CSV UTF-8 parser (`encoding/csv`) for 12 source headers |
| `backend/internal/domain/{progressive_contract.go,progressive.go}` | Progressive v2 export/validate/confirm/status/correction orchestration |
| `backend/internal/domain/source_import.go` | Admin CSV Source Import classify/preview/confirm/4-phase status + `A:A` anchored append |
| `backend/internal/middleware/middleware.go` | `RequestID`, `NoStore`, `CORS`, `APIIPRateLimit`, `RequireAuth` (JWT + `jti` + live revalidation), `RequireAdminRole`, `RejectQuery`, `FileRateLimits` |
| `backend/internal/handler/*.go` | HTTP handlers for `/`, `/healthz`, `/readyz`, `/api/v1/{auth,articles,feedback-options,feedback-exports/progressive,monitoring,source-import}` |
| `backend/internal/apidocs/{openapi.yaml,apidocs.go}` | Opt-in OpenAPI 3.1.0 & Swagger UI (pinned `5.36.0` + SRI SHA-384) |
| `backend/Dockerfile`, `backend/.dockerignore` | Multi-stage `golang:1.27-alpine` -> `alpine:3.21` non-root `appuser` (`10001`) |
| `frontend/src/{auth,feedback,source-import}/*` | Clean removal of Excel v1 legacy fallback & CSV-only source import |
| `docker-compose.yml`, `docker-compose.stg.yml`, `.env.example`, `backend/.env.example`, `frontend/.env.example`, `.github/workflows/ci.yml` | Prod (`18084`) & Stg (`18085`) Compose, unified env examples, Go+Node CI |

---

### Task 1: Dedicated Git Branch, Skills Installation (Local/Global/CLI) & Project Memory (`in_progress`)

**Files:**
- Create: `skills-lock.json`, `.agents/skills/{copywriting,golang-backend-development,shadcn,tailwind-v4-shadcn,vercel-react-best-practices}/**`
- Global/CLI (outside repo): `~/.agents/skills/tailwind-v4-shadcn`, `~/.gemini/antigravity-cli/skills/tailwind-v4-shadcn` (symlink)
- Rename & Modify: `docs/MEMORY.md` -> `docs/memory.md`

**Interfaces:**
- Consumes: Clean working tree on `stg` @ `0079153` and verified reference skills in `/run/media/mrobby/Data External/Project/Kantor/packing-app/.agents/skills` & `skills-lock.json`
- Produces: Dedicated branch `feat/golang-backend-rewrite-v1.0.0`, all 5 skills installed locally + globally + CLI, and `docs/memory.md` initialized `in_progress`

- [ ] **Step 1: Verify baseline environment and git status**

Run:
```bash
git status -sb && git rev-parse --short HEAD && go version && node -v && npm -v
```
Expected: On `stg` @ `0079153`, clean working tree, `go1.27.*`, Node `v22+`/`v24+`/`v26+`.

- [ ] **Step 2: Create dedicated branch (NEVER use `git worktree`)**

Run:
```bash
git checkout -b feat/golang-backend-rewrite-v1.0.0
```
Expected: `Switched to a new branch 'feat/golang-backend-rewrite-v1.0.0'`.

- [ ] **Step 3: Install all 5 project-local skills + `skills-lock.json` and sync `tailwind-v4-shadcn` to global & Antigravity CLI**

Run:
```bash
PACKING_DIR="/run/media/mrobby/Data External/Project/Kantor/packing-app"
mkdir -p .agents/skills
cp -R "$PACKING_DIR/.agents/skills/copywriting" .agents/skills/
cp -R "$PACKING_DIR/.agents/skills/golang-backend-development" .agents/skills/
cp -R "$PACKING_DIR/.agents/skills/shadcn" .agents/skills/
cp -R "$PACKING_DIR/.agents/skills/tailwind-v4-shadcn" .agents/skills/
cp -R "$PACKING_DIR/.agents/skills/vercel-react-best-practices" .agents/skills/
cp "$PACKING_DIR/skills-lock.json" ./skills-lock.json

# Complete global & Antigravity CLI skill set (4 others already exist)
mkdir -p "$HOME/.agents/skills" "$HOME/.gemini/antigravity-cli/skills"
if [ ! -e "$HOME/.agents/skills/tailwind-v4-shadcn" ]; then
  cp -R "$PACKING_DIR/.agents/skills/tailwind-v4-shadcn" "$HOME/.agents/skills/tailwind-v4-shadcn"
fi
if [ ! -L "$HOME/.gemini/antigravity-cli/skills/tailwind-v4-shadcn" ] && [ ! -e "$HOME/.gemini/antigravity-cli/skills/tailwind-v4-shadcn" ]; then
  ln -s "../../../.agents/skills/tailwind-v4-shadcn" "$HOME/.gemini/antigravity-cli/skills/tailwind-v4-shadcn"
fi
```

- [ ] **Step 4: Verify all 5 skills exist in project-local, global, and Antigravity CLI**

Run:
```bash
for s in copywriting golang-backend-development shadcn tailwind-v4-shadcn vercel-react-best-practices; do
  test -f ".agents/skills/$s/SKILL.md" && echo "LOCAL OK: $s" || exit 1
  test -f "$HOME/.agents/skills/$s/SKILL.md" && echo "GLOBAL OK: $s" || exit 1
  test -f "$HOME/.gemini/antigravity-cli/skills/$s/SKILL.md" && echo "CLI OK: $s" || exit 1
done
```
Expected: 15 lines printing `OK` and exit code `0`.

- [ ] **Step 5: Rename `docs/MEMORY.md` to `docs/memory.md` and prepend `in_progress` plan entry**

Run:
```bash
git mv docs/MEMORY.md docs/memory.md
```
Then prepend immediately under `# Project Memory` at the top of `docs/memory.md`:
```markdown
## Rewrite Backend Go Fiber v3 & Penyelarasan Standar (2026-12-29)

- Status: `in_progress` di branch `feat/golang-backend-rewrite-v1.0.0` (base `stg` @ `0079153`, tanpa `git worktree`).
- Target versioning: `0.0.1` -> `1.0.0` (`major`, tag target `v1.0.0`; bump hanya pada tahap rilis akhir setelah seluruh validasi lulus & persetujuan user).
- Spec: [2026-12-29-golang-backend-rewrite-design.md](superpowers/specs/2026-12-29-golang-backend-rewrite-design.md); Plan: [2026-12-29-golang-backend-rewrite.md](superpowers/plans/2026-12-29-golang-backend-rewrite.md).
- Keputusan kunci: Single binary Go 1.27.5 + Fiber v3.8 + Redis 8.6 (`bucket-list:`), REST `/api/v1` + `/healthz`/`/readyz` + opt-in `/docs`, hybrid password (`bcrypt` + `$hmac-sha256$` di Redis) + JWT HS256 (`jti`/`pv`) live revalidation, hybrid cache (Master Auth periodic sync + Bucket/Options TTL `singleflight`), Gated Atomic Sheets Writer + Audit Journal, Offline Feedback Excel **Progressive v2 saja** (`excelize/v2` + 5 optimasi Go), Admin Source Import **CSV-only** (`encoding/csv`), minimal frontend cleanup.
- Progres:
  - Task 1 (`completed`): branch `feat/golang-backend-rewrite-v1.0.0` dibuat; 5 skills (`copywriting`, `golang-backend-development`, `shadcn`, `tailwind-v4-shadcn`, `vercel-react-best-practices`) terpasang lokal + global + CLI; `docs/MEMORY.md` -> `docs/memory.md`.
```

- [ ] **Step 6: Commit Task 1 selectively**

Run:
```bash
git add skills-lock.json .agents/skills docs/memory.md
git commit -m "chore: install project skills and initialize Go rewrite branch memory"
```
Expected: Clean commit on `feat/golang-backend-rewrite-v1.0.0`.

---

### Task 2: Align `docs/prd.md`, Create `docs/system-design.md` & `docs/security-design.md`

**Files:**
- Modify: `docs/prd.md`
- Create: `docs/system-design.md`
- Create: `docs/security-design.md`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `docs/superpowers/specs/2026-12-29-golang-backend-rewrite-design.md`, reference doc structures in `retur-app`, `packing-app`, and `komplain-web`
- Produces: Synchronized `docs/prd.md` (v2.0), `docs/system-design.md`, and `docs/security-design.md`

- [ ] **Step 1: Update `docs/prd.md` to v2.0 (Go Fiber v3, Progressive v2 only, Source Import CSV-only)**

Update header metadata (`Versi: 2.0`, `Tanggal: 2026-12-29`) and synchronize Sections 1–3 & 15 in `docs/prd.md`:
- State single Go Fiber v3 binary + Redis 8.6 + Google Sheets v4 architecture (preserving exact AppSheet sheet names/headers/columns in Section 4).
- Update auth section: Hybrid password verification (`bcrypt` + `$hmac-sha256$` hashed cache in Redis; no plaintext stored in Redis) + JWT HS256 (`jti` revocation on logout + `pv` live revalidation against `master:auth`) while keeping `{nik, password}` → `{token, user, expiresAt}`, duplicate-NIK exact-1 match, and per-user `role_id`/`store` validation.
- Document Offline Feedback Excel **Progressive v2 only** (v1 legacy removed) and Admin Source Import **CSV UTF-8 only** (Role `1`/`2`, 12 source headers, anchored `A:A` append, 4-phase status).
- Document Monitoring Batch Read-Only (Role `1`/`2`), `/healthz`, `/readyz`, opt-in `/docs` & `/openapi.yaml`, and SemVer `v1.0.0` baseline.

- [ ] **Step 2: Create `docs/system-design.md` following `komplain-web` & `packing-app` structure**

Write `docs/system-design.md` covering all 8 standard sections:
1. Philosophy: Pragmatic Monolith (Ship First, Optimize Later)
2. Technology Stack (Go `1.27.5`, Fiber `v3.8`, `go-redis/v9`, `excelize/v2`, `archive/zip`, `encoding/csv`, Redis `8.6-alpine`, Vite 8 + React 19 + Tailwind v4 + `shadcn/ui` + TanStack Table `9.3.1`)
3. Arsitektur Data Flow (Auth sync, Store/Monitoring read path with `singleflight`, Online Feedback & Progressive v2 atomic writer, CSV Source Import)
4. Struktur Paket Backend (`backend/cmd/api` & `backend/internal/*`)
5. Konfigurasi Google Sheets Terpisah & Service Account via ENV (2 spreadsheets: Auth 3 tabs + Bucket 5 tabs, zero JSON file)
6. Strategi Redis: URL, Auth (`requirepass`), Prefix (`bucket-list:`), Hybrid Sync/TTL (`REDIS_SYNC_INTERVAL < REDIS_TTL_MASTER`, `REDIS_TTL_BUCKET=30s`, `REDIS_TTL_OPTIONS=5m`), Atomic Lua Locks, & `TxPipeline`
7. Standar `.env.example` (Root, `backend/.env.example`, `frontend/.env.example`)
8. Kontrak API Ringkas (`/api/v1`, `/healthz`, `/readyz`, opt-in `/docs`) & Deployment Topology (`docker-compose.yml` port `18084` & `docker-compose.stg.yml` port `18085`, Cloudflare Pages + Google Sites embed)

- [ ] **Step 3: Create `docs/security-design.md` following `komplain-web` & `packing-app` structure**

Write `docs/security-design.md` covering all 6 standard sections:
1. Hybrid Password Verification (`bcrypt` + `$hmac-sha256$` domain-separated per-user salted cache in Redis, `DummyVerifyPassword`, fail-closed on raw plaintext in Redis, duplicate-NIK exact-1 rule)
2. Brute-Force & Rate Limiting (3-tier login fail-closed IP / NIK+IP / NIK, API IP, submit account/group, file account `10/60s` & store `20/60s`, bounded semaphore `429 FILE_PROCESSING_BUSY`)
3. JWT HS256 (`jti` + `pv`), Revokasi Logout, Live Revalidation & RBAC (Store lock to JWT `storeCode`, Role `1`/`2` pre-body-parser gate on Monitoring & Source Import)
4. Keamanan Mutasi Google Sheets (Gated Atomic Writer, `PREPARED`/`COMMITTED` audit journal, `retry: false`, read-back verification, fail-closed `503 WRITE_UNCONFIRMED`, `SafeCellValue` anti formula injection, `A:A` anchored append)
5. Keamanan File Upload (ZIP security preflight anti zip-bomb/XXE/macro/externalLinks/traversal, strict `excelize.CellType`, CSV UTF-8 literal guard & leading-zero protection, redaction `Total Unrealized Sales` on preview)
6. Google Service Account, Redis Isolation (`requirepass`, `REDIS_KEY_PREFIX` escaping), CORS exact-origin, `Cache-Control: no-store`, Google Sites embed CSP (`_headers`), & Peta Kepatuhan OWASP Top 10

- [ ] **Step 4: Verify docs hygiene and update `docs/memory.md`**

Run:
```bash
git diff --check docs/prd.md docs/system-design.md docs/security-design.md && ! grep -rnE "TBD|TODO|FIXME" docs/prd.md docs/system-design.md docs/security-design.md && echo "DOCS_CLEAN"
```
Expected: `DOCS_CLEAN` and exit code `0`. Update `docs/memory.md` with Task 2 `completed`.

- [ ] **Step 5: Commit Task 2 selectively**

Run:
```bash
git add docs/prd.md docs/system-design.md docs/security-design.md docs/superpowers/plans/2026-12-29-golang-backend-rewrite.md docs/memory.md
git commit -m "docs: align PRD v2.0, add system-design, security-design, and Go rewrite plan"
```
Expected: Clean commit containing only the 5 documentation files.

---

### Task 3: Replace Legacy Node Backend with Go Module, `internal/config` & `internal/model`

**Files:**
- Delete: `backend/src/**`, `backend/test/**`, `backend/package.json`, `backend/package-lock.json`, `backend/Dockerfile`, `backend/Dockerfile.dockerignore`, `backend/docker-compose.yml`, `backend/docker-compose.stg.yml` (keep any local gitignored `backend/.env`)
- Create: `backend/go.mod`, `backend/go.sum`
- Create: `backend/internal/config/config.go`, `backend/internal/config/config_test.go`
- Create: `backend/internal/model/models.go`, `backend/internal/model/models_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: Environment variables defined in `docs/system-design.md` §7
- Produces:
  - `config.Load() (*Config, error)`
  - `(*Config).RedisKey(parts ...string) string`
  - `(*Config).PasswordCacheSecret() string`
  - `(*Config).IsAllowedOrigin(origin string) bool`
  - `(*Config).TrustedProxyList() []string`
  - `model.PublicError`, `model.Fault(code string) *PublicError`, `model.IsPublicFault(err error) (*PublicError, bool)`
  - Core structs: `User`, `StoredAuthUser`, `MasterAuthData`, `Store`, `Claims`, `Principal`, `BucketDataRow`, `BucketInputRow`, `BucketSnapshot`, `ArticleSummary`, `StoreSummary`, `ArticleLine`, `FeedbackOption`, `FeedbackOptionsSnapshot`, `FeedbackView`, `ProgressiveRoundCounts`, `SourceRow`, `SourcePreview`, `SourceReceipt`, `SourceStatus`

- [ ] **Step 1: Remove legacy Node.js backend files (preserve `backend/.env`) and initialize Go module**

Run:
```bash
git rm -rf backend/src backend/test backend/package.json backend/package-lock.json backend/Dockerfile backend/Dockerfile.dockerignore backend/docker-compose.yml backend/docker-compose.stg.yml
rm -rf backend/node_modules
cd backend && go mod init bucket-list/backend && go get github.com/golang-jwt/jwt/v5@v5.4.0 github.com/joho/godotenv@v1.5.1
```
Expected: `backend/go.mod` created with `module bucket-list/backend` and `go 1.27.*`.

- [ ] **Step 2: Write failing tests for `internal/config` and `internal/model`**

Create `backend/internal/config/config_test.go`:
```go
package config

import (
	"testing"
	"time"
)

func setValidEnv(t *testing.T) {
	t.Helper()
	envs := map[string]string{
		"APP_ENV":                      "production",
		"PORT":                         "8080",
		"JWT_SECRET":                   "0123456789abcdef0123456789abcdef",
		"JWT_TTL":                      "8h",
		"ALLOWED_ORIGIN":               "https://bucket.example.com,https://sites.google.com",
		"TRUSTED_PROXIES":              "127.0.0.1,10.0.0.0/8",
		"BUSINESS_TIMEZONE":            "Asia/Jakarta",
		"REDIS_URL":                    "redis://:secret@bucket-redis:6379/0",
		"REDIS_KEY_PREFIX":             "bucket-list:",
		"REDIS_TTL_MASTER":             "15m",
		"REDIS_SYNC_INTERVAL":          "5m",
		"REDIS_TTL_BUCKET":             "30s",
		"REDIS_TTL_OPTIONS":            "5m",
		"REDIS_TTL_LOGIN_FAIL":         "15m",
		"GOOGLE_SERVICE_ACCOUNT_EMAIL": "svc@example.iam.gserviceaccount.com",
		"GOOGLE_PRIVATE_KEY":           "-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n",
		"SHEETS_TIMEOUT":               "15s",
		"AUTH_SPREADSHEET_ID":          "auth-sheet-id",
		"SHEET_NAME_AUTH":              "user",
		"SHEET_NAME_ROLE":              "role",
		"SHEET_NAME_STORE":             "store",
		"BUCKET_SPREADSHEET_ID":        "bucket-sheet-id",
		"SHEET_NAME_BUCKET_DATA":       "Bucket List Data",
		"SHEET_NAME_BUCKET_INPUT":      "Bucket List Input",
		"SHEET_NAME_BUCKET_TP":         "TP",
		"SHEET_NAME_BUCKET_REASON":     "Reason",
		"SHEET_NAME_BUCKET_AUDIT":      "Bucket List Audit",
		"FILE_JOB_MAX_CONCURRENCY":     "3",
	}
	for k, v := range envs {
		t.Setenv(k, v)
	}
}

func TestLoadValidAndHelpers(t *testing.T) {
	setValidEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("expected valid config, got %v", err)
	}
	if cfg.RedisKey("user", "a:b%c") != "bucket-list:user:a%3Ab%25c" {
		t.Fatalf("unexpected redis key escaping: %s", cfg.RedisKey("user", "a:b%c"))
	}
	if !cfg.IsAllowedOrigin("https://bucket.example.com") || cfg.IsAllowedOrigin("https://evil.com") {
		t.Fatalf("origin allowlist mismatch")
	}
	if cfg.RedisTTL.Master != 15*time.Minute || cfg.RedisTTL.Bucket != 30*time.Second {
		t.Fatalf("unexpected TTLs: %+v", cfg.RedisTTL)
	}
	if cfg.FileJobMaxConcurrency != 3 {
		t.Fatalf("unexpected concurrency: %d", cfg.FileJobMaxConcurrency)
	}
	if cfg.PasswordCacheSecret() == "" {
		t.Fatalf("expected non-empty fallback PasswordCacheSecret")
	}
}

func TestLoadValidationErrors(t *testing.T) {
	cases := []struct {
		name string
		key  string
		val  string
	}{
		{"short_jwt_secret", "JWT_SECRET", "short"},
		{"sync_not_shorter_than_ttl", "REDIS_SYNC_INTERVAL", "15m"},
		{"duplicate_auth_sheets", "SHEET_NAME_ROLE", "user"},
		{"duplicate_bucket_sheets", "SHEET_NAME_BUCKET_INPUT", "Bucket List Data"},
		{"invalid_timezone", "BUSINESS_TIMEZONE", "Mars/Olympus"},
		{"http_origin_in_prod", "ALLOWED_ORIGIN", "http://bucket.example.com"},
		{"invalid_concurrency", "FILE_JOB_MAX_CONCURRENCY", "0"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			setValidEnv(t)
			t.Setenv(tc.key, tc.val)
			if _, err := Load(); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
		})
	}
}
```

Create `backend/internal/model/models_test.go`:
```go
package model

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestUserPasswordNeverSerialized(t *testing.T) {
	u := User{
		ID:        "u1",
		NIK:       "12345",
		Name:      "Budi",
		Password:  "super-secret-value",
		RoleID:    "3",
		StoreCode: "S001",
		StoreName: "Store 001",
	}
	b, err := json.Marshal(u)
	if err != nil {
		t.Fatalf("marshal error: %v", err)
	}
	if strings.Contains(string(b), "super-secret-value") || strings.Contains(string(b), "password") {
		t.Fatalf("password leaked in JSON: %s", string(b))
	}
}

func TestFaultCatalog(t *testing.T) {
	err := Fault("WRITE_UNCONFIRMED")
	pf, ok := IsPublicFault(err)
	if !ok || pf.Status != 503 || pf.Code != "WRITE_UNCONFIRMED" {
		t.Fatalf("unexpected fault: %+v", pf)
	}
	unknown := Fault("NON_EXISTENT_CODE")
	if unknown.Code != "INTERNAL_ERROR" || unknown.Status != 500 {
		t.Fatalf("unknown code should map to INTERNAL_ERROR 500, got %+v", unknown)
	}
}
```

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/config ./internal/model
```
Expected: FAIL (package/types not defined).

- [ ] **Step 4: Implement `backend/internal/config/config.go` and `backend/internal/model/models.go`**

Implement `backend/internal/config/config.go` with:
- `godotenv.Load()` optional for local dev (never fail if `.env` absent).
- Strict env validation:
  - `APP_ENV` (`development`/`staging`/`production`, default `development`)
  - `PORT` (default `8080`, integer `1..65535`)
  - `JWT_SECRET` (required, `>= 32` chars), `AUTH_HMAC_KEY` (optional; if set must be `>= 32` chars; `PasswordCacheSecret()` returns `AUTH_HMAC_KEY` if non-empty else `JWT_SECRET`)
  - `JWT_TTL` (default `8h`, `> 0`)
  - `ALLOWED_ORIGIN` (required, comma-separated exact origins `url.Scheme + "://" + url.Host`; in `production` must be `https:`)
  - `TRUSTED_PROXIES` (optional comma-separated IPs/CIDRs validated via `netip.ParseAddr` / `netip.ParsePrefix`)
  - `ENABLE_SWAGGER` (bool, default `false`)
  - `BUSINESS_TIMEZONE` (default `Asia/Jakarta`, validated via `time.LoadLocation`)
  - `FILE_JOB_MAX_CONCURRENCY` (default `3`, integer `1..16`)
  - `JSON_BODY_LIMIT_BYTES` (default `65536`), `LOGIN_NIK_MAX_LENGTH` (default `64`), `LOGIN_PASSWORD_MAX_LENGTH` (default `128`)
  - `REDIS_URL` (required, validated via `url.Parse`, scheme `redis` or `rediss`), `REDIS_KEY_PREFIX` (default `bucket-list:`, must end with `:`), `REDIS_TTL_MASTER` (default `15m`), `REDIS_SYNC_INTERVAL` (default `5m`, must be `< REDIS_TTL_MASTER`), `REDIS_TTL_BUCKET` (default `30s`), `REDIS_TTL_OPTIONS` (default `5m`), `REDIS_TTL_LOGIN_FAIL` (default `15m`)
  - `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` (`strings.ReplaceAll(raw, `\n`, "\n")`), `SHEETS_TIMEOUT` (default `15s`)
  - `AUTH_SPREADSHEET_ID`, `SHEET_NAME_AUTH` (`user`), `SHEET_NAME_ROLE` (`role`), `SHEET_NAME_STORE` (`store`) — all 3 unique
  - `BUCKET_SPREADSHEET_ID`, `SHEET_NAME_BUCKET_DATA` (`Bucket List Data`), `SHEET_NAME_BUCKET_INPUT` (`Bucket List Input`), `SHEET_NAME_BUCKET_TP` (`TP`), `SHEET_NAME_BUCKET_REASON` (`Reason`), `SHEET_NAME_BUCKET_AUDIT` (`Bucket List Audit`) — all 5 unique
  - `RedisKey(parts ...string) string`: escape `%` -> `%25` then `:` -> `%3A` on each segment, join with `:` after `cfg.RedisKeyPrefix`.
  - Default rate limits struct (`APIIP: 300/60s`, `LoginIP: 30/15m`, `LoginIdentityIP: 10/15m`, `LoginIdentity: 15/15m`, `ReadAccount: 120/60s`, `SubmitAccount: 30/60s`, `SubmitGroup: 10/60s`, `FileAccount: 10/60s`, `FileStore: 20/60s`), overridable via optional env vars.

Implement `backend/internal/model/models.go` with:
- `PublicError` struct (`Code string`, `Status int`, `Message string`) implementing `error`, plus exact catalog matching `errors.js` (excluding removed v1-only `LEGACY_TEMPLATE`):
  - `INVALID_REQUEST` (400), `INVALID_WORKBOOK` (400), `READ_ONLY_WORKBOOK` (400), `BATCH_LIMIT_EXCEEDED` (400), `EXPORT_LIMIT_EXCEEDED` (400), `INVALID_CREDENTIALS` (401), `SESSION_INVALID` (401), `ACCESS_DENIED` (403), `NOT_FOUND` (404), `SOURCE_CHANGED` (409), `FEEDBACK_EXISTS` (409), `REVIEW_REQUIRED` (409), `WRITE_BUSY` (409), `NO_PENDING_ARTICLES` (409), `NO_STORE_ARTICLES` (409), `PREVIEW_EXPIRED` (409), `PREVIEW_CHANGED` (409), `IMPORT_PREVIEW_STALE` (409), `EXPORT_EXPIRED` (410), `PAYLOAD_TOO_LARGE` (413), `EXPORT_PACKAGE_TOO_LARGE` (413), `RATE_LIMITED` (429), `FILE_PROCESSING_BUSY` (429), `SERVICE_UNAVAILABLE` (503), `WRITE_UNCONFIRMED` (503), `INTERNAL_ERROR` (500).
- All domain structs with exact camelCase JSON tags expected by `frontend/src/*`:
  - `User` (`id`, `nik`, `name`, `roleId`, `storeCode`, `storeName`, `Password string json:"-"`)
  - `StoredAuthUser` (`id`, `nik`, `name`, `passwordHash`, `roleId`, `storeId`) — serialized ONLY inside Redis, never HTTP
  - `MasterAuthData` (`Accounts []StoredAuthUser`, `RoleIDs map[string]struct{}`, `Stores map[string]Store`)
  - `Claims` (`NIK`, `Name`, `RoleID`, `StoreCode`, `StoreName`, `PwdVer` `pv`, plus `jwt.RegisteredClaims` with `ID`=`jti`, `Subject`=`user.id`)
  - `Principal` (`ID`, `NIK`, `Name`, `RoleID`, `StoreCode`, `StoreName`, `SessionID` `json:"-"`)
  - `ArticleSummary`, `StoreSummary`, `ArticleLine`, `FeedbackOption`, `FeedbackView`, `ProgressiveRoundCounts`, `ProgressivePreviewArticle`, `ProgressivePreview`, `ProgressiveNoWrite`, `ProgressiveCommitted`, `ProgressiveStatus`, `SourceRowIssue`, `SourceRow`, `SourceHistoryIssue`, `SourcePreview`, `SourceReceipt`, `SourceStatus`.

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./internal/config ./internal/model && go vet ./...
```
Expected: All tests PASS, `go vet` exits 0.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 3 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/config backend/internal/model docs/memory.md
git commit -m "feat(backend): initialize Go module, config loader, and domain models"
```

---

### Task 4: Hybrid Password & JWT HS256 (`internal/auth`)

**Files:**
- Create: `backend/internal/auth/password.go`, `backend/internal/auth/password_test.go`
- Create: `backend/internal/auth/jwt.go`, `backend/internal/auth/jwt_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `model.User`, `model.Claims`, `golang.org/x/crypto/bcrypt`, `github.com/golang-jwt/jwt/v5`, `github.com/google/uuid`
- Produces:
  - `auth.HashPasswordForCache(secret, nik, rawPassword string) string`
  - `auth.VerifyPasswordForUser(secret, nik, stored, provided string) bool`
  - `auth.DummyVerifyPassword(provided string)`
  - `auth.PasswordVersion(secret, nik, storedPassword string) string`
  - `auth.SignToken(secret string, u model.User, storedPassword string, ttl time.Duration) (token string, expiresAtMs int64, err error)`
  - `auth.ParseToken(secret, tokenStr string) (*model.Claims, error)`

- [ ] **Step 1: Add dependencies `golang.org/x/crypto` & `github.com/google/uuid`**

Run:
```bash
cd backend && go get golang.org/x/crypto@v0.62.0 github.com/google/uuid@v1.6.0
```

- [ ] **Step 2: Write failing tests in `password_test.go` and `jwt_test.go`**

Write unit tests covering:
- `HashPasswordForCache` keeps `$2a$`/`$2b$`/`$2y$` intact and hashes plaintext to `$hmac-sha256$<64-hex>` bound to `lower(trim(nik)) + "\x00" + password`.
- `VerifyPasswordForUser` succeeds for bcrypt & `$hmac-sha256$`, fails closed on unhashed plaintext in Redis, fails on wrong NIK (per-user salt) or wrong password.
- `PasswordVersion` returns 16-hex string and changes when password changes.
- `SignToken` / `ParseToken` round-trip returns exact `Subject` (`u.ID`), `NIK`, `RoleID`, `StoreCode`, `StoreName`, `ID` (UUID v4 `jti`), `PwdVer` (`pv`), `expiresAtMs > now`, rejects expired tokens, wrong secret, and `none`/RS256 algorithms.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/auth
```
Expected: FAIL.

- [ ] **Step 4: Implement `password.go` and `jwt.go`**

Follow the verified pattern from `komplain-web/backend/internal/auth/{password.go,jwt.go}` with domain separation constants:
- `"bucket-list:redis-auth-cache:v1"` for `deriveCacheMACKey`
- `"bucket-list:pwd-ver:v1\x00"` for `PasswordVersion`
- `SignToken` returns `(signed, exp.UnixMilli(), nil)` matching frontend `expiresAt: number` (epoch ms).

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS across `config`, `model`, `auth`.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 4 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/auth docs/memory.md
git commit -m "feat(backend): add hybrid password hashing and HS256 JWT auth"
```

---

### Task 5: Google Sheets v4 Client & Formula-Safe Helpers (`internal/google`)

**Files:**
- Create: `backend/internal/google/sheets.go`, `backend/internal/google/sheets_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `golang.org/x/oauth2/google`, `google.golang.org/api/sheets/v4`
- Produces:
  - `google.SafeCellValue(s string) string` (prefixes `'` when trimmed/raw starts with `=`, `+`, `-`, `@`, `\t`, `\r` — note: do NOT prefix valid negative/positive decimal numbers only if numeric; for text cells in `Bucket List Input`/`Bucket List Data` always neutralize formula starters while using `ValueInputOption("RAW")`!)
  - `google.QuoteSheetRange(sheetName, colRange string) string` (`'Sheet''Name'!A:T`)
  - `type SheetsClient interface` with:
    - `ReadMasterAuth(ctx context.Context) (userRows, roleRows, storeRows [][]string, err error)`
    - `ReadBucketSource(ctx context.Context) (dataRows, inputRows [][]string, err error)`
    - `ReadFeedbackOptions(ctx context.Context) (tpRows, reasonRows [][]string, err error)`
    - `ReadBucketAndOptions(ctx context.Context) (dataRows, inputRows, tpRows, reasonRows [][]string, err error)` (single 4-range `batchGet` — Optimization #3)
    - `ReadAuditJournal(ctx context.Context) ([][]string, error)` (`A:J`)
    - `GetSpreadsheetSheetIDs(ctx context.Context) (map[string]int64, error)`
    - `BatchUpdate(ctx context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error` (non-retrying HTTP client!)
    - `ReadSourceDataRows(ctx context.Context) ([][]string, error)` (`A:T`)
    - `AppendSourceDataRows(ctx context.Context, rows [][]string) error` (anchored `A:A`, `RAW`, `INSERT_ROWS`, non-retrying!)

- [ ] **Step 1: Add dependencies `golang.org/x/oauth2` & `google.golang.org/api`**

Run:
```bash
cd backend && go get golang.org/x/oauth2@v0.38.0 google.golang.org/api@v0.319.0
```

- [ ] **Step 2: Write failing tests in `backend/internal/google/sheets_test.go`**

Use `httptest.NewServer` + `option.WithEndpoint(srv.URL)` + `option.WithoutAuthentication()` to test:
- `SafeCellValue` neutralizes `=SUM(A1)`, `+cmd`, `-1+1`, `@SUM`, `\t=1`, `\r=1` while leaving normal SKU/text/`000123`/`1.5` untouched.
- `ReadMasterAuth` issues 1 `values:batchGet` with 3 ranges (`'user'!A:ZZ`, `'role'!A:ZZ`, `'store'!A:ZZ`) and `valueRenderOption=FORMATTED_VALUE`.
- `ReadBucketAndOptions` issues 1 `values:batchGet` with 4 ranges (`A:T`, `A:T`, `A:B`, `A:B`).
- `BatchUpdate` calls `:batchUpdate` once without auto-retry on 500/timeout.
- `AppendSourceDataRows` calls `/values/'Bucket List Data'!A:A:append?insertDataOption=INSERT_ROWS&valueInputOption=RAW` and applies `SafeCellValue` to all 20 string cells without retry.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/google
```
Expected: FAIL.

- [ ] **Step 4: Implement `backend/internal/google/sheets.go`**

Key details:
- Construct two `*sheets.Service` instances using `jwt.Config{Email, PrivateKey, Scopes, TokenURL: google.JWTTokenURL}`:
  - `authSvc` with `sheets.SpreadsheetsReadonlyScope`
  - `bucketSvc` with `sheets.SpreadsheetsScope` and `http.Client{Timeout: cfg.SheetsTimeout}` (default Go `http.Client` does NOT auto-retry POST requests!).
- Helper `toStringMatrix(values [][]any) [][]string` converting Google JSON cells cleanly (`string` preserved, `nil` -> `""`, unexpected non-string rejected).
- Context timeout enforced with `context.WithTimeout(ctx, cfg.SheetsTimeout)` on every RPC.

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 5 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/google docs/memory.md
git commit -m "feat(backend): add Google Sheets v4 client with 4-sheet batchGet and formula guards"
```

---

### Task 6: Redis Storage, Atomic Lua Locks, Rate Limiter & `TxPipeline` Stores (`internal/storage`)

**Files:**
- Create: `backend/internal/storage/redis.go`, `backend/internal/storage/redis_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `model.*`, `github.com/redis/go-redis/v9`, `github.com/alicebob/miniredis/v2`
- Produces:
  - `storage.NewStore(cfg *config.Config) (*Store, error)` & `NewStoreWithClient(cfg *config.Config, client *redis.Client) *Store`
  - `Ping(ctx)`, `Close()`
  - Master Auth: `SaveMasterAuth(ctx, data)`, `GetMasterAuth(ctx) (*model.MasterAuthData, error)`, `HasMasterAuth(ctx) (bool, error)`
  - Generic TTL Cache: `GetJSON(ctx, key, dst) (bool, error)`, `SetJSON(ctx, key, val, ttl)`, `DeleteKey(ctx, key)`
  - Locks (atomic Lua): `AcquireLock(ctx, key, owner, ttl) (bool, error)`, `RenewLock(ctx, key, owner, ttl) (bool, error)`, `ReleaseLock(ctx, key, owner) error`, `LockOwner(ctx, key) (string, error)`
  - JWT Revocation: `RevokeJTI(ctx, jti, ttl) error`, `IsJTIRevoked(ctx, jti) (bool, error)`
  - Rate Limiter (atomic Lua INCR+EXPIRE): `ConsumeRateLimit(ctx, bucket, key string, limit int, window time.Duration) (RateLimitResult, error)`
  - Progressive v2 Store (`TxPipeline`): `CreateExportsTx(ctx, records map[string]any, ttl time.Duration) error`, `GetJSONKey(ctx, key, dst) (bool, error)`, `DeleteKeys(ctx, keys ...string) error`, `CreateOperationNX(ctx, key string, val any, ttl time.Duration) error`, `SaveCorrectionBundleTx(ctx, indexKey string, indexVal any, partRecords map[string]any, ttl time.Duration) error`
  - Source Import Store (`TxPipeline`): `CreateSourcePreview(ctx, id string, val any, expiresAt time.Time) error`, `GetSourcePreview(ctx, id string, dst any) (bool, error)`, `CreateSourceOperation(ctx, id string, val any) error`, `UpdateSourceOperation(ctx, id string, val any) error`, `GetSourceOperation(ctx, id string, dst any) (bool, error)`, `ReserveSourceKeysTx(ctx, keys []string, opID string) (bool, error)` (atomic NX reservation across all keys using Lua or `TxPipeline` — returns `false` if ANY key already exists!)

- [ ] **Step 1: Add dependencies `github.com/redis/go-redis/v9` & `github.com/alicebob/miniredis/v2`**

Run:
```bash
cd backend && go get github.com/redis/go-redis/v9@v9.24.1 github.com/alicebob/miniredis/v2@v2.41.0
```

- [ ] **Step 2: Write failing tests in `backend/internal/storage/redis_test.go`**

Using `miniredis.RunT(t)`, write tests for:
- `SaveMasterAuth` / `GetMasterAuth` / `HasMasterAuth` round-trip with TTL.
- Atomic Lua `AcquireLock` (contention fails), `RenewLock` (only matching owner succeeds), `ReleaseLock` (non-owner cannot release), `LockOwner`.
- `RevokeJTI` / `IsJTIRevoked` + TTL expiry via `mr.FastForward`.
- `ConsumeRateLimit` allows up to `limit`, rejects `limit+1` with `RetryAfter > 0`, and returns error (fail-closed) when miniredis is closed.
- `CreateExportsTx` & `SaveCorrectionBundleTx` store all keys in 1 pipeline and verify `512 KiB` per-record size cap (`model.Fault("SERVICE_UNAVAILABLE")` if exceeded).
- `ReserveSourceKeysTx` reserves all `Key D` permanently (no TTL) when fresh, and returns `false` without corrupting existing reservations if any key is already taken.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/storage
```
Expected: FAIL.

- [ ] **Step 4: Implement `backend/internal/storage/redis.go`**

Include exact Lua scripts:
```go
var (
	renewLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return 0`)

	releaseLockScript = redis.NewScript(`
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0`)

	rateLimitScript = redis.NewScript(`
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}`)
)
```
For `ReserveSourceKeysTx`: execute `TxPipeline` with `SetNX(ctx, key, opID, 0)` for each key (no TTL, matching `source-import-store.js`), inspect every `BoolCmd` result, and return `false` if any returned `false`. Enforce `MaxRedisRecordBytes = 512 * 1024` on progressive export/correction/part writes.

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS across all packages.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 6 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/storage docs/memory.md
git commit -m "feat(backend): add Redis storage, Lua locks, rate limiter, and TxPipeline stores"
```

---

### Task 7: Master Auth Background Periodic Syncer (`internal/sync`)

**Files:**
- Create: `backend/internal/sync/syncer.go`, `backend/internal/sync/syncer_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `storage.Store`, `google.SheetsClient`, `auth.HashPasswordForCache`
- Produces:
  - `sync.ParseMasterAuth(userRows, roleRows, storeRows [][]string, cacheSecret string) (*model.MasterAuthData, error)`
  - `sync.NewService(cfg, store, sheets) *Service`
  - `(*Service).SyncOnce(ctx) error`
  - `(*Service).Start(ctx)` / `(*Service).Wait()` / `(*Service).IsBootstrapped() bool`

- [ ] **Step 1: Write failing tests in `backend/internal/sync/syncer_test.go`**

Test cases:
- `TestParseMasterAuthHashesPlainAndPreservesBcrypt`: parses `user` (`id`, `user`, `Nama`, `password`, `role_id`, `store`), `role` (`id`, `roles`), `store` (`site`, `site_name`); hashes plaintext to `$hmac-sha256$...`; preserves `$2a$` bcrypt; allows duplicate NIK rows with distinct `id`; rejects duplicate `user.id`, duplicate `role.id`, duplicate `store.site`, or missing required header; keeps rows with empty/non-store `store` field (validated per-user at login/auth time).
- `TestSyncOnceEmptySnapshotGuard`: if Redis already has valid `master:auth`, an empty `user` or `store` snapshot returns `ErrEmptySnapshot` and keeps existing cache intact.
- `TestSyncOnceLockContention`: returns `ErrSyncBusy` when `sync:lock` is already held.
- `TestStartBootstrapRetryAndShutdown`: retries bootstrap when initial Sheets call fails, marks `IsBootstrapped() == true` after success, and exits cleanly when `ctx` is cancelled (`Wait()` returns).

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/sync
```
Expected: FAIL.

- [ ] **Step 3: Implement `backend/internal/sync/syncer.go`**

Key rules:
- `lockTTL = 90 * time.Second`, `leaseRenewInterval = 30 * time.Second`, `bootstrapRetryInterval = 10 * time.Second` (injectable in tests).
- Lease renew goroutine stops via `renewCancel()` and `<-renewDone` BEFORE `ReleaseLock` in `defer`.
- Never write raw plaintext passwords to Redis; call `auth.HashPasswordForCache(cfg.PasswordCacheSecret(), acc.NIK, rawPassword)`.

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./... && go vet ./...
```
Expected: PASS.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 7 selectively**

Run:
```bash
git add backend/internal/sync docs/memory.md
git commit -m "feat(backend): add Master Auth periodic syncer with lease lock and HMAC hashing"
```

---

### Task 8: Bucket Source Parser, `SourceVersion`, Grouping, Articles & Monitoring Domain (`internal/domain`)

**Files:**
- Create: `backend/internal/domain/bucket_source.go`
- Create: `backend/internal/domain/articles.go`
- Create: `backend/internal/domain/monitoring.go`
- Create: `backend/internal/domain/articles_monitoring_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `model.*`, `google.SheetsClient`, `storage.Store`, `golang.org/x/sync/singleflight`
- Produces:
  - `domain.DataHeaders` (20 exact headers), `domain.InputHeaders` (20 exact headers)
  - `domain.ParseBucketSource(dataRows, inputRows [][]string) (*model.BucketSnapshot, error)`
  - `domain.ValidBatch(value string) bool`, `domain.ValidTimestamp(value string) bool`, `domain.ValidPositiveDecimal(value string) bool`
  - `domain.SumDecimals(values []string) string` (exact arbitrary-precision `math/big.Int`)
  - `domain.SourceVersion(rows []model.BucketDataRow) string` (SHA-256 of JSON tuples sorted by `row.ID` ascending, `SetEscapeHTML(false)`)
  - `domain.CachedBucketLoader` (Redis TTL `REDIS_TTL_BUCKET` + `singleflight.Group` + `LoadFresh` + `Invalidate`)
  - `domain.ParseArticleQuery(params map[string]string) (ArticleQuery, error)` & `domain.ValidateArticleID(id string) error`
  - `domain.BuildStoreGroups(snap, storeCode)` & `domain.BuildMonitoringGroups(snap)` & `domain.ToArticleLines(rows)`
  - `ArticleService.List(ctx, principal, query)` & `ArticleService.Detail(ctx, principal, id)`
  - `domain.ParseMonitoringQuery(kind string, params map[string]string) (MonitoringQuery, error)`
  - `MonitoringService.Summary(ctx, q)`, `List(ctx, q)`, `Detail(ctx, q, id)`

- [ ] **Step 1: Add dependency `golang.org/x/sync`**

Run:
```bash
cd backend && go get golang.org/x/sync@v0.25.0
```

- [ ] **Step 2: Write failing tests in `backend/internal/domain/articles_monitoring_test.go`**

Must assert exact parity with `bucket-list` Node tests:
- `TestSourceVersionMatchesJS`: includes `&`, `<`, `>` in `SKU Name` and asserts `SourceVersion` matches `crypto.createHash('sha256').update(JSON.stringify(tuples)).digest('hex')` (verifies `SetEscapeHTML(false)` + no trailing newline).
- `TestSumDecimalsArbitraryPrecision`: `["0.1", "0.2", "1.70"]` -> `"2"`, `["1.25", "2.500"]` -> `"3.75"`.
- `TestParseBucketSourceValidation`: validates exact 20 Data headers + 20 Input headers, `Key Unique == storeCode:sku:DD-MM-YYYY`, rejects duplicate `ID` or `Key D` or invalid calendar dates (`02/30/2026 10:00:00`, `Batch : 31-02-2026`).
- `TestArticleServiceListAndDetail`: computes `storeSummary: {total, done, pending, review}` BEFORE filtering/pagination; sorts batches newest-first (`YYYYMMDD`) and groups by batch desc, SKU asc, ID asc; enforces store isolation (`NOT_FOUND` for other store); `singleflight` deduplicates concurrent cache misses to 1 Sheets read.
- `TestMonitoringService`: `Summary` aggregates per-store counts for active batch (default latest); `List` maps `status=PENDING` to include BOTH `PENDING` and `REVIEW`, supports case-insensitive `q` over SKU/SKU Name; `Detail` returns `article`, `lines`, and `feedback` (`null` or `FeedbackView`) and `404 NOT_FOUND` on cross-store/batch mismatch.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/domain
```
Expected: FAIL.

- [ ] **Step 4: Implement `bucket_source.go`, `articles.go`, and `monitoring.go`**

Critical exact code for `SourceVersion` and `SumDecimals` in `bucket_source.go`:
```go
func SourceVersion(rows []model.BucketDataRow) string {
	sorted := make([]model.BucketDataRow, len(rows))
	copy(sorted, rows)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].ID < sorted[j].ID })

	tuples := make([][]string, len(sorted))
	for i, r := range sorted {
		tuples[i] = []string{
			r.ID, r.SourceKey, r.GroupID, r.StoreCode, r.SKU, r.SKUName,
			r.StoreName, r.Batch, r.InvoiceNo, r.InvoiceDate, r.IncompleteDate,
			r.Channel, r.Reason, r.QtyIncomplete, r.SourceStatus, r.DownloadStatus,
		}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(tuples)
	raw := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func SumDecimals(values []string) string {
	scale := 0
	for _, v := range values {
		if idx := strings.IndexByte(v, '.'); idx >= 0 {
			if fracLen := len(v) - idx - 1; fracLen > scale {
				scale = fracLen
			}
		}
	}
	total := new(big.Int)
	term := new(big.Int)
	for _, v := range values {
		whole, frac, _ := strings.Cut(v, ".")
		if len(frac) < scale {
			frac += strings.Repeat("0", scale-len(frac))
		}
		term.SetString(whole+frac, 10)
		total.Add(total, term)
	}
	if scale == 0 {
		return total.String()
	}
	digits := total.String()
	if len(digits) <= scale {
		digits = strings.Repeat("0", scale+1-len(digits)) + digits
	}
	whole := digits[:len(digits)-scale]
	frac := strings.TrimRight(digits[len(digits)-scale:], "0")
	if frac == "" {
		return whole
	}
	return whole + "." + frac
}
```
Status resolution invariant in `articles.go`:
- `PENDING`: `feedback == nil` AND all rows `sourceStatus == "Not Done"` AND all rows `downloadStatus == ""`.
- `DONE`: `feedback != nil && feedback.WorkStatus == "Not Done"` AND all rows `sourceStatus == "Done"` AND all rows `downloadStatus == "NO"`.
- Otherwise: `REVIEW`.

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 8 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/domain/bucket_source.go backend/internal/domain/articles.go backend/internal/domain/monitoring.go backend/internal/domain/articles_monitoring_test.go docs/memory.md
git commit -m "feat(backend): add bucket source parser, grouping, articles, and monitoring domain"
```

---

### Task 9: Feedback Options, Conditional Validation & Online Feedback Service (`internal/domain`)

**Files:**
- Create: `backend/internal/domain/feedback_options.go`
- Create: `backend/internal/domain/feedback.go`
- Create: `backend/internal/domain/feedback_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `domain.BucketSource`, `domain.BuildStoreGroups`, `domain.SourceVersion`, `domain.SumDecimals`, `storage.Store`, `google.SheetsClient`, `domain.FeedbackWriter` interface
- Produces:
  - `domain.ParseFeedbackOptions(tpRows, reasonRows [][]string) (*model.FeedbackOptionsSnapshot, error)`
  - `domain.CachedOptionsLoader` (Redis TTL `REDIS_TTL_OPTIONS` + `singleflight.Group` + `LoadFresh`)
  - `domain.ValidateFeedbackBodyShape(body model.SubmitFeedbackRequest) (model.SubmitFeedbackRequest, error)`
  - `domain.ValidateFeedbackBody(body model.SubmitFeedbackRequest, opts *model.FeedbackOptionsSnapshot) (NormalizedFeedback, error)`
  - `domain.FormatFeedbackCreatedAt(t time.Time, tz string) (string, error)` (`"%d/%d/%d %d:%02d:%02d"` in `BUSINESS_TIMEZONE`)
  - `domain.BuildInputCells(group, rows, normalized, principal, createdAt) ([]string, error)` (exact 20 cells)
  - `domain.ToFeedbackView(rec *model.BucketInputRow) *model.FeedbackView`
  - `FeedbackService.Options(ctx, principal)`, `Read(ctx, principal, id)`, `Submit(ctx, principal, id, body)`

- [ ] **Step 1: Write failing tests in `backend/internal/domain/feedback_test.go`**

Test cases:
- `ParseFeedbackOptions` validates exact headers (`id`/`TP Sloc`, `id`/`Tidak di TP List`), exact 4 TP labels (`Tidak di TP`->`NOT_TP`, `1001 (Barang Rusak/ADF)`->`TP`, `1009 (Barang Cycle count)`->`TP`, `1018 (Pesanan Customer)`->`TP`) and 3 special Reason labels (`Sudah terjual`->`SOLD`, `Sudah di TP sebelumnya`->`PREVIOUS_TP`, `Lainnya`->`OTHER`, others->`GENERAL`), requires `NOT_TP`+`TP` and `SOLD`+`PREVIOUS_TP`+`OTHER`, rejects duplicates/unknown TP labels.
- `ValidateFeedbackBody` enforces every conditional branch:
  - `TP`: requires positive decimal `qtyTp` + non-empty `articleDocument`; forbids `reasonId`/`receipt`/`previousDestination`/`previousDocument`/`detailReason`.
  - `NOT_TP` + `SOLD`: requires `receipt`; forbids `qtyTp`/`articleDocument`/`previousDestination`/`previousDocument`.
  - `NOT_TP` + `PREVIOUS_TP`: requires `previousDestination` + `previousDocument`; forbids `qtyTp`/`articleDocument`/`receipt`.
  - `NOT_TP` + `OTHER`: requires `detailReason`; forbids `qtyTp`/`articleDocument`/`receipt`/`previousDestination`/`previousDocument`.
  - `NOT_TP` + `GENERAL`: forbids `qtyTp`/`articleDocument`/`receipt`/`previousDestination`/`previousDocument`; `detailReason` optional.
- `FormatFeedbackCreatedAt` formats `2026-12-05T02:05:09Z` in `Asia/Jakarta` as `"12/5/2026 9:05:09"`.
- `BuildInputCells` selects row with lexicographically smallest `row.ID` for `Key`/`Invoice`/`Reason`, writes `"Not Done"` at col 3, `SumDecimals` at col 8, `principal.NIK` at col 18, `createdAt` at col 19.
- `FeedbackService.Submit` rejects `DONE` (`FEEDBACK_EXISTS`), `REVIEW` (`REVIEW_REQUIRED`), stale `sourceVersion` (`SOURCE_CHANGED`), calls writer once, invalidates `bucket-source` cache on success.

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/domain -run "TestFeedback|TestParseFeedback|TestFormatFeedback|TestBuildInput"
```
Expected: FAIL.

- [ ] **Step 3: Implement `feedback_options.go` and `feedback.go`**

Compute `payloadHash` as SHA-256 of canonical JSON of `NormalizedFeedback` (`SetEscapeHTML(false)`). Define `FeedbackWriter` interface in `feedback.go` so `FeedbackService` and Task 10 `Writer` stay cleanly decoupled and testable.

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./internal/domain && go vet ./...
```
Expected: PASS.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 9 selectively**

Run:
```bash
git add backend/internal/domain/feedback_options.go backend/internal/domain/feedback.go backend/internal/domain/feedback_test.go docs/memory.md
git commit -m "feat(backend): add feedback options, conditional validation, and online feedback service"
```

---

### Task 10: Gated Atomic Sheets Writer & Audit Journal (`internal/domain/writer.go`)

**Files:**
- Create: `backend/internal/domain/writer.go`
- Create: `backend/internal/domain/writer_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `google.SheetsClient`, `storage.Store`, `domain.ParseBucketSource`, `domain.SourceVersion`, `google.SafeCellValue`
- Produces:
  - `domain.AuditHeaders` (10 exact columns: `operationId`, `groupId`, `actorId`, `pic`, `createdAt`, `sourceVersion`, `sourceIdsJson`, `payloadHash`, `inputCellsJson`, `state`)
  - `domain.MaxBatchGroups = 100`, `domain.MaxBatchSourceRows = 500`, `domain.MaxBatchRequestBytes = 1024 * 1024`
  - `domain.ParseAuditJournal(rows [][]string) ([]AuditEntry, error)`
  - `domain.EstimateBusinessBatchBytes(plans []WritePlan) int` (preflight check BEFORE writing `PREPARED`)
  - `domain.NewSheetsFeedbackWriter(cfg, sheets, store) *SheetsFeedbackWriter`
  - `(*SheetsFeedbackWriter).Commit(ctx, prepareFn) (*CommitResult, error)`
  - `(*SheetsFeedbackWriter).CommitMany(ctx, opID, preparePlansFn, inspectCommittedFn) (*CommitManyResult, error)`
  - `(*SheetsFeedbackWriter).InspectMany(ctx, req InspectManyRequest) (*InspectManyResult, error)` (read-only, zero lock/write!)

- [ ] **Step 1: Write failing tests in `backend/internal/domain/writer_test.go`**

Must cover all critical invariants from `feedback-writer.test.js`:
- Single `Commit`: acquires gate, writes 1 `PREPARED` audit row, executes 1 business `batchUpdate` (1 Input append + 2 status cell updates per Data row `Status="Done"` col 13 & `Status Download="NO"` col 19 + 1 audit `COMMITTED` update col 9), verifies read-back of Input (20 cells), Data (`ID`+`Done`+`NO`+`committedSourceVersion`), and Audit, then releases gate.
- `CommitMany`: writes N `PREPARED` audit rows (`${opID}:${index}`) in 1 batch, then 1 business `batchUpdate` for all N plans; rejects `> 100` groups, `> 500` source rows, duplicate group/sourceId/rowIndex, mismatched actor/pic/createdAt, or business payload `> 1 MiB` (`BATCH_LIMIT_EXCEEDED`) **before** any `PREPARED` write.
- Foreign unresolved `PREPARED` entry in audit sheet -> fails closed `503 WRITE_UNCONFIRMED` with zero business write.
- Replay: if exact operation set `${opID}:0..N-1` is already `COMMITTED` and read-back verified, returns original feedbacks without writing again.
- `batchUpdate` failure or read-back mismatch -> returns `503 WRITE_UNCONFIRMED`, **no auto-retry**, releases gate cleanly.
- Lock busy -> returns `409 WRITE_BUSY` without touching Sheets.
- `InspectMany` read-only: returns `NOT_COMMITTED`, `COMMITTED`, or `UNCONFIRMED` with `articleCount` and `committedCount` without acquiring/releasing lock or writing Sheets; reverts `Done`/`NO` to `Not Done`/`""` when checking `sourceVersion` against snapshot.

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/domain -run TestWriter
```
Expected: FAIL.

- [ ] **Step 3: Implement `backend/internal/domain/writer.go`**

Key implementation details:
- Redis lock key: `cfg.RedisKey("feedback-writer")`, TTL `60s`, owner `uuid.NewString()`.
- All string values placed into `sheets.CellData{UserEnteredValue: &sheets.ExtendedValue{StringValue: ptr(google.SafeCellValue(s))}}`.
- Note: `Bucket List Input` cells & `Bucket List Audit` cells use `SafeCellValue` so `=`/`+`/`-`/`@` cannot inject formulas; when read-back verifying, compare against the safe-written cell strings (and remember `appendCells` with `ExtendedValue.StringValue` in Google Sheets API v4 always stores literal text — never parsed as formula!).
- Exact operation set verifier `verifyExactOperationSet` shared by both `InspectMany` and in-gate `CommitMany` replay check (rejects duplicates, extra prefixed IDs, `PREPARED`, subset, or read-back mismatch).

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./internal/domain && go vet ./...
```
Expected: PASS (zero data races).

- [ ] **Step 5: Update `docs/memory.md` and commit Task 10 selectively**

Run:
```bash
git add backend/internal/domain/writer.go backend/internal/domain/writer_test.go docs/memory.md
git commit -m "feat(backend): add gated atomic Sheets writer with audit journal and read-back verification"
```

---

### Task 11: ZIP Security Preflight, Progressive v2 XLSX Engine (`excelize/v2`) & Bounded Semaphore (`internal/excel`)

**Files:**
- Create: `backend/internal/excel/semaphore.go`
- Create: `backend/internal/excel/zip_preflight.go`
- Create: `backend/internal/excel/workbook_v2.go`
- Create: `backend/internal/excel/workbook_v2_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `github.com/xuri/excelize/v2`, Go stdlib `archive/zip`, `bytes`, `encoding/xml`, `model.*`
- Produces:
  - `excel.NewSemaphore(max int) *Semaphore` (`TryAcquire() bool`, `Release()`)
  - `excel.PreflightZip(ctx context.Context, raw []byte) error`
  - `excel.BuildProgressiveWorkbook(spec ProgressiveWorkbookSpec) ([]byte, error)`
  - `excel.BuildZipPackage(ctx context.Context, files []NamedFile) ([]byte, error)` (`zip.Store`, bounded 2-goroutine builder for multi-part)
  - `excel.ParseProgressiveWorkbook(ctx context.Context, raw []byte) (*ParsedWorkbookV2, error)`

- [ ] **Step 1: Add `github.com/xuri/excelize/v2` to `backend/go.mod`**

Run:
```bash
cd backend && go get github.com/xuri/excelize/v2@latest
```

- [ ] **Step 2: Write failing tests in `backend/internal/excel/workbook_v2_test.go`**

Test cases:
- `TestSemaphoreBoundedConcurrency`: allows `N` concurrent acquires, `(N+1)`th `TryAcquire()` returns `false`, succeeds again after `Release()`.
- `TestPreflightZipSecurity`:
  - Rejects `> 2 MiB` raw payload (`PAYLOAD_TOO_LARGE`) and empty/non-ZIP bytes (`INVALID_WORKBOOK`).
  - Rejects `> 256` entries, entry expanding `> 4 MiB`, total decompressed `> 16 MiB` (zip bomb).
  - Rejects path traversal (`../evil.xml`), encrypted flag (`Flags & 0x1 != 0`), `xl/vbaProject.bin`, `xl/embeddings/`, `xl/externalLinks/`, `xl/media/`, `xl/activeX/`, XML containing `<!DOCTYPE` or `<!ENTITY`, rels containing `TargetMode="External"`, missing `[Content_Types].xml` or `xl/workbook.xml`.
- `TestBuildAndParseProgressiveWorkbookRoundTrip`:
  - Builds a v2 workbook with 2 feedback rows, 1 status row, TP/Reason options, and `exportId` UUID v4.
  - Verifies sheets: `Feedback`, `Status Artikel`, `Petunjuk`, `Referensi` (`veryHidden`), `Metadata` (`veryHidden`, `A1=templateVersion`, `B1=2`, `A2=exportId`, `B2=<uuid>`).
  - Verifies `PreflightZip` accepts our own generated workbook!
  - Parses back with `ParseProgressiveWorkbook` and verifies exact cells, headers, metadata, and cell types.
  - Verifies read-only workbook (`exportId == ""` and no `Feedback` sheet) returns `model.Fault("READ_ONLY_WORKBOOK")`.
  - Verifies formula cell, boolean cell, hidden row, hidden column, merged cell, or unknown sheet is detected/rejected per spec.
- `TestBuildZipPackageStore`: builds 3-part ZIP using `zip.Store` and verifies uncompressed method + exact file names (`part-01.xlsx`..`part-03.xlsx`) + total size `<= 16 MiB`.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/excel
```
Expected: FAIL.

- [ ] **Step 4: Implement `semaphore.go`, `zip_preflight.go`, and `workbook_v2.go`**

Verified `excelize/v2` patterns (from Context7):
- Style reuse: call `f.NewStyle(...)` ONCE per workbook for `headerStyle`, `lockedTextStyle` (`CustomNumFmt: "@"`, `Protection: &excelize.Protection{Locked: true}`), `unlockedTextStyle` (`CustomNumFmt: "@"`, `Protection: &excelize.Protection{Locked: false}`), `errorStyle`.
- `Referensi` & `Metadata` sheets: `f.SetSheetVisible("Referensi", false, true)` and `f.SetSheetVisible("Metadata", false, true)` (`veryHidden`).
- Defined names & dropdowns:
  ```go
  _ = f.SetDefinedName(&excelize.DefinedName{Name: "TP_OPTIONS", RefersTo: fmt.Sprintf("Referensi!$A$2:$A$%d", len(spec.TPSlocs)+1)})
  _ = f.SetDefinedName(&excelize.DefinedName{Name: "REASON_OPTIONS", RefersTo: fmt.Sprintf("Referensi!$B$2:$B$%d", len(spec.Reasons)+1)})
  dvTP := excelize.NewDataValidation(true)
  dvTP.Sqref = fmt.Sprintf("H2:H%d", lastRow)
  dvTP.SetSqrefDropList("=TP_OPTIONS")
  dvTP.SetError(excelize.DataValidationErrorStyleStop, "Pilihan tidak valid", "Pilih TP/SLoc dari daftar.")
  _ = f.AddDataValidation("Feedback", dvTP)
  ```
- Sheet protection: `f.ProtectSheet("Feedback", &excelize.SheetProtectionOptions{Password: randomHex(16), SelectLockedCells: true, SelectUnlockedCells: true, AutoFilter: true, Sort: true})` and `f.ProtectSheet("Status Artikel", &excelize.SheetProtectionOptions{Password: randomHex(16), SelectLockedCells: true})`.
- Streaming parser (`ParseProgressiveWorkbook`):
  - Run `PreflightZip(ctx, raw)` first (with `5s` deadline).
  - Open with `excelize.OpenReader(bytes.NewReader(raw), excelize.Options{UnzipSizeLimit: 16 << 20, UnzipXMLSizeLimit: 4 << 20})`.
  - Check sheet allowlist (`Feedback`, `Status Artikel`, `Petunjuk`, `Referensi`, `Metadata`, `Kesalahan File`).
  - Check `GetMergeCells(sheet, true)` == 0, `GetColVisible(sheet, col)` == true for `A..P`.
  - Stream via `rows, err := f.Rows("Feedback"); defer rows.Close()`: check `rowOpts.Hidden`, count total decoded cells `<= 50000`, rows `<= 251`, inspect `f.GetCellType("Feedback", cellRef)` (reject `CellTypeFormula`/`CellTypeBool`/`CellTypeDate`/`CellTypeError`; allow `CellTypeNumber` ONLY on col I `Qty TP` normalized to string).

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 11 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/excel/semaphore.go backend/internal/excel/zip_preflight.go backend/internal/excel/workbook_v2.go backend/internal/excel/workbook_v2_test.go docs/memory.md
git commit -m "feat(backend): add ZIP security preflight, Progressive v2 excelize engine, and semaphore"
```

---

### Task 12: Offline Feedback Excel Progressive v2 Service (`internal/domain/progressive.go`)

**Files:**
- Create: `backend/internal/domain/progressive_contract.go`
- Create: `backend/internal/domain/progressive.go`
- Create: `backend/internal/domain/progressive_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `google.SheetsClient` (`ReadBucketAndOptions` single 4-sheet `batchGet`), `storage.Store` (`TxPipeline`), `domain.SheetsFeedbackWriter` (`CommitMany`, `InspectMany`), `excel.Semaphore`, `excel.BuildProgressiveWorkbook`, `excel.BuildZipPackage`, `excel.ParseProgressiveWorkbook`, `domain.ValidateFeedbackBody`
- Produces:
  - `domain.CollectFeedbackIssues(rawInputCells [8]string, options *model.FeedbackOptionsSnapshot)` (exact issue codes & Indonesian messages matching `feedback-import-contract.js`)
  - `domain.NewProgressiveFeedbackService(cfg, sheets, store, writer, sem, invalidateBucketFn)`
  - `ExportAll(ctx, principal) (*ProgressiveExportPackage, error)`
  - `ValidateAll(ctx, principal, xlsxBytes []byte) (*ProgressiveValidateOutcome, error)` (returns either `Preview`, `NoWrite`, or `RejectedXLSX []byte` for HTTP 422)
  - `ConfirmRound(ctx, principal, previewID string) (*model.ProgressiveCommitted, error)`
  - `RoundStatus(ctx, principal, previewID string) (*model.ProgressiveStatus, error)`
  - `DownloadCorrection(ctx, principal, correctionID string) (*ProgressiveExportPackage, error)`

- [ ] **Step 1: Write failing tests in `backend/internal/domain/progressive_test.go`**

Must cover all key Progressive v2 scenarios from `docs/memory.md` & `feedback-import-service.test.js`:
- `TestProgressiveExportAllSingleAndMultiPart`:
  - `0` store articles -> `409 NO_STORE_ARTICLES`.
  - Article `PENDING` with `> 500` source rows classified into `Status Artikel` (`operatorCount == 1`, `editableCount == 0`).
  - `<= 250` editable articles -> single `.xlsx` (`partCount == 1`, `filename == "feedback-toko.xlsx"`).
  - `300` editable articles -> 2-part `.zip` (`partCount == 2`, `filename == "feedback-toko.zip"`), persisted via `TxPipeline`, rollback deletes newly created keys if Redis fails.
  - Semaphore full -> `429 FILE_PROCESSING_BUSY`.
  - Exceeding `40` parts / `8 MiB` total snapshot / `16 MiB` ZIP -> `413 EXPORT_PACKAGE_TOO_LARGE`.
- `TestProgressiveValidateAndConfirmFlow`:
  - `150` articles: `20` filled valid + `130` blank -> `state: "PREVIEW"`, `readyCount: 20`, `blankCount: 130`, `remainingCount: 130`.
  - `150` articles all filled valid -> `readyCount: 100`, `deferredCount: 50`, `remainingCount: 50` (enforces 100 groups / 500 source rows / 1 MiB cap per round).
  - All blank/invalid -> `state: "NO_WRITE"` with `correctionId` UUID (or `null` if `remainingCount == 0`); tampered A:G or wrong owner -> `422` correction XLSX or `404 NOT_FOUND`.
  - Confirm commits 1 atomic `CommitMany`, invalidates `bucket-source`, returns `ProgressiveCommitted` with `correctionId`; `DownloadCorrection` returns deterministic XLSX/ZIP for remaining items (`409 WRITE_UNCONFIRMED` if unverified); child workbook can be uploaded for round 2!
  - Stale source/master detected inside writer gate -> `409 IMPORT_PREVIEW_STALE`.
  - `RoundStatus` read-only returns `NOT_COMMITTED` / `COMMITTED` / `UNCONFIRMED` via `InspectMany`.

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/domain -run TestProgressive
```
Expected: FAIL.

- [ ] **Step 3: Implement `progressive_contract.go` and `progressive.go`**

Enforce exact invariants verified by `frontend/src/feedback/import-api.ts`:
- `articleCount == readyCount + blankCount + invalidCount + deferredCount + skippedCount`
- `remainingCount == blankCount + invalidCount + deferredCount`
- `operatorCount <= skippedCount`
- `correctionId == nil` iff `remainingCount == 0`
- `readyCount <= 100`, `committedCount == readyCount > 0` when `COMMITTED`
- Export TTL `7 days` (`604800s`), preview TTL `15 min` (`900s`, capped to export expiry), `recoveryExpiresAt == export.expiresAt`.
- Non-v2 / missing / wrong-owner export IDs return `404 NOT_FOUND` (NO `409 LEGACY_TEMPLATE` fallback).

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./internal/domain && go vet ./...
```
Expected: PASS.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 12 selectively**

Run:
```bash
git add backend/internal/domain/progressive_contract.go backend/internal/domain/progressive.go backend/internal/domain/progressive_test.go docs/memory.md
git commit -m "feat(backend): add Offline Feedback Excel Progressive v2 service"
```

---

### Task 13: Admin Source Import CSV-Only Parser & Service (`internal/excel/source_csv.go` & `internal/domain/source_import.go`)

**Files:**
- Create: `backend/internal/excel/source_csv.go`, `backend/internal/excel/source_csv_test.go`
- Create: `backend/internal/domain/source_import.go`, `backend/internal/domain/source_import_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `encoding/csv`, `unicode/utf8`, `google.SheetsClient` (`ReadSourceDataRows`, `AppendSourceDataRows`), `storage.Store` (`CreateSourcePreview`, `GetSourcePreview`, `CreateSourceOperation`, `UpdateSourceOperation`, `GetSourceOperation`, `ReserveSourceKeysTx`, `AcquireLock`/`ReleaseLock`), `domain.FormatFeedbackCreatedAt`, `excel.Semaphore`
- Produces:
  - `excel.SourceHeaders` (exact 12 headers: `Incomplete Date`, `Invoice Date`, `BU`, `Channel`, `Store Code`, `Store Name`, `Invoice No`, `SKU`, `SKU Name`, `Reason`, `Total Unrealized Sales`, `QTY Incomplete`)
  - `excel.ReadSourceCSV(raw []byte) ([]model.ParsedSourceRow, error)`
  - `domain.ClassifySourceRows(rows []model.ParsedSourceRow, existing map[string]HistoricalSourceRow) model.SourceClassificationResult`
  - `domain.NewSourceImportService(cfg, sheets, store, sem, invalidateBucketFn)`
  - `Preview(ctx, principal, csvBytes []byte) (*model.SourcePreview, error)` (redacts `values[10]` `Total Unrealized Sales` in public response!)
  - `Confirm(ctx, principal, previewID string) (*model.SourceReceipt, error)`
  - `Status(ctx, principal, previewID string) (*model.SourceStatus, error)`

- [ ] **Step 1: Write failing tests in `source_csv_test.go` and `source_import_test.go`**

Test cases:
- `source_csv_test.go`:
  - Accepts UTF-8 CSV (with or without UTF-8 BOM `\xEF\xBB\xBF`), strips BOM from header 0, rejects invalid UTF-8 (`INVALID_WORKBOOK`), rejects XLSX magic bytes `PK` (`INVALID_WORKBOOK`), rejects `> 2 MiB` (`PAYLOAD_TOO_LARGE`), rejects `> 50,000` cells or wrong/duplicate header count (`INVALID_WORKBOOK`).
  - Preserves leading zeros on `Store Code` (`"0012"`) and `SKU` (`"00098765"`).
  - Validates `Incomplete Date` & `Invoice Date` as `MM/DD/YYYY HH:mm[:ss]` normalized to zero-padded `MM/DD/YYYY HH:mm:ss`; rejects impossible calendar dates (`02/30/2026 10:00:00`) as row issue `INVALID_CELL`.
  - Validates optional columns (`BU` idx 2, `Channel` idx 3, `Store Name` idx 5, `SKU Name` idx 8, `Reason` idx 9), decimal `Total Unrealized Sales` (idx 10), positive decimal `QTY Incomplete` (idx 11), XML control chars & max length 2000.
- `source_import_test.go`:
  - `Key D` formula: `fmt.Sprintf("%s%s%s00", values[4], values[7], values[0][:len(values[0])-2])` (Store Code + SKU + Incomplete Date with seconds zeroed to `00`).
  - `historical()` rejects blank/gap `A:A` (`ID` empty) or invalid/corrupted historical `Key D` (`historyIssues` blocks `canConfirm`).
  - `Preview` strips `values[10]` (`Total Unrealized Sales`) in returned `SourcePreview` while retaining full values in Redis preview record (`15m` TTL).
  - `Confirm` acquires spreadsheet-wide lock `cfg.RedisKey("feedback-writer")`, re-reads & re-classifies (`409 PREVIEW_CHANGED` on drift), handles `0` fresh rows as `COMMITTED` receipt without write, creates `RESERVING` operation -> `checking` (step 1) -> `ReserveSourceKeysTx` -> `PREPARED`/`preparing` (step 2) -> `AppendSourceDataRows` (20 columns anchored to `A:A`, `Status="Not Done"`, `Key Unique=store:sku:DD-MM-YYYY`, `Batch="Batch : DD-MM-YYYY"`, `Status Download=""`, payload `<= 1 MiB`) -> `writing` (step 3) -> `proof()` single-pass read-back -> `committed` (step 4) + cache invalidation; unproven append persists `phase: "unconfirmed"` and returns `503 WRITE_UNCONFIRMED`.
  - `Status` returns `{completedSteps, totalSteps: 4, phase, receipt}` owner-bound (`actorId:sessionId`), reports `RESERVING` as non-terminal progress (never `unconfirmed`).

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/excel ./internal/domain -run TestSource
```
Expected: FAIL.

- [ ] **Step 3: Implement `backend/internal/excel/source_csv.go` and `backend/internal/domain/source_import.go`**

Use Go stdlib `encoding/csv.NewReader(bytes.NewReader(clean))` with `FieldsPerRecord = -1` (validate exact 12 columns manually so ragged lines return clean `INVALID_WORKBOOK`). Apply `sem.TryAcquire()` / `defer sem.Release()` in `Preview`.

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./internal/excel ./internal/domain && go vet ./...
```
Expected: PASS.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 13 selectively**

Run:
```bash
git add backend/internal/excel/source_csv.go backend/internal/excel/source_csv_test.go backend/internal/domain/source_import.go backend/internal/domain/source_import_test.go docs/memory.md
git commit -m "feat(backend): add CSV-only Admin Source Import parser and 4-phase service"
```

---

### Task 14: Fiber v3 Middleware (`internal/middleware`)

**Files:**
- Create: `backend/internal/middleware/middleware.go`, `backend/internal/middleware/middleware_test.go`
- Modify: `backend/go.mod`, `backend/go.sum`, `docs/memory.md`

**Interfaces:**
- Consumes: `github.com/gofiber/fiber/v3`, `config.Config`, `auth.ParseToken`, `auth.PasswordVersion`, `storage.Store`, `model.*`
- Produces:
  - `middleware.RequestID() fiber.Handler` & `middleware.GetRequestID(c fiber.Ctx) string`
  - `middleware.NoStore() fiber.Handler` (`Cache-Control: no-store`)
  - `middleware.CORS(cfg *config.Config) fiber.Handler` (exact allowlist, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After, Content-Disposition, X-Export-Count, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result`, `OPTIONS` -> 204 before limiter/auth, unknown origin -> `403 ACCESS_DENIED`)
  - `middleware.APIIPRateLimit(cfg *config.Config, store *storage.Store) fiber.Handler`
  - `middleware.RequireAuth(cfg *config.Config, store *storage.Store) fiber.Handler` (parses `Bearer <token>`, verifies HS256 JWT, checks `IsJTIRevoked`, loads `master:auth` from Redis, verifies account exists uniquely by `claims.Subject`, checks `roleId`/`store`/`pv`, consumes `read-account` rate limit, stores `Principal` + `ExpiresAt` + `SessionID = sha256(token)` in `c.Locals`; fail-closed `503` on Redis/cache error)
  - `middleware.GetPrincipal(c fiber.Ctx) (model.Principal, int64, bool)`
  - `middleware.ParseBearer(c fiber.Ctx) (string, error)`
  - `middleware.RequireAdminRole() fiber.Handler` (`roleId == "1" || roleId == "2"`, else `403 ACCESS_DENIED`)
  - `middleware.RejectQuery() fiber.Handler` (rejects any query string with `400 INVALID_REQUEST`)
  - `middleware.FileRateLimits(cfg *config.Config, store *storage.Store) fiber.Handler` (`10/60s` account + `20/60s` store)

- [ ] **Step 1: Add dependency `github.com/gofiber/fiber/v3`**

Run:
```bash
cd backend && go get github.com/gofiber/fiber/v3@v3.8.0
```

- [ ] **Step 2: Write failing tests in `backend/internal/middleware/middleware_test.go`**

Using Fiber `app.Test(req)` + `miniredis`:
- `TestCORSAndRequestID`: allowed origin gets exact `Access-Control-Allow-Origin`, `Vary: Origin`, exact `Access-Control-Expose-Headers`; `OPTIONS` returns `204` without touching rate limit; disallowed origin returns `403 ACCESS_DENIED`.
- `TestRequireAuthLiveRevalidation`:
  - Valid JWT + matching `master:auth` passes and sets `Principal` + `SessionID`.
  - Revoked `jti` -> `401 SESSION_INVALID`.
  - Changed password (`pv` mismatch), removed account, or changed role/store in `master:auth` -> `401`/`403` immediately.
  - Redis closed / `master:auth` missing -> `503 SERVICE_UNAVAILABLE` (fail-closed).
- `TestRequireAdminRole`: Role `1` & `2` pass; Role `3` returns `403 ACCESS_DENIED`.
- `TestRejectQueryAndFileRateLimits`: rejects `?foo=bar` with `400`; 11th request for same account returns `429 RATE_LIMITED` + `Retry-After`.

- [ ] **Step 3: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/middleware
```
Expected: FAIL.

- [ ] **Step 4: Implement `backend/internal/middleware/middleware.go`**

Remember Fiber v3 API: `func(c fiber.Ctx) error`, `c.Get("Origin")`, `c.Set(...)`, `c.IP()`, `c.Queries()`, `c.Locals(...)`, `c.Context()`. Never pass `c` into goroutines!

- [ ] **Step 5: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go mod tidy && go test -race -v ./... && go vet ./...
```
Expected: PASS.

- [ ] **Step 6: Update `docs/memory.md` and commit Task 14 selectively**

Run:
```bash
git add backend/go.mod backend/go.sum backend/internal/middleware docs/memory.md
git commit -m "feat(backend): add Fiber v3 CORS, auth live-revalidation, RBAC, and rate-limit middleware"
```

---

### Task 15: HTTP Handlers for All `/api/v1` Endpoints (`internal/handler`)

**Files:**
- Create: `backend/internal/handler/response.go`
- Create: `backend/internal/handler/health.go`
- Create: `backend/internal/handler/auth.go`
- Create: `backend/internal/handler/articles.go`
- Create: `backend/internal/handler/feedback.go`
- Create: `backend/internal/handler/progressive.go`
- Create: `backend/internal/handler/monitoring.go`
- Create: `backend/internal/handler/source_import.go`
- Create: `backend/internal/handler/auth_test.go`
- Create: `backend/internal/handler/articles_feedback_test.go`
- Create: `backend/internal/handler/progressive_test.go`
- Create: `backend/internal/handler/monitoring_source_import_test.go`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `config.Config`, `auth.*`, `storage.Store`, `sync.Service`, `domain.*`, `middleware.*`, `model.*`
- Produces:
  - `handler.SendError(c fiber.Ctx, err error) error` (maps `PublicError` -> `{"error":{"code","message"}}`; sets `Cache-Control: no-store`; sets `Retry-After: 5` on `FILE_PROCESSING_BUSY`)
  - `handler.DecodeStrictJSON(raw []byte, dst any, expectedKeys []string) error` (rejects non-object, unknown/missing/extra keys, trailing tokens, non-string fields where required)
  - `HealthHandler` (`Root`, `Healthz`, `Readyz`)
  - `AuthHandler` (`Login` with 3-tier fail-closed rate limit + duplicate-NIK exact-1 rule + `DummyVerifyPassword`, `Me`, `Logout` revoking `jti` -> `204`)
  - `ArticlesHandler` (`List`, `Detail`)
  - `FeedbackHandler` (`Options`, `Read`, `Submit` with `submit-account` & `submit-group` rate limits)
  - `ProgressiveHandler` (`ExportAll`, `ValidateAll`, `ConfirmRound`, `RoundStatus`, `DownloadCorrection`)
  - `MonitoringHandler` (`Summary`, `List`, `Detail` — `HEAD` explicitly registered to return `404 NOT_FOUND`)
  - `SourceImportHandler` (`Preview` CSV-only `text/csv`, `Confirm`, `Status` — role gate runs BEFORE Content-Type & body size checks!)

- [ ] **Step 1: Write failing HTTP integration tests across the 4 test files**

Cover:
- `auth_test.go`: login success (`{token, user, expiresAt}`), invalid credentials (`401` uniform message), duplicate NIK with 2 matching passwords rejected (`401`), 3-tier login rate limits (`429` + `Retry-After`), fail-closed `503` when Redis down, `/me`, `/logout` revokes `jti` so next `/me` is `401`.
- `articles_feedback_test.go`: `GET /api/v1/articles` (with `storeSummary`), `GET /api/v1/articles/:id`, `GET /api/v1/feedback-options`, `GET/POST /api/v1/articles/:id/feedback` (strict 9-key JSON body, submit rate limit, `409 FEEDBACK_EXISTS`/`SOURCE_CHANGED`/`REVIEW_REQUIRED`).
- `progressive_test.go`: all 5 `/api/v1/feedback-exports/progressive/*` routes, `201` XLSX/ZIP headers (`Content-Disposition`, `X-Export-{Count,Editable-Count,Operator-Count,Part-Count}`), `422` rejected XLSX (`X-Feedback-Result: rejected`), `429 FILE_PROCESSING_BUSY` (`Retry-After: 5`), removed v1 routes (`/api/v1/feedback-exports`) return `404 NOT_FOUND`.
- `monitoring_source_import_test.go`:
  - `HEAD /api/v1/monitoring/summary|articles|articles/:id` -> `404`.
  - Role `3` on monitoring & source-import -> `403 ACCESS_DENIED` with **0** Sheets read calls and **0** CSV parser calls (even with oversized/invalid body!).
  - `POST /api/v1/source-import/preview` rejects `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` with `400 INVALID_REQUEST`, accepts `text/csv`, redacts `Total Unrealized Sales`, `confirm` & `status` return exact schemas.

- [ ] **Step 2: Run tests to verify RED**

Run:
```bash
cd backend && go test ./internal/handler
```
Expected: FAIL.

- [ ] **Step 3: Implement all 8 handler files in `backend/internal/handler/`**

Ensure every route checks `Content-Type` strictly (`application/json` for JSON routes, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` for `/progressive/validate`, `text/csv` or `application/csv` for `/source-import/preview`), validates UUID v4 params (`uuid.Parse` + `u.Version() == 4`), and enforces body size limits (`cfg.JSONBodyLimitBytes` for JSON, `2 MiB` for file uploads).

- [ ] **Step 4: Run tests & `go vet` to verify GREEN**

Run:
```bash
cd backend && go test -race -v ./... && go vet ./...
```
Expected: PASS across all packages.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 15 selectively**

Run:
```bash
git add backend/internal/handler docs/memory.md
git commit -m "feat(backend): add Fiber v3 HTTP handlers for all /api/v1 endpoints"
```

---

### Task 16: Opt-In OpenAPI/Swagger (`internal/apidocs`), `cmd/api/main.go`, & Multi-Stage `backend/Dockerfile`

**Files:**
- Create: `backend/internal/apidocs/openapi.yaml`, `backend/internal/apidocs/apidocs.go`, `backend/internal/apidocs/apidocs_test.go`
- Create: `backend/cmd/api/main.go`
- Create: `backend/Dockerfile`, `backend/.dockerignore`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: All `internal/*` packages
- Produces:
  - `apidocs.Register(app *fiber.App)` serving `/openapi.yaml` & `/docs` only when `cfg.EnableSwagger == true`
  - Compiled binary `backend/cmd/api` with graceful shutdown (`SIGINT`/`SIGTERM`, 10s timeout)
  - Hardened multi-stage `backend/Dockerfile` (`golang:1.27-alpine` -> `alpine:3.21`, non-root `appuser` UID `10001`, `EXPOSE 8080`)

- [ ] **Step 1: Write failing test in `backend/internal/apidocs/apidocs_test.go`**

Test that when registered:
- `GET /openapi.yaml` returns `200`, `Cache-Control: no-store`, `openapi: 3.1.0`, `version: 1.0.0`, and contains all `/api/v1/` paths (and ZERO legacy v1 `/feedback-exports/{exportId}` paths).
- `GET /docs` returns `200`, `Cache-Control: no-store`, `swagger-ui-dist@5.36.0`, SRI `integrity="sha384-..."`, `crossorigin="anonymous"`, `persistAuthorization: false`.

- [ ] **Step 2: Run test to verify RED**

Run:
```bash
cd backend && go test ./internal/apidocs
```
Expected: FAIL.

- [ ] **Step 3: Create `openapi.yaml`, `apidocs.go`, `cmd/api/main.go`, `backend/Dockerfile`, and `backend/.dockerignore`**

`backend/Dockerfile`:
```dockerfile
FROM golang:1.27-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /bucket-api ./cmd/api

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
    && adduser -D -H -u 10001 appuser
WORKDIR /app
COPY --from=builder /bucket-api /app/bucket-api
USER appuser
EXPOSE 8080
ENTRYPOINT ["/app/bucket-api"]
```

In `backend/cmd/api/main.go`:
- Configure Fiber v3 with `TrustProxy` / `TrustProxyConfig` conditionally from `cfg.TrustedProxyList()`, `BodyLimit: 2*1024*1024 + 64*1024` (allowing exact `2 MiB` raw upload to reach handler size guard returning `413 PAYLOAD_TOO_LARGE`), `ErrorHandler` returning `handler.SendError` (mapping `fiber.StatusRequestEntityTooLarge` -> `PAYLOAD_TOO_LARGE`, unknown errors -> `INTERNAL_ERROR` without leaking internals).
- Register middleware: `recover.New()`, `helmet.New(helmet.Config{XFrameOptions: "DENY"})`, `middleware.RequestID()`, `middleware.NoStore()`, `middleware.CORS(cfg)`, `middleware.APIIPRateLimit(cfg, store)`.
- Register `/`, `/healthz`, `/readyz`, optional `apidocs.Register(app)` when `cfg.EnableSwagger`, and `/api/v1` route groups + fallback `404 NOT_FOUND`.
- Start `syncSvc.Start(rootCtx)` in background, listen on `fmt.Sprintf(":%d", cfg.Port)`, handle `SIGINT`/`SIGTERM` by shutting down Fiber (`10s` timeout), cancelling `rootCtx`, awaiting `syncSvc.Wait()`, and closing Redis.

- [ ] **Step 4: Run full backend test suite, `go vet`, and `go build`**

Run:
```bash
cd backend && go test -race -count=1 ./... && go vet ./... && go build -trimpath -ldflags="-s -w" -o /tmp/bucket-api ./cmd/api && rm -f /tmp/bucket-api
```
Expected: All Go packages PASS with `-race`, 0 vet warnings, binary builds cleanly.

- [ ] **Step 5: Update `docs/memory.md` and commit Task 16 selectively**

Run:
```bash
git add backend/internal/apidocs backend/cmd/api backend/Dockerfile backend/.dockerignore docs/memory.md
git commit -m "feat(backend): wire Fiber v3 entrypoint, opt-in OpenAPI docs, and multi-stage Dockerfile"
```

---

### Task 17: Frontend Cleanup (Remove Excel v1 Legacy Fallback & Enforce CSV-Only Source Import)

**Files:**
- Modify: `frontend/src/auth/session.ts`
- Modify: `frontend/src/auth/auth-provider.tsx`
- Modify: `frontend/src/feedback/import-api.ts`
- Modify: `frontend/src/feedback/feedback-import-dialog.tsx`
- Modify: `frontend/src/source-import/source-import-panel.tsx`
- Modify: `frontend/test/session.test.ts`
- Modify: `frontend/test/feedback-import.test.ts`
- Modify: `frontend/test/source-import.test.ts`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `shadcn` MCP + `shadcn` skill + `docs/llms.txt`; `/api/v1` backend contract (Progressive v2 only, Source Import CSV-only)
- Produces: Clean frontend SPA with zero legacy v1 Excel fallback code and CSV-only Source Import upload, passing all typecheck, lint, test, and build checks

- [ ] **Step 1: Consult `shadcn` MCP / skill and inspect exact legacy references**

Run:
```bash
grep -rnE "LEGACY_TEMPLATE|feedbackFile\(|feedbackFileStatus|StoredLegacyOperation|X-Feedback-Legacy|spreadsheetml" frontend/src/ frontend/test/
```
(Also run `shadcn` MCP checklist before editing `feedback-import-dialog.tsx` and `source-import-panel.tsx`, preserving all `shadcn/ui` components and `rounded-full` buttons.)

- [ ] **Step 2: Clean Excel v1 legacy fallback from `auth/` and `feedback/`**

- `frontend/src/auth/session.ts` & `auth-provider.tsx`:
  - Remove `FeedbackFileResponse`, `FEEDBACK_FILE_PATHS`, `feedbackFile()`, `feedbackFileStatus()`, `X-Feedback-Legacy-Export-Id`, `LEGACY_TEMPLATE` branch, and `legacyExportId` from `ProgressiveFeedbackFileResponse` (`kind: "json" | "file"`, `status: 200 | 201 | 422`).
- `frontend/src/feedback/import-api.ts`:
  - Remove `ExportFile`, `ImportPreview`, `ImportReceipt`, `ImportStatus`, `parseExportFile`, `parseImportPreview`, `parseImportReceipt`, `parseImportStatus`, `downloadFeedbackBlob`, `StoredLegacyOperation`, `LEGACY_POINTER_PREFIX`, `LEGACY_AMBIGUITY_PREFIX`.
  - Simplify `StoredImportOperation` to `StoredProgressiveOperation` only and simplify `recoverStoredOperation` to call `getProgressiveStatus` only.
- `frontend/src/feedback/feedback-import-dialog.tsx`:
  - Remove `feedbackFile`/`feedbackFileStatus` usage and `LEGACY_TEMPLATE` fallback states/handlers while preserving every Progressive v2 state, preview table, correction download, uncertain lock, keyboard focus, and `rounded-full` shadcn controls.

- [ ] **Step 3: Lock Admin Source Import frontend to CSV UTF-8 only**

- `frontend/src/auth/session.ts` (`sourceImportPreview`): send `Content-Type: text/csv; charset=utf-8` (reject non-CSV MIME/extension before upload).
- `frontend/src/source-import/source-import-panel.tsx`: change file input `accept=".csv,text/csv"`, update dropzone/helper copy (using `copywriting` skill standards — clear, direct Indonesian) to refer only to `.csv` UTF-8 + `template-sumber.csv` (remove `.xlsx` / Excel references).

- [ ] **Step 4: Update frontend tests and run full frontend verification suite**

Update `frontend/test/{session.test.ts,feedback-import.test.ts,source-import.test.ts}` to remove v1 legacy cases and assert CSV-only enforcement on Source Import.

Run:
```bash
cd frontend && npm run typecheck && npm run lint && npm run test:auth && npm run test:articles && npm run test:feedback && npm run test:feedback-import && npm run test:monitoring && npm run test:source-import && npm run build
```
Expected: 0 typecheck errors, 0 lint errors, all 6 test suites PASS, `vite build` succeeds.

- [ ] **Step 5: Verify zero residual v1 legacy symbols, update `docs/memory.md`, and commit Task 17 selectively**

Run:
```bash
! grep -rnE "LEGACY_TEMPLATE|feedbackFileStatus|X-Feedback-Legacy|StoredLegacyOperation" frontend/src/ frontend/test/ && echo "FRONTEND_CLEAN"
git add frontend/src/auth/session.ts frontend/src/auth/auth-provider.tsx frontend/src/feedback/import-api.ts frontend/src/feedback/feedback-import-dialog.tsx frontend/src/source-import/source-import-panel.tsx frontend/test/session.test.ts frontend/test/feedback-import.test.ts frontend/test/source-import.test.ts docs/memory.md
git commit -m "refactor(frontend): remove Excel v1 legacy fallback and enforce CSV-only source import"
```

---

### Task 18: Root Docker Compose (Prod & Stg), `.env.example` Trio, Unified CI, & Final Verification

**Files:**
- Create: `docker-compose.yml`
- Create: `docker-compose.stg.yml`
- Create: `.env.example`
- Create: `backend/.env.example`
- Create: `frontend/.env.example`
- Create: `.github/workflows/ci.yml`
- Modify: `.gitignore`
- Modify: `docs/memory.md`

**Interfaces:**
- Consumes: `backend/Dockerfile`, `docs/system-design.md` §7–8, `komplain-web` Compose & CI conventions
- Produces: Production & staging Docker Compose stacks (`18084` / `18085`), env templates, unified CI workflow, and verified end-to-end repository ready for user review & final `v1.0.0` release approval

- [ ] **Step 1: Create root `docker-compose.yml` (Prod) and `docker-compose.stg.yml` (Stg)**

`docker-compose.yml`:
```yaml
services:
  bucket-redis:
    image: redis:8.6-alpine
    container_name: bucket-redis
    restart: unless-stopped
    mem_limit: 1g
    environment:
      REDIS_PASSWORD: "${REDIS_PASSWORD:-}"
    command:
      - sh
      - -c
      - |
        if [ -n "$$REDIS_PASSWORD" ]; then
          exec redis-server --appendonly yes --maxmemory 640mb --maxmemory-policy noeviction --requirepass "$$REDIS_PASSWORD"
        else
          exec redis-server --appendonly yes --maxmemory 640mb --maxmemory-policy noeviction
        fi
    volumes:
      - bucket_redis_data:/data
    networks:
      - default

  bucket-backend:
    build:
      context: ./backend
      dockerfile: Dockerfile
    container_name: bucket-backend
    restart: unless-stopped
    mem_limit: 768m
    env_file:
      - .env
    environment:
      GOMEMLIMIT: "576MiB"
    depends_on:
      - bucket-redis
    ports:
      - "127.0.0.1:${BACKEND_HOST_PORT:-18084}:8080"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    networks:
      - default
      - dokploy-network

networks:
  default: {}
  dokploy-network:
    external: true

volumes:
  bucket_redis_data:
```

`docker-compose.stg.yml`:
```yaml
services:
  bucket-redis-stg:
    image: redis:8.6-alpine
    container_name: bucket-redis-stg
    restart: unless-stopped
    mem_limit: 512m
    environment:
      REDIS_PASSWORD: "${REDIS_PASSWORD:-}"
    command:
      - sh
      - -c
      - |
        if [ -n "$$REDIS_PASSWORD" ]; then
          exec redis-server --appendonly yes --maxmemory 320mb --maxmemory-policy noeviction --requirepass "$$REDIS_PASSWORD"
        else
          exec redis-server --appendonly yes --maxmemory 320mb --maxmemory-policy noeviction
        fi
    volumes:
      - bucket_redis_stg_data:/data
    networks:
      - default

  bucket-backend-stg:
    build:
      context: ./backend
      dockerfile: Dockerfile
    container_name: bucket-backend-stg
    restart: unless-stopped
    mem_limit: 512m
    env_file:
      - .env
    environment:
      GOMEMLIMIT: "384MiB"
    depends_on:
      - bucket-redis-stg
    ports:
      - "127.0.0.1:${BACKEND_HOST_PORT:-18085}:8080"
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    networks:
      - default
      - dokploy-network

networks:
  default: {}
  dokploy-network:
    external: true

volumes:
  bucket_redis_stg_data:
```

- [ ] **Step 2: Create `.env.example`, `backend/.env.example`, `frontend/.env.example`, `.github/workflows/ci.yml`, and update `.gitignore`**

- Root `.env.example`: all variables from `docs/system-design.md` §7 with safe placeholder values (`change-me-...`, never real secrets), `REDIS_URL=redis://:CHANGE_ME@bucket-redis:6379/0`, `BACKEND_HOST_PORT=18084`, `REDIS_KEY_PREFIX=bucket-list:`.
- `backend/.env.example`: local `go run ./cmd/api` defaults (`APP_ENV=development`, `ALLOWED_ORIGIN=http://localhost:5173`, `REDIS_URL=redis://127.0.0.1:6379/0`, `ENABLE_SWAGGER=true`).
- `frontend/.env.example`: `VITE_API_BASE_URL=http://127.0.0.1:8080/api/v1` (with comment noting Compose ports `18084`/`18085`).
- `.github/workflows/ci.yml`:
  ```yaml
  name: CI

  on:
    push:
      branches: [main, stg]
    pull_request:
      branches: [main, stg]

  jobs:
    backend:
      runs-on: ubuntu-latest
      defaults:
        run:
          working-directory: backend
      steps:
        - uses: actions/checkout@v4
        - uses: actions/setup-go@v5
          with:
            go-version-file: backend/go.mod
            cache-dependency-path: backend/go.sum
        - run: go test -race -count=1 ./...
        - run: go vet ./...
        - run: go build -trimpath -ldflags="-s -w" ./cmd/api

    frontend:
      runs-on: ubuntu-latest
      defaults:
        run:
          working-directory: frontend
      steps:
        - uses: actions/checkout@v4
        - uses: actions/setup-node@v4
          with:
            node-version: "22"
            cache: npm
            cache-dependency-path: frontend/package-lock.json
        - run: npm ci
        - run: npm run typecheck
        - run: npm run lint
        - run: npm run test:auth
        - run: npm run test:articles
        - run: npm run test:feedback
        - run: npm run test:feedback-import
        - run: npm run test:monitoring
        - run: npm run test:source-import
        - run: npm run build
  ```
- `.gitignore`: ensure `.env`, `backend/.env`, `frontend/.env`, `backend/bucket-api` are ignored while `*.env.example` are tracked.

- [ ] **Step 3: Run complete end-to-end verification**

Run:
```bash
# 1. Backend full verification
(cd backend && go test -race -count=1 ./... && go vet ./... && go build -trimpath -ldflags="-s -w" -o /tmp/bucket-api ./cmd/api && rm -f /tmp/bucket-api)

# 2. Frontend full verification
(cd frontend && npm run typecheck && npm run lint && npm run test:auth && npm run test:articles && npm run test:feedback && npm run test:feedback-import && npm run test:monitoring && npm run test:source-import && npm run build)

# 3. Docker Compose validation (supports docker compose or podman compose)
if command -v docker >/dev/null 2>&1; then
  REDIS_PASSWORD=dummy docker compose -f docker-compose.yml config --quiet
  REDIS_PASSWORD=dummy docker compose -f docker-compose.stg.yml config --quiet
elif command -v podman-compose >/dev/null 2>&1; then
  REDIS_PASSWORD=dummy podman-compose -f docker-compose.yml config >/dev/null
  REDIS_PASSWORD=dummy podman-compose -f docker-compose.stg.yml config >/dev/null
fi

# 4. Skills & git hygiene check
for s in copywriting golang-backend-development shadcn tailwind-v4-shadcn vercel-react-best-practices; do
  test -f ".agents/skills/$s/SKILL.md" && test -f "$HOME/.agents/skills/$s/SKILL.md" && test -f "$HOME/.gemini/antigravity-cli/skills/$s/SKILL.md" || exit 1
done
git diff --check
```
Expected: All 4 checks exit `0` with zero failures.

- [ ] **Step 4: Update `docs/memory.md` (`completed` — awaiting user approval for `v1.0.0` release bump/tag) and commit Task 18 selectively**

Record exact test counts, build output, and next step (staging UAT with real Redis + Google Sheets, then user approval for `frontend/package.json` & `frontend/package-lock.json` bump `0.0.1 -> 1.0.0` + annotated tag `v1.0.0` — **DO NOT** bump/tag/push/deploy automatically).

Run:
```bash
git add docker-compose.yml docker-compose.stg.yml .env.example backend/.env.example frontend/.env.example .github/workflows/ci.yml .gitignore docs/memory.md
git commit -m "chore: add Go+Redis docker-compose prod/stg, env templates, and unified CI"
```
Expected: Clean working tree on `feat/golang-backend-rewrite-v1.0.0` with 18 atomic commits.
