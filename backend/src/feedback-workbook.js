import ExcelJS from 'exceljs'
import yauzl from 'yauzl'
import { Worker } from 'node:worker_threads'
import {
  ERROR_HEADER,
  IMPORT_LIMITS,
  INPUT_HEADERS,
  PROGRESSIVE_LIMITS,
  SOURCE_HEADERS,
  STATUS_HEADERS,
  TEMPLATE_VERSION,
  TEMPLATE_VERSION_V2,
} from './feedback-import-contract.js'
import { fault } from './errors.js'

export const SHEET_NAMES = Object.freeze({
  feedback: 'Feedback',
  status: 'Status Artikel',
  guide: 'Petunjuk',
  reference: 'Referensi',
  metadata: 'Metadata',
  fileErrors: 'Kesalahan File',
})

const ALLOWED_SHEETS_V1 = new Set([
  SHEET_NAMES.feedback,
  SHEET_NAMES.guide,
  SHEET_NAMES.reference,
  SHEET_NAMES.metadata,
  SHEET_NAMES.fileErrors,
])
const ALLOWED_SHEETS_V2 = new Set([
  SHEET_NAMES.feedback,
  SHEET_NAMES.status,
  SHEET_NAMES.guide,
  SHEET_NAMES.reference,
  SHEET_NAMES.metadata,
  SHEET_NAMES.fileErrors,
])
const TP_OPTIONS_NAME = 'TP_OPTIONS'
const REASON_OPTIONS_NAME = 'REASON_OPTIONS'
const FEEDBACK_COLUMNS = SOURCE_HEADERS.length + INPUT_HEADERS.length
const MAX_DECODED_CELLS = 50000
const MAX_FEEDBACK_ROWS = 202
const FORMULA_PREFIX = '[FORMULA DITOLAK] '
const XML_INVALID_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HEADER_PADDING = 6
const CELL_PADDING = 4

const FEEDBACK_COLUMN_BOUNDS = Object.freeze([
  { min: 14, max: 28 }, // ID Artikel
  { min: 18, max: 24 }, // Versi Sumber
  { min: 12, max: 24 }, // Toko
  { min: 22, max: 32 }, // Batch
  { min: 16, max: 24 }, // SKU
  { min: 28, max: 48 }, // Nama Artikel
  { min: 20, max: 24 }, // Qty Incomplete
  { min: 24, max: 60 }, // TP/SLoc (dropdown)
  { min: 14, max: 20 }, // Qty TP
  { min: 26, max: 36 }, // No. Article Document
  { min: 32, max: 80 }, // Reason Tidak di TP (dropdown)
  { min: 20, max: 32 }, // No. Receipt
  { min: 26, max: 40 }, // Tujuan TP Sebelumnya
  { min: 28, max: 40 }, // Dokumen TP Sebelumnya
  { min: 30, max: 50 }, // Detail Reason
  { min: 45, max: 65 }, // Kesalahan
])

const STATUS_COLUMN_BOUNDS = Object.freeze([
  { min: 14, max: 28 }, // ID
  { min: 12, max: 24 }, // Toko
  { min: 22, max: 32 }, // Batch
  { min: 16, max: 24 }, // SKU
  { min: 28, max: 48 }, // Nama Artikel
  { min: 20, max: 24 }, // Qty Incomplete
  { min: 28, max: 40 }, // Status
])

const FILE_ERROR_COLUMN_BOUNDS = Object.freeze([
  { min: 10, max: 16 }, // Baris
  { min: 45, max: 80 }, // Kesalahan
])

