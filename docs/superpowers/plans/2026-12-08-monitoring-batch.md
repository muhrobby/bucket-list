# Monitoring Batch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Role `1` dan `2` dapat membaca progres batch per toko, artikel, invoice, dan hasil feedback dari toko lintas sesi.

**Architecture:** Tiga GET khusus monitoring memakai autentikasi dan limiter existing, membangun hasil dari satu snapshot per request, dan mengirim payload yang diproyeksikan. Shell existing menampilkan panel monitoring baca-saja dengan pemilih batch, tabel toko, daftar artikel berpaginasi, dan detail.

**Tech Stack:** Node.js >=22.12, Express 5, Redis/cache existing, React 19, TypeScript, Vite, Base UI shadcn/ui, Node test runner, npm.

**Spec:** [2026-12-08-monitoring-batch-design.md](../specs/2026-12-08-monitoring-batch-design.md).

## Global Constraints

- Role sesi harus string `1` atau `2`. Syarat login `store` valid tetap berlaku. Pemeriksaan role terjadi di server pada setiap GET, setelah autentikasi dan sebelum pembacaan bucket.
- Akses lintas toko hanya baca. Pertahankan `assertStoreScope`, flow Bucket Artikel, submit, dan kepemilikan ekspor/impor. Tidak ada edit, bulk action, atau ekspor monitoring.
- Pakai satu snapshot per request dari loader/cache existing dan invalidasi existing setelah write sukses. Refresh memakai jalur baca existing.
- Tidak ada tab, header, dependency, atau konfigurasi baru. Payload berisi konteks artikel, invoice, dan field hasil feedback existing.
- `400` input invalid, `401` sesi invalid, `403` role ditolak, `404` detail tidak cocok/absen, `429` dengan `Retry-After`, `503` sumber gagal/tidak dapat dipakai. Respons bisnis `no-store`.
- Waktu data memakai `fetchedAt`. Progres = `DONE / total × 100%`, maksimum satu angka desimal, batas `99,9%` saat pembulatan artikel belum selesai akan menjadi `100%`.
- Frontend wajib gunakan skill `shadcn`, MCP shadcn untuk mengecek komponen, [docs/llms.txt](../../llms.txt), dan tombol `rounded-full`. Gunakan komponen lokal yang sudah ada. UAT keyboard dan 360, 768, 1280 px.
- Kerjakan berurutan di checkout ini tanpa git worktree. Catat status pada bagian Monitoring Batch di [docs/MEMORY.md](../../MEMORY.md), dengan kapitalisasi yang dipakai repo. Pertahankan perubahan lokal yang sudah ada. Satu checkpoint per task, commit hanya jika diminta dan stage file task saja.
- Verifikasi dengan fixture lokal, tanpa write Google Sheets. Jalankan aplikasi fixture di port lokal dengan script sementara di luar repo.

---

## Kontrak yang dipakai semua task

Semua path berikut relatif terhadap `/api/v1`. Query dikirim dengan `URLSearchParams`; ID detail dengan `encodeURIComponent`.

| GET | Query | Hasil 200 |
| --- | --- | --- |
| `/monitoring/summary` | `batch?` | `{batches, activeBatch, stores, fetchedAt, businessTimezone}` |
| `/monitoring/articles` | `batch, storeCode, page?, pageSize?` | `{items, page, pageSize, total, fetchedAt, businessTimezone}` |
| `/monitoring/articles/:id` | `batch, storeCode` | `{article, lines, feedback, fetchedAt, businessTimezone}` |

- `batches: string[]` diurutkan tanggal terbaru, `activeBatch: string | null`. Query batch eksplisit yang valid dipertahankan sebagai activeBatch meski sudah hilang dari snapshot. Tanpa query, pilih opsi pertama atau null. `stores: StoreProgress[]` diurutkan kode toko secara leksikal. `StoreProgress = {storeCode: string, storeName: string, total: number, done: number, pending: number, review: number}`. Angka bulat, jumlah tiga status = total, total selalu positif.
- Batch harus sama persis dengan format dan validasi kalender parser sumber `Batch : DD-MM-YYYY`. `storeCode` string nonblank, maksimum 256 karakter, cocok persis. Jangan trim nilainya saat pencocokan. ID memakai `validateArticleId`. Tolak key tidak dikenal, parameter berulang, dan string kosong yang dikirim eksplisit. Pagination sama dengan existing (page default 1, maksimal 100000, pageSize default 20, maksimal 100; hanya integer positif).
- `items: ArticleSummary[]`, `article: ArticleSummary`, `lines: ArticleLine[]`, dan `feedback: FeedbackView | null` memakai field yang telah didefinisikan di API frontend existing. Tidak ada `sourceVersion`, `rowIndex0`, `sourceKey`, raw record, atau nilai uang. List tanpa hasil atau page di luar rentang mengembalikan list kosong dengan total yang benar. Detail memeriksa ID, batch, dan toko bersama; feedback orphan tidak cukup untuk menemukan detail.
- Nama toko ringkasan memakai nama nonblank pertama dari kelompok toko di batch aktif dalam urutan artikel existing. Bila semua kosong, kirim string kosong dan tampilkan kode saja. Nama antar kelompok boleh berbeda; validasi konsistensi dalam kelompok existing tetap berlaku.

