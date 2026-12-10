import type {
  ArticleDetailResponse,
  ArticleListResponse,
} from "../articles/api.ts"
import {
  isIsoTimestamp,
  parseArticleLine,
  parseArticleSummary,
} from "../articles/api.ts"
import type { FeedbackView } from "../feedback/api.ts"
import { parseFeedbackView } from "../feedback/api.ts"
import { SessionError } from "../auth/session.ts"

export type StoreProgress = {
  storeCode: string
  storeName: string
  total: number
  done: number
  pending: number
  review: number
}
type Meta = { fetchedAt: string; businessTimezone: string }
export type MonitoringSummary = Meta & {
  batches: string[]
  activeBatch: string | null
  stores: StoreProgress[]
}
export type MonitoringList = Omit<ArticleListResponse, "batches">
export type MonitoringDetail = Pick<
  ArticleDetailResponse,
  "article" | "lines" | "fetchedAt" | "businessTimezone"
> & { feedback: FeedbackView | null }

export function summaryPath(batch?: string): string {
  return batch === undefined
    ? "/monitoring/summary"
    : "/monitoring/summary?" + new URLSearchParams({ batch })
}

export function storeArticlesPath(
  batch: string,
  storeCode: string,
  page: number,
  status = "ALL",
  q = ""
): string {
  return (
    "/monitoring/articles?" +
    new URLSearchParams({
      batch,
      storeCode,
      page: String(page),
      status,
      ...(q ? { q } : {}),
    })
  )
}

export function monitoringDetailPath(
  batch: string,
  storeCode: string,
  id: string
): string {
  return (
    "/monitoring/articles/" +
    encodeURIComponent(id) +
    "?" +
    new URLSearchParams({ batch, storeCode })
  )
}

export function formatProgress(done: number, total: number): string {
  if (total === 0) return "—"
  const rounded = Math.round((done * 1000) / total)
  return (
    new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(
      (done === total ? 1000 : Math.min(999, rounded)) / 10
    ) + "%"
  )
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid()
  return value as Record<string, unknown>
}

function invalid(): SessionError {
  return new SessionError(
    "INVALID_RESPONSE",
    502,
    "Respons Monitoring Batch tidak valid."
  )
}

function count(value: unknown, min = 0): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min)
    throw invalid()
  return value
}

function string(value: unknown, allowBlank = false): string {
  if (typeof value !== "string" || (!allowBlank && !value.trim()))
    throw invalid()
  return value
}

function metadata(data: Record<string, unknown>): Meta {
  const fetchedAt = string(data.fetchedAt)
  const businessTimezone = string(data.businessTimezone)
  if (!isIsoTimestamp(fetchedAt)) throw invalid()
  try {
    new Intl.DateTimeFormat("id-ID", { timeZone: businessTimezone })
  } catch {
    throw invalid()
  }
  return { fetchedAt, businessTimezone }
}

export function parseMonitoringSummary(value: unknown): MonitoringSummary {
  const data = record(value)
  if (!Array.isArray(data.batches) || !Array.isArray(data.stores))
    throw invalid()
  const stores = data.stores.map((item: unknown) => {
    const store = record(item)
    const total = count(store.total, 1)
    const done = count(store.done)
    const pending = count(store.pending)
    const review = count(store.review)
    if (done + pending + review !== total) throw invalid()
    return {
      storeCode: string(store.storeCode),
      storeName: string(store.storeName, true),
      total,
      done,
      pending,
      review,
    }
  })
  return {
    batches: data.batches.map((item: unknown) => string(item)),
    activeBatch: data.activeBatch === null ? null : string(data.activeBatch),
    stores,
    ...metadata(data),
  }
}

export function parseMonitoringList(value: unknown): MonitoringList {
  const data = record(value)
  if (!Array.isArray(data.items)) throw invalid()
  const page = count(data.page, 1)
  const pageSize = count(data.pageSize, 1)
  const total = count(data.total)
  if (
    page > 100000 ||
    pageSize > 100 ||
    data.items.length > Math.min(total, pageSize)
  )
    throw invalid()
  return {
    items: data.items.map(parseArticleSummary),
    page,
    pageSize,
    total,
    ...metadata(data),
  }
}

export function parseMonitoringDetail(value: unknown): MonitoringDetail {
  const data = record(value)
  if (!Array.isArray(data.lines)) throw invalid()
  const article = parseArticleSummary(data.article)
  const feedback =
    data.feedback === null ? null : parseFeedbackView(data.feedback)
  if (feedback && feedback.id !== article.id) throw invalid()
  return {
    article,
    lines: data.lines.map(parseArticleLine),
    feedback,
    ...metadata(data),
  }
}