const GUIDE_LINES = [
  'Petunjuk pengisian feedback offline',
  '',
  '1. Jangan menambah, menghapus, atau menduplikasi baris artikel. Urutan baris boleh diubah.',
  '2. Seluruh baris wajib diisi sesuai pilihan TP/SLoc dan Reason.',
  '3. TP: isi Qty TP (desimal dengan titik, contoh 1.5) dan No. Article Document; Reason harus kosong.',
  '4. Tidak di TP: kosongkan Qty TP dan No. Article Document, isi Reason.',
  '5. Reason terjual: isi No. Receipt. Tujuan/Dokumen TP sebelumnya harus kosong.',
  '6. Reason TP sebelumnya: isi Tujuan dan Dokumen TP Sebelumnya, No. Receipt kosong.',
  '7. Reason lainnya: isi Detail Reason. Reason umum: cukup Reason.',
  '8. Teks yang diawali nol (contoh 000123) wajib tetap format Text.',
  '9. Kolom A:G adalah sumber terkunci; mengubahnya membuat file ditolak.',
  '10. File export berlaku 7 hari. Kosongkan seluruh sel feedback untuk membatalkan.',
  '11. Satu baris salah menolak seluruh file; perbaiki kolom Kesalahan lalu unggah ulang.',
]

function headerAt(index) {
  if (index < SOURCE_HEADERS.length) return SOURCE_HEADERS[index]
  return INPUT_HEADERS[index - SOURCE_HEADERS.length] ?? ERROR_HEADER
}

function cellTypeMessage(header) {
  return `${header}: tipe sel tidak didukung.`
}

function boundedText(value) {
  return value.replace(/[\r\n]+/g, ' ').slice(0, 300)
}

function normalizeCells(cells) {
  const out = []
  for (let index = 0; index < FEEDBACK_COLUMNS; index += 1) {
    const cell = cells?.[index]
    out.push(typeof cell === 'string' ? cell : '')
  }
  return out
}

function normalizeIssues(issues) {
  if (!Array.isArray(issues)) return []
  return issues.map(issue => ({
    row: Number.isSafeInteger(issue?.row) && issue.row > 0 ? issue.row : 0,
    column: typeof issue?.column === 'string' ? issue.column : 'File',
    code: typeof issue?.code === 'string' ? issue.code : 'INVALID_STRUCTURE',
    message: typeof issue?.message === 'string' ? boundedText(issue.message) : 'File: tidak valid.',
  }))
}

function writeTextCell(sheet, row, column, value) {
  const cell = sheet.getCell(row, column)
  cell.value = typeof value === 'string' ? value : ''
  cell.numFmt = '@'
  return cell
}

function longestLineLength(value) {
  if (typeof value !== 'string' || value.length === 0) return 0
  let max = 0
  for (const line of value.split('\n')) {
    if (line.length > max) max = line.length
  }
  return max
}

function clampWidth(width, min, max) {
  return Math.max(min, Math.min(max, width))
}

function applyColumnWidths(sheet, headers, rowValues, bounds, extraCandidates = new Map()) {
  headers.forEach((header, index) => {
    const colIndex = index + 1
    const bound = bounds[index] ?? { min: 16, max: 48 }
    let required = longestLineLength(header) + HEADER_PADDING
    for (const row of rowValues) {
      const len = longestLineLength(row?.[index])
      if (len > 0) required = Math.max(required, len + CELL_PADDING)
    }
    const extras = extraCandidates.get(colIndex)
    if (Array.isArray(extras)) {
      for (const candidate of extras) {
        const len = longestLineLength(candidate)
        if (len > 0) required = Math.max(required, len + HEADER_PADDING)
      }
    }
    sheet.getColumn(colIndex).width = clampWidth(required, bound.min, bound.max)
  })
}

function applyListValidation(cell, name, title, message) {
  cell.dataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: [name],
    showErrorMessage: true,
    errorStyle: 'stop',
    errorTitle: title,
    error: message,
  }
}

function populateGuideSheet(workbook) {
  const guide = workbook.addWorksheet(SHEET_NAMES.guide)
  GUIDE_LINES.forEach((line, index) => {
    const cell = writeTextCell(guide, index + 1, 1, line)
    cell.protection = { locked: true }
  })
  const guideWidth = Math.max(...GUIDE_LINES.map(longestLineLength)) + CELL_PADDING
  guide.getColumn(1).width = clampWidth(guideWidth, 60, 110)
  return guide
}

