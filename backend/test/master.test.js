import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMaster, createMasterLoader } from '../src/master.js'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'

const config = readConfig(makeEnv())

function rawMaster(overrides = {}) {
  return {
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492'],
      ['u-b', '00123', 'PIC B', 'other', 'r-store', 'B001'],
    ],
    roleRows: [
      ['id', 'roles'],
      ['r-store', 'Store'],
      ['r-admin', 'Admin'],
    ],
    storeRows: [
      ['site', 'site_name'],
      ['A492', 'Toko A'],
      ['B001', 'Toko B'],
    ],
    ...overrides,
  }
}

function assertInvalid(raw) {
  assert.throws(() => parseMaster(raw, config), { code: 'SERVICE_UNAVAILABLE' })
}

function makeSheetsFake(raw, { error = null, response = null } = {}) {
  const calls = { batchGet: [], writes: [] }
  const spreadsheets = {
    values: {
      async batchGet(params, options) {
        calls.batchGet.push({ params, options })
        if (error) throw error
        if (response) return response
        return {
          data: {
            valueRanges: [
              { values: raw.userRows },
              { values: raw.roleRows },
              { values: raw.storeRows },
            ],
          },
        }
      },
      async append() { calls.writes.push('append') },
      async update() { calls.writes.push('update') },
      async clear() { calls.writes.push('clear') },
      async batchUpdate() { calls.writes.push('batchUpdate') },
    },
  }
  return { sheets: { spreadsheets }, calls }
}

test('parser mempertahankan teks sumber dan memetakan site sebagai ID/kode toko', () => {
  const parsed = parseMaster(rawMaster(), config)

  assert.equal(parsed.accounts[0].id, 'u-a')
  assert.equal(parsed.accounts[0].nik, '00123')
  assert.equal(parsed.accounts[0].name, 'PIC A')
  assert.equal(parsed.accounts[0].password, ' pass ')
  assert.equal(parsed.accounts[0].roleId, 'r-store')
  assert.equal(parsed.accounts[0].storeId, 'A492')
  assert.equal(parsed.stores.get('A492').code, 'A492')
  assert.equal(parsed.stores.get('A492').name, 'Toko A')
  assert.deepEqual([...parsed.roleIds].sort(), ['r-admin', 'r-store'])
})

test('NIK sama dengan ID berbeda dibolehkan', () => {
  const parsed = parseMaster(rawMaster(), config)
  assert.equal(parsed.accounts.filter(account => account.nik === '00123').length, 2)
})

