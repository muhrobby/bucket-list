# FR-01 dan FR-02 Auth Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Subagent hanya jika pemilik memilih delegasi; jangan gunakan git worktree.

**Goal:** Store dapat login, memulihkan sesi saat reload, logout, dan hanya mengakses konteks toko yang masih sah menurut master terkini.

**Architecture:** Express membaca master Google Sheets read-only dan menyimpan sesi opaque dalam Redis terisolasi. Setiap request terlindungi membaca kembali identitas/role/store terkini; perubahan role/store membatalkan sesi lama, bukan memindahkannya diam-diam. React menyediakan UI login dan shell akun terautentikasi; daftar artikel dan mutasi feedback bukan deliverable plan ini.

**Tech Stack:** Express 5, Node.js ESM, Redis client `redis`, Google Sheets client `googleapis`, `helmet`, React 19, Vite 8, TypeScript, shadcn/ui Base UI. Backend test memakai `node:test`, `node:assert/strict` dan native fetch; jangan tambah framework test backend.

**Spec:** `docs/prd.md` v1.2, terutama Bagian 3, 8 (FR-01/FR-02), 11 dan AC-02/03/15/16/21/22/23/24; `docs/flow.md` Bagian 3, 8 dan 9.

**Revisi plan:** runbook low-level untuk agent dengan konteks terbatas. Kerjakan langkah bernomor pada bagian **Runbook Low-Level**. Enam Task lama menjadi kelompok checkpoint, bukan izin menyelesaikan banyak file tanpa test. Jika detail lama bertentangan dengan runbook, runbook menang; PRD tetap sumber kebenaran tertinggi.

## Global Constraints

- "Master bersama: `user`, `role`, dan `store`; tidak menggandakan akun."
- "Token acak opaque melalui Bearer, sesi Redis dengan expiry absolut"; tidak ada JWT, refresh token, cookie auth, registrasi atau reset password.
- "Frontend mengikuti pola sessionStorage dengan fallback memory existing; bukan localStorage atau token dalam URL."
- Password tidak di-trim, ditulis ulang, dikembalikan atau dicatat. Kompatibilitas plaintext master bukan izin membuat salinan password persisten.
- "Namespace sesi/cache aplikasi terpisah dari portal."
- "Otorisasi store pada setiap request operasional; tidak tersedia akses lintas toko atau endpoint Admin dalam MVP."
- Sheet auth read-only; empat sheet operasional dan status feedback tidak dimutasi dalam plan ini.
- "Implementasi frontend wajib memakai skill `shadcn`, `shadcn-ui`, MCP shadcn, serta sumber dokumentasi `docs/llms.txt`."
- Tombol rounded, semantic tokens, label/fokus keyboard, state loading/error/sesi habis. Jangan ganti preset `base-luma`, alias `@/`, atau theme provider existing.
- Secret hanya backend. `.env` nyata tidak dibaca/dicetak untuk discovery; operator mengisi sendiri. Jangan commit credential atau deploy produksi melalui plan ini.
- Root commit terverifikasi: `5136353`; working tree bersih saat perencanaan. Verifikasi kembali sebelum eksekusi.

## Batas dan Gate Eksekusi

Plan boleh direview sekarang. **Task 1 wajib lulus sebelum koneksi master/login dibangun**:

1. Pemilik menyediakan kontrak header dan contoh tersanitasi `user`/`role`/`store`. PRD baru menetapkan `user.id`, `user.user`, `user.Nama`, `user.role_id`, `user.store`; header password, primary key role/store dan bentuk referensi store belum diketahui. Jangan mengarang `password` atau `store.code` sebagai nama header sumber.
2. Tetapkan `STORE_ROLE_IDS` sebagai ID persis, durasi sesi absolut dan batas panjang kredensial yang kompatibel master. Usulan template 28.800 detik bukan keputusan produksi.
3. Verifikasi referensi role/store unik; tentukan perilaku akun nonaktif jika master memiliki kolom status. Tanpa kontrak status, jangan mengarang aturan aktif/nonaktif.
4. Sahkan baseline limiter template dan origin frontend/API. Jalur reverse proxy ditetapkan operator; default `TRUST_PROXY=false`.
5. Pastikan Node mendukung `--env-file`, `node:test`, native fetch dan ESM. Pilih Node LTS yang masih didukung dan memenuhi Vite terpasang; tetapkan floor berdasarkan dokumen resmi saat eksekusi, bukan tebakan versi.

Jika gate belum lulus, catat blocker di memory dan berhenti sebelum membuat adapter dengan asumsi header/role. Tidak perlu menunda penulisan test domain dengan master fixture tersanitasi.

## Peta File dan Kontrak

| File | Tanggung jawab |
|---|---|
| `backend/package.json`, `backend/package-lock.json` | ESM, start/dev/test, dependency minimum dan runtime floor |
| `backend/.env.example` | Konfigurasi non-secret yang benar-benar dipakai; nilai master tambahan hanya sesudah gate |
| `backend/src/config.js` | `readConfig(env)` validasi startup, tidak mencetak nilai secret |
| `backend/src/master.js` | Adapter Sheets read-only dan validasi header/referensi, hasil kanonik |
| `backend/src/auth.js` | Resolusi kredensial, sesi dan otorisasi store; factory menerima dependency test |
| `backend/src/redis.js` | Koneksi Redis, sesi hash-key, limiter atomik dengan expiry |
| `backend/src/app.js` | `createApp({ config, auth, limiter })`, middleware security/CORS dan endpoint auth |
| `backend/src/server.js` | Koneksi, listen, startup fail-closed dan shutdown |
| `backend/test/config.test.js` | Validasi config dengan fixture env dummy |
| `backend/test/master.test.js` | Header, referensi dan adapter Google Sheets fake |
| `backend/test/auth.test.js` | Domain/session/otorisasi dengan dependency fake dan jam terkendali |
| `backend/test/helpers.js` | Fixture dummy dan fake sesi yang dipakai ulang test backend |
| `backend/src/errors.js` | Error publik dengan code/status tetap; tidak meneruskan message upstream |
| `backend/src/guards.js` | Parser Bearer, middleware requireStore, assertStoreScope |
| `backend/test/http.test.js` | Server ephemeral, native fetch, status/header/error/route guards |
| `backend/test/redis.test.js` | Integration Redis khusus test, namespace acak dan cleanup key sendiri |
| `frontend/src/auth/session.ts` | Penyimpanan token/sessionStorage fallback memory, transport auth dan race guard |
| `frontend/test/session.test.ts` | Test helper murni dengan storage/fetch fake menggunakan Node type stripping; tidak ikut build aplikasi |
| `frontend/src/auth/auth-provider.tsx` | State restoring/anonymous/authenticated/unavailable, login/restore/logout |
| `frontend/src/auth/login-form.tsx` | Form shadcn, password toggle, validasi UX dan error aksesibel |
| `frontend/src/App.tsx` | Login atau shell identitas store/logout; tidak berpura-pura memiliki daftar artikel |
| `frontend/src/components/ui/{field,input,alert,spinner}.tsx` | Tambahkan via CLI jika belum tersedia; gunakan Button existing |
| `frontend/package.json` | Script test helper yang kompatibel Node terpilih |
| `frontend/public/_headers` | Header Cloudflare hanya setelah domain/ancestor resmi tersedia; jangan ship allowlist tebakan |

Tidak membuat interface provider generik, repository database baru, router frontend atau state library.

### Kontrak Internal Kanonik

Nama berikut merupakan objek internal, **bukan header baru pada Sheets**:

```ts
type Account = { id: string; nik: string; name: string; password: string;
  roleId: string; storeId: string }
type Master = { accounts: Account[]; roleIds: Set<string>;
  stores: Map<string, { code: string; name: string }> }
type Principal = { id: string; nik: string; name: string;
  roleId: string; storeCode: string; storeName: string }
type Session = { accountId: string; roleId: string; storeCode: string;
  issuedAt: number; expiresAt: number }
```

