import type {
  FeedbackOptionsResponse,
  ReasonOption,
  SubmitFeedback,
  TpOption,
} from "./api.ts"

export type FeedbackOptionCatalog = Pick<
  FeedbackOptionsResponse,
  "tpSlocs" | "reasons"
>

export type EditableFeedbackField = Exclude<keyof SubmitFeedback, "sourceVersion">

export type FeedbackDraftErrors = Partial<Record<keyof SubmitFeedback, string>>

export const FEEDBACK_MAX_LENGTHS = {
  masterId: 64,
  qtyTp: 32,
  text: 256,
  detailReason: 2000,
} as const

export const FEEDBACK_FIELD_LABELS: Record<EditableFeedbackField, string> = {
  tpSlocId: "TP Sloc",
  qtyTp: "Qty TP",
  articleDocument: "No. Article Document",
  reasonId: "Alasan Tidak di TP",
  receipt: "Nomor Receipt",
  previousDestination: "Tujuan TP Sebelumnya",
  previousDocument: "No. Article Document Sebelumnya",
  detailReason: "Detail Alasan",
}

const EDITABLE_FIELD_ORDER: readonly EditableFeedbackField[] = [
  "tpSlocId",
  "qtyTp",
  "articleDocument",
  "reasonId",
  "receipt",
  "previousDestination",
  "previousDocument",
  "detailReason",
]

const SOURCE_VERSION_PATTERN = /^[a-f0-9]{64}$/
const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const POSITIVE_DIGIT_PATTERN = /[1-9]/

function isValidPositiveDecimal(value: string): boolean {
  return DECIMAL_PATTERN.test(value) && POSITIVE_DIGIT_PATTERN.test(value)
}

export function emptyFeedback(sourceVersion: string): SubmitFeedback {
  return {
    sourceVersion,
    tpSlocId: "",
    qtyTp: "",
    articleDocument: "",
    reasonId: "",
    receipt: "",
    previousDestination: "",
    previousDocument: "",
    detailReason: "",
  }
}

export function isFeedbackDraftDirty(draft: SubmitFeedback): boolean {
  return EDITABLE_FIELD_ORDER.some((key) => draft[key] !== "")
}

export function findTpOption(
  tpSlocId: string,
  options: FeedbackOptionCatalog
): TpOption | undefined {
  return options.tpSlocs.find((option) => option.id === tpSlocId)
}

export function findReasonOption(
  reasonId: string,
  options: FeedbackOptionCatalog
): ReasonOption | undefined {
  return options.reasons.find((option) => option.id === reasonId)
}

export function pruneDraft(
  draft: SubmitFeedback,
  options: FeedbackOptionCatalog
): SubmitFeedback {
  const tpOption = findTpOption(draft.tpSlocId, options)

  if (!tpOption) {
    return {
      sourceVersion: draft.sourceVersion,
      tpSlocId: draft.tpSlocId,
      qtyTp: "",
      articleDocument: "",
      reasonId: "",
      receipt: "",
      previousDestination: "",
      previousDocument: "",
      detailReason: "",
    }
  }

  if (tpOption.kind === "TP") {
    return {
      sourceVersion: draft.sourceVersion,
      tpSlocId: draft.tpSlocId,
      qtyTp: draft.qtyTp,
      articleDocument: draft.articleDocument,
      reasonId: "",
      receipt: "",
      previousDestination: "",
      previousDocument: "",
      detailReason: "",
    }
  }

  const reasonOption = findReasonOption(draft.reasonId, options)

  return {
    sourceVersion: draft.sourceVersion,
    tpSlocId: draft.tpSlocId,
    qtyTp: "",
    articleDocument: "",
    reasonId: draft.reasonId,
    receipt: reasonOption?.kind === "SOLD" ? draft.receipt : "",
    previousDestination:
      reasonOption?.kind === "PREVIOUS_TP" ? draft.previousDestination : "",
    previousDocument:
      reasonOption?.kind === "PREVIOUS_TP" ? draft.previousDocument : "",
    detailReason: draft.detailReason,
  }
}

export function getClearedFieldKeys(
  candidate: SubmitFeedback,
  pruned: SubmitFeedback
): EditableFeedbackField[] {
  return EDITABLE_FIELD_ORDER.filter(
    (key) => candidate[key].trim() !== "" && pruned[key] === ""
  )
}

export function normalizeDraftForSubmit(
  draft: SubmitFeedback,
  options: FeedbackOptionCatalog
): SubmitFeedback {
  const pruned = pruneDraft(draft, options)
  return {
    sourceVersion: pruned.sourceVersion,
    tpSlocId: pruned.tpSlocId,
    qtyTp: pruned.qtyTp.trim(),
    articleDocument: pruned.articleDocument.trim(),
    reasonId: pruned.reasonId,
    receipt: pruned.receipt.trim(),
    previousDestination: pruned.previousDestination.trim(),
    previousDocument: pruned.previousDocument.trim(),
    detailReason: pruned.detailReason.trim(),
  }
}

