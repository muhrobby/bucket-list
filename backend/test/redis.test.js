import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createRedisClient, createRedisServices } from '../src/redis.js'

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
