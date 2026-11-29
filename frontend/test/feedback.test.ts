import test from "node:test"
import assert from "node:assert/strict"
import { SessionError } from "../src/auth/session.ts"
import {
  AMBIGUOUS_SUBMIT_MESSAGE,
  FEEDBACK_OPTIONS_PATH,
  classifySubmitError,
  feedbackPath,
  parseFeedbackOptions,
  parseFeedbackResult,
  parseSubmittedFeedbackResult,
  type FeedbackOptionsResponse,
  type FeedbackResultResponse,
} from "../src/feedback/api.ts"
import {
  emptyFeedback,
  getClearedFieldKeys,
  isFeedbackDraftDirty,
  normalizeDraftForSubmit,
  pruneDraft,
  validateDraft,
} from "../src/feedback/form.ts"
import { feedbackResultFields } from "../src/feedback/presentation.ts"
import {
  feedbackCloseDecision,
  submitErrorToast,
} from "../src/feedback/ui-policy.ts"

const validOptions = {
  tpSlocs: [
    { id: "1", label: "Tidak di TP", kind: "NOT_TP" },
    { id: "2", label: "1001 (Barang Rusak/ADF)", kind: "TP" },
    { id: "3", label: "1009 (Barang Cycle count)", kind: "TP" },
    { id: "4", label: "1018 (Pesanan Customer)", kind: "TP" },
  ],
  reasons: [
    { id: "6", label: "Sudah terjual", kind: "SOLD" },
    { id: "8", label: "Sudah di TP sebelumnya", kind: "PREVIOUS_TP" },
    { id: "16", label: "Lainnya", kind: "OTHER" },
    { id: "2", label: "Product ditemukan di gudang", kind: "GENERAL" },
  ],
  fetchedAt: "2026-11-28T10:00:00.000Z",
  businessTimezone: "Asia/Jakarta",
}

const validFeedbackView = {
  id: "A492:0010452528:23-11-2026",
  tpSloc: "Tidak di TP",
  qtyTp: "",
  articleDocument: "",
  reasonNotTp: "Sudah terjual",
  receipt: "000007",
  previousDestination: "",
  previousDocument: "00001",
  detailReason: "Catatan <script>alert(1)</script>",
  pic: "00123",
  createdAt: "11/28/2026 9:00:00",
  workStatus: "Not Done",
}

const validResult = {
  feedback: validFeedbackView,
  articleStatus: "DONE",
  fetchedAt: "2026-11-28T10:00:00.000Z",
  businessTimezone: "Asia/Jakarta",
}

function assertInvalidResponse(fn: () => unknown) {
  assert.throws(
    fn,
    (error: unknown) =>
      error instanceof SessionError &&
      error.code === "INVALID_RESPONSE" &&
      error.status === 502
  )
}

test("feedbackPath meng-encode ID tepat sekali dan FEEDBACK_OPTIONS_PATH exact", () => {
  assert.equal(FEEDBACK_OPTIONS_PATH, "/feedback-options")
  assert.equal(
    feedbackPath("A492:0010452528:23-11-2026"),
    "/articles/A492%3A0010452528%3A23-11-2026/feedback"
  )
  assert.equal(
    feedbackPath("A492/0010452528?x=1#y"),
    "/articles/A492%2F0010452528%3Fx%3D1%23y/feedback"
  )
})

