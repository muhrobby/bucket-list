# Flow Aplikasi Bucket List Feedback

**Versi:** 1.1 — MVP Store, 2026-11-27

**Acuan utama:** `docs/prd.md` versi 1.2. Nama sheet, urutan/header, key dan nilai existing wajib mengikuti PRD. Dokumen flow tidak mengizinkan perubahan struktur AppSheet.

## 1. Scope dan Teknologi

MVP: **login → daftar artikel toko → feedback bersyarat → selesai**. Upload dan download tetap melalui AppSheet. Tidak ada halaman/API upload, report, dashboard Admin atau edit feedback pada MVP.

- `backend/`: Node.js + Express; Redis untuk sesi, rate limit, cache terbatas dan koordinasi writer aplikasi.
- `frontend/`: Vite + React + TypeScript, komponen shadcn/ui, tombol rounded. Implementasi UI wajib memakai skill `shadcn`, `shadcn-ui`, MCP shadcn, dan `docs/llms.txt`.
- Frontend SPA dideploy ke Cloudflare Pages dan di-embed di Google Sites; akses langsung tetap tersedia.
- Hosting Express/URL API belum ditentukan; jangan menganggap Express otomatis berjalan di hosting statis Pages atau Workers tanpa verifikasi runtime.
- Google Sheets existing sumber kebenaran. Master auth dan database operasional dipetakan eksplisit; Redis URL/service account hanya secret backend, tidak masuk frontend atau `VITE_*`.

## 2. Alur Utama

```mermaid
flowchart TD
    A[Upload tetap melalui AppSheet] --> B[Store login]
    B --> C{Kredensial, role dan store valid?}
    C -- Tidak --> D[Pesan login seragam / akses ditolak]
    C -- Ya --> E[Sesi opaque Redis khusus aplikasi]
    E --> F[Daftar kelompok artikel store sesi per batch]
    F --> G[Pilih artikel]
    G --> H[Detail seluruh invoice dan konteks sumber read-only]
    H --> I{Sudah ada feedback atau inkonsistensi?}
    I -- Sudah selesai --> J[Hasil feedback read-only]
    I -- Perlu review --> K[Blokir submit kedua dan review AppSheet]
    I -- Belum feedback --> L[Isi form bersyarat]
    L --> M{Validasi server dan sumber terkini lolos?}
    M -- Tidak --> N[Error field / konflik / muat ulang]
    M -- Ya --> O[Simpan Input: id sama dengan Key Unique dan Status Pengerjaan Not Done]
    O --> P[Seluruh Data terkait: Status Done dan Status Download NO]
    P --> Q{Seluruh penulisan terkonfirmasi?}
    Q -- Ya --> R[Selesai dan perbarui daftar]
    Q -- Tidak --> S[Belum terkonfirmasi; rekonsiliasi id sama tanpa duplikasi]
```

Rate limit dan otorisasi berlaku sebelum operasi terlindungi; limiter tidak menggantikan validasi atau idempotensi.

## 3. Login dan Sesi

- Master `user`, `role`, `store` digunakan bersama sesuai PRD, bukan membuat `USERS`/`ROLES`/`SESSIONS` baru di Sheets.
- Identitas akun `user.id`, NIK `user.user`, nama `user.Nama`, role `user.role_id`, store `user.store`. Role Store harus dipetakan eksplisit.
- Password tidak di-trim/dicatat/dikirim kembali; NIK duplikat hanya diterima jika tepat satu akun cocok. Master plaintext existing tetap risiko keamanan, bukan standar penyimpanan aman.
- Backend menerbitkan Bearer token opaque acak, sesi Redis ber-expiry absolut dan namespace terisolasi dari portal. Durasi sesi ditetapkan sebelum implementasi, tidak otomatis 24 jam dari flow lama.
- Frontend menggunakan sessionStorage dengan fallback memory jika storage iframe diblokir. Tidak memakai localStorage, token dalam URL atau `postMessage`. Fallback memory dapat meminta login lagi setelah reload.
- Setiap request operasional memvalidasi sesi dan akun/role/store terkini di server. Store/aktor dari browser tidak dipercaya; filter frontend bukan kontrol akses.
- Logout mencabut sesi dan membersihkan state privat. Redis/master gagal: tolak akses sementara, jangan bypass.

