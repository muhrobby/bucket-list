import test from "node:test"
import assert from "node:assert/strict"
import {
  formatProgress,
  monitoringDetailPath,
  parseMonitoringDetail,
  parseMonitoringList,
  parseMonitoringSummary,
  storeArticlesPath,
  summaryPath,
} from "../src/monitoring/api.ts"

const batch = "Batch : 02-12-2026"
const meta = {
  fetchedAt: "2026-12-08T02:30:00.000Z",
  businessTimezone: "Asia/Jakarta",
}
const store = {
  storeCode: "A&1",
  storeName: "",
  total: 10,
  done: 6,
  pending: 3,
  review: 1,
}
const summary = {
  ...meta,
  batches: [batch],
  activeBatch: batch,
  stores: [store],
}
const article = {
  id: "A&1:sku/1",
  storeCode: "A&1",
  storeName: "",
  sku: "sku/1",
  skuName: "",
  batch,
  status: "DONE",
  invoiceCount: 1,
  occurrenceCount: 1,
  totalQtyIncomplete: "1",
}
const line = {
  id: "row-1",
  invoiceNo: "00001",
  invoiceDate: "12/02/2026 9:00:00",
  incompleteDate: "12/02/2026 9:00:00",
  channel: "",
  reason: "",
  qtyIncomplete: "1",
}

test("Monitoring Batch paths, progress format, strict parsers", () => {
  assert.equal(formatProgress(6, 10), "60%")
  assert.equal(formatProgress(1, 3), "33,3%")
  assert.equal(formatProgress(9999, 10000), "99,9%")
  assert.equal(formatProgress(10, 10), "100%")
  assert.equal(formatProgress(0, 0), "—")
  assert.equal(summaryPath(), "/monitoring/summary")
  assert.equal(
    new URL(summaryPath(batch), "http://local").searchParams.get("batch"),
    batch
  )
  const url = new URL(
    monitoringDetailPath(batch, "A&1", article.id),
    "http://local"
  )
  assert.equal(url.searchParams.get("storeCode"), "A&1")
  assert.ok(url.pathname.endsWith("/A%261%3Asku%2F1"))
  assert.equal(
    new URL(
      storeArticlesPath(batch, "A&1", 2),
      "http://local"
    ).searchParams.get("page"),
    "2"
  )
  assert.equal(
    new URL(
      storeArticlesPath(batch, "A&1", 2, "PENDING"),
      "http://local"
    ).searchParams.get("status"),
    "PENDING"
  )
  assert.equal(
    new URL(
      storeArticlesPath(batch, "A&1", 2, "ALL", "001 SKU"),
      "http://local"
    ).searchParams.get("q"),
    "001 SKU"
  )
  assert.deepEqual(parseMonitoringSummary(summary), summary)
  assert.throws(
    () =>
      parseMonitoringSummary({ ...summary, stores: [{ ...store, review: 2 }] }),
    { code: "INVALID_RESPONSE" }
  )
  assert.throws(
    () => parseMonitoringSummary({ ...summary, fetchedAt: "invalid" }),
    { code: "INVALID_RESPONSE" }
  )
  assert.deepEqual(
    parseMonitoringList({
      ...meta,
      items: [],
      page: 2,
      pageSize: 20,
      total: 0,
    }),
    { ...meta, items: [], page: 2, pageSize: 20, total: 0 }
  )
  assert.deepEqual(
    parseMonitoringDetail({ ...meta, article, lines: [line], feedback: null }),
    { ...meta, article, lines: [line], feedback: null }
  )
  assert.throws(
    () =>
      parseMonitoringDetail({
        ...meta,
        article: {},
        lines: [],
        feedback: null,
      }),
    { code: "INVALID_RESPONSE" }
  )
})
