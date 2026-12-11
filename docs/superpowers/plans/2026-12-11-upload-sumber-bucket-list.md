# Upload Sumber Bucket List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Super Admin dan Admin bisa melihat berapa baris baru dan berapa yang sudah ada sebelum menyimpan hanya kejadian baru.

**Architecture:** Backend membaca file dan membandingkan `Key D` dengan seluruh `Bucket List Data`. Frontend menampilkan hitungan backend. Konfirmasi memakai data preview milik sesi, memeriksa ulang sumber, lalu menambah baris tanpa mengedit riwayat.

**Tech Stack:** Express, ExcelJS, Google Sheets, Redis, React/TypeScript, shadcn/ui; gunakan dependensi proyek. Asumsi format file versi pertama: Excel `.xlsx`.

**Spec:** [PRD §4.1, §5, FR-03–06](../../prd.md) dan aturan yang disetujui untuk fase upload di bawah. Fitur ini terpisah dari Import Feedback Excel.

## Global Constraints

- Akses lintas toko khusus role `1` dan `2`; periksa sesi dan role pada endpoint preview, confirm, dan status. Status hanya untuk pemilik preview.
- Input: `Incomplete Date`, `Invoice Date`, `BU`, `Channel`, `Store Code`, `Store Name`, `Invoice No`, `SKU`, `SKU Name`, `Reason`, `Total Unrealized Sales`, `QTY Incomplete`.
- `Key D = Store Code + SKU + MM/DD/YYYY HH:mm:00`. Format input teks `MM/DD/YYYY HH:mm`; `04/01/2026` berarti 1 April. Identitas sampai menit, tanpa pemisah antarkomponen. Simpan kode sebagai teks, termasuk nol awal.
- Waktu upload satu kali per operasi di `Asia/Jakarta`. Contoh untuk 9 Desember: `Key Unique = A398:10142286:09-12-2026`, `Batch = Batch : 09-12-2026`. Keduanya bukan kunci deduplikasi.
- Kunci yang sudah ada selalu dilewati, meski status, invoice, jumlah, atau batch berbeda. Jangan perbarui data lama, baik sudah maupun belum feedback. Jangan tulis ke `Bucket List Input`.
- Tanpa git worktree. Semua pengujian tulis memakai fake atau spreadsheet staging khusus.

---

## Peta file

| Tanggung jawab | File |
|---|---|
| Baca workbook, bentuk kunci dan klasifikasi | Buat `backend/src/source-import.js`, `backend/test/source-import.test.js`; lihat kontrak `backend/src/bucket-source.js` dan batas workbook di `backend/src/feedback-workbook.js` |
| Simpan preview, baca ulang, append | Buat `backend/src/source-import-service.js`, `backend/test/source-import-service.test.js`; gunakan pola Redis, cache dan writer di `backend/src/server.js` dan `backend/src/feedback-writer.js` |
| Akses HTTP dan wiring | Buat `backend/src/source-import-routes.js`, `backend/test/source-import-http.test.js`; ubah `backend/src/app.js`, `backend/src/server.js`, `backend/package.json` |
| Panel, menu dan kontrak frontend | Buat `frontend/src/source-import/{api.ts,source-import-panel.tsx}`, `frontend/test/source-import.test.ts`; ubah `frontend/src/auth/session.ts`, `frontend/src/components/app-sidebar.tsx`, `frontend/src/articles/articles-page.tsx`, `frontend/package.json` |

### Task 1: Dari workbook ke hitungan yang bisa dijelaskan

**Interface:** `readSourceWorkbook(bytes)` menghasilkan baris bernomor beserta 12 nilai atau kesalahan per kolom. `classify(rows, existingByKey)` menghasilkan `{ total, fresh, duplicate, invalid, rows }`; `rows` berisi nomor baris, klasifikasi, alasan, dan batch asal jika ada. `existingByKey` meliputi semua toko dan batch, termasuk yang sudah selesai.

