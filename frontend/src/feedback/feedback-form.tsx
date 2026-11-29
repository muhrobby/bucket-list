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
      focusFirstInvalidField(nextErrors)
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
        className="flex flex-col gap-6"
      >
        {errors.sourceVersion ? (
          <Alert variant="destructive" role="alert">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Data Sumber Tidak Valid</AlertTitle>
            <AlertDescription>{errors.sourceVersion}</AlertDescription>
          </Alert>
        ) : null}

        <FieldGroup>
          <Field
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
                className="w-full"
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
              <FieldError>{errors.tpSlocId}</FieldError>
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
                      name="qtyTp"
                      type="text"
                      inputMode="decimal"
                      value={currentDraft.qtyTp}
                      aria-invalid={Boolean(errors.qtyTp) || undefined}
                      aria-describedby="qty-tp-help"
                      disabled={isDisabled}
                      onChange={handleQtyChange}
                      onBlur={() => handleFieldBlur("qtyTp")}
                    />
                    <FieldDescription id="qty-tp-help">
                      Boleh melebihi Qty Incomplete. Gunakan titik untuk
                      desimal.
                    </FieldDescription>
                    {errors.qtyTp ? (
                      <FieldError>{errors.qtyTp}</FieldError>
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
                      name="articleDocument"
                      type="text"
                      value={currentDraft.articleDocument}
                      aria-invalid={Boolean(errors.articleDocument) || undefined}
                      disabled={isDisabled}
                      onChange={handleTextChange("articleDocument")}
                      onBlur={() => handleFieldBlur("articleDocument")}
                    />
                    {errors.articleDocument ? (
                      <FieldError>{errors.articleDocument}</FieldError>
                    ) : null}
                  </Field>
                </>
              ) : null}

              {selectedTp?.kind === "NOT_TP" ? (
                <>
                  <Field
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
                        className="w-full"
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
                      <FieldError>{errors.reasonId}</FieldError>
                    ) : null}
                  </Field>

                  {selectedReason?.kind === "SOLD" ? (
                    <Field
                      data-invalid={Boolean(errors.receipt) || undefined}
                      data-disabled={isDisabled || undefined}
                    >
                      <FieldLabel htmlFor="feedback-receipt">
                        Nomor Receipt
                      </FieldLabel>
                      <Input
                        ref={receiptRef}
                        id="feedback-receipt"
                        name="receipt"
                        type="text"
                        value={currentDraft.receipt}
                        aria-invalid={Boolean(errors.receipt) || undefined}
                        aria-describedby="feedback-receipt-help"
                        disabled={isDisabled}
                        onChange={handleTextChange("receipt")}
                        onBlur={() => handleFieldBlur("receipt")}
                      />
                      <FieldDescription id="feedback-receipt-help">
                        Masukkan nomor receipt barang/invoice yang sudah
                        terjual.
                      </FieldDescription>
                      {errors.receipt ? (
                        <FieldError>{errors.receipt}</FieldError>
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
                          <FieldError>{errors.previousDestination}</FieldError>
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
                          <FieldError>{errors.previousDocument}</FieldError>
                        ) : null}
                      </Field>
                    </>
                  ) : null}

                  {selectedReason ? (
                    <Field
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
                        name="detailReason"
                        value={currentDraft.detailReason}
                        aria-invalid={Boolean(errors.detailReason) || undefined}
                        aria-describedby="detail-reason-help"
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
                        <FieldError>{errors.detailReason}</FieldError>
                      ) : null}
                    </Field>
                  ) : null}
                </>
              ) : null}
            </FieldGroup>

            <div className="flex items-center justify-end gap-2">
              <Button
                type="submit"
                className="rounded-full"
                disabled={isDisabled}
              >
                {pending ? <Spinner data-icon="inline-start" /> : null}
                {pending ? "Menyimpan..." : "Simpan Feedback"}
              </Button>
            </div>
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
              Kosongkan field yang tidak relevan?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Mengubah pilihan ini akan mengosongkan field berikut:{" "}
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
