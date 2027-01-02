# Ringkas Upload Data Sumber — Low-Level Implementation Plan

> **Untuk agent pelaksana:** Gunakan skill `executing-plans`. Ikuti langkah per langkah secara literal tanpa menebak, tanpa mengubah desain, tanpa membuat subagent kecuali diminta pengguna, dan **JANGAN PERNAH menggunakan `git worktree`**. Setiap task WAJIB berakhir dengan `git commit` eksplisit (hanya file milik task tersebut). Rencana ini **TIDAK** mengizinkan `git push`, deploy, bump versi `package.json`, atau pembuatan git tag.

**Goal:** Menyelesaikan dan memverifikasi alur ringkas halaman Upload Data Sumber (`frontend/src/source-import/source-import-panel.tsx`) sehingga tombol `Lihat preview` dekat dengan input file, tombol `Simpan` berada di bawah ringkasan & peringatan namun sebelum tabel detail, dan tabel detail dibatasi tinggi (`max-h-96 overflow-auto`) dengan akses keyboard, tanpa dialog dan tanpa mengubah kontrak API/backend.

**Architecture:** Perubahan UI terbatas pada satu file komponen `frontend/src/source-import/source-import-panel.tsx` (diff sudah ada di working tree, belum di-commit atau diverifikasi browser). Seluruh state, validasi, parser ketat (`frontend/src/source-import/api.ts`), klien XHR/fetch (`frontend/src/auth/session.ts`), dan backend Go tetap tidak berubah. Verifikasi browser E2E menggunakan mock API HTTP lokal sementara di `/tmp/mock-source-import-api.mjs` (Node built-in `node:http`, tidak menyentuh Google Sheets/Redis/staging/produksi).

**Tech Stack:** Vite 8, React 19, TypeScript 6, Tailwind CSS v4, shadcn/ui (`base-luma`), `@tanstack/react-table` `9.3.1`, Node test runner (`node --test`), Playwright MCP.

**Spec:** Keputusan desain yang disetujui pengguna dalam percakapan: tanpa dialog; aksi `Lihat preview` dekat input file; ringkasan & peringatan tampil sebelum tombol `Simpan`; tombol `Simpan` tampil sebelum tabel detail; tabel detail dibatasi tinggi dan dapat digulir dengan keyboard; validasi dan konfirmasi sebelum simpan tetap dipertahankan.

---

## Global Constraints (Berlaku untuk Semua Task)

- **Branch & Baseline:** Branch kerja `fix/compact-source-import` (sudah aktif), base SHA `5eaba5fb43aa29cb0445abc79411ac13da68a90c`, versi awal `frontend/package.json` = `0.0.1`, target rilis akhir = `1.0.0` (bump `major`, tag `v1.0.0`) **hanya setelah persetujuan rilis pengguna** — jangan bump/tag di rencana ini.
- **Larangan Git:** DILARANG `git worktree`, `git add -A`, `git add .`, `git add docs/memory.md` (seluruh file), `git reset --hard`, `git checkout --`, `git push`.
- **Proteksi Perubahan Pengguna:** `docs/memory.md` memiliki hunk milik pengguna pada bagian `## Review UI shadcn dan Impeccable (2026-12-31)`. Bagian itu WAJIB tetap ada di working tree dan TIDAK BOLEH ikut ter-stage atau ter-commit di task mana pun.
- **Kontrak Frontend/Backend:** Jangan ubah file di `backend/`, `frontend/src/auth/`, `frontend/src/source-import/api.ts`, `frontend/public/_headers`, atau `frontend/package.json`. Pertahankan komponen `shadcn/ui`, tombol `rounded-full`, `sessionStorage`, dan `DetailTable` berbasis `@tanstack/react-table`.
- **Keamanan Data:** Jangan pernah mengirim request ke API staging/produksi atau menulis ke Google Sheets. Seluruh uji browser WAJIB mengarah ke `http://127.0.0.1:18999/api/v1`.

---

## Peta File

| File | Aksi | Tanggung Jawab |
|---|---|---|
| `docs/superpowers/plans/2026-12-31-compact-source-import.md` | sudah dibuat (commit di Task 1) | Rencana implementasi low-level ini |
| `docs/memory.md` | edit hunk 1 saja (setiap task) | Catatan baseline, status per task, bukti validasi |
| `docs/prd.md` | edit (Task 2) | Sinkronisasi UX halaman Upload Data Sumber |
| `docs/system-design.md`, `docs/security-design.md`, `AGENTS.md` | baca saja (Task 2) | Konfirmasi tidak ada konflik arsitektur/keamanan |
| `frontend/src/source-import/source-import-panel.tsx` | audit diff yang sudah ada (Task 3) | Layout ringkas & region detail keyboard-scrollable |
| `frontend/test/source-import.test.ts` | jalankan saja (Task 3 & 4) | 25 unit test kontrak source import |
| `/tmp/mock-source-import-api.mjs` & `/tmp/source-import-fixtures/*.csv` | sementara di `/tmp` (Task 4, hapus setelah selesai) | Mock API lokal & CSV sintetis untuk E2E browser |

