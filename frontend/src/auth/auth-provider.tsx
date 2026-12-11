import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  createSessionClient,
  SessionError,
  type FeedbackFileResponse,
  type Identity,
  type ProgressiveFeedbackFileResponse,
  type SessionClient,
  type StoragePort,
  type User,
} from "./session"

export type AuthStatus =
  | "restoring"
  | "anonymous"
  | "authenticated"
  | "unavailable"

export type AuthContextValue = {
  status: AuthStatus
  user: User | null
  error: string | null
  retryAfterSeconds: number | null
  login: (nik: string, password: string) => Promise<void>
  logout: () => Promise<void>
  retryRestore: () => Promise<void>
  get: (path: string, signal?: AbortSignal) => Promise<unknown>
  post: (path: string, body: unknown, signal?: AbortSignal) => Promise<unknown>
  feedbackFile: (
    path: string,
    body: unknown | Blob,
    signal?: AbortSignal
  ) => Promise<FeedbackFileResponse>
  feedbackFileStatus: (exportId: string, signal?: AbortSignal) => Promise<unknown>
  progressiveFeedbackFile: (
    path: string,
    method: "GET" | "POST",
    body?: unknown | Blob,
    signal?: AbortSignal
  ) => Promise<ProgressiveFeedbackFileResponse>
  sourceImportPreview: (
    file: Blob,
    onUploadPercent: (percent: number) => void,
    signal?: AbortSignal
  ) => Promise<unknown>
  sourceImportConfirm: (previewId: string, signal?: AbortSignal) => Promise<unknown>
  sourceImportStatus: (previewId: string, signal?: AbortSignal) => Promise<unknown>
}

const AuthContext = createContext<AuthContextValue | null>(null)

function getBrowserSessionStorage(): StoragePort | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function initClient(): { client: SessionClient | null; configError: string | null } {
  const baseUrl = import.meta.env.VITE_API_BASE_URL
  if (typeof baseUrl !== "string" || baseUrl.trim() === "") {
    return {
      client: null,
      configError: "Konfigurasi alamat API belum tersedia.",
    }
  }
  try {
    return {
      client: createSessionClient({
        baseUrl: baseUrl.trim(),
        storage: getBrowserSessionStorage(),
      }),
      configError: null,
    }
  } catch (error) {
    return {
      client: null,
      configError:
        error instanceof SessionError
          ? error.message
          : "Konfigurasi alamat API tidak valid.",
    }
  }
}

