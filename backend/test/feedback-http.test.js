import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { createArticleService } from '../src/articles.js'
import { createAuth } from '../src/auth.js'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { createFeedbackService } from '../src/feedback.js'
import { parseFeedbackOptions } from '../src/feedback-options.js'
import { AUDIT_HEADERS, createFeedbackWriter } from '../src/feedback-writer.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow, rawSource } from './bucket-fixtures.js'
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

function makeAllowLimiter() {
  return {
    async consume() {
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

function makeOptionRows() {
  return {
    tpRows: [
      ['id', 'TP Sloc'],
      ['1', 'Tidak di TP'],
      ['2', '1001 (Barang Rusak/ADF)'],
      ['3', '1009 (Barang Cycle count)'],
      ['4', '1018 (Pesanan Customer)'],
    ],
    reasonRows: [
      ['id', 'Tidak di TP List'],
      ['6', 'Sudah terjual'],
      ['8', 'Sudah di TP sebelumnya'],
      ['16', 'Lainnya'],
      ['2', 'Product ditemukan di gudang'],
    ],
  }
}

function makeSourceWithStoreAAndBFeedback() {
  return {
    dataRows: [
      DATA_HEADERS,
      dataRow({ Status: 'Done', 'Status Download': 'NO' }),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
        Status: 'Done',
        'Status Download': 'NO',
      }),
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        'Key Unique': 'B001:0010452528:23-11-2026',
        Status: 'Done',
        'Status Download': 'NO',
      }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        'TP Sloc': 'Tidak di TP',
        'Reason Tidak di TP': 'Sudah terjual',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
        Pic: '00123',
        'Created at': '11/28/2026 9:00:00',
      }),
      inputRow({
        id: 'B001:0010452528:23-11-2026',
        Store: 'B001',
        'TP Sloc': 'Tidak di TP',
        'Reason Tidak di TP': 'Sudah terjual',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': 'RECEIPT-STORE-B-SECRET',
        Pic: '00999',
        'Created at': '11/28/2026 10:00:00',
      }),
    ],
  }
}

