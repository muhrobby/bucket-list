import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import {
  buildFeedbackWorkbook,
  parseFeedbackWorkbook,
  preflightZip,
  SHEET_NAMES,
} from '../src/feedback-workbook.js'

const EXPORT_ID = '11111111-1111-4111-8111-111111111111'
const SOURCE_VERSION = 'a'.repeat(64)

function createSnapshot(overrides = {}) {
  return {
    id: EXPORT_ID,
    version: '1',
    actorId: 'u1',
    storeCode: 'S001',
    createdAt: 1000,
    expiresAt: 604801000,
    articles: [
      {
        id: 'g1',
        sourceVersion: SOURCE_VERSION,
        sourceCells: ['g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1'],
      },
      {
        id: 'g2',
        sourceVersion: SOURCE_VERSION,
        sourceCells: ['g2', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '000123', 'Nama', '2.5'],
      },
    ],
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
    ...overrides,
  }
}

async function load(buffer) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}

test('generated workbook has dropdowns and preserves zero-leading text', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')

  assert.equal(sheet.getCell('E2').value, '001')
  assert.equal(sheet.getCell('E2').numFmt, '@')
  assert.equal(sheet.getCell('E3').value, '000123')
  assert.deepEqual(sheet.getCell('H2').dataValidation.formulae, ['TP_OPTIONS'])
  assert.equal(sheet.getCell('H2').dataValidation.errorStyle, 'stop')
  assert.equal(sheet.getCell('K2').dataValidation.type, 'list')
  assert.equal(sheet.getCell('A2').protection?.locked ?? true, true)
  assert.equal(sheet.getCell('H2').protection.locked, false)
  assert.equal(workbook.getWorksheet('Referensi').state, 'veryHidden')
  assert.equal(workbook.getWorksheet('Metadata').state, 'veryHidden')

  const parsed = await parseFeedbackWorkbook(bytes)
  assert.equal(parsed.metadata.exportId, EXPORT_ID)
  assert.equal(parsed.metadata.templateVersion, '1')
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[0].cells[4], '001')
  assert.equal(parsed.rows[1].cells[4], '000123')
  assert.equal(parsed.rows[1].articleId, 'g2')
  assert.deepEqual(parsed.issues, [])
})

test('emitted XML keeps errorStyle stop and string cells', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const zip = await JSZip.loadAsync(bytes)
  const sheetXml = await zip.file('xl/worksheets/sheet2.xml').async('string')
  assert.match(sheetXml, /errorStyle="stop"/)
  assert.match(sheetXml, /<dataValidation[^>]*type="list"/)
  const stylesXml = await zip.file('xl/styles.xml').async('string')
  assert.match(stylesXml, /<protection locked="0"/)
})

test('reordered rows are accepted and keyed by article id', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  const row2 = sheet.getRow(2).values
  const row3 = sheet.getRow(3).values
  sheet.getRow(2).values = row3
  sheet.getRow(3).values = row2
  const reordered = Buffer.from(await workbook.xlsx.writeBuffer())

  const parsed = await parseFeedbackWorkbook(reordered)
  assert.equal(parsed.rows[0].articleId, 'g2')
  assert.equal(parsed.rows[1].articleId, 'g1')
  assert.deepEqual(parsed.issues, [])
})

test('formula cells become literal text and issues', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  sheet.getCell('H2').value = { formula: '1+1' }
  const tampered = Buffer.from(await workbook.xlsx.writeBuffer())

  const parsed = await parseFeedbackWorkbook(tampered)
  assert.ok(parsed.rows[0].cells[7].startsWith('[FORMULA DITOLAK] '))
  const codes = parsed.issues.map(issue => `${issue.column}:${issue.code}`)
  assert.ok(codes.includes('TP/SLoc:INVALID_CELL_TYPE'))
})

test('hyperlink cells are rejected as unsafe external links', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  workbook.getWorksheet('Feedback').getCell('I2').value = { text: 'lihat', hyperlink: '#Sheet1!A1' }
  const tampered = Buffer.from(await workbook.xlsx.writeBuffer())
  await assert.rejects(parseFeedbackWorkbook(tampered), error => error.code === 'INVALID_WORKBOOK')
})

test('numeric Qty TP is normalized to string and other numeric input rejected', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  sheet.getCell('I2').value = 1.5
  sheet.getCell('J2').value = 123
  const tampered = Buffer.from(await workbook.xlsx.writeBuffer())

  const parsed = await parseFeedbackWorkbook(tampered)
  assert.equal(parsed.rows[0].cells[8], '1.5')
  assert.equal(parsed.rows[0].cells[9], '123')
  const codes = parsed.issues.map(issue => `${issue.column}:${issue.code}`)
  assert.ok(codes.includes('No. Article Document:INVALID_CELL_TYPE'))
  assert.ok(!codes.includes('Qty TP:INVALID_CELL_TYPE'))
})

