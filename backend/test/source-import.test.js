import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { classify, readSourceWorkbook, SOURCE_HEADERS } from '../src/source-import.js'
import { IMPORT_LIMITS } from '../src/feedback-import-contract.js'

const sample = (date = '04/01/2026 10:34') => [
  date, '04/01/2026 09:12', '', 'Online', 'A398', 'Store', 'INV-1',
  '10142286', 'Article', 'Incomplete', '12.50', '2',
]

test('CSV preserves leading zeros and quoted commas; rejects malformed input', async () => {
  const row = sample()
  row[4] = '0012'
  row[7] = '00034'
  row[8] = 'Article, special'
  const line = values => values.map(value => `"${value.replaceAll('"', '""')}"`).join(',')
  const rows = await readSourceWorkbook(Buffer.from(`${line(SOURCE_HEADERS)}\r\n${line(row)}\r\n`))
  assert.equal(rows[0].values[4], '0012')
  assert.equal(rows[0].values[7], '00034')
  assert.equal(rows[0].values[8], 'Article, special')
  assert.equal(classify(rows, new Map()).fresh, 1)
  await assert.rejects(readSourceWorkbook(Buffer.from('"broken')), { code: 'INVALID_WORKBOOK' })
})

async function fixture(rows, { headers = SOURCE_HEADERS, date1904 = false, edit } = {}) {
  const workbook = new ExcelJS.Workbook()
  workbook.properties.date1904 = date1904
  const sheet = workbook.addWorksheet('Sumber')
  sheet.addRow(headers)
  rows.forEach(row => sheet.addRow(row))
  edit?.(sheet, workbook)
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

test('five-row workbook counts occurrences across pending/done batches', async () => {
  const rows = await readSourceWorkbook(await fixture([
    sample(), sample('04/01/2026 10:33'), sample('04/01/2026 10:35'),
    sample('04/01/2026 10:35'), sample('02/30/2026 10:35'),
  ]))
  const existing = new Map([
    ['A3981014228604/01/2026 10:34:00', { batch: 'Batch : 01-03-2026', status: 'Not Done', values: sample() }],
    ['A3981014228604/01/2026 10:33:00', { batch: 'Batch : 02-03-2026', status: 'Done', values: sample('04/01/2026 10:33') }],
  ])
  const result = classify(rows, existing)
  assert.deepEqual([result.total, result.fresh, result.duplicate, result.invalid], [5, 1, 3, 1])
  assert.equal(result.rows[2].keyD, 'A3981014228604/01/2026 10:35:00')
  assert.equal(result.rows[1].batch, 'Batch : 02-03-2026')
  assert.equal(result.rows[3].firstRowNumber, 4)
  assert.equal(result.rows[4].issues[0].column, 'Incomplete Date')
})

test('numeric Store Code and SKU fail closed instead of losing leading zeros', async () => {
  const numericStore = sample()
  numericStore[4] = 123
  const numericSku = sample()
  numericSku[7] = 123
  const rows = await readSourceWorkbook(await fixture([numericStore, numericSku]))
  assert.deepEqual(rows[0].issues.map(issue => issue.column), ['Store Code'])
  assert.deepEqual(rows[0].issues.map(issue => issue.code), ['INVALID_CELL'])
  assert.deepEqual(rows[1].issues.map(issue => issue.column), ['SKU'])
  const result = classify(rows, new Map())
  assert.equal(result.invalid, 2)
  assert.equal(result.fresh, 0)
})

test('header mapping accepts reordering, ignores fully blank rows, preserves text SKU zeros', async () => {
  const row = sample()
  row[7] = '00123'
  const rows = await readSourceWorkbook(await fixture([row.toReversed(), [], row.toReversed()], { headers: SOURCE_HEADERS.toReversed() }))
  assert.deepEqual(rows.map(row => row.rowNumber), [2, 4])
  assert.equal(rows[0].values.length, 12)
  assert.equal(rows[0].values[7], '00123')
  assert.equal(classify(rows, new Map()).rows[0].keyD, 'A3980012304/01/2026 10:34:00')
})

for (const date1904 of [false, true]) {
  test(`native Excel dates preserve calendar/minute (date1904=${date1904})`, async () => {
    const row = sample()
    row[0] = new Date('2026-04-01T10:35:49.000Z')
    row[1] = new Date('2026-03-31T23:59:00.000Z')
    const rows = await readSourceWorkbook(await fixture([row], { date1904 }))
    assert.equal(rows[0].values[0], '04/01/2026 10:35:49')
    assert.equal(rows[0].values[1], '03/31/2026 23:59:00')
    assert.equal(classify(rows, new Map()).rows[0].keyD, 'A3981014228604/01/2026 10:35:00')
  })
}

test('missing, duplicate, foreign and empty headers rejected without feedback metadata requirement', async () => {
  for (const headers of [SOURCE_HEADERS.slice(1), [...SOURCE_HEADERS.slice(0, -1), 'SKU'], [...SOURCE_HEADERS, 'Foreign'], []]) {
    await assert.rejects(readSourceWorkbook(await fixture([sample()], { headers })), { code: 'INVALID_WORKBOOK' })
  }
})

test('invalid cells collect per-column issues; blank BU and display names allowed', async () => {
  const invalid = sample()
  invalid[0] = '01/04/26 10:34'
  invalid[1] = 46113.4 // A numeric cell with no date format is ambiguous.
  invalid[7] = { formula: '"00123"', result: '00123' }
  invalid[10] = '-1'
  invalid[11] = 0
  const valid = sample()
  valid[5] = ''
  valid[8] = ''
  const rows = await readSourceWorkbook(await fixture([invalid, valid]))
  assert.deepEqual(rows[0].issues.map(issue => issue.column), ['Incomplete Date', 'Invoice Date', 'SKU', 'Total Unrealized Sales', 'QTY Incomplete'])
  assert.equal(classify(rows, new Map()).invalid, 1)
  assert.deepEqual(rows[1].issues, [])
  for (const qty of [-1, '0.00', '1,000', 'NaN']) {
    const row = sample(); row[11] = qty
    assert.equal(classify(await readSourceWorkbook(await fixture([row])), new Map()).invalid, 1)
  }
})

test('impossible dates, formula dates/money and unsupported cell objects never use cached results', async () => {
  const rows = []
  for (const date of ['02/29/2026 10:34', '04/31/2026 10:34', '13/01/2026 10:34', '04/01/2026 24:00', '04/01/2026', { formula: 'NOW()', result: 46113 }]) {
    const row = sample(); row[0] = date; rows.push(row)
  }
  const money = sample(); money[10] = { formula: '1+1', result: 2 }; rows.push(money)
  const object = sample(); object[8] = { richText: [{ text: 'Article' }] }; rows.push(object)
  const result = classify(await readSourceWorkbook(await fixture(rows)), new Map())
  assert.equal(result.invalid, rows.length)
  assert.equal(result.fresh, 0)
})

test('extra source cells and merged headers rejected rather than silently discarded', async () => {
  await assert.rejects(readSourceWorkbook(await fixture([[...sample(), 'extra']])), { code: 'INVALID_WORKBOOK' })
  await assert.rejects(readSourceWorkbook(await fixture([sample()], {
    edit: sheet => sheet.mergeCells('A1:B1'),
  })), { code: 'INVALID_WORKBOOK' })
})

test('invalid does not reserve key; first valid remains fresh; duplicates cite first row and differing content', async () => {
  const invalid = sample(); invalid[11] = 0
  const changed = sample(); changed[6] = 'OTHER'
  const rows = await readSourceWorkbook(await fixture([invalid, sample(), changed, sample()]))
  const result = classify(rows, new Map())
  assert.deepEqual(result.rows.map(row => row.classification), ['invalid', 'fresh', 'duplicate', 'duplicate'])
  assert.equal(result.rows[2].reason, 'Key D sama, isi berbeda')
  assert.equal(result.rows[2].firstRowNumber, 3)
  assert.equal(result.rows[3].firstRowNumber, 3)
  const historical = classify(rows, new Map([[result.rows[1].keyD, { batch: 'old', values: sample() }]]))
  assert.deepEqual([historical.fresh, historical.duplicate, historical.invalid], [0, 3, 1])
  assert.equal(historical.rows[2].batch, 'old')
  assert.equal(historical.rows[2].firstRowNumber, undefined)
  assert.equal(historical.rows[2].reason, 'Key D sama, isi berbeda')
})

test('malformed historical keys expose source row issues for fail-closed confirmation', async () => {
  const rows = await readSourceWorkbook(await fixture([sample()]))
  const result = classify(rows, new Map([
    ['', { rowNumber: 19, storeCode: 'A398', sku: '10142286' }],
    ['A3981014228602/30/2026 10:35:00', { rowIndex0: 40 }],
  ]))
  assert.equal(result.historyIssues.length, 2)
  assert.deepEqual(result.historyIssues.map(issue => issue.rowNumber), [19, 41])
  assert.equal(result.canConfirm, false)
  assert.equal(result.rows[0].rowNumber, 2)
  assert.equal(result.total, result.fresh + result.duplicate + result.invalid)
})

test('historical keys must match available source identity and normalized incomplete minute', () => {
  const rows = [{ rowNumber: 2, values: sample(), issues: [] }]
  for (const key of [
    'A3981014228604/01/2026 10:35:00',
    'OTHER1014228604/01/2026 10:34:00',
    'A398OTHER04/01/2026 10:34:00',
  ]) {
    const historical = { rowNumber: 19, batch: 'old', values: sample() }
    const existing = new Map([[key, historical]])
    const result = classify(rows, existing)
    assert.deepEqual(result.historyIssues, [{
      rowNumber: 19, code: 'INVALID_HISTORICAL_KEY',
      reason: 'Key D riwayat kosong/rusak; periksa baris sumber',
    }])
    assert.equal(result.canConfirm, false)
    assert.equal(existing.get(key), historical)
    assert.deepEqual(historical.values, sample())
  }
  const normalized = classify(rows, new Map([
    ['A3981014228604/01/2026 10:34:00', { values: sample('4/1/2026 10:34:49') }],
  ]))
  assert.deepEqual(normalized.historyIssues, [])
  assert.equal(normalized.duplicate, 1)
})

test('source accepts 2,000 rows without feedback limits or template restrictions', async () => {
  const rows = await readSourceWorkbook(await fixture(Array.from({ length: 2000 }, (_, i) => {
    const row = sample(); row[6] = `INV-${i}`; row[7] = String(i); return row
  })))
  assert.equal(classify(rows, new Map()).fresh, 2000)
})

test('bounded worker rejects malformed/oversized files, concurrent parse; releases slot after failure', async () => {
  await assert.rejects(readSourceWorkbook(Buffer.alloc(IMPORT_LIMITS.uploadBytes + 1)), { code: 'PAYLOAD_TOO_LARGE' })
  await assert.rejects(readSourceWorkbook(Buffer.from('not XLSX')), { code: 'INVALID_WORKBOOK' })
  const bytes = await fixture([sample()])
  const first = readSourceWorkbook(bytes)
  await assert.rejects(readSourceWorkbook(bytes), { code: 'FILE_PROCESSING_BUSY' })
  await first
  assert.equal((await readSourceWorkbook(bytes)).length, 1)
})
