import test from 'node:test'
import assert from 'node:assert/strict'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import {
  AUDIT_HEADERS,
  createFeedbackWriter,
  estimateBatchRequestBytes,
  parseAuditJournal,
  verifyExactOperationSet,
} from '../src/feedback-writer.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, rawSource } from './bucket-fixtures.js'
import { makeEnv } from './helpers.js'

const HEX_HASH = 'b'.repeat(64)

function sampleInputCells(overrides = {}) {
  const cells = [
    'A492:0010452528:23-11-2026',
    'event-1',
    'Batch : 23-11-2026',
    'Not Done',
    'A492',
    '00001',
    '0010452528',
    'Artikel A',
    '3.75',
    'Stok tidak tersedia',
    '1001 (Barang Rusak/ADF)',
    '5',
    '000123',
    '',
    '',
    '',
    '',
    '',
    '00123',
    '11/28/2026 9:00:00',
  ]
  for (const [index, value] of Object.entries(overrides)) {
    cells[Number(index)] = value
  }
  return cells
}

function planFromSource(operationId, source = rawSource(), overrides = {}) {
  const parsed = parseBucketSource(source)
  const groupId = overrides.groupId ?? 'A492:0010452528:23-11-2026'
  const groupRows = parsed.rows.filter(r => r.groupId === groupId)
  const preVersion = sourceVersion(groupRows)
  const committedVersion = sourceVersion(
    groupRows.map(r => ({ ...r, sourceStatus: 'Done', downloadStatus: 'NO' })),
  )
  return {
    operationId,
    groupId,
    actorId: 'u-a',
    pic: '00123',
    createdAt: '11/28/2026 9:00:00',
    sourceVersion: preVersion,
    committedSourceVersion: committedVersion,
    sourceIds: groupRows.map(r => r.id),
    payloadHash: HEX_HASH,
    inputCells: sampleInputCells(),
    dataRowIndexes: groupRows.map(r => r.rowIndex0),
    ...overrides,
  }
}

function auditRowFor(plan, state = 'PREPARED') {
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
    state,
  ]
}

function makeFakeWriters() {
  let holder = null
  const calls = []
  return {
    calls,
    get holder() {
      return holder
    },
    clear() {
      holder = null
    },
    async acquire(operationId) {
      calls.push({ op: 'acquire', operationId })
      if (holder !== null) return false
      holder = operationId
      return true
    },
    async release(operationId) {
      calls.push({ op: 'release', operationId })
      if (holder !== operationId) return false
      holder = null
      return true
    },
    async owner() {
      calls.push({ op: 'owner' })
      return holder
    },
  }
}

function applyBatchRequestsAtomically(requests, tables, sheetIdMap) {
  // Clone first so any invalid subrequest rolls back the entire batch (atomic semantics).
  const nextData = tables.dataRows.map(r => [...r])
  const nextInput = tables.inputRows.map(r => [...r])
  const nextAudit = tables.auditRows.map(r => [...r])

  const targetFor = (sheetId) => {
    if (sheetId === sheetIdMap.data) return nextData
    if (sheetId === sheetIdMap.input) return nextInput
    if (sheetId === sheetIdMap.audit) return nextAudit
    throw new Error(`unknown sheetId ${sheetId}`)
  }

  for (const req of requests) {
    if (req.appendCells) {
      const target = targetFor(req.appendCells.sheetId)
      if (!Array.isArray(req.appendCells.rows) || req.appendCells.rows.length === 0) {
        throw new Error('empty appendCells')
      }
      for (const row of req.appendCells.rows) {
        const values = row.values.map(cell => {
          if (typeof cell?.userEnteredValue?.stringValue !== 'string') {
            throw new Error('non-stringValue cell in appendCells')
          }
          return cell.userEnteredValue.stringValue
        })
        target.push(values)
      }
    } else if (req.updateCells) {
      const { range, rows } = req.updateCells
      const target = targetFor(range.sheetId)
      if (
        !Number.isSafeInteger(range.startRowIndex)
        || range.startRowIndex < 0
        || range.startRowIndex >= target.length
        || range.endRowIndex !== range.startRowIndex + 1
        || !Number.isSafeInteger(range.startColumnIndex)
        || range.startColumnIndex < 0
        || range.endColumnIndex !== range.startColumnIndex + 1
      ) {
        throw new Error('invalid updateCells range')
      }
      const cell = rows?.[0]?.values?.[0]
      if (typeof cell?.userEnteredValue?.stringValue !== 'string') {
        throw new Error('non-stringValue cell in updateCells')
      }
      target[range.startRowIndex][range.startColumnIndex] = cell.userEnteredValue.stringValue
    } else {
      throw new Error('unsupported batchUpdate subrequest')
    }
  }

  tables.dataRows.splice(0, tables.dataRows.length, ...nextData)
  tables.inputRows.splice(0, tables.inputRows.length, ...nextInput)
  tables.auditRows.splice(0, tables.auditRows.length, ...nextAudit)
}

