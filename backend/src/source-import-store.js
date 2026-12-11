import { fault } from './errors.js'

/** Redis-backed preview TTL and permanent operation/key journal. Namespace scoped to spreadsheet. */
export function createSourceImportStore({ client, namespace }) {
  if (!client || typeof namespace !== 'string' || !namespace) throw fault('SERVICE_UNAVAILABLE')
  const key = (kind, id) => `${namespace}:source-import:${kind}:${id}`
  async function get(kind, id) {
    try {
      const raw = await client.get(key(kind, id))
      if (raw === null) return null
      if (typeof raw !== 'string') throw fault('SERVICE_UNAVAILABLE')
      return JSON.parse(raw)
    } catch {
      throw fault('SERVICE_UNAVAILABLE')
    }
  }
  async function create(kind, value, options) {
    try {
      const result = await client.set(key(kind, value.id), JSON.stringify(value), { condition: 'NX', ...options })
      if (result !== 'OK') throw fault('SERVICE_UNAVAILABLE')
    } catch {
      throw fault('SERVICE_UNAVAILABLE')
    }
  }
  return {
    createPreview: value => create('preview', value, { expiration: { type: 'EXAT', value: Math.ceil(value.expiresAt / 1000) } }),
    getPreview: id => get('preview', id),
    createOperation: value => create('operation', value),
    getOperation: id => get('operation', id),
    async updateOperation(value) {
      try {
        if (await client.set(key('operation', value.id), JSON.stringify(value), { condition: 'XX' }) !== 'OK') throw fault('SERVICE_UNAVAILABLE')
      } catch { throw fault('SERVICE_UNAVAILABLE') }
    },
    async reserve(sourceKey, operationId) {
      try {
        const result = await client.set(key('key', sourceKey), operationId, { condition: 'NX' })
        if (result === 'OK') return true
        if (result === null) return false
      } catch { /* fail closed */ }
      throw fault('SERVICE_UNAVAILABLE')
    },
  }
}
