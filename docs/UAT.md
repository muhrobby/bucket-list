# UAT Bucket List Feedback — MVP Store

**Versi:** 1.0

**Tanggal dokumen:** 2026-11-29

**Status:** Siap digunakan; seluruh skenario belum dijalankan.

## 1. Tujuan dan cakupan

Memverifikasi login, isolasi toko, daftar/detail artikel, feedback bersyarat, integritas Google Sheets, recovery, serta akses langsung dan embed Google Sites sebelum rilis.

Di luar cakupan MVP: dashboard/Admin, report, upload/download web, edit feedback, dan multi-Sloc. Upload/download tetap melalui AppSheet.

Acuan:

- [Project memory](MEMORY.md): keputusan terbaru dan status gate.
- [PRD](prd.md) dan [flow](flow.md): konteks bisnis; keputusan terbaru pada memory/plan mengoreksi ketentuan lama yang belum diselaraskan, termasuk tidak menampilkan nilai uang.
- [Plan auth](superpowers/plans/2026-11-27-fr01-fr02-auth-store.md): R15.
- [Plan artikel](superpowers/plans/2026-11-27-fr07-fr08-artikel-store.md): R48–R50.
- [Plan feedback](superpowers/plans/2026-11-28-fr09-fr10-fr11-feedback-store.md): R61, R65–R68; [Offline Feedback Excel](superpowers/plans/2026-11-29-offline-feedback-excel.md): Task 9; [Offline Feedback Excel Progresif](superpowers/plans/2026-12-10-offline-feedback-excel-progresif.md): Task 5.
- [Plan UI Store](superpowers/plans/2026-11-29-store-feedback-ui-improvements.md): Task 4 Step 3.

## 2. Identitas pelaksanaan

| Item | Nilai saat pengujian |
|---|---|
| Tanggal/jam dan zona waktu | Belum diisi |
| Build / commit / identitas artefak | Belum diisi; jika uncommitted, catat build dan diff yang diuji |
| URL frontend staging | Belum diisi |
| URL API staging | Belum diisi |
| URL Google Sites staging | Belum diisi |
| Browser/versi dan OS | Belum diisi |
| Tester Store | Belum diisi |
| Operator Sheets/AppSheet/Redis | Belum diisi |
| Pemilik/pemberi persetujuan | Belum diisi |
| Referensi dataset staging tersanitasi | Belum diisi |
| Volume Data/Input dan jumlah kelompok | Belum diisi |
| Konfigurasi TTL/rate limit/cache nonsecret | Belum diisi |

Jangan mencatat password, Bearer token, credential Google, URL Redis bercredential, atau data pribadi nyata. Sensor screenshot, log, dan Network export sebelum dibagikan.

## 3. Prasyarat dan pengamanan

- [ ] Build yang diuji teridentifikasi; automated checks terakhir direkam terpisah dari hasil UAT.
- [ ] Akun staging A1 dan A2 milik toko A; akun B1 milik toko B; tersedia akun dengan referensi role/store tidak valid.
- [ ] Frontend/API staging dan origin embed disetujui. Tidak menebak origin atau melonggarkan CORS/CSP untuk meloloskan pengujian.
- [ ] Spreadsheet **salinan staging** disetujui pemilik; backup/snapshot sebelum uji tersedia. Jangan memakai produksi sebagai fixture.
- [ ] Tab `Bucket List Mutation Audit` dan ACL disiapkan operator sesuai plan G5; header legacy tidak diubah.
- [ ] Operator memverifikasi Input A:T literal tidak menimpa formula/automation (G7).
- [ ] Prosedur single-writer G6 disepakati: AppSheet/operator tidak menulis Input/status, mengubah formula, menambah/menghapus/mengurut ulang Data selama window submit/recovery.
- [ ] Simulasi timeout, error HTTP, outage, dan concurrency hanya pada staging atau harness terisolasi yang disetujui; bukan mengganggu layanan bersama.
- [ ] Operator menyiapkan cara fault injection terkendali. Jika tidak tersedia, tandai skenario `BLOCKED`, bukan `PASS`.
- [ ] Setiap skenario submit memakai kelompok PENDING berbeda. Jangan menghapus audit/feedback untuk mengulang tes; gunakan fixture baru atau reset salinan melalui prosedur operator yang disetujui.

### Dataset minimum

| Kode | Isi |
|---|---|
| D1 | Toko A, kelompok PENDING dua invoice, SKU/nomor dokumen dengan nol awal, qty desimal |
| D2 | SKU sama pada batch berbeda; kelompok toko B terpisah |
| D3 | Kelompok DONE dengan feedback TP; NOT_TP; feedback legacy dengan field nonblank pada cabang lama |
| D4 | Kelompok REVIEW: NO tanpa Input, status inkonsisten, atau sumber bertambah setelah feedback |
| D5 | Nama SKU/store kosong yang diizinkan; field opsional kosong; teks literal `<img src=x onerror=alert(1)>` |
| D6 | Data melebihi satu halaman; pencarian nihil; toko tanpa artikel |
| D7 | Kelompok PENDING baru untuk masing-masing cabang TP/alasan dan skenario konflik/concurrency |

Master TP mencakup `1001 (Barang Rusak/ADF)`, `1009 (Barang Cycle count)`, `1018 (Pesanan Customer)`, dan `Tidak di TP`. Master alasan mencakup `Sudah terjual`, `Sudah di TP sebelumnya`, `Lainnya`, serta setiap alasan GENERAL yang tersedia. Gunakan ID master staging, bukan ID tebakan.

## 4. Cara pencatatan