## Peta file dan urutan

| Task | File | Hasil yang bisa diverifikasi |
| --- | --- | --- |
| 1 | `backend/src/{articles,bucket-source,feedback,monitoring}.js`, `backend/test/{monitoring.test,monitoring-fixture}.js`, `backend/package.json` | Service, grouping/status dan proyeksi bersama |
| 2 | `backend/src/{app,server}.js`, `backend/test/monitoring-http.test.js`, `backend/package.json` | Endpoint produksi + pengujian autentikasi dan isolasi |
| 3 | `frontend/src/{auth/session,articles/api,feedback/api,monitoring/api}.ts`, `frontend/test/{monitoring,session}.test.ts`, `frontend/package.json` | GET terautentikasi, parser, format progres |
| 4 | `frontend/src/monitoring/monitoring-panel.tsx`, `frontend/src/articles/{articles-page,article-detail}.tsx`, `frontend/src/components/{article-shell,app-sidebar}.tsx` | Alur UI baca-saja lengkap |
| 5 | `docs/MEMORY.md` | Hasil regresi dan UAT |

## Task 1 — Service baca dari satu snapshot

**Interfaces:** `createMonitoringService({loadBucketSource}) => {summary({batch?}), list({batch,storeCode,page,pageSize}), detail({batch,storeCode,id})}`. Ketiganya async, menerima query tervalidasi. `parseMonitoringQuery(kind, query)` memakai kind `'summary' | 'list' | 'detail'`; ID ditambahkan handler HTTP setelah parsing.

- [ ] Buat `backend/test/monitoring-fixture.js` dengan builder berikut agar HTTP dan UAT memakai data yang sama.

```js
import { parseBucketSource } from '../src/bucket-source.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow } from './bucket-fixtures.js'

export const batch = 'Batch : 02-12-2026'
export const older = 'Batch : 30-11-2026'
export const missing = 'Batch : 01-12-2026'
export const fetchedAt = '2026-12-08T02:30:00.000Z'
export const sku = '0010452528'
export const doneId = 'A492:0010452528:02-12-2026'

export function monitoringFixture() {
  function row(id, store, code, label, options = {}) {
    return dataRow({
      ID: id, 'Key D': 'event-' + id, 'Store Code': store,
      'Store Name': store === 'B001' ? '' : 'Toko ' + store,
      SKU: code, Batch: label, 'Key Unique': store + ':' + code + ':' + label.slice(8),
      ...options,
    })
  }
  return {
    ...parseBucketSource({
      dataRows: [
        DATA_HEADERS,
        row('d1', 'A492', sku, batch, { Status: 'Done', 'Status Download': 'NO' }),
        row('d2', 'A492', sku, batch, { Status: 'Done', 'Status Download': 'NO', 'Invoice No': '00002' }),
        row('d3', 'A492', '2', batch),
        row('d4', 'A492', '3', batch, { Status: 'Done' }),
        row('d5', 'B001', sku, batch),
        row('d6', 'C003', sku, older),
        row('d7', 'A492', sku, older),
      ],
      inputRows: [
        INPUT_HEADERS,
        inputRow({ id: doneId, Batch: batch, 'Detail Reason': 'Hasil fixture' }),
        inputRow({ id: 'A492:9:02-12-2026', SKU: '9', Batch: batch }),
      ],
    }),
    fetchedAt,
    businessTimezone: 'Asia/Jakarta',
  }
}
```

- [ ] Tulis tes service `backend/test/monitoring.test.js` dengan Node test runner. Import fixture di atas, `fault`, dan service. Gunakan assertion berikut di dalam `test` async.

