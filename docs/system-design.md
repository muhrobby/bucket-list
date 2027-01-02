# System Design Document — Feedback Bucket List (`bucket-list`)

**Versi:** 2.0 (Target Rilis Baseline `v1.0.0`)
**Tanggal:** 2026-12-29
**Referensi Standar:** `retur-app`, `packing-app`, `komplain-web`

---

## 1. Philosophy: Pragmatic Monolith (Ship First, Optimize Later)

`bucket-list` dibangun sebagai **satu binary backend Go monolitik** ditambah **satu instance Redis** dan **satu frontend SPA statis** di Cloudflare Pages. Pendekatan ini menjaga kompleksitas operasional tetap rendah tanpa container worker terpisah, message broker tambahan, atau database relasional yang menduplikasi Google Sheets.

Prinsip arsitektur utama:
- **Kompatibilitas penuh AppSheet:** Nama 5 sheet operasional, urutan 20 kolom `Bucket List Data` dan `Bucket List Input`, relasi `Input.id = Data.Key Unique`, serta makna `Status Download` (kosong = wajib feedback, `NO` = selesai) dipertahankan utuh.
- **Fail-closed untuk integritas & auth:** Kegagalan Redis pada auth/rate-limit/writer-gate atau ketidakpastian hasil tulis Google Sheets selalu menolak permintaan (`503`) tanpa auto-retry destruktif atau sukses palsu.
- **Optimasi langsung di runtime Go:** Offline Feedback Excel **Progressive v2** (jalur v1 legacy dihapus) memanfaatkan bounded concurrency semaphore, streaming row iterator (`f.Rows`), single 4-range `batchGet`, Redis `TxPipeline`, dan `zip.Store` tanpa `worker_threads` terpisah.
- **Admin Source Import sederhana & aman:** Hanya menerima **CSV UTF-8** melalui Go stdlib `encoding/csv` dengan append 20 kolom terjangkar ke kolom `A:A`.

---

## 2. Technology Stack

| Layer | Teknologi | Peran Utama |
|---|---|---|
| **Backend Runtime** | Go `1.27.5`, Go Fiber `v3.8.0` (`github.com/gofiber/fiber/v3`) | REST API `/api/v1`, probe `/healthz` & `/readyz`, middleware keamanan, graceful shutdown |
| **Auth & Security** | `golang-jwt/jwt/v5` (`v5.4.0`), `golang.org/x/crypto`, `github.com/google/uuid` (`v1.6.0`) | JWT HS256 (`jti` + `pv`), hybrid `bcrypt` + `$hmac-sha256$`, UUID v4 |
| **Google Sheets API** | `google.golang.org/api` (`v0.319.0`), `golang.org/x/oauth2` (`v0.38.0`) | Client terpisah: `authSvc` (readonly) dan `bucketSvc` (read-write, non-retrying) |
| **Excel & CSV Engine** | `github.com/xuri/excelize/v2`, stdlib `archive/zip`, `encoding/csv` | ZIP security preflight, Progressive v2 XLSX generator/streaming parser, CSV UTF-8 parser |
| **Concurrency** | `golang.org/x/sync` (`v0.25.0`), channel semaphore | `singleflight` anti-stampede cache & bounded concurrency job file (`FILE_JOB_MAX_CONCURRENCY`) |
| **Cache & State** | Redis `8.6-alpine`, `github.com/redis/go-redis/v9` (`v9.24.1`) | Master Auth cache, Bucket/Options TTL cache, JWT `jti` revocation, Lua locks, rate limiter, Progressive & Source Import stores (`TxPipeline`) |
| **Testing** | Go `testing` (`-race`), `github.com/alicebob/miniredis/v2` (`v2.41.0`), `httptest` | Pengujian unit & integrasi HTTP/Redis/Sheets terisolasi |
| **Config & Docs** | `github.com/joho/godotenv` (`v1.5.1`), OpenAPI `3.1.0` + Swagger UI `5.36.0` | Loader `.env` lokal & dokumentasi API opt-in (`ENABLE_SWAGGER=true`) |
| **Frontend SPA** | Vite `8`, React `19.3.1`, TypeScript, Tailwind CSS v4, `shadcn/ui` (`@base-ui/react`), `@tanstack/react-table` `9.3.1` | SPA statis di Cloudflare Pages (termasuk embed Google Sites via `frontend/public/_headers`) |

