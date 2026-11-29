import { isIP } from 'node:net'

const INTEGER_PATTERN = /^[0-9]+$/
const NODE_ENVS = new Set(['development', 'test', 'production'])
const NAMESPACE_PREFIX = 'bucket-list:'

function invalid(field) {
  return new Error(`Konfigurasi ${field} tidak valid.`)
}

function readText(env, field) {
  const value = env[field]
  if (typeof value !== 'string' || value.trim() === '') throw invalid(field)
  return value
}

function readTrimmedText(env, field) {
  return readText(env, field).trim()
}

function readInteger(env, field, { max } = {}) {
  const raw = env[field]
  if (typeof raw !== 'string' || !INTEGER_PATTERN.test(raw)) throw invalid(field)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid(field)
  if (max !== undefined && value > max) throw invalid(field)
  return value
}

function readNodeEnv(env) {
  const nodeEnv = readTrimmedText(env, 'NODE_ENV')
  if (!NODE_ENVS.has(nodeEnv)) throw invalid('NODE_ENV')
  return nodeEnv
}

function readOrigins(env, nodeEnv) {
  const raw = readText(env, 'CORS_ORIGINS')
  const origins = raw.split(',').map(value => value.trim())
  if (origins.some(value => value === '')) throw invalid('CORS_ORIGINS')

  for (const origin of origins) {
    let url
    try {
      url = new URL(origin)
    } catch {
      throw invalid('CORS_ORIGINS')
    }
    if (url.origin !== origin) throw invalid('CORS_ORIGINS')
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('CORS_ORIGINS')
    if (nodeEnv === 'production' && url.protocol !== 'https:') throw invalid('CORS_ORIGINS')
  }

  if (new Set(origins).size !== origins.length) throw invalid('CORS_ORIGINS')
  return origins
}

function isProxyEntry(entry) {
  const [address, prefix, ...rest] = entry.split('/')
  if (rest.length > 0 || isIP(address) === 0) return false
  if (prefix === undefined) return true
  if (!INTEGER_PATTERN.test(prefix)) return false
  const prefixLength = Number(prefix)
  const maxPrefix = isIP(address) === 6 ? 128 : 32
  return prefixLength <= maxPrefix
}

function readTrustProxy(env) {
  const raw = env.TRUST_PROXY
  if (raw === undefined || raw.trim() === '') return false
  const value = raw.trim()
  if (value === 'false') return false
  if (value === 'true') throw invalid('TRUST_PROXY')

  const proxies = value.split(',').map(entry => entry.trim())
  if (proxies.some(entry => entry === '' || !isProxyEntry(entry))) throw invalid('TRUST_PROXY')
  return proxies
}

function readRedisUrl(env, nodeEnv) {
  const internalFlag = env.REDIS_ALLOW_INSECURE_INTERNAL ?? 'false'
  if (internalFlag !== 'true' && internalFlag !== 'false') {
    throw invalid('REDIS_ALLOW_INSECURE_INTERNAL')
  }
  const redisUrl = readText(env, 'REDIS_URL')
  let url
  try {
    url = new URL(redisUrl)
  } catch {
    throw invalid('REDIS_URL')
  }
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') throw invalid('REDIS_URL')
  if (!url.hostname) throw invalid('REDIS_URL')
  if (nodeEnv === 'production' && url.protocol !== 'rediss:' && internalFlag !== 'true') {
    throw invalid('REDIS_URL')
  }
  return redisUrl
}

function readNamespace(env) {
  const namespace = readTrimmedText(env, 'REDIS_NAMESPACE')
  if (!namespace.startsWith(NAMESPACE_PREFIX) || namespace === NAMESPACE_PREFIX) {
    throw invalid('REDIS_NAMESPACE')
  }
  if (/\s/.test(namespace)) throw invalid('REDIS_NAMESPACE')
  return namespace
}