---

## Prosedur Wajib: Staging Hunk `docs/memory.md` Secara Aman (Non-Interaktif)

Setiap kali sebuah task meminta Anda men-stage perubahan `docs/memory.md`, jalankan blok perintah ini **persis** dari root repo:

```bash
# 1. Pastikan index bersih sebelum mulai staging task
test -z "$(git diff --cached --name-only)" || { echo "ERROR: index tidak kosong"; exit 1; }

# 2. Pastikan hunk review pengguna masih ada di working tree
git diff -- docs/memory.md | grep -q "Review UI shadcn dan Impeccable" || { echo "ERROR: hunk review pengguna hilang"; exit 1; }

# 3. Stage hanya hunk pertama (Ringkas upload data sumber), tolak hunk kedua (Review UI)
printf 'y\nn\n' | git add -p docs/memory.md

# 4. Verifikasi: hunk review pengguna TIDAK boleh ada di staged diff, dan HARUS tetap ada di unstaged diff
if git diff --cached -- docs/memory.md | grep -q "Review UI shadcn dan Impeccable"; then
  git reset HEAD -- docs/memory.md
  echo "ERROR: hunk review pengguna ikut ter-stage; dibatalkan. Berhenti dan laporkan ke pengguna."
  exit 1
fi
git diff -- docs/memory.md | grep -q "Review UI shadcn dan Impeccable" || { echo "ERROR: hunk review pengguna tidak ada di unstaged"; exit 1; }
git diff --cached -- docs/memory.md | grep -q "Ringkas upload data sumber" || { echo "ERROR: hunk tugas tidak ter-stage"; exit 1; }
echo "MEMORY_HUNK_SAFE_OK"
```

Jika perintah ini gagal atau mencetak `ERROR`, **BERHENTI** dan laporkan ke pengguna. Jangan pernah memaksa `git add docs/memory.md`.

---

## Task 1: Verifikasi Branch, Rekam Baseline, dan Commit Plan

**Files:**
- Verify: `docs/superpowers/plans/2026-12-31-compact-source-import.md`
- Modify: `docs/memory.md:3-11` (hanya bagian `## Ringkas upload data sumber (2026-12-31)`)

**Interfaces:** Tidak ada perubahan kode runtime.

- [ ] **Step 1: Verifikasi state git dan versi baseline**

Jalankan dari root repo:
```bash
git branch --show-current
git rev-parse HEAD
git diff --cached --name-only
node -p "require('./frontend/package.json').version"
git status --short --branch
```

**Expected output:**
- Line 1: `fix/compact-source-import`
- Line 2: `5eaba5fb43aa29cb0445abc79411ac13da68a90c`
- Line 3: (kosong)
- Line 4: `0.0.1`
- `git status --short --branch` menampilkan:
  - `## fix/compact-source-import`
  - ` M docs/memory.md`
  - ` M frontend/src/source-import/source-import-panel.tsx`
  - `?? docs/superpowers/plans/2026-12-31-compact-source-import.md`

Jika branch atau SHA berbeda, **BERHENTI** dan laporkan.

- [ ] **Step 2: Perbarui blok `## Ringkas upload data sumber (2026-12-31)` di `docs/memory.md`**

Edit `docs/memory.md` hanya pada baris 3–11 agar mencatat baseline lengkap (biarkan seluruh bagian lain termasuk `## Review UI shadcn dan Impeccable` tidak berubah):

```markdown
## Ringkas upload data sumber (2026-12-31)

- Status: `in_progress`. Task 1 (`completed` setelah commit ini): branch `fix/compact-source-import`, base SHA `5eaba5fb43aa29cb0445abc79411ac13da68a90c`, versi awal `0.0.1`, target rilis `1.0.0` (bump `major`, tag `v1.0.0` hanya pada rilis akhir yang disetujui pengguna; tidak dilakukan dalam plan ini).
- Plan: [compact source import](superpowers/plans/2026-12-31-compact-source-import.md). Catatan perubahan lokal pengguna pada `Review UI shadcn dan Impeccable` dipertahankan.
- Catatan baseline: diff tata letak `frontend/src/source-import/source-import-panel.tsx` sudah ada di working tree sebelum eksekusi plan dan akan diaudit serta di-commit pada Task 3.
- Berikutnya: Task 2 — selaraskan `docs/prd.md` dan tinjau dokumen desain/keamanan/AGENTS.
```

- [ ] **Step 3: Stage hunk `docs/memory.md` dengan Prosedur Wajib + stage file plan**

Jalankan blok **Prosedur Wajib: Staging Hunk `docs/memory.md` Secara Aman** di atas (harus mencetak `MEMORY_HUNK_SAFE_OK`), lalu:

```bash
git add docs/superpowers/plans/2026-12-31-compact-source-import.md
git diff --cached --name-only
git diff --cached --check
```

