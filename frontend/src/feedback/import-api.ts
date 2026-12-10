import type { FeedbackFileResponse } from "../auth/session.ts"
import { SessionError } from "../auth/session.ts"

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const MAX_ARTICLES = 100
const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

export type ExportFile = {
  exportId: string
  expiresAt: number
  blob: Blob
  articleCount: number | null
  totalPendingCount: number | null
}

export type ImportPreviewArticle = {
  id: string
  sku: string
  batch: string
}

export type ImportPreview = {
  exportId: string
  previewId: string
  expiresAt: number
  articleCount: number
  articles: ImportPreviewArticle[]
}

export type ImportReceipt = {
  exportId: string
  articleCount: number
  committedCount: number
  fetchedAt: string
  businessTimezone: string
}

export type ImportStatusState = "NOT_COMMITTED" | "COMMITTED" | "UNCONFIRMED"

export type ImportStatus = {
  exportId: string
  state: ImportStatusState
  articleCount: number
  committedCount: number
}

export type ImportUiState =
  | "idle"
  | "exporting"
  | "ready"
  | "validating"
  | "rejected"
  | "preview"
  | "confirming"
  | "committed"
  | "uncertain"

export type ImportUiEvent =
  | "VALIDATION_REJECTED"
  | "VALIDATION_OK"
  | "CONFIRM_STARTED"
  | "CONFIRM_OK"
  | "CONFIRM_REJECTED"
  | "CONFIRM_UNCERTAIN"
  | "STATUS_COMMITTED"
  | "STATUS_OTHER"
  | "RESTORE_UNCERTAIN"
  | "RESET"

export type DownloadPort = {
  createObjectURL(blob: Blob): string
  revokeObjectURL(url: string): void
  deliver(url: string, filename: string): void
  schedule(callback: () => void): void
}

function invalidResponse(): SessionError {
  return new SessionError(
    "INVALID_RESPONSE",
    502,
    "Respons file feedback tidak valid."
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value)
}

function isCount(value: unknown, max = MAX_ARTICLES): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max
  )
}

function isPositiveExpiry(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
  )
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}

function isXlsxBlob(value: unknown): value is Blob {
  return (
    value instanceof Blob &&
    value.type === XLSX_MIME &&
    value.size > 0 &&
    value.size <= MAX_DOWNLOAD_BYTES
  )
}

function requireExportId(value: unknown, expected: string): string {
  if (!isUuid(value) || !isUuid(expected) || value.toLowerCase() !== expected.toLowerCase()) {
    throw invalidResponse()
  }
  return value.toLowerCase()
}

export function parseExportFile(response: FeedbackFileResponse): ExportFile {
  if (
    response.status !== 201 ||
    !isUuid(response.exportId) ||
    !isPositiveExpiry(response.expiresAt) ||
    !isXlsxBlob(response.blob)
  ) {
    throw invalidResponse()
  }
  const articleCount = response.articleCount ?? null
  const totalPendingCount = response.totalPendingCount ?? null
  if (articleCount !== null || totalPendingCount !== null) {
    if (
      !isCount(articleCount) ||
      articleCount < 1 ||
      typeof totalPendingCount !== "number" ||
      !Number.isSafeInteger(totalPendingCount) ||
      totalPendingCount < articleCount
    ) {
      throw invalidResponse()
    }
  }
  return {
    exportId: response.exportId.toLowerCase(),
    expiresAt: response.expiresAt,
    blob: response.blob,
    articleCount,
    totalPendingCount,
  }
}

export function parseImportPreview(
  value: unknown,
  expectedExportId: string
): ImportPreview {
  if (!isRecord(value)) throw invalidResponse()
  const { exportId, previewId, expiresAt, articleCount, articles } = value
  requireExportId(exportId, expectedExportId)
  if (
    !isUuid(previewId) ||
    !isPositiveExpiry(expiresAt) ||
    !isCount(articleCount) ||
    articleCount < 1 ||
    !Array.isArray(articles) ||
    articles.length !== articleCount
  ) {
    throw invalidResponse()
  }

  const seen = new Set<string>()
  const parsed: ImportPreviewArticle[] = []
  for (const item of articles) {
    if (!isRecord(item)) throw invalidResponse()
    const { id, sku, batch } = item
    if (
      typeof id !== "string" ||
      id.trim() === "" ||
      typeof sku !== "string" ||
      typeof batch !== "string" ||
      seen.has(id)
    ) {
      throw invalidResponse()
    }
    seen.add(id)
    parsed.push({ id, sku, batch })
  }

  return {
    exportId: exportId as string,
    previewId,
    expiresAt,
    articleCount,
    articles: parsed,
  }
}

