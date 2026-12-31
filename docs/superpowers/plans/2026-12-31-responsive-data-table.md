# Refactor DataTable responsif

- Base `391e7ac` dari `stg`. Branch `fix/responsive-data-table`.
- Versi saat ini `0.0.1`. Target baseline `1.0.0` (major), tag `v1.0.0` pada rilis yang disetujui.
- Pemeriksaan awal menemukan catatan review lokal di `docs/memory.md`. Pertahankan catatan tersebut di working tree.
- Lingkup: daftar artikel toko dan kontrol sortir DataTable bersama. Pertahankan filter/pagination server serta lingkup sortir Monitoring yang berlaku.

## Task 1 — Cabang dan baseline

Buat branch, periksa status awal, dan catat versi serta target rilis. Commit plan dan catatan tahap ini.

## Task 2 — Dokumen

Cocokkan PRD, desain sistem, desain keamanan, AGENTS.md, dan memori. Catat perilaku responsif serta sortir di PRD. Commit pembaruan dokumen.

## Task 3 — Implementasi dan verifikasi

Atur toolbar berdasarkan lebar konten. Tampilkan identitas, status, informasi kuantitas, dan aksi detail pada layar sempit. Gunakan Button shadcn dan atribut aksesibilitas untuk header sortable. Jalankan pemeriksaan frontend dan verifikasi browser dengan data tiruan. Commit perubahan UI dan hasil verifikasi.
