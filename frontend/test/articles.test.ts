import test from "node:test"
import assert from "node:assert/strict"
import { SessionError } from "../src/auth/session.ts"
import {
  ARTICLE_STATUS_LABELS,
  articleDetailPath,
  articleListPath,
  formatProgress,
  parseArticleDetail,
  parseArticleList,
  type ArticleDetailResponse,
  type ArticleListResponse,
} from "../src/articles/api.ts"

const summaryFixture = {
  id: "A492:0010452528:23-11-2026",
  storeCode: "A492",
  storeName: "Toko A",
  sku: "0010452528",
  skuName: "Artikel Contoh <script>alert(1)</script>",
  batch: "Batch : 23-11-2026",
  status: "PENDING",
  invoiceCount: 1,
  occurrenceCount: 2,
  totalQtyIncomplete: "3.5",
}

const lineFixtures = [
  {
    id: "0001",
    invoiceNo: "0012345678",
    invoiceDate: "11/20/2026 9:05:00",
    incompleteDate: "11/23/2026 10:15:30",
    channel: "POS",
    reason: "",
    qtyIncomplete: "1.25",
  },
  {
    id: "0002",
    invoiceNo: "0012345678",
    invoiceDate: "11/20/2026 9:05:00",
    incompleteDate: "11/23/2026 11:00:00",
    channel: "",
    reason: "Barang belum diterima",
    qtyIncomplete: "2.25",
  },
]

const listFixture = {
  items: [summaryFixture],
  batches: ["Batch : 23-11-2026"],
  page: 1,
  pageSize: 20,
  total: 1,
  fetchedAt: "2026-11-27T10:00:00.000Z",
  businessTimezone: "Asia/Jakarta",
}

const detailFixture = {
  article: summaryFixture,
  lines: lineFixtures,
  sourceVersion: "a".repeat(64),
  fetchedAt: "2026-11-27T10:00:00.000Z",
  businessTimezone: "Asia/Jakarta",
}

function assertInvalidResponse(fn: () => unknown) {
  assert.throws(
    fn,
    (error: unknown) =>
      error instanceof SessionError &&
      error.code === "INVALID_RESPONSE" &&
      error.status === 502
  )
}

test("articleDetailPath meng-encode ID tepat sekali dan articleListPath membentuk query aman", () => {
  assert.equal(
    articleDetailPath("A492:0010452528:23-11-2026"),
    "/articles/A492%3A0010452528%3A23-11-2026"
  )
  assert.equal(
    articleDetailPath("A492/0010452528?x=1#y"),
    "/articles/A492%2F0010452528%3Fx%3D1%23y"
  )

  const path = articleListPath({
    q: "A & B",
    batch: "",
    status: "ALL",
    page: 1,
    pageSize: 20,
  })
  const url = new URL(path, "https://example.invalid")
  assert.equal(url.pathname, "/articles")
  assert.equal(url.searchParams.get("q"), "A & B")
  assert.equal(url.searchParams.get("batch"), "")
  assert.equal(url.searchParams.get("status"), "ALL")
  assert.equal(url.searchParams.get("page"), "1")
  assert.equal(url.searchParams.get("pageSize"), "20")
  assert.equal(url.searchParams.has("store"), false)
})

test("parseArticleList dan parseArticleDetail mempertahankan nol awal, decimal string, dua lines, dan membuang field ekstra", () => {
  const parsedList: ArticleListResponse = parseArticleList({
    ...listFixture,
    extraRoot: "ignored",
    items: [
      {
        ...summaryFixture,
        totalUnrealizedSales: "999999",
        uploadBy: "secret-actor",
      },
    ],
  })

  assert.equal(parsedList.items.length, 1)
  assert.equal(parsedList.items[0].sku, "0010452528")
  assert.equal(parsedList.items[0].totalQtyIncomplete, "3.5")
  assert.equal("totalUnrealizedSales" in parsedList.items[0], false)
  assert.equal("uploadBy" in parsedList.items[0], false)
  assert.equal("extraRoot" in parsedList, false)
  assert.deepEqual(parsedList.batches, ["Batch : 23-11-2026"])
  assert.equal(parsedList.storeSummary, null)

  const parsedWithSummary = parseArticleList({
    ...listFixture,
    storeSummary: {
      total: 150,
      done: 20,
      pending: 127,
      review: 3,
      extraField: "ignored",
    },
  })
  assert.deepEqual(parsedWithSummary.storeSummary, {
    total: 150,
    done: 20,
    pending: 127,
    review: 3,
  })
  assert.equal("extraField" in (parsedWithSummary.storeSummary ?? {}), false)

  const parsedZeroSummary = parseArticleList({
    ...listFixture,
    items: [],
    batches: [],
    total: 0,
    storeSummary: { total: 0, done: 0, pending: 0, review: 0 },
  })
  assert.deepEqual(parsedZeroSummary.storeSummary, {
    total: 0,
    done: 0,
    pending: 0,
    review: 0,
  })

  const parsedDetail: ArticleDetailResponse = parseArticleDetail({
    ...detailFixture,
    extraRoot: "ignored",
    article: {
      ...summaryFixture,
      totalUnrealizedSales: "999999",
    },
    lines: lineFixtures.map((line) => ({
      ...line,
      unrealizedSales: "50000",
      sourceKey: "hidden-key-d",
    })),
  })

  assert.equal(parsedDetail.article.sku, "0010452528")
  assert.equal(parsedDetail.sourceVersion, "a".repeat(64))
  assert.equal(parsedDetail.lines.length, 2)
  assert.equal(parsedDetail.lines[0].id, "0001")
  assert.equal(parsedDetail.lines[0].invoiceNo, "0012345678")
  assert.equal(parsedDetail.lines[0].reason, "")
  assert.equal(parsedDetail.lines[1].id, "0002")
  assert.equal(parsedDetail.lines[1].invoiceNo, "0012345678")
  assert.equal(parsedDetail.lines[1].qtyIncomplete, "2.25")
  assert.equal("unrealizedSales" in parsedDetail.lines[0], false)
  assert.equal("sourceKey" in parsedDetail.lines[0], false)
  assert.equal("totalUnrealizedSales" in parsedDetail.article, false)

  assert.deepEqual(ARTICLE_STATUS_LABELS, {
    PENDING: "Belum Feedback",
    DONE: "Selesai",
    REVIEW: "Perlu Review",
  })

  const emptyNameList = parseArticleList({
    ...listFixture,
    items: [{ ...summaryFixture, skuName: "", storeName: "" }],
  })
  assert.equal(emptyNameList.items[0].skuName, "")
  assert.equal(emptyNameList.items[0].storeName, "")
})

