# Product Requirements Document — Feedback Bucket List

**Versi:** 2.0 — Backend Go Fiber v3, Progressive Offline Excel v2, CSV-Only Source Import, Monitoring Batch baca-saja & Data Table TanStack v9

**Tanggal:** 2026-12-29

**Status:** Spesifikasi diselaraskan dengan rewrite backend **Go 1.27.5 + Fiber v3.8 + Redis 8.6** (target baseline rilis SemVer `v1.0.0`). Jalur Offline Feedback Excel v1 legacy dihapus (hanya Progressive v2 yang didukung), dan Admin Source Import hanya menerima CSV UTF-8. Automated checks menjadi syarat setiap task; UAT browser manual dan gate staging dengan Google Sheets/Redis nyata tetap wajib sebelum rilis produksi.

## 1. Tujuan Produk

Feedback Bucket List membantu toko menindaklanjuti artikel yang mengalami incomplete sales melalui **satu binary Go Fiber v3 + Redis 8.6** yang seragam dengan standar arsitektur `retur-app`, `packing-app`, dan `komplain-web`. Alur utama toko mencakup login → daftar artikel toko → feedback bersyarat (online atau Offline Feedback Excel Progressive v2) → selesai. Monitoring Batch baca-saja dan Admin Source Import CSV-only tersedia khusus untuk role `1` dan `2`. Upload/download melalui AppSheet existing tetap kompatibel. PRD ini menjadi acuan utama bersama `docs/system-design.md` dan `docs/security-design.md`.

Tujuan utama:

- Mempercepat feedback melalui satu form per store–SKU–batch.
- Tetap menampilkan seluruh invoice, tanggal incomplete, alasan, dan kuantitas sumber.
- Mempertahankan nama sheet, header, dan nilai existing yang masih dipakai AppSheet.
- Memakai konsep autentikasi proyek portal: master akun bersama, sesi Redis, validasi akses oleh backend.
- Menentukan kewajiban feedback melalui `Status Download`: kosong berarti wajib feedback, `NO` berarti feedback berhasil.
- Setelah feedback tersimpan, seluruh baris Data terkait menjadi `Status = Done` dan `Status Download = NO`; `Input.Status Pengerjaan` tetap `Not Done`, sebagai status awal sumber, bukan status terkini Data.

**Batas proyek:** Feedback Bucket List merupakan aplikasi berbeda dan mandiri, bukan fitur/modul portal. Hanya konsep autentikasi yang mengikuti portal; aturan akses dan alur bisnisnya milik aplikasi ini.

## 2. Cakupan

### Termasuk MVP

- Login Store, pemulihan sesi, logout, dan otorisasi berdasarkan master role/store.
- Daftar bucket berdasarkan store sesi; pencarian artikel dan filter batch/status.
- Pemilihan artikel, detail seluruh invoice/tanggal incomplete, form feedback bersyarat.
- Submit satu feedback per kelompok, lihat hasil tersimpan secara read-only, dan label selesai pada daftar artikel.
- Perlindungan submit duplikat, deteksi perubahan sumber, rekonsiliasi kegagalan tulis, serta pencatatan aktor/waktu mutasi melalui Gated Atomic Sheets Writer + Audit Journal.
- Pembacaan master TP Sloc dan alasan Tidak di TP dari sheet existing.
- Offline Feedback Excel **Progressive v2 saja** (export `.xlsx`/`.zip` multi-part, validate dengan koreksi `422`, confirm batch atomik, status read-only, dan download correction). Jalur Offline Feedback Excel v1 legacy dihapus.
- Admin Source Import **CSV UTF-8 saja** khusus role `1` dan `2` (preview dengan redaksi `Total Unrealized Sales`, reservasi `Key D`, append 20 kolom terjangkar ke `A:A`, dan status 4 fase).
- Rate limit berbasis Redis (fail-closed), kontrol keamanan backend/frontend berbasis OWASP, probe `/healthz` & `/readyz`, dokumentasi OpenAPI 3.1.0 & Swagger UI opt-in (`ENABLE_SWAGGER=true`), deployment frontend Cloudflare Pages + embed Google Sites.
- Monitoring Batch baca-saja untuk role `1` dan `2`: progres batch lintas toko, pencarian/pagination lokal ringkasan, daftar artikel berpaginasi/filter/search server-side, serta detail kejadian dan feedback.
- Tabel daftar artikel, detail kejadian, monitoring, dan preview import memakai DataTable shadcn lokal berbasis TanStack Table `9.3.1`; header Monitoring Batch sortable.

### Ditunda ke fitur berikutnya

- Edit feedback dan halaman Feedback Saya terpisah.
- Dashboard Store/Admin umum, report, dan ekspor laporan analitik baru.
- Rincian prioritas dan prasyarat terdapat pada Bagian 15. Fitur tersebut tidak menjadi syarat kelulusan baseline `v1.0.0`.

### Tidak termasuk

- Jalur Offline Feedback Excel v1 legacy (`/api/v1/feedback-exports` non-progressive, `409 LEGACY_TEMPLATE`).
- Dukungan upload XLSX pada Admin Source Import (hanya CSV UTF-8).
- Mengubah header, mengganti nama sheet, atau memigrasikan data AppSheet secara otomatis.
- CRUD akun, role, dan store; registrasi, reset password, MFA, atau SSO.
- Eksekusi TP ke sistem ERP, verifikasi receipt otomatis, atau sinkronisasi stok ERP.
- Approval berjenjang, lampiran foto, notifikasi, dan penghapusan feedback permanen.
- Mengubah perilaku autentikasi portal existing sebagai bagian penyusunan dokumen ini.

## 3. Akses Pengguna dan Autentikasi

| Role produk | Akses |
|---|---|
| Store | Lihat artikel dan hasil feedback store sesi sendiri; submit feedback kelompok yang belum selesai (online maupun Offline Feedback Excel Progressive v2) |
| Monitoring Batch (role `1`/`2`) | Baca progres batch, daftar artikel, kejadian, dan feedback lintas toko; tidak ada mutasi atau ekspor |
| Admin Source Import (role `1`/`2`) | Upload CSV UTF-8 sumber `Bucket List Data`, preview (tanpa `Total Unrealized Sales`), confirm atomik terjangkar `A:A`, dan cek status 4 fase |
| Belum login / role tidak dipetakan | Tidak mendapat data operasional |

### Konsep auth yang dipertahankan & ditingkatkan (Go Fiber v3)

- Master bersama: `user`, `role`, dan `store` di spreadsheet Auth terpisah (`AUTH_SPREADSHEET_ID`); tidak menggandakan akun.
- NIK/username dari `user.user`, identitas akun dari `user.id`, nama dari `user.Nama`, role dari `user.role_id`, store dari `user.store`.
- Backend memeriksa kredensial; password tidak di-trim, tidak dikirim kembali, dan tidak dicatat di log.
- **Hybrid Password Cache:** Background periodic syncer (`internal/sync`) membaca master auth dengan distributed lease lock (`90s`) dan meng-hash seluruh password plain-text existing menjadi `$hmac-sha256$<hex>` (domain-separated per-user salted `lower(trim(user)) + "\x00" + password` memakai `AUTH_HMAC_KEY` atau derivasi `JWT_SECRET`); hash `bcrypt` (`$2a$`, `$2b$`, `$2y$`) dipertahankan apa adanya. **Tidak ada password plain-text yang disimpan di Redis.**
- Jika NIK duplikat, seluruh kandidat dievaluasi secara constant-time (plus `DummyVerifyPassword` saat tidak ketemu); hanya tepat satu akun yang cocok dengan password boleh login; hasil ambigu ditolak `401`.
- **JWT HS256 (`jti` + `pv`):** Login `POST /api/v1/auth/login` dengan `{nik, password}` mengembalikan `{token, user, expiresAt}` (`expiresAt` epoch ms). Token memuat `jti` (UUID v4) dan `pv` (`PasswordVersion` 16-hex). Logout (`POST /api/v1/auth/logout`) mencabut `jti` di Redis dan mengembalikan `204`.
- Namespace Redis aplikasi (`REDIS_KEY_PREFIX`, default `bucket-list:` / `bucket-list:stg:`) terpisah dari portal. Berbagi akun tidak berarti berbagi sesi atau menerima token portal otomatis.
- Frontend mengikuti pola `sessionStorage` dengan fallback memory existing; bukan `localStorage` atau token dalam URL.
- **Live Session Revalidation:** Setiap request terautentikasi memvalidasi signature/expiry JWT, cek revokasi `jti`, serta mencocokkan akun, `role_id`, `store`, dan `pv` terkini di `master:auth` Redis; perubahan password/role/store atau penghapusan akun langsung menginvalidasi sesi (`401`/`403`).
- Rate limit login 3-tier (IP, NIK+IP, NIK), pesan kredensial salah seragam, HTTPS, CORS exact-origin, serta kegagalan master/Redis ditangani fail-closed (`503 SERVICE_UNAVAILABLE`).