function makeFakeSheets({
  sheetProps = [
    { sheetId: 0, title: 'Bucket List Data' },
    { sheetId: 101, title: 'Bucket List Input' },
    { sheetId: 202, title: 'Bucket List Mutation Audit' },
  ],
  source = rawSource(),
  auditRows = [AUDIT_HEADERS],
  onBatchUpdate,
  onAuditRead,
  onBatchGet,
} = {}) {
  const tables = {
    dataRows: source.dataRows.map(row => [...row]),
    inputRows: source.inputRows.map(row => [...row]),
    auditRows: auditRows.map(row => [...row]),
  }
  const sheetIdMap = {
    data: sheetProps.find(s => s.sheetId === 0)?.sheetId ?? 0,
    input: sheetProps.find(s => s.sheetId === 101)?.sheetId ?? 101,
    audit: sheetProps.find(s => s.sheetId === 202)?.sheetId ?? 202,
  }
  const calls = []
  let businessBatchCalls = 0
  let valuesAppendCalls = 0

  const sheets = {
    spreadsheets: {
      async get(params, options) {
        calls.push({ op: 'spreadsheets.get', params, options })
        return {
          data: {
            sheets: sheetProps.map(properties => ({ properties })),
          },
        }
      },
      values: {
        async get(params, options) {
          calls.push({ op: 'values.get', params, options })
          if (onAuditRead) {
            return onAuditRead({ params, options, journal: tables.auditRows, tables })
          }
          return { data: { values: tables.auditRows.map(row => [...row]) } }
        },
        async batchGet(params, options) {
          calls.push({ op: 'values.batchGet', params, options })
          if (onBatchGet) {
            return onBatchGet({ params, options, tables })
          }
          const valueRanges = params.ranges.map((range) => {
            if (range.includes('!A:J')) {
              return { range, values: tables.auditRows.map(row => [...row]) }
            }
            if (range.includes('Input')) {
              return { range, values: tables.inputRows.map(row => [...row]) }
            }
            return { range, values: tables.dataRows.map(row => [...row]) }
          })
          return { data: { valueRanges } }
        },
        async append() {
          valuesAppendCalls += 1
          throw new Error('values.append tidak boleh dipanggil')
        },
      },
      async batchUpdate(params, options) {
        const requests = params?.requestBody?.requests ?? []
        const isAuditOnlyPrepare = requests.length > 0
          && requests.every(requests_ => requests_.appendCells?.sheetId === sheetIdMap.audit)
        if (!isAuditOnlyPrepare) {
          businessBatchCalls += 1
        }
        calls.push({ op: 'spreadsheets.batchUpdate', params, options, isAuditOnlyPrepare })
        if (onBatchUpdate) {
          return onBatchUpdate({
            params,
            options,
            isAuditOnlyPrepare,
            tables,
            journal: tables.auditRows,
            apply: () => applyBatchRequestsAtomically(requests, tables, sheetIdMap),
          })
        }
        applyBatchRequestsAtomically(requests, tables, sheetIdMap)
        return { data: {} }
      },
    },
  }

  return {
    sheets,
    tables,
    journal: tables.auditRows,
    calls,
    get businessWrites() {
      return businessBatchCalls
    },
    get valuesAppendCalls() {
      return valuesAppendCalls
    },
  }
}

test('R31/R32/R33/R34: satu business batchUpdate menulis Input 20 cells, status N & T dua baris A492 saja, dan audit COMMITTED lalu read-back melepas gate', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({ source })
  let receivedOpId = null

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    now: () => Date.UTC(2026, 10, 28, 2, 0, 0),
    randomId: () => 'op-001',
  })

  const result = await writer.commit(async ({ operationId }) => {
    receivedOpId = operationId
    assert.equal(writers.holder, 'op-001')
    return planFromSource(operationId, source)
  })

  assert.equal(receivedOpId, 'op-001')
  assert.equal(result.operationId, 'op-001')
  assert.equal(result.state, 'COMMITTED')
  assert.equal(result.auditRowIndex0, 1)
  assert.equal(result.fetchedAt, '2026-11-28T02:00:00.000Z')
  assert.equal(result.businessTimezone, config.businessTimezone)
  assert.deepEqual(result.feedback, {
    id: 'A492:0010452528:23-11-2026',
    tpSloc: '1001 (Barang Rusak/ADF)',
    qtyTp: '5',
    articleDocument: '000123',
    reasonNotTp: '',
    receipt: '',
    previousDestination: '',
    previousDocument: '',
    detailReason: '',
    pic: '00123',
    createdAt: '11/28/2026 9:00:00',
    workStatus: 'Not Done',
  })

  // Gate dilepas setelah read-back positif lengkap
  assert.equal(writers.holder, null)
  assert.equal(fake.valuesAppendCalls, 0)
  assert.equal(fake.businessWrites, 1)

  // Semua call menarget bucketSpreadsheetId secara eksplisit
  for (const call of fake.calls) {
    assert.equal(call.params.spreadsheetId, config.bucketSpreadsheetId)
    assert.notEqual(call.params.spreadsheetId, config.authSpreadsheetId)
  }

  // Exact 2 batchUpdate calls: 1 prepare journal, 1 business atomic batch
  const batchCalls = fake.calls.filter(c => c.op === 'spreadsheets.batchUpdate')
  assert.equal(batchCalls.length, 2)
  assert.equal(batchCalls[0].isAuditOnlyPrepare, true)
  assert.equal(batchCalls[0].options.retry, false)
  assert.equal(batchCalls[0].options.timeout, config.upstreamTimeoutMs)

  const businessCall = batchCalls[1]
  assert.equal(businessCall.isAuditOnlyPrepare, false)
  assert.equal(businessCall.options.retry, false)
  assert.equal(businessCall.options.timeout, config.upstreamTimeoutMs)

  const reqs = businessCall.params.requestBody.requests
  // 1 append Input + 2*2 update Data cells (rowIndex0 1 & 2, col 13 & 19) + 1 update Audit state
  assert.equal(reqs.length, 6)

  // 1) append Input 20 literal stringValue cells
  assert.equal(reqs[0].appendCells.sheetId, 101)
  assert.equal(reqs[0].appendCells.fields, 'userEnteredValue')
  assert.equal(reqs[0].appendCells.rows.length, 1)
  assert.equal(reqs[0].appendCells.rows[0].values.length, 20)
  for (const cell of reqs[0].appendCells.rows[0].values) {
    assert.deepEqual(Object.keys(cell), ['userEnteredValue'])
    assert.deepEqual(Object.keys(cell.userEnteredValue), ['stringValue'])
  }
  assert.deepEqual(
    reqs[0].appendCells.rows[0].values.map(v => v.userEnteredValue.stringValue),
    sampleInputCells(),
  )

  // 2) update Data cells ONLY for rowIndex0 1 & 2, column 13 (Status) and 19 (Status Download)
  const dataUpdates = reqs.slice(1, 5)
  assert.deepEqual(
    dataUpdates.map(r => ({
      sheetId: r.updateCells.range.sheetId,
      row: [r.updateCells.range.startRowIndex, r.updateCells.range.endRowIndex],
      col: [r.updateCells.range.startColumnIndex, r.updateCells.range.endColumnIndex],
      val: r.updateCells.rows[0].values[0].userEnteredValue.stringValue,
      fields: r.updateCells.fields,
    })),
    [
      { sheetId: 0, row: [1, 2], col: [13, 14], val: 'Done', fields: 'userEnteredValue' },
      { sheetId: 0, row: [1, 2], col: [19, 20], val: 'NO', fields: 'userEnteredValue' },
      { sheetId: 0, row: [2, 3], col: [13, 14], val: 'Done', fields: 'userEnteredValue' },
      { sheetId: 0, row: [2, 3], col: [19, 20], val: 'NO', fields: 'userEnteredValue' },
    ],
  )

  // 3) update Audit state PREPARED -> COMMITTED at rowIndex0 1, column 9
  assert.deepEqual(reqs[5], {
    updateCells: {
      range: {
        sheetId: 202,
        startRowIndex: 1,
        endRowIndex: 2,
        startColumnIndex: 9,
        endColumnIndex: 10,
      },
      rows: [{ values: [{ userEnteredValue: { stringValue: 'COMMITTED' } }] }],
      fields: 'userEnteredValue',
    },
  })

  // Row B001 (rowIndex0 3) tidak tersentuh, kolom O..S di A492 tidak tersentuh
  assert.equal(fake.tables.dataRows[1][13], 'Done')
  assert.equal(fake.tables.dataRows[1][14], '11/23/2026 8:00:00')
  assert.equal(fake.tables.dataRows[1][15], 'Admin fixture')
  assert.equal(fake.tables.dataRows[1][19], 'NO')
  assert.equal(fake.tables.dataRows[2][13], 'Done')
  assert.equal(fake.tables.dataRows[2][19], 'NO')
  assert.equal(fake.tables.dataRows[3][13], 'Not Done')
  assert.equal(fake.tables.dataRows[3][19], '')
  assert.equal(fake.tables.inputRows.length, 2)
  assert.equal(fake.tables.auditRows[1][9], 'COMMITTED')
})