- `loadMaster(): Promise<Master>` melakukan pembacaan terbaru tiap login/request; tanpa cache otorisasi lintas request dalam MVP. Parse ambiguitas ID menjadi kegagalan master, bukan pilih row pertama.
- `createAuth({ loadMaster, sessions, allowedRoleIds, ttlSeconds, now, randomToken })` menghasilkan `login(nik,password)`, `authenticate(token)`, `logout(token)`.
- `sessions.create(token,session)`, `sessions.get(token)`, `sessions.delete(token)` menyembunyikan detail Redis. `login` menghasilkan `{ token, user: Principal, expiresAt }`; `authenticate` menghasilkan `{ user: Principal, expiresAt }`.
- `assertStoreScope(principal, storeCode)` mengembalikan void atau error `NOT_FOUND` untuk store berbeda. Semua handler data berikutnya wajib mengambil scope dari principal dan memakai guard ini untuk detail/mutasi, bukan filter browser.
- `limiter.consume({ bucket, key, limit, windowSeconds }): Promise<{ allowed:boolean; retryAfter:number }>`; key identitas/token tidak dicatat mentah.

### Kontrak HTTP

| Endpoint | Input | Output |
|---|---|---|
| `POST /api/v1/auth/login` | JSON persis `{ nik: string, password: string }` | `200 { token, user, expiresAt }` |
| `GET /api/v1/auth/me` | `Authorization: Bearer <token>` | `200 { user, expiresAt }`, tidak mengembalikan token/password |
| `POST /api/v1/auth/logout` | Bearer token, tanpa body | `204` setelah revoke terkonfirmasi; sesi hilang boleh tetap `204` |

`expiresAt` epoch milidetik. Error `{ error: { code, message } }`: `400 INVALID_REQUEST`, `401 INVALID_CREDENTIALS` (login seragam), `401 SESSION_INVALID`, `403 ACCESS_DENIED` untuk role/store tidak sah pada sesi, `404 NOT_FOUND` untuk scope data lain, `413 PAYLOAD_TOO_LARGE`, `429 RATE_LIMITED`, `503 SERVICE_UNAVAILABLE`. Login kredensial cocok tetapi role/store tidak sah tetap pesan/status kredensial seragam. Sesi berubah role/store dicabut dan ditolak; login baru diperlukan. Semua respons auth/error memakai `Cache-Control: no-store`.

## Task 1: Sahkan Kontrak Master dan Konfigurasi

**Files:** Modify `docs/MEMORY.md`, `backend/.env.example`, `backend/package.json`; create `backend/src/config.js`, `backend/test/config.test.js`.

**Interfaces:** Consumes gate di atas; produces `readConfig(env)` dan mapping master yang disahkan, bukan data credential.

- [ ] Catat hasil gate, runtime dan mapping tersanitasi di memory. Jangan menyimpan contoh password produksi.
- [ ] Tambah test konfigurasi sebelum implementasi:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.js';
test('startup menolak role kosong tanpa membocorkan secret', () => {
  assert.throws(() => readConfig({ STORE_ROLE_IDS: '', REDIS_URL: 'secret-marker' }),
    error => !error.message.includes('secret-marker'));
});
```

- [ ] Jalankan `node --test test/auth.test.js` dari `backend/`; awalnya gagal karena module belum ada.
- [ ] Implementasikan config: required Google credential/auth spreadsheet, Redis URL/namespace, daftar ID role nonkosong, angka positif integer untuk TTL/window/limit/body/timeout; origin exact tanpa path/credential, produksi HTTPS, Redis TLS produksi, namespace bukan portal. Parse `TRUST_PROXY` hanya `false` atau daftar proxy tepercaya yang diverifikasi; jangan `true` global.
- [ ] Tambah kasus config valid, numeric invalid, credential kosong dan namespace portal. Jalankan test sampai lulus. Jangan memerlukan spreadsheet operasional untuk auth-only ini.
- [ ] Commit terfokus `chore(auth): define validated runtime config` setelah review diff dan secret scan.

## Task 2: Resolusi Master dan Scope Store

**Files:** Create `backend/src/master.js`, `backend/src/auth.js`; modify `backend/test/auth.test.js`, manifest/lockfile.

**Interfaces:** Consumes `loadMaster`/`Master`; produces resolusi `Principal`, `assertStoreScope` dan domain auth dengan dependency yang disebut di atas.

- [ ] Tulis fixture kanonik dua toko dan NIK duplikat dengan password berbeda; tidak menggunakan master produksi. Tambahkan assert berikut ke test dengan fixture test lokal:

```js
assert.equal((await auth.login('00123', ' pass ')).user.storeCode, 'A492');
await assert.rejects(auth.login('00123', 'pass'), { code: 'INVALID_CREDENTIALS' });
assert.throws(() => assertStoreScope(principalA, 'B001'), { code: 'NOT_FOUND' });
```

- [ ] Tambahkan test: nol/lebih dari satu password cocok ditolak; tepat satu cocok diterima; akun ID/role/store duplikat atau referensi tak valid ditolak; Admin tidak lolos Store; public principal tidak memiliki password. Jalankan test merah.
- [ ] Implementasikan minimal resolusi kredensial tanpa trim password. Validasi ukuran/tipe nik/password sebelum perbandingan; batas memakai keputusan Task 1. Bandingkan digest SHA-256 dengan `timingSafeEqual` untuk input panjang bervariasi, tanpa menyimpan digest/password tambahan secara persisten. Ini tidak mengubah risiko plaintext master.
- [ ] Adapter `googleapis` memakai scope Sheets read-only dan spreadsheet/range dari config server, bukan input client. Baca master satu request batch bila memungkinkan, deadline memakai timeout config; error/salah header menjadi `503` sanitasi, tidak memuat row/credential.
- [ ] Semua test hijau; commit `feat(auth): resolve Store access from shared master`.

## Task 3: Sesi Redis Absolut dan Rate Limit

**Files:** Create `backend/src/redis.js`, `backend/test/redis.test.js`; modify `backend/src/auth.js`, `backend/test/auth.test.js`, manifest/lockfile.

**Interfaces:** Produces `sessions` dan `limiter.consume` sesuai kontrak; uses `now()` dan token generator terinjeksi untuk test.

- [ ] Test merah: token berbeda setiap login, token invalid, namespace terisolasi, revoke logout, Redis timeout/gagal menghasilkan `503`, expiry batas tepat ditolak.

```js
const issued = await auth.login('00123', ' pass ');
clock = issued.expiresAt;
await assert.rejects(auth.authenticate(issued.token), { code: 'SESSION_INVALID' });
```

- [ ] Tambah test master berubah sesudah login: akun hilang/role tidak valid/store berubah ditolak sebelum principal diteruskan; sesi dicabut. Nama berubah boleh terpantul dari master terbaru tanpa mengubah expiry.
- [ ] Token `randomBytes(32).toString('base64url')`; key sesi `${namespace}:session:${sha256(token)}`. Simpan Session tanpa password/token mentah, Redis `SET NX` dengan expiry absolut berdasarkan `expiresAt`; `GET` tidak memperpanjang TTL. Periksa expiry juga di aplikasi. Token collision tidak boleh menimpa sesi existing.
- [ ] Limiter menggunakan Lua atomik `INCR` dan set expiry hanya saat counter pertama; return counter + TTL dalam operasi sama. Jalankan limit IP agregat sebelum parsing login, lalu pasangan hash NIK+IP sebelum akses master. Baca `/me` juga dibatasi per akun; outage limiter fail-closed. Jangan buat endpoint submit atau limiter submit terpasang pada route yang belum ada.
- [ ] Integration test memakai `TEST_REDIS_URL` yang diberikan operator dan namespace `bucket-list:test:<random>`; tidak memakai database/key sesi produksi. Uji limit N+1 mendapat reject, TTL tidak diperpanjang, dua client memakai counter sama dan revoke terbaca lintas client. Cleanup hanya key yang dibuat test, tanpa `FLUSHDB`/`FLUSHALL`.
- [ ] Jalankan `node --test test/auth.test.js` dan `node --test test/redis.test.js`. Jika Redis test belum tersedia, domain test boleh lulus tetapi integrasi ditandai belum terverifikasi, bukan completed.
- [ ] Commit `feat(auth): add isolated sessions and Redis limits`.

## Task 4: HTTP Auth dan Guard Otorisasi

**Files:** Create `backend/src/app.js`, `backend/src/server.js`, `backend/test/http.test.js`; modify manifest/lockfile.

**Interfaces:** `createApp({config,auth,limiter})`; middleware `requireStore` menyimpan hasil authenticate pada `res.locals.principal`; endpoint sesuai tabel HTTP.

- [ ] Tulis test server ephemeral native fetch: login/me/logout, JSON invalid/oversize/unknown field, header Bearer malformed/duplikat, expiry, layanan gagal, `429`/`Retry-After`, CORS preflight. Jalankan merah.
- [ ] Tambah route **test-only**, bukan route produksi, untuk membuktikan guard:

```js
app.get('/test/stores/:code', requireStore, (req, res) => {
  assertStoreScope(res.locals.principal, req.params.code);
  res.json({ store: res.locals.principal.storeCode });
});
// Dengan token Store A: A492 => 200; B001 => 404; body/query store palsu tidak memberi akses.
```

- [ ] Implementasikan routing Express 5, `helmet`, parser JSON batas config, reject Content-Type selain JSON pada login, validasi field exact, error middleware terpusat tanpa stack/payload. `OPTIONS` tidak meminta Bearer; allowed origin exact dan headers `Authorization, Content-Type`, methods `GET, POST, OPTIONS`, `Vary: Origin`; jangan enable cookie credentials.
- [ ] Endpoint auth tidak menerima store/role/pic dari body. Logout tetap dapat mencabut token ketika master sedang down; Redis gagal memberi `503`, bukan logout sukses. Token expired/hilang tetap `204` untuk logout sintaktis sah.
- [ ] `server.js` startup gagal jika config/Redis tidak siap; shutdown tutup HTTP/Redis. Tidak log token, Redis URL atau Google credential. Tambahkan scripts `start`, `dev`, `test`; Node native env loader, bukan dependency dotenv jika runtime mendukung.
- [ ] Buktikan route admin/upload/edit/report/export tidak tersedia (`404`), proxy palsu tidak memengaruhi IP ketika trust proxy false, auth no-store, security headers dan error sanitasi. `npm test` dari backend lulus; commit `feat(auth): expose guarded Store session endpoints`.

## Task 5: Client Session dan UI Login Store

**Files:** Create file `frontend/src/auth/` pada peta file; modify `frontend/src/App.tsx`, manifest/lockfile; tambah komponen UI yang belum tersedia via shadcn.

**Interfaces:** `createSessionClient({baseUrl,storage,fetchImpl})` menghasilkan `login`, `restore`, `logout`, `clear`; provider mengekspos `status`, `user`, `error`, `login`, `logout`, `retryRestore`. Tidak mengekspor token ke UI.

- [ ] Load skill `shadcn-ui`, MCP shadcn, baca `docs/llms.txt`; jalankan CLI docs untuk field/input/alert/spinner dan periksa Button existing sebelum menambah komponen. Jangan overwrite preset atau Button existing. Registry @shadcn sudah ditemukan saat perencanaan; implementer memverifikasi ulang sesuai project.
- [ ] Test helper dengan fetch/storage fake: token restore melalui Bearer, set/get/remove storage melempar tetap memory, token tidak masuk URL, `401`/`403` membersihkan state, `503` restore tidak dianggap anonymous sukses. Test logout gagal tidak mengklaim revoke berhasil dan clear lokal tetap dilakukan.

```ts
const storage = { getItem() { throw Error('blocked') },
  setItem() { throw Error('blocked') }, removeItem() { throw Error('blocked') } }
