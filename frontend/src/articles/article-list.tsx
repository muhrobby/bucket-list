import { useEffect, useRef, useState, type RefObject } from "react"
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  EyeIcon,
  PackageOpenIcon,
  RotateCcwIcon,
  SearchIcon,
} from "lucide-react"
import {
  ARTICLE_STATUS_LABELS,
  type ArticleListResponse,
  type ArticleStatus,
  type ArticleSummary,
  type Filters,
} from "@/articles/api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export type ArticleListProps = {
  data: ArticleListResponse
  filters: Filters
  onFilters: (next: Filters) => void
  onSelect: (id: string) => void
  listHeadingRef?: RefObject<HTMLHeadingElement | null>
  returnFocusId?: string | null
  onReturnFocusHandled?: () => void
}

function ArticleStatusBadge({ status }: { status: ArticleStatus }) {
  if (status === "DONE") {
    return (
      <Badge variant="default">
        <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS[status]}
      </Badge>
    )
  }

  if (status === "REVIEW") {
    return (
      <Badge variant="destructive">
        <AlertTriangleIcon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS[status]}
      </Badge>
    )
  }

  return (
    <Badge variant="destructive">
      <ClockIcon data-icon="inline-start" aria-hidden="true" />
      {ARTICLE_STATUS_LABELS[status]}
    </Badge>
  )
}

