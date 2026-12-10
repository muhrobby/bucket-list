import type {
  FeedbackFileResponse,
  ProgressiveFeedbackFileResponse,
  StoragePort,
} from "../auth/session.ts"
import { SessionError } from "../auth/session.ts"

const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const ZIP_MIME = "application/zip"
const MAX_ARTICLES = 100
const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024
const PROGRESSIVE_XLSX_MAX_BYTES = 2 * 1024 * 1024
const PROGRESSIVE_ZIP_MAX_BYTES = 16 * 1024 * 1024
const SAFE_FILENAME_PATTERN = /^[A-Za-z0-9._-]+\.(?:xlsx|zip)$/i
const OPERATION_STORAGE_PREFIX = "bucket-list:v2:feedback-import-op:"
const LEGACY_POINTER_PREFIX = "bucket-list:v1:feedback-export:"
const LEGACY_AMBIGUITY_PREFIX = "bucket-list:v1:feedback-import-uncertain:"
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

export type ProgressiveRoundCounts = {
  articleCount: number
  readyCount: number
  blankCount: number
  invalidCount: number
  deferredCount: number
  skippedCount: number
  operatorCount: number
  remainingCount: number
}

export type ProgressivePackageFile = {
  blob: Blob
  mime: typeof XLSX_MIME | typeof ZIP_MIME
  filename: string
  articleCount: number
  editableCount: number
  operatorCount: number
  partCount: number
  isZip: boolean
}

export type ProgressivePreview = ProgressiveRoundCounts & {
  state: "PREVIEW"
  previewId: string
  expiresAt: number
  recoveryExpiresAt: number
  articles: ImportPreviewArticle[]
}

export type ProgressiveNoWrite = ProgressiveRoundCounts & {
  state: "NO_WRITE"
  correctionId: string | null
}

export type ProgressiveValidateResult = ProgressivePreview | ProgressiveNoWrite

export type ProgressiveCommitted = ProgressiveRoundCounts & {
  state: "COMMITTED"
  previewId: string
  committedCount: number
  correctionId: string | null
  fetchedAt: string
  businessTimezone: string
}

export type ProgressiveStatus =
  | ProgressiveCommitted
  | {
      previewId: string
      state: "NOT_COMMITTED" | "UNCONFIRMED"
    }

export type StoredProgressiveOperation = {
  kind: "progressive"
  previewId: string
  recoveryExpiresAt: number
  uncertain: boolean
}

export type StoredLegacyOperation = {
  kind: "legacy"
  exportId: string
  expiresAt: number
  uncertain: boolean
}

export type StoredImportOperation =
  | StoredProgressiveOperation
  | StoredLegacyOperation

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function parseProgressiveRoundCounts(
  value: Record<string, unknown>
): ProgressiveRoundCounts {
  const {
    articleCount,
    readyCount,
    blankCount,
    invalidCount,
    deferredCount,
    skippedCount,
    operatorCount,
    remainingCount,
  } = value

  if (
    !isNonNegativeSafeInt(articleCount) ||
    !isNonNegativeSafeInt(readyCount) ||
    !isNonNegativeSafeInt(blankCount) ||
    !isNonNegativeSafeInt(invalidCount) ||
    !isNonNegativeSafeInt(deferredCount) ||
    !isNonNegativeSafeInt(skippedCount) ||
    !isNonNegativeSafeInt(operatorCount) ||
    !isNonNegativeSafeInt(remainingCount)
  ) {
    throw invalidResponse()
  }

  if (
    articleCount < 1 ||
    articleCount !==
      readyCount + blankCount + invalidCount + deferredCount + skippedCount ||
    remainingCount !== blankCount + invalidCount + deferredCount ||
    operatorCount > skippedCount
  ) {
    throw invalidResponse()
  }

  return {
    articleCount,
    readyCount,
    blankCount,
    invalidCount,
    deferredCount,
    skippedCount,
    operatorCount,
    remainingCount,
  }
}

function parseCorrectionIdForRemaining(
  correctionId: unknown,
  remainingCount: number
): string | null {
  if (remainingCount === 0) {
    if (correctionId !== null) throw invalidResponse()
    return null
  }
  if (!isUuid(correctionId)) throw invalidResponse()
  return correctionId.toLowerCase()
}

