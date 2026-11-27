# FR-07 / FR-08 Artikel Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` untuk eksekusi inline, atau `subagent-driven-development` hanya bila pemilik meminta delegasi. Kerjakan task berurutan; checkbox mencatat progres. Jangan membuat git worktree.

**Goal:** Store membaca daftar kelompok artikel miliknya, mencari SKU/nama, memfilter batch/status, lalu membuka seluruh kejadian incomplete dalam shell shadcn `sidebar-07`.

**Architecture:** Express membaca `Bucket List Data` dan identitas feedback `Bucket List Input` secara read-only per request. Service memfilter store dari principal sebelum mengelompokkan `Key Unique`; frontend memakai session client existing, bukan mengambil token sendiri. Vite memakai shell `sidebar-07`, daftar ber-pagination server, dan detail read-only tanpa form feedback.

**Tech Stack:** Backend ESM JavaScript, Node >=22.12.0, Express ^5.3.0, googleapis ^190.0.0, Redis existing; frontend React ^19.3.1, TypeScript ~6.0.2, Vite ^8, Tailwind 4, shadcn Base UI `base-luma`, lucide-react, npm. Node test runner existing; tidak tambah framework tes/router/query library.

**Spec:** `docs/prd.md` v1.2 §§3–6, 7 konteks artikel, FR-07/08, §§9/11/12; `docs/flow.md` v1.1 §§3–4. Keputusan auth terbaru: `docs/MEMORY.md` mengalahkan teks PRD yang masih menyebut allowlist login. Permintaan pemilik: dashboard memakai `npx shadcn@latest add sidebar-07`.

## Global Constraints

- "Nama sheet dan seluruh header di bawah dipertahankan persis: kapitalisasi, spasi, tanda baca, serta urutannya."
- "Browser hanya mengakses backend; kredensial Google dan akses Redis tidak tersedia di frontend."
- "Store tidak dapat memilih store lain melalui body, URL, atau filter."
- "Kelompok beda batch tidak digabung walaupun store dan SKU sama."
- "Daftar invoice/tanggal/alasan dibaca langsung dari `Bucket List Data`"; relasi `Bucket List Input.id = Bucket List Data.Key Unique`.
- "Tanggal ditampilkan dengan zona waktu eksplisit; kode dan nomor dokumen tidak kehilangan nol awal."
- "Label UI utama: **Belum Feedback** dan **Selesai**." Inkonsistensi memakai Perlu Review; jangan tulis enum UI ke Sheets.
- Semua request operasional memakai `createRequireStore`; detail juga memeriksa `assertStoreScope` terhadap hasil milik sesi.
- Jangan memperluas izin login atau menambah allowlist auth. Kebijakan role endpoint bisnis harus disahkan pada R1.
- UI wajib skill `shadcn`, `shadcn-ui`, MCP shadcn, dan `docs/llms.txt`; tombol `rounded-full`.
- Pertahankan login/logout/restore, sesi absolut, fallback memory, rate limit Redis, CORS, error sanitasi dan `Cache-Control: no-store`.
- Tidak ada write Sheets, migrasi, perubahan AppSheet, form/submit FR-09, hasil lengkap FR-10, master form FR-11, dashboard statistik/Admin, upload/report/edit.
- Tidak membaca/menyalin `.env` nyata. Tidak mengubah dokumen auth existing yang sudah untracked sebelum task ini.
- Plan ini **belum approval desain atau bukti implementasi**. R1 wajib disahkan sebelum kode production ditulis. Tidak commit otomatis tanpa permintaan pemilik.

---

## Cara memakai plan dengan agent konteks kecil

1. Berikan agent **satu task**, bukan seluruh implementasi sekaligus. Sertakan bagian kontrak bersama dan keputusan R1 yang sudah disahkan.
2. Agent membaca file yang disebut task, menulis tes, melihat tes gagal, baru membuat perubahan minimum.
3. Bila signature/header/fixture tidak cocok, hentikan task. Laporkan perbedaan; jangan improvisasi kontrak.
4. Jangan tandai task selesai jika tes wajib gagal. Jangan mengganti tes auth lama agar perubahan lolos.
5. Akhir task: laporkan file berubah, command + hasil, blocker, task berikutnya. Update `docs/MEMORY.md` pada batas task bermakna.
6. Commit checkpoint hanya bila diminta pemilik; stage path task secara eksplisit, jangan `git add .`.

### Checklist penulisan plan

- [x] Baca memory, PRD, flow, manifest, auth client/provider, guard, app/server/config/master/test helper.
- [x] Cek Git: `?? docs/superpowers/` sudah ada sebelum dokumen ini; tidak disentuh/dihapus.
- [x] Cek `sidebar-07` melalui MCP shadcn dan CLI `view`; block tersedia untuk `base-luma`.
- [x] Definisikan kontrak, task kecil, fixture, langkah gagal/lulus dan acceptance gates.
- [x] Review cakupan FR-07/08 dan signature internal.
- [x] R1: pemilik menyetujui keputusan yang masih terbuka (dengan pengecualian: tidak membawa/menampilkan nilai uang di backend maupun frontend).

## Snapshot repo yang sudah diverifikasi

| File existing | Fakta penting |
|---|---|
| `backend/src/config.js` | Belum membaca spreadsheet operasional, sheet Data/Input atau timezone, walau template env sudah menyebutnya |
| `backend/src/master.js` | Contoh `batchGet`, timeout dan escaping nama tab; khusus auth, jangan campur data bisnis di sini |
| `backend/src/guards.js` | `createRequireStore({ auth, limiter, config })`; `res.locals.principal`; `assertStoreScope(principal, storeCode)` menghasilkan 404 |
| `backend/src/app.js` | `createApp({ config, auth, limiter })`; pasang route sebelum fallback 404 sekitar akhir file |
| `backend/src/server.js` | JWT Google scope read-only; jangan menambah scope write |
| `backend/src/errors.js` | Sudah ada 400/401/403/404/429/503; reuse `fault`, tidak perlu kode error baru |
| `backend/package.json` | `npm test` memakai daftar file eksplisit; tes baru tidak otomatis ikut |
| `frontend/src/auth/session.ts` | Token private dalam closure; fallback memory; generation guard; `SessionError`; base URL sudah mencakup `/api/v1` |
| `frontend/src/auth/auth-provider.tsx` | `useAuth()` belum punya request API; expiry timer dan status auth sudah tersedia |
| `frontend/src/App.tsx` | Shell authenticated masih Card max-width kecil; login dan unavailable jangan dihapus |
| `frontend/components.json` | `base-luma`, non-RSC, alias `@/`, lucide, `src/index.css` |
| `frontend/package.json` | Tes helper `node --test test/session.test.ts`; tidak ada tes DOM/browser runner |
| `docs/MEMORY.md` | File memory aktual uppercase; jangan buat duplikat `docs/memory.md` |

## R1 — Gate keputusan sebelum implementasi

**Status: menunggu pemilik.** Agent boleh membaca repo/dokumen; jangan menulis implementasi berdasarkan tebakan. Ajukan pertanyaan satu per satu, simpan jawaban non-secret pada memory. Nilai ID spreadsheet/credential tetap hanya env operator.

| Keputusan | Usulan minimum plan | Bila belum disetujui |
|---|---|---|
| Role endpoint artikel | Semua role yang valid dan punya store hanya membaca store sesi, tanpa akses lintas toko; konsisten login existing. Jika hanya role tertentu: pemilik harus memberi ID dan kontrak RBAC terpisah sebelum Task 4 | Stop Task 4; jangan hardcode `r-store`, nama `Store`, atau `Admin` dari fixture |
| Sumber | `GOOGLE_BUCKETLIST_SPREADSHEET_ID` wajib eksplisit; Data/Input sesuai nama env existing; service account read-only | Operator mengonfirmasi konfigurasi tersedia tanpa mencetak nilainya |
| Format angka read | Data dibaca `FORMATTED_VALUE`; qty/value wajib teks desimal nonnegatif bertitik tanpa separator ribuan; qty >0. Presisi dipertahankan sebagai decimal string | Jika staging menampilkan `1,000`, `1.000,50`, mata uang, atau notasi lain: stop parser integrasi, sepakati format; jangan hapus separator secara heuristik |
| Tanggal dan timezone | Pertahankan timestamp sumber sebagai teks `M/D/YYYY H:mm:ss`; label timezone berasal `BUSINESS_TIMEZONE`, usulan `Asia/Jakarta`. Batch `Batch : DD-MM-YYYY`; tidak konversi browser `new Date(raw)` | Konfirmasi format dan timezone sebelum Task 2/6; jangan menganggap timestamp punya offset |
| Mata uang | Tampilkan `Total Unrealized Sales` sebagai nilai numerik tanpa simbol mata uang sampai pemilik menetapkan mata uang; tidak menambahkan `Rp` | Jangan mengunci mata uang dari contoh toko |
| Konsistensi read | Baca Data+Input sekali dengan `batchGet` tiap request; bukan snapshot transaksional. Jika inkonsisten, Perlu Review. Refresh selalu baca ulang; tidak ada cache aplikasi | Jangan klaim read atomic, real-time push, atau deteksi versi submit |
| Batas awal API | `q` max 100 karakter, `batch` max 64, `id` max 256; page 1..100000; pageSize 1..100 default 20; q substring case-insensitive; tanpa pencarian regex | Angka ini usulan teknik, bukan keputusan PRD lama; minta persetujuan |
| Kapasitas | Full scan Sheets awal, pagination hanya membatasi respons kelompok. Detail memuat seluruh baris kelompok tanpa truncation | Pemilik menyediakan volume UAT + batas latensi yang dapat diterima sebelum rilis; jangan menjanjikan skalabilitas tanpa ukur |

