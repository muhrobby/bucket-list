import { randomUUID } from 'node:crypto'
import { fault } from './errors.js'
import { parseBucketSource, sourceVersion } from './bucket-source.js'

export const AUDIT_HEADERS = [
  'operationId',
  'groupId',
  'actorId',
  'pic',
  'createdAt',
  'sourceVersion',
  'sourceIdsJson',
  'payloadHash',
  'inputCellsJson',
  'state',
]

const HEX64_PATTERN = /^[a-f0-9]{64}$/
const INPUT_CELL_COUNT = 20
const DATA_STATUS_COLUMN_INDEX = 13
const DATA_DOWNLOAD_STATUS_COLUMN_INDEX = 19
const AUDIT_STATE_COLUMN_INDEX = 9

function unavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function rangeForSheet(sheetName, columns) {
  return `'${sheetName.replaceAll("'", "''")}'!${columns}`
}

function isNonBlankString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function statusRequest(sheetId, rowIndex0, columnIndex, text) {
  return {
    updateCells: {
      range: {
        sheetId,
        startRowIndex: rowIndex0,
        endRowIndex: rowIndex0 + 1,
        startColumnIndex: columnIndex,
        endColumnIndex: columnIndex + 1,
      },
      rows: [{ values: [{ userEnteredValue: { stringValue: text } }] }],
      fields: 'userEnteredValue',
    },
  }
}

function appendRowRequest(sheetId, cells) {
  return {
    appendCells: {
      sheetId,
      rows: [{
        values: cells.map(text => ({
          userEnteredValue: { stringValue: text },
        })),
      }],
      fields: 'userEnteredValue',
    },
  }
}

function validateAuditHeaders(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
    throw unavailable()
  }

  const headerRow = rows[0]
  if (headerRow.length < AUDIT_HEADERS.length) {
    throw unavailable()
  }

  for (let index = 0; index < AUDIT_HEADERS.length; index += 1) {
    if (headerRow[index] !== AUDIT_HEADERS[index]) {
      throw unavailable()
    }
  }

  for (let index = AUDIT_HEADERS.length; index < headerRow.length; index += 1) {
    const extra = headerRow[index]
    if (extra !== undefined && extra !== null && extra !== '') {
      throw unavailable()
    }
  }
}

function normalizeFixedRow(row, expectedLength) {
  if (!Array.isArray(row)) {
    throw unavailable()
  }
  if (row.every(cell => cell === undefined || cell === null || cell === '')) {
    return null
  }

  for (let index = expectedLength; index < row.length; index += 1) {
    const extra = row[index]
    if (extra !== undefined && extra !== null && extra !== '') {
      throw unavailable()
    }
  }

  const cells = new Array(expectedLength)
  for (let index = 0; index < expectedLength; index += 1) {
    const rawCell = row[index]
    const value = rawCell === undefined || rawCell === null ? '' : rawCell
    if (typeof value !== 'string') {
      throw unavailable()
    }
    cells[index] = value
  }
  return cells
}

function parseSourceIdsJson(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw unavailable()
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw unavailable()
  }
  const seen = new Set()
  for (const id of parsed) {
    if (!isNonBlankString(id) || seen.has(id)) {
      throw unavailable()
    }
    seen.add(id)
  }
  return parsed
}

function parseInputCellsJson(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw unavailable()
  }
  if (!Array.isArray(parsed) || parsed.length !== INPUT_CELL_COUNT) {
    throw unavailable()
  }
  for (const cell of parsed) {
    if (typeof cell !== 'string') {
      throw unavailable()
    }
  }
  return parsed
}