Status: `NOT RUN` belum diuji; `PASS` sesuai seluruh hasil wajib; `FAIL` ada penyimpangan; `BLOCKED` prasyarat/metode uji belum tersedia. `N/A` hanya dengan alasan dan persetujuan pemilik, tidak untuk melewati gate wajib.

Setiap ID wajib punya catatan hasil aktual pada log bagian 11, termasuk environment, fixture, bukti, dan defect bila ada. Tabel skenario berikut merupakan register awal; ubah status berdasarkan observasi nyata.

## 5. Login, sesi, dan isolasi toko

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| AUTH-01 | Login A1 dengan kredensial valid; logout; ulangi dengan password salah dan akun tidak dikenal | Login valid menampilkan identitas toko benar; kegagalan seragam tanpa bocoran keberadaan akun; password tidak dipotong/di-trim | NOT RUN |
| AUTH-02 | Login akun referensi store/role tidak valid; login akun role lain yang referensinya valid | Referensi invalid ditolak; tidak menerapkan allowlist Store/Admin yang sudah dibatalkan pemilik; akun valid tetap dibatasi toko sesi | NOT RUN |
| AUTH-03 | Login, reload, tunggu expiry; ulangi dengan storage browser/iframe diblokir | Sesi mengikuti expiry absolut tanpa diperpanjang; data privat dibersihkan saat habis; fallback memory bekerja, reload dapat meminta login lagi | NOT RUN |
| AUTH-04 | Logout lalu buka ulang detail; login B1 setelah A1; uji respons A1 yang terlambat di harness | Token lama tidak memberi akses; tidak ada flash atau hasil akun A pada sesi B | NOT RUN |
| AUTH-05 | A1 mencari/membuka ID artikel dan hasil feedback toko B, termasuk request langsung dengan ID yang diketahui operator | Tidak ada data B; akses ID lintas toko ditolak `404 NOT_FOUND`; parameter browser tidak dapat mengganti store/PIC | NOT RUN |
| AUTH-06 | Simulasikan `401`/`403` saat membaca dan submit; outage master/Redis | Sesi invalid dibersihkan; outage gagal tertutup dengan pesan aman, tidak bypass auth dan tidak membocorkan stack/secret | NOT RUN |
| AUTH-07 | Picu limiter login/baca secara terkendali; coba lagi sebelum/sesudah cooldown | `429` menyertakan `Retry-After`; UI memberi waktu tunggu; tidak ada retry mutasi otomatis | NOT RUN |

## 6. Daftar dan detail artikel

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| ART-01 | Login A1; cari SKU nol awal dan nama beda kapital; buka SKU sama pada dua batch | Hanya toko A; nol awal utuh; grouping store–SKU–batch tidak bercampur | NOT RUN |
| ART-02 | Filter batch/status; pindah halaman 2; ubah filter/cari; reset | Satu card berisi toolbar, tabel dan pagination; total/data dari server benar; perubahan filter/cari kembali halaman 1 | NOT RUN |
| ART-03 | Cari hasil nihil; buka toko tanpa artikel; reset | Empty state jelas; toolbar/reset tetap tersedia; tidak ada data lama tertinggal | NOT RUN |
| ART-04 | Buka D1, D3, D4; kembali ke daftar | Detail seluruh invoice tanpa truncation; jumlah dan total qty benar; batch tidak bergabung; fokus kembali ke pemicu/heading yang sesuai | NOT RUN |
| ART-05 | Periksa presentasi daftar/detail dan D5 | PENDING merah disertai label; detail dua summary card; tanpa card Jumlah Kejadian, nilai uang, atau label zona waktu; timestamp raw; nama kosong tidak gagal dan fallback `-` | NOT RUN |
| ART-06 | Buka artikel DONE/REVIEW dan hasil legacy | DONE read-only; REVIEW memblokir feedback baru; hasil tanpa `workStatus` dan field kosong; seluruh nilai legacy nonblank, PIC, timestamp raw, nol awal tetap terlihat | NOT RUN |
| ART-07 | Buka D5 dengan teks menyerupai HTML; uji nama kosong | HTML tampil literal, tidak dieksekusi; nama kosong tidak menghasilkan error parser | NOT RUN |
| ART-08 | Refresh; simulasikan detail hilang `404`, baca `429`, network/`503`; ganti artikel saat request lambat | Pesan/retry sesuai; cooldown dihormati; tidak menampilkan respons artikel lama; Refresh memperbarui data tanpa POST | NOT RUN |

## 7. Form feedback, Dialog, dan error

