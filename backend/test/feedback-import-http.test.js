import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { IMPORT_LIMITS, XLSX_MIME } from '../src/feedback-import-contract.js'
import { makeEnv } from './helpers.js'

const TOKEN = 'a'.repeat(43)
const EXPORT_ID = '00000000-0000-4000-8000-000000000001'
const PREVIEW_ID = '00000000-0000-4000-8000-000000000002'
const BASE = '/api/v1/feedback-exports'

function principal() {
  return {
    id: 'u-a',
    nik: '00123',
    name: 'PIC A',
    roleId: 'r-store',
    storeCode: 'A492',
    storeName: 'Toko A',
  }
}

function fakeAuth() {
  return {
    async login() { throw new Error('unused') },
    async authenticate(token) {
      if (token !== TOKEN) throw fault('SESSION_INVALID')
      return { user: principal(), expiresAt: 1_800_000_060_000 }
    },
    async logout() {},
  }
}

function makeLimiter({ rejectBucket = null } = {}) {
  const calls = []
  return {
    calls,
    async consume(input) {
      calls.push(input)
      if (rejectBucket !== null && input.bucket === rejectBucket) {
        return { allowed: false, retryAfter: 33 }
      }
      return { allowed: true, retryAfter: 1 }
    },
  }
}

async function startServer(t, app) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))))
  return `http://127.0.0.1:${server.address().port}`
}

function assertErrorBody(body, code) {
  assert.deepEqual(Object.keys(body), ['error'])
  assert.equal(body.error.code, code)
  assert.equal(typeof body.error.message, 'string')
}

async function startImportApp(t, {
  service: overrides = {},
  limiter = makeLimiter(),
  withImport = true,
} = {}) {
  const config = readConfig(makeEnv())
  const calls = { export: 0, validate: 0, confirm: 0, status: 0 }
  const received = { validate: null, export: null, confirm: null }
  const service = {
    async exportFile(_principal, input) {
      calls.export += 1
      received.export = input
      if (input === null || typeof input !== 'object' || Object.keys(input).length !== 2) {
        throw fault('INVALID_REQUEST')
      }
      return {
        kind: 'file',
        buffer: Buffer.from(`export:${input.q}`),
        exportId: EXPORT_ID,
        expiresAt: 1_800_000_000_000,
        articleCount: 100,
        totalPendingCount: 145,
        correction: false,
      }
    },
    async validateFile(_principal, exportId, buffer) {
      calls.validate += 1
      received.validate = buffer
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw fault('INVALID_WORKBOOK')
      return { kind: 'preview', value: { exportId, previewId: PREVIEW_ID, articleCount: 0, articles: [] } }
    },
    async confirm(_principal, exportId, input) {
      calls.confirm += 1
      received.confirm = input
      if (input === null || typeof input !== 'object') throw fault('INVALID_REQUEST')
      return {
        kind: 'committed',
        value: { exportId, state: 'COMMITTED', articleCount: 1, committedCount: 1 },
      }
    },
    async status(_principal, exportId) {
      calls.status += 1
      return { exportId, state: 'NOT_COMMITTED', articleCount: 1, committedCount: 0 }
    },
    ...overrides,
  }
  const url = await startServer(t, createApp({
    config,
    auth: fakeAuth(),
    limiter,
    feedbackImport: withImport ? service : undefined,
  }))
  return { url, service, calls, received, config }
}

const jsonHeaders = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }

test('422 validate returns correction XLSX with rejected header, never JSON success', async t => {
  const bytes = Buffer.from('safe fixture response')
  let uploaded = null
  const { url } = await startImportApp(t, {
    service: {
      async validateFile(_principal, exportId, buffer) {
        uploaded = buffer
        return { kind: 'file', buffer: bytes, exportId, expiresAt: 1, correction: true }
      },
    },
  })

  const response = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: Buffer.from('request fixture'),
  })
  assert.equal(response.status, 422)
  assert.equal(response.headers.get('x-feedback-result'), 'rejected')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), XLSX_MIME)
  assert.equal(
    response.headers.get('content-disposition'),
    `attachment; filename="feedback-${EXPORT_ID}-koreksi.xlsx"`,
  )
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  assert.deepEqual(uploaded, Buffer.from('request fixture'))
})