**Pendekatan dibandingkan:** (A, direkomendasikan) full read per request, tanpa cache: diff kecil, data lebih segar, biaya/quota harus diuji. (B) cache Redis per store: mengurangi quota tetapi menambah invalidasi/freshness; tidak dipilih. (C) browser menerima seluruh sheet: ditolak karena bocor lintas toko.

## Kontrak bersama — jangan ubah nama setelah task dimulai

### Routes dan query

```text
GET /api/v1/articles?q=1045&batch=Batch%20%3A%2023-11-2026&status=PENDING&page=1&pageSize=20
GET /api/v1/articles/:id
# :id = encodeURIComponent(Key Unique), tepat satu segmen URL
```

- List whitelist query: `q`, `batch`, `status`, `page`, `pageSize`. Semua query value harus string tunggal. Unknown field, duplikat, array/object, whitespace angka, minus, pecahan, infinity, field `store`/`role`/`token` ditolak. Guard token existing tetap boleh menghasilkan 401 untuk `token`.
- Detail tidak menerima query apa pun. ID berupa string 1..256 karakter, tidak blank; jangan split untuk mencari store, jangan decode URI dua kali.
- `status`: `ALL` (default), `PENDING`, `DONE`, `REVIEW`. `batch`: kosong/default semua, selain itu exact match label sumber. `q`: trim sekali lalu lowercase untuk matching saja; jangan mengubah SKU tersimpan.
- Filter store paling awal; batch options hanya dari store tersebut, sebelum q/status/batch filter. Filter kelompok dahulu, lalu paginate. `total` = jumlah kelompok setelah filter; page di luar hasil mengembalikan items kosong (200), bukan semua data.
- Urut kelompok: tanggal batch descending, SKU ascending dengan perbandingan string deterministik, ID ascending. Urut detail: urutan baris sumber; jangan dedup/sort yang menghilangkan kejadian.
- Error envelope existing `{ error: { code, message } }`. 401 sesi invalid, 403 akses, 404 detail tidak ditemukan/beda store, 400 query invalid, 429 + `Retry-After`, 503 upstream/struktur sumber invalid. Jangan kirim stack/range/payload Sheets.

### JSON publik dan tipe frontend

```ts
export type ArticleStatus = "PENDING" | "DONE" | "REVIEW"
export type ArticleSummary = {
  id: string                 // Key Unique asli, bukan hasil generate
  storeCode: string
  storeName: string
  sku: string
  skuName: string
  batch: string
  status: ArticleStatus
  invoiceCount: number        // Set nomor invoice exact; bukan jumlah baris
  occurrenceCount: number     // setiap baris valid dihitung satu kali
  totalQtyIncomplete: string  // decimal exact, bukan uang/float formatted
  totalUnrealizedSales: string
}
export type ArticleLine = {
  id: string                 // Data.ID
  invoiceNo: string
  invoiceDate: string        // raw timestamp validated; display + timezone
  incompleteDate: string
  channel: string
  reason: string
  qtyIncomplete: string
  unrealizedSales: string
}
export type ArticleListResponse = {
  items: ArticleSummary[]
  batches: string[]
  page: number
  pageSize: number
  total: number
  fetchedAt: string          // new Date(now()).toISOString() selesai read
  businessTimezone: string
}
export type ArticleDetailResponse = {
  article: ArticleSummary
  lines: ArticleLine[]       // SELURUH baris; tidak mengikuti list pageSize
  fetchedAt: string
  businessTimezone: string
}
```

`Key D`, row number, `Upload By`, actor feedback, credential, dan kolom feedback lain tidak dikirim. Jangan kembalikan object raw dari Sheets melalui spread.

### Status kelompok

Evaluasi seluruh baris kelompok + maksimal satu Input terkait. `Input.Status Pengerjaan` harus `Not Done` untuk status DONE.

| Kondisi | Status UI |
|---|---|
| Tidak ada Input, semua Data.Status=`Not Done`, semua Status Download kosong | `PENDING` / Belum Feedback |
| Tepat satu Input cocok store/SKU/batch, Input.Status Pengerjaan=`Not Done`, semua Data.Status=`Done`, semua Download=`NO` | `DONE` / Selesai |
| Input ada tetapi status belum lengkap; NO tanpa Input; campuran kosong/NO; enum asing; Input.Status Pengerjaan selain Not Done | `REVIEW` / Perlu Review |
| Input terkait lebih dari satu; identitas kelompok bertentangan/duplikat ID sumber/Key D | Sumber tidak valid: 503, bukan pilih baris pertama |

Data dan Input belum dijamin snapshot atomic. DONE hanya kondisi pembacaan saat itu, bukan bukti transaksi/audit sukses baru. Jangan mengambil status selesai hanya dari `Data.Status` atau `Input.Status Pengerjaan`.

### Internal backend

```js
// bucket-source.js
parseBucketSource({ dataRows, inputRows })
// => { rows: SourceRow[], feedbacks: FeedbackIdentity[] }
createBucketLoader({ sheets, config, now = Date.now })
// => async loadBucketSource(): Promise<{ rows, feedbacks, fetchedAt, businessTimezone }>
// SourceRow: id, incompleteDate, invoiceDate, storeCode, storeName, invoiceNo,
// sku, skuName, channel, reason, qtyIncomplete, unrealizedSales,
// sourceStatus, groupId, batch, sourceKey, downloadStatus (semuanya string)
// FeedbackIdentity: id, storeCode, sku, batch, workStatus (semuanya string)

// articles.js
parseArticleQuery(query) // => { q, batch, status, page, pageSize }
sumDecimals(values)     // string[] -> canonical decimal string, exact
createArticleService({ loadBucketSource })
// => { list(principal, query), detail(principal, id) }, keduanya async
// list menerima query SUDAH parse; detail menerima req.params.id decoded Express
```

### File map

| Path | Tanggung jawab |
|---|---|
| `backend/src/config.js`, `backend/.env.example`, `backend/test/helpers.js`, `backend/test/config.test.js` | Konfigurasi read operasional dan fixture non-secret |
| `backend/src/bucket-source.js` | Header/row parser Data+Input, adapter read-only Sheets |
| `backend/test/bucket-fixtures.js` | Header lengkap + fixture multi-store/multi-invoice |
| `backend/test/bucket-source.test.js` | Parser, upstream, request Google |
| `backend/src/articles.js`, `backend/test/articles.test.js` | Query, decimal sum, scope, grouping, status, paging/detail |
| `backend/src/app.js`, `backend/src/server.js`, `backend/test/articles-http.test.js`, `backend/package.json` | Wiring endpoint dan HTTP regression |
| `frontend/src/auth/session.ts`, `frontend/src/auth/auth-provider.tsx`, `frontend/test/session.test.ts` | Authorized GET di closure token dan invalidasi auth |
| `frontend/src/articles/api.ts`, `frontend/test/articles.test.ts`, `frontend/package.json` | Kontrak response, parser, URL, request helper |
| `frontend/src/components/app-sidebar.tsx`, `frontend/src/components/article-shell.tsx` | Adaptasi block sidebar-07, identitas sesi, logout |
| `frontend/src/articles/article-list.tsx`, `frontend/src/articles/article-detail.tsx`, `frontend/src/articles/articles-page.tsx` | Filter/tabel/detail, state dan request lifecycle |
| `frontend/src/App.tsx`, generated `frontend/src/components/ui/*`, `frontend/src/hooks/use-mobile.ts`, `frontend/src/index.css` | Integrasi layout + kebutuhan registry yang benar-benar ditambahkan CLI |
| `docs/MEMORY.md` | Hasil/gate/handoff; jangan menyatakan fitur selesai sebelum validasi |

