# FR-09, FR-10, FR-11 Feedback Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. `subagent-driven-development` hanya jika pemilik meminta delegasi. Steps use checkbox (`- [ ]`) syntax for tracking. Jangan memakai git worktree.

**Goal:** Membaca master TP/alasan dari Sheets, menampilkan feedback tersimpan secara read-only, dan menyimpan satu feedback store–SKU–batch beserta seluruh status sumber tanpa sukses palsu atau duplikasi.

**Architecture:** Pertahankan Express/Redis dan Vite React existing. Kerjakan master dan pembacaan hasil terlebih dahulu; submit baru dibuka setelah gate kontrak legacy, writer AppSheet, serta audit/rekonsiliasi disahkan. Usulan writer memakai satu `spreadsheets.batchUpdate` untuk Input + status Data + audit COMMITTED, journal PREPARED persisten sebelum mutasi, dan gate writer global fail-closed; keputusan ini belum merupakan izin membuat sheet atau mengaktifkan write.

**Tech Stack:** Node.js ESM >=22.12, Express `^5.3.0`, googleapis `^190.0.0`, redis `^6.4.0`; React `^19.3.1`, TypeScript, Vite `^8`, shadcn/ui **base-luma/Base UI**, npm; `node:test` + `node:assert/strict` existing.

**Spec:** `docs/prd.md` v1.2 §§4–9, 11–14; `docs/flow.md` v1.1 §§4–8; keputusan lebih baru dalam `docs/MEMORY.md`. R0 di bawah menjadi catatan keputusan tambahan setelah disahkan pemilik.

## Global Constraints

- `Input.id = Data.Key Unique` persis; tanggal ID berasal dari batch sumber, bukan tanggal submit.
- `Bucket List Input.Status Pengerjaan` tetap `Not Done`.
- Seluruh baris Data kelompok cocok menjadi `Status = Done`, `Status Download = NO`.
- Sukses hanya setelah read-back mengonfirmasi Input, seluruh status, dan audit operasi.
- Tidak ada edit, upload, report, ekspor, Admin, multi-Sloc, atau endpoint lintas toko.
- Tidak mengubah nama/header empat sheet existing; tidak menimpa formula.
- Field nilai uang tetap tidak dibawa API/frontend, mengikuti keputusan pemilik untuk FR-07/08.
- Role dengan referensi master valid mengikuti auth existing; jangan memperkenalkan kembali `STORE_ROLE_IDS`.
- Semua endpoint operasional memakai `createRequireStore` dan pemeriksaan store server-side.
- Frontend wajib skill `shadcn`, `shadcn-ui`, MCP shadcn, dan `docs/llms.txt`. Semua tombol aksi `rounded-full`.
- Pakai komponen source existing, alias `@/`, Base UI `render` bila perlu custom trigger; jangan menyalin API Radix `asChild`.
- Tidak menambah dependency/test framework, membaca `.env` nyata, menjalankan migrasi, membuat sheet, atau menulis staging/produksi tanpa izin.
- Tidak membuat commit otomatis. Blok checkpoint di setiap task hanya dijalankan jika pemilik meminta commit.
- Jangan menandai FR-07/08 selesai: gate UAT/staging sebelumnya masih terbuka.

---

## 0. Cara menjalankan untuk agent konteks kecil

1. Baca `docs/MEMORY.md`, dokumen ini bagian kontrak, lalu **satu task aktif saja**. Baca file pada daftar task tersebut; jangan membaca seluruh repo setiap giliran.
2. Jalankan `git status --short`. Pertahankan perubahan yang bukan milik task. Baseline saat plan ditulis: memory dan plan FR-07/08 sudah modified; plan auth untracked.
3. Task 1/R0 adalah gate. Draft ini boleh direview sekarang; usulan yang belum disahkan bukan fakta operasional.
4. Untuk setiap task: tulis test, jalankan dan pastikan kegagalan memang berasal dari perilaku yang belum ada, buat perubahan minimal, ulangi test, jalankan regression task, review diff.
5. Jika hasil berbeda dari expected, berhenti di task tersebut. Jangan menonaktifkan test, mengubah data production, atau melompati gate.
6. Setelah task: update `docs/MEMORY.md` dengan file, hasil command nyata, status partial/completed/blocked, dan nomor langkah berikutnya. Jangan menyalin secret/payload operasional.

**Pemisahan deliverable:** Task 2–4 = FR-11 dan FR-10 backend read-only; Task 5–8 = fondasi FR-09/09A; Task 9–11 = client/UI; Task 12 = gate integrasi. Satu plan dipakai karena form, master, source version, dan hasil read-only berbagi kontrak. Tidak perlu tiga implementasi source/parser yang berbeda.

### Fakta repo yang sudah diperiksa

- `backend/src/bucket-source.js`: membaca Data/Input `A:T`, parser sudah memvalidasi 20 header; feedback saat ini hanya berisi `id`, `batch`, `workStatus`, `storeCode`, `sku`. Field hasil lengkap dan nomor baris fisik belum tersedia.
- `backend/src/articles.js`: `sumDecimals` exact memakai BigInt; status `PENDING`/`DONE`/`REVIEW`; detail belum memiliki versi sumber.
- `backend/src/app.js`: `createApp({ config, auth, limiter, articles })`, error sanitasi terpusat, JSON parser lokal route, CORS POST sudah tersedia. Error saat ini belum memiliki kode konflik.
- `backend/src/redis.js`: `createRedisServices` baru mengembalikan `sessions` dan `limiter`; jangan menganggap lock sudah ada.
- `frontend/src/auth/session.ts`: `SessionClient.get` tersedia; belum ada authorized POST bisnis. Jangan memakai `login()` untuk submit atau mengambil token keluar closure.
- `frontend/src/articles/articles-page.tsx`: pemilik shell/list/detail, refresh/requestKey/AbortController dan cooldown. Jangan mengganti shell/sidebar atau menambah router hanya untuk feedback.
- `frontend/components.json`: `style: base-luma`, `rsc: false`, alias `@/`, ikon lucide. MCP registry generik sempat mengembalikan dependency Radix untuk alert-dialog; **CLI project-context/Base UI adalah acuan**, bukan item generik tersebut.

## 1. R0 — keputusan pemilik, STOP sebelum writer

Keputusan desain/kontrak G1–G9 **disahkan pemilik pada 2026-11-28** (seluruh usulan diterima tanpa perubahan kontrak). Jalur implementasi dibuka berurutan: Task 2–4 (read-only) lalu Task 5–8 (validator, writer, dan submit) untuk kode dan pengujian lokal/fake/test. Aktivasi write ke spreadsheet staging/produksi nyata tetap menunggu gate operator pada Task 12 (pembuatan tab `Bucket List Mutation Audit` oleh operator pada salinan staging, inspeksi formula aktual pada salinan, nilai `.env` operator, dan koordinasi operasional AppSheet). Jangan meminta konfirmasi ulang keputusan status/key yang sudah tetap.