test('GET /feedback-options dan /articles/:id/feedback memakai Bearer, isolasi store, encoded ID, dan 404 identik', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let sourceCalls = 0
  let optionsCalls = 0

  const feedback = createFeedbackService({
    loadBucketSource: async () => {
      sourceCalls += 1
      return {
        ...parseBucketSource(makeSourceWithStoreAAndBFeedback()),
        fetchedAt: '2026-11-28T01:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
    loadFeedbackOptions: async () => {
      optionsCalls += 1
      return {
        ...parseFeedbackOptions(makeOptionRows()),
        fetchedAt: '2026-11-28T01:05:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })

  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback,
  })
  const { base } = await startServer(t, app)
  const headers = { Authorization: `Bearer ${token}` }

  // Tanpa Bearer -> 401 + no-store dan loader tidak dipanggil
  for (const path of [
    '/api/v1/feedback-options',
    `/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}/feedback`,
  ]) {
    const unauth = await fetch(`${base}${path}`)
    assert.equal(unauth.status, 401)
    assert.equal(unauth.headers.get('cache-control'), 'no-store')
    assertErrorBody(await unauth.json(), 'SESSION_INVALID')
  }
  assert.equal(sourceCalls, 0)
  assert.equal(optionsCalls, 0)

  // GET /feedback-options -> 200, hanya panggil options loader
  const optRes = await fetch(`${base}/api/v1/feedback-options`, { headers })
  assert.equal(optRes.status, 200)
  assert.equal(optRes.headers.get('cache-control'), 'no-store')
  const optBody = await optRes.json()
  assert.equal(optBody.tpSlocs.length, 4)
  assert.equal(optBody.reasons.length, 4)
  assert.equal(optBody.businessTimezone, config.businessTimezone)
  assert.equal(optionsCalls, 1)
  assert.equal(sourceCalls, 0)

  // GET /articles/:id/feedback encoded ID Store A -> 200, hanya 1 source load, 0 options load, tanpa data Store B
  const fbRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}/feedback`,
    { headers },
  )
  assert.equal(fbRes.status, 200)
  assert.equal(fbRes.headers.get('cache-control'), 'no-store')
  const fbBody = await fbRes.json()
  assert.equal(fbBody.articleStatus, 'DONE')
  assert.equal(fbBody.feedback.receipt, '000007')
  assert.equal(JSON.stringify(fbBody).includes('B001'), false)
  assert.equal(JSON.stringify(fbBody).includes('RECEIPT-STORE-B-SECRET'), false)
  assert.equal(sourceCalls, 1)
  assert.equal(optionsCalls, 1)

  // Store B vs missing ID -> 404 identik
  const foreignRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('B001:0010452528:23-11-2026')}/feedback`,
    { headers },
  )
  assert.equal(foreignRes.status, 404)
  assert.equal(foreignRes.headers.get('cache-control'), 'no-store')
  const foreignBody = await foreignRes.json()
  assertErrorBody(foreignBody, 'NOT_FOUND')
  assert.equal(JSON.stringify(foreignBody).includes('RECEIPT-STORE-B-SECRET'), false)

  const absentRes = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('A492:9999999999:23-11-2026')}/feedback`,
    { headers },
  )
  assert.equal(absentRes.status, 404)
  assert.equal(absentRes.headers.get('cache-control'), 'no-store')
  const absentBody = await absentRes.json()
  assertErrorBody(absentBody, 'NOT_FOUND')
  assert.deepEqual(foreignBody, absentBody)
})

test('validasi HTTP negatif feedback: query 400, malformed URI 400, PUT/PATCH/DELETE 404', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let sourceCalls = 0
  let optionsCalls = 0

  const feedback = createFeedbackService({
    loadBucketSource: async () => {
      sourceCalls += 1
      return {
        ...parseBucketSource(rawSource()),
        fetchedAt: '2026-11-28T01:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
    loadFeedbackOptions: async () => {
      optionsCalls += 1
      return {
        ...parseFeedbackOptions(makeOptionRows()),
        fetchedAt: '2026-11-28T01:05:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })
  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback,
  })
  const { base } = await startServer(t, app)
  const headers = { Authorization: `Bearer ${token}` }
  const encodedId = encodeURIComponent('A492:0010452528:23-11-2026')

  for (const path of [
    '/api/v1/feedback-options?store=B001',
    `/api/v1/articles/${encodedId}/feedback?store=B001`,
    `/api/v1/articles/${encodedId}/feedback?page=1`,
    '/api/v1/articles/%ZZ/feedback',
  ]) {
    const res = await fetch(`${base}${path}`, { headers })
    assert.equal(res.status, 400, `expected 400 for ${path}`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'INVALID_REQUEST')
  }

  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    for (const path of ['/api/v1/feedback-options', `/api/v1/articles/${encodedId}/feedback`]) {
      const res = await fetch(`${base}${path}`, { method, headers })
      assert.equal(res.status, 404, `expected 404 for ${method} ${path}`)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assertErrorBody(await res.json(), 'NOT_FOUND')
    }
  }

  assert.equal(sourceCalls, 0)
  assert.equal(optionsCalls, 0)
})

test('master outage hanya gagalkan /feedback-options 503; Input legacy tetap 200; CORS, 429, dan missing feedback dependency', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig(makeEnv())
  let rejectBucket = null
  let failOptions = true

  const limiter = {
    async consume(input) {
      if (input.bucket === rejectBucket) return { allowed: false, retryAfter: 42 }
      return { allowed: true, retryAfter: 1 }
    },
  }

  const loadBucketSource = async () => ({
    ...parseBucketSource(makeSourceWithStoreAAndBFeedback()),
    fetchedAt: '2026-11-28T01:00:00.000Z',
    businessTimezone: config.businessTimezone,
  })
  const articles = createArticleService({ loadBucketSource })
  const feedback = createFeedbackService({
    loadBucketSource,
    loadFeedbackOptions: async () => {
      if (failOptions) throw fault('SERVICE_UNAVAILABLE')
      return {
        ...parseFeedbackOptions(makeOptionRows()),
        fetchedAt: '2026-11-28T01:05:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })

  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter,
    articles,
    feedback,
  })
  const { base } = await startServer(t, app)
  const headers = { Authorization: `Bearer ${token}` }
  const encodedId = encodeURIComponent('A492:0010452528:23-11-2026')

  // Master options outage -> 503 hanya pada /feedback-options
  const optDown = await fetch(`${base}/api/v1/feedback-options`, { headers })
  assert.equal(optDown.status, 503)
  assert.equal(optDown.headers.get('cache-control'), 'no-store')
  assertErrorBody(await optDown.json(), 'SERVICE_UNAVAILABLE')

  // Hasil feedback legacy tetap tampil 200 saat master options outage
  const legacyOk = await fetch(`${base}/api/v1/articles/${encodedId}/feedback`, { headers })
  assert.equal(legacyOk.status, 200)
  assert.equal(legacyOk.headers.get('cache-control'), 'no-store')
  const legacyBody = await legacyOk.json()
  assert.equal(legacyBody.feedback.receipt, '000007')
  assert.equal(legacyBody.articleStatus, 'DONE')

  // CORS approved & denied
  failOptions = false
  const corsOk = await fetch(`${base}/api/v1/feedback-options`, {
    headers: { ...headers, Origin: 'http://localhost:5173' },
  })
  assert.equal(corsOk.status, 200)
  assert.equal(corsOk.headers.get('access-control-allow-origin'), 'http://localhost:5173')
  assert.equal(corsOk.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.match(corsOk.headers.get('vary') ?? '', /Origin/i)

  const corsDenied = await fetch(`${base}/api/v1/feedback-options`, {
    headers: { ...headers, Origin: 'https://evil.example' },
  })
  assert.equal(corsDenied.status, 403)
  assert.equal(corsDenied.headers.get('access-control-allow-origin'), null)
  assertErrorBody(await corsDenied.json(), 'ACCESS_DENIED')

  // 429 + Retry-After
  rejectBucket = 'read-account'
  const limited = await fetch(`${base}/api/v1/articles/${encodedId}/feedback`, {
    headers: { ...headers, Origin: 'http://localhost:5173' },
  })
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '42')
  assert.equal(limited.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
  assert.equal(limited.headers.get('cache-control'), 'no-store')
  assertErrorBody(await limited.json(), 'RATE_LIMITED')
  rejectBucket = null

  // Missing feedback dependency -> 503 pada route feedback, auth & articles tetap 200
  const noFeedbackApp = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    articles,
  })
  const noFeedbackServer = await startServer(t, noFeedbackApp)
  assert.equal((await fetch(`${noFeedbackServer.base}/api/v1/auth/me`, { headers })).status, 200)
  assert.equal((await fetch(`${noFeedbackServer.base}/api/v1/articles`, { headers })).status, 200)

  for (const path of ['/api/v1/feedback-options', `/api/v1/articles/${encodedId}/feedback`]) {
    const res = await fetch(`${noFeedbackServer.base}${path}`, { headers })
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'SERVICE_UNAVAILABLE')
  }
})

test('createAuth nyata dengan mutable master: perubahan store sesudah login menolak endpoint feedback sebelum loader', async t => {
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
  let sourceCalls = 0
  let optionsCalls = 0
  const feedback = createFeedbackService({
    loadBucketSource: async () => {
      sourceCalls += 1
      return {
        ...parseBucketSource(rawSource()),
        fetchedAt: '2026-11-28T01:00:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
    loadFeedbackOptions: async () => {
      optionsCalls += 1
      return {
        ...parseFeedbackOptions(makeOptionRows()),
        fetchedAt: '2026-11-28T01:05:00.000Z',
        businessTimezone: config.businessTimezone,
      }
    },
  })
  const app = createApp({ config, auth, limiter: makeAllowLimiter(), feedback })
  const { base } = await startServer(t, app)

  const loginRes = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: ' pass ' }),
  })
  assert.equal(loginRes.status, 200)
  const { token } = await loginRes.json()
  const headers = { Authorization: `Bearer ${token}` }

  assert.equal((await fetch(`${base}/api/v1/feedback-options`, { headers })).status, 200)
  assert.equal(optionsCalls, 1)

  master = {
    ...master,
    accounts: master.accounts.map(acc => (
      acc.id === 'u-a' ? { ...acc, storeId: 's-b' } : acc
    )),
  }

  const denied = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('A492:0010452528:23-11-2026')}/feedback`,
    { headers },
  )
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.get('cache-control'), 'no-store')
  assertErrorBody(await denied.json(), 'ACCESS_DENIED')
  assert.equal(sourceCalls, 0)
  assert.equal(optionsCalls, 1)
})

