import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileSpreadsheetIcon,
  RotateCcwIcon,
  UploadIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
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
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  canConfirm,
  conflictingRows,
  displayPercent,
  invalidRows,
  isTerminalPhase,
  pageCount,
  parseSourcePreview,
  parseSourceReceipt,
  parseSourceStatus,
  phaseLabel,
  saveLabel,
  SOURCE_HEADERS,
  successMessage,
  type SourcePreview,
  type SourceRow,
  type SourceStatus,
} from "./api"

const PAGE_SIZE = 50
const POLL_INTERVAL_MS = 1_000
const POLL_MAX_BACKOFF_MS = 8_000
const CSV_EXTENSION = ".csv"

type UploadState =
  | { kind: "idle" }
  | { kind: "uploading"; percent: number | null }
  | { kind: "examining" }

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "committed"; inserted: number; skipped: number; batch: string }
  | { kind: "unconfirmed" }
  | { kind: "preview_changed"; message: string }
  | { kind: "failed"; error: SessionError }

function asSessionError(error: unknown, fallback: string): SessionError {
  if (error instanceof SessionError) return error
  if (error instanceof Error && error.name === "AbortError") {
    return new SessionError("ABORTED", 0, "Permintaan dibatalkan.")
  }
  return new SessionError("REQUEST_FAILED", 0, fallback)
}

function formatCount(value: number): string {
  return value.toLocaleString("id-ID")
}

function previewReplacedError(code: string | null | undefined): boolean {
  return code === "PREVIEW_CHANGED" || code === "PREVIEW_EXPIRED"
}