---

## 3. Arsitektur Data Flow

```mermaid
flowchart LR
    Browser["Frontend SPA (Cloudflare Pages / Google Sites)"] -->|"HTTPS + Bearer JWT (/api/v1)"| API["Go Fiber v3 API (bucket-backend)"]
    API -->|"Sync / Cache / Lock / Rate Limit / TxPipeline"| Redis["Redis 8.6 (bucket-list:*)"]
    API -->|"Readonly batchGet (Periodic Sync)"| AuthSheet["Google Sheets: Auth (user, role, store)"]
    API -->|"batchGet / Atomic batchUpdate / Append A:A"| BucketSheet["Google Sheets: Bucket (Data, Input, TP, Reason, Audit)"]
    Syncer["Background Master Auth Syncer"] -->|"Lease Lock 90s"| Redis
    Syncer -->|"Every REDIS_SYNC_INTERVAL (5m)"| AuthSheet
```

### 3.1 Alur Auth & Master Sync
1. `internal/sync` menjalankan sinkronisasi periodik `user`, `role`, dan `store` dari `AUTH_SPREADSHEET_ID` setiap `REDIS_SYNC_INTERVAL` (default `5m`, wajib `< REDIS_TTL_MASTER=15m`) di bawah lease lock Redis `90s` (renew tiap `30s`).
2. Baris password plain-text di-hash menjadi `$hmac-sha256$<hex>` sebelum masuk Redis; hash `bcrypt` dipertahankan apa adanya.
3. Saat `POST /api/v1/auth/login`, backend mengecek 3-tier rate limit, mencocokkan NIK (aturan exact-1 match pada NIK duplikat + `DummyVerifyPassword`), memvalidasi referensi `role_id` dan `store` per-user, lalu menerbitkan JWT HS256 berisi `jti` dan `pv`.
4. Setiap request terautentikasi memverifikasi signature/expiry JWT, mengecek revokasi `jti`, dan melakukan live revalidation terhadap `master:auth` di Redis.

### 3.2 Alur Baca Store & Monitoring Batch
1. `GET /api/v1/articles`, `GET /api/v1/feedback-options`, dan `GET /api/v1/monitoring/*` membaca cache Redis (`REDIS_TTL_BUCKET=30s` / `REDIS_TTL_OPTIONS=5m`).
2. Saat cache miss, `golang.org/x/sync/singleflight` menggabungkan request paralel sehingga hanya satu `values:batchGet` dikirim ke Google Sheets.
3. Endpoint Store terkunci ketat ke `storeCode` dari JWT claims; Monitoring Batch khusus role `1`/`2` hanya bersifat baca-saja.
4. Monitoring Batch memakai satu snapshot per request. Summary membentuk grup lintas toko tanpa `SourceVersion`; list membatasi grouping ke ID kandidat batch/toko dan detail ke ID yang diminta. Setiap kandidat memakai seluruh baris grup; validasi scope pada hasil grup tetap berjalan.

