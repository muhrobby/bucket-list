# Offline Feedback Excel Progresif Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` for inline execution or `subagent-driven-development` if the owner explicitly chooses delegation. Track steps with checkboxes. Do not create a git worktree.

**Goal:** Unduh seluruh artikel toko dalam satu aksi, simpan feedback valid secara bertahap, dan tampilkan progres toko lintas batch di atas Daftar Artikel Toko.

**Architecture:** Ekspor progresif mengambil satu snapshot toko dan membagi file besar tanpa memotong daftar. Upload membentuk preview untuk satu putaran simpan; writer existing menyimpan kelompok yang dikonfirmasi secara atomik, dan file lanjutan hanya membawa pekerjaan tersisa. Empat kartu memakai agregat dari snapshot yang sama dengan daftar artikel.

**Tech Stack:** Node.js ESM, Express, Redis, Google Sheets, ExcelJS `4.4.0`, yauzl `3.4.0`, React/Vite/TypeScript, shadcn `base-luma`. JSZip `3.10.2` sudah ada di lockfile backend; deklarasikan langsung saat implementasi fitur ZIP.

**Spec:** Bagian “Kontrak perubahan” di plan ini adalah delta terhadap [desain Offline Feedback Excel v1](../specs/2026-11-29-offline-feedback-excel-design.md). [Plan v1](2026-11-29-offline-feedback-excel.md) tetap acuan untuk aturan field, audit, keamanan XLSX, dan recovery yang tidak direvisi di sini.

## Global Constraints

- Toko dari principal sesi; snapshot/file/operasi tetap terikat `actorId` dan `storeCode`. Jangan menerima toko dari upload, query, atau metadata Excel.
- Unit hitung dan unit simpan = kelompok toko–SKU–batch. SKU sama di dua batch = dua artikel; kejadian/nota dalam kelompok yang sama = satu artikel.
- Simpan hanya setelah konfirmasi eksplisit. Satu konfirmasi menjalankan paling banyak satu `spreadsheets.batchUpdate` bisnis, dengan global writer gate, audit `PREPARED`/`COMMITTED`, `retry:false`, dan read-back existing. `Input.Status Pengerjaan = Not Done`; seluruh Data sumber kelompok tersimpan menjadi `Done`/`NO`.
- Timeout/hasil tidak terbukti mengunci percobaan. Jangan auto-retry write, membuka lock dari hasil daftar artikel, atau menawarkan file lanjutan sebelum commit terbukti.
- Pertahankan proteksi sumber, dropdown master, format teks/nol awal, validasi online, batas ZIP/XLSX, TTL export 7 hari dan preview 15 menit. Tanpa nilai uang, perubahan tab/header audit, raw upload di Redis, atau akses baru lintas toko.
- Frontend: skill `shadcn`, MCP shadcn, `docs/llms.txt`; tetap `base-luma`, tombol `rounded-full`. Gunakan UI UX Pro Max pada kartu. Tanpa parser Excel/ZIP frontend.
- Jangan gunakan worktree, staging/produksi nyata, perubahan cabang, commit, atau push tanpa otorisasi. Gate koordinasi AppSheet dan recovery operator v1 tetap berlaku.

---

## Kontrak perubahan

### 1. Ekspor satu aksi, seluruh toko

- Tombol **Unduh Semua Artikel Toko** mengabaikan pencarian, filter batch/status, rekomendasi, dan pagination. Semua grup toko dari satu pembacaan fresh keluar tepat sekali. Urutan per sheet: batch terbaru, SKU, lalu ID, mengikuti `buildStoreGroups`.
- `PENDING` masuk sheet `Feedback` dan bisa diisi. `DONE`/`REVIEW` tetap ikut unduhan pada sheet terkunci `Status Artikel` (ID, Toko, Batch, SKU, Nama Artikel, Qty Incomplete, Status), tanpa input atau hak upload. Jika grup `PENDING` memiliki >500 baris Data sumber, ikut `Status Artikel` bertanda `Perlu penanganan operator`; tampilkan jumlahnya di dialog. Jangan pecah satu kelompok/ID lintas file atau mengubah statusnya. Semua `DONE`/`REVIEW`, atau semua grup perlu operator, tetap bisa diunduh tanpa fitur upload palsu. Toko 0 artikel: pesan `Belum ada artikel untuk diunduh`.
- Target awal **maks. 250 artikel tercantum per XLSX** (gabungan sheet); 150 dan 200 artikel muat dalam satu Excel bila batas byte terpenuhi. Di atas batas part, **satu ZIP berisi seluruh XLSX bernomor**. Setiap bagian yang bisa diedit punya ID snapshot sendiri dan dapat diunggah mandiri setelah diekstrak. Bagian baca-saja tidak punya snapshot upload. ZIP luar hanya hasil unduh, tidak diterima sebagai upload. Tidak membuat unduhan browser per bagian.
- Batas operasi awal, wajib diuji di staging: XLSX unduhan ulang-uploadable ≤2 MiB, ZIP luar ≤16 MiB, maksimal 40 bagian per paket, total JSON snapshot ≤8 MiB/paket dengan batas Redis existing 512 KiB per record. Bentuk bagian secara deterministik: jika >250 atau XLSX/snapshot tidak muat, belah bagian pada batas grup, coba lagi; jika satu grup tidak muat karena ukuran data, tampilkan eksplisit sebagai baca-saja untuk operator hanya bila data tetap bisa dimuat utuh dan aman, selain itu tolak paket secara eksplisit. Periksa paket dan seluruh snapshot sebelum mengirim `201`; cleanup best-effort hanya key yang baru dibuat oleh request jika persist gagal, dengan TTL existing sebagai fallback. Tidak boleh mengirim sebagian sebagai sukses. Satu job generasi aktif per proses; 429 `FILE_PROCESSING_BUSY` + Retry-After saat sibuk.
- Jika kapasitas paket terlampaui, `413 EXPORT_PACKAGE_TOO_LARGE`: `Paket toko melebihi ukuran unduhan. Hubungi operator untuk pembagian file.` Jumlah tak dibatasi 100, tetap ada batas kapasitas terukur. Jangan rilis untuk toko yang melebihi batas sampai ada unduhan lengkap dengan pemecahan lanjut atau jalur operator tervalidasi.