test('extra column P is ignored while header mismatch reports INVALID_HEADERS', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  sheet.getCell('P1').value = 'Kesalahan'
  sheet.getCell('P2').value = 'catatan'
  const withExtra = Buffer.from(await workbook.xlsx.writeBuffer())
  const okParsed = await parseFeedbackWorkbook(withExtra)
  assert.deepEqual(okParsed.issues, [])

  sheet.getCell('B1').value = 'Versi'
  const badHeaders = Buffer.from(await workbook.xlsx.writeBuffer())
  const badParsed = await parseFeedbackWorkbook(badHeaders)
  assert.ok(badParsed.issues.some(issue => issue.code === 'INVALID_HEADERS'))
})

test('metadata mismatch reports INVALID_METADATA', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  workbook.getWorksheet('Metadata').getCell('B1').value = '2'
  const tampered = Buffer.from(await workbook.xlsx.writeBuffer())

  const parsed = await parseFeedbackWorkbook(tampered)
  assert.ok(parsed.issues.some(issue => issue.code === 'INVALID_METADATA'))
})

test('unknown sheet and merged cells are structural issues', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  workbook.addWorksheet('Santai')
  const unknown = Buffer.from(await workbook.xlsx.writeBuffer())
  const unknownParsed = await parseFeedbackWorkbook(unknown)
  assert.ok(unknownParsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))

  const merged = await load(bytes)
  merged.getWorksheet('Feedback').mergeCells('A2:B2')
  const mergedParsed = await parseFeedbackWorkbook(Buffer.from(await merged.xlsx.writeBuffer()))
  assert.ok(mergedParsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))
})

test('correction workbook carries Kesalahan and restores missing members', async () => {
  const snapshot = createSnapshot()
  const rows = [{
    excelRow: 2,
    articleId: 'g1',
    cells: ['g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1', 'not', '', '', '', '', '', '', ''],
  }]
  const issues = [{
    row: 2,
    column: 'Reason Tidak di TP',
    code: 'REQUIRED',
    message: 'Reason Tidak di TP: wajib diisi untuk Tidak di TP.',
  }]
  const bytes = await buildFeedbackWorkbook(snapshot, { rows, issues })
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')

  assert.equal(sheet.getCell('P1').value, 'Kesalahan')
  assert.match(String(sheet.getCell('P2').value), /Reason Tidak di TP: wajib diisi/)
  assert.equal(sheet.getCell('A3').value, 'g2')
  assert.match(String(sheet.getCell('P3').value), /tidak ada di file/)
  assert.equal(sheet.getCell('P3').protection?.locked ?? true, true)
})

test('correction keeps dropdowns and zero-leading text', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot(), {
    rows: [{ excelRow: 2, articleId: 'g1', cells: ['g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1', '', '', '', '', '', '', '', ''] }],
    issues: [{ row: 2, column: 'TP/SLoc', code: 'REQUIRED', message: 'TP/SLoc: wajib diisi.' }],
  })
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  assert.deepEqual(sheet.getCell('H2').dataValidation.formulae, ['TP_OPTIONS'])
  assert.deepEqual(sheet.getCell('K2').dataValidation.formulae, ['REASON_OPTIONS'])
  assert.equal(sheet.getCell('E2').value, '001')
})

test('entry filenames in the correction sheet survive a roundtrip', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot(), {
    issues: [{ row: 0, column: 'File', code: 'INVALID_HEADERS', message: 'File: header kolom tidak sesuai template.' }],
  })
  const workbook = await load(bytes)
  const errors = workbook.getWorksheet(SHEET_NAMES.fileErrors)
  assert.equal(errors.getCell('B2').value, 'File: header kolom tidak sesuai template.')
})

test('preflight rejects macros, external links, and nested paths', async () => {
  const base = await (async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
    zip.file('xl/workbook.xml', '<?xml version="1.0"?><workbook/>')
    return zip
  })()

  const clean = await base.generateAsync({ type: 'nodebuffer' })
  await preflightZip(clean)

  const macro = new JSZip()
  macro.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>')
  macro.file('xl/workbook.xml', '<workbook/>')
  macro.file('xl/vbaProject.bin', 'x')
  await assert.rejects(preflightZip(await macro.generateAsync({ type: 'nodebuffer' })), /INVALID_WORKBOOK|./)

  const links = new JSZip()
  links.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
  links.file('xl/workbook.xml', '<workbook/>')
  links.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship TargetMode="External" Target="http://x"/></Relationships>')
  await assert.rejects(preflightZip(await links.generateAsync({ type: 'nodebuffer' })))

  const hostile = new JSZip()
  hostile.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
  hostile.file('xl/workbook.xml', '<!DOCTYPE x><workbook/>')
  await assert.rejects(preflightZip(await hostile.generateAsync({ type: 'nodebuffer' })))

  const absolute = new JSZip()
  absolute.file('a.xml', 'x')
  await assert.rejects(preflightZip(await absolute.generateAsync({ type: 'nodebuffer' })))

  const wrongType = new JSZip()
  wrongType.file('[Content_Types].xml', '<Types/>')
  wrongType.file('xl/workbook.xml', '<workbook/>')
  await assert.rejects(preflightZip(await wrongType.generateAsync({ type: 'nodebuffer' })))
})