// Inject fetch fake berurutan untuk login dan me; assert header Authorization,
// URL tanpa token, dan restore berhasil dari fallback memory di instance sama.
```

- [ ] Test request terlambat: restore/login lama tidak menghidupkan sesi setelah logout atau mengganti user sesi baru. Gunakan generation counter/AbortController; test resolve promise lama setelah clear dan assert state tetap kosong. Tambah kode test konkret dengan fake deferred promise dalam `session.test.ts`; jalankan gagal sebelum implementasi.
- [ ] Implementasikan sessionStorage key `bucket-list:v1:token` dengan try/catch juga saat mengakses `window.sessionStorage`; fallback memory, tanpa localStorage. Login/restore `cache:'no-store'`, `credentials:'omit'`, Authorization eksplisit, timeout/abort. Jangan retry login/logout otomatis. `429` baca `Retry-After` dan tampilkan waktu tunggu.
- [ ] Restore dari `/me` harus selesai sebelum shell privat tampil. `503` menampilkan layanan terganggu + coba lagi, tidak menampilkan data privat lama. Logout clear memory/storage dan state; jika revoke gagal, tampilkan bahwa server belum mengonfirmasi pencabutan dan sesi mungkin bertahan sampai expiry.
- [ ] Form shadcn `FieldGroup`/`Field`/`Input`, Button existing `rounded-full`, Alert, Spinner. NIK input teks mempertahankan nol awal, password tidak trim; autocomplete username/current-password, toggle password tombol `type=button`, error aria-live/fokus, submit disabled saat pending. Shell hanya menampilkan nama/store dari server dan tombol logout; jangan membuat daftar artikel palsu.
- [ ] Jalankan test helper melalui script `npm run test:auth` yang memakai Node TypeScript stripping kompatibel runtime terpilih; jika tidak didukung, kompilasi helper test dengan TypeScript existing sebelum `node --test`, bukan menambah runner tanpa kebutuhan.
- [ ] Jalankan `npm run lint`, `npm run build`, `npm run test:auth` dari frontend. Uji manual keyboard/mobile, wrong password, reload, logout, expired session, storage blocked, `429`, `503`, dan React StrictMode. Commit `feat(auth): add Store login and session recovery`.

## Task 6: Verifikasi Integrasi dan Handoff

**Files:** Modify `docs/MEMORY.md`; create `frontend/public/_headers` hanya setelah origin/ancestor staging disahkan; sesuaikan env example hanya bila konfigurasi berubah.

**Interfaces:** Consumes aplikasi auth lengkap; produces bukti FR-01/FR-02 dan daftar pekerjaan berikutnya, bukan janji seluruh MVP selesai.

- [ ] Pada salinan master tersanitasi dan Redis test, login Store A/B; manipulasi token, store query/body, role master dan store master. Request berikutnya harus menolak hak lama. Tidak ada endpoint data produksi dalam plan ini; integrasi guard pada artikel/feedback tetap wajib saat FR-07/08/09 dibangun.
- [ ] Set header Cloudflare HTTP aktual: CSP resource self + connect-src API staging, `frame-ancestors` origin rantai iframe disetujui, nosniff/referrer policy; jangan gunakan meta frame-ancestors atau X-Frame-Options yang memblokir embed resmi. API tetap tidak di-frame. Jangan melonggarkan `*`/origin null jika embed gagal; sediakan tautan akses langsung.
- [ ] Uji Google Sites staging dan akses langsung: login, reload/sessionStorage fallback, CORS preflight, logout dan expiry. CSP harus menolak parent yang tidak disetujui. Header Cloudflare bukan secret VITE variable.
- [ ] Jalankan backend tests, Redis integration, frontend tests/lint/build, `npm audit` pada kedua folder, `git diff --check` dan secret scan staged. Triage audit high/critical yang reachable sebelum rilis; jangan `npm audit fix --force` otomatis.
- [ ] Catat perintah/hasil nyata dan blocker di memory. FR-01/FR-02 hanya ditandai lengkap setelah integrasi layanan dan embed lulus; jangan menyamakan unit test dengan UAT/security audit.
- [ ] Review diff, commit `test(auth): verify Store session security`; push/deploy produksi membutuhkan instruksi terpisah.

## Coverage dan Review Plan

| Persyaratan | Task |
|---|---|
| FR-01 login/logout/reload, sesi terisolasi, expiry absolut | 2–5 |
| FR-02 role/store terkini dan larangan lintas toko | 1, 2, 4, 6 |
| NIK duplikat, password tidak trim, tidak bocor credential | 2, 4, 5 |
| Redis/Sheets fail-closed, limiter/proxy | 3, 4, 6 |
| sessionStorage fallback, state race/error, aksesibilitas | 5 |
| Cloudflare/Google Sites, CORS/CSP, no-store | 4, 6 |

Self-review: tidak ada perubahan sheet bisnis, JWT, cookie auth, registrasi, Admin atau fitur feedback terselip. Kontrak header master, expiry sesi dan staging domain tetap gate eksplisit. Detail runbook berikut mengunci signature, fixture, urutan dan hasil verifikasi agar implementer tidak perlu mendesain ulang.

## Runbook Low-Level — Instruksi Utama Eksekusi

### R0. Aturan Agent dan Checkpoint

- Satu langkah aktif; jangan mencentang langkah tanpa output test yang sesuai.
- Semua path relatif root repository. Perintah npm backend dijalankan dengan working directory `backend/`; frontend dengan `frontend/`. Tidak menjalankan install dari root.
- Jangan mengubah PRD, flow, sheet, role mapping, secret, atau keputusan keamanan supaya test lulus.
- Jangan membaca `.env` nyata dalam laporan/tool output. Runtime boleh memuatnya saat operator mengizinkan integrasi; jangan mencetak `process.env`.
- Test selalu memakai dummy/fixture di bawah, tidak pernah password atau token produksi.
- Jangan membuat route artikel/feedback atau menambah framework test, JWT, cookie/session library, ORM, router frontend, Zod atau state library.
- Jika gagal test: baca error, perbaiki task aktif; jangan menghapus assertion, menambah skip atau mengubah expected untuk menutupi bug.
- Jika test meminta kontrak master/domain yang belum tersedia: tulis blocker, berhenti. Jangan membuat header default yang tampak masuk akal.
- Commit hanya perubahan task sendiri setelah test hijau. Jangan `git add .`, push, deploy, worktree, `FLUSHDB`, atau `FLUSHALL`.
- Setelah checkpoint: update `docs/MEMORY.md` dengan file, command, hasil dan blocker. Jangan menyatakan FR selesai jika integrasi layanan/embed belum diuji.

### R1. Preflight dan Data yang Harus Diminta

- [ ] Jalankan dari root `git status --short`, `git log -1 --oneline`; baca memory dan instruksi repo. Pertahankan perubahan user; plan ini sendiri mungkin belum di-commit.
- [ ] Dari masing-masing folder baca `package.json`; jalankan `node --version`, `npm --version`. Baca `frontend/node_modules/vite/package.json` bagian engines. Catat runtime yang memenuhi Vite dan test TS Node; jangan upgrade Node/dependency otomatis.
- [ ] Minta hanya data berikut, bukan credential: header baris pertama master user/role/store, bentuk referensi `user.store`, ID Store yang diizinkan, expiry sesi, batas panjang NIK/password, origin staging API/frontend dan rantai iframe Google Sites.
- [ ] Catat gate berikut dalam memory sebagai tabel: `userPasswordHeader`, `roleIdHeader`, `storeIdHeader`, `storeCodeHeader`, `storeNameHeader`, `storeReferenceKind` (`id` atau `code`), `allowedRoleIds`, `sessionTtlSeconds`, `nikMaxLength`, `passwordMaxLength`. Semua harus disahkan sebelum R2 dijalankan; domain staging boleh menunggu R15.
- [ ] Jika master memakai flag aktif, minta nilai/semantik persis. Jika pemilik mewajibkan flag tersebut, hentikan runbook sampai mapping dan test flag ditambahkan; jangan mengabaikannya. Jangan mengarang flag bila master tidak memilikinya.

**Hasil R1:** gate master dan konfigurasi auth disahkan; bukan sekadar file contoh berisi nilai kosong.

### R2. Manifest, Error Publik dan Fixture Test

**Files:** `backend/package.json`, lockfile, `backend/src/errors.js`, `backend/test/helpers.js`.

- [ ] Pertahankan dependency Express existing. Tambahkan `"type":"module"`, scripts berikut dan engines Node sesuai R1. Jangan menyalin versi engines tebakan.

```json
{
  "scripts": {
    "start": "node --env-file=.env src/server.js",
    "dev": "node --env-file=.env --watch src/server.js",
    "test": "node --test test/config.test.js test/master.test.js test/auth.test.js test/http.test.js",
    "test:redis": "node --env-file=.env.test --test test/redis.test.js"
  }
}
```

- [ ] Install hanya `npm install redis googleapis helmet`. Lockfile wajib ikut berubah; baca dokumentasi resmi versi hasil install lewat Context7 sebelum menulis adapter. `node:crypto`/fetch/env loader/test tidak butuh dependency.
- [ ] Buat error publik persis berikut. Handler hanya boleh menampilkan message dari tabel ini, bukan `.message` exception Google/Redis.

```js
// backend/src/errors.js
const definitions = {
  INVALID_REQUEST: [400, 'Permintaan tidak valid.'],
  INVALID_CREDENTIALS: [401, 'NIK atau password tidak valid.'],
  SESSION_INVALID: [401, 'Sesi tidak valid atau sudah berakhir.'],
  ACCESS_DENIED: [403, 'Akses tidak diizinkan.'],
  NOT_FOUND: [404, 'Data tidak ditemukan.'],
  PAYLOAD_TOO_LARGE: [413, 'Permintaan terlalu besar.'],
  RATE_LIMITED: [429, 'Terlalu banyak permintaan. Coba lagi nanti.'],
  SERVICE_UNAVAILABLE: [503, 'Layanan sementara tidak tersedia.'],
  INTERNAL_ERROR: [500, 'Terjadi kesalahan.'],
}
export function fault(code) {
  const [status, message] = definitions[code] ?? definitions.INTERNAL_ERROR
  return Object.assign(new Error(message), {
    code: definitions[code] ? code : 'INTERNAL_ERROR', status,
  })
}
```

- [ ] Buat fixture lengkap ini, dipakai test lain dengan import relatif. File `.js` bukan TS; jangan menyalin deklarasi `type` ke backend.

```js
// backend/test/helpers.js
import { fault } from '../src/errors.js'
export function makeMaster() {
  return {
    accounts: [
      { id: 'u-a', nik: '00123', name: 'PIC A', password: ' pass ', roleId: 'r-store', storeId: 's-a' },
      { id: 'u-b', nik: '00123', name: 'PIC B', password: 'other', roleId: 'r-store', storeId: 's-b' },
      { id: 'u-admin', nik: '00999', name: 'Admin', password: 'admin-test', roleId: 'r-admin', storeId: 's-a' },
    ],
    roleIds: new Set(['r-store', 'r-admin']),
    stores: new Map([
      ['s-a', { code: 'A492', name: 'Toko A' }],
      ['s-b', { code: 'B001', name: 'Toko B' }],
    ]),
  }
}
export function makeSessions() {
  const rows = new Map()
  return {
    rows,
    async create(token, value) {
      if (rows.has(token)) throw fault('SERVICE_UNAVAILABLE')
      rows.set(token, structuredClone(value))
    },
    async get(token) { return structuredClone(rows.get(token) ?? null) },
    async delete(token) { rows.delete(token) },
  }
}
export function makeEnv() {
  return {
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3305',
    CORS_ORIGINS: 'http://localhost:5173', TRUST_PROXY: 'false',
    REDIS_URL: 'redis://127.0.0.1:6379', REDIS_NAMESPACE: 'bucket-list:test',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'test@example.invalid',
    GOOGLE_PRIVATE_KEY: 'dummy-test-only', GOOGLE_AUTH_SPREADSHEET_ID: 'dummy-auth',
    GOOGLE_USER_SHEET_NAME: 'user', GOOGLE_ROLE_SHEET_NAME: 'role', GOOGLE_STORE_SHEET_NAME: 'store',
    GOOGLE_USER_PASSWORD_HEADER: 'Secret', GOOGLE_ROLE_ID_HEADER: 'RoleID',
    GOOGLE_STORE_ID_HEADER: 'StoreID', GOOGLE_STORE_CODE_HEADER: 'Code',
    GOOGLE_STORE_NAME_HEADER: 'Label', GOOGLE_STORE_REFERENCE_KIND: 'id',
    STORE_ROLE_IDS: 'r-store', SESSION_TTL_SECONDS: '28800',
    LOGIN_NIK_MAX_LENGTH: '100', LOGIN_PASSWORD_MAX_LENGTH: '1024',
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: '900', LOGIN_RATE_LIMIT_IP_MAX: '100',
    LOGIN_RATE_LIMIT_IDENTITY_IP_MAX: '10', READ_RATE_LIMIT_WINDOW_SECONDS: '60',
    READ_RATE_LIMIT_ACCOUNT_MAX: '120', API_RATE_LIMIT_WINDOW_SECONDS: '60',
    API_RATE_LIMIT_IP_MAX: '300', JSON_BODY_LIMIT_BYTES: '16384', UPSTREAM_TIMEOUT_MS: '10000',
  }
}
```

`Secret`/`RoleID`/`StoreID`/`Code`/`Label` **hanya header fixture test**, tidak boleh menjadi fallback master produksi. Gate R1 tetap wajib.

### R3. Config: Bentuk Return dan Test Lengkap

**Files:** `backend/src/config.js`, `backend/test/config.test.js`, `backend/.env.example`.

- [ ] Buat `config.test.js` berikut terlebih dahulu, jalankan `node --test test/config.test.js`; hasil awal module-not-found, bukan dianggap lulus.

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'
test('config valid dan field kanonik', () => {
  const c = readConfig(makeEnv())
  assert.equal(c.port, 3305)
  assert.equal(c.trustProxy, false)
  assert.equal(c.sessionTtlSeconds, 28800)
  assert.deepEqual(c.allowedRoleIds, ['r-store'])
  assert.equal(c.masterHeaders.userPassword, 'Secret')
})
for (const patch of [
  { STORE_ROLE_IDS: '' }, { SESSION_TTL_SECONDS: '0' },
  { PORT: '3305oops' }, { REDIS_NAMESPACE: 'portal:v1' },
  { CORS_ORIGINS: '*' }, { CORS_ORIGINS: 'null' },
  { TRUST_PROXY: 'true' }, { GOOGLE_USER_PASSWORD_HEADER: '' },
  { NODE_ENV: 'production', REDIS_URL: 'redis://127.0.0.1:6379' },
]) {
  test(`config menolak ${Object.keys(patch).join(',')}`, () => {
    assert.throws(() => readConfig({ ...makeEnv(), ...patch }))
  })
}
test('error tidak membocorkan secret', () => {
  assert.throws(() => readConfig({ ...makeEnv(), REDIS_URL: 'secret-marker' }),
    e => !e.message.includes('secret-marker'))
})
```

