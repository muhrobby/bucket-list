import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeedbackImportService } from '../src/feedback-import.js'
import { INPUT_HEADERS, SOURCE_HEADERS } from '../src/feedback-import-contract.js'
import { parseBucketSource } from '../src/bucket-source.js'
import { DATA_HEADERS, INPUT_HEADERS as INPUT_SHEET_HEADERS, dataRow } from './bucket-fixtures.js'

const NOW = Date.UTC(2026, 10, 29, 0, 0, 0)
const GROUP_A = 'A492:0010452528:23-11-2026'
const GROUP_B = 'A492:0010452529:23-11-2026'

const TP_INPUT = ['TP Tersedia', '1.5', '000123', '', '', '', '', '']
const SOLD_INPUT = ['Tidak di TP', '', '', 'Terjual', '000007', '', '', '']
const PREVIOUS_INPUT = ['Tidak di TP', '', '', 'TP sebelumnya', '', 'S001', '000008', '']
const OTHER_INPUT = ['Tidak di TP', '', '', 'Lainnya', '', '', '', 'Rusak']
const GENERAL_INPUT = ['Tidak di TP', '', '', 'Alasan umum', '', '', '', '']

function sourceFixture() {
  return {
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
      }),
      dataRow({
        ID: 'd4',
        'Key D': 'event-4',
        SKU: '0010452529',
        'SKU Name': 'Artikel B',
        'Invoice No': '00002',
        'Key Unique': GROUP_B,
      }),
    ],
    inputRows: [INPUT_SHEET_HEADERS],
  }
}

function singleGroupSource(rowCount) {
  const rows = [DATA_HEADERS]
  for (let index = 0; index < rowCount; index += 1) {
    rows.push(dataRow({ ID: `d${index}`, 'Key D': `event-${index}` }))
  }
  return { dataRows: rows, inputRows: [INPUT_SHEET_HEADERS] }
}

function manyGroupSource(count) {
  const rows = [DATA_HEADERS]
  for (let index = 0; index < count; index += 1) {
    const sku = String(index).padStart(6, '0')
    rows.push(dataRow({
      ID: `d${index}`,
      'Key D': `event-${index}`,
      SKU: sku,
      'Invoice No': String(index).padStart(5, '0'),
      'Key Unique': `A492:${sku}:23-11-2026`,
    }))
  }
  return { dataRows: rows, inputRows: [INPUT_SHEET_HEADERS] }
}

function optionsFixture() {
  return {
    tpSlocs: [
      { id: 'tp', label: 'TP Tersedia', kind: 'TP' },
      { id: 'not', label: 'Tidak di TP', kind: 'NOT_TP' },
    ],
    reasons: [
      { id: 'sold', label: 'Terjual', kind: 'SOLD' },
      { id: 'prev', label: 'TP sebelumnya', kind: 'PREVIOUS_TP' },
      { id: 'other', label: 'Lainnya', kind: 'OTHER' },
      { id: 'general', label: 'Alasan umum', kind: 'GENERAL' },
    ],
  }
}

