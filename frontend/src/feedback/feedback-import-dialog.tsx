import { useCallback, useEffect, useRef, useState } from "react"
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  SearchCheckIcon,
  UploadIcon,
} from "lucide-react"
import { useAuth } from "@/auth/auth-provider"
import type { StoragePort } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DataTable, type DataTableColumn } from "@/components/ui/data-table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  clearStoredOperation,
  downloadProgressiveBlob,
  importUiPolicy,
  isConfirmUnlockableError,
  isStoredOperationLocked,
  parseImportPreview,
  parseImportReceipt,
  parseProgressivePackage,
  parseProgressiveReceipt,
  parseProgressiveValidateResult,
  recoverStoredOperation,
  writeStoredOperation,
  type ImportPreview,
  type ImportPreviewArticle,
  type ImportUiState,
  type ProgressiveCommitted,
  type ProgressiveNoWrite,
  type ProgressivePackageFile,
  type ProgressivePreview,
  type ProgressiveRoundCounts,
  type StoredImportOperation,
} from "./import-api"

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

const previewColumns: DataTableColumn<ImportPreviewArticle>[] = [
  {
    accessorKey: "id",
    header: "ID Artikel",
    cell: ({ row }) => <span className="font-mono">{row.original.id}</span>,
  },
  { accessorKey: "sku", header: "SKU" },
  { accessorKey: "batch", header: "Batch" },
]

function getSessionStorage(): StoragePort | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function RoundCountsBreakdown({ counts }: { counts: ProgressiveRoundCounts }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Badge variant="default">Siap disimpan: {counts.readyCount}</Badge>
        <Badge variant="secondary">Belum diisi: {counts.blankCount}</Badge>
        <Badge variant={counts.invalidCount > 0 ? "destructive" : "secondary"}>
          Perlu diperbaiki: {counts.invalidCount}
        </Badge>
        <Badge variant="secondary">
          Putaran berikutnya: {counts.deferredCount}
        </Badge>
        <Badge variant="outline">Dikeluarkan: {counts.skippedCount}</Badge>
      </div>
      {counts.operatorCount > 0 ? (
        <Alert role="status" aria-live="polite">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>Petunjuk operator</AlertTitle>
          <AlertDescription>
            {counts.operatorCount} artikel tidak dapat diproses otomatis dan
            dikeluarkan untuk ditangani operator.
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  )
}

export type FeedbackImportDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  identityKey: string
  onCommitted: () => void
  onAmbiguityChange: (busy: boolean, articleIds: string[]) => void
}

