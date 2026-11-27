export type User = {
  id: string
  nik: string
  name: string
  roleId: string
  storeCode: string
  storeName: string
}

export type Identity = {
  user: User
  expiresAt: number
}

export type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">

export type SessionClient = {
  login(nik: string, password: string): Promise<Identity>
  restore(): Promise<Identity | null>
  logout(): Promise<void>
  clear(): void
  get(path: string, signal?: AbortSignal): Promise<unknown>
}

export class SessionError extends Error {
  readonly code: string
  readonly status: number
  readonly retryAfterSeconds: number | null

  constructor(
    code: string,
    status: number,
    message: string,
    retryAfterSeconds: number | null = null
  ) {
    super(message)
    this.name = "SessionError"
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const TOKEN_STORAGE_KEY = "bucket-list:v1:token"
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const DEFAULT_TIMEOUT_MS = 15_000

function createAbortError(): Error {
  const error = new Error("Permintaan dibatalkan.")
  error.name = "AbortError"
  return error
}

function normalizeBaseUrl(rawUrl: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new SessionError("INVALID_CONFIG", 0, "Konfigurasi alamat API tidak valid.")
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SessionError("INVALID_CONFIG", 0, "Konfigurasi alamat API tidak valid.")
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") {
    throw new SessionError("INVALID_CONFIG", 0, "Konfigurasi alamat API tidak valid.")
  }

  const isProd = Boolean(
    (import.meta as ImportMeta & { env?: { PROD?: boolean } }).env?.PROD
  )
  if (isProd && parsed.protocol !== "https:") {
    throw new SessionError("INVALID_CONFIG", 0, "Alamat API produksi wajib menggunakan HTTPS.")
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function parseUser(value: unknown): User | null {
  if (value === null || typeof value !== "object") return null
  const candidate = value as Record<string, unknown>
  if (
    !isNonEmptyString(candidate.id) ||
    !isNonEmptyString(candidate.nik) ||
    !isNonEmptyString(candidate.name) ||
    !isNonEmptyString(candidate.roleId) ||
    !isNonEmptyString(candidate.storeCode) ||
    !isNonEmptyString(candidate.storeName)
  ) {
    return null
  }
  return {
    id: candidate.id,
    nik: candidate.nik,
    name: candidate.name,
    roleId: candidate.roleId,
    storeCode: candidate.storeCode,
    storeName: candidate.storeName,
  }
}

function parseExpiresAt(value: unknown, currentNow: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= currentNow) {
    return null
  }
  return value
}

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get("Retry-After")
  if (!raw || !/^[0-9]+$/.test(raw.trim())) return null
  const seconds = Number(raw.trim())
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
}

function fallbackMessageForStatus(status: number): string {
  if (status === 400) return "Permintaan tidak valid."
  if (status === 401) return "NIK atau password tidak valid."
  if (status === 403) return "Akses tidak diizinkan."
  if (status === 429) return "Terlalu banyak percobaan. Silakan coba lagi nanti."
  if (status >= 500) return "Layanan sementara tidak tersedia."
  return "Terjadi kesalahan saat menghubungi server."
}

async function toSessionError(response: Response): Promise<SessionError> {
  const retryAfterSeconds = parseRetryAfter(response.headers)
  let code = response.status >= 500 ? "SERVICE_UNAVAILABLE" : "REQUEST_FAILED"
  let message = fallbackMessageForStatus(response.status)

  try {
    const contentType = response.headers.get("Content-Type") ?? ""
    if (contentType.includes("application/json")) {
      const payload = (await response.json()) as {
        error?: { code?: unknown; message?: unknown }
      }
      if (isNonEmptyString(payload?.error?.code)) {
        code = payload.error.code
      }
      if (isNonEmptyString(payload?.error?.message)) {
        message = payload.error.message
      }
    }
  } catch {
    // Gunakan pesan sanitasi bawaan jika body bukan JSON valid.
  }

  return new SessionError(code, response.status, message, retryAfterSeconds)
}

export function createSessionClient(options: {
  baseUrl: string
  storage: StoragePort | null
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}): SessionClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const storage = options.storage
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  let memoryToken: string | null = null
  let generation = 0
  let activeController: AbortController | null = null

  function readToken(): string | null {
    if (storage) {
      try {
        const stored = storage.getItem(TOKEN_STORAGE_KEY)
        if (typeof stored === "string" && stored !== "") {
          memoryToken = stored
          return stored
        }
      } catch {
        // Fallback ke memory saat storage diblokir (mis. iframe).
      }
    }
    return memoryToken
  }

  function writeToken(token: string): void {
    memoryToken = token
    if (storage) {
      try {
        storage.setItem(TOKEN_STORAGE_KEY, token)
      } catch {
        // Tetap simpan di memory bila sessionStorage gagal ditulis.
      }
    }
  }

  function removeToken(): void {
    memoryToken = null
    if (storage) {
      try {
        storage.removeItem(TOKEN_STORAGE_KEY)
      } catch {
        // Abaikan kegagalan storage; state memory sudah dibersihkan.
      }
    }
  }

  function clear(): void {
    generation += 1
    if (activeController) {
      activeController.abort()
      activeController = null
    }
    removeToken()
  }