test("parseFeedbackResult mempertahankan nol awal/teks legacy, mendukung feedback null, dan membuang field ekstra", () => {
  const parsed: FeedbackResultResponse = parseFeedbackResult({
    ...validResult,
    extraRoot: "ignored",
    feedback: {
      ...validFeedbackView,
      actorId: "internal-actor",
      payloadHash: "secret-hash",
      rowIndex0: 5,
      totalUnrealizedSales: "999999",
    },
  })

  assert.equal(parsed.feedback?.receipt, "000007")
  assert.equal(parsed.feedback?.previousDocument, "00001")
  assert.equal(parsed.feedback?.pic, "00123")
  assert.equal(parsed.feedback?.workStatus, "Not Done")
  assert.equal(parsed.articleStatus, "DONE")
  assert.equal("extraRoot" in parsed, false)
  assert.equal(parsed.feedback !== null && "actorId" in parsed.feedback, false)
  assert.equal(parsed.feedback !== null && "payloadHash" in parsed.feedback, false)
  assert.equal(parsed.feedback !== null && "rowIndex0" in parsed.feedback, false)
  assert.equal(
    parsed.feedback !== null && "totalUnrealizedSales" in parsed.feedback,
    false
  )

  const pendingResult = parseFeedbackResult({
    feedback: null,
    articleStatus: "PENDING",
    fetchedAt: "2026-11-28T10:00:00.000Z",
    businessTimezone: "Asia/Jakarta",
  })
  assert.equal(pendingResult.feedback, null)
  assert.equal(pendingResult.articleStatus, "PENDING")

  // Field legacy kosong tetap diterima sebagai string kosong
  const legacyResult = parseFeedbackResult({
    feedback: {
      id: "A492:0010452528:23-11-2026",
      tpSloc: "Legacy TP Dihapus",
      qtyTp: "5",
      articleDocument: "000012",
      reasonNotTp: "",
      receipt: "",
      previousDestination: "",
      previousDocument: "",
      detailReason: "",
      pic: "",
      createdAt: "",
      workStatus: "Done",
    },
    articleStatus: "REVIEW",
    fetchedAt: "2026-11-28T10:00:00.000Z",
    businessTimezone: "Asia/Jakarta",
  })
  assert.equal(legacyResult.articleStatus, "REVIEW")
  assert.equal(legacyResult.feedback?.workStatus, "Done")
  assert.equal(legacyResult.feedback?.articleDocument, "000012")
})

test("parseFeedbackOptions memvalidasi master, required kinds, keunikan ID/label, dan membuang field ekstra", () => {
  const parsed: FeedbackOptionsResponse = parseFeedbackOptions({
    ...validOptions,
    extraRoot: "ignored",
    tpSlocs: validOptions.tpSlocs.map((item) => ({ ...item, extra: 1 })),
    reasons: validOptions.reasons.map((item) => ({ ...item, extra: 2 })),
  })

  assert.equal(parsed.tpSlocs.length, 4)
  assert.equal(parsed.reasons.length, 4)
  assert.equal("extraRoot" in parsed, false)
  assert.equal("extra" in parsed.tpSlocs[0], false)
  assert.equal("extra" in parsed.reasons[0], false)
  assert.deepEqual(parsed.tpSlocs[0], {
    id: "1",
    label: "Tidak di TP",
    kind: "NOT_TP",
  })
})

test("parseFeedbackResult menolak payload malformed dengan SessionError INVALID_RESPONSE 502", () => {
  const invalidPayloads: unknown[] = [
    null,
    [],
    "bad",
    { ...validResult, articleStatus: "UNKNOWN" },
    { ...validResult, fetchedAt: "not-a-date" },
    { ...validResult, fetchedAt: "2026-11-28" },
    { ...validResult, businessTimezone: "" },
    { ...validResult, feedback: "not-object" },
    { ...validResult, feedback: [] },
    { ...validResult, feedback: { ...validFeedbackView, id: "" } },
    { ...validResult, feedback: { ...validFeedbackView, receipt: 7 } },
    { ...validResult, feedback: { ...validFeedbackView, workStatus: null } },
    { ...validResult, feedback: { ...validFeedbackView, createdAt: undefined } },
  ]

  for (const payload of invalidPayloads) {
    assertInvalidResponse(() => parseFeedbackResult(payload))
  }
})