export function readConfig(env) {
  const nodeEnv = readNodeEnv(env)
  const host = readTrimmedText(env, 'HOST')
  const port = readInteger(env, 'PORT', { max: 65535 })
  const corsOrigins = readOrigins(env, nodeEnv)
  const trustProxy = readTrustProxy(env)
  const redisUrl = readRedisUrl(env, nodeEnv)
  const namespace = readNamespace(env)

  const googleEmail = readText(env, 'GOOGLE_SERVICE_ACCOUNT_EMAIL')
  const googlePrivateKey = readText(env, 'GOOGLE_PRIVATE_KEY')
  const authSpreadsheetId = readText(env, 'GOOGLE_AUTH_SPREADSHEET_ID')

  const sheetNames = {
    user: readText(env, 'GOOGLE_USER_SHEET_NAME'),
    role: readText(env, 'GOOGLE_ROLE_SHEET_NAME'),
    store: readText(env, 'GOOGLE_STORE_SHEET_NAME'),
  }
  if (new Set(Object.values(sheetNames)).size !== 3) {
    throw invalid('GOOGLE_USER_SHEET_NAME,GOOGLE_ROLE_SHEET_NAME,GOOGLE_STORE_SHEET_NAME')
  }

  const bucketSpreadsheetId = readText(env, 'GOOGLE_BUCKETLIST_SPREADSHEET_ID')
  const bucketSheetNames = {
    data: readText(env, 'GOOGLE_BUCKET_DATA_SHEET_NAME'),
    input: readText(env, 'GOOGLE_BUCKET_INPUT_SHEET_NAME'),
    tp: readText(env, 'GOOGLE_BUCKET_TP_SHEET_NAME'),
    reason: readText(env, 'GOOGLE_BUCKET_REASON_SHEET_NAME'),
    audit: readText(env, 'GOOGLE_BUCKET_AUDIT_SHEET_NAME'),
  }
  if (new Set(Object.values(bucketSheetNames)).size !== 5) {
    throw invalid(
      'GOOGLE_BUCKET_DATA_SHEET_NAME,GOOGLE_BUCKET_INPUT_SHEET_NAME,GOOGLE_BUCKET_TP_SHEET_NAME,GOOGLE_BUCKET_REASON_SHEET_NAME,GOOGLE_BUCKET_AUDIT_SHEET_NAME',
    )
  }

  const businessTimezone = readTrimmedText(env, 'BUSINESS_TIMEZONE')
  try {
    new Intl.DateTimeFormat('en', { timeZone: businessTimezone }).format(0)
  } catch {
    throw invalid('BUSINESS_TIMEZONE')
  }

  const sessionTtlSeconds = readInteger(env, 'SESSION_TTL_SECONDS')
  const nikMaxLength = readInteger(env, 'LOGIN_NIK_MAX_LENGTH')
  const passwordMaxLength = readInteger(env, 'LOGIN_PASSWORD_MAX_LENGTH')
  const jsonBodyLimitBytes = readInteger(env, 'JSON_BODY_LIMIT_BYTES')
  const upstreamTimeoutMs = readInteger(env, 'UPSTREAM_TIMEOUT_MS')

  return {
    nodeEnv,
    host,
    port,
    corsOrigins,
    trustProxy,
    redisUrl,
    namespace,
    googleEmail,
    googlePrivateKey,
    authSpreadsheetId,
    bucketSpreadsheetId,
    sheetNames,
    bucketSheetNames,
    businessTimezone,
    sessionTtlSeconds,
    nikMaxLength,
    passwordMaxLength,
    jsonBodyLimitBytes,
    upstreamTimeoutMs,
    limits: {
      loginIp: {
        limit: readInteger(env, 'LOGIN_RATE_LIMIT_IP_MAX'),
        windowSeconds: readInteger(env, 'LOGIN_RATE_LIMIT_WINDOW_SECONDS'),
      },
      loginIdentityIp: {
        limit: readInteger(env, 'LOGIN_RATE_LIMIT_IDENTITY_IP_MAX'),
        windowSeconds: readInteger(env, 'LOGIN_RATE_LIMIT_WINDOW_SECONDS'),
      },
      readAccount: {
        limit: readInteger(env, 'READ_RATE_LIMIT_ACCOUNT_MAX'),
        windowSeconds: readInteger(env, 'READ_RATE_LIMIT_WINDOW_SECONDS'),
      },
      submitAccount: {
        limit: readInteger(env, 'SUBMIT_RATE_LIMIT_ACCOUNT_MAX'),
        windowSeconds: readInteger(env, 'SUBMIT_RATE_LIMIT_WINDOW_SECONDS'),
      },
      submitGroup: {
        limit: readInteger(env, 'SUBMIT_RATE_LIMIT_GROUP_MAX'),
        windowSeconds: readInteger(env, 'SUBMIT_RATE_LIMIT_WINDOW_SECONDS'),
      },
      apiIp: {
        limit: readInteger(env, 'API_RATE_LIMIT_IP_MAX'),
        windowSeconds: readInteger(env, 'API_RATE_LIMIT_WINDOW_SECONDS'),
      },
    },
  }
}
