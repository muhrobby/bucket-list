import test from "node:test"
import assert from "node:assert/strict"
import { createSessionClient, SessionError } from "../src/auth/session.ts"
import {
  clearStoredOperation,
  downloadFeedbackBlob,
  downloadProgressiveBlob,
  importUiPolicy,
  isConfirmUnlockableError,
  isStoredOperationLocked,
  parseExportFile,
  parseImportPreview,
  parseImportReceipt,
  parseImportStatus,
  parseProgressivePackage,
  parseProgressiveReceipt,
  parseProgressiveStatus,
  parseProgressiveValidateResult,
  readStoredOperation,
  recoverStoredOperation,
  writeStoredOperation,
  type DownloadPort,
} from "../src/feedback/import-api.ts"

const token = "a".repeat(43)
const tokenB = "b".repeat(43)
const expiresAt = 1_800_000_060_000
const now = () => 1_800_000_000_000
const baseUrl = "https://api.example.invalid/api/v1"
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

const user = {
  id: "u-a",
  nik: "00123",
  name: "PIC A",
  roleId: "r-store",
  storeCode: "A492",
  storeName: "Toko A",
}

const exportId = "3f0c1f0a-1111-4222-8333-944455556666"
const previewId = "7d1c1f0b-1111-4222-8333-944455556677"

const json = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", ...extra },
  })

const xlsx = (bytes: Uint8Array, headers: Record<string, string> = {}) =>
  new Response(bytes, {
    status: 201,
    headers: { "Content-Type": XLSX_MIME, ...headers },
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

test("feedbackFile export mengirim JSON tanpa query, Bearer, omit/no-store, dan mengembalikan blob utuh", async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff])
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (input, init) => {
      assert.equal(String(input), `${baseUrl}/feedback-exports`)
      assert.equal(String(input).includes(token), false)
      assert.equal(init?.method, "POST")
      assert.equal(init?.credentials, "omit")
      assert.equal(init?.cache, "no-store")
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("Authorization"), `Bearer ${token}`)
      assert.equal(headers.get("Content-Type"), "application/json")
      assert.equal(init?.body, JSON.stringify({ q: "", batch: "Batch : 29-11-2026" }))
      return xlsx(bytes, {
        "X-Export-Id": exportId,
        "X-Export-Expires-At": String(expiresAt),
        "X-Export-Count": "100",
        "X-Export-Total-Pending": "145",
        "Content-Disposition": 'attachment; filename="feedback-x.xlsx"',
      })
    },
  })

  const result = await client.feedbackFile("/feedback-exports", {
    q: "",
    batch: "Batch : 29-11-2026",
  })
  assert.equal(result.status, 201)
  assert.equal(result.exportId, exportId)
  assert.equal(result.expiresAt, expiresAt)
  assert.equal(result.articleCount, 100)
  assert.equal(result.totalPendingCount, 145)
  const parsed = parseExportFile(result)
  assert.equal(parsed.articleCount, 100)
  assert.equal(parsed.totalPendingCount, 145)
  assert.equal(result.blob?.type, XLSX_MIME)
  assert.deepEqual(
    Array.from(new Uint8Array(await result.blob!.arrayBuffer())),
    Array.from(bytes)
  )
})

test("parseExportFile menolak header jumlah export yang tidak konsisten", () => {
  const blob = new Blob([new Uint8Array([1, 2])], { type: XLSX_MIME })
  assert.throws(
    () =>
      parseExportFile({
        status: 201,
        blob,
        value: null,
        exportId,
        expiresAt,
        articleCount: 100,
        totalPendingCount: 50,
      }),
    SessionError
  )
  assert.throws(
    () =>
      parseExportFile({
        status: 201,
        blob,
        value: null,
        exportId,
        expiresAt,
        articleCount: 101,
        totalPendingCount: 150,
      }),
    SessionError
  )
})

