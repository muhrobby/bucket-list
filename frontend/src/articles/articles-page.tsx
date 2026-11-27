import { useCallback, useEffect, useRef, useState } from "react"
import { AlertCircleIcon, ArrowLeftIcon, RefreshCwIcon } from "lucide-react"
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
import { useAuth } from "@/auth/auth-provider"
import { SessionError } from "@/auth/session"
import { ArticleShell } from "@/components/article-shell"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"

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

export function ArticlesPage() {
  const { get } = useAuth()
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS)
  const [selectedId, setSelectedId] = useState<string | null>(null)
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

  const handleShowList = useCallback(() => {
    if (selectedId !== null) {
      setPendingReturnFocus(true)
      setSelectedId(null)
    }
  }, [selectedId])

  const handleSelectArticle = useCallback((id: string) => {
    setLastSelectedId(id)
    setPendingReturnFocus(false)
    setSelectedId(id)
  }, [])

  const handleReturnFocusHandled = useCallback(() => {
    setPendingReturnFocus(false)
  }, [])

  function handleRefresh() {
    if (loading || remainingCooldownSeconds > 0) return
    setRefreshVersion((version) => version + 1)
  }

  const activeMeta = detail ?? list

  return (
    <ArticleShell onShowList={handleShowList}>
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
            onClick={handleRefresh}
          >
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Refresh
          </Button>
        </div>

        {loading ? (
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
                    onClick={handleShowList}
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
                    onClick={handleRefresh}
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
                      onClick={handleShowList}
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
          />
        ) : null}

        {!loading && !error && selectedId !== null && detail ? (
          <ArticleDetail
            data={detail}
            onBack={handleShowList}
            headingRef={detailHeadingRef}
          />
        ) : null}
      </div>
    </ArticleShell>
  )
}
