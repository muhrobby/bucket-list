import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  FileSpreadsheetIcon,
  RefreshCwIcon,
} from "lucide-react"
import {
  articleDetailPath,
  articleListPath,
  parseArticleDetail,
  parseArticleList,
  type ArticleDetailResponse,
  type ArticleListResponse,
  type Filters,
} from "@/articles/api"
import { ArticleDetail } from "@/articles/article-detail"
import { ArticleList } from "@/articles/article-list"
import { StoreArticleSummary } from "@/articles/store-article-summary"
import { useAuth } from "@/auth/auth-provider"
import { FeedbackImportDialog } from "@/feedback/feedback-import-dialog"
import { isStoredOperationLocked } from "@/feedback/import-api"
import { SessionError } from "@/auth/session"
import { ArticleShell } from "@/components/article-shell"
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
import { Spinner } from "@/components/ui/spinner"
import type { FeedbackOptionsResponse } from "@/feedback/api"
import { FeedbackPanel } from "@/feedback/feedback-panel"

const MonitoringPanel = lazy(() => import("@/monitoring/monitoring-panel"))
const SourceImportPanel = lazy(
  () => import("@/source-import/source-import-panel")
)

const INITIAL_FILTERS: Filters = {
  q: "",
  batch: "",
  status: "ALL",
  page: 1,
  pageSize: 20,
}

type RequestState = {
  key: string
  list: ArticleListResponse | null
  detail: ArticleDetailResponse | null
  error: SessionError | null
  retryUntilMs: number | null
}

function formatFetchedAt(fetchedAt: string, timeZone: string): string {
  try {
    return `${new Intl.DateTimeFormat("id-ID", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(new Date(fetchedAt))} (${timeZone})`
  } catch {
    return `${fetchedAt} (${timeZone})`
  }
}

type PendingNavigationAction =
  | "list"
  | "monitoring"
  | "source-import"
  | "refresh"
  | "logout"