### 2. Upload bertahap dan koreksi

Pengguna memilih **file XLSX yang dikerjakan**, termasuk bagian berikutnya atau file asli yang disimpan dengan nama baru. Backend membaca metadata dari XLSX melalui worker terbatas, kemudian memeriksa snapshot dan owner. Aplikasi tidak mengunci upload ke pointer `exportId` terakhir. V1 tetap menerima file lama di endpoint lama; unggahan file v1 dari UI baru memakai alur lama sesuai § API.

| Kondisi v2 | Hasil |
|---|---|
| Header/metadata/sheet salah; ID asing, ganda, atau hilang; kolom sumber A:G berubah | Tolak seluruh upload sebelum preview, nol write. Beri koreksi struktur bila identitas dan data aman dipulihkan; bila tidak, instruksikan pakai template asli. Baris boleh diurutkan. Untuk progres, isi sebagian H:O dan biarkan baris lain tetap ada. |
| H:O seluruhnya kosong, tanpa issue tipe sel | `blankCount`: belum dikerjakan. Masuk file lanjutan tanpa tanda kesalahan. |
| H:O terisi sebagian/semua namun tidak valid | `invalidCount`: jangan simpan. File lanjutan mempertahankan teks H:O yang aman dan memberi alasan per baris di `Kesalahan`. Formula/hyperlink tidak diterbitkan kembali sebagai objek aktif. |
| Baris valid, sumber dan master sama, masih `PENDING` | Masuk kandidat simpan. Preview menampilkan artikel terpilih dan jumlah tersisa. |
| Sudah `DONE`, hilang, atau sekarang `REVIEW` | `skippedCount`: dikeluarkan dari upload lanjutan. Tampilkan jumlah dan alasan pada ringkasan/laporan; jangan dianggap valid tersimpan dari operasi ini. `REVIEW`/hilang perlu tindak lanjut operator bila data tidak konsisten. |
| `PENDING` dengan `sourceVersion`/master berubah | `invalidCount`: jangan simpan input lama. File lanjutan memakai sumber/master fresh dan menandai `Data sumber/pilihan berubah. Periksa ulang sebelum mengisi.` Simpan teks lama yang aman di `Kesalahan File` untuk referensi; kosongkan H:O baris terdampak agar perubahan data tidak disetujui diam-diam. |

- Untuk satu putaran, pilih kandidat menurut urutan snapshot maksimal **100 kelompok, 500 baris sumber dan 1 MiB body bisnis**. Saat batas berikutnya tidak muat, taruh kandidat itu dan kandidat setelahnya di `deferredCount`; pertahankan nilai aman sehingga dapat langsung divalidasi di putaran berikutnya. Grup yang sendirian sudah di luar batas diberi petunjuk operator supaya tidak berulang selamanya. Hitung ukuran request writer dengan fungsi pembentuk yang sama: preflight payload PREPARED dan business dengan ID sheet/index konservatif; writer tetap memeriksa ukuran serialisasi nyata sebelum PREPARED. Jika batas nyata tak cocok, gagal sebelum write, jangan mengurangi baris yang sudah disetujui diam-diam.
- `articleCount = readyCount + blankCount + invalidCount + deferredCount + skippedCount`. `remainingCount = blankCount + invalidCount + deferredCount` untuk anggota yang masih bisa ditindaklanjuti lewat Excel; laporkan `operatorCount` sebagai subset dari `skippedCount`. Contoh: 150 = 20 valid + 10 salah + 120 kosong. Preview 20, setelah konfirmasi simpan tepat 20 dan unduh XLSX isi 130. Jika 150 valid, simpan 100 setelah konfirmasi dan unduh 50 dengan input tetap terisi, untuk konfirmasi berikutnya. Jika 0 valid tetapi ada sisa, kirim file lanjutan tanpa write. Jika semua sudah selesai/dikeluarkan, tampilkan ringkasan tanpa preview atau file kosong.
- Urutan klasifikasi setelah pemeriksaan struktur: status fresh terminal/operator terlebih dahulu, lalu sumber/master berubah, baris kosong, error tipe/field, dan kandidat siap. Tetapkan `skippedCount` untuk kandidat yang sendirian melampaui batas writer; `operatorCount` wajib naik. Hitung ulang invariant di server dan parser UI.
- Setiap preview baru memiliki UUID dan daftar kandidat terurut tetap. Gunakan `previewId` sebagai `operationId`, ID audit `${previewId}:${index}`. Simpan projection operasi dan snapshot lanjutan server-side sebelum menampilkan preview: ID/versi sumber, actor/toko, jumlah per kategori, row aman, issue, master, UUID lanjutan dan expiry. Projection recovery hidup hingga expiry export, terpisah dari kewenangan confirm 15 menit. Jangan simpan XLSX biner. File lanjutan dibangun dari projection yang sama saat unduh ulang; umurnya mewarisi expiry file asal.
- Di writer gate, baca ulang sumber/master dan validasi ulang semua kandidat preview. Jika salah satu berubah, **tidak ada write dalam putaran itu**; balas `409 IMPORT_PREVIEW_STALE` yang membuktikan penolakan sebelum PREPARED, lalu minta validasi ulang file yang sama. Jangan menyimpan subset berbeda dari preview. Setelah dikonfirmasi, jangan mengandalkan keberhasilan pembuatan/unduhan koreksi sebagai bukti commit. Koreksi tetap bisa diminta ulang secara read-only jika respons/delivery gagal; jangan menyuruh user upload ulang untuk mengambilnya.
- File lanjutan tersedia setelah read-back membuktikan set operasi persis tersimpan. Untuk hasil tanpa kandidat valid, file tersedia langsung setelah validasi. Jika orkestrasi gagal setelah commit terverifikasi, status harus tetap `COMMITTED`; kegagalan unduh tampil terpisah. Upload file asli setelah commit memeriksa status fresh, melewati yang sudah `DONE` dan tidak menulis duplikat. Payload Excel lama tidak jadi bukti idempotensi.

