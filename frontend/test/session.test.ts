import test from "node:test"
import assert from "node:assert/strict"
import { createSessionClient, SessionError } from "../src/auth/session.ts"

const user = {
  id: "u-a",
  nik: "00123",
  name: "PIC A",
  roleId: "r-store",
  storeCode: "A492",
  storeName: "Toko A",
}
const token = "a".repeat(43)
const tokenB = "b".repeat(43)
const expiresAt = 1_800_000_060_000
const now = () => 1_800_000_000_000
const baseUrl = "https://api.example.invalid/api/v1"

const json = (
  value: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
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

test("storage blocked memakai fallback memory tanpa token di URL", async () => {
  let calls = 0
  const storage = {
    getItem() {
      throw new Error("blocked")
    },
    setItem() {
      throw new Error("blocked")
    },
    removeItem() {
      throw new Error("blocked")
    },
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input).includes(token), false)
    assert.equal(init?.credentials, "omit")
    assert.equal(init?.cache, "no-store")
    if (++calls === 1) {
      assert.equal(String(input), `${baseUrl}/auth/login`)
      assert.equal(init?.method, "POST")
      assert.equal(init?.body, JSON.stringify({ nik: "00123", password: " pass " }))
      return json({ token, user, expiresAt })
    }
    assert.equal(String(input), `${baseUrl}/auth/me`)
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`)
    return json({ user, expiresAt })
  }

  const client = createSessionClient({ baseUrl, storage, fetchImpl, now })
  const loggedIn = await client.login("00123", " pass ")
  assert.equal(loggedIn.user.id, "u-a")
  assert.equal("token" in loggedIn, false)
  assert.equal((await client.restore())?.user.storeCode, "A492")
})

test("response login lama tidak membangkitkan sesi sesudah clear", async () => {
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const client = createSessionClient({
    baseUrl,
    storage: null,
    fetchImpl: async () => pending,
    now,
  })
  const login = client.login("00123", " pass ")
  const rejected = assert.rejects(login, { name: "AbortError" })
  client.clear()
  release(json({ token, user, expiresAt }))
  await rejected
  assert.equal(await client.restore(), null)
})

test("restore tanpa token mengembalikan null tanpa HTTP", async () => {
  let calls = 0
  const client = createSessionClient({
    baseUrl,
    storage: makeMemoryStorage(),
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
    now,
  })
  assert.equal(await client.restore(), null)
  assert.equal(calls, 0)
})

test("restore 401 dan 403 membersihkan storage dan mengembalikan null", async () => {
  for (const status of [401, 403]) {
    const storage = makeMemoryStorage()
    storage.setItem("bucket-list:v1:token", token)
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async () =>
        json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, status),
      now,
    })

    assert.equal(await client.restore(), null)
    assert.equal(storage.getItem("bucket-list:v1:token"), null)
  }
})

test("restore 503 mempertahankan token untuk retryRestore dan melempar SessionError aman", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  let attempt = 0
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => {
      attempt += 1
      if (attempt === 1) {
        return json(
          { error: { code: "SERVICE_UNAVAILABLE", message: "Layanan terganggu." } },
          503
        )
      }
      return json({ user, expiresAt })
    },
    now,
  })

  await assert.rejects(client.restore(), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.status, 503)
    assert.equal(err.code, "SERVICE_UNAVAILABLE")
    return true
  })
  assert.equal(storage.getItem("bucket-list:v1:token"), token)
  assert.equal((await client.restore())?.user.id, "u-a")
})

test("login 429 membaca header Retry-After integer dan malformed response tidak menyimpan token", async () => {
  const storage = makeMemoryStorage()
  const rateLimitedClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () =>
      json(
        { error: { code: "RATE_LIMITED", message: "Terlalu banyak percobaan." } },
        429,
        { "Retry-After": "45" }
      ),
    now,
  })

  await assert.rejects(rateLimitedClient.login("00123", "x"), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.status, 429)
    assert.equal(err.code, "RATE_LIMITED")
    assert.equal(err.retryAfterSeconds, 45)
    return true
  })

  const malformedClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => json({ token, user: { id: "u-a" }, expiresAt }),
    now,
  })
  await assert.rejects(malformedClient.login("00123", "x"), SessionError)
  assert.equal(storage.getItem("bucket-list:v1:token"), null)
})

test("logout 503 tetap membersihkan state lokal dan melempar error revoke belum terkonfirmasi", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  let capturedAuthHeader: string | null = null
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (_input, init) => {
      capturedAuthHeader = new Headers(init?.headers).get("Authorization")
      return json(
        { error: { code: "SERVICE_UNAVAILABLE", message: "Layanan sementara tidak tersedia." } },
        503
      )
    },
    now,
  })

  await assert.rejects(client.logout(), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.status, 503)
    return true
  })
  assert.equal(capturedAuthHeader, `Bearer ${token}`)
  assert.equal(storage.getItem("bucket-list:v1:token"), null)
  assert.equal(await client.restore(), null)
})

test("restore lama yang selesai setelah login baru tidak menimpa sesi baru", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  let releaseRestore!: (response: Response) => void
  const restorePending = new Promise<Response>((resolve) => {
    releaseRestore = resolve
  })
  const userB = { ...user, id: "u-b", name: "PIC B", storeCode: "B001", storeName: "Toko B" }

  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input) => {
      if (String(input).endsWith("/auth/me")) return restorePending
      return json({ token: tokenB, user: userB, expiresAt })
    },
    now,
  })

  const restorePromise = client.restore()
  const rejectedRestore = assert.rejects(restorePromise, { name: "AbortError" })
  const loginB = await client.login("00123", "other")
  assert.equal(loginB.user.id, "u-b")

  releaseRestore(json({ user, expiresAt }))
  await rejectedRestore
  assert.equal(storage.getItem("bucket-list:v1:token"), tokenB)
})

test("get memakai Bearer token dari closure, credentials omit, cache no-store dan fallback memory", async () => {
  const blockedStorage = {
    getItem() {
      throw new Error("blocked")
    },
    setItem() {
      throw new Error("blocked")
    },
    removeItem() {
      throw new Error("blocked")
    },
  }

  for (const storage of [makeMemoryStorage(), blockedStorage]) {
    let calls = 0
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async (input, init) => {
        calls += 1
        assert.equal(String(input).includes(token), false)
        assert.equal(init?.credentials, "omit")
        assert.equal(init?.cache, "no-store")
        if (calls === 1) {
          return json({ token, user, expiresAt })
        }
        assert.equal(String(input), `${baseUrl}/articles?page=1`)
        assert.equal(init?.method, "GET")
        assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`)
        return json({ items: [{ id: "g-1" }], total: 1 })
      },
      now,
    })

    await client.login("00123", " pass ")
    assert.equal("readToken" in client, false)
    assert.equal("token" in client, false)

    const payload = await client.get("/articles?page=1")
    assert.deepEqual(payload, { items: [{ id: "g-1" }], total: 1 })
    assert.equal(JSON.stringify(payload).includes(token), false)
  }
})

