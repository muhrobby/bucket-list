import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBucketSource, createBucketLoader, sourceVersion } from '../src/bucket-source.js'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow, rawSource } from './bucket-fixtures.js'

const config = readConfig(makeEnv())

function makeSheetsFake(raw, { error = null, response = null } = {}) {
  const calls = { batchGet: [], writes: [], thisBound: [] }
  const values = {
    async batchGet(params, options) {
      calls.thisBound.push(this === values)
      calls.batchGet.push({ params, options })
      if (error) throw error
      if (response) return response
      return {
        data: {
          valueRanges: [
            { values: raw.dataRows },
            { values: raw.inputRows },
          ],
        },
      }
    },
    async append() { calls.writes.push('append') },
    async update() { calls.writes.push('update') },
    async clear() { calls.writes.push('clear') },
    async batchUpdate() { calls.writes.push('batchUpdate') },
  }
  return { sheets: { spreadsheets: { values } }, calls }
}

test('parser mempertahankan kejadian, timestamp dan nol awal tanpa membawa nilai uang', () => {
  const result = parseBucketSource(rawSource())
  assert.equal(result.rows.length, 3)
  assert.equal(result.rows[0].sku, '0010452528')
  assert.equal(result.rows[0].invoiceNo, '00001')
  assert.equal(result.rows[1].incompleteDate, '6/20/2024 12:24:00')
  assert.equal(result.rows[0].qtyIncomplete, '1.25')
  assert.equal('unrealizedSales' in result.rows[0], false)
  assert.deepEqual(result.feedbacks, [])
})

test('header hilang/tertukar dan duplikat identitas ditolak', () => {
  const raw = rawSource()
  raw.dataRows[0] = [...DATA_HEADERS].reverse()
  assert.throws(() => parseBucketSource(raw), { code: 'SERVICE_UNAVAILABLE' })

  const duplicate = rawSource()
  duplicate.dataRows.push(dataRow())
  assert.throws(() => parseBucketSource(duplicate), { code: 'SERVICE_UNAVAILABLE' })
})

test('loader membaca Data dan Input secara read-only dengan range A:T, timeout, dan fetchedAt setelah read', async () => {
  const raw = rawSource()
  raw.inputRows.push(inputRow())
  const { sheets, calls } = makeSheetsFake(raw)
  let nowCalledAfterRead = false
  const loadBucketSource = createBucketLoader({
    sheets,
    config,
    now: () => {
      nowCalledAfterRead = calls.batchGet.length === 1
      return 1800000000000
    },
  })

  const result = await loadBucketSource()

  assert.equal(calls.batchGet.length, 1)
  assert.deepEqual(calls.thisBound, [true])
  assert.deepEqual(calls.batchGet[0].params, {
    spreadsheetId: config.bucketSpreadsheetId,
    ranges: ["'Bucket List Data'!A:T", "'Bucket List Input'!A:T"],
    valueRenderOption: 'FORMATTED_VALUE',
    majorDimension: 'ROWS',
  })
  assert.notEqual(calls.batchGet[0].params.spreadsheetId, config.authSpreadsheetId)
  assert.deepEqual(calls.batchGet[0].options, { timeout: config.upstreamTimeoutMs })
  assert.deepEqual(calls.writes, [])
  assert.equal(nowCalledAfterRead, true)
  assert.equal(result.fetchedAt, new Date(1800000000000).toISOString())
  assert.equal(result.businessTimezone, 'Asia/Jakarta')
  assert.equal(result.rows.length, 3)
  assert.equal(result.feedbacks.length, 1)
})

test('loader meng-escape apostrophe pada nama tab dan membaca ulang tanpa cache', async () => {
  const raw = rawSource()
  const { sheets, calls } = makeSheetsFake(raw)
  const customConfig = readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_DATA_SHEET_NAME: "Bucket's Data",
    GOOGLE_BUCKET_INPUT_SHEET_NAME: "Bucket's Input",
  })
  const loadBucketSource = createBucketLoader({ sheets, config: customConfig })

  const first = await loadBucketSource()
  raw.inputRows.push(inputRow())
  const second = await loadBucketSource()

  assert.deepEqual(calls.batchGet[0].params.ranges, [
    "'Bucket''s Data'!A:T",
    "'Bucket''s Input'!A:T",
  ])
  assert.equal(calls.batchGet.length, 2)
  assert.equal(first.feedbacks.length, 0)
  assert.equal(second.feedbacks.length, 1)
})