async function populateFeedbackAndReference(workbook, snapshot, { rows = [], issues = [] } = {}) {
  const safeIssues = normalizeIssues(issues)
  const correction = safeIssues.length > 0
  const submitted = (Array.isArray(rows) ? rows : []).map(row => ({
    excelRow: Number.isSafeInteger(row?.excelRow) ? row.excelRow : 0,
    articleId: typeof row?.articleId === 'string' ? row.articleId : '',
    cells: normalizeCells(row?.cells),
  }))

  const seen = new Set(submitted.map(row => row.articleId))
  const dataRows = submitted.map((row) => {
    const rowIssues = safeIssues
      .filter(issue => issue.row === row.excelRow && issue.column !== 'File')
      .map(issue => issue.message)
    return { cells: row.cells, messages: [...new Set(rowIssues)] }
  })

  for (const article of snapshot.articles) {
    if (seen.has(article.id)) continue
    const message = 'ID Artikel: artikel dari template tidak ada di file.'
    dataRows.push({
      cells: [...normalizeCells(article.sourceCells).slice(0, SOURCE_HEADERS.length), ...Array(INPUT_HEADERS.length).fill('')],
      messages: [message],
    })
  }

  const feedback = workbook.addWorksheet(SHEET_NAMES.feedback)

  const headers = correction
    ? [...SOURCE_HEADERS, ...INPUT_HEADERS, ERROR_HEADER]
    : [...SOURCE_HEADERS, ...INPUT_HEADERS]
  headers.forEach((header, index) => {
    const cell = writeTextCell(feedback, 1, index + 1, header)
    cell.protection = { locked: true }
  })

  dataRows.forEach((row, index) => {
    const excelRow = index + 2
    row.cells.forEach((value, cellIndex) => {
      const column = cellIndex + 1
      const cell = writeTextCell(feedback, excelRow, column, value)
      cell.protection = { locked: cellIndex < SOURCE_HEADERS.length }
    })
    for (let column = FEEDBACK_COLUMNS + 1; column <= headers.length; column += 1) {
      writeTextCell(feedback, excelRow, column, '').protection = { locked: true }
    }
    applyListValidation(feedback.getCell(excelRow, 8), TP_OPTIONS_NAME, 'Pilihan tidak valid', 'Pilih TP/SLoc dari daftar.')
    applyListValidation(feedback.getCell(excelRow, 11), REASON_OPTIONS_NAME, 'Pilihan tidak valid', 'Pilih reason dari daftar.')
    if (correction) {
      writeTextCell(feedback, excelRow, headers.length, row.messages.join('\n')).protection = { locked: true }
    }
  })

  const widthRows = dataRows.map(row => (
    correction ? [...row.cells, row.messages.join('\n')] : row.cells
  ))
  const dropdownCandidates = new Map([
    [8, (Array.isArray(snapshot.tpSlocs) ? snapshot.tpSlocs : []).map(option => String(option.label))],
    [11, (Array.isArray(snapshot.reasons) ? snapshot.reasons : []).map(option => String(option.label))],
  ])
  applyColumnWidths(feedback, headers, widthRows, FEEDBACK_COLUMN_BOUNDS, dropdownCandidates)

  feedback.views = [{ state: 'frozen', ySplit: 1 }]
  const lastColumn = correction ? 'P' : 'O'
  feedback.autoFilter = { from: 'A1', to: `${lastColumn}${Math.max(1, dataRows.length + 1)}` }
  await feedback.protect(`fb-${Math.random().toString(36).slice(2)}`, {
    spinCount: 1000,
    formatColumns: true,
    autoFilter: true,
  })

  return { safeIssues }
}