| Gate | Usulan konkret untuk direview | Status & keputusan (2026-11-28) |
|---|---|---|
| G1 ringkasan legacy | Urutkan baris by `ID` lexicographic; `Key`, `Invoice`, `Reason` mengambil baris pertama; `Qty Incomplete = sumDecimals(seluruh qty)`; `SKU Name` memakai nama nonkosong konsisten existing | **Disetujui pemilik (2026-11-28).** Verifikasi tampilan AppSheet pada salinan dua invoice tetap dijalankan saat UAT staging (Task 12). |
| G2 Tidak di TP | `Qty TP` dan dokumen TP baru disimpan `''`, bukan `'0'`; detail opsional untuk alasan biasa; receipt/dokumen berupa satu teks, tanpa pemecahan otomatis | **Disetujui pemilik (2026-11-28).** `Qty TP` & dokumen TP disimpan `''`; multi-receipt/dokumen disimpan sebagai satu teks utuh tanpa pemecahan otomatis. |
| G3 tujuan TP sebelumnya | Teks nonkosong, tidak membuat daftar tujuan baru tanpa sumber master resmi | **Disetujui pemilik (2026-11-28).** Teks bebas nonkosong tanpa sheet master baru. |
| G4 batas input | Qty string maksimal 32 karakter; ID master 64; receipt/dokumen/tujuan 256; detail 2000. Decimal positif bertitik, tanpa exponent/tanda/separator ribuan, tidak dibatasi qty incomplete | **Disetujui pemilik (2026-11-28).** Angka batas disahkan sebagai kontrak validator backend & frontend. |
| G5 audit persisten | Satu **sheet pendamping baru** dalam spreadsheet operasional, judul `Bucket List Mutation Audit`; header `operationId`, `groupId`, `actorId`, `pic`, `createdAt`, `sourceVersion`, `sourceIdsJson`, `payloadHash`, `inputCellsJson`, `state` | **Disetujui pemilik (2026-11-28).** Aplikasi tidak membuat sheet otomatis; operator menyiapkan tab & ACL pada salinan staging sebelum UAT write. |
| G6 single-writer | Selama submit/recovery aplikasi, AppSheet/operator tidak menulis Input/status, menambah/menghapus/mengurut ulang Data, atau mengubah formula pada cakupan write. Redis global gate melindungi writer aplikasi, bukan AppSheet | **Disetujui pemilik (2026-11-28).** Prosedur single-writer operasional disepakati dan diuji saat UAT konflik staging. |
| G7 formula/status | Input A:T yang akan ditulis memang kolom literal, bukan formula/virtual column; AppSheet tidak mengganti `Not Done` menjadi `Done` | **Disetujui pemilik (2026-11-28).** Inspeksi formula/automation aktual pada salinan tetap menjadi verifikasi operator sebelum aktivasi write staging. |
| G8 konfigurasi | Nama tab master dari existing (`GOOGLE_BUCKET_TP_SHEET_NAME`, `GOOGLE_BUCKET_REASON_SHEET_NAME`); ID tab numerik didapat server dari metadata spreadsheet; audit title eksplisit (`GOOGLE_BUCKET_AUDIT_SHEET_NAME`); submit limiter account/group memakai env baru (`SUBMIT_RATE_LIMIT_ACCOUNT_MAX`, `SUBMIT_RATE_LIMIT_GROUP_MAX`, `SUBMIT_RATE_LIMIT_WINDOW_SECONDS`) | **Disetujui pemilik (2026-11-28).** Penamaan env disetujui; nilai threshold produksi/staging diset operator di `.env` (nilai test dummy bukan threshold produksi). |
| G9 recovery | Hasil ambigu membekukan writer global dan journal PREPARED; rekonsiliasi operator read-only terlebih dahulu, tanpa retry append otomatis | **Disetujui pemilik (2026-11-28).** Recovery manual fail-closed MVP diterima; tidak membuat endpoint publik unlock/reconcile. |

**Pilihan desain yang ditolak:** `values.append` lalu update status terpisah (partial write); Redis lock TTL saja (worker lama dapat tetap commit); penyimpanan audit hanya Redis (bukan metadata permanen); memperlakukan HTTP timeout sebagai pasti gagal (berisiko duplikasi).

**R0 completion:** Keputusan desain/kontrak G1–G9 disahkan pemilik pada 2026-11-28 sehingga implementasi & pengujian lokal Task 2–11 dapat dilanjutkan berurutan. Alamat salinan staging, pembuatan tab audit oleh operator, inspeksi formula salinan, dan izin write staging tetap menjadi gate eksternal Task 12 sebelum aktivasi write ke Google Sheets nyata.

## 2. Kontrak lintas task

### 2.1 Endpoints baru, base `/api/v1`

| Method/path | Hasil |
|---|---|
| `GET /feedback-options` | `{ tpSlocs: TpOption[], reasons: ReasonOption[], fetchedAt, businessTimezone }` |
| `GET /articles/:id/feedback` | `{ feedback: FeedbackView \| null, articleStatus: ArticleStatus, fetchedAt, businessTimezone }` |
| `POST /articles/:id/feedback` | Body `SubmitFeedback`; `200` hanya `{ feedback: FeedbackView, articleStatus: 'DONE', fetchedAt, businessTimezone }` terkonfirmasi |

Semua route menolak query. ID URL memakai `encodeURIComponent`; validasi nonblank maksimal 256 seperti article detail. Cross-store/missing group selalu `404 NOT_FOUND`, termasuk hasil feedback, sebelum lookup hasil yang bisa membocorkan toko lain. `GET` hasil tidak memerlukan master TP sehat agar data legacy tetap bisa dilihat. Tidak menambah PUT/PATCH/DELETE.

```ts
type TpOption = { id: string; label: string; kind: 'TP' | 'NOT_TP' }
type ReasonOption = {
  id: string
  label: string
  kind: 'SOLD' | 'PREVIOUS_TP' | 'OTHER' | 'GENERAL'
}
type SubmitFeedback = {
  sourceVersion: string // SHA-256 lowercase hex, tepat 64 karakter
  tpSlocId: string
  qtyTp: string
  articleDocument: string
  reasonId: string
  receipt: string
  previousDestination: string
  previousDocument: string
  detailReason: string
}
type FeedbackView = {
  id: string
  tpSloc: string
  qtyTp: string
  articleDocument: string
  reasonNotTp: string
  receipt: string
  previousDestination: string
  previousDocument: string
  detailReason: string
  pic: string
  createdAt: string // timestamp legacy raw; display timezone eksplisit
  workStatus: string // pertahankan legacy, jangan selalu dipaksa Not Done
}
```

`GET /articles/:id` existing ditambah `sourceVersion: string`; jangan mengubah field lain. `FeedbackView` tidak mengandung actor ID audit, hash, nomor baris Sheets, token, atau field uang. Hasil existing yang master-nya dihapus tetap ditampilkan sebagai teks legacy. `feedback !== null` selalu memblokir form baru, termasuk `REVIEW`.

### 2.2 Error publik

Tambahkan ke `backend/src/errors.js`:

```js
SOURCE_CHANGED: [409, 'Data sumber berubah. Muat ulang artikel.'],
FEEDBACK_EXISTS: [409, 'Feedback sudah tersimpan. Muat hasil feedback.'],
REVIEW_REQUIRED: [409, 'Data perlu review melalui AppSheet.'],
WRITE_UNCONFIRMED: [503, 'Hasil simpan belum terkonfirmasi. Periksa hasil sebelum mencoba lagi.'],
WRITE_BUSY: [409, 'Penulisan sedang berlangsung atau menunggu pemeriksaan operator.'],
```

Body rusak/tipe/referensi/form invalid = `400 INVALID_REQUEST` existing; frontend memberikan pesan per field dari validasi lokal, lalu server generic aman. Tetap `429 RATE_LIMITED` + `Retry-After`, `503 SERVICE_UNAVAILABLE` untuk master/Redis outage sebelum mutasi. Jangan memperluas error payload menjadi echo body.

### 2.3 File map

