import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  RefreshCwIcon,
  SearchCheckIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"
import type { ArticleStatus } from "@/articles/api"
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import {
  AMBIGUOUS_SUBMIT_MESSAGE,
  FEEDBACK_OPTIONS_PATH,
  classifySubmitError,
  feedbackPath,
  parseFeedbackOptions,
  parseFeedbackResult,
  parseSubmittedFeedbackResult,
  type FeedbackOptionsResponse,
  type FeedbackResultResponse,
  type SubmitFeedback,
} from "./api"
import { FeedbackForm } from "./feedback-form"
import { FeedbackResult } from "./feedback-result"
import { feedbackCloseDecision, submitErrorToast } from "./ui-policy"

export type FeedbackPanelProps = {
  articleId: string
  sourceVersion: string
  articleStatus: ArticleStatus
  children: ReactNode | ((action: ReactNode) => ReactNode)
  cachedOptions?: FeedbackOptionsResponse | null
  onOptionsLoaded?: (options: FeedbackOptionsResponse) => void
  onDirtyChange?: (dirty: boolean) => void
  onCommitted?: () => void
  onPendingChange?: (pending: boolean) => void
  onRefreshArticle?: () => void
  initialAmbiguous?: boolean
  globallyBlocked?: boolean
  onAmbiguousChange?: (ambiguous: boolean) => void
  focusResultOnLoad?: boolean
  onResultFocusHandled?: () => void
}

type LoadState = {
  key: string
  result: FeedbackResultResponse | null
  options: FeedbackOptionsResponse | null
  error: SessionError | null
  retryUntilMs: number | null
}

type SubmitNotice =
  | {
      kind: "validation" | "unavailable"
      title: string
      message: string
    }
  | {
      kind: "source_changed"
      title: string
      message: string
    }
  | {
      kind: "review_required" | "write_busy"
      title: string
      message: string
    }
  | {
      kind: "rate_limited"
      title: string
      message: string
      retryUntilMs: number | null
    }
  | {
      kind: "ambiguous"
      title: string
      message: string
      checkedPending: boolean
    }

function toCooldownUntil(error: SessionError, now: number): number | null {
  if (
    error.status === 429 &&
    error.retryAfterSeconds !== null &&
    error.retryAfterSeconds > 0
  ) {
    return now + error.retryAfterSeconds * 1000
  }
  return null
}