async function populateReferenceSheet(workbook, snapshot) {
  const reference = workbook.addWorksheet(SHEET_NAMES.reference)
  writeTextCell(reference, 1, 1, 'TP').protection = { locked: true }
  writeTextCell(reference, 1, 2, 'Reason').protection = { locked: true }
  const tpSlocs = Array.isArray(snapshot.tpSlocs) ? snapshot.tpSlocs : []
  const reasons = Array.isArray(snapshot.reasons) ? snapshot.reasons : []
  const writeOptions = (list, column) => {
    list.forEach((option, index) => {
      writeTextCell(reference, index + 2, column, String(option.label)).protection = { locked: true }
    })
  }
  writeOptions(tpSlocs, 1)
  writeOptions(reasons, 2)
  workbook.definedNames.add(
    `'${SHEET_NAMES.reference}'!$A$2:$A$${Math.max(2, tpSlocs.length + 1)}`,
    TP_OPTIONS_NAME,
  )
  workbook.definedNames.add(
    `'${SHEET_NAMES.reference}'!$B$2:$B$${Math.max(2, reasons.length + 1)}`,
    REASON_OPTIONS_NAME,
  )
  reference.state = 'veryHidden'
  await reference.protect(`rf-${Math.random().toString(36).slice(2)}`, { spinCount: 1000 })
}

async function populateStatusSheet(workbook, statusRows) {
  const status = workbook.addWorksheet(SHEET_NAMES.status)
  STATUS_HEADERS.forEach((header, index) => {
    writeTextCell(status, 1, index + 1, header).protection = { locked: true }
  })
  statusRows.forEach((row, index) => {
    const excelRow = index + 2
    for (let col = 0; col < STATUS_HEADERS.length; col += 1) {
      const value = typeof row?.[col] === 'string' ? row[col] : ''
      writeTextCell(status, excelRow, col + 1, value).protection = { locked: true }
    }
  })
  applyColumnWidths(status, STATUS_HEADERS, statusRows, STATUS_COLUMN_BOUNDS)
  status.views = [{ state: 'frozen', ySplit: 1 }]
  status.autoFilter = { from: 'A1', to: `G${Math.max(1, statusRows.length + 1)}` }
  await status.protect(`st-${Math.random().toString(36).slice(2)}`, {
    spinCount: 1000,
    formatColumns: true,
    autoFilter: true,
  })
}

async function populateMetadataSheet(workbook, { templateVersion, exportId }) {
  const metadata = workbook.addWorksheet(SHEET_NAMES.metadata)
  writeTextCell(metadata, 1, 1, 'templateVersion').protection = { locked: true }
  writeTextCell(metadata, 1, 2, templateVersion).protection = { locked: true }
  writeTextCell(metadata, 2, 1, 'exportId').protection = { locked: true }
  writeTextCell(metadata, 2, 2, exportId).protection = { locked: true }
  metadata.state = 'veryHidden'
  await metadata.protect(`md-${Math.random().toString(36).slice(2)}`, { spinCount: 1000 })
}

function populateFileErrorsSheet(workbook, safeIssues) {
  const fileIssues = safeIssues.filter(issue => issue.column === 'File' || issue.row === 0)
  if (fileIssues.length > 0) {
    const errors = workbook.addWorksheet(SHEET_NAMES.fileErrors)
    writeTextCell(errors, 1, 1, 'Baris')
    writeTextCell(errors, 1, 2, ERROR_HEADER)
    fileIssues.forEach((issue, index) => {
      writeTextCell(errors, index + 2, 1, String(issue.row))
      writeTextCell(errors, index + 2, 2, issue.message)
    })
    applyColumnWidths(
      errors,
      ['Baris', ERROR_HEADER],
      fileIssues.map(issue => [String(issue.row), issue.message]),
      FILE_ERROR_COLUMN_BOUNDS,
    )
  }
}

/**
 * Build the export template or the correction workbook from trusted snapshot data.
 * Rows come from a decoded upload; never trust uploaded files as a base workbook.
 */