test("parseArticleList menolak payload malformed dengan SessionError INVALID_RESPONSE 502", () => {
  const invalidPayloads: unknown[] = [
    null,
    "not-an-object",
    [],
    { ...listFixture, items: "not-array" },
    { ...listFixture, batches: "not-array" },
    { ...listFixture, batches: [""] },
    { ...listFixture, page: 0 },
    { ...listFixture, page: -1 },
    { ...listFixture, page: 1.5 },
    { ...listFixture, pageSize: 0 },
    { ...listFixture, total: -1 },
    { ...listFixture, fetchedAt: "not-a-date" },
    { ...listFixture, fetchedAt: "2026-11-27" },
    { ...listFixture, fetchedAt: "2026-13-45T99:99:99Z" },
    { ...listFixture, businessTimezone: "   " },
    { ...listFixture, items: [{ ...summaryFixture, status: "UNKNOWN" }] },
    { ...listFixture, items: [{ ...summaryFixture, sku: 10452528 }] },
    { ...listFixture, items: [{ ...summaryFixture, occurrenceCount: 0 }] },
    { ...listFixture, items: [{ ...summaryFixture, occurrenceCount: -1 }] },
    { ...listFixture, items: [{ ...summaryFixture, invoiceCount: 0 }] },
    { ...listFixture, items: [{ ...summaryFixture, invoiceCount: 3 }] },
    { ...listFixture, items: [{ ...summaryFixture, totalQtyIncomplete: "1,000" }] },
    { ...listFixture, items: [{ ...summaryFixture, totalQtyIncomplete: "0" }] },
    { ...listFixture, items: [{ ...summaryFixture, totalQtyIncomplete: "-1" }] },
    { ...listFixture, items: [{ ...summaryFixture, totalQtyIncomplete: 3.5 }] },
    {
      ...listFixture,
      storeSummary: { total: 150, done: 20, pending: 127, review: 4 },
    },
    {
      ...listFixture,
      storeSummary: { total: "150", done: 20, pending: 127, review: 3 },
    },
    {
      ...listFixture,
      storeSummary: { total: 1, done: -1, pending: 2, review: 0 },
    },
    {
      ...listFixture,
      storeSummary: { total: 1.5, done: 0.5, pending: 1, review: 0 },
    },
    { ...listFixture, storeSummary: null },
    { ...listFixture, storeSummary: [] },
    { ...listFixture, storeSummary: "150" },
  ]

  for (const payload of invalidPayloads) {
    assertInvalidResponse(() => parseArticleList(payload))
  }
})

test("formatProgress memformat 0/0, 20/150, hampir penuh 99,9%, dan penuh 100%", () => {
  assert.equal(formatProgress(0, 0), "—")
  assert.equal(formatProgress(0, 0, "0%"), "0%")
  assert.equal(formatProgress(0, 150, "0%"), "0%")
  assert.equal(formatProgress(20, 150, "0%"), "13,3%")
  assert.equal(formatProgress(9999, 10000, "0%"), "99,9%")
  assert.equal(formatProgress(1499, 1500, "0%"), "99,9%")
  assert.equal(formatProgress(150, 150, "0%"), "100%")
})

test("parseArticleDetail menolak payload malformed, jumlah lines tidak cocok, dan ID line duplikat", () => {
  const invalidDetails: unknown[] = [
    null,
    [],
    { ...detailFixture, article: null },
    { ...detailFixture, lines: "not-array" },
    { ...detailFixture, lines: [lineFixtures[0]] },
    {
      ...detailFixture,
      lines: [lineFixtures[0], { ...lineFixtures[1], id: lineFixtures[0].id }],
    },
    {
      ...detailFixture,
      lines: [{ ...lineFixtures[0], qtyIncomplete: "1,25" }, lineFixtures[1]],
    },
    {
      ...detailFixture,
      lines: [{ ...lineFixtures[0], qtyIncomplete: "0.00" }, lineFixtures[1]],
    },
    {
      ...detailFixture,
      lines: [{ ...lineFixtures[0], invoiceNo: 12345678 }, lineFixtures[1]],
    },
    {
      ...detailFixture,
      lines: [{ ...lineFixtures[0], reason: null }, lineFixtures[1]],
    },
    { ...detailFixture, sourceVersion: undefined },
    { ...detailFixture, sourceVersion: "A".repeat(64) },
    { ...detailFixture, sourceVersion: "a".repeat(63) },
    { ...detailFixture, sourceVersion: "a".repeat(65) },
    { ...detailFixture, sourceVersion: "g".repeat(64) },
    { ...detailFixture, sourceVersion: 12345 },
    { ...detailFixture, fetchedAt: "invalid" },
    { ...detailFixture, businessTimezone: "" },
  ]

  for (const payload of invalidDetails) {
    assertInvalidResponse(() => parseArticleDetail(payload))
  }
})