### 3. Kartu ringkasan

Tambahkan `storeSummary: { total, done, pending, review }` pada `GET /api/v1/articles`, dihitung dari seluruh grup milik toko sesi **sebelum** filter/pagination, dari snapshot yang sama. Field `total` existing tetap jumlah hasil filter. Snapshot yang belum tersedia tidak ditampilkan sebagai angka nol. Saat roll-out, parser frontend menerima `storeSummary` absen dari backend lama dan menampilkan `Ringkasan belum tersedia`; objek yang hadir wajib valid, dengan bilangan bulat aman nonnegatif dan `total === done + pending + review`.

| Kartu | Nilai | Teks pendukung |
|---|---|---|
| Total Artikel | `total` | `Semua batch toko` |
| Selesai | `done` (`DONE`) | `Feedback tersimpan` |
| Belum Feedback | `pending + review` | `N siap diisi · M perlu review` bila `review > 0`; jika tidak, `Menunggu feedback` |
| Progress | `done / total × 100`, format `id-ID`, maks. satu desimal | `N dari M artikel selesai`, dengan bar berlabel. `0%` saat toko kosong; `100%` hanya jika `done === total > 0`, selain itu batasi hasil pembulatan ke `99,9%`. |

Label **Belum Feedback** di sini mencakup yang belum *selesai terverifikasi*, termasuk `REVIEW`; tampilkan breakdown supaya user tidak menyangka semuanya bisa diisi. Filter tabel `Belum Feedback` existing tetap `PENDING`. Contoh lintas dua batch: 150 total, 20 Selesai, 127 `PENDING`, 3 `REVIEW` → kartu `150 | 20 | 130 | 13,3%`; pencarian kosong hasil atau pindah halaman tidak mengubah angka. Ringkasan mengikuti snapshot server setelah simpan online maupun Excel dan **Refresh**. Invalidate cache existing sebelum balas commit terverifikasi; bila TTL/cache race masih memberi snapshot lama, pertahankan timestamp data dan jangan menambah counter secara optimistis dari receipt.

### 4. API dan recovery

Prefix baru `/api/v1/feedback-exports/progressive`; pasang route spesifik sebelum route dinamis v1. Routes pakai auth/limiter/format error/no-store existing. Body XLSX tetap batas 2 MiB, bukan multipart. `POST /validate` mulai preflight setelah otorisasi sesi dan limiter; sebelum membaca sumber/membangun output wajib verifikasi owner dari ID metadata. ID salah/asing/kedaluwarsa → 404 tanpa detail owner. Metadata legacy terverifikasi memicu JSON `409 LEGACY_TEMPLATE` plus ID milik user; sesudah itu frontend memanggil `/feedback-exports/:exportId/validate` v1 dengan file yang sama, dan tetap memakai validasi all-or-nothing. Frontend jangan mengulang request otomatis pada rate limit atau kegagalan jaringan.

```ts
type RoundCounts = {
  articleCount: number; readyCount: number; blankCount: number; invalidCount: number;
  deferredCount: number; skippedCount: number; operatorCount: number; remainingCount: number;
}
type Preview = RoundCounts & {
  state: "PREVIEW"; previewId: string; expiresAt: number; recoveryExpiresAt: number;
  articles: { id: string; sku: string; batch: string }[];
}
type NoWrite = RoundCounts & { state: "NO_WRITE"; correctionId: string | null }
type Committed = RoundCounts & {
  state: "COMMITTED"; previewId: string; committedCount: number;
  correctionId: string | null; fetchedAt: string; businessTimezone: string;
}
type Status = Committed | { previewId: string; state: "NOT_COMMITTED" | "UNCONFIRMED" }
```