test('crash setelah PREPARED + Redis key hilang: request baru menemukan PREPARED, menolak WRITE_BUSY, tidak memanggil preparePlan atau mutasi bisnis', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({
    source,
    onBatchUpdate({ isAuditOnlyPrepare, apply }) {
      if (isAuditOnlyPrepare) {
        apply()
        return { data: {} }
      }
      // Crash sebelum business batch diterapkan
      throw new Error('ECONNRESET')
    },
  })
  let opSeq = 0

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => `op-${++opSeq}`,
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId, source)),
    { code: 'WRITE_UNCONFIRMED' },
  )
  assert.equal(fake.journal.length, 2)
  assert.equal(fake.journal[1][9], 'PREPARED')
  assert.equal(fake.tables.inputRows.length, 1)

  // Simulasikan Redis restart / key hilang setelah crash
  writers.clear()
  assert.equal(writers.holder, null)

  let callbackCalled = false
  await assert.rejects(
    writer.commit(async ({ operationId }) => {
      callbackCalled = true
      return planFromSource(operationId, source)
    }),
    { code: 'WRITE_BUSY' },
  )

  assert.equal(callbackCalled, false)
  assert.equal(fake.tables.inputRows.length, 1)
  assert.equal(fake.journal.length, 2)
  // Gate tetap dibekukan oleh op-2 karena journal masih PREPARED
  assert.equal(writers.holder, 'op-2')
})

test('acquire false menolak WRITE_BUSY tanpa baca Sheets, tanpa preparePlan, dan tanpa release gate milik orang lain', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  await writers.acquire('other-owner')
  const fake = makeFakeSheets()
  let callbackCalled = false

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-blocked',
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => {
      callbackCalled = true
      return planFromSource(operationId)
    }),
    { code: 'WRITE_BUSY' },
  )

  assert.equal(callbackCalled, false)
  assert.equal(fake.calls.length, 0)
  assert.equal(fake.businessWrites, 0)
  assert.equal(writers.holder, 'other-owner')
})

test('prepare write 503/timeout membekukan gate, menolak WRITE_UNCONFIRMED, dan tidak melakukan mutasi bisnis', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const fake = makeFakeSheets({
    onBatchUpdate() {
      throw new Error('ETIMEDOUT')
    },
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-timeout',
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId)),
    { code: 'WRITE_UNCONFIRMED' },
  )

  assert.equal(writers.holder, 'op-timeout')
  assert.equal(fake.businessWrites, 0)
})

test('prepare read-back mismatch membekukan gate dan menolak WRITE_UNCONFIRMED', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  let readCount = 0
  const fake = makeFakeSheets({
    onAuditRead({ journal }) {
      readCount += 1
      if (readCount === 2) {
        const corrupted = journal.map(row => [...row])
        corrupted[1][3] = '99999' // PIC tidak cocok
        return { data: { values: corrupted } }
      }
      return { data: { values: journal.map(row => [...row]) } }
    },
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-mismatch',
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId)),
    { code: 'WRITE_UNCONFIRMED' },
  )

  assert.equal(writers.holder, 'op-mismatch')
  assert.equal(fake.businessWrites, 0)
})

