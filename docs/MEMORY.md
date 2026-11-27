# Project Memory

## Keputusan

- PRD menjadi acuan utama struktur Sheets/AppSheet; flow hanya melengkapi percabangan form yang kompatibel.
- Scope MVP disetujui: login, daftar artikel toko per store–SKU–batch, detail sumber, submit feedback bersyarat, selesai. Upload/download tetap melalui AppSheet; dashboard/report/Admin dan edit feedback ditunda dari MVP.
- Konfirmasi pemilik: setelah feedback tersimpan, seluruh baris `Bucket List Data` dengan `Key Unique = Bucket List Input.id` diubah menjadi `Status = Done` dan `Status Download = NO`.
- Pemilik memutuskan tidak memakai allowlist role `STORE_ROLE_IDS`; variabel dihapus. Auth MVP hanya memvalidasi `user.role_id` merujuk ke `role.id`, tanpa membedakan Store/Admin. Semua role yang referensinya valid boleh login; pembedaan akses dilakukan RBAC pada endpoint bisnis berikutnya, bukan saat login. Guard "Admin tidak lolos Store" dari plan tidak diterapkan.
- Koreksi terakhir pemilik: `Bucket List Input.Status Pengerjaan` tetap `Not Done`, mengikuti status awal sumber sebelum submit; tidak ikut berubah menjadi `Done` saat status Data diperbarui. Mekanisme existing (formula/AppSheet/penulisan literal) belum diperiksa.

## Status

- Plan auth diperinci untuk agent konteks terbatas: runbook R0–R15, fixture master/env dummy, signature exact, urutan middleware, Lua limiter, harness test domain/HTTP/client, state machine UI dan acceptance gates. Path test frontend dikoreksi ke `frontend/test/session.test.ts` agar tidak ikut build UI. Belum dieksekusi; perubahan hanya dokumentasi.
- Plan FR-01/FR-02 dibuat di `docs/superpowers/plans/2026-11-27-fr01-fr02-auth-store.md`: 6 task auth master, Redis sesi/limiter, HTTP guard, UI login/session dan integrasi embed. Task 1 (R2–R3) dieksekusi: backend ESM Node >=22.12, dependency `redis`/`googleapis`/`helmet`, `readConfig` tervalidasi, error publik dan fixture test. Kontrak header master disahkan dan header dipakai tetap di parser, bukan env. TTL diset operator di `.env`; allowlist role dihapus pemilik; batas input belum. Tidak ada adapter, login, sesi atau route yang dibuat.
- Task 2 (R4–R6) dieksekusi: `backend/src/master.js` (`parseMaster`, `createMasterLoader` read-only batchGet tiga tab, header fixed, fail-closed 503) dan `backend/src/auth.js` (`createAuth` login/authenticate/logout, SHA-256 + `timingSafeEqual`, principal enam field, sesi opaque tanpa password/token). Redis masih fake test; belum ada koneksi Google/Redis nyata. `assertStoreScope` tetap ditunda ke `guards.js` Task 4 (R8–R9), tidak diekspor ganda dari `auth.js`. Test `storeReferenceKind=code` tidak dibuat karena kontrak `site` sebagai ID/kode menggantikannya. Test login Admin diterima mengikuti keputusan pemilik tanpa allowlist; pembatasan akses Admin dilakukan RBAC endpoint bisnis.
- Task 3 (R7) selesai: `backend/src/redis.js` (`createRedisClient` dengan `disableOfflineQueue: true`, timeout socket/command; `createRedisServices` menghasilkan `sessions` hash-key `SET NX PXAT` tanpa perpanjang TTL dan `limiter.consume` Lua atomik `INCR`+`PEXPIRE`+`PTTL`, semua error disanitasi `503`), `backend/test/redis-unit.test.js` (9 unit test fake client), `backend/test/redis.test.js` (integrasi `TEST_REDIS_URL` dengan namespace acak dan cleanup key sendiri), serta tambahan test token acak default di `backend/test/auth.test.js`. `backend/package.json` diperbarui agar `npm test` menjalankan unit test eksplisit dan `npm run test:redis` memuat `--env-file-if-exists=.env --env-file-if-exists=.env.test` (tetap mewajibkan `TEST_REDIS_URL` tanpa fallback ke `REDIS_URL`, sesuai konfirmasi pemilik bahwa `TEST_REDIS_URL` ditaruh di `backend/.env`).
- Task 4 (R8–R10) selesai: `backend/src/guards.js` (`parseBearer` exact 43-char base64url + tolak query token/cookie/duplikat Authorization, `createRequireStore` menyimpan `res.locals.principal`/`res.locals.session` dengan `readAccount` limiter, `assertStoreScope` -> `404 NOT_FOUND`), `backend/src/app.js` (`createApp` urutan middleware R8: trust proxy, disable `x-powered-by`, Helmet `frameguard: deny`, `Cache-Control: no-store`, CORS allowlist exact + `Vary: Origin` + `Expose-Headers: Retry-After` + preflight `204`, `apiIp`/`loginIp`/`loginIdentityIp` limiter, strict JSON parser, `/api/v1/auth/{login,me,logout}`, 404, error middleware sanitasi memakai penanda internal `isPublicFault` di `backend/src/errors.js`), `backend/src/server.js` (startup fail-closed Redis + GoogleAuth read-only Sheets + graceful shutdown SIGINT/SIGTERM dengan timeout 10s), dan `backend/test/http.test.js` (7 suite test HTTP/guard termasuk probe test-only FR-02).
- Gate auth: header master fixed (`id`, `user`, `Nama`, `password`, `role_id`, `store`; role `id`, `roles`; store `site`, `site_name`), referensi `user.store = store.site`. Pemilik masih perlu menyetujui batas panjang NIK/password; origin staging menunggu R15. Plan melarang menebak nilai tersebut serta menahan integrasi sampai gate lulus.
- Review folder backend/frontend: `.env` nyata ada di kedua folder, isinya tidak dibaca; root ignore melindungi keduanya. Ditambahkan ignore `.dev.vars`/varian, `.wrangler/`, `*.tsbuildinfo`, `*.local` untuk secret/cache Cloudflare dan artefak lokal. Frontend tidak memiliki `.gitignore` terpisah saat review terbaru; aturan root mencakupnya.
- `.gitignore` root ditambahkan untuk env, pola nama credential/service account, private key, folder secrets/credentials, dependency dan build; berlaku seluruh folder. File credential bernama arbitrer tetap harus diperiksa sebelum staging.
- Template `backend/.env.example` disesuaikan bucket-list: spreadsheet operasional eksplisit, empat sheet legacy, Redis namespace terpisah, baseline sesi/rate limit/payload/timeout. Header master tidak lagi berupa env; tanpa allowlist role; batas input masih kosong. `frontend/.env.example` hanya URL API lokal publik. Backend memakai env ini lewat `readConfig`.
- `.gitignore` backend/frontend melindungi `.env` dan varian, tetap mengizinkan `.env.example`. Template root `.env.example` existing tidak diubah; masih berisi konfigurasi portal, jangan dipakai untuk backend bucket-list.
- `docs/prd.md` versi 1.2 dan `docs/flow.md` versi 1.1 sudah diselaraskan: MVP Store, status Data Done/NO dan Input Not Done, roadmap terpisah; belum ada implementasi aplikasi.
- Stack disetujui: backend Express + Redis (URL secret disediakan pemilik), frontend Vite React/shadcn, frontend Cloudflare Pages dan embed Google Sites. Hosting Express/URL API belum dipilih.
- Dokumen memuat rate limit Redis terdistribusi, baseline OWASP, CORS/CSP/ancestor iframe, no-store untuk data privat, dan pengujian embed; kontrol belum diimplementasi/diverifikasi runtime.

