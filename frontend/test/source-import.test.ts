import test from "node:test"
import assert from "node:assert/strict"
import {
  canConfirm,
  displayPercent,
  invalidRows,
  isTerminalPhase,
  pageCount,
  parseSourcePreview,
  parseSourceReceipt,
  parseSourceStatus,
  phaseLabel,
  saveLabel,
  stepPercent,
  successMessage,
  TOTAL_STEPS,
} from "../src/source-import/api.ts"
import {
  createSessionClient,
  SessionError,
  type SourceUploadRequestFactory,
} from "../src/auth/session.ts"

const token =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1LWEiLCJuaWsiOiIwMDEyMyJ9.signature_a_0123456789abcdef"
const baseUrl = "https://api.example.invalid/api/v1"
const previewId = "7d1c1f0b-1111-4222-8333-944455556677"
const CSV_MIME = "text/csv; charset=utf-8"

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

function withToken(value = token) {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", value)
  return storage
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  })

const VALUES = [
  "12/02/2026 9:00:00",
  "12/02/2026 9:00:00",
  "BU-A",
  "Channel A",
  "A492",
  "Toko A",
  "00001",
  "SKU-1",
  "Produk Satu",
  "Alasan",
  "",
  "1",
]

function row(overrides: Record<string, unknown> = {}) {
  return {
    rowNumber: 2,
    values: [...VALUES],
    issues: [],
    classification: "fresh",
    reason: "Kejadian baru",
    keyD: "A492SKU-112/02/2026 09:00:00",
    ...overrides,
  }
}

function previewValue(overrides: Record<string, unknown> = {}) {
  return {
    total: 2,
    fresh: 1,
    duplicate: 1,
    invalid: 0,
    canConfirm: true,
    historyIssues: [],
    rows: [
      row(),
      row({
        rowNumber: 3,
        classification: "duplicate",
        reason: "Key D sudah ada",
        batch: "Batch : 01-03-2026",
      }),
    ],
    previewId,
    batch: "Batch : 02-12-2026",
    ...overrides,
  }
}

/* ---------------------------------------------------------------------------
 * Pure contract
 * ------------------------------------------------------------------------- */

test("saveLabel dan canConfirm mengikuti kontrak persis", () => {
  assert.equal(saveLabel(15), "Simpan 15 Data baru")
  assert.equal(saveLabel(0), "Simpan 0 Data baru")

  assert.equal(canConfirm({ fresh: 15, invalid: 0 }, false), true)
  assert.equal(canConfirm({ fresh: 0, invalid: 0 }, false), false)
  assert.equal(canConfirm({ fresh: 15, invalid: 1 }, false), false)
  assert.equal(canConfirm({ fresh: 15, invalid: 0 }, true), false)
})

test("successMessage memakai pemisah ribuan id-ID", () => {
  assert.equal(
    successMessage({ inserted: 1250, skipped: 750 }),
    "Upload berhasil. 1.250 data baru disimpan, 750 data sama dilewati."
  )
  assert.equal(
    successMessage({ inserted: 0, skipped: 2000 }),
    "Upload berhasil. 0 data baru disimpan, 2.000 data sama dilewati."
  )
})

test("stepPercent 0..4 menghasilkan 0/25/50/75/100", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((step) => stepPercent(step, TOTAL_STEPS)),
    [0, 25, 50, 75, 100]
  )
  assert.equal(stepPercent(4, 4), 100)
  assert.equal(stepPercent(9, 4), 100)
  assert.equal(stepPercent(0, 0), 0)
  assert.equal(stepPercent(2, 8), 25)
})

test("phaseLabel memakai label Indonesia", () => {
  assert.equal(phaseLabel("queued"), "Menunggu")
  assert.equal(phaseLabel("checking"), "Memeriksa duplikat")
  assert.equal(phaseLabel("preparing"), "Menyiapkan baris")
  assert.equal(phaseLabel("writing"), "Menulis ke Sheets")
  assert.equal(phaseLabel("verifying"), "Memverifikasi hasil")
  assert.equal(phaseLabel("committed"), "Selesai")
  assert.equal(phaseLabel("unconfirmed"), "Hasil belum pasti")
})