Jalankan FB-02 untuk **setiap tiga pilihan TP**; FB-03 untuk **setiap alasan master**. Catat setiap variasi terpisah pada log. Skenario sukses memerlukan salinan staging yang siap tulis atau harness terisolasi; harness tidak menggantikan gate Sheets pada bagian 8.

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| FB-01 | Buka detail PENDING; tekan `Input Feedback Store`; tutup tanpa perubahan | Tombol rounded berada dalam card SKU/nama sejajar status; Dialog berjudul; tidak ada layout jump card loading feedback; fokus kembali ke pemicu | NOT RUN |
| FB-02 | Pilih tiap TP; kosongkan field wajib; uji qty `0`, negatif, separator ribuan, lalu desimal positif dan qty melebihi incomplete; isi dokumen `000007` | Qty TP positif dan dokumen wajib; invalid tidak dikirim; fokus ke field invalid; qty melebihi incomplete diizinkan; nomor tetap teks | NOT RUN |
| FB-03 | Pilih Tidak di TP dan tiap alasan; coba kosong lalu isi field wajib | Sudah terjual wajib receipt; sebelumnya wajib tujuan teks bebas dan dokumen; Lainnya wajib detail; GENERAL tanpa tambahan wajib, detail opsional | NOT RUN |
| FB-04 | Isi beberapa receipt/dokumen dalam satu field; uji batas panjang dan satu karakter di atas batas | Teks utuh, nol awal terjaga; qty maksimal 32 karakter, dokumen/receipt/tujuan 256, detail 2000; pelanggaran ditolak jelas | NOT RUN |
| FB-05 | Isi cabang TP lalu ubah ke NOT_TP/alasan lain; cancel lalu confirm | Cancel mempertahankan pilihan/draft; confirm membersihkan field tidak relevan; field inactive tidak ikut disimpan; detail tetap dipertahankan selama cabang NOT_TP sesuai aturan form | NOT RUN |
| FB-06 | Ubah draft; tutup lewat Escape, klik luar, ikon; cancel/confirm; ulangi lewat Kembali ke Daftar, menu Bucket Artikel, Refresh, Keluar | Konfirmasi buang perubahan; cancel menjaga draft; confirm membuang; buka lagi form bersih; expiry tetap boleh membersihkan sesi | NOT RUN |
| FB-07 | Submit sambil respons ditunda; klik dua kali/Enter; coba tutup dan navigasi | Satu POST saja; form disabled/pending; close dan navigasi diblokir selama request; tidak ada submit ganda | NOT RUN |
| FB-08 | Submit sukses dengan respons valid lalu kembali ke daftar | Dialog tutup; satu toast sukses; fokus heading hasil; hasil read-only; detail/list diperbarui; status DONE terkonfirmasi | NOT RUN |
| FB-09 | Simulasikan `400`, `409 SOURCE_CHANGED`, `FEEDBACK_EXISTS`, `REVIEW_REQUIRED`, `WRITE_BUSY` | Toast bertipe dan Alert sesuai; tidak ada sukses palsu; perubahan sumber meminta muat ulang; existing dibaca ulang tanpa POST; review/busy tetap memblokir sesuai state | NOT RUN |
| FB-10 | Simulasikan `429` dan `503` pada submit | Error/cooldown jelas; `Retry-After` dihormati; tidak retry POST otomatis; hasil tidak pasti diperlakukan ambigu, bukan aman dikirim ulang | NOT RUN |
| FB-11 | Hilangkan respons submit; tekan `Periksa Hasil`; uji GET hasil lengkap, `null`, dan PENDING | Warning belum terkonfirmasi; pemeriksaan GET-only; hasil lengkap dapat dikonfirmasi; null/PENDING tidak membuka retry; Alert/tombol recovery tetap tersedia setelah modal ditutup | NOT RUN |
| FB-12 | Master opsi kosong/invalid/tidak tersedia; ubah master sebelum submit; kirim nilai invalid melalui harness | Submit diblokir atau divalidasi ulang server; tidak fallback input bebas dan tidak mempercayai opsi lama dari client | NOT RUN |

## 8. Staging Sheets, concurrency, dan recovery operator

**Peringatan:** Semua perubahan berikut hanya pada salinan staging yang disetujui. Hentikan pengujian bila target spreadsheet tidak dapat dipastikan. Redis writer gate tidak melindungi dari penulisan AppSheet. Jangan menghapus gate atau audit untuk memaksa tes lanjut.

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| OPS-01 | Operator verifikasi target/ACL/header; login dan baca master/artikel staging | Smoke test layanan nyata lulus; struktur legacy tetap; kegagalan akses tidak disamarkan sebagai data kosong | NOT RUN |
| OPS-02 | Snapshot D1 dan kelompok B; submit D1 dua invoice; bandingkan sebelum/sesudah dan buka AppSheet | Tepat satu Input.id sama dengan Key Unique; Input `Status Pengerjaan = Not Done`; seluruh Data terkait `Done`/`NO`; kelompok lain identik; header/formula/automation utuh; AppSheet membaca hasil | NOT RUN |
| OPS-03 | Periksa 20 cell Input, audit, nomor `000007`, qty dan konteks dua invoice | Key/Invoice/Reason dari ID sumber minimum lexicographic; Qty Incomplete total desimal tepat; PIC dari NIK sesi; Created at teks `M/D/YYYY H:mm:ss` Asia/Jakarta; audit actorId benar dan COMMITTED; NOT_TP menyimpan Qty TP/dokumen TP kosong | NOT RUN |
| OPS-04 | A1 dan A2 submit kelompok sama hampir bersamaan; ulangi lintas dua instance API | Maksimal satu feedback; request lain mendapat busy/existing/konflik sesuai kondisi; Created at dan isi pertama tidak ditimpa | NOT RUN |
| OPS-05 | Ubah sumber sesudah detail terbuka, sebelum submit | Server membaca sumber fresh; stale sourceVersion ditolak; tidak ada append/status update memakai snapshot lama | NOT RUN |
| OPS-06 | Hilangkan respons sesudah atomic commit melalui fault injection; baca hasil tanpa POST ulang | Tidak ada duplikasi; read-back lengkap dapat mengonfirmasi sukses; UI jika ambigu hanya GET untuk memeriksa; audit/status/hasil cocok | NOT RUN |
| OPS-07 | Simulasikan PREPARED tanpa business commit; restart instance; operator lakukan rekonsiliasi | Writer tetap blocked sesudah restart; tidak append ulang otomatis; keputusan recovery mengikuti prosedur di bawah | NOT RUN |
| OPS-08 | Setelah feedback, operator tambahkan sumber pada salinan di luar window write; uji NO tanpa Input | UI REVIEW; hasil lama read-only; tidak membuat feedback kedua atau otomatis memberi NO pada baris baru; perhitungkan TTL cache baca hingga 30 detik | NOT RUN |
| OPS-09 | Latih prosedur pencegahan AppSheet reorder/write saat window submit/recovery | Operator mampu menjamin single-writer G6; jika tidak, gate gagal dan submit tidak boleh dirilis | NOT RUN |
| OPS-10 | Uji outage Google Sheets/Redis dan read-back mismatch pada harness/staging terisolasi | Tidak sukses palsu/duplikasi; write tidak pasti gagal tertutup dan gate tetap tertahan; error publik tanpa secret | NOT RUN |