```js
const snapshot = monitoringFixture()
let reads = 0
const service = createMonitoringService({ loadBucketSource: async () => { reads++; return snapshot } })
const summary = await service.summary({})
assert.deepEqual(summary.batches, [batch, older])
assert.equal(summary.activeBatch, batch)
assert.equal(summary.fetchedAt, fetchedAt)
assert.deepEqual(summary.stores, [
  { storeCode: 'A492', storeName: 'Toko A492', total: 3, done: 1, pending: 1, review: 1 },
  { storeCode: 'B001', storeName: '', total: 1, done: 0, pending: 1, review: 0 },
])
const query = { batch, storeCode: 'A492', page: 1, pageSize: 1 }
const list = await service.list(query)
assert.equal(list.total, 3)
assert.equal(list.items[0].status, 'DONE')
assert.equal((await service.list({ ...query, page: 2 })).items[0].status, 'PENDING')
assert.equal((await service.list({ ...query, page: 3 })).items[0].status, 'REVIEW')
assert.deepEqual((await service.list({ ...query, page: 4 })).items, [])
const detail = await service.detail({ ...query, id: doneId })
assert.deepEqual(Object.keys(detail).sort(), ['article', 'businessTimezone', 'feedback', 'fetchedAt', 'lines'])
assert.deepEqual(detail.lines.map(line => line.invoiceNo), ['00001', '00002'])
assert.deepEqual(Object.keys(detail.lines[0]).sort(), ['channel', 'id', 'incompleteDate', 'invoiceDate', 'invoiceNo', 'qtyIncomplete', 'reason'])
assert.deepEqual(Object.keys(detail.feedback).sort(), ['articleDocument', 'createdAt', 'detailReason', 'id', 'pic', 'previousDestination', 'previousDocument', 'qtyTp', 'reasonNotTp', 'receipt', 'tpSloc', 'workStatus'])
assert.equal(detail.feedback.detailReason, 'Hasil fixture')
assert.equal(reads, 6)
for (const input of [
  { ...query, storeCode: 'B001', id: doneId },
  { ...query, batch: older, id: doneId },
  { ...query, id: 'A492:9:02-12-2026' },
]) {
  await assert.rejects(service.detail(input), { code: 'NOT_FOUND' })
}
assert.deepEqual((await service.summary({ batch: missing })).stores, [])
assert.equal((await service.summary({ batch: missing })).activeBatch, missing)
const empty = createMonitoringService({ loadBucketSource: async () => ({ ...snapshot, rows: [], feedbacks: [] }) })
assert.equal((await empty.summary({})).activeBatch, null)
const failed = createMonitoringService({ loadBucketSource: async () => { throw fault('SERVICE_UNAVAILABLE') } })
await assert.rejects(failed.summary({}), { code: 'SERVICE_UNAVAILABLE' })
```

- [ ] Jalankan `cd backend && NODE_ENV=test node --test test/monitoring.test.js`. Merah yang diharapkan: modul service belum ada.
- [ ] Di `articles.js`, pindah tubuh grouping ke `function buildGroups(feedbacks, rowsToGroup)`. Ganti dua pembacaan input awal dengan parameter tersebut. Pertahankan `buildStoreGroups(snapshot, storeCode)` sebagai wrapper `return buildGroups(snapshot.feedbacks, snapshot.rows.filter(row => row.storeCode === storeCode))`. Tambahkan `export function buildMonitoringGroups(snapshot) { return buildGroups(snapshot.feedbacks, snapshot.rows) }`. ID sumber sudah dijamin parser = toko–SKU–batch. Pertahankan grouping, urutan SKU, sort tanggal, validasi nama/status, dan perbandingan identitas feedback.
- [ ] Di file yang sama, ekstrak fungsi `export function toArticleLines(rows)` dari mapper detail, lalu panggil dari detail existing. Di `feedback.js` ekspor `toFeedbackView(record)` tanpa mengubah mapping. Di `bucket-source.js` ekspor `validBatch`; panggil hanya setelah cek tipe.
- [ ] Buat `backend/src/monitoring.js` dengan implementasi berikut.

```js
import { buildMonitoringGroups, parseArticleQuery, toArticleLines, validateArticleId } from './articles.js'
import { validBatch } from './bucket-source.js'
import { fault } from './errors.js'
import { toFeedbackView } from './feedback.js'

export function parseMonitoringQuery(kind, query) {
  const keys = kind === 'summary' ? ['batch']
    : kind === 'list' ? ['batch', 'storeCode', 'page', 'pageSize'] : ['batch', 'storeCode']
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw fault('INVALID_REQUEST')
  for (const [key, value] of Object.entries(query)) {
    if (!keys.includes(key) || typeof value !== 'string') throw fault('INVALID_REQUEST')
  }
  const { batch, storeCode } = query
  if (!(kind === 'summary' && batch === undefined) && !validBatch(batch)) throw fault('INVALID_REQUEST')
  if (kind === 'summary') return { batch }
  if (typeof storeCode !== 'string' || !storeCode.trim() || storeCode.length > 256) throw fault('INVALID_REQUEST')
  if (kind === 'detail') return { batch, storeCode }
  const { page, pageSize } = parseArticleQuery({ page: query.page ?? '1', pageSize: query.pageSize ?? '20' })
  return { batch, storeCode, page, pageSize }
}

const statusKey = { DONE: 'done', PENDING: 'pending', REVIEW: 'review' }

export function createMonitoringService({ loadBucketSource }) {
  async function read() {
    const snapshot = await loadBucketSource()
    return {
      ...buildMonitoringGroups(snapshot),
      meta: { fetchedAt: snapshot.fetchedAt, businessTimezone: snapshot.businessTimezone },
    }
  }

  return {
    async summary({ batch }) {
      const { groups, batches, meta } = await read()
      const activeBatch = batch ?? batches[0] ?? null
      const byStore = new Map()
      for (const { summary } of groups) {
        if (summary.batch !== activeBatch) continue
        const { storeCode, storeName, status } = summary
        const store = byStore.get(storeCode) ?? { storeCode, storeName: '', total: 0, done: 0, pending: 0, review: 0 }
        if (!store.storeName && storeName.trim()) store.storeName = storeName
        store.total++
        store[statusKey[status]]++
        byStore.set(storeCode, store)
      }
      const stores = Array.from(byStore.values()).sort((a, b) => a.storeCode < b.storeCode ? -1 : a.storeCode > b.storeCode ? 1 : 0)
      return { batches, activeBatch, stores, ...meta }
    },
    async list({ batch, storeCode, page, pageSize }) {
      const { groups, meta } = await read()
      const items = groups.map(group => group.summary).filter(item => item.batch === batch && item.storeCode === storeCode)
      const start = (page - 1) * pageSize
      return { items: items.slice(start, start + pageSize), page, pageSize, total: items.length, ...meta }
    },
    async detail({ batch, storeCode, id }) {
      validateArticleId(id)
      const { groupsById, meta } = await read()
      const entry = groupsById.get(id)
      if (!entry || entry.summary.batch !== batch || entry.summary.storeCode !== storeCode) throw fault('NOT_FOUND')
      return { article: entry.summary, lines: toArticleLines(entry.rows), feedback: toFeedbackView(entry.feedback), ...meta }
    },
  }
}
```

