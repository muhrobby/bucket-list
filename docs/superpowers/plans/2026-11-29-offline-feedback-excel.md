# Offline Feedback Excel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Skill tersedia di harness sebagai `subagent-driven-development` dan `executing-plans`. Delegasi hanya bila pemilik memilihnya; default eksekusi inline. Jangan membuat worktree.

**Goal:** Export pekerjaan feedback ke Excel dengan dropdown, import all-or-nothing, file koreksi otomatis, dan penyimpanan batch tanpa duplikasi.

**Architecture:** Backend membuat XLSX dan snapshot Redis terikat pemilik, membaca upload melalui worker terbatas, memvalidasi seluruh baris, lalu menyimpan preview server-side. Konfirmasi memakai global writer gate existing, fresh source/master, journal per artikel, satu business batch atomik, dan read-back seluruh artikel. Frontend hanya mengunggah/mengunduh binary lewat session client existing; tidak memproses XLSX atau memegang bearer di komponen.

**Tech Stack:** Node.js ESM >=22.12.0, Express 5.3, Redis 6.4, googleapis 190, React 19.3/Vite 8/TypeScript 6, shadcn Base UI; tambahan backend exact `exceljs@4.4.0`, `yauzl@3.4.0`.

**Spec:** `docs/superpowers/specs/2026-11-29-offline-feedback-excel-design.md`. Baca spec dan plan ini sebelum menulis kode.

## Global Constraints

- Tidak memakai git worktree.
- Branch implementasi wajib `feat/offline-feedback-excel` sebelum source/dependency berubah; jangan implementasi di `main`.
- Satu kesalahan berarti nol feedback tersimpan; aplikasi mencoba unduh file koreksi, juga menyediakan tombol unduh ulang.
- Semua perubahan bisnis satu file harus dalam **satu** `spreadsheets.batchUpdate`; dilarang loop submit per artikel atau pemecahan menjadi beberapa commit bisnis.
- Timeout write ambigu tidak berarti ditolak/nol tersimpan. UI menampilkan `Hasil belum terkonfirmasi`, memblokir retry, dan menyediakan pemeriksaan hasil read-only.
- Export hanya `PENDING` milik toko sesi. Export tidak mengubah status sumber, tidak mengunci pekerjaan online, dan tidak memasukkan nilai uang.
- Semua baris export wajib tetap ada dan diisi. Boleh mengurutkan baris; tidak boleh menambah, menghapus, atau menduplikasi artikel.
- Spreadsheet Input tetap 20 kolom literal; `Status Pengerjaan = Not Done`, Data `Done`/`NO`; `Pic` dan waktu berasal server saat commit.
- Gunakan skill `shadcn`, MCP shadcn, dan `docs/llms.txt` pada pengerjaan frontend. Komponen existing Base UI, semua tombol `rounded-full`. Jangan menambah Radix, Next.js, parser Excel frontend atau mengganti theme.
- Jangan membaca `.env`/credential, menulis Sheets nyata, menjalankan migration, deploy, commit, push, atau merge otomatis tanpa permintaan pemilik. Langkah commit di bawah adalah checkpoint opsional jika diizinkan, bukan izin commit sekarang.
- Gate operator AppSheet, staging dan recovery existing tetap berlaku; test fake tidak membuka gate produksi.

---

## 0. Discovery terverifikasi dan file map

Pada penulisan plan: `git status --short` bersih. Memory aktual `docs/MEMORY.md` (bukan lowercase). Backend belum punya dependency XLSX. `feedback.js` mengekspor `validateFeedbackBodyShape`, `validateFeedbackBody`, `formatFeedbackCreatedAt`, `buildInputCells`; service submit fresh-read di dalam `writer.commit`. `articles.js` mengekspor `buildStoreGroups`, `requirePrincipalStoreCode`, `sourceVersion` berada di `bucket-source.js`. Writer 663 baris hanya mendukung satu artikel; jangan panggil berulang untuk import.

| File | Aksi / tanggung jawab |
|---|---|
| `backend/src/feedback-import-contract.js` | Baru: konstanta, header, field mapping, issue collector, shape snapshot/preview |
| `backend/src/feedback-import-store.js` | Baru: snapshot/preview Redis, strict schema dan TTL; gunakan client existing |
| `backend/src/feedback-workbook.js` | Baru: build/read/correction XLSX, nilai string dan dropdown |
| `backend/src/feedback-workbook-worker.js` | Baru: worker parse, ZIP preflight, batas resource |
| `backend/src/feedback-import.js` | Baru: export, validate, confirm, status service |
| `backend/src/feedback-import-routes.js` | Baru: Express router binary/JSON dan limiter |
| `backend/src/feedback-writer.js` | Modifikasi: tambah `commitMany` dan read-back many; single-submit tetap kompatibel |
| `backend/src/{app,server,errors}.js` | Modifikasi: dependency/router, wiring, kode error publik |
| `backend/package{,-lock}.json` | Modifikasi: 2 dependency exact, register test baru |
| `backend/test/feedback-import-{contract,store,workbook,service,http}.test.js` | Baru: domain, Redis, XLSX, service, HTTP regression |
| `backend/test/feedback-writer.test.js` | Tambah batch/fault injection; reuse fake Sheets existing |
| `frontend/src/auth/{session.ts,auth-provider.tsx}` | Tambah metode binary terautentikasi dengan lifecycle sesi existing |
| `frontend/src/feedback/import-api.ts` | Baru: parser runtime response dan download helper |
| `frontend/src/feedback/feedback-import-dialog.tsx` | Baru: export/upload/preview/correction/confirm/status |
| `frontend/src/articles/{articles-page,article-list}.tsx` | Modifikasi: slot toolbar dan dialog, refresh setelah sukses |
| `frontend/test/{session,feedback-import}.test.ts` | Update / baru: transport, parser, UI policy pure |
| `frontend/package.json` | Register `test:feedback-import`, tanpa dependency baru |
| `docs/UAT.md`, `docs/MEMORY.md` | Tambah acceptance manual, status dan handoff |

## 1. Kontrak pengikat — jangan mengarang sendiri

### 1.1 Limits dan tipe

Semua batas berikut konstanta exported dari `feedback-import-contract.js`; bukan env baru. Jangan mengubah batas app JSON existing atau timeout endpoint lain.

```js
export const IMPORT_LIMITS = Object.freeze({
  articles: 100,
  sourceRows: 500,
  uploadBytes: 2 * 1024 * 1024,
  zipEntries: 256,
  zipEntryBytes: 4 * 1024 * 1024,
  zipTotalBytes: 16 * 1024 * 1024,
  zipTimeoutMs: 5000,
  parseTimeoutMs: 15000,
  exportTtlSeconds: 604800,
  previewTtlSeconds: 900,
})
export const TEMPLATE_VERSION = '1'
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const IMPORT_BASE = '/api/v1/feedback-exports'
```

JSDoc typedef wajib di contract file:

```js
/** @typedef {{row:number, column:string, code:string, message:string}} ImportIssue */
/** @typedef {{id:string, sourceVersion:string, sourceCells:string[]}} ExportArticle */
/** @typedef {{id:string,label:string,kind:string}} MasterOption */
/** @typedef {{id:string, version:'1', actorId:string, storeCode:string,
 * createdAt:number, expiresAt:number, articles:ExportArticle[],
 * tpSlocs:MasterOption[], reasons:MasterOption[]}} ExportSnapshot */
/** @typedef {{articleId:string, excelRow:number, body:{sourceVersion:string,
 * tpSlocId:string, qtyTp:string, articleDocument:string, reasonId:string,
 * receipt:string, previousDestination:string, previousDocument:string,
 * detailReason:string}}} ImportDraftRow */
/** @typedef {{id:string, exportId:string, actorId:string, storeCode:string,
 * expiresAt:number, rows:ImportDraftRow[], digest:string}} ImportPreview */
```

