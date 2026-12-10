import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import express from 'express'
import { createApp } from '../src/app.js'
import { createAuth } from '../src/auth.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { assertStoreScope, createRequireStore, parseBearer } from '../src/guards.js'
import { makeEnv, makeMaster, makeSessions } from './helpers.js'

const EXPOSED_HEADERS = 'Retry-After, Content-Disposition, X-Export-Id, X-Export-Expires-At, X-Export-Count, X-Export-Total-Pending, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result, X-Feedback-Legacy-Export-Id'

async function startServer(t, app) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))))
  return {
    server,
    port: server.address().port,
    base: `http://127.0.0.1:${server.address().port}`,
  }
}

function makeAllowLimiter(recorded = []) {
  return {
    async consume(input) {
      recorded.push(input)
      return { allowed: true, retryAfter: 1 }
    },
  }
}

function assertErrorBody(body, code) {
  assert.deepEqual(Object.keys(body), ['error'])
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message'])
  assert.equal(body.error.code, code)
  assert.equal(typeof body.error.message, 'string')
  assert.ok(body.error.message.length > 0)
  assert.equal('stack' in body.error, false)
}

test('guard membatasi scope Store A pada route probe test-only', async t => {
  const token = 'a'.repeat(43)
  const user = { id: 'u-a', nik: '00123', name: 'PIC A', roleId: 'r-store', storeCode: 'A492', storeName: 'Toko A' }
  const config = readConfig(makeEnv())
  const auth = {
    async login() { return { token, user, expiresAt: 1_800_000_060_000 } },
    async authenticate() { return { user, expiresAt: 1_800_000_060_000 } },
    async logout() {},
  }
  const limiter = makeAllowLimiter()
  const app = createApp({ config, auth, limiter })

  const probe = express()
  probe.get('/test/stores/:code', createRequireStore({ auth, limiter, config }), (req, res, next) => {
    try {
      assertStoreScope(res.locals.principal, req.params.code)
      res.json({ store: res.locals.principal.storeCode })
    } catch (e) { next(e) }
  })
  probe.use((e, _req, res, _next) => { res.status(e.status ?? 500).json({ error: { code: e.code } }) })

  const { base } = await startServer(t, probe)
  const headers = { Authorization: `Bearer ${token}` }
  const allowed = await fetch(`${base}/test/stores/A492`, { headers })
  assert.equal(allowed.status, 200)
  assert.deepEqual(await allowed.json(), { store: 'A492' })

  const denied = await fetch(`${base}/test/stores/B001?store=A492`, { headers })
  assert.equal(denied.status, 404)
  assert.equal(typeof app.listen, 'function')
})

test('siklus login, /me, logout dengan header keamanan dan no-store', async t => {
  const config = readConfig(makeEnv())
  const master = makeMaster()
  const sessions = makeSessions()
  let clock = 1_800_000_000_000
  const auth = createAuth({
    loadMaster: async () => master,
    sessions,
    ttlSeconds: 60,
    now: () => clock,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  const calls = []
  const app = createApp({ config, auth, limiter: makeAllowLimiter(calls) })
  const { base } = await startServer(t, app)

  const rootRes = await fetch(`${base}/`)
  assert.equal(rootRes.status, 200)
  assert.deepEqual(await rootRes.json(), { status: 'ok' })

  const loginRes = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: ' pass ' }),
  })
  assert.equal(loginRes.status, 200)
  assert.equal(loginRes.headers.get('cache-control'), 'no-store')
  assert.equal(loginRes.headers.get('x-powered-by'), null)
  assert.equal(loginRes.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(loginRes.headers.get('x-frame-options'), 'DENY')

  const loginBody = await loginRes.json()
  assert.match(loginBody.token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(loginBody.user.storeCode, 'A492')
  assert.equal('password' in loginBody.user, false)

  const meRes = await fetch(`${base}/api/v1/auth/me`, {
    headers: { Authorization: `bearer ${loginBody.token}` },
  })
  assert.equal(meRes.status, 200)
  assert.equal(meRes.headers.get('cache-control'), 'no-store')
  const meBody = await meRes.json()
  assert.deepEqual(meBody, { user: loginBody.user, expiresAt: loginBody.expiresAt })
  assert.equal('token' in meBody, false)

  const logoutRes = await fetch(`${base}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${loginBody.token}` },
  })
  assert.equal(logoutRes.status, 204)
  assert.equal(logoutRes.headers.get('cache-control'), 'no-store')

  const afterLogout = await fetch(`${base}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${loginBody.token}` },
  })
  assert.equal(afterLogout.status, 401)
  assertErrorBody(await afterLogout.json(), 'SESSION_INVALID')
})