### 3.3 Alur Mutasi Feedback (Online & Progressive v2)
1. **Online:** `POST /api/v1/articles/:id/feedback` memvalidasi payload 9-field ketat dan rate limit submit.
2. **Progressive v2:** Export menggunakan 1 kali `values:batchGet` 4 sheet dan menyimpan metadata/part lewat `TxPipeline` (maks. 250 artikel/part, 40 part, 16 MiB ZIP `zip.Store`). Validate menjalankan ZIP security preflight dan streaming `f.Rows` di bawah bounded semaphore; confirm hanya memproses maks. 100 grup / 500 baris sumber / 1 MiB per round.
3. Kedua jalur menulis melalui **Gated Atomic Sheets Writer** (`internal/domain/writer.go`): acquire Redis lock (`60s`) → fresh read Sheets (bypass cache) → preflight batas & audit journal → tulis `PREPARED` → satu `batchUpdate` (`retry: false`) → verifikasi read-back Input/Data/Audit → `COMMITTED` → invalidasi cache `bucket-source`.

### 3.4 Alur Admin Source Import (CSV-Only)
1. Hanya role `1`/`2` (gate berjalan sebelum validasi Content-Type dan body parser).
2. `POST /api/v1/source-import/preview` membaca CSV UTF-8 via `encoding/csv`, memvalidasi 12 header wajib & tanggal `MM/DD/YYYY HH:mm:ss`, menjaga leading zero `Store Code`/`SKU`, mengklasifikasi duplikat `Key D`, dan mengosongkan `Total Unrealized Sales` pada response publik.
3. `POST /api/v1/source-import/confirm` mengunci Redis writer gate, membaca ulang riwayat `A:A` (menolak celah/ID kosong), mereservasi seluruh `Key D` secara atomik all-or-none via Lua, mengeksekusi satu append 20 kolom terjangkar ke `A:A`, memverifikasi read-back, memperbarui status 4 fase (`queued`→`checking`→`preparing`→`writing`→`committed`/`unconfirmed`), lalu menginvalidasi cache `bucket-source`.

---

## 4. Struktur Paket Backend

```text
backend/
├── cmd/api/main.go               # Fiber v3 bootstrap, middleware chain, routes, syncer, graceful shutdown
├── Dockerfile                    # Multi-stage golang:1.27-alpine -> alpine:3.21 (non-root UID 10001)
├── .dockerignore
├── .env.example
├── go.mod / go.sum
└── internal/
    ├── config/                   # Loader & validator ENV ketat, RedisKey(), PasswordCacheSecret(), IsAllowedOrigin()
    ├── model/                    # Domain structs, API DTOs, PublicError catalog (password json:"-")
    ├── auth/                     # Hybrid bcrypt/$hmac-sha256$, DummyVerifyPassword, PasswordVersion, JWT HS256
    ├── google/                   # Client Google Sheets v4 (auth readonly + bucket rw), SafeCellValue, batchGet/batchUpdate
    ├── storage/                  # go-redis/v9: master auth, TTL cache, Lua locks, rate limit, TxPipeline stores
    ├── sync/                     # Background periodic Master Auth syncer (lease lock 90s, bootstrap retry 10s)
    ├── domain/                   # Bucket parser, sourceVersion, articles, monitoring, feedback, atomic writer, progressive v2, source import
    ├── excel/                    # Bounded semaphore, archive/zip preflight, Progressive v2 excelize engine, CSV UTF-8 parser
    ├── middleware/               # RequestID, NoStore, CORS, APIIPRateLimit, RequireAuth, RequireAdminRole, RejectQuery, FileRateLimits
    ├── handler/                  # HTTP handlers untuk probes & seluruh endpoint /api/v1
    └── apidocs/                  # OpenAPI 3.1.0 YAML + Swagger UI opt-in (pinned 5.36.0 + SRI SHA-384)
```

---

## 5. Konfigurasi Google Sheets Terpisah & Service Account via ENV

Backend tidak memakai file `service-account.json` yang di-mount. Kredensial dimuat langsung dari `.env` via `internal/config`, dengan normalisasi karakter `\n` yang di-escape pada `GOOGLE_PRIVATE_KEY`.