export function parseAuditJournal(rows) {
  validateAuditHeaders(rows)

  const entries = []
  for (let i = 1; i < rows.length; i += 1) {
    const cells = normalizeFixedRow(rows[i], AUDIT_HEADERS.length)
    if (cells === null) continue

    for (const cell of cells) {
      if (!isNonBlankString(cell)) {
        throw unavailable()
      }
    }

    const [
      operationId,
      groupId,
      actorId,
      pic,
      createdAt,
      sourceVersionValue,
      sourceIdsJson,
      payloadHash,
      inputCellsJson,
      state,
    ] = cells

    if (!HEX64_PATTERN.test(sourceVersionValue) || !HEX64_PATTERN.test(payloadHash)) {
      throw unavailable()
    }

    const sourceIds = parseSourceIdsJson(sourceIdsJson)
    const inputCells = parseInputCellsJson(inputCellsJson)

    entries.push({
      rowIndex0: i,
      operationId,
      groupId,
      actorId,
      pic,
      createdAt,
      sourceVersion: sourceVersionValue,
      sourceIds,
      sourceIdsJson,
      payloadHash,
      inputCells,
      inputCellsJson,
      state,
      cells,
    })
  }

  return entries
}

function resolveSheetIds(metadata, bucketSheetNames) {
  const sheetList = metadata?.data?.sheets
  if (!Array.isArray(sheetList)) {
    throw unavailable()
  }

  const byTitle = new Map()
  for (const sheet of sheetList) {
    const title = sheet?.properties?.title
    const sheetId = sheet?.properties?.sheetId
    if (typeof title !== 'string' || !Number.isSafeInteger(sheetId) || sheetId < 0) {
      continue
    }
    if (byTitle.has(title)) {
      throw unavailable()
    }
    byTitle.set(title, sheetId)
  }

  const data = byTitle.get(bucketSheetNames.data)
  const input = byTitle.get(bucketSheetNames.input)
  const audit = byTitle.get(bucketSheetNames.audit)

  if (data === undefined || input === undefined || audit === undefined) {
    throw unavailable()
  }

  return { data, input, audit }
}

function validatePlan(plan, expectedOperationId) {
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
    throw unavailable()
  }
  if (plan.operationId !== expectedOperationId) {
    throw unavailable()
  }
  if (
    !isNonBlankString(plan.groupId)
    || !isNonBlankString(plan.actorId)
    || !isNonBlankString(plan.pic)
    || !isNonBlankString(plan.createdAt)
  ) {
    throw unavailable()
  }
  if (
    typeof plan.sourceVersion !== 'string' || !HEX64_PATTERN.test(plan.sourceVersion)
    || typeof plan.committedSourceVersion !== 'string' || !HEX64_PATTERN.test(plan.committedSourceVersion)
    || typeof plan.payloadHash !== 'string' || !HEX64_PATTERN.test(plan.payloadHash)
  ) {
    throw unavailable()
  }
  if (!Array.isArray(plan.sourceIds) || plan.sourceIds.length === 0) {
    throw unavailable()
  }
  const seenSourceIds = new Set()
  for (const sourceId of plan.sourceIds) {
    if (!isNonBlankString(sourceId) || seenSourceIds.has(sourceId)) {
      throw unavailable()
    }
    seenSourceIds.add(sourceId)
  }

  if (!Array.isArray(plan.inputCells) || plan.inputCells.length !== INPUT_CELL_COUNT) {
    throw unavailable()
  }
  for (const cell of plan.inputCells) {
    if (typeof cell !== 'string') {
      throw unavailable()
    }
  }
  if (
    plan.inputCells[0] !== plan.groupId
    || plan.inputCells[18] !== plan.pic
    || plan.inputCells[19] !== plan.createdAt
  ) {
    throw unavailable()
  }

  if (
    !Array.isArray(plan.dataRowIndexes)
    || plan.dataRowIndexes.length !== plan.sourceIds.length
  ) {
    throw unavailable()
  }
  const seenRows = new Set()
  for (const rowIndex0 of plan.dataRowIndexes) {
    if (!Number.isSafeInteger(rowIndex0) || rowIndex0 < 1 || seenRows.has(rowIndex0)) {
      throw unavailable()
    }
    seenRows.add(rowIndex0)
  }

  return {
    operationId: expectedOperationId,
    groupId: plan.groupId,
    actorId: plan.actorId,
    pic: plan.pic,
    createdAt: plan.createdAt,
    sourceVersion: plan.sourceVersion,
    committedSourceVersion: plan.committedSourceVersion,
    sourceIds: [...plan.sourceIds],
    payloadHash: plan.payloadHash,
    inputCells: [...plan.inputCells],
    dataRowIndexes: [...plan.dataRowIndexes],
  }
}