test('loader menolak response tidak lengkap dan menyamarkan error upstream sebagai 503', async () => {
  assert.throws(() => createBucketLoader({ sheets: {}, config }), { code: 'SERVICE_UNAVAILABLE' })

  for (const response of [
    {},
    { data: {} },
    { data: { valueRanges: [] } },
    { data: { valueRanges: [{ values: rawSource().dataRows }] } },
    { data: { valueRanges: [{ values: rawSource().dataRows }, { values: [] }] } },
    { data: { valueRanges: [{ values: [] }, { values: [INPUT_HEADERS] }] } },
    { data: { valueRanges: [{}, { values: [INPUT_HEADERS] }] } },
  ]) {
    const { sheets } = makeSheetsFake(rawSource(), { response })
    const loadBucketSource = createBucketLoader({ sheets, config })
    await assert.rejects(loadBucketSource(), { code: 'SERVICE_UNAVAILABLE' })
  }

  const { sheets } = makeSheetsFake(rawSource(), { error: new Error('secret-upstream-marker') })
  const loadBucketSource = createBucketLoader({ sheets, config })
  await assert.rejects(
    loadBucketSource(),
    error => error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-upstream-marker'),
  )
})

test('parser menolak header kurang, ekstra nonkosong, duplikat, atau struktur non-array', () => {
  for (const invalid of [
    null,
    'raw',
    { dataRows: [], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS], inputRows: [] },
    { dataRows: [DATA_HEADERS.slice(0, 19)], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS], inputRows: [INPUT_HEADERS.slice(0, 19)] },
    { dataRows: [[...DATA_HEADERS, 'Extra']], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS], inputRows: [[...INPUT_HEADERS, 'Extra']] },
    { dataRows: [[...DATA_HEADERS.slice(0, 19), 'ID']], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS, 'not-an-array'], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS], inputRows: [INPUT_HEADERS, 'not-an-array'] },
    { dataRows: [DATA_HEADERS, [...dataRow(), 'extra-cell']], inputRows: [INPUT_HEADERS] },
    { dataRows: [DATA_HEADERS], inputRows: [INPUT_HEADERS, [...inputRow(), 'extra-cell']] },
  ]) {
    assert.throws(() => parseBucketSource(invalid), { code: 'SERVICE_UNAVAILABLE' })
  }
})

test('parser menolak QTY Incomplete berseparator, nol, negatif, atau notasi ilmiah', () => {
  for (const qty of ['', '   ', '0', '0.0', '0.00', '-1', '1,000', '1.000,50', ' 1', '1e2', '.5', '1.', 'abc']) {
    const raw = { dataRows: [DATA_HEADERS, dataRow({ 'QTY Incomplete': qty })], inputRows: [INPUT_HEADERS] }
    assert.throws(() => parseBucketSource(raw), { code: 'SERVICE_UNAVAILABLE' })
  }

  for (const qty of ['1', '0.25', '10.05', '001.50']) {
    const raw = { dataRows: [DATA_HEADERS, dataRow({ 'QTY Incomplete': qty })], inputRows: [INPUT_HEADERS] }
    const parsed = parseBucketSource(raw)
    assert.equal(parsed.rows[0].qtyIncomplete, qty)
  }
})

test('parser tidak membawa Total Unrealized Sales dan tetap valid meski berisi teks non-desimal', () => {
  const raw = {
    dataRows: [DATA_HEADERS, dataRow({ 'Total Unrealized Sales': 'Rp 1.000,00' })],
    inputRows: [INPUT_HEADERS],
  }
  const parsed = parseBucketSource(raw)
  assert.equal(parsed.rows.length, 1)
  assert.equal('unrealizedSales' in parsed.rows[0], false)
})

