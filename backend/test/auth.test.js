import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuth } from '../src/auth.js'
import { makeMaster, makeSessions } from './helpers.js'

function harness(overrides = {}) {
  const master = overrides.master ?? makeMaster()
  const sessions = overrides.sessions ?? makeSessions()
  let clock = 1_800_000_000_000
  let count = 0
  let loads = 0
  const loadMaster = overrides.loadMaster ?? (async () => {
    loads += 1
    return master
  })

  const auth = createAuth({
    loadMaster,
    sessions,
    ttlSeconds: overrides.ttlSeconds ?? 60,
    now: () => clock,
    randomToken: overrides.randomToken ?? (() => (++count).toString(16).padStart(43, 'a')),
    nikMaxLength: overrides.nikMaxLength ?? 100,
    passwordMaxLength: overrides.passwordMaxLength ?? 1024,
  })

  return {
    auth,
    master,
    sessions,
    tick: ms => { clock += ms },
    get loads() { return loads },
  }
}

test('NIK duplikat: hanya tepat satu password cocok yang diterima', async () => {
  const h = harness()
  const accepted = await h.auth.login('00123', ' pass ')

  assert.equal(accepted.user.id, 'u-a')
  assert.equal(accepted.user.storeCode, 'A492')
  assert.equal(accepted.expiresAt, 1_800_000_060_000)
  assert.equal('password' in accepted.user, false)
  assert.deepEqual(Object.keys(accepted.user).sort(), ['id', 'name', 'nik', 'roleId', 'storeCode', 'storeName'])
  assert.deepEqual(h.sessions.rows.get(accepted.token), {
    accountId: 'u-a',
    roleId: 'r-store',
    storeCode: 'A492',
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_060_000,
  })

  await assert.rejects(h.auth.login('00123', 'pass'), { code: 'INVALID_CREDENTIALS' })

  h.master.accounts[1].password = ' pass '
  await assert.rejects(h.auth.login('00123', ' pass '), { code: 'INVALID_CREDENTIALS' })
  h.master.accounts[1].password = 'other'

  assert.equal((await h.auth.login('00123', 'other')).user.id, 'u-b')
})

test('password dibandingkan exact tanpa trim dan NIK mempertahankan nol awal', async () => {
  const h = harness()
  assert.equal((await h.auth.login('00123', ' pass ')).user.nik, '00123')
  await assert.rejects(h.auth.login('00123', ' pass'), { code: 'INVALID_CREDENTIALS' })
  await assert.rejects(h.auth.login('00123', 'pass '), { code: 'INVALID_CREDENTIALS' })
  await assert.rejects(h.auth.login(' 00123', ' pass '), { code: 'INVALID_CREDENTIALS' })
})

test('expiry absolut tidak diperpanjang dan logout mencabut sesi', async () => {
  const h = harness()
  const issued = await h.auth.login('00123', ' pass ')

  h.tick(30_000)
  const restored = await h.auth.authenticate(issued.token)
  assert.equal(restored.expiresAt, issued.expiresAt)
  assert.equal(restored.user.id, 'u-a')

  h.tick(30_000)
  await assert.rejects(h.auth.authenticate(issued.token), { code: 'SESSION_INVALID' })
  assert.equal(h.sessions.rows.has(issued.token), false)

  const second = await h.auth.login('00123', ' pass ')
  await h.auth.logout(second.token)
  await assert.rejects(h.auth.authenticate(second.token), { code: 'SESSION_INVALID' })
  await h.auth.logout(second.token)
  await h.auth.logout('missing-token')
})

test('perubahan store mencabut sesi lama dengan ACCESS_DENIED', async () => {
  const h = harness()
  const issued = await h.auth.login('00123', ' pass ')
  h.master.accounts[0].storeId = 's-b'

  await assert.rejects(h.auth.authenticate(issued.token), { code: 'ACCESS_DENIED' })
  assert.equal(h.sessions.rows.has(issued.token), false)
})