Path generated block harus dikonfirmasi `--dry-run`: jangan mengasumsikan Next.js `app/dashboard/page.tsx` sebagai runtime route Vite.

---

## Task 1 — Konfigurasi operasional tervalidasi

**Files:** modify `backend/src/config.js`, `backend/.env.example`, `backend/test/helpers.js`, `backend/test/config.test.js`.

**Interfaces:** consumes `readConfig(env)` existing; produces tambahan `bucketSpreadsheetId: string`, `bucketSheetNames: { data: string, input: string }`, `businessTimezone: string`. Pertahankan semua properti lama.

- [x] **R0: preflight, tanpa mengubah kode.** Jalankan dari root:

```bash
git status --short
```

  Baca memory dan R1. Node runtime untuk tes `.ts` harus mendukung type stripping (runtime verifikasi sebelumnya Node 26.13.0); bila Node 22.12 belum mendukung mode tes ini, gunakan runtime repo yang mendukung, jangan menurunkan engine secara diam-diam.

- [x] **R1: sahkan tabel keputusan.** Catat persetujuan non-secret di memory. Status task masih blocked bila role, sumber, angka/tanggal/timezone belum jelas.
- [x] **R2: tulis tes konfigurasi gagal.** Tambah field berikut ke `makeEnv()` sebelum tes; nilai dummy tidak boleh dipakai koneksi nyata:

```js
GOOGLE_BUCKETLIST_SPREADSHEET_ID: 'dummy-bucket',
GOOGLE_BUCKET_DATA_SHEET_NAME: 'Bucket List Data',
GOOGLE_BUCKET_INPUT_SHEET_NAME: 'Bucket List Input',
BUSINESS_TIMEZONE: 'Asia/Jakarta',
```

  Tambah di `config.test.js` dengan import existing `test`, `assert`, `readConfig`, `makeEnv`:

```js
test('konfigurasi bucket eksplisit tanpa fallback auth', () => {
  const config = readConfig(makeEnv())
  assert.equal(config.bucketSpreadsheetId, 'dummy-bucket')
  assert.deepEqual(config.bucketSheetNames, {
    data: 'Bucket List Data', input: 'Bucket List Input',
  })
  assert.equal(config.businessTimezone, 'Asia/Jakarta')
  for (const field of ['GOOGLE_BUCKETLIST_SPREADSHEET_ID',
    'GOOGLE_BUCKET_DATA_SHEET_NAME', 'GOOGLE_BUCKET_INPUT_SHEET_NAME',
    'BUSINESS_TIMEZONE']) {
    assert.throws(() => readConfig({ ...makeEnv(), [field]: '' }))
  }
  assert.throws(() => readConfig({ ...makeEnv(), BUSINESS_TIMEZONE: 'invalid/zone' }))
  assert.throws(() => readConfig({
    ...makeEnv(), GOOGLE_BUCKET_INPUT_SHEET_NAME: 'Bucket List Data',
  }))
})
```

- [x] **R3: jalankan red.** Dari `backend/`: `node --test test/config.test.js`. Tes baru gagal karena properti belum ada; bukan karena syntax/import.
- [x] **R4: tambahkan parsing minimum** setelah sheetNames auth dan sertakan field dalam return:

```js
const bucketSpreadsheetId = readText(env, 'GOOGLE_BUCKETLIST_SPREADSHEET_ID')
const bucketSheetNames = {
  data: readText(env, 'GOOGLE_BUCKET_DATA_SHEET_NAME'),
  input: readText(env, 'GOOGLE_BUCKET_INPUT_SHEET_NAME'),
}
if (bucketSheetNames.data === bucketSheetNames.input) {
  throw invalid('GOOGLE_BUCKET_DATA_SHEET_NAME,GOOGLE_BUCKET_INPUT_SHEET_NAME')
}
const businessTimezone = readTrimmedText(env, 'BUSINESS_TIMEZONE')
try {
  new Intl.DateTimeFormat('en', { timeZone: businessTimezone }).format(0)
} catch {
  throw invalid('BUSINESS_TIMEZONE')
}
```

  Template sudah punya lima field tersebut: ubah komentar bila perlu, jangan menduplikasi, jangan ganti `.env` operator. Tidak perlu membaca TP/Reason/submit env untuk fitur read ini.
- [x] **R5: green/regression.** Dari `backend/`: `node --test test/config.test.js`, lalu `npm test`. Semua tes auth lama harus tetap lulus. Commit opsional: `feat: configure bucket article reads`.

## Task 2 — Parser dan loader Data/Input read-only

**Files:** create `backend/src/bucket-source.js`, `backend/test/bucket-fixtures.js`, `backend/test/bucket-source.test.js`.

**Interfaces:** consumes config Task 1 dan `sheets.spreadsheets.values.batchGet`; produces `parseBucketSource`, `createBucketLoader` sesuai kontrak bersama. Jangan reuse parser auth lewat refactor unrelated.

- [x] **R6: buat fixture header exact dan helper row.** Isi `bucket-fixtures.js`:

```js
export const DATA_HEADERS = [
  'ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code',
  'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason',
  'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at',
  'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download',
]
export const INPUT_HEADERS = [
  'id', 'Key', 'Batch', 'Status Pengerjaan', 'Store', 'Invoice', 'SKU',
  'SKU Name', 'Qty Incomplete', 'Reason', 'TP Sloc', 'Qty TP',
  'No. Article Document', 'Reason Tidak di TP',
  'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual',
  'Sudah di TP Sebelumnya kemana?', 'Silahkan input nomor Article Dokumen TP',
  'Detail Reason', 'Pic', 'Created at',
]
export function dataRow(overrides = {}) {
  const fields = {
    ID: 'd1', 'Incomplete Date': '6/20/2024 11:24:00',
    'Invoice Date': '6/19/2024 10:00:00', BU: '', Channel: 'RR MApps',
    'Store Code': 'A492', 'Store Name': 'Toko A', 'Invoice No': '00001',
    SKU: '0010452528', 'SKU Name': 'Artikel A', Reason: 'Stok tidak tersedia',
    'Total Unrealized Sales': '1000.25', 'QTY Incomplete': '1.25',
    Status: 'Not Done', 'Created at': '11/23/2026 8:00:00',
    'Upload By': 'Admin fixture', 'Key Unique': 'A492:0010452528:23-11-2026',
    Batch: 'Batch : 23-11-2026', 'Key D': 'event-1', 'Status Download': '',
    ...overrides,
  }
  return DATA_HEADERS.map(header => fields[header])
}
export function inputRow(overrides = {}) {
  const fields = {
    id: 'A492:0010452528:23-11-2026', Store: 'A492', SKU: '0010452528',
    Batch: 'Batch : 23-11-2026', 'Status Pengerjaan': 'Not Done', ...overrides,
  }
  return INPUT_HEADERS.map(header => fields[header] ?? '')
}
export function rawSource() {
  return {
    dataRows: [DATA_HEADERS, dataRow(), dataRow({
      ID: 'd2', 'Key D': 'event-2', 'Incomplete Date': '6/20/2024 12:24:00',
      'QTY Incomplete': '2.5', 'Total Unrealized Sales': '20.50',
    }), dataRow({
      ID: 'd3', 'Key D': 'event-3', 'Store Code': 'B001', 'Store Name': 'Toko B',
      'Key Unique': 'B001:0010452528:23-11-2026',
    })],
    inputRows: [INPUT_HEADERS],
  }
}
```

  `event-*` sengaja opaque: parser tidak merekonstruksi `Key D` dari timestamp. Dua baris pertama invoice sama tetapi kejadian berbeda.
- [x] **R7: tulis tes parser red** di file baru dengan import Node test/assert + fixture dan module production:

```js
test('parser mempertahankan kejadian, timestamp dan nol awal', () => {
  const result = parseBucketSource(rawSource())
  assert.equal(result.rows.length, 3)
  assert.equal(result.rows[0].sku, '0010452528')
  assert.equal(result.rows[0].invoiceNo, '00001')
  assert.equal(result.rows[1].incompleteDate, '6/20/2024 12:24:00')
  assert.equal(result.rows[0].qtyIncomplete, '1.25')
  assert.deepEqual(result.feedbacks, [])
})
test('header hilang/tertukar dan duplikat identitas ditolak', () => {
  const raw = rawSource()
  raw.dataRows[0] = [...DATA_HEADERS].reverse()
  assert.throws(() => parseBucketSource(raw), { code: 'SERVICE_UNAVAILABLE' })
  const duplicate = rawSource()
  duplicate.dataRows.push(dataRow())
  assert.throws(() => parseBucketSource(duplicate), { code: 'SERVICE_UNAVAILABLE' })
})
```

- [x] **R8: run red.** `node --test test/bucket-source.test.js` dari `backend/`; gagal module belum ada.
- [x] **R9: implement parser bertahap.** Tambahkan konstanta header yang sama pada production (test fixture tidak diimport production). Cocokkan 20 header posisi 0..19 persis; sel tambahan nonkosong/header berubah ditolak 503. Skip hanya baris yang semua sel kosong; trailing cell undefined/null dinormalisasi `''`, selain itu semua sel harus string. Struktur non-array ditolak.

  Mapping production harus eksplisit:

```js
const row = {
  id: cells[0], incompleteDate: cells[1], invoiceDate: cells[2],
  channel: cells[4], storeCode: cells[5], storeName: cells[6],
  invoiceNo: cells[7], sku: cells[8], skuName: cells[9], reason: cells[10],
  unrealizedSales: cells[11], qtyIncomplete: cells[12], sourceStatus: cells[13],
  groupId: cells[16], batch: cells[17], sourceKey: cells[18],
  downloadStatus: cells[19],
}
const feedback = {
  id: cells[0], batch: cells[2], workStatus: cells[3],
  storeCode: cells[4], sku: cells[6],
}
```

  Wajib nonblank: Data ID, dates, storeCode, storeName, invoiceNo, SKU, SKU Name, groupId, batch, sourceKey; Input id/storeCode/SKU/batch. Reason/channel boleh kosong dan ditampilkan `—`. Status kosong/asing dipertahankan untuk REVIEW, bukan diubah. Data ID dan Key D unik global; Input id unik global, tidak memilih satu dari duplikat.

  Decimal pattern: `/^\d+(?:\.\d+)?$/`; jangan Number untuk identifier, jangan parseFloat atau `replaceAll(',', '')`. Qty harus mengandung digit 1..9; nilai uang boleh nol. Tanggal diperiksa regex dan komponen kalender; 31 Februari/jam 25/bulan 13 ditolak. Gunakan UTC hanya untuk validasi komponen round-trip, bukan konversi timezone atau mengubah teks sumber. Contoh validasi timestamp:

```js
function validTimestamp(value) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(value)
  if (!match) return false
  const [month, day, year, hour, minute, second] = match.slice(1).map(Number)
  if (year < 1000 || hour > 23 || minute > 59 || second > 59) return false
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
}
```

  Batch diparse regex exact `/^Batch : (\d{2})-(\d{2})-(\d{4})$/`, round-trip kalender sama. Verifikasi `groupId === storeCode + ':' + sku + ':' + batch.slice(8)` untuk Data dan id Input. Tidak menulis/mengganti key; mismatch 503. Nama SKU/store bertentangan dalam kelompok ditolak di Task 3. Jangan memvalidasi formula/status/isi feedback lain karena scope bukan submit.
- [x] **R10: tambahkan tes loader fake**: fake `batchGet(params, options)` merekam argumen, mengembalikan dua `valueRanges` dari fixture. `now=()=>1800000000000`; expected fetchedAt `new Date(1800000000000).toISOString()`. Assert dua range urut Data/Input, ID bucket bukan auth, timeout, tidak ada write call. Tes nama tab mengandung `'` harus di-escape menjadi `''`. Tambah tes response kurang range, values hilang, upstream reject; semuanya sanitized 503.
- [x] **R11: implement loader minimum.** Gunakan pola `createMasterLoader`, tetapi range dibatasi A:T dan parser sendiri:

```js
const ranges = [config.bucketSheetNames.data, config.bucketSheetNames.input]
  .map(name => `'${name.replaceAll("'", "''")}'!A:T`)