function uuid(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function createFakeStore() {
  const exports = new Map()
  const previews = new Map()
  return {
    exports,
    previews,
    failNext: null,
    async createExport(snapshot) {
      this.throwIfFailing()
      if (exports.has(snapshot.id)) throw new Error('collision')
      exports.set(snapshot.id, structuredClone(snapshot))
    },
    async getExport(id) {
      this.throwIfFailing()
      return exports.has(id) ? structuredClone(exports.get(id)) : null
    },
    async createPreview(preview) {
      this.throwIfFailing()
      previews.set(preview.id, structuredClone(preview))
    },
    async getPreview(id) {
      this.throwIfFailing()
      return previews.has(id) ? structuredClone(previews.get(id)) : null
    },
    throwIfFailing() {
      if (this.failNext) {
        const error = this.failNext
        this.failNext = null
        throw error
      }
    },
  }
}

function createImportHarness({ source, options, decoded, inspect } = {}) {
  const principal = { id: 'u-a', nik: '00123', storeCode: 'A492', storeName: 'Toko A' }
  const store = createFakeStore()
  let currentSource = source ?? sourceFixture()
  let currentOptions = options ?? optionsFixture()
  let idCounter = 0
  const state = {
    commits: 0,
    businessWrites: 0,
    lastIssues: [],
    inspect: inspect ?? { state: 'NOT_COMMITTED', articleCount: 0, committedCount: 0 },
  }

  const writer = {
    async inspectMany() {
      return { ...state.inspect }
    },
    async commitMany({ operationId, preparePlans, inspectCommitted }) {
      const plans = await preparePlans({ operationId })
      if (typeof inspectCommitted === 'function') {
        await inspectCommitted({ tables: {}, entries: [] })
      }
      state.commits += 1
      state.businessWrites += plans.length
      return {
        operationId,
        state: 'COMMITTED',
        feedbacks: plans.map(plan => ({ id: plan.groupId })),
        fetchedAt: '2026-11-29T00:00:00.000Z',
        businessTimezone: 'Asia/Jakarta',
      }
    },
  }

  const workbooks = {
    async buildFeedbackWorkbook(snapshot, extra = {}) {
      state.lastIssues = extra.issues ?? []
      return Buffer.from(JSON.stringify({
        exportId: snapshot.id,
        correction: (extra.issues ?? []).length > 0,
      }))
    },
    async parseFeedbackWorkbook(buffer) {
      if (!Buffer.isBuffer(buffer)) throw new Error('expected buffer')
      if (!state.decoded) throw new Error('no decoded fixture')
      return structuredClone(state.decoded)
    },
  }

  const service = createFeedbackImportService({
    loadFreshBucketSource: async () => ({
      ...parseBucketSource(currentSource),
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    loadFreshFeedbackOptions: async () => ({
      ...currentOptions,
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    store,
    writer,
    invalidateBucketCache: async () => {},
    now: () => NOW,
    randomId: () => uuid(++idCounter),
    workbooks,
  })

  return {
    principal,
    service,
    store,
    state,
    get writerCalls() {
      return state.commits
    },
    get businessWrites() {
      return state.businessWrites
    },
    get reportIssues() {
      return state.lastIssues
    },
    set inspect(value) {
      state.inspect = value
    },
    set decoded(value) {
      state.decoded = value
    },
    get decoded() {
      return state.decoded
    },
    lastSnapshot() {
      return [...store.exports.values()].at(-1)
    },
    changeSecondSourceVersion() {
      const rows = currentSource.dataRows.map(row => [...row])
      rows[3][12] = '3.5'
      currentSource = { ...currentSource, dataRows: rows }
    },
    markGroupDone(groupId) {
      const rows = currentSource.dataRows.map((row) => {
        const next = [...row]
        if (next[16] === groupId) {
          next[13] = 'Done'
          next[19] = 'NO'
        }
        return next
      })
      currentSource = { ...currentSource, dataRows: rows }
    },
    setOptions(value) {
      currentOptions = value
    },
    decodedRows(inputsByArticleId = {}) {
      const snapshot = [...store.exports.values()].at(-1)
      return {
        metadata: { templateVersion: '1', exportId: snapshot.id },
        headers: [...SOURCE_HEADERS, ...INPUT_HEADERS],
        rows: snapshot.articles.map((article, index) => ({
          excelRow: index + 2,
          cells: [
            ...article.sourceCells,
            ...(inputsByArticleId[article.id] ?? Array(INPUT_HEADERS.length).fill('')),
          ],
          articleId: article.id,
        })),
        issues: [],
      }
    },
  }
}

async function exported(harness, input = { q: '', batch: '' }) {
  const file = await harness.service.exportFile(harness.principal, input)
  return file
}

function issueCodes(issues) {
  return issues.map(item => `${item.column}:${item.code}`)
}

test('export creates an owner-bound snapshot, 7-day expiry, and PENDING-only rows', async () => {
  const h = createImportHarness()
  const file = await exported(h)

  assert.equal(file.kind, 'file')
  assert.equal(file.correction, false)
  assert.equal(Buffer.isBuffer(file.buffer), true)
  assert.equal(file.expiresAt, NOW + 7 * 24 * 60 * 60 * 1000)

  const snapshot = h.lastSnapshot()
  assert.equal(snapshot.id, file.exportId)
  assert.equal(snapshot.actorId, 'u-a')
  assert.equal(snapshot.storeCode, 'A492')
  assert.equal(snapshot.version, '1')
  assert.deepEqual(snapshot.articles.map(article => article.id).sort(), [GROUP_A, GROUP_B].sort())
  assert.equal(snapshot.articles[0].sourceCells.length, SOURCE_HEADERS.length)
  assert.equal(snapshot.articles[0].sourceCells[2], 'A492')
  assert.deepEqual(snapshot.tpSlocs.map(option => option.id), ['tp', 'not'])
  assert.equal(h.writerCalls, 0)
})

test('export rejects empty selection and DONE-only store, auto-slices >100 groups to 100', async () => {
  const empty = createImportHarness({ source: { dataRows: [DATA_HEADERS], inputRows: [INPUT_SHEET_HEADERS] } })
  await assert.rejects(exported(empty), { code: 'NO_PENDING_ARTICLES' })

  const done = createImportHarness({
    source: {
      dataRows: [DATA_HEADERS, dataRow({ Status: 'Done', 'Status Download': 'NO' })],
      inputRows: [INPUT_SHEET_HEADERS],
    },
  })
  await assert.rejects(exported(done), { code: 'NO_PENDING_ARTICLES' })

  const sliced = createImportHarness({ source: manyGroupSource(101) })
  const file = await exported(sliced)
  assert.equal(file.kind, 'file')
  assert.equal(file.articleCount, 100)
  assert.equal(file.totalPendingCount, 101)
  assert.equal(sliced.lastSnapshot().articles.length, 100)
})

test('export slices before exceeding 500 source rows and rejects a single group >500 rows', async () => {
  const max = createImportHarness({ source: manyGroupSource(100) })
  const file = await exported(max)
  assert.equal(max.lastSnapshot().articles.length, 100)
  assert.equal(file.kind, 'file')
  assert.equal(file.articleCount, 100)
  assert.equal(file.totalPendingCount, 100)

  const maxRows = createImportHarness({ source: singleGroupSource(500) })
  await exported(maxRows)
  assert.equal(maxRows.lastSnapshot().articles.length, 1)

  const twoLargeGroups = createImportHarness({
    source: {
      dataRows: [
        DATA_HEADERS,
        ...Array.from({ length: 300 }, (_, i) => dataRow({
          ID: `GA-${String(i).padStart(3, '0')}`,
          'Key D': `ga-${i}`,
          SKU: '000001',
          'Key Unique': 'A492:000001:23-11-2026',
        })),
        ...Array.from({ length: 250 }, (_, i) => dataRow({
          ID: `GB-${String(i).padStart(3, '0')}`,
          'Key D': `gb-${i}`,
          SKU: '000002',
          'Key Unique': 'A492:000002:23-11-2026',
        })),
      ],
      inputRows: [INPUT_SHEET_HEADERS],
    },
  })
  const slicedRows = await exported(twoLargeGroups)
  assert.equal(slicedRows.articleCount, 1)
  assert.equal(slicedRows.totalPendingCount, 2)
  assert.equal(twoLargeGroups.lastSnapshot().articles.length, 1)

  const tooManyRows = createImportHarness({ source: singleGroupSource(501) })
  await assert.rejects(exported(tooManyRows), { code: 'EXPORT_LIMIT_EXCEEDED' })
})

test('one invalid row rejects all and does not enter writer', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: ['TP di luar master', '', '', '', '', '', '', ''] })

  const result = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  assert.equal(result.kind, 'file')
  assert.equal(result.correction, true)
  assert.equal(h.writerCalls, 0)
  assert.equal(h.store.previews.size, 0)
  assert.ok(issueCodes(h.reportIssues).includes('TP/SLoc:NOT_IN_MASTER'))
})

test('all valid rows produce a stored preview with trusted summary', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })

  const result = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  assert.equal(result.kind, 'preview')
  assert.equal(result.value.exportId, file.exportId)
  assert.equal(result.value.articleCount, 2)
  assert.deepEqual(result.value.articles.map(article => article.sku).sort(), ['0010452528', '0010452529'])
  assert.ok(result.value.expiresAt <= file.expiresAt)
  assert.equal(h.store.previews.size, 1)
  assert.equal(h.writerCalls, 0)
})