## 4. Daftar dan Identitas Artikel

| Kebutuhan | Sumber / aturan |
|---|---|
| Baris sumber | `Bucket List Data.ID` |
| Kejadian incomplete | `Bucket List Data.Key D`, kontrak existing tidak diubah |
| Kelompok feedback | `Bucket List Data.Key Unique = Bucket List Input.id` |
| Batas kelompok | Store–SKU–tanggal batch; batch berbeda tidak digabung |
| Master TP | `Bucket List Hasil TP`: `id`, `TP Sloc` |
| Master alasan | `Bucket List Reason Tidak di TP`: `id`, `Tidak di TP List` |

- Satu kelompok dapat mencakup banyak invoice/timestamp incomplete tetapi hanya satu feedback.
- Daftar menampilkan SKU/nama, batch, total qty incomplete, jumlah invoice dan status UI; sediakan pencarian, filter batch/status, pagination dan refresh/waktu pembaruan.
- Detail menampilkan seluruh invoice, invoice date, incomplete date lengkap, channel, reason, qty dan unrealized sales. Konteks read-only, kode/nomor tetap teks.
- MVP tidak membuat ulang ID/Key D/Key Unique/Batch dari data AppSheet. Tanggal `id` berasal dari batch sumber, bukan tanggal submit.
- `Input.Key` bukan relasi utama; aturan nilai ringkasan `Key`, `Invoice`, `Reason`, `Qty Incomplete` untuk beberapa baris perlu disahkan sebelum implementasi.

## 5. Percabangan Form

Pilihan dibaca dari master existing. Jangan membuat `MASTER_TP_SLOC`, `MASTER_REASON_NOT_TP`, kolom `action_type`, atau enum baru pada Sheets. Pemetaan perilaku form berada di aplikasi berdasarkan master yang diverifikasi; nilai tersimpan tetap label existing.

```mermaid
flowchart TD
    A[Pilih TP Sloc] --> B{Pilihan}
    B -- 1001 / 1009 / 1018 --> C[Qty TP positif dan No. Article Document wajib]
    B -- Tidak di TP --> D[Pilih Reason Tidak di TP]
    D --> E{Alasan}
    E -- Sudah terjual --> F[Nomor receipt wajib]
    E -- Sudah di TP sebelumnya --> G[Tujuan TP sebelumnya dan dokumen wajib]
    E -- Lainnya --> H[Detail Reason wajib]
    E -- Alasan lain --> I[Tanpa field tambahan wajib]
    C --> J[Validasi frontend dan backend]
    F --> J
    G --> J
    H --> J
    I --> J
    J --> K[Submit terkendali]
```

| Kondisi | Kolom feedback wajib |
|---|---|
| Semua submit | `TP Sloc` valid dari master |
| `1001 (Barang Rusak/ADF)`, `1009 (Barang Cycle count)`, `1018 (Pesanan Customer)` | `Qty TP` > 0 dan `No. Article Document` |
| `Tidak di TP` | `Reason Tidak di TP` valid dari master |
| `Sudah terjual` | `Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual` |
| `Sudah di TP sebelumnya` | `Sudah di TP Sebelumnya kemana?` dan `Silahkan input nomor Article Dokumen TP` |
| `Lainnya` | `Detail Reason`, tidak kosong |
| Alasan lainnya | Tidak ada tambahan wajib; `Detail Reason` opsional |