export function FeedbackPanel({
  articleId,
  sourceVersion,
  articleStatus,
  children,
  cachedOptions = null,
  onOptionsLoaded,
  onDirtyChange,
  onCommitted,
  onPendingChange,
  onRefreshArticle,
  initialAmbiguous = false,
  globallyBlocked = false,
  onAmbiguousChange,
  focusResultOnLoad = false,
  onResultFocusHandled,
}: FeedbackPanelProps) {
  const { get, post } = useAuth()
  const [reloadVersion, setReloadVersion] = useState(0)
  const [loadState, setLoadState] = useState<LoadState>({
    key: "",
    result: null,
    options: null,
    error: null,
    retryUntilMs: null,
  })
  const [pending, setPending] = useState(false)
  const [checkingAmbiguous, setCheckingAmbiguous] = useState(false)
  const [submitNotice, setSubmitNotice] = useState<SubmitNotice | null>(() =>
    initialAmbiguous
      ? {
          kind: "ambiguous",
          title: "Hasil Simpan Belum Terkonfirmasi",
          message: AMBIGUOUS_SUBMIT_MESSAGE,
          checkedPending: true,
        }
      : null
  )
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogDirty, setDialogDirty] = useState(false)
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false)

  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)
  const pendingResultFocusRef = useRef(focusResultOnLoad)
  const resultHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const activeKeyRef = useRef(`${articleId}:${sourceVersion}`)
  const cachedOptionsRef = useRef<FeedbackOptionsResponse | null>(cachedOptions)

  useEffect(() => {
    cachedOptionsRef.current = cachedOptions
  }, [cachedOptions])

  const selectionKey = `${articleId}:${sourceVersion}`
  const loadKey = `${selectionKey}#${reloadVersion}`

  const isCurrentLoad = loadState.key === loadKey
  const loading = !isCurrentLoad
  const result = isCurrentLoad ? loadState.result : null
  const options = isCurrentLoad ? loadState.options : null
  const loadError = isCurrentLoad ? loadState.error : null
  const loadRetryUntilMs = isCurrentLoad ? loadState.retryUntilMs : null

  const submitRetryUntilMs =
    submitNotice?.kind === "rate_limited" ? submitNotice.retryUntilMs : null
  const activeRetryUntilMs = submitRetryUntilMs ?? loadRetryUntilMs

  const remainingLoadCooldown =
    loadRetryUntilMs !== null
      ? Math.max(0, Math.ceil((loadRetryUntilMs - nowMs) / 1000))
      : 0
  const remainingSubmitCooldown =
    submitRetryUntilMs !== null
      ? Math.max(0, Math.ceil((submitRetryUntilMs - nowMs) / 1000))
      : 0

  useEffect(() => {
    mountedRef.current = true
    activeKeyRef.current = selectionKey
    return () => {
      mountedRef.current = false
      onDirtyChange?.(false)
      onPendingChange?.(false)
    }
  }, [selectionKey, onDirtyChange, onPendingChange])

  useEffect(() => {
    if (activeRetryUntilMs === null) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNowMs(current)
      if (current >= activeRetryUntilMs) {
        window.clearInterval(timer)
      }
    }, 500)

    return () => {
      window.clearInterval(timer)
    }
  }, [activeRetryUntilMs])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    void (async () => {
      try {
        const shouldPrefetchOptions =
          articleStatus === "PENDING" && cachedOptionsRef.current === null
        const resultPromise = get(feedbackPath(articleId), controller.signal)
        const optionsPromise = shouldPrefetchOptions
          ? get(FEEDBACK_OPTIONS_PATH, controller.signal).then(
              (value) => ({ ok: true as const, value }),
              (error: unknown) => ({ ok: false as const, error })
            )
          : null

        const rawResult = await resultPromise
        if (!active) return
        const parsedResult = parseFeedbackResult(rawResult)

        if (parsedResult.feedback !== null) {
          onAmbiguousChange?.(false)
          setLoadState({
            key: loadKey,
            result: parsedResult,
            options: null,
            error: null,
            retryUntilMs: null,
          })
          return
        }

        if (parsedResult.articleStatus !== "PENDING") {
          if (parsedResult.articleStatus === "REVIEW") {
            onAmbiguousChange?.(false)
          }
          setLoadState({
            key: loadKey,
            result: parsedResult,
            options: null,
            error: null,
            retryUntilMs: null,
          })
          return
        }

        let parsedOptions = cachedOptionsRef.current
        if (!parsedOptions) {
          let rawOptions: unknown
          if (optionsPromise) {
            const outcome = await optionsPromise
            if (!active) return
            if (!outcome.ok) throw outcome.error
            rawOptions = outcome.value
          } else {
            rawOptions = await get(FEEDBACK_OPTIONS_PATH, controller.signal)
            if (!active) return
          }
          parsedOptions = parseFeedbackOptions(rawOptions)
          cachedOptionsRef.current = parsedOptions
          onOptionsLoaded?.(parsedOptions)
        }
        setLoadState({
          key: loadKey,
          result: parsedResult,
          options: parsedOptions,
          error: null,
          retryUntilMs: null,
        })
      } catch (caught: unknown) {
        if (
          !active ||
          (caught instanceof Error && caught.name === "AbortError")
        ) {
          return
        }
        const sessionError =
          caught instanceof SessionError
            ? caught
            : new SessionError(
                "REQUEST_FAILED",
                0,
                "Feedback gagal dimuat."
              )
        const currentTime = Date.now()
        setNowMs(currentTime)
        setLoadState({
          key: loadKey,
          result: null,
          options: null,
          error: sessionError,
          retryUntilMs: toCooldownUntil(sessionError, currentTime),
        })
      }
    })()

    return () => {
      active = false
      controller.abort()
    }
  }, [articleId, articleStatus, get, loadKey, onAmbiguousChange, onOptionsLoaded])

  useEffect(() => {
    if (!pendingResultFocusRef.current || !result?.feedback) return
    pendingResultFocusRef.current = false
    resultHeadingRef.current?.focus()
    onResultFocusHandled?.()
  }, [result, onResultFocusHandled])

  const handleRetryLoad = useCallback(() => {
    if (loading || remainingLoadCooldown > 0) return
    setReloadVersion((version) => version + 1)
  }, [loading, remainingLoadCooldown])

  const handleCheckAmbiguousResult = useCallback(async () => {
    if (checkingAmbiguous || inFlightRef.current) return
    const currentSelection = activeKeyRef.current
    setCheckingAmbiguous(true)

    try {
      const rawResult = await get(feedbackPath(articleId))
      if (!mountedRef.current || activeKeyRef.current !== currentSelection) {
        return
      }
      const parsedResult = parseFeedbackResult(rawResult)

      if (parsedResult.feedback !== null) {
        onAmbiguousChange?.(false)
        onDirtyChange?.(false)
        setSubmitNotice(null)
        setLoadState({
          key: loadKey,
          result: parsedResult,
          options: null,
          error: null,
          retryUntilMs: null,
        })
        if (parsedResult.articleStatus === "DONE") {
          pendingResultFocusRef.current = true
          onCommitted?.()
        } else {
          onRefreshArticle?.()
        }
        return
      }

      if (parsedResult.articleStatus === "REVIEW") {
        onAmbiguousChange?.(false)
        onDirtyChange?.(false)
        setSubmitNotice(null)
        setLoadState({
          key: loadKey,
          result: parsedResult,
          options: null,
          error: null,
          retryUntilMs: null,
        })
        onRefreshArticle?.()
        return
      }

      onAmbiguousChange?.(true)
      setSubmitNotice({
        kind: "ambiguous",
        title: "Hasil Simpan Belum Terkonfirmasi",
        message: AMBIGUOUS_SUBMIT_MESSAGE,
        checkedPending: true,
      })
      onRefreshArticle?.()
    } catch (caught: unknown) {
      if (!mountedRef.current || activeKeyRef.current !== currentSelection) {
        return
      }
      if (
        caught instanceof SessionError &&
        (caught.status === 401 || caught.status === 403)
      ) {
        onDirtyChange?.(false)
        onPendingChange?.(false)
        return
      }
      onAmbiguousChange?.(true)
      setSubmitNotice({
        kind: "ambiguous",
        title: "Hasil Simpan Belum Terkonfirmasi",
        message: AMBIGUOUS_SUBMIT_MESSAGE,
        checkedPending: true,
      })
    } finally {
      if (mountedRef.current) {
        setCheckingAmbiguous(false)
      }
    }
  }, [
    articleId,
    checkingAmbiguous,
    get,
    loadKey,
    onAmbiguousChange,
    onCommitted,
    onDirtyChange,
    onPendingChange,
    onRefreshArticle,
  ])

  const handleSubmit = useCallback(
    async (payload: SubmitFeedback) => {
      if (inFlightRef.current) return
      inFlightRef.current = true
      setPending(true)
      onPendingChange?.(true)
      setSubmitNotice(null)

      const currentSelection = activeKeyRef.current

      try {
        const rawResponse = await post(feedbackPath(articleId), payload)
        if (!mountedRef.current || activeKeyRef.current !== currentSelection) {
          return
        }

        const confirmed = parseSubmittedFeedbackResult(rawResponse)
        setDialogOpen(false)
        setDialogDirty(false)
        setDiscardDialogOpen(false)
        toast.success("Feedback berhasil disimpan.")
        onAmbiguousChange?.(false)
        onDirtyChange?.(false)
        setSubmitNotice(null)
        setLoadState({
          key: loadKey,
          result: confirmed,
          options: null,
          error: null,
          retryUntilMs: null,
        })
        pendingResultFocusRef.current = true
        onCommitted?.()
      } catch (caught: unknown) {
        if (!mountedRef.current || activeKeyRef.current !== currentSelection) {
          return
        }

        const classified = classifySubmitError(caught)

        if (classified.kind === "auth") {
          onDirtyChange?.(false)
          onPendingChange?.(false)
          return
        }

        const notification = submitErrorToast(classified.kind)
        if (notification) {
          toast[notification.type](notification.title, {
            description: classified.message,
          })
        }

        if (classified.kind === "feedback_exists") {
          try {
            const rawExisting = await get(feedbackPath(articleId))
            if (
              !mountedRef.current ||
              activeKeyRef.current !== currentSelection
            ) {
              return
            }
            const parsedExisting = parseFeedbackResult(rawExisting)
            if (parsedExisting.feedback !== null) {
              setDialogOpen(false)
              setDialogDirty(false)
              setDiscardDialogOpen(false)
              onAmbiguousChange?.(false)
              onDirtyChange?.(false)
              setSubmitNotice(null)
              setLoadState({
                key: loadKey,
                result: parsedExisting,
                options: null,
                error: null,
                retryUntilMs: null,
              })
              if (parsedExisting.articleStatus === "DONE") {
                pendingResultFocusRef.current = true
                onCommitted?.()
              } else {
                onRefreshArticle?.()
              }
              return
            }
          } catch {
            // Fall through to show safe notice below.
          }
          setSubmitNotice({
            kind: "source_changed",
            title: "Feedback Sudah Tersimpan",
            message: classified.message,
          })
          return
        }

        if (classified.kind === "validation") {
          setSubmitNotice({
            kind: "validation",
            title: "Data Feedback Tidak Valid",
            message: classified.message,
          })
          return
        }

        if (classified.kind === "source_changed") {
          setSubmitNotice({
            kind: "source_changed",
            title: "Data Sumber Berubah",
            message: classified.message,
          })
          return
        }

        if (classified.kind === "review_required") {
          setSubmitNotice({
            kind: "review_required",
            title: "Perlu Review",
            message: classified.message,
          })
          return
        }

        if (classified.kind === "write_busy") {
          setSubmitNotice({
            kind: "write_busy",
            title: "Penulisan Sedang Dibatasi",
            message: classified.message,
          })
          return
        }

        if (classified.kind === "rate_limited") {
          const currentTime = Date.now()
          setNowMs(currentTime)
          setSubmitNotice({
            kind: "rate_limited",
            title: "Terlalu Banyak Permintaan",
            message: classified.message,
            retryUntilMs:
              classified.retryAfterSeconds !== null &&
              classified.retryAfterSeconds > 0
                ? currentTime + classified.retryAfterSeconds * 1000
                : null,
          })
          return
        }

        if (classified.kind === "unavailable") {
          setSubmitNotice({
            kind: "unavailable",
            title: "Layanan Tidak Tersedia",
            message: classified.message,
          })
          return
        }

        onAmbiguousChange?.(true)
        setSubmitNotice({
          kind: "ambiguous",
          title: "Hasil Simpan Belum Terkonfirmasi",
          message: classified.message,
          checkedPending: false,
        })
      } finally {
        inFlightRef.current = false
        if (mountedRef.current) {
          setPending(false)
          onPendingChange?.(false)
        }
      }
    },
    [
      articleId,
      get,
      loadKey,
      onAmbiguousChange,
      onCommitted,
      onDirtyChange,
      onPendingChange,
      onRefreshArticle,
      post,
    ]
  )

  const handleFormDirtyChange = useCallback(
    (dirty: boolean) => {
      setDialogDirty(dirty)
      onDirtyChange?.(dirty)
    },
    [onDirtyChange]
  )

  function requestDialogOpen(open: boolean) {
    if (open) {
      setDialogOpen(true)
      return
    }
    const decision = feedbackCloseDecision(
      inFlightRef.current || pending,
      dialogDirty
    )
    if (decision === "block") return
    if (decision === "confirm") {
      setDiscardDialogOpen(true)
      return
    }
    setDialogOpen(false)
  }

  function discardAndCloseDialog() {
    if (inFlightRef.current) return
    setDiscardDialogOpen(false)
    setDialogDirty(false)
    onDirtyChange?.(false)
    setDialogOpen(false)
  }

  const renderChildren = (action: ReactNode = null) =>
    typeof children === "function" ? children(action) : children

  if (loading) {
    if (articleStatus === "PENDING") {
      return (
        <>
          {renderChildren(
            <Button
              type="button"
              size="sm"
              className="rounded-full"
              disabled
            >
              Input Feedback Store
            </Button>
          )}
        </>
      )
    }

    return (
      <>
        {renderChildren(null)}
        <Card>
          <CardContent
            role="status"
            aria-live="polite"
            className="flex items-center justify-center gap-3 py-10"
          >
            <Spinner />
            <span className="text-sm text-muted-foreground">
              Memuat data feedback...
            </span>
          </CardContent>
        </Card>
      </>
    )
  }

  if (loadError) {
    return (
      <>
        {renderChildren(null)}
        <Alert variant="destructive" role="alert" aria-live="assertive">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>
            {loadError.status === 429
              ? "Terlalu Banyak Permintaan"
              : "Gagal Memuat Feedback"}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <p>{loadError.message}</p>
            {loadError.status === 429 && remainingLoadCooldown > 0 ? (
              <p>Coba lagi dalam {remainingLoadCooldown} detik.</p>
            ) : null}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={remainingLoadCooldown > 0}
                onClick={handleRetryLoad}
              >
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                Coba Lagi
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </>
    )
  }

  if (result?.feedback) {
    return (
      <>
        {renderChildren(null)}
        <FeedbackResult
          feedback={result.feedback}
          articleStatus={result.articleStatus}
          headingRef={resultHeadingRef}
        />
      </>
    )
  }

  const effectiveStatus = result?.articleStatus ?? articleStatus

  if (effectiveStatus === "REVIEW") {
    return (
      <>
        {renderChildren(null)}
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>Perlu Review</AlertTitle>
          <AlertDescription>
            Data perlu review melalui AppSheet. Input feedback diblokir sampai
            status sumber diperiksa.
          </AlertDescription>
        </Alert>
      </>
    )
  }

  if (effectiveStatus !== "PENDING") {
    return (
      <>
        {renderChildren(null)}
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>Status Feedback Tidak Konsisten</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <p>
              Status artikel tidak memungkinkan input feedback baru. Muat ulang
              artikel atau periksa melalui AppSheet.
            </p>
            {onRefreshArticle ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={onRefreshArticle}
                >
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  Muat Ulang Artikel
                </Button>
              </div>
            ) : null}
          </AlertDescription>
        </Alert>
      </>
    )
  }

  const formBlocked =
    pending ||
    globallyBlocked ||
    submitNotice?.kind === "source_changed" ||
    submitNotice?.kind === "review_required" ||
    submitNotice?.kind === "write_busy" ||
    submitNotice?.kind === "ambiguous" ||
    (submitNotice?.kind === "rate_limited" && remainingSubmitCooldown > 0)

  const submitNoticeContent = submitNotice ? (
    <Alert variant="destructive" role="alert" aria-live="assertive">
      <AlertCircleIcon aria-hidden="true" />
      <AlertTitle>{submitNotice.title}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>{submitNotice.message}</p>

        {submitNotice.kind === "rate_limited" && remainingSubmitCooldown > 0 ? (
          <p>Coba lagi dalam {remainingSubmitCooldown} detik.</p>
        ) : null}

        {submitNotice.kind === "write_busy" ? (
          <p>
            Tunggu proses penulisan selesai atau hubungi operator untuk
            pemeriksaan status penulisan.
          </p>
        ) : null}

        {submitNotice.kind === "ambiguous" ? (
          <>
            {submitNotice.checkedPending ? (
              <p>
                Pemeriksaan hasil masih menunjukkan belum ada feedback tercatat,
                namun hal ini belum membuktikan permintaan sebelumnya gagal.
                Kirim ulang tetap diblokir sampai operator menyatakan aman.
              </p>
            ) : null}
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={checkingAmbiguous}
                onClick={() => {
                  void handleCheckAmbiguousResult()
                }}
              >
                {checkingAmbiguous ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <SearchCheckIcon
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                )}
                {checkingAmbiguous ? "Memeriksa Hasil..." : "Periksa Hasil"}
              </Button>
            </div>
          </>
        ) : null}

        {submitNotice.kind === "source_changed" && onRefreshArticle ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-full"
              onClick={onRefreshArticle}
            >
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Muat Ulang Artikel
            </Button>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  ) : null

  const triggerAction = options ? (
    <DialogTrigger
      render={<Button type="button" size="sm" className="rounded-full" />}
    >
      Input Feedback Store
    </DialogTrigger>
  ) : null

  return (
    <>
      <Dialog open={dialogOpen} onOpenChange={requestDialogOpen}>
        {renderChildren(triggerAction)}
        {!dialogOpen ? submitNoticeContent : null}
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-h-[85dvh] sm:max-w-xl"
          showCloseButton={false}
        >
          <DialogHeader className="flex-row items-start justify-between gap-3 border-b px-4 py-3 sm:px-6">
            <div className="flex min-w-0 flex-col gap-1.5">
              <DialogTitle className="leading-snug">Input Feedback Store</DialogTitle>
              <DialogDescription>
                Pilih tujuan TP Sloc. Lengkapi isian yang muncul.
              </DialogDescription>
            </div>
            {!pending ? (
              <DialogClose
                render={<Button type="button" variant="ghost" size="icon-sm" className="rounded-full" />}
                aria-label="Tutup form feedback"
              >
                <XIcon aria-hidden="true" />
              </DialogClose>
            ) : null}
          </DialogHeader>
          <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain scroll-pb-16 px-4 pt-4 sm:px-6">
            {pending ? (
              <Alert role="status" aria-live="polite">
                <Spinner aria-hidden="true" />
                <AlertTitle>Menyimpan Feedback</AlertTitle>
                <AlertDescription>
                  Sedang menyimpan dan memverifikasi hasil feedback. Jangan
                  menutup halaman sebelum selesai.
                </AlertDescription>
              </Alert>
            ) : null}
            {submitNoticeContent}
            {dialogOpen && options ? (
              <FeedbackForm
                sourceVersion={sourceVersion}
                options={options}
                pending={pending}
                disabled={formBlocked}
                onSubmit={handleSubmit}
                onDirtyChange={handleFormDirtyChange}
              />
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Buang perubahan feedback?</AlertDialogTitle>
            <AlertDialogDescription>
              Isian yang belum disimpan akan hilang jika dialog ditutup.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="rounded-full"
              onClick={() => setDiscardDialogOpen(false)}
            >
              Lanjut mengisi
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-full"
              onClick={discardAndCloseDialog}
            >
              Buang perubahan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