## Sumber Master (kontrak disahkan pemilik)

Gate R1 Task 1: kontrak header master disahkan pemilik 2026-11-27 dan **tidak** dikonfigurasi lewat env; parser Task 2 memakai header tetap. Password master plaintext (bukan hash), hanya backend yang memproses. TTL sesi dan batas panjang NIK/password dinyatakan pemilik sudah diset di `.env` operator (nilai tidak disalin ke dokumen); allowlist role dihapus pemilik; origin menunggu R15.

| Sheet | Header wajib (case-sensitive, tepat satu) |
|---|---|
| `user` | `id`, `user`, `Nama`, `password`, `role_id`, `store` |
| `role` | `id`, `roles` |
| `store` | `site`, `site_name` |

Relasi: `user.role_id = role.id`; `user.store = store.site`. `site` adalah ID/kode unik toko. Kolom `user.uid` dan `user.created_at` dipertahankan tetapi tidak dipakai auth. Mapping header tidak lagi menjadi variabel env (`GOOGLE_*_HEADER`, `GOOGLE_STORE_REFERENCE_KIND` dihapus dari config/template).

| Gate tersisa | Status |
|---|---|
| `sessionTtlSeconds` | diset operator di `.env` |
| `nikMaxLength` | diset operator di `.env` |
| `passwordMaxLength` | diset operator di `.env` |
| origin staging/iframe | menunggu R15 |


## Validasi