test("parseFeedbackOptions menolak payload malformed, array kosong, duplikat, dan required kind hilang", () => {
  const invalidPayloads: unknown[] = [
    null,
    [],
    { ...validOptions, tpSlocs: [] },
    { ...validOptions, reasons: [] },
    { ...validOptions, fetchedAt: "invalid" },
    { ...validOptions, businessTimezone: "   " },
    // Unknown kind
    {
      ...validOptions,
      tpSlocs: [...validOptions.tpSlocs, { id: "9", label: "X", kind: "OTHER" }],
    },
    {
      ...validOptions,
      reasons: [...validOptions.reasons, { id: "9", label: "X", kind: "TP" }],
    },
    // Duplicate ID
    {
      ...validOptions,
      tpSlocs: [
        ...validOptions.tpSlocs,
        { id: "1", label: "Duplikat ID", kind: "TP" },
      ],
    },
    // Duplicate label
    {
      ...validOptions,
      reasons: [
        ...validOptions.reasons,
        { id: "99", label: "Sudah terjual", kind: "GENERAL" },
      ],
    },
    // Missing required TP kind (NOT_TP)
    {
      ...validOptions,
      tpSlocs: validOptions.tpSlocs.filter((item) => item.kind !== "NOT_TP"),
    },
    // Missing required TP kind (TP)
    {
      ...validOptions,
      tpSlocs: validOptions.tpSlocs.filter((item) => item.kind !== "TP"),
    },
    // Missing required reason kind (SOLD / PREVIOUS_TP / OTHER)
    {
      ...validOptions,
      reasons: validOptions.reasons.filter((item) => item.kind !== "SOLD"),
    },
    {
      ...validOptions,
      reasons: validOptions.reasons.filter((item) => item.kind !== "PREVIOUS_TP"),
    },
    {
      ...validOptions,
      reasons: validOptions.reasons.filter((item) => item.kind !== "OTHER"),
    },
    // Blank ID or label
    {
      ...validOptions,
      tpSlocs: [{ id: " ", label: "Tidak di TP", kind: "NOT_TP" }, validOptions.tpSlocs[1]],
    },
    {
      ...validOptions,
      reasons: [{ id: "6", label: "", kind: "SOLD" }, ...validOptions.reasons.slice(1)],
    },
  ]

  for (const payload of invalidPayloads) {
    assertInvalidResponse(() => parseFeedbackOptions(payload))
  }
})

const validSourceVersion = "a".repeat(64)

test("emptyFeedback dan isFeedbackDraftDirty menginisialisasi draft kosong dengan sourceVersion", () => {
  const draft = emptyFeedback(validSourceVersion)
  assert.deepEqual(draft, {
    sourceVersion: validSourceVersion,
    tpSlocId: "",
    qtyTp: "",
    articleDocument: "",
    reasonId: "",
    receipt: "",
    previousDestination: "",
    previousDocument: "",
    detailReason: "",
  })
  assert.equal(isFeedbackDraftDirty(draft), false)
  assert.equal(isFeedbackDraftDirty({ ...draft, tpSlocId: "2" }), true)
})

test("pruneDraft mengosongkan field inactive saat cabang berubah tanpa memutasi object awal dan mempertahankan detailReason di NOT_TP", () => {
  const soldDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "1",
    reasonId: "6", // SOLD
    receipt: "000007",
    detailReason: "Catatan kasir",
  }

  // Perubahan reason SOLD -> OTHER membuat receipt kosong, detailReason dipertahankan
  const candidateOther = { ...soldDraft, reasonId: "16" }
  const prunedOther = pruneDraft(candidateOther, validOptions)
  assert.equal(prunedOther.receipt, "")
  assert.equal(prunedOther.detailReason, "Catatan kasir")
  assert.deepEqual(getClearedFieldKeys(candidateOther, prunedOther), ["receipt"])
  // Cancel konfirmasi mempertahankan object awal tanpa mutasi
  assert.equal(soldDraft.reasonId, "6")
  assert.equal(soldDraft.receipt, "000007")

  // Perubahan NOT_TP -> TP mengosongkan seluruh field NOT_TP termasuk detailReason
  const candidateTp = { ...soldDraft, tpSlocId: "2" }
  const prunedTp = pruneDraft(candidateTp, validOptions)
  assert.equal(prunedTp.reasonId, "")
  assert.equal(prunedTp.receipt, "")
  assert.equal(prunedTp.detailReason, "")
  assert.deepEqual(getClearedFieldKeys(candidateTp, prunedTp), [
    "reasonId",
    "receipt",
    "detailReason",
  ])

  // Perubahan TP -> NOT_TP mengosongkan qtyTp & articleDocument
  const tpDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "2",
    qtyTp: "5",
    articleDocument: "000123",
  }
  const candidateNotTp = { ...tpDraft, tpSlocId: "1" }
  const prunedNotTp = pruneDraft(candidateNotTp, validOptions)
  assert.equal(prunedNotTp.qtyTp, "")
  assert.equal(prunedNotTp.articleDocument, "")
  assert.deepEqual(getClearedFieldKeys(candidateNotTp, prunedNotTp), [
    "qtyTp",
    "articleDocument",
  ])
})