- [ ] Tambah `test/monitoring.test.js` ke script `backend/package.json` dan jalankan `cd backend && NODE_ENV=test node --test test/monitoring.test.js test/articles.test.js test/bucket-source.test.js test/feedback.test.js`. Harus hijau dengan jumlah baca 6 pada assertion di atas.

## Task 2 — HTTP dan wiring produksi

**Interfaces:** `createApp({config, auth, limiter, articles, feedback, feedbackImport, monitoring})`. Dependency monitoring opsional agar fixture lama tetap bekerja. Produksi selalu memberikan service Task 1.

- [ ] Buat `backend/test/monitoring-http.test.js`. Pakai pola `startServer(t, app)`, `readConfig(makeEnv())`, dan fake auth dari `articles-http.test.js`. Setup berikut menjadi bagian tes. Pakai `encodeURIComponent(doneId)` dan `new URLSearchParams({batch,storeCode:'A492'})` untuk membangun URL.

```js
let reads = 0
let unavailable = false
let limited = false
const roles = new Map([['a'.repeat(43), '1'], ['b'.repeat(43), '2'], ['c'.repeat(43), '3']])
const monitoring = createMonitoringService({ loadBucketSource: async () => {
  reads++
  if (unavailable) throw fault('SERVICE_UNAVAILABLE')
  return monitoringFixture()
} })
const app = createApp({
  config: readConfig(makeEnv()),
  auth: { async authenticate(token) {
    if (!roles.has(token)) throw fault('SESSION_INVALID')
    return { user: { id: token[0], roleId: roles.get(token), storeCode: 'B001', storeName: 'Toko B', nik: '123', name: 'Fixture' } }
  } },
  limiter: { async consume({ bucket }) {
    return { allowed: !(limited && bucket === 'read-account'), retryAfter: 7 }
  } },
  monitoring,
})
const { base } = await startServer(t, app)
const query = new URLSearchParams({ batch, storeCode: 'A492' })
const summaryPath = '/api/v1/monitoring/summary'
const listPath = '/api/v1/monitoring/articles?' + query
const detailPath = '/api/v1/monitoring/articles/' + encodeURIComponent(doneId) + '?' + query
const request = (path, ch, method = 'GET') => fetch(base + path, {
  method, headers: ch ? { Authorization: 'Bearer ' + ch.repeat(43) } : {},
})
for (const path of [summaryPath, listPath, detailPath]) {
  assert.equal((await request(path)).status, 401)
  assert.equal((await request(path, 'x')).status, 401)
  assert.equal((await request(path, 'c')).status, 403)
  assert.equal((await request(path, 'a', 'POST')).status, 404)
  assert.equal((await request(path, 'a', 'HEAD')).status, 404)
}
assert.equal(reads, 0)
for (const role of ['a', 'b']) {
  const summary = await request(summaryPath, role)
  assert.equal(summary.status, 200)
  assert.equal(summary.headers.get('cache-control'), 'no-store')
  assert.equal((await summary.json()).stores.length, 2)
  assert.equal((await request(listPath, role)).status, 200)
  const detail = await request(detailPath, role)
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).feedback.detailReason, 'Hasil fixture')
}
assert.equal(reads, 6)
const detailBase = detailPath.split('?')[0]
assert.equal((await request(detailBase + '?' + new URLSearchParams({ batch, storeCode: 'B001' }), 'a')).status, 404)
assert.equal((await request(detailBase + '?' + new URLSearchParams({ batch: older, storeCode: 'A492' }), 'a')).status, 404)
const beforeInvalid = reads
for (const path of [
  summaryPath + '?batch=', summaryPath + '?batch=Batch+%3A+31-02-2026',
  summaryPath + '?storeCode=A492', listPath + '&page=0',
  listPath + '&pageSize=101', listPath + '&storeCode=B001',
  detailPath + '&page=1', '/api/v1/monitoring/articles?batch=' + encodeURIComponent(batch),
]) assert.equal((await request(path, 'a')).status, 400)
assert.equal(reads, beforeInvalid)
limited = true
const rate = await request(summaryPath, 'a')
assert.equal(rate.status, 429)
assert.equal(rate.headers.get('retry-after'), '7')
assert.equal(reads, beforeInvalid)
limited = false
unavailable = true
assert.equal((await request(summaryPath, 'a')).status, 503)
```