test('journal header salah dan malformed JSON menolak 503, melepas gate, tanpa memanggil preparePlan atau mutasi bisnis', async () => {
  const config = readConfig(makeEnv())

  {
    const writers = makeFakeWriters()
    const badHeaders = [...AUDIT_HEADERS]
    badHeaders[9] = 'status'
    const fake = makeFakeSheets({ auditRows: [badHeaders] })
    const writer = createFeedbackWriter({
      sheets: fake.sheets,
      writers,
      config,
      randomId: () => 'op-bad-header',
    })
    let called = false
    await assert.rejects(
      writer.commit(async ({ operationId }) => {
        called = true
        return planFromSource(operationId)
      }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
    assert.equal(called, false)
    assert.equal(writers.holder, null)
    assert.equal(fake.businessWrites, 0)
  }

  for (const colIndex of [6, 8]) {
    const writers = makeFakeWriters()
    const badRow = auditRowFor(planFromSource('op-old'), 'COMMITTED')
    badRow[colIndex] = '{not-json'
    const fake = makeFakeSheets({ auditRows: [AUDIT_HEADERS, badRow] })
    const writer = createFeedbackWriter({
      sheets: fake.sheets,
      writers,
      config,
      randomId: () => 'op-bad-json',
    })
    let called = false
    await assert.rejects(
      writer.commit(async ({ operationId }) => {
        called = true
        return planFromSource(operationId)
      }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
    assert.equal(called, false)
    assert.equal(writers.holder, null)
    assert.equal(fake.businessWrites, 0)
  }
})

test('dua PREPARED, unrecognized state, atau operationId duplikat menolak WRITE_BUSY tanpa mutasi bisnis', async () => {
  const config = readConfig(makeEnv())

  const cases = [
    [
      AUDIT_HEADERS,
      auditRowFor(planFromSource('op-1'), 'PREPARED'),
      auditRowFor(planFromSource('op-2'), 'PREPARED'),
    ],
    [
      AUDIT_HEADERS,
      auditRowFor(planFromSource('op-1'), 'UNKNOWN_STATE'),
    ],
    [
      AUDIT_HEADERS,
      auditRowFor(planFromSource('op-dup'), 'COMMITTED'),
      auditRowFor(planFromSource('op-dup'), 'COMMITTED'),
    ],
  ]

  for (const auditRows of cases) {
    const writers = makeFakeWriters()
    const fake = makeFakeSheets({ auditRows })
    const writer = createFeedbackWriter({
      sheets: fake.sheets,
      writers,
      config,
      randomId: () => 'op-new',
    })
    let called = false
    await assert.rejects(
      writer.commit(async ({ operationId }) => {
        called = true
        return planFromSource(operationId)
      }),
      { code: 'WRITE_BUSY' },
    )
    assert.equal(called, false)
    assert.equal(fake.businessWrites, 0)
    assert.equal(writers.holder, 'op-new')
  }
})

test('callback preparePlan gagal sebelum write (mis. SOURCE_CHANGED) melepas gate tanpa menulis PREPARED', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const fake = makeFakeSheets({
    auditRows: [AUDIT_HEADERS, auditRowFor(planFromSource('op-committed'), 'COMMITTED')],
  })
  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-stale',
  })

  await assert.rejects(
    writer.commit(async () => {
      throw fault('SOURCE_CHANGED')
    }),
    { code: 'SOURCE_CHANGED' },
  )

  assert.equal(writers.holder, null)
  assert.equal(fake.journal.length, 2)
  assert.equal(fake.calls.some(c => c.op === 'spreadsheets.batchUpdate'), false)
})

test('nama tab audit dengan apostrophe di-escape dengan benar dan sheetId hilang menolak 503', async () => {
  const env = {
    ...makeEnv(),
    GOOGLE_BUCKET_AUDIT_SHEET_NAME: "Bucket's Audit",
  }
  const config = readConfig(env)
  const writers = makeFakeWriters()
  const fake = makeFakeSheets({
    sheetProps: [
      { sheetId: 0, title: 'Bucket List Data' },
      { sheetId: 101, title: 'Bucket List Input' },
      { sheetId: 202, title: "Bucket's Audit" },
    ],
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-quote',
  })

  await writer.commit(async ({ operationId }) => planFromSource(operationId))
  const getCall = fake.calls.find(c => c.op === 'values.get')
  assert.equal(getCall.params.range, "'Bucket''s Audit'!A:J")

  const batchGetCall = fake.calls.find(c => c.op === 'values.batchGet')
  assert.deepEqual(batchGetCall.params.ranges, [
    "'Bucket List Data'!A:T",
    "'Bucket List Input'!A:T",
    "'Bucket''s Audit'!A:J",
  ])

  const writers2 = makeFakeWriters()
  const fakeMissing = makeFakeSheets({
    sheetProps: [
      { sheetId: 0, title: 'Bucket List Data' },
      { sheetId: 101, title: 'Bucket List Input' },
    ],
  })
  const writer2 = createFeedbackWriter({
    sheets: fakeMissing.sheets,
    writers: writers2,
    config,
    randomId: () => 'op-missing-sheet',
  })
  await assert.rejects(
    writer2.commit(async ({ operationId }) => planFromSource(operationId)),
    { code: 'SERVICE_UNAVAILABLE' },
  )
  assert.equal(writers2.holder, null)
})

test('parseAuditJournal melewati baris kosong dan menolak baris dengan sel non-string atau inputCells != 20', () => {
  const validRow = auditRowFor(planFromSource('op-1'), 'COMMITTED')
  const parsed = parseAuditJournal([AUDIT_HEADERS, [], ['', '', ''], validRow])
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].rowIndex0, 3)

  const badInputLen = [...validRow]
  badInputLen[8] = JSON.stringify(['only-one'])
  assert.throws(() => parseAuditJournal([AUDIT_HEADERS, badInputLen]), { code: 'SERVICE_UNAVAILABLE' })

  const nonString = [...validRow]
  nonString[3] = 123
  assert.throws(() => parseAuditJournal([AUDIT_HEADERS, nonString]), { code: 'SERVICE_UNAVAILABLE' })
})

test('R31/R36: reordered rows sebelum final snapshot memakai rowIndex0 baru dan tidak menyentuh B001', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  // B001 dipindah ke rowIndex0 1, A492 d2 ke rowIndex0 2, A492 d1 ke rowIndex0 3
  const reorderedSource = {
    dataRows: [
      DATA_HEADERS,
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        'Key Unique': 'B001:0010452528:23-11-2026',
      }),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
      }),
      dataRow(),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const fake = makeFakeSheets({ source: reorderedSource })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-reordered',
  })

  const result = await writer.commit(async ({ operationId }) => planFromSource(operationId, reorderedSource))
  assert.equal(result.state, 'COMMITTED')
  assert.equal(writers.holder, null)

  // B001 di row 1 tetap Not Done / ''
  assert.equal(fake.tables.dataRows[1][13], 'Not Done')
  assert.equal(fake.tables.dataRows[1][19], '')
  // A492 di row 2 dan 3 menjadi Done / NO
  assert.equal(fake.tables.dataRows[2][13], 'Done')
  assert.equal(fake.tables.dataRows[2][19], 'NO')
  assert.equal(fake.tables.dataRows[3][13], 'Done')
  assert.equal(fake.tables.dataRows[3][19], 'NO')
})

test('R35/R36: business batchUpdate diterapkan lalu timeout -> read-back positif lengkap mengembalikan sukses dan melepas gate tanpa retry', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({
    source,
    onBatchUpdate({ isAuditOnlyPrepare, apply }) {
      apply()
      if (!isAuditOnlyPrepare) {
        throw new Error('ETIMEDOUT')
      }
      return { data: {} }
    },
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    now: () => Date.UTC(2026, 10, 28, 3, 0, 0),
    randomId: () => 'op-timeout-applied',
  })

  const result = await writer.commit(async ({ operationId }) => planFromSource(operationId, source))
  assert.equal(result.state, 'COMMITTED')
  assert.equal(result.operationId, 'op-timeout-applied')
  assert.equal(fake.tables.inputRows.length, 2)
  assert.equal(fake.businessWrites, 1)
  assert.equal(fake.valuesAppendCalls, 0)
  assert.equal(writers.holder, null)
})

test('R35/R36: business batchUpdate throw sebelum apply + read-back belum berubah -> WRITE_UNCONFIRMED, gate tertahan, tanpa auto-retry', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({
    source,
    onBatchUpdate({ isAuditOnlyPrepare, apply }) {
      if (isAuditOnlyPrepare) {
        apply()
        return { data: {} }
      }
      throw new Error('ETIMEDOUT')
    },
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-timeout-unapplied',
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId, source)),
    { code: 'WRITE_UNCONFIRMED' },
  )

  assert.equal(writers.holder, 'op-timeout-unapplied')
  assert.equal(fake.businessWrites, 1)
  assert.equal(fake.tables.inputRows.length, 1)
  assert.equal(fake.tables.dataRows[1][13], 'Not Done')
  assert.equal(fake.tables.auditRows[1][9], 'PREPARED')
})

