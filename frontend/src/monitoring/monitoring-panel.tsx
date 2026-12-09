import { useEffect, useRef, useState } from "react"
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react"
import { ARTICLE_STATUS_LABELS } from "@/articles/api"
import { ArticleDetail } from "@/articles/article-detail"
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { FeedbackResult } from "@/feedback/feedback-result"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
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
} from "./api"

type Selection = { batch: string | undefined; storeCode: string | null; page: number; status: "ALL" | "DONE" | "PENDING"; articleId: string | null }
type Payload =
  | { kind: "summary"; data: MonitoringSummary }
  | { kind: "list"; data: MonitoringList }
  | { kind: "detail"; data: MonitoringDetail }
type Result = { key: string; payload?: Payload; error?: unknown }

export function MonitoringPanel() {
  const { get } = useAuth()
  const [selection, setSelection] = useState<Selection>({ batch: undefined, storeCode: null, page: 1, status: "ALL", articleId: null })
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [batches, setBatches] = useState<string[]>([])
  const headingRef = useRef<HTMLHeadingElement>(null)

  const kind = selection.storeCode === null ? "summary" : selection.articleId === null ? "list" : "detail"
  const batch = selection.batch
  const path = kind === "summary"
    ? summaryPath(batch)
    : kind === "list"
      ? storeArticlesPath(batch ?? "", selection.storeCode ?? "", selection.page, selection.status)
      : monitoringDetailPath(batch ?? "", selection.storeCode ?? "", selection.articleId ?? "")
  const key = JSON.stringify([path, revision])
  const current = result?.key === key ? result : null

  useEffect(() => {
    const controller = new AbortController()
    void get(path, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      if (kind === "summary") {
        const data = parseMonitoringSummary(value)
        setBatches(data.batches)
        setResult({ key, payload: { kind, data } })
      } else if (kind === "list") {
        setResult({ key, payload: { kind, data: parseMonitoringList(value) } })
      } else {
        setResult({ key, payload: { kind, data: parseMonitoringDetail(value) } })
      }
    }).catch((error: unknown) => {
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
  const data = payload?.data
  const timestamp = data ? new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: data.businessTimezone }).format(new Date(data.fetchedAt)) : null
  const requestError = current?.error
  const error = requestError instanceof SessionError ? requestError : requestError ? new SessionError("REQUEST_FAILED", 0, "Layanan sementara tidak tersedia.") : null

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="monitoring-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <h1 id="monitoring-heading" ref={headingRef} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {kind === "detail" ? "Detail Artikel Monitoring" : "Monitoring Batch"}
          </h1>
        </div>
        <Button type="button" variant="outline" className="rounded-full" onClick={refresh}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" /> Muat Ulang
        </Button>
      </div>

      {data ? <p className="text-xs text-muted-foreground">Data dibaca <time dateTime={data.fetchedAt}>{timestamp}</time></p> : null}
      {!current ? <div role="status" className="flex items-center gap-3 py-8"><Spinner /> Memuat data monitoring…</div> : null}
      {error ? <Alert variant="destructive" role="alert"><AlertTitle>Data monitoring gagal dimuat</AlertTitle><AlertDescription>{error.message}{error.status === 429 && error.retryAfterSeconds ? ` Coba lagi dalam ${error.retryAfterSeconds} detik.` : ""}</AlertDescription></Alert> : null}

      {payload?.kind === "summary" ? (
        <Card>
          <CardHeader>
            <CardTitle>Ringkasan per Toko</CardTitle>
            <CardDescription>Pilih batch untuk melihat progres, lalu buka toko untuk daftar artikelnya.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-sm">
              <Field>
                <FieldLabel htmlFor="monitoring-batch">Batch</FieldLabel>
                <Select items={batches.map((item) => ({ value: item, label: item }))} value={batch ?? payload.data.activeBatch ?? ""} onValueChange={(value) => { if (value !== null) navigate({ batch: value, storeCode: null, page: 1, status: "ALL", articleId: null }) }}>
                  <SelectTrigger id="monitoring-batch" className="w-full"><SelectValue placeholder={batches.length ? "Pilih batch" : "Memuat batch…"} /></SelectTrigger>
                  <SelectContent><SelectGroup>{batches.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectGroup></SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            {payload.data.activeBatch === null ? <Empty><EmptyHeader><EmptyTitle>Belum ada batch</EmptyTitle><EmptyDescription>Belum ada data monitoring untuk ditampilkan.</EmptyDescription></EmptyHeader></Empty> : payload.data.stores.length === 0 ? <Empty><EmptyHeader><EmptyTitle>Tidak ada artikel</EmptyTitle><EmptyDescription>Batch ini belum memiliki artikel monitoring.</EmptyDescription></EmptyHeader></Empty> : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Toko</TableHead><TableHead className="text-right">Total Artikel</TableHead><TableHead className="text-right">Selesai</TableHead><TableHead className="text-right">Belum Feedback</TableHead><TableHead className="text-right">Progres</TableHead></TableRow></TableHeader>
                  <TableBody>{payload.data.stores.map((store) => <TableRow key={store.storeCode}>
                    <TableCell><Button type="button" variant="link" className="h-auto rounded-full p-0" onClick={() => navigate({ batch: payload.data.activeBatch ?? undefined, storeCode: store.storeCode, page: 1, status: "ALL", articleId: null })}>{store.storeName.trim() ? `${store.storeName} (${store.storeCode})` : store.storeCode}</Button></TableCell>
                    <TableCell className="text-right tabular-nums">{store.total}</TableCell><TableCell className="text-right tabular-nums">{store.done}</TableCell><TableCell className="text-right tabular-nums">{store.pending + store.review}</TableCell><TableCell className="text-right tabular-nums">{formatProgress(store.done, store.total)}</TableCell>
                  </TableRow>)}</TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {payload?.kind === "list" ? <Card>
        <CardHeader>
          <CardTitle>Daftar Artikel Toko</CardTitle>
          <CardDescription>{selection.storeCode} • {batch}. Filter daftar berdasarkan status feedback.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-sm">
              <Field>
                <FieldLabel htmlFor="monitoring-status">Status feedback</FieldLabel>
                <Select items={[{ value: "ALL", label: "Semua Status" }, { value: "DONE", label: "Selesai" }, { value: "PENDING", label: "Belum Feedback" }]} value={selection.status} onValueChange={(value) => { if (value === "ALL" || value === "DONE" || value === "PENDING") navigate({ ...selection, status: value, page: 1 }) }}>
                  <SelectTrigger id="monitoring-status" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectGroup><SelectItem value="ALL">Semua Status</SelectItem><SelectItem value="DONE">Selesai</SelectItem><SelectItem value="PENDING">Belum Feedback</SelectItem></SelectGroup></SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            <Button type="button" variant="outline" className="rounded-full" onClick={() => navigate({ ...selection, batch: batch ?? undefined, storeCode: null, page: 1, status: "ALL", articleId: null })}><ArrowLeftIcon data-icon="inline-start" aria-hidden="true" /> Ringkasan</Button>
          </div>
          {payload.data.items.length ? <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Nama Artikel</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{payload.data.items.map((item) => <TableRow key={item.id}><TableCell><Button type="button" variant="link" className="h-auto rounded-full p-0 font-mono" onClick={() => navigate({ ...selection, batch: batch ?? undefined, articleId: item.id })}>{item.sku}</Button></TableCell><TableCell className="min-w-44 whitespace-normal">{item.skuName.trim() || "-"}</TableCell><TableCell>{ARTICLE_STATUS_LABELS[item.status === "REVIEW" ? "PENDING" : item.status]}</TableCell></TableRow>)}</TableBody></Table></div> : <Empty><EmptyHeader><EmptyTitle>Tidak ada artikel</EmptyTitle><EmptyDescription>{selection.status === "ALL" ? "Toko ini belum memiliki artikel pada batch tersebut." : `Tidak ada artikel dengan status ${selection.status === "DONE" ? "Selesai" : "Belum Feedback"}.`}</EmptyDescription></EmptyHeader><Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ ...selection, status: "ALL", page: 1 })}><RotateCcwIcon data-icon="inline-start" aria-hidden="true" /> Reset Filter</Button></Empty>}
          <div className="flex flex-col items-center justify-between gap-3 border-t pt-4 sm:flex-row">
            <p className="text-sm text-muted-foreground">Menampilkan halaman <span className="font-medium text-foreground">{selection.page}</span> dari <span className="font-medium text-foreground">{Math.max(1, Math.ceil(payload.data.total / payload.data.pageSize))}</span> ({payload.data.total} artikel)</p>
            <div className="flex items-center gap-2"><Button type="button" variant="outline" size="sm" className="rounded-full" disabled={selection.page <= 1} onClick={() => navigate({ ...selection, page: selection.page - 1 })}><ChevronLeftIcon data-icon="inline-start" aria-hidden="true" /> Sebelumnya</Button><Button type="button" variant="outline" size="sm" className="rounded-full" disabled={selection.page * payload.data.pageSize >= payload.data.total || selection.page >= 100000} onClick={() => navigate({ ...selection, page: selection.page + 1 })}>Berikutnya <ChevronRightIcon data-icon="inline-end" aria-hidden="true" /></Button></div>
          </div>
        </CardContent>
      </Card> : null}

      {kind === "list" && !payload ? <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ batch, storeCode: null, page: 1, status: "ALL", articleId: null })}>Kembali ke Ringkasan</Button> : null}
      {payload?.kind === "detail" ? <div className="flex flex-col gap-4"><ArticleDetail data={{ ...payload.data, article: { ...payload.data.article, status: payload.data.article.status === "REVIEW" ? "PENDING" : payload.data.article.status } }} onBack={() => navigate({ ...selection, articleId: null })} />{payload.data.feedback ? <FeedbackResult feedback={payload.data.feedback} articleStatus={payload.data.article.status === "REVIEW" ? "PENDING" : payload.data.article.status} /> : <p>Belum ada feedback tersimpan.</p>}</div> : null}
      {kind === "detail" && !payload ? <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ ...selection, articleId: null })}>Kembali ke Daftar</Button> : null}
    </section>
  )
}