| Method/path | Response |
|---|---|
| `POST /` dengan `{}` | `201` XLSX atau `application/zip`; header `X-Export-Count`, `X-Export-Editable-Count`, `X-Export-Operator-Count`, `X-Export-Part-Count`; nama unduh server `feedback-toko.xlsx` atau `feedback-toko.zip`. XLSX bagian bernama `feedback-001.xlsx`, dst. Toko kosong → `409 NO_STORE_ARTICLES`. |
| `POST /validate` dengan XLSX | `200 Preview` atau `200 NoWrite`; `422` XLSX hanya untuk koreksi struktur yang aman, dengan `X-Feedback-Result: rejected`; unsafe/unreadable file tetap error JSON existing. |
| `POST /operations/:previewId/confirm` dengan `{}` | `200 Committed` dengan `committedCount === readyCount > 0`; replay yang terbukti mengembalikan receipt yang sama. `409 IMPORT_PREVIEW_STALE` hanya untuk penolakan pasti sebelum write; timeout/network/write ambigu tidak berarti ditolak. |
| `GET /operations/:previewId/status` | `200 Status`; read-only, abaikan pointer export terakhir. `NOT_COMMITTED`/`UNCONFIRMED` atau error read tidak membuka lock setelah confirm ambigu. |
| `GET /corrections/:correctionId` | `200` XLSX atau ZIP hanya jika owner sesuai dan projection `NO_WRITE` atau commit operasi asal terbukti; jika belum terbukti beri `409 WRITE_UNCONFIRMED`. Filename `feedback-<uuid>-lanjutan.xlsx` atau `.zip`. |

Preview selalu punya ID dengan scope owner yang sama. `expiresAt` membatasi confirm; `recoveryExpiresAt` adalah expiry export dan batas GET status. `correctionId` adalah satu ID paket lanjutan logis; bila hasil render melebihi 2 MiB karena teks aman panjang, kembalikan ZIP dengan seluruh bagian lanjutan, memakai aturan part/transport ekspor yang sama dan header jumlah. `correctionId === null` iff `remainingCount === 0`; laporan alasan skipped/operator (bila ada) tetap tampil di ringkasan UI. Parser memvalidasi enum, UUID, counts, MIME, batas byte, dan peran route. Untuk `409 LEGACY_TEMPLATE`, gunakan error JSON existing dengan header `X-Feedback-Legacy-Export-Id` hanya jika owner terverifikasi; tanpa ID di pesan. Expose hanya header yang dibutuhkan melalui daftar CORS existing; jangan ubah allowlist origin.

## File map

| File | Tanggung jawab |
|---|---|
| `backend/src/articles.js`, `backend/test/articles{,-http}.test.js` | Agregat toko tanpa read eksternal tambahan dan kontrak daftar. |
| `backend/src/feedback-import-contract.js`, `feedback-workbook.js`, `feedback-import-store.js` | Batas khusus v2, worksheet dan metadata v2, snapshot/projection Redis; v1 tetap kompatibel. |
| `backend/src/feedback-import-progressive.js` (baru), `feedback-import-routes.js`, `server.js`, `app.js`, `errors.js` | Orkestrasi ekspor, klasifikasi upload, koreksi/status, wiring dan error. |
| `backend/src/feedback-writer.js` | Reuse preflight batas dan pemeriksaan audit tepat-set di bawah gate. Jaga submit online/v1. |
| `backend/test/feedback-import-{contract,store,workbook,service,http}.test.js`, `feedback-writer.test.js`, `backend/package{,-lock}.json` | Regression dan end-to-end fake Sheets. Tambah dependensi langsung JSZip existing; tanpa upgrade lain. |
| `frontend/src/articles/{api,articles-page,article-list}.ts[x]`, `store-article-summary.tsx` (baru), `frontend/src/monitoring/api.ts`, `frontend/test/articles.test.ts` | Parser, UI dan format progres bersama; tipe Monitoring tetap sesuai respons monitoring. |
| `frontend/src/auth/{session.ts,auth-provider.tsx}`, `frontend/src/feedback/{import-api.ts,feedback-import-dialog.tsx}`, `frontend/test/{session,feedback-import}.test.ts` | Transport terautentikasi, UI validasi/konfirmasi/unduh ulang, recovery dan regresi. |
| `docs/UAT.md`, `docs/MEMORY.md` | Hasil fixture/UAT dan batas operasional saat eksekusi. |

## Task 1: Agregat semua batch dan empat kartu

**Interfaces:** `createArticleService().list()` menambah `storeSummary`; `parseArticleList()` mengembalikan `storeSummary: StoreSummary | null`; `StoreArticleSummary({ summary })` dirender tepat sebelum Card daftar di menu Bucket Artikel. Jangan tambah API/polling ringkasan.

- [ ] Tambah tes merah di fixture `store A/SKU sama beda batch` (`backend/test/articles.test.js`):

```js
const filtered = await service.list({ storeCode: 'A492' }, parseArticleQuery({
  q: 'tidak-cocok', batch: 'Batch : 24-11-2026', page: '2', pageSize: '1',
}))
assert.equal(filtered.total, 0)
assert.deepEqual(filtered.storeSummary, { total: 2, done: 0, pending: 2, review: 0 })
```

