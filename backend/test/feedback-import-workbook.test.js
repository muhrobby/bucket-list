import test from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import {
  buildFeedbackWorkbook,
  buildProgressiveFeedbackWorkbook,
  parseFeedbackWorkbook,
  preflightZip,
  SHEET_NAMES,
} from '../src/feedback-workbook.js'
import {
  ERROR_HEADER,
  INPUT_HEADERS,
  SOURCE_HEADERS,
  STATUS_HEADERS,
} from '../src/feedback-import-contract.js'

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
  workbook.getWorksheet('Metadata').getCell('B1').value = '3'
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

test('v2 workbook includes locked Status Artikel, preserves Feedback dropdowns/protection/guide, and parses back cleanly', async () => {
  const statusRows = [
    ['g3', 'S001', 'Batch : 29-11-2026', '000999', 'Artikel Selesai', '5', 'DONE'],
    ['g4', 'S001', 'Batch : 29-11-2026', '000888', 'Artikel Besar', '100', 'Perlu penanganan operator'],
  ]
  const bytes = await buildProgressiveFeedbackWorkbook({
    snapshot: createSnapshot({ version: '2' }),
    statusRows,
  })
  const workbook = await load(bytes)

  const feedback = workbook.getWorksheet(SHEET_NAMES.feedback)
  assert.equal(feedback.getCell('E2').value, '001')
  assert.equal(feedback.getCell('E2').numFmt, '@')
  assert.deepEqual(feedback.getCell('H2').dataValidation.formulae, ['TP_OPTIONS'])
  assert.equal(feedback.getCell('H2').dataValidation.errorStyle, 'stop')
  assert.equal(feedback.getCell('K2').dataValidation.type, 'list')
  assert.equal(feedback.getCell('A2').protection?.locked ?? true, true)
  assert.equal(feedback.getCell('H2').protection.locked, false)

  const status = workbook.getWorksheet(SHEET_NAMES.status)
  assert.ok(status)
  STATUS_HEADERS.forEach((header, index) => {
    assert.equal(status.getCell(1, index + 1).value, header)
    assert.equal(status.getCell(1, index + 1).protection?.locked ?? true, true)
  })
  assert.equal(status.getCell('D2').value, '000999')
  assert.equal(status.getCell('D2').numFmt, '@')
  assert.equal(status.getCell('G2').value, 'DONE')
  assert.equal(status.getCell('G3').value, 'Perlu penanganan operator')
  for (let col = 1; col <= 7; col += 1) {
    assert.equal(status.getCell(2, col).protection?.locked ?? true, true)
  }
  assert.ok(workbook.getWorksheet(SHEET_NAMES.guide).getCell('A1').value)
  assert.equal(workbook.getWorksheet(SHEET_NAMES.metadata).getCell('B1').value, '2')

  const parsed = await parseFeedbackWorkbook(bytes)
  assert.equal(parsed.metadata.templateVersion, '2')
  assert.equal(parsed.metadata.exportId, EXPORT_ID)
  // Status Artikel rows are ignored as source of truth; only Feedback rows are returned.
  assert.deepEqual(parsed.rows.map(row => row.articleId), ['g1', 'g2'])
  assert.deepEqual(parsed.issues, [])
})

test('read-only v2 workbook throws READ_ONLY_WORKBOOK; empty exportId with Feedback reports INVALID_METADATA', async () => {
  const bytes = await buildProgressiveFeedbackWorkbook({
    snapshot: null,
    statusRows: [['g3', 'S001', 'Batch : 29-11-2026', '000999', 'Artikel Selesai', '5', 'DONE']],
  })
  const workbook = await load(bytes)
  assert.equal(workbook.getWorksheet(SHEET_NAMES.feedback), undefined)
  assert.ok(workbook.getWorksheet(SHEET_NAMES.status))
  assert.equal(workbook.getWorksheet(SHEET_NAMES.metadata).getCell('B1').value, '2')
  assert.equal(workbook.getWorksheet(SHEET_NAMES.metadata).getCell('B2').value ?? '', '')

  await assert.rejects(
    parseFeedbackWorkbook(bytes),
    error => error.code === 'READ_ONLY_WORKBOOK' && error.status === 400,
  )

  // Adding a Feedback sheet to empty-exportId metadata v2 must NOT be treated as READ_ONLY_WORKBOOK.
  const editable = await load(await buildProgressiveFeedbackWorkbook({
    snapshot: createSnapshot({ version: '2' }),
    statusRows: [],
  }))
  editable.getWorksheet(SHEET_NAMES.metadata).getCell('B2').value = ''
  const parsed = await parseFeedbackWorkbook(Buffer.from(await editable.xlsx.writeBuffer()))
  assert.ok(parsed.issues.some(issue => issue.code === 'INVALID_METADATA'))
})