**Expected output `git diff --cached --name-only`:**
```text
docs/memory.md
docs/superpowers/plans/2026-12-31-compact-source-import.md
```
Pastikan `frontend/src/source-import/source-import-panel.tsx` TIDAK muncul di daftar staged.

- [ ] **Step 4: Commit Task 1 dan verifikasi pasca-commit**

```bash
git commit -m "docs: plan compact source import"
git show --stat --oneline HEAD
git status --short
```

**Expected:** Commit baru tercatat dengan 2 file (`docs/memory.md`, `docs/superpowers/plans/2026-12-31-compact-source-import.md`), sedangkan `docs/memory.md` (hunk review pengguna) dan `frontend/src/source-import/source-import-panel.tsx` masih muncul sebagai ` M` di `git status --short`.

---

## Task 2: Selaraskan `docs/prd.md` dan Tinjau Dokumen Wajib

**Files:**
- Modify: `docs/prd.md:375-402`
- Modify: `docs/memory.md` (hunk 1 saja)
- Read-only: `docs/system-design.md:65-72`, `docs/security-design.md:55-60,96-110`, `AGENTS.md:47-55`

**Interfaces:** Dokumentasi UX saja; tidak ada perubahan API atau kode.

- [ ] **Step 1: Baca referensi wajib (read-only)**

Baca baris berikut untuk memastikan tidak ada kontradiksi kontrak:
- `docs/prd.md` baris `372-404`
- `docs/system-design.md` baris `65-72` (bagian `3.4 Alur Admin Source Import (CSV-Only)`)
- `docs/security-design.md` baris `55-60` dan `96-110` (role gate & keamanan CSV)
- `AGENTS.md` baris `47-55` (aturan frontend shadcn, tombol rounded, TanStack Table)

Jangan mengubah `docs/system-design.md`, `docs/security-design.md`, atau `AGENTS.md`.

- [ ] **Step 2: Edit `docs/prd.md` secara presisi (2 penambahan)**

1. Pada tabel `## 9. Halaman dan UX` di `docs/prd.md` (tepat setelah baris `| Import Feedback Excel | ... |` di baris ~380), tambahkan 1 baris tabel:

```markdown
| Upload Data Sumber | Halaman tunggal tanpa dialog khusus role `1`/`2`: input CSV UTF-8 dengan tombol `Lihat preview` di dekat pemilihan file, ringkasan & peringatan tampil sebelum tombol `Simpan`, dan tabel detail preview berada setelah tombol `Simpan` dalam area scroll terbatas yang dapat diakses keyboard. |
```

2. Pada daftar `### Ketentuan UI & Interaksi Store` di `docs/prd.md` (tepat setelah baris `- **Optimasi fetch frontend:** ...` di baris ~399), tambahkan 1 butir:

```markdown
- **Upload Data Sumber ringkas:** Pada halaman Upload Data Sumber, aksi `Lihat preview` berada dekat input file; ringkasan dan peringatan tampil sebelum aksi simpan; tabel detail berada setelah aksi simpan dalam area yang dapat digulir dengan keyboard. Alur tetap di halaman, tanpa dialog.
```

- [ ] **Step 3: Perbarui `docs/memory.md` (hunk 1 saja)**

Tambahkan baris status Task 2 di dalam blok `## Ringkas upload data sumber (2026-12-31)`:

```markdown
- Task 2 (`completed`): `docs/prd.md` diselaraskan (tabel Bagian 9 & butir `Upload Data Sumber ringkas`); `docs/system-design.md`, `docs/security-design.md`, dan `AGENTS.md` ditinjau tanpa kontradiksi; kontrak API/backend tidak berubah.
```
Dan ubah baris `Berikutnya:` menjadi:
```markdown
- Berikutnya: Task 3 — audit diff `frontend/src/source-import/source-import-panel.tsx` (shadcn + `docs/llms.txt`) dan jalankan `npm run test:source-import`.
```

- [ ] **Step 4: Stage aman dan commit Task 2**

Jalankan **Prosedur Wajib: Staging Hunk `docs/memory.md` Secara Aman** (`MEMORY_HUNK_SAFE_OK`), lalu:

```bash
git add docs/prd.md
git diff --cached --name-only
git diff --cached --check
git commit -m "docs: align source import UX in PRD"
git show --stat --oneline HEAD
git status --short
```

**Expected:** Commit berisi tepat `docs/memory.md` dan `docs/prd.md`. `frontend/src/source-import/source-import-panel.tsx` dan hunk review pengguna di `docs/memory.md` masih ` M`.

---

## Task 3: Audit Diff `source-import-panel.tsx` & Unit Test Kontrak

**Files:**
- Verify (already modified in working tree): `frontend/src/source-import/source-import-panel.tsx`
- Modify: `docs/memory.md` (hunk 1 saja)
- Test: `frontend/test/source-import.test.ts` (jangan diubah)
- Reference: `docs/llms.txt`

