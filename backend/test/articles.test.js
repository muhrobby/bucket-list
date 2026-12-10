import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import { createArticleService, parseArticleQuery, sumDecimals } from '../src/articles.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow, rawSource } from './bucket-fixtures.js'

function makeSnapshot(raw) {
  return {
    ...parseBucketSource(raw),
    fetchedAt: '2026-11-27T00:00:00.000Z',
    businessTimezone: 'Asia/Jakarta',
  }
}

test('dua kejadian invoice sama tetap dua, store lain tidak terlihat, tanpa field uang/internal', async () => {
  let loadCalls = 0
  const source = makeSnapshot(rawSource())
  const service = createArticleService({
    loadBucketSource: async () => {
      loadCalls += 1
      return source
    },
  })
  const principal = { storeCode: 'A492' }

  const result = await service.list(principal, parseArticleQuery({}))
  assert.equal(loadCalls, 1)
  assert.equal(result.total, 1)
  assert.deepEqual(result.storeSummary, { total: 1, done: 0, pending: 1, review: 0 })
  assert.equal(result.page, 1)
  assert.equal(result.pageSize, 20)
  assert.equal(result.fetchedAt, '2026-11-27T00:00:00.000Z')
  assert.equal(result.businessTimezone, 'Asia/Jakarta')
  assert.deepEqual(result.batches, ['Batch : 23-11-2026'])
  assert.deepEqual(Object.keys(result.items[0]).sort(), [
    'batch',
    'id',
    'invoiceCount',
    'occurrenceCount',
    'sku',
    'skuName',
    'status',
    'storeCode',
    'storeName',
    'totalQtyIncomplete',
  ])
  assert.equal(result.items[0].invoiceCount, 1)
  assert.equal(result.items[0].occurrenceCount, 2)
  assert.equal(result.items[0].totalQtyIncomplete, '3.75')
  assert.equal(Object.hasOwn(result.items[0], 'totalUnrealizedSales'), false)
  assert.equal(result.items[0].status, 'PENDING')

  const detail = await service.detail(principal, result.items[0].id)
  assert.equal(loadCalls, 2)
  assert.equal(detail.lines.length, 2)
  assert.notEqual(detail.lines[0].id, detail.lines[1].id)
  assert.equal(detail.lines[0].id, 'd1')
  assert.equal(detail.lines[1].id, 'd2')
  assert.deepEqual(Object.keys(detail.lines[0]).sort(), [
    'channel',
    'id',
    'incompleteDate',
    'invoiceDate',
    'invoiceNo',
    'qtyIncomplete',
    'reason',
  ])
  assert.equal(Object.hasOwn(detail.lines[0], 'unrealizedSales'), false)
  assert.equal(Object.hasOwn(detail.lines[0], 'sourceKey'), false)

  await assert.rejects(
    service.detail(principal, 'B001:0010452528:23-11-2026'),
    { code: 'NOT_FOUND', status: 404 },
  )
  assert.equal(loadCalls, 3)
})

test('decimal sum tidak membulatkan float dan menangani skala/kosong', () => {
  assert.equal(sumDecimals(['0.1', '0.2']), '0.3')
  assert.equal(sumDecimals(['0001.20', '2.005']), '3.205')
  assert.equal(sumDecimals(['1.50', '0.50']), '2')
  assert.equal(sumDecimals(['10', '20']), '30')
  assert.equal(sumDecimals([]), '0')
})

test('store A/SKU sama beda batch tidak digabung, urut batch 24 sebelum 23 dan store B tidak masuk batches', async () => {
  const raw = {
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        Batch: 'Batch : 24-11-2026',
        'Key Unique': 'A492:0010452528:24-11-2026',
        'QTY Incomplete': '5',
      }),
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        Batch: 'Batch : 25-11-2026',
        'Key Unique': 'B001:0010452528:25-11-2026',
      }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const service = createArticleService({ loadBucketSource: async () => makeSnapshot(raw) })
  const result = await service.list({ storeCode: 'A492' }, parseArticleQuery({}))

  assert.equal(result.total, 2)
  assert.deepEqual(result.storeSummary, { total: 2, done: 0, pending: 2, review: 0 })
  assert.deepEqual(result.batches, ['Batch : 24-11-2026', 'Batch : 23-11-2026'])
  assert.deepEqual(result.items.map(item => item.id), [
    'A492:0010452528:24-11-2026',
    'A492:0010452528:23-11-2026',
  ])

  const filtered = await service.list({ storeCode: 'A492' }, parseArticleQuery({
    q: 'tidak-cocok', batch: 'Batch : 24-11-2026', page: '2', pageSize: '1',
  }))
  assert.equal(filtered.total, 0)
  assert.deepEqual(filtered.storeSummary, { total: 2, done: 0, pending: 2, review: 0 })

  const storeB = await service.list({ storeCode: 'B001' }, parseArticleQuery({}))
  assert.equal(storeB.total, 1)
  assert.deepEqual(storeB.storeSummary, { total: 1, done: 0, pending: 1, review: 0 })

  const emptyStore = await service.list({ storeCode: 'Z999' }, parseArticleQuery({}))
  assert.equal(emptyStore.total, 0)
  assert.deepEqual(emptyStore.items, [])
  assert.deepEqual(emptyStore.batches, [])
  assert.deepEqual(emptyStore.storeSummary, { total: 0, done: 0, pending: 0, review: 0 })
})

