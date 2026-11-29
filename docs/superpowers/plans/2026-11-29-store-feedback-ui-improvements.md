# Store Feedback UI Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rapikan daftar/detail artikel dan input feedback sesuai sembilan improvement yang disetujui pemilik.

**Architecture:** Pertahankan API, parser, otorisasi, pagination server, dan lifecycle submit existing. Ubah presentasi dengan shadcn Base UI Select/Dialog, Sonner, serta pola Data Table TanStack; FeedbackPanel tetap pemilik request dan guard submit, bukan Dialog atau tabel.

**Tech Stack:** Vite ^8, React ^19.3.1, TypeScript ~6.0.2, Tailwind CSS ^4, shadcn ^4.23.1 (base-luma), @base-ui/react ^1.9.0, npm; dependency baru hanya Sonner dan @tanstack/react-table versi stabil kompatibel API v8.

**Spec:** Bagian `Approved Specification` di dokumen ini merekam rancangan percakapan yang disetujui pemilik melalui `setuju` pada 2026-11-29. Baca juga `docs/MEMORY.md`, `docs/flow.md`, dan `docs/prd.md` untuk kontrak existing yang tidak berubah.

## Global Constraints

- "don't use git worktree"
- "gunakan komponen shadcn/ui dan tombol rounded"
- "setiap pengerjaan frontend wajib gunakan mcp shadcn, dan gunakan skill shadcn"
- "sumber dokumentation frontend `docs/llms.txt for dcumentation"
- "jangan pakai karakter — pakai -" berlaku copy/fallback UI terkait; jangan mengganti isi sumber atau riwayat dokumentasi secara massal.
- Tidak mengubah backend, skema Sheets, payload, sourceVersion, status sumber, auth, atau keamanan submit.
- Tidak membaca `.env`/credential atau menjalankan write Sheets nyata untuk pengujian.
- Pertahankan pekerjaan existing yang belum di-commit. Jangan staging/commit otomatis; langkah commit di bawah hanya setelah izin pemilik dan review hunk.
- Tidak memakai subagent sebelum pemilik memilih metode eksekusi.

---

## Approved Specification

1. Badge `Belum Feedback` (`PENDING`) merah di daftar, detail, dan hasil; `DONE`/`REVIEW` mempertahankan label/status existing.
2. Detail tidak menampilkan label zona waktu, termasuk header tabel dan caption screen reader. Hapus deskripsi `Data feedback bersifat read-only. Waktu simpan ditampilkan sesuai data sumber (Asia/Jakarta).` Timestamp tetap raw, tidak memakai `Date` atau konversi zona waktu. Kontrak `businessTimezone` API tetap ada.
3. Hasil feedback tidak menampilkan field `Status Pengerjaan`, termasuk nilai `Not Done`. Hanya field dengan string nonblank yang tampil. Jangan bergantung master saat read hasil atau menyembunyikan nilai legacy nonblank. Metadata ID/PIC/waktu tampil jika terisi. Badge status artikel tetap ada.
4. Pemisah nama SKU dan fallback kosong menggunakan `-`. Teks sumber tidak dimodifikasi.
5. Hapus card `Jumlah Kejadian` pada ringkasan detail, bukan properti API atau kolom daftar existing.
6. Tombol `Input Feedback Store` di bagian atas detail, sebelum card kejadian, membuka Dialog. Tidak ada form inline di bawah card kejadian. Hasil tersimpan tetap read-only. Dialog punya judul, deskripsi, scroll mobile, close button rounded, dan fokus keyboard benar.
7. Semua pilihan pada filter artikel dan form feedback memakai Select shadcn Base UI; validasi/percabangan/konfirmasi penghapusan field tetap berlaku.
8. Gunakan Sonner standar yang telah disetujui karena contoh paste tidak tersedia. Sukses hanya setelah respons terverifikasi. Error/warning/info sesuai hasil, tanpa toast sukses palsu pada conflict. Alert blocking dan pemeriksaan hasil ambiguous tetap ada.
9. Daftar Artikel Toko menjadi satu card berisi toolbar pencarian/filter, Data Table, empty state, dan pagination. Server tetap melakukan pencarian/filter/pagination seluruh data. Tidak menambah sorting, row selection, export, atau column visibility.

## Discovery dan sumber dokumentasi

- Memory aktual `docs/MEMORY.md`; jangan membuat duplikat `docs/memory.md`.
- Worktree sudah berisi perubahan backend/frontend FR-07 sampai FR-11; bukan milik task ini untuk dihapus atau di-commit massal.
- `frontend/src/articles/article-list.tsx`: filter card terpisah, NativeSelect, Table biasa; props sudah mendukung pagination server dan pengembalian fokus.
- `frontend/src/articles/article-detail.tsx`: badge PENDING secondary, tiga summary card, timezone dalam deskripsi/header/caption.
- `frontend/src/feedback/feedback-result.tsx`: 12 field termasuk workStatus, fallback panjang, timezone/deskripsi.
- `frontend/src/feedback/feedback-form.tsx`: draft lokal, NativeSelect refs HTMLSelectElement, validasi blur/submit, nested AlertDialog untuk pergantian cabang.
- `frontend/src/feedback/feedback-panel.tsx`: GET hasil sebelum options, guard ref sinkron, classified errors, ambiguous GET-only, hasil focus; jangan mengganti lifecycle ini.
- `frontend/src/articles/articles-page.tsx:430-450`: ArticleDetail lalu FeedbackPanel sibling, key `${detail.article.id}:${detail.sourceVersion}`; dirty/pending/ambiguous state di page.
- `frontend/src/main.tsx`: ThemeProvider existing membungkus App.
- Table dan AlertDialog sudah dipakai project. Verifikasi lanjutan: `frontend/src/components/ui/dialog.tsx` **belum ada**; Dialog harus ditambahkan, bukan diasumsikan sudah tersedia. Cek ulang file aktual sebelum add.
- MCP shadcn `search_items_in_registries` menemukan `@shadcn/data-table-demo`; `view_items_in_registries` memverifikasi item select/dialog/sonner. Metadata registry default menyebut Radix: **bukan** instruksi menambahkan Radix pada project Base UI.
- CLI `npx shadcn@latest docs table select dialog sonner` mengembalikan URL Base UI. `docs data-table` tidak tersedia sebagai item CLI; Data Table merupakan pola komposisi, bukan primitive yang perlu di-add.
- Dokumentasi: https://ui.shadcn.com/docs/components/base/data-table , https://ui.shadcn.com/docs/components/base/select , https://ui.shadcn.com/docs/components/base/dialog , https://ui.shadcn.com/docs/components/base/sonner .
- Context7 `/tanstack/table` mengonfirmasi manualFiltering/manualPagination dan rowCount server. Respons latest memuat API baru `useTable`; jangan mencampurnya dengan v8 `useReactTable`. Saat eksekusi pin v8, cek docs versi v8 serta types terpasang.

## File Map