test('perubahan kode store dari master mencabut sesi lama', async () => {
  const h = harness()
  const issued = await h.auth.login('00123', ' pass ')
  h.master.stores.get('s-a').code = 'Z999'

  await assert.rejects(h.auth.authenticate(issued.token), { code: 'ACCESS_DENIED' })
  assert.equal(h.sessions.rows.has(issued.token), false)
})

test('role yang dihapus atau berubah mencabut sesi lama dengan ACCESS_DENIED', async () => {
  const removed = harness()
  const first = await removed.auth.login('00123', ' pass ')
  removed.master.roleIds.delete('r-store')
  await assert.rejects(removed.auth.authenticate(first.token), { code: 'ACCESS_DENIED' })
  assert.equal(removed.sessions.rows.has(first.token), false)

  const changed = harness()
  const second = await changed.auth.login('00123', ' pass ')
  changed.master.accounts[0].roleId = 'r-admin'
  await assert.rejects(changed.auth.authenticate(second.token), { code: 'ACCESS_DENIED' })
  assert.equal(changed.sessions.rows.has(second.token), false)
})

test('akun hilang atau duplikat mencabut sesi dengan SESSION_INVALID', async () => {
  const missing = harness()
  const first = await missing.auth.login('00123', ' pass ')
  missing.master.accounts.splice(0, 1)
  await assert.rejects(missing.auth.authenticate(first.token), { code: 'SESSION_INVALID' })
  assert.equal(missing.sessions.rows.has(first.token), false)

  const duplicated = harness()
  const second = await duplicated.auth.login('00123', ' pass ')
  duplicated.master.accounts.push({ ...duplicated.master.accounts[0] })
  await assert.rejects(duplicated.auth.authenticate(second.token), { code: 'SESSION_INVALID' })
  assert.equal(duplicated.sessions.rows.has(second.token), false)
})

test('nama dan NIK terbaru terpantul tanpa memperpanjang expiry', async () => {
  const h = harness()
  const issued = await h.auth.login('00123', ' pass ')
  h.tick(10_000)
  h.master.accounts[0].name = 'PIC A Baru'
  h.master.accounts[0].nik = '00777'

  const restored = await h.auth.authenticate(issued.token)
  assert.equal(restored.user.name, 'PIC A Baru')
  assert.equal(restored.user.nik, '00777')
  assert.equal(restored.expiresAt, issued.expiresAt)
})

test('role valid tanpa allowlist tetap boleh login (keputusan pemilik)', async () => {
  const h = harness()
  const admin = await h.auth.login('00999', 'admin-test')
  assert.equal(admin.user.roleId, 'r-admin')
  assert.equal(admin.user.storeCode, 'A492')
})

test('role atau store tidak valid pada master ditolak seragam saat login', async () => {
  const invalidRole = harness()
  invalidRole.master.accounts[0].roleId = 'r-missing'
  await assert.rejects(invalidRole.auth.login('00123', ' pass '), { code: 'INVALID_CREDENTIALS' })

  const invalidStore = harness()
  invalidStore.master.accounts[0].storeId = 's-missing'
  await assert.rejects(invalidStore.auth.login('00123', ' pass '), { code: 'INVALID_CREDENTIALS' })
})

test('input bukan string, kosong, whitespace-only atau oversize ditolak', async () => {
  const h = harness()

  for (const [nik, password] of [
    [123, ' pass '],
    ['00123', 123],
    ['', ' pass '],
    ['00123', ''],
    ['   ', ' pass '],
    ['00123', '   '],
    ['1'.repeat(101), ' pass '],
    ['00123', 'x'.repeat(1025)],
  ]) {
    await assert.rejects(h.auth.login(nik, password), { code: 'INVALID_CREDENTIALS' })
  }
})

