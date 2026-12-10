import test from 'node:test'
import assert from 'node:assert/strict'
import yauzl from 'yauzl'
import { createFeedbackImportService } from '../src/feedback-import.js'
import { createProgressiveFeedbackImportService } from '../src/feedback-import-progressive.js'
import { createFeedbackImportStore } from '../src/feedback-import-store.js'
import {
  INPUT_HEADERS,
  OPERATOR_STATUS_LABEL,
  PROGRESSIVE_LIMITS,
  SOURCE_HEADERS,
  XLSX_MIME,
  ZIP_MIME,
} from '../src/feedback-import-contract.js'
import { buildProgressiveFeedbackWorkbook, parseFeedbackWorkbook } from '../src/feedback-workbook.js'
import { parseBucketSource } from '../src/bucket-source.js'
import { DATA_HEADERS, INPUT_HEADERS as INPUT_SHEET_HEADERS, dataRow, inputRow } from './bucket-fixtures.js'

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
  const operations = new Map()
  const corrections = new Map()
  const correctionParts = new Map()
  const deletedExports = []
  return {
    exports,
    previews,
    operations,
    corrections,
    correctionParts,
    deletedExports,
    createCalls: 0,
    failNext: null,
    failOnCreateCall: null,
    async createExport(snapshot) {
      this.createCalls += 1
      if (this.failOnCreateCall !== null && this.createCalls === this.failOnCreateCall) {
        const error = Object.assign(new Error('redis down'), { code: 'SERVICE_UNAVAILABLE', status: 503 })
        throw error
      }
      this.throwIfFailing()
      if (exports.has(snapshot.id)) throw new Error('collision')
      exports.set(snapshot.id, structuredClone(snapshot))
    },
    async getExport(id) {
      this.throwIfFailing()
      return exports.has(id) ? structuredClone(exports.get(id)) : null
    },
    async deleteExport(id) {
      deletedExports.push(id)
      exports.delete(id)
    },
    async createPreview(preview) {
      this.throwIfFailing()
      previews.set(preview.id, structuredClone(preview))
    },
    async getPreview(id) {
      this.throwIfFailing()
      return previews.has(id) ? structuredClone(previews.get(id)) : null
    },
    async deletePreview(id) {
      previews.delete(id)
    },
    async createOperation(operation) {
      this.throwIfFailing()
      operations.set(operation.id, structuredClone(operation))
    },
    async getOperation(id) {
      this.throwIfFailing()
      return operations.has(id) ? structuredClone(operations.get(id)) : null
    },
    async deleteOperation(id) {
      operations.delete(id)
    },
    async createCorrection(correction) {
      this.throwIfFailing()
      corrections.set(correction.id, structuredClone(correction))
    },
    async getCorrection(id) {
      this.throwIfFailing()
      return corrections.has(id) ? structuredClone(corrections.get(id)) : null
    },
    async deleteCorrection(id) {
      corrections.delete(id)
    },
    async createCorrectionPart(part) {
      this.throwIfFailing()
      correctionParts.set(part.id, structuredClone(part))
    },
    async getCorrectionPart(id) {
      this.throwIfFailing()
      return correctionParts.has(id) ? structuredClone(correctionParts.get(id)) : null
    },
    async deleteCorrectionPart(id) {
      correctionParts.delete(id)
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

function createImportHarness({
  source,
  options,
  decoded,
  inspect,
  progressiveBuilder,
  progressiveLimits,
} = {}) {
  const principal = { id: 'u-a', nik: '00123', storeCode: 'A492', storeName: 'Toko A' }
  const store = createFakeStore()
  let currentSource = source ?? sourceFixture()
  let currentOptions = options ?? optionsFixture()
  let idCounter = 0
  const state = {
    commits: 0,
    businessWrites: 0,
    lastIssues: [],
    sourceLoads: 0,
    optionLoads: 0,
    progressiveParts: [],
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
    async buildProgressiveFeedbackWorkbook(args) {
      if (typeof progressiveBuilder === 'function') {
        return progressiveBuilder(args, state.progressiveParts)
      }
      const editableIds = (args.snapshot?.articles ?? []).map(article => article.id)
      const statusIds = (args.statusRows ?? []).map(row => row[0])
      const statusLabels = (args.statusRows ?? []).map(row => row[6])
      state.progressiveParts.push({
        exportId: args.snapshot?.id ?? '',
        editableIds,
        statusIds,
        statusLabels,
      })
      return Buffer.from(JSON.stringify({
        exportId: args.snapshot?.id ?? '',
        editableIds,
        statusIds,
      }))
    },
    async parseFeedbackWorkbook(buffer) {
      if (!Buffer.isBuffer(buffer)) throw new Error('expected buffer')
      if (!state.decoded) throw new Error('no decoded fixture')
      return structuredClone(state.decoded)
    },
  }

  const loadFreshBucketSource = async () => {
    state.sourceLoads += 1
    return {
      ...parseBucketSource(currentSource),
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }
  }
  const loadFreshFeedbackOptions = async () => {
    state.optionLoads += 1
    return {
      ...currentOptions,
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }
  }
  const randomId = () => uuid(++idCounter)

  const v1Service = createFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store,
    writer,
    invalidateBucketCache: async () => {},
    now: () => NOW,
    randomId,
    workbooks,
  })
  const progressiveService = createProgressiveFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store,
    writer,
    invalidateBucketCache: async () => {},
    now: () => NOW,
    randomId,
    workbooks,
    ...(progressiveLimits ? { limits: progressiveLimits } : {}),
  })
  const service = {
    ...v1Service,
    exportAll: progressiveService.exportAll.bind(progressiveService),
    validateAll: progressiveService.validateAll.bind(progressiveService),
    confirmRound: progressiveService.confirmRound.bind(progressiveService),
    roundStatus: progressiveService.roundStatus.bind(progressiveService),
    downloadCorrection: progressiveService.downloadCorrection.bind(progressiveService),
  }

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