| File | Tanggung jawab |
|---|---|
| `backend/src/feedback-options.js` baru | Parse/load dua master dan klasifikasi aturan form |
| `backend/src/bucket-source.js` existing | Mapping hasil feedback lengkap, rowIndex0 internal dan snapshot version |
| `backend/src/feedback.js` baru | Validasi submit, map 20 cells Input, service read/submit |
| `backend/src/feedback-writer.js` baru | Journal, gate writer global, atomic request, read-back; tanpa log payload |
| `backend/src/{config,errors,app,server,redis}.js` existing | Config/DI/HTTP/Redis gate; bukan business validation duplikat |
| `backend/test/{feedback-options,feedback,feedback-writer,feedback-http}.test.js` baru | Tes master, kontrak/domain, atomic/ambiguity, endpoint/security |
| `backend/test/{bucket-fixtures,bucket-source.test,articles.test,redis-unit.test,redis.test,helpers,config.test}.js` existing | Fixture/regression khusus kontrak yang berubah |
| `frontend/src/feedback/api.ts` baru | Type/URL/parser runtime responses |
| `frontend/src/feedback/form.ts` baru | Pure validation/cabang/pruning, tidak import React |
| `frontend/src/feedback/feedback-form.tsx` baru | Controlled form shadcn, dirty/field errors/confirm |
| `frontend/src/feedback/feedback-result.tsx` baru | Hasil read-only, legacy preserved |
| `frontend/src/feedback/feedback-panel.tsx` baru | Lifecycle options/result/POST/ambiguous state |
| `frontend/src/auth/{session.ts,auth-provider.tsx}` existing | Authorized GET/POST tetap di token closure |
| `frontend/src/articles/{api.ts,articles-page.tsx}` existing | sourceVersion dan integrasi panel/dirty guard |
| `frontend/src/components/{article-shell,app-sidebar}.tsx` existing | Callback guard logout/navigasi, tanpa mengganti layout |
| `frontend/test/{feedback,session,articles}.test.ts` | Tes pure contracts + session race |
| `frontend/src/components/ui/{textarea,alert-dialog}.tsx` | Tambah hanya jika belum tersedia, melalui CLI; dependency bawaan ditinjau |
| `backend/package.json`, `frontend/package.json`, `backend/.env.example` | Registrasi tes/env baru, tanpa secret |

## Task 1: Verifikasi konteks dan catat gate R0

**Files:** baca `docs/{MEMORY.md,prd.md,flow.md,llms.txt}`, manifests, `backend/src/{config,bucket-source,articles,app,server,redis}.js`, `frontend/components.json`; modify dokumen ini bagian R0 dan `docs/MEMORY.md` hanya untuk keputusan nyata.

**Interfaces:** consumes keputusan pemilik; produces G1–G9 yang disahkan atau status blocked eksplisit.

- [x] **R1:** Jalankan `git status --short`, baca memory, verifikasi file map masih ada. Catat task plan sebagai `in_progress` di memory tanpa mengubah status FR-09 menjadi implemented.
- [x] **R2:** Review R0 dengan pemilik; tulis tanggal/keputusan/bukti tiap gate. Jangan membaca credential untuk membuktikan izin.
- [x] **R3:** Tentukan jalur: Task 2–4 boleh read-only; Task 5–8 menunggu G1–G9. Jika keputusan mengubah kontrak, perbaiki plan dahulu, jangan menaruh asumsi baru di kode.
- [x] **R4:** Checkpoint dokumen: `git diff --check`; review hanya tambahan milik task. Commit opsional: `docs: approve feedback write contracts`.

## Task 2: FR-11 master TP dan alasan

**Files:** create `backend/src/feedback-options.js`, `backend/test/feedback-options.test.js`; modify `backend/src/config.js`, `backend/test/{helpers,config.test}.js`, `backend/.env.example`, `backend/package.json`.

**Interfaces:** `parseFeedbackOptions({ tpRows, reasonRows }) -> { tpSlocs, reasons }`; `createFeedbackOptionsLoader({ sheets, config, now = Date.now }) -> async loadFeedbackOptions()` menghasilkan options + timestamp ISO UTC + businessTimezone.

- [x] **R5 — failing parser tests:** Buat fixture berikut dan assertion exact. Import fungsi yang belum dibuat; jalankan `NODE_ENV=test node --test backend/test/feedback-options.test.js`; expected missing module/export, bukan network.

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFeedbackOptions } from '../src/feedback-options.js'