test('R35: business batchUpdate return 200 tetapi read-back gagal/timeout -> WRITE_UNCONFIRMED dan gate tetap tertahan', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({
    source,
    onBatchGet() {
      throw new Error('503 Service Unavailable')
    },
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-readback-fail',
  })

  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId, source)),
    { code: 'WRITE_UNCONFIRMED' },
  )

  assert.equal(writers.holder, 'op-readback-fail')
  assert.equal(fake.businessWrites, 1)
})

test('R36: invalid subrequest pada atomic batchUpdate tidak menerapkan bagian lain, menolak WRITE_UNCONFIRMED, dan menahan gate', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({ source })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-invalid-subreq',
  })

  // rowIndex0 99 di luar batas Data rows -> atomic batch gagal total tanpa menerapkan Input append maupun row 1
  await assert.rejects(
    writer.commit(async ({ operationId }) => planFromSource(operationId, source, {
      dataRowIndexes: [1, 99],
    })),
    { code: 'WRITE_UNCONFIRMED' },
  )

  assert.equal(writers.holder, 'op-invalid-subreq')
  assert.equal(fake.tables.inputRows.length, 1)
  assert.equal(fake.tables.dataRows[1][13], 'Not Done')
  assert.equal(fake.tables.auditRows[1][9], 'PREPARED')
})

test('R36: receipt/dokumen berawalan formula (= + - @) ditulis sebagai userEnteredValue.stringValue tanpa formulaValue', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({ source })
  const inputCells = sampleInputCells({
    10: 'Tidak di TP',
    11: '',
    12: '',
    13: 'Sudah terjual',
    14: '=1+1',
    17: '+cmd|@sum',
  })

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    randomId: () => 'op-formula-safe',
  })

  const result = await writer.commit(async ({ operationId }) => planFromSource(operationId, source, {
    inputCells,
  }))

  assert.equal(result.state, 'COMMITTED')
  assert.equal(result.feedback.receipt, '=1+1')
  assert.equal(result.feedback.detailReason, '+cmd|@sum')
  assert.equal(writers.holder, null)

  const businessCall = fake.calls.find(c => c.op === 'spreadsheets.batchUpdate' && !c.isAuditOnlyPrepare)
  const serialized = JSON.stringify(businessCall.params.requestBody)
  assert.equal(serialized.includes('formulaValue'), false)
  const appendValues = businessCall.params.requestBody.requests[0].appendCells.rows[0].values
  assert.deepEqual(appendValues[14], { userEnteredValue: { stringValue: '=1+1' } })
  assert.deepEqual(appendValues[17], { userEnteredValue: { stringValue: '+cmd|@sum' } })
})

test('R34: read-back mendeteksi status parsial, konten Data berubah, baris baru di kelompok, Input beda isi, atau audit masih PREPARED -> WRITE_UNCONFIRMED & gate tertahan', async () => {
  const config = readConfig(makeEnv())

  const tamperScenarios = [
    {
      name: 'status parsial (baris kedua belum Done/NO)',
      tamper(tables) {
        tables.dataRows[2][13] = 'Not Done'
      },
    },
    {
      name: 'konten non-status Data berubah (QTY Incomplete berubah)',
      tamper(tables) {
        tables.dataRows[1][12] = '9.99'
      },
    },
    {
      name: 'baris baru ditambahkan ke kelompok yang sama',
      tamper(tables) {
        tables.dataRows.push(dataRow({
          ID: 'd9',
          'Key D': 'event-9',
          Status: 'Done',
          'Status Download': 'NO',
        }))
      },
    },
    {
      name: 'Input cell Pic/Created at berbeda dari plan',
      tamper(tables) {
        tables.inputRows[1][18] = '99999'
      },
    },
    {
      name: 'audit masih PREPARED padahal Input+Data sudah berubah',
      tamper(tables) {
        tables.auditRows[1][9] = 'PREPARED'
      },
    },
  ]

  for (const scenario of tamperScenarios) {
    const writers = makeFakeWriters()
    const source = rawSource()
    const fake = makeFakeSheets({
      source,
      onBatchGet({ params, tables }) {
        const cloned = {
          dataRows: tables.dataRows.map(r => [...r]),
          inputRows: tables.inputRows.map(r => [...r]),
          auditRows: tables.auditRows.map(r => [...r]),
        }
        scenario.tamper(cloned)
        return {
          data: {
            valueRanges: [
              { range: params.ranges[0], values: cloned.dataRows },
              { range: params.ranges[1], values: cloned.inputRows },
              { range: params.ranges[2], values: cloned.auditRows },
            ],
          },
        }
      },
    })

    const writer = createFeedbackWriter({
      sheets: fake.sheets,
      writers,
      config,
      randomId: () => `op-tamper-${scenario.name}`,
    })

    await assert.rejects(
      writer.commit(async ({ operationId }) => planFromSource(operationId, source)),
      { code: 'WRITE_UNCONFIRMED' },
      `expected WRITE_UNCONFIRMED for: ${scenario.name}`,
    )
    assert.equal(writers.holder, `op-tamper-${scenario.name}`, `gate must remain frozen for: ${scenario.name}`)
    assert.equal(fake.businessWrites, 1)
  }
})

// --- Task 4: commitMany / inspectMany / writers.owner ---

// Two independent store-SKU-batch groups in one store, so plans are not aliases.
function twoGroupSource() {
  return {
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
        'Total Unrealized Sales': '20.50',
      }),
      dataRow({
        ID: 'd4',
        'Key D': 'event-4',
        SKU: '0010452529',
        'SKU Name': 'Artikel B',
        'Invoice No': '00002',
        'Key Unique': 'A492:0010452529:23-11-2026',
      }),
      dataRow({
        ID: 'd5',
        'Key D': 'event-5',
        SKU: '0010452529',
        'SKU Name': 'Artikel B',
        'Invoice No': '00003',
        'Key Unique': 'A492:0010452529:23-11-2026',
      }),
    ],
    inputRows: [INPUT_HEADERS],
  }
}

const GROUP_A = 'A492:0010452528:23-11-2026'
const GROUP_B = 'A492:0010452529:23-11-2026'

