import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { createArticleService } from '../src/articles.js'
import { createAuth } from '../src/auth.js'
import { parseBucketSource, sourceVersion } from '../src/bucket-source.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { createFeedbackService } from '../src/feedback.js'
import { parseFeedbackOptions } from '../src/feedback-options.js'
import { AUDIT_HEADERS, createFeedbackWriter } from '../src/feedback-writer.js'
import { createRedisClient, createRedisServices } from '../src/redis.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow } from './bucket-fixtures.js'
import { makeEnv, makeMaster } from './helpers.js'

const testRedisUrl = process.env.TEST_REDIS_URL?.trim()
if (!testRedisUrl) {
  throw new Error('TEST_REDIS_URL wajib menunjuk Redis test')
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

test('integrasi Redis nyata: sesi terisolasi, TTL absolut, collision, limiter atomik dan revoke lintas client', async () => {
  const namespace = `bucket-list:test:${randomUUID()}`
  const clientA = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const clientB = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const createdKeys = new Set()

  clientA.on('error', () => {})
  clientB.on('error', () => {})

  await clientA.connect()
  await clientB.connect()

  try {
    const serviceA = createRedisServices({ client: clientA, namespace })
    const serviceB = createRedisServices({ client: clientB, namespace })

    const token = `tok-${randomUUID()}`
    const sessionKey = `${namespace}:session:${sha256Hex(token)}`
    createdKeys.add(sessionKey)

    const now = Date.now()
    const session = {
      accountId: 'u-a',
      roleId: 'r-store',
      storeCode: 'A492',
      issuedAt: now,
      expiresAt: now + 30_000,
    }

    await serviceA.sessions.create(token, session)

    // Collision tidak menimpa sesi existing
    await assert.rejects(
      serviceB.sessions.create(token, { ...session, accountId: 'u-b' }),
      { code: 'SERVICE_UNAVAILABLE' },
    )

    // Lintas client terbaca identik dan TTL absolut tidak diperpanjang
    const ttlBefore = await clientA.pTTL(sessionKey)
    assert.ok(ttlBefore > 0 && ttlBefore <= 30_000)

    await new Promise(resolve => setTimeout(resolve, 60))
    const loadedByB = await serviceB.sessions.get(token)
    assert.deepEqual(loadedByB, session)

    const ttlAfter = await clientB.pTTL(sessionKey)
    assert.ok(ttlAfter > 0 && ttlAfter <= ttlBefore)

    // Revoke lintas client
    await serviceB.sessions.delete(token)
    assert.equal(await serviceA.sessions.get(token), null)

    // Limiter atomik lintas client: limit 2, request ke-3 ditolak, TTL tidak naik
    const subject = `subject-${randomUUID()}`
    const limitKey = `${namespace}:limit:login-ip:${sha256Hex(subject)}`
    createdKeys.add(limitKey)

    const r1 = await serviceA.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r1.allowed, true)
    assert.ok(r1.retryAfter >= 1 && r1.retryAfter <= 30)

    const limitTtl1 = await clientA.pTTL(limitKey)
    assert.ok(limitTtl1 > 0 && limitTtl1 <= 30_000)

    await new Promise(resolve => setTimeout(resolve, 60))
    const r2 = await serviceB.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r2.allowed, true)

    const limitTtl2 = await clientB.pTTL(limitKey)
    assert.ok(limitTtl2 > 0 && limitTtl2 <= limitTtl1)

    const r3 = await serviceA.limiter.consume({ bucket: 'login-ip', key: subject, limit: 2, windowSeconds: 30 })
    assert.equal(r3.allowed, false)
    assert.ok(r3.retryAfter >= 1 && r3.retryAfter <= 30)

    const limitTtl3 = await clientA.pTTL(limitKey)
    assert.ok(limitTtl3 > 0 && limitTtl3 <= limitTtl2)

    // Global writer gate lintas client: SET NX tanpa TTL, compare-and-delete release
    const writerKey = `${namespace}:feedback-writer`
    createdKeys.add(writerKey)
    const opA = `op-${randomUUID()}`
    const opB = `op-${randomUUID()}`
    const [acqA, acqB] = await Promise.all([
      serviceA.writers.acquire(opA),
      serviceB.writers.acquire(opB),
    ])
    assert.deepEqual([acqA, acqB].sort(), [false, true])
    assert.equal(await clientA.pTTL(writerKey), -1)

    const winner = acqA ? opA : opB
    const loser = acqA ? opB : opA
    assert.equal(await serviceB.writers.release(loser), false)
    assert.equal(await serviceA.writers.release(winner), true)
    assert.equal(await serviceB.writers.acquire(opB), true)
    assert.equal(await serviceB.writers.release(opB), true)
  } finally {
    const keys = [...createdKeys]
    if (keys.length > 0 && clientA.isOpen) {
      await clientA.del(keys)
    }
    if (clientA.isOpen) await clientA.close()
    if (clientB.isOpen) await clientB.close()
  }
})