UUID v4 untuk export/preview, `crypto.randomUUID()`. Validasi parameter UUID exact case-insensitive; simpan lowercase. Semua lookup salah pemilik/toko/nonexistent -> `404 NOT_FOUND` tanpa metadata. Snapshot expired -> `410 EXPORT_EXPIRED` hanya jika owner masih dapat diidentifikasi; Redis miss -> `404 NOT_FOUND` dengan petunjuk export ulang. Preview expired/miss dengan export valid -> `409 PREVIEW_EXPIRED`. Redis write/read error -> `503 SERVICE_UNAVAILABLE`, tidak fallback ke cache process.

### 1.2 Workbook exact

Sheet names exact: `Feedback`, `Petunjuk`, `Referensi`, `Metadata`. Tolak sheet lain kecuali `Kesalahan File` yang dibuat laporan. `Feedback` header row 1; data row 2..N+1. Header exact urutan berikut:

```js
export const SOURCE_HEADERS = [
  'ID Artikel', 'Versi Sumber', 'Toko', 'Batch', 'SKU',
  'Nama Artikel', 'Qty Incomplete',
]
export const INPUT_HEADERS = [
  'TP/SLoc', 'Qty TP', 'No. Article Document', 'Reason Tidak di TP',
  'No. Receipt', 'Tujuan TP Sebelumnya', 'Dokumen TP Sebelumnya', 'Detail Reason',
]
export const ERROR_HEADER = 'Kesalahan'
export const INPUT_KEYS = [
  'tpSlocId', 'qtyTp', 'articleDocument', 'reasonId',
  'receipt', 'previousDestination', 'previousDocument', 'detailReason',
]
```

Normal template A:O (15 kolom); correction A:P (16), P header `Kesalahan`. P diabaikan saat upload; server selalu membangunnya ulang. Extra nonempty columns/cells di luar skema ditolak. `sourceCells` = tujuh string A:G, dibangun dari summary `.id`, `sourceVersion(entry.rows)`, `.storeCode`, `.batch`, `.sku`, `.skuName`, `.totalQtyIncomplete`. Properti quantity sudah diverifikasi pada `articles.js:163-174`; jangan memakai `.qtyIncomplete` pada summary. Nama kosong tetap `''`, bukan fallback `-`.

Header/source/input/export metadata = plain text, `numFmt = '@'`. Tidak menerima cell formula/sharedFormula, Date, boolean, error, hyperlink, rich text, atau object ExcelJS pada sheet Feedback/Metadata. Satu pengecualian: sel I (`Qty TP`) boleh angka finite >0, non-exponential `String(value)` sesuai decimal validator; ubah ke string. Nol awal ID/dokumen **harus** tetap string; numeric dokumen ditolak dengan instruksi format Text. Empty/null input -> `''`. Whitespace source tidak di-trim (exact snapshot); teks feedback di-trim sesuai validator existing. Label dropdown exact case-sensitive setelah trim, resolve ke snapshot ID, lalu cek ID/label/kind masih sama pada master fresh. Jangan fallback label asing/duplikat atau memakai ID dari hidden sheet upload.

`Metadata` A1:B2 exact: `templateVersion`/`1`, `exportId`/UUID. Abaikan isi Referensi/Petunjuk upload sebagai sumber kebenaran; jangan percaya dropdown XML. Tolak merge cells Feedback/Metadata dan data tersembunyi pada baris/kolom Feedback. Reordering data rows diterima; compare keyed by article ID, bukan posisi. Blank trailing rows boleh; missing member dan blank feedback dalam anggota tetap error. Tidak menerima filter yang sengaja menghapus anggota.

`Referensi` A1 `TP`, B1 `Reason`; A2.. berisi label TP, B2.. alasan. `workbook.definedNames.add("'Referensi'!$A$2:$A$5", 'TP_OPTIONS')` dengan last row dihitung; reason gunakan `REASON_OPTIONS`. Jangan inline comma-separated list karena label/keterbatasan panjang Excel. `Referensi`/`Metadata` state `veryHidden`. H = TP/SLoc, K = reason; setiap data row memakai:

```js
sheet.getCell(`H${row}`).dataValidation = {
  type: 'list', allowBlank: true, formulae: ['TP_OPTIONS'],
  showErrorMessage: true, errorStyle: 'stop',
  errorTitle: 'Pilihan tidak valid', error: 'Pilih TP/SLoc dari daftar.',
}
sheet.getCell(`K${row}`).dataValidation = {
  type: 'list', allowBlank: true, formulae: ['REASON_OPTIONS'],
  showErrorMessage: true, errorStyle: 'stop',
  errorTitle: 'Pilihan tidak valid', error: 'Pilih reason dari daftar.',
}
```

Pastikan `stop` diserialisasi ExcelJS 4.4.0 sesuai XML `<dataValidation errorStyle="stop">`; test ZIP XML dan Excel desktop wajib. Jangan ganti jadi warning/information. `allowBlank` untuk pengerjaan draft, **bukan** izin server menerima feedback kosong. Unlock H:O, A:G/P locked; freeze row 1, autofilter A:O atau A:P; protect Feedback dengan password acak per render yang tidak disimpan/dianggap secret security. Pakai `spinCount: 1000` supaya proteksi UX tidak menghabiskan CPU. Lindungi Referensi/Metadata, tanpa klaim mencegah tamper.

Petunjuk wajib menyebut semua aturan tabel 1.3, larangan hapus/tambah artikel, expiry, semua baris wajib lengkap, angka desimal titik, dan kolom teks dengan nol awal. Tidak memakai VBA, external links, atau dependent-dropdown formula. Dropdown reason tetap tersedia; pada TP isian reason harus kosong.

### 1.3 Aturan feedback dan issue exact

Collector `collectFeedbackIssues(body, options, excelRow): ImportIssue[]` harus memeriksa semua field, lalu **tetap** memanggil `validateFeedbackBody(body, options)` sebelum sebuah baris dinyatakan valid. Jangan mengubah validator online. `detailReason` optional untuk seluruh NOT_TP selain OTHER, sama dengan kode existing.

| Kondisi | Wajib | Harus kosong |
|---|---|---|
| `TP` | qtyTp desimal positif, articleDocument | reasonId, receipt, previousDestination, previousDocument, detailReason |
| `NOT_TP` + `SOLD` | reasonId, receipt | qtyTp, articleDocument, previousDestination, previousDocument |
| `NOT_TP` + `PREVIOUS_TP` | reasonId, previousDestination, previousDocument | qtyTp, articleDocument, receipt |
| `NOT_TP` + `OTHER` | reasonId, detailReason | qtyTp, articleDocument, receipt, previousDestination, previousDocument |
| `NOT_TP` + `GENERAL` | reasonId | qtyTp, articleDocument, receipt, previousDestination, previousDocument |

Limits string: master ID 64, qtyTp 32, articleDocument/receipt/previousDestination/previousDocument 256, detailReason 2000. Qty regex `/^\d+(?:\.\d+)?$/` + `/[1-9]/`, tanpa Number rounding. Tidak mensyaratkan Qty TP <= Qty Incomplete karena validator existing tidak mengharuskannya.

Issue codes: `REQUIRED`, `NOT_IN_MASTER`, `MASTER_CHANGED`, `MUST_BE_EMPTY`, `INVALID_DECIMAL`, `TOO_LONG`, `INVALID_CELL_TYPE`, `SOURCE_TAMPERED`, `SOURCE_CHANGED`, `ARTICLE_NOT_PENDING`, `DUPLICATE_ARTICLE`, `MISSING_ARTICLE`, `UNKNOWN_ARTICLE`, `INVALID_HEADERS`, `INVALID_METADATA`, `INVALID_STRUCTURE`. Message Indonesia deterministik, contoh `TP/SLoc: nilai tidak tersedia dalam master.`, `Reason Tidak di TP: wajib diisi untuk Tidak di TP.`, `No. Receipt: wajib diisi untuk reason terjual.`, `SKU: data sumber berubah di file; gunakan nilai template asli.` Row 0 untuk kesalahan file/missing member yang tak punya lokasi; column `File` atau nama header exact. Urut row asc, lalu indeks kolom, lalu code. Gabung P dengan `\n`, format `Nama Kolom: pesan` tanpa pesan ganda.

### 1.4 API exact