test("validateDraft menerima skenario happy TP (termasuk qty > qtyIncomplete) dan seluruh cabang NOT_TP", () => {
  // TP qty 5 vs source 3.75 tidak error; nol awal & formula prefix dipertahankan sebagai teks
  const tpDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "2",
    qtyTp: "5",
    articleDocument: "000123",
  }
  assert.deepEqual(validateDraft(tpDraft, validOptions), {})

  // NOT_TP SOLD
  const soldDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "1",
    reasonId: "6",
    receipt: "000007",
    detailReason: "Opsional",
  }
  assert.deepEqual(validateDraft(soldDraft, validOptions), {})

  // NOT_TP PREVIOUS_TP dengan leading zero & formula prefix
  const prevTpDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "1",
    reasonId: "8",
    previousDestination: "1001",
    previousDocument: "00001",
  }
  assert.deepEqual(validateDraft(prevTpDraft, validOptions), {})

  // NOT_TP OTHER dengan detail wajib
  const otherDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "1",
    reasonId: "16",
    detailReason: "=1+1 catatan",
  }
  assert.deepEqual(validateDraft(otherDraft, validOptions), {})

  // NOT_TP GENERAL tanpa detail (opsional)
  const generalDraft = {
    ...emptyFeedback(validSourceVersion),
    tpSlocId: "1",
    reasonId: "2",
  }
  assert.deepEqual(validateDraft(generalDraft, validOptions), {})

  // normalizeDraftForSubmit men-trim field teks tanpa men-trim sourceVersion/ID dan mempertahankan nol awal
  const normalized = normalizeDraftForSubmit(
    {
      ...soldDraft,
      receipt: "  000007  ",
      detailReason: "  catatan  ",
    },
    validOptions
  )
  assert.equal(normalized.receipt, "000007")
  assert.equal(normalized.detailReason, "catatan")
})