| File | Tanggung jawab perubahan |
|---|---|
| `frontend/src/articles/article-detail.tsx` | badge merah, ringkasan dua card, copy detail tanpa timezone |
| `frontend/src/feedback/feedback-result.tsx` | field nonblank tanpa workStatus, raw createdAt, copy bersih |
| `frontend/src/feedback/presentation.ts` (baru) | proyeksi field hasil pure untuk regression test tanpa framework UI baru |
| `frontend/test/feedback.test.ts` | regression proyeksi hasil pada runner existing |
| `frontend/src/articles/article-list.tsx` | satu card, Select filter, TanStack column defs/render, pagination server |
| `frontend/src/feedback/feedback-form.tsx` | Select Base UI, ref button, opsi tampilan form tanpa card dalam Dialog |
| `frontend/src/feedback/feedback-panel.tsx` | wrapper detail, trigger/Dialog, close guard, toast pada event request |
| `frontend/src/articles/articles-page.tsx` | pindah ArticleDetail menjadi child FeedbackPanel, pertahankan key/callback |
| `frontend/src/components/ui/select.tsx` | generated Base UI Select jika belum tersedia |
| `frontend/src/components/ui/dialog.tsx` | reuse existing; rounded close button bila belum rounded |
| `frontend/src/components/ui/sonner.tsx` | generated Sonner, integrasi theme project tanpa next-themes |
| `frontend/src/main.tsx` | satu Toaster di dalam ThemeProvider |
| `frontend/package.json`, `frontend/package-lock.json` | hanya dependency yang diperlukan |
| `docs/MEMORY.md` | hasil validasi, batasan, checkpoint |

## Task 1: Presentasi detail dan hasil feedback

**Files:** Modify `frontend/src/articles/article-detail.tsx:39-200`, `frontend/src/feedback/feedback-result.tsx:19-129`, `frontend/src/articles/article-list.tsx:62-86`; create `frontend/src/feedback/presentation.ts`; test `frontend/test/feedback.test.ts`.

**Interfaces:** Consumes existing `FeedbackView` dari `frontend/src/feedback/api.ts` dan `ArticleStatus`. Produces `feedbackResultFields(feedback: FeedbackView): FeedbackResultField[]` dengan `FeedbackResultField = { label: string; value: string; mono?: boolean }`. Tidak mengubah API types atau labels status.

- [ ] **Step 1: Tambah failing test** ke suite feedback existing; import helper via relative `.ts` agar cocok Node TS stripping.

```ts
import { feedbackResultFields } from "../src/feedback/presentation.ts"

test("hasil hanya menampilkan nilai terisi dan menyimpan timestamp raw", () => {
  const fields = feedbackResultFields({
    id: "F01", workStatus: "Not Done", tpSloc: "Sudah TP Sloc",
    qtyTp: "0.5", articleDocument: "001", reasonNotTp: " ", receipt: "",
    previousDestination: "", previousDocument: "", detailReason: "",
    pic: "0001", createdAt: "11/29/2026 0:01:02",
  })
  assert.deepEqual(fields.map(({ label }) => label), [
    "ID Feedback", "TP Sloc", "Qty TP", "No. Article Document", "PIC", "Waktu Simpan",
  ])
  assert.equal(fields.at(-1)?.value, "11/29/2026 0:01:02")
  assert.equal(fields.find(({ label }) => label === "No. Article Document")?.value, "001")
})

test("hasil legacy mempertahankan setiap field nonblank tanpa master", () => {
  const fields = feedbackResultFields({
    id: "F02", workStatus: "Not Done", tpSloc: "Tidak di TP", qtyTp: "",
    articleDocument: "", reasonNotTp: "Alasan legacy", receipt: "0002",
    previousDestination: "Gudang", previousDocument: "0003",
    detailReason: "Catatan sumber", pic: "", createdAt: "",
  })
  assert.deepEqual(fields.map(({ label }) => label), [
    "ID Feedback", "TP Sloc", "Alasan Tidak di TP", "Nomor Receipt",
    "Tujuan TP Sebelumnya", "No. Article Document Sebelumnya", "Detail Alasan",
  ])
})
```

- [ ] **Step 2: Run** `npm --prefix frontend run test:feedback`. Expected FAIL module helper belum ada.
- [ ] **Step 3: Buat proyeksi minimal**, lalu ganti array inline FeedbackResult dengan `feedbackResultFields(feedback)`.

```ts
import type { FeedbackView } from "./api.ts"

export type FeedbackResultField = { label: string; value: string; mono?: boolean }

export function feedbackResultFields(feedback: FeedbackView): FeedbackResultField[] {
  const fields: FeedbackResultField[] = [
    { label: "ID Feedback", value: feedback.id, mono: true },
    { label: "TP Sloc", value: feedback.tpSloc },
    { label: "Qty TP", value: feedback.qtyTp, mono: true },
    { label: "No. Article Document", value: feedback.articleDocument, mono: true },
    { label: "Alasan Tidak di TP", value: feedback.reasonNotTp },
    { label: "Nomor Receipt", value: feedback.receipt, mono: true },
    { label: "Tujuan TP Sebelumnya", value: feedback.previousDestination },
    { label: "No. Article Document Sebelumnya", value: feedback.previousDocument, mono: true },
    { label: "Detail Alasan", value: feedback.detailReason },
    { label: "PIC", value: feedback.pic, mono: true },
    { label: "Waktu Simpan", value: feedback.createdAt, mono: true },
  ]
  return fields.filter(({ value }) => value.trim() !== "")
}
```

- [ ] **Step 4: Bersihkan UI detail/hasil.** Hapus FeedbackResult `displayText`, `createdAtDisplay`, CardDescription, prop `businessTimezone` dan caller prop di FeedbackPanel. Hapus destructuring timezone hanya pada ArticleDetail, teks timezone pada deskripsi/caption/header, summary Jumlah Kejadian; grid ringkasan `sm:grid-cols-2`. Gunakan copy berikut, pertahankan semua raw cells:

```tsx
// ArticleDetail heading, caption, description, table heads, fallbacks.
{article.skuName.trim() ? ` - ${article.skuName}` : ""}
<CardDescription>Seluruh baris kejadian sumber untuk kelompok ini.</CardDescription>
<TableCaption className="sr-only">
  Daftar {lines.length} kejadian incomplete untuk SKU {article.sku} pada {article.batch}.
</TableCaption>
<TableHead>Tanggal Invoice</TableHead>
<TableHead>Tanggal Incomplete</TableHead>
<TableCell>{line.channel.trim() || "-"}</TableCell>
```

Di ketiga fungsi badge PENDING gunakan `<Badge variant="destructive">`; pertahankan icon/label existing. Ganti fallback reason/nama kosong dan pemisah UI terkait dengan `-`, bukan operasi replace pada data.

- [ ] **Step 5: Run** `npm --prefix frontend run test:feedback`, `npm --prefix frontend run lint`, `npm --prefix frontend run build`. Expected PASS; uji manual hasil TP, tidak TP, legacy, dan timestamp tengah malam tanpa suffix timezone.
- [ ] **Step 6: Review diff task**, lalu checkpoint memory. Jika pemilik mengizinkan commit, stage hanya hunk task ini dan gunakan `git commit -m "fix: simplify article feedback presentation"`.

## Task 2: Select form dan Data Table satu card

**Files:** Modify `frontend/src/feedback/feedback-form.tsx`, `frontend/src/articles/article-list.tsx`, `frontend/package.json`, `frontend/package-lock.json`; create generated `frontend/src/components/ui/select.tsx` bila belum ada. Test existing `frontend/test/articles.test.ts`, `frontend/test/feedback.test.ts` dan browser.