test('parser menolak tanggal invalid/ambigu dan batch tidak valid', () => {
  for (const badDate of [
    '2/31/2024 10:00:00',
    '2/29/2023 10:00:00',
    '13/01/2024 10:00:00',
    '0/10/2024 10:00:00',
    '6/20/2024 24:00:00',
    '6/20/2024 25:00:00',
    '6/20/2024 10:60:00',
    '6/20/2024 10:00:60',
    '2024-06-20 10:00:00',
    '6/20/2024',
  ]) {
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS, dataRow({ 'Incomplete Date': badDate })], inputRows: [INPUT_HEADERS] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS, dataRow({ 'Invoice Date': badDate })], inputRows: [INPUT_HEADERS] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
  }

  const leap = parseBucketSource({
    dataRows: [DATA_HEADERS, dataRow({ 'Incomplete Date': '2/29/2024 0:00:00', 'Invoice Date': '12/31/2026 23:59:59' })],
    inputRows: [INPUT_HEADERS],
  })
  assert.equal(leap.rows[0].incompleteDate, '2/29/2024 0:00:00')
  assert.equal(leap.rows[0].invoiceDate, '12/31/2026 23:59:59')

  for (const badBatch of [
    'Batch : 31-02-2026',
    'Batch : 29-02-2023',
    'Batch : 23/11/2026',
    'Batch: 23-11-2026',
    '23-11-2026',
    'Batch : 1-11-2026',
  ]) {
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS, dataRow({ Batch: badBatch })], inputRows: [INPUT_HEADERS] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS], inputRows: [INPUT_HEADERS, inputRow({ Batch: badBatch })] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
  }
})

test('parser menolak sel non-string, field wajib kosong, duplikat Key D/Input id, dan mismatch group key', () => {
  // Non-string SKU / Invoice No / Qty
  for (const overrides of [{ SKU: 10452528 }, { 'Invoice No': 1 }, { 'QTY Incomplete': 2 }]) {
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS, dataRow(overrides)], inputRows: [INPUT_HEADERS] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
  }

  // Required blank on Data
  for (const field of ['ID', 'Store Code', 'Invoice No', 'SKU', 'Key Unique', 'Key D']) {
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS, dataRow({ [field]: '   ' })], inputRows: [INPUT_HEADERS] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
  }

  // Required blank on Input
  for (const field of ['id', 'Store', 'SKU']) {
    assert.throws(
      () => parseBucketSource({ dataRows: [DATA_HEADERS], inputRows: [INPUT_HEADERS, inputRow({ [field]: '  ' })] }),
      { code: 'SERVICE_UNAVAILABLE' },
    )
  }

  // Duplicate Key D with distinct ID
  assert.throws(
    () => parseBucketSource({
      dataRows: [DATA_HEADERS, dataRow({ ID: 'd1', 'Key D': 'event-1' }), dataRow({ ID: 'd2', 'Key D': 'event-1' })],
      inputRows: [INPUT_HEADERS],
    }),
    { code: 'SERVICE_UNAVAILABLE' },
  )

  // Duplicate Input id
  assert.throws(
    () => parseBucketSource({
      dataRows: [DATA_HEADERS],
      inputRows: [INPUT_HEADERS, inputRow(), inputRow()],
    }),
    { code: 'SERVICE_UNAVAILABLE' },
  )

  // Mismatch group key on Data and Input
  assert.throws(
    () => parseBucketSource({
      dataRows: [DATA_HEADERS, dataRow({ 'Key Unique': 'A492:0010452528:24-11-2026' })],
      inputRows: [INPUT_HEADERS],
    }),
    { code: 'SERVICE_UNAVAILABLE' },
  )
  assert.throws(
    () => parseBucketSource({
      dataRows: [DATA_HEADERS],
      inputRows: [INPUT_HEADERS, inputRow({ id: 'A492:0010452528:24-11-2026' })],
    }),
    { code: 'SERVICE_UNAVAILABLE' },
  )
})

test('parser mengabaikan baris kosong, menormalisasi trailing empty Status Download, dan menerima SKU Name/Store Name/Reason/Channel/Status kosong', () => {
  const shortRow = dataRow({ 'SKU Name': '', 'Store Name': '', Channel: '', Reason: '', Status: 'UnknownStatus' }).slice(0, 19)
  const raw = {
    dataRows: [
      DATA_HEADERS,
      [],
      ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
      [null, undefined, ''],
      shortRow,
    ],
    inputRows: [
      INPUT_HEADERS,
      [],
      inputRow({ 'Status Pengerjaan': '' }).slice(0, 7),
    ],
  }

  const parsed = parseBucketSource(raw)
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.rows[0].skuName, '')
  assert.equal(parsed.rows[0].storeName, '')
  assert.equal(parsed.rows[0].downloadStatus, '')
  assert.equal(parsed.rows[0].channel, '')
  assert.equal(parsed.rows[0].reason, '')
  assert.equal(parsed.rows[0].sourceStatus, 'UnknownStatus')
  assert.equal(parsed.feedbacks.length, 1)
  assert.equal(parsed.feedbacks[0].workStatus, '')

  // Whitespace-only row must NOT be skipped
  assert.throws(
    () => parseBucketSource({ dataRows: [DATA_HEADERS, ['   ']], inputRows: [INPUT_HEADERS] }),
    { code: 'SERVICE_UNAVAILABLE' },
  )
})

