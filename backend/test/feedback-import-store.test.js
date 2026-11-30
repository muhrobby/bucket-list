import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeedbackImportStore } from '../src/feedback-import-store.js'

const EXPORT_ID = '11111111-1111-4111-8111-111111111111'
const PREVIEW_ID = '22222222-2222-4222-8222-222222222222'
const SOURCE_VERSION = 'a'.repeat(64)
const DIGEST = 'b'.repeat(64)

function createSnapshot(overrides = {}) {
  return {
    id: EXPORT_ID,
    version: '1',
    actorId: 'u1',
    storeCode: 'S001',
    createdAt: 1000,
    expiresAt: 604801000,
    articles: [{
      id: 'g1',
      sourceVersion: SOURCE_VERSION,
      sourceCells: [
        'g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1',
      ],
    }],
    tpSlocs: [{ id: 'tp', label: 'TP', kind: 'TP' }],
    reasons: [{ id: 'r', label: 'Umum', kind: 'GENERAL' }],
    ...overrides,
  }
}

function createPreview(overrides = {}) {
  return {
    id: PREVIEW_ID,
    exportId: EXPORT_ID,
    actorId: 'u1',
    storeCode: 'S001',
    expiresAt: 601000,
    digest: DIGEST,
    rows: [{
      articleId: 'g1',
      excelRow: 2,
      body: {
        sourceVersion: SOURCE_VERSION,
        tpSlocId: 'tp',
        qtyTp: '1.5',
        articleDocument: '000123',
        reasonId: '',
        receipt: '',
        previousDestination: '',
        previousDocument: '',
        detailReason: '',
      },
    }],
    ...overrides,
  }
}

function createFakeClient({ stored = {}, failGet = false, failSet = false } = {}) {
  const calls = []
  const map = new Map(Object.entries(stored))
  return {
    calls,
    map,
    async set(key, value, options) {
      calls.push(['set', key, value, options])
      if (failSet) throw new Error('redis down')
      if (options?.condition === 'NX' && map.has(key)) return null
      map.set(key, value)
      return 'OK'
    },
    async get(key) {
      calls.push(['get', key])
      if (failGet) throw new Error('redis down')
      return map.has(key) ? map.get(key) : null
    },
  }
}

test('snapshot create is NX and fixed EXAT; read never refreshes TTL', async () => {
  const client = createFakeClient()
  const store = createFeedbackImportStore({ client, namespace: 'test', now: () => 1000 })
  const snapshot = createSnapshot()

  await store.createExport(snapshot)

  assert.equal(client.calls.length, 1)
  assert.equal(client.calls[0][1], `test:feedback-export:${EXPORT_ID}`)
  assert.deepEqual(client.calls[0][3], { condition: 'NX', expiration: { type: 'EXAT', value: 604801 } })

  assert.deepEqual(await store.getExport(EXPORT_ID), snapshot)
  assert.equal(client.calls.length, 2)
  assert.equal(client.calls[1][0], 'get')
})

test('export id collision fails closed instead of overwriting', async () => {
  const client = createFakeClient()
  const store = createFeedbackImportStore({ client, namespace: 'test', now: () => 1000 })
  await store.createExport(createSnapshot())
  await assert.rejects(store.createExport(createSnapshot()), error => error.code === 'SERVICE_UNAVAILABLE')
  assert.equal(client.calls.filter(call => call[0] === 'set').length, 2)
})

test('redis errors become 503 instead of being swallowed', async () => {
  const reader = createFeedbackImportStore({
    client: createFakeClient({ failGet: true }), namespace: 'test', now: () => 1000,
  })
  await assert.rejects(reader.getExport(EXPORT_ID), error => error.code === 'SERVICE_UNAVAILABLE')

  const writer = createFeedbackImportStore({
    client: createFakeClient({ failSet: true }), namespace: 'test', now: () => 1000,
  })
  await assert.rejects(writer.createExport(createSnapshot()), error => error.code === 'SERVICE_UNAVAILABLE')
})

test('getExport returns null on absent and expired snapshot', async () => {
  const absent = createFeedbackImportStore({
    client: createFakeClient(), namespace: 'test', now: () => 1000,
  })
  assert.equal(await absent.getExport(EXPORT_ID), null)

  const expired = createFeedbackImportStore({
    client: createFakeClient({
      stored: { [`test:feedback-export:${EXPORT_ID}`]: JSON.stringify(createSnapshot()) },
    }),
    namespace: 'test',
    now: () => 604801000,
  })
  assert.equal(await expired.getExport(EXPORT_ID), null)
})

test('boolean expiresAt rejection copy is not treated as valid type', async () => {
  const store = createFeedbackImportStore({
    client: createFakeClient(),
    namespace: 'test',
    now: () => 1000,
  })
  await assert.rejects(
    store.createExport(createSnapshot({ expiresAt: '604801000' })),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )
})