### Prosedur recovery yang wajib diamati pada OPS-07

1. Hentikan semua writer aplikasi dan AppSheet/operator pada cakupan terkait. Pastikan request lama sudah terminal, bukan sekadar koneksi browser ditutup.
2. Rekonsiliasi **read-only** operationId, owner gate, journal, Input, seluruh Data sumber, actor, payload dan status. Rekam bukti tersanitasi.
3. Jika audit COMMITTED dan seluruh hasil exact cocok, operator berwenang dapat melepas gate milik operasi tersebut melalui prosedur operasional yang disetujui; jangan melepas owner lain.
4. Jika PREPARED tanpa efek bisnis, jangan append ulang atau menghapus PREPARED sebelum dipastikan tidak ada write in-flight dan pemilik menyetujui tindak lanjut. Dokumen ini bukan izin membuat state recovery/schema/endpoint unlock baru.
5. Jika bukti tidak lengkap atau hasil parsial/mismatch, tetap blocked dan eskalasi. Jangan menganggap timeout sebagai bukti tidak terjadi mutasi.

## 9. Browser, responsif, dan embed

Jalankan tiap skenario UX relevan pada lebar **360, 768, dan 1280 px**. Catat PASS per ukuran, bukan satu hasil untuk semua ukuran. Ulangi alur login–daftar–detail–feedback–logout pada akses langsung dan iframe Google Sites staging approved.

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| UX-01 | Buka daftar/detail/Dialog pada tiga ukuran; scroll tabel/form | Tidak ada kontrol terpotong; tabel boleh scroll horizontal; Dialog tidak keluar viewport; submit dapat dijangkau; sidebar mobile usable | NOT RUN |
| UX-02 | Navigasi Tab/Shift+Tab/Enter/Escape; operasikan Select; buka/tutup Dialog dan konfirmasi dirty | Fokus terlihat; title/label terbaca; fokus terkurung di Dialog aktif; Select dapat digunakan keyboard; fokus kembali benar saat cancel/close/sukses | NOT RUN |
| UX-03 | Uji tema yang tersedia, badge, error, pending dan toast | Kontras terbaca; status bukan warna saja; error terkait field; pending terbaca; tidak ada toast sukses palsu atau duplikat | NOT RUN |
| EMB-01 | Akses langsung dan iframe approved: login, baca, submit fixture baru, reload, logout | Alur setara; CORS/CSP sesuai origin dan seluruh ancestor nyata; frontend embed bekerja tanpa menonaktifkan kontrol keamanan | NOT RUN |
| EMB-02 | Blokir storage iframe; uji expiry, dirty close, 429 dan timeout ambigu dalam iframe | Fallback memory aman; sesi/data dibersihkan; guard sama; jika embed tidak didukung, arahkan buka langsung tanpa token URL/postMessage | NOT RUN |
| EMB-03 | Operator periksa response header staging dan bundle publik | Data privat `Cache-Control: no-store`; CSP frontend membatasi resource/connect-src/frame-ancestors approved; tidak ada wildcard/null origin atau secret backend dalam bundle | NOT RUN |
| UX-04 | Jalankan development StrictMode; ganti artikel cepat, reload dan logout saat GET pending | Cleanup/abort benar; tidak ada data sesi/kelompok lama; StrictMode tidak menyebabkan POST otomatis | NOT RUN |

## 9A. Offline Feedback Excel

Skenario Excel desktop dan batas operator tetap gate manual. Automated Node tests bukan bukti kompatibilitas desktop Excel, browser, embed, atau write staging.

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| EXL01 | Export dua artikel PENDING dengan SKU/dokumen nol awal; buka di Excel desktop | Dropdown H/K berfungsi; source terkunci; teks/nol awal utuh | NOT RUN |
| EXL02 | Ketik lalu paste TP/SLoc asing | Input invalid ditolak; seluruh file ditolak server-side tanpa write | NOT RUN |
| EXL03 | Coba field wajib kosong/asing pada setiap cabang TP dan alasan | Issue per kolom benar; nol tersimpan | NOT RUN |
| EXL04 | Perbaiki workbook koreksi dan upload ulang | Input aman dipertahankan; dropdown utuh; preview valid | NOT RUN |
| EXL05 | Sortir, hapus/tambah/duplikasi baris, ubah source/header/metadata | Sortir diterima; tamper dan membership invalid ditolak | NOT RUN |
| EXL06 | 100 baris, baris terakhir invalid | Seluruh file ditolak; tidak ada PREPARED atau business write | NOT RUN |
| EXL07 | Konfirmasi valid dua kali; submit online saat preview | Tepat satu batch; replay tidak menggandakan; stale preview ditolak | NOT RUN |
| EXL08 | Putuskan koneksi saat confirm, reload, periksa status | Tidak ada POST otomatis; ambiguity tetap terkunci; hanya COMMITTED membuka lock | NOT RUN |
| EXL09 | Expire export/preview atau evict snapshot Redis | Pesan re-export/revalidate; tidak mempercayai metadata file | NOT RUN |
| EXL10 | Download otomatis diblokir di Google Sites iframe | Download manual tetap tersedia; UI tidak mengaku download sukses | NOT RUN |
| EXL11 | Keyboard/screenreader dan lebar 360/768/1280 | Label/fokus/scroll/close sesuai; tidak ada request ganda | NOT RUN |
| EXL12 | 100 artikel/500 source rows, ZIP berbahaya dan timeout pada container 384 MiB | Batas ditegakkan; server tetap sehat | NOT RUN |
| EXL13 | Dua instance API berbagi Redis; batch berbarengan submit online | Satu writer; tak ada partial write atau auto-unlock | NOT RUN |