test("get menolak URL arbitrary, protocol-relative, auth path, dan hash sebelum fetch", async () => {
  let calls = 0
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
    now,
  })

  for (const badPath of [
    "https://evil.invalid",
    "//evil.invalid",
    "/auth/login",
    "/articles-evil",
    "/articles#frag",
    "/articles?page=1#frag",
  ]) {
    await assert.rejects(client.get(badPath), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_REQUEST")
      assert.equal(err.status, 400)
      return true
    })
  }
  assert.equal(calls, 0)
})

test("get tanpa token menolak 401 tanpa HTTP", async () => {
  let calls = 0
  const client = createSessionClient({
    baseUrl,
    storage: makeMemoryStorage(),
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
    now,
  })
  await assert.rejects(client.get("/articles"), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "SESSION_INVALID")
    assert.equal(err.status, 401)
    return true
  })
  assert.equal(calls, 0)
})

test("logout saat get pending membuat respons 200 lama ditolak sebagai AbortError", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  let releaseGet!: (response: Response) => void
  const pendingGet = new Promise<Response>((resolve) => {
    releaseGet = resolve
  })

  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input) => {
      if (String(input).endsWith("/auth/logout")) return new Response(null, { status: 204 })
      return pendingGet
    },
    now,
  })

  const getPromise = client.get("/articles?page=1")
  const rejected = assert.rejects(getPromise, { name: "AbortError" })
  await client.logout()
  releaseGet(json({ items: [{ id: "stale" }], total: 1 }))
  await rejected
  assert.equal(storage.getItem("bucket-list:v1:token"), null)
})