- [ ] Jalankan `cd backend && NODE_ENV=test node --test test/monitoring-http.test.js`. Endpoint belum ada, jadi ekspektasi 401 akan menerima 404.
- [ ] Di `app.js` import `parseMonitoringQuery`, tambah parameter `monitoring`, lalu sisipkan sebelum handler 404. Pakai route berikut. Express menangani rejected promise melalui error mapper existing.

```js
function monitoringHandler(kind) {
  return async (req, res) => {
    const roleId = res.locals.principal.roleId
    if (roleId !== '1' && roleId !== '2') throw fault('ACCESS_DENIED')
    if (!monitoring) throw fault('SERVICE_UNAVAILABLE')
    const query = parseMonitoringQuery(kind, req.query)
    const payload = kind === 'detail'
      ? await monitoring.detail({ ...query, id: req.params.id })
      : await monitoring[kind](query)
    res.status(200).json(payload)
  }
}

// Express menjalankan handler GET untuk HEAD jika HEAD belum didaftarkan.
for (const path of ['/summary', '/articles', '/articles/:id']) {
  app.head('/api/v1/monitoring' + path, (_req, _res, next) => next(fault('NOT_FOUND')))
}
app.get('/api/v1/monitoring/summary', requireStore, monitoringHandler('summary'))
app.get('/api/v1/monitoring/articles', requireStore, monitoringHandler('list'))
app.get('/api/v1/monitoring/articles/:id', requireStore, monitoringHandler('detail'))
```

- [ ] Di `server.js` buat `const monitoring = createMonitoringService({ loadBucketSource })` di sebelah service artikel. Tambahkan `monitoring` ke dependency `createApp`. Tambahkan file HTTP test ke script test backend.
- [ ] Jalankan `npm --prefix backend test`. Pastikan suite auth, article scope, submit, feedback writer, dan ekspor/impor existing lulus. Periksa wiring dengan `node --check backend/src/server.js` dan `git diff --check`.

## Task 3 — Client GET, parser, dan format progres

**Interfaces:** `summaryPath(batch?: string): string`, `storeArticlesPath(batch: string, storeCode: string, page: number): string`, `monitoringDetailPath(batch: string, storeCode: string, id: string): string`, `formatProgress(done: number, total: number): string`, `parseMonitoringSummary(value: unknown): MonitoringSummary`, `parseMonitoringList(value: unknown): MonitoringList`, `parseMonitoringDetail(value: unknown): MonitoringDetail`. Type persis kontrak di atas; `MonitoringList = Omit<ArticleListResponse, "batches">`, `MonitoringDetail = Pick<ArticleDetailResponse, "article" | "lines" | "fetchedAt" | "businessTimezone"> & { feedback: FeedbackView | null }`.

- [x] Buat `frontend/test/monitoring.test.ts` dengan import Node test/assert dan import relatif `../src/monitoring/api.ts`. Tes input kontrak, keluaran parser, dan URL seperti berikut.

```ts
const batch = "Batch : 02-12-2026"
const meta = { fetchedAt: "2026-12-08T02:30:00.000Z", businessTimezone: "Asia/Jakarta" }
const store = { storeCode: "A&1", storeName: "", total: 10, done: 6, pending: 3, review: 1 }
const summary = { ...meta, batches: [batch], activeBatch: batch, stores: [store] }
assert.equal(formatProgress(6, 10), "60%")
assert.equal(formatProgress(1, 3), "33,3%")
assert.equal(formatProgress(9999, 10000), "99,9%")
assert.equal(formatProgress(10, 10), "100%")
assert.equal(formatProgress(0, 0), "—")
assert.equal(summaryPath(), "/monitoring/summary")
assert.equal(new URL(summaryPath(batch), "http://local").searchParams.get("batch"), batch)
const url = new URL(monitoringDetailPath(batch, "A&1", "A&1:sku/1"), "http://local")
assert.equal(url.searchParams.get("storeCode"), "A&1")
assert.ok(url.pathname.endsWith("/A%261%3Asku%2F1"))
assert.equal(new URL(storeArticlesPath(batch, "A&1", 2), "http://local").searchParams.get("page"), "2")
assert.deepEqual(parseMonitoringSummary(summary), summary)
assert.throws(() => parseMonitoringSummary({ ...summary, stores: [{ ...store, review: 2 }] }), { code: "INVALID_RESPONSE" })
assert.throws(() => parseMonitoringSummary({ ...summary, fetchedAt: "invalid" }), { code: "INVALID_RESPONSE" })
assert.deepEqual(parseMonitoringList({ ...meta, items: [], page: 2, pageSize: 20, total: 0 }), { ...meta, items: [], page: 2, pageSize: 20, total: 0 })
assert.throws(() => parseMonitoringDetail({ ...meta, article: {}, lines: [], feedback: null }), { code: "INVALID_RESPONSE" })
```