- **Qty TP boleh melebihi QTY Incomplete**, sesuai PRD. Tidak mendukung pembagian satu kelompok ke beberapa Sloc pada MVP.
- Receipt/dokumen disimpan sebagai teks agar nol awal tidak hilang.
- Field baru yang tidak relevan tidak disimpan; konfirmasi pengosongan jika pengguna sudah mengisinya sebelum mengganti pilihan. Jangan membersihkan data legacy existing.
- Nilai kosong versus `0` untuk Qty TP pada Tidak di TP dan pilihan tujuan TP sebelumnya masih perlu disahkan. Flow lama tidak otomatis menjadi kontrak nilai tersimpan.
- Master kosong/tidak valid memblokir submit; jangan fallback input bebas. Validasi tipe/panjang/angka finite/ukuran payload dan referensi dilakukan di backend.

## 6. Penyimpanan dan Status

1. Validasi sesi/store, kelompok sumber terkini, tidak ada konflik, serta field sesuai cabang form.
2. Simpan satu row `Bucket List Input` dengan `id` persis `Data.Key Unique`; konteks dan `Pic` dari server, `Created at` waktu submit pertama, `Status Pengerjaan = Not Done`.
3. Ubah seluruh row `Bucket List Data` dengan `Key Unique` cocok menjadi `Status = Done` dan `Status Download = NO`; periksa store/SKU kelompok. Jangan menyentuh kelompok lain.
4. Konfirmasi hasil feedback dan semua status sebelum respons sukses. `Input.Status Pengerjaan` tetap `Not Done` sesudah Data menjadi `Done`.

| Sheet | Kolom | Setelah submit berhasil |
|---|---|---|
| `Bucket List Input` | `id` | Persis `Data.Key Unique` |
| `Bucket List Input` | `Status Pengerjaan` | `Not Done` |
| `Bucket List Data` | `Status` | `Done` pada seluruh row terkait |
| `Bucket List Data` | `Status Download` | `NO` pada seluruh row terkait |

Periksa formula/automation AppSheet agar Input menyimpan status awal, bukan mengikuti perubahan Data menjadi `Done`. Jangan menimpa formula atau mengubah header tanpa persetujuan.

### Integritas dan kegagalan

- Double-click, retry dan dua PIC tidak boleh menghasilkan dua row `Input.id` sama. Koordinasi Redis hanya melindungi writer aplikasi sendiri, bukan AppSheet.
- Feedback existing tidak ditimpa submit baru; respons hasil existing atau konflik jelas. `Created at` dan isi tidak diganti oleh retry.
- Timeout ambigu dibaca ulang dan direkonsiliasi memakai `id` sama sebelum retry. Jika tidak atomik, metadata rekonsiliasi harus persisten pada penyimpanan yang disetujui; cache Redis biasa tidak cukup.
- Feedback tersimpan tetapi status belum lengkap: tampilkan belum terkonfirmasi, jangan meminta pengguna mengisi ulang atau menampilkan sukses palsu.
- Baris tambahan setelah submit: jika ada `Status Download` kosong, jangan tandai selesai. MVP meminta review melalui AppSheet dan tidak otomatis memasukkan sumber baru ke feedback lama.
- `NO` tanpa feedback, nilai status tidak dikenal atau `Done`/`NO` tidak selaras: perlu review, bukan bukti keberhasilan.

## 7. Status UI

| Label | Aturan |
|---|---|
| Belum Feedback | Masih ada baris `Status Download` kosong dan tidak ada feedback/conflict yang menghalangi submit baru |
| Selesai | Feedback tersimpan, seluruh Data terkait `Status = Done`, `Status Download = NO`, Input `Status Pengerjaan = Not Done`, penulisan terkonfirmasi |
| Belum terkonfirmasi / Perlu review | Penulisan parsial, perubahan cakupan, atau inkonsistensi; tindakan sesuai Bagian 6 |

Label tersebut bukan enum baru di Sheets. Tidak ada draft/in-progress atau edit feedback pada MVP. Hasil tersimpan hanya read-only.

## 8. Rate Limit dan Keamanan OWASP

Persyaratan lengkap ada di PRD Bagian 11; berlaku sejak MVP, bukan backlog.