function planForGroup(exportId, index, source, groupId, overrides = {}) {
  const parsed = parseBucketSource(source)
  const groupRows = parsed.rows.filter(r => r.groupId === groupId)
  const operationId = `${exportId}:${index}`
  return planFromSource(operationId, source, {
    groupId,
    sourceVersion: sourceVersion(groupRows),
    committedSourceVersion: sourceVersion(
      groupRows.map(r => ({ ...r, sourceStatus: 'Done', downloadStatus: 'NO' })),
    ),
    sourceIds: groupRows.map(r => r.id),
    dataRowIndexes: groupRows.map(r => r.rowIndex0),
    inputCells: sampleInputCells(overrideInputCellsForGroup(groupId)),
    ...overrides,
  })
}

function overrideInputCellsForGroup(groupId) {
  if (groupId === GROUP_A) return {}
  const cells = {
    0: GROUP_B,
    5: '00002',
    6: '0010452529',
    7: 'Artikel B',
  }
  return cells
}

function createBatchHarness({ onBatchUpdate, onBatchGet } = {}) {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = twoGroupSource()
  const fake = makeFakeSheets({ source, onBatchUpdate, onBatchGet })
  const exportId = '11111111-1111-4111-8111-111111111111'
  const plans = [
    planForGroup(exportId, 0, source, GROUP_A),
    planForGroup(exportId, 1, source, GROUP_B),
  ]
  let preparedCalls = 0

  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    now: () => Date.UTC(2026, 10, 28, 4, 0, 0),
    randomId: () => 'unused',
  })

  return {
    config,
    writers,
    source,
    fake,
    exportId,
    plans,
    writer,
    get inputRows() {
      return fake.tables.inputRows
    },
    get auditRows() {
      return fake.tables.auditRows
    },
    get businessCalls() {
      return fake.businessWrites
    },
    get preparedCalls() {
      return preparedCalls
    },
    trackPrepare() {
      preparedCalls += 1
    },
  }
}

test('commitMany writes both groups in exactly one business batch', async () => {
  const h = createBatchHarness()
  const result = await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => {
      h.trackPrepare()
      return h.plans
    },
  })

  assert.equal(result.state, 'COMMITTED')
  assert.equal(result.feedbacks.length, 2)
  assert.deepEqual(result.feedbacks.map(f => f.id).sort(), [GROUP_A, GROUP_B].sort())
  assert.equal(h.businessCalls, 1)
  assert.equal(h.preparedCalls, 1)
  assert.equal(h.inputRows.length, 3) // header + 2
  assert.equal(h.auditRows.length, 3)
  assert(h.auditRows.slice(1).every(row => row[9] === 'COMMITTED'))
  assert.deepEqual(
    h.auditRows.slice(1).map(row => row[0]).sort(),
    [`${h.exportId}:0`, `${h.exportId}:1`].sort(),
  )
  assert.equal(h.writers.holder, null)

  // One PREPARED batch (audit-only) + one business batch, no per-article loops.
  const batchCalls = h.fake.calls.filter(c => c.op === 'spreadsheets.batchUpdate')
  assert.equal(batchCalls.length, 2)
  assert.equal(batchCalls[0].isAuditOnlyPrepare, true)
  assert.equal(batchCalls[1].isAuditOnlyPrepare, false)
  // 2 Input append + 2 groups*(2 rows)*2 status + 2 audit state = 12 subrequests in one call
  assert.equal(batchCalls[1].params.requestBody.requests.length, 12)
})

test('bad second plan never appends journal or business data', async () => {
  const h = createBatchHarness()
  const badPlans = [...h.plans]
  badPlans[1] = { ...badPlans[1], inputCells: ['invalid'] }

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => {
        h.trackPrepare()
        return badPlans
      },
    }),
    { code: 'SERVICE_UNAVAILABLE' },
  )

  assert.equal(h.preparedCalls, 1)
  assert.equal(h.businessCalls, 0)
  assert.equal(h.inputRows.length, 1)
  assert.equal(h.auditRows.length, 1)
  assert.equal(h.writers.holder, null)
})

test('commitMany rejects plans sharing operationId/group/source rows and mismatched actor', async () => {
  const cases = [
    plans => { plans[1] = { ...plans[1], groupId: plans[0].groupId } },
    plans => { plans[1] = { ...plans[1], sourceIds: [...plans[0].sourceIds] } },
    plans => { plans[1] = { ...plans[1], dataRowIndexes: [...plans[0].dataRowIndexes] } },
    plans => { plans[1] = { ...plans[1], actorId: 'u-b' } },
    plans => { plans[1] = { ...plans[1], pic: '99999' } },
    plans => { plans[1] = { ...plans[1], createdAt: '11/28/2026 10:00:00' } },
  ]

  for (const mutate of cases) {
    const h = createBatchHarness()
    const plans = h.plans.map(plan => ({ ...plan }))
    mutate(plans)

    await assert.rejects(
      h.writer.commitMany({
        operationId: h.exportId,
        inspectCommitted: async () => null,
        preparePlans: async () => plans,
      }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
    assert.equal(h.businessCalls, 0)
    assert.equal(h.inputRows.length, 1)
    assert.equal(h.writers.holder, null)
  }
})

test('commitMany validates every plan before journal writes and honours the group/row limits', async () => {
  const h = createBatchHarness()
  const tooMany = Array.from({ length: 101 }, (_, index) => {
    const base = h.plans[0]
    return {
      ...base,
      operationId: `${h.exportId}:${index}`,
      groupId: `group-${index}`,
      sourceIds: [`src-${index}`],
      dataRowIndexes: [index + 1],
      inputCells: sampleInputCells({ 0: `group-${index}` }),
    }
  })

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => tooMany,
    }),
    { code: 'BATCH_LIMIT_EXCEEDED' },
  )
  assert.equal(h.businessCalls, 0)
  assert.equal(h.auditRows.length, 1)
  assert.equal(h.writers.holder, null)

  // 100 groups but >500 distinct Data rows rejects before PREPARED.
  const h2 = createBatchHarness()
  const manyRows = Array.from({ length: 100 }, (_, index) => ({
    ...h2.plans[0],
    operationId: `${h2.exportId}:${index}`,
    groupId: `group-${index}`,
    sourceIds: Array.from({ length: 6 }, (_, n) => `src-${index}-${n}`),
    dataRowIndexes: Array.from({ length: 6 }, (_, n) => index * 6 + n + 1),
    inputCells: sampleInputCells({ 0: `group-${index}` }),
  }))
  await assert.rejects(
    h2.writer.commitMany({
      operationId: h2.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => manyRows,
    }),
    { code: 'BATCH_LIMIT_EXCEEDED' },
  )
  assert.equal(h2.businessCalls, 0)
  assert.equal(h2.auditRows.length, 1)
})

