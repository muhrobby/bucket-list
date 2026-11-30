import { fault } from './errors.js'
import { IMPORT_LIMITS, INPUT_KEYS, TEMPLATE_VERSION } from './feedback-import-contract.js'

const MAX_SERIALIZED_BYTES = 512 * 1024
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const HEX64_PATTERN = /^[0-9a-f]{64}$/

function serviceUnavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== ''
}

function isSafeInt(value) {
  return Number.isSafeInteger(value)
}

function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

function isValidOption(option) {
  return option !== null && typeof option === 'object'
    && isNonEmptyString(option.id) && option.id.length <= 64
    && isNonEmptyString(option.label) && option.label.length <= 256
    && isNonEmptyString(option.kind) && option.kind.length <= 32
}

function normalizeSnapshot(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  if (!isUuid(value.id)) throw serviceUnavailable()
  if (value.version !== TEMPLATE_VERSION) throw serviceUnavailable()
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (!isSafeInt(value.createdAt) || !isSafeInt(value.expiresAt)) throw serviceUnavailable()
  if (value.expiresAt <= value.createdAt) throw serviceUnavailable()

  if (!Array.isArray(value.articles)) throw serviceUnavailable()
  if (value.articles.length === 0 || value.articles.length > IMPORT_LIMITS.articles) throw serviceUnavailable()

  const seen = new Set()
  const articles = value.articles.map((article) => {
    if (article === null || typeof article !== 'object') throw serviceUnavailable()
    if (!isNonEmptyString(article.id) || seen.has(article.id)) throw serviceUnavailable()
    seen.add(article.id)
    if (typeof article.sourceVersion !== 'string' || !HEX64_PATTERN.test(article.sourceVersion)) {
      throw serviceUnavailable()
    }
    const cells = article.sourceCells
    if (!Array.isArray(cells) || cells.length !== 7) throw serviceUnavailable()
    if (!cells.every(cell => typeof cell === 'string' && cell.length <= 1024)) throw serviceUnavailable()
    if (cells[0] !== article.id) throw serviceUnavailable()
    if (cells[1] !== article.sourceVersion) throw serviceUnavailable()
    if (cells[2] !== value.storeCode) throw serviceUnavailable()
    return { id: article.id, sourceVersion: article.sourceVersion, sourceCells: [...cells] }
  })

  for (const list of [value.tpSlocs, value.reasons]) {
    if (!Array.isArray(list) || !list.every(isValidOption)) throw serviceUnavailable()
  }

  return {
    id: value.id.toLowerCase(),
    version: TEMPLATE_VERSION,
    actorId: value.actorId,
    storeCode: value.storeCode,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    articles,
    tpSlocs: value.tpSlocs.map(option => ({ id: option.id, label: option.label, kind: option.kind })),
    reasons: value.reasons.map(option => ({ id: option.id, label: option.label, kind: option.kind })),
  }
}

function normalizePreview(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  if (!isUuid(value.id) || !isUuid(value.exportId)) throw serviceUnavailable()
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (!isSafeInt(value.expiresAt)) throw serviceUnavailable()
  if (typeof value.digest !== 'string' || !HEX64_PATTERN.test(value.digest)) throw serviceUnavailable()

  if (!Array.isArray(value.rows) || value.rows.length === 0) throw serviceUnavailable()
  if (value.rows.length > IMPORT_LIMITS.articles) throw serviceUnavailable()

  const seen = new Set()
  const rows = value.rows.map((row) => {
    if (row === null || typeof row !== 'object') throw serviceUnavailable()
    if (!isNonEmptyString(row.articleId) || row.articleId.length > 256 || seen.has(row.articleId)) {
      throw serviceUnavailable()
    }
    seen.add(row.articleId)
    if (!isSafeInt(row.excelRow) || row.excelRow < 1) throw serviceUnavailable()

    const body = row.body
    if (body === null || typeof body !== 'object') throw serviceUnavailable()
    if (typeof body.sourceVersion !== 'string' || !HEX64_PATTERN.test(body.sourceVersion)) {
      throw serviceUnavailable()
    }
    if (!INPUT_KEYS.every(key => typeof body[key] === 'string')) throw serviceUnavailable()
    if (body.tpSlocId.length > 64 || body.reasonId.length > 64) throw serviceUnavailable()
    if (body.qtyTp.length > 32 || body.detailReason.length > 2000) throw serviceUnavailable()
    for (const key of ['articleDocument', 'receipt', 'previousDestination', 'previousDocument']) {
      if (body[key].length > 256) throw serviceUnavailable()
    }

    return {
      articleId: row.articleId,
      excelRow: row.excelRow,
      body: {
        sourceVersion: body.sourceVersion,
        ...Object.fromEntries(INPUT_KEYS.map(key => [key, body[key]])),
      },
    }
  })

  return {
    id: value.id.toLowerCase(),
    exportId: value.exportId.toLowerCase(),
    actorId: value.actorId,
    storeCode: value.storeCode,
    expiresAt: value.expiresAt,
    rows,
    digest: value.digest,
  }
}

function serialize(value) {
  const raw = JSON.stringify(value)
  if (Buffer.byteLength(raw, 'utf8') > MAX_SERIALIZED_BYTES) throw serviceUnavailable()
  return raw
}

export function createFeedbackImportStore({ client, namespace, now = Date.now } = {}) {
  if (!client || typeof client !== 'object') throw serviceUnavailable()
  if (typeof namespace !== 'string' || namespace.trim() === '') throw serviceUnavailable()

  function exportKey(id) {
    return `${namespace}:feedback-export:${id}`
  }

  function previewKey(id) {
    return `${namespace}:feedback-preview:${id}`
  }

  async function writeOnce(key, value) {
    const raw = serialize(value)
    let result
    try {
      result = await client.set(key, raw, {
        condition: 'NX',
        expiration: { type: 'EXAT', value: Math.ceil(value.expiresAt / 1000) },
      })
    } catch {
      throw serviceUnavailable()
    }
    if (result !== 'OK') throw serviceUnavailable()
  }

  async function readStrict(key) {
    let raw
    try {
      raw = await client.get(key)
    } catch {
      throw serviceUnavailable()
    }
    if (raw === null) return null
    if (typeof raw !== 'string') throw serviceUnavailable()
    try {
      return JSON.parse(raw)
    } catch {
      throw serviceUnavailable()
    }
  }

  return {
    async createExport(snapshot) {
      const value = normalizeSnapshot(snapshot)
      if (value.expiresAt <= now()) throw serviceUnavailable()
      await writeOnce(exportKey(value.id), value)
    },

    async getExport(exportId) {
      if (!isUuid(exportId)) throw serviceUnavailable()
      const id = exportId.toLowerCase()
      const raw = await readStrict(exportKey(id))
      if (raw === null) return null
      const value = normalizeSnapshot(raw)
      if (value.id !== id) throw serviceUnavailable()
      if (value.expiresAt <= now()) return null
      return value
    },

    async createPreview(preview) {
      const value = normalizePreview(preview)
      if (value.expiresAt <= now()) throw serviceUnavailable()
      await writeOnce(previewKey(value.id), value)
    },

    async getPreview(previewId) {
      if (!isUuid(previewId)) throw serviceUnavailable()
      const id = previewId.toLowerCase()
      const raw = await readStrict(previewKey(id))
      if (raw === null) return null
      const value = normalizePreview(raw)
      if (value.id !== id) throw serviceUnavailable()
      if (value.expiresAt <= now()) return null
      return value
    },
  }
}