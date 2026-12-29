import test from "node:test"
import assert from "node:assert/strict"
import { createSessionClient, SessionError } from "../src/auth/session.ts"
import {
  clearStoredOperation,
  downloadProgressiveBlob,
  importUiPolicy,
  isConfirmUnlockableError,
  isStoredOperationLocked,
  parseProgressivePackage,
  parseProgressiveReceipt,
  parseProgressiveStatus,
  parseProgressiveValidateResult,
  readStoredOperation,
  recoverStoredOperation,
  writeStoredOperation,
  type DownloadPort,
} from "../src/feedback/import-api.ts"

const token =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1LWEiLCJuaWsiOiIwMDEyMyJ9.signature_a_0123456789abcdef"
const now = () => 1_800_000_000_000
const baseUrl = "https://api.example.invalid/api/v1"
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const ZIP_MIME = "application/zip"

const previewId = "7d1c1f0b-1111-4222-8333-944455556677"
const correctionId = "8e2c1f0c-1111-4222-8333-944455556688"

const json = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", ...extra },
  })

function makeMemoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem(key: string) {
      return map.get(key) ?? null
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
    removeItem(key: string) {
      map.delete(key)
    },
  }
}

function withToken() {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  return storage
}

test("uncertain confirmation remains locked on inconclusive status", () => {
  assert.equal(importUiPolicy("confirming", "CONFIRM_UNCERTAIN"), "uncertain")
  assert.equal(importUiPolicy("uncertain", "STATUS_OTHER"), "uncertain")
  assert.equal(importUiPolicy("uncertain", "RESET"), "uncertain")
  assert.equal(importUiPolicy("uncertain", "STATUS_COMMITTED"), "committed")
})

test("rejection never enters success state", () => {
  assert.equal(importUiPolicy("validating", "VALIDATION_REJECTED"), "rejected")
  assert.equal(importUiPolicy("confirming", "CONFIRM_REJECTED"), "rejected")
})

test("status konklusif hanya membuka lock setelah commit terbukti", () => {
  assert.equal(importUiPolicy("confirming", "STATUS_OTHER"), "uncertain")
  assert.equal(importUiPolicy("preview", "STATUS_COMMITTED"), "preview")
  assert.equal(importUiPolicy("committed", "RESET"), "idle")
})

test("progressive export 201 menerima XLSX dan ZIP bagian valid serta menolak MIME palsu", async () => {
  const xlsxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01])
  const xlsxClient = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (input, init) => {
      assert.equal(String(input), `${baseUrl}/feedback-exports/progressive`)
      assert.equal(init?.method, "POST")
      assert.equal(init?.body, "{}")
      return new Response(xlsxBytes, {
        status: 201,
        headers: {
          "Content-Type": XLSX_MIME,
          "Content-Disposition": 'attachment; filename="feedback-toko.xlsx"',
          "X-Export-Count": "50",
          "X-Export-Editable-Count": "40",
          "X-Export-Operator-Count": "2",
          "X-Export-Part-Count": "1",
        },
      })
    },
  })

  const xlsxRes = await xlsxClient.progressiveFeedbackFile(
    "/feedback-exports/progressive",
    "POST",
    {}
  )
  const parsedXlsx = parseProgressivePackage(xlsxRes, 201)
  assert.equal(parsedXlsx.isZip, false)
  assert.equal(parsedXlsx.filename, "feedback-toko.xlsx")
  assert.equal(parsedXlsx.articleCount, 50)
  assert.equal(parsedXlsx.editableCount, 40)
  assert.equal(parsedXlsx.operatorCount, 2)
  assert.equal(parsedXlsx.partCount, 1)

  const zipClient = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x02]), {
        status: 201,
        headers: {
          "Content-Type": ZIP_MIME,
          "Content-Disposition": 'attachment; filename="feedback-toko.zip"',
          "X-Export-Count": "240",
          "X-Export-Editable-Count": "200",
          "X-Export-Operator-Count": "5",
          "X-Export-Part-Count": "3",
        },
      }),
  })
  const zipRes = await zipClient.progressiveFeedbackFile(
    "/feedback-exports/progressive",
    "POST",
    {}
  )
  const parsedZip = parseProgressivePackage(zipRes, 201)
  assert.equal(parsedZip.isZip, true)
  assert.equal(parsedZip.filename, "feedback-toko.zip")
  assert.equal(parsedZip.partCount, 3)

  // MIME palsu -> INVALID_RESPONSE 502
  const fakeMimeClient = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 201,
        headers: {
          "Content-Type": "text/html",
          "X-Export-Count": "1",
          "X-Export-Editable-Count": "1",
          "X-Export-Operator-Count": "0",
          "X-Export-Part-Count": "1",
        },
      }),
  })
  await assert.rejects(
    fakeMimeClient.progressiveFeedbackFile("/feedback-exports/progressive", "POST", {}),
    (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_RESPONSE")
      assert.equal(err.status, 502)
      return true
    }
  )

  // ZIP dengan partCount 1 ditolak parser
  assert.throws(
    () =>
      parseProgressivePackage(
        {
          status: 201,
          kind: "file",
          blob: new Blob([new Uint8Array([1])], { type: ZIP_MIME }),
          mime: ZIP_MIME,
          filename: "feedback-toko.zip",
          value: null,
          articleCount: 10,
          editableCount: 10,
          operatorCount: 0,
          partCount: 1,
        },
        201
      ),
    SessionError
  )
})