- [x] Tambah test di `frontend/test/session.test.ts` dengan fixture login dan fake fetch dari test GET artikel. Setelah login, panggil tiga path valid, cek method GET, bearer header dan `cache: "no-store"`. Panggil `client.get("/monitoring/admin")` dan `client.post("/monitoring/summary", {})`; harapkan `INVALID_REQUEST` sebelum fetch.
- [x] Jalankan `node --test frontend/test/monitoring.test.ts` dan `npm --prefix frontend run test:auth`. Merah: modul/parser belum ada dan allowlist GET menolak path monitoring.
- [x] Tambah cabang berikut ke ekspresi allowlist GET di `session.ts`, sambil menjaga POST dan perilaku sesi existing.

```ts
/^\/monitoring\/(?:summary|articles(?:\/(?!\.{1,2}(?:\?|$))[^/?#\\]+)?)(?:\?[^#]*)?$/.test(path)
```

  Normalisasi URL existing dan server tetap menangani ID/query invalid. Penghasil URL selalu encode ID dan memakai `URLSearchParams`.
- [x] Di `articles/api.ts` ekspor `parseArticleSummary`, `parseArticleLine`, `isIsoTimestamp` existing. Di `feedback/api.ts` ekspor `parseFeedbackView`. Pertahankan perilaku caller lama. Parser feedback existing sudah menerima string kosong untuk semua field selain ID sehingga bisa membaca hasil REVIEW. Pertahankan perilaku itu.
- [x] Buat `monitoring/api.ts` dengan import type, validator, dan `SessionError` lewat path relatif berekstensi `.ts` agar Node test bisa memuatnya. Gunakan aturan implementasi dan potongan berikut.

```ts
export function summaryPath(batch?: string): string {
  return batch === undefined ? "/monitoring/summary"
    : "/monitoring/summary?" + new URLSearchParams({ batch })
}

export function storeArticlesPath(batch: string, storeCode: string, page: number): string {
  return "/monitoring/articles?" + new URLSearchParams({ batch, storeCode, page: String(page) })
}

export function monitoringDetailPath(batch: string, storeCode: string, id: string): string {
  return "/monitoring/articles/" + encodeURIComponent(id) + "?" + new URLSearchParams({ batch, storeCode })
}

export function formatProgress(done: number, total: number): string {
  if (total === 0) return "—"
  const rounded = Math.round(done * 1000 / total)
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 })
    .format((done === total ? 1000 : Math.min(999, rounded)) / 10) + "%"
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid()
  return value as Record<string, unknown>
}

function invalid(): SessionError {
  return new SessionError("INVALID_RESPONSE", 502, "Respons Monitoring Batch tidak valid.")
}

function count(value: unknown, min = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw invalid()
  return value
}

function string(value: unknown, allowBlank = false): string {
  if (typeof value !== "string" || (!allowBlank && !value.trim())) throw invalid()
  return value
}
```

  Lanjutkan dengan parser berikut. Import `parseArticleSummary`, `parseArticleLine`, dan `isIsoTimestamp` dari `../articles/api.ts`, serta `parseFeedbackView` dari `../feedback/api.ts`.

```ts
export type StoreProgress = {
  storeCode: string; storeName: string; total: number
  done: number; pending: number; review: number
}
type Meta = { fetchedAt: string; businessTimezone: string }
export type MonitoringSummary = Meta & {
  batches: string[]; activeBatch: string | null; stores: StoreProgress[]
}

function metadata(data: Record<string, unknown>): Meta {
  const fetchedAt = string(data.fetchedAt)
  const businessTimezone = string(data.businessTimezone)
  if (!isIsoTimestamp(fetchedAt)) throw invalid()
  try {
    new Intl.DateTimeFormat("id-ID", { timeZone: businessTimezone })
  } catch {
    throw invalid()
  }
  return { fetchedAt, businessTimezone }
}

export function parseMonitoringSummary(value: unknown): MonitoringSummary {
  const data = record(value)
  if (!Array.isArray(data.batches) || !Array.isArray(data.stores)) throw invalid()
  const stores = data.stores.map((item: unknown) => {
    const store = record(item)
    const total = count(store.total, 1)
    const done = count(store.done)
    const pending = count(store.pending)
    const review = count(store.review)
    if (done + pending + review !== total) throw invalid()
    return { storeCode: string(store.storeCode), storeName: string(store.storeName, true), total, done, pending, review }
  })
  return {
    batches: data.batches.map((item: unknown) => string(item)),
    activeBatch: data.activeBatch === null ? null : string(data.activeBatch),
    stores,
    ...metadata(data),
  }
}

export function parseMonitoringList(value: unknown): MonitoringList {
  const data = record(value)
  if (!Array.isArray(data.items)) throw invalid()
  const page = count(data.page, 1)
  const pageSize = count(data.pageSize, 1)
  const total = count(data.total)
  if (page > 100000 || pageSize > 100 || data.items.length > Math.min(total, pageSize)) throw invalid()
  return { items: data.items.map(parseArticleSummary), page, pageSize, total, ...metadata(data) }
}

export function parseMonitoringDetail(value: unknown): MonitoringDetail {
  const data = record(value)
  if (!Array.isArray(data.lines)) throw invalid()
  const article = parseArticleSummary(data.article)
  const feedback = data.feedback === null ? null : parseFeedbackView(data.feedback)
  if (feedback && feedback.id !== article.id) throw invalid()
  return { article, lines: data.lines.map(parseArticleLine), feedback, ...metadata(data) }
}
```

