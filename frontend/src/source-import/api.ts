import { SessionError } from "../auth/session.ts"

export const SOURCE_HEADERS = Object.freeze([
  "Incomplete Date",
  "Invoice Date",
  "BU",
  "Channel",
  "Store Code",
  "Store Name",
  "Invoice No",
  "SKU",
  "SKU Name",
  "Reason",
  "Total Unrealized Sales",
  "QTY Incomplete",
])

export const TOTAL_STEPS = 4

export type SourceClassification = "fresh" | "duplicate" | "invalid"

export type SourceRowIssue = {
  rowNumber: number | null
  column: string
  code: string
  reason: string
}

export type SourceRow = {
  rowNumber: number
  values: string[]
  issues: SourceRowIssue[]
  classification: SourceClassification
  reason: string
  keyD?: string
  batch?: string | null
  firstRowNumber?: number
}

export type SourceHistoryIssue = {
  rowNumber: number | null
  code: string
  reason: string
}

export type SourcePreview = {
  total: number
  fresh: number
  duplicate: number
  invalid: number
  canConfirm: boolean
  historyIssues: SourceHistoryIssue[]
  rows: SourceRow[]
  previewId: string
  batch: string
}

export type SourceReceipt = {
  inserted: number
  skipped: number
  batch: string
}

export type SourcePhase =
  | "queued"
  | "checking"
  | "preparing"
  | "writing"
  | "verifying"
  | "committed"
  | "unconfirmed"

export type SourceStatus = {
  completedSteps: number
  totalSteps: number
  phase: SourcePhase
  receipt: SourceReceipt | null
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const CLASSIFICATIONS: readonly SourceClassification[] = [
  "fresh",
  "duplicate",
  "invalid",
]
const PHASES: readonly SourcePhase[] = [
  "queued",
  "checking",
  "preparing",
  "writing",
  "verifying",
  "committed",
  "unconfirmed",
]
const TERMINAL_PHASES: readonly SourcePhase[] = ["committed", "unconfirmed"]

function invalidResponse(message = "Respons preview sumber tidak valid."): SessionError {
  return new SessionError("INVALID_RESPONSE", 502, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value)
}

function isSafeCell(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2000) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    // Control characters and non-characters never appear in a valid source cell.
    if (
      (code <= 0x08) ||
      (code >= 0x0b && code <= 0x0c) ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      return false
    }
  }
  return true
}

function isClassification(value: unknown): value is SourceClassification {
  return CLASSIFICATIONS.includes(value as SourceClassification)
}

function isPhase(value: unknown): value is SourcePhase {
  return PHASES.includes(value as SourcePhase)
}

function parseIssue(value: unknown): SourceRowIssue {
  if (!isRecord(value)) throw invalidResponse()
  const { rowNumber, column, code, reason } = value
  if (
    (rowNumber !== null && !isNonNegativeInt(rowNumber)) ||
    typeof column !== "string" ||
    column.trim() === "" ||
    typeof code !== "string" ||
    code.trim() === "" ||
    typeof reason !== "string"
  ) {
    throw invalidResponse()
  }
  return { rowNumber, column, code, reason }
}

function parseRow(value: unknown): SourceRow {
  if (!isRecord(value)) throw invalidResponse()
  const { rowNumber, values, issues, classification, reason, keyD, batch, firstRowNumber } =
    value
  if (
    !isNonNegativeInt(rowNumber) ||
    rowNumber < 2 ||
    !Array.isArray(values) ||
    values.length !== SOURCE_HEADERS.length ||
    values.some((cell) => !isSafeCell(cell)) ||
    !Array.isArray(issues) ||
    !isClassification(classification) ||
    typeof reason !== "string"
  ) {
    throw invalidResponse()
  }
  const row: SourceRow = {
    rowNumber,
    values: [...values],
    issues: issues.map(parseIssue),
    classification,
    reason,
  }
  if (keyD !== undefined) {
    if (typeof keyD !== "string" || keyD === "") throw invalidResponse()
    row.keyD = keyD
  }
  if (batch !== undefined) {
    if (batch !== null && (typeof batch !== "string" || batch.trim() === "")) {
      throw invalidResponse()
    }
    row.batch = batch
  }
  if (firstRowNumber !== undefined) {
    if (!isNonNegativeInt(firstRowNumber) || firstRowNumber < 2) throw invalidResponse()
    row.firstRowNumber = firstRowNumber
  }
  return row
}

function parseHistoryIssue(value: unknown): SourceHistoryIssue {
  if (!isRecord(value)) throw invalidResponse()
  const { rowNumber, code, reason } = value
  if (
    (rowNumber !== null && !isNonNegativeInt(rowNumber)) ||
    typeof code !== "string" ||
    code.trim() === "" ||
    typeof reason !== "string"
  ) {
    throw invalidResponse()
  }
  return { rowNumber, code, reason }
}

