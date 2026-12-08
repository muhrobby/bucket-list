import { useEffect, useRef, useState } from "react"
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react"
import { ARTICLE_STATUS_LABELS } from "@/articles/api"
import { ArticleDetail } from "@/articles/article-detail"
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { FeedbackResult } from "@/feedback/feedback-result"
import { NativeSelect } from "@/components/ui/native-select"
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

type Selection = { batch: string | undefined; storeCode: string | null; page: number; articleId: string | null }
type Payload =
  | { kind: "summary"; data: MonitoringSummary }
  | { kind: "list"; data: MonitoringList }
  | { kind: "detail"; data: MonitoringDetail }
type Result = { key: string; payload?: Payload; error?: unknown }

export function MonitoringPanel() {
  const { get } = useAuth()
  const [selection, setSelection] = useState<Selection>({ batch: undefined, storeCode: null, page: 1, articleId: null })
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [batches, setBatches] = useState<string[]>([])
  const headingRef = useRef<HTMLHeadingElement>(null)

  const kind = selection.storeCode === null ? "summary" : selection.articleId === null ? "list" : "detail"
  const batch = selection.batch
  const path = kind === "summary"
    ? summaryPath(batch)
    : kind === "list"
      ? storeArticlesPath(batch ?? "", selection.storeCode ?? "", selection.page)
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
          {kind !== "detail" ? (
            <label className="flex flex-col gap-1 text-sm" htmlFor="monitoring-batch">
              Batch
              <NativeSelect id="monitoring-batch" value={batch ?? ""} onChange={(event) => navigate({ batch: event.target.value || undefined, storeCode: null, page: 1, articleId: null })}>
                <option value="" disabled>{batches.length ? "Pilih batch" : "Memuat batch…"}</option>
                {batch && !batches.includes(batch) ? <option value={batch}>{batch}</option> : null}
                {batches.map((item) => <option key={item} value={item}>{item}</option>)}
              </NativeSelect>
            </label>
          ) : null}
        </div>
        <Button type="button" variant="outline" className="rounded-full" onClick={refresh}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" /> Muat Ulang
        </Button>
      </div>

      {data ? <p className="text-xs text-muted-foreground">Data dibaca <time dateTime={data.fetchedAt}>{timestamp}</time></p> : null}
      {!current ? <div role="status" className="flex items-center gap-3 py-8"><Spinner /> Memuat data monitoring…</div> : null}
      {error ? <Alert variant="destructive" role="alert"><AlertTitle>Data monitoring gagal dimuat</AlertTitle><AlertDescription>{error.message}{error.status === 429 && error.retryAfterSeconds ? ` Coba lagi dalam ${error.retryAfterSeconds} detik.` : ""}</AlertDescription></Alert> : null}

      {payload?.kind === "summary" ? payload.data.activeBatch === null ? (
        <p>Belum ada batch.</p>
      ) : payload.data.stores.length === 0 ? (
        <p>Tidak ada artikel pada batch ini.</p>
      ) : (
        <Table>
          <TableHeader><TableRow><TableHead>Toko</TableHead><TableHead>Total Artikel</TableHead><TableHead>Selesai</TableHead><TableHead>Belum Feedback</TableHead><TableHead>Perlu Review</TableHead><TableHead>Progres</TableHead></TableRow></TableHeader>
          <TableBody>{payload.data.stores.map((store) => <TableRow key={store.storeCode}>
            <TableCell><Button type="button" variant="link" className="h-auto rounded-full p-0" onClick={() => navigate({ batch: payload.data.activeBatch ?? undefined, storeCode: store.storeCode, page: 1, articleId: null })}>{store.storeName.trim() ? `${store.storeName} (${store.storeCode})` : store.storeCode}</Button></TableCell>
            <TableCell>{store.total}</TableCell><TableCell>{store.done}</TableCell><TableCell>{store.pending}</TableCell><TableCell>{store.review}</TableCell><TableCell>{formatProgress(store.done, store.total)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      ) : null}

      {payload?.kind === "list" ? <div className="flex flex-col gap-3">
        <p>{payload.data.items[0]?.storeCode} • {batch}</p>
        <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ batch, storeCode: null, page: 1, articleId: null })}><ArrowLeftIcon data-icon="inline-start" aria-hidden="true" /> Kembali ke Ringkasan</Button>
        {payload.data.items.length ? <Table><TableHeader><TableRow><TableHead>SKU</TableHead><TableHead>Nama Artikel</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{payload.data.items.map((item) => <TableRow key={item.id}><TableCell><Button type="button" variant="link" className="h-auto rounded-full p-0" onClick={() => navigate({ ...selection, batch: batch ?? undefined, articleId: item.id })}>{item.sku}</Button></TableCell><TableCell>{item.skuName.trim() || "-"}</TableCell><TableCell>{ARTICLE_STATUS_LABELS[item.status]}</TableCell></TableRow>)}</TableBody></Table> : <p>Tidak ada artikel pada halaman ini.</p>}
        <div className="flex items-center gap-2"><Button type="button" variant="outline" className="rounded-full" disabled={selection.page <= 1} onClick={() => navigate({ ...selection, page: selection.page - 1 })}>Sebelumnya</Button><span>Halaman {selection.page}</span><Button type="button" variant="outline" className="rounded-full" disabled={selection.page * payload.data.pageSize >= payload.data.total || selection.page >= 100000} onClick={() => navigate({ ...selection, page: selection.page + 1 })}>Berikutnya</Button></div>
      </div> : null}

      {kind === "list" && !payload ? <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ batch, storeCode: null, page: 1, articleId: null })}>Kembali ke Ringkasan</Button> : null}
      {payload?.kind === "detail" ? <div className="flex flex-col gap-4"><ArticleDetail data={payload.data} onBack={() => navigate({ ...selection, articleId: null })} />{payload.data.feedback ? <FeedbackResult feedback={payload.data.feedback} articleStatus={payload.data.article.status} /> : <p>Belum ada feedback tersimpan.</p>}</div> : null}
      {kind === "detail" && !payload ? <Button type="button" variant="outline" className="w-fit rounded-full" onClick={() => navigate({ ...selection, articleId: null })}>Kembali ke Daftar</Button> : null}
    </section>
  )
}