**Interfaces:** ArticleListProps tetap exact existing (`data`, `filters`, `onFilters`, `onSelect`, focus callbacks). Consumes `ArticleSummary`, `Filters`, `ArticleListResponse`; `onFilters(next: Filters): void` tetap menjalankan request page. FeedbackForm tetap menghasilkan `SubmitFeedback`, bukan label teks untuk ID.

- [ ] **Step 1: Cek dependency/components dan docs versi aktual.** Jalankan dari `frontend/`:

```bash
npx shadcn@latest info --json
npx shadcn@latest docs table select
npx shadcn@latest add @shadcn/select --dry-run
npm view @tanstack/react-table@8 version
```

Gunakan skill/MCP shadcn; fetch URL docs Base UI. Pastikan Table existing tidak ditimpa. Install `npx shadcn@latest add @shadcn/select` hanya jika belum tersedia dan `npm install @tanstack/react-table@8`. V8 eksplisit mencegah docs/latest berpindah major tanpa disengaja. Jangan install demo beserta dependency/fitur contoh.

- [ ] **Step 2: Verifikasi baseline** `npm --prefix frontend run test:articles` dan `npm --prefix frontend run test:feedback`. Catat manual kondisi sebelum perubahan: filter dan tabel masih dua card, pilihan masih native. Existing tests harus PASS; perubahan visual tidak memerlukan test palsu berbasis pencarian source.
- [ ] **Step 3: Ganti Select form** mengikuti pola berikut untuk `tpSlocId`; terapkan pola lengkap yang sama pada `reasonId` dengan `options.reasons`, `reasonRef`, `handleFieldBlur("reasonId")`, dan patch `{ reasonId: value }`.

```tsx
// Import Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem.
// Ubah tpSlocRef dan reasonRef menjadi useRef<HTMLButtonElement>(null).
// Union fieldRefs pada focusFirstInvalidField menerima HTMLButtonElement.
const tpItems = options.tpSlocs.map(({ id, label }) => ({ value: id, label }))

<Select
  items={tpItems}
  value={currentDraft.tpSlocId || null}
  disabled={isDisabled}
  onValueChange={(value) => {
    if (value !== null) applyBranchChange({ tpSlocId: value })
  }}
>
  <SelectTrigger
    id="feedback-tp-sloc"
    ref={tpSlocRef}
    className="w-full"
    aria-invalid={Boolean(errors.tpSlocId)}
    onBlur={() => handleFieldBlur("tpSlocId")}
  >
    <SelectValue placeholder="Pilih TP Sloc" />
  </SelectTrigger>
  <SelectContent>
    <SelectGroup>
      {tpItems.map(({ value, label }) => (
        <SelectItem key={value} value={value}>{label}</SelectItem>
      ))}
    </SelectGroup>
  </SelectContent>
</Select>
```

Pertahankan ID/aria-describedby existing (sesuaikan snippet ID dengan FieldLabel aktual), Field data-invalid, FieldError, batas panjang dan fokus invalid. Opsi kosong memakai `null` placeholder, bukan ID baru. Tidak menghapus konfirmasi pergantian cabang; controlled value tetap draft lama sampai konfirmasi.

- [ ] **Step 4: Satukan ArticleList menjadi satu Card**; toolbar di CardContent yang sama dengan empty/table/pagination. Pertahankan search submit, reset page 1, batchOptions existing dan tombol detail ref map. Filter batch Select memakai item `{ value: "", label: "Semua Batch" }`; status items `ALL/PENDING/DONE/REVIEW`. Gunakan `items` labels, SelectGroup, trigger ID `article-batch`/`article-status`, dan `onValueChange` yang mengirim `onFilters({ ...filters, batch: value, page: 1 })` atau status dengan guard whitelist `ALL`, `PENDING`, `DONE`, `REVIEW`. Jangan memakai cast string bebas sebagai pengganti guard.
- [ ] **Step 5: Ubah tabel ke TanStack v8** dalam ArticleList, bukan generic engine baru. Pertahankan kolom SKU, Nama Artikel, Batch, Total Qty Incomplete, Jumlah Invoice, Jumlah Kejadian, Status, Aksi. ColumnDefs bertipe `ColumnDef<ArticleSummary>[]`; cell status tetap ArticleStatusBadge, cell Aksi mempertahankan tombol/ref map existing menggunakan `row.original.id`.

```tsx
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table"

// Definisikan columns sebelum hook menggunakan accessorKey untuk tujuh field
// sku, skuName, batch, totalQtyIncomplete, invoiceCount, occurrenceCount, status;
// kolom kedelapan id: "actions" menggunakan row.original.id.
const table = useReactTable({
  data: data.items,
  columns,
  getCoreRowModel: getCoreRowModel(),
  getRowId: (article) => article.id,
  manualFiltering: true,
  manualPagination: true,
  rowCount: data.total,
  autoResetPageIndex: false,
  state: { pagination: { pageIndex: data.page - 1, pageSize: data.pageSize } },
  onPaginationChange: (updater) => {
    const previous = { pageIndex: data.page - 1, pageSize: data.pageSize }
    const next = typeof updater === "function" ? updater(previous) : updater
    onFilters({ ...filters, page: next.pageIndex + 1, pageSize: next.pageSize })
  },
})
```

Hook selalu dipanggil sebelum conditional render. Cell render contoh accessor lengkap:

```tsx
const columns: ColumnDef<ArticleSummary>[] = [
  { accessorKey: "sku", header: "SKU", cell: ({ row }) => <span className="font-mono font-medium">{row.original.sku}</span> },
  { accessorKey: "skuName", header: "Nama Artikel", cell: ({ row }) => <span className="block min-w-44 whitespace-normal">{row.original.skuName.trim() || "-"}</span> },
  { accessorKey: "batch", header: "Batch" },
  { accessorKey: "totalQtyIncomplete", header: "Total Qty Incomplete", cell: ({ row }) => <span className="block text-right font-mono tabular-nums">{row.original.totalQtyIncomplete}</span> },
  { accessorKey: "invoiceCount", header: "Jumlah Invoice" },
  { accessorKey: "occurrenceCount", header: "Jumlah Kejadian" },
  { accessorKey: "status", header: "Status", cell: ({ row }) => <ArticleStatusBadge status={row.original.status} /> },
  { id: "actions", header: "Aksi", cell: ({ row }) => (
    <Button type="button" variant="outline" size="sm" className="rounded-full"
      ref={(node) => {
        if (node) detailButtonRefs.current.set(row.original.id, node)
        else detailButtonRefs.current.delete(row.original.id)
      }}
      onClick={() => onSelect(row.original.id)}>
      <EyeIcon data-icon="inline-start" aria-hidden="true" />Lihat Detail
    </Button>
  ) },
]
```

Render TableHeader lewat `table.getHeaderGroups()`; TableBody:

```tsx
{table.getRowModel().rows.map((row) => (
  <TableRow key={row.id}>
    {row.getVisibleCells().map((cell) => (
      <TableCell key={cell.id}>
        {flexRender(cell.column.columnDef.cell, cell.getContext())}
      </TableCell>
    ))}
  </TableRow>
))}
```