function readZipEntries(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
      if (error) { reject(error); return }
      const entries = []
      zip.on('error', reject)
      zip.on('end', () => resolve(entries))
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) { reject(streamError); return }
          const chunks = []
          stream.on('data', chunk => chunks.push(chunk))
          stream.on('error', reject)
          stream.on('end', () => {
            entries.push({
              fileName: entry.fileName,
              compressionMethod: entry.compressionMethod,
              buffer: Buffer.concat(chunks),
            })
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

test('exportAll exports 200 in 1 XLSX and 251 in 2 ZIP parts with exact union and no duplicates', async () => {
  for (const [count, partCount] of [[200, 1], [251, 2]]) {
    const h = createImportHarness({ source: manyGroupSource(count) })
    const result = await h.service.exportAll(h.principal, {})
    assert.equal(result.kind, 'file')
    assert.equal(result.articleCount, count)
    assert.equal(result.editableCount, count)
    assert.equal(result.operatorCount, 0)
    assert.equal(result.partCount, partCount)
    assert.equal(result.mime, partCount === 1 ? XLSX_MIME : ZIP_MIME)
    assert.equal(h.state.sourceLoads, 1)
    assert.equal(h.state.optionLoads, 1)

    const recordedIds = h.state.progressiveParts.flatMap(part => [...part.editableIds, ...part.statusIds])
    assert.equal(recordedIds.length, count)
    assert.equal(new Set(recordedIds).size, count)
    assert.equal(h.store.exports.size, partCount)
    for (const snapshot of h.store.exports.values()) {
      assert.equal(snapshot.version, '2')
      assert.equal(snapshot.actorId, 'u-a')
      assert.equal(snapshot.storeCode, 'A492')
    }

    if (partCount === 2) {
      const entries = await readZipEntries(result.buffer)
      assert.deepEqual(entries.map(entry => entry.fileName), ['feedback-001.xlsx', 'feedback-002.xlsx'])
      assert.ok(entries.every(entry => entry.compressionMethod === 0))
      const zipIds = entries.flatMap(entry => JSON.parse(entry.buffer.toString('utf8')).editableIds)
      assert.equal(zipIds.length, count)
      assert.equal(new Set(zipIds).size, count)
    }
  }
})

test('exportAll isolates foreign stores, puts DONE/REVIEW and >500-row PENDING in status/operator, and still exports smaller groups after it', async () => {
  const rows = [
    DATA_HEADERS,
    dataRow({ ID: 'f1', 'Key D': 'ef1', 'Store Code': 'B999', SKU: '000001', 'Key Unique': 'B999:000001:23-11-2026' }),
    dataRow({ ID: 'dn1', 'Key D': 'edn1', SKU: '000002', Status: 'Done', 'Status Download': 'NO', 'Key Unique': 'A492:000002:23-11-2026' }),
    dataRow({ ID: 'rv1', 'Key D': 'erv1', SKU: '000003', Status: 'Done', 'Status Download': 'NO', 'Key Unique': 'A492:000003:23-11-2026' }),
    ...Array.from({ length: 501 }, (_, index) => dataRow({
      ID: `big-${index}`,
      'Key D': `ebig-${index}`,
      SKU: '000004',
      'Key Unique': 'A492:000004:23-11-2026',
    })),
    dataRow({ ID: 'ok1', 'Key D': 'eok1', SKU: '000005', 'Key Unique': 'A492:000005:23-11-2026' }),
  ]
  const inputRows = [
    INPUT_SHEET_HEADERS,
    inputRow({ id: 'A492:000002:23-11-2026', Store: 'A492', SKU: '000002' }),
  ]

  const h = createImportHarness({ source: { dataRows: rows, inputRows } })
  const result = await h.service.exportAll(h.principal, {})
  assert.equal(result.kind, 'file')
  assert.equal(result.articleCount, 4)
  assert.equal(result.editableCount, 1)
  assert.equal(result.operatorCount, 1)
  assert.equal(result.partCount, 1)
  assert.equal(result.mime, XLSX_MIME)

  const part = h.state.progressiveParts[0]
  assert.deepEqual(part.editableIds, ['A492:000005:23-11-2026'])
  assert.deepEqual(part.statusIds, [
    'A492:000002:23-11-2026',
    'A492:000003:23-11-2026',
    'A492:000004:23-11-2026',
  ])
  assert.deepEqual(part.statusLabels, ['DONE', 'REVIEW', OPERATOR_STATUS_LABEL])
  assert.equal(h.store.exports.size, 1)
})

test('exportAll real ExcelJS/JSZip roundtrip via yauzl yields healthy parseable XLSX parts with all IDs once', async () => {
  const h = createImportHarness({
    source: manyGroupSource(6),
    progressiveBuilder: args => buildProgressiveFeedbackWorkbook(args),
    progressiveLimits: { ...PROGRESSIVE_LIMITS, articlesPerPart: 4 },
  })
  const result = await h.service.exportAll(h.principal, {})
  assert.equal(result.partCount, 2)
  assert.equal(result.mime, ZIP_MIME)

  const entries = await readZipEntries(result.buffer)
  assert.deepEqual(entries.map(entry => entry.fileName), ['feedback-001.xlsx', 'feedback-002.xlsx'])

  const allIds = []
  for (const entry of entries) {
    const parsed = await parseFeedbackWorkbook(entry.buffer)
    assert.equal(parsed.metadata.templateVersion, '2')
    assert.ok(h.store.exports.has(parsed.metadata.exportId))
    assert.deepEqual(parsed.issues, [])
    allIds.push(...parsed.rows.map(row => row.articleId))
  }
  assert.equal(allIds.length, 6)
  assert.equal(new Set(allIds).size, 6)
})

test('exportAll splits when snapshot exceeds 512 KiB and demotes single oversize group to operator read-only', async () => {
  // 1) Snapshot > limit with 4 items splits into smaller parts
  const splitHarness = createImportHarness({
    source: manyGroupSource(4),
    progressiveLimits: { ...PROGRESSIVE_LIMITS, snapshotRecordBytes: 900 },
  })
  const splitResult = await splitHarness.service.exportAll(splitHarness.principal, {})
  assert.ok(splitResult.partCount > 1)
  assert.equal(splitResult.editableCount, 4)
  assert.equal(splitResult.operatorCount, 0)
  assert.equal(splitResult.mime, ZIP_MIME)

  // 2) Single editable group exceeds snapshot limit -> demoted to operator read-only (no snapshot)
  const demoteHarness = createImportHarness({
    source: manyGroupSource(1),
    progressiveLimits: { ...PROGRESSIVE_LIMITS, snapshotRecordBytes: 10 },
  })
  const demoteResult = await demoteHarness.service.exportAll(demoteHarness.principal, {})
  assert.equal(demoteResult.articleCount, 1)
  assert.equal(demoteResult.editableCount, 0)
  assert.equal(demoteResult.operatorCount, 1)
  assert.equal(demoteResult.partCount, 1)
  assert.equal(demoteResult.mime, XLSX_MIME)
  assert.equal(demoteHarness.store.exports.size, 0)
  assert.deepEqual(demoteHarness.state.progressiveParts[0].statusLabels, [OPERATOR_STATUS_LABEL])

  // 3) Single group still exceeds XLSX byte limit even as read-only -> 413 EXPORT_PACKAGE_TOO_LARGE
  const oversizeHarness = createImportHarness({
    source: manyGroupSource(1),
    progressiveBuilder: async () => Buffer.alloc(200),
    progressiveLimits: { ...PROGRESSIVE_LIMITS, xlsxBytes: 100 },
  })
  await assert.rejects(
    oversizeHarness.service.exportAll(oversizeHarness.principal, {}),
    { code: 'EXPORT_PACKAGE_TOO_LARGE', status: 413 },
  )
  assert.equal(oversizeHarness.store.exports.size, 0)
})

test('exportAll cleans up only newly created keys if Redis fails on part 2', async () => {
  const h = createImportHarness({ source: manyGroupSource(251) })
  const existingId = uuid(999)
  h.store.exports.set(existingId, { id: existingId, version: '2' })
  h.store.failOnCreateCall = 2

  await assert.rejects(
    h.service.exportAll(h.principal, {}),
    { code: 'SERVICE_UNAVAILABLE', status: 503 },
  )
  assert.equal(h.store.exports.has(existingId), true)
  assert.equal(h.store.exports.size, 1)
  assert.equal(h.store.deletedExports.length, 1)
  assert.notEqual(h.store.deletedExports[0], existingId)
})

test('exportAll handles empty store (409), all read-only store, package limits (413), and busy lock (429)', async () => {
  const empty = createImportHarness({
    source: { dataRows: [DATA_HEADERS], inputRows: [INPUT_SHEET_HEADERS] },
  })
  await assert.rejects(
    empty.service.exportAll(empty.principal, {}),
    { code: 'NO_STORE_ARTICLES', status: 409 },
  )

  const readOnly = createImportHarness({
    source: {
      dataRows: [DATA_HEADERS, dataRow({ Status: 'Done', 'Status Download': 'NO' })],
      inputRows: [INPUT_SHEET_HEADERS],
    },
  })
  const roResult = await readOnly.service.exportAll(readOnly.principal, {})
  assert.equal(roResult.articleCount, 1)
  assert.equal(roResult.editableCount, 0)
  assert.equal(roResult.operatorCount, 0)
  assert.equal(roResult.partCount, 1)
  assert.equal(roResult.mime, XLSX_MIME)
  assert.equal(readOnly.store.exports.size, 0)

  const tooManyParts = createImportHarness({
    source: manyGroupSource(3),
    progressiveLimits: { ...PROGRESSIVE_LIMITS, articlesPerPart: 1, maxParts: 2 },
  })
  await assert.rejects(
    tooManyParts.service.exportAll(tooManyParts.principal, {}),
    { code: 'EXPORT_PACKAGE_TOO_LARGE', status: 413 },
  )
  assert.equal(tooManyParts.store.exports.size, 0)

  let releaseFirst
  const firstEntered = new Promise((resolve) => {
    releaseFirst = resolve
  })
  let unblockFirst
  const gate = new Promise((resolve) => {
    unblockFirst = resolve
  })
  const slow = createImportHarness({
    source: manyGroupSource(1),
    progressiveBuilder: async () => {
      releaseFirst()
      await gate
      return Buffer.from('ok')
    },
  })
  const firstCall = slow.service.exportAll(slow.principal, {})
  await firstEntered
  await assert.rejects(
    slow.service.exportAll(slow.principal, {}),
    { code: 'FILE_PROCESSING_BUSY', status: 429 },
  )
  unblockFirst()
  const finished = await firstCall
  assert.equal(finished.kind, 'file')
})

test('validateAll + confirmRound: 150 groups with 20 valid, 10 invalid, 120 blank previews 20 and commits 20 with continuation', async () => {
  const h = createImportHarness({ source: manyGroupSource(150) })
  await h.service.exportAll(h.principal, {})
  const snapshot = h.lastSnapshot()
  const inputsByArticleId = {}
  snapshot.articles.slice(0, 20).forEach((article) => {
    inputsByArticleId[article.id] = TP_INPUT
  })
  snapshot.articles.slice(20, 30).forEach((article) => {
    inputsByArticleId[article.id] = ['TP asing', ...TP_INPUT.slice(1)]
  })
  h.decoded = {
    ...h.decodedRows(inputsByArticleId),
    metadata: { templateVersion: '2', exportId: snapshot.id },
  }

  const preview = await h.service.validateAll(h.principal, Buffer.from('fixture'))
  assert.equal(preview.state, 'PREVIEW')
  assert.deepEqual([preview.readyCount, preview.invalidCount, preview.blankCount, preview.remainingCount], [20, 10, 120, 130])
  assert.equal(h.businessWrites, 0)
  const receipt = await h.service.confirmRound(h.principal, preview.previewId)
  assert.equal(receipt.committedCount, 20)
  assert.equal(h.businessWrites, 20)
  assert.ok(receipt.correctionId)
})

test('validateAll: 150 valid defers 50 with preserved inputs and commits 100', async () => {
  const h = createImportHarness({ source: manyGroupSource(150) })
  await h.service.exportAll(h.principal, {})
  const snapshot = h.lastSnapshot()
  const inputsByArticleId = Object.fromEntries(snapshot.articles.map(article => [article.id, TP_INPUT]))
  h.decoded = {
    ...h.decodedRows(inputsByArticleId),
    metadata: { templateVersion: '2', exportId: snapshot.id },
  }

  const preview = await h.service.validateAll(h.principal, Buffer.from('fixture'))
  assert.equal(preview.state, 'PREVIEW')
  assert.equal(preview.articleCount, 150)
  assert.equal(preview.readyCount, 100)
  assert.equal(preview.deferredCount, 50)
  assert.equal(preview.blankCount, 0)
  assert.equal(preview.invalidCount, 0)
  assert.equal(preview.skippedCount, 0)
  assert.equal(preview.operatorCount, 0)
  assert.equal(preview.remainingCount, 50)
  assert.equal(preview.articles.length, 100)
  assert.equal(h.businessWrites, 0)

  const op = h.store.operations.get(preview.previewId)
  assert.ok(op.correctionId)
  const corr = h.store.corrections.get(op.correctionId)
  const partData = h.store.correctionParts.get(corr.partIds[0])
  assert.equal(partData.rows.length, 50)
  assert.deepEqual(partData.rows[0].inputCells, TP_INPUT)
  assert.deepEqual(partData.issues, [])

  const receipt = await h.service.confirmRound(h.principal, preview.previewId)
  assert.equal(receipt.committedCount, 100)
  assert.equal(h.businessWrites, 100)
})

test('validateAll: all blank, all invalid (including raw master ID bypass attempt), and all DONE/REVIEW after export', async () => {
  // 1) All blank -> NO_WRITE with correctionId downloadable without writer
  const blankH = createImportHarness({ source: manyGroupSource(5) })
  await blankH.service.exportAll(blankH.principal, {})
  const blankSnap = blankH.lastSnapshot()
  blankH.decoded = { ...blankH.decodedRows(), metadata: { templateVersion: '2', exportId: blankSnap.id } }
  const blankRes = await blankH.service.validateAll(blankH.principal, Buffer.from('x'))
  assert.equal(blankRes.state, 'NO_WRITE')
  assert.equal(blankRes.blankCount, 5)
  assert.equal(blankRes.remainingCount, 5)
  assert.ok(blankRes.correctionId)
  assert.equal(blankH.store.previews.size, 0)
  const blankDownload = await blankH.service.downloadCorrection(blankH.principal, blankRes.correctionId)
  assert.equal(blankDownload.kind, 'file')
  assert.equal(blankDownload.articleCount, 5)
  assert.equal(blankH.businessWrites, 0)

  // 2) All invalid including raw master ID 'tp' -> NOT_IN_MASTER (never bypasses dropdown)
  const invH = createImportHarness({ source: manyGroupSource(2) })
  await invH.service.exportAll(invH.principal, {})
  const invSnap = invH.lastSnapshot()
  invH.decoded = {
    ...invH.decodedRows({
      [invSnap.articles[0].id]: ['tp', '1.5', '000123', '', '', '', '', ''],
      [invSnap.articles[1].id]: ['TP Tersedia', '', '', '', '', '', '', ''],
    }),
    metadata: { templateVersion: '2', exportId: invSnap.id },
  }
  const invRes = await invH.service.validateAll(invH.principal, Buffer.from('x'))
  assert.equal(invRes.state, 'NO_WRITE')
  assert.equal(invRes.invalidCount, 2)
  assert.equal(invRes.readyCount, 0)
  assert.ok(invRes.correctionId)
  const invCorr = invH.store.corrections.get(invRes.correctionId)
  const invPart = invH.store.correctionParts.get(invCorr.partIds[0])
  assert.ok(invPart.issues.some(i => i.code === 'NOT_IN_MASTER'))

  // 3) All DONE + REVIEW after export -> NO_WRITE with correctionId === null (DONE has operatorCount 0, REVIEW increments operatorCount)
  const doneH = createImportHarness({ source: manyGroupSource(3) })
  await doneH.service.exportAll(doneH.principal, {})
  const doneSnap = doneH.lastSnapshot()
  doneSnap.articles.forEach(article => doneH.markGroupDone(article.id))
  doneH.decoded = {
    ...doneH.decodedRows(Object.fromEntries(doneSnap.articles.map(a => [a.id, TP_INPUT]))),
    metadata: { templateVersion: '2', exportId: doneSnap.id },
  }
  const doneRes = await doneH.service.validateAll(doneH.principal, Buffer.from('x'))
  assert.equal(doneRes.state, 'NO_WRITE')
  assert.equal(doneRes.skippedCount, 3)
  assert.equal(doneRes.operatorCount, 3) // Done without Input row is REVIEW -> operatorCount
  assert.equal(doneRes.remainingCount, 0)
  assert.equal(doneRes.correctionId, null)
})

test('validateAll + confirmRound: source/master change at validate vs confirm, legacy v1 409, and structure correction', async () => {
  // 1) Source changed before validate -> invalidCount with empty H:O and reference note in Kesalahan File
  const srcH = createImportHarness()
  await srcH.service.exportAll(srcH.principal, {})
  const srcSnap = srcH.lastSnapshot()
  srcH.changeSecondSourceVersion()
  srcH.decoded = {
    ...srcH.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: srcSnap.id },
  }
  const srcPrev = await srcH.service.validateAll(srcH.principal, Buffer.from('x'))
  assert.equal(srcPrev.state, 'PREVIEW')
  assert.equal(srcPrev.readyCount, 1)
  assert.equal(srcPrev.invalidCount, 1)
  const srcOp = srcH.store.operations.get(srcPrev.previewId)
  const srcPart = srcH.store.correctionParts.get(srcH.store.corrections.get(srcOp.correctionId).partIds[0])
  assert.deepEqual(srcPart.rows[0].inputCells, Array(INPUT_HEADERS.length).fill(''))
  assert.ok(srcPart.issues.some(i => i.message === 'Data sumber/pilihan berubah. Periksa ulang sebelum mengisi.'))
  assert.ok(srcPart.issues.some(i => i.column === 'File' && i.code === 'SOURCE_CHANGED_REF'))

  // 2) Source or master changed between validate and confirm -> 409 IMPORT_PREVIEW_STALE, 0 writes
  const staleH = createImportHarness()
  await staleH.service.exportAll(staleH.principal, {})
  const staleSnap = staleH.lastSnapshot()
  staleH.decoded = {
    ...staleH.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: staleSnap.id },
  }
  const stalePrev = await staleH.service.validateAll(staleH.principal, Buffer.from('x'))
  staleH.changeSecondSourceVersion()
  await assert.rejects(
    staleH.service.confirmRound(staleH.principal, stalePrev.previewId),
    { code: 'IMPORT_PREVIEW_STALE', status: 409 },
  )
  assert.equal(staleH.businessWrites, 0)

  const masterStaleH = createImportHarness()
  await masterStaleH.service.exportAll(masterStaleH.principal, {})
  const masterSnap = masterStaleH.lastSnapshot()
  masterStaleH.decoded = {
    ...masterStaleH.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: masterSnap.id },
  }
  const masterPrev = await masterStaleH.service.validateAll(masterStaleH.principal, Buffer.from('x'))
  const renamed = optionsFixture()
  renamed.tpSlocs[0].label = 'TP Diubah'
  masterStaleH.setOptions(renamed)
  await assert.rejects(
    masterStaleH.service.confirmRound(masterStaleH.principal, masterPrev.previewId),
    { code: 'IMPORT_PREVIEW_STALE', status: 409 },
  )
  assert.equal(masterStaleH.businessWrites, 0)

  // 3) Legacy v1 template owned by user -> 409 LEGACY_TEMPLATE with legacyExportId
  const legH = createImportHarness()
  const v1File = await exported(legH)
  legH.decoded = legH.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  await assert.rejects(
    legH.service.validateAll(legH.principal, Buffer.from('x')),
    error => error.code === 'LEGACY_TEMPLATE' && error.status === 409 && error.legacyExportId === v1File.exportId,
  )

  // 4) Foreign/unknown exportId -> 404 NOT_FOUND without owner detail
  await assert.rejects(
    legH.service.validateAll({ ...legH.principal, id: 'u-other' }, Buffer.from('x')),
    { code: 'NOT_FOUND', status: 404 },
  )

  // 5) Structure error (tampered A:G) -> structure_correction, 0 writes, no preview
  const tamperH = createImportHarness()
  await tamperH.service.exportAll(tamperH.principal, {})
  const tamperSnap = tamperH.lastSnapshot()
  const tamperedDecoded = {
    ...tamperH.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: tamperSnap.id },
  }
  tamperedDecoded.rows[0].cells[4] = 'TAMPERED-SKU'
  tamperH.decoded = tamperedDecoded
  const tamperRes = await tamperH.service.validateAll(tamperH.principal, Buffer.from('x'))
  assert.equal(tamperRes.kind, 'structure_correction')
  assert.equal(tamperH.store.previews.size, 0)
  assert.equal(tamperH.businessWrites, 0)
})

