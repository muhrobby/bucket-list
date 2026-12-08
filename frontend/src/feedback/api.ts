import type { ArticleStatus } from "../articles/api.ts"
import { SessionError } from "../auth/session.ts"

export type TpOptionKind = "TP" | "NOT_TP"

export type TpOption = {
  id: string
  label: string
  kind: TpOptionKind
}

export type ReasonOptionKind = "SOLD" | "PREVIOUS_TP" | "OTHER" | "GENERAL"

export type ReasonOption = {
  id: string
  label: string
  kind: ReasonOptionKind
}

export type SubmitFeedback = {
  sourceVersion: string
  tpSlocId: string
  qtyTp: string
  articleDocument: string
  reasonId: string
  receipt: string
  previousDestination: string
  previousDocument: string
  detailReason: string
}

export type FeedbackView = {
  id: string
  tpSloc: string
  qtyTp: string
  articleDocument: string
  reasonNotTp: string
  receipt: string
  previousDestination: string
  previousDocument: string
  detailReason: string
  pic: string
  createdAt: string
  workStatus: string
}

export type FeedbackOptionsResponse = {
  tpSlocs: TpOption[]
  reasons: ReasonOption[]
  fetchedAt: string
  businessTimezone: string
}

export type FeedbackResultResponse = {
  feedback: FeedbackView | null
  articleStatus: ArticleStatus
  fetchedAt: string
  businessTimezone: string
}

export const FEEDBACK_OPTIONS_PATH = "/feedback-options"

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/
const REQUIRED_TP_KINDS: readonly TpOptionKind[] = ["NOT_TP", "TP"]
const REQUIRED_REASON_KINDS: readonly ReasonOptionKind[] = [
  "SOLD",
  "PREVIOUS_TP",
  "OTHER",
]

function invalidOptionsResponse(): SessionError {
  return new SessionError(
    "INVALID_RESPONSE",
    502,
    "Respons pilihan feedback tidak valid."
  )
}

function invalidResultResponse(): SessionError {
  return new SessionError(
    "INVALID_RESPONSE",
    502,
    "Respons feedback tidak valid."
  )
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

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) {
    return false
  }
  return !Number.isNaN(Date.parse(value))
}

function isArticleStatus(value: unknown): value is ArticleStatus {
  return value === "PENDING" || value === "DONE" || value === "REVIEW"
}

function isTpOptionKind(value: unknown): value is TpOptionKind {
  return value === "TP" || value === "NOT_TP"
}

function isReasonOptionKind(value: unknown): value is ReasonOptionKind {
  return (
    value === "SOLD" ||
    value === "PREVIOUS_TP" ||
    value === "OTHER" ||
    value === "GENERAL"
  )
}

export function feedbackPath(id: string): string {
  return `/articles/${encodeURIComponent(id)}/feedback`
}

export function parseFeedbackOptions(value: unknown): FeedbackOptionsResponse {
  if (!isRecord(value)) {
    throw invalidOptionsResponse()
  }

  const { tpSlocs, reasons, fetchedAt, businessTimezone } = value
  if (
    !Array.isArray(tpSlocs) ||
    tpSlocs.length === 0 ||
    !Array.isArray(reasons) ||
    reasons.length === 0 ||
    !isIsoTimestamp(fetchedAt) ||
    !isNonEmptyText(businessTimezone)
  ) {
    throw invalidOptionsResponse()
  }

  const seenTpIds = new Set<string>()
  const seenTpLabels = new Set<string>()
  const seenTpKinds = new Set<TpOptionKind>()
  const parsedTpSlocs: TpOption[] = []

  for (const item of tpSlocs) {
    if (!isRecord(item)) {
      throw invalidOptionsResponse()
    }
    const { id, label, kind } = item
    if (!isNonEmptyText(id) || !isNonEmptyText(label) || !isTpOptionKind(kind)) {
      throw invalidOptionsResponse()
    }
    if (seenTpIds.has(id) || seenTpLabels.has(label)) {
      throw invalidOptionsResponse()
    }
    seenTpIds.add(id)
    seenTpLabels.add(label)
    seenTpKinds.add(kind)
    parsedTpSlocs.push({ id, label, kind })
  }

  for (const requiredKind of REQUIRED_TP_KINDS) {
    if (!seenTpKinds.has(requiredKind)) {
      throw invalidOptionsResponse()
    }
  }

  const seenReasonIds = new Set<string>()
  const seenReasonLabels = new Set<string>()
  const seenReasonKinds = new Set<ReasonOptionKind>()
  const parsedReasons: ReasonOption[] = []

  for (const item of reasons) {
    if (!isRecord(item)) {
      throw invalidOptionsResponse()
    }
    const { id, label, kind } = item
    if (
      !isNonEmptyText(id) ||
      !isNonEmptyText(label) ||
      !isReasonOptionKind(kind)
    ) {
      throw invalidOptionsResponse()
    }
    if (seenReasonIds.has(id) || seenReasonLabels.has(label)) {
      throw invalidOptionsResponse()
    }
    seenReasonIds.add(id)
    seenReasonLabels.add(label)
    seenReasonKinds.add(kind)
    parsedReasons.push({ id, label, kind })
  }

  for (const requiredKind of REQUIRED_REASON_KINDS) {
    if (!seenReasonKinds.has(requiredKind)) {
      throw invalidOptionsResponse()
    }
  }

  return {
    tpSlocs: parsedTpSlocs,
    reasons: parsedReasons,
    fetchedAt,
    businessTimezone,
  }
}

