import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IMPORT_LIMITS,
  INPUT_HEADERS,
  INPUT_KEYS,
  SOURCE_HEADERS,
  TEMPLATE_VERSION,
  XLSX_MIME,
  collectFeedbackIssues,
} from '../src/feedback-import-contract.js'
import { validateFeedbackBody } from '../src/feedback.js'

const options = {
  tpSlocs: [{ id: 'tp', label: 'TP fixture', kind: 'TP' },
    { id: 'not', label: 'Tidak di TP', kind: 'NOT_TP' }],
  reasons: [{ id: 'sold', label: 'Terjual', kind: 'SOLD' },
    { id: 'prev', label: 'TP sebelumnya', kind: 'PREVIOUS_TP' },
    { id: 'other', label: 'Lainnya', kind: 'OTHER' },
    { id: 'general', label: 'Alasan umum', kind: 'GENERAL' }],
}

const base = {
  sourceVersion: 'a'.repeat(64),
  tpSlocId: '',
  qtyTp: '',
  articleDocument: '',
  reasonId: '',
  receipt: '',
  previousDestination: '',
  previousDocument: '',
  detailReason: '',
}

const codes = issues => issues.map(issue => `${issue.column}:${issue.code}`)

test('constant contract matches the plan', () => {
  assert.deepEqual(SOURCE_HEADERS, [
    'ID Artikel', 'Versi Sumber', 'Toko', 'Batch', 'SKU', 'Nama Artikel', 'Qty Incomplete',
  ])
  assert.deepEqual(INPUT_KEYS, [
    'tpSlocId', 'qtyTp', 'articleDocument', 'reasonId',
    'receipt', 'previousDestination', 'previousDocument', 'detailReason',
  ])
  assert.equal(INPUT_HEADERS.length, INPUT_KEYS.length)
  assert.equal(TEMPLATE_VERSION, '1')
  assert.equal(XLSX_MIME, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  assert.equal(IMPORT_LIMITS.articles, 100)
  assert.equal(IMPORT_LIMITS.sourceRows, 500)
  assert.equal(IMPORT_LIMITS.uploadBytes, 2 * 1024 * 1024)
  assert.ok(Object.isFrozen(IMPORT_LIMITS))
})

test('NOT_TP missing reason and inactive qty produce all issues', () => {
  const issues = collectFeedbackIssues({ ...base, tpSlocId: 'not', qtyTp: '2' }, options, 2)
  assert(issues.some(i => i.column === 'Reason Tidak di TP' && i.code === 'REQUIRED'))
  assert(issues.some(i => i.column === 'Qty TP' && i.code === 'MUST_BE_EMPTY'))
  assert(issues.every(i => i.row === 2))
})

test('accepted drafts also pass online validator', () => {
  const drafts = [
    { ...base, tpSlocId: 'tp', qtyTp: '0.01', articleDocument: '000123' },
    { ...base, tpSlocId: 'not', reasonId: 'sold', receipt: '000007' },
    { ...base, tpSlocId: 'not', reasonId: 'prev', previousDestination: 'S001', previousDocument: '000008' },
    { ...base, tpSlocId: 'not', reasonId: 'other', detailReason: 'Rusak' },
    { ...base, tpSlocId: 'not', reasonId: 'general', detailReason: 'Opsional' },
  ]
  for (const body of drafts) {
    assert.deepEqual(collectFeedbackIssues(body, options, 2), [])
    assert.doesNotThrow(() => validateFeedbackBody(body, options))
  }
})

test('every branch reports the exact required field', () => {
  const cases = [
    ['tp', {}, 'Qty TP:REQUIRED'],
    ['sold', {}, 'No. Receipt:REQUIRED'],
    ['prev', {}, 'Tujuan TP Sebelumnya:REQUIRED'],
    ['other', {}, 'Detail Reason:REQUIRED'],
    ['general', {}, null],
  ]
  for (const [reasonId, overrides, expected] of cases) {
    const body = { ...base, tpSlocId: reasonId === 'tp' ? 'tp' : 'not', reasonId: reasonId === 'tp' ? '' : reasonId, ...overrides }
    const found = codes(collectFeedbackIssues(body, options, 3))
    if (expected) assert(found.includes(expected), `${reasonId} should include ${expected}, got ${found}`)
    else assert.deepEqual(found, [])
  }
})

test('inactive field on every branch is rejected as MUST_BE_EMPTY', () => {
  const cases = [
    [{ tpSlocId: 'not', reasonId: 'sold', receipt: 'r', previousDestination: 'S001' }, 'Tujuan TP Sebelumnya'],
    [{ tpSlocId: 'not', reasonId: 'prev', previousDestination: 'd', previousDocument: 'p', receipt: '0001' }, 'No. Receipt'],
    [{ tpSlocId: 'not', reasonId: 'other', detailReason: 'x', receipt: '0001' }, 'No. Receipt'],
    [{ tpSlocId: 'not', reasonId: 'general', receipt: '0001' }, 'No. Receipt'],
    [{ tpSlocId: 'tp', qtyTp: '1', articleDocument: '1', reasonId: 'sold' }, 'Reason Tidak di TP'],
  ]
  for (const [partial, column] of cases) {
    const body = { ...base, ...partial }
    assert(
      codes(collectFeedbackIssues(body, options, 4)).includes(`${column}:MUST_BE_EMPTY`),
      `${column} should be MUST_BE_EMPTY for ${JSON.stringify(partial)}`,
    )
  }
})

test('qty validation rejects zero, comma, exponent and negative', () => {
  for (const qtyTp of ['0', '1,5', '1e3', '-1', '0.00', '.5', '1.']) {
    const issues = collectFeedbackIssues(
      { ...base, tpSlocId: 'tp', qtyTp, articleDocument: '0001' },
      options,
      5,
    )
    assert(codes(issues).includes('Qty TP:INVALID_DECIMAL'), `qty ${qtyTp} should be invalid`)
  }
  assert.deepEqual(
    collectFeedbackIssues({ ...base, tpSlocId: 'tp', qtyTp: '100000.5', articleDocument: '0001' }, options, 5),
    [],
  )
})

test('unknown tp/reason reports NOT_IN_MASTER and keeps length checks', () => {
  const tpIssues = collectFeedbackIssues({ ...base, tpSlocId: 'asing' }, options, 6)
  assert.deepEqual(codes(tpIssues), ['TP/SLoc:NOT_IN_MASTER'])

  const reasonIssues = collectFeedbackIssues({ ...base, tpSlocId: 'not', reasonId: 'asing' }, options, 6)
  assert.deepEqual(codes(reasonIssues), ['Reason Tidak di TP:NOT_IN_MASTER'])

  const longIssues = collectFeedbackIssues({ ...base, tpSlocId: 'x'.repeat(65) }, options, 6)
  assert.deepEqual(codes(longIssues), ['TP/SLoc:NOT_IN_MASTER', 'TP/SLoc:TOO_LONG'])
})

test('length limits are enforced at exact boundary + 1', () => {
  const body = {
    ...base,
    tpSlocId: 'not',
    reasonId: 'general',
    articleDocument: 'a'.repeat(257),
    receipt: 'a'.repeat(257),
    previousDestination: 'a'.repeat(257),
    previousDocument: 'a'.repeat(257),
    detailReason: 'a'.repeat(2001),
  }
  const found = codes(collectFeedbackIssues(body, options, 7))
  for (const column of [
    'No. Article Document', 'No. Receipt', 'Tujuan TP Sebelumnya',
    'Dokumen TP Sebelumnya', 'Detail Reason',
  ]) {
    assert(found.includes(`${column}:TOO_LONG`), `${column} should be TOO_LONG`)
  }

  const okBody = {
    ...base,
    tpSlocId: 'not',
    reasonId: 'other',
    detailReason: 'a'.repeat(2000),
  }
  assert.deepEqual(collectFeedbackIssues(okBody, options, 7), [])
})

test('non-string cells report INVALID_CELL_TYPE for every field', () => {
  const body = { ...base }
  for (const key of INPUT_KEYS) body[key] = 5
  const found = collectFeedbackIssues(body, options, 8)
  assert.equal(found.filter(issue => issue.code === 'INVALID_CELL_TYPE').length, INPUT_KEYS.length)
})

test('issues are ordered by row then column then code', () => {
  const issues = collectFeedbackIssues(
    { ...base, tpSlocId: 'x'.repeat(65), qtyTp: 'bad', reasonId: 'y'.repeat(65) },
    options,
    9,
  )
  const order = issues.map(issue => [issue.column, issue.code])
  const expected = [...order].sort((a, b) => (
    INPUT_HEADERS.indexOf(a[0]) - INPUT_HEADERS.indexOf(b[0])
    || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)
  ))
  assert.deepEqual(order, expected)
})

test('messages are deterministic Indonesian text', () => {
  const issues = collectFeedbackIssues({ ...base, tpSlocId: 'asing' }, options, 10)
  assert.equal(issues[0].message, 'TP/SLoc: nilai tidak tersedia dalam master.')
  const required = collectFeedbackIssues({ ...base, tpSlocId: 'not' }, options, 10)
  assert(required.some(issue => issue.message === 'Reason Tidak di TP: wajib diisi untuk Tidak di TP.'))
})