test('integrasi dua instance HTTP + Redis: login Store A/B, revoke lintas instance, perubahan role/store mencabut sesi', async () => {
  const namespace = `bucket-list:test:${randomUUID()}`
  const config = readConfig({ ...makeEnv(), REDIS_NAMESPACE: namespace })
  const master = makeMaster()
  const clientA = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const clientB = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const createdKeys = new Set()

  clientA.on('error', () => {})
  clientB.on('error', () => {})

  await clientA.connect()
  await clientB.connect()

  let serverA = null
  let serverB = null

  try {
    const servicesA = createRedisServices({ client: clientA, namespace })
    const servicesB = createRedisServices({ client: clientB, namespace })
    const authA = createAuth({
      loadMaster: async () => master,
      sessions: servicesA.sessions,
      ttlSeconds: 30,
      nikMaxLength: config.nikMaxLength,
      passwordMaxLength: config.passwordMaxLength,
    })
    const authB = createAuth({
      loadMaster: async () => master,
      sessions: servicesB.sessions,
      ttlSeconds: 30,
      nikMaxLength: config.nikMaxLength,
      passwordMaxLength: config.passwordMaxLength,
    })

    const appA = createApp({ config, auth: authA, limiter: servicesA.limiter })
    const appB = createApp({ config, auth: authB, limiter: servicesB.limiter })

    serverA = appA.listen(0, '127.0.0.1')
    serverB = appB.listen(0, '127.0.0.1')
    await Promise.all([once(serverA, 'listening'), once(serverB, 'listening')])

    const baseA = `http://127.0.0.1:${serverA.address().port}`
    const baseB = `http://127.0.0.1:${serverB.address().port}`

    createdKeys.add(`${namespace}:limit:api-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-identity-ip:${sha256Hex(JSON.stringify(['00123', '127.0.0.1']))}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-a')}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-b')}`)

    // Login Store A pada instance A, baca /me pada instance B
    const loginA = await fetch(`${baseA}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00123', password: ' pass ' }),
    })
    assert.equal(loginA.status, 200)
    const bodyA = await loginA.json()
    assert.equal(bodyA.user.storeCode, 'A492')
    createdKeys.add(`${namespace}:session:${sha256Hex(bodyA.token)}`)

    const meB = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(meB.status, 200)
    assert.equal((await meB.json()).user.storeCode, 'A492')

    // Manipulasi token ditolak 401
    const tamperedToken = `${bodyA.token.slice(0, -1)}${bodyA.token.endsWith('a') ? 'b' : 'a'}`
    const tamperedRes = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    })
    assert.equal(tamperedRes.status, 401)

    // Revoke di instance A membuat /me di instance B langsung ditolak 401
    const logoutA = await fetch(`${baseA}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(logoutA.status, 204)

    const meAfterRevoke = await fetch(`${baseB}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyA.token}` },
    })
    assert.equal(meAfterRevoke.status, 401)

    // Login Store B pada instance B, ubah store di master -> request berikutnya di instance A ditolak 403 dan sesi dicabut
    const loginB = await fetch(`${baseB}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00123', password: 'other' }),
    })
    assert.equal(loginB.status, 200)
    const bodyB = await loginB.json()
    assert.equal(bodyB.user.storeCode, 'B001')
    createdKeys.add(`${namespace}:session:${sha256Hex(bodyB.token)}`)

    master.accounts[1].storeId = 's-a'
    const meAfterStoreChange = await fetch(`${baseA}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${bodyB.token}` },
    })
    assert.equal(meAfterStoreChange.status, 403)
    assert.equal(await clientA.get(`${namespace}:session:${sha256Hex(bodyB.token)}`), null)
  } finally {
    if (serverA) {
      serverA.closeAllConnections()
      await new Promise(resolve => serverA.close(() => resolve()))
    }
    if (serverB) {
      serverB.closeAllConnections()
      await new Promise(resolve => serverB.close(() => resolve()))
    }
    const keys = [...createdKeys]
    if (keys.length > 0 && clientA.isOpen) {
      await clientA.del(keys)
    }
    if (clientA.isOpen) await clientA.close()
    if (clientB.isOpen) await clientB.close()
  }
})

test('R64 integrasi concurrency dua instance Express + Redis + fake Sheets shared', async () => {
  const namespace = `bucket-list:test:${randomUUID()}`
  const config = readConfig({
    ...makeEnv(),
    REDIS_NAMESPACE: namespace,
    SUBMIT_RATE_LIMIT_ACCOUNT_MAX: '4',
    SUBMIT_RATE_LIMIT_GROUP_MAX: '3',
    SUBMIT_RATE_LIMIT_WINDOW_SECONDS: '60',
  })

  const master = makeMaster()
  master.accounts.push({
    id: 'u-a2',
    nik: '00124',
    name: 'PIC A2',
    password: 'pass2',
    roleId: 'r-store',
    storeId: 's-a',
  })

  const groupId1 = 'A492:0010452528:23-11-2026'
  const groupId2 = 'A492:0010452528:24-11-2026'
  const otherBatchRow = dataRow({
    ID: 'd3',
    'Key D': 'event-3',
    Batch: 'Batch : 24-11-2026',
    'Key Unique': groupId2,
    'Invoice No.': 'INV-003',
  })
  const otherStoreRow = dataRow({
    ID: 'd4',
    'Key D': 'event-4',
    'Store Code': 'B001',
    'Store Name': 'Toko B',
    'Key Unique': 'B001:0010452528:23-11-2026',
    'Invoice No.': 'INV-004',
  })

  const tables = {
    dataRows: [
      DATA_HEADERS,
      dataRow({ ID: 'd1', 'Key D': 'event-1', 'Invoice No.': 'INV-001', 'QTY Incomplete': '1.25' }),
      dataRow({ ID: 'd2', 'Key D': 'event-2', 'Invoice No.': 'INV-002', 'QTY Incomplete': '2.5' }),
      [...otherBatchRow],
      [...otherStoreRow],
    ],
    inputRows: [INPUT_HEADERS],
    auditRows: [AUDIT_HEADERS],
  }

  const optionRows = {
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
  }

  let businessBatchCalls = 0
  let opSeq = 0
  let failOptions = false
  let onBeforeBusinessBatch = null
  const clock = Date.UTC(2026, 10, 28, 2, 0, 0)

  const sharedSheets = {
    spreadsheets: {
      async get() {
        return {
          data: {
            sheets: [
              { properties: { sheetId: 0, title: 'Bucket List Data' } },
              { properties: { sheetId: 101, title: 'Bucket List Input' } },
              { properties: { sheetId: 202, title: 'Bucket List Mutation Audit' } },
            ],
          },
        }
      },
      values: {
        async get() {
          return { data: { values: tables.auditRows.map(row => [...row]) } }
        },
        async batchGet(params) {
          const valueRanges = params.ranges.map((range) => {
            if (range.includes('!A:J')) return { range, values: tables.auditRows.map(row => [...row]) }
            if (range.includes('Input')) return { range, values: tables.inputRows.map(row => [...row]) }
            return { range, values: tables.dataRows.map(row => [...row]) }
          })
          return { data: { valueRanges } }
        },
      },
      async batchUpdate(params) {
        const requests = params?.requestBody?.requests ?? []
        const isPrepare = requests.length === 1 && requests[0]?.appendCells?.sheetId === 202
        if (!isPrepare) {
          businessBatchCalls += 1
          if (onBeforeBusinessBatch) await onBeforeBusinessBatch()
        }
        const byId = new Map([
          [0, tables.dataRows],
          [101, tables.inputRows],
          [202, tables.auditRows],
        ])
        for (const req of requests) {
          if (req.appendCells) {
            const target = byId.get(req.appendCells.sheetId)
            for (const row of req.appendCells.rows) {
              target.push(row.values.map(cell => cell.userEnteredValue.stringValue))
            }
          } else if (req.updateCells) {
            const { range, rows } = req.updateCells
            const target = byId.get(range.sheetId)
            target[range.startRowIndex][range.startColumnIndex] = rows[0].values[0].userEnteredValue.stringValue
          }
        }
        return { data: {} }
      },
    },
  }

  const loadBucketSource = async () => ({
    ...parseBucketSource({
      dataRows: tables.dataRows.map(row => [...row]),
      inputRows: tables.inputRows.map(row => [...row]),
    }),
    fetchedAt: new Date(clock).toISOString(),
    businessTimezone: config.businessTimezone,
  })
  const loadFeedbackOptions = async () => {
    if (failOptions) throw fault('SERVICE_UNAVAILABLE')
    return {
      ...parseFeedbackOptions(optionRows),
      fetchedAt: new Date(clock).toISOString(),
      businessTimezone: config.businessTimezone,
    }
  }

  const clientA = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const clientB = createRedisClient({ url: testRedisUrl, timeoutMs: 5000 })
  const createdKeys = new Set()

  clientA.on('error', () => {})
  clientB.on('error', () => {})

  await clientA.connect()
  await clientB.connect()

  let serverA = null
  let serverB = null

  try {
    const servicesA = createRedisServices({ client: clientA, namespace })
    const servicesB = createRedisServices({ client: clientB, namespace })

    const makeAuthFor = sessions => createAuth({
      loadMaster: async () => master,
      sessions,
      ttlSeconds: 30,
      nikMaxLength: config.nikMaxLength,
      passwordMaxLength: config.passwordMaxLength,
    })

    const writerA = createFeedbackWriter({
      sheets: sharedSheets,
      writers: servicesA.writers,
      config,
      now: () => clock,
      randomId: () => `redis-op-${++opSeq}`,
    })
    const writerB = createFeedbackWriter({
      sheets: sharedSheets,
      writers: servicesB.writers,
      config,
      now: () => clock,
      randomId: () => `redis-op-${++opSeq}`,
    })

    const articles = createArticleService({ loadBucketSource })
    const feedbackA = createFeedbackService({ loadBucketSource, loadFeedbackOptions, writer: writerA, now: () => clock })
    const feedbackB = createFeedbackService({ loadBucketSource, loadFeedbackOptions, writer: writerB, now: () => clock })

    const appA = createApp({ config, auth: makeAuthFor(servicesA.sessions), limiter: servicesA.limiter, articles, feedback: feedbackA })
    const appB = createApp({ config, auth: makeAuthFor(servicesB.sessions), limiter: servicesB.limiter, articles, feedback: feedbackB })

    serverA = appA.listen(0, '127.0.0.1')
    serverB = appB.listen(0, '127.0.0.1')
    await Promise.all([once(serverA, 'listening'), once(serverB, 'listening')])

    const baseA = `http://127.0.0.1:${serverA.address().port}`
    const baseB = `http://127.0.0.1:${serverB.address().port}`

    createdKeys.add(`${namespace}:feedback-writer`)
    createdKeys.add(`${namespace}:limit:api-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-ip:${sha256Hex('127.0.0.1')}`)
    createdKeys.add(`${namespace}:limit:login-identity-ip:${sha256Hex(JSON.stringify(['00123', '127.0.0.1']))}`)
    createdKeys.add(`${namespace}:limit:login-identity-ip:${sha256Hex(JSON.stringify(['00124', '127.0.0.1']))}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-a')}`)
    createdKeys.add(`${namespace}:limit:read-account:${sha256Hex('u-a2')}`)
    createdKeys.add(`${namespace}:limit:submit-account:${sha256Hex('u-a')}`)
    createdKeys.add(`${namespace}:limit:submit-account:${sha256Hex('u-a2')}`)
    createdKeys.add(`${namespace}:limit:submit-group:${sha256Hex(groupId1)}`)
    createdKeys.add(`${namespace}:limit:submit-group:${sha256Hex(groupId2)}`)
    createdKeys.add(`${namespace}:limit:submit-group:${sha256Hex('A492:0010452528:25-11-2026')}`)

    // Login dua PIC store A pada dua instance berbeda
    const loginPic1 = await fetch(`${baseA}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00123', password: ' pass ' }),
    })
    assert.equal(loginPic1.status, 200)
    const { token: token1 } = await loginPic1.json()
    createdKeys.add(`${namespace}:session:${sha256Hex(token1)}`)

    const loginPic2 = await fetch(`${baseB}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '00124', password: 'pass2' }),
    })
    assert.equal(loginPic2.status, 200)
    const { token: token2 } = await loginPic2.json()
    createdKeys.add(`${namespace}:session:${sha256Hex(token2)}`)

    const version1 = sourceVersion(
      parseBucketSource({ dataRows: tables.dataRows, inputRows: tables.inputRows })
        .rows.filter(r => r.groupId === groupId1),
    )

    const validBody1 = {
      sourceVersion: version1,
      tpSlocId: '1',
      qtyTp: '',
      articleDocument: '',
      reasonId: '6',
      receipt: '000007',
      previousDestination: '',
      previousDocument: '',
      detailReason: '',
    }

    // 1. Submit bersamaan dua PIC store sama untuk kelompok 2 invoice -> maksimal satu Input
    let releaseFirst
    const firstInFlight = new Promise(resolve => { releaseFirst = resolve })
    let notifyEntered
    const firstEntered = new Promise(resolve => { notifyEntered = resolve })
    onBeforeBusinessBatch = async () => {
      notifyEntered()
      await firstInFlight
    }

    const path1 = `/api/v1/articles/${encodeURIComponent(groupId1)}/feedback`
    const reqPic1 = fetch(`${baseA}${path1}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody1),
    })
    await firstEntered

    const resPic2Busy = await fetch(`${baseB}${path1}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody1),
    })
    assert.equal(resPic2Busy.status, 409)
    assert.equal((await resPic2Busy.json()).error.code, 'WRITE_BUSY')

    releaseFirst()
    onBeforeBusinessBatch = null
    const resPic1 = await reqPic1
    assert.equal(resPic1.status, 200)
    const committedBody = await resPic1.json()
    assert.equal(committedBody.articleStatus, 'DONE')
    assert.equal(committedBody.feedback.receipt, '000007')
    assert.equal(committedBody.feedback.workStatus, 'Not Done')
    assert.equal(businessBatchCalls, 1)
    assert.equal(tables.inputRows.length, 2)

    // Kedua baris invoice grup 1 Done/NO; batch lain & store lain tidak berubah
    assert.equal(tables.dataRows[1][13], 'Done')
    assert.equal(tables.dataRows[1][19], 'NO')
    assert.equal(tables.dataRows[2][13], 'Done')
    assert.equal(tables.dataRows[2][19], 'NO')
    assert.deepEqual(tables.dataRows[3], otherBatchRow)
    assert.deepEqual(tables.dataRows[4], otherStoreRow)

    const savedInputSnapshot = [...tables.inputRows[1]]

    // 2. Retry sesudah commit ditolak 409 FEEDBACK_EXISTS tanpa mengubah isi/Created at
    const retryRes = await fetch(`${baseB}${path1}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody1),
    })
    assert.equal(retryRes.status, 409)
    assert.equal((await retryRes.json()).error.code, 'FEEDBACK_EXISTS')
    assert.equal(businessBatchCalls, 1)
    assert.deepEqual(tables.inputRows[1], savedInputSnapshot)

    // Limiter group lintas instance (max 3 sudah terpakai: PIC1 + PIC2 busy + PIC2 retry -> ke-4 429 tanpa write)
    const groupLimited = await fetch(`${baseB}${path1}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(validBody1),
    })
    assert.equal(groupLimited.status, 429)
    assert.equal((await groupLimited.json()).error.code, 'RATE_LIMITED')
    assert.ok(Number(groupLimited.headers.get('retry-after')) >= 1)
    assert.equal(businessBatchCalls, 1)

    // 3. Master invalid fail-closed (503 SERVICE_UNAVAILABLE) tanpa write (u-a2 ke-4 <= 4, g2 ke-1 <= 3)
    const path2 = `/api/v1/articles/${encodeURIComponent(groupId2)}/feedback`
    const staleBody2 = { ...validBody1, sourceVersion: '0'.repeat(64) }

    failOptions = true
    const masterInvalid = await fetch(`${baseB}${path2}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(masterInvalid.status, 503)
    assert.equal((await masterInvalid.json()).error.code, 'SERVICE_UNAVAILABLE')
    failOptions = false

    // 4. Source conflict fail-closed (409 SOURCE_CHANGED) & limiter account lintas instance (429 tanpa write)
    const conflict1 = await fetch(`${baseA}${path2}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(conflict1.status, 409)
    assert.equal((await conflict1.json()).error.code, 'SOURCE_CHANGED')

    const conflict2 = await fetch(`${baseB}${path2}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(conflict2.status, 409)
    assert.equal((await conflict2.json()).error.code, 'SOURCE_CHANGED')

    const path3 = `/api/v1/articles/${encodeURIComponent('A492:0010452528:25-11-2026')}/feedback`
    const missingGroup = await fetch(`${baseB}${path3}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(missingGroup.status, 404)

    // Akun PIC 1 sudah 4 submit (1 di g1 + 2 di g2 + 1 di g3) -> ke-5 lintas instance 429 RATE_LIMITED (account limiter) tanpa write
    const accountLimited = await fetch(`${baseA}${path3}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(accountLimited.status, 429)
    assert.equal((await accountLimited.json()).error.code, 'RATE_LIMITED')
    assert.ok(Number(accountLimited.headers.get('retry-after')) >= 1)
    assert.equal(businessBatchCalls, 1)

    // 5. Redis down pada instance B -> 503 SERVICE_UNAVAILABLE fail-closed tanpa write
    await clientB.close()
    const redisDown = await fetch(`${baseB}${path2}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(staleBody2),
    })
    assert.equal(redisDown.status, 503)
    assert.equal((await redisDown.json()).error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(businessBatchCalls, 1)
    assert.equal(tables.inputRows.length, 2)
    assert.deepEqual(tables.dataRows[3], otherBatchRow)
    assert.deepEqual(tables.dataRows[4], otherStoreRow)
  } finally {
    if (serverA) {
      serverA.closeAllConnections()
      await new Promise(resolve => serverA.close(() => resolve()))
    }
    if (serverB) {
      serverB.closeAllConnections()
      await new Promise(resolve => serverB.close(() => resolve()))
    }
    const keys = [...createdKeys]
    if (keys.length > 0 && clientA.isOpen) {
      await clientA.del(keys)
    }
    if (clientA.isOpen) await clientA.close()
    if (clientB.isOpen) await clientB.close()
  }
})