test('parser mempertahankan seluruh field feedback legacy termasuk field TP pada Tidak di TP dan rowIndex0 fisik', () => {
  const raw = {
    dataRows: [
      DATA_HEADERS,
      [],
      dataRow(),
      dataRow({ ID: 'd2', 'Key D': 'event-2' }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        'TP Sloc': 'Tidak di TP',
        'Qty TP': '5',
        'No. Article Document': '000012',
        'Reason Tidak di TP': 'Sudah terjual',
        'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
        'Sudah di TP Sebelumnya kemana?': '1001 Legacy',
        'Silahkan input nomor Article Dokumen TP': '000099',
        'Detail Reason': 'Catatan legacy',
        Pic: '00123',
        'Created at': '11/28/2026 9:00:00',
      }),
    ],
  }

  const parsed = parseBucketSource(raw)
  assert.equal(parsed.rows[0].rowIndex0, 2)
  assert.equal(parsed.rows[1].rowIndex0, 3)
  assert.deepEqual(parsed.feedbacks[0], {
    id: 'A492:0010452528:23-11-2026',
    batch: 'Batch : 23-11-2026',
    workStatus: 'Not Done',
    storeCode: 'A492',
    sku: '0010452528',
    tpSloc: 'Tidak di TP',
    qtyTp: '5',
    articleDocument: '000012',
    reasonNotTp: 'Sudah terjual',
    receipt: '000007',
    previousDestination: '1001 Legacy',
    previousDocument: '000099',
    detailReason: 'Catatan legacy',
    pic: '00123',
    createdAt: '11/28/2026 9:00:00',
  })
})

test('sourceVersion berubah saat data sumber berubah dan tetap stabil saat urutan fisik ditukar', () => {
  const baseRaw = rawSource()
  const baseParsed = parseBucketSource(baseRaw)
  const baseGroup = baseParsed.rows.filter(row => row.storeCode === 'A492')
  const baseVersion = sourceVersion(baseGroup)

  assert.match(baseVersion, /^[a-f0-9]{64}$/)
  assert.deepEqual(baseGroup.map(row => row.rowIndex0), [1, 2])

  // Tukar urutan fisik saja -> version sama, rowIndex0 berubah
  const swappedRaw = {
    dataRows: [
      DATA_HEADERS,
      baseRaw.dataRows[2],
      baseRaw.dataRows[1],
      baseRaw.dataRows[3],
    ],
    inputRows: [INPUT_HEADERS],
  }
  const swappedGroup = parseBucketSource(swappedRaw).rows.filter(row => row.storeCode === 'A492')
  assert.equal(sourceVersion(swappedGroup), baseVersion)
  assert.deepEqual(
    swappedGroup.map(row => [row.id, row.rowIndex0]),
    [['d2', 1], ['d1', 2]],
  )

  // Mutasi field sumber kelompok A mengubah version
  const mutations = [
    { 'QTY Incomplete': '9.25' },
    { Reason: 'Alasan berbeda' },
    { 'Invoice No': '00009' },
    { 'Key D': 'event-1-changed' },
    { Status: 'Done' },
    { 'Status Download': 'NO' },
  ]
  for (const override of mutations) {
    const mutated = rawSource()
    mutated.dataRows[1] = dataRow(override)
    const group = parseBucketSource(mutated).rows.filter(row => row.storeCode === 'A492')
    assert.notEqual(sourceVersion(group), baseVersion, `expected version change for ${JSON.stringify(override)}`)
  }

  // Tambah ID baru ke kelompok A -> version berubah
  const added = rawSource()
  added.dataRows.push(dataRow({ ID: 'd4', 'Key D': 'event-4' }))
  const addedGroup = parseBucketSource(added).rows.filter(row => row.storeCode === 'A492')
  assert.notEqual(sourceVersion(addedGroup), baseVersion)

  // Hapus satu ID dari kelompok A -> version berubah
  const removed = rawSource()
  removed.dataRows.splice(2, 1)
  const removedGroup = parseBucketSource(removed).rows.filter(row => row.storeCode === 'A492')
  assert.notEqual(sourceVersion(removedGroup), baseVersion)
})
