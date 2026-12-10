# PRD — Aplikasi Registrasi Akun Bersama

## 1. Status dan Tujuan

- Status: rancangan MVP disetujui untuk didokumentasikan; belum diimplementasikan.
- Tujuan: menyediakan aplikasi registrasi mandiri yang membuat akun pada satu spreadsheet auth bersama, sebagai sumber login seluruh aplikasi pemakai.
- Setiap aplikasi pemakai menyediakan link **Daftar Akun** pada halaman login menuju URL register yang sama.
- Registrasi tidak memberikan hak akses universal. Login dan akses fitur tetap mengikuti aturan masing-masing aplikasi.

## 2. Keputusan yang Disepakati

- Aplikasi register berdiri sendiri, bukan fitur khusus Bucket List.
- Platform ditetapkan: **Google Apps Script Web App**, dengan halaman dan fungsi server dalam satu project Apps Script mandiri.
- Satu spreadsheet auth bersama berisi sheet `user`, `role`, dan `store`.
- Input pengguna: **NIK, Nama, Password, Toko**.
- Role default selalu `user`, ditetapkan backend berdasarkan master role.
- Password disimpan **plaintext sementara** untuk kompatibilitas aplikasi existing.
- Struktur kolom auth existing dipertahankan.
- Frontend memakai komponen shadcn/ui dan tombol rounded.
- Tidak ada perubahan kode login aplikasi pemakai dalam scope registrasi, selain penambahan link yang dikerjakan pada aplikasi masing-masing.

## 3. Pengguna dan Scope MVP

### Pengguna

Pengguna yang belum memiliki akun dan membutuhkan akses ke aplikasi yang memakai master auth bersama.

### Termasuk

- Halaman registrasi publik tanpa login.
- Pembacaan daftar toko dari master.
- Validasi input di frontend dan backend.
- Pembuatan akun baru dengan NIK unik.
- Penetapan ID akun dan role oleh backend.
- Konfirmasi keberhasilan serta penanganan kegagalan yang aman.
- Kontrol keamanan registrasi publik dan pengujian kompatibilitas login existing.

### Tidak Termasuk

- Login atau sesi bersama antar-aplikasi.
- Auto-login setelah registrasi.
- Redirect dinamis atau parameter URL kembali ke aplikasi asal.
- Pemilihan aplikasi tujuan atau spreadsheet oleh pengguna.
- Reset password, edit profil, perubahan toko, atau penghapusan akun.
- Pemilihan role, pemberian role admin, approval akun, dan dashboard admin.
- Migrasi password hash pada tahap ini.

## 4. Arsitektur dan Integrasi

- Aplikasi register berupa satu project Google Apps Script mandiri, terpisah dari aplikasi bisnis; tidak membutuhkan server Node.js atau hosting frontend terpisah.
- `doGet()` menyajikan halaman melalui `HtmlService`. Browser memanggil fungsi server melalui `google.script.run`, dengan penanganan sukses/gagal eksplisit; bukan API REST lintas origin untuk aplikasi pemakai.
- Fungsi server Apps Script membaca master toko dan role serta membuat baris akun pada sheet `user` di spreadsheet auth yang sama. Istilah **backend** dalam dokumen ini merujuk pada fungsi server Apps Script.
- Deployment direncanakan **execute as deployer** agar pengunjung tidak memerlukan akses spreadsheet. Akses publik tanpa login Google wajib diverifikasi pada akun dan kebijakan Workspace yang digunakan; bila tidak diizinkan, target publik menjadi blocker rilis, bukan diasumsikan tersedia.
- ID spreadsheet dan konfigurasi role disimpan di sisi server, misalnya Script Properties. Browser tidak menerima token OAuth atau akses langsung ke spreadsheet. Gunakan otorisasi Google milik akun deployer; tidak perlu mendistribusikan service-account key.
- Satu project menjadi jalur write registrasi. `LockService.getScriptLock()` dengan batas waktu tunggu melindungi pemeriksaan NIK terbaru, penulisan, dan verifikasi hasil. Lock project lain maupun edit manual tidak ikut terlindungi.
- UI shadcn/ui dipaketkan menjadi aset halaman yang disajikan `HtmlService`; cara build dan pemuatannya harus diverifikasi pada sandbox Apps Script. Tidak memerlukan hosting frontend kedua.
- Aplikasi pemakai tetap membaca master tersebut melalui mekanisme login masing-masing.
- Link **Daftar Akun** pada seluruh aplikasi memakai satu URL register tetap. Tidak membawa password, credential, atau data pribadi dalam URL.
- Setelah registrasi sukses, pengguna kembali sendiri ke aplikasi asal untuk login.
- Cache master auth pada aplikasi pemakai perlu diperhitungkan. Akun baru belum tentu terbaca sampai cache diperbarui; waktu tunggu perlu diverifikasi sebelum peluncuran.
- Hosting ditetapkan pada deployment Apps Script Web App dengan URL `/exec` untuk pengguna. Lokasi source, proses build UI, dan pengelolaan versi ditentukan saat perencanaan teknis; dokumen ini tidak mengesahkan deployment atau write produksi.

