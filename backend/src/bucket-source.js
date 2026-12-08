import { createHash } from 'node:crypto'
import { fault } from './errors.js'

const DATA_HEADERS = [
  'ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code',
  'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason',
  'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at',
  'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download',
]

const INPUT_HEADERS = [
  'id', 'Key', 'Batch', 'Status Pengerjaan', 'Store', 'Invoice', 'SKU',
  'SKU Name', 'Qty Incomplete', 'Reason', 'TP Sloc', 'Qty TP',
  'No. Article Document', 'Reason Tidak di TP',
  'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual',
  'Sudah di TP Sebelumnya kemana?', 'Silahkan input nomor Article Dokumen TP',
  'Detail Reason', 'Pic', 'Created at',
]

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const POSITIVE_DIGIT_PATTERN = /[1-9]/
const TIMESTAMP_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/
const BATCH_PATTERN = /^Batch : (\d{2})-(\d{2})-(\d{4})$/

function unavailable(reason) {
  if (reason && process.env.NODE_ENV !== 'test') {
    console.error(`[bucket-source] ${reason}`)
  }
  return fault('SERVICE_UNAVAILABLE')
}

function validateHeaders(rows, expected, sheetLabel) {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
    throw unavailable(`missing header row on ${sheetLabel}`)
  }

  const headerRow = rows[0]
  if (headerRow.length < expected.length) {
    throw unavailable(`header count mismatch on ${sheetLabel}`)
  }

  for (let index = 0; index < expected.length; index += 1) {
    if (headerRow[index] !== expected[index]) {
      throw unavailable(`header mismatch at column ${index + 1} on ${sheetLabel}`)
    }
  }

  for (let index = expected.length; index < headerRow.length; index += 1) {
    const extra = headerRow[index]
    if (extra !== undefined && extra !== null && extra !== '') {
      throw unavailable(`unexpected extra header at column ${index + 1} on ${sheetLabel}`)
    }
  }
}

function normalizeRow(row, expectedLength, sheetLabel, rowNumber) {
  if (!Array.isArray(row)) {
    throw unavailable(`invalid row structure on ${sheetLabel} row ${rowNumber}`)
  }
  if (row.every(cell => cell === undefined || cell === null || cell === '')) {
    return null
  }

  for (let index = expectedLength; index < row.length; index += 1) {
    const extra = row[index]
    if (extra !== undefined && extra !== null && extra !== '') {
      throw unavailable(`unexpected extra cell at column ${index + 1} on ${sheetLabel} row ${rowNumber}`)
    }
  }

  const cells = new Array(expectedLength)
  for (let index = 0; index < expectedLength; index += 1) {
    const rawCell = row[index]
    const value = rawCell === undefined || rawCell === null ? '' : rawCell
    if (typeof value !== 'string') {
      throw unavailable(`non-string cell at column ${index + 1} on ${sheetLabel} row ${rowNumber}`)
    }
    cells[index] = value
  }
  return cells
}

function requireNonBlank(value, sheetLabel, field, rowNumber) {
  if (value.trim() === '') {
    throw unavailable(`empty required field "${field}" on ${sheetLabel} row ${rowNumber}`)
  }
  return value
}

function validPositiveDecimal(value) {
  return DECIMAL_PATTERN.test(value) && POSITIVE_DIGIT_PATTERN.test(value)
}

function validTimestamp(value) {
  const match = TIMESTAMP_PATTERN.exec(value)
  if (!match) return false
  const [month, day, year, hour, minute, second] = match.slice(1).map(Number)
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false
  if (hour > 23 || minute > 59 || second > 59) return false
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  return (
    date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
  )
}

export function validBatch(value) {
  if (typeof value !== 'string') return false
  const match = BATCH_PATTERN.exec(value)
  if (!match) return false
  const [day, month, year] = match.slice(1).map(Number)
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
  )
}