- [x] Tambah `"test:monitoring": "node --test test/monitoring.test.ts"` pada `frontend/package.json`. Jalankan `npm --prefix frontend run test:monitoring`, lalu `test:auth`, `test:articles`, dan `test:feedback` melalui npm yang sama. `tsc --noEmit` dan `git diff --check` juga lulus.

## Task 4 — Panel monitoring dan navigasi shell

**Interfaces:** `MonitoringPanel()` memakai `useAuth().get`. `ArticleShell` dan `AppSidebar` mendapat props opsional `activePage?: "articles" | "monitoring"` (default articles), `onShowMonitoring?: () => void`. `ArticleDetailProps.data` dipersempit ke `Pick<ArticleDetailResponse, "article" | "lines">` agar komponen presentasi dipakai kembali dengan payload monitoring.

- [x] Baca skill shadcn dan `docs/llms.txt`. Jalankan MCP shadcn untuk mencari komponen `table`, `native-select`, `button`, dan `alert` dari registry yang tersedia. Reuse wrapper lokal serta `Badge`, `Spinner`, `ArticleDetail`, `FeedbackResult` existing. Gunakan `ARTICLE_STATUS_LABELS` untuk status artikel. Catatan: MCP tidak tersedia pada sesi; CLI project context mendeteksi setup manual dan search gabungan tidak menemukan item. Komponen lokal dipakai.
- [x] Di `app-sidebar.tsx`, buat menu kedua setelah Bucket Artikel. Render hanya untuk role 1/2 dan callback; menu accessible, rounded, menutup sidebar mobile.
- [x] Teruskan props dari `article-shell.tsx` ke sidebar. Breadcrumb mengikuti halaman; identitas toko dipertahankan.
- [x] Di `articles-page.tsx`, tambah navigasi monitoring dengan guard konfirmasi dirty/pending, blok impor aktif, dan mempertahankan halaman artikel tersembunyi pada instance sama.

```tsx
const executeShowMonitoring = useCallback(() => {
  executeShowList()
  setShowMonitoring(true)
}, [executeShowList])

const handleRequestShowMonitoring = useCallback(() => {
  if (!canMonitor || showMonitoring || offlineImportBusy) return
  if (shouldGuardNavigation) {
    setPendingNavigation("monitoring")
    return
  }
  executeShowMonitoring()
}, [canMonitor, showMonitoring, offlineImportBusy, shouldGuardNavigation, executeShowMonitoring])
```

  Saat impor busy, sidebar tidak menerima callback monitoring sampai operasi selesai. Konfirmasi monitoring memakai dialog existing, lalu `executeShowMonitoring()`. Saat monitoring terlihat, Bucket Artikel memanggil `() => setShowMonitoring(false)`. Untuk akses lain, tetap gunakan handler daftar existing. Lewatkan callback hanya saat role sesuai dan impor tidak busy. Di dalam shell, render panel secara kondisional dan bungkus konten operasional existing dalam `<div hidden={monitoringVisible}>`; dialog existing tetap sibling. Pendekatan ini mempertahankan filter, lock impor, dan catatan hasil simpan ambigu pada instance ArticlesPage yang sama.
- [x] Implementasikan `monitoring-panel.tsx`: state selection/revision, summary/list/detail, back, batch selector, refresh, loading/error, tabel, pagination, dan pemakaian komponen presentasi existing.
- [x] Request dibatalkan saat navigasi berubah; summary sukses memperbarui opsi batch, opsi batch terpilihที่หายจาก snapshotยังคงแสดง.

