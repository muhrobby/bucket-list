import ExcelJS from 'exceljs'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { Readable } from 'node:stream'
import { preflightZip } from './feedback-workbook.js'
import { IMPORT_LIMITS } from './feedback-import-contract.js'
import { fault } from './errors.js'

export const SOURCE_HEADERS = Object.freeze([
  'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code', 'Store Name',
  'Invoice No', 'SKU', 'SKU Name', 'Reason', 'Total Unrealized Sales', 'QTY Incomplete',
])

const OPTIONAL = new Set([2, 3, 5, 8, 9])
const DECIMAL = /^\d+(?:\.\d+)?$/
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/
const empty = value => value === null || value === undefined || value === ''
const pad = value => String(value).padStart(2, '0')

function timestamp(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null
    // ExcelJS decodes calendar serials into UTC fields, independent of host TZ.
    value = `${pad(value.getUTCMonth() + 1)}/${pad(value.getUTCDate())}/${value.getUTCFullYear()} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
  }
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value)
  if (!match) return null
  const [month, day, year, hour, minute, second] = match.slice(1).map(part => Number(part ?? 0))
  if (year < 1000 || hour > 23 || minute > 59 || second > 59) return null
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return `${pad(month)}/${pad(day)}/${year} ${pad(hour)}:${pad(minute)}:${pad(second)}`
}

function normalize(value, index) {
  if (index < 2) return timestamp(value)
  if (empty(value)) return OPTIONAL.has(index) ? '' : null
  // Store Code (4) and SKU (7) form Key D / Key Unique: numbers lose leading zeros,
  // so a numeric cell is rejected instead of silently stringified.
  if (index === 4 || index === 7) {
    if (typeof value !== 'string') return null
  } else if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value)
  if (CONTROLS.test(text) || text.length > 2000) return null
  if (index >= 10) {
    if (!DECIMAL.test(text) || !Number.isFinite(Number(text))) return null
    if (index === 11 && !/[1-9]/.test(text)) return null
  } else if (!OPTIONAL.has(index) && text.trim() === '') return null
  return text
}

async function decode(bytes) {
  const workbook = new ExcelJS.Workbook()
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    await preflightZip(bytes)
    await workbook.xlsx.load(bytes)
  } else {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    await workbook.csv.read(Readable.from([text]), { map: value => value })
  }
  // No feedback metadata, sheet names, row limits, or protection required.
  if (workbook.worksheets.length !== 1) throw fault('INVALID_WORKBOOK')
  const sheet = workbook.worksheets[0]
  if (sheet.rowCount * sheet.columnCount > 50000 || sheet.columnCount !== SOURCE_HEADERS.length
    || Object.keys(sheet.model.merges ?? []).length) throw fault('INVALID_WORKBOOK')
  const headers = sheet.getRow(1).values.slice(1)
  if (headers.length !== SOURCE_HEADERS.length || new Set(headers).size !== SOURCE_HEADERS.length
    || headers.some(header => !SOURCE_HEADERS.includes(header))) throw fault('INVALID_WORKBOOK')
  const columns = SOURCE_HEADERS.map(header => headers.indexOf(header) + 1)
  const rows = []
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const raw = columns.map(column => row.getCell(column).value)
    if (raw.every(empty)) continue
    const issues = []
    const values = raw.map((value, index) => {
      const normalized = normalize(value, index)
      if (normalized === null) issues.push({ rowNumber, column: SOURCE_HEADERS[index], code: 'INVALID_CELL', reason: 'Nilai tidak valid' })
      return normalized ?? ''
    })
    rows.push({ rowNumber, values, issues })
  }
  return rows
}

let activeParse = false

/** One bounded source parse per process; ZIP limits shared with existing workbook flow. */
export function readSourceWorkbook(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return Promise.reject(fault('INVALID_WORKBOOK'))
  if (bytes.length > IMPORT_LIMITS.uploadBytes) return Promise.reject(fault('PAYLOAD_TOO_LARGE'))
  if (activeParse) return Promise.reject(fault('FILE_PROCESSING_BUSY'))
  activeParse = true
  return new Promise((resolve, reject) => {
    let worker
    try {
      worker = new Worker(new URL(import.meta.url), {
        workerData: { sourceWorkbook: bytes },
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
      })
    } catch {
      activeParse = false
      reject(fault('INVALID_WORKBOOK'))
      return
    }
    let settled = false
    const finish = (error, rows) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.terminate().catch(() => {})
      activeParse = false
      if (error) reject(error)
      else resolve(rows)
    }
    const timer = setTimeout(() => finish(fault('INVALID_WORKBOOK')), IMPORT_LIMITS.parseTimeoutMs)
    worker.on('message', message => message?.ok ? finish(null, message.rows) : finish(fault('INVALID_WORKBOOK')))
    worker.on('error', () => finish(fault('INVALID_WORKBOOK')))
    worker.on('exit', () => finish(fault('INVALID_WORKBOOK')))
  })
}

if (!isMainThread && workerData?.sourceWorkbook) {
  try {
    parentPort.postMessage({ ok: true, rows: await decode(Buffer.from(workerData.sourceWorkbook)) })
  } catch {
    parentPort.postMessage({ ok: false })
  }
}

function validHistoricalKey(key, row) {
  if (typeof key !== 'string') return false
  const match = /^(.+)(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:00)$/.exec(key)
  if (!match || timestamp(match[2]) !== match[2]) return false
  if (row?.storeCode !== undefined && row?.sku !== undefined
    && match[1] !== `${row.storeCode}${row.sku}`) return false
  if (row?.values !== undefined) {
    const incompleteDate = timestamp(row.values?.[0])
    const storeCode = normalize(row.values?.[4], 4)
    const sku = normalize(row.values?.[7], 7)
    if (!incompleteDate || storeCode === null || sku === null
      || match[1] !== `${storeCode}${sku}` || match[2] !== `${incompleteDate.slice(0, -2)}00`) return false
  }
  return true
}

/** existingByKey: Map<Key D, { batch, values?: twelve source cells, rowNumber? }>.
 * Caller must include every historical row, including blank/malformed keys.
 * historyIssues always blocks confirmation; never repair historical keys here.
 */
export function classify(rows, existingByKey) {
  if (!Array.isArray(rows) || !(existingByKey instanceof Map)) throw fault('INVALID_REQUEST')
  const historyIssues = []
  for (const [key, historical] of existingByKey) {
    if (!validHistoricalKey(key, historical)) historyIssues.push({
      rowNumber: historical?.rowNumber ?? (Number.isInteger(historical?.rowIndex0) ? historical.rowIndex0 + 1 : null),
      code: 'INVALID_HISTORICAL_KEY', reason: 'Key D riwayat kosong/rusak; periksa baris sumber',
    })
  }
  const seen = new Map()
  const result = { total: rows.length, fresh: 0, duplicate: 0, invalid: 0, rows: [], historyIssues, canConfirm: false }
  for (const row of rows) {
    const issues = [...(row.issues ?? [])]
    const values = SOURCE_HEADERS.map((column, index) => {
      const value = normalize(row.values?.[index], index)
      if (value === null && !issues.some(issue => issue.column === column)) {
        issues.push({ rowNumber: row.rowNumber, column, code: 'INVALID_CELL', reason: 'Nilai tidak valid' })
      }
      return value ?? ''
    })
    const item = { rowNumber: row.rowNumber, values, issues, classification: 'invalid', reason: 'Nilai tidak valid' }
    if (issues.length === 0) {
      item.keyD = `${values[4]}${values[7]}${values[0].slice(0, -2)}00`
      const historical = existingByKey.has(item.keyD)
      const previous = historical ? existingByKey.get(item.keyD) : seen.get(item.keyD)
      item.classification = historical || previous ? 'duplicate' : 'fresh'
      item.reason = item.classification === 'fresh' ? 'Kejadian baru' : 'Key D sudah ada'
      if (historical) item.batch = previous?.batch ?? null
      else if (previous) item.firstRowNumber = previous.rowNumber
      if (previous?.values && SOURCE_HEADERS.some((_, index) => normalize(previous.values[index], index) !== values[index])) {
        item.reason = 'Key D sama, isi berbeda'
      }
      if (!historical && !previous) seen.set(item.keyD, item)
    }
    result[item.classification] += 1
    result.rows.push(item)
  }
  result.canConfirm = result.fresh > 0 && result.invalid === 0 && historyIssues.length === 0
  return result
}