export async function buildFeedbackWorkbook(snapshot, { rows = [], issues = [], statusRows = [] } = {}) {
  if (!snapshot || !Array.isArray(snapshot.articles) || snapshot.articles.length === 0) {
    throw fault('SERVICE_UNAVAILABLE')
  }

  const isV2 = snapshot.version === TEMPLATE_VERSION_V2
  const workbook = new ExcelJS.Workbook()
  populateGuideSheet(workbook)
  const { safeIssues } = await populateFeedbackAndReference(workbook, snapshot, { rows, issues })
  if (isV2 && Array.isArray(statusRows) && statusRows.length > 0) {
    await populateStatusSheet(workbook, statusRows)
  }
  await populateReferenceSheet(workbook, snapshot)
  await populateMetadataSheet(workbook, {
    templateVersion: isV2 ? TEMPLATE_VERSION_V2 : TEMPLATE_VERSION,
    exportId: String(snapshot.id),
  })
  populateFileErrorsSheet(workbook, safeIssues)

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

/**
 * Build a progressive v2 workbook (editable Feedback + optional Status Artikel,
 * or read-only Status Artikel only when snapshot is null).
 */
export async function buildProgressiveFeedbackWorkbook({ snapshot = null, statusRows = [], rows = [], issues = [] } = {}) {
  if (!Array.isArray(statusRows)) throw fault('SERVICE_UNAVAILABLE')

  if (snapshot !== null) {
    if (!Array.isArray(snapshot.articles) || snapshot.articles.length === 0) {
      throw fault('SERVICE_UNAVAILABLE')
    }
    if (snapshot.articles.length + statusRows.length > PROGRESSIVE_LIMITS.articlesPerPart) {
      throw fault('SERVICE_UNAVAILABLE')
    }
    return buildFeedbackWorkbook(
      { ...snapshot, version: TEMPLATE_VERSION_V2 },
      { rows, issues, statusRows },
    )
  }

  if (statusRows.length === 0 || statusRows.length > PROGRESSIVE_LIMITS.articlesPerPart) {
    throw fault('SERVICE_UNAVAILABLE')
  }

  const workbook = new ExcelJS.Workbook()
  populateGuideSheet(workbook)
  await populateStatusSheet(workbook, statusRows)
  await populateMetadataSheet(workbook, {
    templateVersion: TEMPLATE_VERSION_V2,
    exportId: '',
  })

  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

function preflightFailure() {
  return fault('INVALID_WORKBOOK')
}

/**
 * Bounded ZIP preflight before ExcelJS sees the buffer. Reads every entry so that
 * advertised sizes are backed by the actual streamed bytes.
 */
export function preflightZip(buffer) {
  return new Promise((resolve, reject) => {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      reject(preflightFailure())
      return
    }

    let settled = false
    let zip = null
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (zip) {
        try { zip.close() } catch { /* already closed */ }
        zip = null
      }
      if (error) reject(error instanceof Error && error.code ? error : preflightFailure())
      else resolve()
    }
    const timer = setTimeout(() => finish(preflightFailure()), IMPORT_LIMITS.zipTimeoutMs)

    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, opened) => {
      if (error) {
        finish(error)
        return
      }
      zip = opened
      const names = new Set()
      const texts = new Map()
      let entries = 0
      let totalBytes = 0

      const fail = () => {
        finish(preflightFailure())
      }

      const readEntry = (entry) => {
        const name = entry.fileName
        const lower = name.toLowerCase()
        if (names.has(name)) { fail(); return }
        names.add(name)
        entries += 1
        if (entries > IMPORT_LIMITS.zipEntries) { fail(); return }
        if (entry.isEncrypted?.() || entry.generalPurposeBitFlag & 0x1) { fail(); return }
        if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) { fail(); return }
        if (Array.isArray(entry.extraFields) && entry.extraFields.some(field => field.id === 0x0001)) {
          fail()
          return
        }
        if (entry.uncompressedSize > IMPORT_LIMITS.zipEntryBytes) { fail(); return }
        if (
          lower === 'xl/vbaproject.bin'
          || lower.startsWith('xl/embeddings/')
          || lower.startsWith('xl/externallinks/')
          || lower.startsWith('xl/media/')
          || lower.startsWith('xl/activex/')
        ) {
          fail()
          return
        }

        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) { fail(); return }
          let size = 0
          const chunks = []
          stream.on('data', (chunk) => {
            size += chunk.length
            totalBytes += chunk.length
            if (size > IMPORT_LIMITS.zipEntryBytes || totalBytes > IMPORT_LIMITS.zipTotalBytes) {
              stream.destroy()
              fail()
              return
            }
            if (lower.endsWith('.xml') || lower.endsWith('.rels')) chunks.push(chunk)
          })
          stream.on('error', fail)
          stream.on('end', () => {
            if (settled) return
            if (size !== entry.uncompressedSize) { fail(); return }
            const text = Buffer.concat(chunks).toString('utf8')
            if (/<!DOCTYPE|<!ENTITY/i.test(text)) { fail(); return }
            if (lower.endsWith('.rels') && /TargetMode\s*=\s*["']?External/i.test(text)) {
              fail()
              return
            }
            texts.set(lower, text)
            zip.readEntry()
          })
        })
      }

      zip.on('error', fail)
      zip.on('end', () => {
        if (settled) return
        const lowerNames = new Set([...names].map(name => name.toLowerCase()))
        if (!lowerNames.has('[content_types].xml') || !lowerNames.has('xl/workbook.xml')) {
          fail()
          return
        }
        const contentTypes = texts.get('[content_types].xml') ?? ''
        if (/macroEnabled/i.test(contentTypes)) { fail(); return }
        if (!/spreadsheetml\.sheet\.main\+xml/i.test(contentTypes)) { fail(); return }
        finish()
      })
      zip.on('entry', readEntry)
      zip.readEntry()
    })
  })
}

