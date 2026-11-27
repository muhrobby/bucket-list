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
