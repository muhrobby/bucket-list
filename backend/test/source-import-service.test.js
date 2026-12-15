import test from 'node:test'
import assert from 'node:assert/strict'
import { createSourceImportService, createSourceSheetPort, DATA_HEADERS } from '../src/source-import-service.js'
import { classify } from '../src/source-import.js'

test('sheet append anchors table detection to column A, independent of empty BU', async () => {
  let request
  const port = createSourceSheetPort({
    sheets: { spreadsheets: { values: { get: async () => ({ data: { values: [] } }), append: async (...args) => { request = args } } } },
    spreadsheetId: 'sheet-id', sheetName: "Data's", timeoutMs: 1000,
  })
  const entries = [['id', ...Array(19).fill('')]]
  await port.appendRows(entries)
  assert.equal(request[0].range, "'Data''s'!A:A")
  assert.deepEqual(request[0].requestBody.values, entries)
  assert.equal(request[0].insertDataOption, 'INSERT_ROWS')
  assert.equal(request[1].retry, false)
})

test('preview rejects gaps and historical rows without ID before append', async () => {
  for (const row of [[], ['', '04/01/2026 10:30:00']]) {
    let writes = 0
    const service = createSourceImportService({
      readWorkbook: async () => [], readRows: async () => [DATA_HEADERS, row],
      appendRows: async () => { writes++ },
      store: {}, writers: { acquire: async () => true, release: async () => {} },
      invalidateBucketCache: async () => {},
    })
    await assert.rejects(service.preview({ id: 'admin', name: 'Admin', sessionId: 'session' }, Buffer.from('x')), { code: 'SERVICE_UNAVAILABLE' })
    assert.equal(writes, 0)
  }
})

test('preview and confirm preserve historical rows and append only fresh occurrence', async () => {
  const headers = ['ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code', 'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason', 'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at', 'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download']
  const source = date => [date, date, '', '', 'A398', '', 'INV', '10142286', '', '', '10', '1']
  const rows = [headers, ...['10:30', '10:31'].map((time, i) => {
    const values = source(`04/01/2026 ${time}:00`)
    return [`old-${i}`, ...values, i ? 'Done' : 'Not Done', '4/1/2026 12:00:00', 'Old', 'A398:10142286:01-04-2026', 'Batch : 01-04-2026', `A3981014228604/01/2026 ${time}:00`, i ? 'NO' : '']
  })]
  const before = structuredClone(rows)
  const previews = new Map()
  const operations = new Map()
  const reservations = new Map()
  let owner = null
  let writes = 0
  const service = createSourceImportService({
    readWorkbook: async () => ['10:30', '10:31', '10:32'].map((time, i) => ({ rowNumber: i + 2, values: source(`04/01/2026 ${time}:00`), issues: [] })),
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { writes++; rows.push(...structuredClone(entries)) },
    store: {
      createPreview: async value => { previews.set(value.id, value) },
      getPreview: async id => previews.get(id),
      createOperation: async value => { operations.set(value.id, value) },
      getOperation: async id => operations.get(id),
      updateOperation: async value => { operations.set(value.id, value) },
      reserve: async (key, id) => { if (reservations.has(key)) return false; reservations.set(key, id); return true },
    },
    writers: { acquire: async id => { if (owner) return false; owner = id; return true }, release: async id => { if (owner === id) owner = null } },
    invalidateBucketCache: async () => {},
    now: () => Date.parse('2026-04-01T06:00:00Z'),
    timezone: 'Asia/Jakarta',
  })
  const admin = { id: 'admin-1', sessionId: 's1', name: 'Admin Satu' }
  const preview = await service.preview(admin, Buffer.from('fixture'))
  assert.equal(preview.fresh, 1)
  assert.equal(preview.duplicate, 2)
  assert.deepEqual(preview.historyIssues, [])
  assert.equal(preview.canConfirm, true)
  assert.deepEqual(previews.get(preview.previewId).candidates, ['A3981014228604/01/2026 10:32:00'])
  assert.deepEqual(classify(previews.get(preview.previewId).rows, new Map(rows.slice(1).map((row, index) => [row[18], { batch: row[17], values: row.slice(1, 13), rowNumber: index + 2 }]))).rows.map(row => row.classification), ['duplicate', 'duplicate', 'fresh'])
  const result = await service.confirm(admin, preview.previewId)
  assert.deepEqual(result, { inserted: 1, skipped: 2, batch: 'Batch : 01-04-2026' })
  assert.deepEqual(rows.slice(0, before.length), before)
  assert.equal(rows.length, before.length + 1)
  assert.equal(rows.at(-1)[19], '')
  // Full 20-cell shape of the appended occurrence, including Created at.
  assert.deepEqual(rows.at(-1), [rows.at(-1)[0], '04/01/2026 10:32:00', '04/01/2026 10:32:00', '', '', 'A398', '', 'INV', '10142286', '', '', '10', '1', 'Not Done', '4/1/2026 13:00:00', 'Admin Satu', 'A398:10142286:01-04-2026', 'Batch : 01-04-2026', 'A3981014228604/01/2026 10:32:00', ''])
  assert.equal(writes, 1)
  assert.deepEqual(await service.confirm(admin, preview.previewId), result)
  assert.equal(writes, 1)
  await assert.rejects(service.confirm({ id: 'admin-2', sessionId: 's2', name: 'Admin Dua' }, preview.previewId), { code: 'NOT_FOUND' })
  const other = await service.preview({ id: 'admin-2', sessionId: 's2', name: 'Admin Dua' }, Buffer.from('fixture'))
  assert.equal(other.fresh, 0)
  assert.deepEqual(await service.confirm({ id: 'admin-2', sessionId: 's2', name: 'Admin Dua' }, other.previewId), { inserted: 0, skipped: 3, batch: 'Batch : 01-04-2026' })
  assert.equal(writes, 1)
})