Semua route requireStore, reject query, no-store, JSON errors existing, bearer tidak di URL/cookie. Semua POST offline memakai limiter `feedback-file-account` key actor.id 10/60s dan `feedback-file-store` key storeCode 20/60s sebelum parsing/generasi file; global API IP/readAccount tetap. GET status tetap readAccount. Timeout binary client 60 detik; request offline tidak auto-retry.

| Route | Input | Response |
|---|---|---|
| `POST /api/v1/feedback-exports` | JSON exact `{q:string,batch:string}`; q<=100, batch<=64 | 201 binary XLSX; headers `X-Export-Id`, `X-Export-Expires-At` epoch-ms string, `Content-Disposition` attachment filename `feedback-<uuid>.xlsx` |
| `POST /api/v1/feedback-exports/:exportId/validate` | Raw XLSX, Content-Type XLSX exact, max 2 MiB; exportId juga ada di Metadata | 200 JSON preview; 422 XLSX koreksi jika readable/domain-invalid; JSON 400/413 jika tidak dapat dibaca/unsafe |
| `POST /api/v1/feedback-exports/:exportId/confirm` | JSON exact `{previewId:string}` | 200 JSON commit receipt; 422 XLSX koreksi bila revalidation berubah; 409/503 JSON busy/ambiguous |
| `GET /api/v1/feedback-exports/:exportId/status` | no body/query | 200 JSON `{exportId,state:'NOT_COMMITTED'|'COMMITTED'|'UNCONFIRMED',articleCount:number,committedCount:number}` |

```js
// validate 200
{
  exportId: 'uuid', previewId: 'uuid', expiresAt: 1800000000000,
  articleCount: 2,
  articles: [{ id: 'group-id', sku: '000123', batch: 'Batch : 29-11-2026' }],
}
// confirm 200
{ exportId: 'uuid', state: 'COMMITTED', articleCount: 2, committedCount: 2,
  fetchedAt: '2026-11-29T00:00:00.000Z', businessTimezone: 'Asia/Jakarta' }
```

422 header `X-Feedback-Result: rejected`; `Content-Disposition: attachment; filename="feedback-<uuid>-koreksi.xlsx"`. Rebuild workbook from trusted snapshot, attach all safe submitted text values indexed by original matched article ID, plus additional file errors sheet. For source tamper retain safe uploaded source in matching row and show SOURCE_TAMPERED; user can restore original from fresh template. For formula cell, preserve literal formula text prefixed `[FORMULA DITOLAK] ` as string (not formula), mark error. Source formula text likewise string and invalid. For unknown/duplicate rows append them to correction with issue; resulting workbook remains rejected until user removes foreign/duplicate rows. For missing members append trusted source row + MISSING_ARTICLE. Header invalid: map inputs only through unique known header labels; ambiguous input columns are not guessed, put safe original A:P cells in `Kesalahan File` with original row number and file error, and restore canonical Feedback rows. Report exposes no other store data. Never re-emit uploaded ZIP/media/macros/links or XML.

CORS expose existing `Retry-After` plus `Content-Disposition`, `X-Export-Id`, `X-Export-Expires-At`, `X-Feedback-Result`. No broadening origins. For malformed ZIP/unsafe files show JSON `INVALID_WORKBOOK` with `File tidak dapat dibaca dengan aman. Gunakan template export asli.` Do not claim correction file exists for unsafe/unreadable upload.

Add public errors in `errors.js` following current fault factory: `INVALID_WORKBOOK` 400, `EXPORT_LIMIT_EXCEEDED` 400, `NO_PENDING_ARTICLES` 409, `EXPORT_EXPIRED` 410, `PREVIEW_EXPIRED` 409, `FILE_PROCESSING_BUSY` 429 (Retry-After 5), `BATCH_LIMIT_EXCEEDED` 400. Existing unauthorized/429/503 semantics unchanged. Workbook/domain issues returned by route explicitly as 422 binary; do not put XLSX inside error middleware JSON.

### 1.5 Snapshot, preview, retries

`createFeedbackImportStore({client,namespace,now=Date.now})` produces:

```js
{
  createExport(snapshot), // SET NX EXAT snapshot.expiresAt/1000 (ceil)
  getExport(exportId),    // strict shape + expiresAt check; null on absent
  createPreview(preview), // SET NX EXAT; <= export expiry
  getPreview(previewId),
}
```

Keys `${namespace}:feedback-export:${uuid}` and `${namespace}:feedback-preview:${uuid}`. Random ID collision fail closed, don't overwrite. Store no bearer, password, whole workbook bytes or filename. Strict parsed schema includes max rows/string lengths, unique group IDs, actor/toko and hex64 sourceVersion/digest; corruption ->503. Export snapshot size max 512 KiB serialized; preview max 512 KiB; overflow reject before SET. No silent fallback. TTL expiry never extended by reads/validation. Digest SHA-256 of canonical `rows` sorted by articleId with fixed body key order from contract. Preview UUID is handle, not authentication. Same actor plus current same store required on every operation, even across sessions.

Persistent dedupe from audit: gate owner `exportId`; individual journal operation IDs `${exportId}:${index}` (zero-based index **snapshot order**, never Excel row order). Differentiate UUID namespace from online UUID without colon. N entries still use **existing 10 headers**. Each entry preserves actual groupId/actorId/pic/sourceVersion/sourceIds/hash/inputCells; no new sheet/schema.

Confirmed repeat: check audit and exact committed source/Input before revalidation; if every expected operation belongs to snapshot/actor and fully committed, return COMMITTED receipt, no append. Some entries/mismatch/PREPARED/read failure -> UNCONFIRMED/WRITE_UNCONFIRMED, never retry. Zero entries plus writer gate owned by same export -> UNCONFIRMED (write might be in flight), not safe retry. Zero entries plus no owned gate -> NOT_COMMITTED, but confirm always reacquires gate before inspecting again. Expired/missing snapshot is not recoverable through public API; operator uses journal. Never clear persistent gate because snapshot expired.

## Task 1: Branch gate, contract, dependencies, and executable validation rules

**Files:** Create `backend/src/feedback-import-contract.js`, `backend/test/feedback-import-contract.test.js`; modify backend package/lock and `docs/MEMORY.md`.

**Interfaces:** Produces constants/types §1.1/1.2 and `collectFeedbackIssues(body, options, excelRow)`. Consumes `validateFeedbackBody` from `feedback.js` without changing online behavior.

- [ ] **Step 1: Verify context and create branch before implementation.** Read memory/spec, `AGENTS.md`, relevant nested instructions, manifests and relevant files. Run separately:

```bash
git status --short
git branch --show-current
git branch --list feat/offline-feedback-excel
```

If working tree contains other work, do not stash/reset/stage it; stop for owner direction if branch switching is unsafe. If already on named branch, continue. If branch absent:

```bash
git switch -c feat/offline-feedback-excel
git branch --show-current
```

If branch exists but not checked out, inspect before `git switch feat/offline-feedback-excel`; no branch deletion/reset/recreation. Expected branch exact. Record active task `in_progress` in memory. Do not create worktree.

- [ ] **Step 2: Add failing branch-rule regression tests.** Use node:test/assert; fixture IDs match kinds, not label guesses:

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectFeedbackIssues } from '../src/feedback-import-contract.js'
import { validateFeedbackBody } from '../src/feedback.js'

const options = {
  tpSlocs: [{id:'tp',label:'TP fixture',kind:'TP'},
    {id:'not',label:'Tidak di TP',kind:'NOT_TP'}],
  reasons: [{id:'sold',label:'Terjual',kind:'SOLD'},
    {id:'prev',label:'TP sebelumnya',kind:'PREVIOUS_TP'},
    {id:'other',label:'Lainnya',kind:'OTHER'},
    {id:'general',label:'Alasan umum',kind:'GENERAL'}],
}
const base = {sourceVersion:'a'.repeat(64),tpSlocId:'',qtyTp:'',
  articleDocument:'',reasonId:'',receipt:'',previousDestination:'',
  previousDocument:'',detailReason:''}