## 9B. Offline Feedback Excel Progresif dan Kartu Ringkasan

Skenario desktop Excel, browser/embed, kapasitas, dan operator staging pada bagian ini adalah **gate rilis manual** untuk [Offline Feedback Excel Progresif](superpowers/plans/2026-12-10-offline-feedback-excel-progresif.md). Seluruh skenario manual di bawah berstatus `NOT RUN` sampai dijalankan nyata pada salinan staging yang disetujui. Automated checks dicatat terpisah sebagai baseline regresi kode dan **bukan** bukti kompatibilitas Excel desktop, browser/embed, kapasitas kontainer, atau write Google Sheets/Redis staging.

### Baseline verifikasi otomatis (terpisah dari UAT manual)

Baseline berikut dijalankan pada working tree `stg` sebelum eksekusi UAT staging:

| Pemeriksaan | Hasil | Catatan |
|---|---|---|
| `npm --prefix backend test` | PASS (285/285) | 0 fail, 0 skipped (~26,9 dtk) |
| `npm --prefix frontend run test:auth` | PASS (25/25) | 0 fail |
| `npm --prefix frontend run test:articles` | PASS (5/5) | 0 fail |
| `npm --prefix frontend run test:feedback` | PASS (15/15) | 0 fail |
| `npm --prefix frontend run test:feedback-import` | PASS (30/30) | 0 fail |
| `npm --prefix frontend run test:monitoring` | PASS (1/1) | 0 fail |
| `npm --prefix frontend run lint` | PASS | `eslint .` tanpa error/warning |
| `npm --prefix frontend run build` | PASS | `tsc -b && vite build` (2628 modul; catatan warning ukuran chunk `index-*.js` >500 kB) |
| `git diff --check` | PASS | Tidak ada masalah whitespace/patch |
| `npm --prefix backend audit --omit=dev` | 8 temuan transitif (6 moderate, 2 high) | Seluruhnya transitif via `exceljs@4.4.0`: existing `uuid <11.1.1` (moderate), serta `unzipper <=0.12.3` (high) dan `glob <=14.0.5` (moderate). `jszip@3.10.2` 0 temuan. Tidak dilakukan `--force` upgrade. |
| `npm --prefix backend run test:redis` | NOT RUN | Tidak ada Redis uji terisolasi yang disetujui pada lingkungan lokal (`backend/.env.test` tidak ada). |

### Fixture dan ukuran wajib

| Kode | Isi / Ukuran |
|---|---|
| P1 | 150 artikel `PENDING` lintas batch: 20 valid + 10 invalid + 120 kosong (putaran 1 → preview 20 → simpan 20 → file lanjutan 130) |
| P2 | 200 artikel lintas batch/filter (1 XLSX `feedback-toko.xlsx`), mencakup SKU/dokumen nol awal, `DONE`, dan `REVIEW` |
| P3 | 250 artikel (batas atas 1 XLSX) dan 251+ artikel (1 ZIP `feedback-toko.zip` berisi `feedback-001.xlsx`, `feedback-002.xlsx`, dst.) |
| P4 | Toko terbesar di staging, data teks panjang/maksimum, 2 export paralel, dan koreksi terbesar (termasuk skenario melampaui 2 MiB / ZIP koreksi) |
| P5 | 100 grup / 500 baris Data sumber untuk satu batch bisnis (cap internal 1 MiB) |
| P6 | Grup `PENDING` dengan >500 baris Data sumber (harus masuk `Status Artikel` bertanda `Perlu penanganan operator`) |
| P7 | Workbook v1 lama (memicu `409 LEGACY_TEMPLATE`) dan snapshot/file koreksi kedaluwarsa (`404`) |

### Kartu ringkasan toko (4 kartu lintas batch)

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| SUM-01 | Login toko dengan data lintas batch berisi `DONE`, `PENDING`, `REVIEW`; uji juga toko 0 artikel dan hampir penuh (mis. 999/1000) | Tampil 4 kartu tepat sebelum daftar: Total Artikel (`Semua batch toko`), Selesai (`Feedback tersimpan`), Belum Feedback (`pending + review` dengan breakdown `N siap diisi · M perlu review` bila `REVIEW > 0`), Progress (`id-ID`, maks. 1 desimal, `0%` saat kosong, cap `99,9%` sebelum penuh, `100%` hanya jika `done === total > 0`) | NOT RUN |
| SUM-02 | Terapkan pencarian nihil, filter batch/status, dan pindah halaman 2 | Keempat kartu tetap tampil saat tabel terfilter kosong dan angka tidak berubah oleh filter/pencarian/pagination; filter tabel `Belum Feedback` tetap menyaring `PENDING` | NOT RUN |
| SUM-03 | Simpan feedback (online dan Excel progresif), lalu tekan Refresh; uji juga respons backend tanpa `storeSummary` | Tidak ada kenaikan optimistik dari receipt sebelum snapshot sumber membuktikan; saat `storeSummary` absen tampil `Ringkasan belum tersedia` (bukan angka nol) | NOT RUN |
| SUM-04 | Uji keyboard, screenreader, kontras, dan lebar **360, 768, dan 1280 px** | Progress bar berlabel terbaca screenreader; hirarki angka dan breakdown jelas tanpa teks terpotong di ketiga ukuran (catat hasil per ukuran) | NOT RUN |