| Spreadsheet | Env ID | Scope OAuth | Tab Default (Wajib Unik per Spreadsheet) |
|---|---|---|---|
| **Auth Spreadsheet** (Shared) | `AUTH_SPREADSHEET_ID` | `spreadsheets.readonly` | `SHEET_NAME_AUTH` (`user`), `SHEET_NAME_ROLE` (`role`), `SHEET_NAME_STORE` (`store`) |
| **Bucket Spreadsheet** | `BUCKET_SPREADSHEET_ID` | `spreadsheets` (read-write) | `SHEET_NAME_BUCKET_DATA` (`Bucket List Data`), `SHEET_NAME_BUCKET_INPUT` (`Bucket List Input`), `SHEET_NAME_BUCKET_TP` (`TP`), `SHEET_NAME_BUCKET_REASON` (`Reason`), `SHEET_NAME_BUCKET_AUDIT` (`Bucket List Audit`) |

Pada spreadsheet staging yang diperiksa, atur `SHEET_NAME_BUCKET_TP=Bucket List Hasil TP`, `SHEET_NAME_BUCKET_REASON=Bucket List Reason Tidak di TP`, dan `SHEET_NAME_BUCKET_AUDIT=Bucket List Mutation Audit`. Nama pada tabel adalah fallback kode; konfigurasi deployment harus sesuai nama tab sebenarnya.

Semua RPC Google Sheets dibatasi timeout `SHEETS_TIMEOUT` (default `15s`). Client `bucketSvc` menggunakan `http.Client` non-retrying sehingga mutasi `batchUpdate` dan `append` tidak pernah diulang diam-diam saat timeout/5xx.

---

## 6. Strategi Redis: URL, Auth (`requirepass`), Prefix & Hybrid Sync/TTL

- **Koneksi tunggal:** Melalui `REDIS_URL` (`redis.ParseURL`), mendukung `redis://` (internal Compose) dan `rediss://` (TLS eksternal). Di produksi, wajib mengaktifkan `REDIS_PASSWORD` (`--requirepass`) dengan `--appendonly yes` dan `--maxmemory-policy noeviction`.
- **Isolasi prefix:** Seluruh key wajib melalui helper `cfg.RedisKey(parts...)` dengan awalan `REDIS_KEY_PREFIX` (`bucket-list:` untuk prod, `bucket-list:stg:` untuk staging). Segmen dinamis di-escape (`%` → `%25`, `:` → `%3A`) untuk mencegah key injection.
- **Strategi Hybrid Sync & TTL:**
  - `master:auth`: disinkronkan periodik setiap `REDIS_SYNC_INTERVAL` (`5m`) dengan TTL `REDIS_TTL_MASTER` (`15m`). Wajib `REDIS_SYNC_INTERVAL < REDIS_TTL_MASTER`.
  - `bucket-source`: on-demand TTL cache `REDIS_TTL_BUCKET` (`30s`) + `singleflight`, diinvalidasi segera pasca-commit.
  - `feedback-options`: on-demand TTL cache `REDIS_TTL_OPTIONS` (`5m`) + `singleflight`.
  - Login brute-force counter: `REDIS_TTL_LOGIN_FAIL` (`15m`).
  - Revokasi JWT `jti`: disimpan dengan TTL sama dengan sisa masa berlaku token.
- **Atomisitas:** Distributed lock (`AcquireLock`/`RenewLock`/`ReleaseLock`) dan rate limiter (`INCR` + `EXPIRE`) dijalankan sebagai **Lua script atomik**. Multi-part snapshot Progressive v2 dan reservasi `Key D` Source Import menggunakan **Lua atomik all-or-none**.

---

## 7. Standar `.env.example`

Repositori menyediakan tiga template `.env.example` tanpa secret nyata:
- Root **`.env.example`** — digunakan oleh `docker-compose.yml` / `docker-compose.stg.yml`.
- **`backend/.env.example`** — untuk pengembangan lokal `go run ./cmd/api`.
- **`frontend/.env.example`** — hanya memuat `VITE_API_BASE_URL` (tanpa secret backend).