test('confirm rechecks all rows inside writer gate and rejects stale source', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const validated = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  h.changeSecondSourceVersion()
  const result = await h.service.confirm(h.principal, file.exportId, { previewId: validated.value.previewId })

  assert.equal(result.kind, 'file')
  assert.equal(result.correction, true)
  assert.equal(h.businessWrites, 0)
  assert.ok(issueCodes(h.reportIssues).includes('ID Artikel:SOURCE_CHANGED'))
})

test('confirm commits both articles and reports exact receipt', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: SOLD_INPUT })
  const validated = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  const result = await h.service.confirm(h.principal, file.exportId, { previewId: validated.value.previewId })

  assert.equal(result.kind, 'committed')
  assert.deepEqual(result.value, {
    exportId: file.exportId,
    state: 'COMMITTED',
    articleCount: 2,
    committedCount: 2,
    fetchedAt: '2026-11-29T00:00:00.000Z',
    businessTimezone: 'Asia/Jakarta',
  })
  assert.equal(h.businessWrites, 2)
})

test('every NOT_TP branch validates when required fields are present', async () => {
  for (const [name, input] of Object.entries({
    TP: TP_INPUT,
    SOLD: SOLD_INPUT,
    PREVIOUS_TP: PREVIOUS_INPUT,
    OTHER: OTHER_INPUT,
    GENERAL: GENERAL_INPUT,
  })) {
    const h = createImportHarness()
    const file = await exported(h)
    h.decoded = h.decodedRows({ [GROUP_A]: input, [GROUP_B]: input })
    const result = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
    assert.equal(result.kind, 'preview', `${name} should validate`)
  }
})

