import { createHash } from 'node:crypto'
import {
  buildStoreGroups,
  requirePrincipalStoreCode,
  sumDecimals,
  validateArticleId,
} from './articles.js'
import { sourceVersion } from './bucket-source.js'
import { fault } from './errors.js'
import { assertStoreScope } from './guards.js'

const SUBMIT_FEEDBACK_KEYS = [
  'sourceVersion',
  'tpSlocId',
  'qtyTp',
  'articleDocument',
  'reasonId',
  'receipt',
  'previousDestination',
  'previousDocument',
  'detailReason',
]

const SOURCE_VERSION_PATTERN = /^[a-f0-9]{64}$/
const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const POSITIVE_DIGIT_PATTERN = /[1-9]/

const MAX_LENGTHS = {
  masterId: 64,
  qtyTp: 32,
  text: 256,
  detailReason: 2000,
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidPositiveDecimal(value) {
  return DECIMAL_PATTERN.test(value) && POSITIVE_DIGIT_PATTERN.test(value)
}

export function validateFeedbackBodyShape(body) {
  if (!isPlainObject(body)) {
    throw fault('INVALID_REQUEST')
  }

  const keys = Object.keys(body)
  if (keys.length !== SUBMIT_FEEDBACK_KEYS.length) {
    throw fault('INVALID_REQUEST')
  }

  for (const key of SUBMIT_FEEDBACK_KEYS) {
    if (!Object.hasOwn(body, key) || typeof body[key] !== 'string') {
      throw fault('INVALID_REQUEST')
    }
  }

  const sourceVersionValue = body.sourceVersion
  if (!SOURCE_VERSION_PATTERN.test(sourceVersionValue)) {
    throw fault('INVALID_REQUEST')
  }

  const tpSlocId = body.tpSlocId
  const reasonId = body.reasonId
  const qtyTp = body.qtyTp.trim()
  const articleDocument = body.articleDocument.trim()
  const receipt = body.receipt.trim()
  const previousDestination = body.previousDestination.trim()
  const previousDocument = body.previousDocument.trim()
  const detailReason = body.detailReason.trim()

  if (
    tpSlocId.length > MAX_LENGTHS.masterId
    || reasonId.length > MAX_LENGTHS.masterId
    || qtyTp.length > MAX_LENGTHS.qtyTp
    || articleDocument.length > MAX_LENGTHS.text
    || receipt.length > MAX_LENGTHS.text
    || previousDestination.length > MAX_LENGTHS.text
    || previousDocument.length > MAX_LENGTHS.text
    || detailReason.length > MAX_LENGTHS.detailReason
  ) {
    throw fault('INVALID_REQUEST')
  }

  return {
    sourceVersion: sourceVersionValue,
    tpSlocId,
    reasonId,
    qtyTp,
    articleDocument,
    receipt,
    previousDestination,
    previousDocument,
    detailReason,
  }
}

export function validateFeedbackBody(body, options) {
  if (
    !options
    || !Array.isArray(options.tpSlocs)
    || !Array.isArray(options.reasons)
  ) {
    throw fault('SERVICE_UNAVAILABLE')
  }

  const {
    sourceVersion: sourceVersionValue,
    tpSlocId,
    reasonId,
    qtyTp,
    articleDocument,
    receipt,
    previousDestination,
    previousDocument,
    detailReason,
  } = validateFeedbackBodyShape(body)

  const tpOption = options.tpSlocs.find(option => option.id === tpSlocId)
  if (!tpOption) {
    throw fault('INVALID_REQUEST')
  }

  if (tpOption.kind === 'TP') {
    if (
      !isValidPositiveDecimal(qtyTp)
      || articleDocument === ''
      || reasonId !== ''
      || receipt !== ''
      || previousDestination !== ''
      || previousDocument !== ''
      || detailReason !== ''
    ) {
      throw fault('INVALID_REQUEST')
    }

    return {
      sourceVersion: sourceVersionValue,
      tpSlocId: tpOption.id,
      tpSloc: tpOption.label,
      qtyTp,
      articleDocument,
      reasonId: '',
      reasonNotTp: '',
      receipt: '',
      previousDestination: '',
      previousDocument: '',
      detailReason: '',
    }
  }

  if (tpOption.kind === 'NOT_TP') {
    if (qtyTp !== '' || articleDocument !== '') {
      throw fault('INVALID_REQUEST')
    }

    const reasonOption = options.reasons.find(option => option.id === reasonId)
    if (!reasonOption) {
      throw fault('INVALID_REQUEST')
    }

    if (reasonOption.kind === 'SOLD') {
      if (receipt === '' || previousDestination !== '' || previousDocument !== '') {
        throw fault('INVALID_REQUEST')
      }
    } else if (reasonOption.kind === 'PREVIOUS_TP') {
      if (previousDestination === '' || previousDocument === '' || receipt !== '') {
        throw fault('INVALID_REQUEST')
      }
    } else if (reasonOption.kind === 'OTHER') {
      if (detailReason === '' || receipt !== '' || previousDestination !== '' || previousDocument !== '') {
        throw fault('INVALID_REQUEST')
      }
    } else if (reasonOption.kind === 'GENERAL') {
      if (receipt !== '' || previousDestination !== '' || previousDocument !== '') {
        throw fault('INVALID_REQUEST')
      }
    } else {
      throw fault('SERVICE_UNAVAILABLE')
    }

    return {
      sourceVersion: sourceVersionValue,
      tpSlocId: tpOption.id,
      tpSloc: tpOption.label,
      qtyTp: '',
      articleDocument: '',
      reasonId: reasonOption.id,
      reasonNotTp: reasonOption.label,
      receipt,
      previousDestination,
      previousDocument,
      detailReason,
    }
  }

  throw fault('SERVICE_UNAVAILABLE')
}

export function formatFeedbackCreatedAt(timestampMs, businessTimezone) {
  const date = new Date(timestampMs)
  if (!Number.isFinite(date.getTime())) {
    throw fault('INTERNAL_ERROR')
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: businessTimezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)

  const byType = Object.fromEntries(parts.map(part => [part.type, part.value]))
  const month = Number(byType.month)
  const day = Number(byType.day)
  const year = byType.year
  const hour = Number(byType.hour)
  const minute = String(byType.minute).padStart(2, '0')
  const second = String(byType.second).padStart(2, '0')

  return `${month}/${day}/${year} ${hour}:${minute}:${second}`
}

export function buildInputCells({ group, rows, normalized, principal, createdAt }) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw fault('SERVICE_UNAVAILABLE')
  }
  if (!principal || typeof principal.nik !== 'string' || principal.nik === '') {
    throw fault('SERVICE_UNAVAILABLE')
  }
  if (typeof createdAt !== 'string' || createdAt === '') {
    throw fault('SERVICE_UNAVAILABLE')
  }

  let first = rows[0]
  for (let index = 1; index < rows.length; index += 1) {
    if (rows[index].id < first.id) {
      first = rows[index]
    }
  }

  return [
    group.id,
    first.sourceKey,
    group.batch,
    'Not Done',
    group.storeCode,
    first.invoiceNo,
    group.sku,
    group.skuName,
    sumDecimals(rows.map(row => row.qtyIncomplete)),
    first.reason,
    normalized.tpSloc,
    normalized.qtyTp,
    normalized.articleDocument,
    normalized.reasonNotTp,
    normalized.receipt,
    normalized.previousDestination,
    normalized.previousDocument,
    normalized.detailReason,
    principal.nik,
    createdAt,
  ]
}