- [ ] Implementasikan `readConfig(env)` mengembalikan object dengan nama exact: `nodeEnv`, `host`, `port`, `corsOrigins` (array origin), `trustProxy` (`false` atau array proxy), `redisUrl`, `namespace`, `googleEmail`, `googlePrivateKey`, `authSpreadsheetId`, `sheetNames:{user,role,store}`, `masterHeaders:{userPassword,roleId,storeId,storeCode,storeName}`, `storeReferenceKind`, `allowedRoleIds`, `sessionTtlSeconds`, `nikMaxLength`, `passwordMaxLength`, `jsonBodyLimitBytes`, `upstreamTimeoutMs`, `limits`.
- [ ] `limits` memakai keys `loginIp`, `loginIdentityIp`, `readAccount`, `apiIp`; setiap value `{ limit:number, windowSeconds:number }`, dipetakan dari env template. Tidak mengonsumsi submit limit atau spreadsheet operasional untuk auth-only.
- [ ] Integer: regex `^[0-9]+$`, lalu `Number.isSafeInteger`, `>0`; port <=65535. Role CSV ditrim per elemen, elemen kosong/duplikat ditolak. Nilai credential/private key tidak ditrim; newline `\\n` private key diubah ke newline saat dipakai JWT Google.
- [ ] Origin: `new URL(value).origin` harus sama persis nilai env (tanpa trailing slash/path/query/auth), protocol http/https; production hanya https. Redis protocol redis/rediss, produksi hanya rediss. Namespace wajib mulai `bucket-list:`. Jangan tampilkan nilai invalid pada error.
- [ ] Mapping header wajib nonkosong, distinct untuk field satu sheet; `storeReferenceKind` hanya `id`/`code`. `TRUST_PROXY=false` default; daftar proxy selain itu baru diterima setelah operator mengonfirmasi format address/subnet tepercaya menurut Express. Jangan menerima `true` atau angka hop tebakan.
- [ ] Tambahkan variable mapping header dan batas input ke `.env.example`, **kosong untuk mapping**, komentar menunggu kontrak pemilik. Nilai approved masuk env lokal operator, bukan mengganti fixture.
- [ ] Jalankan test sampai lulus; checkpoint Task 1. Perintah commit: `git add backend/package.json backend/package-lock.json backend/.env.example backend/src/errors.js backend/src/config.js backend/test/helpers.js backend/test/config.test.js`, lalu `git commit -m "chore(auth): define validated runtime config"`.

