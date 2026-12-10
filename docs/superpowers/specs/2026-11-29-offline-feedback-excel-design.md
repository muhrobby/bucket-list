# Offline Feedback Excel — Approved Design

## Tujuan dan persetujuan

Pemilik meminta export artikel yang perlu feedback, pengerjaan offline melalui Excel, lalu upload kembali. Pada 2026-11-29 pemilik menyetujui dropdown Excel, validasi server, penolakan seluruh file bila satu baris salah, serta unduhan file koreksi dengan kolom kesalahan. Pemilik meminta plan low-level dan mewajibkan branch implementasi. Tidak memakai git worktree.

## Kontrak produk

- Satu baris Excel = satu kelompok artikel store–SKU–batch, sama dengan unit submit aplikasi.
- Export hanya `PENDING` milik toko sesi. Export tidak mengubah status sumber, tidak mengunci pekerjaan online, dan tidak memasukkan nilai uang.
- Pilihan TP/SLoc dan reason memakai master. Dropdown Excel membantu pengisian; server tetap sumber kebenaran. Paste yang melewati dropdown tidak melewati validasi server.
- Kolom sumber terkunci secara UX dan dibandingkan dengan snapshot server. Proteksi Excel bukan kontrol keamanan. File yang sudah diunduh tetap bisa diedit/disalin; aplikasi menolak perubahan sumber, bukan menjanjikan file tidak bisa diedit.
- Semua baris export wajib tetap ada dan diisi. Boleh mengurutkan baris; tidak boleh menambah, menghapus, atau menduplikasi artikel. Untuk subset pekerjaan, export berdasarkan batch/search yang lebih kecil.
- Semua kesalahan field dikumpulkan. Satu kesalahan berarti nol feedback tersimpan; aplikasi mencoba unduh file koreksi, juga menyediakan tombol unduh ulang.
- File koreksi mempertahankan nilai teks aman yang terbaca, menambah `Kesalahan`, dan bisa di-upload lagi. Formula tidak dijalankan atau disalin sebagai formula.
- Preview valid tidak menulis Sheets. Konfirmasi membaca ulang sumber/master di dalam global writer gate dan memvalidasi seluruh file lagi.
- Semua perubahan bisnis satu file harus dalam **satu** `spreadsheets.batchUpdate`; dilarang loop submit per artikel atau pemecahan menjadi beberapa commit bisnis.
- Timeout write ambigu tidak berarti ditolak/nol tersimpan. UI menampilkan `Hasil belum terkonfirmasi`, memblokir retry, dan menyediakan pemeriksaan hasil read-only. Tidak ada auto-retry append atau unlock publik.

## Keputusan teknis plan v1

Nilai berikut dipilih sebagai batas konservatif implementasi, bukan angka yang sebelumnya disebut pemilik: 100 artikel/export; 500 baris Data sumber total/export; 2 MiB XLSX terkompresi; 16 MiB total hasil dekompresi ZIP; 4 MiB/entry; 256 entry ZIP; 5 detik preflight ZIP; 15 detik parse worker; satu parse aktif/proses; export berlaku 7 hari; preview berlaku 15 menit. Revisi disetujui pemilik (2026-12-10): bila jumlah artikel PENDING melebihi 100 atau akumulasi baris sumber melebihi 500, export otomatis mengambil potongan pertama secara deterministik (hingga 100 artikel dan ≤ 500 baris sumber) lalu mengirim header `X-Export-Count` dan `X-Export-Total-Pending` agar UI memberi tahu sisa artikel untuk export berikutnya setelah commit selesai. `EXPORT_LIMIT_EXCEEDED` tetap menolak hanya jika satu artikel pertama sendiri sudah melebihi 500 baris sumber. UAT harus menguji batas tersebut pada container 384 MiB existing.

Gunakan snapshot Redis terikat `actorId` dan `storeCode`; kehilangan/expiry snapshot wajib export ulang, bukan percaya metadata Excel. Audit Sheets tetap sumber bukti commit, bukan Redis. Tidak menambah tab atau mengubah header audit existing. Tambah dependency backend `exceljs@4.4.0` dan `yauzl@3.4.0` untuk XLSX dan pemeriksaan ZIP terbatas; dependency tidak ditambahkan saat penulisan plan.

Sheet `Feedback` berisi sumber dan 8 input, `Petunjuk` berisi aturan, `Referensi` veryHidden memuat daftar master/named ranges, `Metadata` veryHidden memuat versi dan export ID. Reason dropdown tersedia pada semua baris untuk kompatibilitas Excel; server mewajibkan reason hanya ketika `NOT_TP` dan menolak reason terisi pada `TP`. Tidak memakai formula dependent-dropdown atau VBA. Conditional styling/petunjuk menerangkan field aktif tanpa mengubah aturan existing.

## Risiko dan gate

Atomic batch Sheets bukan conditional transaction terhadap AppSheet. Global Redis gate hanya mengoordinasi penulis aplikasi; single-writer operasional AppSheet dan gate staging/recovery existing tetap wajib. Jangan mengaktifkan produksi sebelum operator memverifikasi writer eksternal tidak memodifikasi range saat batch berjalan.

File rusak/berbahaya, export kedaluwarsa, atau akses ditolak menghasilkan JSON aman, bukan mendekompresi ulang untuk membuat laporan. Kesalahan workbook yang berhasil dibaca dan dibatasi menghasilkan XLSX koreksi. Browser/embed bisa memblokir auto-download; fallback tombol wajib.

## Acceptance

1. Dropdown TP/reason benar pada Excel desktop; invalid paste ditolak server.
2. Campuran 99 valid + 1 invalid menghasilkan laporan dan nol business write.
3. Semua valid menghasilkan tepat N Input, status seluruh sumber Done/NO, Input Not Done, dan N audit COMMITTED dari satu business batch.
4. Source/header/ID tamper, master berubah, stale source, cross-store/cross-user dan duplicate upload tidak dapat menghasilkan partial/duplicate feedback.
5. Semua outcome ambigu tetap fail-closed dan dapat diperiksa tanpa POST ulang.
6. File koreksi round-trip mempertahankan dropdown, teks nol awal, dan seluruh input aman.