**Interfaces:**
- Consumes (existing, jangan ubah): `runPreview(): Promise<void>`, `handleConfirm(): Promise<void>`, `confirmDisabled: boolean`, `saveLabel(fresh: number): string`, `DetailTable({ rows, page, onPage })`.
- Produces: Tidak ada perubahan props, exports, atau dependency.

- [ ] **Step 1: Penuhi aturan wajib frontend (`AGENTS.md` §2 & §4)**

1. Baca skill `shadcn` (`.agents/skills/shadcn/SKILL.md`).
2. Panggil tool MCP `shadcn` (`get_audit_checklist`).
3. Baca `docs/llms.txt` (cukup bagian yang relevan dengan Card, Button, Table/ScrollArea/Alert). Jangan meng-install paket atau menimpa komponen shadcn.

- [ ] **Step 2: Verifikasi mekanis diff `frontend/src/source-import/source-import-panel.tsx`**

Jalankan perintah verifikasi berikut dari root repo:

```bash
git diff -- frontend/src/source-import/source-import-panel.tsx
```

Lalu jalankan skrip cek urutan DOM & invariant berikut (harus exit 0 dan mencetak `PANEL_INVARIANTS_OK`):

```bash
node -e '
const fs = require("fs");
const src = fs.readFileSync("frontend/src/source-import/source-import-panel.tsx", "utf8");
const assert = (cond, msg) => { if (!cond) { console.error("FAIL:", msg); process.exit(1); } };

assert(!src.includes("CardFooter"), "CardFooter tidak boleh dipakai lagi");
assert(!src.includes("<Dialog"), "Tidak boleh memakai Dialog");
assert(src.includes("id=\"source-import-file\""), "Input file harus ada");
assert(src.includes("disabled={busy || !file}"), "Lihat preview harus disabled saat busy || !file");
assert(src.includes("onClick={() => void runPreview()}"), "Lihat preview harus memanggil runPreview");
assert(src.includes("disabled={confirmDisabled}"), "Tombol simpan harus memakai confirmDisabled");
assert(src.includes("onClick={() => void handleConfirm()}"), "Tombol simpan harus memanggil handleConfirm");
assert(src.includes("role=\"region\" aria-label=\"Detail baris preview\" tabIndex={0}"), "Region detail harus punya role, aria-label, tabIndex=0");
assert(src.includes("className=\"max-h-96 overflow-auto\""), "Region detail harus punya max-h-96 overflow-auto");

const iFile = src.indexOf("id=\"source-import-file\"");
const iPreviewBtn = src.indexOf("Lihat preview");
const iMetrics = src.indexOf("Total baris");
const iHistoryAlert = src.indexOf("Riwayat Key D bermasalah");
const iInvalidAlert = src.indexOf("baris perlu diperbaiki");
const iConflictAlert = src.indexOf("Key D sama dengan isi berbeda");
const iSaveBtn = src.indexOf("{saveLabel(preview.fresh)}");
const iDetailRegion = src.indexOf("aria-label=\"Detail baris preview\"");
const iDetailTable = src.indexOf("<DetailTable rows={detailRows}");

assert(iFile < iPreviewBtn, "Lihat preview harus setelah input file");
assert(iPreviewBtn < iMetrics, "Ringkasan metrik harus setelah tombol preview");
assert(iMetrics < iHistoryAlert && iHistoryAlert < iInvalidAlert && iInvalidAlert < iConflictAlert, "Urutan alert harus terjaga");
assert(iConflictAlert < iSaveBtn, "Tombol simpan harus setelah semua alert");
assert(iSaveBtn < iDetailRegion && iDetailRegion < iDetailTable, "DetailTable dalam region scroll harus setelah tombol simpan");

const saveOccurrences = (src.match(/saveLabel\(preview\.fresh\)/g) || []).length;
assert(saveOccurrences === 1, "Hanya boleh ada tepat 1 tombol simpan, ditemukan: " + saveOccurrences);

console.log("PANEL_INVARIANTS_OK");
'
```

**Expected:** Output `PANEL_INVARIANTS_OK` (exit code 0). Jika gagal, perbaiki hanya bagian yang melanggar di `frontend/src/source-import/source-import-panel.tsx` tanpa menyentuh logic `runPreview`/`handleConfirm`/polling, lalu ulangi cek.

- [ ] **Step 3: Jalankan unit test kontrak source import**

```bash
cd frontend && npm run test:source-import
```

**Expected:** `ℹ tests 25`, `ℹ pass 25`, `ℹ fail 0`. (Catatan: ini menguji kontrak parser/client, bukan layout browser).

- [ ] **Step 4: Perbarui `docs/memory.md` (hunk 1 saja)**

Tambahkan pada blok `## Ringkas upload data sumber (2026-12-31)`:

```markdown
- Task 3 (`completed` untuk kode & tes kontrak; verifikasi browser menunggu Task 4): audit `frontend/src/source-import/source-import-panel.tsx` lulus (`PANEL_INVARIANTS_OK`, checklist MCP shadcn & `docs/llms.txt` diperiksa); `npm run test:source-import` 25/25 PASS.
```
Dan ubah baris `Berikutnya:` menjadi:
```markdown
- Berikutnya: Task 4 — verifikasi browser E2E dengan mock lokal terisolasi (viewport 320/360/768/1280, keyboard, skenario error/confirm/unconfirmed) dan regresi penuh frontend.
```

- [ ] **Step 5: Stage aman dan commit Task 3**

Jalankan **Prosedur Wajib: Staging Hunk `docs/memory.md` Secara Aman** (`MEMORY_HUNK_SAFE_OK`), lalu:

```bash
git add frontend/src/source-import/source-import-panel.tsx
git diff --cached --name-only
git diff --cached --check
git commit -m "fix: compact source import flow"
git show --stat --oneline HEAD
git status --short
```

**Expected:** Commit berisi tepat `docs/memory.md` dan `frontend/src/source-import/source-import-panel.tsx`. `git status --short` hanya menyisakan ` M docs/memory.md` (hunk review pengguna).

---

## Task 4: Uji Browser E2E (Mock Lokal Terisolasi) & Regresi Penuh Frontend

**Files:**
- Temporary (di luar repo, WAJIB dihapus di Step 6): `/tmp/mock-source-import-api.mjs`, `/tmp/source-import-fixtures/*.csv`
- Modify: `docs/memory.md` (hunk 1 saja)
- Modify (HANYA jika uji browser menemukan bug layout/aksesibilitas): `frontend/src/source-import/source-import-panel.tsx`

**Aturan Fail-Honest:** Jika tool Playwright MCP tidak tersedia di sesi pelaksana, **JANGAN** mengklaim browser E2E lulus — catat `blocked: Playwright MCP tidak tersedia` di `docs/memory.md`, tetap jalankan Step 7 (seluruh validasi CLI frontend) dan Step 8–9 (update memory + commit).

- [ ] **Step 1: Buat mock API lokal dan 5 file CSV sintetis di `/tmp`**

Jalankan perintah ini apa adanya (zero external dependency, hanya `node:http`, port `127.0.0.1:18999`, tidak pernah menyentuh Google Sheets/staging/produksi):