test('201 export returns XLSX with export headers and only server-controlled filename', async t => {
  const { url, received } = await startImportApp(t)

  const response = await fetch(`${url}${BASE}`, {
    method: 'POST',
    headers: { ...jsonHeaders, Origin: 'http://localhost:5173' },
    body: JSON.stringify({ q: 'abc', batch: '' }),
  })
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('content-type'), XLSX_MIME)
  assert.equal(response.headers.get('x-export-id'), EXPORT_ID)
  assert.equal(response.headers.get('x-export-expires-at'), '1800000000000')
  assert.equal(response.headers.get('x-export-count'), '100')
  assert.equal(response.headers.get('x-export-total-pending'), '145')
  assert.equal(response.headers.get('content-disposition'), `attachment; filename="feedback-${EXPORT_ID}.xlsx"`)
  assert.match(
    response.headers.get('access-control-expose-headers') ?? '',
    /Retry-After, Content-Disposition, X-Export-Id, X-Export-Expires-At, X-Export-Count, X-Export-Total-Pending, X-Feedback-Result/,
  )
  assert.deepEqual(received.export, { q: 'abc', batch: '' })
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from('export:abc'))
})

test('validate 200 preview JSON, confirm 200 commit JSON, confirm 422 correction, status 200', async t => {
  const { url } = await startImportApp(t)

  const preview = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: Buffer.from('xlsx'),
  })
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('cache-control'), 'no-store')
  assert.equal(preview.headers.get('x-feedback-result'), null)
  assert.deepEqual(await preview.json(), {
    exportId: EXPORT_ID, previewId: PREVIEW_ID, articleCount: 0, articles: [],
  })

  const confirmed = await fetch(`${url}${BASE}/${EXPORT_ID}/confirm`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ previewId: PREVIEW_ID }),
  })
  assert.equal(confirmed.status, 200)
  assert.deepEqual(await confirmed.json(), {
    exportId: EXPORT_ID, state: 'COMMITTED', articleCount: 1, committedCount: 1,
  })

  const status = await fetch(`${url}${BASE}/${EXPORT_ID}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(status.status, 200)
  assert.deepEqual(await status.json(), {
    exportId: EXPORT_ID, state: 'NOT_COMMITTED', articleCount: 1, committedCount: 0,
  })

  const rejectUrl = await startImportApp(t, {
    service: {
      async confirm(_principal, exportId) {
        return { kind: 'file', buffer: Buffer.from('koreksi'), exportId, expiresAt: 1, correction: true }
      },
    },
  })
  const rejected = await fetch(`${rejectUrl.url}${BASE}/${EXPORT_ID}/confirm`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ previewId: PREVIEW_ID }),
  })
  assert.equal(rejected.status, 422)
  assert.equal(rejected.headers.get('x-feedback-result'), 'rejected')
  assert.equal(rejected.headers.get('content-type'), XLSX_MIME)
  assert.deepEqual(Buffer.from(await rejected.arrayBuffer()), Buffer.from('koreksi'))
})

test('auth before parsing: 401/403, malformed UUID 404, query 400, MIME 400, empty body 400', async t => {
  const { url, calls } = await startImportApp(t)

  const unauth = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { 'Content-Type': XLSX_MIME },
    body: Buffer.from('fixture'),
  })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers.get('cache-control'), 'no-store')
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')

  const badTokenApp = await startImportApp(t)
  const badToken = await fetch(`${badTokenApp.url}${BASE}/${EXPORT_ID}/status`, {
    headers: { Authorization: `Bearer ${'z'.repeat(43)}` },
  })
  assert.equal(badToken.status, 401)
  assertErrorBody(await badToken.json(), 'SESSION_INVALID')

  const badUuid = await fetch(`${url}${BASE}/not-a-uuid/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(badUuid.status, 404)
  assertErrorBody(await badUuid.json(), 'NOT_FOUND')

  for (const target of [
    `${url}${BASE}?q=abc`,
    `${url}${BASE}/${EXPORT_ID}/status?store=B001`,
    `${url}${BASE}/${EXPORT_ID}/validate?page=1`,
  ]) {
    const method = target.includes('/status') ? 'GET' : 'POST'
    const res = await fetch(target, {
      method,
      headers: method === 'POST'
        ? { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME }
        : { Authorization: `Bearer ${TOKEN}` },
    })
    assert.equal(res.status, 400, `expected 400 for ${target}`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'INVALID_REQUEST')
  }

  const wrongMime = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: Buffer.from('{}'),
  })
  assert.equal(wrongMime.status, 400)
  assertErrorBody(await wrongMime.json(), 'INVALID_REQUEST')

  const exportNoJson = await fetch(`${url}${BASE}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'text/plain' },
    body: '{"q":"","batch":""}',
  })
  assert.equal(exportNoJson.status, 400)
  assertErrorBody(await exportNoJson.json(), 'INVALID_REQUEST')

  const emptyUpload = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
  })
  assert.equal(emptyUpload.status, 400)
  assertErrorBody(await emptyUpload.json(), 'INVALID_WORKBOOK')

  assert.equal(calls.export, 0)
  assert.equal(calls.validate, 1)
})

test('413 above upload limit, 429 file limits before raw parse, 400 malformed JSON extra key', async t => {
  const limiter = makeLimiter()
  const { url, calls } = await startImportApp(t, { limiter })

  const tooBig = await fetch(`${url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: Buffer.alloc(IMPORT_LIMITS.uploadBytes + 1, 0x41),
  })
  assert.equal(tooBig.status, 413)
  assert.equal(tooBig.headers.get('cache-control'), 'no-store')
  assertErrorBody(await tooBig.json(), 'PAYLOAD_TOO_LARGE')

  const rejecting = makeLimiter({ rejectBucket: 'feedback-file-store' })
  const limited = await startImportApp(t, { limiter: rejecting })
  for (const target of [
    `${limited.url}${BASE}`,
    `${limited.url}${BASE}/${EXPORT_ID}/validate`,
    `${limited.url}${BASE}/${EXPORT_ID}/confirm`,
  ]) {
    const isValidate = target.endsWith('/validate')
    const res = await fetch(target, {
      method: 'POST',
      headers: isValidate
        ? { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME }
        : jsonHeaders,
      // Garbage body proves the file limiter rejects before any parser runs.
      body: isValidate ? Buffer.from('not-a-zip') : '{not json',
    })
    assert.equal(res.status, 429, `expected 429 for ${target}`)
    assert.equal(res.headers.get('retry-after'), '33')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'RATE_LIMITED')
  }

  // Status is read-only: no file limiter, only read-account from requireStore.
  const statusRes = await fetch(`${limited.url}${BASE}/${EXPORT_ID}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(statusRes.status, 200)

  const extra = await fetch(`${url}${BASE}`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ q: '', batch: '', storeCode: 'B001' }),
  })
  assert.equal(extra.status, 400)
  assertErrorBody(await extra.json(), 'INVALID_REQUEST')
  assert.equal(calls.export, 1)

  const accountCall = limiter.calls.find(call => call.bucket === 'feedback-file-account')
  const storeCall = limiter.calls.find(call => call.bucket === 'feedback-file-store')
  assert.equal(accountCall?.key, 'u-a')
  assert.equal(accountCall?.limit, 10)
  assert.equal(accountCall?.windowSeconds, 60)
  assert.equal(storeCall?.key, 'A492')
  assert.equal(storeCall?.limit, 20)
  assert.equal(storeCall?.windowSeconds, 60)
})

test('service faults map to JSON 503/429 and absent dependency answers 503 without breaking routes', async t => {
  const busy = await startImportApp(t, {
    service: {
      async validateFile() { throw fault('FILE_PROCESSING_BUSY') },
    },
  })
  const busyRes = await fetch(`${busy.url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: Buffer.from('fixture'),
  })
  assert.equal(busyRes.status, 429)
  assert.equal(busyRes.headers.get('retry-after'), '5')
  assertErrorBody(await busyRes.json(), 'FILE_PROCESSING_BUSY')

  const unsafe = await startImportApp(t, {
    service: {
      async validateFile() { throw fault('INVALID_WORKBOOK') },
    },
  })
  const unsafeRes = await fetch(`${unsafe.url}${BASE}/${EXPORT_ID}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: Buffer.from('not-a-zip'),
  })
  assert.equal(unsafeRes.status, 400)
  assert.equal(unsafeRes.headers.get('content-type')?.startsWith('application/json'), true)
  assertErrorBody(await unsafeRes.json(), 'INVALID_WORKBOOK')

  const downstream = await startImportApp(t, {
    service: { async status() { throw fault('SERVICE_UNAVAILABLE') } },
  })
  const downRes = await fetch(`${downstream.url}${BASE}/${EXPORT_ID}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(downRes.status, 503)
  assertErrorBody(await downRes.json(), 'SERVICE_UNAVAILABLE')

  const absent = await startImportApp(t, { withImport: false })
  for (const [method, path] of [
    ['POST', `${BASE}`],
    ['POST', `${BASE}/${EXPORT_ID}/validate`],
    ['POST', `${BASE}/${EXPORT_ID}/confirm`],
    ['GET', `${BASE}/${EXPORT_ID}/status`],
  ]) {
    const res = await fetch(`${absent.url}${path}`, {
      method,
      headers: method === 'POST' ? jsonHeaders : { Authorization: `Bearer ${TOKEN}` },
      body: method === 'POST' ? JSON.stringify({}) : undefined,
    })
    assert.equal(res.status, 503, `expected 503 for ${method} ${path}`)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'SERVICE_UNAVAILABLE')
  }

  // Old callers keep working when the dependency is absent.
  assert.equal((await fetch(`${absent.url}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })).status, 200)
  assert.equal((await fetch(`${absent.url}/`, {})).status, 200)
})