test("feedbackFile validate mengirim body Blob XLSX tanpa serialisasi", async () => {
  const upload = new Blob([new Uint8Array([1, 2, 3])], { type: XLSX_MIME })
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (input, init) => {
      assert.equal(String(input), `${baseUrl}/feedback-exports/${exportId}/validate`)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("Authorization"), `Bearer ${token}`)
      assert.equal(headers.get("Content-Type"), XLSX_MIME)
      assert.ok(init?.body instanceof Blob)
      assert.equal((init.body as Blob).size, 3)
      return json({
        exportId,
        previewId,
        expiresAt: now() + 900_000,
        articleCount: 1,
        articles: [{ id: "A492:001:29-11-2026", sku: "001", batch: "Batch : 29-11-2026" }],
      })
    },
  })

  const result = await client.feedbackFile(
    `/feedback-exports/${exportId}/validate`,
    upload
  )
  assert.equal(result.status, 200)
  assert.equal(result.blob, null)
  const parsed = parseImportPreview(result.value, exportId)
  assert.equal(parsed.previewId, previewId)
})

test("422 XLSX koreksi resolve sebagai blob, bukan SessionError", async () => {
  const bytes = new Uint8Array([9, 9, 9])
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      new Response(bytes, {
        status: 422,
        headers: {
          "Content-Type": XLSX_MIME,
          "X-Feedback-Result": "rejected",
          "Content-Disposition": 'attachment; filename="feedback-x-koreksi.xlsx"',
        },
      }),
  })

  const result = await client.feedbackFile(`/feedback-exports/${exportId}/confirm`, {
    previewId,
  })
  assert.equal(result.status, 422)
  assert.equal(result.exportId, null)
  assert.equal(result.expiresAt, null)
  assert.equal(result.blob?.size, 3)
})

test("422 JSON error melempar SessionError publik, bukan file koreksi", async () => {
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      json({ error: { code: "WRITE_BUSY", message: "Sedang menulis." } }, 422),
  })

  await assert.rejects(
    client.feedbackFile(`/feedback-exports/${exportId}/confirm`, { previewId }),
    (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "WRITE_BUSY")
      assert.equal(err.status, 422)
      return true
    }
  )
})

test("header export hilang/invalid dan 201 tanpa XLSX jadi INVALID_RESPONSE502", async () => {
  const bytes = new Uint8Array([1, 2])
  const cases = [
    () => xlsx(bytes, { "X-Export-Expires-At": String(expiresAt) }),
    () => xlsx(bytes, { "X-Export-Id": "not-uuid", "X-Export-Expires-At": String(expiresAt) }),
    () => xlsx(bytes, { "X-Export-Id": exportId, "X-Export-Expires-At": "abc" }),
    () =>
      xlsx(bytes, {
        "X-Export-Id": exportId,
        "X-Export-Expires-At": String(now() - 1000),
      }),
    () =>
      new Response(bytes, {
        status: 201,
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Export-Id": exportId,
          "X-Export-Expires-At": String(expiresAt),
        },
      }),
  ]

  for (const respond of cases) {
    const client = createSessionClient({
      baseUrl,
      storage: withToken(),
      now,
      fetchImpl: async () => respond(),
    })
    await assert.rejects(client.feedbackFile("/feedback-exports", { q: "", batch: "" }), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_RESPONSE")
      assert.equal(err.status, 502)
      return true
    })
  }
})

test("response JSON di endpoint binary dan blob di endpoint JSON jadi INVALID_RESPONSE", async () => {
  // JSON 200 on validate is only rejected once the domain parser inspects it.
  const jsonOnBinary = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
  })
  const preview = await jsonOnBinary.feedbackFile(
    `/feedback-exports/${exportId}/validate`,
    new Blob([])
  )
  assert.throws(() => parseImportPreview(preview.value, exportId), SessionError)

  const blobOnJson = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      new Response(new Uint8Array([1]), { status: 200, headers: { "Content-Type": XLSX_MIME } }),
  })
  await assert.rejects(
    blobOnJson.feedbackFile(`/feedback-exports/${exportId}/confirm`, { previewId }),
    (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_RESPONSE")
      return true
    }
  )
})