test("displayPercent tidak pernah 100% untuk hasil belum pasti", () => {
  assert.equal(
    displayPercent({
      completedSteps: 4,
      totalSteps: TOTAL_STEPS,
      phase: "unconfirmed",
      receipt: null,
    }),
    75
  )
  assert.equal(
    displayPercent({
      completedSteps: 2,
      totalSteps: TOTAL_STEPS,
      phase: "preparing",
      receipt: null,
    }),
    50
  )
  assert.equal(
    displayPercent({
      completedSteps: 4,
      totalSteps: TOTAL_STEPS,
      phase: "committed",
      receipt: { inserted: 1, skipped: 0, batch: "Batch : 02-12-2026" },
    }),
    100
  )
})

test("isTerminalPhase hanya committed dan unconfirmed", () => {
  assert.equal(isTerminalPhase("committed"), true)
  assert.equal(isTerminalPhase("unconfirmed"), true)
  for (const phase of ["queued", "checking", "preparing", "writing", "verifying"] as const) {
    assert.equal(isTerminalPhase(phase), false)
  }
})

test("pageCount membulatkan ke atas dan minimal satu halaman", () => {
  assert.equal(pageCount(0, 50), 1)
  assert.equal(pageCount(50, 50), 1)
  assert.equal(pageCount(51, 50), 2)
  assert.equal(pageCount(2000, 50), 40)
})

test("1250 baris fresh dan 750 duplikat menghasilkan ringkasan 2000 baris", () => {
  const rows = [
    ...Array.from({ length: 1250 }, (_, index) => row({ rowNumber: index + 2 })),
    ...Array.from({ length: 750 }, (_, index) =>
      row({
        rowNumber: index + 1252,
        classification: "duplicate",
        reason: "Key D sudah ada",
        batch: "Batch : 01-03-2026",
      })
    ),
  ]
  const parsed = parseSourcePreview(
    previewValue({
      total: 2000,
      fresh: 1250,
      duplicate: 750,
      invalid: 0,
      rows,
    })
  )
  assert.equal(parsed.total, 2000)
  assert.equal(parsed.fresh, 1250)
  assert.equal(parsed.duplicate, 750)
  assert.equal(parsed.canConfirm, true)
  assert.equal(canConfirm(parsed, false), true)
  assert.equal(saveLabel(parsed.fresh), "Simpan 1250 Data baru")
  assert.equal(pageCount(parsed.total, 50), 40)
})

/* ---------------------------------------------------------------------------
 * Strict parsers
 * ------------------------------------------------------------------------- */

test("parseSourcePreview menerima bentuk valid dan membuang field asing", () => {
  const parsed = parseSourcePreview({ ...previewValue(), extra: "drop" })
  assert.equal(parsed.previewId, previewId)
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[1].batch, "Batch : 01-03-2026")
  assert.equal("extra" in parsed, false)
})

test("parseSourcePreview menolak bentuk salah sebagai INVALID_RESPONSE", () => {
  const bad: unknown[] = [
    null,
    [],
    "preview",
    previewValue({ total: 3 }),
    previewValue({ fresh: 2, duplicate: 0, invalid: 0 }),
    previewValue({ canConfirm: false }),
    previewValue({ previewId: "not-a-uuid" }),
    previewValue({ batch: "" }),
    previewValue({ historyIssues: "x" }),
    previewValue({ rows: [row({ values: ["only-one"] })] }),
    previewValue({ rows: [row({ classification: "unknown" })] }),
    previewValue({ rows: [row({ rowNumber: 1 })] }),
    previewValue({ rows: [row({ issues: [{ column: "SKU" }] })] }),
    previewValue({ rows: [row({ keyD: "" })] }),
    previewValue({ rows: [row({ values: VALUES.map(() => 5) })] }),
  ]

  for (const value of bad) {
    assert.throws(
      () => parseSourcePreview(value),
      (error: unknown) => {
        assert.ok(error instanceof SessionError)
        assert.equal(error.code, "INVALID_RESPONSE")
        assert.equal(error.status, 502)
        return true
      }
    )
  }
})

test("parseSourcePreview konsisten menghitung klasifikasi dan canConfirm", () => {
  // canConfirm true tetapi ada baris invalid -> ditolak.
  assert.throws(
    () =>
      parseSourcePreview(
        previewValue({
          total: 2,
          fresh: 1,
          duplicate: 0,
          invalid: 1,
          canConfirm: true,
          rows: [
            row(),
            row({ rowNumber: 3, classification: "invalid", reason: "Nilai tidak valid" }),
          ],
        })
      ),
    SessionError
  )

  const withHistoryIssue = parseSourcePreview(
    previewValue({
      total: 2,
      fresh: 1,
      duplicate: 1,
      canConfirm: false,
      historyIssues: [
        { rowNumber: 5, code: "INVALID_HISTORICAL_KEY", reason: "Key D riwayat kosong/rusak; periksa baris sumber" },
      ],
    })
  )
  assert.equal(withHistoryIssue.canConfirm, false)
  assert.equal(withHistoryIssue.historyIssues[0].rowNumber, 5)
})