export const optionFixture = () => ({
  tpRows: [['id', 'TP Sloc'], ['1', 'Tidak di TP'],
    ['2', '1001 (Barang Rusak/ADF)'], ['3', '1009 (Barang Cycle count)'],
    ['4', '1018 (Pesanan Customer)']],
  reasonRows: [['id', 'Tidak di TP List'], ['6', 'Sudah terjual'],
    ['8', 'Sudah di TP sebelumnya'], ['16', 'Lainnya'],
    ['2', 'Product ditemukan di gudang']],
})
test('master labels come from Sheets and expose branch kind', () => {
  const result = parseFeedbackOptions(optionFixture())
  assert.deepEqual(result.tpSlocs[0], { id: '1', label: 'Tidak di TP', kind: 'NOT_TP' })
  assert.deepEqual(result.reasons.map(x => x.kind), ['SOLD', 'PREVIOUS_TP', 'OTHER', 'GENERAL'])
})
test('duplicate ID fails closed', () => {
  const raw = optionFixture()
  raw.tpRows.push(['1', 'Tidak di TP'])
  assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })
})
```

- [x] **R6 — parser:** Header exact berurutan 2 kolom; baris kosong dilewati; cell harus string; ID/label nonblank, ID/label unik per master, kedua master tidak kosong. TP hanya empat label terverifikasi PRD; label TP baru tak dikenal menghasilkan 503, bukan otomatis `TP`. Reason tiga label khusus exact menjadi kind khusus; lainnya GENERAL. Jangan hardcode pilihan untuk menggantikan isi sheet; ID dipertahankan dari sheet, bukan dipetakan berdasarkan angka fixture.
- [x] **R7 — loader/config:** Tambah `GOOGLE_BUCKET_TP_SHEET_NAME` dan `GOOGLE_BUCKET_REASON_SHEET_NAME`, ke `bucketSheetNames.tp`/`.reason`, validasi empat nama tab operasional berbeda. Template nilai nama tab persis PRD. Satu `values.batchGet`, range escaped `A:B`, `FORMATTED_VALUE`, `ROWS`, timeout existing, no cache. Sanitasi upstream jadi 503. Auth Google tetap read-only pada task ini.
- [x] **R8 — test cases tambahan:** wrong header/case, extra nonempty col, nonstring, empty table, duplicate label, missing khusus/TP unknown, row kosong, apostrophe tab, upstream throw, timestamp `now` tetap. Fake sheets assertion: dua range benar, tidak ada method write dipanggil. Untuk master alasan, wajib tiga label khusus tersedia agar cabang wajib tidak hilang diam-diam.
- [x] **R9 — regression:** Daftarkan test pada `backend/package.json` dengan mempertahankan daftar existing. Jalankan `npm --prefix backend test`; expected semua suite hijau. Update memory; checkpoint opsional `feat: read feedback option masters`.

## Task 3: FR-10 source feedback lengkap dan versi sumber

**Files:** modify `backend/src/{bucket-source,articles}.js`, `backend/test/{bucket-source.test,articles.test,bucket-fixtures}.js`.

**Interfaces:** snapshot feedback mempertahankan field lama + `FeedbackView`; SourceRow mendapat `rowIndex0`; response detail mendapat `sourceVersion`. Export `sourceVersion(rows)` dari `bucket-source.js`, dipakai writer dan detail agar algoritma sama.

- [x] **R10 — failing tests:** Tambah fixture `inputRow({ 'TP Sloc': 'Tidak di TP', 'Qty TP': '5', 'No. Article Document': '000012', 'Reason Tidak di TP': 'Sudah terjual', 'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007', Pic: '00123', 'Created at': '11/28/2026 9:00:00' })`. Assert hasil parser mempertahankan semua teks, termasuk field legacy TP pada Tidak di TP. Jalankan `NODE_ENV=test node --test backend/test/bucket-source.test.js`; expected field belum ada.
- [x] **R11 — mapping:** Tambah mapping berikut pada object feedback existing, tanpa mengganti `workStatus` atau `storeCode`/`sku`/`batch`:

```js
tpSloc: cells[10], qtyTp: cells[11], articleDocument: cells[12],
reasonNotTp: cells[13], receipt: cells[14], previousDestination: cells[15],
previousDocument: cells[16], detailReason: cells[17], pic: cells[18],
createdAt: cells[19],
```

Jangan memakai validator submit untuk legacy rows; blank/retired label tetap string untuk dibaca. Tambah `rowIndex0: i` pada Data internal (header index 0, row fisik pertama index 1). Jangan expose pada public detail.

- [x] **R12 — version:** Fingerprint berdasarkan canonical array baris **kelompok berizin** yang diurutkan ID; tuple `[id, sourceKey, groupId, storeCode, sku, skuName, storeName, batch, invoiceNo, invoiceDate, incompleteDate, channel, reason, qtyIncomplete, sourceStatus, downloadStatus]`. Jangan sertakan fetchedAt, row index, atau field uang. Gunakan stdlib:

```js
import { createHash } from 'node:crypto'
// tuples dibentuk dari daftar field eksplisit di atas; jangan Object.values(row).
return createHash('sha256').update(JSON.stringify(tuples), 'utf8').digest('hex')
```

- [x] **R13 — regression version:** Ubah qty, reason, invoice, sourceKey, status, tambah/hapus ID: version berubah. Tukar urutan fisik saja: version sama, rowIndex0 berubah. Ubah store lain/fetchedAt: version kelompok A tetap. Detail API tidak membawa rowIndex0/feedback lengkap/uang.
- [x] **R14:** Jalankan `NODE_ENV=test node --test backend/test/bucket-source.test.js backend/test/articles.test.js`; lalu `npm --prefix backend test`. Checkpoint opsional `feat: expose feedback source version`.

## Task 4: FR-10/11 endpoint read-only

**Files:** create `backend/src/feedback.js`, `backend/test/{feedback,feedback-http}.test.js`; modify `backend/src/{app,server}.js`, `backend/package.json`.

**Interfaces:** `createFeedbackService({ loadBucketSource, loadFeedbackOptions })` menghasilkan `.options(principal)` dan `.read(principal, id)`. Nantinya dependency writer ditambahkan, bukan mengganti nama read/options. `createApp` mendapat dependency optional `feedback`; dependency absent di route baru = 503, endpoint auth/artikel tetap bekerja.

- [x] **R15 — failing service test:** Gunakan `rawSource()`/`inputRow()` existing. Principal `{ storeCode: 'A492' }`. Assert `.read(principal, 'A492:0010452528:23-11-2026')` menghasilkan `feedback: null`, status PENDING; setelah Input ditambahkan dan Data dua baris menjadi Done/NO hasil DONE + receipt `'000007'`. Request principal B untuk ID A throws `NOT_FOUND`. Jalankan `NODE_ENV=test node --test backend/test/feedback.test.js`.
- [x] **R16 — service:** Validate id seperti detail. Filter store sebelum group lookup; `assertStoreScope` sebelum serialisasi. Reuse aturan grouping/status existing dengan mengekspor helper terfokus dari `articles.js` bila perlu; jangan menyalin `resolveStatus` ke implementasi kedua. Bentuk `FeedbackView` dengan whitelist eksplisit, bukan spread internal record. Missing source group tetap 404 meskipun Input orphan ada.
- [x] **R17 — route:** Tambahkan GET options dan GET feedback sebelum fallback 404. Pakai `requireStore`, reject query, `await feedback.options/read(...)`, error `next(error)`. Satu GET hasil memakai satu source load dan tidak mengambil master pilihan. Hubungkan loader/service di `server.js`; scope Google belum diperluas.
- [x] **R18 — HTTP:** Reuse harness `backend/test/articles-http.test.js` (lihat signature helper nyata sebelum meng-copy). Uji token hilang 401, store lain/missing 404 identik, query 400, encoded ID, malformed URI 400, master invalid 503 hanya options, Input legacy tetap tampil saat master outage, 429 + Retry-After, Cache-Control no-store, CORS existing, PUT/PATCH/DELETE 404. Assert source/result store B tidak ada di body A.
- [x] **R19:** Daftarkan dua test; jalankan `npm --prefix backend test`. Checkpoint opsional `feat: read store feedback results`.

## Task 5: FR-09 validator bersyarat dan mapping 20 cells

**Prerequisite:** G1–G4 dan G7 disahkan. Tanpa itu STOP; Task 2–4 tetap dapat direview sendiri.

**Files:** modify `backend/src/feedback.js`, `backend/test/feedback.test.js`, `backend/src/errors.js`.

**Interfaces:** `validateFeedbackBody(body, options) -> normalized`; `buildInputCells({ group, rows, normalized, principal, createdAt }) -> string[20]`. `normalized` memiliki label dari master, bukan label kiriman browser.

- [x] **R20 — failing validation tests:** Gunakan body tepat 9 field pada kontrak. Happy TP: `tpSlocId:'2', qtyTp:'5', articleDocument:'000123'`, seluruh field inactive `''`, sourceVersion `'a'.repeat(64)`. Happy NOT_TP SOLD: ID `'1'`, reason `'6'`, receipt `'000007'`, qty/doc `''`. Assert qty 5 diterima walau total sumber 3.75. Jalankan test target, expected export belum ada.
- [x] **R21 — whitelist/types:** Plain object saja, tepat sembilan key kontrak, semua string; reject unknown key (termasuk store/Pic/status/createdAt), null/array/number. Version `/^[a-f0-9]{64}$/`. Trim field teks form, bukan kode sumber/session; enforce G4. Qty `/^\d+(?:\.\d+)?$/` + `/[1-9]/`, tanpa konversi Number agar presisi/nol awal dokumen aman.
- [x] **R22 — branch rules:** Resolve tpSlocId dan reasonId pada master terkini. TP mewajibkan qty/doc, seluruh field reason/receipt/previous/detail wajib kosong. NOT_TP mewajibkan reason, qty/doc wajib kosong. SOLD receipt wajib dan previous kosong; PREVIOUS_TP tujuan/doc wajib dan receipt kosong; OTHER detail wajib; GENERAL detail opsional. Detail boleh disimpan untuk semua alasan NOT_TP; field spesifik alasan yang inactive wajib kosong. Reject stale/inactive nonempty server-side, bukan diam-diam menyimpan.
- [x] **R23 — exact mapping:** Sesudah G1/G2 disahkan, map berikut dengan sumber bukan browser. Test `cells.length === 20`, deepEqual seluruh array, dan `Created at` tidak berasal dari body:

```js
return [
  group.id, first.sourceKey, group.batch, 'Not Done', group.storeCode,
  first.invoiceNo, group.sku, group.skuName, sumDecimals(rows.map(r => r.qtyIncomplete)),
  first.reason, normalized.tpSloc, normalized.qtyTp, normalized.articleDocument,
  normalized.reasonNotTp, normalized.receipt, normalized.previousDestination,
  normalized.previousDocument, normalized.detailReason, principal.nik, createdAt,
]
```

`first` = baris minimum ID lexicographic sesuai G1; `group` = summary server yang sudah tervalidasi. Timestamp dibentuk `Intl.DateTimeFormat(...).formatToParts()` dalam `config.businessTimezone`, disusun `M/D/YYYY H:mm:ss`, bukan locale string bebas; test lewat tengah malam Jakarta memakai `now` injected.

- [x] **R24 — negative matrix:** Test setiap required field kosong, reference ID absent, label palsu, qty `0/-1/1e3/NaN/Infinity/1,2`, batas length dan length+1, extra keys, branch inactive value, previous doc `'00001'` preserved, nomor berawalan `= + - @` tetap teks (writer stringValue, bukan formula). Jalankan `NODE_ENV=test node --test backend/test/feedback.test.js`; checkpoint opsional `feat: validate conditional store feedback`.

## Task 6: Gate writer global dan journal persisten

**Prerequisite:** Semua G1–G9 disahkan. Tidak membuat sheet lewat aplikasi; operator membuat sheet approved di salinan, lalu loader memvalidasi header/ID tab.

**Files:** create `backend/src/feedback-writer.js`, `backend/test/feedback-writer.test.js`; modify `backend/src/redis.js`, `backend/test/{redis-unit.test,redis.test}.js`, `backend/src/config.js`, `backend/test/{helpers,config.test}.js`, `backend/.env.example`.

**Interfaces:** `writers.acquire(operationId) -> boolean`, `writers.release(operationId) -> boolean`; tambah `writers` pada return `createRedisServices`. `createFeedbackWriter({ sheets, writers, config, now = Date.now, randomId = randomUUID })` menghasilkan `.commit(preparePlan)`; callback `preparePlan({ operationId }) -> Promise<plan>` dijalankan setelah gate diperoleh dan journal diperiksa. `plan = { operationId, groupId, actorId, pic, createdAt, sourceVersion, sourceIds, payloadHash, inputCells, dataRowIndexes }` server-only. operationId dibuat writer sekali sebelum acquire, lalu diteruskan callback; service tidak membuat ID kedua.

- [x] **R25 — failing Redis test:** Dua acquire global bersamaan, hanya satu true. Owner lain release false; owner benar release true. Error Redis throws SERVICE_UNAVAILABLE. Jalankan `NODE_ENV=test node --test backend/test/redis-unit.test.js`.
- [x] **R26 — gate:** Redis key `${namespace}:feedback-writer`, value random operation ID. `SET NX` **tanpa TTL**, release compare-and-delete Lua. Global gate sengaja serial: input/audit append dan row index bersifat shared. Jangan pakai lock per kelompok dengan TTL. Tambah komentar: `ponytail: global gate serializes low-volume Sheets writes; replace only with approved durable writer queue and fencing.` Redis gate bukan journal. Jika Redis restart/kehilangan key, journal PREPARED tetap memblokir write baru.
- [x] **R27 — journal config/read:** Tambah `GOOGLE_BUCKET_AUDIT_SHEET_NAME`, berbeda dari empat nama existing; loader metadata mengambil numeric sheetId untuk Data/Input/audit berdasarkan title exact, bukan URL browser. Baca audit header exact G5 sebelum write. JSON source IDs/input cells divalidasi. Audit tidak di-return API publik. Semua source read/write target eksplisit `bucketSpreadsheetId`, bukan authSpreadsheetId.
- [x] **R28 — prepare protocol:** Setelah acquire, baca seluruh audit: jika ada PREPARED/unrecognized state/ID operasi duplikat, tolak WRITE_BUSY dan jangan write. Fresh source/read master/validate version dilakukan dalam gate. Buat satu audit PREPARED dengan isi plan yang sudah dibekukan, literal cells; read-back exact operation ID + isi sebelum lanjut. Timeout prepare/prepare read-back mismatch membekukan gate, tidak melanjutkan write Input. Jangan menghapus gate dalam unconditional finally.
- [x] **R29 — crash tests:** Fake Sheets merekam writes dan menyimpan journal. Simulasikan crash setelah PREPARED, Redis key hilang, request baru: harus menemukan PREPARED dan tidak append Input. Simulasikan acquire false, prepare 503, journal header salah, malformed JSON, dua PREPARED: semua tidak menghasilkan mutasi bisnis.
- [x] **R30:** Jalankan unit writer/Redis/config dan `npm --prefix backend test`. Tes Redis nyata hanya `npm --prefix backend run test:redis` setelah operator mengizinkan environment test existing; cleanup hanya key namespace acak milik test. Checkpoint opsional `feat: guard feedback writes with durable journal`.

## Task 7: FR-09A atomic Input + seluruh status + audit

**Files:** modify `backend/src/feedback-writer.js`, `backend/test/feedback-writer.test.js`.

**Interfaces:** `.commit(preparePlan)` resolve hanya setelah exact read-back; throw WRITE_UNCONFIRMED pada hasil bisnis ambigu. Tidak menyediakan automatic retry append. Persiapan plan/source final dijalankan di dalam gate dari Task 6, bukan dua acquire terpisah.

- [x] **R31 — failing request shape test:** Dua Data A492 fixture punya rowIndex0 1 dan 2, B001 rowIndex0 3. Assert **satu** business `spreadsheets.batchUpdate` berisi append Input 20 cells, update Data dua kolom untuk dua baris A saja, update audit state PREPARED menjadi COMMITTED. Prepare journal dihitung terpisah, bukan business batch kedua. Method `values.append` tidak boleh dipanggil untuk Input.
- [x] **R32 — literal requests:** Seluruh value memakai `userEnteredValue.stringValue`, `fields: 'userEnteredValue'`. Data `Status` kolom N index 13, `Status Download` kolom T index 19; range satu cell, endRowIndex start+1, endColumnIndex start+1. Jangan update N:T sebagai satu rectangle karena dapat menghapus Created at/Upload By/key/batch. Bentuk subrequest:

```js
const statusRequest = (sheetId, rowIndex0, columnIndex, text) => ({
  updateCells: {
    range: { sheetId, startRowIndex: rowIndex0, endRowIndex: rowIndex0 + 1,
      startColumnIndex: columnIndex, endColumnIndex: columnIndex + 1 },
    rows: [{ values: [{ userEnteredValue: { stringValue: text } }] }],
    fields: 'userEnteredValue',
  },
})
const inputRequest = {
  appendCells: {
    sheetId: inputSheetId,
    rows: [{ values: inputCells.map(text => ({ userEnteredValue: { stringValue: text } })) }],
    fields: 'userEnteredValue',
  },
}
```

- [x] **R33 — Google call:** `sheets.spreadsheets.batchUpdate({ spreadsheetId: config.bucketSpreadsheetId, requestBody: { requests } }, { timeout: config.upstreamTimeoutMs, retry: false })`. Verifikasi dukungan `retry: false` dari googleapis/Gaxios versi terpasang sebelum mengaktifkan write. Jangan membiarkan transport me-retry append non-idempotent. Scope write hanya client operasional; auth master tetap client read-only.
- [x] **R34 — read-back:** Baca ulang Data/Input/audit tanpa cache. Tepat satu Input.id, 20 cells sama dengan plan, Created at/Pic tetap, source IDs/cakupan/content sama kecuali dua status; seluruh source target Done/NO; audit COMMITTED untuk operation ID/hash/cakupan exact. Baru return hasil dan release gate compare-owner. Group hilang/baru tambah/duplicate/beda body/status belum lengkap = WRITE_UNCONFIRMED; pertahankan gate, jangan kompensasi/delete atau append lagi.
- [x] **R35 — timeout:** Business call throws/timeout tetapi read-back **positif lengkap** sesuai R34: boleh return sukses dan release. Read-back pending/partial/unavailable: WRITE_UNCONFIRMED, gate tetap. Jika call return 200 tetapi read-back gagal, hasil tetap belum terkonfirmasi. Jangan menyimpulkan tidak terjadi write hanya karena belum terlihat saat read pertama; tidak release gate di jalur ambiguous.
- [x] **R36 — failure tests:** Terapkan seluruh batch pada fake Sheets lalu throw timeout; assert satu Input dan sukses lewat read-back. Throw sebelum apply + read tidak pasti: gate tertahan, tidak auto retry. Invalid subrequest tidak menerapkan bagian lain. Receipt `'=1+1'` menghasilkan stringValue, tak ada formulaValue. Rows reordered sebelum final snapshot memakai rowIndex baru; external reorder setelah snapshot hanya dapat dicegah G6, jangan mengklaim lock Redis menutup celah itu.
- [x] **R37:** `NODE_ENV=test node --test backend/test/feedback-writer.test.js`; `npm --prefix backend test`; checkpoint opsional `feat: atomically commit feedback and source status`.

## Task 8: FR-09 service submit, limiter, HTTP wiring

**Files:** modify `backend/src/{feedback,app,server,config,errors}.js`, `backend/test/{feedback,feedback-http,config.test,helpers}.js`, `backend/.env.example`.

**Interfaces:** `.submit(principal, id, body) -> confirmed result`; `createFeedbackService` mendapat `writer`; writer mengeksekusi callback pembentuk plan **di dalam global gate** (`commit(preparePlan)`), sehingga source/master/version tidak dicek sebelum antrean lalu dipakai stale. Test bahwa callback tidak dipanggil saat gate blocked.

- [x] **R38 — failing service test:** Source version lama lalu qty berubah: SOURCE_CHANGED, nol write. Input existing DONE: FEEDBACK_EXISTS tanpa overwrite; Input existing REVIEW: REVIEW_REQUIRED tanpa repair otomatis. Dua submit bersamaan: satu commit maksimal, lainnya WRITE_BUSY/FEEDBACK_EXISTS. Jalankan `NODE_ENV=test node --test backend/test/feedback.test.js`.
- [x] **R39 — source/identity:** Dalam gate, load source dan master terbaru; scope store/id, validate status PENDING, existing result, exact sourceVersion, conditional body. Build plan dengan operationId dari writer, SHA-256 canonical normalized payload, actorId `principal.id`, pic `principal.nik`, timestamp sekali. Simpan source IDs dan input cells di journal approved, tidak di log. Wrong version tidak membuat PREPARED. Jika callback gagal sebelum prepare/write dipanggil, release gate compare-owner; jika prepare/write pernah dipanggil dan hasil ambigu, jangan release.
- [x] **R40 — route:** POST `/articles/:id/feedback`, urutan global IP existing → requireStore → no query → JSON content-type/parser limit → body validation → submit account/group limiter → service. Guard `requireStore` saat ini mengonsumsi readAccount juga; pertahankan kontrol existing, tambahkan submit limiter, jangan bypass guard. Env baru `SUBMIT_RATE_LIMIT_ACCOUNT_MAX`, `SUBMIT_RATE_LIMIT_GROUP_MAX`, `SUBMIT_RATE_LIMIT_WINDOW_SECONDS`, test fixture `5`, `2`, `60` **bukan nilai produksi**. Key group memakai groupId saja lintas PIC (limiter helper sudah hash key), account memakai principal.id. 429 sebelum journal/mutasi dan set Retry-After.
- [x] **R41 — dependency:** `createApp` optional feedback dipertahankan. `server.js` menghubungkan Sheets read-only untuk master auth, client scope write untuk operasional setelah gate; read-only scope tetap cukup bila fitur writer tidak diaktifkan. Jangan menaikkan scope auth/master dengan alasan kemudahan.
- [x] **R42 — HTTP matrix:** 200 confirmed, 400 extra store/actor/status/unknown options/empty conditional, 401/403 master berubah, 404 store B, 409 version/existing/review/busy, 413, 429 Retry-After, 503 Sheets/Redis/ambiguous. Assert setiap rejection sebelum commit memiliki business writes 0. POST ulang hasil sukses tidak mengubah Input atau Created at. Request dua instance memakai writer/Redis/journal sama tetap maksimal satu Input.
- [x] **R43:** `npm --prefix backend test`, `node --check backend/src/server.js`, test Redis nyata bila diizinkan. Checkpoint opsional `feat: submit scoped store feedback`.

## Task 9: Client contracts dan authorized POST

**Files:** create `frontend/src/feedback/api.ts`, `frontend/test/feedback.test.ts`; modify `frontend/src/auth/{session.ts,auth-provider.tsx}`, `frontend/test/session.test.ts`, `frontend/src/articles/api.ts`, `frontend/test/articles.test.ts`, `frontend/package.json`.

**Interfaces:** `SessionClient.post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown>`; expose stable `useAuth().post`. `feedbackPath(id: string): string`; `parseFeedbackOptions(value: unknown)`, `parseFeedbackResult(value: unknown)` memakai kontrak §2.

- [x] **R44 — failing client test:** Tambah fake fetch seperti tes session existing: POST memakai Bearer aktif, JSON exact, credentials omit, no-store, Content-Type application/json. Login baru/logout saat response terlambat: hasil lama AbortError, tidak menghapus sesi baru. Jalankan `npm --prefix frontend run test:auth`; expected post belum ada.
- [x] **R45 — session:** Reuse lifecycle/generation/error parser/timeout get existing; request controller POST lokal tidak membatalkan restore/login/GET lain. POST path hanya `/articles/<encoded-nonempty-id>/feedback`, tanpa query/hash; GET allowlist diperluas **exact** `/feedback-options` dan path artikel existing, bukan semua URL. Jangan return token, menyimpan body di storage, atau me-retry POST otomatis. Timeout/network pada POST dianggap hasil belum diketahui di UI, bukan “pasti gagal”.
- [x] **R46 — parser:** Article detail parser kini mewajibkan sourceVersion valid hex64. Feedback parser whitelist seluruh FeedbackView string (legacy boleh kosong), status enum valid, metadata waktu/timezone seperti parser artikel existing. Options parser validasi arrays nonempty, ID/label unik/kind enum, required kinds tersedia; strip extras. URL meng-encode ID. Jangan menormalisasi nomor dokumen atau render raw HTML.
- [x] **R47 — test code minimum:** Daftarkan script `"test:feedback": "node --test test/feedback.test.ts"`. Tambah assertion berikut beserta fixture full §2 dan kasus malformed:

```ts
assert.equal(feedbackPath('A492:0010452528:23-11-2026'),
  '/articles/A492%3A0010452528%3A23-11-2026/feedback')