const response = await values.batchGet({
  spreadsheetId: config.bucketSpreadsheetId,
  ranges, valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS',
}, { timeout: config.upstreamTimeoutMs })
```

  Panggil melalui `values.batchGet` agar binding tidak hilang. Validasi `valueRanges.length === 2` dan values header tersedia; Input header-only valid. Satu try/catch sanitasi `fault('SERVICE_UNAVAILABLE')`; tidak log nilai sel. Return parsed source + fetchedAt setelah read selesai + businessTimezone. Tidak cache/mutasi.
- [x] **R12: green + adversarial parser.** Tambah loop tes untuk header kurang/duplikat, string angka berseparator, qty nol/negatif, tanggal ambigu/invalid, numeric SKU/invoice, blank-only row, trailing empty Download, duplikat Input dan mismatch group key. Jalankan `node --test test/bucket-source.test.js`. Checkpoint opsional `feat: read bucket source safely`.

## Task 3 — Grouping, status, filter, pagination dan detail

**Files:** create `backend/src/articles.js`, `backend/test/articles.test.js`.

**Interfaces:** consumes snapshot Task 2, principal `{ storeCode, ... }`; produces service list/detail dan query parser kontrak bersama. `list` dan `detail` masing-masing memanggil loader tepat sekali.

- [x] **R13: red tes domain berikut** dengan import fixture/parser/service:

```js
test('dua kejadian invoice sama tetap dua, store lain tidak terlihat', async () => {
  const source = { ...parseBucketSource(rawSource()),
    fetchedAt: '2026-11-27T00:00:00.000Z', businessTimezone: 'Asia/Jakarta' }
  const service = createArticleService({ loadBucketSource: async () => source })
  const principal = { storeCode: 'A492' }
  const result = await service.list(principal, parseArticleQuery({}))
  assert.equal(result.total, 1)
  assert.deepEqual(result.batches, ['Batch : 23-11-2026'])
  assert.equal(result.items[0].invoiceCount, 1)
  assert.equal(result.items[0].occurrenceCount, 2)
  assert.equal(result.items[0].totalQtyIncomplete, '3.75')
  assert.equal(result.items[0].totalUnrealizedSales, '1020.75')
  assert.equal(result.items[0].status, 'PENDING')
  const detail = await service.detail(principal, result.items[0].id)
  assert.equal(detail.lines.length, 2)
  assert.notEqual(detail.lines[0].id, detail.lines[1].id)
  await assert.rejects(service.detail(principal, 'B001:0010452528:23-11-2026'),
    { code: 'NOT_FOUND' })
})
test('decimal sum tidak membulatkan float', () => {
  assert.equal(sumDecimals(['0.1', '0.2']), '0.3')
  assert.equal(sumDecimals(['0001.20', '2.005']), '3.205')
})
```

- [x] **R14: run red.** `node --test test/articles.test.js`; gagal module belum ada.
- [x] **R15: implement `sumDecimals` exact**; gunakan hanya input tervalidasi parser:

```js
export function sumDecimals(values) {
  const scale = Math.max(0, ...values.map(value => (value.split('.')[1] ?? '').length))
  const total = values.reduce((sum, value) => {
    const [whole, fraction = ''] = value.split('.')
    return sum + BigInt(whole + fraction.padEnd(scale, '0'))
  }, 0n)
  if (scale === 0) return String(total)
  const digits = String(total).padStart(scale + 1, '0')
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return digits.slice(0, -scale) + (fraction ? '.' + fraction : '')
}
```

  Sebelum menyimpan implementasi, ganti baris scale dengan `const scale = values.reduce((max, value) => Math.max(max, (value.split('.')[1] ?? '').length), 0)` agar tidak melewati argument limit. Tidak serialisasi BigInt ke JSON; hasil akhir string.
- [x] **R16: implement `parseArticleQuery`** dengan whitelist dan integer grammar. Isi inti:

```js
export function parseArticleQuery(query) {
  const allowed = new Set(['q', 'batch', 'status', 'page', 'pageSize'])
  for (const [key, value] of Object.entries(query)) {
    if (!allowed.has(key) || typeof value !== 'string') throw fault('INVALID_REQUEST')
  }
  const q = (query.q ?? '').trim()
  const batch = query.batch ?? ''
  const status = query.status ?? 'ALL'
  if (q.length > 100 || batch.length > 64 ||
    !['ALL', 'PENDING', 'DONE', 'REVIEW'].includes(status)) throw fault('INVALID_REQUEST')
  function integer(value, fallback, max) {
    if (value === undefined) return fallback
    if (!/^[1-9]\d*$/.test(value)) throw fault('INVALID_REQUEST')
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number > max) throw fault('INVALID_REQUEST')
    return number
  }
  return { q, batch, status,
    page: integer(query.page, 1, 100000), pageSize: integer(query.pageSize, 20, 100) }
}
```

  Test hostile query object memakai `Object.fromEntries`, array query duplicate dan `q[foo]`. Express default parser bisa menjadikan bracket key literal; whitelist tetap menolak.
- [x] **R17: implement grouping internal.** Di awal service filter `snapshot.rows.filter(row => row.storeCode === principal.storeCode)`; principal store kosong ditolak 404. Kelompokkan `Map` berdasarkan `groupId` persis, bukan SKU saja. Verifikasi semua store/SKU/nama/batch kelompok sama. Cari Input by exact id; store/SKU/batch mismatch 503. Gunakan status table. Summary dibentuk whitelist, `invoiceCount=new Set(rows.map(r=>r.invoiceNo)).size`, occurrenceCount=rows.length, totals `sumDecimals`.

  Batch sort key = `YYYYMMDD` dari label tervalidasi, descending. Tie string comparator gunakan `a < b ? -1 : a > b ? 1 : 0`, jangan locale numeric yang menggabungkan nol awal. Batches diurut tanggal descending. Cari q pada `sku.toLowerCase().includes(qLower)` atau `skuName.toLowerCase().includes(qLower)`. Terapkan status/batch, hitung total, slice `(page-1)*pageSize` sampai `page*pageSize`.

  Detail validasi id; ambil group hanya dari set milik principal. Jika absent 404 sama untuk asing/tidak ada. Panggil `assertStoreScope(principal, article.storeCode)` sebelum return. Line mapping exact `id/invoiceNo/invoiceDate/incompleteDate/channel/reason/qtyIncomplete/unrealizedSales`, tanpa filter nomor invoice atau dedup. Jangan membatasi detail ke halaman list.
- [x] **R18: tambah tes regression domain** dengan table-driven fixture mutations:

| Fixture/perubahan | Assertion wajib |
|---|---|
| Baris ketiga store B | Tidak masuk items, totals, batches atau detail A |
| Store A/SKU sama, groupId+batch tanggal 24 | Dua kelompok; urut batch 24 sebelum 23 |
| Invoice beda pada d2 | invoiceCount 2, occurrenceCount 2 |
| Input ada, semua Data Done/NO, workStatus Not Done | DONE |
| Tanpa Input tetapi semua Done/NO | REVIEW |
| Input ada, semua Not Done/kosong; mixed Download; unknown Download; Input workStatus Done | REVIEW untuk setiap kasus |
| Tambah row kosong Download pada DONE dengan Key D/ID baru | REVIEW, semua kejadian tetap tampil |
| Nama SKU/store bertentangan satu kelompok | 503, bukan first-row-wins |
| q nama case berbeda, q SKU dengan nol awal | Match tepat, tidak Number coercion |
| q tidak cocok; batch asing; page melebihi total | items=[], total sesuai filter; batches tetap scope A |
| pageSize=1 untuk dua kelompok | item per halaman 1; total=2; urut stabil |
| store/role/unknown query; repeated page; page=0/1.5/1e2; status asing | 400 |

  Jalankan `node --test test/articles.test.js test/bucket-source.test.js`. Checkpoint opsional `feat: group and filter store articles`.

## Task 4 — Endpoint terlindungi dan wiring server

**Files:** modify `backend/src/app.js`, `backend/src/server.js`, `backend/package.json`; create `backend/test/articles-http.test.js`.

**Interfaces:** `createApp({ config, auth, limiter, articles })`; dependency `articles` menghasilkan `.list(principal, query)` dan `.detail(principal, id)`. Existing tests yang tidak inject articles tetap bisa menjalankan auth; endpoint artikel missing dependency gagal 503, jangan crash startup test atau menjadi endpoint tanpa guard.

- [x] **R19: tulis HTTP red.** Reuse pola server lifecycle `backend/test/http.test.js` dalam test baru (copy helper lokal, jangan import test file). Buat fake auth principal A, fake limiter allow, fake loader fixture, service nyata. Panggil GET list dengan Bearer `'a'.repeat(43)`, assert 200 dan satu kelompok A. Panggil detail B, assert 404 envelope sama dengan ID tidak ada. Panggil tanpa Bearer, assert 401 dan loader tidak dipanggil.
- [x] **R20: run red.** `node --test test/articles-http.test.js`; route belum ada sehingga expected 200 mendapat 404.
- [x] **R21: tambah route sebelum fallback 404.** Import `parseArticleQuery`. Bentuk handler:

```js
app.get('/api/v1/articles', requireStore, async (req, res, next) => {
  try {
    const query = parseArticleQuery(req.query)
    if (!articles) throw fault('SERVICE_UNAVAILABLE')
    res.status(200).json(await articles.list(res.locals.principal, query))
  } catch (error) { next(error) }
})
app.get('/api/v1/articles/:id', requireStore, async (req, res, next) => {
  try {
    if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
    if (!articles) throw fault('SERVICE_UNAVAILABLE')
    res.status(200).json(await articles.detail(res.locals.principal, req.params.id))
  } catch (error) { next(error) }
})
```

  Bila R1 memilih RBAC terbatas, jangan pakai handler ini sebelum middleware policy disepakati dan test role forbidden tersedia. Auth middleware tetap pertama sebelum loader. Jangan memasang limiter read-account kedua karena requireStore sudah mengonsumsinya.
- [x] **R22: wiring production.** Import loader/service pada server; setelah sheets dibuat:

```js
const loadBucketSource = createBucketLoader({ sheets, config })
const articles = createArticleService({ loadBucketSource })
// Ganti pemanggilan existing, bukan buat app kedua:
const app = createApp({ config, auth, limiter, articles })
```

  Scope Google tetap read-only. Health/root/auth tidak perlu membaca bucket. Tambahkan `test/bucket-source.test.js test/articles.test.js test/articles-http.test.js` ke daftar `scripts.test` existing; jangan menggantikan file lama atau memasukkan test Redis external ke unit suite.
- [x] **R23: HTTP negative cases.** Tambahkan request nyata untuk encoded id, unknown/repeated query, q array syntax, pageSize 101, request body/store query, foreign id vs absent (keduanya 404), `no-store` pada 200/400/401/404/429/503, CORS approved/denied, limiter read-account deny (assert Retry-After dan loader nol call), Redis/auth failure 503, loader failure 503 tanpa raw secret marker. Malformed URI percent encoding harus 400 sanitized: jika Express `URIError` sekarang menjadi 500, map `error instanceof URIError && error.status===400` ke INVALID_REQUEST di `mapPublicError` dan tes route `%ZZ`.

  Gunakan auth nyata `createAuth` + mutable fake master untuk minimal satu test role/store berubah sesudah login: request artikel berikutnya ditolak dan loader belum dibaca. Gunakan fixture `makeMaster()` yang ada; jangan menambahkan allowlist login.
- [x] **R24: green.** Dari backend: `npm test`, `node --check src/server.js`; root `git diff --check`. Checkpoint opsional `feat: expose protected article reads`.

## Task 5 — Authorized GET tanpa membocorkan token

**Files:** modify `frontend/src/auth/session.ts`, `frontend/src/auth/auth-provider.tsx`, `frontend/test/session.test.ts`.

**Interfaces:** tambahkan `SessionClient.get(path: string, signal?: AbortSignal): Promise<unknown>`; expose melalui `AuthContextValue.get` signature sama. Tidak expose readToken/storage key/token getter. Batasi path get ke `/articles` atau `/articles/...` dengan query legal; tidak boleh URL arbitrary atau `/auth/login`.

- [x] **R25: tulis tes session red** memakai harness login/fetchImpl/storage existing. Sesudah login, `client.get('/articles?page=1')` harus merekam Authorization token yang sama, credentials omit, cache no-store. Ulangi dengan storage throwing agar fallback memory terbukti. Assert token tidak muncul pada return payload/public interface. Tambah tes `get('https://evil.invalid')` dan `'//evil.invalid'` ditolak sebelum fetch.
- [x] **R26: run red.** Dari frontend: `npm run test:auth`; gagal get belum ada.
- [x] **R27: tambahkan method dalam closure.** Jangan memakai `activeController` auth untuk GET; GET paralel list/detail tidak boleh membatalkan restore/login. Gunakan controller lokal, generation capture, cleanup listener dan timeout `runRequest`. Urutan wajib:

```ts
async function get(path: string, signal?: AbortSignal): Promise<unknown> {
  if (!/^\/articles(?:\?|\/|$)/.test(path) || path.includes("#")) {
    throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
  }
  const token = readToken()
  if (!token) throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
  const myGeneration = generation
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted) abort()
  signal?.addEventListener("abort", abort, { once: true })
  try {
    const response = await runRequest(path, {
      method: "GET", headers: { Authorization: `Bearer ${token}` },
    }, controller)
    if (myGeneration !== generation) throw createAbortError()
    if (response.status === 401 || response.status === 403) {
      clear()
      throw await toSessionError(response)
    }
    if (!response.ok) throw await toSessionError(response)
    const payload: unknown = await response.json()
    if (myGeneration !== generation) throw createAbortError()
    return payload
  } finally {
    signal?.removeEventListener("abort", abort)
  }
}
```

  Lengkapi catch yang **membedakan** external abort/generation change (`AbortError`, diabaikan UI) dari timeout lokal (`SessionError('TIMEOUT',0,...)`, ditampilkan UI), dan JSON parse invalid (`SessionError('INVALID_RESPONSE',502,...)`). Gunakan pesan statis; jangan menampilkan stack/raw JSON. Contoh keputusan catch:

```ts
if (signal?.aborted || myGeneration !== generation) throw createAbortError()
if (controller.signal.aborted) {
  throw new SessionError("TIMEOUT", 0, "Permintaan artikel melewati batas waktu.")
}
```

  Letakkan try/catch JSON terpisah agar SessionError HTTP tidak tertangkap sebagai parse invalid. Tambahkan `get` ke return dan type. Pada logout/expiry generation berubah sehingga respons terlambat ditolak; view unmount juga abort request melalui signal.
- [x] **R28: provider expose callback stabil.** `const get = useCallback(async (path, signal) => ...)` typed sesuai kontrak. Jika client null, throw SessionError config. Capture `opRef.current` sebelum await; pada SessionError 401/403 dan opId masih sama, increment opRef, `client.clear()`, setIdentity(null), status anonymous, error sesi habis, retryAfter null. Jika opId sudah berubah karena login/logout baru, jangan menghapus sesi baru. Rethrow error agar view berhenti loading. Masukkan get ke memo value + deps; jangan memicu runRestore untuk tiap data request atau membuat logout network tambahan.
- [x] **R29: tes race dan green.** Session tests: logout ketika GET pending lalu respons 200 tidak boleh mengembalikan data lama; respons 401 terlambat dari generation lama tidak menghapus login baru; 404/429/503 tidak menghapus sesi; Retry-After parsed; external abort; timeout; JSON invalid. Jalankan `npm run test:auth`, `npm run lint`, `npm run build`. Review callback provider terhadap opRef; tes DOM belum tersedia, diverifikasi manual Task 8. Checkpoint opsional `feat: add session-bound article requests`.

## Task 6 — Tipe, validasi response dan helper API frontend

**Files:** create `frontend/src/articles/api.ts`, `frontend/test/articles.test.ts`; modify `frontend/package.json`.

**Interfaces:** types kontrak bersama; exports `parseArticleList(value: unknown): ArticleListResponse`, `parseArticleDetail(value: unknown): ArticleDetailResponse`, `articleListPath(filters: {q:string;batch:string;status:ArticleStatus|"ALL";page:number;pageSize:number}): string`, `articleDetailPath(id:string): string`. Parser invalid melempar SessionError INVALID_RESPONSE 502.

- [x] **R30: tulis red tes helper** Node test runner, import relatif `../src/articles/api.ts` tanpa alias. Copy types persis kontrak bersama ke production, bukan test. Tes URL:

```ts
assert.equal(articleDetailPath("A492:0010452528:23-11-2026"),
  "/articles/A492%3A0010452528%3A23-11-2026")