Header memakai `flexRender(header.column.columnDef.header, header.getContext())`, null untuk placeholder header. Gunakan `table.previousPage()`/`table.nextPage()` dan `!table.getCanPreviousPage()`/`!table.getCanNextPage()` pada tombol existing. Pertahankan caption, empty state, total hasil server dan fokus kembali. Jangan menambahkan getFilteredRowModel/getPaginationRowModel client.

- [ ] **Step 6: Run** test artikel/feedback, lint, build. Browser: Enter search satu request, filter/reset page 1, total lintas halaman benar, last page disabled, empty state tetap toolbar terlihat, klik detail/kembali fokus benar, Select keyboard dan konfirmasi cabang cancel/confirm benar.
- [ ] **Step 7: Review/checkpoint**; commit opsional setelah izin dan staging hunk terpilih: `git commit -m "feat: use selects and article data table"`.

## Task 3: Dialog feedback dan toast bertipe

**Files:** Modify `frontend/src/feedback/feedback-panel.tsx`, `frontend/src/feedback/feedback-form.tsx`, `frontend/src/articles/articles-page.tsx:430-450`, `frontend/src/main.tsx`, `frontend/src/components/ui/dialog.tsx`, manifests; create generated `frontend/src/components/ui/sonner.tsx` bila belum ada.

**Interfaces:** Tambah `children: ReactNode` pada FeedbackPanelProps dan bungkus ArticleDetail sebagai child; seluruh props lain dan key tetap. Tambah `embedded?: boolean` pada FeedbackFormProps (default false) untuk form tanpa wrapper Card saat di Dialog; draft masih dimiliki FeedbackForm. Tidak mengekspor API kontrol draft baru.

- [ ] **Step 1: Periksa komponen dan tema.** Baca `frontend/src/components/theme-provider.tsx` dan file Dialog aktual. Dari frontend jalankan `npx shadcn@latest docs dialog sonner` dan `npx shadcn@latest add @shadcn/sonner --dry-run`; cek MCP shadcn. Add Sonner tanpa overwrite file existing. Jangan menambah next-themes: gunakan hook/theme provider existing atau theme `system` bila provider memang tidak mengekspor resolved theme. Komponen Sonner wajib compile pada Vite tanpa import Next.js.
- [ ] **Step 2: Pasang satu Toaster** di ThemeProvider pada main.tsx:

```tsx
<ThemeProvider>
  <App />
  <Toaster richColors closeButton />
</ThemeProvider>
```

- [ ] **Step 3: Pindahkan komposisi detail ke FeedbackPanel.** Ubah page dari fragment dua sibling menjadi `<FeedbackPanel ...existingProps><ArticleDetail ...existingProps /></FeedbackPanel>`. Props yang dipertahankan: articleId/sourceVersion/articleStatus/onDirtyChange/onCommitted/onPendingChange/onRefreshArticle/initialAmbiguous/onAmbiguousChange/focusResultOnLoad/onResultFocusHandled dan key existing. Dalam panel semua jalur return (loading, load error, hasil, REVIEW, inconsistent, form) harus selalu merender `{children}`. Dengan demikian detail tetap terlihat saat feedback loading/gagal, sementara trigger dapat ditempatkan sebelum children tanpa portal DOM manual.

```tsx
// Tambahkan type ReactNode pada import React dan children pada destructuring.
// Setiap early return memakai fragment: <>{children}{existingFeedbackUI}</>.
const [dialogOpen, setDialogOpen] = useState(false)
const [dialogDirty, setDialogDirty] = useState(false)
const [discardDialogOpen, setDiscardDialogOpen] = useState(false)

const handleFormDirtyChange = useCallback((dirty: boolean) => {
  setDialogDirty(dirty)
  onDirtyChange?.(dirty)
}, [onDirtyChange])

function requestDialogOpen(open: boolean) {
  if (open) {
    setDialogOpen(true)
    return
  }
  if (inFlightRef.current || pending) return
  if (dialogDirty) {
    setDiscardDialogOpen(true)
    return
  }
  setDialogOpen(false)
}
```

Trigger hanya tersedia setelah GET hasil `null`, status PENDING, dan options berhasil. Letakkan wrapper trigger sebelum children. Isi Dialog tetap notice/pending/form existing, bukan salinan request lifecycle:

```tsx
<Dialog open={dialogOpen} onOpenChange={requestDialogOpen}>
  <div className="flex justify-end">
    <DialogTrigger render={<Button type="button" className="rounded-full" />}>
      Input Feedback Store
    </DialogTrigger>
  </div>
  {children}
  <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!pending}>
    <DialogHeader>
      <DialogTitle>Input Feedback Store</DialogTitle>
      <DialogDescription>Isi feedback untuk kelompok artikel ini.</DialogDescription>
    </DialogHeader>
    {/* Pindahkan pending Alert dan submitNotice Alert existing utuh ke sini. */}
    <FeedbackForm embedded sourceVersion={sourceVersion} options={options}
      pending={pending} disabled={formBlocked} onSubmit={handleSubmit}
      onDirtyChange={handleFormDirtyChange} />
  </DialogContent>
</Dialog>
```

Komentar pemindahan dalam snippet menjelaskan blok existing `feedback-panel.tsx:649-730`, bukan fitur baru yang boleh dibiarkan kosong. Form tidak boleh lagi muncul inline. Buat mode embedded dengan merender satu variabel konten form existing lalu return konten langsung saat embedded; mode default tetap wrapper Card. Tidak menambahkan Card di dalam Card/Dialog.

- [ ] **Step 4: Guard close Dialog.** AlertDialog terpisah di bawah Dialog dengan title `Buang perubahan feedback?`, description `Isian yang belum disimpan akan hilang jika dialog ditutup.`, Cancel `Lanjut mengisi`, Action `Buang perubahan`; semua tombol rounded. Cancel hanya `setDiscardDialogOpen(false)`. Confirm menjalankan:

```tsx
onClick={() => {
  if (inFlightRef.current) return
  setDiscardDialogOpen(false)
  setDialogDirty(false)
  onDirtyChange?.(false)
  setDialogOpen(false)
}}
```

DialogContent unmount saat close confirmed harus mereset draft pada pembukaan berikutnya; verifikasi perilaku Base UI terpasang dan gunakan form key counter bila library ternyata mempertahankan mount. Jangan reset saat cancel close. Escape/outside/close icon harus melewati requestDialogOpen. Saat pending seluruh jalur close ditolak, termasuk icon. Branch-change AlertDialog existing tetap berfungsi di atas Dialog. Pada unmount artikel, cleanup existing tetap menghapus dirty/pending. Beri close icon rounded di komponen Dialog jika belum ada.

- [ ] **Step 5: Tambahkan toast pada handler, bukan effect render.** Import `toast` dari `sonner`. Di handleSubmit setelah `parseSubmittedFeedbackResult(rawResponse)` sukses dan active-selection guard, sebelum onCommitted:

```ts
setDialogOpen(false)
setDialogDirty(false)
toast.success("Feedback berhasil disimpan.")
```

Di catch setelah `classifySubmitError(caught)` dan setelah auth early-return, kirim tepat sekali per attempt:

```ts
if (classified.kind === "feedback_exists") {
  toast.info("Feedback sudah tersimpan.")
} else if (classified.kind === "ambiguous") {
  toast.warning("Hasil simpan belum terkonfirmasi.", { description: classified.message })
} else {
  toast.error("Feedback gagal disimpan.", { description: classified.message })
}
```