test("feedbackFile menolak path di luar allowlist dan UUID invalid sebelum fetch", async () => {
  let calls = 0
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
  })

  for (const badPath of [
    "https://evil.invalid/feedback-exports",
    "//evil.invalid/feedback-exports",
    "/feedback-exports/",
    "/feedback-exports?x=1",
    "/feedback-exports#frag",
    `/feedback-exports/${exportId}`,
    `/feedback-exports/${exportId}/status`,
    `/feedback-exports/${exportId}/validate?x=1`,
    `/feedback-exports/not-uuid/validate`,
    "/articles/1/feedback",
  ]) {
    await assert.rejects(client.feedbackFile(badPath, {}), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_REQUEST")
      assert.equal(err.status, 400)
      return true
    })
  }
  await assert.rejects(client.feedbackFileStatus("not-uuid"), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "INVALID_REQUEST")
    return true
  })
  assert.equal(calls, 0)
})

test("feedbackFileStatus hanya GET path status internal dan menolak token di URL", async () => {
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async (input, init) => {
      assert.equal(String(input), `${baseUrl}/feedback-exports/${exportId}/status`)
      assert.equal(String(input).includes(token), false)
      assert.equal(init?.method, "GET")
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("Authorization"), `Bearer ${token}`)
      return json({ exportId, state: "NOT_COMMITTED", articleCount: 1, committedCount: 0 })
    },
  })

  const value = await client.feedbackFileStatus(exportId)
  const parsed = parseImportStatus(value, exportId)
  assert.equal(parsed.state, "NOT_COMMITTED")
})

test("logout dan login baru saat feedbackFile pending menghasilkan AbortError", async () => {
  const storage = withToken()
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const userB = { ...user, id: "u-b", storeCode: "B001" }
  const client = createSessionClient({
    baseUrl,
    storage,
    now,
    fetchImpl: async (input) => {
      if (String(input).endsWith("/auth/logout")) return new Response(null, { status: 204 })
      if (String(input).endsWith("/auth/login")) return json({ token: tokenB, user: userB, expiresAt })
      return pending
    },
  })

  const pendingExport = client.feedbackFile("/feedback-exports", { q: "", batch: "" })
  const rejected = assert.rejects(pendingExport, { name: "AbortError" })
  await client.logout()
  release(xlsx(new Uint8Array([1]), { "X-Export-Id": exportId, "X-Export-Expires-At": String(expiresAt) }))
  await rejected
  assert.equal(storage.getItem("bucket-list:v1:token"), null)
})

test("401 terlambat dari generation lama tidak menghapus sesi login baru", async () => {
  const storage = withToken()
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const userB = { ...user, id: "u-b", storeCode: "B001" }
  const client = createSessionClient({
    baseUrl,
    storage,
    now,
    fetchImpl: async (input) => {
      if (String(input).endsWith("/auth/login")) return json({ token: tokenB, user: userB, expiresAt })
      return pending
    },
  })

  const stale = client.feedbackFileStatus(exportId)
  const rejected = assert.rejects(stale, { name: "AbortError" })
  await client.login("00123", "other")
  release(json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, 401))
  await rejected
  assert.equal(storage.getItem("bucket-list:v1:token"), tokenB)
})

test("feedbackFile timeout dan network tidak retry otomatis dan tidak menghapus sesi", async () => {
  for (const mode of ["timeout", "network"] as const) {
    let calls = 0
    const client = createSessionClient({
      baseUrl,
      storage: withToken(),
      now,
      timeoutMs: 15,
      feedbackFileTimeoutMs: 15,
      fetchImpl: async (_input, init) => {
        calls += 1
        if (mode === "network") throw new TypeError("fetch failed")
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted")
            err.name = "AbortError"
            reject(err)
          })
        })
      },
    })

    await assert.rejects(
      client.feedbackFile(`/feedback-exports/${exportId}/confirm`, { previewId }),
      (err: unknown) => {
        assert.ok(err instanceof SessionError)
        assert.equal(err.code, mode === "timeout" ? "TIMEOUT" : "NETWORK_ERROR")
        assert.equal(err.status, 0)
        return true
      }
    )
    assert.equal(calls, 1)
  }
})