## 5. Kontrak Data

Enam kolom auth berikut mengacu pada parser existing `backend/src/master.js`; kolom tambahan `created_at` dikonfirmasi pemilik sebagai bagian sheet `user` existing, tetapi belum dibaca parser tersebut.

### Sheet `user`

| Kolom | Nilai akun baru |
|---|---|
| `id` | ID unik, dibuat backend |
| `user` | NIK pengguna sebagai teks |
| `Nama` | Nama pengguna, wajib terisi |
| `password` | Password plaintext sementara |
| `role_id` | ID master role dengan label `user` |
| `store` | Kode `site` toko yang dipilih |
| `created_at` | Waktu pembuatan akun, ditetapkan server saat registrasi |

### Sheet `role`

| Kolom | Fungsi |
|---|---|
| `id` | ID referensi role |
| `roles` | Label role |

### Sheet `store`

| Kolom | Fungsi |
|---|---|
| `site` | Kode toko, disimpan pada `user.store` |
| `site_name` | Nama toko untuk tampilan |

### Aturan Data

- Tidak menambah atau mengganti kolom existing untuk MVP.
- NIK diperlakukan sebagai teks dari input sampai penyimpanan; nol depan tidak boleh hilang.
- NIK wajib unik pada seluruh master `user`, bukan hanya per toko.
- Akun existing tidak boleh ditimpa, termasuk nama, password, role, dan tokonya.
- Backend menentukan ID unik dan role default; request tidak boleh menentukan `id` atau `role_id`.
- Role default harus merujuk ke satu role `user` yang jelas. Master hilang, ambigu, atau tidak valid menyebabkan registrasi ditolak tanpa write.
- Toko harus masih terdaftar saat submit, bukan hanya saat daftar toko dimuat.
- Nilai ditulis sebagai teks literal, bukan formula spreadsheet.
- Aturan normalisasi dan panjang NIK/nama/password harus ditetapkan sebelum implementasi, berdasarkan kompatibilitas login aplikasi pemakai. Jangan mengasumsikan NIK adalah NIK kependudukan 16 digit.
- Password tidak boleh di-trim atau diubah diam-diam.
- `created_at` wajib diisi untuk akun baru menggunakan waktu server, bukan nilai dari browser. Format dan zona waktu diselaraskan dengan sheet existing sebelum implementasi; akun lama tidak di-backfill dalam scope MVP.

## 6. Alur Pengguna

1. Pengguna membuka link **Daftar Akun** dari halaman login aplikasi pemakai.
2. Aplikasi register menampilkan form dan memuat pilihan toko dari master.
3. Pengguna mengisi NIK, Nama, Password, dan memilih toko berdasarkan kode serta nama.
4. Frontend memvalidasi input dan menonaktifkan submit selama request berlangsung.
5. Backend memvalidasi request, memeriksa master terbaru, keunikan NIK, serta role default.
6. Backend membuat satu akun tanpa menimpa akun existing dan memverifikasi hasil sebelum menyatakan sukses.
7. Setelah sukses, tampilkan: **“Akun berhasil dibuat. Silakan kembali ke aplikasi untuk login.”**

