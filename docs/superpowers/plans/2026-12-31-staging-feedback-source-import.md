# Staging feedback dan source import

Base: `2a8cc78`; branch: `fix/staging-feedback-source-import`; versi saat ini `0.0.1`; target `1.0.0` (major, tag `v1.0.0`, hanya pada rilis yang disetujui).

1. Buat branch khusus, verifikasi baseline dan pertahankan perubahan lokal; catat baseline dan rencana. Commit dokumen task ini.
2. Tinjau PRD, desain sistem, desain keamanan, AGENTS.md dan memory; selaraskan dokumen jika diperlukan, lalu commit perubahan task.
3. Reproduksi dan perbaiki status source import dan reservasi atomik tanpa mengubah data staging; tambahkan regression test; commit file task.
4. Selidiki kegagalan feedback options berdasarkan bukti staging, perbaiki jika penyebab teridentifikasi; commit perubahan task.
5. Jalankan `go test -race ./...`, `go vet ./...`, dan `go build ./cmd/api`; catat hasil dan keterbatasan staging dalam memory; commit memory.