### UAT Excel desktop progresif

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| PRO-01 | Terapkan filter/pencarian, lalu klik `Unduh Semua Artikel Toko` pada P2 (200 artikel lintas batch); buka di Excel desktop | Mengabaikan filter/pagination; menghasilkan 1 XLSX `feedback-toko.xlsx`; SKU/dokumen nol awal utuh; sheet `Feedback` kolom A:G terkunci, H:O dropdown/teks bekerja; `DONE`/`REVIEW` masuk sheet terkunci `Status Artikel` | NOT RUN |
| PRO-02 | Unduh toko P3 (251+ artikel); ekstrak `feedback-toko.zip` dan upload tiap bagian (`feedback-001.xlsx`, dst.); coba upload ZIP luar langsung | 1 ZIP berisi seluruh XLSX bernomor; tiap bagian editable mandiri dan bisa diupload setelah diekstrak; ZIP luar ditolak saat diupload; tidak memicu banyak unduhan browser per bagian | NOT RUN |
| PRO-03 | Pada P1 (150 artikel), isi 20 valid + 10 invalid + biarkan 120 kosong; upload, cek preview, konfirmasi simpan, buka file lanjutan | Preview menampilkan tepat 20 siap simpan dan 130 tersisa; konfirmasi menyimpan tepat 20; file lanjutan berisi tepat 130 (10 invalid membawa alasan di `Kesalahan` + teks aman tanpa formula aktif; 120 kosong tanpa tanda kesalahan) | NOT RUN |
| PRO-04 | Putaran kedua: isi dan upload file lanjutan 130; uji juga upload ulang file asli 150 sesudah commit | File lanjutan diproses normal untuk sisa artikel; upload ulang file asli melewati yang sudah `DONE` (`skippedCount`) tanpa menulis duplikasi feedback | NOT RUN |
| PRO-05 | Upload workbook template v1 lama melalui UI progresif | Server membalas `409 LEGACY_TEMPLATE` (header `X-Feedback-Legacy-Export-Id` untuk owner terverifikasi) dan frontend fallback ke validasi all-or-nothing v1 tanpa write parsial | NOT RUN |
| PRO-06 | Unduh toko dengan fixture P6 (grup `PENDING` >500 baris sumber) | Grup tampil di sheet terkunci `Status Artikel` bertanda `Perlu penanganan operator`, tidak dipecah lintas file, dan jumlahnya tampil di dialog | NOT RUN |
| PRO-07 | Isi input teks panjang mendekati batas field/file dan uji koreksi berukuran besar (P4) | Batas upload 2 MiB ditegakkan; jika hasil koreksi melebihi 2 MiB, server mengirim ZIP koreksi (`feedback-<uuid>-lanjutan.zip`) lengkap tanpa mengirim potongan sebagai sukses | NOT RUN |
| PRO-08 | Uji file koreksi/snapshot kedaluwarsa atau ter-evict di Redis (P7) | Respons `404` menampilkan petunjuk unduh ulang; UI **tidak** menyatakan `404` berarti feedback belum tersimpan; bila hasil write ambigu, operator memeriksa jurnal | NOT RUN |

### UAT browser, embed, dan recovery UI progresif

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| PRO-09 | Jalankan ekspor dan konfirmasi di iframe Google Sites staging dengan unduhan otomatis diblokir browser/iframe | Tombol manual `Unduh File Lanjutan` tetap tersedia; UI tidak mengklaim file sudah terunduh | NOT RUN |
| PRO-10 | Setelah konfirmasi (sukses maupun timeout/putus koneksi), lakukan refresh daftar artikel dan reload penuh halaman | Dialog tetap stabil saat refresh; tombol manual `Unduh File Lanjutan` tetap tersedia sesudah refresh/reload; recovery pasca-reload hanya memanggil `GET /operations/:previewId/status` (read-only) tanpa POST otomatis, dan menjaga lock hingga `COMMITTED` terbukti | NOT RUN |
| PRO-11 | Filter tabel hingga hasil kosong, lalu buka dialog Excel progresif dan unduh/upload | Kartu ringkasan dan tombol `Unduh Semua Artikel Toko` tetap tersedia serta mengunduh seluruh artikel toko lintas batch | NOT RUN |
| PRO-12 | Uji navigasi keyboard (Tab/Shift+Tab/Enter/Escape), fokus, screenreader, dan tata letak dialog/kartu pada **360, 768, dan 1280 px** | Tidak ada kontrol terpotong, fokus terjaga di dialog, label terbaca, tombol rounded sesuai desain; catat status per lebar layar | NOT RUN |

### UAT operator staging, kapasitas, dan matriks risiko rilis

