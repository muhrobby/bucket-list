# Project Memory

## Keputusan

- PRD menjadi acuan utama struktur Sheets/AppSheet; flow hanya melengkapi percabangan form yang kompatibel.
- Scope MVP disetujui: login, daftar artikel toko per store–SKU–batch, detail sumber, submit feedback bersyarat, selesai. Upload/download tetap melalui AppSheet; dashboard/report/Admin dan edit feedback ditunda dari MVP.
- Konfirmasi pemilik: setelah feedback tersimpan, seluruh baris `Bucket List Data` dengan `Key Unique = Bucket List Input.id` diubah menjadi `Status = Done` dan `Status Download = NO`.
- Koreksi terakhir pemilik: `Bucket List Input.Status Pengerjaan` tetap `Not Done`, mengikuti status awal sumber sebelum submit; tidak ikut berubah menjadi `Done` saat status Data diperbarui. Mekanisme existing (formula/AppSheet/penulisan literal) belum diperiksa.

## Status

- Review folder backend/frontend: `.env` nyata ada di kedua folder, isinya tidak dibaca; root ignore melindungi keduanya. Ditambahkan ignore `.dev.vars`/varian, `.wrangler/`, `*.tsbuildinfo`, `*.local` untuk secret/cache Cloudflare dan artefak lokal. Frontend tidak memiliki `.gitignore` terpisah saat review terbaru; aturan root mencakupnya.
- `.gitignore` root ditambahkan untuk env, pola nama credential/service account, private key, folder secrets/credentials, dependency dan build; berlaku seluruh folder. File credential bernama arbitrer tetap harus diperiksa sebelum staging.
- Template `backend/.env.example` disesuaikan bucket-list: spreadsheet operasional eksplisit, empat sheet legacy, role Store, Redis namespace terpisah, baseline sesi/rate limit/payload/timeout. `frontend/.env.example` hanya URL API lokal publik. Backend belum memuat/memakai env ini.
- `.gitignore` backend/frontend melindungi `.env` dan varian, tetap mengizinkan `.env.example`. Template root `.env.example` existing tidak diubah; masih berisi konfigurasi portal, jangan dipakai untuk backend bucket-list.
- `docs/prd.md` versi 1.2 dan `docs/flow.md` versi 1.1 sudah diselaraskan: MVP Store, status Data Done/NO dan Input Not Done, roadmap terpisah; belum ada implementasi aplikasi.
- Stack disetujui: backend Express + Redis (URL secret disediakan pemilik), frontend Vite React/shadcn, frontend Cloudflare Pages dan embed Google Sites. Hosting Express/URL API belum dipilih.
- Dokumen memuat rate limit Redis terdistribusi, baseline OWASP, CORS/CSP/ancestor iframe, no-store untuk data privat, dan pengujian embed; kontrol belum diimplementasi/diverifikasi runtime.

## Sumber Master (laporan pengguna, belum diverifikasi langsung)


## Validasi

- Review ignore lanjutan lulus: env backend/frontend, Cloudflare dev secrets/cache, build/dependency/tsbuildinfo diabaikan; lockfile, source, components.json dan template env tidak diabaikan. Belum ada file tracked. Tidak membaca isi credential/env nyata.
- Pemeriksaan ignore root lulus untuk env, credential JSON, private key, folder secret dan node_modules; ketiga `.env.example` tetap diizinkan. `git ls-files` kosong saat pemeriksaan: belum ada credential/file lain tracked. Root sekarang terdeteksi sebagai repo Git (berbeda dari sesi sebelumnya).
- Template env lulus parse `node:util.parseEnv` dan assert: secret kosong, namespace bucket-list, nama sheet, port API cocok, frontend hanya URL publik. `git check-ignore --no-index` memastikan `.env`/`.env.production` backend/frontend diabaikan. Tidak ada secret nyata atau koneksi Redis/Sheets diuji.
- Manifest diperiksa: backend Express `^5.3.0`; frontend React `^19.3.1`, Vite `^8`; frontend Git bersih sebelum perubahan dokumen, root bukan repo Git.
- Pemeriksaan Python lulus: 20 header Data dan 20 header Input persis urutannya, code fence seimbang, aturan status/stack/keamanan/embed tercantum dan aturan flow lama yang bertentangan dihapus. Tidak menjalankan build/UAT karena perubahan hanya dokumen.

## Blocker dan Langkah Berikutnya

- Periksa mekanisme `Status Pengerjaan` existing dan aturan kolom ringkasan `Key`, `Invoice`, `Reason`, `Qty Incomplete` untuk feedback banyak invoice.
- Sebelum implementasi, verifikasi struktur repo, mapping role/store, sumber spreadsheet, dan koordinasi penulisan dengan AppSheet. Jangan mengubah header existing.
- Berikutnya: review dokumen; tetapkan expiry sesi, nilai Qty TP Tidak di TP, metadata audit/rekonsiliasi, hosting API/domain/ancestor embed dan threshold limiter. Jangan meminta/menyimpan secret Redis dalam dokumen atau frontend.
