import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { FILE_RATE_LIMITS, IMPORT_LIMITS, XLSX_MIME } from '../src/feedback-import-contract.js'
import { createSourceImportService, DATA_HEADERS } from '../src/source-import-service.js'
import { makeEnv } from './helpers.js'

const BASE = '/api/v1/source-import'
const PREVIEW_ID = '00000000-0000-4000-8000-000000000002'
const OTHER_PREVIEW_ID = '00000000-0000-4000-8000-000000000003'
const TOKEN = { role1: 'a'.repeat(43), role2: 'b'.repeat(43), role3: 'c'.repeat(43), role1b: 'd'.repeat(43) }
const EXPIRED_TOKEN = 'e'.repeat(43)

const SALES = '12.50'
const ROW_VALUES = ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', 'Artikel', 'Incomplete', SALES, '1']

function principal(roleId = '1') {
  return { id: `u-${roleId}`, nik: '00123', name: 'PIC ' + roleId, roleId, storeCode: 'A492', storeName: 'Toko A' }
}

function fakeAuth() {
  const roles = new Map([
    [TOKEN.role1, '1'],
    [TOKEN.role2, '2'],
    [TOKEN.role3, '3'],
    [TOKEN.role1b, '1'],
  ])
  return {
    async authenticate(token) {
      if (token === EXPIRED_TOKEN) throw fault('SESSION_INVALID')
      const roleId = roles.get(token)
      if (roleId === undefined) throw fault('SESSION_INVALID')
      // Second role-1 token is a separate session of the same account.
      const sameAccount = token === TOKEN.role1b
      return {
        user: {
          ...principal(roleId),
          id: sameAccount ? 'u-1' : `u-${roleId}`,
          name: sameAccount ? 'PIC 1' : 'PIC ' + roleId,
        },
        expiresAt: 1_800_000_060_000,
      }
    },
  }
}

