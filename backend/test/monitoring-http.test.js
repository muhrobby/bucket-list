import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../src/app.js'
import { createMonitoringService } from '../src/monitoring.js'
import { readConfig } from '../src/config.js'
import { fault } from '../src/errors.js'
import { batch, doneId, monitoringFixture, older } from './monitoring-fixture.js'
import { makeEnv } from './helpers.js'

async function startServer(t, app) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())))
  return `http://127.0.0.1:${server.address().port}`
}

test('monitoring routes authenticate, role-gate, validate query, isolate details, and fail closed', async t => {
  let reads = 0
  let unavailable = false
  let limited = false
  const roles = new Map([['a'.repeat(43), '1'], ['b'.repeat(43), '2'], ['c'.repeat(43), '3']])
  const monitoring = createMonitoringService({ loadBucketSource: async () => {
    reads++
    if (unavailable) throw fault('SERVICE_UNAVAILABLE')
    return monitoringFixture()
  } })
  const app = createApp({
    config: readConfig(makeEnv()),
    auth: { async authenticate(token) {
      if (!roles.has(token)) throw fault('SESSION_INVALID')
      return { user: { id: token[0], roleId: roles.get(token), storeCode: 'B001', storeName: 'Toko B', nik: '123', name: 'Fixture' } }
    } },
    limiter: { async consume({ bucket }) { return { allowed: !(limited && bucket === 'read-account'), retryAfter: 7 } } },
    monitoring,
  })
  const base = await startServer(t, app)
  const query = new URLSearchParams({ batch, storeCode: 'A492' })
  const paths = ['/api/v1/monitoring/summary', '/api/v1/monitoring/articles?' + query,
    '/api/v1/monitoring/articles/' + encodeURIComponent(doneId) + '?' + query]
  const request = (path, role, method = 'GET') => fetch(base + path, {
    method, headers: role ? { Authorization: 'Bearer ' + role.repeat(43) } : {},
  })

  for (const path of paths) {
    assert.equal((await request(path)).status, 401)
    assert.equal((await request(path, 'x')).status, 401)
    assert.equal((await request(path, 'c')).status, 403)
    assert.equal((await request(path, 'a', 'POST')).status, 404)
    assert.equal((await request(path, 'a', 'HEAD')).status, 404)
  }
  assert.equal(reads, 0)
  for (const role of ['a', 'b']) {
    const summary = await request(paths[0], role)
    assert.equal(summary.status, 200)
    assert.equal(summary.headers.get('cache-control'), 'no-store')
    assert.equal((await summary.json()).stores.length, 2)
    assert.equal((await request(paths[1], role)).status, 200)
    assert.equal((await (await request(paths[2], role)).json()).feedback.detailReason, 'Hasil fixture')
  }
  assert.equal(reads, 6)
  const filtered = await request(paths[1] + '&status=PENDING', 'a')
  assert.equal(filtered.status, 200)
  assert.ok((await filtered.json()).items.every((item) => item.status === 'PENDING' || item.status === 'REVIEW'))
  const searched = await request(paths[1] + '&q=' + encodeURIComponent('0010452528'), 'a')
  assert.equal((await searched.json()).items.length, 1)

  const detailBase = paths[2].split('?')[0]
  assert.equal((await request(detailBase + '?' + new URLSearchParams({ batch, storeCode: 'B001' }), 'a')).status, 404)
  assert.equal((await request(detailBase + '?' + new URLSearchParams({ batch: older, storeCode: 'A492' }), 'a')).status, 404)
  const beforeInvalid = reads
  for (const path of [
    paths[0] + '?batch=', paths[0] + '?batch=Batch+%3A+31-02-2026', paths[0] + '?storeCode=A492',
    paths[1] + '&page=0', paths[1] + '&pageSize=101', paths[1] + '&storeCode=B001',
    paths[1] + '&status=REVIEW', paths[1] + '&q=' + 'x'.repeat(101),
    paths[2] + '&page=1', '/api/v1/monitoring/articles?batch=' + encodeURIComponent(batch),
  ]) assert.equal((await request(path, 'a')).status, 400, path)
  assert.equal(reads, beforeInvalid)
  limited = true
  const rate = await request(paths[0], 'a')
  assert.equal(rate.status, 429)
  assert.equal(rate.headers.get('retry-after'), '7')
  assert.equal(reads, beforeInvalid)
  limited = false
  unavailable = true
  assert.equal((await request(paths[0], 'a')).status, 503)
})