test("parseSourceReceipt memvalidasi bilangan bulat dan batch", () => {
  assert.deepEqual(
    parseSourceReceipt({ inserted: 1250, skipped: 750, batch: "Batch : 02-12-2026" }),
    { inserted: 1250, skipped: 750, batch: "Batch : 02-12-2026" }
  )

  for (const value of [
    null,
    {},
    { inserted: -1, skipped: 0, batch: "b" },
    { inserted: 1.5, skipped: 0, batch: "b" },
    { inserted: 1, skipped: 0, batch: "" },
    { inserted: 1, skipped: 0, batch: 7 },
  ]) {
    assert.throws(() => parseSourceReceipt(value), SessionError)
  }
})

test("parseSourceStatus menerima status valid dan menolak totalSteps != 4", () => {
  const queued = parseSourceStatus({
    completedSteps: 0,
    totalSteps: 4,
    phase: "queued",
    receipt: null,
  })
  assert.equal(queued.phase, "queued")
  assert.equal(queued.receipt, null)

  const committed = parseSourceStatus({
    completedSteps: 4,
    totalSteps: 4,
    phase: "committed",
    receipt: { inserted: 1250, skipped: 750, batch: "Batch : 02-12-2026" },
  })
  assert.equal(committed.receipt?.inserted, 1250)

  for (const value of [
    { completedSteps: 0, totalSteps: 3, phase: "queued", receipt: null },
    { completedSteps: 5, totalSteps: 4, phase: "committed", receipt: null },
    { completedSteps: 0, totalSteps: 4, phase: "unknown", receipt: null },
    { completedSteps: 0, totalSteps: 4, phase: "committed", receipt: null },
    {
      completedSteps: 1,
      totalSteps: 4,
      phase: "checking",
      receipt: { inserted: 1, skipped: 0, batch: "b" },
    },
    { completedSteps: -1, totalSteps: 4, phase: "queued", receipt: null },
  ]) {
    assert.throws(() => parseSourceStatus(value), SessionError)
  }
})

test("invalidRows hanya mengambil baris tidak valid", () => {
  const parsed = parseSourcePreview(
    previewValue({
      total: 2,
      fresh: 0,
      duplicate: 1,
      invalid: 1,
      canConfirm: false,
      rows: [
        row({ classification: "invalid", reason: "Nilai tidak valid" }),
        row({ rowNumber: 3, classification: "duplicate", reason: "Key D sudah ada" }),
      ],
    })
  )
  assert.deepEqual(
    invalidRows(parsed).map((item) => item.rowNumber),
    [2]
  )
})

/* ---------------------------------------------------------------------------
 * Session client: fake XMLHttpRequest
 * ------------------------------------------------------------------------- */

type ProgressListener = (event: {
  lengthComputable: boolean
  loaded: number
  total: number
}) => void

type LoadListener = () => void

class FakeXhr {
  static instances: FakeXhr[] = []
  static respond: (xhr: FakeXhr) => void = () => {}

  status = 0
  responseText = ""
  headers: Record<string, string> = {}
  sent: Blob | null = null
  opened: { method: string; url: string } | null = null
  aborted = false
  progressListeners: ProgressListener[] = []
  loadListeners: LoadListener[] = []
  errorListeners: LoadListener[] = []
  abortListeners: LoadListener[] = []
  progressEvents: { lengthComputable: boolean; loaded: number; total: number }[] = []

  upload = {
    addEventListener: (type: "progress", listener: ProgressListener) => {
      if (type === "progress") this.progressListeners.push(listener)
    },
  }

  constructor() {
    FakeXhr.instances.push(this)
  }

  addEventListener(type: "load" | "error" | "abort", listener: LoadListener) {
    if (type === "load") this.loadListeners.push(listener)
    if (type === "error") this.errorListeners.push(listener)
    if (type === "abort") this.abortListeners.push(listener)
  }

  open(method: string, url: string) {
    this.opened = { method, url }
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }

  getResponseHeader(name: string): string | null {
    const match = Object.keys(this.headers).find(
      (key) => key.toLowerCase() === name.toLowerCase()
    )
    if (!match) return null
    return this.headers[match] ?? null
  }

  send(body: Blob) {
    this.sent = body
  }

  abort() {
    this.aborted = true
    for (const listener of this.abortListeners) listener()
  }

  emitProgress(loaded: number, total: number, lengthComputable = true) {
    this.progressEvents.push({ lengthComputable, loaded, total })
    for (const listener of this.progressListeners) {
      listener({ lengthComputable, loaded, total })
    }
  }

  respond(status: number, body: unknown, contentType = "application/json") {
    this.status = status
    this.responseText = typeof body === "string" ? body : JSON.stringify(body)
    this.headers["Content-Type"] = contentType
    for (const listener of this.loadListeners) listener()
  }

  failNetwork() {
    for (const listener of this.errorListeners) listener()
  }
}

function resetXhr() {
  FakeXhr.instances = []
}

const xhrImpl = FakeXhr as unknown as SourceUploadRequestFactory

test("sourceImportPreview mengirim Bearer + MIME CSV dan progres byte dari event", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  const file = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "text/csv" })
  const percents: number[] = []

  const pending = client.sourceImportPreview(file, (percent) => percents.push(percent))
  const xhr = FakeXhr.instances[0]
  assert.equal(xhr.opened?.method, "POST")
  assert.equal(xhr.opened?.url, `${baseUrl}/source-import/preview`)
  assert.equal(xhr.opened?.url.includes(token), false)
  assert.equal(xhr.headers.Authorization, `Bearer ${token}`)
  assert.equal(xhr.headers["Content-Type"], CSV_MIME)
  assert.equal(xhr.sent, file)

  xhr.emitProgress(2, 4)
  xhr.emitProgress(4, 4)
  xhr.respond(200, previewValue())

  const value = await pending
  assert.deepEqual(percents, [50, 100])
  assert.equal(parseSourcePreview(value).previewId, previewId)
})

test("sourceImportPreview tidak memanggil progres saat lengthComputable false", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  const file = new Blob([new Uint8Array([1])], { type: "text/csv" })
  const percents: number[] = []

  const pending = client.sourceImportPreview(file, (percent) => percents.push(percent))
  const xhr = FakeXhr.instances[0]
  xhr.emitProgress(1, 1, false)
  xhr.emitProgress(0, 0, true)
  xhr.respond(200, previewValue())

  await pending
  assert.deepEqual(percents, [])
})

test("sourceImportPreview memetakan error envelope dan status ke SessionError", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  const file = new Blob([new Uint8Array([1])], { type: "text/csv" })

  const pending = client.sourceImportPreview(file, () => {})
  FakeXhr.instances[0].respond(422, {
    error: { code: "INVALID_WORKBOOK", message: "Header tidak sesuai." },
  })

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof SessionError)
    assert.equal(error.code, "INVALID_WORKBOOK")
    assert.equal(error.status, 422)
    assert.equal(error.message, "Header tidak sesuai.")
    return true
  })
})

test("sourceImportPreview menolak file kosong dan tanpa sesi sebelum XHR", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  await assert.rejects(
    client.sourceImportPreview(new Blob([]), () => {}),
    (error: unknown) => {
      assert.ok(error instanceof SessionError)
      assert.equal(error.code, "INVALID_REQUEST")
      return true
    }
  )

  const anonymous = createSessionClient({
    baseUrl,
    storage: makeMemoryStorage(),
    xhrImpl,
  })
  await assert.rejects(
    anonymous.sourceImportPreview(new Blob([new Uint8Array([1])]), () => {}),
    (error: unknown) => {
      assert.ok(error instanceof SessionError)
      assert.equal(error.code, "SESSION_INVALID")
      assert.equal(error.status, 401)
      return true
    }
  )
  assert.equal(FakeXhr.instances.length, 0)
})