- Redis rate limit terpusat lintas instance: login per IP dan kombinasi identitas + IP; baca per akun; submit lebih ketat per akun/kelompok; batas IP agregat untuk abuse. Threshold/window disepakati lewat konfigurasi dan uji NAT sebelum rilis.
- `429` + `Retry-After`; UI menampilkan waktu tunggu, tidak retry mutasi otomatis. Redis gagal tidak menyebabkan bypass.
- `trust proxy` sesuai jalur proxy tepercaya; jangan menerima IP spoof dari header forwarding tanpa validasi asal.
- HTTPS, TLS Redis produksi/ACL, secret environment, header keamanan, batas body/pagination, timeout upstream, schema allowlist, error tanpa stack trace dan log tanpa secret/payload lengkap.
- Otorisasi store setiap request; cegah IDOR/mass assignment. Tulis Sheets literal, React escaping, tanpa HTML mentah atau eval dari data. Tidak menerima URL upstream/range arbitrer dari client.
- Token Bearer eksplisit, bukan cookie ambient; perubahan ke cookie memerlukan desain CSRF. CORS bukan auth. Audit dependency dan pengujian kontrol OWASP wajib sebelum rilis; dokumen bukan bukti lolos audit keamanan.

## 9. Cloudflare dan Embed Google Sites

- Cloudflare melayani frontend statis; Express tetap API terpisah. Secret Redis/Google hanya backend.
- CORS API mengizinkan origin frontend Cloudflare/custom domain yang disetujui, bukan otomatis Google Sites. Jangan mengizinkan `*` atau origin `null` demi iframe.
- CSP frontend dikirim lewat HTTP hosting Cloudflare: batasi resource/`connect-src`, allowlist `frame-ancestors` sesuai seluruh rantai iframe Google Sites/custom domain aktual pada staging. Jangan klaim pembatasan satu halaman melalui path pada origin bersama.
- Jangan mengirim `X-Frame-Options: DENY`/`SAMEORIGIN` yang menghalangi frontend embed resmi; API tidak perlu bisa di-frame. Jangan menonaktifkan CSP secara keseluruhan.
- Auth/data operasional `Cache-Control: no-store`; tidak boleh di-cache CDN lintas pengguna. Aset statis boleh cache.
- Uji login, sesi, refresh, logout, CORS, mobile dan keyboard dalam iframe serta akses langsung. Storage diblokir memakai memory; origin opaque/iframe bermasalah diarahkan buka aplikasi langsung, bukan token URL atau pelonggaran origin.

## 10. Fitur Berikutnya

| Urutan usulan | Fitur | Syarat |
|---|---|---|
| 1 | Feedback Saya dan edit | Hak pembuat/PIC, metadata akun legacy, versi/audit, konflik AppSheet |
| 2 | Dashboard Store/Admin | Mapping Admin, agregasi kelompok/baris dan freshness |
| 3 | Report dan ekspor CSV/Excel | Kontrol akses dan Qty TP dihitung sekali per kelompok; mitigasi formula injection ekspor |
| 4 | Upload/preview/import aplikasi | Kontrak header/file, duplikat Key D, batch/carry-forward, tambahan sumber dan rekonsiliasi Sheets |

Upload/download AppSheet tetap digunakan sampai pengganti teruji. ERP, multi-Sloc, approval, foto dan notifikasi memerlukan scope/desain terpisah.

## 11. Gerbang Sebelum Implementasi dan Rilis

- Tetapkan spreadsheet/master role/store, expiry sesi, hosting API, domain/CSP/proxy/rate limit, aturan ringkasan field legacy dan Qty TP Tidak di TP.
- Verifikasi automation AppSheet, koordinasi writer dan metadata audit/rekonsiliasi tanpa perubahan header.
- Uji pada salinan data: satu kelompok dua invoice hanya satu feedback; Data `Done`/`NO`, Input `Not Done`; isolasi store, submit bersamaan, gangguan Sheets/Redis, perubahan sumber dan iframe aktual.
- Acceptance criteria MVP mengikuti PRD. Tidak ada klaim implementasi, deployment atau UAT selesai dari pembaruan dokumen ini.
