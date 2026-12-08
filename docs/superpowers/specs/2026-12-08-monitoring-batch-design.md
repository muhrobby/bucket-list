# Monitoring Batch — Desain Disetujui

## Tujuan

Role `1` dan `2` bisa memantau progres feedback tiap toko dalam batch yang dipilih, lalu membaca daftar artikel, invoice sumber, dan hasil feedback tersimpan. Pemilik menyetujui jalur monitoring terpisah, syarat login tetap, dan definisi progres pada 2026-12-08. Belum ada implementasi.

## Akses dan batas fitur

- Menu **Monitoring Batch** hanya muncul untuk role `1` dan `2`, berdasarkan string `roleId` pada sesi. Backend memeriksa role yang berasal dari autentikasi server pada **setiap** endpoint monitoring, setelah autentikasi dan sebelum membaca data bucket. Role lain ditolak walau mengakses API langsung; parameter toko, batch, dan artikel hanya pemilih data, bukan izin.
- Syarat login tidak berubah: role `1` dan `2` tetap perlu `store` yang valid. Akses lintas toko hanya baca dan hanya lewat endpoint monitoring `GET`. Halaman `Bucket Artikel`, submit, ekspor/impor Excel operasional, identitas toko sesi, dan guard toko tetap seperti sekarang; role `1` dan `2` tidak mendapat izin tulis lintas toko.
- Data yang ditampilkan terbatas pada konteks artikel, invoice, dan field hasil feedback yang sudah dipakai tampilan existing. Jangan kirim baris Sheets mentah, nilai uang, metadata internal penulisan, data master akun, atau kredensial. Tidak ada edit, bulk action, atau ekspor laporan monitoring. Tidak ada tab, header, dependency, atau konfigurasi baru.

## Alur pengguna dan progres

1. Buka **Monitoring Batch**. Pilih batch dari data bucket, dengan default batch terbaru berdasarkan tanggal. Tabel hanya memuat toko yang punya kelompok artikel dalam batch terpilih. Tampilkan kode/nama toko dan kolom **Total Artikel**, **Selesai**, **Belum Feedback**, **Perlu Review**, **Progres**. Kode toko tetap tampil jika nama kosong.
2. Klik toko untuk membuka daftar seluruh artikelnya dalam batch tersebut, dengan pagination server dan status per artikel. Klik artikel untuk melihat invoice sumber dan hasil feedback tersimpan. Bila feedback belum ada, tampilkan keterangan, bukan form. Kembali dari detail mempertahankan batch, toko, dan halaman daftar; mengganti batch menghapus pilihan toko/artikel lama.
3. Tampilkan waktu data dibaca berdasarkan `fetchedAt` dari snapshot, bukan waktu respons browser. Sediakan penyegaran serta keadaan memuat, kosong, dan gagal yang berbeda. Respons lama tidak boleh menimpa pilihan baru. Refresh menggunakan jalur baca existing, bukan jaminan bypass cache.