test("sourceImportConfirm mengirim JSON {previewId} dan menolak UUID invalid", async () => {
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    fetchImpl: async (input, init) => {
      assert.equal(String(input), `${baseUrl}/source-import/confirm`)
      assert.equal(init?.method, "POST")
      assert.equal(init?.credentials, "omit")
      assert.equal(init?.cache, "no-store")
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("Authorization"), `Bearer ${token}`)
      assert.equal(headers.get("Content-Type"), "application/json")
      assert.equal(init?.body, JSON.stringify({ previewId }))
      return json({ inserted: 1250, skipped: 750, batch: "Batch : 02-12-2026" })
    },
  })

  const value = await client.sourceImportConfirm(previewId)
  assert.equal(parseSourceReceipt(value).inserted, 1250)

  await assert.rejects(client.sourceImportConfirm("not-a-uuid"), (error: unknown) => {
    assert.ok(error instanceof SessionError)
    assert.equal(error.code, "INVALID_REQUEST")
    assert.equal(error.status, 400)
    return true
  })
})

test("sourceImportStatus hanya GET path UUID valid", async () => {
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    fetchImpl: async (input, init) => {
      assert.equal(
        String(input),
        `${baseUrl}/source-import/operations/${previewId}/status`
      )
      assert.equal(String(input).includes(token), false)
      assert.equal(init?.method, "GET")
      const headers = new Headers(init?.headers)
      assert.equal(headers.get("Authorization"), `Bearer ${token}`)
      return json({
        completedSteps: 3,
        totalSteps: 4,
        phase: "writing",
        receipt: null,
      })
    },
  })

  const value = await client.sourceImportStatus(previewId)
  const parsed = parseSourceStatus(value)
  assert.equal(parsed.phase, "writing")
  assert.equal(stepPercent(parsed.completedSteps, parsed.totalSteps), 75)

  for (const bad of ["not-a-uuid", "", "12345678-1234-1234-1234-123456789012"]) {
    await assert.rejects(client.sourceImportStatus(bad), (error: unknown) => {
      assert.ok(error instanceof SessionError)
      assert.equal(error.code, "INVALID_REQUEST")
      return true
    })
  }
})

test("sourceImportPreview abort dari signal menolak dengan AbortError", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  const controller = new AbortController()
  const file = new Blob([new Uint8Array([1])], { type: "text/csv" })

  const pending = client.sourceImportPreview(file, () => {}, controller.signal)
  controller.abort()

  await assert.rejects(pending, { name: "AbortError" })
  assert.equal(FakeXhr.instances[0].aborted, true)
})

test("sourceImportPreview gagal jaringan menjadi NETWORK_ERROR", async () => {
  resetXhr()
  const client = createSessionClient({ baseUrl, storage: withToken(), xhrImpl })
  const pending = client.sourceImportPreview(
    new Blob([new Uint8Array([1])], { type: "text/csv" }),
    () => {}
  )
  FakeXhr.instances[0].failNetwork()

  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof SessionError)
    assert.equal(error.code, "NETWORK_ERROR")
    assert.equal(error.status, 0)
    return true
  })
})

test("timeout upload menolak TIMEOUT, bukan AbortError", async () => {
  resetXhr()
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    xhrImpl,
    uploadTimeoutMs: 10,
  })

  // The fake XHR fires its abort listener synchronously, so settling TIMEOUT first
  // is the only way the timeout can win the race.
  await assert.rejects(
    client.sourceImportPreview(new Blob([new Uint8Array([1])], { type: "text/csv" }), () => {}),
    (error: unknown) => {
      assert.ok(error instanceof SessionError)
      assert.equal(error.name, "SessionError")
      assert.equal(error.code, "TIMEOUT")
      assert.equal(error.status, 0)
      return true
    }
  )
  assert.equal(FakeXhr.instances[0].aborted, true)
})

test("timeout upload tidak memanggil progres setelah settle", async () => {
  resetXhr()
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    xhrImpl,
    uploadTimeoutMs: 10,
  })
  const percents: number[] = []

  await assert.rejects(
    client.sourceImportPreview(
      new Blob([new Uint8Array([1])], { type: "text/csv" }),
      (percent) => percents.push(percent)
    ),
    { code: "TIMEOUT" }
  )

  FakeXhr.instances[0].emitProgress(1, 1)
  assert.deepEqual(percents, [])
})

test("abort signal tetap menang atas timeout saat sinyal dibatalkan lebih dulu", async () => {
  resetXhr()
  const client = createSessionClient({
    baseUrl,
    storage: withToken(),
    xhrImpl,
    uploadTimeoutMs: 50,
  })
  const controller = new AbortController()
  const pending = client.sourceImportPreview(
    new Blob([new Uint8Array([1])], { type: "text/csv" }),
    () => {},
    controller.signal
  )
  controller.abort()

  await assert.rejects(pending, { name: "AbortError" })
})