- [ ] Buat fixture Excel dengan 5 baris: satu cocok dengan batch lama pending, satu cocok dengan batch lama done, satu SKU yang sama beda menit, pengulangan baris ketiga, dan satu tanggal `02/30/2026`. Tegaskan hasil berikut di `backend/test/source-import.test.js`:

  ```js
  assert.deepEqual([result.total, result.fresh, result.duplicate, result.invalid], [5, 1, 3, 1])
  assert.equal(result.rows[2].keyD, 'A3981014228604/01/2026 10:35:00')
  ```

- [ ] Jalankan `node --test backend/test/source-import.test.js`; pastikan gagal karena parser belum ada. Implementasikan pemetaan berdasarkan nama header, tolak header hilang/ganda/asing. Abaikan baris kosong penuh. Tolak formula, sel tanggal ambigu, uang negatif, dan QTY nonpositif; `BU` boleh kosong. Untuk sel tanggal Excel asli, pertahankan jam kalender sebagaimana tampil di workbook, jangan konversi zona waktu browser. Uji workbook sistem tanggal 1900 dan 1904 serta SKU `00123`. Gunakan batas ukuran file, ekstraksi, dan waktu parse dari alur workbook existing; jangan terapkan syarat template feedback pada file sumber.
- [ ] Klasifikasikan berurutan: invalid lebih dahulu; kunci existing didahulukan atas duplikat dalam file; untuk kunci baru berulang, kemunculan valid pertama calon insert, berikutnya dilewati. Jika isi berbeda pada kunci sama, beri alasan `Key D sama, isi berbeda` untuk review. Cantumkan nomor baris pertama untuk pengulangan dalam file. `total = fresh + duplicate + invalid`; hitung **baris**, bukan SKU. Bila key historis kosong/rusak dan kejadian tidak dapat dipastikan, hentikan konfirmasi dengan nomor baris sumber untuk pemeriksaan; jangan memperbaiki riwayat otomatis.
- [ ] Jalankan ulang test hingga lulus. Commit: `feat: classify source upload rows by occurrence`.

### Task 2: Preview dan simpan sekali tanpa menimpa riwayat

**Interface:** `preview(principal, bytes)` memberi ringkasan Task 1 dan `previewId`; `confirm(principal, previewId)` memberi `{ inserted, skipped, batch }` terverifikasi. Backend menyimpan kandidat, waktu upload, identitas pemilik, dan status operasi. Jangan terima baris hasil edit atau nama pengunggah dari browser.

- [ ] Di `backend/test/source-import-service.test.js` gunakan Sheets fake berisi satu baris pending dan satu done. Ambil salinan sebelum confirm, kirim file campuran dua lama dan satu baru. Uji juga klik dua kali dan dua admin dengan file sama. Assertion utama:

  ```js
  assert.deepEqual(after.slice(0, before.length), before)
  assert.equal(after.length, before.length + 1)
  assert.equal(after.at(-1)['Status Download'], '')
  ```