Aturan akses aplikasi baru ditentukan sendiri; pembatasan login portal bukan persyaratan aplikasi ini. Keputusan pemilik: MVP tidak memakai allowlist `STORE_ROLE_IDS`; setiap akun dengan referensi `user.role_id` (merujuk `role.id`) dan `user.store` (merujuk `store.site`) yang valid dapat login, dan validasi referensi dilakukan per-user saat login/autentikasi (bukan menggagalkan seluruh master karena baris non-store). Endpoint Monitoring Batch secara eksplisit mengizinkan hanya role `1` dan `2` pada setiap request; akses lintas toko hanya baca. Endpoint monitoring tidak mengubah hak Store, submit feedback, atau kebijakan Admin operasional. Portal existing tidak diubah. Durasi expiry absolut sesi dan batas panjang NIK/password dikonfigurasi operator melalui environment backend; reload tidak memperpanjang expiry sesi.

Store wajib memiliki referensi store master yang valid. Store tidak dapat memilih store lain melalui body, URL, atau filter. `Pic` menyimpan NIK dari sesi; metadata aktor menggunakan identitas stabil `user.id`. Hasil feedback hanya dapat dibaca dalam store sesi. Tidak tersedia endpoint edit pada MVP; kebijakan pembuat akun versus seluruh PIC satu toko diputuskan saat fitur edit direncanakan.

- **Risiko keamanan sumber akun:** master existing mungkin masih memiliki baris password plain-text. Kompatibilitas ini tidak berarti penyimpanan tersebut aman; backend selalu meng-hash plain-text menjadi `$hmac-sha256$` sebelum ditulis ke Redis dan menolak plain-text mentah saat verifikasi. Batasi akses spreadsheet dan service account; jangan menyalin kredensial ke data bucket, log, ekspor, atau frontend. Migrasi keamanan sumber bersama membutuhkan keputusan terpisah.

## 4. Sumber Data dan Kompatibilitas AppSheet

Google Sheets menjadi sumber kebenaran data. Browser hanya mengakses backend; kredensial Google dan akses Redis tidak tersedia di frontend. Spreadsheet operasional aplikasi baru belum ditentukan; jangan menganggap spreadsheet portal menjadi target tulis.

### Aturan kompatibilitas wajib

- Nama sheet dan seluruh header di bawah dipertahankan persis: kapitalisasi, spasi, tanda baca, serta urutannya.
- Jangan mengganti `ID` menjadi `id`, `Key D` menjadi `Key`, atau `Created at` menjadi `created_at` pada Sheets.
- Jangan menambah kolom teknis ke empat sheet existing tanpa persetujuan pemilik.
- Nama internal seperti `BUCKET_ITEMS`, `FEEDBACK`, `PENDING`, dan `SUBMITTED` hanya istilah aplikasi; bukan instruksi membuat/mengganti sheet atau menulis enum baru ke kolom legacy.
- Relasi kelompok memakai kolom existing `Bucket List Input.id` dan `Bucket List Data.Key Unique`; tidak membutuhkan tabel relasi tambahan. Jika metadata versi/audit/identitas aktor perlu persisten, penyimpanannya harus disetujui tanpa mengubah header existing. Redis cache bukan pengganti permanen untuk metadata penting.
- Jangan menghapus, menimpa formula, atau menormalisasi massal data existing saat onboarding.

### 4.1 Sheet `Bucket List Data`

Header persis, berurutan:

```text
ID
Incomplete Date
Invoice Date
BU
Channel
Store Code
Store Name
Invoice No
SKU
SKU Name
Reason
Total Unrealized Sales
QTY Incomplete
Status
Created at
Upload By
Key Unique
Batch
Key D
Status Download
```

| Kolom | Makna dan aturan |
|---|---|
| `ID` | Identitas baris sumber; pertahankan ID existing, generate hanya untuk baris baru yang belum memiliki ID |
| `Incomplete Date` | Timestamp kejadian incomplete, bukan tanggal upload |
| `Invoice Date` | Timestamp invoice |
| `BU` | Business unit; kosong di contoh, sehingga tidak otomatis diwajibkan |
| `Channel` | Kanal penjualan, misalnya RR MApps, Ace Online, Shopee |
| `Store Code`, `Store Name` | Kode toko sebagai referensi; nama untuk tampilan dan pemeriksaan konsistensi |
| `Invoice No` | Nomor invoice, disimpan sebagai teks |
| `SKU`, `SKU Name` | Kode artikel sebagai teks dan nama artikel |
| `Reason` | Alasan incomplete sumber; bukan alasan Tidak di TP |
| `Total Unrealized Sales` | Nilai penjualan tidak terealisasi; angka nonnegatif, tanpa pemisah ribuan tersimpan |
| `QTY Incomplete` | Kuantitas incomplete sumber; angka positif, presisi mengikuti sumber yang disepakati |
| `Status` | Status awal sumber `Not Done`; setelah feedback tersimpan diubah menjadi `Done` pada seluruh baris kelompok terkait. Kewajiban feedback tetap diperiksa melalui `Status Download` |
| `Created at` | Waktu pembuatan/import baris; existing tidak ditimpa |
| `Upload By` | Nama Admin dari sesi untuk upload baru; existing dipertahankan |
| `Key Unique` | Kunci kelompok `Store Code:SKU:DD-MM-YYYY` dari tanggal `Created at` |
| `Batch` | Label `Batch : DD-MM-YYYY` dari tanggal `Created at` |
| `Key D` | Kunci unik data dari store, SKU, dan timestamp incomplete; keunikan sudah diuji pemilik, lihat Bagian 5 |
| `Status Download` | Kosong = toko wajib feedback; `NO` = feedback berhasil. Diubah menjadi `NO` pada seluruh baris dengan `Key Unique` yang sama dengan `id` feedback tersimpan; bukan penanda ekspor report |

### 4.2 Sheet `Bucket List Input`

Header persis, berurutan:

```text
id
Key
Batch
Status Pengerjaan
Store
Invoice
SKU
SKU Name
Qty Incomplete
Reason
TP Sloc
Qty TP
No. Article Document
Reason Tidak di TP
Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual
Sudah di TP Sebelumnya kemana?
Silahkan input nomor Article Dokumen TP
Detail Reason
Pic
Created at
```

- `id` unik untuk satu feedback kelompok: `Store:SKU:DD-MM-YYYY`, tanggal berasal dari batch sumber, bukan tanggal submit.
- `id` mengambil nilai `Key Unique` kelompok sumber secara persis. Relasi satu feedback ke seluruh invoice memakai `Input.id = Data.Key Unique`, bukan `Key` atau `Key D`.
- `Key` mereferensikan `Key D` sumber sesuai kontrak legacy. Contoh existing menyimpan satu kunci, bukan array; field ini tidak membatasi cakupan feedback ke satu invoice.
- `Batch`, `Store`, `SKU`, dan `SKU Name` diturunkan backend dari kelompok terpilih, bukan input bebas.
- `Invoice`, `Qty Incomplete`, dan `Reason` merupakan konteks sumber. Contoh hanya menunjukkan satu invoice/alasan; representasi beberapa baris harus disepakati sebelum implementasi.
- `TP Sloc` berasal dari master hasil TP. Field lanjutan mengikuti Bagian 7.
- `Pic` diisi backend dari NIK sesi. Identitas akun stabil untuk otorisasi/audit harus tersedia di metadata pendamping, bukan dipercaya dari `Pic` kiriman browser.
- `Created at` merupakan waktu submit pertama; retry/rekonsiliasi tidak menggantinya. Fitur edit ditunda.
- `Status Pengerjaan` untuk feedback baru tetap `Not Done`, sesuai status awal Data sebelum submit. Setelah Data menjadi `Done`, kolom ini tidak ikut berubah. Jangan menulis `SUBMITTED` atau `Done`. Periksa formula/automation existing untuk mempertahankan perilaku ini tanpa menimpa formula atau mengubah header.

### 4.3 Sheet `Bucket List Reason Tidak di TP`

Header: `id`, `Tidak di TP List`.

