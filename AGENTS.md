# Project Agent Guidelines — Feedback Bucket List (`bucket-list`)

## Purpose and Scope

These guidelines apply to the **`bucket-list`** repository (Portal Feedback Bucket List — Store Article Follow-Up, Conditional Online Feedback, Progressive Offline Excel Feedback v2, Cross-Store Read-Only Batch Monitoring, & Admin CSV Source Import), diselaraskan dengan standar arsitektur **`retur-app`**, **`packing-app`**, dan **`komplain-web`**.

- **Delivery Priority:** **Ship working, verifiable increments first, optimize later.** Jaga kesederhanaan operasional (1 binary Go backend + 1 Redis + 1 frontend SPA) tanpa abstraksi spekulatif atau container worker terpisah yang tidak perlu.
- Treat the repository and `docs/` specs ([prd.md](docs/prd.md), [system-design.md](docs/system-design.md), [security-design.md](docs/security-design.md), `docs/superpowers/specs/`) as the source of truth.
- **Strict Git Rule:** **DO NOT use `git worktree`** under any circumstances (`don't use git worktree`).

## 1. Project Discovery & Session Initialization

At the beginning of every session:

1. Read `docs/memory.md` (atau `docs/MEMORY.md` sebelum migrasi penamaan selesai) first before planning or coding. Create `docs/memory.md` immediately if missing.
2. Inspect `backend/go.mod` (atau `backend/package.json` sebelum migrasi Go), `frontend/package.json`, `docker-compose.yml`, `docker-compose.stg.yml`, dan `.env.example` to verify installed versions and active config.
3. Check `git status` before editing. Never overwrite or revert unrelated user changes.

## 2. Mandatory MCP & Skills Usage

- **Context7 MCP (`context7`):** Mandatory before writing version-sensitive code for **Go Fiber v3 (`github.com/gofiber/fiber/v3`)**, **`go-redis/v9`**, **`golang-jwt/jwt/v5`**, **`google.golang.org/api`**, **`github.com/xuri/excelize/v2`**, atau **`@tanstack/react-table`**.
- **shadcn MCP & `shadcn` Skill:** Wajib digunakan pada setiap pengerjaan frontend (`shadcn/ui`, `tailwind-v4-shadcn`).
- **Playwright MCP (`playwright`):** Use for end-to-end flow verification on the frontend when available.
- **Frontend Docs:** Consult `docs/llms.txt` as the primary frontend documentation reference.
- **Relevant Project & Global Skills:** Gunakan skill yang relevan di `.agents/skills/` dan global (`golang-backend-development`, `shadcn`, `tailwind-v4-shadcn`, `vercel-react-best-practices`, `copywriting`, serta `brainstorming`, `writing-plans`, `security-and-hardening` saat mengubah arsitektur inti, writer, import, atau kontrol keamanan).

## 3. Backend Rules (Go 1.27+ + Go Fiber v3 + Redis 8.6)

