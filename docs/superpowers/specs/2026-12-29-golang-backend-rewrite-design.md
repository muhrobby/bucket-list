# Design Specification — Rewrite Backend `bucket-list` ke Go Fiber v3 & Penyelarasan Standar

**Tanggal:** 2026-12-29
**Status:** Draft untuk Review User
**Target Baseline Rilis:** `v1.0.0` (SemVer `major` dari `0.0.1` saat rilis akhir)
**Referensi Standar:** `retur-app`, `packing-app`, `komplain-web`

---

## 1. Tujuan & Lingkup

Melakukan rewrite penuh backend `bucket-list` dari Node.js 22 + Express 5 + `exceljs`/`jszip`/`yauzl` menjadi **Pragmatic Monolith Go 1.27.5 + Fiber v3.8 + Redis 8.6** yang seragam secara arsitektur, keamanan, kontrak `/api/v1`, dokumentasi, deployment Docker/Dokploy, CI, dan pemasangan skills dengan proyek `retur-app`, `packing-app`, dan `komplain-web`.

### Termasuk dalam Lingkup
1. **Rewrite Backend ke Go Fiber v3** (`backend/cmd/api` + `backend/internal/*`) dengan seluruh fitur aktif:
   - Auth & Session (Hybrid password `bcrypt` + `$hmac-sha256$` di Redis, JWT HS256 `jti`/`pv`, revokasi logout, live revalidation, 3-tier fail-closed rate limit).
   - Store Articles (`GET /api/v1/articles`, `GET /api/v1/articles/:id`, termasuk `storeSummary`, `batches`, pagination & filter).
   - Online Feedback (`GET /api/v1/feedback-options`, `GET/POST /api/v1/articles/:id/feedback`) dengan Gated Atomic Sheets Writer + Audit Journal (`PREPARED` → single `batchUpdate` → `COMMITTED` + read-back verification).
   - Offline Feedback Excel **Progressive v2 saja** (`/api/v1/feedback-exports/progressive/*`) menggunakan `github.com/xuri/excelize/v2` + `archive/zip` dengan 5 optimasi performa & memori Go.
   - Cross-Store Read-Only Monitoring Batch (`/api/v1/monitoring/*`, Role `1`/`2`).
   - Admin Source Import **CSV-only** (`/api/v1/source-import/*`, Role `1`/`2`, Go stdlib `encoding/csv`, append terjangkar ke `A:A`, 4-phase status).
   - Probes `/`, `/healthz`, `/readyz`, serta opt-in OpenAPI 3.1.0 & Swagger UI (`/docs`, `/openapi.yaml` saat `ENABLE_SWAGGER=true`).
2. **Frontend Minimal Cleanup:**
   - Menghapus fallback Offline Feedback Excel v1 legacy (`LEGACY_TEMPLATE`, `feedbackFile`, `feedbackFileStatus`).
   - Mengunci upload Admin Source Import di frontend ke CSV UTF-8 (`.csv`, `text/csv`).
   - Mempertahankan utuh `VITE_API_BASE_URL`, `/api/v1/...`, `shadcn/ui` + tombol rounded, TanStack Table `9.3.1`, dan `frontend/public/_headers` (Google Sites embed).
3. **Penyelarasan Dokumentasi:**
   - `docs/prd.md` (diperbarui untuk backend Go, Progressive v2 only, Source Import CSV-only).
   - `docs/system-design.md` (baru, seragam dengan 3 repo referensi).
   - `docs/security-design.md` (baru, seragam dengan 3 repo referensi).
   - `docs/memory.md` (standardisasi dari `docs/MEMORY.md` ke lowercase dengan arsip riwayat penting).
   - `AGENTS.md` (diselaraskan ke standar Go Fiber v3 + Redis 8.6 + `shadcn/ui` + SemVer release).