test('header wajib harus ada tepat satu, case-sensitive dan tanpa normalisasi', () => {
  assertInvalid(rawMaster({ userRows: [['id', 'user', 'Nama', 'role_id', 'store'], ['u-a', '00123', 'PIC A', 'r-store', 'A492']] }))
  assertInvalid(rawMaster({ userRows: [['id', 'user', 'Nama', 'password', 'role_id', 'store', 'password'], ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492', 'x']] }))
  assertInvalid(rawMaster({ userRows: [['id', 'User', 'Nama', 'password', 'role_id', 'store'], ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492']] }))
  assertInvalid(rawMaster({ userRows: [[' id', 'user', 'Nama', 'password', 'role_id', 'store'], ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492']] }))
  assertInvalid(rawMaster({ roleRows: [['id'], ['r-store']] }))
  assertInvalid(rawMaster({ storeRows: [['site'], ['A492']] }))
})

test('kolom tambahan pada header tidak mengganggu parser', () => {
  const parsed = parseMaster(rawMaster({
    userRows: [
      ['uid', 'id', 'user', 'Nama', 'password', 'role_id', 'store', 'created_at'],
      ['ignored', 'u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492', '2026-01-01'],
      ['ignored', 'u-b', '00123', 'PIC B', 'other', 'r-store', 'B001', '2026-01-01'],
    ],
  }), config)
  assert.equal(parsed.accounts.length, 2)
})

test('ID akun, role, dan site duplikat ditolak', () => {
  assertInvalid(rawMaster({
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492'],
      ['u-a', '00124', 'PIC B', 'other', 'r-store', 'B001'],
    ],
  }))
  assertInvalid(rawMaster({
    roleRows: [['id', 'roles'], ['r-store', 'Store'], ['r-store', 'Store duplicate']],
  }))
  assertInvalid(rawMaster({
    storeRows: [['site', 'site_name'], ['A492', 'Toko A'], ['A492', 'Toko A duplicate']],
  }))
})

test('field wajib kosong atau whitespace-only ditolak', () => {
  const row = ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492']
  for (const index of [0, 1, 2, 3, 4]) {
    for (const value of ['', '   ']) {
      const userRows = [
        ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
        [...row],
      ]
      userRows[1][index] = value
      assertInvalid(rawMaster({ userRows }))
    }
  }
  assertInvalid(rawMaster({ roleRows: [['id', 'roles'], ['r-store', '']] }))
  assertInvalid(rawMaster({ storeRows: [['site', 'site_name'], ['A492', '']] }))
})

test('row pendek diisi string kosong lalu ditolak, row kosong diabaikan', () => {
  assertInvalid(rawMaster({
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['u-a', '00123'],
    ],
  }))

  const parsed = parseMaster(rawMaster({
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['', '', '', '', '', ''],
      [],
      ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492'],
    ],
  }), config)
  assert.equal(parsed.accounts.length, 1)
})

test('nilai sel non-string ditolak tanpa konversi angka', () => {
  assertInvalid(rawMaster({
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['u-a', 123, 'PIC A', ' pass ', 'r-store', 'A492'],
    ],
  }))
})

test('referensi role atau store yang tidak cocok pada baris user lain tidak memblokir parseMaster (divalidasi per-user saat login)', () => {
  const parsed = parseMaster(rawMaster({
    userRows: [
      ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
      ['u-a', '00123', 'PIC A', ' pass ', 'r-store', 'A492'],
      ['u-missing-role', '00991', 'No Role', 'x', 'r-missing', 'A492'],
      ['u-missing-store', '00992', 'No Store', 'y', 'r-store', 'Z999'],
      ['u-empty-store', '00993', 'Empty Store', 'z', 'r-store', ''],
    ],
  }), config)
  assert.equal(parsed.accounts.length, 4)
  assert.equal(parsed.stores.has('A492'), true)
  assert.equal(parsed.stores.has('Z999'), false)
  assert.equal(parsed.stores.has(''), false)
})

test('struktur mentah tidak valid ditolak', () => {
  assertInvalid({ userRows: [], roleRows: [], storeRows: [] })
  assertInvalid({ userRows: null, roleRows: rawMaster().roleRows, storeRows: rawMaster().storeRows })
  assertInvalid({ userRows: [null], roleRows: rawMaster().roleRows, storeRows: rawMaster().storeRows })
})

test('adapter membaca tiga tab dengan args yang benar dan tanpa write', async () => {
  const raw = rawMaster()
  const { sheets, calls } = makeSheetsFake(raw)
  const loadMaster = createMasterLoader({ sheets, config })

  const parsed = await loadMaster()

  assert.equal(calls.batchGet.length, 1)
  assert.deepEqual(calls.batchGet[0].params, {
    spreadsheetId: config.authSpreadsheetId,
    ranges: ["'user'!A:ZZ", "'role'!A:ZZ", "'store'!A:ZZ"],
    valueRenderOption: 'FORMATTED_VALUE',
  })
  assert.deepEqual(calls.batchGet[0].options, { timeout: config.upstreamTimeoutMs })
  assert.deepEqual(calls.writes, [])
  assert.equal(parsed.accounts[0].nik, '00123')
  assert.equal(parsed.stores.get('A492').name, 'Toko A')
})

test('adapter membaca master terbaru setiap request tanpa cache', async () => {
  const raw = rawMaster()
  const { sheets, calls } = makeSheetsFake(raw)
  const loadMaster = createMasterLoader({ sheets, config })

  await loadMaster()
  raw.userRows[1][1] = '00777'
  const second = await loadMaster()

  assert.equal(calls.batchGet.length, 2)
  assert.equal(second.accounts[0].nik, '00777')
})

test('adapter meng-escape nama tab dengan apostrophe', async () => {
  const raw = rawMaster()
  const { sheets, calls } = makeSheetsFake(raw)
  const customConfig = readConfig({ ...makeEnv(), GOOGLE_USER_SHEET_NAME: "user's" })
  const loadMaster = createMasterLoader({ sheets, config: customConfig })

  await loadMaster()

  assert.equal(calls.batchGet[0].params.ranges[0], "'user''s'!A:ZZ")
})

test('adapter menolak response yang bukan tepat tiga valueRanges', async () => {
  for (const response of [
    {},
    { data: {} },
    { data: { valueRanges: [] } },
    { data: { valueRanges: [{ values: rawMaster().userRows }, { values: rawMaster().roleRows }] } },
    { data: { valueRanges: [{ values: rawMaster().userRows }, { values: [] }, { values: rawMaster().storeRows }] } },
  ]) {
    const { sheets } = makeSheetsFake(rawMaster(), { response })
    const loadMaster = createMasterLoader({ sheets, config })
    await assert.rejects(loadMaster(), { code: 'SERVICE_UNAVAILABLE' })
  }
})

test('adapter menyamarkan error upstream tanpa membocorkan marker', async () => {
  const { sheets } = makeSheetsFake(rawMaster(), { error: new Error('secret-marker') })
  const loadMaster = createMasterLoader({ sheets, config })

  await assert.rejects(loadMaster(), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))
})

test('adapter menolak master dengan header rusak sebagai 503', async () => {
  const { sheets } = makeSheetsFake(rawMaster({
    userRows: [['id', 'user', 'Nama', 'password', 'role_id', 'store'], ['u-a', '', 'PIC A', ' pass ', 'r-store', 'A492']],
  }))
  const loadMaster = createMasterLoader({ sheets, config })

  await assert.rejects(loadMaster(), { code: 'SERVICE_UNAVAILABLE' })
})