test('validasi login 400 (non-JSON, syntax, field asing, oversize) dan 413 payload terlalu besar', async t => {
  const config = readConfig({ ...makeEnv(), JSON_BODY_LIMIT_BYTES: '64', LOGIN_NIK_MAX_LENGTH: '10' })
  const auth = {
    async login() { throw new Error('should-not-run') },
    async authenticate() { throw new Error('should-not-run') },
    async logout() {},
  }
  const app = createApp({ config, auth, limiter: makeAllowLimiter() })
  const { base } = await startServer(t, app)

  const nonJson = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{"nik":"00123","password":"x"}',
  })
  assert.equal(nonJson.status, 400)
  assert.equal(nonJson.headers.get('cache-control'), 'no-store')
  assertErrorBody(await nonJson.json(), 'INVALID_REQUEST')

  const badJson = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{broken',
  })
  assert.equal(badJson.status, 400)
  assertErrorBody(await badJson.json(), 'INVALID_REQUEST')

  const unknownField = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: 'x', store: 'A492' }),
  })
  assert.equal(unknownField.status, 400)
  assertErrorBody(await unknownField.json(), 'INVALID_REQUEST')

  const tooLongNik = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '1'.repeat(11), password: 'x' }),
  })
  assert.equal(tooLongNik.status, 400)
  assertErrorBody(await tooLongNik.json(), 'INVALID_REQUEST')

  const tooLarge = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: 'x'.repeat(120) }),
  })
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.headers.get('cache-control'), 'no-store')
  assertErrorBody(await tooLarge.json(), 'PAYLOAD_TOO_LARGE')
})

test('parseBearer menolak format invalid, query token, cookie, dan header Authorization duplikat sebelum authenticate', async t => {
  const config = readConfig(makeEnv())
  let authCalls = 0
  const auth = {
    async login() { throw new Error('unused') },
    async authenticate() { authCalls += 1; throw new Error('must-not-be-called') },
    async logout() { authCalls += 1 },
  }
  const app = createApp({ config, auth, limiter: makeAllowLimiter() })
  const { base, port } = await startServer(t, app)
  const validToken = 'a'.repeat(43)

  for (const [path, headers] of [
    ['/api/v1/auth/me', {}],
    [`/api/v1/auth/me?token=${validToken}`, {}],
    [`/api/v1/auth/me?token=${validToken}`, { Authorization: `Bearer ${validToken}` }],
    ['/api/v1/auth/me', { Cookie: `token=${validToken}` }],
    ['/api/v1/auth/me', { Authorization: 'Bearer short' }],
    ['/api/v1/auth/me', { Authorization: `Bearer  ${validToken}` }],
    ['/api/v1/auth/me', { Authorization: `Bearer ${validToken}, Bearer ${validToken}` }],
    ['/api/v1/auth/me', { Authorization: `Basic ${validToken}` }],
  ]) {
    const res = await fetch(`${base}${path}`, { headers })
    assert.equal(res.status, 401)
    assertErrorBody(await res.json(), 'SESSION_INVALID')
  }

  // Duplicate Authorization langsung pada parseBearer (mis. jika proxy meneruskan keduanya)
  assert.throws(
    () => parseBearer({
      rawHeaders: [
        'Authorization', `Bearer ${validToken}`,
        'Authorization', `Bearer ${validToken}`,
      ],
    }),
    { code: 'SESSION_INVALID' },
  )

  // Raw duplicate Authorization headers via node:http.request ditolak sebelum authenticate (400/401)
  const dupStatus = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/v1/auth/me',
      method: 'GET',
      headers: [
        'Authorization', `Bearer ${validToken}`,
        'Authorization', `Bearer ${validToken}`,
      ],
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, data }))
    })
    req.on('error', reject)
    req.end()
  })

  assert.ok(dupStatus.status === 400 || dupStatus.status === 401)
  if (dupStatus.status === 401) {
    assertErrorBody(JSON.parse(dupStatus.data), 'SESSION_INVALID')
  }
  assert.equal(authCalls, 0)
})

