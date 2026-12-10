import { sourceVersion } from './bucket-source.js'
import { fault } from './errors.js'
import { assertStoreScope } from './guards.js'

const ALLOWED_QUERY_KEYS = new Set(['q', 'batch', 'status', 'page', 'pageSize'])
const ALLOWED_STATUSES = new Set(['ALL', 'PENDING', 'DONE', 'REVIEW'])
const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function batchSortKey(batch) {
  return `${batch.slice(14, 18)}${batch.slice(11, 13)}${batch.slice(8, 10)}`
}

export function sumDecimals(values) {
  const scale = values.reduce(
    (max, value) => Math.max(max, (value.split('.')[1] ?? '').length),
    0,
  )
  const total = values.reduce((sum, value) => {
    const [whole, fraction = ''] = value.split('.')
    return sum + BigInt(whole + fraction.padEnd(scale, '0'))
  }, 0n)
  if (scale === 0) return String(total)
  const digits = String(total).padStart(scale + 1, '0')
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return digits.slice(0, -scale) + (fraction ? `.${fraction}` : '')
}

export function parseArticleQuery(query) {
  if (query === null || typeof query !== 'object' || Array.isArray(query)) {
    throw fault('INVALID_REQUEST')
  }

  for (const [key, value] of Object.entries(query)) {
    if (!ALLOWED_QUERY_KEYS.has(key) || typeof value !== 'string') {
      throw fault('INVALID_REQUEST')
    }
  }

  const q = (query.q ?? '').trim()
  const batch = query.batch ?? ''
  const status = query.status ?? 'ALL'

  if (q.length > 100 || batch.length > 64 || !ALLOWED_STATUSES.has(status)) {
    throw fault('INVALID_REQUEST')
  }

  function integer(value, fallback, max) {
    if (value === undefined) return fallback
    if (!POSITIVE_INTEGER_PATTERN.test(value)) throw fault('INVALID_REQUEST')
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number > max) throw fault('INVALID_REQUEST')
    return number
  }

  return {
    q,
    batch,
    status,
    page: integer(query.page, 1, 100000),
    pageSize: integer(query.pageSize, 20, 100),
  }
}

function resolveStatus(rows, feedback) {
  const allNotDone = rows.every(row => row.sourceStatus === 'Not Done')
  const allDownloadEmpty = rows.every(row => row.downloadStatus === '')
  if (!feedback && allNotDone && allDownloadEmpty) {
    return 'PENDING'
  }

  const allDone = rows.every(row => row.sourceStatus === 'Done')
  const allDownloadNo = rows.every(row => row.downloadStatus === 'NO')
  if (feedback && feedback.workStatus === 'Not Done' && allDone && allDownloadNo) {
    return 'DONE'
  }

  return 'REVIEW'
}

export function validateArticleId(id) {
  if (typeof id !== 'string' || id.trim() === '' || id.length > 256) {
    throw fault('INVALID_REQUEST')
  }
  return id
}

export function requirePrincipalStoreCode(principal) {
  if (!principal || typeof principal.storeCode !== 'string' || principal.storeCode === '') {
    throw fault('NOT_FOUND')
  }
  return principal.storeCode
}

function mergeOptionalName(current, candidate) {
  const currentTrimmed = current.trim()
  const candidateTrimmed = candidate.trim()
  if (currentTrimmed === '') return candidate
  if (candidateTrimmed === '') return current
  if (current !== candidate) {
    throw fault('SERVICE_UNAVAILABLE')
  }
  return current
}