| ID | Langkah | Hasil wajib | Status |
|---|---|---|---|
| PRO-OPS-01 | Ukur waktu, RSS backend, dan perilaku browser pada 200, 250, 251, toko terbesar, data maksimum, 2 export paralel, dan koreksi terbesar (P2–P4) | Seluruh operasi selesai di bawah timeout binary 60 detik dan tidak OOM pada limit kontainer target; satu job generasi aktif per proses (429 `FILE_PROCESSING_BUSY` + `Retry-After` saat sibuk); tidak pernah mengirim potongan sebagai sukses | NOT RUN |
| PRO-OPS-02 | Jalankan simpan 100 grup / 500 baris sumber (P5) pada Google Sheets staging dengan cap internal 1 MiB, simulasi ketidakpastian transport, dan 2 instance API | Maksimal satu `spreadsheets.batchUpdate` bisnis per konfirmasi; koordinasi single-writer AppSheet dan recovery operator berjalan sesuai prosedur G6/OPS-07 | NOT RUN |
| PRO-OPS-03 | Uji replay confirm, crash/timeout setelah commit, dan download file lanjutan gagal | Read-back tepat-set dan fail-closed mencegah duplikasi; projection recovery tersimpan sebelum write; koreksi dapat diunduh ulang secara read-only tanpa upload ulang; jumlah Selesai tidak naik sebelum sumber membuktikan | NOT RUN |
| PRO-OPS-04 | Uji perubahan sumber/master antara validate dan confirm | Server memvalidasi ulang freshness di bawah writer gate; menolak `409 IMPORT_PREVIEW_STALE` sebelum `PREPARED` tanpa write parsial | NOT RUN |
| PRO-OPS-05 | Pantau memori dan evictions Redis staging saat beban paket progresif dan TTL habis | Batas 512 KiB/record dan 8 MiB/paket ditegakkan; TTL asli tidak diperpanjang; petunjuk unduh ulang tampil saat expired/evicted; write ambigu direkonsiliasi lewat jurnal tanpa menganggap 404 = belum tersimpan | NOT RUN |
| PRO-OPS-06 | Verifikasi ukuran paket untuk **toko terbesar** di staging/target rilis | Jika toko terbesar muat dalam batas paket, catat ukuran aktual; **jika melebihi batas (`413 EXPORT_PACKAGE_TOO_LARGE`), tahan rilis untuk toko tersebut** sampai ada jalur unduh lengkap dengan pemecahan lanjut atau jalur operator tervalidasi | NOT RUN |

#### Matriks risiko rilis (ringkasan verifikasi Task 5)

| Risiko | Mitigasi & bukti wajib | Skenario | Status |
|---|---|---|---|
| CPU/memori backend dan browser (200+ artikel, teks panjang, export paralel) | Split 250, byte budget (XLSX ≤2 MiB, ZIP ≤16 MiB, maks. 40 bagian), local generation slot, account/store limiter, ZIP dibangun sekali dari bagian bounded. Ukur waktu/RSS/klien pada 200, 250, 251, toko terbesar, data maks., 2 export paralel, koreksi terbesar (<60 dtk, tanpa OOM); jangan kirim potongan sebagai sukses. | PRO-01, PRO-02, PRO-07, PRO-OPS-01, PRO-OPS-06 | NOT RUN |
| Sheets quota/timeout atau AppSheet menulis bersamaan | Snapshot/reads bersama, 1 batch bisnis/putaran (maks. 100 grup, 500 baris, cap internal 1 MiB). Ukur staging 100 grup/500 baris, transport ambigu, 2 instance; koordinasi single-writer AppSheet & recovery operator wajib. | PRO-OPS-02, OPS-07, OPS-09 | NOT RUN |
| Feedback ganda, input hilang, atau status hijau palsu | Read-back tepat-set, fail-closed, projection recovery sebelum write, koreksi read-only ulang, revalidasi freshness. Uji replay, crash/timeout, download gagal; jangan menaikkan Selesai sebelum sumber membuktikan. | SUM-03, PRO-03, PRO-04, PRO-10, PRO-OPS-03, PRO-OPS-04 | NOT RUN |
| Status `REVIEW` rancu, data filter menyesatkan, koreksi tertutup refresh | Breakdown pada kartu, label scope semua batch, dialog stabil saat refresh, tombol unduh manual, format `id-ID`, uji keyboard/fokus di 360/768/1280 px. | SUM-01, SUM-02, SUM-04, PRO-09, PRO-10, PRO-11, PRO-12 | NOT RUN |
| Redis penuh/TTL habis saat file masih dipegang | Batas 512 KiB/record dan 8 MiB/paket, TTL asli tidak diperpanjang, pantau memori/evictions staging, petunjuk unduh ulang, recovery jurnal bila write ambigu; jangan menyatakan 404 berarti belum tersimpan. | PRO-08, PRO-OPS-05 | NOT RUN |

## 10. Pengukuran target respons <1 detik

Cache sudah dibuat, tetapi target belum terbukti. Usulan acceptance berikut perlu disahkan pemilik sebelum hasil dinilai; jangan mengubah definisi sesudah pengukuran untuk meloloskan target.

- Ukur waktu tindakan pengguna hingga konten siap dipakai, bukan hanya response API. Rekam durasi API terpisah.
- Ukur login, daftar awal, filter/pagination, detail, buka Dialog, dan submit secara terpisah. Submit tetap membaca Sheets fresh; jangan mengorbankan integritas demi latency.
- Pisahkan cold cache (cache kosong/TTL habis, disiapkan operator) dan warm cache; jangan menghapus Redis bersama.
- Gunakan volume staging representatif dan catat perangkat/jaringan, cache state, jumlah request serta TTL. Ambil minimal 20 sampel per kondisi; laporkan median, p95, maksimum dan error count. Usulan gate: p95 <1000 ms untuk setiap alur yang disetujui; cakupan cold/warm dan submit diputuskan eksplisit oleh pemilik.
- Setelah submit, baca ulang daftar/detail; data yang baru diubah tidak boleh kembali ditampilkan PENDING karena cache lama. Perubahan eksternal dapat menunggu TTL bucket-source 30 detik; master 60 detik; opsi feedback 300 detik. Submit tetap memvalidasi sumber/master opsi fresh.