function makeLimiter({ rejectBucket = null } = {}) {
  const calls = []
  return {
    calls,
    async consume(input) {
      calls.push(input)
      if (rejectBucket !== null && input.bucket === rejectBucket) return { allowed: false, retryAfter: 33 }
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

function makePreview(previewId = PREVIEW_ID) {
  return {
    total: 2,
    fresh: 1,
    duplicate: 1,
    invalid: 0,
    rows: [
      {
        rowNumber: 2,
        values: [...ROW_VALUES],
        issues: [],
        classification: 'fresh',
        reason: 'Kejadian baru',
        keyD: 'A398SKU04/01/2026 10:30:00',
      },
      {
        rowNumber: 3,
        values: [...ROW_VALUES],
        issues: [],
        classification: 'duplicate',
        reason: 'Key D sudah ada',
        batch: 'Batch : 01-03-2026',
      },
    ],
    historyIssues: [],
    canConfirm: true,
    previewId,
    batch: 'Batch : 01-04-2026',
  }
}

async function startFakeApp(t, { overrides = {}, limiter = makeLimiter(), withSourceImport = true } = {}) {
  const calls = { preview: 0, confirm: 0, status: 0 }
  const received = { preview: null, confirm: null, principals: [] }
  const sourceImport = {
    async preview(actor, bytes) {
      calls.preview += 1
      received.preview = bytes
      received.principals.push(actor)
      return makePreview()
    },
    async confirm(actor, previewId) {
      calls.confirm += 1
      received.confirm = previewId
      received.principals.push(actor)
      return { inserted: 1, skipped: 1, batch: 'Batch : 01-04-2026' }
    },
    async status(actor, previewId) {
      calls.status += 1
      received.status = previewId
      received.principals.push(actor)
      return {
        completedSteps: 4,
        totalSteps: 4,
        phase: 'committed',
        receipt: { inserted: 1, skipped: 1, batch: 'Batch : 01-04-2026' },
      }
    },
    ...overrides,
  }
  const config = readConfig(makeEnv())
  const url = await startServer(t, createApp({
    config,
    auth: fakeAuth(),
    limiter,
    sourceImport: withSourceImport ? sourceImport : undefined,
  }))
  return { url, sourceImport, calls, received }
}

const xlsxHeaders = { 'Content-Type': XLSX_MIME }
const authHeaders = token => ({ Authorization: `Bearer ${token}` })
const jsonAuth = token => ({ ...authHeaders(token), 'Content-Type': 'application/json' })

const postPreview = (url, token, { headers = {}, body = Buffer.from('fixture') } = {}) => fetch(`${url}${BASE}/preview`, {
  method: 'POST',
  headers: { ...(token ? authHeaders(token) : {}), ...xlsxHeaders, ...headers },
  body,
})

const postConfirm = (url, token, { headers = {}, body = JSON.stringify({ previewId: PREVIEW_ID }) } = {}) => fetch(`${url}${BASE}/confirm`, {
  method: 'POST',
  headers: { ...(token ? authHeaders(token) : {}), 'Content-Type': 'application/json', ...headers },
  body,
})

const getStatus = (url, token, previewId = PREVIEW_ID, { headers = {}, query = '' } = {}) => fetch(`${url}${BASE}/operations/${previewId}/status${query}`, {
  headers: { ...(token ? authHeaders(token) : {}), ...headers },
})

test('role matrix: role 1 and 2 allowed, role 3 denied with zero service calls before parsing', async t => {
  const { url, calls } = await startFakeApp(t)

  for (const [role, expected] of [['1', 200], ['2', 200], ['3', 403]]) {
    const response = await postPreview(url, TOKEN[`role${role}`])
    assert.equal(response.status, expected, `preview role ${role}`)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    if (expected === 403) assertErrorBody(await response.json(), 'ACCESS_DENIED')
  }
  assert.equal(calls.preview, 2)

  const beforeConfirm = calls.confirm
  for (const [role, expected] of [['1', 200], ['2', 200], ['3', 403]]) {
    const response = await postConfirm(url, TOKEN[`role${role}`])
    assert.equal(response.status, expected, `confirm role ${role}`)
    if (expected === 403) assertErrorBody(await response.json(), 'ACCESS_DENIED')
  }
  assert.equal(calls.confirm, beforeConfirm + 2)

  // Role 3 denial happens before the body parser: garbage JSON stays 403, not 400.
  const deniedGarbage = await postConfirm(url, TOKEN.role3, { body: '{not json' })
  assert.equal(deniedGarbage.status, 403)
  assertErrorBody(await deniedGarbage.json(), 'ACCESS_DENIED')
  assert.equal(calls.confirm, beforeConfirm + 2)

  // Role 3 denial happens before the raw upload parser: oversized body stays 403, not 413.
  const deniedBig = await postPreview(url, TOKEN.role3, { body: Buffer.alloc(IMPORT_LIMITS.uploadBytes + 1, 0x41) })
  assert.equal(deniedBig.status, 403)
  assertErrorBody(await deniedBig.json(), 'ACCESS_DENIED')
  assert.equal(calls.preview, 2)
})

test('preview authenticates, redacts sales value, keeps row detail, and never echoes the workbook', async t => {
  const { url, received } = await startFakeApp(t)

  const unauth = await postPreview(url, null)
  assert.equal(unauth.status, 401)
  assert.equal(unauth.headers.get('cache-control'), 'no-store')
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')

  const expired = await postPreview(url, EXPIRED_TOKEN)
  assert.equal(expired.status, 401)
  assertErrorBody(await expired.json(), 'SESSION_INVALID')

  const malformed = await postPreview(url, null, { headers: { Authorization: 'Bearer short' } })
  assert.equal(malformed.status, 401)
  assertErrorBody(await malformed.json(), 'SESSION_INVALID')

  const response = await postPreview(url, TOKEN.role1, { body: Buffer.from('raw-xlsx-bytes') })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(received.preview), Buffer.from('raw-xlsx-bytes'))
  const text = await response.text()
  assert.equal(text.includes(SALES), false, 'sales value must not leak')
  assert.equal(text.includes('raw-xlsx-bytes'), false, 'workbook bytes must not be echoed')
  const body = JSON.parse(text)
  assert.equal(body.previewId, PREVIEW_ID)
  assert.equal(body.batch, 'Batch : 01-04-2026')
  assert.deepEqual([body.total, body.fresh, body.duplicate, body.invalid, body.canConfirm], [2, 1, 1, 0, true])
  assert.equal(body.rows.length, 2)
  assert.equal(body.rows[0].values.length, 12)
  assert.equal(body.rows[0].values[10], '')
  assert.equal(body.rows[0].classification, 'fresh')
  assert.equal(body.rows[1].batch, 'Batch : 01-03-2026')
  assert.equal(body.rows[0].rowNumber, 2)
})

test('preview accepts CSV with the same authorization and size limits', async t => {
  const { url, received } = await startFakeApp(t)
  const response = await postPreview(url, TOKEN.role1, { headers: { 'Content-Type': 'text/csv' }, body: Buffer.from('csv-data') })
  assert.equal(response.status, 200)
  assert.deepEqual(Buffer.from(received.preview), Buffer.from('csv-data'))
  const denied = await postPreview(url, TOKEN.role3, { headers: { 'Content-Type': 'text/csv' } })
  assert.equal(denied.status, 403)
  const large = await postPreview(url, TOKEN.role1, { headers: { 'Content-Type': 'text/csv' }, body: Buffer.alloc(IMPORT_LIMITS.uploadBytes + 1, 0x41) })
  assert.equal(large.status, 413)
})

test('preview rejects oversized upload with PAYLOAD_TOO_LARGE before the service runs', async t => {
  const { url, calls } = await startFakeApp(t)
  const response = await postPreview(url, TOKEN.role1, { body: Buffer.alloc(IMPORT_LIMITS.uploadBytes + 1, 0x41) })
  assert.equal(response.status, 413)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assertErrorBody(await response.json(), 'PAYLOAD_TOO_LARGE')
  assert.equal(calls.preview, 0)
})

test('file rate limits run before parser and use the shared account/store buckets', async t => {
  const limiter = makeLimiter({ rejectBucket: 'feedback-file-store' })
  const { url, calls } = await startFakeApp(t, { limiter })

  const limitedPreview = await postPreview(url, TOKEN.role1, { body: Buffer.from('not-a-zip') })
  assert.equal(limitedPreview.status, 429)
  assert.equal(limitedPreview.headers.get('retry-after'), '33')
  assert.equal(limitedPreview.headers.get('cache-control'), 'no-store')
  assertErrorBody(await limitedPreview.json(), 'RATE_LIMITED')

  const limitedConfirm = await postConfirm(url, TOKEN.role1, { body: '{not json' })
  assert.equal(limitedConfirm.status, 429)
  assert.equal(limitedConfirm.headers.get('retry-after'), '33')
  assertErrorBody(await limitedConfirm.json(), 'RATE_LIMITED')
  assert.equal(calls.preview, 0)
  assert.equal(calls.confirm, 0)

  const accountCall = limiter.calls.find(call => call.bucket === FILE_RATE_LIMITS.account.bucket)
  const storeCall = limiter.calls.find(call => call.bucket === FILE_RATE_LIMITS.store.bucket)
  assert.equal(accountCall?.key, 'u-1')
  assert.equal(accountCall?.limit, FILE_RATE_LIMITS.account.limit)
  assert.equal(accountCall?.windowSeconds, FILE_RATE_LIMITS.account.windowSeconds)
  assert.equal(storeCall?.key, 'A492')
  assert.equal(storeCall?.limit, FILE_RATE_LIMITS.store.limit)
  assert.equal(storeCall?.windowSeconds, FILE_RATE_LIMITS.store.windowSeconds)
})

test('confirm requires a strict JSON body and maps service conflicts to 409', async t => {
  const { url, calls } = await startFakeApp(t)

  const unauth = await postConfirm(url, null)
  assert.equal(unauth.status, 401)
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')

  const expired = await postConfirm(url, EXPIRED_TOKEN)
  assert.equal(expired.status, 401)
  assertErrorBody(await expired.json(), 'SESSION_INVALID')

  const malformed = await postConfirm(url, null, { headers: { Authorization: 'Bearer short' } })
  assert.equal(malformed.status, 401)
  assertErrorBody(await malformed.json(), 'SESSION_INVALID')

  for (const bad of [
    '{}',
    JSON.stringify({ previewId: 'not-a-uuid' }),
    JSON.stringify({ previewId: PREVIEW_ID, extra: true }),
    JSON.stringify([]),
    '{not json',
  ]) {
    const response = await postConfirm(url, TOKEN.role1, { body: bad })
    assert.equal(response.status, 400, bad)
    assertErrorBody(await response.json(), 'INVALID_REQUEST')
  }
  assert.equal(calls.confirm, 0)

  const wrongMime = await fetch(`${url}${BASE}/confirm`, {
    method: 'POST',
    headers: { ...authHeaders(TOKEN.role1), 'Content-Type': 'text/plain' },
    body: JSON.stringify({ previewId: PREVIEW_ID }),
  })
  assert.equal(wrongMime.status, 400)
  assertErrorBody(await wrongMime.json(), 'INVALID_REQUEST')
  assert.equal(calls.confirm, 0)

  const changed = await startFakeApp(t, {
    overrides: { async confirm() { throw fault('PREVIEW_CHANGED') } },
  })
  const changedRes = await postConfirm(changed.url, TOKEN.role2)
  assert.equal(changedRes.status, 409)
  assert.equal(changedRes.headers.get('cache-control'), 'no-store')
  assertErrorBody(await changedRes.json(), 'PREVIEW_CHANGED')

  const expiredPreview = await startFakeApp(t, {
    overrides: { async confirm() { throw fault('PREVIEW_EXPIRED') } },
  })
  const expiredRes = await postConfirm(expiredPreview.url, TOKEN.role2)
  assert.equal(expiredRes.status, 409)
  assertErrorBody(await expiredRes.json(), 'PREVIEW_EXPIRED')

  const missing = await startFakeApp(t, {
    overrides: { async confirm() { throw fault('NOT_FOUND') } },
  })
  assert.equal((await postConfirm(missing.url, TOKEN.role1)).status, 404)
})

test('absent dependency answers 503 for both routes without breaking other routes', async t => {
  const { url } = await startFakeApp(t, { withSourceImport: false })
  for (const [path, init] of [
    ['/preview', { method: 'POST', headers: { ...authHeaders(TOKEN.role1), ...xlsxHeaders }, body: Buffer.from('x') }],
    ['/confirm', { method: 'POST', headers: jsonAuth(TOKEN.role1), body: JSON.stringify({ previewId: PREVIEW_ID }) }],
    [`/operations/${PREVIEW_ID}/status`, { method: 'GET', headers: authHeaders(TOKEN.role1) }],
  ]) {
    const res = await fetch(`${url}${BASE}${path}`, init)
    assert.equal(res.status, 503, path)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assertErrorBody(await res.json(), 'SERVICE_UNAVAILABLE')
  }
  assert.equal((await fetch(`${url}/`, {})).status, 200)
})

test('status role matrix, session, UUID threshold, ownership, and public body contract', async t => {
  const { url, calls, received } = await startFakeApp(t)

  for (const [role, expected] of [['1', 200], ['2', 200], ['3', 403]]) {
    const response = await getStatus(url, TOKEN[`role${role}`])
    assert.equal(response.status, expected, `status role ${role}`)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    if (expected === 403) assertErrorBody(await response.json(), 'ACCESS_DENIED')
  }
  assert.equal(calls.status, 2)

  const unauth = await getStatus(url, null)
  assert.equal(unauth.status, 401)
  assertErrorBody(await unauth.json(), 'SESSION_INVALID')
  assert.equal((await getStatus(url, EXPIRED_TOKEN)).status, 401)
  assert.equal(calls.status, 2)

  for (const bad of ['not-a-uuid', '00000000-0000-4000-8000-00000000000', '00000000000040008000000000000002']) {
    const response = await getStatus(url, TOKEN.role1, bad)
    assert.equal(response.status, 400, bad)
    assertErrorBody(await response.json(), 'INVALID_REQUEST')
  }
  const query = await getStatus(url, TOKEN.role1, PREVIEW_ID, { query: '?x=1' })
  assert.equal(query.status, 400)
  assertErrorBody(await query.json(), 'INVALID_REQUEST')
  assert.equal(calls.status, 2)

  const body = await (await getStatus(url, TOKEN.role1)).json()
  assert.deepEqual(body, {
    completedSteps: 4,
    totalSteps: 4,
    phase: 'committed',
    receipt: { inserted: 1, skipped: 1, batch: 'Batch : 01-04-2026' },
  })
  assert.equal(received.status, PREVIEW_ID)
  assert.deepEqual(Object.keys(body).sort(), ['completedSteps', 'phase', 'receipt', 'totalSteps'])

  for (const code of ['NOT_FOUND', 'PREVIEW_EXPIRED']) {
    const app = await startFakeApp(t, { overrides: { async status() { throw fault(code) } } })
    const response = await getStatus(app.url, TOKEN.role1)
    assert.equal(response.status, code === 'NOT_FOUND' ? 404 : 409, code)
    assertErrorBody(await response.json(), code)
  }
})

test('status for another session of the same account is NOT_FOUND while own session works', async t => {
  const { url } = await startRealSourceApp(t)
  const owned = await postPreview(url, TOKEN.role1)
  assert.equal(owned.status, 200)
  const previewId = (await owned.json()).previewId

  const own = await getStatus(url, TOKEN.role1, previewId)
  assert.equal(own.status, 200)
  assert.deepEqual(await own.json(), { completedSteps: 0, totalSteps: 4, phase: 'queued', receipt: null })

  const foreign = await getStatus(url, TOKEN.role1b, previewId)
  assert.equal(foreign.status, 404)
  assertErrorBody(await foreign.json(), 'NOT_FOUND')

  const role3 = await getStatus(url, TOKEN.role3, previewId)
  assert.equal(role3.status, 403)

  await postConfirm(url, TOKEN.role1, { body: JSON.stringify({ previewId }) })
  assert.deepEqual(await (await getStatus(url, TOKEN.role1, previewId)).json(), {
    completedSteps: 4,
    totalSteps: 4,
    phase: 'committed',
    receipt: { inserted: 1, skipped: 0, batch: 'Batch : 01-04-2026' },
  })
})

function makeFakeStore() {
  const previews = new Map()
  const operations = new Map()
  const reservations = new Map()
  return {
    previews,
    operations,
    async createPreview(value) { previews.set(value.id, structuredClone(value)) },
    // Deliberately returns expired previews too: Redis EXAT normally removes them,
    // so the service's own expiry check is the last-line guard we want to exercise.
    async getPreview(id) {
      const value = previews.get(id)
      return value ? structuredClone(value) : null
    },
    async createOperation(value) { operations.set(value.id, structuredClone(value)) },
    async getOperation(id) {
      const value = operations.get(id)
      return value ? structuredClone(value) : null
    },
    async updateOperation(value) { operations.set(value.id, structuredClone(value)) },
    async reserve(key, id) {
      if (reservations.has(key)) return false
      reservations.set(key, id)
      return true
    },
  }
}

async function startRealSourceApp(t, { rows = [DATA_HEADERS] } = {}) {
  let clock = Date.parse('2026-04-01T06:00:00Z')
  let appends = 0
  const store = makeFakeStore(() => clock)
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: [...ROW_VALUES], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { appends += 1; rows.push(...structuredClone(entries)) },
    store,
    writers: {
      async acquire() { return true },
      async release() {},
    },
    invalidateBucketCache: async () => {},
    now: () => clock,
    timezone: 'Asia/Jakarta',
  })
  const url = await startServer(t, createApp({
    config: readConfig(makeEnv()),
    auth: fakeAuth(),
    limiter: makeLimiter(),
    sourceImport: service,
  }))
  return { url, appends: () => appends, store, advanceClock: ms => { clock += ms } }
}