test('all-empty draft reports required issues for both rows', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows()

  const result = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  assert.equal(result.kind, 'file')
  const codes = issueCodes(h.reportIssues)
  assert.ok(codes.includes('TP/SLoc:REQUIRED'))
  assert.equal(h.store.previews.size, 0)
})

test('label typo never becomes a master id', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({
    [GROUP_A]: ['tp tersedia', '1.5', '000123', '', '', '', '', ''],
    [GROUP_B]: TP_INPUT,
  })

  await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  assert.ok(issueCodes(h.reportIssues).includes('TP/SLoc:NOT_IN_MASTER'))
  assert.equal(h.store.previews.size, 0)
})

test('changed master label is reported, not silently remapped', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const renamed = optionsFixture()
  renamed.tpSlocs[0].label = 'TP Baru'
  h.setOptions(renamed)

  await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  assert.ok(issueCodes(h.reportIssues).includes('TP/SLoc:MASTER_CHANGED'))
  assert.equal(h.store.previews.size, 0)
})

test('stale source caught at validate; all rows rechecked at confirm', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.changeSecondSourceVersion()
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })

  await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  assert.ok(issueCodes(h.reportIssues).includes('ID Artikel:SOURCE_CHANGED'))
  assert.equal(h.store.previews.size, 0)
})

test('unknown, duplicate, and missing members are all reported', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  const decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const first = decoded.rows[0]
  decoded.rows = [
    first,
    { ...first, excelRow: 3 },
    {
      excelRow: 4,
      articleId: 'B001:unknown',
      cells: ['B001:unknown', 'b'.repeat(64), 'A492', 'Batch : 23-11-2026', '001', '', '1', ...TP_INPUT],
    },
  ]
  h.decoded = decoded

  await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  const codes = issueCodes(h.reportIssues)
  assert.ok(codes.includes('ID Artikel:DUPLICATE_ARTICLE'))
  assert.ok(codes.includes('ID Artikel:UNKNOWN_ARTICLE'))
  assert.ok(codes.includes('ID Artikel:MISSING_ARTICLE'))
})

test('source tamper in locked columns is rejected', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  const decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  decoded.rows[0].cells[4] = '999'
  h.decoded = decoded

  await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))
  assert.ok(issueCodes(h.reportIssues).includes('SKU:SOURCE_TAMPERED'))
})

