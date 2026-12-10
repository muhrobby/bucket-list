import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { createArticleService } from '../src/articles.js'
import { createAuth } from '../src/auth.js'
import { parseBucketSource } from '../src/bucket-source.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { rawSource } from './bucket-fixtures.js'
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

function makePrincipalA() {
  return {
    id: 'u-a',
    nik: '00123',
    name: 'PIC A',
    roleId: 'r-store',
    storeCode: 'A492',
    storeName: 'Toko A',
  }
}

function makeFakeAuth(token, principal = makePrincipalA()) {
  return {
    async login() { throw new Error('unused') },
    async authenticate(inputToken) {
      if (inputToken !== token) throw fault('SESSION_INVALID')
      return { user: principal, expiresAt: 1_800_000_060_000 }
    },
    async logout() {},
  }
}

test('GET /api/v1/articles dan detail memakai Bearer, membatasi store, dan menolak tanpa token sebelum loader', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let loaderCalls = 0
  const loadBucketSource = async () => {
    loaderCalls += 1
    return {
      ...parseBucketSource(rawSource()),
      fetchedAt: '2026-11-27T00:00:00.000Z',
      businessTimezone: config.businessTimezone,
    }
  }
  const articles = createArticleService({ loadBucketSource })
  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    articles,
  })
  const { base } = await startServer(t, app)

  // Tanpa Bearer -> 401 + no-store dan loader tidak dipanggil
  const unauth = await fetch(`${base}/api/v1/articles`)
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers.get('cache-control'), 'no-store')
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')
  assert.equal(loaderCalls, 0)

  // List dengan Bearer -> 200 + no-store dan satu kelompok Store A
  const headers = { Authorization: `Bearer ${token}` }
  const listRes = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(listRes.status, 200)
  assert.equal(listRes.headers.get('cache-control'), 'no-store')
  const listBody = await listRes.json()
  assert.equal(listBody.total, 1)
  assert.deepEqual(listBody.storeSummary, { total: 1, done: 0, pending: 1, review: 0 })
  assert.equal(listBody.items.length, 1)
  assert.equal(listBody.items[0].storeCode, 'A492')
  assert.equal('totalUnrealizedSales' in listBody.items[0], false)
  assert.equal(loaderCalls, 1)

  // Detail encoded ID milik Store A -> 200 + no-store
  const detailRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}`,
    { headers },
  )
  assert.equal(detailRes.status, 200)
  assert.equal(detailRes.headers.get('cache-control'), 'no-store')
  const detailBody = await detailRes.json()
  assert.equal(detailBody.article.id, 'A492:0010452528:23-11-2026')
  assert.equal(detailBody.lines.length, 2)
  assert.equal('unrealizedSales' in detailBody.lines[0], false)
  assert.equal('totalUnrealizedSales' in detailBody.article, false)
  assert.equal(loaderCalls, 2)

  // Detail Store B -> 404 envelope identik dengan ID tidak ada
  const foreignRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('B001:0010452528:23-11-2026')}`,
    { headers },
  )
  assert.equal(foreignRes.status, 404)
  assert.equal(foreignRes.headers.get('cache-control'), 'no-store')
  const foreignBody = await foreignRes.json()
  assertErrorBody(foreignBody, 'NOT_FOUND')

  const absentRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('A492:9999999999:23-11-2026')}`,
    { headers },
  )
  assert.equal(absentRes.status, 404)
  assert.equal(absentRes.headers.get('cache-control'), 'no-store')
  const absentBody = await absentRes.json()
  assertErrorBody(absentBody, 'NOT_FOUND')
  assert.deepEqual(foreignBody, absentBody)
})

test('validasi HTTP negatif: query invalid, array syntax, store override, POST body, dan malformed URI %ZZ', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let loaderCalls = 0
  const articles = createArticleService({
    loadBucketSource: async () => {
      loaderCalls += 1
      return {
        ...parseBucketSource(rawSource()),
        fetchedAt: '2026-11-27T00:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })
  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    articles,
  })
  const { base } = await startServer(t, app)
  const headers = { Authorization: `Bearer ${token}` }

  for (const path of [
    '/api/v1/articles?unknown=1',
    '/api/v1/articles?page=1&page=2',
    '/api/v1/articles?q[foo]=bar',
    '/api/v1/articles?pageSize=101',
    '/api/v1/articles?store=B001',
    `/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}?store=B001`,
    `/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}?page=1`,
    '/api/v1/articles/%ZZ',
  ]) {
    const res = await fetch(`${base}${path}`, { headers })
    assert.equal(res.status, 400, `expected 400 for ${path}`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'INVALID_REQUEST')
  }

  // POST ke /api/v1/articles dengan body store tidak diterima (404)
  const postRes = await fetch(`${base}/api/v1/articles`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ store: 'B001' }),
  })
  assert.equal(postRes.status, 404)
  assert.equal(postRes.headers.get('cache-control'), 'no-store')
  assertErrorBody(await postRes.json(), 'NOT_FOUND')

  assert.equal(loaderCalls, 0)
})

test('CORS, rate limit read-account 429 + Retry-After, kegagalan auth/Redis, loader 503, dan missing articles dependency', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let loaderCalls = 0
  let failLoader = false
  let rejectBucket = null
  let failAuth = false

  const limiter = {
    async consume(input) {
      if (input.bucket === rejectBucket) return { allowed: false, retryAfter: 37 }
      return { allowed: true, retryAfter: 1 }
    },
  }
  const auth = {
    async login() { throw new Error('unused') },
    async authenticate(inputToken) {
      if (failAuth) throw fault('SERVICE_UNAVAILABLE')
      if (inputToken !== token) throw fault('SESSION_INVALID')
      return { user: makePrincipalA(), expiresAt: 1_800_000_060_000 }
    },
    async logout() {},
  }
  const articles = createArticleService({
    loadBucketSource: async () => {
      loaderCalls += 1
      if (failLoader) throw fault('SERVICE_UNAVAILABLE')
      return {
        ...parseBucketSource(rawSource()),
        fetchedAt: '2026-11-27T00:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })
  const app = createApp({ config, auth, limiter, articles })
  const { base } = await startServer(t, app)
  const headers = { Authorization: `Bearer ${token}` }

  // CORS approved
  const corsOk = await fetch(`${base}/api/v1/articles`, {
    headers: { ...headers, Origin: 'http://localhost:5173' },
  })
  assert.equal(corsOk.status, 200)
  assert.equal(corsOk.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(corsOk.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.match(corsOk.headers.get('vary') ?? '', /Origin/i)
  assert.equal(loaderCalls, 1)

  // CORS denied -> 403 tanpa ACAO, loader tidak dipanggil
  const corsDenied = await fetch(`${base}/api/v1/articles`, {
    headers: { ...headers, Origin: 'https://evil.example' },
  })
  assert.equal(corsDenied.status, 403)
  assert.equal(corsDenied.headers.get('access-control-allow-origin'), null)
  assert.equal(corsDenied.headers.get('cache-control'), 'no-store')
  assertErrorBody(await corsDenied.json(), 'ACCESS_DENIED')
  assert.equal(loaderCalls, 1)

  // Limiter read-account deny -> 429 + Retry-After + no-store, loader tidak dipanggil
  rejectBucket = 'read-account'
  const limited = await fetch(`${base}/api/v1/articles`, {
    headers: { ...headers, Origin: 'http://localhost:5173' },
  })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '37')
  assert.equal(limited.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.equal(limited.headers.get('cache-control'), 'no-store')
  assertErrorBody(await limited.json(), 'RATE_LIMITED')
  assert.equal(loaderCalls, 1)
  rejectBucket = null

  // Auth / Redis failure -> 503 + no-store, loader tidak dipanggil
  failAuth = true
  const authDown = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(authDown.status, 503)
  assert.equal(authDown.headers.get('cache-control'), 'no-store')
  assertErrorBody(await authDown.json(), 'SERVICE_UNAVAILABLE')
  assert.equal(loaderCalls, 1)
  failAuth = false

  // Loader failure -> 503 + no-store tanpa bocor secret marker
  failLoader = true
  const loaderDown = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(loaderDown.status, 503)
  assert.equal(loaderDown.headers.get('cache-control'), 'no-store')
  assertErrorBody(await loaderDown.json(), 'SERVICE_UNAVAILABLE')
  assert.equal(loaderCalls, 2)
  failLoader = false

  // Raw error dari loader dengan secret marker tetap disanitasi
  const rawErrApp = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    articles: {
      async list() { throw new Error('sheets-secret-marker-123') },
      async detail() { throw new Error('sheets-secret-marker-456') },
    },
  })
  const rawErrServer = await startServer(t, rawErrApp)
  const rawErrRes = await fetch(`${rawErrServer.base}/api/v1/articles`, { headers })
  assert.equal(rawErrRes.status, 500)
  assert.equal(rawErrRes.headers.get('cache-control'), 'no-store')
  const rawErrBody = await rawErrRes.json()
  assertErrorBody(rawErrBody, 'INTERNAL_ERROR')
  assert.equal(JSON.stringify(rawErrBody).includes('sheets-secret-marker'), false)

  // Missing articles dependency -> 503 pada articles, /auth/me tetap 200
  const noArticlesApp = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
  })
  const noArticlesServer = await startServer(t, noArticlesApp)
  const meRes = await fetch(`${noArticlesServer.base}/api/v1/auth/me`, { headers })
  assert.equal(meRes.status, 200)

  const missingList = await fetch(`${noArticlesServer.base}/api/v1/articles`, { headers })
  assert.equal(missingList.status, 503)
  assert.equal(missingList.headers.get('cache-control'), 'no-store')
  assertErrorBody(await missingList.json(), 'SERVICE_UNAVAILABLE')

  const missingDetail = await fetch(
    `${noArticlesServer.base}/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}`,
    { headers },
  )
  assert.equal(missingDetail.status, 503)
  assert.equal(missingDetail.headers.get('cache-control'), 'no-store')
  assertErrorBody(await missingDetail.json(), 'SERVICE_UNAVAILABLE')
})

test('createAuth nyata dengan mutable master: perubahan store/role sesudah login menolak artikel sebelum loader', async t => {
  const config = readConfig(makeEnv())
  let master = makeMaster()
  const sessions = makeSessions()
  const auth = createAuth({
    loadMaster: async () => master,
    sessions,
    ttlSeconds: 60,
    now: () => 1_800_000_000_000,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  let loaderCalls = 0
  const articles = createArticleService({
    loadBucketSource: async () => {
      loaderCalls += 1
      return {
        ...parseBucketSource(rawSource()),
        fetchedAt: '2026-11-27T00:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })
  const app = createApp({
    config,
    auth,
    limiter: makeAllowLimiter(),
    articles,
  })
  const { base } = await startServer(t, app)

  // Login PIC A (Store A492)
  const loginRes = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: ' pass ' }),
  })
  assert.equal(loginRes.status, 200)
  const { token } = await loginRes.json()
  const headers = { Authorization: `Bearer ${token}` }

  // Request awal berhasil
  const initialRes = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(initialRes.status, 200)
  assert.equal(loaderCalls, 1)

  // Store akun berubah di master (dari s-a/A492 ke s-b/B001)
  master = {
    ...master,
    accounts: master.accounts.map(acc => (
      acc.id === 'u-a' ? { ...acc, storeId: 's-b' } : acc
    )),
  }

  // Request artikel berikutnya ditolak 403 dan loader tidak dipanggil
  const afterChange = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(afterChange.status, 403)
  assert.equal(afterChange.headers.get('cache-control'), 'no-store')
  assertErrorBody(await afterChange.json(), 'ACCESS_DENIED')
  assert.equal(loaderCalls, 1)

  // Sesi telah dicabut sehingga request berikutnya 401
  const afterRevoke = await fetch(`${base}/api/v1/articles`, { headers })
  assert.equal(afterRevoke.status, 401)
  assertErrorBody(await afterRevoke.json(), 'SESSION_INVALID')
  assert.equal(loaderCalls, 1)
})