test('stale preview, expiry, invalid history, and failed coordination never append', async () => {
  const headers = ['ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code', 'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason', 'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at', 'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download']
  const row = { rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }
  const previews = new Map()
  let rows = [headers]
  let clock = 0
  let writes = 0
  let locked = false
  const service = createSourceImportService({
    readWorkbook: async () => [row], readRows: async () => rows,
    appendRows: async () => { writes++ },
    store: { createPreview: async value => { previews.set(value.id, value) }, getPreview: async id => previews.get(id), getOperation: async () => null },
    writers: { acquire: async () => !locked, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => clock, timezone: 'Asia/Jakarta',
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const first = await service.preview(actor, Buffer.from('x'))
  clock = 900000
  await assert.rejects(service.confirm(actor, first.previewId), { code: 'PREVIEW_EXPIRED' })
  clock = 0
  const second = await service.preview(actor, Buffer.from('x'))
  rows = [headers, ['old', ...row.values, 'Done', '4/1/2026 10:30:00', 'Admin', 'A398:SKU:01-04-2026', 'Batch : 01-04-2026', 'A398SKU04/01/2026 10:30:00', 'NO']]
  await assert.rejects(service.confirm(actor, second.previewId), { code: 'PREVIEW_CHANGED' })
  rows[1][18] = ''
  const broken = await service.preview(actor, Buffer.from('x'))
  assert.equal(broken.canConfirm, false)
  assert.equal(broken.historyIssues[0].rowNumber, 2)
  await assert.rejects(service.confirm(actor, broken.previewId), { code: 'INVALID_REQUEST' })
  rows = [headers]
  locked = true
  const busy = await service.preview(actor, Buffer.from('x'))
  await assert.rejects(service.confirm(actor, busy.previewId), { code: 'WRITE_BUSY' })
  assert.equal(writes, 0)
})

test('timeout after accepted append reconciles once; createdAt and labels retain preview date across midnight', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  let clock = Date.parse('2026-04-01T16:59:59Z')
  let writes = 0
  let gate = false
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { writes++; rows.push(...entries); throw new Error('timeout') },
    store: {
      createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
      getOperation: async id => operations.get(id), createOperation: async item => { operations.set(item.id, item) },
      updateOperation: async item => { operations.set(item.id, item) }, reserve: async () => true,
    },
    writers: { acquire: async () => { if (gate) return false; gate = true; return true }, release: async () => { gate = false } },
    invalidateBucketCache: async () => {}, now: () => clock, timezone: 'Asia/Jakarta',
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const preview = await service.preview(actor, Buffer.from('x'))
  clock += 2000
  const first = await service.confirm(actor, preview.previewId)
  const replay = await service.confirm(actor, preview.previewId)
  assert.deepEqual(first, replay)
  assert.equal(writes, 1)
  assert.equal(rows[1][14], '4/1/2026 23:59:59')
  assert.equal(rows[1][17], 'Batch : 01-04-2026')
  assert.equal(rows[1][16], 'A398:SKU:01-04-2026')
})

test('unconfirmed append blocks replay after preview expiry; changed feedback status does not change candidates', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const historical = ['old', '04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1', 'Not Done', '4/1/2026 12:00:00', 'Old', 'A398:SKU:01-04-2026', 'Batch : 01-04-2026', 'A398SKU04/01/2026 10:30:00', '']
  const rows = [DATA_HEADERS, historical]
  const previews = new Map()
  const ops = new Map()
  let clock = 0
  let writes = 0
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:31:00', '04/01/2026 10:31:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async () => { writes++; throw new Error('timeout') },
    store: {
      createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
      getOperation: async id => ops.get(id), createOperation: async item => { ops.set(item.id, item) },
      updateOperation: async item => { ops.set(item.id, item) }, reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => clock, timezone: 'Asia/Jakarta',
  })
  const preview = await service.preview(actor, Buffer.from('x'))
  historical[13] = 'Done'
  historical[19] = 'NO'
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  clock = 900001
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  assert.equal(writes, 1)
})