test('wrong actor or store sees NOT_FOUND for every operation', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })

  const otherActor = { ...h.principal, id: 'u-b' }
  const otherStore = { ...h.principal, storeCode: 'B001' }

  await assert.rejects(h.service.validateFile(otherActor, file.exportId, Buffer.from('x')), { code: 'NOT_FOUND' })
  await assert.rejects(h.service.validateFile(otherStore, file.exportId, Buffer.from('x')), { code: 'NOT_FOUND' })
  await assert.rejects(h.service.status(otherActor, file.exportId), { code: 'NOT_FOUND' })
  await assert.rejects(h.service.confirm(otherStore, file.exportId, { previewId: uuid(9) }), { code: 'NOT_FOUND' })
})

test('missing snapshot, expired preview, and malformed ids fail explicitly', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const validated = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  h.store.previews.delete(validated.value.previewId)
  await assert.rejects(
    h.service.confirm(h.principal, file.exportId, { previewId: validated.value.previewId }),
    { code: 'PREVIEW_EXPIRED' },
  )

  h.store.exports.delete(file.exportId)
  await assert.rejects(h.service.status(h.principal, file.exportId), { code: 'NOT_FOUND' })

  await assert.rejects(h.service.status(h.principal, 'not-a-uuid'), { code: 'NOT_FOUND' })
  await assert.rejects(h.service.validateFile(h.principal, file.exportId, Buffer.alloc(0)), { code: 'INVALID_WORKBOOK' })
})

test('confirm rejects a preview that belongs to another export', async () => {
  const h = createImportHarness()
  const first = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const validated = await h.service.validateFile(h.principal, first.exportId, Buffer.from('fixture'))

  const second = await exported(h)
  await assert.rejects(
    h.service.confirm(h.principal, second.exportId, { previewId: validated.value.previewId }),
    { code: 'NOT_FOUND' },
  )
})

test('replay of a verified export returns COMMITTED without writing again', async () => {
  const h = createImportHarness({
    inspect: { state: 'COMMITTED', articleCount: 2, committedCount: 2 },
  })
  const file = await exported(h)

  const result = await h.service.confirm(h.principal, file.exportId, { previewId: uuid(77) })
  assert.equal(result.kind, 'committed')
  assert.equal(result.value.committedCount, 2)
  assert.equal(h.writerCalls, 0)
  assert.equal(h.businessWrites, 0)
})

test('partial or ambiguous journal state never retries', async () => {
  const h = createImportHarness({
    inspect: { state: 'UNCONFIRMED', articleCount: 2, committedCount: 1 },
  })
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const validated = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  await assert.rejects(
    h.service.confirm(h.principal, file.exportId, { previewId: validated.value.previewId }),
    { code: 'WRITE_UNCONFIRMED' },
  )
  assert.equal(h.businessWrites, 0)
})

test('online submit between validate and confirm rejects all rows', async () => {
  const h = createImportHarness()
  const file = await exported(h)
  h.decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  const validated = await h.service.validateFile(h.principal, file.exportId, Buffer.from('fixture'))

  h.markGroupDone(GROUP_B)
  const result = await h.service.confirm(h.principal, file.exportId, { previewId: validated.value.previewId })

  assert.equal(result.kind, 'file')
  assert.ok(issueCodes(h.reportIssues).includes('ID Artikel:ARTICLE_NOT_PENDING'))
  assert.equal(h.businessWrites, 0)
})

test('redis failure propagates as 503 without fallback', async () => {
  const h = createImportHarness()
  h.store.failNext = Object.assign(new Error('down'), { code: 'SERVICE_UNAVAILABLE', status: 503 })
  await assert.rejects(exported(h), { code: 'SERVICE_UNAVAILABLE' })
})

test('status surfaces inspectMany state and counts read-only', async () => {
  const h = createImportHarness({
    inspect: { state: 'COMMITTED', articleCount: 2, committedCount: 2 },
  })
  const file = await exported(h)
  const status = await h.service.status(h.principal, file.exportId)
  assert.deepEqual(status, {
    exportId: file.exportId,
    state: 'COMMITTED',
    articleCount: 2,
    committedCount: 2,
  })
  assert.equal(h.writerCalls, 0)
  assert.equal(h.businessWrites, 0)
})