test("progressive validate menolak roundCounts tidak seimbang dan menerima preview / NO_WRITE valid", () => {
  const validPreview = parseProgressiveValidateResult({
    state: "PREVIEW",
    previewId,
    expiresAt: now() + 900_000,
    recoveryExpiresAt: now() + 3_600_000,
    articleCount: 150,
    readyCount: 2,
    blankCount: 100,
    invalidCount: 20,
    deferredCount: 25,
    skippedCount: 3,
    operatorCount: 1,
    remainingCount: 145,
    articles: [
      { id: "A492:001:29-11-2026", sku: "001", batch: "Batch : 29-11-2026" },
      { id: "A492:002:29-11-2026", sku: "002", batch: "Batch : 29-11-2026" },
    ],
  })
  assert.equal(validPreview.state, "PREVIEW")
  assert.equal(validPreview.readyCount, 2)
  assert.equal(validPreview.remainingCount, 145)

  const validNoWrite = parseProgressiveValidateResult({
    state: "NO_WRITE",
    correctionId,
    articleCount: 10,
    readyCount: 0,
    blankCount: 7,
    invalidCount: 3,
    deferredCount: 0,
    skippedCount: 0,
    operatorCount: 0,
    remainingCount: 10,
  })
  assert.equal(validNoWrite.state, "NO_WRITE")
  assert.equal(validNoWrite.correctionId, correctionId)

  const unbalancedCases = [
    {
      state: "NO_WRITE",
      correctionId,
      articleCount: 10,
      readyCount: 0,
      blankCount: 5,
      invalidCount: 3,
      deferredCount: 0,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 8,
    },
    {
      state: "NO_WRITE",
      correctionId,
      articleCount: 10,
      readyCount: 0,
      blankCount: 7,
      invalidCount: 3,
      deferredCount: 0,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 9,
    },
    {
      state: "NO_WRITE",
      correctionId: null,
      articleCount: 2,
      readyCount: 0,
      blankCount: 0,
      invalidCount: 0,
      deferredCount: 0,
      skippedCount: 2,
      operatorCount: 3,
      remainingCount: 0,
    },
    {
      state: "NO_WRITE",
      correctionId: null,
      articleCount: 5,
      readyCount: 0,
      blankCount: 5,
      invalidCount: 0,
      deferredCount: 0,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 5,
    },
    {
      state: "PREVIEW",
      previewId,
      expiresAt: now() + 900_000,
      recoveryExpiresAt: now() + 3_600_000,
      articleCount: 101,
      readyCount: 101,
      blankCount: 0,
      invalidCount: 0,
      deferredCount: 0,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 0,
      articles: Array.from({ length: 101 }, (_, i) => ({
        id: `id-${i}`,
        sku: `sku-${i}`,
        batch: "b",
      })),
    },
  ]
  for (const bad of unbalancedCases) {
    assert.throws(() => parseProgressiveValidateResult(bad), SessionError)
  }
})

test("progressive receipt 20/150 dengan 130 sisa valid dan receipt 19/20 ditolak", () => {
  const ok = parseProgressiveReceipt(
    {
      state: "COMMITTED",
      previewId,
      committedCount: 20,
      correctionId,
      fetchedAt: "2026-12-10T05:00:00.000Z",
      businessTimezone: "Asia/Jakarta",
      articleCount: 150,
      readyCount: 20,
      blankCount: 100,
      invalidCount: 10,
      deferredCount: 20,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 130,
    },
    previewId
  )
  assert.equal(ok.committedCount, 20)
  assert.equal(ok.remainingCount, 130)
  assert.equal(ok.correctionId, correctionId)

  assert.throws(
    () =>
      parseProgressiveReceipt(
        {
          state: "COMMITTED",
          previewId,
          committedCount: 19,
          correctionId,
          fetchedAt: "2026-12-10T05:00:00.000Z",
          businessTimezone: "Asia/Jakarta",
          articleCount: 150,
          readyCount: 20,
          blankCount: 100,
          invalidCount: 10,
          deferredCount: 20,
          skippedCount: 0,
          operatorCount: 0,
          remainingCount: 130,
        },
        previewId
      ),
    SessionError
  )
})