function assertJournalClean(entries) {
  const seenOperationIds = new Set()
  for (const entry of entries) {
    if (seenOperationIds.has(entry.operationId)) {
      throw fault('WRITE_BUSY')
    }
    seenOperationIds.add(entry.operationId)
    if (entry.state !== 'COMMITTED') {
      throw fault('WRITE_BUSY')
    }
  }
}

function verifyAuditEntryReadBack(entries, operationId, expectedState, expectedCells) {
  const seenOperationIds = new Set()
  let match = null

  for (const entry of entries) {
    if (seenOperationIds.has(entry.operationId)) {
      throw fault('WRITE_UNCONFIRMED')
    }
    seenOperationIds.add(entry.operationId)

    if (entry.operationId === operationId) {
      if (entry.state !== expectedState) {
        throw fault('WRITE_UNCONFIRMED')
      }
      if (entry.cells.length !== expectedCells.length) {
        throw fault('WRITE_UNCONFIRMED')
      }
      for (let i = 0; i < expectedCells.length; i += 1) {
        if (entry.cells[i] !== expectedCells[i]) {
          throw fault('WRITE_UNCONFIRMED')
        }
      }
      match = entry
    } else if (entry.state !== 'COMMITTED') {
      throw fault('WRITE_UNCONFIRMED')
    }
  }

  if (!match) {
    throw fault('WRITE_UNCONFIRMED')
  }
  return match
}