```bash
mkdir -p /tmp/source-import-fixtures

cat > /tmp/source-import-fixtures/valid55.csv <<'EOF'
Incomplete Date,Invoice Date,BU,Channel,Store Code,Store Name,Invoice No,SKU,SKU Name,Reason,Total Unrealized Sales,QTY Incomplete
01/01/2026 00:00:00,01/01/2026 00:00:00,BU1,POS,A377,Store Mock,INV-001,SKU001,SCENARIO=VALID55,OOS,0,1
EOF

cat > /tmp/source-import-fixtures/invalid.csv <<'EOF'
Incomplete Date,Invoice Date,BU,Channel,Store Code,Store Name,Invoice No,SKU,SKU Name,Reason,Total Unrealized Sales,QTY Incomplete
01/01/2026 00:00:00,01/01/2026 00:00:00,BU1,POS,A377,Store Mock,INV-002,SKU002,SCENARIO=INVALID,OOS,0,1
EOF

cat > /tmp/source-import-fixtures/history.csv <<'EOF'
Incomplete Date,Invoice Date,BU,Channel,Store Code,Store Name,Invoice No,SKU,SKU Name,Reason,Total Unrealized Sales,QTY Incomplete
01/01/2026 00:00:00,01/01/2026 00:00:00,BU1,POS,A377,Store Mock,INV-003,SKU003,SCENARIO=HISTORY,OOS,0,1
EOF

cat > /tmp/source-import-fixtures/conflict.csv <<'EOF'
Incomplete Date,Invoice Date,BU,Channel,Store Code,Store Name,Invoice No,SKU,SKU Name,Reason,Total Unrealized Sales,QTY Incomplete
01/01/2026 00:00:00,01/01/2026 00:00:00,BU1,POS,A377,Store Mock,INV-004,SKU004,SCENARIO=CONFLICT,OOS,0,1
EOF

cat > /tmp/source-import-fixtures/unconfirmed.csv <<'EOF'
Incomplete Date,Invoice Date,BU,Channel,Store Code,Store Name,Invoice No,SKU,SKU Name,Reason,Total Unrealized Sales,QTY Incomplete
01/01/2026 00:00:00,01/01/2026 00:00:00,BU1,POS,A377,Store Mock,INV-005,SKU005,SCENARIO=UNCONFIRMED,OOS,0,1
EOF

cat > /tmp/mock-source-import-api.mjs <<'EOF'
import http from "node:http";

const PORT = 18999;
const ORIGIN = "http://127.0.0.1:5179";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMDAwMDEiLCJyb2xlSWQiOiIxIn0.mocksignature1234567890";
const USER = {
  id: "u-admin-1",
  nik: "100001",
  name: "Admin Mock",
  roleId: "1",
  storeCode: "A377",
  storeName: "Store Mock A377",
};

const IDS = {
  VALID55: "11111111-1111-4111-8111-111111111111",
  INVALID: "22222222-2222-4222-8222-222222222222",
  HISTORY: "33333333-3333-4333-8333-333333333333",
  CONFLICT: "44444444-4444-4444-8444-444444444444",
  UNCONFIRMED: "55555555-5555-4555-8555-555555555555",
};

const confirmCalls = {};
const statusCalls = {};

function makeRow(rowNumber, classification, opts = {}) {
  const sku = `00SKU${String(rowNumber).padStart(4, "0")}`;
  return {
    rowNumber,
    values: [
      "12/31/2026 10:00:00",
      "12/30/2026 09:00:00",
      "BU-MOCK",
      "POS",
      "A377",
      "Store Mock A377",
      `INV-${String(rowNumber).padStart(4, "0")}`,
      sku,
      `Artikel Mock ${rowNumber}`,
      "Stok Kosong",
      "",
      "2",
    ],
    issues: opts.issues ?? [],
    classification,
    reason: opts.reason ?? (classification === "fresh" ? "Baris baru" : classification === "duplicate" ? "Sudah ada" : "Nilai tidak valid"),
    keyD: `A377|${sku}|12/31/2026 10:00:00`,
    batch: "31-12-2026",
  };
}

function buildPreview(bodyText) {
  if (bodyText.includes("SCENARIO=INVALID")) {
    return {
      total: 3,
      fresh: 1,
      duplicate: 0,
      invalid: 2,
      canConfirm: false,
      historyIssues: [],
      rows: [
        makeRow(2, "fresh"),
        makeRow(3, "invalid", {
          issues: [{ rowNumber: 3, column: "QTY Incomplete", code: "INVALID_QTY", reason: "Harus angka positif" }],
          reason: "QTY tidak valid",
        }),
        makeRow(4, "invalid", {
          issues: [{ rowNumber: 4, column: "Invoice Date", code: "INVALID_DATE", reason: "Format tanggal salah" }],
          reason: "Tanggal tidak valid",
        }),
      ],
      previewId: IDS.INVALID,
      batch: "31-12-2026",
    };
  }
  if (bodyText.includes("SCENARIO=HISTORY")) {
    return {
      total: 1,
      fresh: 1,
      duplicate: 0,
      invalid: 0,
      canConfirm: false,
      historyIssues: [{ rowNumber: 12, code: "DUPLICATE_HISTORY_KEY_D", reason: "Key D riwayat duplikat pada sheet Data" }],
      rows: [makeRow(2, "fresh")],
      previewId: IDS.HISTORY,
      batch: "31-12-2026",
    };
  }
  if (bodyText.includes("SCENARIO=CONFLICT")) {
    return {
      total: 2,
      fresh: 1,
      duplicate: 1,
      invalid: 0,
      canConfirm: true,
      historyIssues: [],
      rows: [
        makeRow(2, "fresh"),
        makeRow(3, "duplicate", { reason: "Key D sama, isi berbeda" }),
      ],
      previewId: IDS.CONFLICT,
      batch: "31-12-2026",
    };
  }
  if (bodyText.includes("SCENARIO=UNCONFIRMED")) {
    return {
      total: 2,
      fresh: 2,
      duplicate: 0,
      invalid: 0,
      canConfirm: true,
      historyIssues: [],
      rows: [makeRow(2, "fresh"), makeRow(3, "fresh")],
      previewId: IDS.UNCONFIRMED,
      batch: "31-12-2026",
    };
  }
  // Default: VALID55 (55 fresh + 2 duplicate = 57 rows -> 2 halaman pagination)
  const rows = [];
  for (let i = 0; i < 55; i += 1) rows.push(makeRow(i + 2, "fresh"));
  rows.push(makeRow(57, "duplicate"));
  rows.push(makeRow(58, "duplicate"));
  return {
    total: 57,
    fresh: 55,
    duplicate: 2,
    invalid: 0,
    canConfirm: true,
    historyIssues: [],
    rows,
    previewId: IDS.VALID55,
    batch: "31-12-2026",
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": ORIGIN,
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": ORIGIN,
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/__stats") {
    return sendJson(res, 200, { confirmCalls, statusCalls });
  }
  if (req.method === "POST" && url.pathname === "/api/v1/auth/login") {
    await readBody(req);
    return sendJson(res, 200, { token: TOKEN, user: USER, expiresAt: Date.now() + 3_600_000 });
  }
  if (req.method === "GET" && url.pathname === "/api/v1/auth/me") {
    return sendJson(res, 200, { user: USER, expiresAt: Date.now() + 3_600_000 });
  }
  if (req.method === "GET" && url.pathname === "/api/v1/articles") {
    return sendJson(res, 200, {
      items: [],
      batches: ["31-12-2026"],
      storeSummary: { total: 0, done: 0, pending: 0, review: 0 },
      page: 1,
      pageSize: 20,
      total: 0,
      fetchedAt: new Date().toISOString(),
      businessTimezone: "Asia/Jakarta",
    });
  }
  if (req.method === "POST" && url.pathname === "/api/v1/source-import/preview") {
    const body = await readBody(req);
    return sendJson(res, 200, buildPreview(body));
  }
  if (req.method === "POST" && url.pathname === "/api/v1/source-import/confirm") {
    const raw = await readBody(req);
    const { previewId } = JSON.parse(raw || "{}");
    confirmCalls[previewId] = (confirmCalls[previewId] ?? 0) + 1;
    if (previewId === IDS.UNCONFIRMED) {
      return sendJson(res, 503, {
        error: {
          code: "WRITE_UNCONFIRMED",
          message: "Hasil simpan belum terkonfirmasi. Periksa status sebelum mencoba lagi.",
        },
      });
    }
    return sendJson(res, 200, { inserted: 55, skipped: 2, batch: "31-12-2026" });
  }
  const statusMatch = /^\/api\/v1\/source-import\/operations\/([^/]+)\/status$/.exec(url.pathname);
  if (req.method === "GET" && statusMatch) {
    const id = statusMatch[1];
    statusCalls[id] = (statusCalls[id] ?? 0) + 1;
    if (id === IDS.UNCONFIRMED) {
      return sendJson(res, 200, {
        completedSteps: 3,
        totalSteps: 4,
        phase: "unconfirmed",
        receipt: null,
      });
    }
    return sendJson(res, 200, {
      completedSteps: 4,
      totalSteps: 4,
      phase: "committed",
      receipt: { inserted: 55, skipped: 2, batch: "31-12-2026" },
    });
  }

  return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Route mock tidak ditemukan." } });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`MOCK_API_READY http://127.0.0.1:${PORT}`);
});
EOF
```

- [ ] **Step 2: Jalankan mock API dan Vite dev server lokal**

Jalankan keduanya di background (atau 2 proses terpisah) lalu pastikan keduanya merespons:

```bash
node /tmp/mock-source-import-api.mjs > /tmp/mock-source-import-api.log 2>&1 &
MOCK_PID=$!
echo "$MOCK_PID" > /tmp/mock-source-import-api.pid

