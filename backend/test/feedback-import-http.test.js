import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import ExcelJS from 'exceljs'
import { createApp } from '../src/app.js'
import { parseBucketSource } from '../src/bucket-source.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { IMPORT_LIMITS, XLSX_MIME, ZIP_MIME } from '../src/feedback-import-contract.js'
import { createFeedbackImportService } from '../src/feedback-import.js'
import { createProgressiveFeedbackImportService } from '../src/feedback-import-progressive.js'
import { createFeedbackImportStore } from '../src/feedback-import-store.js'
import { parseFeedbackWorkbook } from '../src/feedback-workbook.js'
import { AUDIT_HEADERS, createFeedbackWriter } from '../src/feedback-writer.js'
import { DATA_HEADERS, INPUT_HEADERS as INPUT_SHEET_HEADERS, dataRow } from './bucket-fixtures.js'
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
  progressive: progressiveOverrides = {},
  limiter = makeLimiter(),
  withImport = true,
  withProgressive = true,
  principalOverrides = {},
} = {}) {
  const config = readConfig(makeEnv())
  const calls = { export: 0, exportAll: 0, validate: 0, confirm: 0, status: 0 }
  const received = { validate: null, export: null, exportAll: null, confirm: null }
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
  const progressiveService = {
    async exportAll(_principal, input) {
      calls.exportAll += 1
      received.exportAll = input
      return {
        kind: 'file',
        buffer: Buffer.from('progressive-xlsx'),
        mime: XLSX_MIME,
        articleCount: 150,
        editableCount: 140,
        operatorCount: 2,
        partCount: 1,
      }
    },
    ...progressiveOverrides,
  }
  const auth = {
    ...fakeAuth(),
    async authenticate(token) {
      if (token !== TOKEN) throw fault('SESSION_INVALID')
      return { user: { ...principal(), ...principalOverrides }, expiresAt: 1_800_000_060_000 }
    },
  }
  const url = await startServer(t, createApp({
    config,
    auth,
    limiter,
    feedbackImport: withImport ? service : undefined,
    progressiveFeedbackImport: withImport && withProgressive ? progressiveService : undefined,
  }))
  return { url, service, progressiveService, calls, received, config }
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
    /Retry-After, Content-Disposition, X-Export-Id, X-Export-Expires-At, X-Export-Count, X-Export-Total-Pending, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result, X-Feedback-Legacy-Export-Id/,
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

test('POST /progressive returns 201 XLSX or ZIP with count headers, fixed filename, no-store, and exposed CORS headers', async t => {
  const xlsxApp = await startImportApp(t)
  const xlsxRes = await fetch(`${xlsxApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: { ...jsonHeaders, Origin: 'http://localhost:5173' },
    body: JSON.stringify({}),
  })
  assert.equal(xlsxRes.status, 201)
  assert.equal(xlsxRes.headers.get('cache-control'), 'no-store')
  assert.equal(xlsxRes.headers.get('content-type'), XLSX_MIME)
  assert.equal(xlsxRes.headers.get('content-disposition'), 'attachment; filename="feedback-toko.xlsx"')
  assert.equal(xlsxRes.headers.get('x-export-count'), '150')
  assert.equal(xlsxRes.headers.get('x-export-editable-count'), '140')
  assert.equal(xlsxRes.headers.get('x-export-operator-count'), '2')
  assert.equal(xlsxRes.headers.get('x-export-part-count'), '1')
  assert.match(
    xlsxRes.headers.get('access-control-expose-headers') ?? '',
    /X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count/,
  )
  assert.deepEqual(Buffer.from(await xlsxRes.arrayBuffer()), Buffer.from('progressive-xlsx'))

  const zipApp = await startImportApp(t, {
    progressive: {
      async exportAll() {
        return {
          kind: 'file',
          buffer: Buffer.from('progressive-zip'),
          mime: ZIP_MIME,
          articleCount: 251,
          editableCount: 251,
          operatorCount: 0,
          partCount: 2,
        }
      },
    },
  })
  const zipRes = await fetch(`${zipApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(zipRes.status, 201)
  assert.equal(zipRes.headers.get('cache-control'), 'no-store')
  assert.equal(zipRes.headers.get('content-type'), ZIP_MIME)
  assert.equal(zipRes.headers.get('content-disposition'), 'attachment; filename="feedback-toko.zip"')
  assert.equal(zipRes.headers.get('x-export-count'), '251')
  assert.equal(zipRes.headers.get('x-export-editable-count'), '251')
  assert.equal(zipRes.headers.get('x-export-operator-count'), '0')
  assert.equal(zipRes.headers.get('x-export-part-count'), '2')
  assert.deepEqual(Buffer.from(await zipRes.arrayBuffer()), Buffer.from('progressive-zip'))
})

test('POST /progressive enforces auth, store scope 404, 409, 413 JSON, 429, and rejects query or extra JSON', async t => {
  const { url, calls } = await startImportApp(t)

  const unauth = await fetch(`${url}${BASE}/progressive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(unauth.status, 401)
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')

  const withQuery = await fetch(`${url}${BASE}/progressive?store=B001`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(withQuery.status, 400)
  assertErrorBody(await withQuery.json(), 'INVALID_REQUEST')

  const withExtraJson = await fetch(`${url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ storeCode: 'B001' }),
  })
  assert.equal(withExtraJson.status, 400)
  assertErrorBody(await withExtraJson.json(), 'INVALID_REQUEST')

  const withArrayJson = await fetch(`${url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify([]),
  })
  assert.equal(withArrayJson.status, 400)
  assertErrorBody(await withArrayJson.json(), 'INVALID_REQUEST')
  assert.equal(calls.exportAll, 0)

  const noStoreApp = await startImportApp(t, { principalOverrides: { storeCode: '' } })
  const noStoreRes = await fetch(`${noStoreApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(noStoreRes.status, 404)
  assertErrorBody(await noStoreRes.json(), 'NOT_FOUND')

  const emptyApp = await startImportApp(t, {
    progressive: { async exportAll() { throw fault('NO_STORE_ARTICLES') } },
  })
  const emptyRes = await fetch(`${emptyApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(emptyRes.status, 409)
  assertErrorBody(await emptyRes.json(), 'NO_STORE_ARTICLES')

  const tooLargeApp = await startImportApp(t, {
    progressive: { async exportAll() { throw fault('EXPORT_PACKAGE_TOO_LARGE') } },
  })
  const tooLargeRes = await fetch(`${tooLargeApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(tooLargeRes.status, 413)
  assert.equal(tooLargeRes.headers.get('content-type')?.startsWith('application/json'), true)
  assertErrorBody(await tooLargeRes.json(), 'EXPORT_PACKAGE_TOO_LARGE')

  const busyApp = await startImportApp(t, {
    progressive: { async exportAll() { throw fault('FILE_PROCESSING_BUSY') } },
  })
  const busyRes = await fetch(`${busyApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(busyRes.status, 429)
  assert.equal(busyRes.headers.get('retry-after'), '5')
  assertErrorBody(await busyRes.json(), 'FILE_PROCESSING_BUSY')

  const limitedApp = await startImportApp(t, {
    limiter: makeLimiter({ rejectBucket: 'feedback-file-store' }),
  })
  const limitedRes = await fetch(`${limitedApp.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: '{not-json',
  })
  assert.equal(limitedRes.status, 429)
  assert.equal(limitedRes.headers.get('retry-after'), '33')
  assertErrorBody(await limitedRes.json(), 'RATE_LIMITED')

  const absentProgressive = await startImportApp(t, { withProgressive: false })
  const absentRes = await fetch(`${absentProgressive.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(absentRes.status, 503)
  assertErrorBody(await absentRes.json(), 'SERVICE_UNAVAILABLE')
})

function makeManyGroupsSource(count) {
  const dataRows = [DATA_HEADERS]
  for (let i = 0; i < count; i += 1) {
    const sku = String(i + 1).padStart(6, '0')
    dataRows.push(dataRow({
      ID: `d-${i + 1}`,
      'Key D': `evt-${i + 1}`,
      SKU: sku,
      'SKU Name': `Artikel ${i + 1}`,
      'Invoice No': String(i + 1).padStart(5, '0'),
      'Key Unique': `A492:${sku}:23-11-2026`,
    }))
  }
  return { dataRows, inputRows: [INPUT_SHEET_HEADERS] }
}

function makeFakeRedisClient(getNow) {
  const map = new Map()
  return {
    map,
    async set(key, value, options) {
      if (options?.condition === 'NX' && map.has(key)) {
        const existing = map.get(key)
        if (!existing.exat || existing.exat * 1000 > getNow()) return null
      }
      map.set(key, { value, exat: options?.expiration?.value ?? null })
      return 'OK'
    },
    async get(key) {
      const entry = map.get(key)
      if (!entry) return null
      if (entry.exat && entry.exat * 1000 <= getNow()) {
        map.delete(key)
        return null
      }
      return entry.value
    },
    async del(key) {
      map.delete(key)
      return 1
    },
  }
}

function makeFakeWritersGate() {
  let holder = null
  return {
    get holder() { return holder },
    async acquire(opId) {
      if (holder !== null) return false
      holder = opId
      return true
    },
    async release(opId) {
      if (holder !== opId) return false
      holder = null
      return true
    },
    async owner() {
      return holder
    },
  }
}

function makeFakeSheetsBackend(source, { onBusinessBatch } = {}) {
  const tables = {
    dataRows: source.dataRows.map(r => [...r]),
    inputRows: source.inputRows.map(r => [...r]),
    auditRows: [AUDIT_HEADERS],
  }
  const sheetIds = { data: 0, input: 101, audit: 202 }
  let businessBatchCalls = 0
  let allBatchCalls = 0

  const applyRequests = (requests) => {
    const nextData = tables.dataRows.map(r => [...r])
    const nextInput = tables.inputRows.map(r => [...r])
    const nextAudit = tables.auditRows.map(r => [...r])
    const targetFor = (sheetId) => {
      if (sheetId === sheetIds.data) return nextData
      if (sheetId === sheetIds.input) return nextInput
      if (sheetId === sheetIds.audit) return nextAudit
      throw new Error(`unknown sheet ${sheetId}`)
    }
    for (const req of requests) {
      if (req.appendCells) {
        const target = targetFor(req.appendCells.sheetId)
        for (const row of req.appendCells.rows) {
          target.push(row.values.map(v => v.userEnteredValue.stringValue))
        }
      } else if (req.updateCells) {
        const { range, rows } = req.updateCells
        const target = targetFor(range.sheetId)
        target[range.startRowIndex][range.startColumnIndex] = rows[0].values[0].userEnteredValue.stringValue
      }
    }
    tables.dataRows.splice(0, tables.dataRows.length, ...nextData)
    tables.inputRows.splice(0, tables.inputRows.length, ...nextInput)
    tables.auditRows.splice(0, tables.auditRows.length, ...nextAudit)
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
          return { data: { values: tables.auditRows.map(r => [...r]) } }
        },
        async batchGet(params) {
          const valueRanges = params.ranges.map((range) => {
            if (range.includes('!A:J')) return { range, values: tables.auditRows.map(r => [...r]) }
            if (range.includes('Input')) return { range, values: tables.inputRows.map(r => [...r]) }
            return { range, values: tables.dataRows.map(r => [...r]) }
          })
          return { data: { valueRanges } }
        },
      },
      async batchUpdate(params, options) {
        allBatchCalls += 1
        const requests = params.requestBody.requests
        const isPrepare = requests.every(r => r.appendCells?.sheetId === sheetIds.audit)
        if (!isPrepare) {
          businessBatchCalls += 1
          if (typeof onBusinessBatch === 'function') {
            return onBusinessBatch({
              params,
              options,
              apply: () => applyRequests(requests),
              callNumber: businessBatchCalls,
            })
          }
        }
        applyRequests(requests)
        return { data: {} }
      },
    },
  }

  return {
    sheets,
    tables,
    get businessBatchCalls() { return businessBatchCalls },
    get allBatchCalls() { return allBatchCalls },
  }
}

async function editFeedbackWorkbook(buffer, editsByRowIndex) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  const sheet = wb.getWorksheet('Feedback')
  for (const [excelRow, values] of Object.entries(editsByRowIndex)) {
    const rowNum = Number(excelRow)
    values.forEach((val, idx) => {
      const cell = sheet.getCell(rowNum, 8 + idx)
      cell.value = val
      cell.numFmt = '@'
    })
  }
  return Buffer.from(await wb.xlsx.writeBuffer())
}

async function startRealProgressiveApp(t, { groupCount = 150, onBusinessBatch, invalidateBucketCache, workbooks } = {}) {
  const config = readConfig(makeEnv())
  let clock = Date.UTC(2026, 10, 29, 0, 0, 0)
  const source = makeManyGroupsSource(groupCount)
  const sheetsBackend = makeFakeSheetsBackend(source, { onBusinessBatch })
  const writers = makeFakeWritersGate()
  const redisClient = makeFakeRedisClient(() => clock)
  const store = createFeedbackImportStore({ client: redisClient, namespace: 'test', now: () => clock })
  const writer = createFeedbackWriter({
    sheets: sheetsBackend.sheets,
    writers,
    config,
    now: () => clock,
  })
  const options = {
    tpSlocs: [
      { id: 'tp', label: 'TP Tersedia', kind: 'TP' },
      { id: 'not', label: 'Tidak di TP', kind: 'NOT_TP' },
    ],
    reasons: [
      { id: 'sold', label: 'Terjual', kind: 'SOLD' },
      { id: 'general', label: 'Alasan umum', kind: 'GENERAL' },
    ],
  }
  const loadFreshBucketSource = async () => ({
    ...parseBucketSource({
      dataRows: sheetsBackend.tables.dataRows,
      inputRows: sheetsBackend.tables.inputRows,
    }),
    fetchedAt: new Date(clock).toISOString(),
    businessTimezone: 'Asia/Jakarta',
  })
  const loadFreshFeedbackOptions = async () => ({
    ...options,
    fetchedAt: new Date(clock).toISOString(),
    businessTimezone: 'Asia/Jakarta',
  })
  const feedbackImport = createFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store,
    writer,
    invalidateBucketCache: async () => {},
    now: () => clock,
  })
  const progressiveFeedbackImport = createProgressiveFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store,
    writer,
    invalidateBucketCache: invalidateBucketCache ?? (async () => {}),
    ...(workbooks ? { workbooks } : {}),
    now: () => clock,
  })

  const TOKEN_B = 'b'.repeat(43)
  const auth = {
    async login() { throw new Error('unused') },
    async authenticate(token) {
      if (token === TOKEN) {
        return { user: principal(), expiresAt: clock + 60_000 }
      }
      if (token === TOKEN_B) {
        return {
          user: { ...principal(), id: 'u-b', storeCode: 'B999', storeName: 'Toko B' },
          expiresAt: clock + 60_000,
        }
      }
      throw fault('SESSION_INVALID')
    },
    async logout() {},
  }
  const limiter = {
    async consume() { return { allowed: true, retryAfter: 1 } },
  }
  const url = await startServer(t, createApp({
    config,
    auth,
    limiter,
    feedbackImport,
    progressiveFeedbackImport,
  }))
  return {
    url,
    TOKEN_B,
    sheetsBackend,
    writers,
    store,
    advanceClock(ms) { clock += ms },
  }
}

test('E2E HTTP progressive 150->20+130: single business batch, continuation round 2, re-upload original skips DONE, read-only status/correction', async t => {
  const env = await startRealProgressiveApp(t, { groupCount: 150 })
  const tpValid = ['TP Tersedia', '1.5', '000123', '', '', '', '', '']
  const tpInvalid = ['TP Asing', '1.5', '000123', '', '', '', '', '']

  // 1) Export all 150
  const expRes = await fetch(`${env.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(expRes.status, 201)
  const originalXlsx = Buffer.from(await expRes.arrayBuffer())

  // 2) Edit 20 valid + 10 invalid + 120 blank
  const edits = {}
  for (let r = 2; r <= 21; r += 1) edits[r] = tpValid
  for (let r = 22; r <= 31; r += 1) edits[r] = tpInvalid
  const round1Xlsx = await editFeedbackWorkbook(originalXlsx, edits)

  // 3) Validate -> 200 Preview, 0 Sheets writes
  const valRes = await fetch(`${env.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: round1Xlsx,
  })
  assert.equal(valRes.status, 200)
  const preview = await valRes.json()
  assert.equal(preview.state, 'PREVIEW')
  assert.deepEqual(
    [preview.articleCount, preview.readyCount, preview.invalidCount, preview.blankCount, preview.remainingCount],
    [150, 20, 10, 120, 130],
  )
  assert.equal(env.sheetsBackend.allBatchCalls, 0)

  // 4) Status before confirm -> NOT_COMMITTED (read-only)
  const stBefore = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(stBefore.status, 200)
  assert.deepEqual(await stBefore.json(), { previewId: preview.previewId, state: 'NOT_COMMITTED' })
  assert.equal(env.sheetsBackend.allBatchCalls, 0)

  // 5) Confirm -> 200 Committed, exactly 1 business batchUpdate, 20 Input rows, 20 Done/NO, 0 for 130
  const confRes = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/confirm`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(confRes.status, 200)
  const receipt = await confRes.json()
  assert.equal(receipt.state, 'COMMITTED')
  assert.equal(receipt.committedCount, 20)
  assert.ok(receipt.correctionId)
  assert.equal(env.sheetsBackend.businessBatchCalls, 1)
  assert.equal(env.sheetsBackend.tables.inputRows.length, 21) // header + 20
  assert.ok(env.sheetsBackend.tables.inputRows.slice(1).every(r => r[3] === 'Not Done'))
  const doneDataRows = env.sheetsBackend.tables.dataRows.slice(1).filter(r => r[13] === 'Done' && r[19] === 'NO')
  assert.equal(doneDataRows.length, 20)
  assert.equal(env.sheetsBackend.tables.auditRows.length, 21) // header + 20
  assert.ok(env.sheetsBackend.tables.auditRows.slice(1).every(r => r[9] === 'COMMITTED'))

  // 6) Status & Correction download after commit are read-only (no additional Sheets writes)
  const batchCallsAfterRound1 = env.sheetsBackend.allBatchCalls
  const stAfter = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(stAfter.status, 200)
  const statusCommitted = await stAfter.json()
  assert.equal(statusCommitted.state, 'COMMITTED')
  assert.equal(statusCommitted.correctionId, receipt.correctionId)

  const corrRes = await fetch(`${env.url}${BASE}/progressive/corrections/${receipt.correctionId}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(corrRes.status, 200)
  assert.equal(corrRes.headers.get('content-type'), XLSX_MIME)
  assert.equal(
    corrRes.headers.get('content-disposition'),
    `attachment; filename="feedback-${receipt.correctionId}-lanjutan.xlsx"`,
  )
  assert.equal(env.sheetsBackend.allBatchCalls, batchCallsAfterRound1)

  const continuationXlsx = Buffer.from(await corrRes.arrayBuffer())
  const parsedCont = await parseFeedbackWorkbook(continuationXlsx)
  assert.equal(parsedCont.rows.length, 130)
  const committedIds = new Set(preview.articles.map(a => a.id))
  assert.ok(parsedCont.rows.every(row => !committedIds.has(row.articleId)))

  // 7) Round 2: fix 5 invalid rows in continuation file and commit
  const round2Edits = {}
  for (let r = 2; r <= 6; r += 1) round2Edits[r] = tpValid
  const round2Xlsx = await editFeedbackWorkbook(continuationXlsx, round2Edits)
  const val2Res = await fetch(`${env.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: round2Xlsx,
  })
  assert.equal(val2Res.status, 200)
  const prev2 = await val2Res.json()
  assert.equal(prev2.state, 'PREVIEW')
  assert.equal(prev2.readyCount, 5)
  assert.equal(prev2.remainingCount, 125)

  const conf2Res = await fetch(`${env.url}${BASE}/progressive/operations/${prev2.previewId}/confirm`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(conf2Res.status, 200)
  assert.equal((await conf2Res.json()).committedCount, 5)
  assert.equal(env.sheetsBackend.tables.inputRows.length, 26) // header + 25

  // 8) Re-upload original 150-row file -> skips the 25 DONE rows, no duplicate writes
  const reValRes = await fetch(`${env.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: round1Xlsx,
  })
  assert.equal(reValRes.status, 200)
  const reVal = await reValRes.json()
  assert.equal(reVal.state, 'NO_WRITE')
  assert.equal(reVal.skippedCount, 25)
  assert.equal(reVal.readyCount, 0)
  assert.equal(env.sheetsBackend.tables.inputRows.length, 26)

  // 9) Cross-account / cross-store isolation -> 404
  const foreignStatus = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/status`, {
    headers: { Authorization: `Bearer ${env.TOKEN_B}` },
  })
  assert.equal(foreignStatus.status, 404)
  const foreignCorr = await fetch(`${env.url}${BASE}/progressive/corrections/${receipt.correctionId}`, {
    headers: { Authorization: `Bearer ${env.TOKEN_B}` },
  })
  assert.equal(foreignCorr.status, 404)
})

test('E2E HTTP progressive: timeout applied vs unapplied, concurrent confirms, legacy 409 header, structure 422, and expiry', async t => {
  const tpValid = ['TP Tersedia', '1.5', '000123', '', '', '', '', '']

  // 1) Timeout AFTER Sheets applied business batch -> read-back proves COMMITTED, gate released
  const appliedEnv = await startRealProgressiveApp(t, {
    groupCount: 2,
    onBusinessBatch: ({ apply }) => {
      apply()
      throw new Error('upstream timeout after apply')
    },
  })
  const exp1 = Buffer.from(await (await fetch(`${appliedEnv.url}${BASE}/progressive`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })).arrayBuffer())
  const edited1 = await editFeedbackWorkbook(exp1, { 2: tpValid })
  const prev1 = await (await fetch(`${appliedEnv.url}${BASE}/progressive/validate`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME }, body: edited1,
  })).json()
  const conf1 = await fetch(`${appliedEnv.url}${BASE}/progressive/operations/${prev1.previewId}/confirm`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })
  assert.equal(conf1.status, 200)
  assert.equal((await conf1.json()).state, 'COMMITTED')
  assert.equal(appliedEnv.writers.holder, null)

  // Replay confirm after commit -> 200 COMMITTED, no extra write, gate still released
  const replay1 = await fetch(`${appliedEnv.url}${BASE}/progressive/operations/${prev1.previewId}/confirm`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })
  assert.equal(replay1.status, 200)
  assert.equal((await replay1.json()).committedCount, 1)
  assert.equal(appliedEnv.sheetsBackend.businessBatchCalls, 1)
  assert.equal(appliedEnv.writers.holder, null)

  // 2) Timeout BEFORE Sheets applied -> 409 WRITE_UNCONFIRMED, gate held, status UNCONFIRMED, correction 409
  const unappliedEnv = await startRealProgressiveApp(t, {
    groupCount: 2,
    onBusinessBatch: () => {
      throw new Error('upstream timeout before apply')
    },
  })
  const exp2 = Buffer.from(await (await fetch(`${unappliedEnv.url}${BASE}/progressive`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })).arrayBuffer())
  const edited2 = await editFeedbackWorkbook(exp2, { 2: tpValid })
  const prev2 = await (await fetch(`${unappliedEnv.url}${BASE}/progressive/validate`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME }, body: edited2,
  })).json()
  const conf2 = await fetch(`${unappliedEnv.url}${BASE}/progressive/operations/${prev2.previewId}/confirm`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })
  assert.equal(conf2.status, 409)
  assertErrorBody(await conf2.json(), 'WRITE_UNCONFIRMED')
  assert.equal(unappliedEnv.writers.holder, prev2.previewId)
  assert.equal(unappliedEnv.sheetsBackend.businessBatchCalls, 1)

  const st2 = await fetch(`${unappliedEnv.url}${BASE}/progressive/operations/${prev2.previewId}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(st2.status, 200)
  assert.deepEqual(await st2.json(), { previewId: prev2.previewId, state: 'UNCONFIRMED' })
  assert.equal(unappliedEnv.writers.holder, prev2.previewId) // status never unlocks gate!

  const op2 = await unappliedEnv.store.getOperation(prev2.previewId)
  const corr2 = await fetch(`${unappliedEnv.url}${BASE}/progressive/corrections/${op2.correctionId}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(corr2.status, 409)
  assertErrorBody(await corr2.json(), 'WRITE_UNCONFIRMED')

  // 3) Concurrent confirms: exactly 1 writes, other gets 409 WRITE_BUSY
  let releaseSlow
  const enteredSlow = new Promise((resolve) => { releaseSlow = resolve })
  let unblockSlow
  const slowGate = new Promise((resolve) => { unblockSlow = resolve })
  const raceEnv = await startRealProgressiveApp(t, {
    groupCount: 2,
    onBusinessBatch: async ({ apply }) => {
      releaseSlow()
      await slowGate
      apply()
      return { data: {} }
    },
  })
  const exp3 = Buffer.from(await (await fetch(`${raceEnv.url}${BASE}/progressive`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })).arrayBuffer())
  const edited3 = await editFeedbackWorkbook(exp3, { 2: tpValid })
  const prev3 = await (await fetch(`${raceEnv.url}${BASE}/progressive/validate`, {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME }, body: edited3,
  })).json()
  const reqA = fetch(`${raceEnv.url}${BASE}/progressive/operations/${prev3.previewId}/confirm`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })
  let resA
  try {
    await enteredSlow
    const reqB = await fetch(`${raceEnv.url}${BASE}/progressive/operations/${prev3.previewId}/confirm`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
    })
    assert.equal(reqB.status, 409)
    const bodyB = await reqB.json()
    assert.ok(bodyB.error.code === 'WRITE_BUSY' || bodyB.error.code === 'WRITE_UNCONFIRMED')
  } finally {
    unblockSlow()
    resA = await reqA
  }
  assert.equal(resA.status, 200)
  assert.equal(raceEnv.sheetsBackend.businessBatchCalls, 1)

  // 4) Legacy v1 template uploaded to progressive/validate -> 409 LEGACY_TEMPLATE + X-Feedback-Legacy-Export-Id
  const v1Res = await fetch(`${appliedEnv.url}${BASE}`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({ q: '', batch: '' }),
  })
  assert.equal(v1Res.status, 201)
  const v1ExportId = v1Res.headers.get('x-export-id')
  const v1Xlsx = Buffer.from(await v1Res.arrayBuffer())
  const legacyRes = await fetch(`${appliedEnv.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME, Origin: 'http://localhost:5173' },
    body: v1Xlsx,
  })
  assert.equal(legacyRes.status, 409)
  assert.equal(legacyRes.headers.get('x-feedback-legacy-export-id'), v1ExportId)
  const legacyBody = await legacyRes.json()
  assertErrorBody(legacyBody, 'LEGACY_TEMPLATE')
  assert.equal(legacyBody.error.message.includes(v1ExportId), false)

  // 5) Structure error (tampered SKU) -> 422 XLSX with X-Feedback-Result: rejected
  const wbTamper = new ExcelJS.Workbook()
  await wbTamper.xlsx.load(exp1)
  wbTamper.getWorksheet('Feedback').getCell(2, 5).value = 'TAMPERED'
  const tamperedBuf = Buffer.from(await wbTamper.xlsx.writeBuffer())
  const tamperRes = await fetch(`${appliedEnv.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: tamperedBuf,
  })
  assert.equal(tamperRes.status, 422)
  assert.equal(tamperRes.headers.get('x-feedback-result'), 'rejected')
  assert.equal(tamperRes.headers.get('content-type'), XLSX_MIME)

  // 6) Snapshot expiry -> 404 NOT_FOUND on validate and status
  appliedEnv.advanceClock(IMPORT_LIMITS.exportTtlSeconds * 1000 + 1000)
  const expiredVal = await fetch(`${appliedEnv.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: edited1,
  })
  assert.equal(expiredVal.status, 404)
  assertErrorBody(await expiredVal.json(), 'NOT_FOUND')
})

test('E2E HTTP progressive: delivery failure after commit keeps status COMMITTED and allows read-only re-download with zero extra writes', async t => {
  const { buildProgressiveFeedbackWorkbook } = await import('../src/feedback-workbook.js')
  const tpValid = ['TP Tersedia', '1.5', '000123', '', '', '', '', '']
  let failDownloadOnce = true
  let committed = false

  const env = await startRealProgressiveApp(t, {
    groupCount: 3,
    invalidateBucketCache: async () => { throw new Error('cache invalidation failed') },
    workbooks: {
      async buildProgressiveFeedbackWorkbook(args) {
        if (committed && failDownloadOnce) {
          failDownloadOnce = false
          throw fault('SERVICE_UNAVAILABLE')
        }
        return buildProgressiveFeedbackWorkbook(args)
      },
      parseFeedbackWorkbook,
    },
  })

  const expBuf = Buffer.from(await (await fetch(`${env.url}${BASE}/progressive`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })).arrayBuffer())
  const edited = await editFeedbackWorkbook(expBuf, { 2: tpValid })
  const preview = await (await fetch(`${env.url}${BASE}/progressive/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: edited,
  })).json()
  assert.equal(preview.state, 'PREVIEW')

  // Confirm succeeds despite invalidateBucketCache throwing
  const confRes = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/confirm`, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify({}),
  })
  assert.equal(confRes.status, 200)
  const receipt = await confRes.json()
  assert.equal(receipt.state, 'COMMITTED')
  assert.equal(receipt.committedCount, 1)
  assert.ok(receipt.correctionId)
  committed = true
  const batchCallsAfterCommit = env.sheetsBackend.allBatchCalls
  assert.equal(env.sheetsBackend.businessBatchCalls, 1)

  // First download fails (simulated post-commit delivery failure)
  const failedDl = await fetch(`${env.url}${BASE}/progressive/corrections/${receipt.correctionId}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(failedDl.status, 503)
  assertErrorBody(await failedDl.json(), 'SERVICE_UNAVAILABLE')

  // Status still reports COMMITTED with the same correctionId, zero extra Sheets writes
  const stRes = await fetch(`${env.url}${BASE}/progressive/operations/${preview.previewId}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(stRes.status, 200)
  const status = await stRes.json()
  assert.equal(status.state, 'COMMITTED')
  assert.equal(status.correctionId, receipt.correctionId)

  // Second download succeeds read-only with zero extra Sheets writes
  const okDl = await fetch(`${env.url}${BASE}/progressive/corrections/${receipt.correctionId}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(okDl.status, 200)
  assert.equal(okDl.headers.get('content-type'), XLSX_MIME)
  const parsed = await parseFeedbackWorkbook(Buffer.from(await okDl.arrayBuffer()))
  assert.equal(parsed.rows.length, 2)
  assert.equal(env.sheetsBackend.allBatchCalls, batchCallsAfterCommit)
  assert.equal(env.sheetsBackend.businessBatchCalls, 1)
})

