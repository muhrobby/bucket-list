import { fault } from './errors.js'

const TP_HEADERS = ['id', 'TP Sloc']
const REASON_HEADERS = ['id', 'Tidak di TP List']

const TP_KINDS = new Map([
  ['Tidak di TP', 'NOT_TP'],
  ['1001 (Barang Rusak/ADF)', 'TP'],
  ['1009 (Barang Cycle count)', 'TP'],
  ['1018 (Pesanan Customer)', 'TP'],
])

const REASON_SPECIAL_KINDS = new Map([
  ['Sudah terjual', 'SOLD'],
  ['Sudah di TP sebelumnya', 'PREVIOUS_TP'],
  ['Lainnya', 'OTHER'],
])

const REQUIRED_TP_KINDS = ['NOT_TP', 'TP']
const REQUIRED_REASON_KINDS = ['SOLD', 'PREVIOUS_TP', 'OTHER']

function unavailable(reason) {
  if (reason && process.env.NODE_ENV !== 'test') {
    console.error(`[feedback-options] ${reason}`)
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

function parseMasterRows(rows, { headers, sheetLabel, classify, requiredKinds }) {
  validateHeaders(rows, headers, sheetLabel)

  const items = []
  const seenIds = new Set()
  const seenLabels = new Set()
  const seenKinds = new Set()

  for (let i = 1; i < rows.length; i += 1) {
    const rowNumber = i + 1
    const cells = normalizeRow(rows[i], headers.length, sheetLabel, rowNumber)
    if (cells === null) continue

    const id = requireNonBlank(cells[0], sheetLabel, headers[0], rowNumber)
    const label = requireNonBlank(cells[1], sheetLabel, headers[1], rowNumber)

    if (seenIds.has(id)) {
      throw unavailable(`duplicate id on ${sheetLabel} row ${rowNumber}`)
    }
    if (seenLabels.has(label)) {
      throw unavailable(`duplicate label on ${sheetLabel} row ${rowNumber}`)
    }

    const kind = classify(label, rowNumber)
    seenIds.add(id)
    seenLabels.add(label)
    seenKinds.add(kind)
    items.push({ id, label, kind })
  }

  if (items.length === 0) {
    throw unavailable(`empty master table on ${sheetLabel}`)
  }

  for (const requiredKind of requiredKinds) {
    if (!seenKinds.has(requiredKind)) {
      throw unavailable(`missing required kind "${requiredKind}" on ${sheetLabel}`)
    }
  }

  return items
}

export function parseFeedbackOptions(raw) {
  if (raw === null || typeof raw !== 'object') {
    throw unavailable('invalid raw feedback options payload')
  }

  const { tpRows, reasonRows } = raw

  const tpSlocs = parseMasterRows(tpRows, {
    headers: TP_HEADERS,
    sheetLabel: 'tp',
    requiredKinds: REQUIRED_TP_KINDS,
    classify(label, rowNumber) {
      const kind = TP_KINDS.get(label)
      if (!kind) {
        throw unavailable(`unknown TP Sloc label on tp row ${rowNumber}`)
      }
      return kind
    },
  })

  const reasons = parseMasterRows(reasonRows, {
    headers: REASON_HEADERS,
    sheetLabel: 'reason',
    requiredKinds: REQUIRED_REASON_KINDS,
    classify(label) {
      return REASON_SPECIAL_KINDS.get(label) ?? 'GENERAL'
    },
  })

  return { tpSlocs, reasons }
}

function rangeFor(sheetName) {
  return `'${sheetName.replaceAll("'", "''")}'!A:B`
}

function valueRows(valueRange, sheetLabel) {
  if (!valueRange || !Array.isArray(valueRange.values) || valueRange.values.length === 0) {
    throw unavailable(`missing values for ${sheetLabel}`)
  }
  return valueRange.values
}

export function createFeedbackOptionsLoader({ sheets, config, now = Date.now }) {
  const values = sheets?.spreadsheets?.values
  if (typeof values?.batchGet !== 'function') {
    throw unavailable('invalid sheets client')
  }

  const ranges = [
    rangeFor(config.bucketSheetNames.tp),
    rangeFor(config.bucketSheetNames.reason),
  ]

  return async function loadFeedbackOptions() {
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

    const parsed = parseFeedbackOptions({
      tpRows: valueRows(valueRanges[0], 'tp'),
      reasonRows: valueRows(valueRanges[1], 'reason'),
    })

    return {
      ...parsed,
      fetchedAt: new Date(now()).toISOString(),
      businessTimezone: config.businessTimezone,
    }
  }
}