- [ ] Jalankan `node --test backend/test/source-import-service.test.js` (merah). Implementasikan preview baca-saja dengan token acak terikat pemilik/sesi dan masa berlaku 15 menit. Simpan hanya di server. Bekukan waktu dan nama admin dari sesi pada preview; tunjukkan batch tujuan. File invalid tidak dapat dikonfirmasi; semua duplikat menghasilkan nol write.
- [ ] Saat confirm, serialkan pemeriksaan dan append untuk spreadsheet yang sama di seluruh instance. Baca langsung sheet tanpa cache, validasi 20 header tujuan sesuai PRD, klasifikasi ulang. Jika himpunan kandidat berubah, kembalikan `409 PREVIEW_CHANGED` tanpa write; minta preview ulang agar jumlah di tombol selalu benar. Cegah confirm kadaluarsa atau milik pengguna lain. Simpan keputusan operasi sebelum mengirim write; fail closed bila koordinasi tidak tersedia.
- [ ] Bentuk baris baru sesuai urutan 20 header: `[id, ...12 nilai sumber, 'Not Done', createdAt, namaAdmin, keyUnique, batch, keyD, '']`. Generate UUID stabil per kandidat untuk rekonsiliasi; gunakan tanggal bisnis dari `createdAt` untuk kedua label. Tulis literal dengan satu append untuk satu operasi dalam batas payload; tolak sebelum write jika melebihi batas, jangan pecah diam-diam. Periksa format `Created at` terhadap baris staging existing. Invalidate cache bucket sesudah write dan verifikasi ulang ID/Key D sebelum memberi sukses.
- [ ] Simulasikan timeout setelah Sheets menerima write. Baca ulang ID dan kunci untuk operasi yang sama; kembalikan hasil lama bila lengkap. Jika parsial atau belum pasti, tandai perlu pemeriksaan, blokir append ulang untuk kandidat tersebut sampai rekonsiliasi selesai (jangan bergantung TTL preview). Uji perubahan status feedback saat preview terbuka, preview melintasi tengah malam, dan submit paralel. Tambahan kejadian pada `Key Unique` yang sudah selesai harus mengikuti perilaku `REVIEW` existing tanpa mengubah feedback.
- [ ] Jalankan ulang suite service. Pada staging, pastikan AppSheet/manual import tidak melakukan append sumber paralel di luar koordinasi aplikasi; pemeriksaan dan lock milik aplikasi saja tidak menjamin unik terhadap writer eksternal. Aktifkan confirm produksi hanya setelah alur penulis sumber terkoordinasi. Commit: `feat: append verified new source occurrences`.

### Task 3: Batasi endpoint untuk Super Admin dan Admin

**Interface:** `POST /source-import/preview` menerima bytes XLSX; `POST /source-import/confirm` menerima JSON `{ "previewId": "…" }`. Pasang dalam namespace API existing. Hasil preview mengirim ringkasan lengkap dan rincian baris tanpa nilai penjualan; jangan mengirim workbook kembali. Gunakan envelope/error proyek.

- [ ] Tambahkan matriks HTTP ke `backend/test/source-import-http.test.js`, termasuk nol panggilan parser/service bila akses ditolak:

  ```js
  for (const [role, expected] of [['1', 200], ['2', 200], ['3', 403]]) {
    assert.equal((await postPreviewAs(role)).status, expected)
  }
  ```

  Buat `postPreviewAs(role)` mengikuti fixture request autentikasi di `backend/test/monitoring-http.test.js`. Ulangi matriks untuk confirm dengan token dari sesi sendiri; tanpa sesi `401`, token asing tidak membuka isi preview. Tambahkan token kedaluwarsa, format salah, file terlalu besar, dan konflik `409`.
- [ ] Jalankan `node --test backend/test/source-import-http.test.js` (merah). Pasang guard sesi/store dan role sebelum body parser, batas request/rate, serta `no-store`. Ikuti urutan middleware `feedback-import-routes.js`; daftarkan dependency pada `app.js` dan pasang service produksi di `server.js`. Daftarkan ketiga suite source-import pada script `backend/package.json`.
- [ ] Jalankan `npm --prefix backend test`. Commit: `feat: authorize source import preview and confirmation`.

### Task 4: Preview frontend dan penerimaan pengguna

**Interface:** `previewSource(file: File, onUploadPercent: (percent: number) => void)` dan `confirmSource(previewId: string)` pada client terautentikasi. Allowlist dua path POST dan `GET /source-import/operations/:previewId/status` (UUID valid). UI mengambil angka dari respons API, bukan menghitung dari halaman tabel.

