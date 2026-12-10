import { fault } from './errors.js'
import {
  IMPORT_LIMITS,
  INPUT_KEYS,
  PROGRESSIVE_LIMITS,
  TEMPLATE_VERSION,
  TEMPLATE_VERSION_V2,
} from './feedback-import-contract.js'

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
  if (value.version !== TEMPLATE_VERSION && value.version !== TEMPLATE_VERSION_V2) {
    throw serviceUnavailable()
  }
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (!isSafeInt(value.createdAt) || !isSafeInt(value.expiresAt)) throw serviceUnavailable()
  if (value.expiresAt <= value.createdAt) throw serviceUnavailable()

  const maxArticles = value.version === TEMPLATE_VERSION_V2
    ? PROGRESSIVE_LIMITS.articlesPerPart
    : IMPORT_LIMITS.articles
  if (!Array.isArray(value.articles)) throw serviceUnavailable()
  if (value.articles.length === 0 || value.articles.length > maxArticles) throw serviceUnavailable()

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

  if (value.sourceOperationId !== undefined) {
    if (value.version !== TEMPLATE_VERSION_V2 || !isUuid(value.sourceOperationId)) {
      throw serviceUnavailable()
    }
  }

  for (const list of [value.tpSlocs, value.reasons]) {
    if (!Array.isArray(list) || !list.every(isValidOption)) throw serviceUnavailable()
  }

  const normalized = {
    id: value.id.toLowerCase(),
    version: value.version,
    actorId: value.actorId,
    storeCode: value.storeCode,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    articles,
    tpSlocs: value.tpSlocs.map(option => ({ id: option.id, label: option.label, kind: option.kind })),
    reasons: value.reasons.map(option => ({ id: option.id, label: option.label, kind: option.kind })),
  }
  if (value.sourceOperationId !== undefined) {
    normalized.sourceOperationId = value.sourceOperationId.toLowerCase()
  }
  return normalized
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

function normalizeCounts(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  const keys = [
    'articleCount',
    'readyCount',
    'blankCount',
    'invalidCount',
    'deferredCount',
    'skippedCount',
    'operatorCount',
    'remainingCount',
  ]
  const out = {}
  for (const key of keys) {
    if (!isSafeInt(value[key]) || value[key] < 0) throw serviceUnavailable()
    out[key] = value[key]
  }
  if (
    out.articleCount !== out.readyCount + out.blankCount + out.invalidCount + out.deferredCount + out.skippedCount
    || out.remainingCount !== out.blankCount + out.invalidCount + out.deferredCount
    || out.operatorCount > out.skippedCount
  ) {
    throw serviceUnavailable()
  }
  return out
}

function normalizeOperation(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  if (!isUuid(value.id) || !isUuid(value.exportId)) throw serviceUnavailable()
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (!isSafeInt(value.createdAt) || !isSafeInt(value.expiresAt) || !isSafeInt(value.recoveryExpiresAt)) {
    throw serviceUnavailable()
  }
  if (value.expiresAt <= value.createdAt || value.recoveryExpiresAt < value.expiresAt) {
    throw serviceUnavailable()
  }
  if (!isNonEmptyString(value.businessTimezone) || value.businessTimezone.length > 64) {
    throw serviceUnavailable()
  }

  const counts = normalizeCounts(value.counts)
  if (counts.readyCount === 0 || counts.readyCount > IMPORT_LIMITS.articles) throw serviceUnavailable()

  if (!Array.isArray(value.selectedArticles) || value.selectedArticles.length !== counts.readyCount) {
    throw serviceUnavailable()
  }
  const seen = new Set()
  const selectedArticles = value.selectedArticles.map((article) => {
    if (article === null || typeof article !== 'object') throw serviceUnavailable()
    if (!isNonEmptyString(article.id) || article.id.length > 256 || seen.has(article.id)) {
      throw serviceUnavailable()
    }
    seen.add(article.id)
    if (typeof article.sourceVersion !== 'string' || !HEX64_PATTERN.test(article.sourceVersion)) {
      throw serviceUnavailable()
    }
    return { id: article.id, sourceVersion: article.sourceVersion }
  })

  if (counts.remainingCount === 0) {
    if (value.correctionId !== null) throw serviceUnavailable()
  } else if (!isUuid(value.correctionId)) {
    throw serviceUnavailable()
  }

  return {
    id: value.id.toLowerCase(),
    exportId: value.exportId.toLowerCase(),
    actorId: value.actorId,
    storeCode: value.storeCode,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    recoveryExpiresAt: value.recoveryExpiresAt,
    businessTimezone: value.businessTimezone,
    counts,
    selectedArticles,
    correctionId: value.correctionId === null ? null : value.correctionId.toLowerCase(),
  }
}