test('NOT_TP missing reason and inactive qty produce all issues', () => {
  const issues = collectFeedbackIssues({...base,tpSlocId:'not',qtyTp:'2'},options,2)
  assert(issues.some(i => i.column === 'Reason Tidak di TP' && i.code === 'REQUIRED'))
  assert(issues.some(i => i.column === 'Qty TP' && i.code === 'MUST_BE_EMPTY'))
  assert(issues.every(i => i.row === 2))
})
test('accepted drafts also pass online validator', () => {
  const drafts = [
    {...base,tpSlocId:'tp',qtyTp:'0.01',articleDocument:'000123'},
    {...base,tpSlocId:'not',reasonId:'sold',receipt:'000007'},
    {...base,tpSlocId:'not',reasonId:'prev',previousDestination:'S001',previousDocument:'000008'},
    {...base,tpSlocId:'not',reasonId:'other',detailReason:'Rusak'},
    {...base,tpSlocId:'not',reasonId:'general',detailReason:'Opsional'},
  ]
  for (const body of drafts) {
    assert.deepEqual(collectFeedbackIssues(body,options,2),[])
    assert.doesNotThrow(() => validateFeedbackBody(body,options))
  }
})
```

- [ ] **Step 3: Run failing test.** `node --test test/feedback-import-contract.test.js` from backend. Expected missing module/export, not syntax failure.
- [ ] **Step 4: Implement contract/collector.** For each branch §1.3, push issue per invalid field; map field keys to exact headers. For unknown TP/reason emit NOT_IN_MASTER and validate independent length/type errors without guessing a branch. Catch INVALID_REQUEST from final online validator only to add INVALID_STRUCTURE if collector produced no specific issue; propagate service faults. Export constants exact §1, no duplicate validator in routes/UI.
- [ ] **Step 5: Pin backend dependencies.**

```bash
npm install --save-exact exceljs@4.4.0 yauzl@3.4.0
node --test test/feedback-import-contract.test.js
npm audit --omit=dev
```

Expected tests pass; record audit results. Do not auto-upgrade unrelated packages or ignore high/critical parser findings. Extend negative tests qty `0`, `1,5`, `1e3`, negative, length+1, unknown options and inactive field on every branch. Register contract test in existing explicit `scripts.test`.
- [ ] **Step 6: Review scoped diff/checkpoint.** `git diff --check`; optional owner-authorized commit `feat: define offline feedback contract`, staging only files listed above. No commit required to continue.

## Task 2: Owner-bound Redis export and preview store

**Files:** Create `backend/src/feedback-import-store.js`, `backend/test/feedback-import-store.test.js`; update `backend/package.json` test script.

**Interfaces:** Consumes typedefs/limits §1.1; produces `createFeedbackImportStore` and four methods §1.5. `client` is redis client from server, not cache (cache swallows errors).

- [x] **Step 1: Write failing test using fake client, exact expiration.**

```js
test('snapshot create is NX and fixed EXAT; read never refreshes TTL', async () => {
  const calls = []
  const snapshot = {id:'11111111-1111-4111-8111-111111111111',version:'1',
    actorId:'u1',storeCode:'S001',createdAt:1000,expiresAt:604801000,
    articles:[{id:'g1',sourceVersion:'a'.repeat(64),
      sourceCells:['g1','a'.repeat(64),'S001','Batch : 29-11-2026','001','', '1']}],
    tpSlocs:[{id:'tp',label:'TP',kind:'TP'}],reasons:[{id:'r',label:'Umum',kind:'GENERAL'}]}
  const client = {
    async set(...args) { calls.push(args); return 'OK' },
    async get() { return JSON.stringify(snapshot) },
  }
  const store = createFeedbackImportStore({client,namespace:'test',now:()=>1000})
  await store.createExport(snapshot)
  assert.deepEqual(calls[0][2],{condition:'NX',expiration:{type:'EXAT',value:604801}})
  assert.deepEqual(await store.getExport(snapshot.id),snapshot)
  assert.equal(calls.length,1)
})
```

Add imports node:test/assert and factory. Run `node --test test/feedback-import-store.test.js`, expect missing export.
- [x] **Step 2: Implement store per §1.5.** JSON roundtrip only after shape/size checks; corrupt JSON/malformed arrays ->503; `getExport` returns null on absent or expired (route can't distinguish absent owner); preview expiry constrained service-side by export expiry. `getPreview` null on absent/expired. Redis errors never swallowed. Methods do not perform authorization themselves; service checks actor/store after lookup.
- [x] **Step 3: Add/run negative tests.** SET null collision; Redis throw; raw object instead of string; invalid JSON; duplicate article; mismatched sourceCells[0]/id or [1]/version or [2]/store; preview unknown/malformed body; size 512KiB+1; expiry at `now()`; reads don't SET. Run `node --test test/feedback-import-store.test.js` expected all pass.
- [x] **Step 4: Scoped review/checkpoint.** Register test, `git diff --check`; optional authorized commit `feat: store offline feedback snapshots`.

## Task 3: XLSX generation, safe parsing worker, and correction round-trip

**Files:** Create `backend/src/feedback-workbook.js`, `backend/src/feedback-workbook-worker.js`, `backend/test/feedback-import-workbook.test.js`; update backend test script.

**Interfaces:** `buildFeedbackWorkbook(snapshot, {rows=[], issues=[]}={}) -> Promise<Buffer>`; rows are safe decoded workbook row records `{excelRow:number,cells:string[],articleId:string}`. `parseFeedbackWorkbook(buffer) -> Promise<{metadata:{templateVersion:string,exportId:string},headers:string[],rows:Array<{excelRow:number,cells:string[],articleId:string}>,issues:ImportIssue[]}>`. Parse function spawns worker; worker imports internal `decodeFeedbackWorkbook` from workbook module; no recursive worker spawn. Structural issues are returned for report; unsafe ZIP/unreadable workbook throws INVALID_WORKBOOK. Generator never loads uploaded workbook as base.

- [ ] **Step 1: Write failing roundtrip test.** Fixture snapshot copied from Task 2 test; add full master fixture containing TP/NOT_TP and four reason kinds for business tests (store fixture itself need not impose required master kinds).

```js
test('generated workbook has dropdowns and preserves zero-leading text', async () => {
  const bytes = await buildFeedbackWorkbook(snapshot)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(bytes)
  const sheet = wb.getWorksheet('Feedback')
  assert.equal(sheet.getCell('E2').value,'001')
  assert.equal(sheet.getCell('E2').numFmt,'@')
  assert.deepEqual(sheet.getCell('H2').dataValidation.formulae,['TP_OPTIONS'])
  assert.equal(sheet.getCell('H2').dataValidation.errorStyle,'stop')
  assert.equal(sheet.getCell('K2').dataValidation.type,'list')
  assert.equal(sheet.getCell('A2').protection.locked,true)
  assert.equal(sheet.getCell('H2').protection.locked,false)
  assert.equal(wb.getWorksheet('Referensi').state,'veryHidden')
  const parsed = await parseFeedbackWorkbook(bytes)
  assert.equal(parsed.metadata.exportId,snapshot.id)
  assert.equal(parsed.rows[0].cells[4],'001')
})
```

Use `import ExcelJS from 'exceljs'`, node:test/assert; import module exports. Run focused test expected module missing.
- [ ] **Step 2: Build workbook per §1.2 using documented ExcelJS API.** `new ExcelJS.Workbook`, `addWorksheet`, `getRow(1).values`, `definedNames.add`, `worksheet.protect`, `await workbook.xlsx.writeBuffer()`. All emitted cell values strings, protection `locked` explicit. Never turn `=`, `+`, `-`, `@` user text into formula objects. Set XML-safe Unicode policy: reject XML-invalid controls in input with INVALID_CELL_TYPE; preserve allowed tab/LF/CR. Report formula as literal prefixed text. Implement rows+issues merge by ID and correction exceptions §1.4 without guessing column positions on invalid headers.
- [ ] **Step 3: Implement bounded parser worker.** Parent runs at most one active worker/proc; another request -> FILE_PROCESSING_BUSY Retry-After 5. Worker created with `new Worker(new URL('./feedback-workbook-worker.js', import.meta.url), {workerData:{buffer},resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:16}})`. `setTimeout` 15s, terminate on timeout/abort/error; clear timer and active slot in finally. Structured clone buffer <=2MiB; no disk extraction. Worker entry sends success/error DTO, never credentials/stack. Generation small bounded workbook remains main process; parse ZIP only worker.

Preflight with `yauzl.fromBuffer(buffer,{lazyEntries:true,validateEntrySizes:true,strictFileNames:true},callback)`: max 256 entries, sum advertised and **actual streamed** bytes <=16MiB, <=4MiB per entry, sequential stream, deadline 5s. Reject encryption, duplicate paths, absolute/parent path, ZIP64, unsupported compression (only 0/8), macros (`vbaProject.bin`), embedded objects (`xl/embeddings/`), `xl/externalLinks/`, media/ActiveX. Reject `.rels` `TargetMode="External"` case-insensitive with whitespace/quote variants; XML DTD/entity declarations forbidden before ExcelJS sees XML. Required entries `[Content_Types].xml`, `xl/workbook.xml`; reject non-XLSX content types and macro-enabled MIME in content types. Close streams/ZIP on first limit/error. ExcelJS parses the **same Buffer** preflighted. Never rely solely on ZIP central-directory sizes. Do not reject legal relative relationship targets used by generated XLSX.

- [ ] **Step 4: Decode Feedback/Metadata only.** Validate dimensions before row loop (max rows 202 including malicious duplicate rows; max Feedback 16 columns, plus extra-cell issue within bounds; larger shapes -> INVALID_WORKBOOK). Hard cap total decoded cells across workbook 50,000 and metadata 2x2. Iterate bounded rows, never use malicious sparse worksheet dimension to allocate enormous arrays. Reject complex cell types and merged/hidden data per §1.2. Unknown headers/metadata -> structured issues; unreadable ZIP -> safe error. Imported validation rules/styles are not trusted.
- [ ] **Step 5: Add adversarial and correction tests.** Generate XLSX in tests, no binary fixtures committed: report roundtrip extra column, dropdown preserved; reorder; duplicate/missing ID; source edit; pasted TP label; numeric SKU/docs; numeric Qty; formula/hyperlink/rich text; extra sheet; header reorder/duplicate; unsafe controls; malicious ZIP duplicated names/size limits/macro/external links; worker timeout/exit; concurrency busy; malformed/non-ZIP. Verify workers terminate and main request slot released after every failure. Run `node --test test/feedback-import-workbook.test.js` all pass; inspect emitted ZIP XML includes errorStyle stop and string cells.
- [ ] **Step 6: Scoped review/checkpoint.** Register tests; optional authorized commit `feat: add validated feedback workbooks`. Document no claim desktop Excel compatibility until Task 9 manual UAT.

## Task 4: Generalize existing writer to one atomic multi-article commit

**Files:** Modify `backend/src/feedback-writer.js`, `backend/src/redis.js`, `backend/test/feedback-writer.test.js`, `backend/test/redis-unit.test.js`.

**Interfaces:** Existing `commit(preparePlan)` and its return object must remain identical. Add `commitMany({operationId, preparePlans, inspectCommitted})`; `preparePlans({operationId}) -> Promise<SinglePlan[]>`, using exact current plan fields and per-article operation IDs `${operationId}:${index}`. `inspectCommitted({tables,entries}) -> Promise<null|{feedbacks:Array,articleCount:number}>` provided by import service, called under gate before preparing to detect replay. Result `{operationId,state:'COMMITTED',feedbacks,fetchedAt,businessTimezone}`. Export read-only writer `inspectMany({snapshot})` for status with exact checks below; returns NOT_COMMITTED/COMMITTED/UNCONFIRMED + counts. `writers.owner() -> Promise<string|null>` reads existing writer key, strict and fail-closed; no release/unlock API.

- [ ] **Step 1: Extend fake Sheets tests with two article plans.** Copy single-plan fixture into independent group/source rows (not aliases); track batchUpdate calls and mutation effects.

```js
test('commitMany writes both groups in exactly one business batch', async () => {
  const h = createBatchHarness() // define helper in this test file using existing fake Sheets
  const result = await h.writer.commitMany({
    operationId:h.exportId,
    inspectCommitted:async()=>null,
    preparePlans:async()=>h.plans,
  })
  assert.equal(result.feedbacks.length,2)
  assert.equal(h.businessCalls.length,1)
  assert.equal(h.preparedCalls.length,1)
  assert.equal(h.inputRows.length,3) // header + 2
  assert(h.auditRows.slice(1).every(row => row[9] === 'COMMITTED'))
})
test('bad second plan never appends journal or business data', async () => {
  const h = createBatchHarness()
  h.plans[1].inputCells = ['invalid']
  await assert.rejects(h.writer.commitMany({operationId:h.exportId,
    inspectCommitted:async()=>null,preparePlans:async()=>h.plans}))
  assert.equal(h.preparedCalls.length,0)
  assert.equal(h.businessCalls.length,0)
})
```

`createBatchHarness()` must be actual test helper created here using current fake API; expose exportId/plans/writer/inputRows/auditRows/preparedCalls/businessCalls. Do not add fake helper to production. Run writer tests, new cases fail missing commitMany.
- [ ] **Step 2: Add `writers.owner` plus unit test.** `client.get(writerKey())`, null or nonblank string only; error ->503. Existing acquire no TTL and compare-owner release unchanged. Use same writer namespace as single submit.
- [ ] **Step 3: Refactor internal writer execution, not separate locking infrastructure.** Validate all plans before journal writes; max100 groups/max500 distinct Data rows, unique groupId/sourceIds/rowIndexes across plans, same actor/pic/createdAt; reject serialized business request JSON >1 MiB with BATCH_LIMIT_EXCEEDED **before PREPARED**. Keep current plan validator but call with matching per-item expected ID. `commit` wraps shared engine for exactly one plan and maps response back to original `feedback`/auditRowIndex0. Preserve legacy plain UUID operationId for single submit; don't change existing audit rows.

Acquire global gate once. Read/validate journal; existing unresolved entries freeze gate. For valid import replay, inspect/read all tables before preparing and return exact committed results, release owned gate. For normal batch, fresh validation callback builds all plans. On any callback/limit error release gate (no writes started).

Append N PREPARED audit rows in one preparatory batch. Read journal once; verify exact expected operation ID set and all fields for every PREPARED sibling; other PREPARED not in expected set/duplicate IDs -> WRITE_UNCONFIRMED. Build **one** business requests array: N Input append requests, 2 status requests per source row, N audit COMMITTED cell updates. Send one batch with `retry:false`. No batches/chunks in loop. Batch preparation is journal-only; it must not alter Input/Data.

Read Data/Input/Audit once after apply/transport error. Generalize `verifyAuditEntryReadBack`: allow expected sibling operation IDs, still forbid foreign unresolved rows. Verify all 20 Input cells, exact source IDs, sourceVersion after Done/NO, exact audit content and state for **every** plan. Any mismatch/partial/read failure leaves gate held and throws WRITE_UNCONFIRMED. Only exact full confirmation releases gate and returns success. No compensation/delete on ambiguity.
- [ ] **Step 4: Implement inspection/replay checks.** Operation IDs derive snapshot order; require exact N journal matches (actor, group, original version and source ID set), Input 20 cells exactly equal audited inputCells, Data versions equal version computed from original snapshot version cannot be calculated from hash alone: use fresh group rows plus audit.sourceIds and audit.inputCells, require sourceVersion of current rows after reverting statuses to Not Done/blank equals snapshot sourceVersion, current statuses Done/NO, current source IDs match audit. Use same reconstruction in single check helper, not trust summary status alone. Audit payloadHash must match normalized reconstructed persisted draft when preview still exists; if preview expired, exact audited cells+source membership prove prior export commit, not a new write. Unexpected extra prefix operation ID or partial group -> UNCONFIRMED.

Status reads do not acquire/release gate and do not write; `owner()` equal exportId with zero audit ->UNCONFIRMED; any read error propagate503 (UI remains locked). `inspectCommitted` must run before journal clean check only for **fully verified COMMITTED** export; foreign unresolved audit still blocks new writes. If gate already held by same export, confirm returns WRITE_UNCONFIRMED; another owner ->WRITE_BUSY. Never adopt/release another operation's gate.
- [ ] **Step 5: Run failure matrix and old tests.** `node --test test/feedback-writer.test.js test/redis-unit.test.js`. Add actual tests: invalid final subrequest fake atomic rejection; timeout applied both ->success; timeout unapplied ->held gate; PREPARED append timeout; readback mismatch one group; one audit left PREPARED; reordering Sheets rows; duplicate group/source row; same export two concurrent confirms; batch vs online shared gate; request >1MiB fails before journal; 100/500 boundary. All preexisting writer tests must pass unchanged, not be deleted/relaxed.
- [ ] **Step 6: Scoped review/checkpoint.** Optional authorized commit `feat: commit feedback files atomically`. Gate production unchanged.

## Task 5: Export, validate, confirm and status services

**Files:** Create `backend/src/feedback-import.js`, `backend/test/feedback-import-service.test.js`; register backend test.

**Interfaces:** `createFeedbackImportService({loadFreshBucketSource,loadFreshFeedbackOptions,store,writer,invalidateBucketCache,now=Date.now,randomId=randomUUID})` returns `exportFile(principal,{q,batch})`, `validateFile(principal,exportId,buffer)`, `confirm(principal,exportId,{previewId})`, `status(principal,exportId)`. File result `{kind:'file',buffer,exportId,expiresAt,correction:boolean}`; preview `{kind:'preview',value:...§1.4}`; receipt `{kind:'committed',value:...§1.4}`. Inject workbook functions optionally as `workbooks={buildFeedbackWorkbook,parseFeedbackWorkbook}` to keep unit tests small; default real functions. Domain-invalid returns correction, infra/auth faults throw.

- [x] **Step 1: Write failing all-or-nothing tests with fake store/writer counters.**

```js
test('one invalid row rejects all and does not enter writer', async () => {
  const h = createImportHarness()
  h.decoded.rows[1].cells[7] = 'TP di luar master'
  const result = await h.service.validateFile(h.principal,h.snapshot.id,Buffer.from('fixture'))
  assert.equal(result.kind,'file')
  assert.equal(result.correction,true)
  assert.equal(h.writerCalls,0)
  assert.equal(h.previews.size,0)
  assert(h.reportIssues.some(i => i.column === 'TP/SLoc' && i.code === 'NOT_IN_MASTER'))
})
test('confirm rechecks all rows inside writer gate', async () => {
  const h = createImportHarness()
  const validated = await h.service.validateFile(h.principal,h.snapshot.id,Buffer.from('fixture'))
  h.changeSecondSourceVersion()
  const result = await h.service.confirm(h.principal,h.snapshot.id,
    {previewId:validated.value.previewId})
  assert.equal(result.kind,'file')
  assert.equal(h.businessWrites,0)
  assert(h.reportIssues.some(i => i.code === 'SOURCE_CHANGED'))
})
```

Define `createImportHarness` here with two independent source groups copied from current `bucket-fixtures.js` format, Map store, real validators/group builder and fake workbooks; fake writer invokes callback inside tracked acquired section and only increments businessWrites after callback resolves plans. Run focused test, expect missing service.
- [x] **Step 2: Implement export.** Validate actor/store/q/batch exact JSON shape; load fresh source/options in parallel. Use buildStoreGroups filtered store; deterministic batch desc/SKU asc/ID asc same list code and substring q semantics existing `createArticleService.list`; reuse pure existing filter helper if extracting, not list API pagination loop. Keep only PENDING matching q/batch; zero ->NO_PENDING_ARTICLES; count>100 or sum source rows>500 ->EXPORT_LIMIT_EXCEEDED no truncation. Build seven trusted strings and snapshot/options, expiry fixed, store snapshot before returning XLSX. Explicitly no source writes or download status mutation.
- [x] **Step 3: Implement validate.** Owner lookup before parse; reject expired/foreign. Parse worker, compare metadata to route/snapshot, headers/source exact. Collect all membership/source/field errors; load fresh source/options once, compare current statuses/sourceVersion and master label+ID+kind for selected values. For changed master return MASTER_CHANGED (don't silently remap). Unknown user values NOT_IN_MASTER. Call online validator on every potentially valid row. Any issues ->fresh correction workbook, no preview and no writer. All valid ->store canonical normalized ImportDraftRows and digest, expiresAt min(now+900s, export expiry), return preview count and trusted summary (not caller data). Never save uploaded workbook bytes.
- [x] **Step 4: Implement confirm.** Owner/snapshot first; inspect verified committed export before requiring preview to return receipt on replay. Fetch preview; require exact actor/store/export, unexpired, digest recomputed. Enter commitMany once; fresh source/options inside gate, repeat **all** checks using snapshot and preview rows. Callback validation failure throws private `ImportValidationError` carrying issues+safe rows; writer releases gate before PREPARED; service catches and returns correction. Other faults propagate. Build all plans with `buildInputCells`, common createdAt from `formatFeedbackCreatedAt`, principal.nik, payloadHash fixed normalized JSON key order, and current row indexes (never snapshot row indexes). On success invalidate cache once. Cache invalidation failure must not turn proven commit into failed write; use existing best-effort cache, record sanitized failure only if needed. Return exact receipt.
- [x] **Step 5: Implement status via owner lookup and writer.inspectMany.** No use of cached article list as proof. UI may only clear ambiguity on COMMITTED proof or operator resolution, not NOT_COMMITTED alone after uncertain POST. Do not add public retry/unlock endpoint.
- [x] **Step 6: Run service matrix.** Include wrong actor same store, wrong store same actor, changed master, stale source at validate/confirm, deleted/duplicate/unknown member, all-empty draft, label alias/case typo, all reason branches, expired export/preview, Redis down, 100/101 groups, 500/501 source rows, replay with expired preview (live snapshot), partial audit, online submit between validate/confirm. `node --test test/feedback-import-service.test.js`; expected all pass. Optional authorized commit `feat: orchestrate offline feedback import`.

## Task 6: Binary HTTP routes and production wiring

**Files:** Create `backend/src/feedback-import-routes.js`, `backend/test/feedback-import-http.test.js`; modify `backend/src/{app,server,errors}.js`, backend package test script.

**Interfaces:** `createFeedbackImportRouter({config,auth,limiter,feedbackImport}) -> express.Router`; mounted on `/api/v1/feedback-exports`. `createApp` gains optional `feedbackImport`; absent ->503 for these routes without breaking old callers. Use existing createRequireStore; no second token parser.

- [ ] **Step 1: Write failing HTTP test.** Reuse existing HTTP test setup with fake auth/limiter and real fetch:

```js
test('422 returns correction XLSX, never JSON success', async () => {
  const bytes = Buffer.from('safe fixture response')
  const h = await startImportApp({validateFile:async()=>({kind:'file',buffer:bytes,
    exportId:exportId,correction:true})})
  try {
    const response = await fetch(`${h.url}/api/v1/feedback-exports/${exportId}/validate`,{
      method:'POST',headers:{Authorization:`Bearer ${h.token}`,'Content-Type':XLSX_MIME},
      body:Buffer.from('request fixture'),
    })
    assert.equal(response.status,422)
    assert.equal(response.headers.get('x-feedback-result'),'rejected')
    assert.equal(response.headers.get('cache-control'),'no-store')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)
  } finally { await h.close() }
})
```

Define startImportApp using current HTTP helpers, return url/token/close; exportId valid UUID fixture, import MIME. No Google/Redis network. Run focused test expect404 before route exists.
- [ ] **Step 2: Implement router.** Middleware order global IP -> requireStore -> reject query/UUID/content type -> account/store file limits -> route-specific parser (`express.raw({type:XLSX_MIME,limit:IMPORT_LIMITS.uploadBytes})` for validate, existing-limit strict JSON for others) -> shape/service -> binary/JSON response. Set Retry-After on429. Don't install raw parser globally. Reject empty body and wrong content type with400. No multipart/Multer needed. Binary uses `res.status(201|422).type(XLSX_MIME).set(...).send(buffer)`; filenames only UUID controlled by server. Never echo uploaded filename in headers.
- [ ] **Step 3: Wire server.** Instantiate import store with existing redisClient/config.namespace, writer same feedbackWriter instance, fresh loaders existing, invalidate callback existing. Pass feedbackImport into createApp. Add CORS exposed headers §1.4, don't modify origin allowlist. Add public faults exact statuses. No new env or changes .env real.
- [ ] **Step 4: Run HTTP regression.** Tests auth before parsing, 401/403/404 isolation, malformed UUID/query/JSON extra key, 413 max+1, MIME mismatch, 422 workbook, expiry, CORS exposed headers and no-store errors, 429 before raw parse, service503, malformed ZIP safe JSON, confirm replay200 no append, same export concurrently. `node --test test/feedback-import-http.test.js test/http.test.js test/feedback-http.test.js`; then `npm test`. Optional authorized commit `feat: expose offline feedback endpoints`.

## Task 7: Authenticated binary client and strict response parsers

**Files:** Modify `frontend/src/auth/session.ts`, `frontend/src/auth/auth-provider.tsx`, `frontend/test/session.test.ts`; create `frontend/src/feedback/import-api.ts`, `frontend/test/feedback-import.test.ts`; register frontend script.

**Interfaces:** Add SessionClient/useAuth methods:

```ts
type FeedbackFileResponse = {
  status: 200 | 201 | 422
  blob: Blob | null
  value: unknown
  exportId: string | null
  expiresAt: number | null
}
// Export FeedbackFileResponse from session.ts.
feedbackFile(path: string, body: unknown | Blob, signal?: AbortSignal): Promise<FeedbackFileResponse>
feedbackFileStatus(exportId: string, signal?: AbortSignal): Promise<unknown>
```

`feedbackFile` POST allowlist only `/feedback-exports`, `/feedback-exports/<uuid>/validate`, `/feedback-exports/<uuid>/confirm`; no query/hash. `feedbackFileStatus` builds exact GET path internally. Existing get/post allowlists stay unchanged. import-api exports `parseExportFile`, `parseImportPreview`, `parseImportReceipt`, `parseImportStatus`, `downloadFeedbackBlob`, `importUiPolicy` with signatures consuming above response/unknown; parsers throw SessionError INVALID_RESPONSE502. Policy `(state, event) -> nextState` uses string union states in Task8; events `VALIDATION_REJECTED`, `VALIDATION_OK`, `CONFIRM_STARTED`, `CONFIRM_OK`, `CONFIRM_REJECTED`, `CONFIRM_UNCERTAIN`, `STATUS_COMMITTED`, `STATUS_OTHER`, `RESET`.

- [x] **Step 1: Write failing transport tests.** Extend current mocked fetch tests: validate gets Blob body unchanged/XLSX MIME, bearer closure present, credentials omit/no-store; 422 XLSX resolves not SessionError; 422 JSON throws proper public error; HTML200/JSON201/binary200 wrong endpoint ->INVALID_RESPONSE. Abort/logout generation race and late401 tests same semantics existing. Example parser regression:

```ts
test('preview rejects count mismatch and duplicate IDs', () => {
  assert.throws(() => parseImportPreview({exportId,previewId,expiresAt:Date.now()+900000,
    articleCount:2,articles:[{id:'g',sku:'001',batch:'Batch : 29-11-2026'},
      {id:'g',sku:'002',batch:'Batch : 29-11-2026'}]}),SessionError)
})
```

Define valid UUID constants and imports. `node --test test/session.test.ts test/feedback-import.test.ts` from frontend, expect missing methods/module.
- [x] **Step 2: Implement within session closure.** Reuse token/generation/current expiry/error cleanup machinery; 60s local controller for offline requests only, external abort support, never retry. 201 requires XLSX Blob plus UUID header and finite expiry; 422 requires XLSX and rejection header; validate200/confirm200 JSON parsed through domain parser. 401/403 clear current-generation session as existing; timeout/network on confirm maps ambiguous existing SessionError semantics. Do not expose token to import-api or component. Avoid declaring timeout means no writes.
- [x] **Step 3: Implement parsers/download helper.** Check exact expected data types/status/UUID/max100/count consistency and strip extras; `COMMITTED` requires committedCount===articleCount>0. Download helper uses `URL.createObjectURL`, temporary `<a download>` with filename generated from export ID; append/click/remove, revoke after click deferred timer (not immediately before browser consumes URL); revoke all remaining URLs on dialog cleanup. Accept Blob MIME exact, max output8MiB; no remote filename/HTML. No base64 or localStorage file content. Test helper through small injected DOM/URL port or browser UAT; don't add jsdom solely for helper.
- [x] **Step 4: Run client tests.** Include truncated blob, stale response after logout/login, invalid header UUID, wrong export ID preview, negative expiresAt/count, mismatched receipt, known error429 Retry-After, status GET only, no token in URL. `npm run test:auth`, `npm run test:feedback-import`, `npm run build`, `npm run lint`. Optional authorized commit `feat: add authenticated feedback file client`.

## Task 8: shadcn export/import dialog and correction UX

**Files:** Create `frontend/src/feedback/feedback-import-dialog.tsx`; modify `frontend/src/articles/{articles-page,article-list}.tsx`, `frontend/src/feedback/import-api.ts`, `frontend/test/feedback-import.test.ts`.

**Interfaces:** `FeedbackImportDialog({q,batch,onCommitted,onAmbiguityChange}: {q:string;batch:string;onCommitted:()=>void;onAmbiguityChange:(busy:boolean,articleIds:string[])=>void})` trigger rendered in list toolbar. `ArticleList` accepts optional `actions:ReactNode`, rendered alongside existing filter actions. Parent passes current committed search/filter (not unsubmitted search draft), callback refetches list+clears detail/options cache as existing Refresh. State machine:

`idle | exporting | ready | validating | rejected | preview | confirming | committed | uncertain`.

Local refs synchronous in-flight prevent duplicate click; operation generation ignores stale response. `exportId` bound only to file exported in this dialog, survives closing/reopening same mounted dialog; no arbitrary typing UUID. To upload from prior session, user can select XLSX only if app has retained last exportId in sessionStorage keyed actor/store; retain **only UUID and expiry** (no workbook/feedback/token copy). On logout/identity change clear that entry; validate ownership server-side. UI label `Upload file export terakhir`; multiple simultaneous exports not supported v1. New export replaces prior local pointer after explicit warning if active preview/unsaved correction. Old snapshot remains server-valid but requires operator/reexport if no pointer. This ceiling must appear as `ponytail:` comment near storage key: latest export only; add export history only on approved need.

- [x] **Step 1: Read frontend docs before editing.** Used skill shadcn and MCP shadcn audit/component docs; `docs/llms.txt`, current components.json and existing Dialog/Field/Input/Alert/Spinner/Button. Ran `npx shadcn@latest info --json` and `npx shadcn@latest docs dialog input field button alert table`; fetched Dialog Base UI docs. Existing primitives suffice; no add/overwrite/global restyle.
- [x] **Step 2: Add policy tests for critical states.** Added status inconclusive and rejection regressions; import client suite passes 21/21.

```ts
test('uncertain confirmation remains locked on inconclusive status', () => {
  assert.equal(importUiPolicy('confirming','CONFIRM_UNCERTAIN'),'uncertain')
  assert.equal(importUiPolicy('uncertain','STATUS_OTHER'),'uncertain')
  assert.equal(importUiPolicy('uncertain','RESET'),'uncertain')
  assert.equal(importUiPolicy('uncertain','STATUS_COMMITTED'),'committed')
})
test('rejection never enters success state', () => {
  assert.equal(importUiPolicy('validating','VALIDATION_REJECTED'),'rejected')
  assert.equal(importUiPolicy('confirming','CONFIRM_REJECTED'),'rejected')
})
```

Policy already implemented in Task 7; verified no implicit uncertain unlock. Other transitions follow contract; uncertain unlock requires verified COMMITTED.
- [x] **Step 3: Build Dialog composition.** Added shadcn Dialog, labeled XLSX input, rounded action buttons, export/validate/correct/preview/confirm/status paths, convenience extension/2MiB checks, and accessible preview table. Export uses current committed q/batch and explicit PENDING scope; choosing file never uploads automatically.

On 422 keep Blob+filename and attempt download **once per response**, outside render/effect StrictMode (in async user handler). Show Alert destructive `Seluruh file ditolak. Belum ada feedback disimpan.` and fallback download button; preserve upload selection for correction instructions but invalidate preview. On confirm422 same behavior (writer guarantees no writes before validation rejection). Errors400/413 instruct use original/reduce size, no fake correction. Preview displays count + compact existing Table id/SKU/batch and statement all saved together; confirm explicit click only. No success toast before parseImportReceipt verifies count.

Pending disables conflicting export/upload/confirm/close; set onAmbiguityChange true for confirming/uncertain, false only verified committed or safe prewrite failure. On uncertain Alert warning `Hasil belum terkonfirmasi. Jangan upload atau kirim ulang. Periksa hasil atau hubungi operator.`; only `Periksa Hasil` GET available, no retry POST. status503/NOT_COMMITTED/UNCONFIRMED never unlocks uncertain. Store uncertain export UUID in sessionStorage separate flag so reload/new mount cannot offer confirm for same export; owner-scoped restore must GET status, not POST. Don't treat sessionStorage as auth or proof. On session clear remove private blobs, but keep operator-visible ambiguity context only if identity same and allowed by existing logout policy; authenticated same actor pointer restores conservative lock.

- [x] **Step 4: Wire parent guards.** Navigation/logout/refresh blocked during confirm. Uncertain allows read-only navigation but globally blocks online form submits; member IDs also tracked. Reload restores conservative lock, status GET only; proven commit clears lock/cache and refreshes list. Auth expiry/logout cleanup unchanged.
- [x] **Step 5: Automated/accessibility checks.** Status live region, Alert, file label/focus, preview heading focus, scrollable Dialog/table; buttons rounded-full. MCP audit, tests, lint/build pass. Manual browser keyboard and responsive 360/768/1280 remain Task 9.

## Task 9: End-to-end rejection/atomicity checks, manual UAT and handoff

**Files:** Extend backend import HTTP/workbook/writer tests, frontend import tests; modify `docs/UAT.md`, `docs/MEMORY.md`.

**Interfaces:** Existing production contracts unchanged except new offline endpoints/methods; no production writes without separate operator approval.

- [ ] **Step 1: Add real workbook + real service + fake Sheets HTTP integration.** Export binary through HTTP, load with ExcelJS, fill all rows valid except final `TP/SLoc='asing'`, upload. Assert422 readable report, final P includes TP error, first valid row input preserved, Input/Data unchanged, no PREPARED journal. Fix in correction XLSX, upload ->200 preview, confirm ->200, assert exactly one business batch and N commits. Upload again/confirm same export ->no additional Input; receipt same completed count. Separate case change source between preview/confirm ->422 report and zero writes. Test 99 valid+1 invalid explicitly.
- [ ] **Step 2: Run narrow and full automated checks with actual output recorded.**

```bash
# backend working directory
npm test
npm audit --omit=dev
# frontend working directory
npm run test:auth
npm run test:articles
npm run test:feedback
npm run test:feedback-import
npm run lint
npm run build
# repository root
git diff --check
git status --short
git branch --show-current
```

Run Redis integration `npm run test:redis` only if approved test Redis available, never production fallback; add store TTL/owner read integration in existing `backend/test/redis.test.js` for this gate. Record skipped checks and reason; never report skipped as pass.
- [x] **Step 3: Manual Excel/browser UAT, record NOT RUN until performed.** Added EXL01–EXL13 to `docs/UAT.md`; all remain NOT RUN pending actual manual execution. Added UAT rows:

| ID | Action | Expected |
|---|---|---|
| EXL01 | Export two pending articles with SKU/doc zero prefix, open Excel desktop | dropdown H/K works, source locked, text preserved |
| EXL02 | Type unknown TP, then paste unknown TP bypassing validation | typing Stop; pasted value rejected whole file at server |
| EXL03 | NOT_TP blank/foreign reason; each SOLD/PREVIOUS_TP/OTHER/GENERAL branch | correct per-column issues; zero saved |
| EXL04 | Fix correction workbook and re-upload | dropdown retained, prior safe inputs retained, validation passes |
| EXL05 | Sort rows / delete row / add duplicate / edit source/header/metadata | sort accepted, tamper/membership rejected |
| EXL06 | One hundred rows, last invalid | entire file rejected; no business or journal writes |
| EXL07 | All valid then confirm twice / online submit during preview | one batch, no duplicates; stale preview rejects all |
| EXL08 | Lose network during confirm, reload, inspect status | no auto POST, conservative lock, COMMITTED unlock only |
| EXL09 | Export expires, preview expires, Redis evicts snapshot | explicit reexport/revalidate, no metadata trust |
| EXL10 | Published Google Sites iframe auto-download blocked | manual download works, no claim download succeeded |
| EXL11 | Keyboard, screenreader labels, 360/768/1280, close pending | focus/scroll correct, no accidental duplicate request |
| EXL12 | Staging 100 articles/500 rows at container384MiB, malicious ZIP/timeout | memory bounded, limits reject, server remains healthy |
| EXL13 | Two API instances shared Redis, batch vs online | single writer, no partial write; no gate TTL auto-unlock |

Excel desktop is required support target. LibreOffice smoke test useful; Google Sheets import and Excel web validation compatibility are not promised until separately tested. Don't claim cross-client support from node roundtrip alone.
- [ ] **Step 4: Operator gate on approved staging copy only.** Verify 10 audit headers unchanged, formula/AppSheet single-writer coordination, Input literal columns, one atomic business call, readback recovery timeout-applied/unapplied. Exercise manual recovery using existing runbook; no public unlock/rollback implementation. If single-writer cannot be guaranteed, mark release blocked, don't claim transaction safety against external writers.
- [ ] **Step 5: Self-review and update memory.** Verify branch, diff scope, no secrets/generated workbook committed, tests and failures, limits, latest-export ceiling, no worktree, remaining UAT/gates. Mark code completed only when automated checks pass, release partial until manual gates pass. Optional owner-authorized commit `test: verify offline feedback import`; no automatic merge/push.

## Documentation consulted for this plan

- Repository `docs/MEMORY.md`, `docs/llms.txt`, manifests and actual feedback/source/writer/router/session implementations.
- Context7 `/exceljs/exceljs`: named ranges/list validation, buffer read/write; official source https://github.com/exceljs/exceljs/blob/master/README.md . Registry confirmed `exceljs@4.4.0` exists; not installed by this planning task.
- Context7 `/thejoshwolfe/yauzl`: lazyEntries, validateEntrySizes, sequential decompression and cleanup; official source https://github.com/thejoshwolfe/yauzl/blob/master/README.md . Registry version `3.4.0` confirmed; not installed by this planning task.
- MCP shadcn audit checklist consulted. Agent must refresh actual component docs before frontend implementation, not assume Radix from introductory llms text.
- Existing Sheets atomic writer implementation inspected; executors must verify official Sheets `spreadsheets.batchUpdate` atomicity/limits and current installed googleapis/gaxios `retry:false` behavior before Task4. Atomic request application does not provide AppSheet compare-and-swap isolation.

## Plan self-review

- Coverage: branch Task1; snapshot Task2; Excel dropdown/protection/correction/ZIP Task3; all-or-nothing and replay Task4; source/master/owner validation Task5; binary/security Task6; session transport Task7; download/fallback/accessibility/uncertainty Task8; regression/UAT/recovery Task9.
- No implementation executed by writing this plan. No package install, branch change, app test, commit, push, production access or worktree performed in planning session.
- Exact limits are explicit v1 design choices. If owner changes semantics (subset upload, cross-PIC sharing, export history, larger batch), revise spec/contract and tests first; do not silently extend behavior.