export function ArticleList({
  data,
  filters,
  onFilters,
  onSelect,
  listHeadingRef,
  returnFocusId,
  onReturnFocusHandled,
}: ArticleListProps) {
  const [draft, setDraft] = useState(filters.q)
  const internalHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const headingRef = listHeadingRef ?? internalHeadingRef
  const detailButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  const hasActiveFilters =
    filters.q !== "" || filters.batch !== "" || filters.status !== "ALL"
  const totalPages = Math.max(1, Math.ceil(data.total / data.pageSize))

  const batchOptions =
    filters.batch !== "" && !data.batches.includes(filters.batch)
      ? [filters.batch, ...data.batches]
      : data.batches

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

  const columns: ColumnDef<ArticleSummary>[] = [
    {
      accessorKey: "sku",
      header: "SKU",
      cell: ({ row }) => (
        <span className="font-mono font-medium">{row.original.sku}</span>
      ),
    },
    {
      accessorKey: "skuName",
      header: "Nama Artikel",
      cell: ({ row }) => (
        <span className="block min-w-44 whitespace-normal">
          {row.original.skuName.trim() || "-"}
        </span>
      ),
    },
    {
      accessorKey: "batch",
      header: "Batch",
    },
    {
      accessorKey: "totalQtyIncomplete",
      header: () => (
        <span className="block text-right">Total Qty Incomplete</span>
      ),
      cell: ({ row }) => (
        <span className="block text-right font-mono tabular-nums">
          {row.original.totalQtyIncomplete}
        </span>
      ),
    },
    {
      accessorKey: "invoiceCount",
      header: () => <span className="block text-right">Jumlah Invoice</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {row.original.invoiceCount}
        </span>
      ),
    },
    {
      accessorKey: "occurrenceCount",
      header: () => <span className="block text-right">Jumlah Kejadian</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {row.original.occurrenceCount}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => <ArticleStatusBadge status={row.original.status} />,
    },
    {
      id: "actions",
      header: () => <span className="block text-right">Aksi</span>,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button
            ref={(node) => {
              if (node) {
                detailButtonRefs.current.set(row.original.id, node)
              } else {
                detailButtonRefs.current.delete(row.original.id)
              }
            }}
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            onClick={() => onSelect(row.original.id)}
          >
            <EyeIcon data-icon="inline-start" aria-hidden="true" />
            Lihat Detail
          </Button>
        </div>
      ),
    },
  ]

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table v8 useReactTable is intentionally used without React Compiler
  const table = useReactTable({
    data: data.items,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (article) => article.id,
    manualFiltering: true,
    manualPagination: true,
    rowCount: data.total,
    autoResetPageIndex: false,
    state: {
      pagination: { pageIndex: data.page - 1, pageSize: data.pageSize },
    },
    onPaginationChange: (updater) => {
      const previous = { pageIndex: data.page - 1, pageSize: data.pageSize }
      const next = typeof updater === "function" ? updater(previous) : updater
      onFilters({
        ...filters,
        page: next.pageIndex + 1,
        pageSize: next.pageSize,
      })
    },
  })

  useEffect(() => {
    if (!returnFocusId) return
    const targetButton = detailButtonRefs.current.get(returnFocusId)
    if (targetButton) {
      targetButton.focus()
    } else {
      headingRef.current?.focus()
    }
    onReturnFocusHandled?.()
  }, [returnFocusId, headingRef, onReturnFocusHandled])

  function handleResetFilters() {
    setDraft("")
    onFilters({
      q: "",
      batch: "",
      status: "ALL",
      page: 1,
      pageSize: filters.pageSize,
    })
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="article-list-heading">
      <Card>
        <CardHeader>
          <CardTitle>
            <h1
              id="article-list-heading"
              ref={headingRef}
              tabIndex={-1}
              className="text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Daftar Artikel Toko
            </h1>
          </CardTitle>
          <CardDescription>
            Cari berdasarkan SKU atau nama artikel, lalu filter berdasarkan batch
            dan status feedback.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault()
              onFilters({ ...filters, q: draft.trim(), page: 1 })
            }}
          >
            <FieldGroup className="flex-1">
              <Field>
                <FieldLabel htmlFor="article-search">
                  Cari SKU atau nama artikel
                </FieldLabel>
                <Input
                  id="article-search"
                  type="search"
                  value={draft}
                  maxLength={100}
                  placeholder="Contoh: 0010452528 atau nama artikel"
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
            </FieldGroup>
            <Button type="submit" className="rounded-full">
              <SearchIcon data-icon="inline-start" aria-hidden="true" />
              Cari
            </Button>
          </form>

          <FieldGroup className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto] lg:items-end">
            <Field>
              <FieldLabel htmlFor="article-batch">Batch</FieldLabel>
              <Select
                items={batchItems}
                value={filters.batch}
                onValueChange={(value) => {
                  if (value !== null) {
                    onFilters({
                      ...filters,
                      batch: value,
                      page: 1,
                    })
                  }
                }}
              >
                <SelectTrigger id="article-batch" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {batchItems.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="article-status">Status</FieldLabel>
              <Select
                items={statusItems}
                value={filters.status}
                onValueChange={(value) => {
                  if (
                    value === "ALL" ||
                    value === "PENDING" ||
                    value === "DONE" ||
                    value === "REVIEW"
                  ) {
                    onFilters({
                      ...filters,
                      status: value,
                      page: 1,
                    })
                  }
                }}
              >
                <SelectTrigger id="article-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {statusItems.map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>

            {hasActiveFilters ? (
              <div className="flex items-end">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full rounded-full lg:w-auto"
                  onClick={handleResetFilters}
                >
                  <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                  Reset Filter
                </Button>
              </div>
            ) : null}
          </FieldGroup>

          {data.items.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <PackageOpenIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>
                  {hasActiveFilters
                    ? "Tidak ada hasil filter"
                    : "Belum ada artikel"}
                </EmptyTitle>
                <EmptyDescription>
                  {hasActiveFilters
                    ? "Tidak ditemukan kelompok artikel yang sesuai dengan kata kunci, batch, atau status yang dipilih."
                    : "Belum ada data artikel incomplete untuk toko Anda saat ini."}
                </EmptyDescription>
              </EmptyHeader>
              {hasActiveFilters ? (
                <EmptyContent>
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-full"
                    onClick={handleResetFilters}
                  >
                    <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                    Reset Filter
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          ) : (
            <>
              <Table>
                <TableCaption className="sr-only">
                  Daftar kelompok artikel incomplete toko pada halaman{" "}
                  {data.page} dari {totalPages}.
                </TableCaption>
                <TableHeader>
                  {table.getHeaderGroups().map((group) => (
                    <TableRow key={group.id}>
                      {group.headers.map((header) => (
                        <TableHead key={header.id}>
                          {header.isPlaceholder
                            ? null
                            : flexRender(
                                header.column.columnDef.header,
                                header.getContext()
                              )}
                        </TableHead>
                      ))}
                    </TableRow>
                  ))}
                </TableHeader>
                <TableBody>
                  {table.getRowModel().rows.map((row) => (
                    <TableRow key={row.id}>
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id}>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext()
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <div className="flex flex-col items-center justify-between gap-3 border-t pt-4 sm:flex-row">
                <p className="text-sm text-muted-foreground">
                  Menampilkan halaman{" "}
                  <span className="font-medium text-foreground">
                    {data.page}
                  </span>{" "}
                  dari{" "}
                  <span className="font-medium text-foreground">
                    {totalPages}
                  </span>{" "}
                  ({data.total} kelompok artikel)
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={!table.getCanPreviousPage()}
                    onClick={() => table.previousPage()}
                  >
                    <ChevronLeftIcon
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                    Sebelumnya
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={!table.getCanNextPage()}
                    onClick={() => table.nextPage()}
                  >
                    Berikutnya
                    <ChevronRightIcon
                      data-icon="inline-end"
                      aria-hidden="true"
                    />
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