function decodeCell(cell) {
  if (!cell) return { text: '', failed: false }
  const value = cell.value
  if (value === null || value === undefined) return { text: '', failed: false }

  if (typeof value === 'string') {
    if (XML_INVALID_CONTROLS.test(value)) return { text: '', failed: true }
    return { text: value, failed: false }
  }

  if (typeof value === 'number') {
    const ok = Number.isFinite(value) && value > 0
    return { text: String(value), failed: !ok, numeric: true }
  }

  if (typeof value === 'boolean' || value instanceof Date) {
    return { text: typeof value === 'boolean' ? String(value) : value.toISOString(), failed: true }
  }

  if (typeof value === 'object') {
    if (value.formula || value.sharedFormula) {
      return { text: `${FORMULA_PREFIX}${value.formula ?? value.sharedFormula}`, failed: true }
    }
    if (value.richText) {
      return { text: value.richText.map(part => part.text ?? '').join(''), failed: true }
    }
    if (value.hyperlink) return { text: String(value.text ?? ''), failed: true }
    if (value.error) return { text: String(value.error), failed: true }
  }

  return { text: String(cell.text ?? ''), failed: true }
}

function decodeFeedbackSheet(sheet, issues, maxRows = MAX_FEEDBACK_ROWS) {
  const rows = []
  if (!sheet) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: sheet Feedback tidak ada.' })
    return { rows, ok: false }
  }

  if (sheet.hasMerges) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: sel Feedback digabung.' })
    return { rows, ok: false }
  }
  if ((sheet.columns ?? []).some(column => column.hidden)) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: kolom Feedback disembunyikan.' })
    return { rows, ok: false }
  }
  if (sheet.columnCount > FEEDBACK_COLUMNS + 1) throw preflightFailure()
  if (sheet.rowCount > maxRows) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: jumlah baris Feedback melebihi batas.' })
    return { rows, ok: false }
  }
  if (sheet.rowCount * (FEEDBACK_COLUMNS + 1) > MAX_DECODED_CELLS) throw preflightFailure()

  const expected = [...SOURCE_HEADERS, ...INPUT_HEADERS]
  const headerRow = sheet.getRow(1)
  const headers = []
  let headerOk = true
  for (let column = 1; column <= FEEDBACK_COLUMNS; column += 1) {
    const decoded = decodeCell(headerRow.findCell(column))
    headers.push(decoded.text)
    if (decoded.text !== expected[column - 1]) headerOk = false
  }
  const extra = decodeCell(headerRow.findCell(FEEDBACK_COLUMNS + 1))
  if (extra.text !== '' && extra.text !== ERROR_HEADER) headerOk = false

  if (!headerOk) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_HEADERS', message: 'File: header kolom tidak sesuai template.' })
    return { rows, ok: false }
  }

  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.findRow(rowNumber)
    if (!row) continue
    if (row.hidden) {
      issues.push({ row: rowNumber, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: baris Feedback disembunyikan.' })
      return { rows, ok: false }
    }
    if (!row.hasValues) continue

    const cells = []
    let failed = false
    for (let column = 1; column <= FEEDBACK_COLUMNS; column += 1) {
      const decoded = decodeCell(row.findCell(column))
      const numericAllowed = decoded.numeric === true && column === 9
      if (decoded.failed || (decoded.numeric === true && !numericAllowed)) {
        failed = true
        issues.push({
          row: rowNumber,
          column: headerAt(column - 1),
          code: 'INVALID_CELL_TYPE',
          message: cellTypeMessage(headerAt(column - 1)),
        })
      }
      cells.push(decoded.text)
    }
    if (failed && XML_INVALID_CONTROLS.test(cells.join(''))) {
      for (let column = 1; column <= FEEDBACK_COLUMNS; column += 1) {
        cells[column - 1] = cells[column - 1].replace(XML_INVALID_CONTROLS, '')
      }
    }
    rows.push({ excelRow: rowNumber, cells, articleId: cells[0] })
  }

  return { rows, ok: true }
}

