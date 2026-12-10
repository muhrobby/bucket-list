import { buildMonitoringGroups, parseArticleQuery, toArticleLines, validateArticleId } from './articles.js'
import { validBatch } from './bucket-source.js'
import { fault } from './errors.js'
import { toFeedbackView } from './feedback.js'

export function parseMonitoringQuery(kind, query) {
  const keys = kind === 'summary' ? ['batch']
    : kind === 'list' ? ['batch', 'storeCode', 'status', 'q', 'page', 'pageSize'] : ['batch', 'storeCode']
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw fault('INVALID_REQUEST')
  for (const [key, value] of Object.entries(query)) {
    if (!keys.includes(key) || typeof value !== 'string' || value === '') throw fault('INVALID_REQUEST')
  }
  const { batch, storeCode } = query
  if (!(kind === 'summary' && batch === undefined) && !validBatch(batch)) throw fault('INVALID_REQUEST')
  if (kind === 'summary') return { batch }
  if (typeof storeCode !== 'string' || !storeCode.trim() || storeCode.length > 256) throw fault('INVALID_REQUEST')
  if (kind === 'detail') return { batch, storeCode }
  const { q, page, pageSize } = parseArticleQuery({ q: query.q ?? '', page: query.page ?? '1', pageSize: query.pageSize ?? '20' })
  const status = query.status ?? 'ALL'
  if (!['ALL', 'DONE', 'PENDING'].includes(status)) throw fault('INVALID_REQUEST')
   return { batch, storeCode, status, q, page, pageSize }
}

const statusKey = { DONE: 'done', PENDING: 'pending', REVIEW: 'review' }

export function createMonitoringService({ loadBucketSource }) {
  async function read() {
    const snapshot = await loadBucketSource()
    return {
      ...buildMonitoringGroups(snapshot),
      meta: { fetchedAt: snapshot.fetchedAt, businessTimezone: snapshot.businessTimezone },
    }
  }

  return {
    async summary({ batch }) {
      const { groups, batches, meta } = await read()
      const activeBatch = batch ?? batches[0] ?? null
      const byStore = new Map()
      for (const { summary } of groups) {
        if (summary.batch !== activeBatch) continue
        const { storeCode, storeName, status } = summary
        const store = byStore.get(storeCode) ?? { storeCode, storeName: '', total: 0, done: 0, pending: 0, review: 0 }
        if (!store.storeName && storeName.trim()) store.storeName = storeName
        store.total++
        store[statusKey[status]]++
        byStore.set(storeCode, store)
      }
      const stores = Array.from(byStore.values()).sort((a, b) => a.storeCode < b.storeCode ? -1 : a.storeCode > b.storeCode ? 1 : 0)
      return { batches, activeBatch, stores, ...meta }
    },
    async list({ batch, storeCode, status = 'ALL', q = '', page, pageSize }) {
      const { groups, meta } = await read()
      const qLower = q.toLowerCase()
      const items = groups.map(group => group.summary).filter(item => item.batch === batch && item.storeCode === storeCode && (status === 'ALL' || item.status === status || (status === 'PENDING' && item.status === 'REVIEW')) && (qLower === '' || item.sku.toLowerCase().includes(qLower) || item.skuName.toLowerCase().includes(qLower)))
      const start = (page - 1) * pageSize
      return { items: items.slice(start, start + pageSize), page, pageSize, total: items.length, ...meta }
    },
    async detail({ batch, storeCode, id }) {
      validateArticleId(id)
      const { groupsById, meta } = await read()
      const entry = groupsById.get(id)
      if (!entry || entry.summary.batch !== batch || entry.summary.storeCode !== storeCode) throw fault('NOT_FOUND')
      return { article: entry.summary, lines: toArticleLines(entry.rows), feedback: toFeedbackView(entry.feedback), ...meta }
    },
  }
}