test('validateAll: 500 source-row boundary defers second group, Redis failure rolls back keys, and child snapshot requires proven origin', async () => {
  // 1) 300 + 250 source rows -> 1 ready, 1 deferred
  const boundH = createImportHarness({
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
  await boundH.service.exportAll(boundH.principal, {})
  const boundSnap = boundH.lastSnapshot()
  boundH.decoded = {
    ...boundH.decodedRows({
      'A492:000001:23-11-2026': TP_INPUT,
      'A492:000002:23-11-2026': TP_INPUT,
    }),
    metadata: { templateVersion: '2', exportId: boundSnap.id },
  }
  const boundPrev = await boundH.service.validateAll(boundH.principal, Buffer.from('x'))
  assert.equal(boundPrev.readyCount, 1)
  assert.equal(boundPrev.deferredCount, 1)
  assert.equal(boundPrev.remainingCount, 1)

  // 2) Child snapshot upload & GET correction before origin commit is proven -> 409 WRITE_UNCONFIRMED
  const op = boundH.store.operations.get(boundPrev.previewId)
  const corr = boundH.store.corrections.get(op.correctionId)
  const childId = corr.partIds[0]
  await assert.rejects(
    boundH.service.downloadCorrection(boundH.principal, op.correctionId),
    { code: 'WRITE_UNCONFIRMED', status: 409 },
  )
  const childSnap = boundH.store.exports.get(childId)
  assert.equal(childSnap.sourceOperationId, boundPrev.previewId)
  boundH.decoded = {
    metadata: { templateVersion: '2', exportId: childId },
    headers: [...SOURCE_HEADERS, ...INPUT_HEADERS],
    rows: childSnap.articles.map((article, index) => ({
      excelRow: index + 2,
      cells: [...article.sourceCells, ...TP_INPUT],
      articleId: article.id,
    })),
    issues: [],
  }
  await assert.rejects(
    boundH.service.validateAll(boundH.principal, Buffer.from('x')),
    { code: 'WRITE_UNCONFIRMED', status: 409 },
  )

  // Once origin is proven COMMITTED, deterministic re-download creates no new keys
  boundH.inspect = { state: 'COMMITTED', articleCount: 1, committedCount: 1 }
  const keysBefore = boundH.store.exports.size + boundH.store.corrections.size + boundH.store.correctionParts.size
  const dl1 = await boundH.service.downloadCorrection(boundH.principal, op.correctionId)
  const dl2 = await boundH.service.downloadCorrection(boundH.principal, op.correctionId)
  assert.deepEqual(dl1.buffer, dl2.buffer)
  assert.equal(boundH.store.exports.size + boundH.store.corrections.size + boundH.store.correctionParts.size, keysBefore)

  // 3) Redis failure before write rolls back newly created keys
  const failH = createImportHarness({ source: manyGroupSource(3) })
  await failH.service.exportAll(failH.principal, {})
  const failSnap = failH.lastSnapshot()
  failH.decoded = {
    ...failH.decodedRows({ [failSnap.articles[0].id]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: failSnap.id },
  }
  const origCreateOp = failH.store.createOperation.bind(failH.store)
  failH.store.createOperation = async () => {
    throw Object.assign(new Error('redis down'), { code: 'SERVICE_UNAVAILABLE', status: 503 })
  }
  await assert.rejects(
    failH.service.validateAll(failH.principal, Buffer.from('x')),
    { code: 'SERVICE_UNAVAILABLE', status: 503 },
  )
  failH.store.createOperation = origCreateOp
  assert.equal(failH.store.exports.size, 1) // only original export remains
  assert.equal(failH.store.corrections.size, 0)
  assert.equal(failH.store.correctionParts.size, 0)
  assert.equal(failH.store.previews.size, 0)
  assert.equal(failH.businessWrites, 0)
})

test('validateAll bounds >2048-char H:O cell so real store persists continuation with REPORT_TRUNCATED instead of 503', async () => {
  const redisMap = new Map()
  const fakeRedis = {
    async set(key, value, options) {
      if (options?.condition === 'NX' && redisMap.has(key)) return null
      redisMap.set(key, value)
      return 'OK'
    },
    async get(key) {
      return redisMap.has(key) ? redisMap.get(key) : null
    },
    async del(key) {
      redisMap.delete(key)
      return 1
    },
  }
  const realStore = createFeedbackImportStore({ client: fakeRedis, namespace: 'test', now: () => NOW })
  const principal = { id: 'u-a', nik: '00123', storeCode: 'A492', storeName: 'Toko A' }
  const src = manyGroupSource(2)
  const opts = optionsFixture()
  let idSeq = 0
  let decodedFixture = null
  const prog = createProgressiveFeedbackImportService({
    loadFreshBucketSource: async () => ({
      ...parseBucketSource(src),
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    loadFreshFeedbackOptions: async () => ({
      ...opts,
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    store: realStore,
    now: () => NOW,
    randomId: () => uuid(++idSeq),
    workbooks: {
      async buildProgressiveFeedbackWorkbook(args) {
        return Buffer.from(JSON.stringify({ id: args.snapshot?.id ?? '', issues: args.issues ?? [] }))
      },
      async parseFeedbackWorkbook() {
        return structuredClone(decodedFixture)
      },
    },
  })

  await prog.exportAll(principal, {})
  const exportSnap = await realStore.getExport(uuid(1))
  const hugeText = 'Z'.repeat(3500)
  decodedFixture = {
    metadata: { templateVersion: '2', exportId: exportSnap.id },
    headers: [...SOURCE_HEADERS, ...INPUT_HEADERS],
    rows: [
      {
        excelRow: 2,
        articleId: exportSnap.articles[0].id,
        cells: [...exportSnap.articles[0].sourceCells, 'Tidak di TP', '', '', 'Lainnya', '', '', '', hugeText],
      },
      {
        excelRow: 3,
        articleId: exportSnap.articles[1].id,
        cells: [...exportSnap.articles[1].sourceCells, ...Array(INPUT_HEADERS.length).fill('')],
      },
    ],
    issues: [],
  }

  const result = await prog.validateAll(principal, Buffer.from('fixture'))
  assert.equal(result.state, 'NO_WRITE')
  assert.equal(result.invalidCount, 1)
  assert.equal(result.blankCount, 1)
  assert.ok(result.correctionId)

  const corr = await realStore.getCorrection(result.correctionId)
  const partData = await realStore.getCorrectionPart(corr.partIds[0])
  assert.equal(partData.rows[0].inputCells[7].length, 2048)
  assert.equal(partData.rows[0].inputCells[7].endsWith('...'), true)
  assert.ok(partData.issues.some(i => i.code === 'TOO_LONG'))
  assert.ok(partData.issues.some(i => i.column === 'File' && i.code === 'REPORT_TRUNCATED'))

  const downloaded = await prog.downloadCorrection(principal, result.correctionId)
  assert.equal(downloaded.kind, 'file')
  assert.equal(downloaded.articleCount, 2)
})

test('delivery failure after proven commit keeps status COMMITTED and allows read-only continuation re-download without re-writing', async () => {
  let failDownloadOnce = true
  const h = createImportHarness({
    source: manyGroupSource(3),
    progressiveBuilder: async (args, recorded) => {
      const isCorrectionRender = Array.isArray(args.rows) && args.rows.length > 0 && h.businessWrites > 0
      if (isCorrectionRender && failDownloadOnce) {
        failDownloadOnce = false
        throw Object.assign(new Error('transient delivery failure'), { code: 'SERVICE_UNAVAILABLE', status: 503 })
      }
      recorded.push({ exportId: args.snapshot?.id ?? '' })
      return Buffer.from(JSON.stringify({ exportId: args.snapshot?.id ?? '' }))
    },
  })

  // Also ensure invalidateBucketCache throwing after proven commit does not fail confirmRound
  const progWithFailingCache = createProgressiveFeedbackImportService({
    loadFreshBucketSource: async () => ({
      ...parseBucketSource(manyGroupSource(3)),
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    loadFreshFeedbackOptions: async () => ({
      ...optionsFixture(),
      fetchedAt: '2026-11-29T00:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }),
    store: h.store,
    writer: {
      async inspectMany() { return { ...h.state.inspect } },
      async commitMany({ operationId, preparePlans }) {
        const plans = await preparePlans({ operationId })
        h.state.commits += 1
        h.state.businessWrites += plans.length
        h.inspect = { state: 'COMMITTED', articleCount: plans.length, committedCount: plans.length }
        return {
          operationId,
          state: 'COMMITTED',
          feedbacks: plans.map(p => ({ id: p.groupId })),
          fetchedAt: '2026-11-29T00:00:00.000Z',
          businessTimezone: 'Asia/Jakarta',
        }
      },
    },
    invalidateBucketCache: async () => { throw new Error('redis cache delete failed') },
    now: () => NOW,
    randomId: (() => { let n = 500; return () => uuid(++n) })(),
    workbooks: {
      async buildProgressiveFeedbackWorkbook(args) {
        const isPostCommitRender = Array.isArray(args.rows) && args.rows.length > 0 && h.businessWrites > 0
        if (isPostCommitRender && failDownloadOnce) {
          failDownloadOnce = false
          throw Object.assign(new Error('transient render failure'), { code: 'SERVICE_UNAVAILABLE', status: 503 })
        }
        return Buffer.from(JSON.stringify({ exportId: args.snapshot?.id ?? '', count: args.snapshot?.articles?.length ?? 0 }))
      },
      async parseFeedbackWorkbook() { return structuredClone(h.decoded) },
    },
  })

  await progWithFailingCache.exportAll(h.principal, {})
  const snap = h.lastSnapshot()
  h.decoded = {
    ...h.decodedRows({ [snap.articles[0].id]: TP_INPUT }),
    metadata: { templateVersion: '2', exportId: snap.id },
  }
  const preview = await progWithFailingCache.validateAll(h.principal, Buffer.from('x'))
  assert.equal(preview.state, 'PREVIEW')

  // Commit succeeds even though invalidateBucketCache throws
  const receipt = await progWithFailingCache.confirmRound(h.principal, preview.previewId)
  assert.equal(receipt.state, 'COMMITTED')
  assert.equal(receipt.committedCount, 1)
  assert.ok(receipt.correctionId)
  assert.equal(h.businessWrites, 1)

  // First download fails (simulated delivery/render error after commit)
  await assert.rejects(
    progWithFailingCache.downloadCorrection(h.principal, receipt.correctionId),
    { code: 'SERVICE_UNAVAILABLE' },
  )

  // Status remains COMMITTED with the same correctionId, zero additional writes
  const status = await progWithFailingCache.roundStatus(h.principal, preview.previewId)
  assert.equal(status.state, 'COMMITTED')
  assert.equal(status.committedCount, 1)
  assert.equal(status.correctionId, receipt.correctionId)

  // Subsequent read-only download succeeds with zero additional writes
  const recovered = await progWithFailingCache.downloadCorrection(h.principal, receipt.correctionId)
  assert.equal(recovered.kind, 'file')
  assert.equal(recovered.articleCount, 2)
  assert.equal(h.businessWrites, 1)
  assert.equal(h.writerCalls, 1)
})

test('v1 import service rejects v2 progressive snapshots and sourceOperationId snapshots with NOT_FOUND', async () => {
  const h = createImportHarness()
  await h.service.exportAll(h.principal, {})
  const v2Snapshot = h.lastSnapshot()
  assert.equal(v2Snapshot.version, '2')

  await assert.rejects(
    h.service.status(h.principal, v2Snapshot.id),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    h.service.validateFile(h.principal, v2Snapshot.id, Buffer.from('fixture')),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    h.service.confirm(h.principal, v2Snapshot.id, { previewId: uuid(99) }),
    { code: 'NOT_FOUND', status: 404 },
  )

  // Also reject a snapshot that has version '1' but carries sourceOperationId
  const poisonedId = uuid(88)
  await h.store.createExport({
    ...v2Snapshot,
    id: poisonedId,
    version: '1',
    sourceOperationId: uuid(87),
  })
  await assert.rejects(
    h.service.status(h.principal, poisonedId),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    h.service.validateFile(h.principal, poisonedId, Buffer.from('fixture')),
    { code: 'NOT_FOUND', status: 404 },
  )
})

test('v1 validateFile rejects v2 templateVersion metadata with INVALID_METADATA', async () => {
  const h = createImportHarness()
  const v1File = await exported(h)
  const decoded = h.decodedRows({ [GROUP_A]: TP_INPUT, [GROUP_B]: TP_INPUT })
  decoded.metadata = { templateVersion: '2', exportId: v1File.exportId }
  h.decoded = decoded

  const result = await h.service.validateFile(h.principal, v1File.exportId, Buffer.from('fixture'))
  assert.equal(result.kind, 'file')
  assert.equal(result.correction, true)
  assert.ok(issueCodes(h.reportIssues).includes('File:INVALID_METADATA'))
  assert.equal(h.store.previews.size, 0)
  assert.equal(h.writerCalls, 0)
})