| id | Tidak di TP List |
|---|---|
| 1 | Product ditemukan di display dept |
| 2 | Product ditemukan di gudang |
| 3 | Product ditemukan di top shelving |
| 4 | Product ditemukan di cross departement |
| 5 | Product sudah di WO |
| 6 | Sudah terjual |
| 7 | Salah Jual |
| 8 | Sudah di TP sebelumnya |
| 9 | Inused Store |
| 10 | Akan dikirim ke DC |
| 11 | Warranty belum di approve |
| 12 | Kesalahan CS (salah incomplete) |
| 13 | TB ke Site Bazzar ADF |
| 14 | Fisik dan Sistem Sudah Balance (stok nol) |
| 15 | Product Kosong |
| 16 | Lainnya |

### 4.4 Sheet `Bucket List Hasil TP`

Header: `id`, `TP Sloc`.

| id | TP Sloc |
|---|---|
| 1 | Tidak di TP |
| 2 | 1001 (Barang Rusak/ADF) |
| 3 | 1009 (Barang Cycle count) |
| 4 | 1018 (Pesanan Customer) |

Pilihan dibaca dari sheet, tidak diduplikasi sebagai daftar hardcoded yang dapat berbeda dari AppSheet. Nilai tersimpan mengikuti label existing; ID master dapat digunakan secara internal.

## 5. Identitas, Keunikan, dan Pengelompokan

### 5.1 Tiga tingkat identitas

| Tingkat | Identitas | Fungsi |
|---|---|---|
| Baris sumber | `Bucket List Data.ID` | Menunjuk satu baris fisik/sumber |
| Kejadian incomplete | `Bucket List Data.Key D` | Kunci unik data; sudah diuji dan dikonfirmasi pemilik |
| Kelompok feedback | `Bucket List Data.Key Unique` = `Bucket List Input.id` | Satu feedback per store–SKU–tanggal batch |

`Key Unique` tidak unik per baris sumber. Beberapa invoice/tanggal incomplete dapat mempunyai `Key Unique` sama dan memang harus muncul dalam satu kelompok artikel. Jangan menduplikasi form per invoice.

Contoh kelompok: `A492:10452528:23-11-2026`, batch `Batch : 23-11-2026`. Submit pada 24 November untuk kelompok tersebut tetap memakai tanggal 23 November dalam `id`.

### 5.2 Format `Key D`

Deskripsi bisnis menyebut `store code:sku:tanggal incomplete`, tetapi contoh aktual tanpa separator, misalnya:

```text
A4921045252806/20/2024 11:24:00
```

Kontrak draft mengikuti contoh existing: gabungan `Store Code` + `SKU` + incomplete berformat `MM/DD/YYYY HH:mm:ss`. Timestamp lengkap dipertahankan; jangan memotong ke tanggal karena artikel sama dapat incomplete beberapa kali sehari. Nilai existing tetap dipertahankan; perbedaan representasi tidak dinormalisasi diam-diam.

**Keputusan pemilik:** `Key D` sudah diuji dan unik pada data bisnis. Gunakan kontrak existing tanpa menambahkan invoice, separator, atau mengganti struktur key. Keunikan `Key D` bukan blocker desain; validasi duplikat import tetap diperlukan untuk mencegah upload ulang data sama.

### 5.3 Batch dan upload ulang

MVP tidak menyediakan import dan tidak membuat ulang ID/key/batch. Upload tetap melalui AppSheet. Aturan berikut menjadi kontrak pembacaan sumber dan acuan fitur import berikutnya, bukan pekerjaan import dalam MVP.

- Batch mengikuti tanggal pembuatan/upload dalam zona waktu bisnis yang disetujui; usulan `Asia/Jakarta`.
- Satu timestamp upload dibekukan untuk proses import baru agar tidak terpecah saat melewati tengah malam.
- Upload pada tanggal sama menghasilkan kelompok store–SKU yang sama; bukan batch baru berdasarkan setiap klik upload.
- ID/key/tanggal existing yang valid tidak diganti ketika mengimpor ulang data existing.
- Duplikat `Key D` identik tidak membuat baris baru secara otomatis; konflik isi wajib ditampilkan untuk review.
- Kemunculan `Key D` yang sama pada batch berbeda memerlukan kebijakan carry-forward. Draft menolak duplikasi lintas batch sampai kebijakan disetujui, bukan menganggap kejadian tersebut baru.
- Jika AppSheet menambahkan baris setelah submit dan `Status Download` masih kosong, kelompok tidak dianggap selesai. MVP menampilkan perlu review dan memblokir submit feedback kedua. Penyelesaian perubahan cakupan dilakukan secara terkendali melalui AppSheet sampai alur review disetujui; rekonsiliasi teknis bukan izin otomatis memperluas cakupan feedback lama.

### 5.4 Relasi feedback ke beberapa baris

Satu feedback mencakup seluruh baris data dengan `Key Unique` sama. Daftar invoice/tanggal/alasan dibaca langsung dari `Bucket List Data` melalui relasi berikut, bukan dari satu nilai `Invoice` di sheet Input:

```text
Bucket List Input.id = Bucket List Data.Key Unique
```

Urutan submit wajib:

1. Backend memvalidasi sesi store, kelompok artikel/batch, serta isi feedback.
2. Simpan satu feedback dengan `id` persis sama dengan `Key Unique` kelompok dan `Status Pengerjaan = Not Done`.
3. Set `Status = Done` dan `Status Download = NO` pada SELURUH baris Data yang `Key Unique`-nya cocok; verifikasi store dan SKU sesuai sesi/kelompok. `Input.Status Pengerjaan` tetap `Not Done`.
4. Berikan respons sukses hanya setelah feedback dan seluruh perubahan status terkonfirmasi tersimpan.

Contoh: artikel `10452528` untuk toko `A492` pada batch `23-11-2026` memiliki dua invoice dan dua `Key D` berbeda, tetapi keduanya memiliki `Key Unique = A492:10452528:23-11-2026`. Satu feedback dengan `id` tersebut menyimpan `Input.Status Pengerjaan = Not Done` dan membuat kedua invoice menjadi `Data.Status = Done`, `Data.Status Download = NO`. Artikel/store/batch lain tidak berubah.

| Status Download pada kelompok | Makna |
|---|---|
| Seluruh baris kosong | Belum feedback; toko wajib feedback |
| Seluruh baris `NO` dan feedback tersimpan | Kewajiban feedback selesai; UI sukses juga mensyaratkan seluruh `Data.Status = Done` dan hasil penulisan terkonfirmasi |
| Campuran kosong dan `NO` | Masih ada baris wajib feedback; jangan tandai kelompok selesai |

Jika feedback tersimpan tetapi pembaruan status gagal, tampilkan proses belum selesai dan rekonsiliasi memakai `id` yang sama, tanpa membuat feedback kedua atau meminta toko mengisi ulang isi feedback. Status `NO` tanpa feedback terkait merupakan inkonsistensi yang perlu rekonsiliasi, bukan bukti submit baru berhasil. Nilai selain kosong/`NO` belum didefinisikan; laporkan untuk review tanpa menafsirkannya otomatis.

Kolom legacy `Key`, `Invoice`, `Reason`, dan `Qty Incomplete` tetap dipertahankan. Aturan pengisian field ringkasan tersebut masih perlu disepakati, tetapi bukan penentu relasi banyak invoice dan tidak memerlukan tabel relasi tambahan.

## 6. Alur Utama

```mermaid
flowchart TD
    A[Upload melalui AppSheet existing] --> G[Store login]
    G --> H[Validasi sesi dan tampilkan artikel store per batch]
    H --> I[Pilih artikel]
    I --> J[Tampilkan seluruh invoice, tanggal incomplete, qty, dan reason]
    J --> K[Isi satu form feedback artikel]
    K --> L{Validasi berhasil?}
    L -- Tidak --> K
    L -- Ya --> M[Simpan Input dengan id sama dengan Key Unique]
    M --> N[Input Status Pengerjaan tetap Not Done]
    N --> O[Data Status Done dan Status Download NO untuk seluruh baris cocok]
    O --> P{Seluruh penulisan terkonfirmasi?}
    P -- Ya --> Q[Selesai dan hasil read-only]
    P -- Tidak --> R[Belum terkonfirmasi dan rekonsiliasi id sama]
```

