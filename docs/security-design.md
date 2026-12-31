# Security Design Document — Feedback Bucket List (`bucket-list`)

**Versi:** 2.0 (Target Rilis Baseline `v1.0.0`)
**Tanggal:** 2026-12-29
**Referensi Standar:** `retur-app`, `packing-app`, `komplain-web`

---

## 1. Hybrid Password Verification (`bcrypt` + `$hmac-sha256$`)

Master akun bersama (`AUTH_SPREADSHEET_ID`) masih mungkin memuat baris password plain-text berdampingan dengan hash `bcrypt`. Untuk menjaga kompatibilitas tanpa pernah menyimpan password mentah di Redis:

- **Transformasi saat sync (`internal/sync`):**
  - Hash `bcrypt` (`$2a$`, `$2b$`, `$2y$`) dipertahankan apa adanya.
  - Password plain-text langsung diubah ke `$hmac-sha256$<64-hex>` menggunakan kunci domain-separated `HMAC-SHA256(secret, "bucket-list:redis-auth-cache:v1")` dengan input per-user salted `lower(trim(nik)) + "\x00" + rawPassword`.
  - Secret berasal dari `AUTH_HMAC_KEY` (≥ 32 karakter) atau fallback domain-separated dari `JWT_SECRET`.
- **Fail-closed saat verifikasi (`internal/auth`):**
  - `VerifyPasswordForUser` hanya menerima format `bcrypt` atau `$hmac-sha256$` menggunakan perbandingan constant-time (`hmac.Equal`). Jika ditemukan string plain-text mentah di Redis, verifikasi langsung gagal.
  - Saat NIK tidak ditemukan, `DummyVerifyPassword` tetap dieksekusi untuk meratakan timing terhadap enumerasi akun.
- **Aturan NIK duplikat & isolasi data:**
  - Jika beberapa baris `user` berbagi NIK sama, seluruh kandidat dievaluasi; login hanya diizinkan bila **tepat satu akun** cocok password-nya.
  - Referensi `role_id` (`role.id`) dan `store` (`store.site`) divalidasi per-user agar baris non-store tidak menggagalkan sinkronisasi global.
  - Seluruh field password memakai tag `json:"-"` dan tidak pernah dicatat di log, response HTTP, atau `docs/memory.md`.

---

## 2. Brute-Force Protection & Rate Limiting (Redis Fail-Closed)

Seluruh counter rate limiting disimpan di Redis melalui script Lua atomik (`INCR` + `EXPIRE`) dengan namespace terpisah (`cfg.RedisKey(...)`). Jika Redis tidak tersedia atau mengembalikan error, guard berjalan **fail-closed** (`503 SERVICE_UNAVAILABLE`).

| Limiter | Scope / Key | Default Window | Perilaku Saat Melebihi Batas |
|---|---|---|---|
| **API IP Limiter** | IP tervalidasi (`TRUSTED_PROXIES`) | `300 / 60s` | `429 RATE_LIMITED` + `Retry-After` (berjalan sebelum body parser) |
| **Login IP** | IP klien | `30 / 15m` (`REDIS_TTL_LOGIN_FAIL`) | `429 RATE_LIMITED` + `Retry-After` |
| **Login NIK + IP** | Hash NIK + IP klien | `10 / 15m` | `429 RATE_LIMITED` + `Retry-After` |
| **Login NIK Global** | Hash NIK | `15 / 15m` | `429 RATE_LIMITED` + `Retry-After` |
| **Read Account** | `actor.id` | `120 / 60s` | `429 RATE_LIMITED` + `Retry-After` |
| **Submit Account** | `actor.id` | `30 / 60s` | `429 RATE_LIMITED` + `Retry-After` |
| **Submit Group** | `articleId` | `10 / 60s` | `429 RATE_LIMITED` + `Retry-After` |
| **File Route Account** | `actor.id` | `10 / 60s` | `429 RATE_LIMITED` + `Retry-After` |
| **File Route Store** | `storeCode` | `20 / 60s` | `429 RATE_LIMITED` + `Retry-After` |
| **Concurrency Semaphore** | Proses Go (`FILE_JOB_MAX_CONCURRENCY`, default `3`) | Real-time slot | `429 FILE_PROCESSING_BUSY` + `Retry-After: 5` |