test('session binding, durable reservation intent, and uncertain write forbid automatic replay', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const previews = new Map()
  const operations = new Map()
  const reservations = new Map()
  let appendCount = 0
  const service = createSourceImportService({
    readWorkbook: async () => [30, 31].map((minute, index) => ({ rowNumber: index + 2, values: [`04/01/2026 10:${minute}:00`, `04/01/2026 10:${minute}:00`, '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] })),
    readRows: async () => [DATA_HEADERS], appendRows: async () => { appendCount++ },
    store: {
      createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
      getOperation: async id => operations.get(id), createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async (key, id) => { if (reservations.size) return false; reservations.set(key, id); return true },
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => 0,
  })
  await assert.rejects(service.preview({ id: 'a', name: 'Admin' }, Buffer.from('x')), { code: 'ACCESS_DENIED' })
  const actor = { id: 'a', sessionId: 'session-1', name: 'Admin' }
  const preview = await service.preview(actor, Buffer.from('x'))
  await assert.rejects(service.confirm({ ...actor, sessionId: 'session-2' }, preview.previewId), { code: 'NOT_FOUND' })
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  assert.equal(operations.get(preview.previewId).state, 'RESERVING')
  assert.equal(reservations.size, 1)
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  assert.equal(appendCount, 0)
})

test('status reports monotonic progress then terminal receipt and rejects foreign sessions', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  const steps = []
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { rows.push(...structuredClone(entries)) },
    store: {
      createPreview: async item => { previews.set(item.id, structuredClone(item)) },
      getPreview: async id => (previews.has(id) ? structuredClone(previews.get(id)) : null),
      createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      updateOperation: async item => { steps.push(item.completedSteps); operations.set(item.id, structuredClone(item)) },
      reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => Date.parse('2026-04-01T06:00:00Z'),
  })
  const admin = { id: 'admin-1', sessionId: 's1', name: 'Admin Satu' }
  const preview = await service.preview(admin, Buffer.from('x'))
  assert.deepEqual(await service.status(admin, preview.previewId), { completedSteps: 0, totalSteps: 4, phase: 'queued', receipt: null })
  const receipt = await service.confirm(admin, preview.previewId)
  assert.deepEqual(steps, [1, 2, 3, 4])
  assert.deepEqual(await service.status(admin, preview.previewId), { completedSteps: 4, totalSteps: 4, phase: 'committed', receipt })
  await assert.rejects(service.status({ id: 'admin-1', sessionId: 's2', name: 'Admin Satu' }, preview.previewId), { code: 'NOT_FOUND' })
  await assert.rejects(service.status({ id: 'admin-2', sessionId: 's1', name: 'Admin Dua' }, preview.previewId), { code: 'NOT_FOUND' })
  await assert.rejects(service.status(admin, '00000000-0000-4000-8000-0000000000ff'), { code: 'NOT_FOUND' })
})

test('status treats all-duplicate confirm as terminal while expired preview without operation is NOT_FOUND', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const historical = ['old', '04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1', 'Not Done', '4/1/2026 12:00:00', 'Old', 'A398:SKU:01-04-2026', 'Batch : 01-04-2026', 'A398SKU04/01/2026 10:30:00', '']
  const rows = [DATA_HEADERS, historical]
  const previews = new Map()
  const operations = new Map()
  const start = Date.parse('2026-04-01T06:00:00Z')
  let clock = start
  let writes = 0
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async () => { writes++ },
    store: {
      createPreview: async item => { previews.set(item.id, structuredClone(item)) },
      getPreview: async id => (previews.has(id) ? structuredClone(previews.get(id)) : null),
      createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => clock,
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const duplicate = await service.preview(actor, Buffer.from('x'))
  const receipt = await service.confirm(actor, duplicate.previewId)
  assert.deepEqual(receipt, { inserted: 0, skipped: 1, batch: 'Batch : 01-04-2026' })
  assert.equal(writes, 0)
  assert.deepEqual(await service.status(actor, duplicate.previewId), { completedSteps: 4, totalSteps: 4, phase: 'committed', receipt })

  // A preview with no operation reports queued until it expires, then disappears.
  const pending = await service.preview(actor, Buffer.from('x'))
  assert.equal((await service.status(actor, pending.previewId)).phase, 'queued')
  clock = start + 900001
  await assert.rejects(service.status(actor, pending.previewId), { code: 'NOT_FOUND' })
})

test('uncertain append reports unconfirmed at the last completed step without receipt', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async () => { throw new Error('timeout before write visible') },
    store: {
      createPreview: async item => { previews.set(item.id, structuredClone(item)) },
      getPreview: async id => (previews.has(id) ? structuredClone(previews.get(id)) : null),
      createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => 0,
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const preview = await service.preview(actor, Buffer.from('x'))
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  assert.deepEqual(await service.status(actor, preview.previewId), { completedSteps: 3, totalSteps: 4, phase: 'unconfirmed', receipt: null })
})

test('reservation failure keeps RESERVING status non-terminal at persisted progress', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async () => { throw new Error('must not append') },
    store: {
      createPreview: async item => { previews.set(item.id, structuredClone(item)) },
      getPreview: async id => (previews.has(id) ? structuredClone(previews.get(id)) : null),
      createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async () => false,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => 0,
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const preview = await service.preview(actor, Buffer.from('x'))
  await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' })
  assert.equal(operations.get(preview.previewId).state, 'RESERVING')
  // Reservations are still in doubt, not the write: report normal progress.
  assert.deepEqual(await service.status(actor, preview.previewId), { completedSteps: 1, totalSteps: 4, phase: 'checking', receipt: null })
})

test('PREPARED without persisted unconfirmed phase reports non-terminal writing', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const operations = new Map()
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const service = createSourceImportService({
    readWorkbook: async () => [],
    readRows: async () => [DATA_HEADERS],
    appendRows: async () => {},
    store: {
      createPreview: async () => {}, getPreview: async () => null,
      createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {}, now: () => 0,
  })
  operations.set('op-prepared', {
    id: 'op-prepared', actor: `${actor.id}:${actor.sessionId}`, entries: [], skipped: 0,
    batch: 'Batch : 01-04-2026', state: 'PREPARED', completedSteps: 2, phase: 'preparing',
  })
  assert.deepEqual(await service.status(actor, 'op-prepared'), { completedSteps: 2, totalSteps: 4, phase: 'preparing', receipt: null })
  operations.set('op-legacy', {
    id: 'op-legacy', actor: `${actor.id}:${actor.sessionId}`, entries: [], skipped: 0,
    batch: 'Batch : 01-04-2026', state: 'PREPARED',
  })
  assert.deepEqual(await service.status(actor, 'op-legacy'), { completedSteps: 3, totalSteps: 4, phase: 'writing', receipt: null })
})

test('readback proof rejects duplicate ids, foreign ids, and keyD mismatch', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const source = ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1']
  const variants = {
    duplicate: entries => [entries[0], structuredClone(entries[0])],
    foreign: entries => [['ghost', ...entries[0].slice(1)]],
    mismatch: entries => [entries[0].map((cell, index) => (index === 18 ? 'OTHER' : cell))],
  }
  for (const [variant, craft] of Object.entries(variants)) {
    const previews = new Map()
    const operations = new Map()
    let appended = null
    let reads = 0
    const service = createSourceImportService({
      readWorkbook: async () => [{ rowNumber: 2, values: [...source], issues: [] }],
      readRows: async () => {
        reads++
        return reads <= 2 ? [DATA_HEADERS] : [DATA_HEADERS, ...craft(appended)]
      },
      appendRows: async entries => { appended = structuredClone(entries) },
      store: {
        createPreview: async item => { previews.set(item.id, structuredClone(item)) },
        getPreview: async id => (previews.has(id) ? structuredClone(previews.get(id)) : null),
        createOperation: async item => { operations.set(item.id, structuredClone(item)) },
        getOperation: async id => (operations.has(id) ? structuredClone(operations.get(id)) : null),
        updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
        reserve: async () => true,
      },
      writers: { acquire: async () => true, release: async () => {} },
      invalidateBucketCache: async () => {}, now: () => 0,
    })
    const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
    const preview = await service.preview(actor, Buffer.from('x'))
    await assert.rejects(service.confirm(actor, preview.previewId), { code: 'WRITE_UNCONFIRMED' }, variant)
    assert.deepEqual(await service.status(actor, preview.previewId), { completedSteps: 3, totalSteps: 4, phase: 'unconfirmed', receipt: null }, variant)
  }
})

test('two previews across admins serialize fresh read and append under one gate', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  const reservations = new Map()
  let gate = null
  let writes = 0
  let entered
  let unblock
  const appendEntered = new Promise(resolve => { entered = resolve })
  const appendBarrier = new Promise(resolve => { unblock = resolve })
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { writes++; entered(); await appendBarrier; rows.push(...structuredClone(entries)) },
    store: {
      createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
      getOperation: async id => operations.get(id), createOperation: async item => { operations.set(item.id, structuredClone(item)) },
      updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
      reserve: async (key, id) => { if (reservations.has(key)) return false; reservations.set(key, id); return true },
    },
    writers: {
      acquire: async id => { if (gate) return false; gate = id; return true },
      release: async id => { assert.equal(gate, id); gate = null },
    },
    invalidateBucketCache: async () => {}, now: () => 0,
  })
  const a = { id: 'a', sessionId: 's1', name: 'A' }
  const b = { id: 'b', sessionId: 's2', name: 'B' }
  const first = await service.preview(a, Buffer.from('x'))
  const second = await service.preview(b, Buffer.from('x'))
  const running = service.confirm(a, first.previewId)
  await appendEntered
  await assert.rejects(service.confirm(b, second.previewId), { code: 'WRITE_BUSY' })
  assert.equal(writes, 1)
  unblock()
  await running
  await assert.rejects(service.confirm(b, second.previewId), { code: 'PREVIEW_CHANGED' })
  assert.equal(writes, 1)
})

