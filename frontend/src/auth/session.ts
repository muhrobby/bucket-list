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

export type FeedbackFileResponse = {
  status: 200 | 201 | 422
  blob: Blob | null
  value: unknown
  exportId: string | null
  expiresAt: number | null
  articleCount?: number | null
  totalPendingCount?: number | null
}

export type ProgressiveFeedbackFileResponse = {
  status: 200 | 201 | 409 | 422
  kind: "json" | "file" | "legacy"
  blob: Blob | null
  mime: string | null
  filename: string | null
  value: unknown
  articleCount: number | null
  editableCount: number | null
  operatorCount: number | null
  partCount: number | null
  legacyExportId: string | null
}

/**
 * Minimal XMLHttpRequest surface used by the source-import upload so progress can
 * be read from `xhr.upload` events. Tests inject a fake factory via `xhrImpl`.
 */
export type SourceUploadRequest = {
  status: number
  responseText: string
  upload: {
    addEventListener(
      type: "progress",
      listener: (event: {
        lengthComputable: boolean
        loaded: number
        total: number
      }) => void
    ): void
  }
  addEventListener(type: "load" | "error" | "abort", listener: () => void): void
  open(method: string, url: string): void
  setRequestHeader(name: string, value: string): void
  getResponseHeader(name: string): string | null
  send(body: Blob): void
  abort(): void
}

export type SourceUploadRequestFactory = new () => SourceUploadRequest