test("429 Retry-After dari status diklasifikasikan rate_limited dan sesi bertahan", async () => {
  const storage = withToken()
  const client = createSessionClient({
    baseUrl,
    storage,
    now,
    fetchImpl: async () =>
      json({ error: { code: "RATE_LIMITED", message: "Terlalu banyak." } }, 429, {
        "Retry-After": "42",
      }),
  })

  await assert.rejects(client.feedbackFileStatus(exportId), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.status, 429)
    assert.equal(err.retryAfterSeconds, 42)
    return true
  })
  assert.equal(storage.getItem("bucket-list:v1:token"), token)
})

test("parseExportFile membutuhkan status 201, UUID, dan expiry finite", () => {
  const blob = new Blob([new Uint8Array([1])], { type: XLSX_MIME })
  assert.deepEqual(
    parseExportFile({
      status: 201,
      blob,
      value: null,
      exportId,
      expiresAt: now() + 1000,
    }),
    { exportId, expiresAt: now() + 1000, blob, articleCount: null, totalPendingCount: null }
  )

  for (const bad of [
    { status: 200, blob, value: {}, exportId: null, expiresAt: null },
    { status: 201, blob: null, value: null, exportId, expiresAt: now() + 1000 },
    { status: 201, blob, value: null, exportId: "bad", expiresAt: now() + 1000 },
    { status: 201, blob, value: null, exportId, expiresAt: -1 },
    { status: 201, blob, value: null, exportId, expiresAt: Number.NaN },
    { status: 422, blob, value: null, exportId: null, expiresAt: null },
  ]) {
    assert.throws(() => parseExportFile(bad), SessionError)
  }
})

test("preview rejects count mismatch and duplicate IDs", () => {
  assert.throws(
    () =>
      parseImportPreview(
        {
          exportId,
          previewId,
          expiresAt: now() + 900_000,
          articleCount: 2,
          articles: [
            { id: "g", sku: "001", batch: "Batch : 29-11-2026" },
            { id: "g", sku: "002", batch: "Batch : 29-11-2026" },
          ],
        },
        exportId
      ),
    SessionError
  )

  assert.throws(
    () =>
      parseImportPreview(
        {
          exportId,
          previewId,
          expiresAt: now() + 900_000,
          articleCount: 2,
          articles: [{ id: "g", sku: "001", batch: "Batch : 29-11-2026" }],
        },
        exportId
      ),
    SessionError
  )

  assert.throws(
    () =>
      parseImportPreview(
        {
          exportId: "9f0c1f0a-1111-4222-8333-944455556666",
          previewId,
          expiresAt: now() + 900_000,
          articleCount: 1,
          articles: [{ id: "g", sku: "001", batch: "Batch : 29-11-2026" }],
        },
        exportId
      ),
    SessionError
  )

  const parsed = parseImportPreview(
    {
      exportId,
      previewId,
      expiresAt: now() + 900_000,
      articleCount: 1,
      articles: [
        { id: "g", sku: "001", batch: "Batch : 29-11-2026", extra: "drop" },
      ],
      extra: "drop",
    },
    exportId
  )
  assert.deepEqual(parsed.articles, [
    { id: "g", sku: "001", batch: "Batch : 29-11-2026" },
  ])
  assert.equal("extra" in parsed, false)
})

test("parseImportPreview menolak previewId invalid, expiry non-positif, dan artikel kosong", () => {
  for (const value of [
    {
      exportId,
      previewId: "not-uuid",
      expiresAt: now() + 900_000,
      articleCount: 1,
      articles: [{ id: "g", sku: "1", batch: "b" }],
    },
    {
      exportId,
      previewId,
      expiresAt: 0,
      articleCount: 1,
      articles: [{ id: "g", sku: "1", batch: "b" }],
    },
    {
      exportId,
      previewId,
      expiresAt: now() + 900_000,
      articleCount: 0,
      articles: [],
    },
    {
      exportId,
      previewId,
      expiresAt: now() + 900_000,
      articleCount: 101,
      articles: [{ id: "g", sku: "1", batch: "b" }],
    },
  ]) {
    assert.throws(() => parseImportPreview(value, exportId), SessionError)
  }
})

