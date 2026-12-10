# Shadcn Data Table Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** — Migrasikan semua lima tabel frontend Bucket List ke pola Data Table shadcn/ui dengan TanStack Table v9 dan pertahankan perilaku tiap layar.

**Architecture** — Satu `DataTable` generic merender kolom ber-tipe melalui primitives `Table` shadcn yang sudah terpasang. Setiap fitur menentukan kolom, aksi baris, dan kondisi tampilnya sendiri. Daftar Store dan Monitoring mengambil satu halaman dari server per permintaan, sedangkan ringkasan toko, detail kejadian, dan preview Excel menampilkan seluruh baris yang diterima.

**Tech Stack** — React 19, TypeScript 6, Vite 8, Tailwind CSS 4, shadcn/ui Base UI `base-luma`, npm, dan `@tanstack/react-table` 9.3.1.

**Spec** — Permintaan refactor dan panduan Data Table yang diberikan pemilik pada 2026-12-09. Referensi lintas sesi ada di [indeks dokumentasi frontend](../../llms.txt), [panduan Data Table Base UI](https://ui.shadcn.com/docs/components/base/data-table), dan [TanStack Quick Start](https://tanstack.com/table/latest/docs/framework/react/quick-start).

## Global Constraints

- `don't use git worktree`. Kerjakan langsung di checkout aktif. Commit per checkpoint hanya bila diizinkan pemilik.
- Gunakan skill `shadcn`, MCP shadcn, komponen lokal shadcn/ui Base UI, dan `Button` dengan `rounded-full` untuk kontrol tabel.
- `Table` sudah terpasang di `frontend/src/components/ui/table.tsx`. Gunakan primitive tersebut dan pertahankan preset, styling global, serta alias `@`. MCP menemukan `table` dan `data-table-demo`. Demo adalah contoh komposisi, jadi tambahkan `DataTable` lokal.
- Pin `@tanstack/react-table` ke `9.3.1`. Versi yang terpasang saat menyusun rencana adalah `8.21.3`. npm registry mengembalikan `9.3.1` sebagai `latest`. Upayakan satu perubahan dependency langsung beserta transitifnya.
- Pertahankan urutan data server, filter, batas halaman, tampilan angka/tanggal dan nol di depan, aksi, copy yang sudah tampil, fokus, serta perilaku loading, error, dan empty state. Sorting, visibility toggle, dan row selection berada di luar cakupan refactor ini.
- Pertahankan endpoint, payload, role, aturan Store vs Monitoring, dan konfirmasi Excel. Gunakan data fixture lokal untuk UAT, termasuk simulasi penyimpanan feedback.

## Inventaris dan peta file

| Task | Lokasi | Data dan perilaku |
| --- | --- | --- |
| 1 | `frontend/src/components/ui/data-table.tsx` (baru), `frontend/package.json`, `frontend/package-lock.json`, `frontend/src/articles/article-list.tsx` | Daftar Artikel Toko. Enam kolom, identitas `id`, filter dan pagination server, tombol Lihat Detail dengan pemulihan fokus. Ini satu-satunya pemakai TanStack v8. |
| 2 | `frontend/src/articles/article-detail.tsx` | Enam kolom kejadian. Semua `ArticleLine` berurutan, memakai `id` baris. Satu komponen dipakai Store dan Monitoring. |
| 3 | `frontend/src/monitoring/monitoring-panel.tsx` | Dua tabel. Ringkasan semua toko dengan `storeCode` sebagai identitas. Daftar artikel per toko beridentitas `id`, memakai pagination/filter server dan navigasi SKU. |
| 4 | `frontend/src/feedback/feedback-import-dialog.tsx` | Tiga kolom preview. Semua artikel beridentitas `id`, dengan tinggi scroll yang dibatasi dan tombol Simpan Semua Feedback. |
| 5 | `docs/MEMORY.md` | Catat hasil verifikasi dan sisa UAT. `docs/MEMORY.md` adalah file memori yang dilacak di checkout. |

## Task 1 — Buat DataTable v9 dan migrasikan Daftar Artikel Toko

**Interfaces** — `DataTable<TData extends RowData>({ data, columns, getRowId, caption })` menerima `TData[]`, `DataTableColumn<TData>[]`, callback `(row: TData) => string`, dan caption `ReactNode` opsional. `DataTableColumn<TData>` adalah `ColumnDef<typeof features, TData>`. Props `ArticleList` tetap sama.

- [ ] Catat baseline Daftar Artikel Toko dengan fixture 21 artikel satu batch. Pada halaman 1 tampil 20 baris, Sebelumnya nonaktif, dan klik Berikutnya mengirim satu GET dengan `page=2&pageSize=20` dan filter aktif. Pada halaman 2 tampil satu baris dan Berikutnya nonaktif. Dari detail baris itu, kembali dengan keyboard dan pastikan fokus kembali ke tombol detail. Ulangi dengan baris hilang setelah refresh dan pastikan fokus menuju heading. Gunakan fixture Task 5 untuk browser.
- [x] Pin library sekaligus terapkan komponen dan migrasi pertama dalam checkpoint yang sama. Jalankan dari root repo. Verifikasi core dan adapter sama-sama 9.3.1.

```bash
npm --prefix frontend install --save-exact @tanstack/react-table@9.3.1
npm --prefix frontend ls @tanstack/react-table @tanstack/table-core
```

- [x] Buat `frontend/src/components/ui/data-table.tsx` dengan implementasi berikut. Komponen memakai core row model, sehingga setiap baris input dirender sesuai urutan tanpa pemotongan halaman tambahan. Caption ada di tabel native. Empty state dengan keterangan, tombol, atau retry tetap dirender oleh pemilik layar.

```tsx
import {
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
} from "@tanstack/react-table"
import type { ReactNode } from "react"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const features = tableFeatures({})

export type DataTableColumn<TData extends RowData> = ColumnDef<
  typeof features,
  TData
>

type DataTableProps<TData extends RowData> = {
  data: TData[]
  columns: DataTableColumn<TData>[]
  getRowId: (row: TData) => string
  caption?: ReactNode
}

export function DataTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  caption,
}: DataTableProps<TData>) {
  const table = useTable({ features, data, columns, getRowId })

  return (
    <Table>
      {caption != null ? <TableCaption className="sr-only">{caption}</TableCaption> : null}
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => (
              <TableHead key={header.id} colSpan={header.colSpan}>
                {header.isPlaceholder ? null : <table.FlexRender header={header} />}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow key={row.id}>
            {row.getAllCells().map((cell) => (
              <TableCell key={cell.id}>
                <table.FlexRender cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
```

- [x] Di `frontend/src/articles/article-list.tsx`, ganti import TanStack v8 dan primitives tabel dengan `import { DataTable, type DataTableColumn } from "@/components/ui/data-table"`. Ganti deklarasi jadi `const columns: DataTableColumn<ArticleSummary>[] = [` dengan isi enam kolom existing, termasuk `id: "actions"`, ref callback, dan `onSelect(row.original.id)`. Hapus blok `useReactTable` beserta komentar suppress lint. Ganti JSX `<Table>` sampai `</Table>` pada cabang berisi data.

```tsx
<DataTable
  data={data.items}
  columns={columns}
  getRowId={(article) => article.id}
  caption={`Daftar kelompok artikel incomplete toko pada halaman ${data.page} dari ${totalPages}.`}
/>
```

- [ ] Di `ArticleList`, letakkan fungsi ini setelah deklarasi `totalPages`. Pakai nilai response `data.page` dan `data.pageSize`, dengan query lama melalui `onFilters`.

```tsx
function changePage(page: number) {
  onFilters({ ...filters, page, pageSize: data.pageSize })
}
```

- [ ] Ganti dua tombol di footer existing. Salin struktur dan ikon tombol berikut.

```tsx
<div className="flex items-center gap-2">
  <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={data.page <= 1} onClick={() => changePage(data.page - 1)}>
    <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
    Sebelumnya
  </Button>
  <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={data.page >= totalPages} onClick={() => changePage(data.page + 1)}>
    Berikutnya
    <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
  </Button>
</div>
```

- [x] Jalankan `npm --prefix frontend run test:articles`, `npm --prefix frontend run lint`, dan `npm --prefix frontend run build`. Tes otomatis lulus; pagination 20→1 dan fokus tombol detail terverifikasi setelah perubahan. Browser query nol hasil dan Reset Filter belum diuji. Checkpoint `git diff --check`. Tidak commit.

## Task 2 — Migrasikan detail kejadian incomplete

**Interfaces** — Gunakan `DataTable<ArticleLine>` dan `DataTableColumn<ArticleLine>` dari Task 1. `ArticleDetailProps` dan kedua pemanggilnya memakai kontrak existing.

- [ ] Siapkan detail fixture dengan 12 kejadian, nomor invoice `00001`, angka desimal string `"1.25"`, field `channel` kosong, serta satu alasan panjang. Catat jumlah baris, urutan, format, dan fokus heading pada jalur Store dan Monitoring. **Pending:** browser fixture sebelumnya menampilkan satu kejadian saja.
- [x] Di `frontend/src/articles/article-detail.tsx`, tambahkan `type ArticleLine` pada import `@/articles/api` dan ganti import primitive tabel dengan `import { DataTable, type DataTableColumn } from "@/components/ui/data-table"`. Letakkan definisi kolom di scope modul sebelum `ArticleDetail`.

```tsx
const occurrenceColumns: DataTableColumn<ArticleLine>[] = [
  { accessorKey: "invoiceNo", header: "No. Invoice", cell: ({ row }) => <span className="font-mono font-medium">{row.original.invoiceNo}</span> },
  { accessorKey: "invoiceDate", header: "Tanggal Invoice", cell: ({ row }) => <span className="font-mono">{row.original.invoiceDate}</span> },
  { accessorKey: "incompleteDate", header: "Tanggal Incomplete", cell: ({ row }) => <span className="font-mono">{row.original.incompleteDate}</span> },
  { accessorKey: "channel", header: "Channel", cell: ({ row }) => row.original.channel.trim() || "-" },
  { accessorKey: "reason", header: "Alasan", cell: ({ row }) => <span className="block min-w-44 whitespace-normal">{row.original.reason.trim() || "-"}</span> },
  {
    accessorKey: "qtyIncomplete",
    header: () => <span className="block text-right">Qty Incomplete</span>,
    cell: ({ row }) => <span className="block text-right font-mono tabular-nums">{row.original.qtyIncomplete}</span>,
  },
]
```

- [x] Ganti hanya blok tabel di `CardContent` Daftar Kejadian Incomplete.

```tsx
<DataTable
  data={lines}
  columns={occurrenceColumns}
  getRowId={(line) => line.id}
  caption={`Daftar ${lines.length} kejadian incomplete untuk SKU ${article.sku} pada ${article.batch}.`}
/>
```

- [x] Jalankan `npm --prefix frontend run test:articles`, `npm --prefix frontend run test:monitoring`, dan `npm --prefix frontend run build`. Otomatis lulus; tampilan 12 baris dan Monitoring REVIEW belum diuji browser. Checkpoint `git diff --check`. Tidak commit.

## Task 3 — Migrasikan tabel ringkasan dan daftar Monitoring Batch

**Interfaces** — Ringkasan memakai `StoreProgress` dari `./api`. Daftar memakai `ArticleSummary` dari `@/articles/api`. Kedua tabel memakai kontrak `DataTable` Task 1 dan callback `navigate(next: Selection)` yang sudah ada.

- [ ] Catat perilaku role 1 dan 2 pada ringkasan → toko → detail → daftar → ringkasan. Pastikan toko tanpa nama tampil sebagai kode, status REVIEW ikut total Belum Feedback, dan memilih filter status membuat GET halaman 1. Siapkan fixture dengan 21 artikel pada toko yang sama untuk menguji perpindahan 20 → 1 baris. **Pending:** UAT Monitoring belum dijalankan.
- [x] Di `frontend/src/monitoring/monitoring-panel.tsx`, impor `type ArticleSummary` bersama `ARTICLE_STATUS_LABELS`, `type StoreProgress` dari `./api`, dan `DataTable` beserta `DataTableColumn` dari `@/components/ui/data-table`. Hapus import primitive tabel. Tambahkan definisi kolom berikut sebelum `return` utama, setelah deklarasi `payload`.

```tsx
const activeBatch = payload?.kind === "summary" ? payload.data.activeBatch : null

const summaryColumns: DataTableColumn<StoreProgress>[] = [
  {
    accessorKey: "storeCode",
    header: "Toko",
    cell: ({ row }) => {
      const store = row.original
      return (
        <Button type="button" variant="link" className="h-auto rounded-full p-0" onClick={() => navigate({ batch: activeBatch ?? undefined, storeCode: store.storeCode, page: 1, status: "ALL", articleId: null })}>
          {store.storeName.trim() ? `${store.storeName} (${store.storeCode})` : store.storeCode}
        </Button>
      )
    },
  },
  { accessorKey: "total", header: () => <span className="block text-right">Total Artikel</span>, cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.total}</span> },
  { accessorKey: "done", header: () => <span className="block text-right">Selesai</span>, cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.done}</span> },
  { id: "notDone", header: () => <span className="block text-right">Belum Feedback</span>, cell: ({ row }) => <span className="block text-right tabular-nums">{row.original.pending + row.original.review}</span> },
  { id: "progress", header: () => <span className="block text-right">Progres</span>, cell: ({ row }) => <span className="block text-right tabular-nums">{formatProgress(row.original.done, row.original.total)}</span> },
]

const monitoringArticleColumns: DataTableColumn<ArticleSummary>[] = [
  {
    accessorKey: "sku",
    header: "SKU",
    cell: ({ row }) => (
      <Button type="button" variant="link" className="h-auto rounded-full p-0 font-mono" onClick={() => navigate({ ...selection, batch: batch ?? undefined, articleId: row.original.id })}>
        {row.original.sku}
      </Button>
    ),
  },
  { accessorKey: "skuName", header: "Nama Artikel", cell: ({ row }) => <span className="block min-w-44 whitespace-normal">{row.original.skuName.trim() || "-"}</span> },
  { accessorKey: "status", header: "Status", cell: ({ row }) => ARTICLE_STATUS_LABELS[row.original.status === "REVIEW" ? "PENDING" : row.original.status] },
]
```

- [x] Ganti wrapper `overflow-x-auto` dan tabel manual pada dua cabang berisi data dengan pemanggilan berikut, masing-masing di cabang `summary` dan `list`. Primitive `Table` menyertakan scroll horizontal. Pertahankan `Empty` pada cabang lain dan semua kontrol yang sekarang berada di luar tabel, termasuk batas halaman 100000 dan footer daftar Monitoring saat kosong.

```tsx
<DataTable
  data={payload.data.stores}
  columns={summaryColumns}
  getRowId={(store) => store.storeCode}
  caption="Ringkasan progres per toko"
/>
```

```tsx
<DataTable
  data={payload.data.items}
  columns={monitoringArticleColumns}
  getRowId={(item) => item.id}
  caption="Daftar artikel toko untuk Monitoring Batch"
/>
```

- [x] Jalankan `npm --prefix frontend run test:monitoring`, `npm --prefix frontend run lint`, dan `npm --prefix frontend run build`. Otomatis lulus; alur role, loading, 503, filter, stale response masih pending UAT browser. Checkpoint `git diff --check`. Tidak commit.

## Task 4 — Migrasikan preview Import Feedback Excel

**Interfaces** — Gunakan `DataTableColumn<ImportPreviewArticle>` dan `DataTable<ImportPreviewArticle>`. `preview.articles`, `preview.articleCount`, dan callback `confirm()` tetap berasal dari dialog.

- [ ] Siapkan hasil validasi fixture berisi 25 artikel, termasuk SKU `00001`. Catat jumlah baris, urutan preview, scroll dialog, fokus ke heading setelah validasi, dan jumlah request saat menekan Simpan Semua Feedback sekali. **Pending:** fixture import dan konfirmasi belum tersedia di browser.
- [x] Di `frontend/src/feedback/feedback-import-dialog.tsx`, tambahkan `type ImportPreviewArticle` pada import `./import-api` dan ganti import primitive tabel dengan `import { DataTable, type DataTableColumn } from "@/components/ui/data-table"`. Tempatkan kolom di scope modul setelah konstanta.

```tsx
const previewColumns: DataTableColumn<ImportPreviewArticle>[] = [
  { accessorKey: "id", header: "ID Artikel", cell: ({ row }) => <span className="font-mono">{row.original.id}</span> },
  { accessorKey: "sku", header: "SKU" },
  { accessorKey: "batch", header: "Batch" },
]
```

- [x] Pertahankan `previewHeadingRef` dan tombol konfirmasi di luar tabel. Ganti wrapper tabel preview dengan blok berikut. Batas tinggi dan scroll berlaku pada wrapper bawaan primitive `Table`, sehingga satu area menampung scroll vertikal dan horizontal tabel.

```tsx
<div className="min-w-0 rounded-md border [&>[data-slot=table-container]]:max-h-64 [&>[data-slot=table-container]]:overflow-auto">
  <DataTable
    data={preview.articles}
    columns={previewColumns}
    getRowId={(article) => article.id}
    caption={`Preview ${preview.articleCount} artikel`}
  />
</div>
```

- [x] Jalankan `npm --prefix frontend run test:feedback-import`, `npm --prefix frontend run lint`, dan `npm --prefix frontend run build`. Otomatis lulus; preview 25 artikel, satu request confirm, file koreksi, dan status belum pasti tetap perlu browser fixture. Checkpoint `git diff --check`. Tidak commit.

## Task 5 — Verifikasi lintas layar dan catat hasil

**Interfaces** — Pakai script npm existing, audit MCP shadcn, dan fixture lokal. Hasil akhir mencakup jumlah migrasi, hasil tiap check, serta status UAT per layar.

- [ ] Siapkan fixture browser menggunakan petunjuk Task 5 di [plan Monitoring Batch](2026-12-08-monitoring-batch.md), `backend/test/monitoring-fixture.js`, dan payload fake service di `backend/test/feedback-import-http.test.js`. Untuk dua daftar, buat respons dengan `total: 21`, `pageSize: 20`, 20 ID unik pada halaman 1 dan satu ID unik pada halaman 2. Untuk detail, buat `occurrenceCount: 12` dan 12 `lines` dengan ID unik. Untuk Excel, buat respons validasi dengan `articleCount: 25` dan 25 ID unik, UUID v4, serta expiry di masa depan. Jalankan app Vite menggunakan `VITE_API_BASE_URL` yang menunjuk ke API fixture loopback. Arahkan stub konfirmasi Excel ke respons JSON fixture dan catat panggilan di fixture. **Belum lengkap:** fixture lokal hanya memberi satu occurrence dan endpoint feedback 503; preview import tidak disimulasikan.
- [x] Jalankan verifikasi otomatis dari root. Semua script test frontend (auth 22, articles 4, feedback 15, feedback-import 21, monitoring 1), backend 254, lint, `tsc -p tsconfig.app.json --noEmit`, build, `git diff --check`, dan versi dependency lulus. Build memberi warning bundle 606.47 kB (>500 kB). Npm install melaporkan 1 low + 1 critical vulnerability; belum ditriase.

```bash
set -e
npm --prefix frontend run test:auth
npm --prefix frontend run test:articles
npm --prefix frontend run test:feedback
npm --prefix frontend run test:feedback-import
npm --prefix frontend run test:monitoring
npm --prefix frontend run lint
(cd frontend && npm exec -- tsc -p tsconfig.app.json --noEmit)
npm --prefix frontend run build
npm --prefix backend test
git diff --check
```

- [x] Jalankan `rg -n '<DataTable\b' frontend/src/{articles,feedback,monitoring}`. Lima call site ditemukan. `rg -n '<table\b|<Table\b|useReactTable|getCoreRowModel' frontend/src`: `<table>` hanya di primitive lokal, `<Table>` hanya di `data-table.tsx`, sisa `table.FlexRender` pada wrapper TanStack. Diff dependency hanya TanStack dan transitifnya. MCP shadcn `get_audit_checklist` dijalankan.
- [ ] Jalankan UAT dari Task 1–4 pada lebar 360, 768, dan 1280 px. Dengan keyboard, buka detail Store, kembali ke row action atau heading fallback, buka Ringkasan Monitoring lalu masuk lewat tombol toko/SKU, dan gunakan Escape pada dialog Excel sesuai aturan existing. Cek caption di accessibility tree, urutan Tab, tampilan focus ring, label status, dan scroll dalam area tabel tanpa page overflow. Bandingkan path/query HTTP dan jumlah request dengan baseline di setiap langkah filter, pagination, dan aksi.
- [x] Catat lima call site, hasil pemeriksaan, dan status UAT di `docs/MEMORY.md`. UAT tertunda: fixture valid feedback 12 occurrence, Monitoring role 1/2/3, import preview 25 artikel/confirm, lebar 360/768/1280 dan scroll horizontal/vertikal. Refactor **belum selesai penuh** sampai UAT tersebut lulus.

## Pemeriksaan cakupan plan

- Task 1–4 mencakup lima call site. Detail yang dibuka dari Store maupun Monitoring memakai perubahan Task 2 yang sama.
- `DataTableColumn<TData>` dan `DataTable` memakai satu deklarasi `features` v9. Callback dan types dari masing-masing fitur tetap lokal.
- Pagination Store dan Monitoring masing-masing mempertahankan sumber state dan posisi footer existing. Daftar lokal merender semua baris. Tidak ada perubahan kontrak API yang diperlukan.