test('token collision tidak menimpa sesi existing dan tidak retry', async () => {
  const h = harness({ randomToken: () => 'x'.repeat(43) })
  await h.auth.login('00123', ' pass ')

  await assert.rejects(h.auth.login('00123', 'other'), { code: 'SERVICE_UNAVAILABLE' })
  assert.equal(h.sessions.rows.size, 1)
  assert.equal(h.sessions.rows.get('x'.repeat(43)).accountId, 'u-a')
})

test('loadMaster gagal menjadi 503 dan tidak mencabut sesi yang masih sah', async () => {
  const master = makeMaster()
  let fail = false
  const h = harness({
    master,
    loadMaster: async () => {
      if (fail) throw new Error('secret-marker')
      return master
    },
  })
  const issued = await h.auth.login('00123', ' pass ')

  fail = true
  await assert.rejects(h.auth.login('00123', ' pass '), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))
  await assert.rejects(h.auth.authenticate(issued.token), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))
  assert.equal(h.sessions.rows.has(issued.token), true)
})

test('kegagalan sesi disanitasi menjadi 503 tanpa membocorkan error upstream', async () => {
  const createFailure = makeSessions()
  createFailure.create = async () => { throw new Error('secret-marker') }
  const loginHarness = harness({ sessions: createFailure })
  await assert.rejects(loginHarness.auth.login('00123', ' pass '), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))

  const getFailure = makeSessions()
  const getHarness = harness({ sessions: getFailure })
  const issued = await getHarness.auth.login('00123', ' pass ')
  getFailure.get = async () => { throw new Error('secret-marker') }
  await assert.rejects(getHarness.auth.authenticate(issued.token), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))

  const deleteFailure = makeSessions()
  const deleteHarness = harness({ sessions: deleteFailure })
  const revoked = await deleteHarness.auth.login('00123', ' pass ')
  deleteFailure.delete = async () => { throw new Error('secret-marker') }
  await assert.rejects(deleteHarness.auth.logout(revoked.token), error =>
    error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('secret-marker'))
})

test('logout tidak membaca master, sehingga master down tidak mencegah revoke', async () => {
  const sessions = makeSessions()
  let loads = 0
  const auth = createAuth({
    loadMaster: async () => { loads += 1; throw new Error('master-down') },
    sessions,
    ttlSeconds: 60,
    now: () => 1_800_000_000_000,
    randomToken: () => 'x'.repeat(43),
    nikMaxLength: 100,
    passwordMaxLength: 1024,
  })
  const token = 'y'.repeat(43)
  await sessions.create(token, {
    accountId: 'u-a',
    roleId: 'r-store',
    storeCode: 'A492',
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_060_000,
  })

  assert.equal(loads, 0)
  await auth.logout(token)
  assert.equal(loads, 0)
  assert.equal(sessions.rows.has(token), false)
})

test('session corrupt dari adapter ditolak 503, bukan lolos autentikasi', async () => {
  const h = harness()
  const token = 'z'.repeat(43)
  h.sessions.rows.set(token, { accountId: 'u-a' })

  await assert.rejects(h.auth.authenticate(token), { code: 'SERVICE_UNAVAILABLE' })
})

test('token hilang atau bukan string ditolak SESSION_INVALID', async () => {
  const h = harness()
  await assert.rejects(h.auth.authenticate('missing'), { code: 'SESSION_INVALID' })
  await assert.rejects(h.auth.authenticate(''), { code: 'SESSION_INVALID' })
  await assert.rejects(h.auth.authenticate(null), { code: 'SESSION_INVALID' })
})

test('default randomToken menghasilkan token acak base64url berbeda tiap login', async () => {
  const sessions = makeSessions()
  const master = makeMaster()
  const auth = createAuth({
    loadMaster: async () => master,
    sessions,
    ttlSeconds: 60,
    now: () => 1_800_000_000_000,
    nikMaxLength: 100,
    passwordMaxLength: 1024,
  })

  const first = await auth.login('00123', ' pass ')
  const second = await auth.login('00123', ' pass ')
  assert.notEqual(first.token, second.token)
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/)
  assert.match(second.token, /^[A-Za-z0-9_-]{43}$/)
})
