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
export const MAX_BATCH_GROUPS = 100
export const MAX_BATCH_SOURCE_ROWS = 500
export const MAX_BATCH_REQUEST_BYTES = 1024 * 1024
const CONSERVATIVE_SHEET_ID = 2_147_483_647
const CONSERVATIVE_AUDIT_ROW_INDEX = 1_000_000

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

function validatePlans(rawPlans, expectedOperationIds) {
  if (!Array.isArray(rawPlans) || rawPlans.length !== expectedOperationIds.length) {
    throw unavailable()
  }
  if (rawPlans.length === 0 || rawPlans.length > MAX_BATCH_GROUPS) {
    throw fault('BATCH_LIMIT_EXCEEDED')
  }

  const plans = []
  const groupIds = new Set()
  const sourceIds = new Set()
  const rowIndexes = new Set()
  let totalRows = 0
  let actorId
  let pic
  let createdAt

  for (let index = 0; index < rawPlans.length; index += 1) {
    const plan = validatePlan(rawPlans[index], expectedOperationIds[index])

    if (groupIds.has(plan.groupId)) throw unavailable()
    groupIds.add(plan.groupId)

    for (const sourceId of plan.sourceIds) {
      if (sourceIds.has(sourceId)) throw unavailable()
      sourceIds.add(sourceId)
    }
    for (const rowIndex0 of plan.dataRowIndexes) {
      if (rowIndexes.has(rowIndex0)) throw unavailable()
      rowIndexes.add(rowIndex0)
    }

    if (index === 0) {
      actorId = plan.actorId
      pic = plan.pic
      createdAt = plan.createdAt
    } else if (
      plan.actorId !== actorId || plan.pic !== pic || plan.createdAt !== createdAt
    ) {
      throw unavailable()
    }

    totalRows += plan.dataRowIndexes.length
    plans.push(plan)
  }

  if (totalRows > MAX_BATCH_SOURCE_ROWS) {
    throw fault('BATCH_LIMIT_EXCEEDED')
  }

  return plans
}

function auditCells(plan) {
  return [
    plan.operationId,
    plan.groupId,
    plan.actorId,
    plan.pic,
    plan.createdAt,
    plan.sourceVersion,
    JSON.stringify(plan.sourceIds),
    plan.payloadHash,
    JSON.stringify(plan.inputCells),
  ]
}

export function buildPreparedBatchRequests(plans, { auditSheetId }) {
  return plans.map(plan => appendRowRequest(auditSheetId, [...auditCells(plan), 'PREPARED']))
}

export function buildBusinessBatchRequests(plans, {
  dataSheetId,
  inputSheetId,
  auditSheetId,
  auditRowIndexes,
}) {
  const requests = []
  for (const plan of plans) {
    requests.push(appendRowRequest(inputSheetId, plan.inputCells))
  }
  for (const plan of plans) {
    for (const rowIndex0 of plan.dataRowIndexes) {
      requests.push(statusRequest(dataSheetId, rowIndex0, DATA_STATUS_COLUMN_INDEX, 'Done'))
      requests.push(statusRequest(dataSheetId, rowIndex0, DATA_DOWNLOAD_STATUS_COLUMN_INDEX, 'NO'))
    }
  }
  for (let index = 0; index < plans.length; index += 1) {
    requests.push(statusRequest(
      auditSheetId,
      auditRowIndexes[index],
      AUDIT_STATE_COLUMN_INDEX,
      'COMMITTED',
    ))
  }
  return requests
}