test('E2E HTTP v1 endpoints reject v2 progressive snapshots with 404 NOT_FOUND and v2 metadata with 422 INVALID_METADATA', async t => {
  const env = await startRealProgressiveApp(t, { groupCount: 2 })

  // Export v2 progressive workbook and extract its v2 exportId
  const v2ExpRes = await fetch(`${env.url}${BASE}/progressive`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({}),
  })
  assert.equal(v2ExpRes.status, 201)
  const v2Buf = Buffer.from(await v2ExpRes.arrayBuffer())
  const v2Parsed = await parseFeedbackWorkbook(v2Buf)
  const v2ExportId = v2Parsed.metadata.exportId
  assert.equal(v2Parsed.metadata.templateVersion, '2')

  // v1 endpoints must reject v2 snapshot with 404 NOT_FOUND
  const v1StatusOnV2 = await fetch(`${env.url}${BASE}/${v2ExportId}/status`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  })
  assert.equal(v1StatusOnV2.status, 404)
  assertErrorBody(await v1StatusOnV2.json(), 'NOT_FOUND')

  const v1ValOnV2 = await fetch(`${env.url}${BASE}/${v2ExportId}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: v2Buf,
  })
  assert.equal(v1ValOnV2.status, 404)
  assertErrorBody(await v1ValOnV2.json(), 'NOT_FOUND')

  const v1ConfirmOnV2 = await fetch(`${env.url}${BASE}/${v2ExportId}/confirm`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ previewId: PREVIEW_ID }),
  })
  assert.equal(v1ConfirmOnV2.status, 404)
  assertErrorBody(await v1ConfirmOnV2.json(), 'NOT_FOUND')

  // Export v1 workbook, then upload a v2 workbook with matching exportId -> 422 INVALID_METADATA
  const v1ExpRes = await fetch(`${env.url}${BASE}`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ q: '', batch: '' }),
  })
  assert.equal(v1ExpRes.status, 201)
  const v1ExportId = v1ExpRes.headers.get('x-export-id')

  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(v2Buf)
  const metaSheet = wb.getWorksheet('Metadata')
  for (let row = 1; row <= metaSheet.rowCount; row += 1) {
    if (String(metaSheet.getCell(row, 1).value) === 'exportId') {
      metaSheet.getCell(row, 2).value = v1ExportId
    }
  }
  const forgedV2Buf = Buffer.from(await wb.xlsx.writeBuffer())

  const v1ValV2Meta = await fetch(`${env.url}${BASE}/${v1ExportId}/validate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': XLSX_MIME },
    body: forgedV2Buf,
  })
  assert.equal(v1ValV2Meta.status, 422)
  assert.equal(v1ValV2Meta.headers.get('x-feedback-result'), 'rejected')
  const correctionWb = new ExcelJS.Workbook()
  await correctionWb.xlsx.load(Buffer.from(await v1ValV2Meta.arrayBuffer()))
  const reportSheet = correctionWb.getWorksheet('Kesalahan File')
  const reportText = []
  reportSheet.eachRow(row => reportText.push(row.values.join(' ')))
  assert.match(reportText.join('\n'), /metadata template tidak sesuai/i)
})