test('status for a mid-reservation operation reports a non-terminal phase', async t => {
  const { createHash } = await import('node:crypto')
  const { url, store } = await startRealSourceApp(t)
  const owned = await postPreview(url, TOKEN.role1)
  assert.equal(owned.status, 200)
  const previewId = (await owned.json()).previewId

  await store.createOperation({
    id: previewId,
    actor: `u-1:${createHash('sha256').update(TOKEN.role1, 'utf8').digest('hex')}`,
    entries: [], skipped: 0, batch: 'Batch : 01-04-2026',
    state: 'RESERVING', completedSteps: 1, phase: 'checking',
  })

  const response = await getStatus(url, TOKEN.role1, previewId)
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body, { completedSteps: 1, totalSteps: 4, phase: 'checking', receipt: null })
  assert.notEqual(body.phase, 'unconfirmed')
})

test('real service: session-bound preview, foreign token rejected, same-session replay is idempotent', async t => {
  const { url, appends, advanceClock } = await startRealSourceApp(t)

  const owned = await postPreview(url, TOKEN.role1)
  assert.equal(owned.status, 200)
  const previewId = (await owned.json()).previewId

  // Different session of the same account cannot confirm (404 NOT_FOUND, not 403).
  const foreign = await postConfirm(url, TOKEN.role1b, { body: JSON.stringify({ previewId }) })
  assert.equal(foreign.status, 404)
  assertErrorBody(await foreign.json(), 'NOT_FOUND')

  const role3Confirm = await postConfirm(url, TOKEN.role3, { body: JSON.stringify({ previewId }) })
  assert.equal(role3Confirm.status, 403)

  const confirmed = await postConfirm(url, TOKEN.role1, { body: JSON.stringify({ previewId }) })
  assert.equal(confirmed.status, 200)
  assert.deepEqual(await confirmed.json(), { inserted: 1, skipped: 0, batch: 'Batch : 01-04-2026' })
  assert.equal(appends(), 1)

  const replay = await postConfirm(url, TOKEN.role1, { body: JSON.stringify({ previewId }) })
  assert.equal(replay.status, 200)
  assert.deepEqual(await replay.json(), { inserted: 1, skipped: 0, batch: 'Batch : 01-04-2026' })
  assert.equal(appends(), 1)

  // Expired preview after the 15-minute window.
  const beforeExpiry = await postPreview(url, TOKEN.role1)
  assert.equal(beforeExpiry.status, 200)
  const expiredId = (await beforeExpiry.json()).previewId
  advanceClock(16 * 60 * 1000)
  const expired = await postConfirm(url, TOKEN.role1, { body: JSON.stringify({ previewId: expiredId }) })
  assert.equal(expired.status, 409)
  assertErrorBody(await expired.json(), 'PREVIEW_EXPIRED')
  assert.equal(appends(), 1)
})