export function parseBucketSource(raw) {
  if (raw === null || typeof raw !== 'object') {
    throw unavailable('invalid raw bucket payload')
  }

  const { dataRows, inputRows } = raw
  validateHeaders(dataRows, DATA_HEADERS, 'data')
  validateHeaders(inputRows, INPUT_HEADERS, 'input')

  const rows = []
  const dataIds = new Set()
  const sourceKeys = new Set()

  for (let i = 1; i < dataRows.length; i += 1) {
    const rowNumber = i + 1
    const cells = normalizeRow(dataRows[i], DATA_HEADERS.length, 'data', rowNumber)
    if (cells === null) continue

    const row = {
      rowIndex0: i,
      id: requireNonBlank(cells[0], 'data', 'ID', rowNumber),
      incompleteDate: requireNonBlank(cells[1], 'data', 'Incomplete Date', rowNumber),
      invoiceDate: requireNonBlank(cells[2], 'data', 'Invoice Date', rowNumber),
      channel: cells[4],
      storeCode: requireNonBlank(cells[5], 'data', 'Store Code', rowNumber),
      storeName: cells[6],
      invoiceNo: requireNonBlank(cells[7], 'data', 'Invoice No', rowNumber),
      sku: requireNonBlank(cells[8], 'data', 'SKU', rowNumber),
      skuName: cells[9],
      reason: cells[10],
      qtyIncomplete: requireNonBlank(cells[12], 'data', 'QTY Incomplete', rowNumber),
      sourceStatus: cells[13],
      groupId: requireNonBlank(cells[16], 'data', 'Key Unique', rowNumber),
      batch: requireNonBlank(cells[17], 'data', 'Batch', rowNumber),
      sourceKey: requireNonBlank(cells[18], 'data', 'Key D', rowNumber),
      downloadStatus: cells[19],
    }

    if (!validTimestamp(row.incompleteDate)) {
      throw unavailable(`invalid Incomplete Date on data row ${rowNumber}`)
    }
    if (!validTimestamp(row.invoiceDate)) {
      throw unavailable(`invalid Invoice Date on data row ${rowNumber}`)
    }
    if (!validPositiveDecimal(row.qtyIncomplete)) {
      throw unavailable(`invalid QTY Incomplete on data row ${rowNumber}`)
    }
    if (!validBatch(row.batch)) {
      throw unavailable(`invalid Batch on data row ${rowNumber}`)
    }
    const expectedGroupId = `${row.storeCode}:${row.sku}:${row.batch.slice(8)}`
    if (row.groupId !== expectedGroupId) {
      throw unavailable(`Key Unique mismatch on data row ${rowNumber}`)
    }
    if (dataIds.has(row.id)) {
      throw unavailable(`duplicate ID on data row ${rowNumber}`)
    }
    if (sourceKeys.has(row.sourceKey)) {
      throw unavailable(`duplicate Key D on data row ${rowNumber}`)
    }

    dataIds.add(row.id)
    sourceKeys.add(row.sourceKey)
    rows.push(row)
  }

  const feedbacks = []
  const inputIds = new Set()

  for (let i = 1; i < inputRows.length; i += 1) {
    const rowNumber = i + 1
    const cells = normalizeRow(inputRows[i], INPUT_HEADERS.length, 'input', rowNumber)
    if (cells === null) continue

    const feedback = {
      id: requireNonBlank(cells[0], 'input', 'id', rowNumber),
      batch: requireNonBlank(cells[2], 'input', 'Batch', rowNumber),
      workStatus: cells[3],
      storeCode: requireNonBlank(cells[4], 'input', 'Store', rowNumber),
      sku: requireNonBlank(cells[6], 'input', 'SKU', rowNumber),
      tpSloc: cells[10],
      qtyTp: cells[11],
      articleDocument: cells[12],
      reasonNotTp: cells[13],
      receipt: cells[14],
      previousDestination: cells[15],
      previousDocument: cells[16],
      detailReason: cells[17],
      pic: cells[18],
      createdAt: cells[19],
    }

    if (!validBatch(feedback.batch)) {
      throw unavailable(`invalid Batch on input row ${rowNumber}`)
    }
    const expectedId = `${feedback.storeCode}:${feedback.sku}:${feedback.batch.slice(8)}`
    if (feedback.id !== expectedId) {
      throw unavailable(`id mismatch on input row ${rowNumber}`)
    }
    if (inputIds.has(feedback.id)) {
      throw unavailable(`duplicate id on input row ${rowNumber}`)
    }

    inputIds.add(feedback.id)
    feedbacks.push(feedback)
  }

  return { rows, feedbacks }
}

function compareId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function sourceVersion(rows) {
  const tuples = [...rows]
    .sort(compareId)
    .map(row => [
      row.id,
      row.sourceKey,
      row.groupId,
      row.storeCode,
      row.sku,
      row.skuName,
      row.storeName,
      row.batch,
      row.invoiceNo,
      row.invoiceDate,
      row.incompleteDate,
      row.channel,
      row.reason,
      row.qtyIncomplete,
      row.sourceStatus,
      row.downloadStatus,
    ])
  return createHash('sha256').update(JSON.stringify(tuples), 'utf8').digest('hex')
}

function rangeFor(sheetName) {
  return `'${sheetName.replaceAll("'", "''")}'!A:T`
}

function valueRows(valueRange, sheetLabel) {
  if (!valueRange || !Array.isArray(valueRange.values) || valueRange.values.length === 0) {
    throw unavailable(`missing values for ${sheetLabel}`)
  }
  return valueRange.values
}

export function createBucketLoader({ sheets, config, now = Date.now }) {
  const values = sheets?.spreadsheets?.values
  if (typeof values?.batchGet !== 'function') {
    throw unavailable('invalid sheets client')
  }

  const ranges = [
    rangeFor(config.bucketSheetNames.data),
    rangeFor(config.bucketSheetNames.input),
  ]

  return async function loadBucketSource() {
    let response
    try {
      response = await values.batchGet({
        spreadsheetId: config.bucketSpreadsheetId,
        ranges,
        valueRenderOption: 'FORMATTED_VALUE',
        majorDimension: 'ROWS',
      }, { timeout: config.upstreamTimeoutMs })
    } catch (error) {
      const status = error?.status ?? error?.response?.status ?? error?.code ?? 'UNKNOWN'
      throw unavailable(`sheets batchGet failed (status=${status})`)
    }

    const valueRanges = response?.data?.valueRanges
    if (!Array.isArray(valueRanges) || valueRanges.length !== 2) {
      throw unavailable('invalid valueRanges length')
    }

    const parsed = parseBucketSource({
      dataRows: valueRows(valueRanges[0], 'data'),
      inputRows: valueRows(valueRanges[1], 'input'),
    })

    return {
      ...parsed,
      fetchedAt: new Date(now()).toISOString(),
      businessTimezone: config.businessTimezone,
    }
  }
}