export type SessionClient = {
  login(nik: string, password: string): Promise<Identity>
  restore(): Promise<Identity | null>
  logout(): Promise<void>
  clear(): void
  get(path: string, signal?: AbortSignal): Promise<unknown>
  post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown>
  feedbackFile(
    path: string,
    body: unknown | Blob,
    signal?: AbortSignal
  ): Promise<FeedbackFileResponse>
  feedbackFileStatus(exportId: string, signal?: AbortSignal): Promise<unknown>
  progressiveFeedbackFile(
    path: string,
    method: "GET" | "POST",
    body?: unknown | Blob,
    signal?: AbortSignal
  ): Promise<ProgressiveFeedbackFileResponse>
  sourceImportPreview(
    file: Blob,
    onUploadPercent: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<unknown>
  sourceImportConfirm(previewId: string, signal?: AbortSignal): Promise<unknown>
  sourceImportStatus(previewId: string, signal?: AbortSignal): Promise<unknown>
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
const FEEDBACK_FILE_TIMEOUT_MS = 60_000
const SOURCE_UPLOAD_TIMEOUT_MS = 120_000
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
const ZIP_MIME = "application/zip"
const FEEDBACK_FILE_MAX_BYTES = 8 * 1024 * 1024
const PROGRESSIVE_XLSX_MAX_BYTES = 2 * 1024 * 1024
const PROGRESSIVE_ZIP_MAX_BYTES = 16 * 1024 * 1024
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const FEEDBACK_FILE_POST_PATHS = [
  /^\/feedback-exports$/,
  /^\/feedback-exports\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/validate$/i,
  /^\/feedback-exports\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/confirm$/i,
]
const PROGRESSIVE_EXPORT_PATH = /^\/feedback-exports\/progressive$/
const PROGRESSIVE_VALIDATE_PATH = /^\/feedback-exports\/progressive\/validate$/
const PROGRESSIVE_CONFIRM_PATH =
  /^\/feedback-exports\/progressive\/operations\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/confirm$/i
const PROGRESSIVE_STATUS_PATH =
  /^\/feedback-exports\/progressive\/operations\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/status$/i
const PROGRESSIVE_CORRECTION_PATH =
  /^\/feedback-exports\/progressive\/corrections\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SOURCE_IMPORT_PREVIEW_PATH = "/source-import/preview"
const SOURCE_IMPORT_CONFIRM_PATH = "/source-import/confirm"

type ProgressiveRouteKind =
  | "export"
  | "validate"
  | "confirm"
  | "status"
  | "correction"

function matchProgressiveRoute(
  path: string,
  method: "GET" | "POST"
): ProgressiveRouteKind | null {
  if (path.includes("?") || path.includes("#")) return null
  if (method === "POST") {
    if (PROGRESSIVE_EXPORT_PATH.test(path)) return "export"
    if (PROGRESSIVE_VALIDATE_PATH.test(path)) return "validate"
    if (PROGRESSIVE_CONFIRM_PATH.test(path)) return "confirm"
    return null
  }
  if (method === "GET") {
    if (PROGRESSIVE_STATUS_PATH.test(path)) return "status"
    if (PROGRESSIVE_CORRECTION_PATH.test(path)) return "correction"
    return null
  }
  return null
}

function parseNonNegativeIntHeader(value: string | null): number {
  if (value === null || !/^[0-9]{1,9}$/.test(value.trim())) {
    throw invalidFileResponse()
  }
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw invalidFileResponse()
  }
  return parsed
}

function parseSafeDispositionFilename(
  header: string | null,
  fallback: string
): string {
  if (!header) return fallback
  const match = /filename="([A-Za-z0-9._-]+)"/.exec(header)
  if (!match) return fallback
  const name = match[1]
  if (name.includes("..") || name.startsWith(".")) return fallback
  return name
}

function normalizeMime(contentType: string | null): string {
  return (contentType ?? "").split(";")[0].trim().toLowerCase()
}

async function readBoundedBinaryBlob(
  response: Response,
  allowedMimes: readonly string[],
  isCancelled: () => boolean
): Promise<{ blob: Blob; mime: string }> {
  const mime = normalizeMime(response.headers.get("Content-Type"))
  if (!allowedMimes.includes(mime)) {
    void response.body?.cancel().catch(() => {})
    throw invalidFileResponse()
  }

  const maxBytes =
    mime === ZIP_MIME ? PROGRESSIVE_ZIP_MAX_BYTES : PROGRESSIVE_XLSX_MAX_BYTES

  const rawLength = response.headers.get("Content-Length")
  if (rawLength !== null) {
    if (!/^[0-9]{1,12}$/.test(rawLength.trim())) {
      void response.body?.cancel().catch(() => {})
      throw invalidFileResponse()
    }
    const declared = Number(rawLength.trim())
    if (!Number.isSafeInteger(declared) || declared <= 0 || declared > maxBytes) {
      void response.body?.cancel().catch(() => {})
      throw invalidFileResponse()
    }
  }

  const chunks: Uint8Array<ArrayBuffer>[] = []
  let totalBytes = 0

  if (response.body) {
    const reader = response.body.getReader()
    try {
      while (true) {
        if (isCancelled()) {
          await reader.cancel().catch(() => {})
          throw createAbortError()
        }
        const { done, value } = await reader.read()
        if (done) break
        if (isCancelled()) {
          await reader.cancel().catch(() => {})
          throw createAbortError()
        }
        if (value && value.byteLength > 0) {
          totalBytes += value.byteLength
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {})
            throw invalidFileResponse()
          }
          const copy = new Uint8Array(new ArrayBuffer(value.byteLength))
          copy.set(value)
          chunks.push(copy)
        }
      }
    } catch (error) {
      if (error instanceof SessionError) throw error
      if (error instanceof Error && error.name === "AbortError") throw error
      if (isCancelled()) throw createAbortError()
      throw invalidFileResponse()
    }
  } else {
    let buffer: ArrayBuffer
    try {
      buffer = await response.arrayBuffer()
    } catch {
      if (isCancelled()) throw createAbortError()
      throw invalidFileResponse()
    }
    if (isCancelled()) throw createAbortError()
    totalBytes = buffer.byteLength
    if (totalBytes <= 0 || totalBytes > maxBytes) {
      throw invalidFileResponse()
    }
    chunks.push(new Uint8Array(buffer))
  }

  if (isCancelled()) throw createAbortError()
  if (totalBytes <= 0 || totalBytes > maxBytes) {
    throw invalidFileResponse()
  }

  return { blob: new Blob(chunks, { type: mime }), mime }
}