test('decodeMetadata checks cell types and A1:B2 shape before accepting ID', async () => {
  const bytes = await buildProgressiveFeedbackWorkbook({
    snapshot: createSnapshot({ version: '2' }),
  })

  const numericVersion = await load(bytes)
  numericVersion.getWorksheet(SHEET_NAMES.metadata).getCell('B1').value = 2
  const numParsed = await parseFeedbackWorkbook(Buffer.from(await numericVersion.xlsx.writeBuffer()))
  assert.ok(numParsed.issues.some(issue => issue.code === 'INVALID_METADATA'))

  const formulaId = await load(bytes)
  formulaId.getWorksheet(SHEET_NAMES.metadata).getCell('B2').value = { formula: `"${EXPORT_ID}"` }
  const formulaParsed = await parseFeedbackWorkbook(Buffer.from(await formulaId.xlsx.writeBuffer()))
  assert.ok(formulaParsed.issues.some(issue => issue.code === 'INVALID_METADATA'))

  const extraCell = await load(bytes)
  extraCell.getWorksheet(SHEET_NAMES.metadata).getCell('C1').value = 'extra'
  const extraParsed = await parseFeedbackWorkbook(Buffer.from(await extraCell.xlsx.writeBuffer()))
  assert.ok(extraParsed.issues.some(issue => issue.code === 'INVALID_METADATA'))
})

test('per-sheet allowlist v1/v2 and v2 row/column/member limits are enforced', async () => {
  // v1 workbook with Status Artikel sheet is rejected
  const v1 = await load(await buildFeedbackWorkbook(createSnapshot()))
  v1.addWorksheet(SHEET_NAMES.status)
  const v1Parsed = await parseFeedbackWorkbook(Buffer.from(await v1.xlsx.writeBuffer()))
  assert.ok(v1Parsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))

  // v2 workbook with 250 feedback articles passes
  const articles250 = Array.from({ length: 250 }, (_, index) => ({
    id: `g${index}`,
    sourceVersion: SOURCE_VERSION,
    sourceCells: [`g${index}`, SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', String(index).padStart(6, '0'), 'Nama', '1'],
  }))
  const v2MaxBytes = await buildProgressiveFeedbackWorkbook({
    snapshot: createSnapshot({ version: '2', articles: articles250 }),
  })
  const v2MaxParsed = await parseFeedbackWorkbook(v2MaxBytes)
  assert.equal(v2MaxParsed.rows.length, 250)
  assert.deepEqual(v2MaxParsed.issues, [])

  // v2 workbook with 250 Feedback + 1 Status Artikel = 251 > 250 members -> INVALID_STRUCTURE
  const overMembers = await load(v2MaxBytes)
  const statusSheet = overMembers.addWorksheet(SHEET_NAMES.status)
  STATUS_HEADERS.forEach((h, i) => { statusSheet.getCell(1, i + 1).value = h })
  statusSheet.getRow(2).values = ['g999', 'S001', 'Batch : 29-11-2026', '999', 'Nama', '1', 'DONE']
  const overMembersParsed = await parseFeedbackWorkbook(Buffer.from(await overMembers.xlsx.writeBuffer()))
  assert.ok(overMembersParsed.issues.some(issue => issue.code === 'INVALID_STRUCTURE'))

  // v2 Status Artikel > 7 columns -> INVALID_WORKBOOK
  const wideStatus = await load(await buildProgressiveFeedbackWorkbook({
    snapshot: createSnapshot({ version: '2' }),
    statusRows: [['g3', 'S001', 'Batch : 29-11-2026', '000999', 'Artikel', '5', 'DONE']],
  }))
  wideStatus.getWorksheet(SHEET_NAMES.status).getCell(1, 8).value = 'Extra'
  await assert.rejects(
    parseFeedbackWorkbook(Buffer.from(await wideStatus.xlsx.writeBuffer())),
    error => error.code === 'INVALID_WORKBOOK',
  )
})

