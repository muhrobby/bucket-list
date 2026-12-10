import { useCallback, useEffect, useRef, useState } from "react"
import {
  DownloadIcon,
  FileSpreadsheetIcon,
  SearchCheckIcon,
  UploadIcon,
} from "lucide-react"
import { useAuth } from "@/auth/auth-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { DataTable, type DataTableColumn } from "@/components/ui/data-table"
import {
  downloadFeedbackBlob,
  importUiPolicy,
  parseExportFile,
  parseImportPreview,
  parseImportReceipt,
  parseImportStatus,
  type ExportFile,
  type ImportPreview,
  type ImportPreviewArticle,
  type ImportUiState,
} from "./import-api"

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const POINTER_PREFIX = "bucket-list:v1:feedback-export:"
const AMBIGUITY_PREFIX = "bucket-list:v1:feedback-import-uncertain:"
// ponytail: latest export only; add export history after approved multi-export need.

const previewColumns: DataTableColumn<ImportPreviewArticle>[] = [
  {
    accessorKey: "id",
    header: "ID Artikel",
    cell: ({ row }) => <span className="font-mono">{row.original.id}</span>,
  },
  { accessorKey: "sku", header: "SKU" },
  { accessorKey: "batch", header: "Batch" },
]

type ExportPointer = { exportId: string; expiresAt: number }

function readPointer(key: string): ExportPointer | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null")
    if (
      value &&
      typeof value === "object" &&
      typeof (value as ExportPointer).exportId === "string" &&
      typeof (value as ExportPointer).expiresAt === "number"
    )
      return value as ExportPointer
  } catch {
    // Invalid or unavailable session storage has no trusted export pointer.
  }
  return null
}