function emptySubmitBody(overrides = {}) {
  return {
    sourceVersion: 'a'.repeat(64),
    tpSlocId: '',
    qtyTp: '',
    articleDocument: '',
    reasonId: '',
    receipt: '',
    previousDestination: '',
    previousDocument: '',
    detailReason: '',
    ...overrides,
  }
}

function makeHttpSubmitHarness({
  source = rawSource(),
  config = readConfig(makeEnv()),
  onBeforeBusinessBatch,
  failOptions = false,
  failBusinessBatchAndReadBack = false,
} = {}) {
  const tables = {
    dataRows: source.dataRows.map(row => [...row]),
    inputRows: source.inputRows.map(row => [...row]),
    auditRows: [AUDIT_HEADERS],
  }
  let holder = null
  let businessBatchCalls = 0
  let prepareBatchCalls = 0
  let opSeq = 0
  let clock = Date.UTC(2026, 10, 28, 2, 0, 0)

  const writers = {
    get holder() { return holder },
    setHolder(value) { holder = value },
    async acquire(operationId) {
      if (holder !== null) return false
      holder = operationId
      return true
    },
    async release(operationId) {
      if (holder !== operationId) return false
      holder = null
      return true
    },
  }

  const sheets = {
    spreadsheets: {
      async get() {
        return {
          data: {
            sheets: [
              { properties: { sheetId: 0, title: 'Bucket List Data' } },
              { properties: { sheetId: 101, title: 'Bucket List Input' } },
              { properties: { sheetId: 202, title: 'Bucket List Mutation Audit' } },
            ],
          },
        }
      },
      values: {
        async get() {
          return { data: { values: tables.auditRows.map(row => [...row]) } }
        },
        async batchGet(params) {
          if (failBusinessBatchAndReadBack && businessBatchCalls > 0) {
            throw new Error('upstream read-back timeout')
          }
          const valueRanges = params.ranges.map((range) => {
            if (range.includes('!A:J')) return { range, values: tables.auditRows.map(row => [...row]) }
            if (range.includes('Input')) return { range, values: tables.inputRows.map(row => [...row]) }
            return { range, values: tables.dataRows.map(row => [...row]) }
          })
          return { data: { valueRanges } }
        },
      },
      async batchUpdate(params) {
        const requests = params?.requestBody?.requests ?? []
        const isPrepare = requests.length === 1 && requests[0]?.appendCells?.sheetId === 202
        if (isPrepare) {
          prepareBatchCalls += 1
        } else {
          businessBatchCalls += 1
          if (onBeforeBusinessBatch) await onBeforeBusinessBatch()
          if (failBusinessBatchAndReadBack) {
            throw new Error('upstream write timeout')
          }
        }
        const byId = new Map([
          [0, tables.dataRows],
          [101, tables.inputRows],
          [202, tables.auditRows],
        ])
        for (const req of requests) {
          if (req.appendCells) {
            const target = byId.get(req.appendCells.sheetId)
            for (const row of req.appendCells.rows) {
              target.push(row.values.map(cell => cell.userEnteredValue.stringValue))
            }
          } else if (req.updateCells) {
            const { range, rows } = req.updateCells
            const target = byId.get(range.sheetId)
            target[range.startRowIndex][range.startColumnIndex] = rows[0].values[0].userEnteredValue.stringValue
          }
        }
        return { data: {} }
      },
    },
  }

  const writer = createFeedbackWriter({
    sheets,
    writers,
    config,
    now: () => clock,
    randomId: () => `http-op-${++opSeq}`,
  })

  const loadBucketSource = async () => ({
    ...parseBucketSource({
      dataRows: tables.dataRows.map(row => [...row]),
      inputRows: tables.inputRows.map(row => [...row]),
    }),
    fetchedAt: new Date(clock).toISOString(),
    businessTimezone: config.businessTimezone,
  })

  const loadFeedbackOptions = async () => {
    if (failOptions) throw fault('SERVICE_UNAVAILABLE')
    return {
      ...parseFeedbackOptions(makeOptionRows()),
      fetchedAt: new Date(clock).toISOString(),
      businessTimezone: config.businessTimezone,
    }
  }

  const service = createFeedbackService({
    loadBucketSource,
    loadFeedbackOptions,
    writer,
    now: () => clock,
  })

  return {
    config,
    tables,
    writers,
    service,
    advanceClock(ms) { clock += ms },
    get businessBatchCalls() { return businessBatchCalls },
    get prepareBatchCalls() { return prepareBatchCalls },
  }
}