test("respons 401 terlambat dari generation lama tidak menghapus sesi login baru", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  let releaseGet!: (response: Response) => void
  const pendingGet = new Promise<Response>((resolve) => {
    releaseGet = resolve
  })
  const userB = { ...user, id: "u-b", name: "PIC B", storeCode: "B001", storeName: "Toko B" }

  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input) => {
      if (String(input).endsWith("/auth/login")) {
        return json({ token: tokenB, user: userB, expiresAt })
      }
      return pendingGet
    },
    now,
  })

  const staleGet = client.get("/articles")
  const rejected = assert.rejects(staleGet, { name: "AbortError" })
  const loginB = await client.login("00123", "other")
  assert.equal(loginB.user.id, "u-b")

  releaseGet(json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, 401))
  await rejected
  assert.equal(storage.getItem("bucket-list:v1:token"), tokenB)
})

test("get 401 dan 403 pada generation aktif membersihkan sesi dan melempar SessionError", async () => {
  for (const status of [401, 403]) {
    const storage = makeMemoryStorage()
    storage.setItem("bucket-list:v1:token", token)
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async () =>
        json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, status),
      now,
    })

    await assert.rejects(client.get("/articles"), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.status, status)
      return true
    })
    assert.equal(storage.getItem("bucket-list:v1:token"), null)
  }
})

test("get 404, 429 (dengan Retry-After), dan 503 tidak menghapus sesi", async () => {
  const cases = [
    { status: 404, code: "NOT_FOUND", headers: {}, retryAfter: null },
    { status: 429, code: "RATE_LIMITED", headers: { "Retry-After": "30" }, retryAfter: 30 },
    { status: 503, code: "SERVICE_UNAVAILABLE", headers: {}, retryAfter: null },
  ] as const

  for (const item of cases) {
    const storage = makeMemoryStorage()
    storage.setItem("bucket-list:v1:token", token)
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async () =>
        json({ error: { code: item.code, message: "Gagal" } }, item.status, item.headers),
      now,
    })

    await assert.rejects(client.get("/articles/A492%3A001"), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.status, item.status)
      assert.equal(err.code, item.code)
      assert.equal(err.retryAfterSeconds, item.retryAfter)
      return true
    })
    assert.equal(storage.getItem("bucket-list:v1:token"), token)
  }
})