export function FeedbackImportDialog({
  q,
  batch,
  identityKey,
  onCommitted,
  onAmbiguityChange,
}: {
  q: string
  batch: string
  identityKey: string
  onCommitted: () => void
  onAmbiguityChange: (busy: boolean, articleIds: string[]) => void
}) {
  const { feedbackFile, feedbackFileStatus } = useAuth()
  const storageKey = `${POINTER_PREFIX}${identityKey}`
  const ambiguityKey = `${AMBIGUITY_PREFIX}${identityKey}`
  const pointerRef = useRef<ExportPointer | null>(null)
  const generationRef = useRef(0)
  const flightRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const previewHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<ImportUiState>(() => {
    try {
      return sessionStorage.getItem(ambiguityKey) === "1" ? "uncertain" : "idle"
    } catch {
      return "idle"
    }
  })
  const [exported, setExported] = useState<ExportFile | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [correction, setCorrection] = useState<Blob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const setLock = useCallback(
    (locked: boolean, ids: string[] = []) => {
      onAmbiguityChange(locked, ids)
      try {
        if (locked) sessionStorage.setItem(ambiguityKey, "1")
        else sessionStorage.removeItem(ambiguityKey)
      } catch {
        // Parent memory lock remains active for this mounted session.
      }
    },
    [ambiguityKey, onAmbiguityChange]
  )

  useEffect(() => {
    pointerRef.current = readPointer(storageKey)
    let restoredUncertain = false
    try {
      restoredUncertain = sessionStorage.getItem(ambiguityKey) === "1"
    } catch {
      /* storage unavailable */
    }
    if (restoredUncertain) {
      const pointer = pointerRef.current
      if (pointer && pointer.expiresAt > Date.now()) {
        void feedbackFileStatus(pointer.exportId)
          .then((raw) => {
            const status = parseImportStatus(raw, pointer.exportId)
            if (status.state === "COMMITTED") {
              setLock(false)
              onCommitted()
            }
          })
          .catch(() => {})
      }
    }
    return () => {
      generationRef.current += 1
    }
  }, [ambiguityKey, feedbackFileStatus, onCommitted, setLock, storageKey])

  useEffect(() => {
    if (preview && state === "preview") previewHeadingRef.current?.focus()
  }, [preview, state])

  const run = async (action: () => Promise<void>) => {
    if (flightRef.current) return
    flightRef.current = true
    setBusy(true)
    try {
      await action()
    } finally {
      flightRef.current = false
      setBusy(false)
    }
  }

  const exportPending = () =>
    run(async () => {
      if (
        (state === "preview" ||
          state === "confirming" ||
          state === "uncertain") &&
        !window.confirm(
          "Export baru mengganti file export terakhir. Lanjutkan?"
        )
      )
        return
      const generation = ++generationRef.current
      setError(null)
      setState("exporting")
      try {
        const result = parseExportFile(
          await feedbackFile("/feedback-exports", { q, batch })
        )
        if (generation !== generationRef.current) return
        const next = { exportId: result.exportId, expiresAt: result.expiresAt }
        pointerRef.current = next
        try {
          sessionStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          /* in-memory pointer still works */
        }
        setExported(result)
        setFile(null)
        setPreview(null)
        setCorrection(null)
        setState("ready")
        try {
          downloadFeedbackBlob(result.blob, result.exportId)
        } catch {
          setError(
            "Export berhasil dibuat. Unduh file melalui tombol Unduh Template Lagi."
          )
        }
      } catch (caught) {
        if (generation !== generationRef.current) return
        setError(caught instanceof Error ? caught.message : "Export gagal.")
        setState("idle")
      }
    })

  const upload = () =>
    run(async () => {
      const pointer = pointerRef.current
      if (!pointer || pointer.expiresAt <= Date.now() || !file) {
        setError(
          "Pilih file XLSX dan pastikan ID export terakhir belum kedaluwarsa."
        )
        fileInputRef.current?.focus()
        return
      }
      const generation = ++generationRef.current
      setError(null)
      setPreview(null)
      setState("validating")
      try {
        const result = await feedbackFile(
          `/feedback-exports/${pointer.exportId}/validate`,
          file
        )
        if (generation !== generationRef.current) return
        if (result.status === 422 && result.blob) {
          setCorrection(result.blob)
          setState(importUiPolicy("validating", "VALIDATION_REJECTED"))
          try {
            downloadFeedbackBlob(result.blob, pointer.exportId)
          } catch {
            /* fallback button remains available */
          }
          setError("Seluruh file ditolak. Belum ada feedback disimpan.")
          return
        }
        const next = parseImportPreview(result.value, pointer.exportId)
        setCorrection(null)
        setPreview(next)
        setState(importUiPolicy("validating", "VALIDATION_OK"))
      } catch (caught) {
        if (generation !== generationRef.current) return
        setError(
          caught instanceof Error ? caught.message : "Validasi file gagal."
        )
        setState("ready")
      }
    })

  const confirm = () =>
    run(async () => {
      const pointer = pointerRef.current
      const currentPreview = preview
      if (!pointer || !currentPreview || state !== "preview") return
      const generation = ++generationRef.current
      const articleIds = currentPreview.articles.map((article) => article.id)
      setError(null)
      setState(importUiPolicy("preview", "CONFIRM_STARTED"))
      setLock(true, articleIds)
      try {
        const result = await feedbackFile(
          `/feedback-exports/${pointer.exportId}/confirm`,
          {
            previewId: currentPreview.previewId,
          }
        )
        if (generation !== generationRef.current) return
        if (result.status === 422 && result.blob) {
          setCorrection(result.blob)
          setState(importUiPolicy("confirming", "CONFIRM_REJECTED"))
          setLock(false, articleIds)
          try {
            downloadFeedbackBlob(result.blob, pointer.exportId)
          } catch {
            /* fallback button remains available */
          }
          setError(
            "Seluruh file ditolak saat pemeriksaan ulang. Belum ada feedback disimpan."
          )
          return
        }
        parseImportReceipt(result.value, pointer.exportId)
        setState(importUiPolicy("confirming", "CONFIRM_OK"))
        setLock(false, articleIds)
        setPreview(null)
        onCommitted()
      } catch (caught) {
        if (generation !== generationRef.current) return
        setState(importUiPolicy("confirming", "CONFIRM_UNCERTAIN"))
        setLock(true, articleIds)
        setError(
          caught instanceof Error
            ? caught.message
            : "Hasil belum terkonfirmasi. Jangan upload atau kirim ulang. Periksa hasil atau hubungi operator."
        )
      }
    })

  const checkStatus = () =>
    run(async () => {
      const pointer = pointerRef.current
      if (!pointer) {
        setError(
          "ID export tidak tersedia. Hubungi operator sebelum mencoba ulang."
        )
        return
      }
      try {
        const status = parseImportStatus(
          await feedbackFileStatus(pointer.exportId),
          pointer.exportId
        )
        if (status.state === "COMMITTED") {
          setState(importUiPolicy(state, "STATUS_COMMITTED"))
          setLock(false, preview?.articles.map((article) => article.id) ?? [])
          setPreview(null)
          onCommitted()
        } else {
          setState(importUiPolicy(state, "STATUS_OTHER"))
          setError(
            "Status belum membuktikan commit. Lock tetap aktif; hubungi operator."
          )
        }
      } catch (caught) {
        setState("uncertain")
        setError(
          caught instanceof Error
            ? caught.message
            : "Status belum dapat diperiksa."
        )
      }
    })

  const chooseFile = (selected: File | null) => {
    setFile(selected)
    setPreview(null)
    setCorrection(null)
    setError(null)
    if (state !== "uncertain" && state !== "committed")
      setState(selected ? "ready" : "idle")
  }

  const canClose = !busy && state !== "confirming"

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!canClose && !next) return
        setOpen(next)
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" variant="outline" className="rounded-full" />
        }
      >
        <FileSpreadsheetIcon data-icon="inline-start" aria-hidden="true" />
        Feedback via Excel
      </DialogTrigger>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl"
        showCloseButton={canClose}
      >
        <DialogHeader>
          <DialogTitle>Feedback via Excel</DialogTitle>
          <DialogDescription>
            Isi seluruh artikel pada template. Satu kesalahan akan menolak
            seluruh file.
          </DialogDescription>
        </DialogHeader>

        {state === "uncertain" ? (
          <Alert variant="destructive" role="alert" aria-live="assertive">
            <AlertTitle>Hasil belum terkonfirmasi</AlertTitle>
            <AlertDescription className="flex flex-col gap-3">
              <p>
                Jangan upload atau kirim ulang. Periksa hasil atau hubungi
                operator.
              </p>
              <Button
                type="button"
                variant="outline"
                className="w-fit rounded-full"
                disabled={busy}
                onClick={() => void checkStatus()}
              >
                {busy ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <SearchCheckIcon
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                )}
                Periksa Hasil
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <p className="text-sm text-muted-foreground">
          Export otomatis mengambil hingga 100 artikel PENDING pertama (maks. 500
          baris sumber) yang cocok dengan pencarian/batch aktif. Jika masih ada
          sisa, export kembali setelah file ini selesai disimpan.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="rounded-full"
            disabled={busy || state === "uncertain"}
            onClick={() => void exportPending()}
          >
            {busy && state === "exporting" ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <DownloadIcon data-icon="inline-start" aria-hidden="true" />
            )}
            Export Artikel Pending
          </Button>
          {exported ? (
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={busy}
              onClick={() =>
                downloadFeedbackBlob(exported.blob, exported.exportId)
              }
            >
              Unduh Template Lagi
            </Button>
          ) : null}
        </div>
        {exported && exported.articleCount !== null && exported.totalPendingCount !== null && exported.totalPendingCount > exported.articleCount ? (
          <Alert role="status" aria-live="polite">
            <AlertTitle>Sebagian artikel PENDING diekspor</AlertTitle>
            <AlertDescription>
              File ini berisi {exported.articleCount} dari {exported.totalPendingCount} artikel PENDING. Sisa {exported.totalPendingCount - exported.articleCount} artikel dapat diekspor kembali setelah file ini selesai disimpan.
            </AlertDescription>
          </Alert>
        ) : null}

        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="feedback-import-file">
              Upload file export terakhir
            </FieldLabel>
            <Input
              ref={fileInputRef}
              id="feedback-import-file"
              type="file"
              accept={`.xlsx,${XLSX_MIME}`}
              disabled={busy || state === "uncertain"}
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0] ?? null
                if (
                  selected &&
                  (!selected.name.toLowerCase().endsWith(".xlsx") ||
                    selected.size > 2 * 1024 * 1024)
                ) {
                  chooseFile(null)
                  event.currentTarget.value = ""
                  setError("Pilih file .xlsx dengan ukuran maksimal 2 MiB.")
                  fileInputRef.current?.focus()
                  return
                }
                chooseFile(selected)
              }}
            />
          </Field>
        </FieldGroup>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="rounded-full"
            disabled={busy || !file || state === "uncertain"}
            onClick={() => void upload()}
          >
            {busy && state === "validating" ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <UploadIcon data-icon="inline-start" aria-hidden="true" />
            )}
            Validasi Upload
          </Button>
          {correction ? (
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              onClick={() =>
                pointerRef.current &&
                downloadFeedbackBlob(correction, pointerRef.current.exportId)
              }
            >
              <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              Unduh File Koreksi
            </Button>
          ) : null}
        </div>

        {error ? (
          <Alert variant="destructive" role="alert" aria-live="assertive">
            <AlertTitle>Proses file feedback</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {state === "committed" ? (
          <Alert role="status" aria-live="polite">
            <AlertTitle>Feedback berhasil disimpan</AlertTitle>
            <AlertDescription>
              Server mengonfirmasi seluruh artikel tersimpan.
            </AlertDescription>
          </Alert>
        ) : null}

        {preview ? (
          <section
            className="flex flex-col gap-3"
            aria-labelledby="feedback-import-preview"
          >
            <h3
              id="feedback-import-preview"
              ref={previewHeadingRef}
              tabIndex={-1}
              className="font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Preview {preview.articleCount} artikel
            </h3>
            <p className="text-sm text-muted-foreground">
              Semua feedback disimpan bersama dalam satu proses. Pastikan daftar
              sudah benar.
            </p>
            <div className="min-w-0 rounded-md border [&>[data-slot=table-container]]:max-h-64 [&>[data-slot=table-container]]:overflow-auto">
              <DataTable
                data={preview.articles}
                columns={previewColumns}
                getRowId={(article) => article.id}
                caption={`Preview ${preview.articleCount} artikel`}
              />
            </div>
            <Button
              type="button"
              className="w-fit rounded-full"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy && state === "confirming" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Simpan Semua Feedback
            </Button>
          </section>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