for (const mode of ['timeout accepted append', 'concurrent prepared operation']) {
  test(`${mode} holds writer gate until readback finishes`, async () => {
    const { DATA_HEADERS } = await import('../src/source-import-service.js')
    const source = ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', 'SKU', '', '', '10', '1']
    const rows = [DATA_HEADERS]
    const previews = new Map()
    const operations = new Map()
    let reads = 0
    let lockOwner = null
    let writes = 0
    let readbackStarted
    let finishReadback
    const started = new Promise(resolve => { readbackStarted = resolve })
    const barrier = new Promise(resolve => { finishReadback = resolve })
    const actor = { id: 'a', sessionId: 'session', name: 'Admin' }
    const service = createSourceImportService({
      readWorkbook: async () => [{ rowNumber: 2, values: source, issues: [] }],
      readRows: async () => {
        reads++
        if (reads === (mode === 'concurrent prepared operation' ? 2 : 3)) { readbackStarted(); await barrier }
        return structuredClone(rows)
      },
      appendRows: async entries => { writes++; rows.push(...entries); throw new Error('timeout after accepted append') },
      store: {
        createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
        getOperation: async id => operations.get(id),
        createOperation: async item => { operations.set(item.id, structuredClone(item)) },
        updateOperation: async item => { operations.set(item.id, structuredClone(item)) },
        reserve: async () => true,
      },
      writers: {
        acquire: async id => { if (lockOwner) return false; lockOwner = id; return true },
        release: async id => { assert.equal(lockOwner, id); lockOwner = null },
      },
      invalidateBucketCache: async () => { assert.ok(lockOwner) }, now: () => 0,
    })
    const preview = await service.preview(actor, Buffer.from('x'))
    if (mode === 'concurrent prepared operation') {
      const operation = {
        id: preview.previewId, actor: `${actor.id}:${actor.sessionId}`, state: 'PREPARED', skipped: 0,
        batch: preview.batch,
        entries: [['stable-id', ...source, 'Not Done', '4/1/2026 7:00:00', actor.name, 'A398:SKU:01-04-2026', preview.batch, 'A398SKU04/01/2026 10:30:00', '']],
      }
      let lookups = 0
      const store = operations
      // Map.get is invoked by getOperation; inject operation for second lookup under gate.
      const get = store.get.bind(store)
      store.get = id => { if (++lookups === 2) { rows.push(operation.entries[0]); store.set(id, operation) } return get(id) }
    }
    const confirming = service.confirm(actor, preview.previewId)
    await started
    assert.ok(lockOwner)
    assert.equal(await service.confirm(actor, preview.previewId).then(() => 'ok', error => error.code), 'WRITE_BUSY')
    assert.ok(lockOwner)
    finishReadback()
    assert.equal((await confirming).inserted, 1)
    assert.equal(lockOwner, null)
    assert.equal(writes, mode === 'timeout accepted append' ? 1 : 0)
  })
}