function isFeedbackFilePostPath(path: string): boolean {
  if (path.includes("?") || path.includes("#")) return false
  return FEEDBACK_FILE_POST_PATHS.some((pattern) => pattern.test(path))
}

function invalidFileResponse(): SessionError {
  return new SessionError(
    "INVALID_RESPONSE",
    502,
    "Respons file feedback tidak valid."
  )
}

function parseExportIdHeader(value: string | null): string {
  if (value === null || !UUID_PATTERN.test(value.trim())) {
    throw invalidFileResponse()
  }
  return value.trim().toLowerCase()
}

function parseExpiryHeader(value: string | null, currentNow: number): number {
  if (value === null || !/^[0-9]{1,16}$/.test(value.trim())) {
    throw invalidFileResponse()
  }
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed) || parsed <= currentNow) {
    throw invalidFileResponse()
  }
  return parsed
}

function parseOptionalPositiveIntHeader(value: string | null): number | null {
  if (value === null) return null
  if (!/^[0-9]{1,9}$/.test(value.trim())) throw invalidFileResponse()
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw invalidFileResponse()
  return parsed
}

async function readXlsxBlob(response: Response): Promise<Blob> {
  const contentType = response.headers.get("Content-Type") ?? ""
  if (!contentType.includes(XLSX_MIME)) throw invalidFileResponse()
  let blob: Blob
  try {
    blob = await response.blob()
  } catch {
    throw invalidFileResponse()
  }
  if (blob.size === 0 || blob.size > FEEDBACK_FILE_MAX_BYTES) {
    throw invalidFileResponse()
  }
  if (blob.type !== "" && blob.type !== XLSX_MIME) throw invalidFileResponse()
  return blob
}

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

function parseRetryAfterValue(value: string | null): number | null {
  if (!value || !/^[0-9]+$/.test(value.trim())) return null
  const seconds = Number(value.trim())
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
}