- [ ] Jalankan `cd backend && node --test test/articles.test.js test/articles-http.test.js`; expected gagal karena `storeSummary` absen. Tambah fixture status campuran yang sudah ada pada file yang sama, zero toko, dan toko lain. Hitung dari `groups`, sebelum filter. Pertahankan response fields, header, dan role existing. Tes satu loader call tetap benar.

```js
const storeSummary = { total: groups.length, done: 0, pending: 0, review: 0 }
const summaryKeys = { DONE: 'done', PENDING: 'pending', REVIEW: 'review' }
for (const { summary } of groups) storeSummary[summaryKeys[summary.status]] += 1
```

  Kembalikan `storeSummary` bersama `items`, `total: filtered.length` dan metadata existing. Jalankan kembali kedua tes backend setelah perubahan.
- [ ] Tambah parser optional response dan tes di `frontend/test/articles.test.ts`: absent → `null`, `150/20/127/3` → object, `150/20/127/4`, angka string/negatif/fraction → `INVALID_RESPONSE`. Setelah `ArticleListResponse` bertambah field, di tipe list monitoring gunakan `Omit<ArticleListResponse, "batches" | "storeSummary">`; jangan menambah field pada API Monitoring.
- [ ] Gunakan skill/MCP shadcn dan doc Base UI. Komposisi `Card` + `CardHeader` + `CardTitle` + `CardContent`/`CardDescription`, `grid gap-3 sm:grid-cols-2 xl:grid-cols-4`, satu kolom di 360 px. Angka `text-2xl font-semibold tabular-nums`, label/body terbaca (target 16 px label di mobile), token semantic, kontras normal minimal 4,5:1, tidak pakai badge warna saja. Gunakan label dan visual bar, boleh `@shadcn/progress` Base UI setelah dry-run; `Skeleton` berukuran sama untuk load awal. Bagikan formatter existing `formatProgress` melalui modul artikel, dengan fallback `0%` khusus kartu supaya Monitoring mempertahankan tampilan nol existing. Tampilkan teks bantuan status review tanpa menambah kartu kelima. Jaga card summary tampil saat hasil filter kosong; tampilkan fallback/error existing bila source gagal. Uji `0/0`, `20/150`, hampir penuh, dan penuh; jangan tampilkan `100%` dini.
- [ ] Run `npm --prefix frontend run test:articles`, `npm --prefix frontend run test:monitoring`, `npm --prefix frontend run lint`, `npm --prefix frontend run build`. Retest filter di 360/768/1280 px saat UAT. Verifikasi pembaca layar memperoleh jumlah dan progres tanpa informasi berulang dari ikon dekoratif.

## Task 2: Ekspor XLSX/ZIP seluruh toko

**Interfaces:** `exportAll(principal, {}) -> { kind:'file', buffer, mime, articleCount, editableCount, operatorCount, partCount }`; workbook v2 memakai `templateVersion: '2'` untuk bagian uploadable. V1 `exportFile`/`getExport` dan struktur lama tetap jalan. Tambah builder v2 di `feedback-workbook.js`, gunakan `buildFeedbackWorkbook` untuk layout bersama, tanpa menyisipkan `Status Artikel` ke sheet Feedback.

- [ ] Tambah test service dengan `manyGroupSource(200)` dan `manyGroupSource(251)` dari harness existing. Suntik builder untuk merekam daftar ID per bagian, hasilnya Buffer kecil yang memuat ID fixture, lalu assert union tepat `200`/`251`, tanpa duplikat. Tambah DONE/REVIEW/store asing dan `singleGroupSource(501)`; assert grup besar muncul di status/operator dan grup kecil setelahnya tetap diekspor. Dalam `for (const [count, partCount] of [[200, 1], [251, 2]])`:

```js
const h = createImportHarness({ source: manyGroupSource(count) })
const result = await h.service.exportAll(h.principal, {})
assert.equal(result.articleCount, count)
assert.equal(result.editableCount, count)
assert.equal(result.partCount, partCount)
assert.equal(result.mime, partCount === 1 ? XLSX_MIME : 'application/zip')
```

  Jalankan `cd backend && node --test test/feedback-import-service.test.js`, expected merah karena `exportAll` belum ada; tambahkan metode baru ke fixture menggunakan `createProgressiveFeedbackImportService` dan pertahankan `service` fixture v1, atau gabungkan metode kedua service di objek fixture saja.
