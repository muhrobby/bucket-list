import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react"
import { AlertCircleIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { DialogFooter } from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import type { SubmitFeedback } from "./api"
import {
  FEEDBACK_FIELD_LABELS,
  emptyFeedback,
  findReasonOption,
  findTpOption,
  getClearedFieldKeys,
  isFeedbackDraftDirty,
  normalizeDraftForSubmit,
  pruneDraft,
  validateDraft,
  type EditableFeedbackField,
  type FeedbackDraftErrors,
  type FeedbackOptionCatalog,
} from "./form"

export type FeedbackFormProps = {
  sourceVersion: string
  options: FeedbackOptionCatalog
  pending?: boolean
  disabled?: boolean
  onSubmit: (payload: SubmitFeedback) => void | Promise<void>
  onDirtyChange?: (dirty: boolean) => void
}

type PendingBranchChange = {
  pruned: SubmitFeedback
  clearedKeys: EditableFeedbackField[]
}

const FOCUS_ORDER: readonly EditableFeedbackField[] = [
  "tpSlocId",
  "qtyTp",
  "articleDocument",
  "reasonId",
  "receipt",
  "previousDestination",
  "previousDocument",
  "detailReason",
]

export function FeedbackForm({
  sourceVersion,
  options,
  pending = false,
  disabled = false,
  onSubmit,
  onDirtyChange,
}: FeedbackFormProps) {
  const [draft, setDraft] = useState<SubmitFeedback>(() =>
    emptyFeedback(sourceVersion)
  )
  const [errors, setErrors] = useState<FeedbackDraftErrors>({})
  const [pendingBranchChange, setPendingBranchChange] =
    useState<PendingBranchChange | null>(null)

  const tpSlocRef = useRef<HTMLButtonElement>(null)
  const qtyTpRef = useRef<HTMLInputElement>(null)
  const articleDocumentRef = useRef<HTMLInputElement>(null)
  const reasonRef = useRef<HTMLButtonElement>(null)
  const receiptRef = useRef<HTMLInputElement>(null)
  const previousDestinationRef = useRef<HTMLInputElement>(null)
  const previousDocumentRef = useRef<HTMLInputElement>(null)
  const detailReasonRef = useRef<HTMLTextAreaElement>(null)

  const isDisabled = pending || disabled
  const currentDraft: SubmitFeedback =
    draft.sourceVersion === sourceVersion
      ? draft
      : { ...draft, sourceVersion }

  const dirty = isFeedbackDraftDirty(currentDraft)

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  const selectedTp = findTpOption(currentDraft.tpSlocId, options)
  const selectedReason =
    selectedTp?.kind === "NOT_TP"
      ? findReasonOption(currentDraft.reasonId, options)
      : undefined

  function focusFirstInvalidField(nextErrors: FeedbackDraftErrors) {
    const fieldRefs: Record<
      EditableFeedbackField,
      HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | null
    > = {
      tpSlocId: tpSlocRef.current,
      qtyTp: qtyTpRef.current,
      articleDocument: articleDocumentRef.current,
      reasonId: reasonRef.current,
      receipt: receiptRef.current,
      previousDestination: previousDestinationRef.current,
      previousDocument: previousDocumentRef.current,
      detailReason: detailReasonRef.current,
    }

    for (const key of FOCUS_ORDER) {
      if (nextErrors[key]) {
        fieldRefs[key]?.focus()
        return
      }
    }
  }

  function applyBranchChange(
    patch: Partial<Pick<SubmitFeedback, "tpSlocId" | "reasonId">>
  ) {
    const candidate: SubmitFeedback = { ...currentDraft, ...patch }
    const pruned = pruneDraft(candidate, options)
    const clearedKeys = getClearedFieldKeys(candidate, pruned)

    if (clearedKeys.length > 0) {
      setPendingBranchChange({ pruned, clearedKeys })
      return
    }

    setDraft(pruned)
    setErrors((prev) => {
      const next: FeedbackDraftErrors = { ...prev }
      for (const key of Object.keys(patch) as Array<keyof typeof patch>) {
        delete next[key]
      }
      for (const key of FOCUS_ORDER) {
        if (pruned[key] === "" && next[key]) {
          delete next[key]
        }
      }
      return next
    })
  }

  function handleConfirmBranchChange() {
    if (!pendingBranchChange) return
    const { pruned } = pendingBranchChange
    setDraft(pruned)
    setErrors({})
    setPendingBranchChange(null)
  }

  function handleCancelBranchChange() {
    setPendingBranchChange(null)
  }

  function handleFieldBlur(field: EditableFeedbackField) {
    const allErrors = validateDraft(currentDraft, options)
    setErrors((prev) => {
      const next: FeedbackDraftErrors = { ...prev }
      if (allErrors[field]) {
        next[field] = allErrors[field]
      } else {
        delete next[field]
      }
      return next
    })
  }

  function handleQtyChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.target.value
    setDraft((prev) => ({ ...prev, sourceVersion, qtyTp: value }))
  }

  function handleTextChange(
    field: Exclude<EditableFeedbackField, "tpSlocId" | "reasonId" | "qtyTp">
  ) {
    return (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value
      setDraft((prev) => ({ ...prev, sourceVersion, [field]: value }))
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isDisabled) return

    const candidate = pruneDraft(currentDraft, options)
    const nextErrors = validateDraft(candidate, options)
    setErrors(nextErrors)

    if (Object.keys(nextErrors).length > 0) {
      window.requestAnimationFrame(() => focusFirstInvalidField(nextErrors))
      return
    }

    const payload = normalizeDraftForSubmit(candidate, options)
    void onSubmit(payload)
  }

  const clearedFieldNames = pendingBranchChange
    ? pendingBranchChange.clearedKeys
        .map((key) => FEEDBACK_FIELD_LABELS[key])
        .join(", ")
    : ""

  const tpItems = options.tpSlocs.map(({ id, label }) => ({
    value: id,
    label,
  }))
  const reasonItems = options.reasons.map(({ id, label }) => ({
    value: id,
    label,
  }))

  return (
    <>
      <form
        onSubmit={handleSubmit}
        noValidate
        className="flex min-w-0 flex-col gap-4"
      >
        {errors.sourceVersion ? (
          <Alert variant="destructive" role="alert">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Data Sumber Tidak Valid</AlertTitle>
            <AlertDescription>{errors.sourceVersion}</AlertDescription>
          </Alert>
        ) : null}

        <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2 [&>[data-slot=field]]:min-w-0">
          <Field
            className="sm:col-span-2"
            data-invalid={Boolean(errors.tpSlocId) || undefined}
            data-disabled={isDisabled || undefined}
          >
            <FieldLabel htmlFor="tp-sloc">TP Sloc</FieldLabel>
            <Select
              name="tpSlocId"
              items={tpItems}
              value={currentDraft.tpSlocId || null}
              disabled={isDisabled}
              onValueChange={(value) => {
                if (value !== null) applyBranchChange({ tpSlocId: value })
              }}
            >
              <SelectTrigger
                ref={tpSlocRef}
                id="tp-sloc"
                aria-describedby={errors.tpSlocId ? "tp-sloc-error" : undefined}
                aria-required="true"
                className="w-full min-w-0"
                aria-invalid={Boolean(errors.tpSlocId) || undefined}
                onBlur={() => handleFieldBlur("tpSlocId")}
              >
                <SelectValue placeholder="Pilih tujuan TP Sloc" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {tpItems.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {errors.tpSlocId ? (
              <FieldError id="tp-sloc-error">{errors.tpSlocId}</FieldError>
            ) : null}
          </Field>

          {selectedTp?.kind === "TP" ? (
            <>
              <Field
                data-invalid={Boolean(errors.qtyTp) || undefined}
                data-disabled={isDisabled || undefined}
              >
                <FieldLabel htmlFor="qty-tp">Qty TP</FieldLabel>
                <Input
                  ref={qtyTpRef}
                  id="qty-tp"
                  aria-describedby={errors.qtyTp ? "qty-tp-help qty-tp-error" : "qty-tp-help"}
                  aria-required="true"
                  name="qtyTp"
                  type="text"
                  inputMode="decimal"
                  value={currentDraft.qtyTp}
                  aria-invalid={Boolean(errors.qtyTp) || undefined}
                  disabled={isDisabled}
                  onChange={handleQtyChange}
                  onBlur={() => handleFieldBlur("qtyTp")}
                />
                <FieldDescription id="qty-tp-help">
                  Boleh melebihi Qty Incomplete. Gunakan titik untuk
                  desimal.
                </FieldDescription>
                {errors.qtyTp ? (
                  <FieldError id="qty-tp-error">{errors.qtyTp}</FieldError>
                ) : null}
              </Field>

              <Field
                data-invalid={Boolean(errors.articleDocument) || undefined}
                data-disabled={isDisabled || undefined}
              >
                <FieldLabel htmlFor="article-document">
                  No. Article Document
                </FieldLabel>
                <Input
                  ref={articleDocumentRef}
                  id="article-document"
                  aria-describedby={errors.articleDocument ? "article-document-error" : undefined}
                  aria-required="true"
                  name="articleDocument"
                  type="text"
                  value={currentDraft.articleDocument}
                  aria-invalid={Boolean(errors.articleDocument) || undefined}
                  disabled={isDisabled}
                  onChange={handleTextChange("articleDocument")}
                  onBlur={() => handleFieldBlur("articleDocument")}
                />
                {errors.articleDocument ? (
                  <FieldError id="article-document-error">{errors.articleDocument}</FieldError>
                ) : null}
              </Field>
            </>
          ) : null}

          {selectedTp?.kind === "NOT_TP" ? (
            <>
              <Field
                className="sm:col-span-2"
                data-invalid={Boolean(errors.reasonId) || undefined}
                data-disabled={isDisabled || undefined}
              >
                <FieldLabel htmlFor="reason-not-tp">
                  Alasan Tidak di TP
                </FieldLabel>
                <Select
                  name="reasonId"
                  items={reasonItems}
                  value={currentDraft.reasonId || null}
                  disabled={isDisabled}
                  onValueChange={(value) => {
                    if (value !== null) applyBranchChange({ reasonId: value })
                  }}
                >
                  <SelectTrigger
                    ref={reasonRef}
                    id="reason-not-tp"
                    aria-describedby={errors.reasonId ? "reason-not-tp-error" : undefined}
                    aria-required="true"
                    className="w-full min-w-0"
                    aria-invalid={Boolean(errors.reasonId) || undefined}
                    onBlur={() => handleFieldBlur("reasonId")}
                  >
                    <SelectValue placeholder="Pilih alasan Tidak di TP" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {reasonItems.map(({ value, label }) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {errors.reasonId ? (
                  <FieldError id="reason-not-tp-error">{errors.reasonId}</FieldError>
                ) : null}
              </Field>

              {selectedReason?.kind === "SOLD" ? (
                <Field
                  className="sm:col-span-2"
                  data-invalid={Boolean(errors.receipt) || undefined}
                  data-disabled={isDisabled || undefined}
                >
                  <FieldLabel htmlFor="feedback-receipt">
                    Nomor Receipt
                  </FieldLabel>
                  <Input
                    ref={receiptRef}
                    id="feedback-receipt"
                    aria-describedby={errors.receipt ? "feedback-receipt-help feedback-receipt-error" : "feedback-receipt-help"}
                    aria-required="true"
                    name="receipt"
                    type="text"
                    value={currentDraft.receipt}
                    aria-invalid={Boolean(errors.receipt) || undefined}
                    disabled={isDisabled}
                    onChange={handleTextChange("receipt")}
                    onBlur={() => handleFieldBlur("receipt")}
                  />
                  <FieldDescription id="feedback-receipt-help">
                    Masukkan nomor receipt barang/invoice yang sudah
                    terjual.
                  </FieldDescription>
                  {errors.receipt ? (
                    <FieldError id="feedback-receipt-error">{errors.receipt}</FieldError>
                  ) : null}
                </Field>
              ) : null}

              {selectedReason?.kind === "PREVIOUS_TP" ? (
                <>
                  <Field
                    data-invalid={
                      Boolean(errors.previousDestination) || undefined
                    }
                    data-disabled={isDisabled || undefined}
                  >
                    <FieldLabel htmlFor="previous-destination">
                      Tujuan TP Sebelumnya
                    </FieldLabel>
                    <Input
                      ref={previousDestinationRef}
                      id="previous-destination"
                      aria-describedby={errors.previousDestination ? "previous-destination-error" : undefined}
                      aria-required="true"
                      name="previousDestination"
                      type="text"
                      value={currentDraft.previousDestination}
                      aria-invalid={
                        Boolean(errors.previousDestination) || undefined
                      }
                      disabled={isDisabled}
                      onChange={handleTextChange("previousDestination")}
                      onBlur={() => handleFieldBlur("previousDestination")}
                    />
                    {errors.previousDestination ? (
                      <FieldError id="previous-destination-error">{errors.previousDestination}</FieldError>
                    ) : null}
                  </Field>

                  <Field
                    data-invalid={
                      Boolean(errors.previousDocument) || undefined
                    }
                    data-disabled={isDisabled || undefined}
                  >
                    <FieldLabel htmlFor="previous-document">
                      No. Article Document Sebelumnya
                    </FieldLabel>
                    <Input
                      ref={previousDocumentRef}
                      id="previous-document"
                      aria-describedby={errors.previousDocument ? "previous-document-error" : undefined}
                      aria-required="true"
                      name="previousDocument"
                      type="text"
                      value={currentDraft.previousDocument}
                      aria-invalid={
                        Boolean(errors.previousDocument) || undefined
                      }
                      disabled={isDisabled}
                      onChange={handleTextChange("previousDocument")}
                      onBlur={() => handleFieldBlur("previousDocument")}
                    />
                    {errors.previousDocument ? (
                      <FieldError id="previous-document-error">{errors.previousDocument}</FieldError>
                    ) : null}
                  </Field>
                </>
              ) : null}

              {selectedReason ? (
                <Field
                  className="sm:col-span-2"
                  data-invalid={Boolean(errors.detailReason) || undefined}
                  data-disabled={isDisabled || undefined}
                >
                  <FieldLabel htmlFor="detail-reason">
                    {selectedReason.kind === "OTHER"
                      ? "Detail Alasan"
                      : "Detail Alasan (Opsional)"}
                  </FieldLabel>
                  <Textarea
                    ref={detailReasonRef}
                    id="detail-reason"
                    aria-describedby={errors.detailReason ? "detail-reason-help detail-reason-error" : "detail-reason-help"}
                    aria-required={selectedReason.kind === "OTHER" || undefined}
                    name="detailReason"
                    value={currentDraft.detailReason}
                    aria-invalid={Boolean(errors.detailReason) || undefined}
                    disabled={isDisabled}
                    onChange={handleTextChange("detailReason")}
                    onBlur={() => handleFieldBlur("detailReason")}
                  />
                  <FieldDescription id="detail-reason-help">
                    {selectedReason.kind === "OTHER"
                      ? "Wajib diisi untuk menjelaskan alasan lainnya."
                      : "Opsional. Tambahkan catatan pendukung bila diperlukan."}
                  </FieldDescription>
                  {errors.detailReason ? (
                    <FieldError id="detail-reason-error">{errors.detailReason}</FieldError>
                  ) : null}
                </Field>
              ) : null}
            </>
          ) : null}
        </FieldGroup>
        <DialogFooter className="sticky bottom-0 z-10 -mx-4 border-t bg-popover px-4 py-3 sm:-mx-6 sm:px-6">
          <Button
            type="submit"
            className="w-full rounded-full sm:w-auto"
            disabled={isDisabled}
          >
            {pending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
            {pending ? "Menyimpan..." : "Simpan Feedback"}
          </Button>
        </DialogFooter>
      </form>

      <AlertDialog
        open={pendingBranchChange !== null}
        onOpenChange={(open) => {
          if (!open) {
            handleCancelBranchChange()
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Ganti pilihan dan kosongkan isian?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Jika pilihan diganti, isian berikut akan dikosongkan:{" "}
              {clearedFieldNames}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="rounded-full"
              onClick={handleCancelBranchChange}
            >
              Batal
            </AlertDialogCancel>
            <AlertDialogAction
              className="rounded-full"
              onClick={handleConfirmBranchChange}
            >
              Ganti pilihan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