const path = articleListPath({ q: "A & B", batch: "", status: "ALL", page: 1, pageSize: 20 })
const url = new URL(path, "https://example.invalid")
assert.equal(url.searchParams.get("q"), "A & B")
assert.equal(url.searchParams.has("store"), false)
```

  Tambahkan fixture response exact kontrak: satu summary dan dua lines dengan invoice sama, ids berbeda. parse mempertahankan dua lines/nol awal/decimal string. Payload malformed status/array/numeric SKU/negative counts/tanggal fetchedAt invalid/decimal berseparator ditolak, bukan crash render.
- [x] **R31: run red.** `node --test test/articles.test.ts` dari frontend.
- [x] **R32: implement helper tanpa dependency.** URLSearchParams untuk list; `encodeURIComponent` tepat sekali untuk id. Parser pakai small predicates `isRecord`, `isText`, `isCount`, `isDecimal` dan whitelist return object sesuai type. Count nonnegative safe integer, occurrenceCount >0 untuk summary, invoiceCount<=occurrenceCount; page/pageSize positive; total nonnegative; enum exact; arrays typed per item; fetchedAt valid ISO; timezone nonblank. Detail `lines.length===article.occurrenceCount`, ID line unik. Jangan `as ArticleListResponse` langsung dari fetch. Unknown extra field dibuang dengan explicit mapping; tidak merender HTML mentah.

  Kode inti URL:

```ts
export function articleDetailPath(id: string): string {
  return `/articles/${encodeURIComponent(id)}`
}
export function articleListPath(filters: {
  q: string; batch: string; status: ArticleStatus | "ALL"; page: number; pageSize: number
}): string {
  return `/articles?${new URLSearchParams({
    q: filters.q, batch: filters.batch, status: filters.status,
    page: String(filters.page), pageSize: String(filters.pageSize),
  })}`
}
```

  Tes helper TypeScript Node tidak boleh import alias `@/` atau React; gunakan import type erased dan relatif `.ts` sesuai konfigurasi compiler existing. Tambahkan script `"test:articles": "node --test test/articles.test.ts"`; jangan hapus test:auth.
- [x] **R33: green.** `npm run test:articles`, `npm run test:auth`, `npm run lint`, `npm run build`. Checkpoint opsional `feat: define article client contract`.

## Task 7 — Shell dashboard dari sidebar-07

**Files:** generated block/UI files, `frontend/src/components/app-sidebar.tsx`, `frontend/src/components/article-shell.tsx`, `frontend/src/App.tsx`; incidental `frontend/package.json`/lockfile hanya kebutuhan registry.

**Interfaces:** `ArticleShell({ children }: { children: ReactNode })`; reads useAuth identity/logout. Shell tidak menerima store selector. Article content Task 8 dimasukkan sebagai children setelah siap.

- [x] **R34: dokumentasi dan dry-run sebelum install.** Invoke skill `shadcn`, `shadcn-ui` dan MCP shadcn. Baca `docs/llms.txt`. Jalankan dari frontend:

```bash
npx shadcn@latest info --json
npx shadcn@latest docs sidebar table native-select badge empty
npx shadcn@latest add sidebar-07 --dry-run
```

  Fetch URL docs hasil CLI; pastikan Base UI `render`, bukan Radix `asChild`. Periksa daftar path konflik. Jangan overwrite Button/Card/Input existing. Jika registry berubah sejak plan: catat, cek output baru, jangan menebak API.
- [x] **R35: install block permintaan pemilik.** Dari frontend:

```bash
npx shadcn@latest add sidebar-07
```

  Tolak overwrite file existing bila diminta CLI; review diff. Tambah hanya komponen tambahan yang belum terpasang: `npx shadcn@latest add @shadcn/table @shadcn/native-select @shadcn/badge @shadcn/empty`. Ini registry resmi yang sudah dipilih plan; tidak pakai block pihak ketiga. Jangan `--overwrite`, jangan re-init project/preset.
- [x] **R36: audit output Vite.** Block registry menarget `app/dashboard/page.tsx` dan membawa app-sidebar/nav-main/nav-projects/nav-user/team-switcher. Vite tidak otomatis memakai page itu. Pindahkan komposisi page ke `src/components/article-shell.tsx`, perbaiki alias ke `@/components/...`; ganti `IconPlaceholder` dengan lucide actual bila masih tersisa. Jangan buat Next.js dependency/router. Hapus **hanya file contoh baru hasil install task ini** yang tidak digunakan setelah adaptasi; cek status sebelum hapus agar tidak menyentuh file pemilik.
- [x] **R37: adapt sidebar minimum.** Pertahankan `Sidebar collapsible="icon"`, `SidebarRail`, `SidebarProvider`, `SidebarInset`, `SidebarTrigger`, header breadcrumb dari block. Ganti sample teams menjadi header statis `user.storeName` + `user.storeCode`; hapus kemampuan switch store. Navigasi hanya “Bucket Artikel”. Footer tampilkan `user.name`, `user.nik`, logout existing. Hapus mock avatar/network URL, Upgrade/Billing/Settings/Projects/Acme, placeholder cards, href `#` tanpa fungsi. Tombol nav kembali ke daftar lewat callback Task 8, bukan reload login.

  Komposisi shell inti:

```tsx
export function ArticleShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 px-4">
          <SidebarTrigger className="rounded-full" />
          <Separator orientation="vertical" className="data-vertical:h-4" />
          <span>Bucket Artikel</span>
        </header>
        <main className="flex min-w-0 flex-1 flex-col gap-4 p-4 sm:p-6">
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}
```

  Sertakan import `ReactNode`, `AppSidebar` dan komponen UI sesuai lokasi CLI. Logout memakai Button rounded-full atau item menu yang accessible; jika item menu tetap button, beri rounded-full sesuai permintaan. Sidebar nav callback boleh `onShowList: () => void` bila content menampilkan detail; deklarasikan prop sama pada ArticleShell/AppSidebar dan pass dari Task 8, jangan link ke route yang tidak ada.
- [x] **R38: integrasi App.** Authenticated branch tidak lagi dalam centered `max-w-md` main; gunakan ArticleShell. Branch restoring/unavailable/login tetap centered wrapper seperti existing. Pastikan tepat satu landmark main per branch; jangan membungkus shell sidebar dengan main centered. Tidak buat halaman statistik/dashboard baru. Sampai Task 8 terpasang, jangan tandai FR-07 lulus hanya karena shell tampil.
- [x] **R39: verifikasi shell.** `npm run lint`, `npm run build`. Manual width 360/768/1280: sidebar mobile buka/tutup, Escape tutup, fokus kembali trigger, collapse icon desktop, logout keyboard, nama toko panjang tidak memotong kontrol. Tidak ada dummy menu. Catat hasil nyata, bukan asumsi dari build. Checkpoint opsional `feat: add sidebar-07 article shell`.

## Task 8 — Daftar, detail dan lifecycle request

**Files:** create `frontend/src/articles/article-list.tsx`, `article-detail.tsx`, `articles-page.tsx`; modify `frontend/src/App.tsx`, shell/sidebar callback bila diperlukan.

**Interfaces:**

```ts
type Filters = {
  q: string; batch: string; status: ArticleStatus | "ALL"; page: number; pageSize: number
}
// Export Filters dari api.ts agar tidak duplikat struktur pada file lain.
// ArticleList props:
// { data: ArticleListResponse; filters: Filters;
//   onFilters: (next: Filters) => void; onSelect: (id:string) => void }
// ArticleDetail props:
// { data: ArticleDetailResponse; onBack: () => void }
// ArticlesPage(): JSX; owns all fetch lifecycle, filters, selectedId, refresh
```

- [x] **R40: buat manual failing acceptance sebelum UI.** Login fixture A: belum ada search/list/detail nyata, sehingga FR-07/08 manual belum lulus. Tes helper Task 6 tetap baseline automated; jangan menambah DOM framework hanya untuk task ini.
- [x] **R41: buat ArticleList presentational.** `FieldGroup`/`Field`/`FieldLabel`, Input search draft dalam form, tombol Cari type submit. Batch dan status gunakan shadcn NativeSelect, label htmlFor exact. Status options Semua/Belum Feedback/Selesai/Perlu Review; batch options dari response store-scoped. Ubah q saat submit, batch/status onChange langsung dengan page reset 1. Jangan request setiap keypress; tidak perlu debounce/timer.

  Table shadcn menampilkan SKU, Nama Artikel, Batch, Total Qty Incomplete, Jumlah Invoice, Jumlah Kejadian, Total Unrealized Sales, Status Badge, tombol Lihat Detail. Baris key `article.id`, bukan SKU atau index. Table wrapper overflow horizontal untuk mobile; nama boleh wrap, kode jangan hilang nol. Tombol halaman Sebelumnya/Berikutnya rounded-full disabled sesuai page/total. Tampilkan `page` dan `Math.max(1,Math.ceil(total/pageSize))`. Empty component untuk items kosong, bedakan “Belum ada artikel” dan “Tidak ada hasil filter”. Jangan menyembunyikan filter saat hasil kosong.

  Handler filter konkret:

```tsx
<form onSubmit={(event) => {
  event.preventDefault()
  onFilters({ ...filters, q: draft.trim(), page: 1 })
}}>
  <FieldGroup>
    <Field>
      <FieldLabel htmlFor="article-search">Cari SKU atau nama artikel</FieldLabel>
      <Input id="article-search" value={draft} maxLength={100}
        onChange={(event) => setDraft(event.target.value)} />
    </Field>
  </FieldGroup>
  <Button type="submit" className="rounded-full">Cari</Button>
</form>
```

  `draft` lokal initial `filters.q`; sync saat reset eksplisit, jangan effect yang menghapus ketikan ketika refresh. Status label mapping constant `Record<ArticleStatus,string>` di api.ts supaya list/detail konsisten.
- [x] **R42: buat ArticleDetail presentational.** Heading SKU/nama, store, batch, Badge status, invoiceCount, occurrenceCount, exact decimal totals. Table semua lines dengan invoice, invoiceDate, incompleteDate, channel, reason, qtyIncomplete, unrealizedSales. Line key `line.id`; jangan unique invoice. Tanggal ditampilkan raw tervalidasi + `businessTimezone` pada heading/kolom yang jelas berlaku seluruh timestamp sumber. `fetchedAt` adalah timestamp backend; format via Intl.DateTimeFormat dengan timeZone response atau tampil ISO eksplisit, bukan parsing tanggal sumber. Reason kosong = `—`. REVIEW menampilkan Alert “Data perlu review melalui AppSheet. Status belum terkonfirmasi.” Tidak ada tombol Submit/Edit atau fake feedback existing.
- [x] **R43: buat ArticlesPage state minimum.** State `filters`, `selectedId: string|null`, `list: ArticleListResponse|null`, `detail: ArticleDetailResponse|null`, `loading:boolean`, `error:SessionError|null`, `refreshVersion:number`. `get` dari useAuth. Satu effect bergantung `get/filters/selectedId/refreshVersion`; controller per effect; cancel saat cleanup; jangan setState setelah cleanup. Hapus list/detail saat request dimulai untuk tidak menampilkan data lama sebagai data terbaru.

  Pola request konkret:

```tsx
useEffect(() => {
  const controller = new AbortController()
  let active = true
  setLoading(true)
  setError(null)
  setList(null)
  setDetail(null)
  const path = selectedId === null
    ? articleListPath(filters) : articleDetailPath(selectedId)
  void get(path, controller.signal).then((payload) => {
    if (!active) return
    if (selectedId === null) setList(parseArticleList(payload))
    else setDetail(parseArticleDetail(payload))
  }).catch((error: unknown) => {
    if (!active || (error instanceof Error && error.name === "AbortError")) return
    setError(error instanceof SessionError ? error :
      new SessionError("REQUEST_FAILED", 0, "Artikel gagal dimuat."))
  }).finally(() => {
    if (active) setLoading(false)
  })
  return () => { active = false; controller.abort() }
}, [get, filters, selectedId, refreshVersion])
```

  Detail click `setSelectedId(id)`; Back `setSelectedId(null)` sehingga list difetch dengan filter tersimpan. Klik sidebar “Bucket Artikel” juga kembali list; sambungkan callback lewat pemilik state, jangan hidden DOM event/global variable. Gunakan `ArticlesPage` sebagai pemilik ArticleShell jika perlu agar callback lokal: authenticated App render `<ArticlesPage key={user.id + ':' + user.storeCode} />`; ArticlesPage render `<ArticleShell onShowList={()=>setSelectedId(null)}>...</ArticleShell>`. Jangan juga wrap ArticleShell di App (hindari dua SidebarProvider). Prop shell/sidebar ditambahkan explicit pada Task 7.