export function validateDraft(
  draft: SubmitFeedback,
  options: FeedbackOptionCatalog
): FeedbackDraftErrors {
  const errors: FeedbackDraftErrors = {}

  if (!SOURCE_VERSION_PATTERN.test(draft.sourceVersion)) {
    errors.sourceVersion = "Versi data sumber tidak valid. Muat ulang artikel."
  }

  const qtyTp = draft.qtyTp.trim()
  const articleDocument = draft.articleDocument.trim()
  const receipt = draft.receipt.trim()
  const previousDestination = draft.previousDestination.trim()
  const previousDocument = draft.previousDocument.trim()
  const detailReason = draft.detailReason.trim()

  const tpOption =
    draft.tpSlocId.length <= FEEDBACK_MAX_LENGTHS.masterId
      ? findTpOption(draft.tpSlocId, options)
      : undefined

  if (draft.tpSlocId === "") {
    errors.tpSlocId = "Pilih tujuan TP Sloc."
  } else if (!tpOption) {
    errors.tpSlocId = "Pilihan TP Sloc tidak valid."
  }

  if (tpOption?.kind === "TP") {
    if (qtyTp === "") {
      errors.qtyTp = "Qty TP wajib diisi."
    } else if (qtyTp.length > FEEDBACK_MAX_LENGTHS.qtyTp) {
      errors.qtyTp = `Qty TP maksimal ${FEEDBACK_MAX_LENGTHS.qtyTp} karakter.`
    } else if (!isValidPositiveDecimal(qtyTp)) {
      errors.qtyTp =
        "Qty TP harus berupa angka desimal positif dengan titik (contoh: 5 atau 2.5)."
    }

    if (articleDocument === "") {
      errors.articleDocument = "No. Article Document wajib diisi."
    } else if (articleDocument.length > FEEDBACK_MAX_LENGTHS.text) {
      errors.articleDocument = `No. Article Document maksimal ${FEEDBACK_MAX_LENGTHS.text} karakter.`
    }

    if (draft.reasonId !== "") {
      errors.reasonId = "Alasan Tidak di TP harus kosong untuk pilihan TP."
    }
    if (receipt !== "") {
      errors.receipt = "Nomor Receipt harus kosong untuk pilihan TP."
    }
    if (previousDestination !== "") {
      errors.previousDestination =
        "Tujuan TP Sebelumnya harus kosong untuk pilihan TP."
    }
    if (previousDocument !== "") {
      errors.previousDocument =
        "No. Article Document Sebelumnya harus kosong untuk pilihan TP."
    }
    if (detailReason !== "") {
      errors.detailReason = "Detail Alasan harus kosong untuk pilihan TP."
    }

    return errors
  }

  if (tpOption?.kind === "NOT_TP") {
    if (qtyTp !== "") {
      errors.qtyTp = "Qty TP harus kosong untuk Tidak di TP."
    }
    if (articleDocument !== "") {
      errors.articleDocument =
        "No. Article Document harus kosong untuk Tidak di TP."
    }

    const reasonOption =
      draft.reasonId.length <= FEEDBACK_MAX_LENGTHS.masterId
        ? findReasonOption(draft.reasonId, options)
        : undefined

    if (draft.reasonId === "") {
      errors.reasonId = "Pilih alasan Tidak di TP."
    } else if (!reasonOption) {
      errors.reasonId = "Pilihan alasan Tidak di TP tidak valid."
    }

    if (detailReason.length > FEEDBACK_MAX_LENGTHS.detailReason) {
      errors.detailReason = `Detail Alasan maksimal ${FEEDBACK_MAX_LENGTHS.detailReason} karakter.`
    }

    if (reasonOption?.kind === "SOLD") {
      if (receipt === "") {
        errors.receipt = "Nomor Receipt wajib diisi."
      } else if (receipt.length > FEEDBACK_MAX_LENGTHS.text) {
        errors.receipt = `Nomor Receipt maksimal ${FEEDBACK_MAX_LENGTHS.text} karakter.`
      }

      if (previousDestination !== "") {
        errors.previousDestination =
          "Tujuan TP Sebelumnya harus kosong untuk alasan ini."
      }
      if (previousDocument !== "") {
        errors.previousDocument =
          "No. Article Document Sebelumnya harus kosong untuk alasan ini."
      }
    } else if (reasonOption?.kind === "PREVIOUS_TP") {
      if (previousDestination === "") {
        errors.previousDestination = "Tujuan TP Sebelumnya wajib diisi."
      } else if (previousDestination.length > FEEDBACK_MAX_LENGTHS.text) {
        errors.previousDestination = `Tujuan TP Sebelumnya maksimal ${FEEDBACK_MAX_LENGTHS.text} karakter.`
      }

      if (previousDocument === "") {
        errors.previousDocument = "No. Article Document Sebelumnya wajib diisi."
      } else if (previousDocument.length > FEEDBACK_MAX_LENGTHS.text) {
        errors.previousDocument = `No. Article Document Sebelumnya maksimal ${FEEDBACK_MAX_LENGTHS.text} karakter.`
      }

      if (receipt !== "") {
        errors.receipt = "Nomor Receipt harus kosong untuk alasan ini."
      }
    } else if (reasonOption?.kind === "OTHER") {
      if (detailReason === "") {
        errors.detailReason = "Detail Alasan wajib diisi untuk pilihan Lainnya."
      }

      if (receipt !== "") {
        errors.receipt = "Nomor Receipt harus kosong untuk alasan ini."
      }
      if (previousDestination !== "") {
        errors.previousDestination =
          "Tujuan TP Sebelumnya harus kosong untuk alasan ini."
      }
      if (previousDocument !== "") {
        errors.previousDocument =
          "No. Article Document Sebelumnya harus kosong untuk alasan ini."
      }
    } else if (reasonOption?.kind === "GENERAL") {
      if (receipt !== "") {
        errors.receipt = "Nomor Receipt harus kosong untuk alasan ini."
      }
      if (previousDestination !== "") {
        errors.previousDestination =
          "Tujuan TP Sebelumnya harus kosong untuk alasan ini."
      }
      if (previousDocument !== "") {
        errors.previousDocument =
          "No. Article Document Sebelumnya harus kosong untuk alasan ini."
      }
    }

    return errors
  }

  return errors
}
