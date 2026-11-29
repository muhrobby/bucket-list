import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import { fault } from '../src/errors.js'
import {
  buildInputCells,
  createFeedbackService,
  formatFeedbackCreatedAt,
  validateFeedbackBody,
} from '../src/feedback.js'
import { createFeedbackWriter, AUDIT_HEADERS } from '../src/feedback-writer.js'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'
import { parseFeedbackOptions } from '../src/feedback-options.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow, rawSource } from './bucket-fixtures.js'

const PRINCIPAL_A = {
  id: 'u-a',
  nik: '00123',
  name: 'PIC A',
  roleId: 'r-store',
  storeCode: 'A492',
  storeName: 'Toko A',
}

const PRINCIPAL_B = {
  id: 'u-b',
  nik: '00456',
  name: 'PIC B',
  roleId: 'r-store',
  storeCode: 'B001',
  storeName: 'Toko B',
}

function makeOptionFixture() {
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

function makeSourceLoader(rawFactory, counter = { calls: 0 }) {
  return async () => {
    counter.calls += 1
    return {
      ...parseBucketSource(rawFactory()),
      fetchedAt: '2026-11-28T01:00:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }
  }
}

function makeOptionsLoader(counter = { calls: 0 }) {
  return async () => {
    counter.calls += 1
    return {
      ...parseFeedbackOptions(makeOptionFixture()),
      fetchedAt: '2026-11-28T01:05:00.000Z',
      businessTimezone: 'Asia/Jakarta',
    }
  }
}

test('read returns null feedback with PENDING status before Input exists', async () => {
  const sourceCounter = { calls: 0 }
  const optionsCounter = { calls: 0 }
  const service = createFeedbackService({
    loadBucketSource: makeSourceLoader(rawSource, sourceCounter),
    loadFeedbackOptions: makeOptionsLoader(optionsCounter),
  })

  const result = await service.read(PRINCIPAL_A, 'A492:0010452528:23-11-2026')
  assert.deepEqual(result, {
    feedback: null,
    articleStatus: 'PENDING',
    fetchedAt: '2026-11-28T01:00:00.000Z',
    businessTimezone: 'Asia/Jakarta',
  })
  assert.equal(sourceCounter.calls, 1)
  assert.equal(optionsCounter.calls, 0)
})

test('read returns DONE status and whitelisted FeedbackView when Input and two Data rows are Done/NO', async () => {
  const raw = () => ({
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
      }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        'TP Sloc': 'Tidak di TP',
        'Qty TP': '',
        'No. Article Document': '',
        'Reason Tidak di TP': 'Sudah terjual',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
        'Sudah di TP Sebelumnya kemana?': '',
        'Silahkan input nomor Article Dokumen TP': '',
        'Detail Reason': 'Catatan legacy',
        Pic: '00123',
        'Created at': '11/28/2026 9:00:00',
      }),
    ],
  })

  const service = createFeedbackService({
    loadBucketSource: makeSourceLoader(raw),
    loadFeedbackOptions: async () => {
      throw new Error('loadFeedbackOptions must not be called by read')
    },
  })

  const result = await service.read(PRINCIPAL_A, 'A492:0010452528:23-11-2026')
  assert.equal(result.articleStatus, 'DONE')
  assert.equal(result.fetchedAt, '2026-11-28T01:00:00.000Z')
  assert.equal(result.businessTimezone, 'Asia/Jakarta')
  assert.deepEqual(result.feedback, {
    id: 'A492:0010452528:23-11-2026',
    tpSloc: 'Tidak di TP',
    qtyTp: '',
    articleDocument: '',
    reasonNotTp: 'Sudah terjual',
    receipt: '000007',
    previousDestination: '',
    previousDocument: '',
    detailReason: 'Catatan legacy',
    pic: '00123',
    createdAt: '11/28/2026 9:00:00',
    workStatus: 'Not Done',
  })
  assert.equal('storeCode' in result.feedback, false)
  assert.equal('sku' in result.feedback, false)
  assert.equal('batch' in result.feedback, false)
})

