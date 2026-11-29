# Embed Bucket List App di Google Sites

## Status

Branding frontend menggunakan **Bucket List App**. Fallback sessionStorage ke memory sudah tersedia ketika storage diblokir. Konfigurasi header hosting dan UAT embed **belum selesai**; URL frontend, API, dan Google Sites tujuan belum diberikan. Dokumen ini bukan bukti aplikasi sudah berjalan dalam iframe.

## Deployment dan konfigurasi

1. Deploy frontend HTTPS ke Cloudflare Pages dan API HTTPS ke VPS/Dokploy. Domain API diarahkan ke service `bucket-list-api` port internal `3305`, bukan mengekspos port langsung ke publik.
2. Set `VITE_API_BASE_URL` frontend ke URL API dengan path `/api/v1`, lalu build ulang. Jangan menaruh credential backend pada variabel `VITE_*`.
3. Set `CORS_ORIGINS` backend ke origin frontend yang disetujui mengikuti format `backend/.env.example`. Request API dari aplikasi dalam iframe memakai origin frontend, bukan otomatis origin Google Sites. Jangan mengizinkan `*` atau `null` untuk mengatasi error iframe.
4. Rekam seluruh origin ancestor iframe pada halaman Google Sites **published** yang sebenarnya, termasuk domain custom atau frame perantara jika ada. Jangan menebak daftar domain dari URL teratas saja. Jika CSP memblokir pemuatan, periksa Console/DevTools dan rantai frame; tambahkan hanya origin terverifikasi dan disetujui.
5. Setelah origin disahkan, buat `frontend/public/_headers` untuk respons statis Cloudflare Pages. CSP harus membatasi resource dan `connect-src` ke API yang benar serta `frame-ancestors` ke seluruh ancestor approved. `frame-ancestors` tidak bekerja lewat `<meta>` dan memeriksa setiap ancestor, bukan hanya parent langsung. Uji policy dengan build nyata sebelum enforce.
6. Pastikan respons **frontend** tidak memiliki `X-Frame-Options: DENY`/`SAMEORIGIN` yang menghalangi embed. Periksa header aktual setelah CDN/proxy; jangan menonaktifkan CSP secara keseluruhan. `X-Frame-Options: DENY` pada **API** tetap boleh karena API tidak di-frame.

Tidak ada `_headers` dengan origin placeholder/wildcard dalam repository. Konfigurasi final menunggu origin nyata. Allowlist `sites.google.com` tidak membatasi izin ke satu halaman tertentu pada origin bersama; autentikasi dan otorisasi toko tetap wajib.

## Menambahkan ke Google Sites

1. Buka editor Google Sites, pilih **Insert → Embed**.
2. Masukkan URL HTTPS **frontend** Bucket List App, lalu pilih **Insert**. Jangan embed API atau spreadsheet privat sebagai pengganti aplikasi.
3. Untuk tampilan satu halaman penuh, gunakan **Pages → Add → Full page embed**, lalu masukkan URL frontend.
4. Sesuaikan area tampilan agar form dan tombol submit dapat di-scroll, lalu **Publish**.
5. Uji URL published, bukan hanya preview editor. Bila preview juga diperlukan, verifikasi origin/rantai iframe preview terpisah sebelum memberi izin.

## Verifikasi wajib

- Jalankan skenario EMB/UX pada [dokumen UAT](UAT.md), akses langsung dan embed, lebar 360/768/1280.
- Periksa login, sesi habis, reload, logout, keyboard/fokus Dialog dan Select, dirty draft, submit tunggal, 429 dan hasil ambigu.
- Uji storage diblokir; fallback memory dapat meminta login ulang sesudah reload. Jangan mengirim token melalui URL atau `postMessage`.
- Pastikan respons API privat `Cache-Control: no-store`; header CSP frontend dan CORS API benar setelah deployment.
- Jika embed tidak didukung pada browser/kebijakan organisasi tertentu, sediakan tautan frontend langsung tanpa token, bukan melonggarkan origin atau mempublikasikan data.
- Tulis hasil aktual dan bukti tersanitasi pada UAT. Jangan mengklaim embed lancar sebelum diuji pada Google Sites published.

## Dokumentasi yang diperiksa

- [Google Sites: Add Google files, videos, website content, & more](https://support.google.com/sites/answer/90569?hl=en): embed URL dan full-page embed; beberapa website dapat memblokir embedding.
- [Cloudflare Pages: Headers](https://developers.cloudflare.com/pages/configuration/headers/): `_headers` pada direktori aset statis/public; tidak berlaku pada respons Pages Functions.
- [MDN: CSP frame-ancestors](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors): HTTP header, seluruh ancestor, tanpa dukungan meta.