test('invoice berbeda pada d2 dihitung invoiceCount 2 dan occurrenceCount 2', async () => {
  const raw = {
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Invoice No': '00002',
      }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const service = createArticleService({ loadBucketSource: async () => makeSnapshot(raw) })
  const result = await service.list({ storeCode: 'A492' }, parseArticleQuery({}))
  assert.equal(result.items[0].invoiceCount, 2)
  assert.equal(result.items[0].occurrenceCount, 2)
})

test('evaluasi status DONE dan seluruh kasus inkonsistensi REVIEW', async () => {
  const cases = [
    {
      name: 'Input ada, semua Data Done/NO, workStatus Not Done -> DONE',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'NO' }),
        dataRow({ ID: 'd2', 'Key D': 'event-2', Status: 'Done', 'Status Download': 'NO' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Not Done' })],
      expected: 'DONE',
    },
    {
      name: 'Tanpa Input tetapi semua Done/NO -> REVIEW',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'NO' }),
      ],
      input: [],
      expected: 'REVIEW',
    },
    {
      name: 'Input ada tetapi semua Data Not Done/kosong -> REVIEW',
      data: [
        dataRow({ Status: 'Not Done', 'Status Download': '' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Not Done' })],
      expected: 'REVIEW',
    },
    {
      name: 'Mixed Status Download kosong dan NO -> REVIEW',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'NO' }),
        dataRow({ ID: 'd2', 'Key D': 'event-2', Status: 'Done', 'Status Download': '' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Not Done' })],
      expected: 'REVIEW',
    },
    {
      name: 'Unknown Status Download -> REVIEW',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'YES' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Not Done' })],
      expected: 'REVIEW',
    },
    {
      name: 'Input workStatus Done -> REVIEW',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'NO' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Done' })],
      expected: 'REVIEW',
    },
    {
      name: 'Tambah row kosong Download pada kelompok DONE dengan Key D/ID baru -> REVIEW dan semua kejadian tampil',
      data: [
        dataRow({ Status: 'Done', 'Status Download': 'NO' }),
        dataRow({ ID: 'd2', 'Key D': 'event-2', Status: 'Done', 'Status Download': 'NO' }),
        dataRow({ ID: 'd3', 'Key D': 'event-3', Status: 'Not Done', 'Status Download': '' }),
      ],
      input: [inputRow({ 'Status Pengerjaan': 'Not Done' })],
      expected: 'REVIEW',
      expectedOccurrences: 3,
    },
  ]

  for (const scenario of cases) {
    const raw = {
      dataRows: [DATA_HEADERS, ...scenario.data],
      inputRows: [INPUT_HEADERS, ...scenario.input],
    }
    const service = createArticleService({ loadBucketSource: async () => makeSnapshot(raw) })
    const result = await service.list({ storeCode: 'A492' }, parseArticleQuery({}))
    assert.equal(result.items[0].status, scenario.expected, scenario.name)
    if (scenario.expectedOccurrences) {
      assert.equal(result.items[0].occurrenceCount, scenario.expectedOccurrences, scenario.name)
      const detail = await service.detail({ storeCode: 'A492' }, result.items[0].id)
      assert.equal(detail.lines.length, scenario.expectedOccurrences, scenario.name)
    }
  }
})