function isStrictMetadataCell(decoded) {
  return !decoded.failed && decoded.numeric !== true
}

function decodeMetadata(sheet, issues) {
  const metadata = { templateVersion: '', exportId: '' }
  const fail = () => {
    issues.push({ row: 0, column: 'File', code: 'INVALID_METADATA', message: 'File: metadata template tidak sesuai.' })
    return metadata
  }
  if (!sheet) return fail()
  if (sheet.hasMerges || sheet.rowCount > 2 || sheet.columnCount > 2) return fail()

  const a1 = decodeCell(sheet.getCell(1, 1))
  const b1 = decodeCell(sheet.getCell(1, 2))
  const a2 = decodeCell(sheet.getCell(2, 1))
  const b2 = decodeCell(sheet.getCell(2, 2))
  if (!isStrictMetadataCell(a1) || !isStrictMetadataCell(b1) || !isStrictMetadataCell(a2) || !isStrictMetadataCell(b2)) {
    return fail()
  }
  if (a1.text !== 'templateVersion' || a2.text !== 'exportId') return fail()

  if (b1.text === TEMPLATE_VERSION) {
    if (!UUID_PATTERN.test(b2.text)) return fail()
    metadata.templateVersion = TEMPLATE_VERSION
    metadata.exportId = b2.text.toLowerCase()
    return metadata
  }

  if (b1.text === TEMPLATE_VERSION_V2) {
    if (b2.text === '') {
      metadata.templateVersion = TEMPLATE_VERSION_V2
      metadata.exportId = ''
      return metadata
    }
    if (!UUID_PATTERN.test(b2.text)) return fail()
    metadata.templateVersion = TEMPLATE_VERSION_V2
    metadata.exportId = b2.text.toLowerCase()
    return metadata
  }

  return fail()
}

function verifyStatusSheet(sheet, issues) {
  if (!sheet) return 0
  if (sheet.columnCount > PROGRESSIVE_LIMITS.statusColumns) throw preflightFailure()
  if (sheet.rowCount * PROGRESSIVE_LIMITS.statusColumns > MAX_DECODED_CELLS) throw preflightFailure()
  if (sheet.rowCount > PROGRESSIVE_LIMITS.maxStatusRowsV2) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: jumlah baris Status Artikel melebihi batas.' })
    return 0
  }
  let dataRows = 0
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.findRow(rowNumber)
    if (row?.hasValues) dataRows += 1
  }
  return dataRows
}

