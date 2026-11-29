import test from 'node:test'
import assert from 'node:assert/strict'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import { AUDIT_HEADERS, createFeedbackWriter, parseAuditJournal } from '../src/feedback-writer.js'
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
        const isAuditOnlyPrepare = requests.length === 1 && requests[0]?.appendCells?.sheetId === sheetIdMap.audit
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
