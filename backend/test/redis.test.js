import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { createAuth } from '../src/auth.js'
import { readConfig } from '../src/config.js'
import { createRedisClient, createRedisServices } from '../src/redis.js'
import { makeEnv, makeMaster } from './helpers.js'

const testRedisUrl = process.env.TEST_REDIS_URL?.trim()
if (!testRedisUrl) {
  throw new Error('TEST_REDIS_URL wajib menunjuk Redis test')
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

test('integrasi Redis nyata: sesi terisolasi, TTL absolut, collision, limiter atomik dan revoke lintas client', async () => {
  const namespace = `bucket-list:test:${randomUUID()}`
  const clientA = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const clientB = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const createdKeys = new Set()

  clientA.on('error', () => {})
  clientB.on('error', () => {})

  await clientA.connect()
  await clientB.connect()

  try {
    const serviceA = createRedisServices({ client: clientA, namespace })
    const serviceB = createRedisServices({ client: clientB, namespace })

    const token = `tok-${randomUUID()}`
    const sessionKey = `${namespace}:session:${sha256Hex(token)}`
    createdKeys.add(sessionKey)

    const now = Date.now()
    const session = {
      accountId: 'u-a',
      roleId: 'r-store',
      storeCode: 'A492',
      issuedAt: now,
      expiresAt: now + 30_000,
    }

    await serviceA.sessions.create(token, session)

    // Collision tidak menimpa sesi existing
    await assert.rejects(
      serviceB.sessions.create(token, { ...session, accountId: 'u-b' }),
      { code: 'SERVICE_UNAVAILABLE' },
    )

    // Lintas client terbaca identik dan TTL absolut tidak diperpanjang
    const ttlBefore = await clientA.pTTL(sessionKey)
    assert.ok(ttlBefore > 0 && ttlBefore <= 30_000)

    await new Promise(resolve => setTimeout(resolve, 60))
    const loadedByB = await serviceB.sessions.get(token)
    assert.deepEqual(loadedByB, session)

    const ttlAfter = await clientB.pTTL(sessionKey)
    assert.ok(ttlAfter > 0 && ttlAfter <= ttlBefore)

    // Revoke lintas client
    await serviceB.sessions.delete(token)
    assert.equal(await serviceA.sessions.get(token), null)

    // Limiter atomik lintas client: limit 2, request ke-3 ditolak, TTL tidak naik
    const subject = `subject-${randomUUID()}`
    const limitKey = `${namespace}:limit:login-ip:${sha256Hex(subject)}`
    createdKeys.add(limitKey)

    const r1 = await serviceA.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r1.allowed, true)
    assert.ok(r1.retryAfter >= 1 && r1.retryAfter <= 30)

    const limitTtl1 = await clientA.pTTL(limitKey)
    assert.ok(limitTtl1 > 0 && limitTtl1 <= 30_000)

    await new Promise(resolve => setTimeout(resolve, 60))
    const r2 = await serviceB.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r2.allowed, true)

    const limitTtl2 = await clientB.pTTL(limitKey)
    assert.ok(limitTtl2 > 0 && limitTtl2 <= limitTtl1)

    const r3 = await serviceA.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r3.allowed, false)
    assert.ok(r3.retryAfter >= 1 && r3.retryAfter <= 30)

    const limitTtl3 = await clientA.pTTL(limitKey)
    assert.ok(limitTtl3 > 0 && limitTtl3 <= limitTtl2)
  } finally {
    const keys = [...createdKeys]
    if (keys.length > 0 && clientA.isOpen) {
      await clientA.del(keys)
    }
    if (clientA.isOpen) await clientA.close()
    if (clientB.isOpen) await clientB.close()
  }
})