function normalizeCorrection(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  if (!isUuid(value.id)) throw serviceUnavailable()
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (value.sourceOperationId !== null && !isUuid(value.sourceOperationId)) throw serviceUnavailable()
  if (!isSafeInt(value.createdAt) || !isSafeInt(value.expiresAt) || value.expiresAt <= value.createdAt) {
    throw serviceUnavailable()
  }
  if (
    !isSafeInt(value.articleCount) || value.articleCount <= 0
    || !isSafeInt(value.editableCount) || value.editableCount < 0
    || !isSafeInt(value.operatorCount) || value.operatorCount < 0
    || !isSafeInt(value.partCount) || value.partCount <= 0 || value.partCount > PROGRESSIVE_LIMITS.maxParts
  ) {
    throw serviceUnavailable()
  }
  if (!Array.isArray(value.partIds) || value.partIds.length !== value.partCount) {
    throw serviceUnavailable()
  }
  const seen = new Set()
  const partIds = value.partIds.map((partId) => {
    if (!isUuid(partId)) throw serviceUnavailable()
    const normalized = partId.toLowerCase()
    if (seen.has(normalized)) throw serviceUnavailable()
    seen.add(normalized)
    return normalized
  })

  return {
    id: value.id.toLowerCase(),
    actorId: value.actorId,
    storeCode: value.storeCode,
    sourceOperationId: value.sourceOperationId === null ? null : value.sourceOperationId.toLowerCase(),
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    articleCount: value.articleCount,
    editableCount: value.editableCount,
    operatorCount: value.operatorCount,
    partCount: value.partCount,
    partIds,
  }
}