test("parseProgressiveStatus membedakan COMMITTED, NOT_COMMITTED, UNCONFIRMED dan storage hanya menyimpan identitas operasi", () => {
  const notCommitted = parseProgressiveStatus(
    { previewId, state: "NOT_COMMITTED" },
    previewId
  )
  assert.equal(notCommitted.state, "NOT_COMMITTED")

  const unconfirmed = parseProgressiveStatus(
    { previewId, state: "UNCONFIRMED" },
    previewId
  )
  assert.equal(unconfirmed.state, "UNCONFIRMED")

  const committed = parseProgressiveStatus(
    {
      state: "COMMITTED",
      previewId,
      committedCount: 5,
      correctionId: null,
      fetchedAt: "2026-12-10T05:00:00.000Z",
      businessTimezone: "Asia/Jakarta",
      articleCount: 5,
      readyCount: 5,
      blankCount: 0,
      invalidCount: 0,
      deferredCount: 0,
      skippedCount: 0,
      operatorCount: 0,
      remainingCount: 0,
    },
    previewId
  )
  assert.equal(committed.state, "COMMITTED")

  const storage = makeMemoryStorage()
  const identityKey = "u-a:A492"
  writeStoredOperation(storage, identityKey, {
    kind: "progressive",
    previewId,
    recoveryExpiresAt: now() + 3_600_000,
    uncertain: true,
  })
  const restored = readStoredOperation(storage, identityKey)
  assert.deepEqual(restored, {
    kind: "progressive",
    previewId,
    recoveryExpiresAt: now() + 3_600_000,
    uncertain: true,
  })
  clearStoredOperation(storage, identityKey)
  assert.equal(readStoredOperation(storage, identityKey), null)
})

test("downloadProgressiveBlob mendukung XLSX dan ZIP serta merevoke URL saat deliver gagal", () => {
  const events: string[] = []
  let scheduled: (() => void) | null = null
  const okPort: DownloadPort = {
    createObjectURL() {
      events.push("create")
      return "blob:prog"
    },
    revokeObjectURL(url) {
      events.push(`revoke:${url}`)
    },
    deliver(url, filename) {
      events.push(`deliver:${url}:${filename}`)
    },
    schedule(cb) {
      scheduled = cb
    },
  }
  downloadProgressiveBlob(
    new Blob([new Uint8Array([1, 2])], { type: ZIP_MIME }),
    "feedback-toko.zip",
    okPort
  )
  assert.deepEqual(events, ["create", "deliver:blob:prog:feedback-toko.zip"])
  ;(scheduled as (() => void) | null)?.()
  assert.equal(events[2], "revoke:blob:prog")

  const blockedEvents: string[] = []
  const blockedPort: DownloadPort = {
    createObjectURL: () => "blob:blocked",
    revokeObjectURL: (url) => {
      blockedEvents.push(`revoke:${url}`)
    },
    deliver: () => {
      throw new Error("download blocked")
    },
    schedule: () => {},
  }
  assert.throws(
    () =>
      downloadProgressiveBlob(
        new Blob([new Uint8Array([1])], { type: XLSX_MIME }),
        `feedback-${correctionId}-lanjutan.xlsx`,
        blockedPort
      ),
    /download blocked/
  )
  assert.deepEqual(blockedEvents, ["revoke:blob:blocked"])
})