test("get membedakan external abort, timeout lokal, dan JSON invalid serta mendukung paralel", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)

  // External abort -> AbortError
  const abortClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted")
          err.name = "AbortError"
          reject(err)
        })
      }),
    now,
  })
  const external = new AbortController()
  const abortedReq = abortClient.get("/articles", external.signal)
  external.abort()
  await assert.rejects(abortedReq, { name: "AbortError" })

  // Timeout lokal -> SessionError TIMEOUT
  const timeoutClient = createSessionClient({
    baseUrl,
    storage,
    timeoutMs: 15,
    fetchImpl: async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted")
          err.name = "AbortError"
          reject(err)
        })
      }),
    now,
  })
  await assert.rejects(timeoutClient.get("/articles"), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "TIMEOUT")
    assert.equal(err.status, 0)
    return true
  })

  // JSON invalid -> SessionError INVALID_RESPONSE 502
  const invalidJsonClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => new Response("not-json", { status: 200 }),
    now,
  })
  await assert.rejects(invalidJsonClient.get("/articles"), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "INVALID_RESPONSE")
    assert.equal(err.status, 502)
    return true
  })

  // Paralel GET tidak saling membatalkan
  const parallelClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return json({ path: String(input) })
    },
    now,
  })
  const [listRes, detailRes] = await Promise.all([
    parallelClient.get("/articles?page=1"),
    parallelClient.get("/articles/A492%3A001"),
  ])
  assert.deepEqual(listRes, { path: `${baseUrl}/articles?page=1` })
  assert.deepEqual(detailRes, { path: `${baseUrl}/articles/A492%3A001` })
})