/**
 * Decode a preflighted XLSX buffer into trusted shape data. Malformed structure is
 * returned as issues; an unsafe or unreadable ZIP throws INVALID_WORKBOOK.
 */
export async function decodeFeedbackWorkbook(buffer) {
  await preflightZip(buffer)

  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(buffer)
  } catch {
    throw preflightFailure()
  }

  const issues = []
  const metadata = decodeMetadata(workbook.getWorksheet(SHEET_NAMES.metadata), issues)
  const allowedSheets = metadata.templateVersion === TEMPLATE_VERSION_V2
    ? ALLOWED_SHEETS_V2
    : ALLOWED_SHEETS_V1

  for (const sheet of workbook.worksheets) {
    if (!allowedSheets.has(sheet.name)) {
      issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: sheet tidak dikenal.' })
      return { metadata: { templateVersion: '', exportId: '' }, headers: [], rows: [], issues }
    }
  }

  const statusSheet = workbook.getWorksheet(SHEET_NAMES.status)
  const feedbackSheet = workbook.getWorksheet(SHEET_NAMES.feedback)
  const statusDataRows = metadata.templateVersion === TEMPLATE_VERSION_V2
    ? verifyStatusSheet(statusSheet, issues)
    : 0

  if (metadata.templateVersion === TEMPLATE_VERSION_V2 && metadata.exportId === '') {
    if (!feedbackSheet) {
      throw fault('READ_ONLY_WORKBOOK')
    }
    issues.push({ row: 0, column: 'File', code: 'INVALID_METADATA', message: 'File: metadata template tidak sesuai.' })
  }

  const maxFeedbackRows = metadata.templateVersion === TEMPLATE_VERSION_V2
    ? PROGRESSIVE_LIMITS.maxFeedbackRowsV2
    : MAX_FEEDBACK_ROWS
  const decoded = decodeFeedbackSheet(feedbackSheet, issues, maxFeedbackRows)

  if (
    metadata.templateVersion === TEMPLATE_VERSION_V2
    && decoded.rows.length + statusDataRows > PROGRESSIVE_LIMITS.articlesPerPart
  ) {
    issues.push({ row: 0, column: 'File', code: 'INVALID_STRUCTURE', message: 'File: jumlah artikel dalam workbook melebihi batas.' })
  }

  return {
    metadata,
    headers: [...SOURCE_HEADERS, ...INPUT_HEADERS],
    rows: decoded.rows,
    issues,
  }
}

let activeParse = false

/**
 * Parse an uploaded workbook in a bounded worker thread. One active parse per process.
 */
export function parseFeedbackWorkbook(buffer) {
  if (!Buffer.isBuffer(buffer)) return Promise.reject(preflightFailure())
  if (activeParse) return Promise.reject(fault('FILE_PROCESSING_BUSY'))
  activeParse = true

  return new Promise((resolve, reject) => {
    let settled = false
    let worker
    try {
      worker = new Worker(new URL('./feedback-workbook-worker.js', import.meta.url), {
        workerData: { buffer },
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
      })
    } catch {
      activeParse = false
      reject(preflightFailure())
      return
    }

    const release = () => {
      activeParse = false
    }

    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.terminate().catch(() => {})
      release()
      if (error) reject(error)
      else resolve(result)
    }

    const timer = setTimeout(() => finish(preflightFailure()), IMPORT_LIMITS.parseTimeoutMs)

    worker.on('message', (message) => {
      if (message?.ok) finish(null, message.result)
      else finish(message?.code ? fault(message.code) : preflightFailure())
    })
    worker.on('error', () => finish(preflightFailure()))
    worker.on('exit', () => finish(preflightFailure()))
  })
}