```tsx
type Payload =
  | { kind: "summary"; data: MonitoringSummary }
  | { kind: "list"; data: MonitoringList }
  | { kind: "detail"; data: MonitoringDetail }

type RequestState =
  | { key: string; payload: Payload; error?: never }
  | { key: string; error: unknown; payload?: never }

const key = JSON.stringify([path, revision])
const [result, setResult] = useState<RequestState | null>(null)

useEffect(() => {
  const controller = new AbortController()
  void get(path, controller.signal).then((value) => {
    if (controller.signal.aborted) return
    let payload: Payload
    if (kind === "summary") {
      const data = parseMonitoringSummary(value)
      setBatches(data.batches)
      payload = { kind, data }
    } else if (kind === "list") {
      payload = { kind, data: parseMonitoringList(value) }
    } else {
      payload = { kind, data: parseMonitoringDetail(value) }
    }
    setResult({ key, payload })
  }).catch((error: unknown) => {
    if (!controller.signal.aborted) setResult({ key, error })
  })
  return () => controller.abort()
}, [get, kind, key, path])

const current = result?.key === key ? result : null
```

  Agar perpindahan cepat A → B → A tidak menampilkan hasil lama, naikkan revision untuk **setiap** aksi navigasi, perubahan batch, pagination, dan refresh. Pastikan tiap aksi memanggil setter selection dan updater revision pada handler yang sama. Ketika key berubah, `current === null` menampilkan loading sebelum efek berjalan. Controller juga melindungi opsi batch dan error dari request lama.
- [x] Header, select, timestamp, Spinner/status, Alert error, dan retryAfterSeconds tersedia.
- [x] Summary table, navigasi toko, angka/progres, dan empty states tersedia.
- [x] List table, tombol navigasi SKU, pagination rounded, back control, dan empty state tersedia.
- [x] Detail memakai ArticleDetail dan FeedbackResult existing, back fallback saat loading/error, fokus heading saat perubahan tampilan.
- [x] Jalankan lint, typecheck, build. Lulus; build memberi warning chunk 624.07 kB. Tidak ada akses tulis pada komponen monitoring; sesi GET/POST tidak berubah.

## Task 5 — Regresi dan UAT fixture

- [x] Jalankan rangkaian berikut dari root repo. Hentikan checkpoint jika ada failure baru. Semua checks lulus: backend 254/254; frontend auth 22/22, articles 4/4, feedback 15/15, feedback-import 21/21, monitoring 1/1; lint, typecheck, build, `git diff --check` lulus. Build warning chunk 624.07 kB (>500 kB).

```bash
npm --prefix backend test
npm --prefix frontend run test:auth
npm --prefix frontend run test:articles
npm --prefix frontend run test:feedback
npm --prefix frontend run test:feedback-import
npm --prefix frontend run test:monitoring
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run build
git diff --check
```

- [ ] Buat harness sementara dengan impor absolut ke `backend/src/app.js`, `monitoring.js`, `articles.js`, `config.js`, `backend/test/helpers.js`, dan `monitoring-fixture.js`. Belum dijalankan: UAT browser tidak tersedia pada sesi ini. Pakai `createApp` yang sama dengan HTTP test, `articles: createArticleService({loadBucketSource})`, dan `app.listen(3305, '127.0.0.1')`. Isi metode auth fixture berikut. Gunakan limiter allow dari test HTTP tanpa flag limited untuk alur normal.

```js
const accounts = new Map([
  ['101', { roleId: '1', token: 'a'.repeat(43) }],
  ['102', { roleId: '2', token: 'b'.repeat(43) }],
  ['103', { roleId: '3', token: 'c'.repeat(43) }],
])
function identity(nik, roleId) {
  return {
    user: { id: nik, nik, name: 'Fixture ' + nik, roleId, storeCode: 'B001', storeName: 'Toko B' },
    expiresAt: Date.now() + 3600_000,
  }
}
const auth = {
  async login(nik, password) {
    const account = accounts.get(nik)
    if (!account || password !== 'fixture') throw fault('INVALID_CREDENTIALS')
    return { token: account.token, ...identity(nik, account.roleId) }
  },
  async authenticate(token) {
    for (const [nik, account] of accounts) {
      if (account.token === token) return identity(nik, account.roleId)
    }
    throw fault('SESSION_INVALID')
  },
  async logout() {},
}
```

  Login dengan NIK fixture di atas dan password fixture `fixture`. Jalankan Vite dengan `VITE_API_BASE_URL=http://127.0.0.1:3305/api/v1 npm --prefix frontend run dev -- --host localhost --port 5173 --strictPort`. Origin localhost:5173 sudah ada di makeEnv; pastikan request menuju `/api/v1` menggunakan mekanisme existing di session client. Hentikan fixture server setelah UAT.
- [ ] UAT browser role 1/2: belum dijalankan (browser automation tidak tersedia).
- [ ] UAT browser role 3, navigasi kembali, dan pagination 21 item: belum dijalankan (browser automation tidak tersedia). HTTP regression menguji role/isolation; tanpa write nyata.
- [ ] UAT browser stale response, 503/error vs empty: belum dijalankan (browser automation tidak tersedia).
- [ ] UAT browser 360/768/1280, keyboard/fokus, dan kontrol UI: belum dijalankan (browser automation tidak tersedia).
- [x] Periksa diff terhadap enam kriteria penerimaan spec secara status: otomasi lulus, UAT manual tetap blocked/pending. Status dan rincian dicatat di `docs/MEMORY.md`; tidak menandai keseluruhan fitur selesai.
