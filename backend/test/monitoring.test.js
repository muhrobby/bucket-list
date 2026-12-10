import assert from 'node:assert/strict'
import test from 'node:test'
import { createMonitoringService } from '../src/monitoring.js'
import { fault } from '../src/errors.js'
import { batch, doneId, fetchedAt, missing, monitoringFixture, older } from './monitoring-fixture.js'

test('monitoring reads and projects one snapshot per request', async () => {
  const snapshot = monitoringFixture()
  let reads = 0
  const service = createMonitoringService({ loadBucketSource: async () => { reads++; return snapshot } })
  const summary = await service.summary({})
  assert.deepEqual(summary.batches, [batch, older])
  assert.equal(summary.activeBatch, batch)
  assert.equal(summary.fetchedAt, fetchedAt)
  assert.deepEqual(summary.stores, [
    { storeCode: 'A492', storeName: 'Toko A492', total: 3, done: 1, pending: 1, review: 1 },
    { storeCode: 'B001', storeName: '', total: 1, done: 0, pending: 1, review: 0 },
  ])
  const query = { batch, storeCode: 'A492', page: 1, pageSize: 1 }
  assert.equal((await service.list(query)).total, 3)
  assert.equal((await service.list(query)).items[0].status, 'DONE')
  assert.equal((await service.list({ ...query, page: 2 })).items[0].status, 'PENDING')
  assert.equal((await service.list({ ...query, page: 3 })).items[0].status, 'REVIEW')
  assert.equal((await service.list({ ...query, status: 'PENDING' })).total, 2)
  assert.equal((await service.list({ ...query, status: 'DONE' })).total, 1)
  assert.equal((await service.list({ ...query, q: '0010452528' })).total, 1)
  assert.equal((await service.list({ ...query, q: 'artikel' })).total, 3)
  assert.equal((await service.list({ ...query, q: 'absent' })).total, 0)
  assert.deepEqual((await service.list({ ...query, page: 4 })).items, [])
  const detail = await service.detail({ ...query, id: doneId })
  assert.deepEqual(Object.keys(detail).sort(), ['article', 'businessTimezone', 'feedback', 'fetchedAt', 'lines'])
  assert.deepEqual(detail.lines.map(line => line.invoiceNo), ['00001', '00002'])
  assert.deepEqual(Object.keys(detail.lines[0]).sort(), ['channel', 'id', 'incompleteDate', 'invoiceDate', 'invoiceNo', 'qtyIncomplete', 'reason'])
  assert.equal(detail.feedback.detailReason, 'Hasil fixture')
  assert.equal(reads, 12)
  for (const input of [
    { ...query, storeCode: 'B001', id: doneId },
    { ...query, batch: older, id: doneId },
    { ...query, id: 'A492:9:02-12-2026' },
  ]) await assert.rejects(service.detail(input), { code: 'NOT_FOUND' })
  assert.deepEqual((await service.summary({ batch: missing })).stores, [])
  assert.equal((await service.summary({ batch: missing })).activeBatch, missing)
  const empty = createMonitoringService({ loadBucketSource: async () => ({ ...snapshot, rows: [], feedbacks: [] }) })
  assert.equal((await empty.summary({})).activeBatch, null)
  const failed = createMonitoringService({ loadBucketSource: async () => { throw fault('SERVICE_UNAVAILABLE') } })
  await assert.rejects(failed.summary({}), { code: 'SERVICE_UNAVAILABLE' })
})