export function parseSourcePreview(value: unknown): SourcePreview {
  if (!isRecord(value)) throw invalidResponse()
  const {
    total,
    fresh,
    duplicate,
    invalid,
    canConfirm,
    historyIssues,
    rows,
    previewId,
    batch,
  } = value

  if (
    !isNonNegativeInt(total) ||
    !isNonNegativeInt(fresh) ||
    !isNonNegativeInt(duplicate) ||
    !isNonNegativeInt(invalid) ||
    fresh + duplicate + invalid !== total ||
    typeof canConfirm !== "boolean" ||
    !Array.isArray(historyIssues) ||
    !Array.isArray(rows) ||
    rows.length !== total ||
    !isUuid(previewId) ||
    typeof batch !== "string" ||
    batch.trim() === ""
  ) {
    throw invalidResponse()
  }

  const parsedRows = rows.map(parseRow)
  const counted = { fresh: 0, duplicate: 0, invalid: 0 }
  for (const row of parsedRows) counted[row.classification] += 1
  if (
    counted.fresh !== fresh ||
    counted.duplicate !== duplicate ||
    counted.invalid !== invalid
  ) {
    throw invalidResponse()
  }

  const expectedConfirm =
    fresh > 0 && invalid === 0 && historyIssues.length === 0
  if (canConfirm !== expectedConfirm) throw invalidResponse()

  return {
    total,
    fresh,
    duplicate,
    invalid,
    canConfirm,
    historyIssues: historyIssues.map(parseHistoryIssue),
    rows: parsedRows,
    previewId: previewId.toLowerCase(),
    batch,
  }
}

export function parseSourceReceipt(value: unknown): SourceReceipt {
  if (!isRecord(value)) throw invalidResponse()
  const { inserted, skipped, batch } = value
  if (
    !isNonNegativeInt(inserted) ||
    !isNonNegativeInt(skipped) ||
    typeof batch !== "string" ||
    batch.trim() === ""
  ) {
    throw invalidResponse()
  }
  return { inserted, skipped, batch }
}

export function parseSourceStatus(value: unknown): SourceStatus {
  if (!isRecord(value)) throw invalidResponse()
  const { completedSteps, totalSteps, phase, receipt } = value
  if (
    !isNonNegativeInt(completedSteps) ||
    completedSteps > TOTAL_STEPS ||
    totalSteps !== TOTAL_STEPS ||
    !isPhase(phase) ||
    !(receipt === null || receipt === undefined || isRecord(receipt))
  ) {
    throw invalidResponse()
  }
  const parsedReceipt =
    receipt === null || receipt === undefined ? null : parseSourceReceipt(receipt)
  if (phase === "committed" && parsedReceipt === null) throw invalidResponse()
  if (phase !== "committed" && parsedReceipt !== null) throw invalidResponse()
  return {
    completedSteps,
    totalSteps,
    phase,
    receipt: parsedReceipt,
  }
}

export function isTerminalPhase(phase: SourcePhase): boolean {
  return TERMINAL_PHASES.includes(phase)
}

export function saveLabel(fresh: number): string {
  return `Simpan ${fresh} Data baru`
}

export function canConfirm(
  summary: { fresh: number; invalid: number },
  busy: boolean
): boolean {
  return summary.fresh > 0 && summary.invalid === 0 && !busy
}

export function phaseLabel(phase: SourcePhase): string {
  switch (phase) {
    case "queued":
      return "Menunggu"
    case "checking":
      return "Memeriksa duplikat"
    case "preparing":
      return "Menyiapkan baris"
    case "writing":
      return "Menulis ke Sheets"
    case "verifying":
      return "Memverifikasi hasil"
    case "committed":
      return "Selesai"
    case "unconfirmed":
      return "Hasil belum pasti"
  }
}

export function stepPercent(completedSteps: number, totalSteps: number): number {
  if (totalSteps <= 0 || completedSteps <= 0) return 0
  if (completedSteps >= totalSteps) return 100
  return Math.round((completedSteps / totalSteps) * 100)
}

/**
 * Progress shown while saving. An unconfirmed write must never read as 100%,
 * so it is capped at the third step.
 */
export function displayPercent(status: SourceStatus): number {
  const percent = stepPercent(status.completedSteps, status.totalSteps)
  return status.phase === "unconfirmed" ? Math.min(percent, 75) : percent
}

export function successMessage(receipt: {
  inserted: number
  skipped: number
}): string {
  return `Upload berhasil. ${receipt.inserted.toLocaleString("id-ID")} data baru disimpan, ${receipt.skipped.toLocaleString("id-ID")} data sama dilewati.`
}

/** Rows that must be fixed before the file can be saved again. */
export function invalidRows(preview: SourcePreview): SourceRow[] {
  return preview.rows.filter((row) => row.classification === "invalid")
}

/** Key-D rows that share a key with a different payload. */
export function conflictingRows(preview: SourcePreview): SourceRow[] {
  return preview.rows.filter(
    (row) => row.classification === "duplicate" && row.reason === "Key D sama, isi berbeda"
  )
}

export function pageCount(total: number, pageSize: number): number {
  if (pageSize <= 0) return 1
  return Math.max(1, Math.ceil(total / pageSize))
}