## 7. Kebutuhan Fungsional

| ID | Kebutuhan |
|---|---|
| FR-01 | Halaman register dapat diakses tanpa login. |
| FR-02 | Form mewajibkan NIK, Nama, Password, dan Toko. |
| FR-03 | Pilihan toko menampilkan kode dan nama dari master; pengguna tidak memasukkan kode bebas. |
| FR-04 | Backend memvalidasi tipe, field yang diizinkan, field wajib, dan batas panjang. |
| FR-05 | Backend membuat ID unik dan menetapkan role `user`; manipulasi role ditolak. |
| FR-06 | NIK existing ditolak tanpa mengubah akun existing. |
| FR-07 | Dua request bersamaan dengan NIK sama tidak menghasilkan akun ganda. |
| FR-08 | Sukses hanya dinyatakan setelah hasil pembuatan akun terkonfirmasi. |
| FR-09 | Kegagalan atau hasil tulis tidak pasti tidak memicu retry append otomatis. |
| FR-10 | Registrasi tidak membuat sesi login dan tidak memberikan akses admin. |
| FR-11 | Aplikasi pemakai menyediakan link ke URL register yang sama. |
| FR-12 | Akun hasil registrasi kompatibel dengan login aplikasi pemakai setelah master/cache diperbarui. |

## 8. Keamanan dan Pengecualian

### Sasaran

Kontrol keamanan mengacu pada risiko yang dibahas OWASP untuk registrasi publik. Dokumen ini bukan klaim sertifikasi atau kepatuhan OWASP penuh.

### Pengecualian Password Plaintext

**Password plaintext disetujui pemilik sebagai pengecualian sementara karena seluruh aplikasi existing masih membacanya dalam bentuk plaintext. Siapa pun yang memperoleh akses baca spreadsheet dapat melihat password. HTTPS, rate limit, dan pembatasan akses tidak menghilangkan risiko ini.**

- Akses spreadsheet dibatasi kepada pihak dan layanan yang memerlukan.
- Password tidak boleh masuk log, URL, analytics, respons API, atau pesan error.
- Beri anjuran agar pengguna tidak memakai password yang digunakan pada layanan lain.
- Migrasi hash menjadi pekerjaan terpisah yang terkoordinasi dengan seluruh aplikasi pemakai; jangan mengubah format password sepihak.

### Kontrol Wajib