- **Single Monolithic Binary:** One Go binary (`backend/cmd/api/main.go`) handling Auth, Master Auth Periodic Sync (`user`, `role`, `store`), Bucket/Options Hybrid TTL Cache (`singleflight`), Store Articles & Online Feedback, Gated Atomic Sheets Writer + Audit Journal, Offline Feedback Excel Progressive v2 (`excelize/v2` + `archive/zip`), Cross-Store Read-Only Monitoring Batch (Role `1`/`2`), dan Admin Source Import CSV-only (`encoding/csv`).
- **API Versioning:** All application endpoints MUST live under `/api/v1` (except `/`, `/healthz`, `/readyz`, and opt-in `/docs` / `/openapi.yaml` via `ENABLE_SWAGGER=true`). Jalur Offline Feedback Excel v1 legacy dihapus; hanya Progressive v2 yang didukung.
- **Google Credentials & Sheet Config:** Load `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` (normalize escaped `\n`), `AUTH_SPREADSHEET_ID`, `BUCKET_SPREADSHEET_ID`, `SHEETS_TIMEOUT`, `BUSINESS_TIMEZONE`, dan seluruh nama tab sheet (`SHEET_NAME_AUTH`, `SHEET_NAME_ROLE`, `SHEET_NAME_STORE`, `SHEET_NAME_BUCKET_DATA`, `SHEET_NAME_BUCKET_INPUT`, `SHEET_NAME_BUCKET_TP`, `SHEET_NAME_BUCKET_REASON`, `SHEET_NAME_BUCKET_AUDIT`) strictly from `.env` via `internal/config`. Never hardcode spreadsheet IDs, tab names, or require a mounted `service-account.json` file.
- **AppSheet Schema Compatibility & Sheets Safety:**
  - Pertahankan persis nama sheet, kapitalisasi, spasi, urutan 20 kolom `Bucket List Data`, relasi `Bucket List Input.id` ↔ `Bucket List Data.Key Unique`, dan makna `Status Download` (kosong = wajib feedback, `NO` = selesai). Jangan menambah kolom teknis ke sheet existing tanpa persetujuan pemilik.
  - Lindungi seluruh penulisan sel ke Google Sheets dari formula injection (`ValueInputOption("RAW")` + guard literal untuk awalan `=`, `+`, `-`, `@`, `\t`, `\r`).
  - Semua mutasi feedback (online & confirm Progressive v2) wajib melalui **Gated Atomic Sheets Writer** (`PREPARED` journal → single `batchUpdate` `retry: false` → `COMMITTED` + read-back verification + `InspectMany`, fail-closed `503 WRITE_UNCONFIRMED` tanpa auto-retry).
  - Admin Source Import wajib **CSV UTF-8 saja** (`encoding/csv`), memetakan 12 header sumber, menolak sel kosong/celah pada `A:A`, dan menulis 20 kolom terjangkar ke kolom `A` dengan reservasi `Key D` & read-back verification.
- **Offline Feedback Excel Progressive v2 & Concurrency:**
  - Wajib jalankan ZIP security preflight (`archive/zip`, anti zip-bomb, XXE/DTD, macro, external links, path traversal) sebelum `excelize.OpenReader`.
  - Gunakan bounded concurrency semaphore (`429 FILE_PROCESSING_BUSY` + `Retry-After: 5` saat penuh), streaming row iterator (`f.Rows`), single `batchGet` 4 sheet, dan Redis `TxPipeline` untuk snapshot/part/reservasi.
- **Redis Config & Hybrid Sync:** Connect via `REDIS_URL` (`redis.ParseURL`), prefix setiap key dengan `REDIS_KEY_PREFIX` (default `bucket-list:`) via helper `cfg.RedisKey(...)` (escape `%` dan `:` pada segmen dinamis). Jalankan background periodic sync dengan lease lock TTL-bounded khusus untuk **Master Auth** (`REDIS_SYNC_INTERVAL < REDIS_TTL_MASTER`), serta on-demand TTL cache + `singleflight` untuk `Bucket List Data/Input` (`REDIS_TTL_BUCKET`, default `30s`) dan `TP/Reason` (`REDIS_TTL_OPTIONS`, default `5m`) dengan invalidasi instan pasca-commit.
- **Fiber Context Safety:** Never pass `fiber.Ctx` into goroutines. Always extract `c.Context()` and request values before async execution.
- **Hybrid Password (Sheet) & Hashed Cache (Redis):** Dukung `bcrypt` (`$2a$`, `$2b$`, `$2y$`) dan baris *plain-text* existing di sheet `user`, namun SELALU hash *plain-text* menjadi `$hmac-sha256$<hex>` (`AUTH_HMAC_KEY` atau domain-separated `JWT_SECRET` + `lower(trim(user)) + "\x00" + password`) saat sync sebelum ditulis ke Redis. Pertahankan aturan NIK duplikat (hanya tepat 1 akun cocok password yang boleh login) dan validasi referensi `role_id`/`store` per-user. Always tag password fields `json:"-"`.
- **JWT & Live Session Validation:** Terbitkan JWT HS256 (`jti` + `pv`), revokasi `jti` di Redis saat logout, dan live-revalidate ke `master:auth` di Redis pada setiap request terautentikasi (fail-closed `503` jika Redis/cache belum siap). Terapkan 3-tier fail-closed login rate limiting + API/submit/file rate limiting di Redis.
- **RBAC Isolation:** Endpoint Store & Offline Feedback terkunci ketat ke `storeCode` dari JWT claims. Monitoring Batch dan Admin Source Import hanya mengizinkan Role `1` dan `2` (dan untuk Source Import, role gate berjalan sebelum body parser).
- **Verification:** Run `go test -race ./...`, `go vet ./...`, and `go build ./cmd/api` inside `backend/` before completing backend tasks.