- [x] **R44: loading/error/refresh.** Spinner+role status selama load; Alert error+retry untuk network/503. 404 detail menampilkan “Artikel tidak ditemukan” + Kembali, bukan bocorkan toko lain. 429 tampil Retry-After detik, disable coba lagi sampai deadline; countdown tidak boleh memulai retry otomatis. Tombol Refresh menaikkan refreshVersion, disable selama load/cooldown, fetchedAt berubah hanya saat respons baru sukses. 401/403 ditangani provider sehingga halaman private unmount; jangan mempertahankan data di module/localStorage. Tidak auto poll, tidak service worker/private cache.
- [x] **R45: fokus/a11y.** Heading detail `tabIndex={-1}` difokuskan setelah detail sukses lewat ref/effect. Kembali list mengembalikan fokus ke tombol artikel yang dipilih bila masih ada, selain itu heading list. Semua button type explicit, rounded-full; icon `data-icon` tanpa size override di Button. Sel XSS tampil React text, tanpa dangerouslySetInnerHTML. Labels search/filter nyata, TableCaption aksesibel, tidak mengandalkan warna Badge saja.
- [x] **R46: automated green.** Dari frontend `npm run test:auth`, `npm run test:articles`, `npm run lint`, `npm run typecheck`, `npm run build`. Manual UAT Task 9 tetap wajib karena helper tests tidak membuktikan interaksi React. Checkpoint opsional `feat: browse store articles and source lines`.

## Task 9 — Acceptance, staging read-only dan handoff

**Files:** tests task sebelumnya bila menemukan regresi; `docs/MEMORY.md`. Jangan menambahkan deployment header/domain tebakan.

**Interfaces:** konsumsi endpoint + UI yang sudah dibuat. Output laporan lulus/gagal per gate dan daftar blocker, bukan klaim MVP selesai.

- [ ] **R47: regression lokal.** Jalankan commands berikut satu per satu dari folder yang disebut:

```bash
# backend/
npm test
node --check src/server.js
# frontend/
npm run test:auth
npm run test:articles
npm run lint
npm run typecheck
npm run build
# root/
git diff --check
git status --short
```

  `npm run test:redis` hanya bila Redis test environment memang tersedia dan operator mengizinkan koneksi; pakai script existing, jangan fallback REDIS_URL production. Unit fake loader tidak membuktikan integrasi Sheets nyata.
- [ ] **R48: UAT browser lokal dengan fixture/staging tersanitasi.** Catat setiap baris pass/fail + bukti observasi:

| ID | Langkah | Expected |
|---|---|---|
| U1 | Login A; cari SKU nol awal dan nama dengan case berbeda | Hanya kelompok A, identifier utuh |
| U2 | Pilih batch lalu status; cari tanpa hasil; reset filter | Exact batch/status, pagination reset; empty tidak menghilangkan filter |
| U3 | Dua batch SKU sama, pageSize test 1 | Dua kelompok, halaman stabil, total kelompok benar |
| U4 | Buka dua baris invoice sama dengan waktu berbeda | Dua lines, waktu lengkap, invoiceCount 1/occurrenceCount 2, totals exact |
| U5 | DevTools ubah URL detail ke B / query store=B | 404 / 400, tidak ada data B pada respons |
| U6 | Input ada + update Data parsial / baris tambahan AppSheet | REVIEW, bukan Selesai atau form submit kedua |
| U7 | Network lambat: pilih detail lalu kembali/refresh/logout | Respons lama tidak menimpa view; setelah logout data hilang |
| U8 | GET 401/403, 429 Retry-After, Sheets 503 | Login kembali / cooldown / error+retry; bukan data palsu atau spinner abadi |
| U9 | Block sessionStorage lalu login dan buka artikel | Authorized GET memakai fallback memory; tidak meminta token getter |
| U10 | Navigasi keyboard dan width 360/768/1280 | sidebar usable, fokus berpindah, table scroll, kontrol tidak terpotong |
| U11 | SKU Name/Reason berisi `<img src=x onerror=alert(1)>` | Teks literal, tidak dieksekusi |
| U12 | React StrictMode development, reload dan expiry | Cleanup abort benar, tidak flash data akun lama, sesi tidak diperpanjang |

- [ ] **R49: smoke Sheets staging read-only, perlu operator.** Konfirmasi spreadsheet terpisah/tersanitasi, format angka/tanggal, header 20 kolom dan volume nyata. Gunakan kredensial backend existing tanpa mencetaknya. Refresh setelah perubahan AppSheet tersanitasi: baris tambahan muncul, fetchedAt baru, kelompok status konsisten/REVIEW sesuai tabel. Verifikasi tidak ada write call/lingkup write. Ukur jumlah row, durasi read, durasi response list/detail dan quota; bandingkan target R1. Jika format/volume tidak cocok, tandai blocked dan revisi kontrak bersama pemilik; jangan diam-diam strip data/truncate detail.
- [ ] **R50: staging direct + iframe bila domain disetujui.** Lanjut gate auth R15 existing: CORS API, CSP ancestor, sidebar mobile iframe, token fallback, logout/expiry, Cache-Control no-store. Jangan membuat `frontend/public/_headers` dengan wildcard/ancestor tebakan untuk meloloskan embed. Bila domain/ancestor belum tersedia, gate tetap blocked external, bukan gagal kode atau lulus fiktif.
- [ ] **R51: review diff dan memory.** Pastikan hanya path relevan, tidak ada `.env`, credential, mock data block, `app/dashboard/page.tsx` yang tidak terpakai, import Next.js atau placeholder icon tersisa. Tulis hasil command aktual, status per task, blocker staging/role/format, next action exact pada memory. Tidak mengubah status FR-09/10/11 menjadi selesai. Commit opsional `test: verify store article read acceptance`.

## Definition of done FR-07/08

- [ ] R1 disahkan; role bisnis tidak ditebak; auth existing tidak diperluas.
- [ ] Daftar hanya store principal, pencarian SKU/nama, filter batch/status dan pagination benar.
- [ ] Satu kelompok per exact Key Unique, beda batch terpisah, status DONE membutuhkan Data+Input konsisten.
- [ ] Detail seluruh baris sumber, termasuk invoice sama/timestamp berbeda, tidak dedup atau truncate.
- [ ] Identifiers string; tanggal lengkap + timezone; total decimal exact, tanpa simbol mata uang tebakan.
- [ ] Shell berasal `sidebar-07` yang diminta; tidak ada switch store/dummy menu; rounded buttons, mobile/keyboard teruji.
- [ ] 401/403/404/429/503, loading/empty, refresh/fetchedAt dan race logout berjalan benar.
- [ ] Backend/frontend checks lulus; UAT browser + staging read-only tercatat. Embed external gate tetap disebut bila belum tersedia.

## Coverage dan sumber dokumentasi

| Requirement / risiko | Task |
|---|---|
| FR-07 scope/search/filter/paging | 3, 4, 6, 8, 9 |
| FR-08 seluruh kejadian/detail | 2, 3, 8, 9 |
| AC-02 isolasi toko; AC-15 master berubah | 3, 4, 5, 9 |
| AC-04/05 kejadian berulang dan kelompok | 2, 3, 8 |
| AC-13 sumber tambahan; AC-14 totals; AC-17 tanggal/nol awal | 2, 3, 8, 9 |
| AC-16 upstream; AC-18 a11y; AC-21/22/24 keamanan/no-store | 4, 5, 8, 9 |
| FR-16 refresh/time; batas dukungan FR-18 embed | 8, 9; deployment tetap gate existing |

Sumber dicek saat penulisan plan: `docs/llms.txt`; MCP shadcn `@shadcn/sidebar-07`; CLI `npx shadcn@latest view @shadcn/sidebar-07` pada proyek base-luma; Context7 googleapis `batchGet` dan request timeout; Context7 Express 5. Registry/dokumentasi dapat berubah, karena itu Task 7 tetap melakukan docs/dry-run lagi. Tidak ada runtime test aplikasi dijalankan saat menulis plan ini.

## Handoff

Mulai dari Task 1/R0, lalu R1 approval. Jangan meminta agent langsung membangun semua task sekaligus. Pilihan eksekusi berikutnya: inline task-by-task dengan checkpoint, atau subagent per task hanya jika pemilik memilihnya. Plan ini tidak mengeksekusi instalasi `sidebar-07` atau mengubah kode aplikasi.