- HTTPS untuk akses publik.
- Credential spreadsheet hanya tersedia di backend, dengan akses minimum dan tidak masuk repository maupun bundle frontend.
- Validasi backend pada seluruh input; validasi frontend bukan batas keamanan.
- Batasi ukuran payload pada fungsi publik sebelum pemrosesan master; jangan mengasumsikan kontrol ukuran request HTTP tersedia seperti pada server mandiri.
- Terapkan pembatasan percobaan registrasi per NIK dan anggaran request global di sisi server, termasuk pembacaan toko. Counter jangan menyimpan password atau NIK mentah pada log; gunakan identifier turunan untuk key pembatasan.
- Jangan mengandalkan IP pengunjung atau identitas Google untuk pengguna anonim. Bentuk RPC dan pembatasan browser bukan perlindungan dari penyalahgunaan; mekanisme limiter harus diuji dan keterbatasannya dicatat.
- Pakai jalur `HtmlService` dan `google.script.run`, bukan menambahkan endpoint CORS terbuka. Validasi tetap wajib pada semua fungsi server yang dapat dipanggil browser; helper internal tidak diekspos sebagai operasi publik.
- Respons hanya memuat data yang diperlukan, tanpa password, credential, stack trace, atau baris master akun.
- Penulisan literal agar input tidak dieksekusi sebagai formula.
- Backend tidak menyediakan endpoint publik untuk membaca daftar akun, role sensitif, atau password.
- Pesan duplikat tidak mengungkap nama, toko, atau detail akun existing. Risiko enumerasi NIK tetap dicatat dan dibatasi lewat rate limit.
- Seluruh write registrasi memakai script lock yang sama dalam satu project Apps Script, bukan lock browser, user lock, atau lock project lain. Gagal memperoleh lock menyebabkan penolakan sementara tanpa write.
- Lepas lock pada akhir eksekusi, termasuk saat error. Lock bukan penanda recovery persisten: bila hasil write tidak pasti, eksekusi berikutnya wajib memeriksa master terbaru sebelum kemungkinan write, tanpa append ulang otomatis.
- Kuota dan batas eksekusi Apps Script merupakan batas platform, bukan pengganti proteksi abuse. Uji beban yang disetujui dan prosedur penonaktifan registrasi diperlukan sebelum rilis.
- Seluruh proses pembuat akun wajib memakai jalur register yang sama. Penambahan manual atau aplikasi lain di luar koordinasi membuat jaminan keunikan tidak berlaku.
- Prosedur operator untuk hasil tulis tidak pasti harus tersedia sebelum produksi; jangan meminta pengguna mengulang submit tanpa pemeriksaan.

## 9. UX dan Penanganan Error

- Gunakan komponen shadcn/ui sesuai konteks proyek, tombol rounded, label jelas, dan navigasi keyboard.
- Saat implementasi frontend, wajib memakai skill shadcn dan MCP shadcn serta memeriksa sumber dokumentasi `docs/llms.txt`.
- Password disamarkan secara default; pilihan tampil/sembunyikan tetap aksesibel.
- Sediakan state loading, daftar toko kosong/tidak tersedia, validasi field, submit berlangsung, sukses, rate limit, dan kegagalan layanan.
- Saat master toko gagal dimuat, submit diblokir; jangan mengganti dengan input toko bebas.
- Fokus diarahkan ke field invalid pertama atau pesan hasil yang relevan.
- Jangan menyimpan password atau draft password di localStorage/sessionStorage.

| Kondisi | Perilaku |
|---|---|
| Input tidak valid | Tampilkan error field, tidak menulis akun. |
| NIK existing | Tolak pembuatan akun tanpa menampilkan detail akun existing. |
| Toko/role tidak valid | Tolak tanpa write; master bermasalah ditangani operator. |
| Rate limit | Beri pesan tunggu, tanpa retry otomatis. |
| Layanan master tidak tersedia sebelum write | Tampilkan kegagalan layanan, tanpa menyatakan sukses. |
| Timeout/hasil write tidak pasti | Jangan nyatakan gagal tersimpan atau sukses tanpa bukti; blokir pengulangan otomatis dan arahkan pemeriksaan operator. |

## 10. Kriteria Penerimaan dan Pengujian