test('read returns REVIEW status while preserving legacy feedback fields including retired labels', async () => {
  const raw = () => ({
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
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        'Status Pengerjaan': 'Done',
        'TP Sloc': 'Tidak di TP',
        'Qty TP': '5',
        'No. Article Document': '000012',
        'Reason Tidak di TP': 'Alasan Retired Lama',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
        Pic: '00123',
        'Created at': '11/28/2026 9:00:00',
      }),
    ],
  })

  const service = createFeedbackService({
    loadBucketSource: makeSourceLoader(raw),
    loadFeedbackOptions: async () => {
      throw new Error('loadFeedbackOptions must not be called by read')
    },
  })

  const result = await service.read(PRINCIPAL_A, 'A492:0010452528:23-11-2026')
  assert.equal(result.articleStatus, 'REVIEW')
  assert.equal(result.feedback?.workStatus, 'Done')
  assert.equal(result.feedback?.qtyTp, '5')
  assert.equal(result.feedback?.articleDocument, '000012')
  assert.equal(result.feedback?.reasonNotTp, 'Alasan Retired Lama')
})

test('read throws NOT_FOUND for cross-store ID and orphan Input without source group', async () => {
  const raw = () => ({
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        'Key Unique': 'B001:0010452528:23-11-2026',
      }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        id: 'A492:9999999999:23-11-2026',
        Store: 'A492',
        SKU: '9999999999',
        'TP Sloc': 'Tidak di TP',
      }),
    ],
  })

  const service = createFeedbackService({
    loadBucketSource: makeSourceLoader(raw),
    loadFeedbackOptions: makeOptionsLoader(),
  })

  await assert.rejects(
    () => service.read(PRINCIPAL_B, 'A492:0010452528:23-11-2026'),
    { code: 'NOT_FOUND', status: 404 },
  )

  await assert.rejects(
    () => service.read(PRINCIPAL_A, 'A492:9999999999:23-11-2026'),
    { code: 'NOT_FOUND', status: 404 },
  )
})

test('read validates id length/blank and options returns whitelisted master options', async () => {
  const sourceCounter = { calls: 0 }
  const optionsCounter = { calls: 0 }
  const service = createFeedbackService({
    loadBucketSource: makeSourceLoader(rawSource, sourceCounter),
    loadFeedbackOptions: makeOptionsLoader(optionsCounter),
  })

  await assert.rejects(() => service.read(PRINCIPAL_A, '   '), { code: 'INVALID_REQUEST', status: 400 })
  await assert.rejects(() => service.read(PRINCIPAL_A, 'x'.repeat(257)), { code: 'INVALID_REQUEST', status: 400 })
  assert.equal(sourceCounter.calls, 0)

  const options = await service.options(PRINCIPAL_A)
  assert.equal(optionsCounter.calls, 1)
  assert.equal(sourceCounter.calls, 0)
  assert.equal(options.tpSlocs.length, 4)
  assert.equal(options.reasons.length, 4)
  assert.equal(options.fetchedAt, '2026-11-28T01:05:00.000Z')
  assert.equal(options.businessTimezone, 'Asia/Jakarta')
})

const VALID_VERSION = 'a'.repeat(64)

function emptyBody(overrides = {}) {
  return {
    sourceVersion: VALID_VERSION,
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

test('validateFeedbackBody accepts happy TP even when qtyTp exceeds source total', () => {
  const options = parseFeedbackOptions(makeOptionFixture())
  const normalized = validateFeedbackBody(
    emptyBody({
      tpSlocId: '2',
      qtyTp: '5',
      articleDocument: '000123',
    }),
    options,
  )

  assert.deepEqual(normalized, {
    sourceVersion: VALID_VERSION,
    tpSlocId: '2',
    tpSloc: '1001 (Barang Rusak/ADF)',
    qtyTp: '5',
    articleDocument: '000123',
    reasonId: '',
    reasonNotTp: '',
    receipt: '',
    previousDestination: '',
    previousDocument: '',
    detailReason: '',
  })

  // Confirm qty 5 is accepted even when source total is 3.75 (1.25 + 2.5)
  const snapshot = parseBucketSource(rawSource())
  const rows = snapshot.rows.filter(row => row.groupId === 'A492:0010452528:23-11-2026')
  const cells = buildInputCells({
    group: {
      id: 'A492:0010452528:23-11-2026',
      batch: 'Batch : 23-11-2026',
      storeCode: 'A492',
      sku: '0010452528',
      skuName: 'Contoh SKU',
    },
    rows,
    normalized,
    principal: PRINCIPAL_A,
    createdAt: formatFeedbackCreatedAt(Date.UTC(2026, 10, 28, 2, 0, 0), 'Asia/Jakarta'),
  })
  assert.equal(cells.length, 20)
  assert.equal(cells[8], '3.75')
  assert.equal(cells[11], '5')
})

test('validateFeedbackBody accepts happy NOT_TP SOLD with master labels', () => {
  const options = parseFeedbackOptions(makeOptionFixture())
  const normalized = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '6',
      receipt: '000007',
    }),
    options,
  )

  assert.deepEqual(normalized, {
    sourceVersion: VALID_VERSION,
    tpSlocId: '1',
    tpSloc: 'Tidak di TP',
    qtyTp: '',
    articleDocument: '',
    reasonId: '6',
    reasonNotTp: 'Sudah terjual',
    receipt: '000007',
    previousDestination: '',
    previousDocument: '',
    detailReason: '',
  })
})