test('integrasi dua instance HTTP + Redis: login Store A/B, revoke lintas instance, perubahan role/store mencabut sesi', async () => {
  const namespace = `bucket-list:test:${randomUUID()}`
  const config = readConfig({ ...makeEnv(), REDIS_NAMESPACE: namespace })
  const master = makeMaster()
  const clientA = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const clientB = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const createdKeys = new Set()

  clientA.on('error', () => {})
  clientB.on('error', () => {})

  await clientA.connect()
  await clientB.connect()

  let serverA = null
  let serverB = null

  try {
    const servicesA = createRedisServices({ client: clientA, namespace })
    const servicesB = createRedisServices({ client: clientB, namespace })
    const authA = createAuth({
      loadMaster: async () => master,
      sessions: servicesA.sessions,
      ttlSeconds: 30,
      nikMaxLength: config.nikMaxLength,
      passwordMaxLength: config.passwordMaxLength,
    })
    const authB = createAuth({
      loadMaster: async () => master,
      sessions: servicesB.sessions,
      ttlSeconds: 30,
      nikMaxLength: config.nikMaxLength,
      passwordMaxLength: config.passwordMaxLength,
    })

    const appA = createApp({ config, auth: authA, limiter: servicesA.limiter })
    const appB = createApp({ config, auth: authB, limiter: servicesB.limiter })

    serverA = appA.listen(0, '127.0.0.1')
    serverB = appB.listen(0, '127.0.0.1')
    await Promise.all([once(serverA, 'listening'), once(serverB, 'listening')])

    const baseA = `http://127.0.0.1:${serverA.address().port}`
    const baseB = `http://127.0.0.1:${serverB.address().port}`

    createdKeys.add(`${namespace}:limit:api-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-identity-ip:${sha256Hex(JSON.stringify(['00123', '127.0.0.1']))}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-a')}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-b')}`)

    // Login Store A pada instance A, baca /me pada instance B
    const loginA = await fetch(`${baseA}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00123', password: ' pass ' }),
    })
    assert.equal(loginA.status, 200)
    const bodyA = await loginA.json()
    assert.equal(bodyA.user.storeCode, 'A492')
    createdKeys.add(`${namespace}:session:${sha256Hex(bodyA.token)}`)

    const meB = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(meB.status, 200)
    assert.equal((await meB.json()).user.storeCode, 'A492')

    // Manipulasi token ditolak 401
    const tamperedToken = `${bodyA.token.slice(0, -1)}${bodyA.token.endsWith('a') ? 'b' : 'a'}`
    const tamperedRes = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    })
    assert.equal(tamperedRes.status, 401)

    // Revoke di instance A membuat /me di instance B langsung ditolak 401
    const logoutA = await fetch(`${baseA}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(logoutA.status, 204)

    const meAfterRevoke = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(meAfterRevoke.status, 401)

    // Login Store B pada instance B, ubah store di master -> request berikutnya di instance A ditolak 403 dan sesi dicabut
    const loginB = await fetch(`${baseB}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00123', password: 'other' }),
    })
    assert.equal(loginB.status, 200)
    const bodyB = await loginB.json()
    assert.equal(bodyB.user.storeCode, 'B001')
    createdKeys.add(`${namespace}:session:${sha256Hex(bodyB.token)}`)

    master.accounts[1].storeId = 's-a'
    const meAfterStoreChange = await fetch(`${baseA}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyB.token}` },
    })
    assert.equal(meAfterStoreChange.status, 403)
    assert.equal(await clientA.get(`${namespace}:session:${sha256Hex(bodyB.token)}`), null)
  } finally {
    if (serverA) {
      serverA.closeAllConnections()
      await new Promise(resolve => serverA.close(() => resolve()))
    }
    if (serverB) {
      serverB.closeAllConnections()
      await new Promise(resolve => serverB.close(() => resolve()))
    }
    const keys = [...createdKeys]
    if (keys.length > 0 && clientA.isOpen) {
      await clientA.del(keys)
    }
    if (clientA.isOpen) await clientA.close()
    if (clientB.isOpen) await clientB.close()
  }
})