Label UI utama: **Belum Feedback** dan **Selesai**. Istilah internal `PENDING`/`SUBMITTED` boleh digunakan tanpa ditulis ke sheet. Selesai berarti feedback tersimpan, seluruh `Data.Status = Done` dan `Status Download = NO`, serta `Input.Status Pengerjaan` tetap `Not Done`. Nilai status bertentangan atau proses parsial tampil sebagai perlu review/belum terkonfirmasi, bukan status bisnis baru di Sheets. Selesai bukan bukti eksekusi ERP atau approval Admin.

## 7. Form Feedback dan Aturan Bersyarat

### Konteks artikel

- Toko memilih batch dan artikel; store berasal dari sesi.
- **Keputusan pemilik (pengecualian nilai uang):** nilai `Total Unrealized Sales` tidak dibawa pada payload API MVP dan tidak ditampilkan pada daftar maupun detail artikel MVP; header 20 kolom `Bucket List Data` tetap divalidasi exact pada parser backend.
- Daftar artikel menampilkan SKU, Nama Artikel, Batch, Total Qty Incomplete, Jumlah Invoice, Jumlah Kejadian, Status, dan Aksi. Tabel daftar artikel toko memakai DataTable TanStack Table v9 dengan filter dan pagination server-side; tidak mengubah urutan hasil server melalui sorting client-side.
- Ringkasan detail artikel menampilkan SKU/nama (pemisah ` - ` dan fallback kosong `-`), info toko/batch, badge status, tombol aksi `Input Feedback Store` (saat `PENDING`), serta dua kartu metrik: **Jumlah Invoice** dan **Total Qty Incomplete** (tanpa kartu `Jumlah Kejadian` pada ringkasan detail).
- Tabel detail menampilkan `No. Invoice`, `Tanggal Invoice`, `Tanggal Incomplete`, `Channel`, `Alasan`, dan `Qty Incomplete`. Timestamp ditampilkan raw sesuai data sumber tanpa label zona waktu pada header/caption/deskripsi; fallback nilai kosong memakai `-`.
- Reason sumber yang berbeda tetap terlihat per baris; tidak diganti dengan satu reason gabungan tanpa kontrak.
- Kelompok beda batch tidak digabung walaupun store dan SKU sama.

### Validasi form MVP

| Kondisi | Field wajib | Field tidak aktif |
|---|---|---|
| Semua submit | `TP Sloc` dari master valid | Konteks sumber dan aktor tidak dapat diedit |
| TP ke `1001`, `1009`, atau `1018` | `Qty TP` positif, `No. Article Document` | Field khusus Tidak di TP |
| `Tidak di TP` | `Reason Tidak di TP` dari master | Field TP baru tidak diwajibkan |
| Alasan `Sudah terjual` | `Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual` | Field TP sebelumnya |
| Alasan `Sudah di TP sebelumnya` | `Sudah di TP Sebelumnya kemana?`, `Silahkan input nomor Article Dokumen TP` | Field receipt |
| Alasan `Lainnya` | `Detail Reason` | Field khusus alasan lain |
| Alasan Tidak di TP lainnya | `Detail Reason` opsional | Receipt/TP sebelumnya kecuali memang relevan |

- Nomor receipt dan dokumen disimpan sebagai teks agar nol awal tidak hilang.
- Contoh menunjukkan `Qty TP = 5` ketika `Qty Incomplete = 1`; karena itu jangan membatasi `Qty TP <= Qty Incomplete`. Kedua angka ditampilkan terpisah.
- Contoh legacy `Tidak di TP` masih memiliki `Qty TP`/`No. Article Document`. Data existing tersebut tetap dipertahankan dan ditampilkan sebagai legacy; jangan dibersihkan massal.
- Saat pengguna mengganti pilihan pada form baru, field yang tidak lagi relevan tidak ikut tersimpan; konfirmasi pengosongan (`AlertDialog`) jika sebelumnya berisi data. Data legacy tidak dibersihkan. Keputusan pemilik (Gate R0): untuk `Tidak di TP`, `Qty TP` dan `No. Article Document` disimpan sebagai string kosong `""`; banyak receipt/dokumen disimpan sebagai satu teks utuh; `Tujuan TP Sebelumnya` berupa teks bebas nonkosong; batas panjang input: `qtyTp <= 32`, ID master `<= 64`, dokumen/receipt/tujuan `<= 256`, `detailReason <= 2000`.
- Keputusan pemilik (Gate R0): baris ringkasan legacy `Bucket List Input` (`Key`, `Invoice`, `Reason`) diambil dari baris sumber dengan `ID` minimum lexicographic, dan `Qty Incomplete` diisi penjumlahan desimal exact (`sumDecimals`) seluruh baris kelompok.
- Validasi wajib di backend dan frontend. Double-click, retry, atau dua PIC bersamaan tidak boleh menciptakan dua `id` feedback sama.
- Perubahan sumber sejak form dibuka ditolak dengan pesan muat ulang; tidak memakai last-write-wins diam-diam. Feedback existing dibaca read-only, tidak ditimpa oleh submit baru. Persyaratan edit/versi sebelum-sesudah berlaku pada fase berikutnya.

## 8. Kebutuhan Fungsional

| ID | Kebutuhan |
|---|---|
| FR-01 | Login/logout/pemulihan sesi menggunakan master bersama dan sesi aplikasi terisolasi |
| FR-02 | Otorisasi store pada setiap request operasional Store; tidak tersedia mutasi lintas toko atau endpoint Admin operasional selain Monitoring Batch baca-saja |
| FR-03–06 | Admin Source Import **CSV UTF-8 saja** (role `1`/`2`): upload CSV 12 header wajib, validasi tanggal/angka/leading zero, klasifikasi duplikat `Key D`, preview dengan redaksi `Total Unrealized Sales`, reservasi `Key D`, append 20 kolom terjangkar ke `A:A`, dan status 4 fase (`queued`→`checking`→`preparing`→`writing`→`committed`/`unconfirmed`) |
| FR-07 | Store melihat daftar artikel hanya untuk store sesi, dengan pencarian SKU/nama dan filter batch/status |
| FR-08 | Detail artikel menunjukkan seluruh baris invoice/tanggal incomplete tanpa menghilangkan kejadian berulang |
| FR-09 | Submit satu feedback per store–SKU–batch dengan validasi bersyarat dan keunikan `id` |
| FR-09A | Gunakan `Input.id = Data.Key Unique`; Input `Status Pengerjaan` tetap `Not Done`; seluruh baris Data cocok menjadi `Status = Done` dan `Status Download = NO`; sukses menunggu seluruh penulisan terkonfirmasi |
| FR-10 | Hasil feedback store sesi dapat dibaca read-only; edit ditunda |
| FR-11 | Master hasil TP dan alasan Tidak di TP dibaca dari sheet existing; referensi tidak valid tidak boleh disimpan |
| FR-12 | Monitoring Batch menyediakan ringkasan batch dan progres per toko lintas toko hanya bagi role `1` dan `2`; GET saja, no-store, tanpa endpoint tulis/ekspor |
| FR-13 | Daftar Monitoring Batch menyediakan filter status `ALL`/`DONE`/`PENDING`, pencarian SKU/nama dan pagination server-side; halaman artikel yang diterima dapat diurutkan lokal tanpa mengklaim urutan global |
| FR-14 | Detail monitoring menampilkan konteks artikel, seluruh kejadian dan feedback tersimpan secara read-only; kontrol navigasi dan refresh tidak mengubah alur Store |
| FR-12A–14A | Ditunda: dashboard Store/Admin umum, report, filter Admin operasional dan ekspor; download tetap melalui AppSheet |
| FR-15 | Mutasi terkonfirmasi mencatat audit; konflik edit, kegagalan tulis, dan hasil tulis ambigu tidak menyebabkan duplikasi otomatis |
| FR-16 | Perubahan oleh AppSheet terdeteksi melalui pembacaan/sinkronisasi ulang; UI menyediakan refresh dan waktu pembaruan terakhir |
| FR-17 | Rate limit Redis untuk login, pembacaan, dan submit; penolakan `429` dengan `Retry-After` tanpa mutasi |
| FR-18 | Deployment frontend Cloudflare dan embed Google Sites dengan CSP, CORS, dan penyimpanan sesi teruji; tersedia tautan buka aplikasi langsung |
| FR-19 | Offline Feedback Excel **Progressive v2 saja** memungkinkan ekspor seluruh artikel toko (`.xlsx` atau `.zip` multi-part), validasi workbook streaming (`excelize/v2`) dengan ZIP security preflight & file koreksi `422`, preview, konfirmasi batch atomik (maks. 100 grup / 500 baris sumber / 1 MiB per round), pemeriksaan status read-only (`InspectMany`), dan download workbook koreksi lanjutan |