export function parseProgressivePackage(
  response: ProgressiveFeedbackFileResponse,
  expectedStatus: 200 | 201 = 201
): ProgressivePackageFile {
  if (
    response.status !== expectedStatus ||
    response.kind !== "file" ||
    !(response.blob instanceof Blob)
  ) {
    throw invalidResponse()
  }

  const isZip = response.mime === ZIP_MIME
  const isXlsx = response.mime === XLSX_MIME
  if (!isZip && !isXlsx) throw invalidResponse()

  const mime: typeof XLSX_MIME | typeof ZIP_MIME = isZip ? ZIP_MIME : XLSX_MIME
  const maxBytes = isZip ? PROGRESSIVE_ZIP_MAX_BYTES : PROGRESSIVE_XLSX_MAX_BYTES
  if (
    response.blob.type !== mime ||
    response.blob.size <= 0 ||
    response.blob.size > maxBytes
  ) {
    throw invalidResponse()
  }

  const { articleCount, editableCount, operatorCount, partCount, filename } =
    response
  if (
    !isNonNegativeSafeInt(articleCount) ||
    articleCount < 1 ||
    !isNonNegativeSafeInt(editableCount) ||
    !isNonNegativeSafeInt(operatorCount) ||
    editableCount + operatorCount > articleCount ||
    !isNonNegativeSafeInt(partCount) ||
    partCount < 1 ||
    (isZip ? partCount < 2 : partCount !== 1)
  ) {
    throw invalidResponse()
  }

  if (
    typeof filename !== "string" ||
    !SAFE_FILENAME_PATTERN.test(filename) ||
    (isZip && !filename.toLowerCase().endsWith(".zip")) ||
    (!isZip && !filename.toLowerCase().endsWith(".xlsx"))
  ) {
    throw invalidResponse()
  }

  return {
    blob: response.blob,
    mime,
    filename,
    articleCount,
    editableCount,
    operatorCount,
    partCount,
    isZip,
  }
}

export function parseProgressiveValidateResult(
  value: unknown
): ProgressiveValidateResult {
  if (!isRecord(value)) throw invalidResponse()
  const counts = parseProgressiveRoundCounts(value)

  if (value.state === "NO_WRITE") {
    if (counts.readyCount !== 0) throw invalidResponse()
    const correctionId = parseCorrectionIdForRemaining(
      value.correctionId,
      counts.remainingCount
    )
    return {
      ...counts,
      state: "NO_WRITE",
      correctionId,
    }
  }

  if (value.state === "PREVIEW") {
    const { previewId, expiresAt, recoveryExpiresAt, articles } = value
    if (
      !isUuid(previewId) ||
      !isPositiveExpiry(expiresAt) ||
      !isPositiveExpiry(recoveryExpiresAt) ||
      recoveryExpiresAt < expiresAt ||
      counts.readyCount < 1 ||
      counts.readyCount > MAX_ARTICLES ||
      !Array.isArray(articles) ||
      articles.length !== counts.readyCount
    ) {
      throw invalidResponse()
    }

    const seen = new Set<string>()
    const parsedArticles: ImportPreviewArticle[] = []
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
      parsedArticles.push({ id, sku, batch })
    }

    return {
      ...counts,
      state: "PREVIEW",
      previewId: previewId.toLowerCase(),
      expiresAt,
      recoveryExpiresAt,
      articles: parsedArticles,
    }
  }

  throw invalidResponse()
}

export function parseProgressiveReceipt(
  value: unknown,
  expectedPreviewId: string
): ProgressiveCommitted {
  if (!isRecord(value) || !isUuid(expectedPreviewId)) throw invalidResponse()
  const counts = parseProgressiveRoundCounts(value)
  const {
    state,
    previewId,
    committedCount,
    correctionId,
    fetchedAt,
    businessTimezone,
  } = value

  if (
    state !== "COMMITTED" ||
    !isUuid(previewId) ||
    previewId.toLowerCase() !== expectedPreviewId.toLowerCase() ||
    counts.readyCount < 1 ||
    counts.readyCount > MAX_ARTICLES ||
    !isNonNegativeSafeInt(committedCount) ||
    committedCount !== counts.readyCount ||
    !isTimestamp(fetchedAt) ||
    typeof businessTimezone !== "string" ||
    businessTimezone.trim() === ""
  ) {
    throw invalidResponse()
  }

  const parsedCorrectionId = parseCorrectionIdForRemaining(
    correctionId,
    counts.remainingCount
  )

  return {
    ...counts,
    state: "COMMITTED",
    previewId: previewId.toLowerCase(),
    committedCount,
    correctionId: parsedCorrectionId,
    fetchedAt,
    businessTimezone,
  }
}

export function parseProgressiveStatus(
  value: unknown,
  expectedPreviewId: string
): ProgressiveStatus {
  if (!isRecord(value) || !isUuid(expectedPreviewId)) throw invalidResponse()
  if (value.state === "COMMITTED") {
    return parseProgressiveReceipt(value, expectedPreviewId)
  }
  if (value.state === "NOT_COMMITTED" || value.state === "UNCONFIRMED") {
    if (
      !isUuid(value.previewId) ||
      value.previewId.toLowerCase() !== expectedPreviewId.toLowerCase()
    ) {
      throw invalidResponse()
    }
    return {
      previewId: value.previewId.toLowerCase(),
      state: value.state,
    }
  }
  throw invalidResponse()
}

