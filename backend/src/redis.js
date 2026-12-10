import { createHash } from 'node:crypto'
import { createClient } from 'redis'
import { fault } from './errors.js'

const LIMITER_SCRIPT = [
  "local count = redis.call('INCR', KEYS[1])",
  'if count == 1 then',
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])",
  'end',
  "return {count, redis.call('PTTL', KEYS[1])}",
].join('\n')

const WRITER_RELEASE_SCRIPT = [
  "if redis.call('GET', KEYS[1]) == ARGV[1] then",
  "  return redis.call('DEL', KEYS[1])",
  'end',
  'return 0',
].join('\n')

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function serviceUnavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0
}

function isSession(value) {
  return value !== null && typeof value === 'object'
    && typeof value.accountId === 'string' && value.accountId !== ''
    && typeof value.roleId === 'string' && value.roleId !== ''
    && typeof value.storeCode === 'string' && value.storeCode !== ''
    && Number.isSafeInteger(value.issuedAt) && Number.isSafeInteger(value.expiresAt)
    && value.expiresAt > value.issuedAt
}

function serializeSession(session) {
  return JSON.stringify({
    accountId: session.accountId,
    roleId: session.roleId,
    storeCode: session.storeCode,
    issuedAt: session.issuedAt,
    expiresAt: session.expiresAt,
  })
}

export function createRedisClient({ url, timeoutMs = 5000 }) {
  if (typeof url !== 'string' || url === '') throw serviceUnavailable()
  if (!isPositiveInt(timeoutMs)) throw serviceUnavailable()

  return createClient({
    url,
    disableOfflineQueue: true,
    socket: {
      connectTimeout: timeoutMs,
    },
    commandOptions: {
      timeout: timeoutMs,
    },
  })
}

export function createRedisServices({ client, namespace, now = Date.now }) {
  if (!client || typeof client !== 'object') throw serviceUnavailable()
  if (typeof namespace !== 'string' || namespace.trim() === '') throw serviceUnavailable()

  function sessionKey(token) {
    return `${namespace}:session:${sha256Hex(token)}`
  }

  function limitKey(bucket, key) {
    return `${namespace}:limit:${bucket}:${sha256Hex(key)}`
  }

  function writerKey() {
    return `${namespace}:feedback-writer`
  }

  function cacheKey(name) {
    return `${namespace}:cache:${name}`
  }

  const sessions = {
    async create(token, session) {
      if (typeof token !== 'string' || token === '' || !isSession(session)) {
        throw serviceUnavailable()
      }
      if (session.expiresAt <= now()) {
        throw serviceUnavailable()
      }

      let result
      try {
        result = await client.set(sessionKey(token), serializeSession(session), {
          condition: 'NX',
          expiration: { type: 'PXAT', value: session.expiresAt },
        })
      } catch {
        throw serviceUnavailable()
      }

      if (result !== 'OK') {
        throw serviceUnavailable()
      }
    },

    async get(token) {
      if (typeof token !== 'string' || token === '') return null

      let raw
      try {
        raw = await client.get(sessionKey(token))
      } catch {
        throw serviceUnavailable()
      }

      if (raw === null) return null
      if (typeof raw !== 'string') throw serviceUnavailable()

      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw serviceUnavailable()
      }

      if (!isSession(parsed)) throw serviceUnavailable()

      return {
        accountId: parsed.accountId,
        roleId: parsed.roleId,
        storeCode: parsed.storeCode,
        issuedAt: parsed.issuedAt,
        expiresAt: parsed.expiresAt,
      }
    },

    async delete(token) {
      if (typeof token !== 'string' || token === '') return

      try {
        await client.del(sessionKey(token))
      } catch {
        throw serviceUnavailable()
      }
    },
  }

  const limiter = {
    async consume({ bucket, key, limit, windowSeconds }) {
      if (
        typeof bucket !== 'string' || bucket === ''
        || typeof key !== 'string' || key === ''
        || !isPositiveInt(limit)
        || !isPositiveInt(windowSeconds)
      ) {
        throw serviceUnavailable()
      }

      let reply
      try {
        reply = await client.eval(LIMITER_SCRIPT, {
          keys: [limitKey(bucket, key)],
          arguments: [String(windowSeconds * 1000)],
        })
      } catch {
        throw serviceUnavailable()
      }

      if (!Array.isArray(reply) || reply.length !== 2) {
        throw serviceUnavailable()
      }

      const count = Number(reply[0])
      const ttlMs = Number(reply[1])
      if (!Number.isFinite(count) || count < 1 || !Number.isFinite(ttlMs) || ttlMs <= 0) {
        throw serviceUnavailable()
      }

      return {
        allowed: count <= limit,
        retryAfter: Math.max(1, Math.ceil(ttlMs / 1000)),
      }
    },
  }

  // ponytail: global gate serializes low-volume Sheets writes; replace only with approved durable writer queue and fencing.
  const writers = {
    async owner() {
      let raw
      try {
        raw = await client.get(writerKey())
      } catch {
        throw serviceUnavailable()
      }

      if (raw === null || raw === undefined) return null
      if (typeof raw !== 'string' || raw.trim() === '') throw serviceUnavailable()
      return raw
    },

    async acquire(operationId) {
      if (typeof operationId !== 'string' || operationId.trim() === '') {
        throw serviceUnavailable()
      }

      let result
      try {
        result = await client.set(writerKey(), operationId, { condition: 'NX' })
      } catch {
        throw serviceUnavailable()
      }

      if (result === 'OK') return true
      if (result === null) return false
      throw serviceUnavailable()
    },

    async release(operationId) {
      if (typeof operationId !== 'string' || operationId.trim() === '') {
        throw serviceUnavailable()
      }

      let reply
      try {
        reply = await client.eval(WRITER_RELEASE_SCRIPT, {
          keys: [writerKey()],
          arguments: [operationId],
        })
      } catch {
        throw serviceUnavailable()
      }

      const deleted = Number(reply)
      if (deleted === 1) return true
      if (deleted === 0) return false
      throw serviceUnavailable()
    },
  }

  const cache = {
    async get(name) {
      if (typeof name !== 'string' || name === '') return null

      let raw
      try {
        raw = await client.get(cacheKey(name))
      } catch {
        return null
      }

      if (typeof raw !== 'string') return null

      try {
        return JSON.parse(raw)
      } catch {
        return null
      }
    },

    async set(name, value, ttlSeconds) {
      if (typeof name !== 'string' || name === '' || !isPositiveInt(ttlSeconds)) {
        return
      }

      try {
        await client.set(cacheKey(name), JSON.stringify(value), {
          expiration: { type: 'EX', value: ttlSeconds },
        })
      } catch {
        // Cache write failure is non-fatal; next read falls back to source.
      }
    },

    async delete(name) {
      if (typeof name !== 'string' || name === '') return

      try {
        await client.del(cacheKey(name))
      } catch {
        // Cache invalidation failure is non-fatal; short TTL bounds staleness.
      }
    },
  }

  return { sessions, limiter, writers, cache }
}