test('malformed buffers throw INVALID_WORKBOOK', async () => {
  await assert.rejects(parseFeedbackWorkbook(Buffer.from('not a zip')), error => error.code === 'INVALID_WORKBOOK')
  await assert.rejects(parseFeedbackWorkbook(Buffer.alloc(0)), error => error.code === 'INVALID_WORKBOOK')
})

test('only one parse runs at a time', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const first = parseFeedbackWorkbook(bytes)
  await assert.rejects(parseFeedbackWorkbook(bytes), error => error.code === 'FILE_PROCESSING_BUSY')
  await first
  const again = await parseFeedbackWorkbook(bytes)
  assert.equal(again.rows.length, 2)
})
test('hidden rows, hidden columns, and oversized dimensions are rejected', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())

  const hiddenRow = await load(bytes)
  hiddenRow.getWorksheet('Feedback').getRow(3).hidden = true
  const hiddenRowParsed = await parseFeedbackWorkbook(Buffer.from(await hiddenRow.xlsx.writeBuffer()))
  assert.ok(hiddenRowParsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))

  const hiddenColumn = await load(bytes)
  hiddenColumn.getWorksheet('Feedback').getColumn(10).hidden = true
  const hiddenColumnParsed = await parseFeedbackWorkbook(Buffer.from(await hiddenColumn.xlsx.writeBuffer()))
  assert.ok(hiddenColumnParsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))

  const huge = await load(bytes)
  huge.getWorksheet('Feedback').getCell(500, 40).value = 'x'
  await assert.rejects(parseFeedbackWorkbook(Buffer.from(await huge.xlsx.writeBuffer())), error => error.code === 'INVALID_WORKBOOK')
})

test('oversized feedback row count reports a structural issue', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const workbook = await load(bytes)
  const sheet = workbook.getWorksheet('Feedback')
  for (let row = 4; row <= 205; row += 1) sheet.getCell(row, 15).value = ''
  const parsed = await parseFeedbackWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()))
  assert.ok(parsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))
})

test('XML-invalid control characters in shared strings are rejected as unsafe cells', async () => {
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const zip = await JSZip.loadAsync(bytes)
  const strings = await zip.file('xl/sharedStrings.xml').async('string')
  zip.file('xl/sharedStrings.xml', strings.replace('<si><t>001</t></si>', '<si><t>00\u00011</t></si>'))
  const tampered = await zip.generateAsync({ type: 'nodebuffer' })
  // Control characters are either decoded into INVALID_CELL_TYPE issues or make the
  // XML unreadable; both paths must fail closed.
  await parseFeedbackWorkbook(tampered).then(
    parsed => assert.ok(parsed.issues.some(issue => issue.code === 'INVALID_CELL_TYPE')),
    error => assert.equal(error.code, 'INVALID_WORKBOOK'),
  )
})

test('preflight enforces entry count and per-entry bytes', async () => {
  const many = new JSZip()
  many.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
  many.file('xl/workbook.xml', '<workbook/>')
  for (let index = 0; index < 300; index += 1) many.file(`pad/${index}.bin`, 'x')
  await assert.rejects(preflightZip(await many.generateAsync({ type: 'nodebuffer' })))

  const big = new JSZip()
  big.file('[Content_Types].xml', '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>')
  big.file('xl/workbook.xml', '<workbook/>')
  big.file('pad/big.bin', Buffer.alloc(4 * 1024 * 1024 + 1))
  await assert.rejects(preflightZip(await big.generateAsync({ type: 'nodebuffer' })))
})

test('parse slot is released after a worker failure', async () => {
  await assert.rejects(parseFeedbackWorkbook(Buffer.from('garbage')), error => error.code === 'INVALID_WORKBOOK')
  const bytes = await buildFeedbackWorkbook(createSnapshot())
  const parsed = await parseFeedbackWorkbook(bytes)
  assert.equal(parsed.rows.length, 2)
})