Unit hitung adalah satu kelompok **toko–SKU–batch**, bukan jumlah invoice atau jumlah baris sumber. Pakai aturan status yang sama dengan [artikel toko](../../../backend/src/articles.js#L68):

| Status | Kondisi | Hitungan |
|---|---|---|
| `DONE` | Feedback ada, `Input.Status Pengerjaan = Not Done`, semua baris sumber `Done` dan `Status Download = NO` | Selesai dan total |
| `PENDING` | Feedback belum ada, semua baris sumber `Not Done` dan `Status Download` kosong | Belum Feedback dan total |
| `REVIEW` | Kombinasi lain, termasuk status parsial/tidak konsisten | Perlu Review dan total, bukan selesai |

`Progres = DONE ÷ Total Artikel × 100%`. Tampilkan maksimal satu angka desimal; jika pembulatan menghasilkan `100%` tetapi masih ada artikel belum selesai, tampilkan `99,9%`. Contoh: 6 `DONE` + 3 `PENDING` + 1 `REVIEW` = 60%, berapa pun jumlah invoicenya. Sumber kosong atau batch valid yang tidak lagi punya data menampilkan keadaan kosong, bukan persentase dengan pembagi nol. Progres mengukur feedback, bukan pekerjaan ERP atau persetujuan admin.

## Desain teknis

- Pisahkan antarmuka monitoring dari flow tulis. Gunakan tiga operasi baca di bawah `/api/v1/monitoring`: ringkasan batch (termasuk opsi batch dan batch aktif), artikel paginasi untuk satu pasangan batch–toko, dan detail artikel untuk pasangan tersebut. Ringkasan menghitung seluruh kelompok batch sebelum pagination artikel. Identitas toko/batch pada detail harus cocok dengan data sumber, bukan cukup dengan ID artikel. Detail yang tidak cocok atau tidak ada mengembalikan `404` tanpa bocor data toko lain.
- Reuse loader snapshot `Bucket List Data` dan `Bucket List Input`, logika grouping/status, serta proyeksi field tampilan existing. Gunakan satu snapshot per request; detail invoice dan feedback berasal dari snapshot yang sama. Jangan menyamar sebagai principal toko lain untuk memanggil service store, dan jangan melonggarkan `assertStoreScope`. Pakai cache existing dan invalidasi existing setelah write sukses; request berbeda bisa membaca snapshot berbeda.
- Pertahankan konvensi API existing: `400` untuk input tidak valid, `401` untuk sesi tidak valid, `403` untuk role tidak berizin, `429` untuk rate limit dengan `Retry-After`, dan `503` jika sumber gagal atau data tidak dapat dipakai. Jangan menyamarkan kegagalan sumber sebagai daftar kosong. Respons bisnis tetap `no-store`.
- Frontend menambah halaman monitoring dalam shell existing, dengan komponen shadcn/ui dan tombol `rounded-full`. Saat implementasi frontend, gunakan skill `shadcn`, MCP shadcn, dan [referensi repo](../../llms.txt). Pakai kembali komponen presentasi yang cocok tanpa memasang form feedback, dialog impor, atau kontrol ekspor Excel di halaman monitoring. Navigasi, filter, dan aksi kembali harus bisa dipakai dengan keyboard dan pada layar kecil.

## Kriteria penerimaan

1. Role `1` dan `2` masing-masing dapat melihat setidaknya dua toko dalam batch yang sama, membuka artikel dari toko bukan miliknya, dan membaca invoice serta feedback yang terkait. Artikel dengan SKU sama di toko atau batch berbeda tidak tertukar.
2. Role lain gagal pada seluruh API monitoring, termasuk detail dengan ID yang valid; sesi tidak valid juga ditolak. Login, isolasi toko, submit, serta kepemilikan ekspor/impor jalur existing tidak berubah untuk role mana pun.
3. Fixture batch mencakup artikel multi-invoice, `PENDING`, `DONE`, `REVIEW`, toko yang hanya muncul di batch lain, serta sumber kosong. Total dan progres konsisten dengan status daftar, tidak dipengaruhi pagination, dan tidak menghitung `REVIEW` sebagai selesai.
4. Detail tidak mengembalikan artikel dari pasangan batch/toko yang salah atau feedback tanpa kelompok sumber. Tidak ada nilai uang, baris mentah, atau metadata internal di payload.
5. Saat batch berubah cepat, respons batch lama tidak muncul di pilihan baru. UI membedakan data kosong dari kegagalan, menampilkan timestamp snapshot, dan tidak menyediakan aksi tulis. Cek keyboard dan layout di 360, 768, dan 1280 px.
6. Jalankan regresi backend (termasuk guard dan jalur tulis existing), test frontend, lint, typecheck, dan build. UAT browser memakai fixture lokal atau staging yang disetujui; fitur tidak membutuhkan write Sheets nyata untuk verifikasi.
