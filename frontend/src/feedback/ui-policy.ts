import { classifySubmitError } from "./api.ts"

export function feedbackCloseDecision(
  pending: boolean,
  dirty: boolean
): "block" | "confirm" | "close" {
  return pending ? "block" : dirty ? "confirm" : "close"
}

export function submitErrorToast(
  kind: ReturnType<typeof classifySubmitError>["kind"]
): { type: "info" | "warning" | "error"; title: string } | null {
  if (kind === "auth") return null
  if (kind === "feedback_exists") {
    return { type: "info", title: "Feedback sudah tersimpan." }
  }
  if (kind === "ambiguous") {
    return { type: "warning", title: "Hasil simpan belum terkonfirmasi." }
  }
  return { type: "error", title: "Feedback gagal disimpan." }
}