Endpoint upload, edit, report dan ekspor tidak dibuat untuk Monitoring Batch atau MVP Store. Monitoring Batch adalah fitur GET baca-saja terpisah. Import feedback Excel offline yang sudah dibangun memiliki kontrak dan verifikasi sendiri; bukan upload sumber `Bucket List Data` dan tidak menggantikan AppSheet. Saat perubahan import/sumber direncanakan, usulan all-or-nothing tetap harus dibuktikan terhadap kemampuan Sheets; jangan menyamarkan sukses parsial sebagai transaksi penuh.

### Kontrak baca Monitoring Batch

Endpoint di bawah berada di `/api/v1`, memakai autentikasi Bearer, limiter baca existing, pemeriksaan role server-side (`1`/`2`), dan respons `Cache-Control: no-store`. Request invalid menghasilkan `400`, sesi invalid `401`, role ditolak `403`, detail tidak cocok/tidak ada `404`, limiter `429` dengan `Retry-After`, dan sumber tidak tersedia `503`.

| GET | Parameter | Hasil |
|---|---|---|
| `/monitoring/summary` | `batch` opsional | Daftar batch, batch aktif, progres toko (`storeCode`, `storeName`, `total`, `done`, `pending`, `review`) dan metadata waktu baca |
| `/monitoring/articles` | `batch`, `storeCode`, `page`, `pageSize`, `status`, `q` sesuai dukungan endpoint | Artikel halaman aktif, jumlah total, pagination dan metadata waktu baca |
| `/monitoring/articles/:id` | `batch`, `storeCode` | Ringkasan artikel, seluruh baris kejadian, feedback atau `null`, metadata waktu baca |

List memakai pagination server (default 20, maksimal 100; page maksimal 100000). Summary menghitung kelompok artikel store–SKU–batch; `REVIEW` tetap kategori tersendiri pada payload tetapi masuk hitungan Belum Feedback di UI. Detail memverifikasi ID, batch dan toko secara bersama. Payload tidak mengandung nilai uang, key/row index internal, atau identitas teknis sumber. Semua akses lintas toko read-only; tidak ada route mutation atau ekspor Monitoring.

## 9. Halaman dan UX

| Halaman | Isi utama |
|---|---|
| Login | NIK/password, tampilkan password, error seragam, loading |
| Bucket Artikel | Satu card berisi toolbar pencarian SKU/nama, filter batch & status (`Select`), DataTable shadcn/TanStack v9 (mode server, sorting nonaktif), empty state, dan pagination server |
| Detail Artikel / Feedback | Card ringkasan artikel (2 metrik: Jumlah Invoice & Total Qty Incomplete) dengan tombol `Input Feedback Store` di dalam card header; tabel seluruh kejadian sumber; form bersyarat tampil melalui modal `Dialog` (bukan form inline) |
| Hasil Feedback | Tampilan read-only dalam detail artikel; hanya menampilkan field nonblank tanpa `Status Pengerjaan`, tanpa label zona waktu, mempertahankan seluruh nilai legacy raw |
| Monitoring Batch | Ringkasan toko per batch dengan pencarian dan pagination lokal 20 baris; seluruh header ringkasan sortable sebelum pagination. Daftar artikel toko memakai filter status, pencarian SKU/nama dan pagination server; header sortable hanya mengurutkan halaman yang dimuat. Detail menggunakan presentasi artikel/feedback existing, read-only. Role server-side terbatas `1`/`2`. |
| Import Feedback Excel | Preview impor menampilkan DataTable shadcn/TanStack v9 di area scroll terbatas; validasi, konfirmasi, file koreksi dan status mengikuti kontrak offline import tersendiri. |
| Upload Data Sumber | Halaman tunggal tanpa dialog khusus role `1`/`2`: input CSV UTF-8 dengan tombol `Lihat preview` di dekat pemilihan file, ringkasan & peringatan tampil sebelum tombol `Simpan`, dan tabel detail preview berada setelah tombol `Simpan` dalam area scroll terbatas yang dapat diakses keyboard. |

Frontend mengikuti proyek: Vite React, komponen shadcn/ui (`base-luma` / `@base-ui/react`), DataTable lokal dengan `@tanstack/react-table` `9.3.1`, dan tombol `rounded-full`. Implementasi frontend wajib memakai skill `shadcn`, `shadcn-ui`, MCP shadcn, serta sumber dokumentasi `docs/llms.txt`.

### Ketentuan UI & Interaksi Store (diperbarui 2026-11-29)

- **Badge status:** status `Belum Feedback` (`PENDING`) memakai varian merah (`destructive`) bersama ikon dan label pada daftar, detail, dan hasil; `Selesai` (`DONE`) dan `Perlu Review` (`REVIEW`) mempertahankan badge dan label masing-masing.
- **Ringkasan artikel toko:** satu Card menampilkan total, selesai, belum feedback, dan progres untuk semua batch toko. Jika ada artikel perlu review, tampilkan jumlah yang siap diisi dan jumlah yang perlu review. Loading memakai skeleton yang mengikuti susunan Card.
- **Daftar Artikel satu card:** toolbar pencarian, filter `Select` batch/status (dengan `SelectGroup`), DataTable TanStack Table v9 (manual server filtering/pagination — sorting nonaktif, tanpa row selection/export/client pagination), empty state, dan pagination berada dalam satu `Card`.
- **Daftar Artikel responsif:** toolbar menyesuaikan lebar card, dengan aksi Feedback via Excel pada header. Pada area sempit, tabel merangkum nama, SKU, status, qty, dan jumlah invoice dalam satu kolom artikel agar tombol detail tetap terlihat. Lebar yang memadai menampilkan kembali kolom angka dan status.
- **DataTable bersama:** `frontend/src/components/ui/data-table.tsx` merender primitives Table shadcn dan typed columns; daftar artikel toko, detail kejadian, dua tabel Monitoring Batch, serta preview import memakai wrapper tersebut. DataTable mendukung sorting opt-in; default tetap non-sortable agar urutan server tidak berubah.
- **Monitoring sortable:** header yang dapat diurutkan menggunakan Button shadcn yang dapat dioperasikan lewat keyboard, indikator arah visual, dan `aria-sort` pada header aktif. Ringkasan toko diurutkan di seluruh hasil filter sebelum pagination lokal 20 baris. Daftar artikel monitoring hanya mengurutkan item halaman server saat ini; perubahan urutan tidak mengubah request/API dan bukan global sorting. Status artikel tampil mengikuti label yang sudah berlaku.
- **Detail artikel & pemisah teks:** pemisah `SKU - Nama Artikel` dan fallback teks kosong memakai `-` (tanpa mengubah data sumber). Detail dan hasil feedback tidak menampilkan label zona waktu maupun deskripsi read-only; timestamp tampil raw sesuai data sumber (`fetchedAt` halaman tetap memakai formatter zona waktu bisnis pada header aplikasi).
- **Detail artikel responsif:** metrik invoice dan qty berbagi satu baris. Pada area sempit, DataTable kejadian mengelompokkan tanggal, channel, dan alasan bersama nomor invoice, dengan qty tetap terlihat.
- **Input Feedback via Dialog:** tombol `Input Feedback Store` (`rounded-full`) ditempatkan di dalam **Card ringkasan artikel** sejajar badge status. Untuk artikel `PENDING`, tidak menampilkan card loading `Memuat data feedback...` di bawah tabel kejadian; tombol langsung tampil agar tidak terjadi layout jump. Dialog memiliki judul dan tombol tutup yang tetap terlihat, area isi yang bisa digulir di HP, serta aksi simpan yang mudah dijangkau. Fokus keyboard terjaga, konfirmasi `AlertDialog` saat menutup draft dirty, serta memblokir penutupan selama submit berlangsung (`pending` / `inFlightRef`).
- **Dropdown & validasi:** seluruh pilihan filter dan form feedback memakai shadcn Base UI `Select` (`SelectGroup`), dengan validasi blur/submit, pesan kesalahan yang terhubung ke kontrol, fokus ke field invalid pertama, dan `AlertDialog` konfirmasi saat pergantian cabang mengosongkan field terisi.
- **Hasil feedback bersih:** field `Status Pengerjaan` (termasuk `Not Done`) tidak ditampilkan; hanya field dengan nilai nonblank yang tampil; seluruh nilai legacy nonblank dan timestamp `Created at` tetap tampil raw tanpa bergantung master.
- **Notifikasi Toast (Sonner):** menggunakan Sonner standar terintegrasi tema aplikasi (`useTheme` internal, tanpa `next-themes`). Toast `success` hanya tampil setelah respons submit terverifikasi; `409 FEEDBACK_EXISTS` menampilkan `info` (bukan sukses palsu); hasil ambigu menampilkan `warning`; kegagalan lain menampilkan `error`. Alert blocking dan tombol pemulihan (`Periksa Hasil` / `Muat Ulang Artikel`) tetap tersedia di dalam Dialog maupun di bawah detail saat Dialog ditutup.
- **Optimasi fetch frontend:** `GET /articles/:id/feedback` dan `GET /feedback-options` dijalankan paralel saat diperlukan, dan `feedback-options` di-cache di memory sesi (direset saat Refresh atau logout) agar perpindahan antar artikel berlangsung cepat.
- **Upload Data Sumber ringkas:** Pada halaman Upload Data Sumber, aksi `Lihat preview` berada dekat input file; ringkasan dan peringatan tampil sebelum aksi simpan; tabel detail berada setelah aksi simpan dalam area yang dapat digulir dengan keyboard. Alur tetap di halaman, tanpa dialog.