- `TRUSTED_PROXIES` hanya mempercayai IP/CIDR proxy reverse tepercaya (Traefik/Dokploy) sehingga header `X-Forwarded-For` palsu tidak dapat melewati limiter.
- Identitas login tidak disimpan sebagai password/token mentah di key Redis.

---

## 3. JWT HS256 (`jti` + `pv`), Revokasi Logout, Live Revalidation & RBAC

- **JWT HS256:** Token diterbitkan dengan secret minimal 32 karakter, expiry absolut (`JWT_TTL`, default `8h`), claim `sub` (`user.id`), `nik`, `name`, `role_id`, `store_code`, `store_name`, `jti` (UUID v4), dan `pv` (`PasswordVersion` 16-hex berbasis `HMAC-SHA256`). Parser hanya menerima algoritma `HS256` (menolak `none`/RS256).
- **Revokasi Logout:** `POST /api/v1/auth/logout` menyimpan `jti` ke Redis selama sisa masa berlaku token dan mengembalikan `204 No Content`.
- **Live Session Revalidation:** Pada setiap request terautentikasi, `RequireAuth` memeriksa signature & expiry JWT, memastikan `jti` belum dicabut, memuat `master:auth` terbaru dari Redis, lalu memverifikasi bahwa akun masih ada secara unik, `role_id` dan `store` masih valid dan cocok, serta `pv` tidak berubah. Pergantian password, role, store, atau penghapusan akun langsung memutus akses (`401`/`403`).
- **RBAC & Isolasi Toko:**
  - Endpoint Store & Offline Feedback Progressive v2 terkunci ketat pada `storeCode` dari JWT claims (bukan parameter URL/body).
  - Endpoint Monitoring Batch (`/api/v1/monitoring/*`) hanya mengizinkan role `1` dan `2` (`HEAD` ditolak `404`).
  - Endpoint Admin Source Import (`/api/v1/source-import/*`) hanya mengizinkan role `1` dan `2`. **Gate role berjalan sebelum pengecekan Content-Type dan body parser**, sehingga request role `3` tetap ditolak `403 ACCESS_DENIED` tanpa membaca atau memproses body.
- **Penyimpanan Token Frontend:** Bearer token dikirim melalui header `Authorization` dari `sessionStorage` (dengan fallback in-memory). Token tidak pernah disimpan di `localStorage`, cookie ambient, URL query/hash, atau `postMessage`.

---

## 4. Keamanan Mutasi Google Sheets

Seluruh penulisan ke Google Sheets dirancang tahan terhadap duplikasi, partial commit, dan formula injection:

- **Gated Atomic Writer (`internal/domain/writer.go`):**
  1. Acquire Redis distributed lock (`feedback-writer`, TTL `60s`, compare-and-delete Lua) — request konkuren langsung mendapat `409 WRITE_BUSY`.
  2. Fresh read langsung dari Google Sheets di dalam lock (bypass cache) dan verifikasi `sourceVersion` SHA-256 (`SetEscapeHTML(false)`).
  3. Preflight batas sebelum menyentuh sheet: maks. 100 grup artikel, 500 baris sumber, dan estimasi payload JSON `batchUpdate` ≤ 1 MiB (`400 BATCH_LIMIT_EXCEEDED`).
  4. Audit Journal 2-fase pada tab yang dikonfigurasi lewat `SHEET_NAME_BUCKET_AUDIT`: tolak jika terdapat entry `PREPARED` asing (`503 WRITE_UNCONFIRMED`); replay operasi sama yang sudah `COMMITTED` dan lolos verifikasi mengembalikan receipt asli tanpa write ulang.
  5. Tulis baris `PREPARED`, lalu eksekusi **satu** `spreadsheets.batchUpdate` (`retry: false`) yang menambahkan baris `Bucket List Input`, mengubah `Data.Status = Done` & `Data.Status Download = NO`, serta memperbarui audit ke `COMMITTED`.
  6. Read-back verification seluruh sel Input (20 sel), Data (`ID`+`Done`+`NO`+`sourceVersion`), dan Audit. Kegagalan atau ketidakcocokan menghasilkan `503 WRITE_UNCONFIRMED` (fail-closed, **tanpa auto-retry**).