(cd frontend && VITE_API_BASE_URL=http://127.0.0.1:18999/api/v1 npm run dev -- --host 127.0.0.1 --port 5179) > /tmp/vite-source-import.log 2>&1 &
VITE_PID=$!
echo "$VITE_PID" > /tmp/vite-source-import.pid

for i in $(seq 1 20); do
  if curl -sf http://127.0.0.1:18999/__stats >/dev/null && curl -sf http://127.0.0.1:5179 >/dev/null; then
    echo "LOCAL_SERVERS_READY"
    break
  fi
  sleep 0.5
done
```

**Expected:** Output `LOCAL_SERVERS_READY`.

- [ ] **Step 3: Verifikasi layout & pagination di 4 viewport (Playwright MCP)**

Gunakan Playwright MCP:
1. `browser_navigate` ke `http://127.0.0.1:5179`.
2. Login dengan NIK `100001` dan password `mockpass`, klik tombol masuk.
3. Buka menu sidebar **Upload Data Sumber**.
4. Upload `/tmp/source-import-fixtures/valid55.csv` ke `#source-import-file` via `browser_file_upload`, lalu klik tombol **Lihat preview**.
5. Untuk setiap viewport berikut (`browser_resize`): `320×800`, `360×800`, `768×800`, `1280×800`, jalankan `browser_evaluate` persis ini:

```js
() => {
  const saveBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("Simpan 55 Data baru")
  );
  const region = document.querySelector('[role="region"][aria-label="Detail baris preview"]');
  if (!saveBtn || !region) return { ok: false, reason: "Elemen simpan atau region detail tidak ditemukan" };
  const saveRect = saveBtn.getBoundingClientRect();
  const regionRect = region.getBoundingClientRect();
  return {
    ok: true,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    noPageOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    saveBeforeDetail: saveRect.bottom <= regionRect.top + 1,
    detailScrollableY: region.scrollHeight > region.clientHeight,
    regionHeightPx: Math.round(regionRect.height),
    saveY: Math.round(saveRect.top),
    detailY: Math.round(regionRect.top),
    saveDisabled: saveBtn.disabled,
  };
}
```

**Expected di semua 4 viewport:** `ok: true`, `noPageOverflow: true`, `saveBeforeDetail: true`, `detailScrollableY: true`, `saveDisabled: false`. Catat angka aktual untuk `docs/memory.md`.
6. Klik tombol **Berikutnya** pada pagination detail -> pastikan teks halaman berubah ke halaman 2 (menampilkan sisa 7 baris dari 57). Klik **Sebelumnya** -> kembali ke halaman 1.

- [ ] **Step 4: Verifikasi akses keyboard**

Pada viewport `1280×800` (dengan preview `valid55.csv` terbuka):
1. Fokuskan ke `#source-import-file`, lalu tekan `Tab` berurutan (`browser_press_key` `"Tab"`) dan verifikasi fokus berpindah melewati tombol `Lihat preview`, tombol `Simpan 55 Data baru`, region `Detail baris preview`, hingga tombol pagination (`Berikutnya`).
2. Saat fokus berada di region `Detail baris preview`, tekan `ArrowDown` beberapa kali dan verifikasi via `browser_evaluate`:
   `() => document.querySelector('[role="region"][aria-label="Detail baris preview"]')?.scrollTop > 0`
   **Expected:** `true`.

- [ ] **Step 5: Verifikasi skenario error, konflik, `WRITE_UNCONFIRMED`, dan confirm sukses**

Uji berurutan dengan `browser_file_upload` + klik `Lihat preview`:
1. **`invalid.csv`:** Alert `2 baris perlu diperbaiki` muncul sebelum tombol simpan; tombol simpan `disabled === true`.
2. **`history.csv`:** Alert `Riwayat Key D bermasalah` muncul sebelum tombol simpan; tombol simpan `disabled === true`.
3. **`conflict.csv`:** Alert `Key D sama dengan isi berbeda` muncul sebelum tombol simpan; tombol simpan `disabled === false`.
4. **`unconfirmed.csv`:** Klik tombol `Simpan 2 Data baru`. Pastikan pesan status `Hasil belum pasti` (atau alert error unconfirmed) tampil dan progress <= 75%. Cek `curl -s http://127.0.0.1:18999/__stats` -> pastikan `confirmCalls["55555555-5555-4555-8555-555555555555"] === 1` (membuktikan tidak ada auto-retry confirm).
5. **`valid55.csv`:** Upload ulang `valid55.csv`, klik `Lihat preview`, klik `Simpan 55 Data baru`. Pastikan pesan sukses (`Upload berhasil. 55 data baru disimpan, 2 data sama dilewati.`) tampil dan status `Selesai`.

Jika ada skenario yang gagal karena bug di `frontend/src/source-import/source-import-panel.tsx`, perbaiki hanya file tersebut dan ulangi skenario yang gagal. Jika memerlukan perubahan kontrak/desain, **BERHENTI** dan minta persetujuan pengguna.

- [ ] **Step 6: Hentikan server lokal & bersihkan `/tmp`**

```bash
kill "$(cat /tmp/mock-source-import-api.pid)" "$(cat /tmp/vite-source-import.pid)" 2>/dev/null || true
rm -rf /tmp/mock-source-import-api.mjs /tmp/mock-source-import-api.pid /tmp/mock-source-import-api.log /tmp/vite-source-import.pid /tmp/vite-source-import.log /tmp/source-import-fixtures
```

- [ ] **Step 7: Jalankan seluruh validasi CLI frontend & `git diff --check`**

```bash
cd frontend && \
  npm run typecheck && \
  npm run lint && \
  npm run test:auth && \
  npm run test:articles && \
  npm run test:feedback && \
  npm run test:feedback-import && \
  npm run test:monitoring && \
  npm run test:source-import && \
  npm run build
```

Lalu dari root repo:
```bash
git diff --check
```

**Expected:** Semua 9 perintah frontend exit 0 (total 81/81 tes PASS; warning ukuran chunk >500 kB pada Vite build adalah kondisi baseline yang diketahui — catat apa adanya), `git diff --check` exit 0 tanpa output.

- [ ] **Step 8: Perbarui `docs/memory.md` (hunk 1 saja) dengan bukti nyata**

Perbarui blok `## Ringkas upload data sumber (2026-12-31)` di `docs/memory.md`:
- Ubah status menjadi `completed` (jika semua tes CLI + browser E2E lulus) atau `blocked`/`partial` (jika Playwright MCP tidak tersedia atau ada skenario gagal, tulis alasannya).
- Catat angka nyata hasil 4 viewport (`320/360/768/1280`), keyboard, 5 skenario mock (`valid55`, `invalid`, `history`, `conflict`, `unconfirmed` + `confirmCalls === 1`), serta hasil 9 perintah CLI frontend (jumlah tes dan peringatan build >500 kB).

- [ ] **Step 9: Stage aman dan commit Task 4**

Jalankan **Prosedur Wajib: Staging Hunk `docs/memory.md` Secara Aman** (`MEMORY_HUNK_SAFE_OK`).
Jika Step 5 mengubah `frontend/src/source-import/source-import-panel.tsx`, jalankan juga `git add frontend/src/source-import/source-import-panel.tsx`.

```bash
git diff --cached --name-only
git diff --cached --check
git commit -m "test: verify compact source import"
git status --short --branch
git log -4 --oneline
```

**Expected:**
- 4 commit terpisah pada branch `fix/compact-source-import` (Task 1–4).
- `git status --short` hanya menyisakan ` M docs/memory.md` (hunk `Review UI shadcn dan Impeccable` milik pengguna).
- Tidak ada bump versi, tag, push, atau deploy. Laporkan ringkasan commit, hasil validasi, dan langkah berikutnya ke pengguna.
