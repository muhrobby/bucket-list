import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "lucide-react"
import {
  ARTICLE_STATUS_LABELS,
  type ArticleDetailResponse,
  type ArticleLine,
  type ArticleStatus,
} from "@/articles/api"
import { DataTable, type DataTableColumn } from "@/components/ui/data-table"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

const wideOccurrenceColumn = "hidden @min-[46rem]/occurrences:table-cell"
const occurrenceColumnClassNames = {
  invoiceDate: wideOccurrenceColumn,
  incompleteDate: wideOccurrenceColumn,
  channel: wideOccurrenceColumn,
  reason: wideOccurrenceColumn,
  qtyIncomplete: "w-px",
}

const occurrenceColumns: DataTableColumn<ArticleLine>[] = [
  {
    accessorKey: "invoiceNo",
    header: "No. Invoice",
    cell: ({ row }) => (
      <div className="flex flex-col gap-1 whitespace-normal wrap-anywhere">
        <span className="font-mono font-medium">{row.original.invoiceNo}</span>
        <dl className="flex flex-col gap-1 text-xs text-muted-foreground @min-[46rem]/occurrences:hidden">
          <div>
            <dt className="inline">Tanggal invoice </dt>
            <dd className="inline font-mono">{row.original.invoiceDate}</dd>
          </div>
          <div>
            <dt className="inline">Tanggal incomplete </dt>
            <dd className="inline font-mono">{row.original.incompleteDate}</dd>
          </div>
          <div>
            <dt className="inline">Channel </dt>
            <dd className="inline">{row.original.channel.trim() || "-"}</dd>
          </div>
          <div>
            <dt className="inline">Alasan </dt>
            <dd className="inline">{row.original.reason.trim() || "-"}</dd>
          </div>
        </dl>
      </div>
    ),
  },
  {
    accessorKey: "invoiceDate",
    header: "Tanggal Invoice",
    cell: ({ row }) => (
      <span className="font-mono">{row.original.invoiceDate}</span>
    ),
  },
  {
    accessorKey: "incompleteDate",
    header: "Tanggal Incomplete",
    cell: ({ row }) => (
      <span className="font-mono">{row.original.incompleteDate}</span>
    ),
  },
  {
    accessorKey: "channel",
    header: "Channel",
    cell: ({ row }) => row.original.channel.trim() || "-",
  },
  {
    accessorKey: "reason",
    header: "Alasan",
    cell: ({ row }) => (
      <span className="block min-w-44 whitespace-normal">
        {row.original.reason.trim() || "-"}
      </span>
    ),
  },
  {
    accessorKey: "qtyIncomplete",
    header: () => <span className="block text-right whitespace-normal">Qty Incomplete</span>,
    cell: ({ row }) => (
      <span className="block text-right font-mono whitespace-normal tabular-nums wrap-anywhere">
        {row.original.qtyIncomplete}
      </span>
    ),
  },
]

export type ArticleDetailProps = {
  data: Pick<ArticleDetailResponse, "article" | "lines">
  onBack: () => void
  headingRef?: RefObject<HTMLHeadingElement | null>
  action?: ReactNode
  tableControls?: boolean
}

function DetailStatusBadge({ status }: { status: ArticleStatus }) {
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

export function ArticleDetail({
  data,
  onBack,
  headingRef,
  action,
  tableControls = false,
}: ArticleDetailProps) {
  const internalHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const activeHeadingRef = headingRef ?? internalHeadingRef
  const { article, lines } = data
  const [query, setQuery] = useState("")
  const [page, setPage] = useState(1)
  const pageSize = 20
  const matchingLines = tableControls
    ? lines.filter((line) =>
        `${line.invoiceNo} ${line.invoiceDate} ${line.incompleteDate} ${line.channel} ${line.reason}`
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      )
    : lines
  const pageCount = Math.max(1, Math.ceil(matchingLines.length / pageSize))
  const visibleLines = tableControls
    ? matchingLines.slice((page - 1) * pageSize, page * pageSize)
    : lines

  useEffect(() => {
    activeHeadingRef.current?.focus()
  }, [article.id, activeHeadingRef])

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby="article-detail-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          onClick={onBack}
        >
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          Kembali ke Daftar
        </Button>
      </div>

      {article.status === "REVIEW" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>Perlu Review</AlertTitle>
          <AlertDescription>
            Data perlu review melalui AppSheet. Status belum terkonfirmasi.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card size="sm" className="@container/detail">
        <CardHeader className="flex flex-col gap-3 @min-[36rem]/detail:flex-row @min-[36rem]/detail:items-start @min-[36rem]/detail:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle>
              <h1
                id="article-detail-heading"
                ref={activeHeadingRef}
                tabIndex={-1}
                className="text-lg font-semibold tracking-tight wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-mono">{article.sku}</span>
                {article.skuName.trim() ? ` - ${article.skuName}` : ""}
              </h1>
            </CardTitle>
            <CardDescription className="wrap-anywhere">
              {article.storeName.trim()
                ? `${article.storeName} (${article.storeCode})`
                : article.storeCode}{" "}
              • {article.batch}
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 @min-[36rem]/detail:justify-end">
            <DetailStatusBadge status={article.status} />
            {action}
          </div>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 border-t pt-3">
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">Jumlah Invoice</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {article.invoiceCount}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">
                Total Qty Incomplete
              </dt>
              <dd className="font-mono text-lg font-semibold tabular-nums wrap-anywhere">
                {article.totalQtyIncomplete}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card size="sm" className="@container/occurrences">
        <CardHeader>
          <CardTitle>Daftar Kejadian Incomplete</CardTitle>
          <CardDescription>{lines.length} kejadian</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {tableControls ? (
            <Field className="max-w-sm">
              <FieldLabel htmlFor="monitoring-occurrence-search">Cari kejadian</FieldLabel>
              <Input
                id="monitoring-occurrence-search"
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(1)
                }}
                placeholder="Invoice, channel, atau alasan"
              />
            </Field>
          ) : null}
          {visibleLines.length > 0 ? (
            <div className="min-w-0 overflow-hidden rounded-xl border">
              <DataTable
                data={visibleLines}
                columns={occurrenceColumns}
                columnClassNames={occurrenceColumnClassNames}
                getRowId={(line) => line.id}
                caption={`Kejadian incomplete untuk SKU ${article.sku} pada ${article.batch}.`}
              />
            </div>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{query.trim() ? "Tidak ada hasil pencarian" : "Belum ada kejadian"}</EmptyTitle>
                {query.trim() ? <EmptyDescription>Coba kata kunci lain.</EmptyDescription> : null}
              </EmptyHeader>
            </Empty>
          )}
          {tableControls && matchingLines.length > 0 ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={page <= 1}
                onClick={() => setPage((value) => value - 1)}
              >
                <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />{" "}
                Sebelumnya
              </Button>
              <span className="text-sm text-muted-foreground">
                Halaman {page} dari {pageCount} ({matchingLines.length}{" "}
                kejadian)
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={page >= pageCount}
                onClick={() => setPage((value) => value + 1)}
              >
                Berikutnya{" "}
                <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </section>
  )
}