- Task 1 backend: `npm test` dari `backend/` lulus 25/25 pada Node 26.13.0 (test config saja; master/auth/http belum ada). `npm install redis googleapis helmet` sukses, audit melaporkan 0 vulnerability. `engines` backend diset `>=22.12.0`; Vite 8.4.0 terpasang mensyaratkan `^20.19.0 || >=22.12.0`. Tidak ada koneksi Redis/Sheets, tidak ada `.env` nyata yang dibaca/dicetak.
- Task 2 backend: `npm test` dari `backend/` lulus 58/58 pada Node 26.13.0 (config 25, master 16, auth 17). `node --test test/master.test.js` dan `test/auth.test.js` dijalankan terpisah dan hijau. Test memakai fake Sheets (`batchGet` terekam, tidak ada write) dan fake sesi; tidak ada koneksi Google/Redis, tidak ada `.env` nyata yang dibaca/dicetak. `git diff --check` lulus. Adapter Google memakai `valueRenderOption: FORMATTED_VALUE`, range dari config, timeout `UPSTREAM_TIMEOUT_MS`, error upstream disanitasi 503.
- Task 3 backend: `npm test` dari `backend/` lulus 68/68 pada Node 26.13.0 (config 25, master 16, auth 18, redis-unit 9). `npm run test:redis` lulus 1/1 terhadap Redis nyata via `TEST_REDIS_URL` (dua client, namespace acak, `pTTL`, collision `SET NX`, limiter atomik Lua, revoke lintas client, cleanup key sendiri). `git diff --check` lulus. Tidak ada isi `.env` nyata yang dibaca/dicetak.
- Task 4 backend: `npm test` dari `backend/` lulus 75/75 pada Node 26.13.0 (config 25, master 16, auth 18, redis-unit 9, http 7). `node --check src/server.js` lulus; uji fail-closed startup tanpa env valid keluar kode 1 tanpa membocorkan secret. `git diff --check` lulus. Tidak ada server produksi/staging yang dijalankan atau `.env` nyata yang dibaca/dicetak.
- `backend/.env.example` tidak lagi memuat mapping header master; kontrak dicatat sebagai komentar tetap. Batas NIK/password masih kosong menunggu keputusan pemilik. Nilai fixture hanya ada di `backend/test/helpers.js`. `readConfig` menolak env kosong/invalid dan pesan error tidak memuat nilai secret.
- Commit awal `5136353` sudah dibuat; working tree bersih sebelum penulisan plan. `git diff --check` lulus pada penulisan plan; pengujian runtime auth belum tersedia.
- Review ignore lanjutan lulus: env backend/frontend, Cloudflare dev secrets/cache, build/dependency/tsbuildinfo diabaikan; lockfile, source, components.json dan template env tidak diabaikan. Belum ada file tracked. Tidak membaca isi credential/env nyata.
- Pemeriksaan ignore root lulus untuk env, credential JSON, private key, folder secret dan node_modules; ketiga `.env.example` tetap diizinkan. `git ls-files` kosong saat pemeriksaan: belum ada credential/file lain tracked. Root sekarang terdeteksi sebagai repo Git (berbeda dari sesi sebelumnya).
- Template env lulus parse `node:util.parseEnv` dan assert: secret kosong, namespace bucket-list, nama sheet, port API cocok, frontend hanya URL publik. `git check-ignore --no-index` memastikan `.env`/`.env.production` backend/frontend diabaikan. Tidak ada secret nyata atau koneksi Redis/Sheets diuji.
- Manifest diperiksa: backend Express `^5.3.0`; frontend React `^19.3.1`, Vite `^8`; frontend Git bersih sebelum perubahan dokumen, root bukan repo Git.
- Pemeriksaan Python lulus: 20 header Data dan 20 header Input persis urutannya, code fence seimbang, aturan status/stack/keamanan/embed tercantum dan aturan flow lama yang bertentangan dihapus. Tidak menjalankan build/UAT karena perubahan hanya dokumen.

## Blocker dan Langkah Berikutnya

- Gate R1 inti selesai: header master disahkan, TTL dan batas NIK/password diset operator di `.env`, allowlist role dihapus. Origin staging/iframe menunggu R15. Jangan membaca/menyalin nilai `.env` nyata.
- Task 4 (R8–R10) selesai dan terverifikasi (75/75 unit + HTTP test lulus). Berikutnya Task 5 (R11–R14): client session frontend (`frontend/src/auth/session.ts`, `frontend/test/session.test.ts`), `auth-provider.tsx`, `login-form.tsx` (wajib memakai skill `shadcn`/`shadcn-ui`, MCP shadcn, `docs/llms.txt`, tombol `rounded-full`), dan `frontend/src/App.tsx`. RBAC endpoint bisnis menyusul di fase artikel/feedback, bukan di login.
- Periksa mekanisme `Status Pengerjaan` existing dan aturan kolom ringkasan `Key`, `Invoice`, `Reason`, `Qty Incomplete` untuk feedback banyak invoice.
- Sebelum implementasi, verifikasi struktur repo, mapping role/store, sumber spreadsheet, dan koordinasi penulisan dengan AppSheet. Jangan mengubah header existing.
- Berikutnya: review dokumen; tetapkan expiry sesi, nilai Qty TP Tidak di TP, metadata audit/rekonsiliasi, hosting API/domain/ancestor embed dan threshold limiter. Jangan meminta/menyimpan secret Redis dalam dokumen atau frontend.