export function parseImportReceipt(
  value: unknown,
  expectedExportId: string
): ImportReceipt {
  if (!isRecord(value)) throw invalidResponse()
  const { exportId, state, articleCount, committedCount, fetchedAt, businessTimezone } =
    value
  requireExportId(exportId, expectedExportId)
  if (
    state !== "COMMITTED" ||
    !isCount(articleCount) ||
    articleCount < 1 ||
    !isCount(committedCount) ||
    committedCount !== articleCount ||
    !isTimestamp(fetchedAt) ||
    typeof businessTimezone !== "string" ||
    businessTimezone.trim() === ""
  ) {
    throw invalidResponse()
  }
  return {
    exportId: exportId as string,
    articleCount,
    committedCount,
    fetchedAt,
    businessTimezone,
  }
}

export function parseImportStatus(
  value: unknown,
  expectedExportId: string
): ImportStatus {
  if (!isRecord(value)) throw invalidResponse()
  const { exportId, state, articleCount, committedCount } = value
  requireExportId(exportId, expectedExportId)
  if (
    (state !== "NOT_COMMITTED" &&
      state !== "COMMITTED" &&
      state !== "UNCONFIRMED") ||
    !isCount(articleCount) ||
    !isCount(committedCount) ||
    committedCount > articleCount ||
    (state === "COMMITTED" && (articleCount < 1 || committedCount !== articleCount))
  ) {
    throw invalidResponse()
  }
  return {
    exportId: exportId as string,
    state,
    articleCount,
    committedCount,
  }
}

function browserDownloadPort(): DownloadPort {
  return {
    createObjectURL(blob) {
      return URL.createObjectURL(blob)
    },
    revokeObjectURL(url) {
      URL.revokeObjectURL(url)
    },
    deliver(url, filename) {
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = filename
      anchor.rel = "noopener"
      anchor.style.display = "none"
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    },
    schedule(callback) {
      setTimeout(callback, 1000)
    },
  }
}

export function downloadFeedbackBlob(
  blob: Blob,
  exportId: string,
  port: DownloadPort = browserDownloadPort()
): void {
  if (!isXlsxBlob(blob) || !isUuid(exportId)) throw invalidResponse()
  const url = port.createObjectURL(blob)
  try {
    port.deliver(url, `feedback-${exportId.toLowerCase()}.xlsx`)
  } catch (error) {
    port.revokeObjectURL(url)
    throw error
  }
  // Revoke after the click is consumed; revoking immediately can cancel the download.
  port.schedule(() => port.revokeObjectURL(url))
}

export function importUiPolicy(
  state: ImportUiState,
  event: ImportUiEvent
): ImportUiState {
  if (event === "STATUS_COMMITTED") {
    return state === "uncertain" || state === "confirming" || state === "committed"
      ? "committed"
      : state
  }
  if (event === "RESTORE_UNCERTAIN") return "uncertain"
  if (event === "STATUS_OTHER") {
    return state === "uncertain" || state === "confirming" ? "uncertain" : state
  }
  if (event === "CONFIRM_UNCERTAIN") {
    return state === "confirming" ? "uncertain" : state
  }
  if (event === "CONFIRM_REJECTED") {
    return state === "confirming" ? "rejected" : state
  }
  if (event === "CONFIRM_OK") {
    return state === "confirming" ? "committed" : state
  }
  if (event === "CONFIRM_STARTED") {
    return state === "preview" ? "confirming" : state
  }
  if (event === "VALIDATION_REJECTED") {
    return state === "validating" || state === "confirming" ? "rejected" : state
  }
  if (event === "VALIDATION_OK") {
    return state === "idle" ||
      state === "ready" ||
      state === "rejected" ||
      state === "validating"
      ? "preview"
      : state
  }
  if (event === "RESET") {
    return state === "uncertain" ? "uncertain" : "idle"
  }
  return state
}