UI responsif desktop/mobile (360/768/1280), form berlabel, navigasi keyboard, fokus error jelas, konfirmasi perubahan belum tersimpan, serta state loading/kosong/gagal/sesi habis; kode dan nomor dokumen tidak kehilangan nol awal.

## 10. Perhitungan dan Laporan Berikutnya

MVP hanya menampilkan konteks artikel dan hasil feedback. Dashboard/report/ekspor di bawah menjadi aturan fase berikutnya, bukan cakupan delivery MVP.

- Jumlah bucket sumber = jumlah baris sumber valid, bukan jumlah feedback.
- Jumlah artikel kerja = jumlah kelompok store–SKU–batch.
- Progress feedback = kelompok dengan feedback tersimpan dan seluruh `Status Download = NO` / kelompok yang memenuhi syarat × 100%; kelompok dengan baris kosong belum selesai. Denominator nol menampilkan 0% atau tanpa data, bukan error.
- Total qty incomplete dan unrealized sales dijumlahkan dari sumber tepat sekali.
- `Qty TP` dihitung dari feedback tepat sekali per kelompok, bukan diulang untuk setiap invoice.
- Ekspor detail dapat mengulang konteks feedback per baris sumber untuk pelacakan, tetapi harus menandai tingkat data agar total `Qty TP` tidak terhitung ganda.
- Kolom feedback legacy tetap memiliki header persis saat menyediakan ekspor kompatibel sheet. Report gabungan merupakan output terpisah, bukan penggantian struktur sheet.
- Ekspor tidak mengubah `Status Download`. Field ini penanda kewajiban/keberhasilan feedback, bukan riwayat download report.

## 11. Arsitektur, Integritas, dan Keamanan

Aplikasi mandiri, bukan penyesuaian modul portal. Stack disepakati:

| Bagian | Teknologi / deployment |
|---|---|
| `backend/` | Single monolithic binary **Go `1.27.5` + Go Fiber `v3.8.0`**, `go-redis/v9`, `golang-jwt/jwt/v5`, `google.golang.org/api`, `github.com/xuri/excelize/v2`, `archive/zip`, `encoding/csv` |
| Redis | `redis:8.6-alpine` (AOF, `noeviction`, optional `requirepass`); URL & prefix (`bucket-list:` / `bucket-list:stg:`) via ENV backend untuk Master Auth sync, TTL cache, JWT `jti` revocation, rate limit, lock Lua, dan store Progressive/Source Import (`TxPipeline`) |
| `frontend/` | Vite `^8` + React `^19.3.1` + TypeScript, `shadcn/ui` (`@base-ui/react`, `sonner`, `@tanstack/react-table` `9.3.1`), Tailwind CSS v4, tombol `rounded-full` |
| Data | 2 Google Sheets terpisah via ENV (`AUTH_SPREADSHEET_ID` 3 tab + `BUCKET_SPREADSHEET_ID` 5 tab), Service Account langsung via ENV (tanpa file JSON) |
| Frontend produksi | Cloudflare Pages untuk SPA statis (`frontend/public/_headers`), di-embed dalam Google Sites |
| Backend produksi | Docker Compose root (`docker-compose.yml` port `18084` prod, `docker-compose.stg.yml` port `18085` stg) dengan multi-stage `alpine:3.21` non-root UID `10001` & `dokploy-network` |

Dokumen ini tidak memasang Redis client atau paket keamanan; dependency aktual diverifikasi saat implementasi. URL Redis, token dan service account tidak boleh dimasukkan ke `VITE_*`, source, PRD atau bundle frontend.

- Parsing tanggal eksplisit: contoh input `M/D/YYYY H:mm:ss`; jangan memakai parsing locale browser yang ambigu. Format ekspor/key ditentukan terpisah dari tampilan.
- Validasi header dilakukan sebelum penulisan; sheet master autentikasi tetap read-only.
- Kode store/SKU/ID/invoice/receipt/dokumen disimpan sebagai teks; angka uang/qty divalidasi tanpa pembulatan diam-diam.
- Gunakan penulisan literal untuk mencegah formula injection; file ekspor juga harus mengamankan nilai awal `=`, `+`, `-`, atau `@` tanpa merusak nilai pada sheet sumber.
- Mutasi memakai koordinasi backend (global writer gate Redis `SET NX` + compare-and-delete Lua), pengecekan `sourceVersion` SHA-256 & sumber terkini, sheet pendamping `SHEET_NAME_BUCKET_AUDIT` (default `Bucket List Audit`, 10 header), penulisan atomik `spreadsheets.batchUpdate` (`retry: false`), read-back verification, dan rekonsiliasi hasil tulis ambigu sebelum retry.
- Redis lock hanya mengoordinasikan writer aplikasi sendiri, tidak mengunci AppSheet. Perlu kebijakan single-writer per kelompok atau deteksi konflik eksternal sebelum menjanjikan jaminan konsistensi.
- Feedback dan status terkait tidak boleh sukses sebagian tanpa terdeteksi. Jika tidak dapat ditulis atomik, metadata rekonsiliasi wajib persisten dan UI menunjukkan status belum terkonfirmasi.
- **Redis Hybrid Sync & Read Cache:**
  - **Master Auth:** Background periodic syncer (`REDIS_SYNC_INTERVAL=5m < REDIS_TTL_MASTER=15m`) dengan distributed lease lock (`90s`) dan empty-snapshot guard. `/readyz` mensyaratkan Redis reachable dan Master Auth bootstrapped.
  - **Bucket Source & Feedback Options:** On-demand Redis TTL cache (`REDIS_TTL_BUCKET=30s`, `REDIS_TTL_OPTIONS=5m`) dibungkus `golang.org/x/sync/singleflight` agar request paralel saat cache miss hanya memicu satu panggilan `batchGet` ke Google Sheets.
  - **Integritas mutasi:** Online feedback, konfirmasi Progressive v2, dan Source Import **selalu membaca langsung dari Google Sheets** di dalam Redis lock (bypass cache), lalu **otomatis menginvalidasi cache `bucket-source`** segera setelah commit terkonfirmasi.
  - Sesi (`jti` + live revalidation), rate limiter, dan writer gate selalu **fail-closed `503 SERVICE_UNAVAILABLE`**.
  - Rincian arsitektur dan keamanan selengkapnya tersedia di [system-design.md](system-design.md) dan [security-design.md](security-design.md).
- Master Tidak di TP/TP Sloc kosong atau tidak valid memblokir submit dengan error jelas, bukan fallback pilihan bebas.
- Log tidak memuat password, token, service account key, atau payload operasional lengkap. Audit memuat identitas aktor dan perubahan yang diperlukan dengan akses terbatas.
- Endpoint detail tidak boleh membocorkan keberadaan data toko lain; filter frontend bukan kontrol keamanan.

### 11.1 Rate limit MVP