test('appended Created at matches the staging format (12/9/2026 16:59:16) and 09-12-2026 labels', async () => {
  const { DATA_HEADERS } = await import('../src/source-import-service.js')
  const rows = [DATA_HEADERS]
  const previews = new Map()
  const operations = new Map()
  let writes = 0
  const service = createSourceImportService({
    readWorkbook: async () => [{ rowNumber: 2, values: ['04/01/2026 10:30:00', '04/01/2026 10:30:00', '', '', 'A398', '', 'INV', '10142286', '', '', '10', '1'], issues: [] }],
    readRows: async () => structuredClone(rows),
    appendRows: async entries => { writes++; rows.push(...structuredClone(entries)) },
    store: {
      createPreview: async item => { previews.set(item.id, item) }, getPreview: async id => previews.get(id),
      getOperation: async id => operations.get(id), createOperation: async item => { operations.set(item.id, item) },
      updateOperation: async item => { operations.set(item.id, item) }, reserve: async () => true,
    },
    writers: { acquire: async () => true, release: async () => {} },
    invalidateBucketCache: async () => {},
    // 2026-12-09T09:59:16Z == 12/9/2026 16:59:16 in Asia/Jakarta
    now: () => Date.parse('2026-12-09T09:59:16Z'),
    timezone: 'Asia/Jakarta',
  })
  const actor = { id: 'a', sessionId: 's1', name: 'Admin' }
  const preview = await service.preview(actor, Buffer.from('x'))
  assert.equal(preview.batch, 'Batch : 09-12-2026')
  await service.confirm(actor, preview.previewId)
  assert.equal(writes, 1)
  assert.equal(rows[1][14], '12/9/2026 16:59:16')
  assert.equal(rows[1][17], 'Batch : 09-12-2026')
  assert.equal(rows[1][16], 'A398:10142286:09-12-2026')
})
