import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import type { ReactNode } from "react"
import type { DataTableColumn } from "@/components/ui/data-table"
import { DataTable } from "@/components/ui/data-table"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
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

export type ArticleListProps = {
  data: ArticleListResponse
  filters: Filters
  onFilters: (next: Filters) => void
  onSelect: (id: string) => void
  listHeadingRef?: RefObject<HTMLHeadingElement | null>
  returnFocusId?: string | null
  onReturnFocusHandled?: () => void
  actions?: ReactNode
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

const wideArticleColumn = "hidden @min-[42rem]/articles:table-cell"
const articleColumnClassNames = {
  totalQtyIncomplete: wideArticleColumn,
  invoiceCount: wideArticleColumn,
  status: wideArticleColumn,
  actions: "w-px",
}

export function ArticleList({
  data,
  filters,
  onFilters,
  onSelect,
  listHeadingRef,
  returnFocusId,
  onReturnFocusHandled,
  actions,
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

  const columns = useMemo<DataTableColumn<ArticleSummary>[]>(
    () => [
      {
        accessorKey: "skuName",
        header: "Artikel",
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col items-start gap-1 whitespace-normal">
            <span className="font-medium wrap-anywhere">
              {row.original.skuName.trim() || "-"}
            </span>
            <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
              {row.original.sku}
            </span>
            <div className="flex flex-col items-start gap-1.5 @min-[42rem]/articles:hidden">
              <ArticleStatusBadge status={row.original.status} />
              <span className="text-xs text-muted-foreground tabular-nums wrap-anywhere">
                Qty incomplete {row.original.totalQtyIncomplete} ·{" "}
                {row.original.invoiceCount} invoice
              </span>
            </div>
          </div>
        ),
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
              size="sm"
              variant="outline"
              className="rounded-full"
              aria-label={`Lihat detail SKU ${row.original.sku}`}
              onClick={() => onSelect(row.original.id)}
            >
              Detail
            </Button>
          </div>
        ),
      },
    ],
    [onSelect]
  )

  useLayoutEffect(() => {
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
    <section
      className="flex flex-col gap-4"
      aria-labelledby="article-list-heading"
    >
      <Card className="@container/articles">
        <CardHeader className="flex flex-col gap-3 @min-[32rem]/articles:flex-row @min-[32rem]/articles:items-start @min-[32rem]/articles:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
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
              Cari dan filter artikel berdasarkan batch atau status feedback.
            </CardDescription>
          </div>
          {actions ? <div className="shrink-0">{actions}</div> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              onFilters({ ...filters, q: draft.trim(), page: 1 })
            }}
          >
            <FieldGroup className="grid grid-cols-1 items-end gap-3 @min-[30rem]/articles:grid-cols-2 @min-[48rem]/articles:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto]">
              <Field>
                <FieldLabel htmlFor="article-search" className="sr-only">
                  Cari SKU atau nama artikel
                </FieldLabel>
                <Input
                  id="article-search"
                  type="search"
                  value={draft}
                  maxLength={100}
                  placeholder="SKU atau nama artikel"
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="article-batch" className="sr-only">
                  Batch
                </FieldLabel>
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
                  <SelectTrigger id="article-batch" className="w-full min-w-0">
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
                <FieldLabel htmlFor="article-status" className="sr-only">
                  Status
                </FieldLabel>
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
                  <SelectTrigger id="article-status" className="w-full min-w-0">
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

              <div className="flex flex-wrap gap-2">
                <Button type="submit" className="rounded-full">
                  <SearchIcon data-icon="inline-start" aria-hidden="true" />
                  Cari
                </Button>
                {hasActiveFilters ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-full"
                    onClick={handleResetFilters}
                  >
                    <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                    Reset Filter
                  </Button>
                ) : null}
              </div>
            </FieldGroup>
          </form>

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
                    <RotateCcwIcon
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                    Reset Filter
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          ) : (
            <>
              <div className="min-w-0 overflow-hidden rounded-xl border">
                <DataTable
                  data={data.items}
                  columns={columns}
                  columnClassNames={articleColumnClassNames}
                  getRowId={(article) => article.id}
                  caption={`Daftar kelompok artikel incomplete toko pada halaman ${data.page} dari ${totalPages}.`}
                />
              </div>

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
                    disabled={data.page <= 1}
                    onClick={() =>
                      onFilters({
                        ...filters,
                        page: data.page - 1,
                        pageSize: data.pageSize,
                      })
                    }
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
                    disabled={data.page >= totalPages}
                    onClick={() =>
                      onFilters({
                        ...filters,
                        page: data.page + 1,
                        pageSize: data.pageSize,
                      })
                    }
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