- Registrasi valid menghasilkan tepat satu baris akun dengan tujuh kolom sesuai kontrak, termasuk `created_at` dari server.
- NIK dengan nol depan tersimpan utuh dan dapat digunakan login.
- Nama wajib terisi; password tersimpan tanpa perubahan diam-diam.
- Akun baru selalu memakai role `user` yang valid dan toko sesuai master.
- Manipulasi `id`, `role_id`, toko, tipe data, field asing, dan input melewati batas ditolak.
- NIK existing dan request bersamaan dengan NIK sama tidak membuat duplikat atau mengubah akun existing.
- Input berawalan karakter formula tersimpan sebagai teks literal.
- Rate limit dan batas request teruji.
- Deploy staging membuktikan akses tanpa login Google sesuai kebijakan akun, eksekusi menggunakan otorisasi deployer, dan pengunjung tidak memperoleh akses spreadsheet/token OAuth.
- Dua eksekusi bersamaan pada project yang sama membuktikan script lock melindungi cek NIK dan write; lock timeout tidak menulis akun.
- Panggilan `google.script.run` gagal, timeout UI, kuota habis, dan script exception ditangani tanpa retry write otomatis atau bocoran detail internal.
- UI shadcn/ui hasil build berjalan dalam `HtmlService`; tidak ada ketergantungan server frontend terpisah.
- Password dan credential tidak muncul dalam respons, log, URL, maupun penyimpanan browser aplikasi.
- Gangguan master, kegagalan write, dan timeout setelah write tidak menghasilkan sukses palsu atau append ulang otomatis.
- Form dapat digunakan lewat keyboard dan pada layar mobile; state loading/error/sukses dapat dipahami.
- Login akun hasil registrasi diuji pada setiap aplikasi pemakai yang masuk daftar peluncuran, termasuk waktu pembaruan cache.
- Pengujian write nyata dilakukan pada spreadsheet staging yang disetujui, bukan langsung pada master produksi.

## 11. Urutan Pengerjaan

1. Verifikasi daftar aplikasi pemakai, perilaku login, normalisasi NIK/password, dan cache auth.
2. Siapkan project Apps Script staging; tetapkan batas input, referensi role default, konfigurasi server, otorisasi deployer minimum, akses publik, limiter, serta recovery.
3. Buat fungsi server Apps Script: baca toko, validasi, script lock, cek duplikat terbaru, tulis literal, dan konfirmasi hasil. Pilih metode write yang terbukti menjaga teks literal, bukan mengasumsikan semua metode append aman terhadap formula.
4. Buat halaman `HtmlService` dengan shadcn/ui, tombol rounded, seluruh state form, dan komunikasi `google.script.run`; verifikasi bundle di sandbox Apps Script.
5. Tambahkan link register pada aplikasi pemakai sebagai perubahan terpisah di masing-masing aplikasi.
6. Jalankan pengujian otomatis, UAT staging, kompatibilitas login lintas aplikasi, dan pemeriksaan kebocoran data.
7. Rilis setelah gate operator, recovery, dan penerimaan risiko plaintext dipastikan.

## 12. Gate Sebelum Implementasi dan Rilis

### Sebelum Implementasi

- Tentukan lokasi source aplikasi register dan workflow build UI/deployment Apps Script. Platform sudah ditetapkan; tidak membuat backend Node.js atau hosting frontend terpisah.
- Verifikasi satu referensi role `user` pada master nyata tanpa menampilkan data rahasia.
- Tetapkan aturan input dan penanganan NIK duplikat existing, bila ditemukan.
- Rinci cakupan script lock, limiter server, metode write literal, dan prosedur pemeriksaan write tidak pasti dalam satu project Apps Script.
- Verifikasi dukungan deployment publik pada akun/Workspace serta kompatibilitas UI build dengan `HtmlService`.

### Sebelum Rilis

- Daftar aplikasi pemakai dan hasil uji kompatibilitas tersedia.
- URL register dan link pada halaman login telah diverifikasi.
- Akses spreadsheet/credential telah dibatasi.
- Operator memahami larangan write akun di luar jalur terkoordinasi dan prosedur recovery.
- UAT staging lulus; penerimaan risiko plaintext terdokumentasi.
- Deployment produksi memakai versi yang diuji dan URL `/exec`; akses pengunjung, otorisasi deployer, kuota, serta prosedur rollback/penonaktifan telah diverifikasi.
- Migrasi hash tetap dicatat sebagai pekerjaan lanjutan setelah seluruh aplikasi siap.

## 13. Referensi Platform

- Web Apps dan model eksekusi: https://developers.google.com/apps-script/guides/web
- HTML Service dan komunikasi server: https://developers.google.com/apps-script/guides/html/communication
- Script lock: https://developers.google.com/apps-script/reference/lock/lock-service
- Kuota platform, diperiksa ulang saat implementasi: https://developers.google.com/apps-script/guides/services/quotas