export function ArticlesPage() {
  const { get, logout, user } = useAuth()
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [showMonitoring, setShowMonitoring] = useState(false)
  const [showSourceImport, setShowSourceImport] = useState(false)
  const canMonitor = user?.roleId === "1" || user?.roleId === "2"
  const monitoringVisible = showMonitoring && canMonitor
  const sourceImportVisible = showSourceImport && canMonitor
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [requestState, setRequestState] = useState<RequestState>({
    key: "",
    list: null,
    detail: null,
    error: null,
    retryUntilMs: null,
  })
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null)
  const [pendingReturnFocus, setPendingReturnFocus] = useState(false)
  const [isFeedbackDirty, setIsFeedbackDirty] = useState(false)
  const [isFeedbackPending, setIsFeedbackPending] = useState(false)
  const [pendingNavigation, setPendingNavigation] =
    useState<PendingNavigationAction | null>(null)
  const [ambiguousArticles, setAmbiguousArticles] = useState<
    Record<string, boolean>
  >({})
  const [focusFeedbackResult, setFocusFeedbackResult] = useState(false)
  const [cachedFeedbackOptions, setCachedFeedbackOptions] =
    useState<FeedbackOptionsResponse | null>(null)
  const identityKey = `${user?.id ?? ""}:${user?.storeCode ?? ""}`
  const [offlineImportLocked, setOfflineImportLocked] = useState(() => {
    try {
      return isStoredOperationLocked(window.sessionStorage, identityKey)
    } catch {
      return false
    }
  })
  const [offlineImportBusy, setOfflineImportBusy] = useState(false)
  const [importDialogOpen, setImportDialogOpen] = useState(false)
  const pendingImportFocusReturnRef = useRef(false)
  const importTriggerRef = useRef<HTMLButtonElement | null>(null)
  const pageHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const listHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const detailHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const path =
    selectedId === null ? articleListPath(filters) : articleDetailPath(selectedId)
  const requestKey = `${selectedId === null ? "list" : "detail"}:${path}#${refreshVersion}`

  const isCurrent = requestState.key === requestKey
  const loading = !isCurrent
  const list = isCurrent ? requestState.list : null
  const detail = isCurrent ? requestState.detail : null
  const error = isCurrent ? requestState.error : null
  const retryUntilMs = isCurrent ? requestState.retryUntilMs : null

  const remainingCooldownSeconds =
    retryUntilMs !== null
      ? Math.max(0, Math.ceil((retryUntilMs - nowMs) / 1000))
      : 0

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    void get(path, controller.signal)
      .then((payload) => {
        if (!active) return
        if (selectedId === null) {
          setRequestState({
            key: requestKey,
            list: parseArticleList(payload),
            detail: null,
            error: null,
            retryUntilMs: null,
          })
        } else {
          setRequestState({
            key: requestKey,
            list: null,
            detail: parseArticleDetail(payload),
            error: null,
            retryUntilMs: null,
          })
        }
      })
      .catch((caught: unknown) => {
        if (!active || (caught instanceof Error && caught.name === "AbortError")) {
          return
        }
        const sessionError =
          caught instanceof SessionError
            ? caught
            : new SessionError("REQUEST_FAILED", 0, "Artikel gagal dimuat.")
        const currentTime = Date.now()
        const nextRetryUntil =
          sessionError.status === 429 &&
          sessionError.retryAfterSeconds !== null &&
          sessionError.retryAfterSeconds > 0
            ? currentTime + sessionError.retryAfterSeconds * 1000
            : null
        setNowMs(currentTime)
        setRequestState({
          key: requestKey,
          list: null,
          detail: null,
          error: sessionError,
          retryUntilMs: nextRetryUntil,
        })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [get, path, requestKey, selectedId])

  useEffect(() => {
    if (retryUntilMs === null) return
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNowMs(current)
      if (current >= retryUntilMs) {
        window.clearInterval(timer)
      }
    }, 500)

    return () => {
      window.clearInterval(timer)
    }
  }, [retryUntilMs])

  useEffect(() => {
    if (!isFeedbackDirty || selectedId === null) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload)
    }
  }, [isFeedbackDirty, selectedId])

  const executeShowList = useCallback(() => {
    setShowMonitoring(false)
    setShowSourceImport(false)
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    setFocusFeedbackResult(false)
    if (selectedId !== null) {
      setPendingReturnFocus(true)
      setSelectedId(null)
      setRefreshVersion((version) => version + 1)
    }
  }, [selectedId])

  const executeRefresh = useCallback(() => {
    if (loading || remainingCooldownSeconds > 0) return
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    setCachedFeedbackOptions(null)
    setRefreshVersion((version) => version + 1)
  }, [loading, remainingCooldownSeconds])

  const executeLogout = useCallback(() => {
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    void logout()
  }, [logout])

  const shouldGuardNavigation =
    offlineImportBusy ||
    (selectedId !== null && (isFeedbackDirty || isFeedbackPending))

  const executeShowMonitoring = useCallback(() => {
    executeShowList()
    setShowMonitoring(true)
  }, [executeShowList])

  const executeShowSourceImport = useCallback(() => {
    executeShowList()
    setShowSourceImport(true)
  }, [executeShowList])

  const handleRequestShowMonitoring = useCallback(() => {
    if (!canMonitor || showMonitoring || offlineImportBusy) return
    if (shouldGuardNavigation) {
      setPendingNavigation("monitoring")
      return
    }
    executeShowMonitoring()
  }, [canMonitor, showMonitoring, offlineImportBusy, shouldGuardNavigation, executeShowMonitoring])

  const handleRequestShowSourceImport = useCallback(() => {
    if (!canMonitor || showSourceImport || offlineImportBusy) return
    if (shouldGuardNavigation) {
      setPendingNavigation("source-import")
      return
    }
    executeShowSourceImport()
  }, [
    canMonitor,
    showSourceImport,
    offlineImportBusy,
    shouldGuardNavigation,
    executeShowSourceImport,
  ])

  const handleRequestShowList = useCallback(() => {
    if (shouldGuardNavigation) {
      setPendingNavigation("list")
      return
    }
    executeShowList()
  }, [executeShowList, shouldGuardNavigation])

  const handleRequestRefresh = useCallback(() => {
    if (loading || remainingCooldownSeconds > 0) return
    if (shouldGuardNavigation) {
      setPendingNavigation("refresh")
      return
    }
    executeRefresh()
  }, [executeRefresh, loading, remainingCooldownSeconds, shouldGuardNavigation])

  const handleRequestLogout = useCallback(() => {
    if (shouldGuardNavigation) {
      setPendingNavigation("logout")
      return
    }
    executeLogout()
  }, [executeLogout, shouldGuardNavigation])

  const handleConfirmNavigation = useCallback(() => {
    const action = pendingNavigation
    setPendingNavigation(null)
    if (action === "list") {
      executeShowList()
    } else if (action === "refresh") {
      executeRefresh()
    } else if (action === "logout") {
      executeLogout()
    } else if (action === "monitoring") {
      executeShowMonitoring()
    } else if (action === "source-import") {
      executeShowSourceImport()
    }
  }, [
    executeLogout,
    executeRefresh,
    executeShowList,
    executeShowMonitoring,
    executeShowSourceImport,
    pendingNavigation,
  ])

  const handleSelectArticle = useCallback((id: string) => {
    setLastSelectedId(id)
    setPendingReturnFocus(false)
    setFocusFeedbackResult(false)
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    setSelectedId(id)
  }, [])

  const handleReturnFocusHandled = useCallback(() => {
    setPendingReturnFocus(false)
  }, [])

  const handleResultFocusHandled = useCallback(() => {
    setFocusFeedbackResult(false)
  }, [])

  const handleFeedbackCommitted = useCallback(() => {
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    setFocusFeedbackResult(true)
    setRefreshVersion((version) => version + 1)
  }, [])

  const handlePanelRefreshArticle = useCallback(() => {
    setIsFeedbackDirty(false)
    setIsFeedbackPending(false)
    setRefreshVersion((version) => version + 1)
  }, [])

  const handleAmbiguousChange = useCallback(
    (ambiguous: boolean) => {
      if (selectedId === null) return
      setAmbiguousArticles((prev) => {
        if (Boolean(prev[selectedId]) === ambiguous) return prev
        if (!ambiguous) {
          const next = { ...prev }
          delete next[selectedId]
          return next
        }
        return { ...prev, [selectedId]: true }
      })
    },
    [selectedId]
  )

  const handleOfflineAmbiguityChange = useCallback(
    (busy: boolean, articleIds: string[]) => {
      setOfflineImportBusy(busy)
      if (busy) {
        setOfflineImportLocked(true)
      } else {
        setOfflineImportLocked(false)
        setAmbiguousArticles((prev) => {
          if (!articleIds.length) return {}
          const next = { ...prev }
          for (const id of articleIds) delete next[id]
          return next
        })
      }
      if (busy) {
        if (articleIds.length) {
          setAmbiguousArticles((prev) => ({
            ...prev,
            ...Object.fromEntries(articleIds.map((id) => [id, true])),
          }))
        }
      }
    },
    []
  )

  const handleOfflineImportCommitted = useCallback(() => {
    setCachedFeedbackOptions(null)
    setRefreshVersion((version) => version + 1)
    setAmbiguousArticles({})
    setOfflineImportLocked(false)
  }, [])

  const handleImportDialogOpenChange = useCallback((nextOpen: boolean) => {
    setImportDialogOpen(nextOpen)
    if (nextOpen) {
      pendingImportFocusReturnRef.current = false
      return
    }
    window.requestAnimationFrame(() => {
      if (importTriggerRef.current?.isConnected) {
        importTriggerRef.current.focus()
      } else {
        pageHeadingRef.current?.focus()
        pendingImportFocusReturnRef.current = true
      }
    })
  }, [])

  useEffect(() => {
    if (!pendingImportFocusReturnRef.current || importDialogOpen || loading) return
    if (selectedId === null && list) {
      if (importTriggerRef.current?.isConnected) {
        importTriggerRef.current.focus()
      } else {
        listHeadingRef.current?.focus()
      }
      pendingImportFocusReturnRef.current = false
    } else if (!loading) {
      pageHeadingRef.current?.focus()
      pendingImportFocusReturnRef.current = false
    }
  }, [importDialogOpen, list, loading, selectedId])

  const activeMeta = detail ?? list

  return (
    <ArticleShell
      onShowList={handleRequestShowList}
      onLogout={handleRequestLogout}
      activePage={
        monitoringVisible
          ? "monitoring"
          : sourceImportVisible
            ? "source-import"
            : "articles"
      }
      onShowMonitoring={canMonitor && !offlineImportBusy ? handleRequestShowMonitoring : undefined}
      onShowSourceImport={
        canMonitor && !offlineImportBusy ? handleRequestShowSourceImport : undefined
      }
    >
      {monitoringVisible ? (
        <Suspense
          fallback={
            <Card>
              <CardContent
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-3 py-12"
              >
                <Spinner />
                <span className="text-sm text-muted-foreground">
                  Memuat Monitoring Batch...
                </span>
              </CardContent>
            </Card>
          }
        >
          <MonitoringPanel />
        </Suspense>
      ) : null}
      {sourceImportVisible ? (
        <Suspense
          fallback={
            <Card>
              <CardContent
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-3 py-12"
              >
                <Spinner />
                <span className="text-sm text-muted-foreground">
                  Memuat Upload Data Sumber...
                </span>
              </CardContent>
            </Card>
          }
        >
          <SourceImportPanel />
        </Suspense>
      ) : null}
      <div hidden={monitoringVisible || sourceImportVisible}>
      <h2
        ref={pageHeadingRef}
        tabIndex={-1}
        className="sr-only outline-none"
      >
        Daftar Artikel Toko
      </h2>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
            {activeMeta
              ? `Terakhir diperbarui: ${formatFetchedAt(
                  activeMeta.fetchedAt,
                  activeMeta.businessTimezone
                )}`
              : loading
                ? "Memuat data terbaru..."
                : "Data belum tersedia."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={loading || remainingCooldownSeconds > 0}
            onClick={handleRequestRefresh}
          >
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        {loading ? (
          <>
            {selectedId === null ? (
              <StoreArticleSummary summary={null} loading />
            ) : null}
            <Card>
              <CardContent
                role="status"
                aria-live="polite"
                className="flex items-center justify-center gap-3 py-12"
              >
                <Spinner />
                <span className="text-sm text-muted-foreground">
                  {selectedId === null
                    ? "Memuat daftar artikel..."
                    : "Memuat detail artikel..."}
                </span>
              </CardContent>
            </Card>
          </>
        ) : null}

        {!loading && error ? (
          selectedId !== null && error.status === 404 ? (
            <Alert>
              <AlertCircleIcon aria-hidden="true" />
              <AlertTitle>Artikel tidak ditemukan</AlertTitle>
              <AlertDescription className="flex flex-col gap-3">
                <p>
                  Artikel yang diminta tidak ditemukan atau tidak tersedia untuk
                  toko Anda.
                </p>
                <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={handleRequestShowList}
                    >
                      <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                      Kembali ke Daftar
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            ) : (
              <Alert variant="destructive" aria-live="assertive">
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>
                  {error.status === 429
                    ? "Terlalu Banyak Permintaan"
                    : "Gagal Memuat Artikel"}
                </AlertTitle>
                <AlertDescription className="flex flex-col gap-3">
                  <p>{error.message}</p>
                  {error.status === 429 && remainingCooldownSeconds > 0 ? (
                    <p>
                      Coba lagi dalam {remainingCooldownSeconds} detik.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      disabled={remainingCooldownSeconds > 0}
                      onClick={handleRequestRefresh}
                    >
                      <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                      Coba Lagi
                    </Button>
                    {selectedId !== null ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="rounded-full"
                        onClick={handleRequestShowList}
                      >
                        <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                        Kembali ke Daftar
                      </Button>
                    ) : null}
                  </div>
                </AlertDescription>
              </Alert>
            )
          ) : null}

        {!loading && !error && selectedId === null && list ? (
          <>
            <StoreArticleSummary summary={list.storeSummary} />
            <ArticleList
              data={list}
              filters={filters}
              onFilters={setFilters}
              onSelect={handleSelectArticle}
              listHeadingRef={listHeadingRef}
              returnFocusId={
                pendingReturnFocus ? (lastSelectedId ?? "__heading__") : null
              }
              onReturnFocusHandled={handleReturnFocusHandled}
              actions={
                <Button
                  ref={importTriggerRef}
                  type="button"
                  variant="outline"
                  className="rounded-full"
                  onClick={() => setImportDialogOpen(true)}
                >
                  <FileSpreadsheetIcon
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                  Feedback via Excel
                </Button>
              }
            />
          </>
        ) : null}

        {!loading && !error && selectedId !== null && detail ? (
          <FeedbackPanel
            key={`${detail.article.id}:${detail.sourceVersion}`}
            articleId={detail.article.id}
            sourceVersion={detail.sourceVersion}
            articleStatus={detail.article.status}
            cachedOptions={cachedFeedbackOptions}
            onOptionsLoaded={setCachedFeedbackOptions}
            onDirtyChange={setIsFeedbackDirty}
            onCommitted={handleFeedbackCommitted}
            onPendingChange={setIsFeedbackPending}
            onRefreshArticle={handlePanelRefreshArticle}
            initialAmbiguous={Boolean(ambiguousArticles[detail.article.id])}
            onAmbiguousChange={handleAmbiguousChange}
            globallyBlocked={offlineImportLocked}
            focusResultOnLoad={focusFeedbackResult}
            onResultFocusHandled={handleResultFocusHandled}
          >
            {(action) => (
              <ArticleDetail
                data={detail}
                onBack={handleRequestShowList}
                headingRef={detailHeadingRef}
                action={action}
              />
            )}
          </FeedbackPanel>
        ) : null}
      </div>
      </div>

      <FeedbackImportDialog
        key={identityKey}
        open={importDialogOpen}
        onOpenChange={handleImportDialogOpenChange}
        identityKey={identityKey}
        onCommitted={handleOfflineImportCommitted}
        onAmbiguityChange={handleOfflineAmbiguityChange}
      />

      <AlertDialog
        open={pendingNavigation !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingNavigation(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Buang perubahan feedback?</AlertDialogTitle>
            <AlertDialogDescription>
              {isFeedbackPending
                ? "Proses simpan feedback sedang berlangsung di server. Meninggalkan halaman ini tidak membatalkan atau mengulang simpan di server; setelah kembali Anda tetap perlu memeriksa hasil feedback."
                : pendingNavigation === "logout"
                  ? "Anda memiliki perubahan feedback yang belum disimpan. Keluar sekarang akan membuang isian yang belum disimpan."
                  : "Anda memiliki perubahan feedback yang belum disimpan. Perubahan tersebut akan hilang jika Anda melanjutkan."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="rounded-full"
              onClick={() => setPendingNavigation(null)}
            >
              Lanjut mengisi
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-full"
              onClick={handleConfirmNavigation}
            >
              Buang perubahan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ArticleShell>
  )
}