- [ ] Tambah builder/decoder metadata versi 2 dan batas per versi: v1 tetap pakai batas baris existing; v2 `Feedback` maksimum 251 baris termasuk header, `Status Artikel` maksimum 251 dan 7 kolom, total anggota workbook ≤250. Terapkan per-sheet allowlist v1/v2, kunci semua cell status, abaikan status upload sebagai sumber kebenaran; verifikasi dimensi dan jangan angkat batas ZIP/worker. `decodeMetadata` harus cek tipe sel dan shape A1:B2 sebelum menerima ID. Untuk read-only workbook tanpa snapshot gunakan metadata v2 dengan `exportId` kosong, tanpa sheet `Feedback`; parser hanya mengenali pasangan ini sebagai `400 READ_ONLY_WORKBOOK`, tidak memasuki lookup/validasi. Uji buka XLSX v2 dengan ExcelJS lalu parse kembali; dropdown/text protection/petunjuk masih benar.
- [ ] Implement part split dan ZIP. `new JSZip()`, `zip.file(name, buffer, { compression: 'STORE' })`, `zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })`. Render bagian berurutan, batas byte kumulatif diperiksa saat buffer masuk, cek byte akhir ZIP sebelum persist/201. Ambil sumber dan master sekali; `buildStoreGroups` toko sesi, bukan GET daftar berkali-kali. Tambah pemisahan 512 KiB snapshot, kelompok terlalu besar, Redis write gagal di part kedua, limit/429, dan semua baris baca-saja. Cek output XLSX/ZIP via `yauzl` existing di test; setiap bagian XLSX sehat, semua ID ada satu kali.
- [ ] Tambah `POST /progressive` ke router dengan auth + limiter sebelum service, header count dan filename tetap, `Cache-Control: no-store`. Tes HTTP untuk 201 XLSX/ZIP, 401, 404 scope bila relevan, 413 JSON, 429, query/JSON asing ditolak, dan route v1 tetap XLSX dengan header lama. Jalankan `cd backend && node --test test/feedback-import-service.test.js test/feedback-import-workbook.test.js test/feedback-import-store.test.js test/feedback-import-http.test.js`.

## Task 3: Validasi subset, commit satu putaran, dan file lanjutan

**Interfaces:** `validateAll(principal, buffer) -> Preview | NoWrite | StructureCorrection`; `confirmRound(principal, previewId) -> Committed`; `roundStatus(principal, previewId) -> Status`; `downloadCorrection(principal, correctionId) -> BinaryFile`. `StructureCorrection` hanya `422` dengan file yang bisa dibangun dari snapshot owner atau error JSON. `inspectMany({snapshot})` masih dipakai dengan snapshot sintetik `{id: previewId, actorId, storeCode, articles: selected}`.

- [ ] Buat skenario merah di `backend/test/feedback-import-service.test.js` dengan fixture 150 grup, builder/parse palsu existing, dan Map storage. Isi 20 H:O dengan `TP_INPUT`, 10 dengan `['TP asing', ...TP_INPUT.slice(1)]`, sisanya kosong. Jalankan `cd backend && node --test test/feedback-import-service.test.js`, expected merah karena `validateAll` belum ada. Ambil hasil validate dan assert:

```js
assert.equal(preview.state, 'PREVIEW')
assert.deepEqual([preview.readyCount, preview.invalidCount, preview.blankCount, preview.remainingCount], [20, 10, 120, 130])
assert.equal(h.businessWrites, 0)
const receipt = await h.service.confirmRound(h.principal, preview.previewId)
assert.equal(receipt.committedCount, 20)
assert.equal(h.businessWrites, 20)
  assert.ok(receipt.correctionId)
```

- [ ] Implement klasifikasi §2. Validasi membership/kolom A:G menyeluruh sebelum membuat kandidat. Gunakan draft hasil decode untuk menjaga `excelRow`; pisahkan issue File vs row; `collectFeedbackIssues` dengan master sesuai versi, lalu `validateFeedbackBody` existing. Resolve label hanya bila cocok exact dengan snapshot (`label -> ID`); label asing yang kebetulan sama dengan ID master tetap `NOT_IN_MASTER`, jangan melewati dropdown di server. Untuk preflight writer, pakai `buildInputCells` dan susunan request yang dipakai writer; preview simpan hanya kandidat yang muat. Simpan projection dan correction ID sebelum memberi preview/NO_WRITE; cek TTL, ukuran, uniqueness, actor/store silang dengan parent snapshot. Validasi ulang A:G, master, status dan versi dari fresh snapshot di gate; preview body terikat digest dan order. Jangan membentuk ulang kandidat ketika confirm.
- [ ] Ekstrak pemeriksa tepat-set dari `inspectMany` untuk dipakai juga oleh callback `inspectCommitted` writer di dalam gate: semua operationId dengan prefix tepat sama dengan daftar expected; duplikat, ID tambahan, `PREPARED`, subset, atau read-back berbeda → `UNCONFIRMED`; jangan menambah isi Input. Pada replay terbukti, kembalikan counter asli dan timestamp `fetchedAt` dari hasil yang terbukti, tanpa write ulang; jika bukti hanya tersedia lewat audit saat recovery, `fetchedAt` adalah waktu verifikasi, bukan waktu konfirmasi asli. Pastikan race request kedua sesudah request pertama melepas gate tidak membekukan gate karena commit yang sudah terbukti. Reuse proof untuk status dan izin GET koreksi; projection/Redis tidak membuktikan write. Pertahankan lock v1 dan online; pertahankan no-retry bahkan saat POST timeout sebelum respons.
- [ ] Hasilkan file lanjutan hanya dari anggota `blank/invalid/deferred` yang belum dianggap terminal saat validasi; `Feedback` A:G dari snapshot baru yang owner-bound, H:O aman, P berisi error. Tidak masukkan anggota commit. Jika anggota selesai setelah snapshot koreksi diterbitkan, validasi berikutnya melewatinya menggunakan status fresh. Jangan ganti diam-diam source/master kandidat yang sudah dipreview. Tentukan pembagian part dan UUID anak saat validasi, preflight render tanpa menyimpan binary, simpan setiap snapshot anak dan projection ≤512 KiB per key dengan TTL induk. Tandai snapshot anak dengan ID operasi asal, lalu cek proof saat membawa snapshot anak ke upload, sama seperti GET koreksi: ID yang belum diverifikasi tidak boleh melewati gate. Unduh ulang merender part yang sama tanpa membuat key atau ID baru. Batasi teks laporan dan nyatakan bila ada pemotongan; file asli user tetap tersedia. Jika projection/ukuran tidak dapat dipersist dengan aman, gagal jelas sebelum preview/write. Untuk `NO_WRITE` tidak ada preview; file lanjutan dapat diambil tanpa writer.
- [ ] Tambah route/status/correction dan test HTTP nyata dengan workbook real, service real, Redis fake, Sheets fake. `150→20+130` harus menghasilkan satu request business, 20 Input/status/audit dan nol untuk 130, isi ZIP/XLSX sisa tepat. Upload koreksi putaran kedua dan upload ulang file asal; tidak ada ID tersimpan ganda. Tes tersendiri: 150 valid → 100+50; semua kosong; semua invalid; semua DONE setelah export; master/source berubah saat confirm; boundary 500 sumber/1 MiB; Redis gagal sebelum write; delivery gagal setelah commit; timeout applied/unapplied; dua confirm bersamaan; lintas akun/toko; snapshot expires. Verifikasi GET status/koreksi tidak menulis Sheets. Run `cd backend && node --test test/feedback-writer.test.js test/feedback-import-service.test.js test/feedback-import-workbook.test.js test/feedback-import-store.test.js test/feedback-import-http.test.js` dan `npm test` dari backend.