test("validateDraft menolak matriks negatif R24 (required kosong, referensi invalid, qty invalid, batas panjang G4, field inactive berisi)", () => {
  // sourceVersion invalid
  assert.ok(
    validateDraft(
      { ...emptyFeedback("bad"), tpSlocId: "2", qtyTp: "1", articleDocument: "001" },
      validOptions
    ).sourceVersion
  )

  // tpSlocId kosong / tak dikenal
  assert.ok(validateDraft(emptyFeedback(validSourceVersion), validOptions).tpSlocId)
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "999" },
      validOptions
    ).tpSlocId
  )
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "1001 (Barang Rusak/ADF)" },
      validOptions
    ).tpSlocId
  )

  // TP required kosong
  const tpMissing = validateDraft(
    { ...emptyFeedback(validSourceVersion), tpSlocId: "2" },
    validOptions
  )
  assert.ok(tpMissing.qtyTp)
  assert.ok(tpMissing.articleDocument)

  // Qty invalid: 0, -1, 1e3, NaN, Infinity, 1,2, +1, 0.00
  for (const badQty of ["0", "0.00", "-1", "+1", "1e3", "NaN", "Infinity", "1,2", "abc"]) {
    const errors = validateDraft(
      {
        ...emptyFeedback(validSourceVersion),
        tpSlocId: "2",
        qtyTp: badQty,
        articleDocument: "001",
      },
      validOptions
    )
    assert.ok(errors.qtyTp, `expected qtyTp error for "${badQty}"`)
  }

  // Batas panjang G4: tepat batas valid, batas+1 invalid
  assert.deepEqual(
    validateDraft(
      {
        ...emptyFeedback(validSourceVersion),
        tpSlocId: "2",
        qtyTp: "1".repeat(32),
        articleDocument: "A".repeat(256),
      },
      validOptions
    ),
    {}
  )
  const overTp = validateDraft(
    {
      ...emptyFeedback(validSourceVersion),
      tpSlocId: "2",
      qtyTp: "1".repeat(33),
      articleDocument: "A".repeat(257),
    },
    validOptions
  )
  assert.ok(overTp.qtyTp)
  assert.ok(overTp.articleDocument)

  assert.deepEqual(
    validateDraft(
      {
        ...emptyFeedback(validSourceVersion),
        tpSlocId: "1",
        reasonId: "16",
        detailReason: "D".repeat(2000),
      },
      validOptions
    ),
    {}
  )
  assert.ok(
    validateDraft(
      {
        ...emptyFeedback(validSourceVersion),
        tpSlocId: "1",
        reasonId: "16",
        detailReason: "D".repeat(2001),
      },
      validOptions
    ).detailReason
  )

  // NOT_TP reason kosong / tak dikenal
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "1" },
      validOptions
    ).reasonId
  )
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "1", reasonId: "999" },
      validOptions
    ).reasonId
  )

  // OTHER tanpa detail -> error detailReason
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "1", reasonId: "16", detailReason: "   " },
      validOptions
    ).detailReason
  )

  // SOLD tanpa receipt
  assert.ok(
    validateDraft(
      { ...emptyFeedback(validSourceVersion), tpSlocId: "1", reasonId: "6", receipt: "" },
      validOptions
    ).receipt
  )

  // PREVIOUS_TP tanpa destination / document
  const prevMissing = validateDraft(
    { ...emptyFeedback(validSourceVersion), tpSlocId: "1", reasonId: "8" },
    validOptions
  )
  assert.ok(prevMissing.previousDestination)
  assert.ok(prevMissing.previousDocument)

  // Field inactive berisi pada TP dan NOT_TP ditolak
  const tpWithInactive = validateDraft(
    {
      ...emptyFeedback(validSourceVersion),
      tpSlocId: "2",
      qtyTp: "1",
      articleDocument: "001",
      receipt: "000007",
      detailReason: "stale",
    },
    validOptions
  )
  assert.ok(tpWithInactive.receipt)
  assert.ok(tpWithInactive.detailReason)

  const soldWithInactive = validateDraft(
    {
      ...emptyFeedback(validSourceVersion),
      tpSlocId: "1",
      qtyTp: "1",
      reasonId: "6",
      receipt: "000007",
      previousDestination: "1001",
    },
    validOptions
  )
  assert.ok(soldWithInactive.qtyTp)
  assert.ok(soldWithInactive.previousDestination)
})

test("parseSubmittedFeedbackResult hanya menerima feedback nonnull dengan status DONE", () => {
  const confirmed = parseSubmittedFeedbackResult(validResult)
  assert.equal(confirmed.articleStatus, "DONE")
  assert.equal(confirmed.feedback.receipt, "000007")

  assertInvalidResponse(() =>
    parseSubmittedFeedbackResult({
      ...validResult,
      feedback: null,
    })
  )
  assertInvalidResponse(() =>
    parseSubmittedFeedbackResult({
      ...validResult,
      articleStatus: "PENDING",
    })
  )
  assertInvalidResponse(() =>
    parseSubmittedFeedbackResult({
      ...validResult,
      articleStatus: "REVIEW",
    })
  )
  assertInvalidResponse(() => parseSubmittedFeedbackResult({ ok: true }))
})