test('workbook sets readable column widths for headers, dropdown options, and auxiliary sheets', async () => {
  const longTpLabel = 'TP Tersedia - Gudang Utama Lantai 2'
  const longReasonLabel = 'Sudah dilakukan transfer posting pada periode sebelumnya'
  const snapshot = createSnapshot({
    version: '2',
    tpSlocs: [
      { id: 'tp', label: longTpLabel, kind: 'TP' },
      { id: 'not', label: 'Tidak di TP', kind: 'NOT_TP' },
    ],
    reasons: [
      { id: 'prev', label: longReasonLabel, kind: 'PREVIOUS_TP' },
      { id: 'sold', label: 'Terjual', kind: 'SOLD' },
    ],
  })
  const statusRows = [
    ['g3', 'S001', 'Batch : 29-11-2026', '000999', 'Nama Artikel Status Yang Cukup Panjang', '5', 'Perlu penanganan operator'],
  ]

  const bytes = await buildProgressiveFeedbackWorkbook({ snapshot, statusRows })
  const workbook = await load(bytes)
  const feedback = workbook.getWorksheet(SHEET_NAMES.feedback)
  const allHeaders = [...SOURCE_HEADERS, ...INPUT_HEADERS]

  allHeaders.forEach((header, index) => {
    const width = feedback.getColumn(index + 1).width
    assert.ok(typeof width === 'number' && width >= header.length + 6, `column ${header} width ${width} too narrow`)
  })
  // Versi Sumber (64-char hash) is capped while remaining wider than its header.
  assert.ok(feedback.getColumn(2).width <= 24)
  // Dropdown columns expand to fit the longest validation option plus arrow padding.
  assert.ok(feedback.getColumn(8).width >= longTpLabel.length + 6)
  assert.ok(feedback.getColumn(11).width >= longReasonLabel.length + 6)

  const status = workbook.getWorksheet(SHEET_NAMES.status)
  STATUS_HEADERS.forEach((header, index) => {
    const width = status.getColumn(index + 1).width
    assert.ok(typeof width === 'number' && width >= header.length + 6, `status column ${header} width ${width} too narrow`)
  })
  assert.ok(status.getColumn(7).width >= 'Perlu penanganan operator'.length + 4)

  const guide = workbook.getWorksheet(SHEET_NAMES.guide)
  assert.ok(guide.getColumn(1).width >= 60)

  // Sheet protection allows resizing columns and using AutoFilter while keeping locked cells protected.
  const zip = await JSZip.loadAsync(bytes)
  const feedbackXml = await zip.file('xl/worksheets/sheet2.xml').async('string')
  assert.match(feedbackXml, /<sheetProtection[^>]*formatColumns="0"/)
  assert.match(feedbackXml, /<sheetProtection[^>]*autoFilter="0"/)

  // Roundtrip parse remains clean with custom column widths.
  const parsed = await parseFeedbackWorkbook(bytes)
  assert.deepEqual(parsed.issues, [])
  assert.equal(parsed.rows.length, 2)

  // Correction workbook also widens Kesalahan and Kesalahan File columns.
  const corrBytes = await buildFeedbackWorkbook(snapshot, {
    rows: [{ excelRow: 2, articleId: 'g1', cells: ['g1', SOURCE_VERSION, 'S001', 'Batch : 29-11-2026', '001', '', '1', '', '', '', '', '', '', '', ''] }],
    issues: [
      { row: 2, column: 'TP/SLoc', code: 'REQUIRED', message: 'TP/SLoc: wajib diisi.' },
      { row: 0, column: 'File', code: 'INVALID_HEADERS', message: 'File: header kolom tidak sesuai template.' },
    ],
  })
  const corrWb = await load(corrBytes)
  const corrFeedback = corrWb.getWorksheet(SHEET_NAMES.feedback)
  assert.ok(corrFeedback.getColumn(16).width >= 45)
  assert.equal(corrFeedback.getCell(1, 16).value, ERROR_HEADER)
  const fileErrors = corrWb.getWorksheet(SHEET_NAMES.fileErrors)
  assert.ok(fileErrors.getColumn(1).width >= 10)
  assert.ok(fileErrors.getColumn(2).width >= 45)
})
