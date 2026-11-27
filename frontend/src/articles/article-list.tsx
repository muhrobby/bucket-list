import { useEffect, useRef, useState, type RefObject } from "react"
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
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select"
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
    <Badge variant="secondary">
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
              <NativeSelect
                id="article-batch"
                className="w-full"
                value={filters.batch}
                onChange={(event) => {
                  onFilters({
                    ...filters,
                    batch: event.target.value,
                    page: 1,
                  })
                }}
              >
                <NativeSelectOption value="">Semua Batch</NativeSelectOption>
                {batchOptions.map((batch) => (
                  <NativeSelectOption key={batch} value={batch}>
                    {batch}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>

            <Field>
              <FieldLabel htmlFor="article-status">Status</FieldLabel>
              <NativeSelect
                id="article-status"
                className="w-full"
                value={filters.status}
                onChange={(event) => {
                  const nextStatus = event.target.value as
                    | ArticleStatus
                    | "ALL"
                  onFilters({
                    ...filters,
                    status: nextStatus,
                    page: 1,
                  })
                }}
              >
                <NativeSelectOption value="ALL">Semua</NativeSelectOption>
                <NativeSelectOption value="PENDING">
                  {ARTICLE_STATUS_LABELS.PENDING}
                </NativeSelectOption>
                <NativeSelectOption value="DONE">
                  {ARTICLE_STATUS_LABELS.DONE}
                </NativeSelectOption>
                <NativeSelectOption value="REVIEW">
                  {ARTICLE_STATUS_LABELS.REVIEW}
                </NativeSelectOption>
              </NativeSelect>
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
        </CardContent>
      </Card>

      {data.items.length === 0 ? (
        <Card>
          <CardContent className="p-4 sm:p-6">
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
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="flex flex-col gap-4 pt-4">
            <Table>
              <TableCaption className="sr-only">
                Daftar kelompok artikel incomplete toko pada halaman {data.page}{" "}
                dari {totalPages}.
              </TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>SKU</TableHead>
                  <TableHead>Nama Artikel</TableHead>
                  <TableHead>Batch</TableHead>
                  <TableHead className="text-right">
                    Total Qty Incomplete
                  </TableHead>
                  <TableHead className="text-right">Jumlah Invoice</TableHead>
                  <TableHead className="text-right">Jumlah Kejadian</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((article) => (
                  <TableRow key={article.id}>
                    <TableCell className="font-mono font-medium">
                      {article.sku}
                    </TableCell>
                    <TableCell className="min-w-44 whitespace-normal">
                      {article.skuName.trim() || "—"}
                    </TableCell>
                    <TableCell>{article.batch}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">
                      {article.totalQtyIncomplete}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {article.invoiceCount}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {article.occurrenceCount}
                    </TableCell>
                    <TableCell>
                      <ArticleStatusBadge status={article.status} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        ref={(node) => {
                          if (node) {
                            detailButtonRefs.current.set(article.id, node)
                          } else {
                            detailButtonRefs.current.delete(article.id)
                          }
                        }}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        onClick={() => onSelect(article.id)}
                      >
                        <EyeIcon data-icon="inline-start" aria-hidden="true" />
                        Lihat Detail
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <div className="flex flex-col items-center justify-between gap-3 border-t pt-4 sm:flex-row">
              <p className="text-sm text-muted-foreground">
                Menampilkan halaman{" "}
                <span className="font-medium text-foreground">{data.page}</span>{" "}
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
                      page: Math.max(1, data.page - 1),
                    })
                  }
                >
                  <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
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
                      page: Math.min(totalPages, data.page + 1),
                    })
                  }
                >
                  Berikutnya
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </section>
  )
}