export function estimateBatchRequestBytes(plans, {
  dataSheetId = CONSERVATIVE_SHEET_ID,
  inputSheetId = CONSERVATIVE_SHEET_ID,
  auditSheetId = CONSERVATIVE_SHEET_ID,
  auditRowIndex = CONSERVATIVE_AUDIT_ROW_INDEX,
} = {}) {
  const preparedRequests = buildPreparedBatchRequests(plans, { auditSheetId })
  const businessRequests = buildBusinessBatchRequests(plans, {
    dataSheetId,
    inputSheetId,
    auditSheetId,
    auditRowIndexes: plans.map((_, index) => auditRowIndex + index),
  })
  const preparedBytes = Buffer.byteLength(JSON.stringify({ requests: preparedRequests }), 'utf8')
  const businessBytes = Buffer.byteLength(JSON.stringify({ requests: businessRequests }), 'utf8')
  return {
    preparedBytes,
    businessBytes,
    maxBytes: Math.max(preparedBytes, businessBytes),
    fits: preparedBytes <= MAX_BATCH_REQUEST_BYTES && businessBytes <= MAX_BATCH_REQUEST_BYTES,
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

/**
 * Verify every expected sibling entry has the exact expected state and cells.
 * Duplicate operation IDs, missing expected siblings, or any foreign unresolved
 * entry all mean the outcome cannot be trusted.
 */
function verifyAuditEntriesReadBack(entries, expectedById, expectedState) {
  const seenOperationIds = new Set()
  const found = new Map()

  for (const entry of entries) {
    if (seenOperationIds.has(entry.operationId)) {
      throw fault('WRITE_UNCONFIRMED')
    }
    seenOperationIds.add(entry.operationId)

    const expectedCells = expectedById.get(entry.operationId)
    if (expectedCells !== undefined) {
      if (entry.state !== expectedState || entry.cells.length !== expectedCells.length) {
        throw fault('WRITE_UNCONFIRMED')
      }
      for (let i = 0; i < expectedCells.length; i += 1) {
        if (entry.cells[i] !== expectedCells[i]) {
          throw fault('WRITE_UNCONFIRMED')
        }
      }
      found.set(entry.operationId, entry)
    } else if (entry.state !== 'COMMITTED') {
      throw fault('WRITE_UNCONFIRMED')
    }
  }

  if (found.size !== expectedById.size) {
    throw fault('WRITE_UNCONFIRMED')
  }
  return found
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

function normalizedInputRow(inputRows, groupId) {
  let match = null
  for (let i = 1; i < inputRows.length; i += 1) {
    const cells = normalizeFixedRow(inputRows[i], INPUT_CELL_COUNT)
    if (cells === null) continue
    if (cells[0] !== groupId) continue
    if (match !== null) throw fault('WRITE_UNCONFIRMED')
    match = cells
  }
  return match
}

function verifyCommittedPlan({ parsed, inputRows, operationId, plan, expectedAuditById }) {
  const actualInputCells = normalizedInputRow(inputRows, plan.groupId)
  if (actualInputCells === null) {
    throw fault('WRITE_UNCONFIRMED')
  }
  for (let i = 0; i < INPUT_CELL_COUNT; i += 1) {
    if (actualInputCells[i] !== plan.inputCells[i]) {
      throw fault('WRITE_UNCONFIRMED')
    }
  }

  const parsedFeedback = parsed.feedbacks.find(feedback => feedback.id === plan.groupId)
  if (
    !parsedFeedback
    || parsedFeedback.pic !== plan.pic
    || parsedFeedback.createdAt !== plan.createdAt
  ) {
    throw fault('WRITE_UNCONFIRMED')
  }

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
  if (!expectedAuditById.has(operationId)) {
    throw fault('WRITE_UNCONFIRMED')
  }

  return toFeedbackView(parsedFeedback)
}

function verifyCommittedReadBackMany({ dataRows, inputRows, auditRows, plans, expectedAudit }) {
  const parsed = parseBucketSource({ dataRows, inputRows })
  const feedbacks = plans.map(plan => verifyCommittedPlan({
    parsed,
    inputRows,
    operationId: plan.operationId,
    plan,
    expectedAuditById: expectedAudit,
  }))

  const entries = parseAuditJournal(auditRows)
  const matched = verifyAuditEntriesReadBack(entries, expectedAudit, 'COMMITTED')
  const auditRowIndexByOperationId = new Map(
    [...matched].map(([id, entry]) => [id, entry.rowIndex0]),
  )

  return { feedbacks, auditRowIndexByOperationId }
}

async function safeRelease(writers, operationId) {
  try {
    await writers.release(operationId)
  } catch {
    // Fail-closed: keep gate frozen if release fails.
  }
}

function verifyInspectArticle({ inputRows, parsed, entry, article, actorId }) {
  if (!entry || entry.state !== 'COMMITTED') return null
  if (entry.actorId !== actorId) return null
  if (entry.groupId !== article.id) return null
  if (entry.sourceVersion !== article.sourceVersion) return null

  const actualInputCells = normalizedInputRow(inputRows, article.id)
  if (actualInputCells === null) return null
  for (let i = 0; i < INPUT_CELL_COUNT; i += 1) {
    if (actualInputCells[i] !== entry.inputCells[i]) return null
  }

  const parsedFeedback = parsed.feedbacks.find(feedback => feedback.id === article.id)
  if (
    !parsedFeedback
    || parsedFeedback.pic !== entry.pic
    || parsedFeedback.createdAt !== entry.createdAt
  ) {
    return null
  }

  const groupRows = parsed.rows.filter(row => row.groupId === article.id)
  if (groupRows.length !== entry.sourceIds.length) return null
  const actualIds = groupRows.map(row => row.id).sort(compareText)
  const expectedIds = [...entry.sourceIds].sort(compareText)
  for (let i = 0; i < expectedIds.length; i += 1) {
    if (actualIds[i] !== expectedIds[i]) return null
  }
  for (const row of groupRows) {
    if (row.sourceStatus !== 'Done' || row.downloadStatus !== 'NO') return null
  }
  const reverted = groupRows.map(row => ({
    ...row,
    sourceStatus: 'Not Done',
    downloadStatus: '',
  }))
  if (sourceVersion(reverted) !== article.sourceVersion) return null

  return toFeedbackView(parsedFeedback)
}

function evaluateOperationAudit({ operationId, articles, entries, owner = null }) {
  const prefix = `${operationId}:`
  const expectedIds = articles.map((_, index) => `${prefix}${index}`)
  const expectedSet = new Set(expectedIds)
  const seen = new Set()
  const byId = new Map()

  for (const entry of entries) {
    const isOurs = entry.operationId === operationId || entry.operationId.startsWith(prefix)
    if (seen.has(entry.operationId)) {
      if (isOurs) {
        return { state: 'UNCONFIRMED', expectedIds, byId }
      }
      continue
    }
    seen.add(entry.operationId)
    if (isOurs) {
      if (!expectedSet.has(entry.operationId)) {
        return { state: 'UNCONFIRMED', expectedIds, byId }
      }
      byId.set(entry.operationId, entry)
    }
  }

  if (byId.size === 0) {
    const unresolved = entries.some(entry => entry.state !== 'COMMITTED')
    if (owner === operationId || unresolved) {
      return { state: 'UNCONFIRMED', expectedIds, byId }
    }
    return { state: 'NOT_COMMITTED', expectedIds, byId }
  }
  if (byId.size !== articles.length) {
    return { state: 'UNCONFIRMED', expectedIds, byId }
  }
  if (!expectedIds.every(id => byId.get(id)?.state === 'COMMITTED')) {
    return { state: 'UNCONFIRMED', expectedIds, byId }
  }
  return { state: 'READY_FOR_READBACK', expectedIds, byId }
}

function verifyOperationTables({ actorId, articles, expectedIds, byId, tables }) {
  let parsed
  try {
    parsed = parseBucketSource({ dataRows: tables.dataRows, inputRows: tables.inputRows })
  } catch {
    return { state: 'UNCONFIRMED', articleCount: articles.length, committedCount: 0, feedbacks: [] }
  }

  const feedbacks = []
  for (let index = 0; index < articles.length; index += 1) {
    const verified = verifyInspectArticle({
      inputRows: tables.inputRows,
      parsed,
      entry: byId.get(expectedIds[index]),
      article: articles[index],
      actorId,
    })
    if (verified !== null) {
      feedbacks.push(verified)
    }
  }

  if (feedbacks.length !== articles.length) {
    return { state: 'UNCONFIRMED', articleCount: articles.length, committedCount: feedbacks.length, feedbacks: [] }
  }
  return { state: 'COMMITTED', articleCount: articles.length, committedCount: feedbacks.length, feedbacks }
}

export function verifyExactOperationSet({ operationId, actorId, articles, entries, tables, owner = null }) {
  const auditCheck = evaluateOperationAudit({ operationId, articles, entries, owner })
  if (auditCheck.state !== 'READY_FOR_READBACK') {
    return { state: auditCheck.state, articleCount: articles.length, committedCount: 0, feedbacks: [] }
  }
  return verifyOperationTables({
    actorId,
    articles,
    expectedIds: auditCheck.expectedIds,
    byId: auditCheck.byId,
    tables,
  })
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

  /**
   * Shared gated engine. Commit one plan or an atomic batch of plans after a
   * single gate acquisition, a single PREPARED batch, and one business batch.
   */
  async function execute({ operationId, mode, preparePlans, inspectCommitted }) {
    if (!isNonBlankString(operationId) || typeof preparePlans !== 'function') {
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

    if (typeof inspectCommitted === 'function') {
      let replay
      try {
        const tables = await readBackAllTables()
        replay = await inspectCommitted({ tables, entries })
      } catch (error) {
        await safeRelease(writers, operationId)
        throw error
      }

      if (replay === null) {
        // Prior attempts for this export exist but are not fully verifiable: never retry.
        const prefix = `${operationId}:`
        if (entries.some(entry => (
          entry.operationId === operationId || entry.operationId.startsWith(prefix)
        ))) {
          throw fault('WRITE_UNCONFIRMED')
        }
      } else {
        if (typeof replay !== 'object' || !Array.isArray(replay.feedbacks)) {
          throw fault('WRITE_UNCONFIRMED')
        }
        await safeRelease(writers, operationId)
        return {
          operationId,
          state: 'COMMITTED',
          feedbacks: replay.feedbacks,
          auditRowIndexByOperationId: new Map(),
          fetchedAt: new Date(now()).toISOString(),
          businessTimezone: config.businessTimezone,
        }
      }
    }

    let plans
    let preparedById
    let committedById
    try {
      const rawPlans = await preparePlans({ operationId })
      const expectedIds = mode === 'single'
        ? [operationId]
        : (Array.isArray(rawPlans) ? rawPlans.map((_, index) => `${operationId}:${index}`) : [])
      plans = validatePlans(rawPlans, expectedIds)

      // Size guard runs before PREPARED, so an oversize batch writes nothing.
      const sizing = estimateBatchRequestBytes(plans, {
        dataSheetId: sheetIds.data,
        inputSheetId: sheetIds.input,
        auditSheetId: sheetIds.audit,
        auditRowIndex: Math.max(entries.length + 1, CONSERVATIVE_AUDIT_ROW_INDEX),
      })
      if (!sizing.fits) {
        throw fault('BATCH_LIMIT_EXCEEDED')
      }

      preparedById = new Map(plans.map(plan => [plan.operationId, [...auditCells(plan), 'PREPARED']]))
      committedById = new Map(plans.map(plan => [plan.operationId, [...auditCells(plan), 'COMMITTED']]))
    } catch (error) {
      await safeRelease(writers, operationId)
      throw error
    }

    // Append N PREPARED audit rows in one preparatory batch (journal only).
    try {
      await spreadsheets.batchUpdate({
        spreadsheetId: config.bucketSpreadsheetId,
        requestBody: {
          requests: buildPreparedBatchRequests(plans, { auditSheetId: sheetIds.audit }),
        },
      }, { timeout: config.upstreamTimeoutMs, retry: false })
    } catch {
      throw fault('WRITE_UNCONFIRMED')
    }

    let preparedMatches
    try {
      const readBack = await readAuditJournal()
      preparedMatches = verifyAuditEntriesReadBack(readBack, preparedById, 'PREPARED')
    } catch {
      throw fault('WRITE_UNCONFIRMED')
    }

    const businessRequests = buildBusinessBatchRequests(plans, {
      dataSheetId: sheetIds.data,
      inputSheetId: sheetIds.input,
      auditSheetId: sheetIds.audit,
      auditRowIndexes: plans.map(plan => preparedMatches.get(plan.operationId).rowIndex0),
    })

    // Single atomic business batchUpdate; never retry non-idempotent append.
    // If the transport throws/times out, exact read-back below determines the outcome.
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
      confirmed = verifyCommittedReadBackMany({
        ...(await readBackAllTables()),
        plans,
        expectedAudit: committedById,
      })
    } catch {
      // Ambiguous/partial/pending/unreadable: keep gate frozen, never auto-retry or compensate.
      throw fault('WRITE_UNCONFIRMED')
    }

    await safeRelease(writers, operationId)

    return {
      operationId,
      state: 'COMMITTED',
      feedbacks: confirmed.feedbacks,
      auditRowIndexByOperationId: confirmed.auditRowIndexByOperationId,
      fetchedAt: new Date(now()).toISOString(),
      businessTimezone: config.businessTimezone,
    }
  }

  async function inspectMany({ snapshot } = {}) {
    if (snapshot === null || typeof snapshot !== 'object') throw unavailable()
    if (
      !isNonBlankString(snapshot.id)
      || !isNonBlankString(snapshot.actorId)
      || !isNonBlankString(snapshot.storeCode)
    ) {
      throw unavailable()
    }
    if (
      !Array.isArray(snapshot.articles)
      || snapshot.articles.length === 0
      || snapshot.articles.length > MAX_BATCH_GROUPS
    ) {
      throw unavailable()
    }

    const articles = snapshot.articles.map((article) => {
      if (
        article === null || typeof article !== 'object'
        || !isNonBlankString(article.id)
        || typeof article.sourceVersion !== 'string'
        || !HEX64_PATTERN.test(article.sourceVersion)
      ) {
        throw unavailable()
      }
      return { id: article.id, sourceVersion: article.sourceVersion }
    })

    let owner
    let entries
    try {
      owner = await writers.owner()
      entries = await readAuditJournal()
    } catch {
      throw fault('SERVICE_UNAVAILABLE')
    }

    const auditCheck = evaluateOperationAudit({
      operationId: snapshot.id,
      articles,
      entries,
      owner,
    })
    if (auditCheck.state !== 'READY_FOR_READBACK') {
      return { state: auditCheck.state, articleCount: articles.length, committedCount: 0 }
    }

    let tables
    try {
      tables = await readBackAllTables()
    } catch {
      throw fault('SERVICE_UNAVAILABLE')
    }

    const verified = verifyOperationTables({
      actorId: snapshot.actorId,
      articles,
      expectedIds: auditCheck.expectedIds,
      byId: auditCheck.byId,
      tables,
    })
    return {
      state: verified.state,
      articleCount: verified.articleCount,
      committedCount: verified.committedCount,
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

      const result = await execute({
        operationId,
        mode: 'single',
        preparePlans: async ({ operationId: id }) => [await preparePlan({ operationId: id })],
      })

      return {
        operationId: result.operationId,
        state: result.state,
        auditRowIndex0: result.auditRowIndexByOperationId.get(operationId),
        feedback: result.feedbacks[0],
        fetchedAt: result.fetchedAt,
        businessTimezone: result.businessTimezone,
      }
    },

    async commitMany({ operationId, preparePlans, inspectCommitted } = {}) {
      if (!isNonBlankString(operationId)) {
        throw unavailable()
      }

      const result = await execute({
        operationId,
        mode: 'many',
        preparePlans,
        inspectCommitted,
      })

      return {
        operationId: result.operationId,
        state: result.state,
        feedbacks: result.feedbacks,
        fetchedAt: result.fetchedAt,
        businessTimezone: result.businessTimezone,
      }
    },

    inspectMany,
  }
}