export function toFeedbackView(record) {
  if (!record) return null
  return {
    id: record.id,
    tpSloc: record.tpSloc,
    qtyTp: record.qtyTp,
    articleDocument: record.articleDocument,
    reasonNotTp: record.reasonNotTp,
    receipt: record.receipt,
    previousDestination: record.previousDestination,
    previousDocument: record.previousDocument,
    detailReason: record.detailReason,
    pic: record.pic,
    createdAt: record.createdAt,
    workStatus: record.workStatus,
  }
}

export function createFeedbackService({
  loadBucketSource,
  loadFreshBucketSource = loadBucketSource,
  loadFeedbackOptions,
  loadFreshFeedbackOptions = loadFeedbackOptions,
  invalidateBucketCache,
  writer,
  now = Date.now,
}) {
  return {
    async options(principal) {
      requirePrincipalStoreCode(principal)
      const result = await loadFeedbackOptions()
      return {
        tpSlocs: result.tpSlocs.map(option => ({
          id: option.id,
          label: option.label,
          kind: option.kind,
        })),
        reasons: result.reasons.map(option => ({
          id: option.id,
          label: option.label,
          kind: option.kind,
        })),
        fetchedAt: result.fetchedAt,
        businessTimezone: result.businessTimezone,
      }
    },

    async read(principal, id) {
      validateArticleId(id)
      const storeCode = requirePrincipalStoreCode(principal)
      const snapshot = await loadBucketSource()
      const { groupsById } = buildStoreGroups(snapshot, storeCode)

      const entry = groupsById.get(id)
      if (!entry) {
        throw fault('NOT_FOUND')
      }

      assertStoreScope(principal, entry.summary.storeCode)

      return {
        feedback: toFeedbackView(entry.feedback),
        articleStatus: entry.summary.status,
        fetchedAt: snapshot.fetchedAt,
        businessTimezone: snapshot.businessTimezone,
      }
    },

    async submit(principal, id, body) {
      validateArticleId(id)
      const storeCode = requirePrincipalStoreCode(principal)
      if (
        typeof principal?.id !== 'string' || principal.id.trim() === ''
        || typeof principal?.nik !== 'string' || principal.nik.trim() === ''
      ) {
        throw fault('SERVICE_UNAVAILABLE')
      }
      validateFeedbackBodyShape(body)

      if (typeof writer?.commit !== 'function') {
        throw fault('SERVICE_UNAVAILABLE')
      }

      const committed = await writer.commit(async ({ operationId }) => {
        const snapshot = await loadFreshBucketSource()
        const { groupsById } = buildStoreGroups(snapshot, storeCode)

        const entry = groupsById.get(id)
        if (!entry) {
          throw fault('NOT_FOUND')
        }

        assertStoreScope(principal, entry.summary.storeCode)

        if (entry.summary.status === 'DONE') {
          throw fault('FEEDBACK_EXISTS')
        }
        if (
          entry.summary.status === 'REVIEW'
          || entry.feedback !== null
          || entry.summary.status !== 'PENDING'
        ) {
          throw fault('REVIEW_REQUIRED')
        }

        const options = await loadFreshFeedbackOptions()
        const normalized = validateFeedbackBody(body, options)

        const currentSourceVersion = sourceVersion(entry.rows)
        if (normalized.sourceVersion !== currentSourceVersion) {
          throw fault('SOURCE_CHANGED')
        }

        const createdAt = formatFeedbackCreatedAt(now(), snapshot.businessTimezone)
        const inputCells = buildInputCells({
          group: entry.summary,
          rows: entry.rows,
          normalized,
          principal,
          createdAt,
        })
        const committedSourceVersion = sourceVersion(
          entry.rows.map(row => ({
            ...row,
            sourceStatus: 'Done',
            downloadStatus: 'NO',
          })),
        )
        const payloadHash = createHash('sha256')
          .update(JSON.stringify(normalized), 'utf8')
          .digest('hex')

        return {
          operationId,
          groupId: entry.summary.id,
          actorId: principal.id,
          pic: principal.nik,
          createdAt,
          sourceVersion: currentSourceVersion,
          committedSourceVersion,
          sourceIds: entry.rows.map(row => row.id),
          payloadHash,
          inputCells,
          dataRowIndexes: entry.rows.map(row => row.rowIndex0),
        }
      })

      if (typeof invalidateBucketCache === 'function') {
        await invalidateBucketCache()
      }

      return {
        feedback: toFeedbackView(committed.feedback),
        articleStatus: 'DONE',
        fetchedAt: committed.fetchedAt,
        businessTimezone: committed.businessTimezone,
      }
    },
  }
}
