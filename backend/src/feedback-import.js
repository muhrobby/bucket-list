import { createHash, randomUUID } from 'node:crypto'
import { buildStoreGroups, requirePrincipalStoreCode } from './articles.js'
import { sourceVersion } from './bucket-source.js'
import { fault } from './errors.js'
import {
  collectFeedbackIssues,
  IMPORT_LIMITS,
  INPUT_HEADERS,
  INPUT_KEYS,
  SOURCE_HEADERS,
  TEMPLATE_VERSION,
} from './feedback-import-contract.js'
import { buildFeedbackWorkbook, parseFeedbackWorkbook } from './feedback-workbook.js'
import { buildInputCells, formatFeedbackCreatedAt, validateFeedbackBody } from './feedback.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COLUMN_ORDER = new Map([...SOURCE_HEADERS, ...INPUT_HEADERS].map((header, index) => [header, index]))

const MESSAGES = {
  SOURCE_TAMPERED: header => `${header}: data sumber berubah di file; gunakan nilai template asli.`,
  SOURCE_CHANGED: header => `${header}: data sumber sudah berubah; ekspor ulang artikel.`,
  MASTER_CHANGED: header => `${header}: pilihan master sudah berubah; ekspor ulang artikel.`,
  ARTICLE_NOT_PENDING: () => 'ID Artikel: artikel sudah tidak berstatus PENDING.',
  DUPLICATE_ARTICLE: () => 'ID Artikel: artikel muncul lebih dari sekali.',
  MISSING_ARTICLE: () => 'ID Artikel: artikel dari template tidak ada di file.',
  UNKNOWN_ARTICLE: () => 'ID Artikel: artikel tidak termasuk dalam file export ini.',
  INVALID_METADATA: () => 'File: metadata template tidak sesuai.',
}

class ImportValidationError extends Error {
  constructor(issues) {
    super('import validation failed')
    this.issues = issues
  }
}

function serviceUnavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function issue(row, column, code) {
  return { row, column, code, message: MESSAGES[code](column) }
}

function sortIssues(issues) {
  return issues.sort((a, b) => (
    a.row - b.row
    || (COLUMN_ORDER.get(a.column) ?? 100) - (COLUMN_ORDER.get(b.column) ?? 100)
    || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
  ))
}

function normalizeUuid(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw fault('NOT_FOUND')
  return value.toLowerCase()
}

function requireActor(principal) {
  if (!principal || typeof principal.id !== 'string' || principal.id.trim() === '') {
    throw serviceUnavailable()
  }
  return principal.id
}

function requirePic(principal) {
  if (typeof principal.nik !== 'string' || principal.nik.trim() === '') {
    throw serviceUnavailable()
  }
  return principal.nik
}

function parseExportInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fault('INVALID_REQUEST')
  }
  const keys = Object.keys(input)
  if (keys.length !== 2 || !keys.includes('q') || !keys.includes('batch')) {
    throw fault('INVALID_REQUEST')
  }
  if (
    typeof input.q !== 'string' || typeof input.batch !== 'string'
    || input.q.length > 100 || input.batch.length > 64
  ) {
    throw fault('INVALID_REQUEST')
  }
  return { q: input.q.trim(), batch: input.batch }
}

function parseConfirmInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fault('INVALID_REQUEST')
  }
  const keys = Object.keys(input)
  if (keys.length !== 1 || keys[0] !== 'previewId') throw fault('INVALID_REQUEST')
  if (typeof input.previewId !== 'string' || !UUID_PATTERN.test(input.previewId)) {
    throw fault('INVALID_REQUEST')
  }
  return input.previewId.toLowerCase()
}

function optionList(options, names) {
  if (!options || !Array.isArray(options[names])) throw serviceUnavailable()
  return options[names].map(option => ({ id: option.id, label: option.label, kind: option.kind }))
}

function resolveOptionId(list, label) {
  if (label === '') return ''
  const option = list.find(entry => entry.label === label)
  // Unknown labels stay as raw text so the collector reports NOT_IN_MASTER, never a guess.
  return option ? option.id : label
}