test("classifySubmitError memetakan seluruh status respons 400/401/403/409/429/503 dan ambiguous", () => {
  assert.deepEqual(
    classifySubmitError(new SessionError("SESSION_INVALID", 401, "Sesi habis")),
    { kind: "auth" }
  )
  assert.deepEqual(
    classifySubmitError(new SessionError("ACCESS_DENIED", 403, "Ditolak")),
    { kind: "auth" }
  )
  assert.deepEqual(
    classifySubmitError(new SessionError("INVALID_REQUEST", 400, "Isian tidak valid.")),
    { kind: "validation", message: "Isian tidak valid." }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError("SOURCE_CHANGED", 409, "Data sumber berubah. Muat ulang artikel.")
    ),
    { kind: "source_changed", message: "Data sumber berubah. Muat ulang artikel." }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError("FEEDBACK_EXISTS", 409, "Feedback sudah tersimpan. Muat hasil feedback.")
    ),
    { kind: "feedback_exists", message: "Feedback sudah tersimpan. Muat hasil feedback." }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError("REVIEW_REQUIRED", 409, "Data perlu review melalui AppSheet.")
    ),
    { kind: "review_required", message: "Data perlu review melalui AppSheet." }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError(
        "WRITE_BUSY",
        409,
        "Penulisan sedang berlangsung atau menunggu pemeriksaan operator."
      )
    ),
    {
      kind: "write_busy",
      message: "Penulisan sedang berlangsung atau menunggu pemeriksaan operator.",
    }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError("RATE_LIMITED", 429, "Terlalu banyak percobaan.", 45)
    ),
    {
      kind: "rate_limited",
      message: "Terlalu banyak percobaan.",
      retryAfterSeconds: 45,
    }
  )
  assert.deepEqual(
    classifySubmitError(
      new SessionError("SERVICE_UNAVAILABLE", 503, "Layanan sementara tidak tersedia.")
    ),
    { kind: "unavailable", message: "Layanan sementara tidak tersedia." }
  )

  for (const ambiguousError of [
    new SessionError("TIMEOUT", 0, "timeout"),
    new SessionError("NETWORK_ERROR", 0, "network"),
    new SessionError("WRITE_UNCONFIRMED", 503, "unconfirmed"),
    new SessionError("INVALID_RESPONSE", 502, "bad json"),
    new Error("unexpected"),
  ]) {
    assert.deepEqual(classifySubmitError(ambiguousError), {
      kind: "ambiguous",
      message: AMBIGUOUS_SUBMIT_MESSAGE,
    })
  }
})

test("hasil hanya menampilkan nilai terisi dan menyimpan timestamp raw", () => {
  const fields = feedbackResultFields({
    id: "F01",
    workStatus: "Not Done",
    tpSloc: "Sudah TP Sloc",
    qtyTp: "0.5",
    articleDocument: "001",
    reasonNotTp: " ",
    receipt: "",
    previousDestination: "",
    previousDocument: "",
    detailReason: "",
    pic: "0001",
    createdAt: "11/29/2026 0:01:02",
  })
  assert.deepEqual(
    fields.map(({ label }) => label),
    [
      "ID Feedback",
      "TP Sloc",
      "Qty TP",
      "No. Article Document",
      "PIC",
      "Waktu Simpan",
    ]
  )
  assert.equal(fields.at(-1)?.value, "11/29/2026 0:01:02")
  assert.equal(
    fields.find(({ label }) => label === "No. Article Document")?.value,
    "001"
  )
})

test("hasil legacy mempertahankan setiap field nonblank tanpa master", () => {
  const fields = feedbackResultFields({
    id: "F02",
    workStatus: "Not Done",
    tpSloc: "Tidak di TP",
    qtyTp: "",
    articleDocument: "",
    reasonNotTp: "Alasan legacy",
    receipt: "0002",
    previousDestination: "Gudang",
    previousDocument: "0003",
    detailReason: "Catatan sumber",
    pic: "",
    createdAt: "",
  })
  assert.deepEqual(
    fields.map(({ label }) => label),
    [
      "ID Feedback",
      "TP Sloc",
      "Alasan Tidak di TP",
      "Nomor Receipt",
      "Tujuan TP Sebelumnya",
      "No. Article Document Sebelumnya",
      "Detail Alasan",
    ]
  )
})

test("close dialog menolak pending dan meminta konfirmasi draft dirty", () => {
  assert.equal(feedbackCloseDecision(true, true), "block")
  assert.equal(feedbackCloseDecision(true, false), "block")
  assert.equal(feedbackCloseDecision(false, true), "confirm")
  assert.equal(feedbackCloseDecision(false, false), "close")
})

test("toast submit membedakan auth, konflik, hasil ambigu dan kegagalan", () => {
  assert.equal(submitErrorToast("auth"), null)
  assert.deepEqual(submitErrorToast("feedback_exists"), {
    type: "info",
    title: "Feedback sudah tersimpan.",
  })
  assert.deepEqual(submitErrorToast("ambiguous"), {
    type: "warning",
    title: "Hasil simpan belum terkonfirmasi.",
  })
  for (const kind of [
    "validation",
    "source_changed",
    "review_required",
    "write_busy",
    "rate_limited",
    "unavailable",
  ] as const) {
    assert.deepEqual(submitErrorToast(kind), {
      type: "error",
      title: "Feedback gagal disimpan.",
    })
  }
})
