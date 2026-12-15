import { randomUUID } from 'node:crypto'
import { classify, readSourceWorkbook } from './source-import.js'
import { formatFeedbackCreatedAt } from './feedback.js'
import { fault } from './errors.js'

export const DATA_HEADERS = Object.freeze([
  'ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code',
  'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason',
  'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at',
  'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download',
])

/** One literal Sheets append request; API retries disabled for non-idempotent operation. */
export function createSourceSheetPort({ sheets, spreadsheetId, sheetName, timeoutMs }) {
  const values = sheets?.spreadsheets?.values
  if (typeof values?.get !== 'function' || typeof values?.append !== 'function'
    || typeof spreadsheetId !== 'string' || !spreadsheetId || typeof sheetName !== 'string' || !sheetName) throw fault('SERVICE_UNAVAILABLE')
  const range = `'${sheetName.replaceAll("'", "''")}'!A:T`
  const appendRange = `'${sheetName.replaceAll("'", "''")}'!A:A`
  return {
    readRows: async () => {
      try {
        const response = await values.get({ spreadsheetId, range, valueRenderOption: 'FORMATTED_VALUE' }, { timeout: timeoutMs })
        return response.data.values
      } catch { throw fault('SERVICE_UNAVAILABLE') }
    },
    appendRows: entries => values.append({
      spreadsheetId, range: appendRange, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS',
      requestBody: { values: entries },
    }, { timeout: timeoutMs, retry: false }),
  }
}

const PREVIEW_MS = 15 * 60 * 1000
const MAX_APPEND_BYTES = 1024 * 1024
const TOTAL_STEPS = 4
const STEP_PHASE = Object.freeze({ 0: 'queued', 1: 'checking', 2: 'preparing', 3: 'writing', 4: 'committed' })
const NON_TERMINAL = new Set(['queued', 'checking', 'preparing', 'writing', 'verifying'])

/** Public progress view: never expose entries, admin name, or the raw preview. */
function statusOf(operation) {
  if (operation.state === 'COMMITTED') {
    return { completedSteps: TOTAL_STEPS, totalSteps: TOTAL_STEPS, phase: 'committed', receipt: operation.receipt ?? null }
  }
  // Records written before progress tracking fall back to their state.
  const fallback = operation.state === 'PREPARED' ? 3 : 0
  const rate = Number.isInteger(operation.completedSteps) ? operation.completedSteps : fallback
  const completedSteps = Math.min(TOTAL_STEPS, Math.max(0, rate))
  // RESERVING only means intent is persisted; reservations (and the append) may still
  // be running, so the outcome is not in doubt yet: always report non-terminal progress.
  if (operation.state === 'RESERVING') {
    const phase = NON_TERMINAL.has(operation.phase) ? operation.phase : STEP_PHASE[Math.min(completedSteps, 3)]
    return { completedSteps, totalSteps: TOTAL_STEPS, phase, receipt: null }
  }
  // PREPARED: the append outcome is unknown only when that phase was persisted explicitly.
  const phase = operation.phase === 'unconfirmed'
    ? 'unconfirmed'
    : (NON_TERMINAL.has(operation.phase) ? operation.phase : 'writing')
  return { completedSteps, totalSteps: TOTAL_STEPS, phase, receipt: null }
}

function owner(principal) {
  if (typeof principal?.id !== 'string' || !principal.id.trim()
    || typeof principal?.name !== 'string' || !principal.name.trim()
    || typeof principal?.sessionId !== 'string' || !principal.sessionId.trim()) throw fault('ACCESS_DENIED')
  return `${principal.id}:${principal.sessionId}`
}

