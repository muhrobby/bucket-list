import { SessionError } from "../auth/session.ts"

export type ArticleStatus = "PENDING" | "DONE" | "REVIEW"

export type Filters = {
  q: string
  batch: string
  status: ArticleStatus | "ALL"
  page: number
  pageSize: number
}

export type ArticleSummary = {
  id: string
  storeCode: string
  storeName: string
  sku: string
  skuName: string
  batch: string
  status: ArticleStatus
  invoiceCount: number
  occurrenceCount: number
  totalQtyIncomplete: string
}

export type ArticleLine = {
  id: string
  invoiceNo: string
  invoiceDate: string
  incompleteDate: string
  channel: string
  reason: string
  qtyIncomplete: string
}

export type StoreSummary = {
  total: number
  done: number
  pending: number
  review: number
}

export type ArticleListResponse = {
  items: ArticleSummary[]
  batches: string[]
  storeSummary: StoreSummary | null
  page: number
  pageSize: number
  total: number
  fetchedAt: string
  businessTimezone: string
}

export type ArticleDetailResponse = {
  article: ArticleSummary
  lines: ArticleLine[]
  sourceVersion: string
  fetchedAt: string
  businessTimezone: string
}

export const ARTICLE_STATUS_LABELS: Record<ArticleStatus, string> = {
  PENDING: "Belum Feedback",
  DONE: "Selesai",
  REVIEW: "Perlu Review",
}

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const POSITIVE_DIGIT_PATTERN = /[1-9]/
const SOURCE_VERSION_PATTERN = /^[a-f0-9]{64}$/
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

function invalidResponse(): SessionError {
  return new SessionError("INVALID_RESPONSE", 502, "Respons artikel tidak valid.")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === "string"
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DECIMAL_PATTERN.test(value) &&
    POSITIVE_DIGIT_PATTERN.test(value)
  )
}

function isArticleStatus(value: unknown): value is ArticleStatus {
  return value === "PENDING" || value === "DONE" || value === "REVIEW"
}

export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) {
    return false
  }
  return !Number.isNaN(Date.parse(value))
}

export function parseArticleSummary(value: unknown): ArticleSummary {
  if (!isRecord(value)) {
    throw invalidResponse()
  }

  const {
    id,
    storeCode,
    storeName,
    sku,
    skuName,
    batch,
    status,
    invoiceCount,
    occurrenceCount,
    totalQtyIncomplete,
  } = value

  if (
    !isNonEmptyText(id) ||
    !isNonEmptyText(storeCode) ||
    !isText(storeName) ||
    !isNonEmptyText(sku) ||
    !isText(skuName) ||
    !isNonEmptyText(batch) ||
    !isArticleStatus(status) ||
    !isCount(occurrenceCount) ||
    occurrenceCount <= 0 ||
    !isCount(invoiceCount) ||
    invoiceCount <= 0 ||
    invoiceCount > occurrenceCount ||
    !isDecimal(totalQtyIncomplete)
  ) {
    throw invalidResponse()
  }

  return {
    id,
    storeCode,
    storeName,
    sku,
    skuName,
    batch,
    status,
    invoiceCount,
    occurrenceCount,
    totalQtyIncomplete,
  }
}

export function parseArticleLine(value: unknown): ArticleLine {
  if (!isRecord(value)) {
    throw invalidResponse()
  }

  const {
    id,
    invoiceNo,
    invoiceDate,
    incompleteDate,
    channel,
    reason,
    qtyIncomplete,
  } = value

  if (
    !isNonEmptyText(id) ||
    !isNonEmptyText(invoiceNo) ||
    !isNonEmptyText(invoiceDate) ||
    !isNonEmptyText(incompleteDate) ||
    !isText(channel) ||
    !isText(reason) ||
    !isDecimal(qtyIncomplete)
  ) {
    throw invalidResponse()
  }

  return {
    id,
    invoiceNo,
    invoiceDate,
    incompleteDate,
    channel,
    reason,
    qtyIncomplete,
  }
}

export function articleDetailPath(id: string): string {
  return `/articles/${encodeURIComponent(id)}`
}

export function articleListPath(filters: Filters): string {
  return `/articles?${new URLSearchParams({
    q: filters.q,
    batch: filters.batch,
    status: filters.status,
    page: String(filters.page),
    pageSize: String(filters.pageSize),
  })}`
}

export function formatProgress(
  done: number,
  total: number,
  zeroFallback = "—"
): string {
  if (total === 0) return zeroFallback
  const rounded = Math.round((done * 1000) / total)
  return (
    new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 }).format(
      (done === total ? 1000 : Math.min(999, rounded)) / 10
    ) + "%"
  )
}

function parseStoreSummary(value: unknown): StoreSummary | null {
  if (value === undefined) {
    return null
  }
  if (!isRecord(value)) {
    throw invalidResponse()
  }

  const { total, done, pending, review } = value
  if (
    !isCount(total) ||
    !isCount(done) ||
    !isCount(pending) ||
    !isCount(review) ||
    total !== done + pending + review
  ) {
    throw invalidResponse()
  }

  return { total, done, pending, review }
}

export function parseArticleList(value: unknown): ArticleListResponse {
  if (!isRecord(value)) {
    throw invalidResponse()
  }

  const {
    items,
    batches,
    storeSummary,
    page,
    pageSize,
    total,
    fetchedAt,
    businessTimezone,
  } = value

  if (
    !Array.isArray(items) ||
    !Array.isArray(batches) ||
    !isCount(page) ||
    page <= 0 ||
    !isCount(pageSize) ||
    pageSize <= 0 ||
    !isCount(total) ||
    !isIsoTimestamp(fetchedAt) ||
    !isNonEmptyText(businessTimezone)
  ) {
    throw invalidResponse()
  }

  const parsedBatches: string[] = []
  for (const batch of batches) {
    if (!isNonEmptyText(batch)) {
      throw invalidResponse()
    }
    parsedBatches.push(batch)
  }

  const parsedItems = items.map(parseArticleSummary)
  const parsedStoreSummary = parseStoreSummary(storeSummary)

  return {
    items: parsedItems,
    batches: parsedBatches,
    storeSummary: parsedStoreSummary,
    page,
    pageSize,
    total,
    fetchedAt,
    businessTimezone,
  }
}

export function parseArticleDetail(value: unknown): ArticleDetailResponse {
  if (!isRecord(value)) {
    throw invalidResponse()
  }

  const { article, lines, sourceVersion, fetchedAt, businessTimezone } = value

  if (
    !Array.isArray(lines) ||
    typeof sourceVersion !== "string" ||
    !SOURCE_VERSION_PATTERN.test(sourceVersion) ||
    !isIsoTimestamp(fetchedAt) ||
    !isNonEmptyText(businessTimezone)
  ) {
    throw invalidResponse()
  }

  const parsedArticle = parseArticleSummary(article)
  const parsedLines = lines.map(parseArticleLine)

  if (parsedLines.length !== parsedArticle.occurrenceCount) {
    throw invalidResponse()
  }

  const seenIds = new Set<string>()
  for (const line of parsedLines) {
    if (seenIds.has(line.id)) {
      throw invalidResponse()
    }
    seenIds.add(line.id)
  }

  return {
    article: parsedArticle,
    lines: parsedLines,
    sourceVersion,
    fetchedAt,
    businessTimezone,
  }
}