function DetailTable({
  rows,
  page,
  onPage,
}: {
  rows: SourceRow[]
  page: number
  onPage: (page: number) => void
}) {
  const totalPages = pageCount(rows.length, PAGE_SIZE)
  const safePage = Math.min(Math.max(1, page), totalPages)
  const visible = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const columns: DataTableColumn<SourceRow>[] = [
    {
      id: "rowNumber",
      header: () => <span className="block text-right">Baris</span>,
      cell: ({ row }) => (
        <span className="block text-right tabular-nums">
          {row.original.rowNumber}
        </span>
      ),
    },
    {
      id: "store",
      header: "Toko",
      cell: ({ row }) => (
        <span className="block min-w-40 whitespace-normal">
          {row.original.values[4]?.trim()
            ? `${row.original.values[5]?.trim() || "-"} (${row.original.values[4]})`
            : "-"}
        </span>
      ),
    },
    {
      id: "sku",
      header: "SKU",
      cell: ({ row }) => (
        <span className="block font-mono">{row.original.values[7] || "-"}</span>
      ),
    },
    {
      id: "incompleteDate",
      header: "Tanggal",
      cell: ({ row }) => (
        <span className="block whitespace-normal">
          {row.original.values[0] || "-"}
        </span>
      ),
    },
    {
      id: "reason",
      header: "Alasan",
      cell: ({ row }) => (
        <span className="block min-w-44 whitespace-normal">
          {row.original.reason || "-"}
        </span>
      ),
    },
    {
      id: "classification",
      header: "Status",
      cell: ({ row }) => (
        <Badge
          variant={
            row.original.classification === "fresh"
              ? "default"
              : row.original.classification === "duplicate"
                ? "secondary"
                : "destructive"
          }
        >
          {row.original.classification === "fresh"
            ? "Baru"
            : row.original.classification === "duplicate"
              ? "Sama"
              : "Tidak valid"}
        </Badge>
      ),
    },
    {
      id: "batch",
      header: "Batch lama",
      cell: ({ row }) => (
        <span className="block min-w-32 whitespace-normal text-muted-foreground">
          {row.original.batch?.trim() || "-"}
        </span>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        data={visible}
        columns={columns}
        getRowId={(row) => String(row.rowNumber)}
        caption="Detail baris data sumber"
      />
      <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
        <p className="text-sm text-muted-foreground">
          Halaman {safePage} dari {totalPages} ({formatCount(rows.length)} baris)
        </p>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={safePage <= 1}
            onClick={() => onPage(safePage - 1)}
          >
            <ChevronLeftIcon data-icon="inline-start" aria-hidden="true" />
            Sebelumnya
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={safePage >= totalPages}
            onClick={() => onPage(safePage + 1)}
          >
            Berikutnya
            <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  )
}

export default function SourceImportPanel() {
  const { sourceImportPreview, sourceImportConfirm, sourceImportStatus } = useAuth()
  const [file, setFile] = useState<File | null>(null)
  const [upload, setUpload] = useState<UploadState>({ kind: "idle" })
  const [preview, setPreview] = useState<SourcePreview | null>(null)
  const [previewError, setPreviewError] = useState<SessionError | null>(null)
  const [save, setSave] = useState<SaveState>({ kind: "idle" })
  const [status, setStatus] = useState<SourceStatus | null>(null)
  const [page, setPage] = useState(1)
  const [showInvalidOnly, setShowInvalidOnly] = useState(false)
  const [announcement, setAnnouncement] = useState("")

  const generationRef = useRef(0)
  const previewAbortRef = useRef<AbortController | null>(null)
  const confirmAbortRef = useRef<AbortController | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollBackoffRef = useRef(POLL_INTERVAL_MS)
  const toastOnceRef = useRef<Set<string>>(new Set())
  const saveRef = useRef<SaveState>({ kind: "idle" })
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    saveRef.current = save
  }, [save])

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const abortPreview = useCallback(() => {
    previewAbortRef.current?.abort()
    previewAbortRef.current = null
  }, [])

  useEffect(() => {
    return () => {
      stopPolling()
      abortPreview()
      confirmAbortRef.current?.abort()
      confirmAbortRef.current = null
    }
  }, [abortPreview, stopPolling])

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  const resetPreviewState = useCallback(() => {
    stopPolling()
    abortPreview()
    confirmAbortRef.current?.abort()
    confirmAbortRef.current = null
    setPreview(null)
    setPreviewError(null)
    setSave({ kind: "idle" })
    setStatus(null)
    setPage(1)
    setShowInvalidOnly(false)
    setUpload({ kind: "idle" })
    setAnnouncement("")
  }, [abortPreview, stopPolling])

  const handleSelectFile = useCallback(
    (next: File | null) => {
      generationRef.current += 1
      resetPreviewState()
      setFile(next)
    },
    [resetPreviewState]
  )

  const runPreview = useCallback(async () => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith(CSV_EXTENSION)) {
      setPreviewError(
        new SessionError("INVALID_REQUEST", 400, "Pilih file berformat .csv UTF-8.")
      )
      return
    }

    generationRef.current += 1
    const generation = generationRef.current
    abortPreview()
    const controller = new AbortController()
    previewAbortRef.current = controller
    setPreview(null)
    setPreviewError(null)
    setSave({ kind: "idle" })
    setStatus(null)
    setPage(1)
    setShowInvalidOnly(false)
    setUpload({ kind: "uploading", percent: null })

    try {
      const value = await sourceImportPreview(
        file,
        (percent) => {
          if (generation !== generationRef.current) return
          setUpload(
            percent >= 100 ? { kind: "examining" } : { kind: "uploading", percent }
          )
        },
        controller.signal
      )
      if (generation !== generationRef.current) return
      setUpload({ kind: "examining" })
      const parsed = parseSourcePreview(value)
      if (generation !== generationRef.current) return
      setPreview(parsed)
      setUpload({ kind: "idle" })
      setAnnouncement(
        `Preview selesai. ${formatCount(parsed.total)} baris, ${formatCount(parsed.fresh)} data baru, ${formatCount(parsed.duplicate)} data sama, ${formatCount(parsed.invalid)} tidak valid.`
      )
    } catch (error) {
      if (generation !== generationRef.current) return
      const sessionError = asSessionError(error, "Preview data sumber gagal dimuat.")
      if (sessionError.name === "AbortError" || sessionError.code === "ABORTED") return
      setUpload({ kind: "idle" })
      setPreviewError(sessionError)
    } finally {
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }, [abortPreview, file, sourceImportPreview])

  const applyStatus = useCallback(
    (next: SourceStatus, operationKey: string | null) => {
      // A resolved success must never be downgraded by a late status response.
      if (saveRef.current.kind === "committed") return
      setStatus(next)
      if (next.receipt) {
        const receipt = next.receipt
        const committed: SaveState = {
          kind: "committed",
          inserted: receipt.inserted,
          skipped: receipt.skipped,
          batch: receipt.batch,
        }
        // Update the ref now so no in-flight status response can downgrade it.
        saveRef.current = committed
        setSave(committed)
        const message = successMessage(receipt)
        setAnnouncement(message)
        if (operationKey && !toastOnceRef.current.has(operationKey)) {
          toastOnceRef.current.add(operationKey)
          toast.success(message)
        }
      } else if (next.phase === "unconfirmed") {
        setSave({ kind: "unconfirmed" })
        setAnnouncement(
          "Hasil simpan belum pasti. Periksa status operasi sebelum mencoba lagi."
        )
      }
    },
    []
  )

  const pollRef = useRef<(previewId: string, generation: number) => void>(() => {})

  const poll = useCallback(
    async (previewId: string, generation: number) => {
      if (generation !== generationRef.current) return
      try {
        const value = await sourceImportStatus(previewId)
        if (generation !== generationRef.current) return
        pollBackoffRef.current = POLL_INTERVAL_MS
        const next = parseSourceStatus(value)
        applyStatus(next, previewId)
        // Terminal for polling: verified save, an already-resolved uncertain outcome
        // (its operation stays RESERVING forever, so polling it would spin), or a
        // replaced preview.
        if (
          saveRef.current.kind === "committed" ||
          saveRef.current.kind === "unconfirmed" ||
          saveRef.current.kind === "preview_changed" ||
          isTerminalPhase(next.phase)
        ) {
          stopPolling()
          return
        }
      } catch (error) {
        if (generation !== generationRef.current) return
        const sessionError = asSessionError(error, "Status operasi gagal diperiksa.")
        if (sessionError.name === "AbortError" || sessionError.code === "ABORTED") return

        // Never overwrite a resolved outcome (success, unconfirmed, preview replaced).
        const resolved =
          saveRef.current.kind === "committed" ||
          saveRef.current.kind === "unconfirmed" ||
          saveRef.current.kind === "preview_changed"
        if (resolved) {
          stopPolling()
          return
        }

        // A dropped connection keeps checking the same operation; never re-post confirm.
        if (
          sessionError.code === "NETWORK_ERROR" ||
          sessionError.code === "TIMEOUT"
        ) {
          setSave({ kind: "saving" })
          setAnnouncement(
            "Koneksi terputus. Memeriksa ulang status operasi yang sama."
          )
          pollBackoffRef.current = Math.min(
            POLL_MAX_BACKOFF_MS,
            pollBackoffRef.current * 2
          )
        } else {
          setSave({ kind: "failed", error: sessionError })
          setAnnouncement(sessionError.message)
          stopPolling()
          return
        }
      }
      pollTimerRef.current = setTimeout(() => {
        pollRef.current(previewId, generation)
      }, pollBackoffRef.current)
    },
    [applyStatus, sourceImportStatus, stopPolling]
  )

  useEffect(() => {
    pollRef.current = (previewId, generation) => {
      void poll(previewId, generation)
    }
  }, [poll])

  const handleConfirm = useCallback(async () => {
    const blocked =
      save.kind === "saving" ||
      save.kind === "committed" ||
      save.kind === "unconfirmed" ||
      save.kind === "preview_changed"
    if (!preview || !preview.canConfirm || !canConfirm(preview, blocked)) return

    generationRef.current += 1
    const generation = generationRef.current
    stopPolling()
    confirmAbortRef.current?.abort()
    const controller = new AbortController()
    confirmAbortRef.current = controller
    setSave({ kind: "saving" })
    setStatus({
      completedSteps: 0,
      totalSteps: 4,
      phase: "queued",
      receipt: null,
    })
    setAnnouncement("Menyimpan data. Menunggu status operasi.")
    // Progress comes from the status route, never from splitting the append.
    pollBackoffRef.current = POLL_INTERVAL_MS
    void poll(preview.previewId, generation)

    try {
      const value = await sourceImportConfirm(preview.previewId, controller.signal)
      if (generation !== generationRef.current) return
      stopPolling()
      const receipt = parseSourceReceipt(value)
      const committed: SaveState = {
        kind: "committed",
        inserted: receipt.inserted,
        skipped: receipt.skipped,
        batch: receipt.batch,
      }
      saveRef.current = committed
      setSave(committed)
      setStatus({
        completedSteps: 4,
        totalSteps: 4,
        phase: "committed",
        receipt,
      })
      const message = successMessage(receipt)
      setAnnouncement(message)
      if (!toastOnceRef.current.has(preview.previewId)) {
        toastOnceRef.current.add(preview.previewId)
        toast.success(message)
      }
    } catch (error) {
      if (generation !== generationRef.current) return
      const sessionError = asSessionError(error, "Simpan data sumber gagal.")
      if (sessionError.name === "AbortError" || sessionError.code === "ABORTED") return

      // A lost connection never re-posts confirm; poll the same operation instead.
      if (sessionError.code === "NETWORK_ERROR" || sessionError.code === "TIMEOUT") {
        setSave({ kind: "saving" })
        setAnnouncement("Koneksi terputus. Memeriksa status operasi yang sama.")
        pollBackoffRef.current = POLL_INTERVAL_MS
        void poll(preview.previewId, generation)
        return
      }

      if (previewReplacedError(sessionError.code)) {
        stopPolling()
        setSave({ kind: "preview_changed", message: sessionError.message })
        setAnnouncement(
          "Preview sudah berubah atau kedaluwarsa. Silakan lihat preview ulang."
        )
        return
      }

      if (sessionError.code === "WRITE_UNCONFIRMED") {
        setSave({ kind: "unconfirmed" })
        setAnnouncement(
          "Hasil simpan belum pasti. Periksa status operasi sebelum mencoba lagi."
        )
        void poll(preview.previewId, generation)
        return
      }

      stopPolling()
      setSave({ kind: "failed", error: sessionError })
      setAnnouncement(sessionError.message)
    } finally {
      if (confirmAbortRef.current === controller) confirmAbortRef.current = null
    }
  }, [poll, preview, save.kind, sourceImportConfirm, stopPolling])

  const busy = upload.kind !== "idle" || save.kind === "saving"
  const saving = save.kind === "saving"
  // Keep the save button disabled once an outcome exists, and whenever the preview
  // itself blocks confirmation (invalid rows or historyIssues).
  const saveSettled =
    save.kind === "committed" ||
    save.kind === "unconfirmed" ||
    save.kind === "preview_changed"
  const confirmDisabled =
    !preview || !preview.canConfirm || !canConfirm(preview, busy || saveSettled)
  const percent = status ? displayPercent(status) : 0
  const previewSummary = useMemo(() => {
    if (!preview) return null
    return {
      total: preview.total,
      fresh: preview.fresh,
      duplicate: preview.duplicate,
      invalid: preview.invalid,
    }
  }, [preview])

  const invalid = preview ? invalidRows(preview) : []
  const conflicting = preview ? conflictingRows(preview) : []
  const detailRows = showInvalidOnly ? invalid : (preview?.rows ?? [])
  const noneToSave = preview !== null && preview.fresh === 0 && preview.invalid === 0

  return (
    <section
      className="flex min-w-0 flex-col gap-4"
      aria-labelledby="source-import-heading"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <h1
            id="source-import-heading"
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Upload Data Sumber
          </h1>
          <p className="text-sm text-muted-foreground">
            Unggah file CSV UTF-8 data sumber, periksa preview, lalu simpan baris
            baru ke Sheets.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Pilih File</CardTitle>
          <CardDescription>
            File .csv UTF-8 dengan 12 kolom sumber. Ganti file untuk membatalkan
            preview sebelumnya.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-3 sm:max-w-md">
            <Field>
              <FieldLabel htmlFor="source-import-file">File CSV UTF-8</FieldLabel>
              <Input
                id="source-import-file"
                type="file"
                accept=".csv,text/csv"
                disabled={busy}
                onChange={(event) => handleSelectFile(event.target.files?.[0] ?? null)}
              />
              <FieldDescription>
                {file ? file.name : "Belum ada file dipilih."}
              </FieldDescription>
            </Field>
          </FieldGroup>

          <div className="flex flex-wrap gap-2">
            <Button type="button" className="rounded-full" disabled={busy || !file} onClick={() => void runPreview()}>
              <UploadIcon data-icon="inline-start" aria-hidden="true" />
              Lihat preview
            </Button>
            <a className={buttonVariants({ variant: "outline", className: "rounded-full" })} href={`${import.meta.env.BASE_URL}template-sumber.csv`} download>
              Unduh template CSV
            </a>
          </div>

          {upload.kind === "uploading" ? (
            <div role="status" aria-live="polite" className="flex flex-col gap-2">
              <span className="text-sm text-muted-foreground">
                {upload.percent === null
                  ? "Mengunggah file…"
                  : `Mengunggah ${upload.percent}%`}
              </span>
              <Progress value={upload.percent ?? null} />
            </div>
          ) : null}

          {upload.kind === "examining" ? (
            <div role="status" aria-live="polite" className="flex items-center gap-3">
              <Spinner />
              <span className="text-sm text-muted-foreground">
                Memeriksa file…
              </span>
            </div>
          ) : null}

          {previewError ? (
            <Alert variant="destructive">
              <AlertCircleIcon aria-hidden="true" />
              <AlertTitle>Preview gagal dimuat</AlertTitle>
              <AlertDescription>
                {previewError.message}
                {previewError.retryAfterSeconds
                  ? ` Coba lagi dalam ${previewError.retryAfterSeconds} detik.`
                  : ""}
              </AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {preview && previewSummary ? (
        <Card>
          <CardHeader>
            <CardTitle>Ringkasan Preview</CardTitle>
            <CardDescription>Batch tujuan: {preview.batch}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Total baris</dt>
                <dd>
                  <Badge variant="outline">{formatCount(previewSummary.total)}</Badge>
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Data baru</dt>
                <dd>
                  <Badge>{formatCount(previewSummary.fresh)}</Badge>
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">
                  Data sama (dilewati)
                </dt>
                <dd>
                  <Badge variant="secondary">
                    {formatCount(previewSummary.duplicate)}
                  </Badge>
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs text-muted-foreground">Tidak valid</dt>
                <dd>
                  <Badge
                    variant={previewSummary.invalid > 0 ? "destructive" : "outline"}
                  >
                    {formatCount(previewSummary.invalid)}
                  </Badge>
                </dd>
              </div>
            </dl>

            <Separator />

            {preview.historyIssues.length > 0 ? (
              <Alert variant="destructive">
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>Riwayat Key D bermasalah</AlertTitle>
                <AlertDescription>
                  <ul className="flex list-disc flex-col gap-1 pl-4">
                    {preview.historyIssues.map((issue, index) => (
                      <li key={`${issue.code}-${issue.rowNumber ?? "x"}-${index}`}>
                        {issue.rowNumber !== null
                          ? `Baris ${issue.rowNumber}: `
                          : ""}
                        {issue.reason}
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}

            {invalid.length > 0 ? (
              <Alert variant="destructive">
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {formatCount(invalid.length)} baris perlu diperbaiki
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-3">
                  <p>
                    Perbaiki baris dan kolom berikut, lalu unggah ulang file. Tombol
                    simpan dinonaktifkan sampai file bersih.
                  </p>
                  <ul className="flex list-disc flex-col gap-1 pl-4">
                    {invalid.slice(0, 10).map((row) => (
                      <li key={row.rowNumber}>
                        Baris {row.rowNumber}:{" "}
                        {row.issues
                          .map((issue) => `${issue.column} (${issue.reason})`)
                          .join(", ") || "Nilai tidak valid"}
                      </li>
                    ))}
                    {invalid.length > 10 ? (
                      <li>Dan {formatCount(invalid.length - 10)} baris lainnya.</li>
                    ) : null}
                  </ul>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => setShowInvalidOnly((value) => !value)}
                    >
                      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                      {showInvalidOnly ? "Tampilkan semua baris" : "Hanya baris tidak valid"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => void runPreview()}
                    >
                      <UploadIcon data-icon="inline-start" aria-hidden="true" />
                      Unggah ulang
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : null}

            {conflicting.length > 0 ? (
              <Alert>
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>Key D sama dengan isi berbeda</AlertTitle>
                <AlertDescription>
                  {formatCount(conflicting.length)} baris memakai Key D yang sudah
                  ada tetapi isinya berbeda. Periksa baris tersebut sebelum menyimpan.
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                {preview.canConfirm
                  ? `${formatCount(preview.fresh)} baris siap disimpan.`
                  : "Simpan dinonaktifkan sampai tidak ada baris tidak valid."}
              </p>
              <Button
                type="button"
                className="rounded-full"
                disabled={confirmDisabled}
                onClick={() => void handleConfirm()}
              >
                {saving ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <FileSpreadsheetIcon data-icon="inline-start" aria-hidden="true" />
                )}
                {saveLabel(preview.fresh)}
              </Button>
            </div>

            {noneToSave ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Semua kejadian sudah ada.</EmptyTitle>
                  <EmptyDescription>
                    Tidak ada yang perlu disimpan.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="max-h-96 overflow-auto focus-visible:outline-2 focus-visible:outline-ring" role="region" aria-label="Detail baris preview" tabIndex={0}>
                <DetailTable rows={detailRows} page={page} onPage={setPage} />
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {saving || status ? (
        <Card>
          <CardHeader>
            <CardTitle>Progress Simpan</CardTitle>
            <CardDescription>
              {status ? phaseLabel(status.phase) : "Menunggu"}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Progress
              value={percent}
              aria-label="Persentase tahap simpan"
              aria-valuetext={
                status
                  ? `${percent}%, ${phaseLabel(status.phase)}`
                  : "Menunggu"
              }
            >
              <ProgressLabel>
                {status ? phaseLabel(status.phase) : "Menunggu"}
              </ProgressLabel>
              <ProgressValue />
            </Progress>
            <p className="text-sm text-muted-foreground">
              {status
                ? `Tahap ${Math.min(status.completedSteps, 4)} dari 4`
                : "Menghubungi layanan…"}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {save.kind === "committed" ? (
        <Alert>
          <AlertTitle>Upload berhasil</AlertTitle>
          <AlertDescription className="flex flex-col gap-1">
            <p>
              {formatCount(save.inserted)} data baru disimpan,{" "}
              {formatCount(save.skipped)} data sama dilewati.
            </p>
            <p className="text-muted-foreground">Batch: {save.batch}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {save.kind === "unconfirmed" ? (
        <Alert>
          <AlertTitle>Hasil belum pasti</AlertTitle>
          <AlertDescription>
            Server belum dapat memastikan apakah data sudah tertulis. Periksa status
            operasi sebelum mencoba lagi; jangan kirim ulang secara otomatis.
          </AlertDescription>
        </Alert>
      ) : null}

      {save.kind === "preview_changed" ? (
        <Alert variant="destructive">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>Preview perlu diperbarui</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <p>{save.message}</p>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() => void runPreview()}
              >
                <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                Preview ulang
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {save.kind === "failed" ? (
        <Alert variant="destructive">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>Simpan gagal</AlertTitle>
          <AlertDescription>
            {save.error.message}
            {save.error.retryAfterSeconds
              ? ` Coba lagi dalam ${save.error.retryAfterSeconds} detik.`
              : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      {preview ? (
        <p className="text-xs text-muted-foreground">
          Kolom sumber: {SOURCE_HEADERS.join(", ")}.
        </p>
      ) : null}
    </section>
  )
}