function historical(rows) {
  if (!Array.isArray(rows) || !Array.isArray(rows[0]) || rows[0].length !== 20
    || rows[0].some((header, index) => header !== DATA_HEADERS[index])) throw fault('SERVICE_UNAVAILABLE')
  const existing = new Map()
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index]
    if (!Array.isArray(row) || row.length > 20 || row.some(value => typeof value !== 'string')) throw fault('SERVICE_UNAVAILABLE')
    if (row.every(value => !value) || !row[0]?.trim()) throw fault('SERVICE_UNAVAILABLE')
    const cells = Array.from({ length: 20 }, (_, cell) => row[cell] ?? '')
    const key = cells[18]
    if (existing.has(key)) throw fault('SERVICE_UNAVAILABLE')
    existing.set(key, { batch: cells[17], values: cells.slice(1, 13), rowNumber: index + 1 })
  }
  return existing
}

function dateLabels(timestamp, timezone) {
  const createdAt = formatFeedbackCreatedAt(timestamp, timezone)
  const [month, day, year] = createdAt.split(' ')[0].split('/').map(Number)
  const label = `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${year}`
  return { createdAt, label, batch: `Batch : ${label}` }
}

function proof(rows, operation) {
  const expected = new Map(operation.entries.map(entry => [entry[0], entry[18]]))
  const found = new Set()
  for (const row of rows.slice(1)) {
    if (!Array.isArray(row) || !expected.has(row[0])) continue
    if (found.has(row[0])) return false
    found.add(row[0])
    if (row[18] !== expected.get(row[0])) return false
  }
  return found.size === expected.size
}