assert.equal(parseFeedbackResult(validResult).feedback?.receipt, '000007')
assert.throws(() => parseFeedbackResult({ ...validResult, articleStatus: 'UNKNOWN' }))
assert.throws(() => parseFeedbackOptions({ ...validOptions, tpSlocs: [] }))
```

- [x] **R48:** Jalankan `test:auth`, `test:articles`, `test:feedback`, `lint`, `typecheck`, `build` dari frontend. Checkpoint opsional `feat: add feedback API client`.

## Task 10: Pure form rules + shadcn form dan hasil

**Files:** create `frontend/src/feedback/{form.ts,feedback-form.tsx,feedback-result.tsx}`; extend `frontend/test/feedback.test.ts`; komponen UI baru hanya yang belum ada.

**Interfaces:** `emptyFeedback(sourceVersion: string): SubmitFeedback`; `validateDraft(draft, options): Partial<Record<keyof SubmitFeedback, string>>`; `pruneDraft(draft, options): SubmitFeedback`. `FeedbackForm({ sourceVersion, options, pending, disabled, onSubmit, onDirtyChange })`; `FeedbackResult({ feedback, articleStatus, businessTimezone })`. `onSubmit` menerima SubmitFeedback, bukan FormData bebas.

- [x] **R49 — dokumentasi/komponen:** Invoke skill `shadcn` dan `shadcn-ui`; baca `docs/llms.txt`. MCP shadcn search/view `field`, `native-select`, `textarea`, `alert-dialog`; CLI project-context `npx shadcn@latest info --json`, `npx shadcn@latest docs field native-select textarea alert-dialog`. Buka URL **base** yang dikembalikan. Jalankan dari `frontend/`; cek `src/components/ui` dahulu. Dry-run `npx shadcn@latest add @shadcn/textarea @shadcn/alert-dialog --dry-run`, lalu add hanya yang belum ada; jangan overwrite. Review file generated dan dependency diff, pastikan Base UI.
- [x] **R50 — failing pure test:** Pada draft SOLD berisi receipt `'000007'`, perubahan reason menjadi OTHER membuat `pruneDraft` receipt kosong; cancel konfirmasi mempertahankan object awal. `validateDraft` OTHER tanpa detail menghasilkan error detail; TP qty 5 vs source 3.75 tidak error. Mirror test negative backend R24 dalam pure frontend test, tanpa framework baru.
- [x] **R51 — controls:** Gunakan `FieldGroup`, `Field`, `FieldLabel`, `FieldDescription`/`FieldError`, `Input`, `Textarea`, `NativeSelect`/`NativeSelectOption`, `Button`, `Spinner`, `Alert`; semua dari `@/components/ui`. Select placeholder `value=""` disabled; option value ID master, label dari API. TP qty memakai `type="text" inputMode="decimal"`; receipt/doc `type="text"`, jangan type number. Render cabang dari option.kind; tidak membuat daftar alasan hardcoded. Layout field minimum:

```tsx
<Field data-invalid={Boolean(errors.qtyTp)}>
  <FieldLabel htmlFor="qty-tp">Qty TP</FieldLabel>
  <Input id="qty-tp" inputMode="decimal" value={draft.qtyTp}
    aria-invalid={Boolean(errors.qtyTp)} aria-describedby="qty-tp-help"
    disabled={pending || disabled} onChange={handleQtyChange} />
  <FieldDescription id="qty-tp-help">
    Boleh melebihi Qty Incomplete. Gunakan titik untuk desimal.
  </FieldDescription>
  {errors.qtyTp ? <FieldError>{errors.qtyTp}</FieldError> : null}