- Counter terpusat Redis, namespace aplikasi terpisah, operasi penghitung atomik dan TTL; berlaku lintas instance backend, bukan limiter memory saja.
- Login: batas per IP dan kombinasi identitas login + IP; jangan hanya global per NIK karena dapat dipakai mengunci akun orang lain. Identitas pada key dibatasi/dihash, bukan password/token mentah.
- Request terautentikasi: batas pembacaan per akun dan batas submit lebih ketat per akun/kelompok, disertai perlindungan IP agregat. Submit identik tetap memakai aturan idempotensi, bukan bergantung limiter.
- Nilai ambang/window ditetapkan sebelum rilis melalui konfigurasi dan uji beban toko berbagi NAT; angka belum dianggap keputusan final.
- Balasan `429` dan `Retry-After`; UI menjelaskan waktu tunggu, tidak melakukan retry mutasi otomatis. Redis tidak tersedia: login dan request terlindungi ditolak sementara tanpa bypass kontrol.
- Konfigurasi Go Fiber `TrustProxy` (`TRUSTED_PROXIES`) hanya untuk proxy/jalur tepercaya. Jangan percaya `X-Forwarded-For` atau `CF-Connecting-IP` dari request langsung tanpa validasi asal proxy; IP palsu tidak boleh melewati limiter.

### 11.2 Baseline keamanan OWASP

Kontrol berikut wajib sejak MVP; ini target verifikasi, bukan klaim sertifikasi atau bahwa semua risiko OWASP sudah tertutup.

| Risiko | Kontrol backend/frontend |
|---|---|
| Broken access control / IDOR | Validasi sesi dan store terkini setiap request; whitelist field mutasi; abaikan/tolak aktor/store/status kiriman browser; cek kepemilikan kelompok di server |
| Authentication failures | JWT HS256 (`jti` + `pv`), expiry absolut, revokasi `jti` saat logout, live revalidation Redis, pesan login seragam, 3-tier fail-closed rate limit; password plain-text master di-hash ke `$hmac-sha256$` sebelum masuk Redis; jangan log password/token |
| Injection / XSS | Validasi tipe, panjang, enum/master, ukuran JSON dan pagination; tulis Sheets literal; React escaping, tanpa HTML mentah dari input/sheet atau `eval`; URL/protokol eksternal dibatasi |
| Misconfiguration / cryptography | HTTPS frontend/API, TLS Redis produksi dan ACL least privilege; secret environment backend; header keamanan termasuk CSP, HSTS dan `nosniff`; error publik tanpa stack trace |
| Resource abuse / SSRF | Batas body/request, timeout upstream, rate limit; client tidak dapat menentukan URL Sheets/Redis, range bebas atau target fetch backend |
| Integrity / logging / dependencies | Cek sumber terkini, cegah duplikasi, rekonsiliasi hasil ambigu; audit minimum terkontrol; lockfile, audit dependency dan triage kerentanan sebelum rilis |

Bearer dikirim eksplisit melalui header `Authorization`, bukan cookie ambient atau URL. Jangan menambah auth cookie tanpa desain CSRF baru. CORS bukan autentikasi; origin API di-allowlist untuk origin frontend Cloudflare/custom domain, bukan otomatis `sites.google.com` hanya karena halaman di-embed. Jangan menerima origin `null` secara umum.

Token pada sessionStorage memiliki risiko pencurian bila XSS; CSP dan escaping tetap wajib. Jika storage diblokir dalam iframe, fallback memory; reload mungkin meminta login lagi. Tidak menyimpan token di localStorage, query/hash URL, analytics, atau `postMessage`.

### 11.3 Cloudflare dan embed Google Sites

- Header frontend diatur pada hosting Cloudflare Pages (`frontend/public/_headers`), tidak cukup middleware backend Go Fiber. CSP membatasi script/resource dan `connect-src` ke API yang disetujui; tidak membuka `*` demi embed.
- CSP `frame-ancestors` mengizinkan hanya origin ancestor Google Sites/custom domain yang diperlukan. Verifikasi seluruh rantai iframe aktual saat staging; pembatasan path halaman Google Sites bukan isolasi yang bisa dijanjikan lewat allowlist origin.
- `X-Frame-Options: DENY`/`SAMEORIGIN` pada frontend akan menghalangi embed lintas origin; jangan mengirim header yang bertentangan pada halaman yang memang di-embed. API tetap tidak perlu dapat di-frame. Header `frame-ancestors` harus dikirim melalui HTTP, bukan meta HTML.
- Uji login, storage, preflight CORS, refresh, layout mobile, fokus keyboard, dan logout pada embed aktual serta akses langsung. Jika iframe menghasilkan origin opaque/storage terblokir, jangan melonggarkan CORS atau memindahkan token ke URL; sediakan buka aplikasi langsung.
- Respons auth/data operasional memakai `Cache-Control: no-store`; Cloudflare/CDN/service worker tidak boleh meng-cache token atau data privat lintas akun. Aset statis dapat di-cache sesuai build.

## 12. Acceptance Criteria

| ID | Skenario lulus |
|---|---|
| AC-01 | Header empat sheet tetap persis dan AppSheet existing tetap membaca data setelah uji staging |
| AC-02 | Store A tidak bisa membaca/submit bucket atau feedback Store B, termasuk manipulasi URL/body; endpoint edit/report/Admin tidak tersedia pada MVP |
| AC-03 | Store hanya berhasil login jika role dipetakan dan store master valid; role lain tidak otomatis mendapat akses |
| AC-04 | Store–SKU yang sama dengan timestamp incomplete berbeda tetap tersimpan sebagai kejadian berbeda |
| AC-05 | Beberapa invoice/tanggal dalam store–SKU–batch tampil dalam satu kelompok artikel dan satu form |
| AC-06 | Submit besok untuk batch hari ini tetap memakai `id` berbasis tanggal batch, bukan tanggal submit |
| AC-07 | MVP tidak mengubah ID/Key D/Key Unique/batch sumber dari AppSheet; konflik sumber memblokir submit tanpa menimpa data |
| AC-08 | Dua request submit kelompok sama menghasilkan maksimal satu feedback `id`; request kedua mendapat hasil existing atau konflik yang jelas |
| AC-09 | Pilihan TP mewajibkan qty/dokumen; qty lebih besar dari incomplete tidak ditolak hanya karena perbandingan tersebut |
| AC-10 | Tidak di TP mewajibkan alasan; Sudah terjual mewajibkan receipt; Sudah di TP sebelumnya mewajibkan lokasi/dokumen; Lainnya mewajibkan detail |
| AC-11 | Dua invoice dalam kelompok mendapat `Data.Status = Done`, `Status Download = NO`; satu `Input.id = Data.Key Unique` tersimpan dengan `Status Pengerjaan = Not Done`; sukses menunggu seluruh penulisan terkonfirmasi |
| AC-12 | MVP tidak menyediakan edit; retry tidak mengubah isi feedback existing, `id` atau `Created at`; perubahan sumber sejak form dibuka ditolak |
| AC-13 | Baris tambahan dari AppSheet dengan `Status Download` kosong membuat kelompok perlu tindak lanjut; jika feedback sudah ada, MVP memblokir submit kedua dan meminta review AppSheet |
| AC-14 | Konteks artikel tidak menggandakan qty/value sumber; agregasi report fase berikutnya menghitung Qty TP sekali per kelompok |
| AC-15 | Sesi habis/logout menghapus akses; role/store yang berubah diperiksa sebelum request berikutnya diizinkan |
| AC-16 | Gangguan Sheets/Redis, timeout ambigu, dan perubahan AppSheet tidak menampilkan sukses palsu atau mengirim ulang mutasi otomatis |
| AC-17 | Timestamp tidak salah bulan/hari; nol awal SKU/invoice/dokumen tetap utuh |
| AC-18 | Form dapat dipakai keyboard dan mobile; loading, empty, error, konflik, dan field bersyarat teruji |
| AC-19 | Update status hanya mengenai baris dengan `Key Unique` tepat sama dengan `Input.id`; store/SKU/batch lain tidak berubah |
| AC-20 | Feedback tersimpan tetapi update status gagal tidak menghasilkan sukses palsu atau feedback duplikat; rekonsiliasi memakai `id` sama |
| AC-21 | Rate limit lintas instance menolak kelebihan request dengan `429`/`Retry-After`; IP spoofing tidak bypass; kegagalan Redis tidak membuka akses |
| AC-22 | Payload invalid/terlalu besar, field store/aktor/status palsu, XSS dan formula injection ditolak/ditampilkan aman; secret tidak ditemukan dalam bundle/log/respons |
| AC-23 | CSP mengizinkan embed staging Google Sites yang disetujui dan menolak ancestor lain; CORS hanya origin frontend yang disetujui; alur login sampai selesai diuji di iframe dan akses langsung |
| AC-24 | Logout/sesi habis membersihkan state privat; respons auth/operasional tidak di-cache CDN; dependency runtime ditinjau terhadap kerentanan sebelum rilis |
| AC-25 | Hanya role `1`/`2` dapat memakai endpoint Monitoring Batch; role lain ditolak sebelum sumber bucket dibaca; request unauthenticated tidak membocorkan data |
| AC-26 | Summary, list dan detail Monitoring memvalidasi batch/toko/ID/pagination, menggunakan satu snapshot per request, mengirim `no-store`, serta memetakan 400/401/403/404/429/503 tanpa kebocoran data lintas toko |
| AC-27 | Ringkasan batch menunjukkan progres per toko; `REVIEW` dihitung sebagai belum feedback pada agregat UI tanpa mengubah status sumber/API; batch kosong, error, loading dan refresh dibedakan |
| AC-28 | Daftar Monitoring mempertahankan filter/search/pagination server; sorting header hanya lokal pada halaman saat ini dan tidak mengubah request atau menyiratkan urutan global |
| AC-29 | Header ringkasan sortable mengurutkan seluruh toko hasil pencarian sebelum pagination lokal; mengubah query mereset halaman pertama |
| AC-30 | Lima tabel aplikasi (daftar artikel Store, kejadian, summary Monitoring, list Monitoring, preview import) memakai DataTable lokal TanStack v9; sorting opt-in, sehingga urutan server pada daftar Store dan alur lain tidak berubah |
| AC-31 | Navigasi sidebar Monitoring hanya ditampilkan untuk role yang sesuai; alur Store tetap terjaga, termasuk draft dirty, submit pending, import aktif, refresh dan kembali ke artikel |
| AC-32 | Import Feedback Excel mengikuti parser/konfirmasi/status existing; DataTable preview tidak mengubah file, urutan artikel, jumlah request konfirmasi, atau keputusan write |
| AC-33 | UAT browser manual untuk Store, Monitoring Batch, dan Offline Feedback Excel pada 360/768/1280 px, keyboard/fokus, navigasi, scroll tabel, serta fixture feedback 12 kejadian, monitoring role 1/2/3, dan preview 25 artikel dinyatakan **pending** sampai benar-benar dijalankan; automated checks saja tidak memenuhi gate ini |