Cek discriminated union aktual `classifySubmitError` sebelum menggunakan literal `ambiguous`; gunakan nama kind aktual dari api.ts, jangan longgarkan type. Jika confirmed existing ditemukan lewat GET di feedback_exists, tutup Dialog, clear dialogDirty, pertahankan existing focus/onCommitted behavior, tanpa toast success. Check ambiguous GET confirmed: `toast.success("Feedback tersimpan dan telah terkonfirmasi.")` hanya untuk feedback non-null berstatus DONE; status REVIEW memakai warning. GET masih null/PENDING tetap warning dan tidak membuka submit lagi. Jangan menambah toast initial GET/StrictMode yang menduplikasi notifikasi.

- [ ] **Step 6: Pertahankan hasil focus.** Setelah Dialog unmount/sukses, fokus heading hasil melalui pendingResultFocusRef dan page focusResultOnLoad existing; hindari restore trigger yang sudah hilang menimpa heading. Hasil, Alert blocking, dan tombol `Periksa Hasil` tetap dapat diakses setelah close/reopen. Ambiguous state tetap di page per artikel meskipun dialog ditutup/refresh; tidak ada retry POST otomatis.
- [ ] **Step 7: Run** seluruh test frontend, lint/build; browser manual: open/focus, invalid Select focus, branch confirm, dirty close cancel/discard, pending Escape/outside diblokir, success menutup modal dan satu toast, failed tetap form+Alert, 409 existing hanya info, 429 cooldown, network ambiguous tetap blok POST walau GET null, refresh dan navigasi dirty existing tidak rusak.
- [ ] **Step 8: Review/checkpoint**; commit opsional setelah izin dan staging terpilih: `git commit -m "feat: show feedback dialog and typed toasts"`.

## Task 4: Verifikasi terpadu dan handoff

**Files:** Review semua file map yang berubah; modify `docs/MEMORY.md` saja untuk hasil/handoff. Tidak menambah test framework, browser package, atau harness baru.

**Interfaces:** Seluruh contract API existing tetap; tidak ada hasil submit sukses sebelum validasi `parseSubmittedFeedbackResult`.

- [ ] **Step 1: Jalankan automated checks**, jangan menyatakan PASS sebelum melihat exit/output:

```bash
npm --prefix frontend run test:auth
npm --prefix frontend run test:articles
npm --prefix frontend run test:feedback
npm --prefix frontend run lint
npm --prefix frontend run build
git diff --check
```

Build mencakup `tsc -b`, sedangkan script typecheck existing `tsc --noEmit` tidak boleh menjadi satu-satunya bukti tipe aplikasi. Test baseline memory: auth 21, articles 4, feedback 11; dua tambahan helper menghasilkan feedback minimal 13 kecuali suite existing berubah sah. Jangan mengklaim browser test dari pure Node tests.

- [ ] **Step 2: Audit lingkup** melalui `git diff --stat`, `git diff -- frontend/src frontend/package.json frontend/package-lock.json`, `git status --short`. Pisahkan diff task dari perubahan existing. Cek import tidak memuat `next-themes`/Radix baru, parser API tidak diubah, `.env` tidak tersentuh, fallback UI bukan em dash, label timezone tidak tampil di detail/hasil. Panggil MCP shadcn audit checklist dan review generated source.
- [ ] **Step 3: Manual UAT pada width 360/768/1280**, dengan data lokal/fake yang disetujui atau pemilik, tidak menulis Sheets produksi:

| Skenario | Hasil wajib |
|---|---|
| Daftar PENDING/DONE/REVIEW | PENDING merah + label, bukan warna saja |
| Filter/cari/reset/page 2 | satu card, data/total server benar, page reset 1 saat filter berubah |
| Data kosong/filter nihil | toolbar tersedia, Empty dan reset tetap berfungsi |
| Detail | dua summary card; timestamp raw tanpa label zona; fallback `-` |
| Hasil TP | workStatus tidak ada; field alasan kosong hilang |
| Hasil tidak TP/legacy | semua nonblank terlihat, raw value/PIC/nol awal tetap |
| Dialog keyboard | title terbaca, Tab terkurung, Select pakai keyboard, close kembali fokus |
| Dialog mobile | tidak keluar viewport; form dan submit bisa discroll |
| Dirty close | Escape/outside/icon meminta konfirmasi; cancel mempertahankan draft |
| Pending/double click | satu POST; close diblokir; navigasi page memakai guard existing |
| Success | modal tutup, heading hasil fokus, satu success toast, refetch detail |
| 400/409/429/503 | toast bertipe + Alert, cooldown/state blocking tetap |
| Ambiguous | warning; Periksa Hasil GET-only; null/PENDING tidak membuka retry |
| Auth expiry/logout/refresh | sesi/guard existing tetap, data artikel lama tidak muncul |

- [ ] **Step 4: Update memory** dengan task completed hanya jika required checks lolos. Jika browser belum tersedia, status partial dan sebut skenario belum diverifikasi. Gate staging/operator lama R61/R65-R68 tetap terbuka; perubahan UI bukan bukti gate selesai.
- [ ] **Step 5: Handoff** berisi file berubah, automated output aktual, browser evidence/limit, dependency baru, dan next action. Tidak commit otomatis.

## Self-Review Plan

- Coverage poin 1-5: Task 1; poin 7/9: Task 2; poin 6/8: Task 3; regression/aksesibilitas: Task 4.
- Type antar-task: `FeedbackView` dan `SubmitFeedback` existing; `feedbackResultFields` hanya proyeksi view; FeedbackPanel children tidak mengganti callbacks/key; Select tetap mengirim ID master.
- Dependency dibatasi Sonner/TanStack v8 dan generated primitives; tidak ada table engine generik, global toast event bus, atau backend baru.
- Task 1-3 masing-masing menghasilkan perubahan teruji dan reviewable. Commit opsional, tidak mencampur user work.
- Status dokumen: detail eksekusi di bawah mengikat dan menggantikan contoh/pilihan kondisional Task 1-4 di atas. Belum ada source implementation atau validasi runtime improvement ini.

## Low-Level Execution Addendum (mengikat, 2026-11-29)

Pemilik meminta detail supaya executor tidak menebak. Jika contoh Task 1-4 bertentangan dengan bagian ini, ikuti bagian ini. Tidak ada perubahan requirement sembilan poin. Tidak menambah dependency test. Test pure mencakup keputusan close dan tipe toast; interaksi DOM/fokus tetap wajib UAT browser dan tidak boleh diklaim teruji otomatis.

### A. Keputusan final, bukan opsi executor