test("parseImportReceipt menuntut COMMITTED dengan committedCount sama dengan articleCount", () => {
  const ok = parseImportReceipt(
    {
      exportId,
      state: "COMMITTED",
      articleCount: 2,
      committedCount: 2,
      fetchedAt: "2026-11-29T00:00:00.000Z",
      businessTimezone: "Asia/Jakarta",
    },
    exportId
  )
  assert.equal(ok.committedCount, 2)

  for (const value of [
    { state: "UNCONFIRMED", committedCount: 2 },
    { state: "COMMITTED", committedCount: 1 },
    { state: "COMMITTED", committedCount: 0, articleCount: 0 },
    { state: "COMMITTED", fetchedAt: "bukan-timestamp" },
    { state: "COMMITTED", exportId: "9f0c1f0a-1111-4222-8333-944455556666" },
  ]) {
    assert.throws(
      () =>
        parseImportReceipt(
          {
            exportId,
            articleCount: 2,
            committedCount: 2,
            fetchedAt: "2026-11-29T00:00:00.000Z",
            businessTimezone: "Asia/Jakarta",
            ...value,
          },
          exportId
        ),
      SessionError
    )
  }
})

test("parseImportStatus hanya menerima tiga state dan count konsisten", () => {
  for (const state of ["NOT_COMMITTED", "COMMITTED", "UNCONFIRMED"] as const) {
    const parsed = parseImportStatus(
      { exportId, state, articleCount: 2, committedCount: state === "COMMITTED" ? 2 : 0 },
      exportId
    )
    assert.equal(parsed.state, state)
  }

  for (const value of [
    { state: "DONE", articleCount: 1, committedCount: 0 },
    { state: "COMMITTED", articleCount: 1, committedCount: 2 },
    { state: "NOT_COMMITTED", articleCount: -1, committedCount: 0 },
    { state: "NOT_COMMITTED", articleCount: 1.5, committedCount: 0 },
    { state: "NOT_COMMITTED", articleCount: 101, committedCount: 0 },
    { state: "NOT_COMMITTED", articleCount: 1, committedCount: 0, exportId: "9f0c1f0a-1111-4222-8333-944455556666" },
  ]) {
    assert.throws(() => parseImportStatus({ exportId, ...value }, exportId), SessionError)
  }
})

test("downloadFeedbackBlob memakai port dan merevoke URL sesudah klik", () => {
  const events: string[] = []
  let scheduled: (() => void) | null = null
  const port: DownloadPort = {
    createObjectURL() {
      events.push("create")
      return "blob:feedback"
    },
    revokeObjectURL(url) {
      events.push(`revoke:${url}`)
    },
    deliver(url, filename) {
      events.push(`click:${url}:${filename}`)
    },
    schedule(callback) {
      scheduled = callback
    },
  }

  downloadFeedbackBlob(new Blob([new Uint8Array([1])], { type: XLSX_MIME }), exportId, port)
  assert.deepEqual(events.slice(0, 2), ["create", "click:blob:feedback:feedback-" + exportId + ".xlsx"])
  assert.ok(scheduled)
  ;(scheduled as () => void)()
  assert.deepEqual(events[2], "revoke:blob:feedback")

  assert.throws(
    () => downloadFeedbackBlob(new Blob([], { type: "text/html" }), exportId, port),
    SessionError
  )
  assert.throws(
    () => downloadFeedbackBlob(new Blob([new Uint8Array([1])], { type: XLSX_MIME }), "bad", port),
    SessionError
  )
})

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