function buildGroups(feedbacks, rowsToGroup) {
  const feedbackById = new Map()
  for (const feedback of feedbacks) {
    if (feedbackById.has(feedback.id)) {
      throw fault('SERVICE_UNAVAILABLE')
    }
    feedbackById.set(feedback.id, feedback)
  }

  const rowsByGroup = new Map()

  for (const row of rowsToGroup) {
    const existing = rowsByGroup.get(row.groupId)
    if (!existing) {
      rowsByGroup.set(row.groupId, {
        rows: [row],
        storeName: row.storeName,
        skuName: row.skuName,
      })
      continue
    }

    const first = existing.rows[0]
    if (
      row.storeCode !== first.storeCode
      || row.sku !== first.sku
      || row.batch !== first.batch
    ) {
      throw fault('SERVICE_UNAVAILABLE')
    }
    existing.storeName = mergeOptionalName(existing.storeName, row.storeName)
    existing.skuName = mergeOptionalName(existing.skuName, row.skuName)
    existing.rows.push(row)
  }

  const groups = []
  const groupsById = new Map()
  const batchSet = new Set()

  for (const [groupId, group] of rowsByGroup.entries()) {
    const { rows, storeName, skuName } = group
    const first = rows[0]
    const feedback = feedbackById.get(groupId) ?? null
    if (feedback) {
      if (
        feedback.storeCode !== first.storeCode
        || feedback.sku !== first.sku
        || feedback.batch !== first.batch
      ) {
        throw fault('SERVICE_UNAVAILABLE')
      }
    }

    const summary = {
      id: first.groupId,
      storeCode: first.storeCode,
      storeName,
      sku: first.sku,
      skuName,
      batch: first.batch,
      status: resolveStatus(rows, feedback),
      invoiceCount: new Set(rows.map(row => row.invoiceNo)).size,
      occurrenceCount: rows.length,
      totalQtyIncomplete: sumDecimals(rows.map(row => row.qtyIncomplete)),
    }

    const entry = {
      summary,
      rows,
      feedback,
      sortBatch: batchSortKey(first.batch),
    }

    groups.push(entry)
    groupsById.set(groupId, entry)
    batchSet.add(first.batch)
  }

  groups.sort((a, b) => (
    compareText(b.sortBatch, a.sortBatch)
    || compareText(a.summary.sku, b.summary.sku)
    || compareText(a.summary.id, b.summary.id)
  ))

  const batches = Array.from(batchSet).sort((a, b) => (
    compareText(batchSortKey(b), batchSortKey(a))
  ))

  return { groups, groupsById, batches }
}

export function buildStoreGroups(snapshot, storeCode) {
  return buildGroups(snapshot.feedbacks, snapshot.rows.filter(row => row.storeCode === storeCode))
}

export function buildMonitoringGroups(snapshot) {
  return buildGroups(snapshot.feedbacks, snapshot.rows)
}

export function toArticleLines(rows) {
  return rows.map(row => ({
    id: row.id,
    invoiceNo: row.invoiceNo,
    invoiceDate: row.invoiceDate,
    incompleteDate: row.incompleteDate,
    channel: row.channel,
    reason: row.reason,
    qtyIncomplete: row.qtyIncomplete,
  }))
}

export function createArticleService({ loadBucketSource }) {
  return {
    async list(principal, query) {
      const storeCode = requirePrincipalStoreCode(principal)
      const snapshot = await loadBucketSource()
      const { groups, batches } = buildStoreGroups(snapshot, storeCode)

      const storeSummary = { total: groups.length, done: 0, pending: 0, review: 0 }
      const summaryKeys = { DONE: 'done', PENDING: 'pending', REVIEW: 'review' }
      for (const { summary } of groups) {
        storeSummary[summaryKeys[summary.status]] += 1
      }

      const qLower = query.q.toLowerCase()
      const filtered = groups.filter(({ summary }) => {
        if (query.batch !== '' && summary.batch !== query.batch) return false
        if (query.status !== 'ALL' && summary.status !== query.status) return false
        if (
          qLower !== ''
          && !summary.sku.toLowerCase().includes(qLower)
          && !summary.skuName.toLowerCase().includes(qLower)
        ) {
          return false
        }
        return true
      })

      const start = (query.page - 1) * query.pageSize
      const items = filtered
        .slice(start, start + query.pageSize)
        .map(entry => entry.summary)

      return {
        items,
        batches,
        storeSummary,
        page: query.page,
        pageSize: query.pageSize,
        total: filtered.length,
        fetchedAt: snapshot.fetchedAt,
        businessTimezone: snapshot.businessTimezone,
      }
    },

    async detail(principal, id) {
      validateArticleId(id)
      const storeCode = requirePrincipalStoreCode(principal)
      const snapshot = await loadBucketSource()
      const { groupsById } = buildStoreGroups(snapshot, storeCode)

      const entry = groupsById.get(id)
      if (!entry) {
        throw fault('NOT_FOUND')
      }

      assertStoreScope(principal, entry.summary.storeCode)

      const lines = toArticleLines(entry.rows)

      return {
        article: entry.summary,
        lines,
        sourceVersion: sourceVersion(entry.rows),
        fetchedAt: snapshot.fetchedAt,
        businessTimezone: snapshot.businessTimezone,
      }
    },
  }
}