test('konflik nama SKU/store dalam satu kelompok atau duplikat/mismatch Input ditolak 503', async () => {
  const skuConflict = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ 'SKU Name': 'Artikel A' }),
      dataRow({ ID: 'd2', 'Key D': 'event-2', 'SKU Name': 'Artikel Berbeda' }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const storeNameConflict = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ 'Store Name': 'Toko A' }),
      dataRow({ ID: 'd2', 'Key D': 'event-2', 'Store Name': 'Toko A Cabang' }),
    ],
    inputRows: [INPUT_HEADERS],
  }

  for (const raw of [skuConflict, storeNameConflict]) {
    const service = createArticleService({ loadBucketSource: async () => makeSnapshot(raw) })
    await assert.rejects(
      service.list({ storeCode: 'A492' }, parseArticleQuery({})),
      { code: 'SERVICE_UNAVAILABLE', status: 503 },
    )
  }

  // SKU Name / Store Name kosong atau terisi parsial dalam satu kelompok diperbolehkan
  const partialBlankNames = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ 'SKU Name': '', 'Store Name': '' }),
      dataRow({ ID: 'd2', 'Key D': 'event-2', 'SKU Name': 'Artikel A', 'Store Name': 'Toko A' }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const partialService = createArticleService({ loadBucketSource: async () => makeSnapshot(partialBlankNames) })
  const partialResult = await partialService.list({ storeCode: 'A492' }, parseArticleQuery({}))
  assert.equal(partialResult.items[0].skuName, 'Artikel A')
  assert.equal(partialResult.items[0].storeName, 'Toko A')

  const allBlankNames = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ 'SKU Name': '', 'Store Name': '' }),
    ],
    inputRows: [INPUT_HEADERS],
  }
  const blankService = createArticleService({ loadBucketSource: async () => makeSnapshot(allBlankNames) })
  const blankResult = await blankService.list({ storeCode: 'A492' }, parseArticleQuery({}))
  assert.equal(blankResult.items[0].skuName, '')
  assert.equal(blankResult.items[0].storeName, '')

  const baseSnapshot = makeSnapshot(rawSource())
  const duplicateFeedbackService = createArticleService({
    loadBucketSource: async () => ({
      ...baseSnapshot,
      feedbacks: [
        { id: 'A492:0010452528:23-11-2026', storeCode: 'A492', sku: '0010452528', batch: 'Batch : 23-11-2026', workStatus: 'Not Done' },
        { id: 'A492:0010452528:23-11-2026', storeCode: 'A492', sku: '0010452528', batch: 'Batch : 23-11-2026', workStatus: 'Not Done' },
      ],
    }),
  })
  await assert.rejects(
    duplicateFeedbackService.list({ storeCode: 'A492' }, parseArticleQuery({})),
    { code: 'SERVICE_UNAVAILABLE', status: 503 },
  )

  const mismatchedFeedbackService = createArticleService({
    loadBucketSource: async () => ({
      ...baseSnapshot,
      feedbacks: [
        { id: 'A492:0010452528:23-11-2026', storeCode: 'A492', sku: '9999999999', batch: 'Batch : 23-11-2026', workStatus: 'Not Done' },
      ],
    }),
  })
  await assert.rejects(
    mismatchedFeedbackService.list({ storeCode: 'A492' }, parseArticleQuery({})),
    { code: 'SERVICE_UNAVAILABLE', status: 503 },
  )
})