export function downloadProgressiveBlob(
  blob: Blob,
  filename: string,
  port: DownloadPort = browserDownloadPort()
): void {
  const isZip = blob instanceof Blob && blob.type === ZIP_MIME
  const isXlsx = blob instanceof Blob && blob.type === XLSX_MIME
  const maxBytes = isZip ? PROGRESSIVE_ZIP_MAX_BYTES : PROGRESSIVE_XLSX_MAX_BYTES
  if (
    (!isZip && !isXlsx) ||
    blob.size <= 0 ||
    blob.size > maxBytes ||
    typeof filename !== "string" ||
    !SAFE_FILENAME_PATTERN.test(filename) ||
    (isZip && !filename.toLowerCase().endsWith(".zip")) ||
    (!isZip && !filename.toLowerCase().endsWith(".xlsx"))
  ) {
    throw invalidResponse()
  }

  const url = port.createObjectURL(blob)
  try {
    port.deliver(url, filename)
  } catch (error) {
    port.revokeObjectURL(url)
    throw error
  }
  port.schedule(() => port.revokeObjectURL(url))
}

export function readStoredOperation(
  storage: StoragePort | null,
  identityKey: string
): StoredImportOperation | null {
  if (!storage || !identityKey) return null
  try {
    const raw = storage.getItem(`${OPERATION_STORAGE_PREFIX}${identityKey}`)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (isRecord(parsed)) {
        if (
          parsed.kind === "progressive" &&
          isUuid(parsed.previewId) &&
          isPositiveExpiry(parsed.recoveryExpiresAt) &&
          typeof parsed.uncertain === "boolean"
        ) {
          return {
            kind: "progressive",
            previewId: parsed.previewId.toLowerCase(),
            recoveryExpiresAt: parsed.recoveryExpiresAt,
            uncertain: parsed.uncertain,
          }
        }
        if (
          parsed.kind === "legacy" &&
          isUuid(parsed.exportId) &&
          isPositiveExpiry(parsed.expiresAt) &&
          typeof parsed.uncertain === "boolean"
        ) {
          return {
            kind: "legacy",
            exportId: parsed.exportId.toLowerCase(),
            expiresAt: parsed.expiresAt,
            uncertain: parsed.uncertain,
          }
        }
      }
    }

    // Fallback: migrate an in-flight v1 uncertain lock if present from before upgrade.
    if (storage.getItem(`${LEGACY_AMBIGUITY_PREFIX}${identityKey}`) === "1") {
      const legacyRaw = storage.getItem(`${LEGACY_POINTER_PREFIX}${identityKey}`)
      if (legacyRaw) {
        const legacyParsed: unknown = JSON.parse(legacyRaw)
        if (
          isRecord(legacyParsed) &&
          isUuid(legacyParsed.exportId) &&
          isPositiveExpiry(legacyParsed.expiresAt)
        ) {
          return {
            kind: "legacy",
            exportId: legacyParsed.exportId.toLowerCase(),
            expiresAt: legacyParsed.expiresAt,
            uncertain: true,
          }
        }
      }
    }
  } catch {
    // Storage unavailable or corrupted: treat as no stored operation.
  }
  return null
}

export function writeStoredOperation(
  storage: StoragePort | null,
  identityKey: string,
  operation: StoredImportOperation
): void {
  if (!storage || !identityKey) return
  try {
    const payload =
      operation.kind === "progressive"
        ? {
            kind: "progressive",
            previewId: operation.previewId.toLowerCase(),
            recoveryExpiresAt: operation.recoveryExpiresAt,
            uncertain: Boolean(operation.uncertain),
          }
        : {
            kind: "legacy",
            exportId: operation.exportId.toLowerCase(),
            expiresAt: operation.expiresAt,
            uncertain: Boolean(operation.uncertain),
          }
    storage.setItem(
      `${OPERATION_STORAGE_PREFIX}${identityKey}`,
      JSON.stringify(payload)
    )
  } catch {
    // In-memory state remains active when sessionStorage is blocked.
  }
}

export function clearStoredOperation(
  storage: StoragePort | null,
  identityKey: string
): void {
  if (!storage || !identityKey) return
  try {
    storage.removeItem(`${OPERATION_STORAGE_PREFIX}${identityKey}`)
    storage.removeItem(`${LEGACY_AMBIGUITY_PREFIX}${identityKey}`)
    storage.removeItem(`${LEGACY_POINTER_PREFIX}${identityKey}`)
  } catch {
    // Ignore storage removal errors.
  }
}