### R4. Parser Master Tanpa Koneksi Jaringan

**Files:** `backend/src/master.js`, `backend/test/master.test.js`.

**Exports exact:** `parseMaster({userRows,roleRows,storeRows}, config)` dan `createMasterLoader({sheets,config})`, hasil loader function `loadMaster()`.

- [ ] Test fixture raw berikut melalui `parseMaster` dengan `readConfig(makeEnv())`:

```js
const raw = {
  userRows: [['id','user','Nama','role_id','store','Secret'],
    ['u-a','00123','PIC A','r-store','s-a',' pass ']],
  roleRows: [['RoleID'], ['r-store']],
  storeRows: [['StoreID','Code','Label'], ['s-a','A492','Toko A']],
}
const parsed = parseMaster(raw, readConfig(makeEnv()))
assert.equal(parsed.accounts[0].password, ' pass ')
assert.equal(parsed.accounts[0].nik, '00123')
assert.equal(parsed.stores.get('s-a').code, 'A492')
assert.throws(() => parseMaster({ ...raw, userRows: [['id']] }, readConfig(makeEnv())),
  { code: 'SERVICE_UNAVAILABLE' })
```

- [ ] Isi import `node:test`, assert, parser, config dan helper; bungkus kode dalam `test('parser preserves source text', ...)`. Tambahkan test header duplikat, ID akun/role/store duplikat, store code duplikat, row wajib kosong, referensi hilang, NIK sama ID berbeda dibolehkan. Semua error schema `SERVICE_UNAVAILABLE`; kredensial salah bukan error parser.
- [ ] Implementasi index header dari row pertama exact case/spasi. Jangan trim header supaya yang salah terlihat benar. Abaikan hanya row yang semua cell kosong; row pendek diisi string kosong lalu validasi. Jangan `Number()` NIK/code/ref. Gunakan string source; field identitas kosong atau whitespace-only ditolak, jangan normalisasi diam-diam.
- [ ] `stores` Map keyed ID jika referenceKind id; jika code, Map keyed code dan `Account.storeId` memuat referensi code sumber. Tolak duplikasi/ambigu, bukan pilih row pertama. Account/role/store invalid gagal tertutup; catat ke operator bahwa master invalid perlu diperbaiki tanpa menampilkan row mentah ke user.
- [ ] Test `storeReferenceKind=code` memakai `user.store='A492'`, expect `stores.get('A492')`. Jalankan `node --test test/master.test.js`.

### R5. Adapter Sheets Read-Only

- [ ] `createMasterLoader` memanggil `sheets.spreadsheets.values.batchGet` untuk tiga tab config dengan scope read-only saat client dibuat di server. Escape nama tab: `'` menjadi `''`, bentuk range `'nama tab'!A:ZZ`. Range hanya berasal config. Jangan tambah fallback database portal.
- [ ] Kirim `valueRenderOption:'FORMATTED_VALUE'`; validate hasil teks ID terhadap sampel tersanitasi untuk memastikan nol awal tersedia pada sumber. Nol awal yang sudah hilang di Sheets tidak dapat direkonstruksi dengan tebakan.
- [ ] Panggilan Google memakai timeout config sesuai API googleapis versi hasil install; context7 wajib. Pastikan response tepat tiga valueRanges; `.values` kosong gagal tertutup. Tidak cache master antarreques. Jangan menganggap batchGet menjamin snapshot transaksional antar-tab; inkonsistensi referensi tetap ditolak.
- [ ] Tambah fake `sheets.spreadsheets.values.batchGet` yang merekam args dan mengembalikan `{data:{valueRanges:[{values:raw.userRows},{values:raw.roleRows},{values:raw.storeRows}]}}`; assert spreadsheetId/range benar, parser dipakai, method write tidak pernah dipanggil.
- [ ] Fake throw error berisi `secret-marker`; loader menolak `SERVICE_UNAVAILABLE` dan message tidak memuat marker. Jalankan `node --test test/master.test.js`; checkpoint master parser/adapter. Jangan konek produksi untuk membuktikan unit test.

### R6. Domain Login: Fixture Harness dan Assertion

**Files:** `backend/src/auth.js`, `backend/test/auth.test.js`.