test('filter q case-insensitive dan nol awal SKU, batch/status filter, page di luar hasil, serta pagination stabil', async () => {
  const raw = {
    dataRows: [
      DATA_HEADERS,
      dataRow({
        ID: 'd1',
        'Key D': 'event-1',
        SKU: '0010452528',
        'SKU Name': 'Kopi Arabika',
        'Key Unique': 'A492:0010452528:23-11-2026',
      }),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        SKU: '002',
        'SKU Name': 'Teh Hijau',
        Status: 'Done',
        'Status Download': 'NO',
        'Key Unique': 'A492:002:23-11-2026',
      }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        id: 'A492:002:23-11-2026',
        SKU: '002',
        'Status Pengerjaan': 'Not Done',
      }),
    ],
  }
  const service = createArticleService({ loadBucketSource: async () => makeSnapshot(raw) })
  const principal = { storeCode: 'A492' }

  // Deterministic string sort: '0010452528' < '002' (not numeric coercion!)
  const page1 = await service.list(principal, parseArticleQuery({ page: '1', pageSize: '1' }))
  const page2 = await service.list(principal, parseArticleQuery({ page: '2', pageSize: '1' }))
  assert.equal(page1.total, 2)
  assert.equal(page1.items.length, 1)
  assert.equal(page1.items[0].sku, '0010452528')
  assert.equal(page2.total, 2)
  assert.equal(page2.items.length, 1)
  assert.equal(page2.items[0].sku, '002')

  // q nama case berbeda
  const byName = await service.list(principal, parseArticleQuery({ q: '  kOpI  ' }))
  assert.equal(byName.total, 1)
  assert.equal(byName.items[0].sku, '0010452528')

  // q SKU dengan nol awal
  const byLeadingZeroSku = await service.list(principal, parseArticleQuery({ q: '00104' }))
  assert.equal(byLeadingZeroSku.total, 1)
  assert.equal(byLeadingZeroSku.items[0].sku, '0010452528')

  // Filter status DONE
  const byStatus = await service.list(principal, parseArticleQuery({ status: 'DONE' }))
  assert.equal(byStatus.total, 1)
  assert.equal(byStatus.items[0].sku, '002')
  assert.deepEqual(byStatus.storeSummary, { total: 2, done: 1, pending: 1, review: 0 })

  // q tidak cocok; batch asing; page melebihi total -> items=[], batches tetap scope A
  const noMatch = await service.list(principal, parseArticleQuery({ q: 'tidak-ada' }))
  assert.equal(noMatch.total, 0)
  assert.deepEqual(noMatch.items, [])
  assert.deepEqual(noMatch.batches, ['Batch : 23-11-2026'])
  assert.deepEqual(noMatch.storeSummary, { total: 2, done: 1, pending: 1, review: 0 })

  const foreignBatch = await service.list(principal, parseArticleQuery({ batch: 'Batch : 01-01-2025' }))
  assert.equal(foreignBatch.total, 0)
  assert.deepEqual(foreignBatch.items, [])
  assert.deepEqual(foreignBatch.batches, ['Batch : 23-11-2026'])

  const outOfRangePage = await service.list(principal, parseArticleQuery({ page: '99', pageSize: '1' }))
  assert.equal(outOfRangePage.total, 2)
  assert.deepEqual(outOfRangePage.items, [])
  assert.deepEqual(outOfRangePage.batches, ['Batch : 23-11-2026'])
})

test('storeSummary menghitung DONE, PENDING, REVIEW lintas batch satu toko dengan satu kali loadBucketSource', async () => {
  let loadCalls = 0
  const raw = {
    dataRows: [
      DATA_HEADERS,
      dataRow({
        ID: 'd1',
        'Key D': 'event-1',
        SKU: '001',
        Batch: 'Batch : 23-11-2026',
        Status: 'Not Done',
        'Status Download': '',
        'Key Unique': 'A492:001:23-11-2026',
      }),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        SKU: '002',
        Batch: 'Batch : 24-11-2026',
        Status: 'Done',
        'Status Download': 'NO',
        'Key Unique': 'A492:002:24-11-2026',
      }),
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        SKU: '003',
        Batch: 'Batch : 24-11-2026',
        Status: 'Done',
        'Status Download': 'NO',
        'Key Unique': 'A492:003:24-11-2026',
      }),
      dataRow({
        ID: 'd4',
        'Key D': 'event-4',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        SKU: '004',
        Batch: 'Batch : 24-11-2026',
        Status: 'Done',
        'Status Download': 'NO',
        'Key Unique': 'B001:004:24-11-2026',
      }),
    ],
    inputRows: [
      INPUT_HEADERS,
      inputRow({
        id: 'A492:002:24-11-2026',
        SKU: '002',
        Batch: 'Batch : 24-11-2026',
        'Status Pengerjaan': 'Not Done',
      }),
    ],
  }
  const service = createArticleService({
    loadBucketSource: async () => {
      loadCalls += 1
      return makeSnapshot(raw)
    },
  })

  const filtered = await service.list(
    { storeCode: 'A492' },
    parseArticleQuery({ batch: 'Batch : 24-11-2026', status: 'DONE' }),
  )
  assert.equal(loadCalls, 1)
  assert.equal(filtered.total, 1)
  assert.deepEqual(filtered.items.map(item => item.sku), ['002'])
  assert.deepEqual(filtered.storeSummary, { total: 3, done: 1, pending: 1, review: 1 })
})

test('parseArticleQuery menolak query ilegal, duplikat, bracket, angka invalid, dan status asing dengan 400', () => {
  const invalidQueries = [
    null,
    [],
    { store: 'B001' },
    { role: 'admin' },
    { unknown: '1' },
    { page: ['1', '2'] },
    { 'q[foo]': 'bar' },
    Object.fromEntries([['q', { foo: 'bar' }]]),
    { page: '0' },
    { page: '-1' },
    { page: '1.5' },
    { page: '1e2' },
    { page: ' 1' },
    { page: '100001' },
    { pageSize: '0' },
    { pageSize: '101' },
    { status: 'UNKNOWN' },
    { q: 'a'.repeat(101) },
    { batch: 'b'.repeat(65) },
  ]

  for (const query of invalidQueries) {
    assert.throws(
      () => parseArticleQuery(query),
      { code: 'INVALID_REQUEST', status: 400 },
      `expected 400 for ${JSON.stringify(query)}`,
    )
  }
})