## 13. Status Keputusan dan Gate Operasional

Sebagian besar keputusan desain inti sudah disahkan pemilik pada Gate R1 (2026-11-27), Gate R0 G1–G9 (2026-11-28), serta improvement UI & Redis cache (2026-11-29). Ringkasan status:

1. **Mapping role dan sesi (Disahkan):** tanpa allowlist `STORE_ROLE_IDS`; validasi `user.role_id -> role.id` dan `user.store -> store.site` per-user; TTL sesi & batas panjang NIK/password diset operator di `.env`.
2. **Metadata minimum (Disahkan):** sheet pendamping `SHEET_NAME_BUCKET_AUDIT` (default `Bucket List Audit`, 10 header) + global writer gate Redis; empat sheet existing tetap utuh. Kebijakan edit ditunda ke fase berikutnya.
3. **Keputusan sudah tetap:** `Key D` unik; `Input.id = Data.Key Unique`; feedback baru `Input.Status Pengerjaan = Not Done`; seluruh baris Data cocok menjadi `Status = Done`, `Status Download = NO`. Kolom download kosong tetap wajib tindak lanjut.
4. **Field legacy feedback (Disahkan):** `Key`, `Invoice`, `Reason` diambil dari baris `ID` minimum lexicographic; `Qty Incomplete` menggunakan `sumDecimals` seluruh baris kelompok.
5. **Mekanisme AppSheet (Gate staging terbuka):** periksa formula/automation `Status Pengerjaan` pada salinan staging agar Input tetap `Not Done` setelah Data berubah; jangan mengubah formula existing diam-diam.
6. **Sumber tambahan (Disahkan):** MVP memblokir feedback kedua dan meminta review AppSheet; kebijakan carry-forward/import baru disahkan saat fase import direncanakan.
7. **Validasi TP (Disahkan):** `Qty TP`/`No. Article Document` disimpan sebagai `""` pada `Tidak di TP`, multi-receipt/dokumen satu teks utuh, tujuan TP sebelumnya teks bebas nonkosong, batas panjang G4.
8. **Sumber dan format (Disahkan):** spreadsheet auth & operasional eksplisit, nilai uang tidak dibawa/ditampilkan di MVP, `BUSINESS_TIMEZONE=Asia/Jakarta`, Redis read cache TTL pendek (`30s`/`60s`/`300s`) dengan bypass & invalidasi pada submit.
9. **Writer AppSheet (Gate staging terbuka):** koordinasi single-writer operasional (G6) dan uji konflik AppSheet pada salinan staging (R65–R67).
10. **Monitoring Batch (fitur baca-saja diimplementasikan; gate UAT terbuka):** endpoint GET summary/list/detail dan navigasi role `1`/`2` tersedia; automated backend/frontend checks tercatat lulus. Selesaikan fixture UAT role 1/2/3, perpindahan halaman, stale response/error, keyboard/fokus dan viewport 360/768/1280 sebelum menyatakan fitur selesai.
11. **Deployment, keamanan, dan UAT (Gate staging & UAT terbuka):** tentukan hosting/URL backend, domain frontend/API, ancestor embed aktual (`frontend/public/_headers`), ambang rate limit produksi, serta selesaikan UAT browser manual dan embed Google Sites (R61, R68). Redis URL diberikan lewat secret environment, bukan dokumen/chat publik.

## 14. Urutan Delivery

1. Sahkan keputusan Bagian 13 dan uji kompatibilitas header/key/relasi pada salinan data, bukan produksi.
2. Bangun auth Store Go Fiber v3/Redis (`internal/auth`, `internal/sync`, `internal/middleware`), otorisasi, validasi dan 3-tier rate limit; master auth read-only.
3. Baca kelompok artikel sumber AppSheet dan master form; bangun submit unik, status ganda Data, status awal Input dan rekonsiliasi.
4. Bangun frontend Vite React/shadcn dengan DataTable TanStack v9: login, daftar/detail, form dan hasil read-only. Monitoring Batch GET role `1`/`2` tersedia sebagai fitur baca-saja; offline feedback Excel memakai alur konfirmasi terpisah. Tanpa upload sumber/report/edit.
5. Deploy frontend Cloudflare dan backend pada hosting yang disetujui; konfigurasi secret, CSP/CORS, proxy dan embed Google Sites.
6. Uji acceptance criteria MVP dan Monitoring Batch, OWASP baseline, isolasi toko, concurrency, kegagalan layanan, aksesibilitas dan AppSheet bersamaan sebelum rilis.

## 15. Roadmap Setelah Baseline `v1.0.0`

Urutan usulan, bukan komitmen delivery atau izin mengubah schema:

| Fase | Fitur | Prasyarat |
|---|---|---|
| Tersedia pada `v1.0.0` — UAT staging pending | Backend Go Fiber v3 + Redis 8.6, Store Feedback online, Offline Feedback Excel **Progressive v2**, Monitoring Batch baca-saja (role `1`/`2`), Admin Source Import **CSV-only** (role `1`/`2`), OpenAPI/Swagger opt-in | Seluruh automated tests Go & frontend lulus; UAT staging (Google Sheets + Redis nyata, 2.000 baris CSV, AppSheet co-existence, keyboard & viewport 360/768/1280, embed Google Sites) wajib sebelum aktivasi produksi |
| Berikutnya 1 | Feedback Saya dan edit feedback | Kebijakan pemilik/PIC, akun legacy, metadata versi/audit persisten, konflik AppSheet; pertahankan `id`/`Created at` |
| Berikutnya 2 | Dashboard Store/Admin umum dan monitoring/report tambahan | Mapping Admin, definisi agregasi kelompok/baris, freshness dan volume; Monitoring Batch yang ada tetap GET baca-saja |
| Berikutnya 3 | Report, filter Admin, ekspor analitik CSV/Excel | Qty TP tidak terhitung ganda, formula injection ekspor, kontrol akses lintas toko |

Pembagian satu feedback ke beberapa Sloc, approval, foto, notifikasi, jalur Excel v1 legacy, upload XLSX sumber, dan integrasi ERP tetap di luar scope. Keamanan, rate limit, dan integritas tulis bukan fitur yang ditunda.

**Definisi selesai baseline `v1.0.0`:** seluruh acceptance criteria Store, Progressive v2, Monitoring Batch, dan CSV Source Import lulus automated verification; keputusan kompatibilitas AppSheet disahkan; dan UAT staging (login–feedback–status, Progressive v2, CSV append `A:A`, embed Google Sites, dan AppSheet bersamaan) selesai sebelum rilis produksi.