test('validateFeedbackBody supports PREVIOUS_TP, OTHER, GENERAL branches and preserves leading zeros and formula-like text', () => {
  const options = parseFeedbackOptions(makeOptionFixture())

  const previousTp = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '8',
      previousDestination: '  1001  ',
      previousDocument: ' 00001 ',
      detailReason: '  Catatan opsional  ',
    }),
    options,
  )
  assert.equal(previousTp.reasonNotTp, 'Sudah di TP sebelumnya')
  assert.equal(previousTp.previousDestination, '1001')
  assert.equal(previousTp.previousDocument, '00001')
  assert.equal(previousTp.detailReason, 'Catatan opsional')

  const other = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '16',
      detailReason: 'Barang sedang dicek ulang',
    }),
    options,
  )
  assert.equal(other.reasonNotTp, 'Lainnya')
  assert.equal(other.detailReason, 'Barang sedang dicek ulang')

  const generalEmptyDetail = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '2',
      detailReason: '',
    }),
    options,
  )
  assert.equal(generalEmptyDetail.reasonNotTp, 'Product ditemukan di gudang')
  assert.equal(generalEmptyDetail.detailReason, '')

  const generalWithDetail = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '2',
      detailReason: 'Di rak belakang',
    }),
    options,
  )
  assert.equal(generalWithDetail.detailReason, 'Di rak belakang')

  for (const prefix of ['=', '+', '-', '@']) {
    const literal = `${prefix}1+1`
    const res = validateFeedbackBody(
      emptyBody({
        tpSlocId: '1',
        reasonId: '6',
        receipt: literal,
        detailReason: literal,
      }),
      options,
    )
    assert.equal(res.receipt, literal)
    assert.equal(res.detailReason, literal)
  }
})