/** Store must durably persist operations and key reservations without TTL. Writers must share spreadsheet-wide gate. */
export function createSourceImportService({
  readWorkbook = readSourceWorkbook, readRows, appendRows, store, writers,
  invalidateBucketCache, now = Date.now, timezone = 'Asia/Jakarta', randomId = randomUUID,
}) {
  if (typeof readRows !== 'function' || typeof appendRows !== 'function' || !store
    || typeof writers?.acquire !== 'function' || typeof writers?.release !== 'function'
    || typeof invalidateBucketCache !== 'function') throw fault('SERVICE_UNAVAILABLE')

  async function inspect(operation) {
    if (operation.state === 'RESERVING') throw fault('WRITE_UNCONFIRMED')
    await mark(operation, 3)
    const rows = await readRows()
    if (!proof(rows, operation)) {
      // PREPARED with an unproven append: the write outcome is unknown, so persist
      // unconfirmed (terminal) progress and fail closed.
      await store.updateOperation({ ...operation, phase: 'unconfirmed' })
      throw fault('WRITE_UNCONFIRMED')
    }
    await invalidateBucketCache()
    const receipt = { inserted: operation.entries.length, skipped: operation.skipped, batch: operation.batch }
    await store.updateOperation({ ...operation, state: 'COMMITTED', completedSteps: TOTAL_STEPS, phase: 'committed', receipt })
    return receipt
  }

  // Progress rides on the existing operation record; no new store methods, no extra writes to Sheets.
  async function mark(operation, completedSteps, phase = STEP_PHASE[completedSteps]) {
    operation.completedSteps = completedSteps
    operation.phase = phase
    await store.updateOperation(operation)
  }

  return {
    async preview(principal, bytes) {
      const actor = owner(principal)
      const parsed = await readWorkbook(bytes)
      const classified = classify(parsed, historical(await readRows()))
      const id = randomId()
      const uploadedAt = now()
      const { batch } = dateLabels(uploadedAt, timezone)
      await store.createPreview({ id, actor, adminName: principal.name, uploadedAt, expiresAt: uploadedAt + PREVIEW_MS, batch, rows: parsed, candidates: classified.rows.filter(row => row.classification === 'fresh').map(row => row.keyD), canConfirm: classified.canConfirm })
      return { ...classified, previewId: id, batch }
    },
    async confirm(principal, previewId) {
      const actor = owner(principal)
      if (typeof previewId !== 'string' || !previewId) throw fault('INVALID_REQUEST')
      const prior = await store.getOperation(previewId)
      if (prior) {
        if (prior.actor !== actor) throw fault('NOT_FOUND')
        if (prior.state === 'COMMITTED') return prior.receipt
        if (prior.state === 'RESERVING') throw fault('WRITE_UNCONFIRMED')
        const lockOwner = `source-import:${randomId()}`
        const acquired = await writers.acquire(lockOwner)
        if (!acquired) throw fault('WRITE_BUSY')
        try { return await inspect(prior) } finally { await writers.release(lockOwner) }
      }
      const preview = await store.getPreview(previewId)
      if (!preview || preview.actor !== actor) throw fault('NOT_FOUND')
      if (now() >= preview.expiresAt) throw fault('PREVIEW_EXPIRED')
      if (!preview.canConfirm && (preview.candidates.length !== 0 || preview.rows.some(row => row.issues?.length))) throw fault('INVALID_REQUEST')
      const lockOwner = `source-import:${randomId()}`
      // Same writers instance as feedback: Redis gate spans all writes to spreadsheet.
      const acquired = await writers.acquire(lockOwner)
      if (!acquired) throw fault('WRITE_BUSY')
      try {
        const concurrent = await store.getOperation(previewId)
        if (concurrent) return concurrent.state === 'COMMITTED' ? concurrent.receipt : await inspect(concurrent)
        const classified = classify(preview.rows, historical(await readRows()))
        const candidates = classified.rows.filter(row => row.classification === 'fresh')
        if (classified.invalid || classified.historyIssues.length || candidates.length !== preview.candidates.length
          || candidates.some((row, index) => row.keyD !== preview.candidates[index])) throw fault('PREVIEW_CHANGED')
        const { createdAt, label, batch } = dateLabels(preview.uploadedAt, timezone)
        if (candidates.length === 0) {
          const receipt = { inserted: 0, skipped: classified.duplicate, batch }
          await store.createOperation({ id: previewId, actor, entries: [], skipped: classified.duplicate, batch, state: 'COMMITTED', completedSteps: TOTAL_STEPS, phase: 'committed', receipt })
          return receipt
        }
        const entries = candidates.map(row => [randomId(), ...row.values, 'Not Done', createdAt,
          preview.adminName, `${row.values[4]}:${row.values[7]}:${label}`, batch, row.keyD, ''])
        if (Buffer.byteLength(JSON.stringify(entries)) > MAX_APPEND_BYTES) throw fault('PAYLOAD_TOO_LARGE')
        // Duplicate re-check passed: record step 1 right after persisting intent.
        const operation = { id: previewId, actor, entries, skipped: classified.duplicate, batch, state: 'RESERVING', completedSteps: 0, phase: 'queued' }
        // Persist intent before any permanent reservation. Failure leaves recoverable operation/keys, never an orphan.
        await store.createOperation(operation)
        await mark(operation, 1, 'checking')
        for (const row of candidates) if (!await store.reserve(row.keyD, previewId)) throw fault('WRITE_UNCONFIRMED')
        operation.state = 'PREPARED'
        await mark(operation, 2, 'preparing')
        try {
          await appendRows(entries)
        } catch {
          return await inspect(operation)
        }
        return await inspect(operation)
      } finally {
        await writers.release(lockOwner)
      }
    },
    async status(principal, previewId) {
      const actor = owner(principal)
      if (typeof previewId !== 'string' || !previewId) throw fault('INVALID_REQUEST')
      const operation = await store.getOperation(previewId)
      if (operation) {
        if (operation.actor !== actor) throw fault('NOT_FOUND')
        return statusOf(operation)
      }
      const preview = await store.getPreview(previewId)
      // Expired previews without an operation are indistinguishable from unknown ids.
      if (!preview || preview.actor !== actor || now() >= preview.expiresAt) throw fault('NOT_FOUND')
      return { completedSteps: 0, totalSteps: TOTAL_STEPS, phase: 'queued', receipt: null }
    },
  }
}
