import { useEffect, useRef, useState } from "react"
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
} from "lucide-react"
import { ARTICLE_STATUS_LABELS, type ArticleSummary } from "@/articles/api"
import { ArticleDetail } from "@/articles/article-detail"
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { DataTable, type DataTableColumn } from "@/components/ui/data-table"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { SortingState } from "@tanstack/react-table"
import { FeedbackResult } from "@/feedback/feedback-result"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import {
  formatProgress,
  monitoringDetailPath,
  parseMonitoringDetail,
  parseMonitoringList,
  parseMonitoringSummary,
  storeArticlesPath,
  summaryPath,
  type MonitoringDetail,
  type MonitoringList,
  type MonitoringSummary,
  type StoreProgress,
} from "./api"

type Selection = {
  batch: string | undefined
  storeCode: string | null
  page: number
  status: "ALL" | "DONE" | "PENDING"
  q: string
  articleId: string | null
}
type Payload =
  | { kind: "summary"; data: MonitoringSummary }
  | { kind: "list"; data: MonitoringList }
  | { kind: "detail"; data: MonitoringDetail }
type Result = { key: string; payload?: Payload; error?: unknown }

function incompleteStoreCount(store: StoreProgress) {
  return store.pending + store.review
}

function storeProgressRatio(store: StoreProgress) {
  return store.total > 0 ? store.done / store.total : -1
}

function storeSortValue(store: StoreProgress, columnId: string) {
  switch (columnId) {
    case "notDone":
      return incompleteStoreCount(store)
    case "progress":
      return storeProgressRatio(store)
    default:
      return store[columnId as keyof StoreProgress]
  }
}