export function parseFeedbackView(value: unknown): FeedbackView {
  if (!isRecord(value)) {
    throw invalidResultResponse()
  }

  const {
    id,
    tpSloc,
    qtyTp,
    articleDocument,
    reasonNotTp,
    receipt,
    previousDestination,
    previousDocument,
    detailReason,
    pic,
    createdAt,
    workStatus,
  } = value

  if (
    !isNonEmptyText(id) ||
    !isText(tpSloc) ||
    !isText(qtyTp) ||
    !isText(articleDocument) ||
    !isText(reasonNotTp) ||
    !isText(receipt) ||
    !isText(previousDestination) ||
    !isText(previousDocument) ||
    !isText(detailReason) ||
    !isText(pic) ||
    !isText(createdAt) ||
    !isText(workStatus)
  ) {
    throw invalidResultResponse()
  }

  return {
    id,
    tpSloc,
    qtyTp,
    articleDocument,
    reasonNotTp,
    receipt,
    previousDestination,
    previousDocument,
    detailReason,
    pic,
    createdAt,
    workStatus,
  }
}

export type ConfirmedFeedbackResultResponse = FeedbackResultResponse & {
  feedback: FeedbackView
  articleStatus: "DONE"
}

export type SubmitErrorClassification =
  | { kind: "auth" }
  | { kind: "validation"; message: string }
  | { kind: "source_changed"; message: string }
  | { kind: "feedback_exists"; message: string }
  | { kind: "review_required"; message: string }
  | { kind: "write_busy"; message: string }
  | { kind: "rate_limited"; message: string; retryAfterSeconds: number | null }
  | { kind: "ambiguous"; message: string }
  | { kind: "unavailable"; message: string }

export const AMBIGUOUS_SUBMIT_MESSAGE =
  "Hasil simpan belum terkonfirmasi. Periksa hasil sebelum mencoba lagi."

export function parseFeedbackResult(value: unknown): FeedbackResultResponse {
  if (!isRecord(value)) {
    throw invalidResultResponse()
  }

  const { feedback, articleStatus, fetchedAt, businessTimezone } = value
  if (
    !isArticleStatus(articleStatus) ||
    !isIsoTimestamp(fetchedAt) ||
    !isNonEmptyText(businessTimezone)
  ) {
    throw invalidResultResponse()
  }

  const parsedFeedback =
    feedback === null ? null : parseFeedbackView(feedback)

  return {
    feedback: parsedFeedback,
    articleStatus,
    fetchedAt,
    businessTimezone,
  }
}

export function parseSubmittedFeedbackResult(
  value: unknown
): ConfirmedFeedbackResultResponse {
  const parsed = parseFeedbackResult(value)
  if (parsed.feedback === null || parsed.articleStatus !== "DONE") {
    throw invalidResultResponse()
  }
  return {
    ...parsed,
    feedback: parsed.feedback,
    articleStatus: "DONE",
  }
}

export function classifySubmitError(error: unknown): SubmitErrorClassification {
  if (!(error instanceof SessionError)) {
    return { kind: "ambiguous", message: AMBIGUOUS_SUBMIT_MESSAGE }
  }

  if (error.status === 401 || error.status === 403) {
    return { kind: "auth" }
  }

  if (error.status === 400 || error.code === "INVALID_REQUEST") {
    return {
      kind: "validation",
      message: error.message || "Data feedback tidak valid. Periksa kembali isian Anda.",
    }
  }

  if (error.status === 409) {
    if (error.code === "SOURCE_CHANGED") {
      return {
        kind: "source_changed",
        message: error.message || "Data sumber berubah. Muat ulang artikel.",
      }
    }
    if (error.code === "FEEDBACK_EXISTS") {
      return {
        kind: "feedback_exists",
        message: error.message || "Feedback sudah tersimpan. Muat hasil feedback.",
      }
    }
    if (error.code === "REVIEW_REQUIRED") {
      return {
        kind: "review_required",
        message: error.message || "Data perlu review melalui AppSheet.",
      }
    }
    if (error.code === "WRITE_BUSY") {
      return {
        kind: "write_busy",
        message:
          error.message ||
          "Penulisan sedang berlangsung atau menunggu pemeriksaan operator.",
      }
    }
  }

  if (error.status === 429 || error.code === "RATE_LIMITED") {
    return {
      kind: "rate_limited",
      message:
        error.message || "Terlalu banyak percobaan. Silakan coba lagi nanti.",
      retryAfterSeconds: error.retryAfterSeconds,
    }
  }

  if (
    error.code === "TIMEOUT" ||
    error.code === "NETWORK_ERROR" ||
    error.code === "WRITE_UNCONFIRMED" ||
    error.code === "INVALID_RESPONSE"
  ) {
    return { kind: "ambiguous", message: AMBIGUOUS_SUBMIT_MESSAGE }
  }

  if (error.status === 503 && error.code === "SERVICE_UNAVAILABLE") {
    return {
      kind: "unavailable",
      message: error.message || "Layanan sementara tidak tersedia.",
    }
  }

  return { kind: "ambiguous", message: AMBIGUOUS_SUBMIT_MESSAGE }
}