test('principal tanpa storeCode ditolak 404 dan detail id invalid ditolak 400', async () => {
  let loadCalls = 0
  const service = createArticleService({
    loadBucketSource: async () => {
      loadCalls += 1
      return makeSnapshot(rawSource())
    },
  })

  await assert.rejects(
    service.list({ storeCode: '' }, parseArticleQuery({})),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    service.detail({ storeCode: '' }, 'A492:0010452528:23-11-2026'),
    { code: 'NOT_FOUND', status: 404 },
  )
  await assert.rejects(
    service.detail({ storeCode: 'A492' }, '   '),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  await assert.rejects(
    service.detail({ storeCode: 'A492' }, 'x'.repeat(257)),
    { code: 'INVALID_REQUEST', status: 400 },
  )
  assert.equal(loadCalls, 0)
})

test('detail mengembalikan sourceVersion deterministik tanpa membocorkan rowIndex0, feedback lengkap, atau uang', async () => {
  const principal = { storeCode: 'A492' }
  const groupId = 'A492:0010452528:23-11-2026'

  async function detailFor(raw, fetchedAt = '2026-11-27T00:00:00.000Z') {
    const snapshot = {
      ...parseBucketSource(raw),
      fetchedAt,
      businessTimezone: 'Asia/Jakarta',
    }
    const service = createArticleService({ loadBucketSource: async () => snapshot })
    return service.detail(principal, groupId)
  }

  const baseRaw = rawSource()
  baseRaw.inputRows.push(inputRow({
    'TP Sloc': 'Tidak di TP',
    'Reason Tidak di TP': 'Sudah terjual',
    'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual': '000007',
    Pic: '00123',
  }))

  const baseDetail = await detailFor(baseRaw, '2026-11-27T00:00:00.000Z')
  assert.deepEqual(Object.keys(baseDetail).sort(), [
    'article',
    'businessTimezone',
    'fetchedAt',
    'lines',
    'sourceVersion',
  ])
  assert.match(baseDetail.sourceVersion, /^[a-f0-9]{64}$/)
  assert.equal(
    baseDetail.sourceVersion,
    sourceVersion(parseBucketSource(baseRaw).rows.filter(row => row.storeCode === 'A492')),
  )
  assert.equal(Object.hasOwn(baseDetail, 'feedback'), false)
  assert.equal(Object.hasOwn(baseDetail.article, 'totalUnrealizedSales'), false)
  for (const line of baseDetail.lines) {
    assert.equal(Object.hasOwn(line, 'rowIndex0'), false)
    assert.equal(Object.hasOwn(line, 'unrealizedSales'), false)
  }

  // Ubah store lain dan fetchedAt -> sourceVersion kelompok A tetap
  const otherStoreChanged = rawSource()
  otherStoreChanged.dataRows[3] = dataRow({
    ID: 'd3',
    'Key D': 'event-3',
    'Store Code': 'B001',
    'Store Name': 'Toko B Baru',
    'QTY Incomplete': '99',
    'Key Unique': 'B001:0010452528:23-11-2026',
  })
  const otherDetail = await detailFor(otherStoreChanged, '2026-11-28T12:34:56.000Z')
  assert.equal(otherDetail.sourceVersion, baseDetail.sourceVersion)

  // Tukar urutan fisik baris A -> sourceVersion tetap
  const swapped = rawSource()
  swapped.dataRows = [
    DATA_HEADERS,
    swapped.dataRows[2],
    swapped.dataRows[1],
    swapped.dataRows[3],
  ]
  const swappedDetail = await detailFor(swapped)
  assert.equal(swappedDetail.sourceVersion, baseDetail.sourceVersion)

  // Ubah isi sumber A -> sourceVersion berubah
  const qtyChanged = rawSource()
  qtyChanged.dataRows[1] = dataRow({ 'QTY Incomplete': '4.5' })
  const qtyChangedDetail = await detailFor(qtyChanged)
  assert.notEqual(qtyChangedDetail.sourceVersion, baseDetail.sourceVersion)
})