- [ ] Tambahkan harness berikut ke test. `assertStoreScope` pada contoh Task 2 diimpor dari `guards.js` setelah R9; jangan membuat export ganda di auth.js.

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuth } from '../src/auth.js'
import { makeMaster, makeSessions } from './helpers.js'
function harness() {
  const master = makeMaster()
  const sessions = makeSessions()
  let clock = 1_800_000_000_000
  let count = 0
  const auth = createAuth({
    loadMaster: async () => master, sessions, allowedRoleIds: ['r-store'],
    ttlSeconds: 60, now: () => clock,
    randomToken: () => (++count).toString(16).padStart(43, 'a'),
    nikMaxLength: 100, passwordMaxLength: 1024,
  })
  return { auth, master, sessions, tick: ms => { clock += ms } }
}
test('NIK duplikat tepat satu password cocok', async () => {
  const h = harness()
  const a = await h.auth.login('00123', ' pass ')
  assert.equal(a.user.id, 'u-a')
  assert.equal(a.user.storeCode, 'A492')
  assert.equal(a.expiresAt, 1_800_000_060_000)
  assert.equal('password' in a.user, false)
  await assert.rejects(h.auth.login('00123', 'pass'), { code: 'INVALID_CREDENTIALS' })
  h.master.accounts[1].password = ' pass '
  await assert.rejects(h.auth.login('00123', ' pass '), { code: 'INVALID_CREDENTIALS' })
})
test('expiry absolut dan revoke', async () => {
  const h = harness()
  const a = await h.auth.login('00123', ' pass ')
  h.tick(30_000)
  assert.equal((await h.auth.authenticate(a.token)).expiresAt, a.expiresAt)
  h.tick(30_000)
  await assert.rejects(h.auth.authenticate(a.token), { code: 'SESSION_INVALID' })
  const b = await h.auth.login('00123', ' pass ')
  await h.auth.logout(b.token)
  await assert.rejects(h.auth.authenticate(b.token), { code: 'SESSION_INVALID' })
})
test('store berubah mencabut sesi lama', async () => {
  const h = harness()
  const a = await h.auth.login('00123', ' pass ')
  h.master.accounts[0].storeId = 's-b'
  await assert.rejects(h.auth.authenticate(a.token), { code: 'ACCESS_DENIED' })
  assert.equal(h.sessions.rows.has(a.token), false)
})
```

- [ ] Tambah test Account hilang, role berubah, loadMaster throw, Redis create/get/delete throw, login Admin, input bukan string/kosong/oversize, nama berubah dan token collision. Test input spasi password valid tetap lolos bila cocok master; jangan wajibkan kompleksitas password untuk login existing.
- [ ] Implementasi `createAuth` sesuai signature harness. Defaults produksi `now=Date.now`, `randomToken=()=>randomBytes(32).toString('base64url')`. Input NIK tidak dikonversi ke angka dan tidak dinormalisasi diam-diam; password exact. Gunakan SHA-256 digest fixed-size + timingSafeEqual untuk membandingkan semua kandidat NIK; pilih hanya jika tepat satu cocok.
- [ ] Principal dibangun eksplisit enam field `id`, `nik`, `name`, `roleId`, `storeCode`, `storeName`; jangan spread Account. Simpan Session hanya accountId/roleId/storeCode/issuedAt/expiresAt. Collision store create menolak `503`, tidak retry tanpa batas.
- [ ] authenticate: get sesi → cek bentuk/expiry → load master terkini → temukan akun ID tepat satu → role masih allowed dan sama sesi → store valid dan sama sesi → return principal terkini. Akun hilang memakai `SESSION_INVALID`; role/store berubah `ACCESS_DENIED`; kedua kondisi mencoba delete sebelum mengembalikan error. Jika delete gagal, return `503`, request tetap ditolak. Nama/NIK terkini boleh berubah tanpa memperpanjang expiry.
- [ ] logout hanya memanggil sessions.delete; tidak membaca master, sehingga master down tidak mencegah revoke. Redis error selalu sanitasi `503`.
- [ ] Jalankan `node --test test/auth.test.js`; commit checkpoint Task 2/3 domain hanya setelah seluruh test saat ini hijau. Jangan menandai Redis nyata sudah teruji.

### R7. Redis: Bentuk Factory, Key dan Lua Exact

**Files:** `backend/src/redis.js`, `backend/test/redis.test.js`.

**Export:** `createRedisServices({client,namespace,now=Date.now})` menghasilkan `{sessions,limiter}`. Koneksi dibuat di server, bukan saat import module. `sessions.create` resolve void; jika Redis `SET NX` tidak berhasil, throw `503`.

- [ ] Key sesi `${namespace}:session:${sha256(token)}`; key limiter `${namespace}:limit:${bucket}:${sha256(key)}`. Gunakan bucket konstan aplikasi, bukan input browser. SHA menggunakan hex string. Session JSON divalidasi saat dibaca, corrupt data ditolak `503`, tidak lolos auth.
- [ ] Redis `SET` memakai `NX` dan expiry absolute milidetik (`PXAT` sesuai API versi client terpasang). `get` tidak menulis ulang TTL. Semua method Redis gagal disanitasi dengan fault. Set client `disableOfflineQueue:true`, bounded connect/command timeout sesuai API terpasang; deadline aplikasi saja tidak boleh membiarkan command menumpuk saat Redis down. Jangan mencetak error Redis yang berisi URL.
- [ ] Gunakan script limiter berikut dan konversi hasil numeric. Jika TTL <=0 (key corrupt/tanpa expiry), error `503` agar tidak membiarkan limiter permanen/tanpa batas.

```lua
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return {count, redis.call('PTTL', KEYS[1])}
```

`ARGV[1]=windowSeconds*1000`; `allowed=count<=limit`; `retryAfter=Math.max(1,Math.ceil(ttlMs/1000))`. Jangan extend expiry setiap request.

- [ ] Integration test membutuhkan `.env.test` ignored dengan `TEST_REDIS_URL` disposable yang operator setujui. Jika tidak ada, script keluar gagal dengan pesan `TEST_REDIS_URL wajib menunjuk Redis test`; jangan skip diam-diam atau fallback `REDIS_URL`.
- [ ] Dalam test buat dua client, namespace acak `bucket-list:test:${randomUUID()}`. Uji create/get/delete lintas client, TTL absolute via `pTTL`, collision tidak overwrite, limit 2 lalu request ke-3 rejected, TTL tidak naik setelah consume berikutnya. `finally` hanya delete key dengan namespace acak milik test dan close kedua client; tidak menghapus namespace lain.
- [ ] Jalankan `npm run test:redis`; simpan hasil nyata. Jika tidak tersedia test Redis, checkpoint ini blocked. Commit `feat(auth): add isolated sessions and Redis limits` setelah unit + integrasi lulus.

### R8. App Factory dan Middleware Order

**Files:** `backend/src/app.js`, `backend/src/guards.js`, `backend/test/http.test.js`.

**Export exact:** `createApp({config,auth,limiter})`, `createRequireStore({auth,limiter,config})`, `parseBearer(req)`, `assertStoreScope(principal,storeCode)`.

Urutan Express wajib:

1. Set trust proxy dari config, disable x-powered-by, Helmet dan no-store pada `/api` termasuk error/404.
2. CORS exact allowlist; missing Origin boleh untuk non-browser. Origin tidak diizinkan ditolak `403` tanpa ACAO. Preflight allowed `204`, tanpa akses master atau auth. Expose `Retry-After` agar fetch frontend bisa membacanya lintas origin.
3. API IP limiter sebelum parser JSON; login IP limiter tambahan untuk path login. Gunakan `req.ip` dari trusted proxy config, bukan header langsung.
4. Parser JSON strict, limit byte config; media type login bukan JSON ditolak `400` sesuai kontrak plan, bukan HTML error.
5. Route login: validate field exact/length → consume loginIdentityIp key `JSON.stringify([nik,req.ip])` → auth.login.
6. `/me`: parseBearer → auth.authenticate → consume readAccount berdasarkan `user.id` → return data publik. Jangan hanya readAccount tanpa limiter IP sebelum autentikasi karena master dapat dibanjiri token acak.
7. `/logout`: parseBearer → sessions revoke melalui auth.logout, tanpa loadMaster, tanpa readAccount. API IP limiter tetap berlaku.
8. Unknown route `404`, error middleware paling akhir.

- [ ] `parseBearer` menerima satu header Authorization format `Bearer ` + token 43 karakter `[A-Za-z0-9_-]`. Tolak query token, cookie, lebih dari satu Authorization (cek `req.rawHeaders`), token kosong/extra whitespace/comma. Invalid menjadi `401 SESSION_INVALID`. Prefix Bearer case-insensitive menurut skema HTTP; token case-sensitive.
- [ ] `assertStoreScope` bandingkan exact storeCode dengan principal; berbeda `404 NOT_FOUND`. Bukan handler data; downstream wajib memakai principal sebagai scope query juga.
- [ ] Error JSON parser syntax → `400`; entity.too.large → `413`; AppError sesuai code/status; unknown → `500 INTERNAL_ERROR`. Jangan return error.message luar tabel. `429` set Retry-After positive integer. Semua error no-store.
- [ ] Test satu request each untuk status 400/401/403/404/413/429/503; assert body exact `{error:{code,message}}`, tidak ada stack/token/secret. Service fault login memakai `503`, bukan menyamarkan outage sebagai password salah.

### R9. HTTP Test Harness Runnable dan Bukti FR-02

- [ ] Buat helper HTTP test berikut di `http.test.js`, import createApp/config/helpers/fault/guard. Gunakan callback untuk cleanup pada semua assertion gagal.

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'
import { createRequireStore, assertStoreScope } from '../src/guards.js'
test('guard membatasi scope Store A', async t => {
  const token = 'a'.repeat(43)
  const user = { id:'u-a', nik:'00123', name:'PIC A', roleId:'r-store', storeCode:'A492', storeName:'Toko A' }
  const config = readConfig(makeEnv())
  const auth = {
    async login() { return { token, user, expiresAt:1_800_000_060_000 } },
    async authenticate() { return { user, expiresAt:1_800_000_060_000 } },
    async logout() {},
  }
  const limiter = { async consume() { return { allowed:true, retryAfter:1 } } }
  const app = createApp({ config, auth, limiter })
  // createApp error/404 middleware sudah terpasang. Tambah route test pada app
  // terpisah agar tidak terletak sesudah terminal 404 middleware.
  const { default: express } = await import('express')
  const probe = express()
  probe.get('/test/stores/:code', createRequireStore({auth,limiter,config}), (req,res,next) => {
    try {
      assertStoreScope(res.locals.principal, req.params.code)
      res.json({store:res.locals.principal.storeCode})
    } catch (e) { next(e) }
  })
  probe.use((e,req,res,next) => { res.status(e.status ?? 500).json({error:{code:e.code}}) })
  const server = probe.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve,reject) => server.close(e => e ? reject(e) : resolve())))
  const base = `http://127.0.0.1:${server.address().port}`
  const headers = { Authorization:`Bearer ${token}` }
  assert.equal((await fetch(`${base}/test/stores/A492`,{headers})).status,200)
  assert.equal((await fetch(`${base}/test/stores/B001?store=A492`,{headers})).status,404)
  assert.equal(typeof app.listen, 'function')
})
```

- [ ] Tambahkan test server `createApp` sesungguhnya untuk login→me→logout dengan fake auth state, preflight allowed/denied, `Retry-After` exposed, no-store, query/store palsu login ditolak, unknown routes 404. Auth fake malformed token tetap harus ditolak parser sebelum authenticate dipanggil.
- [ ] Gunakan `node:http.request` untuk test raw duplicate Authorization, sebab fetch biasanya menormalisasi duplicate. Untuk proxy spoof test, limiter fake merekam IP key; kirim X-Forwarded-For, assert key tetap loopback saat TRUST_PROXY=false.
- [ ] Jalankan `npm test` dari backend; test failure tidak boleh tertutup oleh test-only middleware. Checkpoint Task 4 baru lulus setelah app HTTP dan domain sama-sama hijau.

### R10. Server Wiring dan Kegagalan Startup

**Files:** `backend/src/server.js`.

- [ ] Urutan startup: `readConfig(process.env)` → buat Redis client konfigurasi R7 → connect Redis → GoogleAuth scope `https://www.googleapis.com/auth/spreadsheets.readonly` → sheets client → createMasterLoader → createRedisServices → createAuth → createApp → listen. Adapter master gagal tetap fail-closed saat request; jangan mengklaim credential Google valid hanya karena object client berhasil dibuat.
- [ ] Pemrosesan private key `replace(/\\n/g,'\n')` hanya pada nilai credential runtime; jangan print key. `auth` menerima config TTL/length/roleIds dan session adapter.
- [ ] Connection error Redis handler hanya log kode sanitasi, bukan raw error. Startup failure exit nonzero tanpa membuka listener. SIGINT/SIGTERM tutup listener lalu Redis, deadline shutdown terbatas; jangan hang tanpa batas.
- [ ] Jalankan lokal hanya setelah operator menyiapkan env. Jika credential belum disediakan, unit test tetap boleh dilanjutkan, tetapi integrasi ditandai blocked. Commit HTTP/server memakai file explicit setelah diff/test/secret review.