1. **Tidak memakai `embedded` prop.** FeedbackForm hanya punya satu caller, FeedbackPanel. Hapus wrapper Card sepenuhnya; return fragment berisi `<form>` existing dan AlertDialog percabangan existing. Semua input/validation dalam form tetap. Tidak perlu mempertahankan mode Card yang tidak dipakai.
2. **Panel tetap mounted.** FeedbackPanel menerima required `children: ReactNode`; seluruh early return merender children. PENDING menampilkan trigger di atas children. Form hanya mounted saat `dialogOpen === true`; close confirmed pasti membuang draft tanpa bergantung perilaku keepMounted Base UI. Cancel close tidak mengubah dialogOpen atau key form.
3. **Saat pending, close ditolak.** Handler membaca `inFlightRef.current` selain state pending, sehingga klik close pada frame sebelum render pending tidak lolos.
4. **Alert recovery di luar Dialog.** Blok existing `submitNotice` Alert pada panel baris 660-730 diekstrak menjadi variabel `submitNoticeContent`. Render di Dialog saat open dan di bawah detail saat closed. Tombol `Periksa Hasil`/`Muat Ulang Artikel` tidak boleh hilang setelah modal ditutup.
5. **Toast sukses hanya confirmed submit.** Tidak ada toast baru pada initial GET atau `handleCheckAmbiguousResult`; handler check existing mengubah hasil/fokus seperti semula. Conflict `feedback_exists` selalu info, tidak success. Ambiguous selalu warning; selain auth dan existing semuanya error. Toast tidak memiliki action retry.
6. **Tema Sonner** memakai exported `useTheme` dari `@/components/theme-provider`; `{ theme }` sudah mendukung `light | dark | system`. Tidak install next-themes, tidak mengubah ThemeProvider.
7. **Dependency commands**: Dialog/Select/Sonner ditambahkan via shadcn Base UI project; TanStack major 8. Jika registry dry-run mencoba menambah `next-themes`, jangan lanjut command itu. Install `sonner` langsung dan tulis wrapper pada bagian G, tetap memakai dokumentasi/MCP shadcn. Tidak install Radix.
8. **File baru final**: `frontend/src/feedback/presentation.ts`, `frontend/src/feedback/ui-policy.ts`, generated `frontend/src/components/ui/{select,dialog,sonner}.tsx` jika belum ada. Tests baru dimasukkan ke `frontend/test/feedback.test.ts`. Tidak membuat file spec/test framework terpisah.

### B. Pure close/notification policy beserta failing tests

Tambahkan imports berikut pada `frontend/test/feedback.test.ts` (reuse `test`/`assert` imports existing, jangan duplikat):

```ts
import { feedbackCloseDecision, submitErrorToast } from "../src/feedback/ui-policy.ts"
```

Tambahkan test utuh:

```ts
test("close dialog menolak pending dan meminta konfirmasi draft dirty", () => {
  assert.equal(feedbackCloseDecision(true, true), "block")
  assert.equal(feedbackCloseDecision(true, false), "block")
  assert.equal(feedbackCloseDecision(false, true), "confirm")
  assert.equal(feedbackCloseDecision(false, false), "close")
})

test("toast submit membedakan auth, konflik, hasil ambigu dan kegagalan", () => {
  assert.equal(submitErrorToast("auth"), null)
  assert.deepEqual(submitErrorToast("feedback_exists"), {
    type: "info", title: "Feedback sudah tersimpan.",
  })
  assert.deepEqual(submitErrorToast("ambiguous"), {
    type: "warning", title: "Hasil simpan belum terkonfirmasi.",
  })
  for (const kind of [
    "validation", "source_changed", "review_required", "write_busy",
    "rate_limited", "unavailable",
  ] as const) {
    assert.deepEqual(submitErrorToast(kind), {
      type: "error", title: "Feedback gagal disimpan.",
    })
  }
})
```

Run `npm --prefix frontend run test:feedback`; FAIL module belum ada. Buat **seluruh** `frontend/src/feedback/ui-policy.ts`:

```ts
import { classifySubmitError } from "./api.ts"

export function feedbackCloseDecision(
  pending: boolean,
  dirty: boolean,
): "block" | "confirm" | "close" {
  return pending ? "block" : dirty ? "confirm" : "close"
}

export function submitErrorToast(
  kind: ReturnType<typeof classifySubmitError>["kind"],
): { type: "info" | "warning" | "error"; title: string } | null {
  if (kind === "auth") return null
  if (kind === "feedback_exists") {
    return { type: "info", title: "Feedback sudah tersimpan." }
  }
  if (kind === "ambiguous") {
    return { type: "warning", title: "Hasil simpan belum terkonfirmasi." }
  }
  return { type: "error", title: "Feedback gagal disimpan." }
}
```

Run test lagi, expected PASS. Ini policy pure yang dipakai handler, bukan abstraction service/event bus. `classifySubmitError` benar-benar exported function existing; union `ambiguous` diverifikasi di api.ts baris 272-280. Tambahkan Task 1 dua test proyeksi hasil juga; baseline 11 menjadi minimal 15 test setelah kedua bagian selesai. Hitung dari output aktual, bukan asumsi total.

### C. Exact Select replacements pada FeedbackForm

Hapus import Card lengkap dan import NativeSelect. Tambah:

```tsx
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
```

Ubah `tpSlocRef`/`reasonRef` menjadi `useRef<HTMLButtonElement>(null)` dan union tipe fieldRefs menjadi `HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | null`. Setelah `clearedFieldNames`, sebelum return, tambah:

```ts
const tpItems = options.tpSlocs.map(({ id, label }) => ({ value: id, label }))
const reasonItems = options.reasons.map(({ id, label }) => ({ value: id, label }))
```

Ganti blok NativeSelect baris 267-288 **utuh**:

```tsx
<Select
  name="tpSlocId"
  items={tpItems}
  value={currentDraft.tpSlocId || null}
  disabled={isDisabled}
  onValueChange={(value) => {
    if (value !== null) applyBranchChange({ tpSlocId: value })
  }}
>
  <SelectTrigger ref={tpSlocRef} id="tp-sloc" className="w-full"
    aria-invalid={Boolean(errors.tpSlocId) || undefined}
    onBlur={() => handleFieldBlur("tpSlocId")}>
    <SelectValue placeholder="Pilih tujuan TP Sloc" />
  </SelectTrigger>
  <SelectContent>
    <SelectGroup>
      {tpItems.map(({ value, label }) => (
        <SelectItem key={value} value={value}>{label}</SelectItem>
      ))}
    </SelectGroup>
  </SelectContent>
</Select>
```

Ganti blok NativeSelect baris 357-378 **utuh**:

```tsx
<Select
  name="reasonId"
  items={reasonItems}
  value={currentDraft.reasonId || null}
  disabled={isDisabled}
  onValueChange={(value) => {
    if (value !== null) applyBranchChange({ reasonId: value })
  }}
>
  <SelectTrigger ref={reasonRef} id="reason-not-tp" className="w-full"
    aria-invalid={Boolean(errors.reasonId) || undefined}
    onBlur={() => handleFieldBlur("reasonId")}>
    <SelectValue placeholder="Pilih alasan Tidak di TP" />
  </SelectTrigger>
  <SelectContent>
    <SelectGroup>
      {reasonItems.map(({ value, label }) => (
        <SelectItem key={value} value={value}>{label}</SelectItem>
      ))}
    </SelectGroup>
  </SelectContent>
</Select>
```

Hapus hanya wrapper pembuka `<Card>...<CardContent>` baris 239-247 dan penutup `</CardContent></Card>` baris 518-519. `<form>` dan AlertDialog berikutnya tetap sibling fragment. Tidak menambah embedded prop. FieldLabel IDs tetap `tp-sloc` dan `reason-not-tp`, bukan ID contoh lama Task 2.

### D. Exact filter replacements dan single-card structure

Pada ArticleList ganti NativeSelect import dengan enam Select imports di bagian C. Sebelum return tambah:

```ts
const batchItems = [
  { value: "", label: "Semua Batch" },
  ...batchOptions.map((batch) => ({ value: batch, label: batch })),
]
const statusItems = [
  { value: "ALL", label: "Semua" },
  { value: "PENDING", label: ARTICLE_STATUS_LABELS.PENDING },
  { value: "DONE", label: ARTICLE_STATUS_LABELS.DONE },
  { value: "REVIEW", label: ARTICLE_STATUS_LABELS.REVIEW },
]
```

Pengganti batch NativeSelect:

```tsx
<Select items={batchItems} value={filters.batch}
  onValueChange={(value) => {
    if (value !== null) onFilters({ ...filters, batch: value, page: 1 })
  }}>
  <SelectTrigger id="article-batch" className="w-full"><SelectValue /></SelectTrigger>
  <SelectContent><SelectGroup>
    {batchItems.map(({ value, label }) => (
      <SelectItem key={value} value={value}>{label}</SelectItem>
    ))}
  </SelectGroup></SelectContent>
</Select>
```

Pengganti status NativeSelect:

```tsx
<Select items={statusItems} value={filters.status}
  onValueChange={(value) => {
    if (value === "ALL" || value === "PENDING" || value === "DONE" || value === "REVIEW") {
      onFilters({ ...filters, status: value, page: 1 })
    }
  }}>
  <SelectTrigger id="article-status" className="w-full"><SelectValue /></SelectTrigger>
  <SelectContent><SelectGroup>
    {statusItems.map(({ value, label }) => (
      <SelectItem key={value} value={value}>{label}</SelectItem>
    ))}
  </SelectGroup></SelectContent>
</Select>
```

Struktur final JSX di ArticleList: `section > Card > CardHeader + CardContent`. Di CardContent berurutan search form existing, filter FieldGroup existing (dengan Select di atas), conditional Empty **atau** Table, lalu pagination existing hanya jika items nonempty. Hapus penutup CardContent/Card lama di baris 250-251; hapus wrapper Card/CardContent empty baris 254-255/286-287 dan wrapper Card/CardContent table baris 289-290/401-402. Tutup satu CardContent/Card sebelum section akhir. Empty/Header/Content existing tetap utuh.

Gunakan column definitions dan useReactTable pada Task 2 Step 5. Tambah type `ArticleSummary` ke import api. Ganti TableHeader existing **utuh** dengan:

```tsx
<TableHeader>
  {table.getHeaderGroups().map((group) => (
    <TableRow key={group.id}>
      {group.headers.map((header) => (
        <TableHead key={header.id}>
          {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
        </TableHead>
      ))}
    </TableRow>
  ))}
</TableHeader>
```

TableBody gunakan snippet rows/cells Task 2 Step 5. Jangan gunakan columns pada dependency effect fokus; tombol row tetap ref map sehingga focus-return existing bekerja. `columns` boleh lokal per render; tidak perlu useMemo spekulatif. Jangan mengaktifkan sorting yang API tidak mendukung.

### E. Panel composition patch, close guard, dan reset draft

Tambahkan imports ReactNode, Dialog primitives, AlertDialog primitives (nama seperti FeedbackForm), `toast`, dan dua policy helpers:

```tsx
import type { ReactNode } from "react"
import { toast } from "sonner"
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { feedbackCloseDecision, submitErrorToast } from "./ui-policy"
```

FeedbackPanelProps tambah `children: ReactNode`, destructure children pada function. State baru ditempatkan setelah state nowMs, sebelum refs:

```ts
const [dialogOpen, setDialogOpen] = useState(false)
const [dialogDirty, setDialogDirty] = useState(false)
const [discardDialogOpen, setDiscardDialogOpen] = useState(false)
```

Tambahkan handlers berikut setelah handleSubmit useCallback dan sebelum return loading. Tidak perlu hook baru sesudah early return:

```ts
function handleFormDirtyChange(dirty: boolean) {
  setDialogDirty(dirty)
  onDirtyChange?.(dirty)
}

function requestDialogOpen(open: boolean) {
  if (open) {
    setDialogOpen(true)
    return
  }
  const decision = feedbackCloseDecision(inFlightRef.current || pending, dialogDirty)
  if (decision === "block") return
  if (decision === "confirm") {
    setDiscardDialogOpen(true)
    return
  }
  setDialogOpen(false)
}

function discardAndCloseDialog() {
  if (inFlightRef.current) return
  setDiscardDialogOpen(false)
  setDialogDirty(false)
  onDirtyChange?.(false)
  setDialogOpen(false)
}
```

**Early returns:** setiap existing return dari loading/loadError/result.feedback/effectiveStatus REVIEW/inconsistent dibungkus fragment dengan children **di depan** existing content, bukan hanya di jalur PENDING. Contoh loading:

```tsx
return (
  <>
    {children}
    <Card>
      <CardContent role="status" aria-live="polite" className="flex items-center justify-center gap-3 py-10">
        <Spinner />
        <span className="text-sm text-muted-foreground">Memuat data feedback...</span>
      </CardContent>
    </Card>
  </>
)
```

Result return final (Task 1 sudah menghapus prop timezone):

```tsx
return <>{children}<FeedbackResult feedback={result.feedback}
  articleStatus={result.articleStatus} headingRef={resultHeadingRef} /></>
```

Untuk tiga early return Alert lainnya, pertahankan semua Alert JSX/handlers existing persis, sisipkan pembuka `<> {children}` sebelum Alert dan `</>` sesudahnya. Tidak memindah atau menghapus request state.

**PENDING branch:** sesudah `formBlocked`, pindahkan conditional submitNotice Alert existing baris 660-730 menjadi variabel:

```tsx
const submitNoticeContent = submitNotice ? (
  // Seluruh satu node Alert existing baris 661-729 dipindahkan ke sini tanpa perubahan.
) : null
```

Executor melakukan pemindahan AST/source yang ada, bukan menulis komentar tersebut ke file. Node yang dipindah tetap mencakup countdown, write_busy guidance, checkedPending guidance, `Periksa Hasil` dan `Muat Ulang Artikel` lengkap. Jangan membuat copy kedua node atau menghapus handlers. Ganti seluruh return PENDING lama (647-743) dengan:

```tsx
return (
  <>
    <Dialog open={dialogOpen} onOpenChange={requestDialogOpen}>
      {options ? (
        <div className="flex justify-end">
          <DialogTrigger render={<Button type="button" className="rounded-full" />}>
            Input Feedback Store
          </DialogTrigger>
        </div>
      ) : null}
      {children}
      {!dialogOpen ? submitNoticeContent : null}
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Input Feedback Store</DialogTitle>
          <DialogDescription>Isi feedback untuk kelompok artikel ini.</DialogDescription>
        </DialogHeader>
        {pending ? (
          <Alert role="status" aria-live="polite">
            <Spinner aria-hidden="true" />
            <AlertTitle>Menyimpan Feedback</AlertTitle>
            <AlertDescription>
              Sedang menyimpan dan memverifikasi hasil feedback. Jangan menutup halaman sebelum selesai.
            </AlertDescription>
          </Alert>
        ) : null}
        {submitNoticeContent}
        {dialogOpen && options ? (
          <FeedbackForm sourceVersion={sourceVersion} options={options}
            pending={pending} disabled={formBlocked} onSubmit={handleSubmit}
            onDirtyChange={handleFormDirtyChange} />
        ) : null}
      </DialogContent>
    </Dialog>
    <AlertDialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Buang perubahan feedback?</AlertDialogTitle>
          <AlertDialogDescription>
            Isian yang belum disimpan akan hilang jika dialog ditutup.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="rounded-full" onClick={() => setDiscardDialogOpen(false)}>
            Lanjut mengisi
          </AlertDialogCancel>
          <AlertDialogAction className="rounded-full" onClick={discardAndCloseDialog}>
            Buang perubahan
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
)
```