test('validateFeedbackBody rejects invalid body shapes, extra keys, non-strings, bad sourceVersion, and bad options', () => {
  const options = parseFeedbackOptions(makeOptionFixture())
  const validTp = emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123' })

  for (const invalidBody of [null, undefined, [], 'str', 123, new Date(), new Map()]) {
    assert.throws(() => validateFeedbackBody(invalidBody, options), { code: 'INVALID_REQUEST', status: 400 })
  }

  for (const extraKey of ['store', 'storeCode', 'Pic', 'pic', 'status', 'workStatus', 'createdAt', 'extra']) {
    assert.throws(
      () => validateFeedbackBody({ ...validTp, [extraKey]: 'x' }, options),
      { code: 'INVALID_REQUEST', status: 400 },
    )
  }

  const missingKey = { ...validTp }
  delete missingKey.detailReason
  assert.throws(() => validateFeedbackBody(missingKey, options), { code: 'INVALID_REQUEST', status: 400 })

  assert.throws(
    () => validateFeedbackBody({ ...validTp, qtyTp: 5 }, options),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody({ ...validTp, detailReason: null }, options),
    { code: 'INVALID_REQUEST', status: 400 },
  )

  for (const badVersion of ['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), ` ${VALID_VERSION}`]) {
    assert.throws(
      () => validateFeedbackBody({ ...validTp, sourceVersion: badVersion }, options),
      { code: 'INVALID_REQUEST', status: 400 },
    )
  }

  assert.throws(() => validateFeedbackBody(validTp, null), { code: 'SERVICE_UNAVAILABLE', status: 503 })
})

test('validateFeedbackBody negative matrix: missing required, fake/absent IDs, invalid qty, inactive branch values, and G4 lengths', () => {
  const options = parseFeedbackOptions(makeOptionFixture())

  // Absent / fake reference IDs (label passed instead of ID)
  assert.throws(
    () => validateFeedbackBody(emptyBody({ tpSlocId: '999', qtyTp: '5', articleDocument: '000123' }), options),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(emptyBody({ tpSlocId: '1001 (Barang Rusak/ADF)', qtyTp: '5', articleDocument: '000123' }), options),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(emptyBody({ tpSlocId: '1', reasonId: '999', receipt: '000007' }), options),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(emptyBody({ tpSlocId: '1', reasonId: 'Sudah terjual', receipt: '000007' }), options),
    { code: 'INVALID_REQUEST', status: 400 },
  )

  // Missing required fields per branch
  const missingRequiredCases = [
    emptyBody({ tpSlocId: '' }),
    emptyBody({ tpSlocId: '2', qtyTp: '', articleDocument: '000123' }),
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '   ' }),
    emptyBody({ tpSlocId: '1', reasonId: '' }),
    emptyBody({ tpSlocId: '1', reasonId: '6', receipt: '   ' }),
    emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: '', previousDocument: '00001' }),
    emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: '1001', previousDocument: '  ' }),
    emptyBody({ tpSlocId: '1', reasonId: '16', detailReason: '   ' }),
  ]
  for (const body of missingRequiredCases) {
    assert.throws(() => validateFeedbackBody(body, options), { code: 'INVALID_REQUEST', status: 400 })
  }

  // Invalid qtyTp values
  for (const badQty of ['0', '0.0', '0.00', '-1', '+1', '1e3', 'NaN', 'Infinity', '1,2', '.5', '5.', 'abc']) {
    assert.throws(
      () => validateFeedbackBody(emptyBody({ tpSlocId: '2', qtyTp: badQty, articleDocument: '000123' }), options),
      { code: 'INVALID_REQUEST', status: 400 },
    )
  }

  // Inactive branch values must be empty
  const inactiveNonEmptyCases = [
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123', reasonId: '6' }),
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123', receipt: '000007' }),
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123', previousDestination: '1001' }),
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123', previousDocument: '00001' }),
    emptyBody({ tpSlocId: '2', qtyTp: '5', articleDocument: '000123', detailReason: 'x' }),
    emptyBody({ tpSlocId: '1', reasonId: '6', receipt: '000007', qtyTp: '5' }),
    emptyBody({ tpSlocId: '1', reasonId: '6', receipt: '000007', articleDocument: '000123' }),
    emptyBody({ tpSlocId: '1', reasonId: '6', receipt: '000007', previousDestination: '1001' }),
    emptyBody({ tpSlocId: '1', reasonId: '6', receipt: '000007', previousDocument: '00001' }),
    emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: '1001', previousDocument: '00001', receipt: '000007' }),
    emptyBody({ tpSlocId: '1', reasonId: '16', detailReason: 'Alasan', receipt: '000007' }),
    emptyBody({ tpSlocId: '1', reasonId: '16', detailReason: 'Alasan', previousDestination: '1001' }),
    emptyBody({ tpSlocId: '1', reasonId: '16', detailReason: 'Alasan', previousDocument: '00001' }),
    emptyBody({ tpSlocId: '1', reasonId: '2', receipt: '000007' }),
    emptyBody({ tpSlocId: '1', reasonId: '2', previousDestination: '1001' }),
    emptyBody({ tpSlocId: '1', reasonId: '2', previousDocument: '00001' }),
  ]
  for (const body of inactiveNonEmptyCases) {
    assert.throws(() => validateFeedbackBody(body, options), { code: 'INVALID_REQUEST', status: 400 })
  }

  // G4 exact boundary (max passes, max+1 fails)
  const optionsWithMaxId = {
    tpSlocs: [
      { id: 't'.repeat(64), label: '1001 (Barang Rusak/ADF)', kind: 'TP' },
      { id: '1', label: 'Tidak di TP', kind: 'NOT_TP' },
    ],
    reasons: [
      { id: 'r'.repeat(64), label: 'Sudah terjual', kind: 'SOLD' },
      { id: '8', label: 'Sudah di TP sebelumnya', kind: 'PREVIOUS_TP' },
      { id: '16', label: 'Lainnya', kind: 'OTHER' },
      { id: '2', label: 'Product ditemukan di gudang', kind: 'GENERAL' },
    ],
  }

  assert.equal(
    validateFeedbackBody(
      emptyBody({ tpSlocId: 't'.repeat(64), qtyTp: '1'.repeat(32), articleDocument: 'd'.repeat(256) }),
      optionsWithMaxId,
    ).qtyTp.length,
    32,
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: 't'.repeat(65), qtyTp: '1', articleDocument: 'd' }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: 't'.repeat(64), qtyTp: '1'.repeat(33), articleDocument: 'd' }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: 't'.repeat(64), qtyTp: '1', articleDocument: 'd'.repeat(257) }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )

  assert.equal(
    validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: 'r'.repeat(64), receipt: 'c'.repeat(256), detailReason: 'x'.repeat(2000) }),
      optionsWithMaxId,
    ).detailReason.length,
    2000,
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: 'r'.repeat(65), receipt: 'c' }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: 'r'.repeat(64), receipt: 'c'.repeat(257) }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: 'r'.repeat(64), receipt: 'c', detailReason: 'x'.repeat(2001) }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )

  assert.equal(
    validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: 'p'.repeat(256), previousDocument: 'q'.repeat(256) }),
      optionsWithMaxId,
    ).previousDocument.length,
    256,
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: 'p'.repeat(257), previousDocument: 'q' }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.throws(
    () => validateFeedbackBody(
      emptyBody({ tpSlocId: '1', reasonId: '8', previousDestination: 'p', previousDocument: 'q'.repeat(257) }),
      optionsWithMaxId,
    ),
    { code: 'INVALID_REQUEST', status: 400 },
  )
})