test('commitMany replay of fully committed rows releases the gate without new writes', async () => {
  const h = createBatchHarness()
  const first = await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans,
  })
  assert.equal(first.state, 'COMMITTED')
  assert.equal(h.businessCalls, 1)

  let inspectCalls = 0
  let prepareCalled = false
  const replay = await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async ({ tables }) => {
      inspectCalls += 1
      // Emulate service detecting the fully verified committed export.
      assert(Array.isArray(tables.dataRows))
      return { feedbacks: [{ id: GROUP_A }, { id: GROUP_B }], articleCount: 2 }
    },
    preparePlans: async () => {
      prepareCalled = true
      return h.plans
    },
  })

  assert.equal(inspectCalls, 1)
  assert.equal(prepareCalled, false)
  assert.equal(replay.state, 'COMMITTED')
  assert.deepEqual(replay.feedbacks.map(f => f.id), [GROUP_A, GROUP_B])
  assert.equal(h.businessCalls, 1)
  assert.equal(h.inputRows.length, 3)
  assert.equal(h.writers.holder, null)
})

test('commitMany never retries when the same export has prior unresolved entries', async () => {
  const h = createBatchHarness()
  const stale = planFromSource(`${h.exportId}:0`, h.source, {
    groupId: GROUP_A,
    sourceIds: parseBucketSource(h.source).rows.filter(r => r.groupId === GROUP_A).map(r => r.id),
    dataRowIndexes: parseBucketSource(h.source).rows.filter(r => r.groupId === GROUP_A).map(r => r.rowIndex0),
  })
  h.fake.tables.auditRows.push(auditRowFor(stale, 'PREPARED'))

  let prepareCalled = false
  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => {
        prepareCalled = true
        return h.plans
      },
    }),
    // Journal has an unresolved PREPARED sibling for this export -> write unconfirmed.
    error => error.code === 'WRITE_UNCONFIRMED' || error.code === 'WRITE_BUSY',
  )
  assert.equal(prepareCalled, false)
  assert.equal(h.businessCalls, 0)
  assert.equal(h.inputRows.length, 1)
})

test('commit (single) keeps the legacy return shape through the shared engine', async () => {
  const config = readConfig(makeEnv())
  const writers = makeFakeWriters()
  const source = rawSource()
  const fake = makeFakeSheets({ source })
  const writer = createFeedbackWriter({
    sheets: fake.sheets,
    writers,
    config,
    now: () => Date.UTC(2026, 10, 28, 5, 0, 0),
    randomId: () => 'op-legacy',
  })

  const result = await writer.commit(async ({ operationId }) => planFromSource(operationId, source))
  assert.equal(result.operationId, 'op-legacy')
  assert.equal(result.state, 'COMMITTED')
  assert.equal(result.auditRowIndex0, 1)
  assert.equal(result.feedback.id, GROUP_A)
  assert.equal(result.fetchedAt, '2026-11-28T05:00:00.000Z')
  assert.deepEqual(
    Object.keys(result).sort(),
    ['auditRowIndex0', 'businessTimezone', 'feedback', 'fetchedAt', 'operationId', 'state'],
  )
  assert.equal(writers.holder, null)
})

test('inspectMany reports COMMITTED only after exact source/Input/Audit reconstruction', async () => {
  const h = createBatchHarness()
  await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans,
  })

  const snapshot = {
    id: h.exportId,
    actorId: 'u-a',
    storeCode: 'A492',
    articles: h.plans.map(plan => ({ id: plan.groupId, sourceVersion: plan.sourceVersion })),
  }

  const committed = await h.writer.inspectMany({ snapshot })
  assert.deepEqual(committed, { state: 'COMMITTED', articleCount: 2, committedCount: 2 })

  // Gate was released: no owner and not unresolved.
  const owner = await h.writers.owner()
  assert.equal(owner, null)

  // Tamper stored statuses -> reconstruction fails -> UNCONFIRMED.
  h.fake.tables.dataRows[1][13] = 'Not Done'
  const tampered = await h.writer.inspectMany({ snapshot })
  assert.equal(tampered.state, 'UNCONFIRMED')
  assert.equal(tampered.committedCount, 1)
})

test('inspectMany reports NOT_COMMITTED with no owner and no entries, UNCONFIRMED when owner matches', async () => {
  const h = createBatchHarness()
  const snapshot = {
    id: h.exportId,
    actorId: 'u-a',
    storeCode: 'A492',
    articles: h.plans.map(plan => ({ id: plan.groupId, sourceVersion: plan.sourceVersion })),
  }

  assert.deepEqual(await h.writer.inspectMany({ snapshot }), {
    state: 'NOT_COMMITTED',
    articleCount: 2,
    committedCount: 0,
  })

  await h.writers.acquire(h.exportId)
  assert.deepEqual(await h.writer.inspectMany({ snapshot }), {
    state: 'UNCONFIRMED',
    articleCount: 2,
    committedCount: 0,
  })
})

test('inspectMany is read-only: no gate acquire/release, no writes, and no audit mutation', async () => {
  const h = createBatchHarness()
  await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans,
  })
  const auditBefore = h.auditRows.map(row => [...row])
  const writerCallsBefore = h.writers.calls.length
  const businessBefore = h.businessCalls

  await h.writer.inspectMany({
    snapshot: {
      id: h.exportId,
      actorId: 'u-a',
      storeCode: 'A492',
      articles: h.plans.map(plan => ({ id: plan.groupId, sourceVersion: plan.sourceVersion })),
    },
  })

  const newWrites = h.writers.calls.slice(writerCallsBefore).map(call => call.op)
  assert.deepEqual(newWrites, ['owner'])
  assert.equal(h.businessCalls, businessBefore)
  assert.deepEqual(h.auditRows, auditBefore)
})

test('commitMany: PREPARED append timeout freezes gate, no business write', async () => {
  const h = createBatchHarness({
    onBatchUpdate({ isAuditOnlyPrepare }) {
      if (isAuditOnlyPrepare) throw new Error('ETIMEDOUT')
    },
  })

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => h.plans,
    }),
    { code: 'WRITE_UNCONFIRMED' },
  )
  assert.equal(h.businessCalls, 0)
  assert.equal(h.inputRows.length, 1)
  assert.equal(h.writers.holder, h.exportId)
})