test('CORS allowlist exact, preflight 204 tanpa auth/limiter, dan origin tak diizinkan 403 tanpa ACAO', async t => {
  const config = readConfig(makeEnv())
  let limiterCalls = 0
  let authCalls = 0
  const auth = {
    async login() { authCalls += 1; throw fault('INVALID_CREDENTIALS') },
    async authenticate() { authCalls += 1; throw fault('SESSION_INVALID') },
    async logout() { authCalls += 1 },
  }
  const limiter = {
    async consume() { limiterCalls += 1; return { allowed: true, retryAfter: 1 } },
  }
  const app = createApp({ config, auth, limiter })
  const { base } = await startServer(t, app)

  const preflight = await fetch(`${base}/api/v1/auth/me`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5173' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS')
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization, Content-Type')
  assert.equal(preflight.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.equal(preflight.headers.get('access-control-allow-credentials'), null)
  assert.match(preflight.headers.get('vary') ?? '', /Origin/i)
  assert.equal(limiterCalls, 0)
  assert.equal(authCalls, 0)

  const denied = await fetch(`${base}/api/v1/auth/me`, {
    headers: { Origin: 'https://evil.example' },
  })
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
  assert.equal(denied.headers.get('cache-control'), 'no-store')
  assertErrorBody(await denied.json(), 'ACCESS_DENIED')
})

test('429 rate limit menyertakan Retry-After dan proxy spoof tidak mengubah IP saat TRUST_PROXY=false', async t => {
  const config = readConfig(makeEnv())
  const recorded = []
  let rejectBucket = null
  const limiter = {
    async consume(input) {
      recorded.push(input)
      if (input.bucket === rejectBucket) return { allowed: false, retryAfter: 42 }
      return { allowed: true, retryAfter: 1 }
    },
  }
  const auth = {
    async login() { throw fault('INVALID_CREDENTIALS') },
    async authenticate() { throw fault('SESSION_INVALID') },
    async logout() {},
  }
  const app = createApp({ config, auth, limiter })
  const { base } = await startServer(t, app)

  const spoofRes = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.55',
    },
    body: JSON.stringify({ nik: '00123', password: 'wrong' }),
  })
  assert.equal(spoofRes.status, 401)
  assertErrorBody(await spoofRes.json(), 'INVALID_CREDENTIALS')

  const apiCall = recorded.find(c => c.bucket === 'api-ip')
  const loginIpCall = recorded.find(c => c.bucket === 'login-ip')
  const idIpCall = recorded.find(c => c.bucket === 'login-identity-ip')
  assert.equal(apiCall.key, '127.0.0.1')
  assert.equal(loginIpCall.key, '127.0.0.1')
  assert.equal(idIpCall.key, JSON.stringify(['00123', '127.0.0.1']))

  rejectBucket = 'login-ip'
  const limited = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:5173',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ nik: '00123', password: 'wrong' }),
  })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '42')
  assert.equal(limited.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.equal(limited.headers.get('cache-control'), 'no-store')
  assertErrorBody(await limited.json(), 'RATE_LIMITED')
})

test('503 layanan gagal, 500 error tak terduga disanitasi, logout tetap berjalan saat master down, dan route luar MVP 404', async t => {
  const config = readConfig(makeEnv())
  const sessions = makeSessions()
  const token = 'b'.repeat(43)
  await sessions.create(token, {
    accountId: 'u-a',
    roleId: 'r-store',
    storeCode: 'A492',
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_060_000,
  })

  const auth = createAuth({
    loadMaster: async () => { throw new Error('google-secret-marker') },
    sessions,
    ttlSeconds: 60,
    now: () => 1_800_000_000_000,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  const app = createApp({ config, auth, limiter: makeAllowLimiter() })
  const { base } = await startServer(t, app)

  // Login outage -> 503 (bukan 401)
  const loginOutage = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: ' pass ' }),
  })
  assert.equal(loginOutage.status, 503)
  const outageBody = await loginOutage.json()
  assertErrorBody(outageBody, 'SERVICE_UNAVAILABLE')
  assert.equal(JSON.stringify(outageBody).includes('google-secret-marker'), false)

  // Logout tetap 204 walau master down
  const logoutRes = await fetch(`${base}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(logoutRes.status, 204)
  assert.equal(sessions.rows.has(token), false)

  // Logout Redis gagal -> 503
  sessions.delete = async () => { throw new Error('redis-secret-marker') }
  const logoutFail = await fetch(`${base}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
  assert.equal(logoutFail.status, 503)
  const logoutFailBody = await logoutFail.json()
  assertErrorBody(logoutFailBody, 'SERVICE_UNAVAILABLE')
  assert.equal(JSON.stringify(logoutFailBody).includes('redis-secret-marker'), false)

  // Route admin/upload/edit/report/export tidak tersedia (404)
  for (const path of [
    '/api/v1/admin',
    '/api/v1/upload',
    '/api/v1/edit',
    '/api/v1/report',
    '/api/v1/export',
  ]) {
    const res = await fetch(`${base}${path}`)
    assert.equal(res.status, 404)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'NOT_FOUND')
  }

  // Error tak terduga -> 500 disanitasi
  const crashApp = createApp({
    config,
    auth: {
      async login() { throw new Error('unexpected-secret-stack') },
      async authenticate() { throw new Error('unused') },
      async logout() {},
    },
    limiter: makeAllowLimiter(),
  })
  const crashServer = await startServer(t, crashApp)
  const crashRes = await fetch(`${crashServer.base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: 'x' }),
  })
  assert.equal(crashRes.status, 500)
  const crashBody = await crashRes.json()
  assertErrorBody(crashBody, 'INTERNAL_ERROR')
  assert.equal(JSON.stringify(crashBody).includes('unexpected-secret-stack'), false)
})