function normalizeCorrectionPart(value) {
  if (value === null || typeof value !== 'object') throw serviceUnavailable()
  if (!isUuid(value.id) || !isUuid(value.correctionId)) throw serviceUnavailable()
  if (!isNonEmptyString(value.actorId) || !isNonEmptyString(value.storeCode)) throw serviceUnavailable()
  if (!isSafeInt(value.expiresAt)) throw serviceUnavailable()
  if (
    !Array.isArray(value.rows)
    || value.rows.length === 0
    || value.rows.length > PROGRESSIVE_LIMITS.articlesPerPart
  ) {
    throw serviceUnavailable()
  }

  const seen = new Set()
  const rows = value.rows.map((row) => {
    if (row === null || typeof row !== 'object') throw serviceUnavailable()
    if (!isNonEmptyString(row.articleId) || row.articleId.length > 256 || seen.has(row.articleId)) {
      throw serviceUnavailable()
    }
    seen.add(row.articleId)
    if (!isSafeInt(row.excelRow) || row.excelRow < 1) throw serviceUnavailable()
    if (!Array.isArray(row.inputCells) || row.inputCells.length !== INPUT_KEYS.length) {
      throw serviceUnavailable()
    }
    if (!row.inputCells.every(cell => typeof cell === 'string' && cell.length <= 2048)) {
      throw serviceUnavailable()
    }
    return {
      articleId: row.articleId,
      excelRow: row.excelRow,
      inputCells: [...row.inputCells],
    }
  })

  if (!Array.isArray(value.issues)) throw serviceUnavailable()
  const issues = value.issues.map((issue) => {
    if (issue === null || typeof issue !== 'object') throw serviceUnavailable()
    if (
      !isSafeInt(issue.row) || issue.row < 0
      || !isNonEmptyString(issue.column) || issue.column.length > 64
      || !isNonEmptyString(issue.code) || issue.code.length > 64
      || !isNonEmptyString(issue.message) || issue.message.length > 512
    ) {
      throw serviceUnavailable()
    }
    return {
      row: issue.row,
      column: issue.column,
      code: issue.code,
      message: issue.message,
    }
  })

  return {
    id: value.id.toLowerCase(),
    correctionId: value.correctionId.toLowerCase(),
    actorId: value.actorId,
    storeCode: value.storeCode,
    expiresAt: value.expiresAt,
    rows,
    issues,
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

  function operationKey(id) {
    return `${namespace}:feedback-operation:${id}`
  }

  function correctionKey(id) {
    return `${namespace}:feedback-correction:${id}`
  }

  function correctionPartKey(id) {
    return `${namespace}:feedback-correction-part:${id}`
  }

  async function writeOnce(key, value, expiresAt = value.expiresAt) {
    const raw = serialize(value)
    let result
    try {
      result = await client.set(key, raw, {
        condition: 'NX',
        expiration: { type: 'EXAT', value: Math.ceil(expiresAt / 1000) },
      })
    } catch {
      throw serviceUnavailable()
    }
    if (result !== 'OK') throw serviceUnavailable()
  }

  async function deleteKey(key) {
    if (typeof client.del !== 'function') return
    try {
      await client.del(key)
    } catch {
      throw serviceUnavailable()
    }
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

    async deleteExport(exportId) {
      if (!isUuid(exportId)) throw serviceUnavailable()
      await deleteKey(exportKey(exportId.toLowerCase()))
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

    async deletePreview(previewId) {
      if (!isUuid(previewId)) throw serviceUnavailable()
      await deleteKey(previewKey(previewId.toLowerCase()))
    },

    async createOperation(operation) {
      const value = normalizeOperation(operation)
      if (value.recoveryExpiresAt <= now()) throw serviceUnavailable()
      await writeOnce(operationKey(value.id), value, value.recoveryExpiresAt)
    },

    async getOperation(operationId) {
      if (!isUuid(operationId)) throw serviceUnavailable()
      const id = operationId.toLowerCase()
      const raw = await readStrict(operationKey(id))
      if (raw === null) return null
      const value = normalizeOperation(raw)
      if (value.id !== id) throw serviceUnavailable()
      if (value.recoveryExpiresAt <= now()) return null
      return value
    },

    async deleteOperation(operationId) {
      if (!isUuid(operationId)) throw serviceUnavailable()
      await deleteKey(operationKey(operationId.toLowerCase()))
    },

    async createCorrection(correction) {
      const value = normalizeCorrection(correction)
      if (value.expiresAt <= now()) throw serviceUnavailable()
      await writeOnce(correctionKey(value.id), value)
    },

    async getCorrection(correctionId) {
      if (!isUuid(correctionId)) throw serviceUnavailable()
      const id = correctionId.toLowerCase()
      const raw = await readStrict(correctionKey(id))
      if (raw === null) return null
      const value = normalizeCorrection(raw)
      if (value.id !== id) throw serviceUnavailable()
      if (value.expiresAt <= now()) return null
      return value
    },

    async deleteCorrection(correctionId) {
      if (!isUuid(correctionId)) throw serviceUnavailable()
      await deleteKey(correctionKey(correctionId.toLowerCase()))
    },

    async createCorrectionPart(part) {
      const value = normalizeCorrectionPart(part)
      if (value.expiresAt <= now()) throw serviceUnavailable()
      await writeOnce(correctionPartKey(value.id), value)
    },

    async getCorrectionPart(partId) {
      if (!isUuid(partId)) throw serviceUnavailable()
      const id = partId.toLowerCase()
      const raw = await readStrict(correctionPartKey(id))
      if (raw === null) return null
      const value = normalizeCorrectionPart(raw)
      if (value.id !== id) throw serviceUnavailable()
      if (value.expiresAt <= now()) return null
      return value
    },

    async deleteCorrectionPart(partId) {
      if (!isUuid(partId)) throw serviceUnavailable()
      await deleteKey(correctionPartKey(partId.toLowerCase()))
    },
  }
}