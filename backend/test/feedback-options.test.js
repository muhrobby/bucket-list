import test from 'node:test'
import assert from 'node:assert/strict'
import { createFeedbackOptionsLoader, parseFeedbackOptions } from '../src/feedback-options.js'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'

export const optionFixture = () => ({
  tpRows: [
    ['id', 'TP Sloc'],
    ['1', 'Tidak di TP'],
    ['2', '1001 (Barang Rusak/ADF)'],
    ['3', '1009 (Barang Cycle count)'],
    ['4', '1018 (Pesanan Customer)'],
  ],
  reasonRows: [
    ['id', 'Tidak di TP List'],
    ['6', 'Sudah terjual'],
    ['8', 'Sudah di TP sebelumnya'],
    ['16', 'Lainnya'],
    ['2', 'Product ditemukan di gudang'],
  ],
})

test('master labels come from Sheets and expose branch kind', () => {
  const result = parseFeedbackOptions(optionFixture())
  assert.deepEqual(result.tpSlocs[0], { id: '1', label: 'Tidak di TP', kind: 'NOT_TP' })
  assert.deepEqual(result.tpSlocs.map(x => x.kind), ['NOT_TP', 'TP', 'TP', 'TP'])
  assert.deepEqual(result.reasons.map(x => x.kind), ['SOLD', 'PREVIOUS_TP', 'OTHER', 'GENERAL'])
})

test('IDs are preserved from sheet rather than mapped from fixture numbers', () => {
  const result = parseFeedbackOptions({
    tpRows: [
      ['id', 'TP Sloc'],
      ['0099', '1001 (Barang Rusak/ADF)'],
      ['tp-none', 'Tidak di TP'],
    ],
    reasonRows: [
      ['id', 'Tidak di TP List'],
      ['0001', 'Product ditemukan di display dept'],
      ['r-sold', 'Sudah terjual'],
      ['r-prev', 'Sudah di TP sebelumnya'],
      ['r-other', 'Lainnya'],
    ],
  })
  assert.deepEqual(result.tpSlocs, [
    { id: '0099', label: '1001 (Barang Rusak/ADF)', kind: 'TP' },
    { id: 'tp-none', label: 'Tidak di TP', kind: 'NOT_TP' },
  ])
  assert.deepEqual(result.reasons, [
    { id: '0001', label: 'Product ditemukan di display dept', kind: 'GENERAL' },
    { id: 'r-sold', label: 'Sudah terjual', kind: 'SOLD' },
    { id: 'r-prev', label: 'Sudah di TP sebelumnya', kind: 'PREVIOUS_TP' },
    { id: 'r-other', label: 'Lainnya', kind: 'OTHER' },
  ])
})

test('duplicate ID fails closed', () => {
  const raw = optionFixture()
  raw.tpRows.push(['1', '1001 (Barang Rusak/ADF)'])
  assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })

  const rawReason = optionFixture()
  rawReason.reasonRows.push(['6', 'Product Kosong'])
  assert.throws(() => parseFeedbackOptions(rawReason), { code: 'SERVICE_UNAVAILABLE' })
})

test('duplicate label fails closed', () => {
  const rawTp = optionFixture()
  rawTp.tpRows.push(['99', 'Tidak di TP'])
  assert.throws(() => parseFeedbackOptions(rawTp), { code: 'SERVICE_UNAVAILABLE' })

  const rawReason = optionFixture()
  rawReason.reasonRows.push(['99', 'Sudah terjual'])
  assert.throws(() => parseFeedbackOptions(rawReason), { code: 'SERVICE_UNAVAILABLE' })
})

test('wrong header, case mismatch, missing column, or extra nonempty header fails closed', () => {
  for (const tpHeader of [
    ['ID', 'TP Sloc'],
    ['id', 'TP sloc'],
    ['id'],
    ['id', 'TP Sloc', 'Extra'],
  ]) {
    const raw = optionFixture()
    raw.tpRows[0] = tpHeader
    assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })
  }

  for (const reasonHeader of [
    ['ID', 'Tidak di TP List'],
    ['id', 'Tidak di TP list'],
    ['id'],
    ['id', 'Tidak di TP List', 'Extra'],
  ]) {
    const raw = optionFixture()
    raw.reasonRows[0] = reasonHeader
    assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })
  }
})

test('extra nonempty cell or nonstring cell fails closed', () => {
  const extraCol = optionFixture()
  extraCol.tpRows[1] = ['1', 'Tidak di TP', 'unexpected']
  assert.throws(() => parseFeedbackOptions(extraCol), { code: 'SERVICE_UNAVAILABLE' })

  const nonStringId = optionFixture()
  nonStringId.tpRows[1] = [1, 'Tidak di TP']
  assert.throws(() => parseFeedbackOptions(nonStringId), { code: 'SERVICE_UNAVAILABLE' })

  const nonStringLabel = optionFixture()
  nonStringLabel.reasonRows[1] = ['6', 123]
  assert.throws(() => parseFeedbackOptions(nonStringLabel), { code: 'SERVICE_UNAVAILABLE' })
})