test("get mengizinkan /feedback-options exact dan menolak varian tidak valid", async () => {
  let calls = 0
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input, init) => {
      calls += 1
      assert.equal(String(input), `${baseUrl}/feedback-options`)
      assert.equal(init?.method, "GET")
      assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`)
      return json({ tpSlocs: [], reasons: [] })
    },
    now,
  })

  const ok = await client.get("/feedback-options")
  assert.deepEqual(ok, { tpSlocs: [], reasons: [] })
  assert.equal(calls, 1)

  for (const badPath of [
    "/feedback-options?x=1",
    "/feedback-options/",
    "/feedback-options/extra",
    "/feedback-options#frag",
  ]) {
    await assert.rejects(client.get(badPath), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_REQUEST")
      assert.equal(err.status, 400)
      return true
    })
  }
  assert.equal(calls, 1)
})

test("get monitoring memakai GET terautentikasi dan menolak path asing sebelum fetch", async () => {
  const calls: { path: string; method: string | undefined; authorization: string | null; cache: RequestCache | undefined }[] = []
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input, init) => {
      calls.push({ path: String(input), method: init?.method, authorization: new Headers(init?.headers).get("Authorization"), cache: init?.cache })
      return json({ ok: true })
    },
    now,
  })
  for (const path of ["/monitoring/summary", "/monitoring/articles?batch=x&storeCode=y", "/monitoring/articles/id?batch=x&storeCode=y"]) {
    assert.deepEqual(await client.get(path), { ok: true })
  }
  assert.equal(calls.length, 3)
  for (const call of calls) {
    assert.equal(call.method, "GET")
    assert.equal(call.authorization, `Bearer ${token}`)
    assert.equal(call.cache, "no-store")
  }
  for (const badPath of ["/monitoring/admin", "/monitoring/summary#hash"]) {
    await assert.rejects(client.get(badPath), { code: "INVALID_REQUEST" })
  }
  await assert.rejects(client.post("/monitoring/summary", {}), { code: "INVALID_REQUEST" })
  assert.equal(calls.length, 3)
})

test("post memakai Bearer aktif, JSON exact, credentials omit, no-store, Content-Type application/json", async () => {
  const blockedStorage = {
    getItem() {
      throw new Error("blocked")
    },
    setItem() {
      throw new Error("blocked")
    },
    removeItem() {
      throw new Error("blocked")
    },
  }
  const body = {
    sourceVersion: "a".repeat(64),
    tpSlocId: "2",
    qtyTp: "5",
    articleDocument: "000123",
    reasonId: "",
    receipt: "",
    previousDestination: "",
    previousDocument: "",
    detailReason: "",
  }

  for (const storage of [makeMemoryStorage(), blockedStorage]) {
    let calls = 0
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async (input, init) => {
        calls += 1
        assert.equal(String(input).includes(token), false)
        assert.equal(init?.credentials, "omit")
        assert.equal(init?.cache, "no-store")
        if (calls === 1) {
          return json({ token, user, expiresAt })
        }
        assert.equal(String(input), `${baseUrl}/articles/A492%3A0010452528%3A23-11-2026/feedback`)
        assert.equal(init?.method, "POST")
        const headers = new Headers(init?.headers)
        assert.equal(headers.get("Authorization"), `Bearer ${token}`)
        assert.equal(headers.get("Content-Type"), "application/json")
        assert.equal(init?.body, JSON.stringify(body))
        return json({ feedback: { id: "A492:0010452528:23-11-2026" }, articleStatus: "DONE" })
      },
      now,
    })

    await client.login("00123", " pass ")
    const result = await client.post(
      "/articles/A492%3A0010452528%3A23-11-2026/feedback",
      body
    )
    assert.deepEqual(result, {
      feedback: { id: "A492:0010452528:23-11-2026" },
      articleStatus: "DONE",
    })
    if ("map" in storage) {
      assert.equal(storage.map.size, 1)
      assert.equal(storage.map.get("bucket-list:v1:token"), token)
    }
  }
})

test("post menolak path di luar /articles/:id/feedback dan menolak tanpa token sebelum fetch", async () => {
  let calls = 0
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)
  const client = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
    now,
  })

  for (const badPath of [
    "https://evil.invalid/articles/1/feedback",
    "//evil.invalid/articles/1/feedback",
    "/auth/login",
    "/articles",
    "/articles/1",
    "/articles//feedback",
    "/articles/1/feedback?x=1",
    "/articles/1/feedback#frag",
    "/articles/1/feedback/extra",
    "/feedback-options",
  ]) {
    await assert.rejects(client.post(badPath, {}), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.code, "INVALID_REQUEST")
      assert.equal(err.status, 400)
      return true
    })
  }
  assert.equal(calls, 0)

  const anonClient = createSessionClient({
    baseUrl,
    storage: makeMemoryStorage(),
    fetchImpl: async () => {
      calls += 1
      return json({})
    },
    now,
  })
  await assert.rejects(anonClient.post("/articles/A492%3A001/feedback", {}), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "SESSION_INVALID")
    assert.equal(err.status, 401)
    return true
  })
  assert.equal(calls, 0)
})

test("logout dan login baru saat post terlambat menghasilkan AbortError tanpa menghapus sesi baru", async () => {
  // Logout saat POST pending
  {
    const storage = makeMemoryStorage()
    storage.setItem("bucket-list:v1:token", token)
    let releasePost!: (response: Response) => void
    const pendingPost = new Promise<Response>((resolve) => {
      releasePost = resolve
    })
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async (input) => {
        if (String(input).endsWith("/auth/logout")) return new Response(null, { status: 204 })
        return pendingPost
      },
      now,
    })

    const postPromise = client.post("/articles/A492%3A001/feedback", {})
    const rejected = assert.rejects(postPromise, { name: "AbortError" })
    await client.logout()
    releasePost(json({ feedback: { id: "stale" }, articleStatus: "DONE" }))
    await rejected
    assert.equal(storage.getItem("bucket-list:v1:token"), null)
  }

  // Login baru saat POST lama membalas 401 terlambat
  {
    const storage = makeMemoryStorage()
    storage.setItem("bucket-list:v1:token", token)
    let releasePost!: (response: Response) => void
    const pendingPost = new Promise<Response>((resolve) => {
      releasePost = resolve
    })
    const userB = { ...user, id: "u-b", name: "PIC B", storeCode: "B001", storeName: "Toko B" }
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async (input) => {
        if (String(input).endsWith("/auth/login")) {
          return json({ token: tokenB, user: userB, expiresAt })
        }
        return pendingPost
      },
      now,
    })

    const stalePost = client.post("/articles/A492%3A001/feedback", {})
    const rejected = assert.rejects(stalePost, { name: "AbortError" })
    const loginB = await client.login("00123", "other")
    assert.equal(loginB.user.id, "u-b")

    releasePost(json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, 401))
    await rejected
    assert.equal(storage.getItem("bucket-list:v1:token"), tokenB)
  }
})

test("post membedakan 401/403, 409/429/503, external abort, timeout/network tanpa retry otomatis, dan tidak membatalkan get", async () => {
  const storage = makeMemoryStorage()
  storage.setItem("bucket-list:v1:token", token)

  // 409/429/503 tidak menghapus sesi
  for (const item of [
    { status: 409, code: "SOURCE_CHANGED", headers: {}, retryAfter: null },
    { status: 429, code: "RATE_LIMITED", headers: { "Retry-After": "60" }, retryAfter: 60 },
    { status: 503, code: "WRITE_UNCONFIRMED", headers: {}, retryAfter: null },
  ] as const) {
    storage.setItem("bucket-list:v1:token", token)
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async () =>
        json({ error: { code: item.code, message: "Pesan" } }, item.status, item.headers),
      now,
    })
    await assert.rejects(client.post("/articles/A492%3A001/feedback", {}), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.status, item.status)
      assert.equal(err.code, item.code)
      assert.equal(err.retryAfterSeconds, item.retryAfter)
      return true
    })
    assert.equal(storage.getItem("bucket-list:v1:token"), token)
  }

  // 401/403 membersihkan sesi aktif
  for (const status of [401, 403]) {
    storage.setItem("bucket-list:v1:token", token)
    const client = createSessionClient({
      baseUrl,
      storage,
      fetchImpl: async () =>
        json({ error: { code: "SESSION_INVALID", message: "Sesi habis" } }, status),
      now,
    })
    await assert.rejects(client.post("/articles/A492%3A001/feedback", {}), (err: unknown) => {
      assert.ok(err instanceof SessionError)
      assert.equal(err.status, status)
      return true
    })
    assert.equal(storage.getItem("bucket-list:v1:token"), null)
  }

  // Timeout lokal -> SessionError TIMEOUT (1 call, no auto-retry)
  storage.setItem("bucket-list:v1:token", token)
  let timeoutCalls = 0
  const timeoutClient = createSessionClient({
    baseUrl,
    storage,
    timeoutMs: 15,
    fetchImpl: async (_input, init) => {
      timeoutCalls += 1
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted")
          err.name = "AbortError"
          reject(err)
        })
      })
    },
    now,
  })
  await assert.rejects(timeoutClient.post("/articles/A492%3A001/feedback", {}), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "TIMEOUT")
    assert.equal(err.status, 0)
    return true
  })
  assert.equal(timeoutCalls, 1)

  // Network error -> SessionError NETWORK_ERROR (1 call, no auto-retry)
  let networkCalls = 0
  const networkClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async () => {
      networkCalls += 1
      throw new TypeError("fetch failed")
    },
    now,
  })
  await assert.rejects(networkClient.post("/articles/A492%3A001/feedback", {}), (err: unknown) => {
    assert.ok(err instanceof SessionError)
    assert.equal(err.code, "NETWORK_ERROR")
    assert.equal(err.status, 0)
    return true
  })
  assert.equal(networkCalls, 1)

  // POST paralel dengan GET tidak saling membatalkan
  const parallelClient = createSessionClient({
    baseUrl,
    storage,
    fetchImpl: async (input, init) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return json({ method: init?.method, path: String(input) })
    },
    now,
  })
  const [getRes, postRes] = await Promise.all([
    parallelClient.get("/feedback-options"),
    parallelClient.post("/articles/A492%3A001/feedback", { ok: true }),
  ])
  assert.deepEqual(getRes, { method: "GET", path: `${baseUrl}/feedback-options` })
  assert.deepEqual(postRes, {
    method: "POST",
    path: `${baseUrl}/articles/A492%3A001/feedback`,
  })
})