</Field>
<Button type="submit" className="rounded-full" disabled={pending || disabled}>
  {pending ? <Spinner data-icon="inline-start" /> : null}
  {pending ? 'Menyimpan...' : 'Simpan Feedback'}
</Button>
```

`handleQtyChange` hanya memperbarui string draft dari `event.target.value`; validasi saat blur/submit, jangan menghapus input per ketikan. Fokus field invalid pertama saat submit gagal. `FieldError`/props final mengikuti file generated existing, bukan asumsi Radix.

- [x] **R52 — branch confirmation:** Hitung candidate + prune sebelum mengubah state. Jika field nonempty akan hilang, buka controlled `AlertDialog` dengan title `Kosongkan field yang tidak relevan?`, description menyebut field, cancel `Batal`, action `Ganti pilihan`, tombol rounded. Cancel tidak mengubah draft, action menerapkan candidate yang sudah dipruning. Jangan hapus detail ketika masih relevan NOT_TP. UI tidak pernah memodifikasi hasil legacy.
- [x] **R53 — result:** `CardHeader`/`CardTitle`/`CardDescription`/`CardContent`, `<dl>` read-only, tampilkan seluruh FeedbackView termasuk field inactive legacy yang masih berisi. Kosong tampil `—`. Label `Selesai` hanya DONE; REVIEW memakai Alert dan teks `Feedback tersimpan; data perlu review melalui AppSheet.` Tidak ada tombol edit. Tampilkan Created at raw + businessTimezone, bukan `new Date(legacyTimestamp)` yang ambigu. Render teks React biasa.
- [x] **R54:** `npm --prefix frontend run test:feedback`, `lint`, `typecheck`, `build`; MCP shadcn audit checklist. Checkpoint opsional `feat: add conditional shadcn feedback form`.

## Task 11: Panel lifecycle, konflik, dirty guard dan integrasi

**Files:** create `frontend/src/feedback/feedback-panel.tsx`; modify `frontend/src/articles/articles-page.tsx`, `frontend/src/components/{article-shell,app-sidebar}.tsx` seperlunya; jangan mengganti list/detail layout.

**Interfaces:** `FeedbackPanel({ articleId, sourceVersion, articleStatus, onDirtyChange, onCommitted, onPendingChange })`. `onCommitted()` memicu refresh detail/list melalui refreshVersion existing, tidak melakukan POST kedua. Panel key `${articleId}:${sourceVersion}` agar draft tidak pindah kelompok.

- [x] **R55 — load:** Saat detail aktif, fetch hasil dahulu memakai GET. Jika feedback ada, render hasil read-only tanpa menunggu master. Jika null + article PENDING, fetch options dan render form. REVIEW tanpa feedback: Alert + blokir submit. Pisahkan AbortController/load state/selected key sehingga response terlambat kelompok A tidak masuk B. StrictMode effect hanya GET; POST hanya handler submit.
- [x] **R56 — submit:** Ref in-flight ditetapkan sinkron sebelum await, lalu pending state; double-click/Enter tidak mengirim dua POST. Disable seluruh form dan tombol submit saat pending. Response 200 wajib parse + feedback nonnull + status DONE, lalu result read-only dan onCommitted. Jangan menampilkan sukses berdasarkan HTTP 200 saja jika payload malformed.
- [x] **R57 — response states:** 400 tampil Alert + validasi field lokal; 409 SOURCE_CHANGED blokir submit sampai muat ulang; FEEDBACK_EXISTS jalankan GET hasil, bukan POST ulang; REVIEW_REQUIRED/WRITE_BUSY blokir dan beri instruksi review/operator; 429 cooldown mengikuti Retry-After, tanpa auto POST. 401/403 gunakan sesi existing; state privat dibersihkan.
- [x] **R58 — ambiguous:** Timeout/network/WRITE_UNCONFIRMED/invalid 200 sesudah POST membuat form read-only dan Alert `Hasil simpan belum terkonfirmasi. Periksa hasil sebelum mencoba lagi.` Tawarkan `Periksa Hasil` yang hanya GET feedback + refresh detail. GET null/PENDING **tidak membuktikan request lama gagal**; tetap blokir kirim ulang sampai operator menyatakan aman lewat prosedur G9. Reload halaman tidak mengizinkan duplikasi karena gate/journal backend. DONE terkonfirmasi boleh render sukses; REVIEW tampil hasil existing tanpa meminta isi ulang.
- [x] **R59 — dirty navigation:** Hook beforeunload hanya selama dirty. Intersep `Kembali ke Daftar`, menu sidebar, dan Refresh dengan satu AlertDialog shadcn berjudul `Buang perubahan feedback?`, cancel `Lanjut mengisi`, action `Buang perubahan`; jangan menghapus draft sebelum konfirmasi. Logout dirty perlu konfirmasi yang sama; sesi habis/server revoke tetap membersihkan tanpa ditahan guard. Saat POST pending, navigasi/logout boleh membersihkan sesi tetapi bukan membatalkan/mengulang bisnis; setelah kembali hasil harus dicek ulang, server gate tetap berlaku. Pastikan callback guard logout hanya dipakai shell artikel, bukan mempersulit login existing.
- [x] **R60 — integration:** Render panel setelah ArticleDetail dalam parent existing, tidak menambah `<main>` kedua. Saat committed atau kembali list, refetch agar status bukan cache lama. Refresh manual tetap menunjukkan fetchedAt, tidak menggabungkan metadata options dengan timestamp source seolah satu snapshot. Keyboard focus ke hasil heading sesudah sukses; error summary role alert, pending role status.
- [ ] **R61 — browser matrix:** Width 360/768/1280, keyboard Tab/Shift+Tab/Enter/Escape; semua empat TP dan seluruh alasan master; ubah cabang lalu cancel/confirm; logout dirty; list/Refresh dirty; dua klik; 429; network lost setelah commit; sumber berubah; legacy fields pada NOT_TP; hasil toko B tak terlihat. Catat hasil nyata, bukan “seharusnya lulus”.
- [x] **R62:** Semua test frontend + lint/typecheck/build, MCP shadcn audit; checkpoint opsional `feat: integrate feedback submit and result flow`.

## Task 12: Integrasi staging, recovery dan release gates

**Files:** existing tests Task 2–11; update `docs/MEMORY.md` dengan hasil dan blocker. Prosedur recovery tetap dalam dokumen ini, tidak membuat endpoint admin baru.

**Interfaces:** consumes operasi/journal/source IDs; produces bukti satu feedback dan status exact, atau blocked tanpa duplikasi.

- [x] **R63 — local regression:** Jalankan command berikut dari root. Expected exit 0; simpan jumlah test nyata, jangan menyalin angka baseline lama.

```bash
npm --prefix backend test
node --check backend/src/server.js
npm --prefix frontend run test:auth
npm --prefix frontend run test:articles
npm --prefix frontend run test:feedback
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run build
git diff --check
```

- [x] **R64 — fixture concurrency:** Dua instance Express + Redis test namespace + fake Sheets shared. Submit dua PIC store sama untuk dua invoice, maksimal satu Input; retry tidak mengubah isi/Created at; group/store/batch lain tidak berubah. Limiter account/group lintas instance 429 tanpa write. Redis down/master invalid/source conflict masing-masing fail-closed.
- [ ] **R65 — staging write terkontrol:** Hanya salinan spreadsheet approved, satu kelompok dua invoice + satu kelompok toko lain, AppSheet writer dikoordinasikan G6. Operator merekam sebelum/sesudah: empat header legacy tak berubah, tepat satu Input.id, Input Not Done, kedua Data Done/NO, grup lain identik, nomor `'000007'` tetap teks, audit actor stable benar, formula tidak rusak, AppSheet membaca hasil. Jangan memakai data produksi sebagai fixture.
- [ ] **R66 — recovery drill:** Simulasikan respons hilang sesudah atomic commit. UI tidak otomatis POST ulang; GET mengonfirmasi existing. Simulasikan PREPARED tanpa business commit: writer tetap blocked sesudah restart. Operator menghentikan semua writer, memastikan request lama sudah terminal, membaca operasi/Input/Data/audit, dan hanya kemudian mengambil keputusan. Jika matching COMMITTED + hasil exact, release gate owner terkait; jika PREPARED dan belum ada efek, jangan append ulang sebelum operator memastikan tidak ada write in-flight. Bila pembuktian tak tersedia, tetap blocked. Jangan menghapus PREPARED untuk “membuka jalan”. Perubahan state recovery/schema tambahan membutuhkan keputusan pemilik, bukan improvisasi agent.
- [ ] **R67 — external conflict:** Pada salinan, tambah baris setelah feedback: UI REVIEW, hasil lama read-only, tidak membuat feedback kedua atau otomatis memberi NO pada baris baru. Baris dengan NO tanpa Input juga REVIEW. AppSheet reorder/ubah saat window write harus dicegah prosedur; jika tidak bisa, G6 gagal dan submit tidak boleh dirilis.
- [ ] **R68 — browser/embed:** UAT FR-09/10/11 direct + iframe Google Sites origin approved, mobile/keyboard, storage blocked, reload, sesi habis, dirty dialogs, 429, timeout ambiguous. Jangan membuat `_headers` dengan origin tebakan. Gabungkan dengan gate staging FR-01/02/07/08 yang belum selesai, tanpa menandainya otomatis lulus.
- [x] **R69 — audit diff:** `git diff --stat`, review file hanya sesuai scope; scan bundle/source agar token/credential tidak masuk, tidak ada import Next.js, mock demo, edit/upload endpoint, atau nilai uang baru. Audit dependency backend/frontend memakai tooling existing. Tidak stage `.env`/credential.
- [x] **R70 — handoff:** Memory membedakan kode/test lokal selesai vs external gates. FR-09/09A/10/11 hanya completed jika R0, R63–R69 benar-benar lulus. Jika belum, tulis exact blocker dan task berikutnya; jangan mengklaim transaksi lintas AppSheet aman hanya karena fake test lulus.

## Coverage check untuk reviewer

| Requirement | Task/check |
|---|---|
| FR-11 master dari Sheets, invalid reference blocked | Task 2, 5, 8; R5–R9, R21–R24, R42 |
| FR-10 hasil read-only store sendiri, legacy preserved | Task 3–4, 10–11; R10–R19, R53, R55 |
| FR-09 satu kelompok satu feedback, conditional | Task 5–8, 10–11; R20–R43, R50–R58 |
| FR-09A Input Not Done, seluruh Data Done/NO | Task 5, 7, 12; R23, R31–R36, R65 |
| AC-02/06/08/09/10/11/12/19/20 | R18, R23–R24, R34–R36, R38–R42, R64–R67 |
| AC-07/13/16 konflik, cakupan baru, ambiguity | R12–R13, R28–R29, R34–R36, R57–R58, R66–R67 |
| AC-17/18/22 nomor teks, accessibility, injection | R23–R24, R32/R36, R46, R51–R53, R61 |
| Audit/aktor FR-15 yang diperlukan FR-09 | G5/G9, Task 6–7, R39/R65–R66 |
| Rate limit submit FR-17 | R40/R42/R64 |
| shadcn/ui + rounded + docs/MCP | R49–R54, R59–R62 |
| UAT dan compatibility AppSheet | G1/G6/G7, R65–R68 |

## Sumber API yang diperiksa saat perencanaan

- `docs/llms.txt` dan CLI project-context mengarahkan ke Base UI: `https://ui.shadcn.com/docs/components/base/field`, `https://ui.shadcn.com/docs/components/base/native-select`, `https://ui.shadcn.com/docs/components/base/textarea`, `https://ui.shadcn.com/docs/components/base/alert-dialog`. Halaman Alert Dialog Base UI diperiksa; executor wajib membuka dokumentasi komponen yang sedang dikerjakan.
- MCP shadcn `view_items_in_registries` untuk field/native-select/textarea/alert-dialog dijalankan. Registry generik bukan bukti kompatibilitas Base UI; project CLI dan file lokal menentukan API.
- Context7 Google Sheets official: `https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate`, `https://developers.google.com/workspace/sheets/api/guides/batch`, `https://developers.google.com/workspace/sheets/api/limits`.
- Sheets batch request atomik untuk request yang dikandungnya, **bukan compare-and-swap terhadap kolaborator**. Timeout bukan bukti tidak ada mutasi. Karena itu G6, journal, read-back, dan recovery tetap wajib.

**Status plan:** draft low-level untuk review; fitur belum diimplementasikan oleh dokumen ini. G1–G9 belum disahkan. Eksekusi dapat inline atau subagent-driven bila pemilik memilih; tidak ada delegasi/commit/write Sheets otomatis.