test('buildInputCells produces exact 20 cells using lexicographic min ID row, server totals, and timezone-aware Created at', () => {
  const options = parseFeedbackOptions(makeOptionFixture())
  const normalized = validateFeedbackBody(
    emptyBody({
      tpSlocId: '1',
      reasonId: '6',
      receipt: '000007',
      detailReason: 'Sudah dibeli customer',
    }),
    options,
  )

  // Provide rows in reverse ID order (d2 before d1) to verify lexicographic min ID selection
  const raw = {
    dataRows: [
      DATA_HEADERS,
      dataRow({
        ID: 'd2',
        'Key D': 'key-second',
        'Invoice No': 'INV-002',
        Reason: 'Reason Kedua',
        'QTY Incomplete': '2.5',
      }),
      dataRow({
        ID: 'd1',
        'Key D': 'key-first',
        'Invoice No': 'INV-001',
        Reason: 'Reason Pertama',
        'QTY Incomplete': '1.25',
      }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const snapshot = parseBucketSource(raw)

  // 2026-11-28T17:05:09Z == 11/29/2026 0:05:09 in Asia/Jakarta (UTC+7, crosses midnight)
  const createdAt = formatFeedbackCreatedAt(Date.UTC(2026, 10, 28, 17, 5, 9), 'Asia/Jakarta')
  assert.equal(createdAt, '11/29/2026 0:05:09')
  assert.equal(
    formatFeedbackCreatedAt(Date.UTC(2026, 0, 5, 2, 4, 7), 'Asia/Jakarta'),
    '1/5/2026 9:04:07',
  )

  const cells = buildInputCells({
    group: {
      id: 'A492:0010452528:23-11-2026',
      batch: 'Batch : 23-11-2026',
      storeCode: 'A492',
      sku: '0010452528',
      skuName: 'Contoh SKU',
    },
    rows: snapshot.rows,
    normalized,
    principal: PRINCIPAL_A,
    createdAt,
  })

  assert.equal(cells.length, 20)
  assert.deepEqual(cells, [
    'A492:0010452528:23-11-2026',
    'key-first',
    'Batch : 23-11-2026',
    'Not Done',
    'A492',
    'INV-001',
    '0010452528',
    'Contoh SKU',
    '3.75',
    'Reason Pertama',
    'Tidak di TP',
    '',
    '',
    'Sudah terjual',
    '000007',
    '',
    '',
    'Sudah dibeli customer',
    '00123',
    '11/29/2026 0:05:09',
  ])

  // Verify the generated 20-cell Input row is accepted by parseBucketSource
  const reparsed = parseBucketSource({
    dataRows: raw.dataRows,
    inputRows: [INPUT_HEADERS, cells],
  })
  assert.equal(reparsed.feedbacks.length, 1)
  assert.equal(reparsed.feedbacks[0].createdAt, '11/29/2026 0:05:09')
  assert.equal(reparsed.feedbacks[0].pic, '00123')
})

test('errors.js exposes feedback public fault codes with expected statuses', () => {
  assert.equal(fault('SOURCE_CHANGED').status, 409)
  assert.equal(fault('FEEDBACK_EXISTS').status, 409)
  assert.equal(fault('REVIEW_REQUIRED').status, 409)
  assert.equal(fault('WRITE_BUSY').status, 409)
  assert.equal(fault('WRITE_UNCONFIRMED').status, 503)
})

function makeSubmitHarness({ source = rawSource(), onBeforeBusinessBatch } = {}) {
  const tables = {
    dataRows: source.dataRows.map(row => [...row]),
    inputRows: source.inputRows.map(row => [...row]),
    auditRows: [AUDIT_HEADERS],
  }
  let holder = null
  let businessBatchCalls = 0
  let prepareBatchCalls = 0
  let opSeq = 0

  const writers = {
    get holder() { return holder },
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

  const config = readConfig(makeEnv())
  const fixedNow = () => Date.UTC(2026, 10, 28, 2, 0, 0)
  const writer = createFeedbackWriter({
    sheets,
    writers,
    config,
    now: fixedNow,
    randomId: () => `op-${++opSeq}`,
  })

  const loadBucketSource = async () => ({
    ...parseBucketSource({
      dataRows: tables.dataRows.map(row => [...row]),
      inputRows: tables.inputRows.map(row => [...row]),
    }),
    fetchedAt: '2026-11-28T02:00:00.000Z',
    businessTimezone: config.businessTimezone,
  })

  const service = createFeedbackService({
    loadBucketSource,
    loadFeedbackOptions: makeOptionsLoader(),
    writer,
    now: fixedNow,
  })

  return {
    tables,
    writers,
    service,
    get businessBatchCalls() { return businessBatchCalls },
    get prepareBatchCalls() { return prepareBatchCalls },
  }
}

test('submit rejects SOURCE_CHANGED with zero writes when qty changed after version read', async () => {
  const initial = rawSource()
  const initialRows = parseBucketSource(initial).rows.filter(r => r.groupId === 'A492:0010452528:23-11-2026')
  const staleVersion = sourceVersion(initialRows)

  const changed = rawSource()
  changed.dataRows[1][12] = '9.99' // QTY Incomplete changed
  const harness = makeSubmitHarness({ source: changed })

  await assert.rejects(
    () => harness.service.submit(
      PRINCIPAL_A,
      'A492:0010452528:23-11-2026',
      emptyBody({
        sourceVersion: staleVersion,
        tpSlocId: '2',
        qtyTp: '5',
        articleDocument: '000123',
      }),
    ),
    { code: 'SOURCE_CHANGED', status: 409 },
  )

  assert.equal(harness.prepareBatchCalls, 0)
  assert.equal(harness.businessBatchCalls, 0)
  assert.equal(harness.writers.holder, null)
})

test('submit rejects FEEDBACK_EXISTS on DONE and REVIEW_REQUIRED on REVIEW without overwrite or repair', async () => {
  const doneSource = {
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
    ],
  }
  const doneVersion = sourceVersion(
    parseBucketSource(doneSource).rows.filter(r => r.groupId === 'A492:0010452528:23-11-2026'),
  )
  const doneHarness = makeSubmitHarness({ source: doneSource })

  await assert.rejects(
    () => doneHarness.service.submit(
      PRINCIPAL_A,
      'A492:0010452528:23-11-2026',
      emptyBody({
        sourceVersion: doneVersion,
        tpSlocId: '2',
        qtyTp: '5',
        articleDocument: '000123',
      }),
    ),
    { code: 'FEEDBACK_EXISTS', status: 409 },
  )
  assert.equal(doneHarness.prepareBatchCalls, 0)
  assert.equal(doneHarness.businessBatchCalls, 0)
  assert.equal(doneHarness.tables.inputRows.length, 2)
  assert.equal(doneHarness.writers.holder, null)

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
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        'TP Sloc': 'Tidak di TP',
        'Reason Tidak di TP': 'Sudah terjual',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
        Pic: '00123',
        'Created at': '11/28/2026 9:00:00',
      }),
    ],
  }
  const reviewVersion = sourceVersion(
    parseBucketSource(reviewSource).rows.filter(r => r.groupId === 'A492:0010452528:23-11-2026'),
  )
  const reviewHarness = makeSubmitHarness({ source: reviewSource })

  await assert.rejects(
    () => reviewHarness.service.submit(
      PRINCIPAL_A,
      'A492:0010452528:23-11-2026',
      emptyBody({
        sourceVersion: reviewVersion,
        tpSlocId: '2',
        qtyTp: '5',
        articleDocument: '000123',
      }),
    ),
    { code: 'REVIEW_REQUIRED', status: 409 },
  )
  assert.equal(reviewHarness.prepareBatchCalls, 0)
  assert.equal(reviewHarness.businessBatchCalls, 0)
  assert.equal(reviewHarness.writers.holder, null)
})