test("reload recovery hanya memakai GET status tanpa POST otomatis dan menjaga lock sampai bukti COMMITTED", async () => {
  const storage = makeMemoryStorage()
  const identityKey = "u-a:A492"
  writeStoredOperation(storage, identityKey, {
    kind: "progressive",
    previewId,
    recoveryExpiresAt: now() + 3_600_000,
    uncertain: true,
  })
  assert.equal(isStoredOperationLocked(storage, identityKey), true)

  const methods: string[] = []
  const clientNotCommitted = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (_input, init) => {
      methods.push(init?.method ?? "GET")
      return json({ previewId, state: "NOT_COMMITTED" })
    },
  })
  const stillLocked = await recoverStoredOperation({
    storage,
    identityKey,
    now,
    getProgressiveStatus: (id) =>
      clientNotCommitted.progressiveFeedbackFile(
        `/feedback-exports/progressive/operations/${id}/status`,
        "GET"
      ),
  })
  assert.equal(stillLocked.kind, "still_uncertain")
  assert.deepEqual(methods, ["GET"])
  assert.equal(isStoredOperationLocked(storage, identityKey), true)

  const clientCommitted = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (_input, init) => {
      methods.push(init?.method ?? "GET")
      return json({
        state: "COMMITTED",
        previewId,
        committedCount: 20,
        correctionId,
        fetchedAt: "2026-12-10T05:00:00.000Z",
        businessTimezone: "Asia/Jakarta",
        articleCount: 150,
        readyCount: 20,
        blankCount: 100,
        invalidCount: 10,
        deferredCount: 20,
        skippedCount: 0,
        operatorCount: 0,
        remainingCount: 130,
      })
    },
  })
  const recovered = await recoverStoredOperation({
    storage,
    identityKey,
    now,
    getProgressiveStatus: (id) =>
      clientCommitted.progressiveFeedbackFile(
        `/feedback-exports/progressive/operations/${id}/status`,
        "GET"
      ),
  })
  assert.equal(recovered.kind, "progressive_committed")
  if (recovered.kind === "progressive_committed") {
    assert.equal(recovered.receipt.committedCount, 20)
    assert.equal(recovered.receipt.remainingCount, 130)
    assert.equal(recovered.receipt.correctionId, correctionId)
  }
  assert.deepEqual(methods, ["GET", "GET"])
  assert.equal(isStoredOperationLocked(storage, identityKey), false)

  assert.equal(
    isConfirmUnlockableError(new SessionError("IMPORT_PREVIEW_STALE", 409, "stale")),
    true
  )
  assert.equal(
    isConfirmUnlockableError(new SessionError("PREVIEW_EXPIRED", 409, "expired")),
    true
  )
  for (const lockedError of [
    new SessionError("WRITE_BUSY", 409, "busy"),
    new SessionError("WRITE_UNCONFIRMED", 409, "unconfirmed"),
    new SessionError("TIMEOUT", 504, "timeout"),
    new SessionError("NETWORK_ERROR", 0, "offline"),
  ]) {
    assert.equal(isConfirmUnlockableError(lockedError), false)
  }
})

test("recoverStoredOperation memakai fallbackOperation saat storage diblokir (storage: null)", async () => {
  const identityKey = "u-a:A492"
  const fallbackOp = {
    kind: "progressive" as const,
    previewId,
    recoveryExpiresAt: now() + 3_600_000,
    uncertain: true,
  }

  for (const state of ["UNCONFIRMED", "NOT_COMMITTED"] as const) {
    const methods: string[] = []
    const client = createSessionClient({
      baseUrl,
      storage: withToken(),
      now,
      fetchImpl: async (_input, init) => {
        methods.push(init?.method ?? "GET")
        return json({ previewId, state })
      },
    })
    const outcome = await recoverStoredOperation({
      storage: null,
      identityKey,
      fallbackOperation: fallbackOp,
      now,
      getProgressiveStatus: (id) =>
        client.progressiveFeedbackFile(
          `/feedback-exports/progressive/operations/${id}/status`,
          "GET"
        ),
    })
    assert.equal(outcome.kind, "still_uncertain")
    assert.deepEqual(methods, ["GET"])
  }

  const methods: string[] = []
  const committedClient = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (_input, init) => {
      methods.push(init?.method ?? "GET")
      return json({
        state: "COMMITTED",
        previewId,
        committedCount: 10,
        correctionId,
        fetchedAt: "2026-12-10T05:00:00.000Z",
        businessTimezone: "Asia/Jakarta",
        articleCount: 25,
        readyCount: 10,
        blankCount: 15,
        invalidCount: 0,
        deferredCount: 0,
        skippedCount: 0,
        operatorCount: 0,
        remainingCount: 15,
      })
    },
  })
  const recovered = await recoverStoredOperation({
    storage: null,
    identityKey,
    fallbackOperation: fallbackOp,
    now,
    getProgressiveStatus: (id) =>
      committedClient.progressiveFeedbackFile(
        `/feedback-exports/progressive/operations/${id}/status`,
        "GET"
      ),
  })
  assert.equal(recovered.kind, "progressive_committed")
  if (recovered.kind === "progressive_committed") {
    assert.equal(recovered.receipt.committedCount, 10)
    assert.equal(recovered.receipt.correctionId, correctionId)
  }
  assert.deepEqual(methods, ["GET"])
})