- [ ] **Upload file:** hitung persentase dari byte terkirim / total byte. Setelah transfer mencapai 100%, tampilkan `Memeriksa file…` sampai preview siap. Jika total byte tidak tersedia, tampilkan indikator tanpa angka. Tampilkan detail preview 50 baris per halaman dan jumlah seluruh file di ringkasan.
- [ ] **Submit:** di service Task 2 catat empat tahap per `previewId`: cek ulang duplikat, siapkan baris, tulis ke Sheets, verifikasi hasil. Route status Task 3 mengembalikan `{ completedSteps, totalSteps: 4, phase }` beserta hasil akhir bila tersedia. Selama confirm berjalan, baca status untuk menampilkan **persentase tahap selesai** (0/25/50/75/100%) dan nama tahap aktif. Jangan pecah append hanya untuk menggerakkan progress. Jika koneksi putus, cek status operasi yang sama tanpa mengirim ulang confirm. Hentikan pembacaan status saat terminal atau panel ditutup.
- [ ] **Toast:** sekali per operasi terverifikasi, tampilkan `Upload berhasil. 1.250 data baru disimpan, 750 data sama dilewati.` Gunakan hitungan aktual. Error, konflik preview, atau hasil tulis belum pasti tidak menampilkan toast sukses atau progress submit 100%.
- [ ] **UAT 2.000 baris:** fixture 1.250 baru dan 750 existing, menggunakan riwayat seukuran staging. Pastikan batas parser sumber menerima fixture, ukur durasi preview dan simpan, amati progress pada koneksi lambat, dan cek toast hanya muncul sekali meski hasil datang dari confirm dan status. Upload ulang: 0 baru, 2.000 sama, tombol simpan nonaktif. Uji status milik sesi lain ditolak.

- [ ] Tambahkan test di `frontend/test/source-import.test.ts` untuk label dan syarat simpan. Contoh kontrak fungsi murni yang dipakai panel:

  ```ts
  assert.equal(saveLabel(15), 'Simpan 15 Data baru')
  assert.equal(canConfirm({ fresh: 15, invalid: 0 }, false), true)
  assert.equal(canConfirm({ fresh: 0, invalid: 0 }, false), false)
  assert.equal(canConfirm({ fresh: 15, invalid: 1 }, false), false)
  ```

- [ ] Jalankan `node --test frontend/test/source-import.test.ts` (merah). Implementasikan fungsi di `api.ts`: `saveLabel(fresh)` mengembalikan label persis di atas; `canConfirm(summary, busy)` mengembalikan `summary.fresh > 0 && summary.invalid === 0 && !busy`. Validasi respons dan jumlahnya sebelum ditampilkan. Ganti file membatalkan preview lama; respons terlambat untuk file sebelumnya diabaikan.
- [ ] Gunakan skill dan MCP shadcn, serta `docs/llms.txt`. Tambah menu **Upload Data Sumber** khusus role 1/2. Panel: pilih Excel, **Lihat preview**, ringkasan **Total baris / Data baru / Data sama (dilewati) / Tidak valid**, lalu tombol rounded **Simpan N Data baru**. Contoh 20 baris: **15 baru, 5 sama, 0 tidak valid**. Tampilkan detail dengan nomor baris, toko, SKU, tanggal, alasan, dan batch lama jika ada. Jika semua sama, tampilkan “Semua kejadian sudah ada. Tidak ada yang perlu disimpan.” Jika ada baris invalid, tunjukkan baris/kolom untuk diperbaiki dan minta upload ulang.
- [ ] Setelah simpan, tampilkan jumlah aktual ditambahkan/dilewati beserta batch. `409`: beri tombol preview ulang. Hasil belum pasti: tampilkan status pemeriksaan, jangan menawarkan retry append otomatis. Keyboard dapat memilih file, membuka preview dan konfirmasi; umumkan ringkasan serta hasil simpan melalui status aksesibel. Daftarkan script `test:source-import` pada frontend.
- [ ] Jalankan `npm --prefix frontend run test:source-import`, `npm --prefix frontend run test:auth`, `npm --prefix frontend run lint`, `npm --prefix frontend run build`. UAT staging: upload campuran sebagai role 1 dan 2, periksa nomor batch di Monitoring, buka feedback lama, unggah lagi dan pastikan **0 baru**; role 3 tidak melihat menu dan ditolak API. Cocokkan preview dengan isi sheet termasuk contoh tanggal 1 April. Periksa mobile dan keyboard. Catat hasil aktual di `docs/MEMORY.md` dan perbarui status FR-03–06 di `docs/prd.md` setelah verifikasi. Commit: `feat: preview new and duplicate source rows before saving`.