function toFeedbackView(feedback) {
  return {
    id: feedback.id,
    tpSloc: feedback.tpSloc,
    qtyTp: feedback.qtyTp,
    articleDocument: feedback.articleDocument,
    reasonNotTp: feedback.reasonNotTp,
    receipt: feedback.receipt,
    previousDestination: feedback.previousDestination,
    previousDocument: feedback.previousDocument,
    detailReason: feedback.detailReason,
    pic: feedback.pic,
    createdAt: feedback.createdAt,
    workStatus: feedback.workStatus,
  }
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function verifyCommittedReadBack({ dataRows, inputRows, auditRows, operationId, plan, expectedAuditCells }) {
  const parsed = parseBucketSource({ dataRows, inputRows })

  // 1) Exact single Input row matching all 20 cells of plan.inputCells
  const matchingRawInputs = []
  for (let i = 1; i < inputRows.length; i += 1) {
    const cells = normalizeFixedRow(inputRows[i], INPUT_CELL_COUNT)
    if (cells === null) continue
    if (cells[0] === plan.groupId) {
      matchingRawInputs.push(cells)
    }
  }
  if (matchingRawInputs.length !== 1) {
    throw fault('WRITE_UNCONFIRMED')
  }
  const actualInputCells = matchingRawInputs[0]
  for (let i = 0; i < INPUT_CELL_COUNT; i += 1) {
    if (actualInputCells[i] !== plan.inputCells[i]) {
      throw fault('WRITE_UNCONFIRMED')
    }
  }

  const parsedFeedback = parsed.feedbacks.find(f => f.id === plan.groupId)
  if (
    !parsedFeedback
    || parsedFeedback.pic !== plan.pic
    || parsedFeedback.createdAt !== plan.createdAt
  ) {
    throw fault('WRITE_UNCONFIRMED')
  }

  // 2) Exact Data group scope, IDs, Done/NO statuses, and unchanged non-status content
  const groupRows = parsed.rows.filter(row => row.groupId === plan.groupId)
  if (groupRows.length !== plan.sourceIds.length) {
    throw fault('WRITE_UNCONFIRMED')
  }
  const actualIds = groupRows.map(row => row.id).sort(compareText)
  const expectedIds = [...plan.sourceIds].sort(compareText)
  for (let i = 0; i < expectedIds.length; i += 1) {
    if (actualIds[i] !== expectedIds[i]) {
      throw fault('WRITE_UNCONFIRMED')
    }
  }
  for (const row of groupRows) {
    if (row.sourceStatus !== 'Done' || row.downloadStatus !== 'NO') {
      throw fault('WRITE_UNCONFIRMED')
    }
  }
  if (sourceVersion(groupRows) !== plan.committedSourceVersion) {
    throw fault('WRITE_UNCONFIRMED')
  }

  // 3) Exact Audit COMMITTED entry matching operationId, hash, scope, and cells
  const auditEntries = parseAuditJournal(auditRows)
  const committedAudit = verifyAuditEntryReadBack(
    auditEntries,
    operationId,
    'COMMITTED',
    expectedAuditCells,
  )

  return {
    auditRowIndex0: committedAudit.rowIndex0,
    feedback: toFeedbackView(parsedFeedback),
  }
}

async function safeRelease(writers, operationId) {
  try {
    await writers.release(operationId)
  } catch {
    // Fail-closed: keep gate frozen if release fails.
  }
}

export function createFeedbackWriter({
  sheets,
  writers,
  config,
  now = Date.now,
  randomId = randomUUID,
}) {
  const spreadsheets = sheets?.spreadsheets
  if (
    typeof spreadsheets?.get !== 'function'
    || typeof spreadsheets?.values?.get !== 'function'
    || typeof spreadsheets?.values?.batchGet !== 'function'
    || typeof spreadsheets?.batchUpdate !== 'function'
    || typeof writers?.acquire !== 'function'
    || typeof writers?.release !== 'function'
    || !isNonBlankString(config?.bucketSpreadsheetId)
    || !isNonBlankString(config?.bucketSheetNames?.data)
    || !isNonBlankString(config?.bucketSheetNames?.input)
    || !isNonBlankString(config?.bucketSheetNames?.audit)
    || !isNonBlankString(config?.businessTimezone)
    || !Number.isSafeInteger(config?.upstreamTimeoutMs)
    || config.upstreamTimeoutMs <= 0
  ) {
    throw unavailable()
  }

  const dataRange = rangeForSheet(config.bucketSheetNames.data, 'A:T')
  const inputRange = rangeForSheet(config.bucketSheetNames.input, 'A:T')
  const auditRange = rangeForSheet(config.bucketSheetNames.audit, 'A:J')

  async function loadSheetIds() {
    let response
    try {
      response = await spreadsheets.get({
        spreadsheetId: config.bucketSpreadsheetId,
        fields: 'sheets.properties(sheetId,title)',
      }, { timeout: config.upstreamTimeoutMs })
    } catch {
      throw unavailable()
    }
    return resolveSheetIds(response, config.bucketSheetNames)
  }

  async function readAuditJournal() {
    let response
    try {
      response = await spreadsheets.values.get({
        spreadsheetId: config.bucketSpreadsheetId,
        range: auditRange,
        valueRenderOption: 'FORMATTED_VALUE',
        majorDimension: 'ROWS',
      }, { timeout: config.upstreamTimeoutMs })
    } catch {
      throw unavailable()
    }
    return parseAuditJournal(response?.data?.values)
  }

  async function readBackAllTables() {
    const response = await spreadsheets.values.batchGet({
      spreadsheetId: config.bucketSpreadsheetId,
      ranges: [dataRange, inputRange, auditRange],
      valueRenderOption: 'FORMATTED_VALUE',
      majorDimension: 'ROWS',
    }, { timeout: config.upstreamTimeoutMs })

    const valueRanges = response?.data?.valueRanges
    if (!Array.isArray(valueRanges) || valueRanges.length !== 3) {
      throw fault('WRITE_UNCONFIRMED')
    }
    return {
      dataRows: valueRanges[0]?.values,
      inputRows: valueRanges[1]?.values,
      auditRows: valueRanges[2]?.values,
    }
  }

  return {
    async commit(preparePlan) {
      if (typeof preparePlan !== 'function') {
        throw unavailable()
      }

      const operationId = randomId()
      if (!isNonBlankString(operationId)) {
        throw unavailable()
      }

      const acquired = await writers.acquire(operationId)
      if (!acquired) {
        throw fault('WRITE_BUSY')
      }

      let sheetIds
      let entries
      try {
        sheetIds = await loadSheetIds()
        entries = await readAuditJournal()
      } catch (error) {
        await safeRelease(writers, operationId)
        throw error
      }

      // Journal with PREPARED, unrecognized state, or duplicate operationId freezes the gate.
      assertJournalClean(entries)

      let plan
      try {
        const rawPlan = await preparePlan({ operationId })
        plan = validatePlan(rawPlan, operationId)
      } catch (error) {
        await safeRelease(writers, operationId)
        throw error
      }

      const baseAuditCells = [
        operationId,
        plan.groupId,
        plan.actorId,
        plan.pic,
        plan.createdAt,
        plan.sourceVersion,
        JSON.stringify(plan.sourceIds),
        plan.payloadHash,
        JSON.stringify(plan.inputCells),
      ]
      const preparedCells = [...baseAuditCells, 'PREPARED']
      const committedAuditCells = [...baseAuditCells, 'COMMITTED']

      try {
        await spreadsheets.batchUpdate({
          spreadsheetId: config.bucketSpreadsheetId,
          requestBody: {
            requests: [appendRowRequest(sheetIds.audit, preparedCells)],
          },
        }, { timeout: config.upstreamTimeoutMs, retry: false })
      } catch {
        throw fault('WRITE_UNCONFIRMED')
      }

      let readBackEntries
      try {
        readBackEntries = await readAuditJournal()
      } catch {
        throw fault('WRITE_UNCONFIRMED')
      }

      const preparedEntry = verifyAuditEntryReadBack(
        readBackEntries,
        operationId,
        'PREPARED',
        preparedCells,
      )

      const businessRequests = [
        appendRowRequest(sheetIds.input, plan.inputCells),
        ...plan.dataRowIndexes.flatMap(rowIndex0 => [
          statusRequest(sheetIds.data, rowIndex0, DATA_STATUS_COLUMN_INDEX, 'Done'),
          statusRequest(sheetIds.data, rowIndex0, DATA_DOWNLOAD_STATUS_COLUMN_INDEX, 'NO'),
        ]),
        statusRequest(sheetIds.audit, preparedEntry.rowIndex0, AUDIT_STATE_COLUMN_INDEX, 'COMMITTED'),
      ]

      // Single atomic business batchUpdate; never retry non-idempotent append.
      // If the transport throws/times out, proceed to uncached read-back to determine outcome (R35).
      try {
        await spreadsheets.batchUpdate({
          spreadsheetId: config.bucketSpreadsheetId,
          requestBody: { requests: businessRequests },
        }, { timeout: config.upstreamTimeoutMs, retry: false })
      } catch {
        // Outcome ambiguous until exact read-back confirms or fails below.
      }

      let confirmed
      try {
        const tables = await readBackAllTables()
        confirmed = verifyCommittedReadBack({
          dataRows: tables.dataRows,
          inputRows: tables.inputRows,
          auditRows: tables.auditRows,
          operationId,
          plan,
          expectedAuditCells: committedAuditCells,
        })
      } catch {
        // Ambiguous/partial/pending/unreadable: keep gate frozen, never auto-retry or compensate.
        throw fault('WRITE_UNCONFIRMED')
      }

      await safeRelease(writers, operationId)

      return {
        operationId,
        state: 'COMMITTED',
        auditRowIndex0: confirmed.auditRowIndex0,
        feedback: confirmed.feedback,
        fetchedAt: new Date(now()).toISOString(),
        businessTimezone: config.businessTimezone,
      }
    },
  }
}
