import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRedisClient, createRedisServices } from '../src/redis.js'

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function makeFakeRedisClient() {
  const store = new Map()
  const calls = []

  return {
    store,
    calls,
    async set(key, value, options) {
      calls.push({ cmd: 'set', key, value, options })
      if (options?.condition === 'NX' && store.has(key)) return null
      store.set(key, { value, expiresAt: options?.expiration?.value ?? null })
      return 'OK'
    },
    async get(key) {
      calls.push({ cmd: 'get', key })
      const entry = store.get(key)
      return entry ? entry.value : null
    },
    async del(key) {
      calls.push({ cmd: 'del', key })
      return store.delete(key) ? 1 : 0
    },
    async eval(script, options) {
      calls.push({ cmd: 'eval', script, options })
      const key = options.keys[0]
      const windowMs = Number(options.arguments[0])
      const existing = store.get(key)
      if (!existing) {
        store.set(key, { count: 1, ttlMs: windowMs })
        return [1, windowMs]
      }
      existing.count += 1
      return [existing.count, existing.ttlMs]
    },
  }
}

function sampleSession(overrides = {}) {
  return {
    accountId: 'u-a',
    roleId: 'r-store',
    storeCode: 'A492',
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_060_000,
    ...overrides,
  }
}

test('createRedisServices menyimpan sesi dengan key hash, NX, PXAT dan tanpa token mentah', async () => {
  const client = makeFakeRedisClient()
  const { sessions } = createRedisServices({
    client,
    namespace: 'bucket-list:test',
    now: () => 1_800_000_000_000,
  })
  const token = 'opaque-secret-token-value'
  const session = sampleSession()

  const result = await sessions.create(token, { ...session, password: 'do-not-store', token })
  assert.equal(result, undefined)

  const expectedKey = `bucket-list:test:session:${sha256Hex(token)}`
  assert.equal(client.store.has(expectedKey), true)
  assert.equal(client.calls[0].cmd, 'set')
  assert.equal(client.calls[0].key, expectedKey)
  assert.deepEqual(client.calls[0].options, {
    condition: 'NX',
    expiration: { type: 'PXAT', value: session.expiresAt },
  })
  assert.equal(client.calls[0].value.includes(token), false)
  assert.equal(client.calls[0].value.includes('do-not-store'), false)
  assert.deepEqual(JSON.parse(client.calls[0].value), session)

  const loaded = await sessions.get(token)
  assert.deepEqual(loaded, session)
  assert.equal(client.calls[1].cmd, 'get')
  assert.equal(client.calls[1].key, expectedKey)

  await sessions.delete(token)
  assert.equal(await sessions.get(token), null)
})

test('namespace berbeda terisolasi untuk token yang sama', async () => {
  const client = makeFakeRedisClient()
  const nsA = createRedisServices({ client, namespace: 'bucket-list:a', now: () => 1_800_000_000_000 })
  const nsB = createRedisServices({ client, namespace: 'bucket-list:b', now: () => 1_800_000_000_000 })
  const token = 'shared-token-value'

  await nsA.sessions.create(token, sampleSession())
  assert.equal(await nsB.sessions.get(token), null)
  assert.equal((await nsA.sessions.get(token)).accountId, 'u-a')
})

test('collision SET NX menolak 503 dan tidak menimpa sesi existing', async () => {
  const client = makeFakeRedisClient()
  const { sessions } = createRedisServices({
    client,
    namespace: 'bucket-list:test',
    now: () => 1_800_000_000_000,
  })
  const token = 'colliding-token'
  await sessions.create(token, sampleSession({ accountId: 'u-a' }))

  await assert.rejects(
    sessions.create(token, sampleSession({ accountId: 'u-b' })),
    { code: 'SERVICE_UNAVAILABLE' },
  )
  assert.equal((await sessions.get(token)).accountId, 'u-a')
})

test('sessions.create menolak expiry yang sudah lewat atau sama dengan now', async () => {
  const client = makeFakeRedisClient()
  const { sessions } = createRedisServices({
    client,
    namespace: 'bucket-list:test',
    now: () => 1_800_000_060_000,
  })

  await assert.rejects(
    sessions.create('token-expired', sampleSession({ expiresAt: 1_800_000_060_000 })),
    { code: 'SERVICE_UNAVAILABLE' },
  )
  assert.equal(client.calls.length, 0)
})