| Grup | Variabel | Default / Catatan |
|---|---|---|
| **Server & Security** | `APP_ENV`, `PORT`, `BACKEND_HOST_PORT`, `JWT_SECRET`, `AUTH_HMAC_KEY`, `JWT_TTL`, `ALLOWED_ORIGIN`, `TRUSTED_PROXIES`, `ENABLE_SWAGGER`, `BUSINESS_TIMEZONE`, `FILE_JOB_MAX_CONCURRENCY` | `PORT=8080`, `BACKEND_HOST_PORT=18084` (prod) / `18085` (stg), `JWT_SECRET` ≥ 32 karakter, `JWT_TTL=8h`, `ENABLE_SWAGGER=false`, `BUSINESS_TIMEZONE=Asia/Jakarta`, `FILE_JOB_MAX_CONCURRENCY=3` |
| **Limit & Parser** | `JSON_BODY_LIMIT_BYTES`, `LOGIN_NIK_MAX_LENGTH`, `LOGIN_PASSWORD_MAX_LENGTH` | `65536`, `64`, `128` |
| **Redis** | `REDIS_URL`, `REDIS_PASSWORD`, `REDIS_KEY_PREFIX`, `REDIS_TTL_MASTER`, `REDIS_SYNC_INTERVAL`, `REDIS_TTL_BUCKET`, `REDIS_TTL_OPTIONS`, `REDIS_TTL_LOGIN_FAIL` | `REDIS_KEY_PREFIX=bucket-list:` (prod) / `bucket-list:stg:` (stg), `15m`, `5m`, `30s`, `5m`, `15m` |
| **Google Service Account** | `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `SHEETS_TIMEOUT` | Langsung via ENV (escaped `\n` dinormalisasi), `SHEETS_TIMEOUT=15s` |
| **Auth Spreadsheet** | `AUTH_SPREADSHEET_ID`, `SHEET_NAME_AUTH`, `SHEET_NAME_ROLE`, `SHEET_NAME_STORE` | `user`, `role`, `store` |
| **Bucket Spreadsheet** | `BUCKET_SPREADSHEET_ID`, `SHEET_NAME_BUCKET_DATA`, `SHEET_NAME_BUCKET_INPUT`, `SHEET_NAME_BUCKET_TP`, `SHEET_NAME_BUCKET_REASON`, `SHEET_NAME_BUCKET_AUDIT` | `Bucket List Data`, `Bucket List Input`, `TP`, `Reason`, `Bucket List Audit` |
| **Frontend** | `VITE_API_BASE_URL` | `http://127.0.0.1:8080/api/v1` (lokal) atau domain API HTTPS `/api/v1` |

---

## 8. Kontrak API Ringkas (`/api/v1`) & Deployment Topology

### 8.1 Endpoint Utama