- **Anti Formula Injection:**
  - Fungsi `google.SafeCellValue` menambahkan awalan literal `'` untuk sel yang diawali `=`, `+`, `-`, `@`, `\t`, atau `\r`.
  - Seluruh penulisan sel menggunakan `ValueInputOption("RAW")` atau `ExtendedValue.StringValue` agar tidak pernah dievaluasi sebagai formula.
- **Anchored Append `A:A` (Source Import):**
  - Pemeriksaan riwayat menolak celah atau `ID` kosong di kolom `A:A`.
  - Append 20 kolom dijangkarkan eksplisit ke `'Bucket List Data'!A:A` (`INSERT_ROWS`, `RAW`, non-retrying) dengan reservasi `Key D` atomik all-or-none via Redis Lua sebelum menulis.

---

## 5. Keamanan File Upload (Progressive v2 XLSX & CSV-Only Source Import)

### 5.1 Offline Feedback Excel Progressive v2 (`internal/excel/`)
- **Batas payload mentah:** Maks. `2 MiB` (`413 PAYLOAD_TOO_LARGE`), `Content-Type` wajib `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- **ZIP Security Preflight (`archive/zip`) sebelum `excelize.OpenReader`:**
  - Deadline `5s`, maks. `256` entry, maks. `4 MiB`/entry, maks. `16 MiB` total dekompresi aktual (anti zip-bomb).
  - Menolak entry terenkripsi (`Flags & 0x1`), metode kompresi selain Store/Deflate, ZIP64, path traversal (`..`, path absolut), macro (`vbaProject`), `embeddings/`, `externalLinks/`, `media/`, `activeX/`, deklarasi XML `<!DOCTYPE`/`<!ENTITY` (anti XXE), dan relasi `TargetMode="External"`.
  - Mewajibkan keberadaan `[Content_Types].xml` dan `xl/workbook.xml` non-macro.
- **Strict Parsing (`f.Rows`):**
  - Allowlist nama sheet, tolak merged cells, hidden rows, hidden columns, dan batas `50.000` sel / `251` baris.
  - Tolak `CellTypeFormula`, `CellTypeBool`, `CellTypeDate`, dan `CellTypeError` (hanya `CellTypeNumber` diizinkan pada kolom `I` / `Qty TP` lalu dinormalisasi ke string).
  - Sheet `Referensi` dan `Metadata` berstatus `veryHidden`; workbook diproteksi dengan password acak kriptografis per file.
  - Binding kepemilikan ketat: `exportId` dan `correctionId` terikat pada aktor/toko pemilik (`404 NOT_FOUND` untuk akses lintas toko/user).

### 5.2 Admin Source Import (CSV-Only)
- **Hanya CSV UTF-8:** Menolak `XLSX`/magic bytes `PK` dan `Content-Type` selain `text/csv` atau `application/csv`; validasi `utf8.Valid` ketat.
- **Batas & sanitasi:** Maks. `2 MiB`, maks. `50.000` sel, tepat `12` header wajib, tolak karakter kontrol XML/NUL dan panjang sel > `2.000`.
- **Preservasi literal:** `Store Code` dan `SKU` disimpan sebagai string literal sehingga leading zero tetap utuh. Tanggal wajib tervalidasi kalender (`MM/DD/YYYY HH:mm:ss`).
- **Redaksi nilai uang:** Nilai `Total Unrealized Sales` (`values[10]`) dikosongkan pada response preview publik (`SourcePreview`).

---

## 6. Google Service Account, Redis Isolation, CORS, Embed Hygiene & OWASP Top 10

### 6.1 Isolasi Kredensial, Redis, & Header HTTP
- **Google Service Account via ENV:** Tidak ada file JSON private key di repo/container; scope OAuth dipisah (`spreadsheets.readonly` untuk Auth, `spreadsheets` untuk Bucket).
- **Redis Isolation:** Wajib `--requirepass` (`REDIS_PASSWORD`) di produksi, `--maxmemory-policy noeviction`, jaringan Docker `default` internal (port Redis tidak di-expose ke host), dan prefix namespace terisolasi (`bucket-list:` / `bucket-list:stg:`).
- **CORS Exact-Origin:** Hanya mengizinkan origin pada `ALLOWED_ORIGIN` (wajib `https://` di `production`), mengirim `Vary: Origin`, menolak origin asing dengan `403 ACCESS_DENIED`, dan meng-expose header terkontrol (`Retry-After`, `Content-Disposition`, `X-Export-*`, `X-Feedback-Result`).
- **No-Store & Security Headers:** Seluruh respons API memakai `Cache-Control: no-store` dan `X-Frame-Options: DENY` (via Fiber `helmet`). Swagger UI `/docs` hanya aktif saat `ENABLE_SWAGGER=true`, memuat CDN ter-pin (`swagger-ui-dist@5.36.0`) dengan SRI SHA-384 dan `persistAuthorization: false`.
- **Cloudflare Pages & Embed Google Sites:** Header frontend dikelola di `frontend/public/_headers` (CSP `connect-src` terbatas ke origin API, `frame-ancestors` terbatas ke ancestor Google Sites yang diizinkan, tanpa `X-Frame-Options: DENY` pada halaman frontend yang memang di-embed).