### R11. Frontend Client Contract dan Test Setup

**Files:** `frontend/src/auth/session.ts`, `session.test.ts`, `frontend/package.json`.

Jangan buat React provider sebelum helper session test hijau. Pin signature berikut:

```ts
export type User = { id:string; nik:string; name:string; roleId:string; storeCode:string; storeName:string }
export type Identity = { user:User; expiresAt:number }
export type StoragePort = Pick<Storage,'getItem'|'setItem'|'removeItem'>
export type SessionClient = {
  login(nik:string,password:string):Promise<Identity>
  restore():Promise<Identity|null>
  logout():Promise<void>
  clear():void
}
// storage boleh null ketika akses window.sessionStorage sendiri melempar.
// fetchImpl default globalThis.fetch; now default Date.now.
export function createSessionClient(options: {
  baseUrl:string; storage:StoragePort|null; fetchImpl?:typeof fetch;
  now?:()=>number; timeoutMs?:number;
}):SessionClient
```

- [ ] Storage key exact `bucket-list:v1:token`; hanya token disimpan, bukan password/Principal. Token tetap private closure, tidak masuk return Identity. clear menaikkan generation dan abort in-flight requests, menghapus token lokal/storage.
- [ ] `restore()` tanpa token return null tanpa HTTP; token ada GET /auth/me. `401/403` clear lalu return null. `503`, malformed response dan jaringan gagal throw error aman (jangan tampilkan HTML/raw error server) dan provider unavailable, bukan shell lama. Jangan hapus token hanya karena outage restore sementara.
- [ ] `logout()` salin token, clear segera, POST /auth/logout memakai salinan; reject jika server gagal revoke. Kegagalan removeItem storage bisa menyisakan token pada browser; UI harus memperingatkan sesi server belum/atau sudah dicabut sesuai hasil. Untuk kasus storage ditolak, pakai fallback memory instance yang sama.
- [ ] `login()` hanya menyimpan token jika response shape valid, expiry finite >now, User enam field string, dan generation masih sama. Response lama sesudah clear/login lain melempar AbortError dan tidak mengubah state/storage. Jangan cache Principal lintas login.
- [ ] URL base divalidasi origin HTTP(S)+path API tanpa credential/query/hash; produksi HTTPS. Semua fetch `credentials:'omit'`, `cache:'no-store'`, signal AbortController, timeout terbatas. Timeout logout berarti revoke belum terkonfirmasi.
- [ ] Request state-changing tidak diulang otomatis. Error typed `code`, `status`, `retryAfterSeconds` dari Retry-After integer; tidak memerlukan library baru.
- [ ] Untuk menghindari test file ikut build Vite (`tsconfig.app` tidak memuat Node types), pindahkan test menjadi **`frontend/test/session.test.ts`**, bukan path lama di `src/auth`. Tidak tambahkan Node import ke file UI. Test memakai import `../src/auth/session.ts`; native Node stripping wajib diverifikasi R1. Set script `"test:auth":"node --test test/session.test.ts"`. Jika runtime tidak mendukung, berhenti dan minta runtime yang memenuhi syarat, bukan tambahkan runner acak.

### R12. Test Client yang Bisa Disalin

- [ ] Buat `frontend/test/session.test.ts` dengan fixture berikut dan jalankan `npm run test:auth` merah sebelum implementasi.

```ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionClient } from '../src/auth/session.ts'
const user = { id:'u-a',nik:'00123',name:'PIC A',roleId:'r-store',storeCode:'A492',storeName:'Toko A' }
const token = 'a'.repeat(43)
const expiresAt = 1_800_000_060_000
const now = () => 1_800_000_000_000
const json = (value:unknown,status=200) => new Response(JSON.stringify(value),{
  status,headers:{'Content-Type':'application/json'},
})
test('storage blocked memakai memory tanpa token URL', async () => {
  let calls = 0
  const storage = {
    getItem(){throw Error('blocked')},setItem(){throw Error('blocked')},removeItem(){throw Error('blocked')},
  }
  const fetchImpl:typeof fetch = async (input,init) => {
    assert.equal(String(input).includes(token),false)
    assert.equal(init?.credentials,'omit')
    assert.equal(init?.cache,'no-store')
    if (++calls === 1) return json({token,user,expiresAt})
    assert.equal(new Headers(init?.headers).get('Authorization'),`Bearer ${token}`)
    return json({user,expiresAt})
  }
  const client = createSessionClient({baseUrl:'https://api.example.invalid/api/v1',storage,fetchImpl,now})
  assert.equal((await client.login('00123',' pass ')).user.id,'u-a')
  assert.equal((await client.restore())?.user.storeCode,'A492')
})
test('response login lama tidak membangkitkan sesi sesudah clear', async () => {
  let release!:(response:Response)=>void
  const pending = new Promise<Response>(resolve => {release=resolve})
  const client = createSessionClient({baseUrl:'https://api.example.invalid/api/v1',storage:null,
    fetchImpl:async()=>pending,now})
  const login = client.login('00123',' pass ')
  const rejected = assert.rejects(login,{name:'AbortError'})
  client.clear()
  release(json({token,user,expiresAt}))
  await rejected
  assert.equal(await client.restore(),null)
})
```

- [ ] Tambah test password JSON exact termasuk spasi, `401/403` clear, `503` reject tetapi restore dapat dicoba lagi, malformed response tidak menyimpan token, 429 membaca Retry-After, logout 503 tetap clear lokal dan throw. Test stale restore bersamaan login baru memakai deferred response sama pola test di atas.
- [ ] Implementasikan helper sesuai R11, jalankan sampai hijau. Checkpoint transport/session bukan klaim UI diuji.

### R13. Provider: Transisi State Tanpa Ambiguitas

**Files:** `frontend/src/auth/auth-provider.tsx`, `frontend/src/App.tsx`.

**Public hook:** `useAuth()` mengembalikan `{status,user,error,retryAfterSeconds,login,logout,retryRestore}`. `status` union `restoring | anonymous | authenticated | unavailable`; pending submit form state lokal terpisah. `user` null selain authenticated.

| Kejadian | State berikutnya | Aksi |
|---|---|---|
| Mount | restoring | restore; satu client per mounted provider |
| Restore null / 401 / 403 | anonymous | kosongkan user |
| Restore sukses | authenticated | simpan user dan expiry server |
| Restore 503/network | unavailable | user null, tampil retryRestore |
| Login sukses | authenticated | kosongkan password di form |
| Login gagal | anonymous | tampil error aman; jangan cache password |
| Logout dimulai | anonymous | clear UI segera, invalidate operation lama |
| Logout gagal revoke | anonymous | tampil warning server belum terkonfirmasi |
| Expiry lokal tercapai | anonymous | clear token dan user; bukan refresh expiry |

- [ ] Client dibuat stabil sekali (`useState` lazy/`useRef`), bukan setiap render. Storage getter dibungkus try/catch. Base URL hanya `import.meta.env.VITE_API_BASE_URL`, bukan hardcoded server tertentu.
- [ ] Provider punya generation/cleanup guard juga: Promise restore yang sudah resolve di client tetapi callback React terlambat setelah logout tidak boleh setUser. Effect StrictMode cleanup membatalkan penerapan hasil, bukan menggandakan login. Timer expiry dihitung server expiresAt; set ulang hanya jika Identity baru, clear saat unmount/logout.
- [ ] App anonymous menampilkan LoginForm; restoring Spinner dengan teks; unavailable Alert + tombol Coba Lagi; authenticated shell nama/store dan logout. Bukan daftar artikel kosong yang tampak fitur selesai. Escape teks melalui React biasa.

### R14. Form shadcn dan Check UI

**Files:** `frontend/src/auth/login-form.tsx`, komponen UI registry, package/lockfile bila CLI menambah dependency.

- [ ] Load skill shadcn/shadcn-ui dan MCP shadcn. Baca `docs/llms.txt`, `components.json`, Button/theme existing. Gunakan docs CLI yang terpasang untuk field/input/alert/spinner dan fetch URL dokumentasi; jangan menebak API Radix karena project Base UI.
- [ ] Dari frontend jalankan `npx shadcn@latest add @shadcn/field @shadcn/input @shadcn/alert @shadcn/spinner` hanya untuk komponen belum ada. Jangan pakai --overwrite atau ubah preset. Baca diff hasil generator.
- [ ] Form `onSubmit` preventDefault → cek NIK/password nonkosong tanpa trim password → set pending → await login → clear password saat sukses → finally pending false. `FieldLabel htmlFor`, `id`, `name`, `autoComplete='username'/'current-password'`, NIK `type=text`.
- [ ] Password toggle Button `type=button`, `aria-label` sesuai tampil/sembunyi; tombol submit dan logout `rounded-full`. `aria-invalid`/FieldError untuk validasi lokal; error request dalam Alert aria-live. Fokus error/form control saat gagal, loading teks dan Spinner; disabled mencegah double-submit, bukan kontrol keamanan.
- [ ] Uji manual dengan backend fixture/staging: password spasi, NIK nol awal, wrong password, Tab/Enter/toggle, pending, 429, 503, restore reload, logout gagal, expiry, iframe storage blocked. Catat tiap hasil pass/fail pada memory, bukan sekadar "UI aman".
- [ ] Jalankan `npm run test:auth`, `npm run lint`, `npm run build`. Jika scaffold lint sebelumnya gagal, catat baseline dan fix hanya yang terkait; jangan disable aturan. Commit file auth/App/UI terpilih dan lockfile, tidak staging file user lain.

### R15. Staging, Acceptance dan Handoff

- [ ] Jangan membuat `_headers` produksi sebelum operator memberikan origin final dan rantai iframe aktual. Setelah tersedia, buat HTTP headers Cloudflare dengan connect-src API exact dan frame-ancestors hanya origin disetujui; cek CSP tidak memblokir style Base UI yang benar-benar dipakai. Tidak menambahkan unsafe-eval/wildcard demi meloloskan test.
- [ ] Uji preflight dari frontend origin (bukan menganggap request berasal Google Sites), expose Retry-After, no-store API, HTTPS; parent di luar allowlist tidak boleh embed. Origin opaque/null: gunakan akses langsung, bukan allowlist null.
- [ ] Uji master staging read-only dan Redis test lintas dua instance: revoke di instance A membuat `/me` instance B ditolak; TTL tetap absolute; perubahan role/store menghapus akses request berikutnya. Jangan memodifikasi role produksi demi test.
- [ ] Jalankan urutan final: backend `npm test`, backend `npm run test:redis`, frontend `npm run test:auth`, frontend `npm run lint`, frontend `npm run build`, audit kedua folder, root `git diff --check`. Semua output disimpan ringkas pada memory tanpa secret.
- [ ] Review staged `git diff --cached --name-only` dan `git diff --cached --check`; pastikan `.env`/credential/node_modules/build tidak tracked. Commit hanya jika task terkait lulus; external gate belum tersedia berarti status partial/blocked, bukan selesai.
- [ ] Laporkan FR-01 selesai hanya jika login/logout/reload/expiry nyata lulus. FR-02 pada tahap ini membuktikan guard auth/scope, bukan endpoint artikel/feedback yang belum ada; catat kewajiban menerapkan guard pada tiap endpoint bisnis di fase berikutnya.

### Checklist Reviewer Akhir

- [ ] Tidak ada header/password/master role produksi yang ditebak.
- [ ] Satu sumber signature: runbook; export/import auth/guard/client konsisten.
- [ ] Semua snippet fixture dummy; tidak ada secret atau URL privat disalin.
- [ ] Sesi bukan JWT/cookie; expiry GET tidak diperpanjang; perubahan store tidak memberi akses baru tanpa login.
- [ ] Login salah seragam; outage jelas 503; logout gagal tidak diklaim revoke sukses.
- [ ] Tidak ada request stale menghidupkan user sesudah logout; storage blocked diuji.
- [ ] Tidak ada guard test-only/route probe ikut produksi.
- [ ] Cloudflare/CSP/iframe diuji aktual atau dinyatakan blocked.
- [ ] Scope tetap FR-01/FR-02, bukan implementasi seluruh MVP.