test('sessions.get menolak data corrupt JSON atau shape invalid dengan 503', async () => {
  const client = makeFakeRedisClient()
  const { sessions } = createRedisServices({
    client,
    namespace: 'bucket-list:test',
    now: () => 1_800_000_000_000,
  })
  const badJsonToken = 'bad-json'
  const badShapeToken = 'bad-shape'
  client.store.set(`bucket-list:test:session:${sha256Hex(badJsonToken)}`, { value: '{broken' })
  client.store.set(`bucket-list:test:session:${sha256Hex(badShapeToken)}`, { value: JSON.stringify({ accountId: 'u-a' }) })

  await assert.rejects(sessions.get(badJsonToken), { code: 'SERVICE_UNAVAILABLE' })
  await assert.rejects(sessions.get(badShapeToken), { code: 'SERVICE_UNAVAILABLE' })
})

test('limiter.consume menjalankan Lua atomik dengan key hash dan menghitung retryAfter', async () => {
  const client = makeFakeRedisClient()
  const { limiter } = createRedisServices({
    client,
    namespace: 'bucket-list:test',
  })

  const first = await limiter.consume({ bucket: 'login-ip', key: '192.0.2.10', limit: 2, windowSeconds: 60 })
  const second = await limiter.consume({ bucket: 'login-ip', key: '192.0.2.10', limit: 2, windowSeconds: 60 })
  const third = await limiter.consume({ bucket: 'login-ip', key: '192.0.2.10', limit: 2, windowSeconds: 60 })

  assert.deepEqual(first, { allowed: true, retryAfter: 60 })
  assert.deepEqual(second, { allowed: true, retryAfter: 60 })
  assert.deepEqual(third, { allowed: false, retryAfter: 60 })

  const expectedKey = `bucket-list:test:limit:login-ip:${sha256Hex('192.0.2.10')}`
  assert.equal(client.calls[0].cmd, 'eval')
  assert.deepEqual(client.calls[0].options, {
    keys: [expectedKey],
    arguments: ['60000'],
  })
  assert.equal(client.calls[0].options.keys[0].includes('192.0.2.10'), false)
})

test('limiter.consume menolak TTL <= 0 dengan 503 agar tidak membuat limiter permanen', async () => {
  const client = makeFakeRedisClient()
  client.eval = async () => [1, -1]
  const { limiter } = createRedisServices({ client, namespace: 'bucket-list:test' })

  await assert.rejects(
    limiter.consume({ bucket: 'login-ip', key: '192.0.2.10', limit: 5, windowSeconds: 60 }),
    { code: 'SERVICE_UNAVAILABLE' },
  )
})

test('error Redis disanitasi menjadi 503 tanpa membocorkan URL atau detail internal', async () => {
  const secretError = new Error('Connection failed redis://user:super-secret@redis.internal:6379')
  const failingClient = {
    async set() { throw secretError },
    async get() { throw secretError },
    async del() { throw secretError },
    async eval() { throw secretError },
  }
  const { sessions, limiter } = createRedisServices({
    client: failingClient,
    namespace: 'bucket-list:test',
    now: () => 1_800_000_000_000,
  })

  for (const op of [
    () => sessions.create('tok', sampleSession()),
    () => sessions.get('tok'),
    () => sessions.delete('tok'),
    () => limiter.consume({ bucket: 'login-ip', key: '1.2.3.4', limit: 5, windowSeconds: 60 }),
  ]) {
    await assert.rejects(op, error =>
      error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('super-secret'))
  }
})

test('createRedisClient membentuk client tanpa koneksi otomatis saat dibuat', () => {
  const client = createRedisClient({
    url: 'redis://127.0.0.1:6379',
    timeoutMs: 2500,
  })
  assert.equal(client.isOpen, false)
  assert.equal(typeof client.connect, 'function')
  assert.equal(typeof client.close, 'function')
})