test('POST /articles/:id/feedback happy path 200 confirmed dan POST ulang 409 FEEDBACK_EXISTS tanpa mengubah Input/Created at', async t => {
  const token = 'a'.repeat(43)
  const initial = rawSource()
  const groupId = 'A492:0010452528:23-11-2026'
  const version = sourceVersion(
    parseBucketSource(initial).rows.filter(r => r.groupId === groupId),
  )
  const harness = makeHttpSubmitHarness({ source: initial })
  const app = createApp({
    config: harness.config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: harness.service,
  })
  const { base } = await startServer(t, app)
  const url = `${base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`
  const payload = emptySubmitBody({
    sourceVersion: version,
    tpSlocId: '2',
    qtyTp: '5',
    articleDocument: '000123',
  })

  const okRes = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  assert.equal(okRes.status, 200)
  assert.equal(okRes.headers.get('cache-control'), 'no-store')
  const okBody = await okRes.json()
  assert.deepEqual(Object.keys(okBody).sort(), ['articleStatus', 'businessTimezone', 'feedback', 'fetchedAt'])
  assert.equal(okBody.articleStatus, 'DONE')
  assert.equal(okBody.feedback.id, groupId)
  assert.equal(okBody.feedback.tpSloc, '1001 (Barang Rusak/ADF)')
  assert.equal(okBody.feedback.qtyTp, '5')
  assert.equal(okBody.feedback.articleDocument, '000123')
  assert.equal(okBody.feedback.pic, '00123')
  assert.equal(okBody.feedback.createdAt, '11/28/2026 9:00:00')
  assert.equal(okBody.feedback.workStatus, 'Not Done')
  assert.equal(harness.businessBatchCalls, 1)

  // POST ulang setelah waktu maju -> 409 FEEDBACK_EXISTS, 0 write tambahan, Input & Created at tetap
  harness.advanceClock(60_000)
  const dupRes = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  assert.equal(dupRes.status, 409)
  assert.equal(dupRes.headers.get('cache-control'), 'no-store')
  assertErrorBody(await dupRes.json(), 'FEEDBACK_EXISTS')
  assert.equal(harness.businessBatchCalls, 1)
  assert.equal(harness.tables.inputRows.length, 2)
  assert.equal(harness.tables.inputRows[1][19], '11/28/2026 9:00:00')
})