## Task 4: Dialog Excel progresif dan pemulihan unduh

**Interfaces:** Tambah `progressiveFeedbackFile(path, method, body, signal?)` pada `SessionClient` dan `useAuth`, allowlist exact untuk 5 route §4. `GET` tanpa body, `POST` validate memakai Blob asli, confirm/export JSON `{}`. Gunakan auth closure, identity generation dan timeout binary existing. Update `FeedbackImportDialog` bebas props `q`/`batch`; `onCommitted` memicu fetch baru tanpa menghilangkan dialog atau data download.

- [ ] Tulis tes transport/parser di `frontend/test/{session,feedback-import}.test.ts`: ekspor 201 ZIP bagian valid dan XLSX, file palsu/MIME salah, jumlah > ukuran aman, `roundCounts` tidak seimbang, 20/150 receipt valid dengan 130 sisa, receipt 19/20 ditolak, `LEGACY_TEMPLATE` salah UUID ditolak, path asing/query ditolak tanpa fetch, GET read-only tanpa token di URL, abort/logout dan 401 lama. Untuk size guard respons, periksa `Content-Length` jika tersedia dan baca stream dengan penghitung byte sampai 2 MiB XLSX/16 MiB ZIP; jangan `.blob()` tak terbatas saat ukuran tidak diketahui. Jalankan `npm --prefix frontend run test:auth` dan `npm --prefix frontend run test:feedback-import` (merah sebelum kontrak).
- [ ] Reuse Alert/Dialog/Button/Field/Input/Spinner/DataTable. Alur copy: **Unduh Semua Artikel Toko**, **Pilih File Feedback**, **Validasi Upload**, **Simpan 20 Feedback** (angka dari preview), **Unduh File Lanjutan**. Preview memisahkan `Siap disimpan`, `Belum diisi`, `Perlu diperbaiki`, `Putaran berikutnya`, `Dikeluarkan` dan petunjuk operator. Panjang preview tetap dibatasi max 100 dan scroll tabel; fokus heading preview setelah validasi. ZIP: instruksi ekstrak dan upload per bagian XLSX. Ganti pilihan file menghapus preview lama, reset input setelah hasil final, tidak menimpa file unduhan lokal. File boleh punya nama berbeda; metadata/workbook diverifikasi server. Jangan menyimpan file/feedback ke browser storage.
- [ ] Untuk `COMMITTED`, simpan receipt dan ID koreksi di state sebelum refresh, kirim refresh, coba GET/download satu kali dalam handler, dan selalu tampilkan tombol manual. Untuk `NO_WRITE` dengan sisa, unduh otomatis sekali dan fallback sama, pesan `Belum ada feedback tersimpan.` Pisahkan toast/status `20 feedback tersimpan. 130 artikel tersisa.` dari kegagalan GET/download. Angkat kepemilikan dialog/hasil ke `ArticlesPage` di luar blok `!loading && list`, dengan trigger tetap di toolbar: gunakan dialog controlled dan fokus balik ke tombol bila toolbar tersedia, atau heading halaman saat data direfresh. Jangan remount berdasar filter atau request key; reset saat identitas berubah. Browser/embed bisa menolak unduhan otomatis tanpa throw; tampilkan fallback langsung, jangan klaim file pasti terunduh.
- [ ] Simpan hanya identitas operasi (UUID, expiry, penanda uncertain; legacy pointer hanya untuk operasi v1) di sessionStorage per actor/toko. Rehydrate dengan GET status berdasarkan operasi, bukan pointer file terbaru. Tahan semua aksi simpan ketika confirm berjalan/ambigu. `IMPORT_PREVIEW_STALE` terverifikasi → unlock dan minta validasi ulang; network, `WRITE_UNCONFIRMED`, `NOT_COMMITTED` saat recovery → lock tetap. Setelah bukti `COMMITTED`, refresh daftar/ringkasan sekali, pulihkan tombol koreksi. Uji reload setelah confirm dan download terblokir; tidak ada POST otomatis setelah reload. Jalankan tes frontend auth, articles, feedback, feedback-import, monitoring, lint dan build; audit MCP shadcn ulang saat implementasi.