function sourceErrorFromXhr(xhr: SourceUploadRequest): SessionError {
  const retryAfterSeconds = parseRetryAfterValue(xhr.getResponseHeader("Retry-After"))
  let code = xhr.status >= 500 ? "SERVICE_UNAVAILABLE" : "REQUEST_FAILED"
  let message = fallbackMessageForStatus(xhr.status)

  try {
    const payload = JSON.parse(xhr.responseText) as {
      error?: { code?: unknown; message?: unknown }
    }
    if (isNonEmptyString(payload?.error?.code)) code = payload.error.code
    if (isNonEmptyString(payload?.error?.message)) message = payload.error.message
  } catch {
    // Gunakan pesan sanitasi bawaan jika body bukan JSON valid.
  }

  return new SessionError(code, xhr.status, message, retryAfterSeconds)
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
  xhrImpl?: SourceUploadRequestFactory
  now?: () => number
  timeoutMs?: number
  feedbackFileTimeoutMs?: number
  uploadTimeoutMs?: number
}): SessionClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const storage = options.storage
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const xhrImpl =
    options.xhrImpl ??
    (globalThis.XMLHttpRequest as unknown as SourceUploadRequestFactory)
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fileTimeoutMs = options.feedbackFileTimeoutMs ?? FEEDBACK_FILE_TIMEOUT_MS
  const uploadTimeoutMs = options.uploadTimeoutMs ?? SOURCE_UPLOAD_TIMEOUT_MS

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

  async function authorizedRequest(
    path: string,
    init: { method: "GET" | "POST"; body?: string },
    messages: { timeout: string; network?: string; invalidJson: string },
    signal?: AbortSignal
  ): Promise<unknown> {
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

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    }
    if (init.method === "POST") {
      headers["Content-Type"] = "application/json"
    }

    try {
      let response: Response
      try {
        response = await runRequest(
          path,
          {
            method: init.method,
            headers,
            ...(init.body !== undefined ? { body: init.body } : {}),
          },
          controller
        )
      } catch (error) {
        if (signal?.aborted || myGeneration !== generation) {
          throw createAbortError()
        }
        if (controller.signal.aborted) {
          throw new SessionError("TIMEOUT", 0, messages.timeout)
        }
        if (
          messages.network &&
          error instanceof SessionError &&
          error.code === "NETWORK_ERROR"
        ) {
          throw new SessionError("NETWORK_ERROR", 0, messages.network)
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
        throw new SessionError("INVALID_RESPONSE", 502, messages.invalidJson)
      }

      if (signal?.aborted || myGeneration !== generation) {
        throw createAbortError()
      }
      return payload
    } finally {
      signal?.removeEventListener("abort", abort)
    }
  }

  async function get(path: string, signal?: AbortSignal): Promise<unknown> {
    const allowed =
      path === "/feedback-options" ||
      /^\/monitoring\/(?:summary|articles(?:\/(?!\.{1,2}(?:\?|$))[^/?#\\]+)?)(?:\?[^#]*)?$/.test(path) ||
      (/^\/articles(?:\?|\/|$)/.test(path) && !path.includes("#"))
    if (!allowed) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    return authorizedRequest(
      path,
      { method: "GET" },
      {
        timeout: "Permintaan artikel melewati batas waktu.",
        invalidJson: "Respons artikel tidak valid.",
      },
      signal
    )
  }

  async function post(
    path: string,
    body: unknown,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!/^\/articles\/[^/?#]+\/feedback$/.test(path)) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    let serialized: string
    try {
      const encoded = JSON.stringify(body)
      if (typeof encoded !== "string") {
        throw new Error("not-json")
      }
      serialized = encoded
    } catch {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    return authorizedRequest(
      path,
      { method: "POST", body: serialized },
      {
        timeout:
          "Hasil simpan belum terkonfirmasi karena koneksi melewati batas waktu. Periksa hasil sebelum mencoba lagi.",
        network:
          "Hasil simpan belum terkonfirmasi karena gangguan jaringan. Periksa hasil sebelum mencoba lagi.",
        invalidJson: "Respons simpan feedback tidak valid.",
      },
      signal
    )
  }

  async function feedbackFile(
    path: string,
    body: unknown | Blob,
    signal?: AbortSignal
  ): Promise<FeedbackFileResponse> {
    if (!isFeedbackFilePostPath(path)) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    const isBlob = body instanceof Blob
    let serialized: unknown = body
    if (!isBlob) {
      try {
        const encoded = JSON.stringify(body)
        if (typeof encoded !== "string") throw new Error("not-json")
        serialized = encoded
      } catch {
        throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
      }
    }

    const token = readToken()
    if (!token) {
      throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
    }
    if (signal?.aborted) throw createAbortError()

    const myGeneration = generation
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(() => controller.abort(), fileTimeoutMs)

    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    headers["Content-Type"] = isBlob ? XLSX_MIME : "application/json"

    try {
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method: "POST",
          headers,
          body: serialized as BodyInit,
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
        })
      } catch (error) {
        if (signal?.aborted || myGeneration !== generation) throw createAbortError()
        if (controller.signal.aborted) {
          throw new SessionError(
            "TIMEOUT",
            0,
            "Permintaan file feedback melewati batas waktu. Hasil simpan belum terkonfirmasi; periksa hasil sebelum mencoba lagi."
          )
        }
        if (error instanceof SessionError) throw error
        throw new SessionError(
          "NETWORK_ERROR",
          0,
          "Tidak dapat terhubung ke layanan. Hasil simpan belum terkonfirmasi; periksa hasil sebelum mencoba lagi."
        )
      }

      if (signal?.aborted || myGeneration !== generation) throw createAbortError()
      if (response.status === 401 || response.status === 403) {
        clear()
        throw await toSessionError(response)
      }
      if (response.status !== 200 && response.status !== 201 && response.status !== 422) {
        throw await toSessionError(response)
      }

      if (response.status === 200) {
        const contentType = response.headers.get("Content-Type") ?? ""
        if (!contentType.includes("application/json")) throw invalidFileResponse()
        let payload: unknown
        try {
          payload = await response.json()
        } catch {
          throw invalidFileResponse()
        }
        if (signal?.aborted || myGeneration !== generation) throw createAbortError()
        return {
          status: 200,
          blob: null,
          value: payload,
          exportId: null,
          expiresAt: null,
        }
      }

      if (response.status === 422) {
        const contentType = response.headers.get("Content-Type") ?? ""
        // A JSON 422 is a public error (busy/timeout/session), not a correction file.
        if (contentType.includes("application/json")) throw await toSessionError(response)
        if (response.headers.get("X-Feedback-Result") !== "rejected") {
          throw invalidFileResponse()
        }
        const blob = await readXlsxBlob(response)
        if (signal?.aborted || myGeneration !== generation) throw createAbortError()
        return { status: 422, blob, value: null, exportId: null, expiresAt: null }
      }

      const exportId = parseExportIdHeader(response.headers.get("X-Export-Id"))
      const expiresAt = parseExpiryHeader(response.headers.get("X-Export-Expires-At"), now())
      const articleCount = parseOptionalPositiveIntHeader(response.headers.get("X-Export-Count"))
      const totalPendingCount = parseOptionalPositiveIntHeader(
        response.headers.get("X-Export-Total-Pending")
      )
      if (
        (articleCount === null) !== (totalPendingCount === null) ||
        (articleCount !== null && totalPendingCount !== null && articleCount > totalPendingCount)
      ) {
        throw invalidFileResponse()
      }
      const blob = await readXlsxBlob(response)
      if (signal?.aborted || myGeneration !== generation) throw createAbortError()
      return {
        status: 201,
        blob,
        value: null,
        exportId,
        expiresAt,
        articleCount,
        totalPendingCount,
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
    }
  }

  async function feedbackFileStatus(
    exportId: string,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!UUID_PATTERN.test(exportId)) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    const token = readToken()
    if (!token) {
      throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
    }
    if (signal?.aborted) throw createAbortError()

    const myGeneration = generation
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(() => controller.abort(), fileTimeoutMs)

    try {
      let response: Response
      try {
        response = await fetchImpl(
          `${baseUrl}/feedback-exports/${exportId.toLowerCase()}/status`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
            credentials: "omit",
            cache: "no-store",
            signal: controller.signal,
          }
        )
      } catch (error) {
        if (signal?.aborted || myGeneration !== generation) throw createAbortError()
        if (controller.signal.aborted) {
          throw new SessionError(
            "TIMEOUT",
            0,
            "Pemeriksaan hasil feedback melewati batas waktu."
          )
        }
        if (error instanceof SessionError) throw error
        throw new SessionError(
          "NETWORK_ERROR",
          0,
          "Tidak dapat terhubung ke layanan. Periksa koneksi lalu coba lagi."
        )
      }

      if (signal?.aborted || myGeneration !== generation) throw createAbortError()
      if (response.status === 401 || response.status === 403) {
        clear()
        throw await toSessionError(response)
      }
      if (!response.ok) throw await toSessionError(response)

      const contentType = response.headers.get("Content-Type") ?? ""
      if (!contentType.includes("application/json")) throw invalidFileResponse()
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw invalidFileResponse()
      }
      if (signal?.aborted || myGeneration !== generation) throw createAbortError()
      return payload
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
    }
  }

  async function progressiveFeedbackFile(
    path: string,
    method: "GET" | "POST",
    body?: unknown | Blob,
    signal?: AbortSignal
  ): Promise<ProgressiveFeedbackFileResponse> {
    const route = matchProgressiveRoute(path, method)
    if (!route) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }

    let requestBody: BodyInit | undefined
    let contentType: string | null = null

    if (route === "status" || route === "correction") {
      if (body !== undefined && body !== null) {
        throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
      }
    } else if (route === "validate") {
      if (!(body instanceof Blob)) {
        throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
      }
      requestBody = body
      contentType = XLSX_MIME
    } else {
      if (body instanceof Blob) {
        throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
      }
      try {
        const encoded = JSON.stringify(body ?? {})
        if (typeof encoded !== "string") throw new Error("not-json")
        requestBody = encoded
      } catch {
        throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
      }
      contentType = "application/json"
    }

    const token = readToken()
    if (!token) {
      throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
    }
    if (signal?.aborted) throw createAbortError()

    const myGeneration = generation
    const isCancelled = () => Boolean(signal?.aborted) || myGeneration !== generation
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(() => controller.abort(), fileTimeoutMs)

    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    if (contentType) {
      headers["Content-Type"] = contentType
    }

    try {
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers,
          ...(requestBody !== undefined ? { body: requestBody } : {}),
          credentials: "omit",
          cache: "no-store",
          signal: controller.signal,
        })
      } catch (error) {
        if (isCancelled()) throw createAbortError()
        if (controller.signal.aborted) {
          throw new SessionError(
            "TIMEOUT",
            0,
            route === "confirm"
              ? "Permintaan simpan feedback melewati batas waktu. Hasil simpan belum terkonfirmasi; periksa hasil sebelum mencoba lagi."
              : "Permintaan file feedback melewati batas waktu."
          )
        }
        if (error instanceof SessionError) throw error
        throw new SessionError(
          "NETWORK_ERROR",
          0,
          route === "confirm"
            ? "Tidak dapat terhubung ke layanan. Hasil simpan belum terkonfirmasi; periksa hasil sebelum mencoba lagi."
            : "Tidak dapat terhubung ke layanan. Periksa koneksi lalu coba lagi."
        )
      }

      if (isCancelled()) throw createAbortError()
      if (response.status === 401 || response.status === 403) {
        clear()
        throw await toSessionError(response)
      }

      if (route === "validate" && response.status === 409) {
        const retryAfterSeconds = parseRetryAfter(response.headers)
        const respContentType = response.headers.get("Content-Type") ?? ""
        if (!respContentType.includes("application/json")) {
          throw await toSessionError(response)
        }
        let payload: unknown
        try {
          payload = await response.json()
        } catch {
          throw invalidFileResponse()
        }
        if (isCancelled()) throw createAbortError()
        const errorObj = (payload as { error?: { code?: unknown; message?: unknown } })?.error
        const code = isNonEmptyString(errorObj?.code) ? errorObj.code : "REQUEST_FAILED"
        const message = isNonEmptyString(errorObj?.message)
          ? errorObj.message
          : fallbackMessageForStatus(409)
        if (code === "LEGACY_TEMPLATE") {
          const legacyHeader = response.headers.get("X-Feedback-Legacy-Export-Id")
          if (!legacyHeader || !UUID_PATTERN.test(legacyHeader.trim())) {
            throw invalidFileResponse()
          }
          return {
            status: 409,
            kind: "legacy",
            blob: null,
            mime: null,
            filename: null,
            value: payload,
            articleCount: null,
            editableCount: null,
            operatorCount: null,
            partCount: null,
            legacyExportId: legacyHeader.trim().toLowerCase(),
          }
        }
        throw new SessionError(code, 409, message, retryAfterSeconds)
      }

      if (route === "validate" && response.status === 422) {
        const respContentType = response.headers.get("Content-Type") ?? ""
        if (respContentType.includes("application/json")) {
          throw await toSessionError(response)
        }
        if (response.headers.get("X-Feedback-Result") !== "rejected") {
          throw invalidFileResponse()
        }
        const { blob, mime } = await readBoundedBinaryBlob(
          response,
          [XLSX_MIME],
          isCancelled
        )
        const filename = parseSafeDispositionFilename(
          response.headers.get("Content-Disposition"),
          "feedback-koreksi.xlsx"
        )
        return {
          status: 422,
          kind: "file",
          blob,
          mime,
          filename,
          value: null,
          articleCount: null,
          editableCount: null,
          operatorCount: null,
          partCount: null,
          legacyExportId: null,
        }
      }

      if (route === "export") {
        if (response.status !== 201) throw await toSessionError(response)
        const articleCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Count")
        )
        const editableCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Editable-Count")
        )
        const operatorCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Operator-Count")
        )
        const partCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Part-Count")
        )
        const { blob, mime } = await readBoundedBinaryBlob(
          response,
          [XLSX_MIME, ZIP_MIME],
          isCancelled
        )
        const fallbackName =
          mime === ZIP_MIME ? "feedback-toko.zip" : "feedback-toko.xlsx"
        const filename = parseSafeDispositionFilename(
          response.headers.get("Content-Disposition"),
          fallbackName
        )
        return {
          status: 201,
          kind: "file",
          blob,
          mime,
          filename,
          value: null,
          articleCount,
          editableCount,
          operatorCount,
          partCount,
          legacyExportId: null,
        }
      }

      if (route === "correction") {
        if (response.status !== 200) throw await toSessionError(response)
        const articleCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Count")
        )
        const editableCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Editable-Count")
        )
        const operatorCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Operator-Count")
        )
        const partCount = parseNonNegativeIntHeader(
          response.headers.get("X-Export-Part-Count")
        )
        const { blob, mime } = await readBoundedBinaryBlob(
          response,
          [XLSX_MIME, ZIP_MIME],
          isCancelled
        )
        const fallbackName =
          mime === ZIP_MIME
            ? "feedback-lanjutan.zip"
            : "feedback-lanjutan.xlsx"
        const filename = parseSafeDispositionFilename(
          response.headers.get("Content-Disposition"),
          fallbackName
        )
        return {
          status: 200,
          kind: "file",
          blob,
          mime,
          filename,
          value: null,
          articleCount,
          editableCount,
          operatorCount,
          partCount,
          legacyExportId: null,
        }
      }

      // validate (200), confirm (200), status (200) -> JSON
      if (response.status !== 200) throw await toSessionError(response)
      const respContentType = response.headers.get("Content-Type") ?? ""
      if (!respContentType.includes("application/json")) {
        throw invalidFileResponse()
      }
      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw invalidFileResponse()
      }
      if (isCancelled()) throw createAbortError()
      return {
        status: 200,
        kind: "json",
        blob: null,
        mime: null,
        filename: null,
        value: payload,
        articleCount: null,
        editableCount: null,
        operatorCount: null,
        partCount: null,
        legacyExportId: null,
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener("abort", abort)
    }
  }

  async function sourceImportPreview(
    file: Blob,
    onUploadPercent: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!(file instanceof Blob) || file.size <= 0 || typeof onUploadPercent !== "function") {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    const token = readToken()
    if (!token) {
      throw new SessionError("SESSION_INVALID", 401, "Sesi tidak valid.")
    }
    if (signal?.aborted) throw createAbortError()

    const myGeneration = generation
    const isCancelled = () => Boolean(signal?.aborted) || myGeneration !== generation

    return new Promise<unknown>((resolve, reject) => {
      let settled = false
      const xhr = new xhrImpl()
      const finish = (callback: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        callback()
      }
      const onAbort = () => {
        xhr.abort()
        finish(() => reject(createAbortError()))
      }
      const timer = setTimeout(() => {
        // Settle TIMEOUT first: xhr.abort() synchronously fires the abort listener,
        // which would otherwise win the race and surface a bare AbortError.
        finish(() =>
          reject(
            new SessionError(
              "TIMEOUT",
              0,
              "Permintaan preview melewati batas waktu. Periksa hasil sebelum mencoba lagi."
            )
          )
        )
        xhr.abort()
      }, uploadTimeoutMs)

      xhr.upload.addEventListener("progress", (event) => {
        if (settled || isCancelled()) return
        if (!event.lengthComputable) return
        if (!Number.isFinite(event.total) || event.total <= 0) return
        const percent = Math.round((event.loaded / event.total) * 100)
        onUploadPercent(Math.min(100, Math.max(0, percent)))
      })

      xhr.addEventListener("load", () => {
        finish(() => {
          if (isCancelled()) {
            reject(createAbortError())
            return
          }
          if (xhr.status === 401 || xhr.status === 403) {
            clear()
            reject(
              new SessionError(
                "SESSION_INVALID",
                xhr.status,
                "Sesi tidak valid atau akses ditolak."
              )
            )
            return
          }
          if (xhr.status < 200 || xhr.status >= 300) {
            reject(sourceErrorFromXhr(xhr))
            return
          }
          const contentType = xhr.getResponseHeader("Content-Type") ?? ""
          if (!contentType.includes("application/json")) {
            reject(
              new SessionError(
                "INVALID_RESPONSE",
                502,
                "Respons preview sumber tidak valid."
              )
            )
            return
          }
          try {
            resolve(JSON.parse(xhr.responseText) as unknown)
          } catch {
            reject(
              new SessionError(
                "INVALID_RESPONSE",
                502,
                "Respons preview sumber tidak valid."
              )
            )
          }
        })
      })

      xhr.addEventListener("error", () => {
        finish(() => {
          if (isCancelled()) {
            reject(createAbortError())
            return
          }
          reject(
            new SessionError(
              "NETWORK_ERROR",
              0,
              "Tidak dapat terhubung ke layanan. Periksa koneksi lalu coba lagi."
            )
          )
        })
      })

      xhr.addEventListener("abort", () => {
        finish(() => reject(createAbortError()))
      })

      signal?.addEventListener("abort", onAbort, { once: true })

      try {
        xhr.open("POST", `${baseUrl}${SOURCE_IMPORT_PREVIEW_PATH}`)
        xhr.setRequestHeader("Authorization", `Bearer ${token}`)
        xhr.setRequestHeader("Content-Type", typeof File !== "undefined" && file instanceof File && file.name.toLowerCase().endsWith(".csv") ? "text/csv" : XLSX_MIME)
        xhr.send(file)
      } catch {
        finish(() =>
          reject(
            new SessionError(
              "NETWORK_ERROR",
              0,
              "Tidak dapat terhubung ke layanan. Periksa koneksi lalu coba lagi."
            )
          )
        )
      }
    })
  }

  async function sourceImportConfirm(
    previewId: string,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!UUID_PATTERN.test(previewId)) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    return authorizedRequest(
      SOURCE_IMPORT_CONFIRM_PATH,
      { method: "POST", body: JSON.stringify({ previewId: previewId.toLowerCase() }) },
      {
        timeout:
          "Hasil simpan data sumber belum terkonfirmasi karena koneksi melewati batas waktu. Periksa status operasi sebelum mencoba lagi.",
        network:
          "Hasil simpan data sumber belum terkonfirmasi karena gangguan jaringan. Periksa status operasi sebelum mencoba lagi.",
        invalidJson: "Respons simpan data sumber tidak valid.",
      },
      signal
    )
  }

  async function sourceImportStatus(
    previewId: string,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!UUID_PATTERN.test(previewId)) {
      throw new SessionError("INVALID_REQUEST", 400, "Permintaan tidak valid.")
    }
    return authorizedRequest(
      `/source-import/operations/${previewId.toLowerCase()}/status`,
      { method: "GET" },
      {
        timeout: "Pemeriksaan status operasi melewati batas waktu.",
        invalidJson: "Respons status operasi tidak valid.",
      },
      signal
    )
  }

  return {
    login,
    restore,
    logout,
    clear,
    get,
    post,
    feedbackFile,
    feedbackFileStatus,
    progressiveFeedbackFile,
    sourceImportPreview,
    sourceImportConfirm,
    sourceImportStatus,
  }
}