| ID | Alur | Cold/warm | Sampel | Median ms | p95 ms | Maks ms | Error | Status |
|---|---|---|---|---|---|---|---|---|
| PERF-01 | Login | Belum diisi | 0 | - | - | - | - | NOT RUN |
| PERF-02 | Daftar awal/filter/pagination, catat terpisah | Belum diisi | 0 | - | - | - | - | NOT RUN |
| PERF-03 | Detail | Belum diisi | 0 | - | - | - | - | NOT RUN |
| PERF-04 | Buka Dialog | Belum diisi | 0 | - | - | - | - | NOT RUN |
| PERF-05 | Submit hingga hasil terkonfirmasi | Belum diisi | 0 | - | - | - | - | NOT RUN |

**Persetujuan definisi target, kondisi, dan cakupan:** Belum diisi.

## 11. Log hasil dan defect

Salin baris untuk setiap variasi TP/alasan, ukuran layar, akses direct/embed, browser, dan pengulangan yang diperlukan. Satu ID boleh memiliki beberapa baris; ID hanya PASS jika seluruh variasi wajib lulus.

| ID/variasi | Waktu | Tester | Build/browser/width/direct atau embed | Fixture | Hasil aktual | Status | Bukti tersanitasi | Defect |
|---|---|---|---|---|---|---|---|---|
| Belum diisi | - | - | - | - | Belum dijalankan | NOT RUN | - | - |

| Defect ID | Skenario | Severity | Langkah reproduksi | Aktual vs wajib | Penanggung jawab | Status/retest |
|---|---|---|---|---|---|---|
| Belum diisi | - | - | - | - | - | - |

Severity: **Critical** untuk kebocoran lintas toko, bypass akses, kehilangan/duplikasi/korupsi data; **High** untuk alur utama/guard recovery gagal; **Medium** untuk fungsi terganggu dengan workaround aman; **Low** untuk kosmetik tanpa dampak akses/integritas. Jangan melampirkan token atau credential pada laporan.

## 12. Gate penerimaan dan sign-off

| Gate | Bukti yang dibutuhkan | Status |
|---|---|---|
| Auth R15 dan artikel R48 | AUTH, ART, UX; login/list/detail sesuai scope dan isolasi toko | NOT RUN |
| Artikel R49 | OPS-01, pembacaan Sheets staging nyata | NOT RUN |
| UI Task 4 dan feedback R61 | FB, UX pada 360/768/1280; fokus, Dialog, Select, toast dan satu POST | NOT RUN |
| R65 | OPS-02/03, snapshot before/after dan kompatibilitas AppSheet | NOT RUN |
| R66 | OPS-06/07/10, recovery dengan bukti rekonsiliasi | NOT RUN |
| R67 | OPS-08/09, konflik eksternal dan single-writer G6 | NOT RUN |
| R50/R68 dan embed auth | EMB, UAT direct/iframe approved, mobile/storage/expiry | NOT RUN |
| Target <1 detik | Definisi disahkan dan PERF terukur pada volume representatif | NOT RUN |
| Ringkasan Toko (4 kartu) | SUM-01 s.d. SUM-04; lintas batch, breakdown REVIEW, format `id-ID`, tanpa kenaikan optimistik, 360/768/1280 px | NOT RUN |
| Offline Feedback Excel Progresif (Desktop & Browser/Embed) | PRO-01 s.d. PRO-12; 200/251+ ZIP, 150→20+130, putaran kedua, legacy v1, >500 operator, koreksi kedaluwarsa, Google Sites embed, refresh/reload recovery | NOT RUN |
| Kapasitas & Operator Staging Progresif | PRO-OPS-01 s.d. PRO-OPS-06; ukur 200/250/251/toko terbesar/2 paralel (<60 dtk, tanpa OOM), 100 grup/500 baris (cap 1 MiB), 2 instance, Redis memori/evictions, single-writer AppSheet, dan gate kapasitas toko terbesar (`413 EXPORT_PACKAGE_TOO_LARGE` menahan rilis toko terdampak) | NOT RUN |

Syarat penerimaan:

- Seluruh skenario wajib PASS dengan bukti; tidak ada Critical/High terbuka. Temuan lain memerlukan keputusan pemilik tercatat.
- Gate wajib `NOT RUN`, `BLOCKED`, atau `FAIL` berarti fitur terkait belum diterima; automated checks/harness bukan bukti gate layanan nyata atau browser selesai.
- Tidak ada izin write produksi atau deployment otomatis dari dokumen ini. Aktivasi produksi memerlukan persetujuan pemilik terpisah setelah gate operator lulus.
- Update `docs/MEMORY.md` dengan hasil nyata, blocker, dan langkah berikutnya; jangan menandai selesai berdasarkan checklist kosong.

| Peran | Nama | Keputusan | Tanggal | Catatan/bukti |
|---|---|---|---|---|
| Tester Store | Belum diisi | Belum menerima | - | - |
| Operator Sheets/AppSheet | Belum diisi | Belum menerima | - | - |
| Penanggung jawab teknis | Belum diisi | Belum menerima | - | - |
| Pemilik produk | Belum diisi | Belum menerima | - | - |

**Kesimpulan pelaksanaan:** Belum dijalankan.

**Blocker/aksi berikutnya:** Isi environment, sahkan dataset staging dan definisi latency, lalu jalankan UAT UI; lanjutkan gate operator dan embed sesuai kesiapan.