export function isStoredOperationLocked(
  storage: StoragePort | null,
  identityKey: string
): boolean {
  const op = readStoredOperation(storage, identityKey)
  if (op?.uncertain) return true
  if (!storage || !identityKey) return false
  try {
    return storage.getItem(`${LEGACY_AMBIGUITY_PREFIX}${identityKey}`) === "1"
  } catch {
    return false
  }
}

export function isConfirmUnlockableError(error: unknown): boolean {
  return (
    error instanceof SessionError &&
    (error.code === "IMPORT_PREVIEW_STALE" || error.code === "PREVIEW_EXPIRED")
  )
}

export type RecoveryOutcome =
  | { kind: "none" }
  | { kind: "progressive_committed"; receipt: ProgressiveCommitted }
  | { kind: "legacy_committed"; exportId: string; committedCount: number }
  | { kind: "still_uncertain"; operation: StoredImportOperation; message: string }

function normalizeFallbackOperation(
  operation: StoredImportOperation | null | undefined
): StoredImportOperation | null {
  if (!operation) return null
  if (
    operation.kind === "progressive" &&
    isUuid(operation.previewId) &&
    isPositiveExpiry(operation.recoveryExpiresAt) &&
    typeof operation.uncertain === "boolean"
  ) {
    return {
      kind: "progressive",
      previewId: operation.previewId.toLowerCase(),
      recoveryExpiresAt: operation.recoveryExpiresAt,
      uncertain: operation.uncertain,
    }
  }
  if (
    operation.kind === "legacy" &&
    isUuid(operation.exportId) &&
    isPositiveExpiry(operation.expiresAt) &&
    typeof operation.uncertain === "boolean"
  ) {
    return {
      kind: "legacy",
      exportId: operation.exportId.toLowerCase(),
      expiresAt: operation.expiresAt,
      uncertain: operation.uncertain,
    }
  }
  return null
}

export async function recoverStoredOperation(params: {
  storage: StoragePort | null
  identityKey: string
  fallbackOperation?: StoredImportOperation | null
  now?: () => number
  getProgressiveStatus: (previewId: string) => Promise<ProgressiveFeedbackFileResponse>
  getLegacyStatus: (exportId: string) => Promise<unknown>
}): Promise<RecoveryOutcome> {
  const {
    storage,
    identityKey,
    fallbackOperation = null,
    getProgressiveStatus,
    getLegacyStatus,
  } = params
  const currentNow = (params.now ?? Date.now)()
  const operation =
    readStoredOperation(storage, identityKey) ??
    normalizeFallbackOperation(fallbackOperation)
  if (!operation || !operation.uncertain) {
    return { kind: "none" }
  }

  if (operation.kind === "progressive") {
    if (operation.recoveryExpiresAt <= currentNow) {
      return {
        kind: "still_uncertain",
        operation,
        message:
          "Masa pemulihan otomatis operasi telah berakhir. Periksa daftar artikel atau hubungi operator sebelum mencoba ulang.",
      }
    }
    try {
      const response = await getProgressiveStatus(operation.previewId)
      const status = parseProgressiveStatus(response.value, operation.previewId)
      if (status.state === "COMMITTED") {
        clearStoredOperation(storage, identityKey)
        return { kind: "progressive_committed", receipt: status }
      }
      return {
        kind: "still_uncertain",
        operation,
        message:
          "Status belum membuktikan commit. Lock tetap aktif; periksa kembali atau hubungi operator.",
      }
    } catch (caught) {
      return {
        kind: "still_uncertain",
        operation,
        message:
          caught instanceof Error
            ? caught.message
            : "Status belum dapat diperiksa. Lock tetap aktif.",
      }
    }
  }

  // Legacy v1 operation recovery
  if (operation.expiresAt <= currentNow) {
    return {
      kind: "still_uncertain",
      operation,
      message:
        "Masa berlaku export lama telah berakhir. Periksa daftar artikel atau hubungi operator sebelum mencoba ulang.",
    }
  }
  try {
    const raw = await getLegacyStatus(operation.exportId)
    const status = parseImportStatus(raw, operation.exportId)
    if (status.state === "COMMITTED") {
      clearStoredOperation(storage, identityKey)
      return {
        kind: "legacy_committed",
        exportId: operation.exportId,
        committedCount: status.committedCount,
      }
    }
    return {
      kind: "still_uncertain",
      operation,
      message:
        "Status belum membuktikan commit. Lock tetap aktif; hubungi operator.",
    }
  } catch (caught) {
    return {
      kind: "still_uncertain",
      operation,
      message:
        caught instanceof Error
          ? caught.message
          : "Status belum dapat diperiksa. Lock tetap aktif.",
    }
  }
}