function bodyFromCells(cells, sourceVersionValue, snapshot) {
  const raw = Object.fromEntries(INPUT_KEYS.map((key, index) => [key, cells[7 + index] ?? '']))
  return {
    sourceVersion: sourceVersionValue,
    tpSlocId: resolveOptionId(snapshot.tpSlocs, raw.tpSlocId.trim()),
    qtyTp: raw.qtyTp.trim(),
    articleDocument: raw.articleDocument.trim(),
    reasonId: resolveOptionId(snapshot.reasons, raw.reasonId.trim()),
    receipt: raw.receipt.trim(),
    previousDestination: raw.previousDestination.trim(),
    previousDocument: raw.previousDocument.trim(),
    detailReason: raw.detailReason.trim(),
  }
}

function canonicalBody(body) {
  return {
    sourceVersion: body.sourceVersion,
    ...Object.fromEntries(INPUT_KEYS.map(key => [key, body[key]])),
  }
}

function digestRows(rows) {
  const sorted = [...rows].sort((a, b) => (
    a.articleId < b.articleId ? -1 : a.articleId > b.articleId ? 1 : 0
  ))
  const canonical = sorted.map(row => ({ articleId: row.articleId, body: canonicalBody(row.body) }))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

function masterChangedIssues(body, snapshot, freshOptions, excelRow) {
  const checks = [
    ['TP/SLoc', snapshot.tpSlocs, freshOptions.tpSlocs, body.tpSlocId],
    ['Reason Tidak di TP', snapshot.reasons, freshOptions.reasons, body.reasonId],
  ]
  const issues = []
  for (const [column, frozen, fresh, selectedId] of checks) {
    if (selectedId === '') continue
    const before = frozen.find(option => option.id === selectedId)
    if (!before) continue
    const after = fresh.find(option => option.id === selectedId)
    if (!after || after.label !== before.label || after.kind !== before.kind) {
      issues.push(issue(excelRow, column, 'MASTER_CHANGED'))
    }
  }
  return issues
}

function committedSourceVersionOf(rows) {
  return sourceVersion(rows.map(row => ({ ...row, sourceStatus: 'Done', downloadStatus: 'NO' })))
}

export function createFeedbackImportService({
  loadFreshBucketSource,
  loadFreshFeedbackOptions,
  store,
  writer,
  invalidateBucketCache,
  now = Date.now,
  randomId = randomUUID,
  workbooks = { buildFeedbackWorkbook, parseFeedbackWorkbook },
} = {}) {
  if (
    typeof loadFreshBucketSource !== 'function'
    || typeof loadFreshFeedbackOptions !== 'function'
  ) {
    throw serviceUnavailable()
  }
  if (
    !store || typeof store.createExport !== 'function' || typeof store.getExport !== 'function'
    || typeof store.createPreview !== 'function' || typeof store.getPreview !== 'function'
  ) {
    throw serviceUnavailable()
  }
  if (
    typeof workbooks?.buildFeedbackWorkbook !== 'function'
    || typeof workbooks?.parseFeedbackWorkbook !== 'function'
  ) {
    throw serviceUnavailable()
  }

  async function loadOwnedSnapshot(principal, exportId) {
    const storeCode = requirePrincipalStoreCode(principal)
    const actorId = requireActor(principal)
    const id = normalizeUuid(exportId)
    // ponytail: store collapses absent/expired to null, so both surface as 404
    // NOT_FOUND with a re-export hint instead of 410 EXPORT_EXPIRED. Add a
    // store-level expiresAt read if the distinct 410 status is ever required.
    const snapshot = await store.getExport(id)
    if (!snapshot) throw fault('NOT_FOUND')
    if (snapshot.actorId !== actorId || snapshot.storeCode !== storeCode) {
      throw fault('NOT_FOUND')
    }
    if (snapshot.version !== TEMPLATE_VERSION || snapshot.sourceOperationId !== undefined) {
      throw fault('NOT_FOUND')
    }
    return { snapshot, storeCode, actorId }
  }

  async function correction(snapshot, rows, issues) {
    const buffer = await workbooks.buildFeedbackWorkbook(snapshot, {
      rows: rows.map(row => ({ excelRow: row.excelRow, articleId: row.cells[0] ?? '', cells: row.cells })),
      issues: sortIssues([...issues]),
    })
    return { kind: 'file', buffer, exportId: snapshot.id, expiresAt: snapshot.expiresAt, correction: true }
  }

  function committedReceipt(snapshot, inspected, businessTimezone) {
    return {
      kind: 'committed',
      value: {
        exportId: snapshot.id,
        state: 'COMMITTED',
        articleCount: inspected.articleCount,
        committedCount: inspected.committedCount,
        fetchedAt: new Date(now()).toISOString(),
        businessTimezone,
      },
    }
  }

  async function preparePlans({ operationId, snapshot, preview, principal, storeCode }) {
    const pic = requirePic(principal)
    const [freshSource, freshOptions] = await Promise.all([
      loadFreshBucketSource(),
      loadFreshFeedbackOptions(),
    ])
    const { groupsById } = buildStoreGroups(freshSource, storeCode)
    const snapshotIds = new Set(snapshot.articles.map(article => article.id))
    const previewById = new Map(preview.rows.map(row => [row.articleId, row]))
    const issues = []

    for (const article of snapshot.articles) {
      if (!previewById.has(article.id)) issues.push(issue(0, 'ID Artikel', 'MISSING_ARTICLE'))
    }
    for (const row of preview.rows) {
      if (!snapshotIds.has(row.articleId)) issues.push(issue(row.excelRow, 'ID Artikel', 'UNKNOWN_ARTICLE'))
    }

    const prepared = []
    for (const [index, article] of snapshot.articles.entries()) {
      const row = previewById.get(article.id)
      if (!row) continue
      const entry = groupsById.get(article.id)
      if (!entry) {
        issues.push(issue(row.excelRow, 'ID Artikel', 'ARTICLE_NOT_PENDING'))
        continue
      }
      if (entry.summary.status !== 'PENDING') {
        issues.push(issue(row.excelRow, 'ID Artikel', 'ARTICLE_NOT_PENDING'))
        continue
      }
      if (sourceVersion(entry.rows) !== article.sourceVersion) {
        issues.push(issue(row.excelRow, 'ID Artikel', 'SOURCE_CHANGED'))
        continue
      }
      if (row.body.sourceVersion !== article.sourceVersion) {
        issues.push(issue(row.excelRow, 'ID Artikel', 'SOURCE_CHANGED'))
        continue
      }
      issues.push(...masterChangedIssues(row.body, snapshot, freshOptions, row.excelRow))
      issues.push(...collectFeedbackIssues(row.body, freshOptions, row.excelRow))
      prepared.push({ index, article, entry, row })
    }

    if (issues.length > 0) throw new ImportValidationError(sortIssues(issues))
    if (prepared.length !== snapshot.articles.length) {
      throw new ImportValidationError([issue(0, 'ID Artikel', 'MISSING_ARTICLE')])
    }

    const createdAt = formatFeedbackCreatedAt(now(), freshSource.businessTimezone)
    const plans = prepared.map(({ index, article, entry, row }) => {
      const normalized = validateFeedbackBody(row.body, freshOptions)
      return {
        operationId: `${operationId}:${index}`,
        groupId: entry.summary.id,
        actorId: principal.id,
        pic,
        createdAt,
        sourceVersion: article.sourceVersion,
        committedSourceVersion: committedSourceVersionOf(entry.rows),
        sourceIds: entry.rows.map(entryRow => entryRow.id),
        payloadHash: createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex'),
        inputCells: buildInputCells({ group: entry.summary, rows: entry.rows, normalized, principal, createdAt }),
        dataRowIndexes: entry.rows.map(entryRow => entryRow.rowIndex0),
      }
    })

    return plans
  }

  return {
    async exportFile(principal, input) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      const { q, batch } = parseExportInput(input)
      const [rawSource, rawOptions] = await Promise.all([
        loadFreshBucketSource(),
        loadFreshFeedbackOptions(),
      ])
      const { groups } = buildStoreGroups(rawSource, storeCode)

      const qLower = q.toLowerCase()
      const selected = groups.filter(({ summary }) => {
        if (batch !== '' && summary.batch !== batch) return false
        if (summary.status !== 'PENDING') return false
        if (
          qLower !== ''
          && !summary.sku.toLowerCase().includes(qLower)
          && !summary.skuName.toLowerCase().includes(qLower)
        ) {
          return false
        }
        return true
      })

      if (selected.length === 0) throw fault('NO_PENDING_ARTICLES')

      const sliced = []
      let sourceRowCount = 0
      for (const entry of selected) {
        if (sliced.length >= IMPORT_LIMITS.articles) break
        if (sourceRowCount + entry.rows.length > IMPORT_LIMITS.sourceRows) break
        sliced.push(entry)
        sourceRowCount += entry.rows.length
      }
      if (sliced.length === 0) throw fault('EXPORT_LIMIT_EXCEEDED')

      const createdAt = now()
      const snapshot = {
        id: randomId(),
        version: TEMPLATE_VERSION,
        actorId,
        storeCode,
        createdAt,
        expiresAt: createdAt + IMPORT_LIMITS.exportTtlSeconds * 1000,
        articles: sliced.map((entry) => {
          const version = sourceVersion(entry.rows)
          return {
            id: entry.summary.id,
            sourceVersion: version,
            sourceCells: [
              entry.summary.id,
              version,
              storeCode,
              entry.summary.batch,
              entry.summary.sku,
              entry.summary.skuName,
              entry.summary.totalQtyIncomplete,
            ],
          }
        }),
        tpSlocs: optionList(rawOptions, 'tpSlocs'),
        reasons: optionList(rawOptions, 'reasons'),
      }

      await store.createExport(snapshot)
      const buffer = await workbooks.buildFeedbackWorkbook(snapshot)
      return {
        kind: 'file',
        buffer,
        exportId: snapshot.id,
        expiresAt: snapshot.expiresAt,
        articleCount: sliced.length,
        totalPendingCount: selected.length,
        correction: false,
      }
    },

    async validateFile(principal, exportId, buffer) {
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw fault('INVALID_WORKBOOK')
      const { snapshot, storeCode } = await loadOwnedSnapshot(principal, exportId)
      const parsed = await workbooks.parseFeedbackWorkbook(buffer)
      const toCorrectionRows = rows => rows.map(row => ({ excelRow: row.excelRow, cells: row.cells }))

      if (parsed.issues.some(item => item.column === 'File')) {
        return correction(snapshot, toCorrectionRows(parsed.rows), parsed.issues)
      }

      const issues = [...parsed.issues]
      if (
        parsed.metadata?.templateVersion !== TEMPLATE_VERSION
        || parsed.metadata?.exportId !== snapshot.id
      ) {
        issues.push(issue(0, 'File', 'INVALID_METADATA'))
      }
      if (issues.some(item => item.column === 'File')) {
        return correction(snapshot, toCorrectionRows(parsed.rows), issues)
      }

      const articleById = new Map(snapshot.articles.map(article => [article.id, article]))
      const seen = new Set()
      const known = new Map()
      for (const row of parsed.rows) {
        const id = row.cells[0]
        if (!articleById.has(id)) {
          issues.push(issue(row.excelRow, 'ID Artikel', 'UNKNOWN_ARTICLE'))
          continue
        }
        if (seen.has(id)) {
          issues.push(issue(row.excelRow, 'ID Artikel', 'DUPLICATE_ARTICLE'))
          continue
        }
        seen.add(id)
        known.set(id, row)
      }
      for (const article of snapshot.articles) {
        if (!seen.has(article.id)) issues.push(issue(0, 'ID Artikel', 'MISSING_ARTICLE'))
      }

      const [freshSource, freshOptions] = await Promise.all([
        loadFreshBucketSource(),
        loadFreshFeedbackOptions(),
      ])
      const { groupsById } = buildStoreGroups(freshSource, storeCode)
      const frozen = { tpSlocs: snapshot.tpSlocs, reasons: snapshot.reasons }

      for (const [id, row] of known) {
        const article = articleById.get(id)
        for (let index = 1; index < SOURCE_HEADERS.length; index += 1) {
          if (row.cells[index] !== article.sourceCells[index]) {
            issues.push(issue(row.excelRow, SOURCE_HEADERS[index], 'SOURCE_TAMPERED'))
          }
        }
        const entry = groupsById.get(id)
        if (!entry || entry.summary.status !== 'PENDING') {
          issues.push(issue(row.excelRow, 'ID Artikel', 'ARTICLE_NOT_PENDING'))
          continue
        }
        if (sourceVersion(entry.rows) !== article.sourceVersion) {
          issues.push(issue(row.excelRow, 'ID Artikel', 'SOURCE_CHANGED'))
          continue
        }
        const body = bodyFromCells(row.cells, article.sourceVersion, snapshot)
        issues.push(...masterChangedIssues(body, frozen, freshOptions, row.excelRow))
        issues.push(...collectFeedbackIssues(body, frozen, row.excelRow))
      }

      if (issues.length > 0) {
        return correction(snapshot, toCorrectionRows(parsed.rows), issues)
      }

      const rows = snapshot.articles.map((article) => {
        const row = known.get(article.id)
        return {
          articleId: article.id,
          excelRow: row.excelRow,
          body: bodyFromCells(row.cells, article.sourceVersion, snapshot),
        }
      })
      const previewId = randomId()
      const expiresAt = Math.min(now() + IMPORT_LIMITS.previewTtlSeconds * 1000, snapshot.expiresAt)
      await store.createPreview({
        id: previewId,
        exportId: snapshot.id,
        actorId: snapshot.actorId,
        storeCode: snapshot.storeCode,
        expiresAt,
        rows,
        digest: digestRows(rows),
      })

      return {
        kind: 'preview',
        value: {
          exportId: snapshot.id,
          previewId,
          expiresAt,
          articleCount: rows.length,
          articles: snapshot.articles.map(article => ({
            id: article.id,
            sku: article.sourceCells[4],
            batch: article.sourceCells[3],
          })),
        },
      }
    },

    async confirm(principal, exportId, input) {
      const previewId = parseConfirmInput(input)
      const { snapshot, storeCode } = await loadOwnedSnapshot(principal, exportId)
      if (
        typeof writer?.commitMany !== 'function' || typeof writer?.inspectMany !== 'function'
      ) {
        throw serviceUnavailable()
      }

      const inspected = await writer.inspectMany({ snapshot })
      if (inspected.state === 'UNCONFIRMED') throw fault('WRITE_UNCONFIRMED')
      if (inspected.state === 'COMMITTED') {
        const fresh = await loadFreshBucketSource()
        return committedReceipt(snapshot, inspected, fresh.businessTimezone)
      }

      const preview = await store.getPreview(previewId)
      if (!preview) throw fault('PREVIEW_EXPIRED')
      if (preview.exportId !== snapshot.id || preview.actorId !== snapshot.actorId || preview.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }
      if (digestRows(preview.rows) !== preview.digest) throw serviceUnavailable()

      let result
      try {
        result = await writer.commitMany({
          operationId: snapshot.id,
          // Returning null enables the writer's prior-attempt guard: any existing
          // journal entry for this export means WRITE_UNCONFIRMED, never a retry.
          inspectCommitted: async () => null,
          preparePlans: async ({ operationId }) => preparePlans({
            operationId, snapshot, preview, principal, storeCode,
          }),
        })
      } catch (error) {
        if (!(error instanceof ImportValidationError)) throw error
        const frozen = new Map(snapshot.articles.map(article => [article.id, article]))
        const tpLabel = new Map(snapshot.tpSlocs.map(option => [option.id, option.label]))
        const reasonLabel = new Map(snapshot.reasons.map(option => [option.id, option.label]))
        const rows = preview.rows.map((row) => {
          const article = frozen.get(row.articleId)
          const sourceCells = article
            ? article.sourceCells
            : Array(SOURCE_HEADERS.length).fill('')
          return {
            excelRow: row.excelRow,
            cells: [
              ...sourceCells,
              ...INPUT_KEYS.map((key) => {
                if (key === 'tpSlocId') return tpLabel.get(row.body.tpSlocId) ?? row.body.tpSlocId
                if (key === 'reasonId') return reasonLabel.get(row.body.reasonId) ?? row.body.reasonId
                return row.body[key]
              }),
            ],
          }
        })
        return correction(snapshot, rows, error.issues)
      }

      if (typeof invalidateBucketCache === 'function') {
        try {
          await invalidateBucketCache()
        } catch {
          // Proven commit already happened; cache staleness is not a failed write.
        }
      }

      return {
        kind: 'committed',
        value: {
          exportId: snapshot.id,
          state: 'COMMITTED',
          articleCount: snapshot.articles.length,
          committedCount: result.feedbacks.length,
          fetchedAt: result.fetchedAt,
          businessTimezone: result.businessTimezone,
        },
      }
    },

    async status(principal, exportId) {
      const { snapshot } = await loadOwnedSnapshot(principal, exportId)
      if (typeof writer?.inspectMany !== 'function') throw serviceUnavailable()
      const inspected = await writer.inspectMany({ snapshot })
      return {
        exportId: snapshot.id,
        state: inspected.state,
        articleCount: inspected.articleCount,
        committedCount: inspected.committedCount,
      }
    },
  }
}