test('POST /articles/:id/feedback HTTP matrix: 400, 401, 403, 404, 409, 413, 429, 503 dengan 0 business write saat ditolak', async t => {
  const token = 'a'.repeat(43)
  const config = readConfig({ ...makeEnv(), JSON_BODY_LIMIT_BYTES: '1024' })
  const initial = rawSource()
  const groupId = 'A492:0010452528:23-11-2026'
  const validVersion = sourceVersion(
    parseBucketSource(initial).rows.filter(r => r.groupId === groupId),
  )
  const validBody = emptySubmitBody({
    sourceVersion: validVersion,
    tpSlocId: '2',
    qtyTp: '5',
    articleDocument: '000123',
  })

  let rejectBucket = null
  let failLimiter = false
  const limiterCalls = []
  const limiter = {
    async consume(input) {
      limiterCalls.push(input)
      if (failLimiter) throw fault('SERVICE_UNAVAILABLE')
      if (input.bucket === rejectBucket) return { allowed: false, retryAfter: 33 }
      return { allowed: true, retryAfter: 1 }
    },
  }

  const harness = makeHttpSubmitHarness({ source: initial, config })
  const app = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter,
    feedback: harness.service,
  })
  const { base } = await startServer(t, app)
  const url = `${base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`
  const jsonHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }

  // 401 tanpa Bearer
  const unauth = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(validBody),
  })
  assert.equal(unauth.status, 401)
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')

  // 400: query param, non-JSON, malformed URI, extra store/actor/status, unknown options, empty conditional
  const bad400Cases = [
    { target: `${url}?store=B001`, headers: jsonHeaders, body: JSON.stringify(validBody) },
    { target: url, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain' }, body: JSON.stringify(validBody) },
    { target: `${base}/api/v1/articles/%ZZ/feedback`, headers: jsonHeaders, body: JSON.stringify(validBody) },
    { target: url, headers: jsonHeaders, body: JSON.stringify({ ...validBody, store: 'B001' }) },
    { target: url, headers: jsonHeaders, body: JSON.stringify({ ...validBody, actor: 'u-x' }) },
    { target: url, headers: jsonHeaders, body: JSON.stringify({ ...validBody, status: 'DONE' }) },
    { target: url, headers: jsonHeaders, body: JSON.stringify({ ...validBody, tpSlocId: '999' }) },
    { target: url, headers: jsonHeaders, body: JSON.stringify({ ...validBody, qtyTp: '' }) },
  ]
  for (const c of bad400Cases) {
    const res = await fetch(c.target, { method: 'POST', headers: c.headers, body: c.body })
    assert.equal(res.status, 400, `expected 400 for ${c.target}`)
    assertErrorBody(await res.json(), 'INVALID_REQUEST')
  }

  // 413 PAYLOAD_TOO_LARGE
  const huge = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ ...validBody, detailReason: 'x'.repeat(2000) }),
  })
  assert.equal(huge.status, 413)
  assertErrorBody(await huge.json(), 'PAYLOAD_TOO_LARGE')

  // 404 Store B
  const foreign = await fetch(
    `${base}/api/v1/articles/${encodeURIComponent('B001:0010452528:23-11-2026')}/feedback`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify(validBody) },
  )
  assert.equal(foreign.status, 404)
  assertErrorBody(await foreign.json(), 'NOT_FOUND')

  // 409 SOURCE_CHANGED
  const stale = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ ...validBody, sourceVersion: 'f'.repeat(64) }),
  })
  assert.equal(stale.status, 409)
  assertErrorBody(await stale.json(), 'SOURCE_CHANGED')

  // 409 WRITE_BUSY (gate tertahan)
  harness.writers.setHolder('external-op')
  const busy = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(validBody),
  })
  assert.equal(busy.status, 409)
  assertErrorBody(await busy.json(), 'WRITE_BUSY')
  harness.writers.setHolder(null)

  // 429 submit-account & submit-group + Retry-After sebelum journal/mutasi
  for (const bucket of ['submit-account', 'submit-group']) {
    rejectBucket = bucket
    const limited = await fetch(url, {
      method: 'POST',
      headers: { ...jsonHeaders, Origin: 'http://localhost:5173' },
      body: JSON.stringify(validBody),
    })
    assert.equal(limited.status, 429)
    assert.equal(limited.headers.get('retry-after'), '33')
    assert.equal(limited.headers.get('access-control-expose-headers'), EXPOSED_HEADERS)
    assertErrorBody(await limited.json(), 'RATE_LIMITED')
  }
  rejectBucket = null

  // Pastikan key submit-account = principal.id dan submit-group = groupId
  const accountCall = limiterCalls.find(c => c.bucket === 'submit-account')
  const groupCall = limiterCalls.find(c => c.bucket === 'submit-group')
  assert.equal(accountCall?.key, 'u-a')
  assert.equal(accountCall?.limit, 5)
  assert.equal(groupCall?.key, groupId)
  assert.equal(groupCall?.limit, 2)

  // 503 Redis/limiter outage
  failLimiter = true
  const redisDown = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(validBody),
  })
  assert.equal(redisDown.status, 503)
  assertErrorBody(await redisDown.json(), 'SERVICE_UNAVAILABLE')
  failLimiter = false

  // Seluruh penolakan di atas: 0 prepare & 0 business writes
  assert.equal(harness.prepareBatchCalls, 0)
  assert.equal(harness.businessBatchCalls, 0)

  // 409 REVIEW_REQUIRED pada data REVIEW
  const reviewSource = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ Status: 'Done', 'Status Download': 'NO' }),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
        Status: 'Not Done',
        'Status Download': '',
      }),
    ],
    inputRows: [INPUT_HEADERS, inputRow()],
  }
  const reviewHarness = makeHttpSubmitHarness({ source: reviewSource, config })
  const reviewApp = createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: reviewHarness.service,
  })
  const reviewSrv = await startServer(t, reviewApp)
  const reviewRes = await fetch(
    `${reviewSrv.base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify(validBody) },
  )
  assert.equal(reviewRes.status, 409)
  assertErrorBody(await reviewRes.json(), 'REVIEW_REQUIRED')
  assert.equal(reviewHarness.businessBatchCalls, 0)

  // 503 Sheets master outage & 503 ambiguous WRITE_UNCONFIRMED & missing feedback dependency
  const outageHarness = makeHttpSubmitHarness({ source: initial, config, failOptions: true })
  const outageSrv = await startServer(t, createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: outageHarness.service,
  }))
  const outageRes = await fetch(
    `${outageSrv.base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify(validBody) },
  )
  assert.equal(outageRes.status, 503)
  assertErrorBody(await outageRes.json(), 'SERVICE_UNAVAILABLE')
  assert.equal(outageHarness.businessBatchCalls, 0)

  const ambigHarness = makeHttpSubmitHarness({
    source: initial,
    config,
    failBusinessBatchAndReadBack: true,
  })
  const ambigSrv = await startServer(t, createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: ambigHarness.service,
  }))
  const ambigRes = await fetch(
    `${ambigSrv.base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify(validBody) },
  )
  assert.equal(ambigRes.status, 503)
  assertErrorBody(await ambigRes.json(), 'WRITE_UNCONFIRMED')
  assert.ok(ambigHarness.writers.holder !== null)

  const noFbSrv = await startServer(t, createApp({
    config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
  }))
  const noFbRes = await fetch(
    `${noFbSrv.base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`,
    { method: 'POST', headers: jsonHeaders, body: JSON.stringify(validBody) },
  )
  assert.equal(noFbRes.status, 503)
  assertErrorBody(await noFbRes.json(), 'SERVICE_UNAVAILABLE')

  // 403 master berubah sesudah login (createAuth nyata) -> 0 writes
  let master = makeMaster()
  const realAuth = createAuth({
    loadMaster: async () => master,
    sessions: makeSessions(),
    ttlSeconds: 60,
    now: () => 1_800_000_000_000,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  const authHarness = makeHttpSubmitHarness({ source: initial, config })
  const authSrv = await startServer(t, createApp({
    config,
    auth: realAuth,
    limiter: makeAllowLimiter(),
    feedback: authHarness.service,
  }))
  const loginRes = await fetch(`${authSrv.base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nik: '00123', password: ' pass ' }),
  })
  const { token: realToken } = await loginRes.json()
  master = {
    ...master,
    accounts: master.accounts.map(acc => (acc.id === 'u-a' ? { ...acc, storeId: 's-b' } : acc)),
  }
  const changedStoreRes = await fetch(
    `${authSrv.base}/api/v1/articles/${encodeURIComponent(groupId)}/feedback`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${realToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody),
    },
  )
  assert.equal(changedStoreRes.status, 403)
  assertErrorBody(await changedStoreRes.json(), 'ACCESS_DENIED')
  assert.equal(authHarness.businessBatchCalls, 0)
})