export function FeedbackImportDialog({
  open,
  onOpenChange,
  identityKey,
  onCommitted,
  onAmbiguityChange,
}: FeedbackImportDialogProps) {
  const { feedbackFile, feedbackFileStatus, progressiveFeedbackFile } =
    useAuth()

  const generationRef = useRef(0)
  const flightRef = useRef(false)
  const uncertainOperationRef = useRef<StoredImportOperation | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const previewHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const [state, setState] = useState<ImportUiState>(() =>
    isStoredOperationLocked(getSessionStorage(), identityKey)
      ? "uncertain"
      : "idle"
  )
  const [exported, setExported] = useState<ProgressivePackageFile | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ProgressivePreview | null>(null)
  const [legacyPreview, setLegacyPreview] = useState<ImportPreview | null>(null)
  const [structureCorrection, setStructureCorrection] = useState<{
    blob: Blob
    filename: string
  } | null>(null)
  const [committedReceipt, setCommittedReceipt] =
    useState<ProgressiveCommitted | null>(null)
  const [legacyCommittedCount, setLegacyCommittedCount] = useState<
    number | null
  >(null)
  const [noWriteResult, setNoWriteResult] =
    useState<ProgressiveNoWrite | null>(null)
  const [continuationId, setContinuationId] = useState<string | null>(null)
  const [continuationFile, setContinuationFile] =
    useState<ProgressivePackageFile | null>(null)
  const [downloadingContinuation, setDownloadingContinuation] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const resetFileInput = useCallback(() => {
    setFile(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }, [])

  const applyRecoveryOutcome = useCallback(
    (
      outcome: Awaited<ReturnType<typeof recoverStoredOperation>>,
      articleIds: string[] = []
    ) => {
      if (outcome.kind === "none") return
      if (outcome.kind === "progressive_committed") {
        uncertainOperationRef.current = null
        setCommittedReceipt(outcome.receipt)
        setLegacyCommittedCount(null)
        setNoWriteResult(null)
        setContinuationId(outcome.receipt.correctionId)
        setContinuationFile(null)
        setDownloadError(null)
        setPreview(null)
        setLegacyPreview(null)
        setError(null)
        setState("committed")
        onAmbiguityChange(false, articleIds)
        onCommitted()
        return
      }
      if (outcome.kind === "legacy_committed") {
        uncertainOperationRef.current = null
        setCommittedReceipt(null)
        setLegacyCommittedCount(outcome.committedCount)
        setNoWriteResult(null)
        setContinuationId(null)
        setContinuationFile(null)
        setDownloadError(null)
        setPreview(null)
        setLegacyPreview(null)
        setError(null)
        setState("committed")
        onAmbiguityChange(false, articleIds)
        onCommitted()
        return
      }
      uncertainOperationRef.current = outcome.operation
      setState("uncertain")
      onAmbiguityChange(true, articleIds)
      setError(outcome.message)
    },
    [onAmbiguityChange, onCommitted]
  )

  useEffect(() => {
    const generation = ++generationRef.current
    uncertainOperationRef.current = null
    const storage = getSessionStorage()
    if (isStoredOperationLocked(storage, identityKey)) {
      onAmbiguityChange(true, [])
      void recoverStoredOperation({
        storage,
        identityKey,
        getProgressiveStatus: (id) =>
          progressiveFeedbackFile(
            `/feedback-exports/progressive/operations/${id}/status`,
            "GET"
          ),
        getLegacyStatus: (id) => feedbackFileStatus(id),
      }).then((outcome) => {
        if (generation !== generationRef.current) return
        applyRecoveryOutcome(outcome)
      })
    }
    return () => {
      generationRef.current += 1
    }
  }, [
    applyRecoveryOutcome,
    feedbackFileStatus,
    identityKey,
    onAmbiguityChange,
    progressiveFeedbackFile,
  ])

  useEffect(() => {
    if ((preview || legacyPreview) && state === "preview") {
      previewHeadingRef.current?.focus()
    }
  }, [legacyPreview, preview, state])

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

  const fetchAndDownloadContinuation = useCallback(
    async (id: string, generation: number) => {
      setDownloadingContinuation(true)
      setDownloadError(null)
      try {
        const res = await progressiveFeedbackFile(
          `/feedback-exports/progressive/corrections/${id}`,
          "GET"
        )
        if (generation !== generationRef.current) return
        const pkg = parseProgressivePackage(res, 200)
        setContinuationFile(pkg)
        try {
          downloadProgressiveBlob(pkg.blob, pkg.filename)
        } catch {
          setDownloadError(
            "Unduhan otomatis tidak berjalan. Gunakan tombol Unduh File Lanjutan."
          )
        }
      } catch (caught) {
        if (generation !== generationRef.current) return
        setDownloadError(
          caught instanceof Error
            ? caught.message
            : "File lanjutan belum dapat diunduh. Coba lagi dengan tombol Unduh File Lanjutan."
        )
      } finally {
        setDownloadingContinuation(false)
      }
    },
    [progressiveFeedbackFile]
  )

  const handleManualContinuationDownload = () => {
    if (!continuationId || downloadingContinuation) return
    setDownloadError(null)
    if (continuationFile) {
      try {
        downloadProgressiveBlob(
          continuationFile.blob,
          continuationFile.filename
        )
      } catch {
        setDownloadError(
          "Browser menolak unduhan file lanjutan. Izinkan unduhan lalu coba lagi."
        )
      }
      return
    }
    void fetchAndDownloadContinuation(continuationId, generationRef.current)
  }

  const exportAll = () =>
    run(async () => {
      const generation = ++generationRef.current
      setError(null)
      setDownloadError(null)
      setPreview(null)
      setLegacyPreview(null)
      setState("exporting")
      try {
        const pkg = parseProgressivePackage(
          await progressiveFeedbackFile(
            "/feedback-exports/progressive",
            "POST",
            {}
          ),
          201
        )
        if (generation !== generationRef.current) return
        setExported(pkg)
        setState(file ? "ready" : "idle")
        try {
          downloadProgressiveBlob(pkg.blob, pkg.filename)
        } catch {
          setDownloadError(
            "Unduhan otomatis tidak berjalan. Gunakan tombol Unduh Paket Lagi."
          )
        }
      } catch (caught) {
        if (generation !== generationRef.current) return
        setError(
          caught instanceof Error
            ? caught.message
            : "Gagal mengunduh paket artikel toko."
        )
        setState(file ? "ready" : "idle")
      }
    })

  const validateUpload = () =>
    run(async () => {
      if (!file) {
        setError("Pilih file .xlsx terlebih dahulu.")
        fileInputRef.current?.focus()
        return
      }
      const generation = ++generationRef.current
      setError(null)
      setDownloadError(null)
      setPreview(null)
      setLegacyPreview(null)
      setStructureCorrection(null)
      setState("validating")

      try {
        const res = await progressiveFeedbackFile(
          "/feedback-exports/progressive/validate",
          "POST",
          file
        )
        if (generation !== generationRef.current) return

        if (res.status === 422 && res.kind === "file" && res.blob) {
          const filename = res.filename ?? "feedback-koreksi.xlsx"
          setStructureCorrection({ blob: res.blob, filename })
          setState(importUiPolicy("validating", "VALIDATION_REJECTED"))
          try {
            downloadProgressiveBlob(res.blob, filename)
          } catch {
            setDownloadError(
              "Unduhan otomatis file koreksi tidak berjalan. Gunakan tombol Unduh File Koreksi."
            )
          }
          setError(
            "Struktur file tidak valid. Belum ada feedback tersimpan. Perbaiki file koreksi lalu unggah ulang."
          )
          return
        }

        if (res.status === 409 && res.kind === "legacy" && res.legacyExportId) {
          const legacyId = res.legacyExportId
          const legacyRes = await feedbackFile(
            `/feedback-exports/${legacyId}/validate`,
            file
          )
          if (generation !== generationRef.current) return
          if (legacyRes.status === 422 && legacyRes.blob) {
            const filename = `feedback-${legacyId}-koreksi.xlsx`
            setStructureCorrection({ blob: legacyRes.blob, filename })
            setState(importUiPolicy("validating", "VALIDATION_REJECTED"))
            try {
              downloadProgressiveBlob(legacyRes.blob, filename)
            } catch {
              setDownloadError(
                "Unduhan otomatis file koreksi tidak berjalan. Gunakan tombol Unduh File Koreksi."
              )
            }
            setError("Seluruh file template lama ditolak. Belum ada feedback disimpan.")
            return
          }
          const parsedLegacy = parseImportPreview(legacyRes.value, legacyId)
          setLegacyPreview(parsedLegacy)
          setCommittedReceipt(null)
          setLegacyCommittedCount(null)
          setNoWriteResult(null)
          setContinuationId(null)
          setContinuationFile(null)
          setState(importUiPolicy("validating", "VALIDATION_OK"))
          return
        }

        const parsed = parseProgressiveValidateResult(res.value)
        if (parsed.state === "PREVIEW") {
          setPreview(parsed)
          setCommittedReceipt(null)
          setLegacyCommittedCount(null)
          setNoWriteResult(null)
          setContinuationId(null)
          setContinuationFile(null)
          setState(importUiPolicy("validating", "VALIDATION_OK"))
          return
        }

        // NO_WRITE
        setNoWriteResult(parsed)
        setCommittedReceipt(null)
        setLegacyCommittedCount(null)
        setContinuationId(parsed.correctionId)
        setContinuationFile(null)
        resetFileInput()
        setState("idle")

        if (parsed.correctionId !== null) {
          await fetchAndDownloadContinuation(parsed.correctionId, generation)
        }
      } catch (caught) {
        if (generation !== generationRef.current) return
        setError(
          caught instanceof Error ? caught.message : "Validasi file gagal."
        )
        setState(file ? "ready" : "idle")
      }
    })

  const confirmUpload = () =>
    run(async () => {
      const storage = getSessionStorage()
      const generation = ++generationRef.current

      if (preview && state === "preview") {
        const currentPreview = preview
        const articleIds = currentPreview.articles.map((article) => article.id)
        setError(null)
        setDownloadError(null)
        setState(importUiPolicy("preview", "CONFIRM_STARTED"))
        const pendingOp: StoredImportOperation = {
          kind: "progressive",
          previewId: currentPreview.previewId,
          recoveryExpiresAt: currentPreview.recoveryExpiresAt,
          uncertain: true,
        }
        uncertainOperationRef.current = pendingOp
        writeStoredOperation(storage, identityKey, pendingOp)
        onAmbiguityChange(true, articleIds)

        try {
          const res = await progressiveFeedbackFile(
            `/feedback-exports/progressive/operations/${currentPreview.previewId}/confirm`,
            "POST",
            {}
          )
          if (generation !== generationRef.current) return

          const receipt = parseProgressiveReceipt(
            res.value,
            currentPreview.previewId
          )
          uncertainOperationRef.current = null
          clearStoredOperation(storage, identityKey)
          setCommittedReceipt(receipt)
          setLegacyCommittedCount(null)
          setNoWriteResult(null)
          setContinuationId(receipt.correctionId)
          setContinuationFile(null)
          setPreview(null)
          resetFileInput()
          setState(importUiPolicy("confirming", "CONFIRM_OK"))
          onAmbiguityChange(false, articleIds)
          onCommitted()

          if (receipt.correctionId !== null) {
            await fetchAndDownloadContinuation(receipt.correctionId, generation)
          }
        } catch (caught) {
          if (generation !== generationRef.current) return
          if (isConfirmUnlockableError(caught)) {
            uncertainOperationRef.current = null
            clearStoredOperation(storage, identityKey)
            onAmbiguityChange(false, articleIds)
            setPreview(null)
            setState(file ? "ready" : "idle")
            setError(
              caught instanceof Error
                ? caught.message
                : "Data sumber atau pilihan master berubah. Validasi ulang file yang sama."
            )
            return
          }
          setState(importUiPolicy("confirming", "CONFIRM_UNCERTAIN"))
          onAmbiguityChange(true, articleIds)
          setError(
            caught instanceof Error
              ? caught.message
              : "Hasil belum terkonfirmasi. Jangan upload atau kirim ulang. Periksa hasil atau hubungi operator."
          )
        }
        return
      }

      if (legacyPreview && state === "preview") {
        const currentLegacy = legacyPreview
        const articleIds = currentLegacy.articles.map((article) => article.id)
        setError(null)
        setDownloadError(null)
        setState(importUiPolicy("preview", "CONFIRM_STARTED"))
        const pendingOp: StoredImportOperation = {
          kind: "legacy",
          exportId: currentLegacy.exportId,
          expiresAt: currentLegacy.expiresAt,
          uncertain: true,
        }
        uncertainOperationRef.current = pendingOp
        writeStoredOperation(storage, identityKey, pendingOp)
        onAmbiguityChange(true, articleIds)

        try {
          const res = await feedbackFile(
            `/feedback-exports/${currentLegacy.exportId}/confirm`,
            { previewId: currentLegacy.previewId }
          )
          if (generation !== generationRef.current) return
          if (res.status === 422 && res.blob) {
            uncertainOperationRef.current = null
            clearStoredOperation(storage, identityKey)
            const filename = `feedback-${currentLegacy.exportId}-koreksi.xlsx`
            setStructureCorrection({ blob: res.blob, filename })
            setLegacyPreview(null)
            setState(importUiPolicy("confirming", "CONFIRM_REJECTED"))
            onAmbiguityChange(false, articleIds)
            try {
              downloadProgressiveBlob(res.blob, filename)
            } catch {
              setDownloadError(
                "Unduhan otomatis file koreksi tidak berjalan. Gunakan tombol Unduh File Koreksi."
              )
            }
            setError(
              "Seluruh file template lama ditolak saat pemeriksaan ulang. Belum ada feedback disimpan."
            )
            return
          }
          const receipt = parseImportReceipt(res.value, currentLegacy.exportId)
          uncertainOperationRef.current = null
          clearStoredOperation(storage, identityKey)
          setCommittedReceipt(null)
          setLegacyCommittedCount(receipt.committedCount)
          setNoWriteResult(null)
          setContinuationId(null)
          setContinuationFile(null)
          setLegacyPreview(null)
          resetFileInput()
          setState(importUiPolicy("confirming", "CONFIRM_OK"))
          onAmbiguityChange(false, articleIds)
          onCommitted()
        } catch (caught) {
          if (generation !== generationRef.current) return
          if (isConfirmUnlockableError(caught)) {
            uncertainOperationRef.current = null
            clearStoredOperation(storage, identityKey)
            onAmbiguityChange(false, articleIds)
            setLegacyPreview(null)
            setState(file ? "ready" : "idle")
            setError(
              caught instanceof Error
                ? caught.message
                : "Pratinjau sudah kedaluwarsa. Validasi ulang file yang sama."
            )
            return
          }
          setState(importUiPolicy("confirming", "CONFIRM_UNCERTAIN"))
          onAmbiguityChange(true, articleIds)
          setError(
            caught instanceof Error
              ? caught.message
              : "Hasil belum terkonfirmasi. Jangan upload atau kirim ulang. Periksa hasil atau hubungi operator."
          )
        }
      }
    })

  const checkStatus = () =>
    run(async () => {
      const generation = ++generationRef.current
      const storage = getSessionStorage()
      const outcome = await recoverStoredOperation({
        storage,
        identityKey,
        fallbackOperation: uncertainOperationRef.current,
        getProgressiveStatus: (id) =>
          progressiveFeedbackFile(
            `/feedback-exports/progressive/operations/${id}/status`,
            "GET"
          ),
        getLegacyStatus: (id) => feedbackFileStatus(id),
      })
      if (generation !== generationRef.current) return
      if (outcome.kind === "none") {
        setError(
          "Identitas operasi tidak ditemukan. Hubungi operator sebelum mencoba ulang."
        )
        return
      }
      applyRecoveryOutcome(
        outcome,
        preview?.articles.map((article) => article.id) ??
          legacyPreview?.articles.map((article) => article.id) ??
          []
      )
    })

  const chooseFile = (selected: File | null) => {
    setFile(selected)
    setPreview(null)
    setLegacyPreview(null)
    setStructureCorrection(null)
    setError(null)
    if (state !== "uncertain") {
      setState(selected ? "ready" : "idle")
    }
  }

  const canClose = !busy && state !== "confirming"
  const activePreviewArticles = preview?.articles ?? legacyPreview?.articles ?? null
  const activeReadyCount = preview?.readyCount ?? legacyPreview?.articleCount ?? 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!canClose && !next) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl"
        showCloseButton={canClose}
      >
        <DialogHeader>
          <DialogTitle>Feedback via Excel</DialogTitle>
          <DialogDescription>
            Unduh semua artikel toko, isi sebagian atau seluruh baris yang siap,
            lalu unggah untuk validasi dan penyimpanan bertahap.
          </DialogDescription>
        </DialogHeader>

        {state === "uncertain" ? (
          <Alert variant="destructive" role="alert" aria-live="assertive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Hasil belum terkonfirmasi</AlertTitle>
            <AlertDescription className="flex flex-col gap-3">
              <p>
                Jangan unggah atau kirim ulang. Periksa hasil operasi atau
                hubungi operator sebelum melanjutkan.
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

        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Paket unduhan memuat seluruh artikel toko Anda. Artikel yang sudah
            selesai atau perlu penanganan operator tetap disertakan sebagai
            referensi baca-saja.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="rounded-full"
              disabled={busy || state === "uncertain"}
              onClick={() => void exportAll()}
            >
              {busy && state === "exporting" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              )}
              Unduh Semua Artikel Toko
            </Button>
            {exported ? (
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                disabled={busy}
                onClick={() => {
                  setDownloadError(null)
                  try {
                    downloadProgressiveBlob(exported.blob, exported.filename)
                  } catch {
                    setDownloadError(
                      "Browser menolak unduhan. Izinkan unduhan lalu coba lagi."
                    )
                  }
                }}
              >
                <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                Unduh Paket Lagi
              </Button>
            ) : null}
          </div>

          {exported ? (
            <Alert role="status" aria-live="polite">
              <AlertTitle>
                Paket siap ({exported.articleCount} artikel,{" "}
                {exported.editableCount} dapat diisi)
              </AlertTitle>
              <AlertDescription className="flex flex-col gap-1">
                {exported.isZip ? (
                  <p>
                    Paket berisi {exported.partCount} bagian dalam arsip ZIP.
                    Ekstrak arsip ZIP terlebih dahulu, lalu unggah dan validasi
                    satu file .xlsx per bagian.
                  </p>
                ) : (
                  <p>
                    Jika unduhan tidak dimulai otomatis, klik tombol Unduh Paket
                    Lagi.
                  </p>
                )}
                {exported.operatorCount > 0 ? (
                  <p>
                    {exported.operatorCount} artikel perlu penanganan operator
                    (tidak dapat diisi melalui Excel).
                  </p>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <Separator />

        <div className="flex flex-col gap-3">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="feedback-import-file">
                Pilih File Feedback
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
              <FieldDescription>
                Nama file boleh diubah; metadata template diverifikasi server
                (maksimal 2 MiB per file .xlsx).
              </FieldDescription>
            </Field>
          </FieldGroup>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={busy || !file || state === "uncertain"}
              onClick={() => void validateUpload()}
            >
              {busy && state === "validating" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UploadIcon data-icon="inline-start" aria-hidden="true" />
              )}
              Validasi Upload
            </Button>
            {structureCorrection ? (
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                onClick={() => {
                  setDownloadError(null)
                  try {
                    downloadProgressiveBlob(
                      structureCorrection.blob,
                      structureCorrection.filename
                    )
                  } catch {
                    setDownloadError(
                      "Browser menolak unduhan file koreksi. Izinkan unduhan lalu coba lagi."
                    )
                  }
                }}
              >
                <DownloadIcon data-icon="inline-start" aria-hidden="true" />
                Unduh File Koreksi
              </Button>
            ) : null}
          </div>
        </div>

        {error ? (
          <Alert variant="destructive" role="alert" aria-live="assertive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Proses file feedback</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {committedReceipt ? (
          <Alert role="status" aria-live="polite">
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>
              {committedReceipt.remainingCount > 0
                ? `${committedReceipt.committedCount} feedback tersimpan. ${committedReceipt.remainingCount} artikel tersisa.`
                : `${committedReceipt.committedCount} feedback tersimpan.`}
            </AlertTitle>
            <AlertDescription className="flex flex-col gap-3">
              <RoundCountsBreakdown counts={committedReceipt} />
              {continuationId ? (
                <div className="flex flex-col gap-2">
                  <p>
                    File lanjutan memuat artikel yang tersisa. Jika unduhan
                    tidak dimulai otomatis, gunakan tombol di bawah ini.
                  </p>
                  {continuationFile?.isZip ? (
                    <p>
                      File lanjutan berisi {continuationFile.partCount} bagian
                      ZIP. Ekstrak arsip ZIP dan unggah per bagian .xlsx.
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit rounded-full"
                    disabled={downloadingContinuation}
                    onClick={handleManualContinuationDownload}
                  >
                    {downloadingContinuation ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <DownloadIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                    )}
                    Unduh File Lanjutan
                  </Button>
                </div>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {legacyCommittedCount !== null ? (
          <Alert role="status" aria-live="polite">
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>
              {legacyCommittedCount} feedback tersimpan.
            </AlertTitle>
            <AlertDescription>
              Server mengonfirmasi seluruh artikel pada template lama tersimpan.
            </AlertDescription>
          </Alert>
        ) : null}

        {noWriteResult ? (
          <Alert role="status" aria-live="polite">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Belum ada feedback tersimpan.</AlertTitle>
            <AlertDescription className="flex flex-col gap-3">
              <RoundCountsBreakdown counts={noWriteResult} />
              {continuationId ? (
                <div className="flex flex-col gap-2">
                  <p>
                    Perbaiki atau lengkapi baris pada file lanjutan. Jika
                    unduhan tidak dimulai otomatis, gunakan tombol di bawah ini.
                  </p>
                  {continuationFile?.isZip ? (
                    <p>
                      File lanjutan berisi {continuationFile.partCount} bagian
                      ZIP. Ekstrak arsip ZIP dan unggah per bagian .xlsx.
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit rounded-full"
                    disabled={downloadingContinuation}
                    onClick={handleManualContinuationDownload}
                  >
                    {downloadingContinuation ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <DownloadIcon
                        data-icon="inline-start"
                        aria-hidden="true"
                      />
                    )}
                    Unduh File Lanjutan
                  </Button>
                </div>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {downloadError ? (
          <Alert variant="destructive" role="alert" aria-live="assertive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Unduhan file belum berhasil</AlertTitle>
            <AlertDescription className="flex flex-col gap-2">
              <p>{downloadError}</p>
              {continuationId ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit rounded-full"
                  disabled={downloadingContinuation}
                  onClick={handleManualContinuationDownload}
                >
                  {downloadingContinuation ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <DownloadIcon
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                  )}
                  Unduh File Lanjutan
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {(state === "preview" || state === "confirming") &&
        activePreviewArticles ? (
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
              Preview {activeReadyCount} artikel siap disimpan
            </h3>
            {preview ? <RoundCountsBreakdown counts={preview} /> : null}
            <p className="text-sm text-muted-foreground">
              {preview
                ? "Artikel di bawah ini akan disimpan pada putaran ini. Artikel tersisa akan disiapkan dalam file lanjutan setelah penyimpanan selesai."
                : "Template versi lama terdeteksi. Semua artikel pada daftar di bawah ini akan disimpan bersama."}
            </p>
            <div className="min-w-0 rounded-md border [&>[data-slot=table-container]]:max-h-64 [&>[data-slot=table-container]]:overflow-auto">
              <DataTable
                data={activePreviewArticles}
                columns={previewColumns}
                getRowId={(article) => article.id}
                caption={`Preview ${activeReadyCount} artikel siap disimpan`}
              />
            </div>
            <Button
              type="button"
              className="w-fit rounded-full"
              disabled={busy || state !== "preview"}
              onClick={() => void confirmUpload()}
            >
              {busy && state === "confirming" ? (
                <Spinner data-icon="inline-start" />
              ) : null}
              Simpan {activeReadyCount} Feedback
            </Button>
          </section>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