function describeError(error: unknown, fallback: string): {
  message: string
  retryAfterSeconds: number | null
} {
  if (error instanceof SessionError) {
    return {
      message: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
    }
  }
  return { message: fallback, retryAfterSeconds: null }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [{ client, configError }] = useState(initClient)
  const [status, setStatus] = useState<AuthStatus>(() =>
    client ? "restoring" : "unavailable"
  )
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [error, setError] = useState<string | null>(configError)
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null)

  const opRef = useRef(0)

  const runRestore = useCallback(async () => {
    if (!client) {
      setStatus("unavailable")
      setIdentity(null)
      setError(configError ?? "Layanan sementara tidak tersedia.")
      setRetryAfterSeconds(null)
      return
    }

    const opId = ++opRef.current
    setStatus("restoring")
    setError(null)
    setRetryAfterSeconds(null)

    try {
      const restored = await client.restore()
      if (opId !== opRef.current) return
      if (restored) {
        setIdentity(restored)
        setStatus("authenticated")
      } else {
        setIdentity(null)
        setStatus("anonymous")
      }
    } catch (err) {
      if (opId !== opRef.current) return
      if (err instanceof Error && err.name === "AbortError") return
      const parsed = describeError(err, "Layanan sementara tidak tersedia.")
      setIdentity(null)
      setStatus("unavailable")
      setError(parsed.message)
      setRetryAfterSeconds(parsed.retryAfterSeconds)
    }
  }, [client, configError])

  useEffect(() => {
    if (!client) return
    const opId = ++opRef.current

    void (async () => {
      try {
        const restored = await client.restore()
        if (opId !== opRef.current) return
        if (restored) {
          setIdentity(restored)
          setStatus("authenticated")
        } else {
          setIdentity(null)
          setStatus("anonymous")
        }
      } catch (err) {
        if (opId !== opRef.current) return
        if (err instanceof Error && err.name === "AbortError") return
        const parsed = describeError(err, "Layanan sementara tidak tersedia.")
        setIdentity(null)
        setStatus("unavailable")
        setError(parsed.message)
        setRetryAfterSeconds(parsed.retryAfterSeconds)
      }
    })()

    return () => {
      opRef.current += 1
    }
  }, [client])

  useEffect(() => {
    if (status !== "authenticated" || !identity || !client) return
    const delayMs = Math.max(0, identity.expiresAt - Date.now())
    const timer = window.setTimeout(() => {
      opRef.current += 1
      client.clear()
      setIdentity(null)
      setStatus("anonymous")
      setError("Sesi Anda telah berakhir. Silakan login kembali.")
      setRetryAfterSeconds(null)
    }, delayMs)

    return () => {
      window.clearTimeout(timer)
    }
  }, [status, identity, client])

  const login = useCallback(
    async (nik: string, password: string) => {
      if (!client) {
        setStatus("unavailable")
        setError(configError ?? "Layanan sementara tidak tersedia.")
        throw new SessionError("INVALID_CONFIG", 0, configError ?? "Layanan sementara tidak tersedia.")
      }

      const opId = ++opRef.current
      setError(null)
      setRetryAfterSeconds(null)

      try {
        const nextIdentity = await client.login(nik, password)
        if (opId !== opRef.current) return
        setIdentity(nextIdentity)
        setStatus("authenticated")
      } catch (err) {
        if (opId !== opRef.current) return
        if (err instanceof Error && err.name === "AbortError") return
        const parsed = describeError(err, "Login gagal. Silakan coba lagi.")
        setIdentity(null)
        setStatus("anonymous")
        setError(parsed.message)
        setRetryAfterSeconds(parsed.retryAfterSeconds)
        throw err
      }
    },
    [client, configError]
  )

  const logout = useCallback(async () => {
    opRef.current += 1
    setIdentity(null)
    setStatus("anonymous")
    setError(null)
    setRetryAfterSeconds(null)

    if (!client) return

    try {
      await client.logout()
    } catch {
      setError(
        "Sesi lokal telah dihapus, tetapi server belum mengonfirmasi pencabutan sesi. Sesi di server mungkin bertahan sampai masa berlaku habis."
      )
      setRetryAfterSeconds(null)
    }
  }, [client])

  const handleAuthFailure = useCallback(
    (err: unknown, opId: number) => {
      if (
        !client ||
        !(err instanceof SessionError) ||
        (err.status !== 401 && err.status !== 403) ||
        opId !== opRef.current
      ) {
        return
      }
      opRef.current += 1
      client.clear()
      setIdentity(null)
      setStatus("anonymous")
      setError("Sesi Anda telah berakhir. Silakan login kembali.")
      setRetryAfterSeconds(null)
    },
    [client]
  )

  const requireClient = useCallback((): SessionClient => {
    if (!client) {
      throw new SessionError(
        "INVALID_CONFIG",
        0,
        configError ?? "Layanan sementara tidak tersedia."
      )
    }
    return client
  }, [client, configError])

  const get = useCallback(
    async (path: string, signal?: AbortSignal): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.get(path, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const post = useCallback(
    async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.post(path, body, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const feedbackFile = useCallback(
    async (
      path: string,
      body: unknown | Blob,
      signal?: AbortSignal
    ): Promise<FeedbackFileResponse> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.feedbackFile(path, body, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const feedbackFileStatus = useCallback(
    async (exportId: string, signal?: AbortSignal): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.feedbackFileStatus(exportId, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const progressiveFeedbackFile = useCallback(
    async (
      path: string,
      method: "GET" | "POST",
      body?: unknown | Blob,
      signal?: AbortSignal
    ): Promise<ProgressiveFeedbackFileResponse> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.progressiveFeedbackFile(path, method, body, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const sourceImportPreview = useCallback(
    async (
      file: Blob,
      onUploadPercent: (percent: number) => void,
      signal?: AbortSignal
    ): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.sourceImportPreview(file, onUploadPercent, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const sourceImportConfirm = useCallback(
    async (previewId: string, signal?: AbortSignal): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.sourceImportConfirm(previewId, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const sourceImportStatus = useCallback(
    async (previewId: string, signal?: AbortSignal): Promise<unknown> => {
      const activeClient = requireClient()
      const opId = opRef.current
      try {
        return await activeClient.sourceImportStatus(previewId, signal)
      } catch (err) {
        handleAuthFailure(err, opId)
        throw err
      }
    },
    [requireClient, handleAuthFailure]
  )

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: status === "authenticated" ? (identity?.user ?? null) : null,
      error,
      retryAfterSeconds,
      login,
      logout,
      retryRestore: runRestore,
      get,
      post,
      feedbackFile,
      feedbackFileStatus,
      progressiveFeedbackFile,
      sourceImportPreview,
      sourceImportConfirm,
      sourceImportStatus,
    }),
    [
      status,
      identity,
      error,
      retryAfterSeconds,
      login,
      logout,
      runRestore,
      get,
      post,
      feedbackFile,
      feedbackFileStatus,
      progressiveFeedbackFile,
      sourceImportPreview,
      sourceImportConfirm,
      sourceImportStatus,
    ]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) {
    throw new Error("useAuth harus digunakan di dalam AuthProvider.")
  }
  return ctx
}