const ZIP_MIME = "application/zip"
const correctionId = "8e2c1f0c-1111-4222-8333-944455556688"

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
          legacyExportId: null,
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

  // roundCounts tidak seimbang -> ditolak
  const unbalancedCases = [
    {
      // total tidak sama dengan articleCount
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
      // remainingCount tidak sama dengan blank + invalid + deferred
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
      // operatorCount > skippedCount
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
      // remainingCount > 0 tetapi correctionId null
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
      // readyCount > 100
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

  // Receipt 19/20 (committedCount !== readyCount) ditolak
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

test("409 LEGACY_TEMPLATE menerima UUID v4 valid dan menolak UUID salah sebagai INVALID_RESPONSE 502", async () => {
  const upload = new Blob([new Uint8Array([1, 2, 3])], { type: XLSX_MIME })

  const validLegacyClient = createSessionClient({
    baseUrl,
    storage: withToken(),
    now,
    fetchImpl: async () =>
      json(
        { error: { code: "LEGACY_TEMPLATE", message: "Template versi lama." } },
        409,
        { "X-Feedback-Legacy-Export-Id": exportId }
      ),
  })
  const legacyRes = await validLegacyClient.progressiveFeedbackFile(
    "/feedback-exports/progressive/validate",
    "POST",
    upload
  )
  assert.equal(legacyRes.status, 409)
  assert.equal(legacyRes.kind, "legacy")
  assert.equal(legacyRes.legacyExportId, exportId)

  for (const badHeader of [undefined, "", "not-a-uuid", "12345678-1234-1234-1234-123456789012"]) {
    const badLegacyClient = createSessionClient({
      baseUrl,
      storage: withToken(),
      now,
      fetchImpl: async () =>
        json(
          { error: { code: "LEGACY_TEMPLATE", message: "Template versi lama." } },
          409,
          badHeader !== undefined ? { "X-Feedback-Legacy-Export-Id": badHeader } : {}
        ),
    })
    await assert.rejects(
      badLegacyClient.progressiveFeedbackFile(
        "/feedback-exports/progressive/validate",
        "POST",
        upload
      ),
      (err: unknown) => {
        assert.ok(err instanceof SessionError)
        assert.equal(err.code, "INVALID_RESPONSE")
        assert.equal(err.status, 502)
        return true
      }
    )
  }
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

  // Storage hanya menyimpan identitas operasi per actor/toko, tidak pernah file/feedback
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

  // Blocked download -> revoke tetap dipanggil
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

  // NOT_COMMITTED saat recovery -> lock tetap aktif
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
    getLegacyStatus: () => {
      throw new Error("should not call legacy")
    },
  })
  assert.equal(stillLocked.kind, "still_uncertain")
  assert.deepEqual(methods, ["GET"])
  assert.equal(isStoredOperationLocked(storage, identityKey), true)

  // COMMITTED saat recovery -> unlock, hapus storage, pulihkan correctionId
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
    getLegacyStatus: () => {
      throw new Error("should not call legacy")
    },
  })
  assert.equal(recovered.kind, "progressive_committed")
  if (recovered.kind === "progressive_committed") {
    assert.equal(recovered.receipt.committedCount, 20)
    assert.equal(recovered.receipt.remainingCount, 130)
    assert.equal(recovered.receipt.correctionId, correctionId)
  }
  assert.deepEqual(methods, ["GET", "GET"])
  assert.equal(isStoredOperationLocked(storage, identityKey), false)

  // IMPORT_PREVIEW_STALE dan PREVIEW_EXPIRED membuka lock; error lain tetap terkunci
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

  // UNCONFIRMED / NOT_COMMITTED dengan storage null -> tetap terkunci (still_uncertain)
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
      getLegacyStatus: () => {
        throw new Error("should not call legacy")
      },
    })
    assert.equal(outcome.kind, "still_uncertain")
    assert.deepEqual(methods, ["GET"])
  }

  // COMMITTED dengan storage null -> berhasil pulih via fallbackOperation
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
    getLegacyStatus: () => {
      throw new Error("should not call legacy")
    },
  })
  assert.equal(recovered.kind, "progressive_committed")
  if (recovered.kind === "progressive_committed") {
    assert.equal(recovered.receipt.committedCount, 10)
    assert.equal(recovered.receipt.correctionId, correctionId)
  }
  assert.deepEqual(methods, ["GET"])
})