test('empty table or blank required field fails closed', () => {
  const emptyTp = optionFixture()
  emptyTp.tpRows = [['id', 'TP Sloc']]
  assert.throws(() => parseFeedbackOptions(emptyTp), { code: 'SERVICE_UNAVAILABLE' })

  const emptyReason = optionFixture()
  emptyReason.reasonRows = [['id', 'Tidak di TP List'], ['', '']]
  assert.throws(() => parseFeedbackOptions(emptyReason), { code: 'SERVICE_UNAVAILABLE' })

  const blankId = optionFixture()
  blankId.tpRows.push(['   ', '1001 (Barang Rusak/ADF)'])
  assert.throws(() => parseFeedbackOptions(blankId), { code: 'SERVICE_UNAVAILABLE' })

  const blankLabel = optionFixture()
  blankLabel.reasonRows.push(['99', '   '])
  assert.throws(() => parseFeedbackOptions(blankLabel), { code: 'SERVICE_UNAVAILABLE' })
})

test('unknown TP label fails closed instead of defaulting to TP', () => {
  const raw = optionFixture()
  raw.tpRows.push(['5', '9999 (Sloc Baru)'])
  assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })
})

test('missing required special reason or TP kind fails closed', () => {
  for (const missingLabel of ['Sudah terjual', 'Sudah di TP sebelumnya', 'Lainnya']) {
    const raw = optionFixture()
    raw.reasonRows = raw.reasonRows.filter(row => row[1] !== missingLabel)
    assert.throws(() => parseFeedbackOptions(raw), { code: 'SERVICE_UNAVAILABLE' })
  }

  const missingNotTp = optionFixture()
  missingNotTp.tpRows = missingNotTp.tpRows.filter(row => row[1] !== 'Tidak di TP')
  assert.throws(() => parseFeedbackOptions(missingNotTp), { code: 'SERVICE_UNAVAILABLE' })

  const missingTp = optionFixture()
  missingTp.tpRows = [['id', 'TP Sloc'], ['1', 'Tidak di TP']]
  assert.throws(() => parseFeedbackOptions(missingTp), { code: 'SERVICE_UNAVAILABLE' })
})

test('empty rows are skipped cleanly', () => {
  const raw = optionFixture()
  raw.tpRows.splice(2, 0, [], ['', ''], [undefined, null])
  raw.reasonRows.splice(1, 0, ['', ''])
  const result = parseFeedbackOptions(raw)
  assert.equal(result.tpSlocs.length, 4)
  assert.equal(result.reasons.length, 4)
})

test('loader reads both masters via single batchGet with escaped apostrophe, fixed now, no cache, and no writes', async () => {
  const fixture = optionFixture()
  const calls = []
  let writeCalled = false

  const fakeSheets = {
    spreadsheets: {
      batchUpdate() {
        writeCalled = true
        throw new Error('write must not be called')
      },
      values: {
        update() {
          writeCalled = true
          throw new Error('write must not be called')
        },
        append() {
          writeCalled = true
          throw new Error('write must not be called')
        },
        batchUpdate() {
          writeCalled = true
          throw new Error('write must not be called')
        },
        async batchGet(params, options) {
          calls.push({ params, options })
          return {
            data: {
              valueRanges: [
                { values: fixture.tpRows },
                { values: fixture.reasonRows },
              ],
            },
          }
        },
      },
    },
  }

  const config = readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_TP_SHEET_NAME: "Bucket's Hasil TP",
    GOOGLE_BUCKET_REASON_SHEET_NAME: "Reason's Tidak di TP",
  })

  const fixedNow = Date.parse('2026-11-28T11:22:33.000Z')
  const loadFeedbackOptions = createFeedbackOptionsLoader({
    sheets: fakeSheets,
    config,
    now: () => fixedNow,
  })

  const first = await loadFeedbackOptions()
  const second = await loadFeedbackOptions()

  assert.equal(writeCalled, false)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], {
    params: {
      spreadsheetId: 'dummy-bucket',
      ranges: ["'Bucket''s Hasil TP'!A:B", "'Reason''s Tidak di TP'!A:B"],
      valueRenderOption: 'FORMATTED_VALUE',
      majorDimension: 'ROWS',
    },
    options: { timeout: 10000 },
  })
  assert.equal(first.fetchedAt, '2026-11-28T11:22:33.000Z')
  assert.equal(first.businessTimezone, 'Asia/Jakarta')
  assert.deepEqual(first.tpSlocs, second.tpSlocs)
  assert.deepEqual(first.reasons, second.reasons)
})

test('loader sanitizes upstream errors and malformed valueRanges to SERVICE_UNAVAILABLE', async () => {
  const config = readConfig(makeEnv())

  const throwingLoader = createFeedbackOptionsLoader({
    sheets: {
      spreadsheets: {
        values: {
          async batchGet() {
            throw new Error('secret-upstream-token-leak')
          },
        },
      },
    },
    config,
  })

  await assert.rejects(
    () => throwingLoader(),
    error => error.code === 'SERVICE_UNAVAILABLE'
      && error.status === 503
      && !error.message.includes('secret-upstream-token-leak'),
  )

  const shortRangesLoader = createFeedbackOptionsLoader({
    sheets: {
      spreadsheets: {
        values: {
          async batchGet() {
            return { data: { valueRanges: [{ values: [['id', 'TP Sloc']] }] } }
          },
        },
      },
    },
    config,
  })

  await assert.rejects(() => shortRangesLoader(), { code: 'SERVICE_UNAVAILABLE', status: 503 })
})