export default function MonitoringPanel() {
  const { get } = useAuth()
  const [selection, setSelection] = useState<Selection>({
    batch: undefined,
    storeCode: null,
    page: 1,
    status: "ALL",
    q: "",
    articleId: null,
  })
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [batches, setBatches] = useState<string[]>([])
  const [summaryQuery, setSummaryQuery] = useState("")
  const [summaryPage, setSummaryPage] = useState(1)
  const [summarySorting, setSummarySorting] = useState<SortingState>([])
  const [articleSorting, setArticleSorting] = useState<SortingState>([])
  const [listQuery, setListQuery] = useState("")
  const headingRef = useRef<HTMLHeadingElement>(null)

  const kind =
    selection.storeCode === null
      ? "summary"
      : selection.articleId === null
        ? "list"
        : "detail"
  const batch = selection.batch
  const path =
    kind === "summary"
      ? summaryPath(batch)
      : kind === "list"
        ? storeArticlesPath(
            batch ?? "",
            selection.storeCode ?? "",
            selection.page,
            selection.status,
            selection.q
          )
        : monitoringDetailPath(
            batch ?? "",
            selection.storeCode ?? "",
            selection.articleId ?? ""
          )
  const key = JSON.stringify([path, revision])
  const current = result?.key === key ? result : null

  useEffect(() => {
    const controller = new AbortController()
    void get(path, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return
        if (kind === "summary") {
          const data = parseMonitoringSummary(value)
          setBatches(data.batches)
          setResult({ key, payload: { kind, data } })
        } else if (kind === "list") {
          setResult({
            key,
            payload: { kind, data: parseMonitoringList(value) },
          })
        } else {
          setResult({
            key,
            payload: { kind, data: parseMonitoringDetail(value) },
          })
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ key, error })
      })
    return () => controller.abort()
  }, [get, kind, key, path])

  useEffect(() => {
    headingRef.current?.focus()
  }, [kind])

  const navigate = (next: Selection) => {
    setSelection(next)
    setRevision((value) => value + 1)
  }
  const refresh = () => setRevision((value) => value + 1)
  const payload = current?.payload
  const activeBatch =
    payload?.kind === "summary" ? payload.data.activeBatch : null
  const matchingStores =
    payload?.kind === "summary"
      ? payload.data.stores.filter((store) =>
          `${store.storeName} ${store.storeCode}`
            .toLowerCase()
            .includes(summaryQuery.trim().toLowerCase())
        )
      : []
  const summaryPageSize = 20
  const summaryPageCount = Math.max(
    1,
    Math.ceil(matchingStores.length / summaryPageSize)
  )
  const sortedStores = [...matchingStores].sort((a, b) => {
    const sort = summarySorting[0]
    if (!sort) return 0
    const left = storeSortValue(a, sort.id)
    const right = storeSortValue(b, sort.id)
    const comparison =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left ?? "").localeCompare(String(right ?? ""), "id-ID", {
            numeric: true,
            sensitivity: "base",
          })
    return sort.desc ? -comparison : comparison
  })
  const visibleStores = sortedStores.slice(
    (summaryPage - 1) * summaryPageSize,
    summaryPage * summaryPageSize
  )
  const summaryColumns: DataTableColumn<StoreProgress>[] = [
    {
      accessorKey: "storeCode",
      header: "Toko",
      cell: ({ row }) => (
        <Button
          type="button"
          variant="link"
          className="h-auto rounded-full p-0"
          onClick={() =>
            navigate({
              batch: activeBatch ?? undefined,
              storeCode: row.original.storeCode,
              page: 1,
              status: "ALL",
              q: "",
              articleId: null,
            })
          }
        >
          {row.original.storeName.trim()
            ? `${row.original.storeName} (${row.original.storeCode})`
            : row.original.storeCode}
        </Button>
      ),
    },
    {
      accessorKey: "total",
      header: () => <span className="block text-right">Total Artikel</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {row.original.total}
        </span>
      ),
    },
    {
      accessorKey: "done",
      header: () => <span className="block text-right">Selesai</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {row.original.done}
        </span>
      ),
    },
    {
      id: "notDone",
      accessorFn: incompleteStoreCount,
      header: () => <span className="block text-right">Belum Feedback</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {incompleteStoreCount(row.original)}
        </span>
      ),
    },
    {
      id: "progress",
      accessorFn: storeProgressRatio,
      header: () => <span className="block text-right">Progres</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {formatProgress(row.original.done, row.original.total)}
        </span>
      ),
    },
  ]
  const monitoringArticleColumns: DataTableColumn<ArticleSummary>[] = [
    {
      accessorKey: "sku",
      header: "SKU",
      cell: ({ row }) => (
        <Button
          type="button"
          variant="link"
          className="h-auto rounded-full p-0 font-mono"
          onClick={() =>
            navigate({
              ...selection,
              batch: batch ?? undefined,
              articleId: row.original.id,
            })
          }
        >
          {row.original.sku}
        </Button>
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
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) =>
        ARTICLE_STATUS_LABELS[
          row.original.status === "REVIEW" ? "PENDING" : row.original.status
        ],
    },
  ]
  const data = payload?.data
  const timestamp = data
    ? new Intl.DateTimeFormat("id-ID", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: data.businessTimezone,
      }).format(new Date(data.fetchedAt))
    : null
  const requestError = current?.error
  const error =
    requestError instanceof SessionError
      ? requestError
      : requestError
        ? new SessionError(
            "REQUEST_FAILED",
            0,
            "Layanan sementara tidak tersedia."
          )
        : null

  return (
    <section
      className="flex min-w-0 flex-col gap-4"
      aria-labelledby="monitoring-heading"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <h1
            id="monitoring-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {kind === "detail"
              ? "Detail Artikel Monitoring"
              : "Monitoring Batch"}
          </h1>
        </div>
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          onClick={refresh}
        >
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" /> Muat
          Ulang
        </Button>
      </div>

      {data ? (
        <p className="text-xs text-muted-foreground">
          Data dibaca <time dateTime={data.fetchedAt}>{timestamp}</time>
        </p>
      ) : null}
      {!current ? (
        <div role="status" className="flex items-center gap-3 py-8">
          <Spinner /> Memuat data monitoring…
        </div>
      ) : null}
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Data monitoring gagal dimuat</AlertTitle>
          <AlertDescription>
            {error.message}
            {error.status === 429 && error.retryAfterSeconds
              ? ` Coba lagi dalam ${error.retryAfterSeconds} detik.`
              : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      {payload?.kind === "summary" ? (
        <Card>
          <CardHeader>
            <CardTitle>Ringkasan per Toko</CardTitle>
            <CardDescription>
              Pilih batch untuk melihat progres, lalu buka toko untuk daftar
              artikelnya.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-sm">
              <Field>
                <FieldLabel htmlFor="monitoring-batch">Batch</FieldLabel>
                <Select
                  items={batches.map((item) => ({ value: item, label: item }))}
                  value={batch ?? payload.data.activeBatch ?? ""}
                  onValueChange={(value) => {
                    if (value !== null) setSummaryPage(1)
                    if (value !== null)
                      navigate({
                        batch: value,
                        storeCode: null,
                        page: 1,
                        status: "ALL",
                        q: "",
                        articleId: null,
                      })
                  }}
                >
                  <SelectTrigger id="monitoring-batch" className="w-full">
                    <SelectValue
                      placeholder={
                        batches.length ? "Pilih batch" : "Memuat batch…"
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {batches.map((item) => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            {payload.data.activeBatch === null ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Belum ada batch</EmptyTitle>
                  <EmptyDescription>
                    Belum ada data monitoring untuk ditampilkan.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : payload.data.stores.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Tidak ada artikel</EmptyTitle>
                  <EmptyDescription>
                    Batch ini belum memiliki artikel monitoring.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <>
                <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-sm">
                  <Field>
                    <FieldLabel htmlFor="monitoring-store-search">
                      Cari toko
                    </FieldLabel>
                    <Input
                      id="monitoring-store-search"
                      value={summaryQuery}
                      onChange={(event) => {
                        setSummaryQuery(event.target.value)
                        setSummaryPage(1)
                      }}
                      placeholder="Nama atau kode toko"
                    />
                  </Field>
                </FieldGroup>
                {visibleStores.length ? (
                  <DataTable
                    data={visibleStores}
                    columns={summaryColumns}
                    getRowId={(store) => store.storeCode}
                    caption="Ringkasan progres per toko"
                    sortable
                    sorting={summarySorting}
                    onSortingChange={setSummarySorting}
                  />
                ) : (
                  <Empty>
                    <EmptyHeader>
                      <EmptyTitle>Tidak ada toko yang cocok</EmptyTitle>
                      <EmptyDescription>
                        Ubah kata pencarian atau reset filter.
                      </EmptyDescription>
                    </EmptyHeader>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-fit rounded-full"
                      onClick={() => {
                        setSummaryQuery("")
                        setSummaryPage(1)
                      }}
                    >
                      <RotateCcwIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />{" "}
                      Reset Filter
                    </Button>
                  </Empty>
                )}
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={summaryPage <= 1}
                    onClick={() => setSummaryPage((page) => page - 1)}
                  >
                    <ChevronLeftIcon
                      data-icon="inline-start"
                      aria-hidden="true"
                    />{" "}
                    Sebelumnya
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    Halaman {summaryPage} dari {summaryPageCount} (
                    {matchingStores.length} toko)
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={summaryPage >= summaryPageCount}
                    onClick={() => setSummaryPage((page) => page + 1)}
                  >
                    Berikutnya{" "}
                    <ChevronRightIcon
                      data-icon="inline-end"
                      aria-hidden="true"
                    />
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {payload?.kind === "list" ? (
        <Card>
          <CardHeader>
            <CardTitle>Daftar Artikel Toko</CardTitle>
            <CardDescription>
              {selection.storeCode} • {batch}. Filter daftar berdasarkan status
              feedback.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <form
              className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"
              onSubmit={(event) => {
                event.preventDefault()
                navigate({ ...selection, q: listQuery.trim(), page: 1 })
              }}
            >
              <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-sm">
                <Field>
                  <FieldLabel htmlFor="monitoring-article-search">
                    Cari SKU atau nama
                  </FieldLabel>
                  <Input
                    id="monitoring-article-search"
                    value={listQuery}
                    onChange={(event) => setListQuery(event.target.value)}
                    placeholder="SKU atau nama artikel"
                    maxLength={100}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="monitoring-status">
                    Status feedback
                  </FieldLabel>
                  <Select
                    items={[
                      { value: "ALL", label: "Semua Status" },
                      { value: "DONE", label: "Selesai" },
                      { value: "PENDING", label: "Belum Feedback" },
                    ]}
                    value={selection.status}
                    onValueChange={(value) => {
                      if (
                        value === "ALL" ||
                        value === "DONE" ||
                        value === "PENDING"
                      )
                        navigate({ ...selection, status: value, page: 1 })
                    }}
                  >
                    <SelectTrigger id="monitoring-status" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="ALL">Semua Status</SelectItem>
                        <SelectItem value="DONE">Selesai</SelectItem>
                        <SelectItem value="PENDING">Belum Feedback</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              </FieldGroup>
              <Button type="submit" className="rounded-full">
                <SearchIcon data-icon="inline-start" aria-hidden="true" /> Cari
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                onClick={() =>
                  navigate({
                    ...selection,
                    batch: batch ?? undefined,
                    storeCode: null,
                    page: 1,
                    status: "ALL",
                    q: "",
                    articleId: null,
                  })
                }
              >
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />{" "}
                Ringkasan
              </Button>
            </form>
            {payload.data.items.length ? (
              <DataTable
                data={payload.data.items}
                columns={monitoringArticleColumns}
                getRowId={(item) => item.id}
                caption="Daftar artikel toko untuk Monitoring Batch"
                sortable
                manualSorting
                sorting={articleSorting}
                onSortingChange={setArticleSorting}
              />
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Tidak ada artikel</EmptyTitle>
                  <EmptyDescription>
                    {selection.status === "ALL"
                      ? "Toko ini belum memiliki artikel pada batch tersebut."
                      : `Tidak ada artikel dengan status ${selection.status === "DONE" ? "Selesai" : "Belum Feedback"}.`}
                  </EmptyDescription>
                </EmptyHeader>
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit rounded-full"
                  onClick={() => {
                    setListQuery("")
                    navigate({ ...selection, status: "ALL", q: "", page: 1 })
                  }}
                >
                  <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />{" "}
                  Reset Filter
                </Button>
              </Empty>
            )}
            <div className="flex flex-col items-center justify-between gap-3 border-t pt-4 sm:flex-row">
              <p className="text-sm text-muted-foreground">
                Menampilkan halaman{" "}
                <span className="font-medium text-foreground">
                  {selection.page}
                </span>{" "}
                dari{" "}
                <span className="font-medium text-foreground">
                  {Math.max(
                    1,
                    Math.ceil(payload.data.total / payload.data.pageSize)
                  )}
                </span>{" "}
                ({payload.data.total} artikel)
              </p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={selection.page <= 1}
                  onClick={() =>
                    navigate({ ...selection, page: selection.page - 1 })
                  }
                >
                  <ChevronLeftIcon
                    data-icon="inline-start"
                    aria-hidden="true"
                  />{" "}
                  Sebelumnya
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={
                    selection.page * payload.data.pageSize >=
                      payload.data.total || selection.page >= 100000
                  }
                  onClick={() =>
                    navigate({ ...selection, page: selection.page + 1 })
                  }
                >
                  Berikutnya{" "}
                  <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {kind === "list" && !payload ? (
        <Button
          type="button"
          variant="outline"
          className="w-fit rounded-full"
          onClick={() =>
            navigate({
              batch,
              storeCode: null,
              page: 1,
              status: "ALL",
              q: "",
              articleId: null,
            })
          }
        >
          Kembali ke Ringkasan
        </Button>
      ) : null}
      {payload?.kind === "detail" ? (
        <div className="flex flex-col gap-4">
          <ArticleDetail
            key={payload.data.article.id}
            tableControls
            data={{
              ...payload.data,
              article: {
                ...payload.data.article,
                status:
                  payload.data.article.status === "REVIEW"
                    ? "PENDING"
                    : payload.data.article.status,
              },
            }}
            onBack={() => navigate({ ...selection, articleId: null })}
          />
          {payload.data.feedback ? (
            <FeedbackResult
              feedback={payload.data.feedback}
              articleStatus={
                payload.data.article.status === "REVIEW"
                  ? "PENDING"
                  : payload.data.article.status
              }
            />
          ) : (
            <p>Belum ada feedback tersimpan.</p>
          )}
        </div>
      ) : null}
      {kind === "detail" && !payload ? (
        <Button
          type="button"
          variant="outline"
          className="w-fit rounded-full"
          onClick={() => navigate({ ...selection, articleId: null })}
        >
          Kembali ke Daftar
        </Button>
      ) : null}
    </section>
  )
}