## 4. Frontend Rules (Vite + React + Tailwind CSS v4 + `shadcn/ui`)

- Lives in `frontend/` and deploys to Cloudflare Pages (termasuk dukungan embed Google Sites).
- **Mandatory Component & Style Rules:**
  - Untuk implementasi frontend, gunakan komponen **`shadcn/ui`** dan **tombol rounded** (`rounded-full` / `rounded-xl`).
  - Setiap pengerjaan frontend **wajib** menggunakan **`shadcn` MCP** dan **`shadcn` skill**, serta merujuk dokumentasi frontend di **`docs/llms.txt`**.
  - Pertahankan tabel DataTable lokal berbasis `@tanstack/react-table` (`9.3.1`).
- **API Integration:** Gunakan `VITE_API_BASE_URL` menargetkan `/api/v1/...`. Pertahankan strict response decoding, input validation, `sessionStorage` token (bukan `localStorage` atau token di URL), responsivitas, dan aksesibilitas keyboard.
- **Cloudflare Pages Headers:** Preserve `frontend/public/_headers` (termasuk kebijakan CSP & `frame-ancestors` untuk embed Google Sites).
- **Verification:** Run `npm run typecheck`, `npm run lint`, seluruh script `npm run test:*`, dan `npm run build` inside `frontend/` (plus Playwright E2E when relevant) before completing frontend tasks.

## 5. Persistent Project Memory (`docs/memory.md`)

- Update `docs/memory.md` when starting a plan (`in_progress`) and after every completed task or phase milestone with: status (`completed`/`partial`/`blocked`), files created/modified, key decisions, exact validation results, and next recommended action.
- **Never** store passwords, JWT secrets, `AUTH_HMAC_KEY`, `REDIS_PASSWORD`, `REDIS_URL` credentials, or `GOOGLE_PRIVATE_KEY` contents in `docs/memory.md`.
- Only the main orchestrator updates `docs/memory.md`; subagents report changes back concisely.

## 6. Mandatory Implementation Plan, Commit, and Release Rules

- **Task 1 — Dedicated Branch:** Every implementation plan MUST start with Task 1 creating a dedicated Git branch (NEVER use `git worktree`), verifying baseline state, preserving unrelated local changes, and recording base SHA, branch name, current version, bump type (`patch`/`minor`/`major`), target version, and target tag `vX.Y.Z` in the plan and `docs/memory.md`.
- **Task 2 — Align Docs & PRD:** Review and synchronize `docs/prd.md`, `docs/system-design.md`, `docs/security-design.md`, `AGENTS.md`, and `docs/memory.md` before code implementation tasks begin.
- **Commit Every Task:** Every task in the plan MUST end with an explicit `git commit` staging ONLY the files modified/created/deleted by that task (never `git add -A` or `git add .`).
- **Versioning & Release:** One target version per plan (baseline pertama `v1.0.0`). Bump `frontend/package.json` & `frontend/package-lock.json` dan buat commit rilis + annotated tag lokal hanya pada tahap rilis akhir setelah seluruh validasi lulus dan mendapat persetujuan user. Jangan bump per task/commit, dan jangan push atau deploy tanpa instruksi eksplisit user.