### 6.2 Peta Kepatuhan OWASP Top 10

| Kategori OWASP Top 10 | Kontrol yang Diterapkan di `bucket-list` |
|---|---|
| **A01 Broken Access Control** | JWT `storeCode` lock pada jalur Store/Progressive v2; role `1`/`2` pre-body-parser gate pada Monitoring & Source Import; owner-bound `previewId`/`correctionId`; strict query rejection |
| **A02 Cryptographic Failures** | HTTPS produksi, TLS `rediss://` didukung, JWT HS256 secret ≥ 32 karakter, `$hmac-sha256$` per-user salted & `bcrypt` di Redis, tag `json:"-"` pada password, redaksi nilai uang pada preview |
| **A03 Injection** | `SafeCellValue` + `ValueInputOption("RAW")` anti formula injection; escaping segmen Redis key (`%`, `:`); `encoding/csv` & strict `excelize.CellType`; anti XSS via escaping React |
| **A04 Insecure Design** | Gated Atomic Writer 2-fase (`PREPARED` → `COMMITTED`) + read-back verification + fail-closed `503 WRITE_UNCONFIRMED`; `A:A` anchored append; duplicate-NIK exact-1 rule |
| **A05 Security Misconfiguration** | Container `alpine:3.21` non-root UID `10001`, `no-new-privileges:true`, `cap_drop: [ALL]`, Swagger opt-in default `false`, CORS exact-origin, validasi ENV fail-fast saat startup |
| **A06 Vulnerable Components** | Pin versi Go/npm (`go.sum`, `package-lock.json`), SRI SHA-384 pada aset Swagger UI, CI otomatis (`go test -race`, `go vet`, `npm run lint`/`build`) |
| **A07 Identification & Auth Failures** | 3-tier fail-closed login rate limit, `DummyVerifyPassword`, revokasi `jti` saat logout, live revalidation `pv`/role/store terhadap `master:auth`, pesan error kredensial seragam |
| **A08 Software & Data Integrity** | `sourceVersion` SHA-256 anti lost-update, reservasi `Key D` atomik all-or-none via Lua, audit journal terverifikasi, tanpa auto-retry pada mutasi Sheets |
| **A09 Security Logging & Monitoring** | `X-Request-ID`, `/healthz` & `/readyz`, zero secret/password/token di log atau error response publik, audit trail di tab yang dikonfigurasi lewat `SHEET_NAME_BUCKET_AUDIT` |
| **A10 Server-Side Request Forgery** | Klien tidak dapat menentukan URL Sheets/Redis/range bebas; `TRUSTED_PROXIES` membatasi sumber IP proxy; upload menolak `externalLinks` & `TargetMode="External"` |