`handleFormDirtyChange` harus stabil: bentuk fungsi di atas dibungkus `useCallback((dirty: boolean) => { ... }, [onDirtyChange])` dan ditempatkan bersama hooks **sebelum early return**. Ini mencegah effect FeedbackForm `[dirty,onDirtyChange]` berulang karena identitas callback baru. `requestDialogOpen`/discard handler tidak perlu memo.

**Page patch utuh:** ganti fragment detail page dengan kode berikut, semua callback adalah existing:

```tsx
<FeedbackPanel
  key={`${detail.article.id}:${detail.sourceVersion}`}
  articleId={detail.article.id}
  sourceVersion={detail.sourceVersion}
  articleStatus={detail.article.status}
  onDirtyChange={setIsFeedbackDirty}
  onCommitted={handleFeedbackCommitted}
  onPendingChange={setIsFeedbackPending}
  onRefreshArticle={handlePanelRefreshArticle}
  initialAmbiguous={Boolean(ambiguousArticles[detail.article.id])}
  onAmbiguousChange={handleAmbiguousChange}
  focusResultOnLoad={focusFeedbackResult}
  onResultFocusHandled={handleResultFocusHandled}
>
  <ArticleDetail data={detail} onBack={handleRequestShowList} headingRef={detailHeadingRef} />
</FeedbackPanel>
```

### F. Event insertion points, toast exact, dan fokus

Pada `handleSubmit`, setelah `const confirmed = parseSubmittedFeedbackResult(rawResponse)` dan sebelum `onAmbiguousChange?.(false)` tambahkan:

```ts
setDialogOpen(false)
setDialogDirty(false)
setDiscardDialogOpen(false)
toast.success("Feedback berhasil disimpan.")
```

Pada catch handleSubmit, **setelah blok auth return**, sebelum `if (classified.kind === "feedback_exists")`, tambahkan:

```ts
const notification = submitErrorToast(classified.kind)
if (notification) {
  toast[notification.type](notification.title, { description: classified.message })
}
```

Pada `feedback_exists` **hanya** jika `parsedExisting.feedback !== null`, sebelum onAmbiguousChange, tambahkan:

```ts
setDialogOpen(false)
setDialogDirty(false)
setDiscardDialogOpen(false)
```

Tidak menutup modal pada catch validation/source_changed/review_required/write_busy/rate_limited/unavailable/ambiguous. Semua blok notices existing tetap. `handleCheckAmbiguousResult` tidak diberi toast baru; ini menggantikan saran conditional Task 3 Step 5.

Fokus setelah sukses tetap `pendingResultFocusRef.current = true` + `onCommitted` existing. Dialog content unmount pada result branch; page existing mengirim `focusResultOnLoad` saat refetch. Jangan menambah timeout/requestAnimationFrame untuk fokus tanpa bug yang terbukti. Saat close biasa, DialogTrigger masih mounted sehingga Base UI mengembalikan fokus otomatis. Saat success, trigger hilang dan heading hasil harus menerima fokus; browser UAT wajib memverifikasi kedua jalur, bukan mengandalkan pure policy test.

### G. Sonner wrapper dan instalasi tanpa dependency tema baru

`useTheme` aktual exported di `frontend/src/components/theme-provider.tsx:221`. Setelah mengambil docs/MCP dan dry-run komponen, wrapper Sonner harus memakai import ini, bukan next-themes:

```tsx
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useTheme } from "@/components/theme-provider"

export function Toaster(props: ToasterProps) {
  const { theme } = useTheme()
  return <Sonner theme={theme} {...props} />
}
```

Ini wrapper minimum jika generator menambah dependency next-themes. Jika output generator sudah memakai token/style/icon project, pertahankan styling tersebut dan hanya ganti sumber theme ke useTheme existing. Di main.tsx tambah `import { Toaster } from "@/components/ui/sonner"`, lalu satu `<Toaster richColors closeButton />` setelah App, di dalam ThemeProvider.

Commands dependency (jalankan dari `frontend/`, hanya pada eksekusi aplikasi):

```bash
npx shadcn@latest add @shadcn/dialog @shadcn/select --dry-run
npx shadcn@latest add @shadcn/dialog @shadcn/select
npx shadcn@latest add @shadcn/sonner --dry-run
npm install sonner @tanstack/react-table@8
```

Tidak perlu menjalankan add Sonner jika dry-run meminta next-themes; wrapper di atas cukup. Generated Dialog wajib berasal Base UI: import primitive dari `@base-ui/react/dialog`. Baca file sesudah generate. Pada close button default, tambah `rounded-full` pada className button existing; bukan membangun close button lain dengan handler bypass requestDialogOpen.

### H. Urutan executable dan acceptance gate final

- [ ] **L1:** Recheck git status, memory dan file map; gunakan skill shadcn + MCP. Jangan reread secret.
- [ ] **L2:** Tambahkan 4 test pure Task 1 + bagian B. Run feedback tests, rekam kegagalan helper belum ada.
- [ ] **L3:** Implement helper presentation dan ui-policy. Run feedback tests, expected semua lulus.
- [ ] **L4:** Jalankan Task 1 UI changes; lint/build. Review detail/result tanpa mengubah API.
- [ ] **L5:** Add Dialog/Select dan dependency Sonner/TanStack; review generated file dan lockfile. Install tanpa overwrite existing primitive.
- [ ] **L6:** Terapkan bagian C/D dan TanStack Task 2 Step 5; lint/build dan test artikel/feedback.
- [ ] **L7:** Terapkan bagian E/F/G. Seluruh early return panel harus merender children. Run auth/articles/feedback tests + lint/build.
- [ ] **L8:** Jalankan browser matrix Task 4 Step 3; gunakan browser yang tersedia atau handoff UAT pemilik. Jangan menambah browser dependency atau mengklaim interaksi otomatis sudah diuji.
- [ ] **L9:** Review diff scope, MCP audit checklist, `git diff --check`; update memory dengan output aktual dan pending UAT. Jangan auto-commit.

**Review invariants wajib:** handler POST existing tidak diduplikasi; `inFlightRef` dipertahankan; `formBlocked` seluruh cabang tidak dilemahkan; ambiguousArticles page tetap; callback identitas dirty stabil; close confirmed unmount form; cancel tidak unmount; semua four Select punya SelectGroup dan label; list server mode tidak memakai filtered/pagination client model; raw feedback tidak ditrim saat ditampilkan, trim hanya untuk cek blank.

**Batas validasi:** Pure tests membuktikan proyeksi field/close policy/toast classification, bukan DOM integration. Browser UAT membuktikan modal/Select/fokus/toast emission/single POST. Jika browser belum diuji, implementasi status **partial**, bukan completed. Tidak membuka gate write Sheets lama.