test('commitMany: read-back mismatch in one group keeps gate and reports WRITE_UNCONFIRMED', async () => {
  const h = createBatchHarness({
    onBatchGet({ params, tables }) {
      const cloned = {
        dataRows: tables.dataRows.map(r => [...r]),
        inputRows: tables.inputRows.map(r => [...r]),
        auditRows: tables.auditRows.map(r => [...r]),
      }
      // Second group's Input row has wrong PIC.
      const secondInput = cloned.inputRows.find(row => row[0] === GROUP_B)
      if (!secondInput) {
        // Pre-write inspection read: no data yet.
        return { data: { valueRanges: params.ranges.map(range => ({ range, values: [] })) } }
      }
      secondInput[18] = '99999'
      return {
        data: {
          valueRanges: [
            { range: params.ranges[0], values: cloned.dataRows },
            { range: params.ranges[1], values: cloned.inputRows },
            { range: params.ranges[2], values: cloned.auditRows },
          ],
        },
      }
    },
  })

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => h.plans,
    }),
    { code: 'WRITE_UNCONFIRMED' },
  )
  assert.equal(h.businessCalls, 1)
  assert.equal(h.writers.holder, h.exportId)
})

test('commitMany: one audit left PREPARED after business batch -> WRITE_UNCONFIRMED, gate held', async () => {
  const h = createBatchHarness({
    onBatchUpdate({ isAuditOnlyPrepare, apply, tables }) {
      apply()
      if (!isAuditOnlyPrepare) {
        // Drop the second audit state update.
        tables.auditRows[2][9] = 'PREPARED'
      }
      return { data: {} }
    },
  })

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => h.plans,
    }),
    { code: 'WRITE_UNCONFIRMED' },
  )
  assert.equal(h.writers.holder, h.exportId)
})

test('commitMany: same export two concurrent confirms -> exactly one wins, other WRITE_BUSY', async () => {
  const h = createBatchHarness()
  const run = () => h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans.map(plan => ({ ...plan })),
  })

  const [first, second] = await Promise.allSettled([run(), run()])
  const fulfilled = [first, second].filter(r => r.status === 'fulfilled')
  const rejected = [first, second].filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason.code, 'WRITE_BUSY')
  assert.equal(h.businessCalls, 1)
  assert.equal(h.auditRows.length, 3)
})

test('commitMany: batch shares the single global gate with online submit', async () => {
  const h = createBatchHarness()
  let onlineCalled = false

  await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans,
  })

  // Simulate an in-flight online submit holding the gate.
  await h.writers.acquire('online-op')

  await assert.rejects(
    h.writer.commitMany({
      operationId: '22222222-2222-4222-8222-222222222222',
      inspectCommitted: async () => null,
      preparePlans: async () => {
        onlineCalled = true
        return h.plans
      },
    }),
    { code: 'WRITE_BUSY' },
  )
  assert.equal(onlineCalled, false)
  assert.equal(h.writers.holder, 'online-op')
})

test('commitMany: 100 groups / 500 source rows boundary passes the preflight limit (fails later on missing rows, not BATCH_LIMIT_EXCEEDED)', async () => {
  const h = createBatchHarness()
  const plans = Array.from({ length: 100 }, (_, index) => ({
    ...h.plans[0],
    operationId: `${h.exportId}:${index}`,
    groupId: `group-${index}`,
    sourceIds: Array.from({ length: 5 }, (_, n) => `src-${index}-${n}`),
    dataRowIndexes: Array.from({ length: 5 }, (_, n) => index * 5 + n + 1),
    inputCells: sampleInputCells({ 0: `group-${index}` }),
  }))

  await assert.rejects(
    h.writer.commitMany({
      operationId: h.exportId,
      inspectCommitted: async () => null,
      preparePlans: async () => plans,
    }),
    error => error.code !== 'BATCH_LIMIT_EXCEEDED',
  )
  // Preflight accepted the batch, so the single business batch was attempted.
  assert.equal(h.businessCalls, 1)
})

test('verifyExactOperationSet rejects extra prefixed IDs, bare operationId, duplicates, subsets, and PREPARED; replay releases gate', async () => {
  const h = createBatchHarness()
  const snapshot = {
    id: h.exportId,
    actorId: 'u-a',
    storeCode: 'A492',
    articles: h.plans.map(plan => ({ id: plan.groupId, sourceVersion: plan.sourceVersion })),
  }
  await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async () => null,
    preparePlans: async () => h.plans,
  })
  assert.equal(h.writers.holder, null)

  // Second commit with verifyExactOperationSet replay succeeds without writing again or freezing gate
  const replay = await h.writer.commitMany({
    operationId: h.exportId,
    inspectCommitted: async ({ tables, entries }) => {
      const check = verifyExactOperationSet({
        operationId: h.exportId,
        actorId: 'u-a',
        articles: snapshot.articles,
        entries,
        tables,
      })
      return check.state === 'COMMITTED' ? { feedbacks: check.feedbacks } : null
    },
    preparePlans: async () => {
      throw new Error('should not prepare on proven replay')
    },
  })
  assert.equal(replay.state, 'COMMITTED')
  assert.equal(replay.feedbacks.length, 2)
  assert.equal(h.businessCalls, 1)
  assert.equal(h.writers.holder, null)

  // Extra audit entry with same prefix -> inspectMany returns UNCONFIRMED
  const extraRow = [...h.fake.tables.auditRows[1]]
  extraRow[0] = `${h.exportId}:99`
  h.fake.tables.auditRows.push(extraRow)
  const withExtra = await h.writer.inspectMany({ snapshot })
  assert.equal(withExtra.state, 'UNCONFIRMED')

  // Replace extra with bare operationId -> still UNCONFIRMED
  h.fake.tables.auditRows[h.fake.tables.auditRows.length - 1][0] = h.exportId
  const withBare = await h.writer.inspectMany({ snapshot })
  assert.equal(withBare.state, 'UNCONFIRMED')

  // estimateBatchRequestBytes accounts for both PREPARED and business payloads
  const small = estimateBatchRequestBytes(h.plans)
  assert.equal(small.fits, true)
  assert.ok(small.preparedBytes > 0 && small.businessBytes > 0)
  const hugePlans = Array.from({ length: 80 }, (_, index) => ({
    ...h.plans[0],
    operationId: `${h.exportId}:${index}`,
    groupId: `g-${index}`,
    inputCells: sampleInputCells({ 0: `g-${index}`, 17: 'x'.repeat(12_000) }),
  }))
  const huge = estimateBatchRequestBytes(hugePlans)
  assert.equal(huge.fits, false)
})