## Task 5: Gate verifikasi dan risiko rilis

**Interfaces:** `docs/UAT.md` mencatat skenario, fixture, ukuran, hasil dan sign-off; `docs/MEMORY.md` mencatat status yang benar-benar diverifikasi. Tes nyata hanya di salinan staging yang disetujui.

| Risiko | Mitigasi dan bukti yang diperlukan |
|---|---|
| CPU/memori backend dan browser karena 200+ artikel, teks panjang, atau banyak export paralel | Split 250, byte budget, local generation slot, account/store limiter, ZIP dibangun sekali dari bagian bounded, worker/preflight existing. Ukur waktu, RSS dan klien pada 200, 250, 251, toko terbesar, data maksimum, dan 2 export paralel; target operasi di bawah timeout binary 60 detik dan tidak OOM pada limit kontainer target. Simulasikan koreksi terbesar. Jika batas gagal, turunkan ukuran part/tingkatkan cara delivery berdasarkan hasil ukur; jangan mengirim potongan sebagai sukses. |
| Sheets quota/timeout atau AppSheet menulis bersamaan | Pakai snapshot/reads bersama, satu batch bisnis per putaran dengan cap internal 1 MiB. Ukur Google Sheets staging dengan fixture 100 grup/500 baris, ketidakpastian transport dan dua instance. Koordinasi single-writer AppSheet/recovery operator tetap wajib. |
| Feedback ganda, input hilang, atau status hijau palsu | Read-back tepat-set, gagal tertutup, simpan projection recovery sebelum write, koreksi read-only ulang, revalidasi freshness. Uji replay, crash/timeout dan download gagal; jangan menaikkan jumlah Selesai sebelum sumber membuktikannya. |
| Status `REVIEW` rancu, data filter menyesatkan, koreksi tertutup oleh refresh | Breakdown pada kartu, label scope semua batch, dialog stabil saat refresh, titik unduh manual, format Indonesia dan pengujian keyboard/fokus di 360/768/1280. |
| Redis penuh/TTL habis saat file masih dipegang | Batas per paket/record, TTL asli tidak diperpanjang, pantau penggunaan memori/evictions di staging, tampilkan petunjuk unduh ulang; bila hasil write ambigu, recovery operator lewat jurnal. Jangan menyatakan 404 berarti belum tersimpan. |

- [ ] Jalankan regresi otomatis: `npm --prefix backend test`, `npm --prefix frontend run test:auth`, `test:articles`, `test:feedback`, `test:feedback-import`, `test:monitoring`, `lint`, `build` dengan prefix yang sama, lalu `git diff --check`. Jalankan audit paket backend `npm audit --omit=dev` dari backend; catat temuan baru dan existing, tanpa forced upgrade. Redis integration hanya dengan Redis uji yang disetujui.
- [ ] UAT Excel desktop: 200 artikel lintas batch/filter, 251+ di ZIP, SKU/dokumen nol awal, protections/dropdown, 150 dengan 20 valid menghasilkan 130, putaran kedua, workbook v1 lama, grup >500, input panjang, dan file koreksi yang sudah kedaluwarsa. UAT browser termasuk Google Sites embed dengan unduhan otomatis ditolak, tombol manual setelah refresh/reload, tabel terfilter kosong, dan tampilan 360/768/1280.
- [ ] UAT operator staging: sheet/audit yang sama, dua instance, write ambigu dan batas paket toko terbesar. Jika ada toko di atas kapasitas, tahan rilis untuk toko tersebut sampai ada jalur unduh lengkap. Catat `NOT RUN` atau blocker sampai pengujian sungguh dijalankan.

## Referensi dan self-review plan

- Repo: implementasi `feedback-import.js`, `feedback-import-store.js`, `feedback-workbook.js`, `feedback-writer.js`, route binary, `articles.js`, dialog dan parent list diverifikasi di `stg`; versi dependency berdasarkan manifest/lockfile. Plan v1 menjelaskan basis audit dan workbook, dan bukan sumber kebenaran untuk perilaku kode setelah revisi 2026-12-10.
- Dokumentasi: [Sheets API Usage Limits](https://developers.google.com/workspace/sheets/api/limits), [JSZip `generateAsync`](https://stuk.github.io/jszip/documentation/api_jszip/generate_async.html), `docs/llms.txt` dan konfigurasi shadcn lokal. MCP shadcn menemukan `@shadcn/progress`; varian Base UI perlu dicek saat instalasi. UI UX Pro Max: query `dashboard KPI progress readable` dan `card responsive semantic spacing`; terapkan bar berlabel, kontras dan hierarchy angka, Card compound dan Skeleton.
- Cakupan: kartu Task 1; ekspor lengkap dan batas Task 2; subset, audit/replay, koreksi Task 3; pilihan file, unduhan otomatis/manual dan UX Task 4; validasi rilis Task 5. Tidak ada implementasi/UAT yang dijalankan pada sesi penulisan plan.