test('concurrent submits commit at most once and never invoke preparePlan while gate is blocked', async () => {
  const initial = rawSource()
  const version = sourceVersion(
    parseBucketSource(initial).rows.filter(r => r.groupId === 'A492:0010452528:23-11-2026'),
  )
  let releaseFirst
  const firstInFlight = new Promise(resolve => { releaseFirst = resolve })
  let notifyFirstEntered
  const firstEntered = new Promise(resolve => { notifyFirstEntered = resolve })

  const harness = makeSubmitHarness({
    source: initial,
    onBeforeBusinessBatch: async () => {
      notifyFirstEntered()
      await firstInFlight
    },
  })

  const body = emptyBody({
    sourceVersion: version,
    tpSlocId: '2',
    qtyTp: '5',
    articleDocument: '000123',
  })

  const firstPromise = harness.service.submit(PRINCIPAL_A, 'A492:0010452528:23-11-2026', body)
  await firstEntered

  const secondPromise = harness.service.submit(PRINCIPAL_A, 'A492:0010452528:23-11-2026', body)
  await assert.rejects(secondPromise, { code: 'WRITE_BUSY', status: 409 })

  releaseFirst()
  const confirmed = await firstPromise
  assert.equal(confirmed.articleStatus, 'DONE')
  assert.equal(confirmed.feedback.tpSloc, '1001 (Barang Rusak/ADF)')
  assert.equal(confirmed.feedback.qtyTp, '5')
  assert.equal(confirmed.feedback.articleDocument, '000123')
  assert.equal(confirmed.feedback.pic, '00123')
  assert.equal(confirmed.feedback.createdAt, '11/28/2026 9:00:00')
  assert.equal('operationId' in confirmed, false)
  assert.equal('auditRowIndex0' in confirmed, false)
  assert.equal(harness.businessBatchCalls, 1)
  assert.equal(harness.tables.inputRows.length, 2)
  assert.equal(harness.writers.holder, null)

  // Verify callback is not invoked at all when gate is blocked
  let sourceLoadCalls = 0
  const blockedService = createFeedbackService({
    loadBucketSource: async () => {
      sourceLoadCalls += 1
      throw new Error('should not be called when gate blocked')
    },
    loadFeedbackOptions: async () => {
      throw new Error('should not be called when gate blocked')
    },
    writer: {
      async commit() {
        throw fault('WRITE_BUSY')
      },
    },
  })
  await assert.rejects(
    () => blockedService.submit(PRINCIPAL_A, 'A492:0010452528:23-11-2026', body),
    { code: 'WRITE_BUSY', status: 409 },
  )
  assert.equal(sourceLoadCalls, 0)
})