test('dua instance Express berbagi writer/gate/journal sama tetap menghasilkan maksimal satu Input', async t => {
  const token = 'a'.repeat(43)
  const initial = rawSource()
  const groupId = 'A492:0010452528:23-11-2026'
  const version = sourceVersion(
    parseBucketSource(initial).rows.filter(r => r.groupId === groupId),
  )

  let releaseFirst
  const firstInFlight = new Promise(resolve => { releaseFirst = resolve })
  let notifyEntered
  const firstEntered = new Promise(resolve => { notifyEntered = resolve })

  const harness = makeHttpSubmitHarness({
    source: initial,
    onBeforeBusinessBatch: async () => {
      notifyEntered()
      await firstInFlight
    },
  })

  const app1 = createApp({
    config: harness.config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: harness.service,
  })
  const app2 = createApp({
    config: harness.config,
    auth: makeFakeAuth(token),
    limiter: makeAllowLimiter(),
    feedback: harness.service,
  })
  const srv1 = await startServer(t, app1)
  const srv2 = await startServer(t, app2)

  const body = JSON.stringify(emptySubmitBody({
    sourceVersion: version,
    tpSlocId: '2',
    qtyTp: '5',
    articleDocument: '000123',
  }))
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }
  const path = `/api/v1/articles/${encodeURIComponent(groupId)}/feedback`

  const req1 = fetch(`${srv1.base}${path}`, { method: 'POST', headers, body })
  await firstEntered
  const req2 = await fetch(`${srv2.base}${path}`, { method: 'POST', headers, body })
  assert.equal(req2.status, 409)
  assertErrorBody(await req2.json(), 'WRITE_BUSY')

  releaseFirst()
  const res1 = await req1
  assert.equal(res1.status, 200)
  assert.equal(harness.businessBatchCalls, 1)
  assert.equal(harness.tables.inputRows.length, 2)
})