  async function runRequest(
    path: string,
    init: RequestInit,
    controller: AbortController
  ): Promise<Response> {
    const timer = setTimeout(() => {
      controller.abort()
    }, timeoutMs)
    try {
      return await fetchImpl(`${baseUrl}${path}`, {
        ...init,
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal,
      })
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw error
      }
      throw new SessionError(
        "NETWORK_ERROR",
        0,
        "Tidak dapat terhubung ke layanan. Periksa koneksi lalu coba lagi."
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async function login(nik: string, password: string): Promise<Identity> {
    generation += 1
    const myGeneration = generation
    if (activeController) {
      activeController.abort()
    }
    const controller = new AbortController()
    activeController = controller

    let response: Response
    try {
      response = await runRequest(
        "/auth/login",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nik, password }),
        },
        controller
      )
    } catch (error) {
      if (myGeneration !== generation) throw createAbortError()
      if (error instanceof Error && error.name === "AbortError") {
        throw new SessionError("TIMEOUT", 0, "Permintaan login melewati batas waktu.")
      }
      throw error
    } finally {
      if (activeController === controller) activeController = null
    }

    if (myGeneration !== generation) throw createAbortError()
    if (!response.ok) {
      throw await toSessionError(response)
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new SessionError("INVALID_RESPONSE", 502, "Respons login tidak valid.")
    }

    if (myGeneration !== generation) throw createAbortError()

    const data = payload as Record<string, unknown>
    const token = data?.token
    const user = parseUser(data?.user)
    const expiresAt = parseExpiresAt(data?.expiresAt, now())

    if (typeof token !== "string" || !TOKEN_PATTERN.test(token) || !user || expiresAt === null) {
      throw new SessionError("INVALID_RESPONSE", 502, "Respons login tidak valid.")
    }

    writeToken(token)
    return { user, expiresAt }
  }

  async function restore(): Promise<Identity | null> {
    const token = readToken()
    if (!token) return null

    generation += 1
    const myGeneration = generation
    if (activeController) {
      activeController.abort()
    }
    const controller = new AbortController()
    activeController = controller

    let response: Response
    try {
      response = await runRequest(
        "/auth/me",
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        },
        controller
      )
    } catch (error) {
      if (myGeneration !== generation) throw createAbortError()
      if (error instanceof Error && error.name === "AbortError") {
        throw new SessionError("TIMEOUT", 0, "Pemeriksaan sesi melewati batas waktu.")
      }
      throw error
    } finally {
      if (activeController === controller) activeController = null
    }

    if (myGeneration !== generation) throw createAbortError()

    if (response.status === 401 || response.status === 403) {
      removeToken()
      return null
    }

    if (!response.ok) {
      throw await toSessionError(response)
    }

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new SessionError("INVALID_RESPONSE", 502, "Respons sesi tidak valid.")
    }

    if (myGeneration !== generation) throw createAbortError()

    const data = payload as Record<string, unknown>
    const user = parseUser(data?.user)
    const expiresAt = parseExpiresAt(data?.expiresAt, now())
    if (!user || expiresAt === null) {
      throw new SessionError("INVALID_RESPONSE", 502, "Respons sesi tidak valid.")
    }

    return { user, expiresAt }
  }

  async function logout(): Promise<void> {
    const token = readToken()
    clear()
    if (!token) return

    const controller = new AbortController()
    let response: Response
    try {
      response = await runRequest(
        "/auth/logout",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
        controller
      )
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new SessionError(
          "LOGOUT_UNCONFIRMED",
          0,
          "Server belum mengonfirmasi pencabutan sesi. Sesi mungkin bertahan sampai masa berlaku habis."
        )
      }
      throw error
    }

    if (response.status === 204 || response.ok) {
      return
    }
    throw await toSessionError(response)
  }

  async function get(path: string, signal?: AbortSignal): Promise<unknown> {
    if (!/^\/articles(?:\?|\/|$)/.test(path) || path.includes("#")) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    const token = readToken()
    if (!token) {
      throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
    }
    if (signal?.aborted) {
      throw createAbortError()
    }

    const myGeneration = generation
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })

    try {
      let response: Response
      try {
        response = await runRequest(
          path,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
          },
          controller
        )
      } catch (error) {
        if (signal?.aborted || myGeneration !== generation) {
          throw createAbortError()
        }
        if (controller.signal.aborted) {
          throw new SessionError("TIMEOUT", 0, "Permintaan artikel melewati batas waktu.")
        }
        throw error
      }

      if (signal?.aborted || myGeneration !== generation) {
        throw createAbortError()
      }
      if (response.status === 401 || response.status === 403) {
        clear()
        throw await toSessionError(response)
      }
      if (!response.ok) {
        throw await toSessionError(response)
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        if (signal?.aborted || myGeneration !== generation) {
          throw createAbortError()
        }
        throw new SessionError("INVALID_RESPONSE", 502, "Respons artikel tidak valid.")
      }

      if (signal?.aborted || myGeneration !== generation) {
        throw createAbortError()
      }
      return payload
    } finally {
      signal?.removeEventListener("abort", abort)
    }
  }

  return { login, restore, logout, clear, get }
}