4. **Deployment & CI:**
   - Root `docker-compose.yml` (Prod, port `18084`) & `docker-compose.stg.yml` (Staging terisolasi, port `18085`), multi-stage `backend/Dockerfile` (`alpine:3.21` non-root UID `10001`), `redis:8.6-alpine`, `GOMEMLIMIT`, `no-new-privileges:true`, `cap_drop: [ALL]`, `dokploy-network`.
   - Unified `.env.example` (root), `backend/.env.example`, `frontend/.env.example`.
   - `.github/workflows/ci.yml` (job `backend` Go + job `frontend` Node).
5. **Pemasangan Skills (Project-Local, Global, & Antigravity CLI):**
   - Project-local `bucket-list/.agents/skills/` + `skills-lock.json`: `copywriting`, `golang-backend-development`, `shadcn`, `tailwind-v4-shadcn`, `vercel-react-best-practices`.
   - Global `~/.agents/skills/` & Antigravity CLI `~/.gemini/antigravity-cli/skills/`: melengkapi `tailwind-v4-shadcn` agar ke-5 skill tersedia seragam di lokal, global, dan CLI.

### Di Luar Lingkup (Non-Goals)
- Jalur Offline Feedback Excel v1 legacy (`/api/v1/feedback-exports`, `/:exportId/validate|confirm|status`, `409 LEGACY_TEMPLATE`) — **dihapus**.
- Dukungan upload XLSX pada Admin Source Import — **dihapus** (hanya CSV UTF-8).
- PWA `/version.json` update banner & release scripts ala mobile PWA `retur-app`/`packing-app` — tidak ditambahkan pada rewrite ini.
- Perubahan skema/header/nama sheet Google Sheets atau penghapusan kompatibilitas AppSheet.
- Redesign UI frontend yang tidak terkait pembersihan v1 legacy / CSV-only source import.

---

## 2. Arsitektur Paket Go & Konfigurasi

### 2.1 Struktur Paket (`backend/`)
Module: `bucket-list/backend` (`go 1.27.5`), dependensi inti:
- `github.com/gofiber/fiber/v3` (`v3.8.0`)
- `github.com/redis/go-redis/v9` (`v9.24.1`) & `github.com/alicebob/miniredis/v2` (`v2.41.0`)
- `github.com/golang-jwt/jwt/v5` (`v5.4.0`)
- `github.com/google/uuid` (`v1.6.0`)
- `github.com/joho/godotenv` (`v1.5.1`)
- `github.com/xuri/excelize/v2` (versi terbaru terverifikasi via Context7/Go proxy)
- `golang.org/x/crypto`, `golang.org/x/oauth2`, `golang.org/x/sync`, `google.golang.org/api`

```text
backend/
├── cmd/api/main.go               # Fiber v3 bootstrap, helmet/CORS, trusted proxy, ErrorHandler, graceful shutdown
├── Dockerfile                    # golang:1.27-alpine -> alpine:3.21 (non-root appuser UID 10001)
├── .dockerignore
├── .env.example
├── go.mod / go.sum
└── internal/
    ├── config/                   # Load & strict validation env vars + cfg.RedisKey(...)
    ├── model/                    # Domain structs, API DTOs, public fault catalog (json:"-" for passwords)
    ├── auth/                     # Hybrid bcrypt/$hmac-sha256$, DummyVerifyPassword, PasswordVersion, JWT HS256 (jti+pv)
    ├── google/                   # Google Sheets v4 clients (auth readonly + bucket rw), SafeCellValue, batchGet/batchUpdate
    ├── storage/                  # go-redis/v9: master auth, TTL cache, atomic Lua locks, 3-tier rate limit, progressive & source-import stores (TxPipeline)
    ├── sync/                     # Periodic background syncer khusus Master Auth (bootstrap retry 10s + lease lock 90s + empty-snapshot guard)
    ├── domain/                   # Bucket source parser/grouping, sourceVersion, articles, feedback options/validation, monitoring, gated atomic writer + audit journal, progressive orchestration, source import service
    ├── excel/                    # ZIP security preflight (archive/zip), Progressive v2 XLSX generator & streaming parser (excelize/v2), CSV UTF-8 source parser (encoding/csv), bounded semaphore
    ├── middleware/               # RequestID, CORS exact-origin + Expose-Headers, RequireAuth (JWT + jti + live revalidation), RequireAdminRole, RateLimit
    ├── handler/                  # HTTP handlers: health, auth, articles, feedback, progressive, monitoring, source_import, response
    └── apidocs/                  # OpenAPI 3.1.0 YAML + opt-in Swagger UI (SRI pinned)
```

