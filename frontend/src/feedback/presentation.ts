import type { FeedbackView } from "./api.ts"

export type FeedbackResultField = {
  label: string
  value: string
  mono?: boolean
}

export function feedbackResultFields(
  feedback: FeedbackView
): FeedbackResultField[] {
  const fields: FeedbackResultField[] = [
    { label: "ID Feedback", value: feedback.id, mono: true },
    { label: "TP Sloc", value: feedback.tpSloc },
    { label: "Qty TP", value: feedback.qtyTp, mono: true },
    {
      label: "No. Article Document",
      value: feedback.articleDocument,
      mono: true,
    },
    { label: "Alasan Tidak di TP", value: feedback.reasonNotTp },
    { label: "Nomor Receipt", value: feedback.receipt, mono: true },
    { label: "Tujuan TP Sebelumnya", value: feedback.previousDestination },
    {
      label: "No. Article Document Sebelumnya",
      value: feedback.previousDocument,
      mono: true,
    },
    { label: "Detail Alasan", value: feedback.detailReason },
    { label: "PIC", value: feedback.pic, mono: true },
    { label: "Waktu Simpan", value: feedback.createdAt, mono: true },
  ]
  return fields.filter(({ value }) => value.trim() !== "")
}