test('raw object instead of stored string and corrupt JSON are rejected', async () => {
  const objectClient = createFakeClient({
    stored: { [`test:feedback-export:${EXPORT_ID}`]: 42 },
  })
  const objectStore = createFeedbackImportStore({ client: objectClient, namespace: 'test', now: () => 1000 })
  await assert.rejects(objectStore.getExport(EXPORT_ID), error => error.code === 'SERVICE_UNAVAILABLE')

  const corruptClient = createFakeClient({
    stored: { [`test:feedback-export:${EXPORT_ID}`]: '{not json' },
  })
  const corruptStore = createFeedbackImportStore({ client: corruptClient, namespace: 'test', now: () => 1000 })
  await assert.rejects(corruptStore.getExport(EXPORT_ID), error => error.code === 'SERVICE_UNAVAILABLE')
})

test('duplicate article and mismatched sourceCells are rejected', async () => {
  const store = createFeedbackImportStore({ client: createFakeClient(), namespace: 'test', now: () => 1000 })
  const article = {
    id: 'g1',
    sourceVersion: SOURCE_VERSION,
    sourceCells: ['g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1'],
  }
  const reject = snapshot => assert.rejects(
    store.createExport(snapshot),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )

  await reject(createSnapshot({ articles: [article, article] }))
  await reject(createSnapshot({ articles: [{ ...article, sourceCells: ['other', ...article.sourceCells.slice(1)] }] }))
  await reject(createSnapshot({ articles: [{ ...article, sourceCells: [article.sourceCells[0], 'c'.repeat(64), ...article.sourceCells.slice(2)] }] }))
  await reject(createSnapshot({ articles: [{ ...article, sourceCells: [article.sourceCells[0], article.sourceCells[1], 'S999', ...article.sourceCells.slice(3)] }] }))
  await reject(createSnapshot({ articles: [{ ...article, sourceVersion: 'short' }] }))
})

test('empty article list and unknown version are rejected', async () => {
  const store = createFeedbackImportStore({ client: createFakeClient(), namespace: 'test', now: () => 1000 })
  await assert.rejects(
    store.createExport(createSnapshot({ articles: [] })),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )
  await assert.rejects(
    store.createExport(createSnapshot({ version: '2' })),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )
})

test('snapshot over 512 KiB is rejected before SET', async () => {
  const client = createFakeClient()
  const store = createFeedbackImportStore({ client, namespace: 'test', now: () => 1000 })
  const tpSlocs = Array.from({ length: 2500 }, (_, index) => ({
    id: `tp${index}`,
    label: 'L'.repeat(256),
    kind: 'TP',
  }))
  await assert.rejects(
    store.createExport(createSnapshot({ tpSlocs })),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )
  assert.equal(client.calls.length, 0)
})

test('expired snapshot cannot be created', async () => {
  const store = createFeedbackImportStore({ client: createFakeClient(), namespace: 'test', now: () => 604801000 })
  await assert.rejects(store.createExport(createSnapshot()), error => error.code === 'SERVICE_UNAVAILABLE')
})

test('preview create/read roundtrip keeps rows and digest', async () => {
  const client = createFakeClient()
  const store = createFeedbackImportStore({ client, namespace: 'test', now: () => 1000 })
  const preview = createPreview()

  await store.createPreview(preview)
  assert.equal(client.calls[0][1], `test:feedback-preview:${PREVIEW_ID}`)
  assert.deepEqual(client.calls[0][3], { condition: 'NX', expiration: { type: 'EXAT', value: 601 } })
  assert.deepEqual(await store.getPreview(PREVIEW_ID), preview)
})

test('preview returns null when absent or expired', async () => {
  const absent = createFeedbackImportStore({ client: createFakeClient(), namespace: 'test', now: () => 1000 })
  assert.equal(await absent.getPreview(PREVIEW_ID), null)

  const expired = createFeedbackImportStore({
    client: createFakeClient({
      stored: { [`test:feedback-preview:${PREVIEW_ID}`]: JSON.stringify(createPreview()) },
    }),
    namespace: 'test',
    now: () => 601000,
  })
  assert.equal(await expired.getPreview(PREVIEW_ID), null)
})

test('malformed preview rows are rejected', async () => {
  const store = createFeedbackImportStore({ client: createFakeClient(), namespace: 'test', now: () => 1000 })
  const row = createPreview().rows[0]
  const reject = preview => assert.rejects(
    store.createPreview(preview),
    error => error.code === 'SERVICE_UNAVAILABLE',
  )

  await reject(createPreview({ rows: [] }))
  await reject(createPreview({ rows: [row, row] }))
  await reject(createPreview({ rows: [{ ...row, body: { ...row.body, qtyTp: 2 } }] }))
  await reject(createPreview({ rows: [{ ...row, body: { ...row.body, sourceVersion: 'x' } }] }))
  await reject(createPreview({ digest: 'x' }))
  await reject(createPreview({ exportId: 'not-a-uuid' }))
  await reject(createPreview({ rows: [{ ...row, body: { ...row.body, detailReason: 'a'.repeat(2001) } }] }))
})

// ponytail: 512 KiB preview cap is unreachable at current per-field string limits
// (100 rows x ~3 KB max); keep the guard as defense in depth, upgrade if limits grow.
test('expired preview is rejected before SET', async () => {
  const client = createFakeClient()
  const store = createFeedbackImportStore({ client, namespace: 'test', now: () => 601000 })
  await assert.rejects(store.createPreview(createPreview()), error => error.code === 'SERVICE_UNAVAILABLE')
  assert.equal(client.calls.length, 0)
})