### 2.2 Standar Environment Variables
Diselaraskan dengan `retur-app`, `packing-app`, dan `komplain-web`:

| Grup | Variabel | Default / Catatan |
|---|---|---|
| **Server & Security** | `APP_ENV`, `PORT`, `BACKEND_HOST_PORT`, `JWT_SECRET`, `AUTH_HMAC_KEY`, `JWT_TTL`, `ALLOWED_ORIGIN`, `TRUSTED_PROXIES`, `ENABLE_SWAGGER`, `BUSINESS_TIMEZONE`, `FILE_JOB_MAX_CONCURRENCY` | `PORT=8080`, `BACKEND_HOST_PORT=18084` (prod) / `18085` (stg), `JWT_SECRET >= 32` char, `JWT_TTL=8h`, `ENABLE_SWAGGER=false`, `BUSINESS_TIMEZONE=Asia/Jakarta`, `FILE_JOB_MAX_CONCURRENCY=3` |
| **Redis** | `REDIS_URL`, `REDIS_PASSWORD`, `REDIS_KEY_PREFIX`, `REDIS_TTL_MASTER`, `REDIS_SYNC_INTERVAL`, `REDIS_TTL_BUCKET`, `REDIS_TTL_OPTIONS`, `REDIS_TTL_LOGIN_FAIL` | `REDIS_KEY_PREFIX=bucket-list:` (prod) / `bucket-list:stg:` (stg), `REDIS_TTL_MASTER=15m`, `REDIS_SYNC_INTERVAL=5m` (`< REDIS_TTL_MASTER`), `REDIS_TTL_BUCKET=30s`, `REDIS_TTL_OPTIONS=5m`, `REDIS_TTL_LOGIN_FAIL=15m` |
| **Google Service Account** | `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `SHEETS_TIMEOUT` | Langsung via ENV (tanpa file JSON); `\n` dinormalisasi; `SHEETS_TIMEOUT=15s` |
| **Auth Spreadsheet** | `AUTH_SPREADSHEET_ID`, `SHEET_NAME_AUTH`, `SHEET_NAME_ROLE`, `SHEET_NAME_STORE` | Default tab: `user`, `role`, `store`; 3 nama tab harus unik |
| **Bucket Spreadsheet** | `BUCKET_SPREADSHEET_ID`, `SHEET_NAME_BUCKET_DATA`, `SHEET_NAME_BUCKET_INPUT`, `SHEET_NAME_BUCKET_TP`, `SHEET_NAME_BUCKET_REASON`, `SHEET_NAME_BUCKET_AUDIT` | Default tab: `Bucket List Data`, `Bucket List Input`, `TP`, `Reason`, `Bucket List Audit`; 5 nama tab harus unik |

---

## 3. Strategi Auth, Hybrid Sync/Cache, & Rate Limiting

### 3.1 Auth & Live Session Revalidation
- **Hybrid Password Cache:** `internal/sync` membaca sheet `user`, `role`, `store` secara periodik dengan distributed lease lock (`sync:lock`, TTL `90s`, renew `30s`) dan empty-snapshot guard. Baris password plaintext di-hash menjadi `$hmac-sha256$<hex>` (keyed oleh `AUTH_HMAC_KEY` atau domain-separated `JWT_SECRET`, per-user salted `lower(trim(user)) + "\x00" + password`) sebelum disimpan ke Redis; hash `bcrypt` (`$2a$`, `$2b$`, `$2y$`) dipertahankan apa adanya.
- **Duplicate NIK & Per-User Validation:** Saat login `{nik, password}`:
  - Evaluasi semua akun dengan NIK yang cocok secara constant-time (plus `DummyVerifyPassword` saat tidak ketemu untuk pemerataan timing); login hanya sukses bila **tepat 1 akun** cocok password-nya.
  - Validasi `role_id` terhadap `role` dan `store` terhadap `store` dilakukan per-user agar baris non-store di spreadsheet auth bersama tidak merusak sync.
- **Drop-In JWT HS256 (`jti` + `pv`):**
  - Token berisi `sub` (`user.id`), `nik`, `name`, `role_id`, `store_code`, `store_name`, `jti` (UUID v4), `pv` (`PasswordVersion` 16-hex), `iat`, `exp`.
  - Response login tetap `{ "token": "<jwt>", "user": { "id", "nik", "name", "roleId", "storeCode", "storeName" }, "expiresAt": <epoch_ms> }` — 100% drop-in untuk `frontend/src/auth/session.ts`.
  - `POST /api/v1/auth/logout` mencabut `jti` di Redis (TTL sesuai sisa masa berlaku token) dan mengembalikan `204`.
  - `RequireAuth` memeriksa signature HS256 + `exp`, cek revokasi `jti` di Redis, dan live-revalidate terhadap `master:auth` di Redis (`role_id`, `store`, `pv`, keberadaan akun). Perubahan password/role/store atau penghapusan akun langsung menginvalidasi sesi pada request berikutnya (`401`/`403`). Kegagalan Redis/cache bersifat fail-closed (`503 SERVICE_UNAVAILABLE`).

### 3.2 Hybrid Cache & Anti-Stampede
- **Master Auth:** Background periodic sync (`REDIS_SYNC_INTERVAL < REDIS_TTL_MASTER`) + bootstrap retry `10s`. `/readyz` mensyaratkan Redis reachable dan Master Auth bootstrapped.
- **Bucket Source & Feedback Options:** On-demand Redis cache (`REDIS_TTL_BUCKET=30s`, `REDIS_TTL_OPTIONS=5m`) dibungkus `golang.org/x/sync/singleflight`. Perubahan dari AppSheet otomatis terlihat maksimal dalam 30 detik tanpa polling boros kuota saat jam sepi.
- **Fresh Read & Invalidation:** Semua mutasi (online feedback, progressive confirm, source import) melakukan fresh read langsung dari Google Sheets di dalam Redis lock dan langsung menghapus key cache `bucket-source` sesudah commit.

### 3.3 Rate Limiting (Redis Fail-Closed)
- **API IP Limiter:** Global sebelum body parser.
- **3-Tier Login Brute-Force Protection:** Per-IP, per-`NIK+IP`, dan per-`NIK` global (`REDIS_TTL_LOGIN_FAIL`), fail-closed `503` jika Redis error.
- **Submit Limiter:** Per-account (`actor.id`) dan per-group (`articleId`) pada `POST /api/v1/articles/:id/feedback`.
- **File Route Limiter:** Fixed `10/60s` per akun (`actor.id`) dan `20/60s` per toko (`storeCode`) pada route export/validate/confirm & source-import sebelum body parser.
- Setiap penolakan rate limit mengembalikan `429 RATE_LIMITED` dengan header `Retry-After`.

---

## 4. Kontrak API `/api/v1`, Domain Core, & Gated Atomic Sheets Writer

### 4.1 Daftar Endpoint Lengkap

| Method & Path | Guard | Respons & Kontrak |
|---|---|---|
| `GET /`, `GET /healthz` | Publik | `200 {"status":"ok"}` |
| `GET /readyz` | Publik | `200 {"status":"ready"}` atau `503` jika Redis / bootstrap auth belum siap |
| `GET /docs`, `GET /openapi.yaml` | Opt-in (`ENABLE_SWAGGER=true`) | Swagger UI (pinned + SRI SHA-384, `persistAuthorization: false`) & OpenAPI 3.1.0; `404` bila nonaktif |
| `POST /api/v1/auth/login` | Login 3-tier limiter, JSON strict | `200 {token, user, expiresAt}` |
| `GET /api/v1/auth/me` | `RequireAuth` | `200 {user, expiresAt}` |
| `POST /api/v1/auth/logout` | Bearer parse | `204 No Content` (revokasi `jti`) |
| `GET /api/v1/articles` | `RequireAuth` (scoped `storeCode`) | `200` daftar artikel berpaginasi + `batches` + `storeSummary: {total, done, pending, review}` |
| `GET /api/v1/articles/:id` | `RequireAuth` (scoped `storeCode`, no query) | `200` detail artikel + daftar occurrences |
| `GET /api/v1/feedback-options` | `RequireAuth` (no query) | `200` daftar `tpSlocs` & `reasons` |
| `GET /api/v1/articles/:id/feedback` | `RequireAuth` (scoped `storeCode`, no query) | `200` hasil feedback read-only |
| `POST /api/v1/articles/:id/feedback` | `RequireAuth`, submit limiters, JSON strict | `200` receipt feedback tersimpan |
| `POST /api/v1/feedback-exports/progressive` | `RequireAuth`, file limiters, JSON `{}` | `201` binary XLSX/ZIP + `X-Export-{Count,Editable-Count,Operator-Count,Part-Count}` |
| `POST /api/v1/feedback-exports/progressive/validate` | `RequireAuth`, file limiters, raw XLSX ≤ 2 MiB | `200` JSON preview / `422` binary XLSX koreksi (`X-Feedback-Result: rejected`) |
| `POST /api/v1/feedback-exports/progressive/operations/:previewId/confirm` | `RequireAuth`, file limiters, JSON `{}` | `200` JSON receipt (termasuk `correctionId` jika ada sisa) |
| `GET /api/v1/feedback-exports/progressive/operations/:previewId/status` | `RequireAuth` (owner-bound, read-only) | `200` status operasi dari `InspectMany` |
| `GET /api/v1/feedback-exports/progressive/corrections/:correctionId` | `RequireAuth` (owner-bound, read-only) | `200` binary XLSX/ZIP lanjutan (`409 WRITE_UNCONFIRMED` jika belum terbukti) |
| `GET /api/v1/monitoring/summary` | `RequireAuth` + Role `1`/`2` (`HEAD` → `404`) | `200` ringkasan progres per toko per batch |
| `GET /api/v1/monitoring/articles` | `RequireAuth` + Role `1`/`2` (`HEAD` → `404`) | `200` daftar artikel lintas toko berpaginasi + filter `q`/`status`/`store`/`batch` |
| `GET /api/v1/monitoring/articles/:id` | `RequireAuth` + Role `1`/`2` (`HEAD` → `404`) | `200` detail artikel & feedback read-only lintas toko |
| `POST /api/v1/source-import/preview` | `RequireAuth` + Role `1`/`2` (sebelum body parser), file limiters, raw `text/csv` | `200` preview baris baru/duplikat (`Total Unrealized Sales` dikosongkan di response) |
| `POST /api/v1/source-import/confirm` | `RequireAuth` + Role `1`/`2`, file limiters, JSON `{previewId}` | `200` receipt commit (duplikat semua → receipt tanpa write) |
| `GET /api/v1/source-import/operations/:previewId/status` | `RequireAuth` + Role `1`/`2` (owner-bound) | `200 {completedSteps, totalSteps: 4, phase, receipt}` |

Format error publik seragam di seluruh endpoint: `{"error": {"code": "<CODE>", "message": "<MESSAGE>"}}` dengan `Cache-Control: no-store`. Header CORS expose: `Retry-After, Content-Disposition, X-Export-Count, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result`.

### 4.2 Gated Atomic Sheets Writer + Audit Journal
Mempertahankan jaminan integritas penuh dari `feedback-writer.js`:
1. **Redis Writer Gate (atomic Lua `AcquireLock`/`ReleaseLock`):** Satu penulis spreadsheet aktif dalam satu waktu (`409 WRITE_BUSY` bila terkunci).
2. **Validasi Plan & Preflight Ukuran:** Maks. 100 grup artikel, 500 baris sumber, dan estimasi payload JSON `batchUpdate` ≤ 1 MiB sebelum menulis baris `PREPARED` apa pun (`400 BATCH_LIMIT_EXCEEDED`).
3. **2-Phase Audit Journal:**
   - Cek audit journal; tolak bila ada entry unresolved asing (`503 WRITE_UNCONFIRMED`). Jika replay untuk operasi yang sama terbukti `COMMITTED`, kembalikan receipt asli tanpa write ulang.
   - Tulis N baris audit `PREPARED` (`${operationId}:${index}`) dalam 1 batch journal-only.
   - Eksekusi **satu** `spreadsheets.batchUpdate` (`retry: false`): append N baris `Bucket List Input` + update 2 kolom (`Status = Done`, `Status Download = NO`) pada seluruh baris `Bucket List Data` + update audit → `COMMITTED`.
4. **Read-Back Verification & `InspectMany`:** Verifikasi read-back semua sel Input (20 sel), Data (`ID`+`Done`+`NO`+`sourceVersion`), dan Audit. Ketidakcocokan atau timeout menghasilkan `503 WRITE_UNCONFIRMED` (fail-closed, **tanpa auto-retry**). `InspectMany` bersifat read-only (tanpa acquire lock/write).

---

## 5. Offline Feedback Excel Progressive v2 (Optimized) & Admin Source Import (CSV-Only)

### 5.1 Offline Feedback Excel Progressive v2 (`internal/excel/`)
- **ZIP Security Preflight (`archive/zip`):** Sebelum `excelize.OpenReader`, lakukan streaming preflight pada upload raw XLSX (≤ 2 MiB, deadline 5 dtk): maks. 256 entry, maks. 4 MiB/entry, maks. 16 MiB total dekompresi aktual; tolak entry terenkripsi, kompresi non-Store/Deflate, ZIP64, path traversal, macro (`vbaProject`), `embeddings/`, `externalLinks/`, `media/`, `activeX/`, `<!DOCTYPE`/`<!ENTITY`, dan `TargetMode="External"`; wajib ada `[Content_Types].xml` & `xl/workbook.xml` non-macro.
- **Workbook Template v2 (`excelize/v2`):**
  - Sheet `Feedback`: header literal `A:O` (A:G sumber terkunci, H:O input unlocked, semua `numFmt: "@"`), dropdown `TP_OPTIONS` (kolom H) & `REASON_OPTIONS` (kolom K) `errorStyle=stop`, freeze row 1, autofilter, proteksi sheet dengan password acak.
  - Sheet `Status Artikel`: terkunci penuh (`ID`, `Toko`, `Batch`, `SKU`, `Nama Artikel`, `Qty Incomplete`, `Status`; artikel `PENDING > 500` baris sumber diberi label `Perlu penanganan operator`).
  - Sheet `Petunjuk` + sheet `Referensi` & `Metadata` (`templateVersion=2`, `exportId`) berstatus `veryHidden`.
  - Workbook koreksi menambah kolom P (`Kesalahan`, unlocked) dan sheet `Kesalahan File` bila ada error tingkat file.
- **5 Optimasi Performa & Memori Go:**
  1. **Bounded Concurrency Semaphore** (`FILE_JOB_MAX_CONCURRENCY`, default `3` slot) menggantikan boolean global tunggal agar beberapa toko bisa export/upload bersamaan tanpa OOM, tetap fail-fast `429 FILE_PROCESSING_BUSY` (`Retry-After: 5`) saat penuh.
  2. **Streaming Row Iterator (`f.Rows`)** tanpa `worker_threads` — early-abort saat melampaui batas baris/kolom/sel (`50.000` sel, `251` baris v2) dan inspeksi `excelize.CellType` ketat.
  3. **Single `spreadsheets.values.batchGet`** untuk membaca 4 sheet (`Bucket List Data`, `Bucket List Input`, `TP`, `Reason`) sekaligus dalam 1 HTTP call pada `exportAll` & `validateAll`.
  4. **Redis `TxPipeline`** untuk menyimpan snapshot multi-part, correction parts, dan cleanup rollback dalam 1 network round-trip.
  5. **Style Reuse & Bounded Parallel Multi-Part Build** (worker pool maks. 2 goroutine/job saat > 1 part, lalu bungkus ke `archive/zip` metode `Store` tanpa kompresi ganda; batas tetap 250 artikel/part, 512 KiB/snapshot, 2 MiB/XLSX, 40 part, 8 MiB total snapshot, 16 MiB ZIP).

### 5.2 Admin Source Import — CSV-Only (`internal/excel/source_csv.go` & `internal/domain/source_import.go`)
- **Format:** Hanya menerima **CSV UTF-8** (`Content-Type: text/csv` atau `application/csv`, tanpa XLSX). Validasi UTF-8 ketat (`utf8.Valid`) + streaming `encoding/csv.NewReader` (maks. 50.000 sel, tepat 12 header wajib: `Incomplete Date`, `Invoice Date`, `BU`, `Channel`, `Store Code`, `Store Name`, `Invoice No`, `SKU`, `SKU Name`, `Reason`, `Total Unrealized Sales`, `QTY Incomplete`).
- **Validasi & Keamanan:** Tolak karakter kontrol XML/NUL, panjang sel > 2.000, format tanggal wajib `MM/DD/YYYY HH:mm:ss` (tervalidasi kalender), `Store Code` & `SKU` dipertahankan sebagai string literal (leading zero aman), desimal positif untuk `QTY Incomplete`, serta klasifikasi duplikat `Key D` single-pass O(N).
- **Preview, Confirm, & 4-Phase Status:** Preview owner/session-bound 15 mnt (`Total Unrealized Sales` dikosongkan di response publik), gate Redis spreadsheet-wide, reservasi `Key D` via Redis `TxPipeline`, pembacaan riwayat `A:A` (menolak celah/ID kosong), append tunggal 20 kolom terjangkar mulai kolom `A`, read-back verification, update 4 fase (`queued→checking→preparing→writing→committed`/`unconfirmed`), dan invalidasi cache `bucket-source`.

---

## 6. Frontend Cleanup, Dokumentasi, Deployment, CI & Skills

### 6.1 Frontend Cleanup (`frontend/`)
- Hapus metode & tipe legacy Excel v1 (`feedbackFile`, `feedbackFileStatus`, `LEGACY_TEMPLATE`, `X-Feedback-Legacy-Export-Id`) dari `frontend/src/auth/{session.ts,auth-provider.tsx}`, `frontend/src/feedback/{import-api.ts,feedback-import-dialog.tsx}`, dan unit test terkait.
- Perbarui `frontend/src/source-import/` agar hanya menerima file `.csv` (`text/csv`) dan menghapus cabang/teks XLSX.
- Pertahankan utuh komponen `shadcn/ui`, tombol rounded, TanStack Table `9.3.1`, `VITE_API_BASE_URL`, dan `frontend/public/_headers`.

### 6.2 Penyelarasan Dokumentasi
- `docs/prd.md`: diperbarui menyelaraskan struktur & cakupan Go backend (Progressive v2 only, Source Import CSV-only, hybrid auth, non-goals, roadmap).
- `docs/system-design.md`: baru — Pragmatic Monolith Go Fiber v3, stack, data flow, 2 spreadsheet via ENV, hybrid Redis cache/sync, `.env.example`, kontrak `/api/v1`, strategi VPS/Docker Compose.
- `docs/security-design.md`: baru — hybrid password `$hmac-sha256$`/`bcrypt`, 3-tier fail-closed rate limiting, JWT `jti`/`pv` + live revalidation, atomic writer & anti formula injection, ZIP/XLSX preflight + CSV guard, CORS/embed hygiene, peta OWASP Top 10.
- `docs/memory.md`: rename/konsolidasi dari `docs/MEMORY.md` ke `docs/memory.md` (lowercase).
- `AGENTS.md`: sudah diperbarui ke standar Go Fiber v3 + Redis 8.6 + `shadcn/ui` + aturan plan/commit/release.

### 6.3 Deployment & CI
- Hapus `backend/docker-compose.yml` & `backend/docker-compose.stg.yml`; buat di root repo:
  - **`docker-compose.yml` (Prod):** `bucket-redis` (`redis:8.6-alpine`, `mem_limit: 1g`, `--appendonly yes --maxmemory 640mb --maxmemory-policy noeviction`, opsional `--requirepass`) + `bucket-backend` (`mem_limit: 768m`, `GOMEMLIMIT: 576MiB`, `127.0.0.1:${BACKEND_HOST_PORT:-18084}:8080`, `no-new-privileges:true`, `cap_drop: [ALL]`, network `default` + external `dokploy-network`).
  - **`docker-compose.stg.yml` (Staging):** `bucket-redis-stg` (`mem_limit: 512m`, `--maxmemory 320mb`) + `bucket-backend-stg` (`mem_limit: 512m`, `GOMEMLIMIT: 384MiB`, `127.0.0.1:${BACKEND_HOST_PORT:-18085}:8080`).
- `.env.example` (root), `backend/.env.example`, `frontend/.env.example`.
- `.github/workflows/ci.yml`:
  - Job `backend`: `go test -race -count=1 ./...`, `go vet ./...`, `go build ./cmd/api`.
  - Job `frontend`: `npm ci`, `npm run typecheck`, `npm run lint`, seluruh `npm run test:*`, `npm run build`.

### 6.4 Pemasangan Skills (Project-Local, Global, & Antigravity CLI)
- Pasang 5 skill lokal di `bucket-list/.agents/skills/` + `skills-lock.json` (seragam dengan `packing-app`):
  1. `copywriting`
  2. `golang-backend-development`
  3. `shadcn`
  4. `tailwind-v4-shadcn`
  5. `vercel-react-best-practices`
- Tambahkan `tailwind-v4-shadcn` ke global `~/.agents/skills/` dan buat symlink di `~/.gemini/antigravity-cli/skills/tailwind-v4-shadcn` (4 skill lainnya sudah terpasang & tersymlink di global/CLI).

---

## 7. Strategi Verifikasi & Kriteria Selesai

1. **Backend Go (`backend/`):**
   - `go test -race -count=1 ./...` lulus 100% di seluruh package (menggunakan `miniredis/v2`, mock HTTP Google Sheets `httptest.Server`, Fiber `app.Test`, termasuk uji ZIP bomb/XXE/macro, Excel round-trip, atomic writer read-back/replay/concurrency, CSV source import leading zero/append `A:A`, dan RBAC/rate-limit fail-closed).
   - `go vet ./...` lulus tanpa warning.
   - `go build -trimpath -ldflags="-s -w" ./cmd/api` lulus.
2. **Frontend (`frontend/`):**
   - `npm run typecheck`, `npm run lint`, seluruh `npm run test:*` (`test:auth`, `test:articles`, `test:feedback`, `test:feedback-import`, `test:monitoring`, `test:source-import`), dan `npm run build` lulus tanpa error.
3. **Docker Compose & Docs:**
   - Validasi `docker compose -f docker-compose.yml config --quiet` dan `docker compose -f docker-compose.stg.yml config --quiet` lulus.
   - Tidak ada referensi file Node backend lama (`backend/src/*.js`, `backend/package.json`) atau jalur Excel v1 legacy yang tertinggal.
4. **Skills:**
   - Ke-5 skill terverifikasi ada di `bucket-list/.agents/skills/`, `skills-lock.json`, `~/.agents/skills/`, dan `~/.gemini/antigravity-cli/skills/`.