| Method & Path | Akses | Ringkasan |
|---|---|---|
| `GET /`, `GET /healthz` | Publik | Liveness probe `200 {"status":"ok"}` |
| `GET /readyz` | Publik | Readiness probe `200 {"status":"ready"}` / `503` (Redis + bootstrap Master Auth) |
| `GET /docs`, `GET /openapi.yaml` | Opt-in (`ENABLE_SWAGGER=true`) | Swagger UI (SRI pinned) & OpenAPI 3.1.0; `404` bila nonaktif |
| `POST /api/v1/auth/login` | Publik + 3-tier limiter | Login `{nik, password}` → `{token, user, expiresAt}` |
| `GET /api/v1/auth/me` | `RequireAuth` | Profil user & `expiresAt` sesi aktif |
| `POST /api/v1/auth/logout` | Bearer parse | Cabut `jti` di Redis → `204 No Content` |
| `GET /api/v1/articles` | `RequireAuth` (store) | Daftar artikel berpaginasi + `batches` + `storeSummary` |
| `GET /api/v1/articles/:id` | `RequireAuth` (store) | Detail artikel & seluruh kejadian |
| `GET /api/v1/feedback-options` | `RequireAuth` | Master `tpSlocs` & `reasons` |
| `GET /api/v1/articles/:id/feedback` | `RequireAuth` (store) | Hasil feedback read-only |
| `POST /api/v1/articles/:id/feedback` | `RequireAuth` + submit limiter | Submit feedback online atomik |
| `POST /api/v1/feedback-exports/progressive` | `RequireAuth` + file limiter | Export workbook v2 (`.xlsx` / `.zip` multi-part) |
| `POST /api/v1/feedback-exports/progressive/validate` | `RequireAuth` + file limiter | Validasi XLSX v2 → `200` preview / `422` koreksi |
| `POST /api/v1/feedback-exports/progressive/operations/:previewId/confirm` | `RequireAuth` + file limiter | Konfirmasi atomik 1 round Progressive v2 |
| `GET /api/v1/feedback-exports/progressive/operations/:previewId/status` | `RequireAuth` (owner) | Status read-only via `InspectMany` |
| `GET /api/v1/feedback-exports/progressive/corrections/:correctionId` | `RequireAuth` (owner) | Download workbook koreksi lanjutan |
| `GET /api/v1/monitoring/summary` | `RequireAuth` + Role `1`/`2` | Ringkasan progres toko per batch (`HEAD` → `404`) |
| `GET /api/v1/monitoring/articles` | `RequireAuth` + Role `1`/`2` | Daftar artikel lintas toko berpaginasi (`HEAD` → `404`) |
| `GET /api/v1/monitoring/articles/:id` | `RequireAuth` + Role `1`/`2` | Detail artikel & feedback lintas toko (`HEAD` → `404`) |
| `POST /api/v1/source-import/preview` | `RequireAuth` + Role `1`/`2` + file limiter | Preview CSV UTF-8 (`Total Unrealized Sales` diredaksi) |
| `POST /api/v1/source-import/confirm` | `RequireAuth` + Role `1`/`2` + file limiter | Append 20 kolom terjangkar ke `A:A` |
| `GET /api/v1/source-import/operations/:previewId/status` | `RequireAuth` + Role `1`/`2` (owner) | Status 4 fase (`completedSteps`, `totalSteps: 4`, `phase`, `receipt`) |

Seluruh error publik memakai format seragam `{"error":{"code":"<CODE>","message":"<MESSAGE>"}}` dengan header `Cache-Control: no-store`. Jalur Offline Feedback Excel v1 legacy tidak tersedia (`404 NOT_FOUND`).

### 8.2 Deployment Topology

| Environment | Compose File | Services | Memory Limit / `GOMEMLIMIT` | Port Binding Host | Redis Prefix |
|---|---|---|---|---|---|
| **Production** | `docker-compose.yml` | `bucket-backend`, `bucket-redis` | `768m` / `576MiB`, Redis `1g` (`640mb`) | `127.0.0.1:${BACKEND_HOST_PORT:-18084}:8080` | `bucket-list:` |
| **Staging** | `docker-compose.stg.yml` | `bucket-backend-stg`, `bucket-redis-stg` | `512m` / `384MiB`, Redis `512m` (`320mb`) | `127.0.0.1:${BACKEND_HOST_PORT:-18085}:8080` | `bucket-list:stg:` |

- Kedua stack berjalan di jaringan internal `default` (isolasi Redis) dan terhubung ke `dokploy-network` eksternal untuk reverse proxy HTTPS Dokploy/Traefik.
- Container backend berjalan non-root (`appuser`, UID `10001`), `no-new-privileges:true`, dan `cap_drop: [ALL]`.
- Frontend SPA dideploy ke Cloudflare Pages dengan header keamanan dan kebijakan `frame-ancestors` untuk embed Google Sites yang dikelola pada `frontend/public/_headers`.
