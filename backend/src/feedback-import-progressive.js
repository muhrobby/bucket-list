import { createHash, randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { buildStoreGroups, requirePrincipalStoreCode } from './articles.js'
import { sourceVersion } from './bucket-source.js'
import { fault } from './errors.js'
import { buildInputCells, formatFeedbackCreatedAt, validateFeedbackBody } from './feedback.js'
import {
  collectFeedbackIssues,
  IMPORT_LIMITS,
  INPUT_HEADERS,
  INPUT_KEYS,
  OPERATOR_STATUS_LABEL,
  PROGRESSIVE_LIMITS,
  SOURCE_HEADERS,
  TEMPLATE_VERSION,
  TEMPLATE_VERSION_V2,
  XLSX_MIME,
  ZIP_MIME,
} from './feedback-import-contract.js'
import {
  buildProgressiveFeedbackWorkbook,
  parseFeedbackWorkbook,
} from './feedback-workbook.js'
import {
  estimateBatchRequestBytes,
  MAX_BATCH_GROUPS,
  MAX_BATCH_SOURCE_ROWS,
  verifyExactOperationSet,
} from './feedback-writer.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COLUMN_ORDER = new Map([...SOURCE_HEADERS, ...INPUT_HEADERS].map((header, index) => [header, index]))
const MAX_FILE_ERROR_NOTES = 50
const MAX_MESSAGE_CHARS = 300
const MAX_SAFE_CELL_CHARS = 2048
const SOURCE_OR_MASTER_CHANGED_MESSAGE = 'Data sumber/pilihan berubah. Periksa ulang sebelum mengisi.'

let activeExportJob = false

function serviceUnavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function faultWithStatus(code, status) {
  return Object.assign(fault(code), { status })
}

function requireActor(principal) {
  if (!principal || typeof principal.id !== 'string' || principal.id.trim() === '') {
    throw serviceUnavailable()
  }
  return principal.id
}

function requirePic(principal) {
  if (!principal || typeof principal.nik !== 'string' || principal.nik.trim() === '') {
    throw serviceUnavailable()
  }
  return principal.nik
}

function normalizeUuid(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw fault('NOT_FOUND')
  return value.toLowerCase()
}

function parseEmptyInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fault('INVALID_REQUEST')
  }
  if (Object.keys(input).length !== 0) {
    throw fault('INVALID_REQUEST')
  }
}

function optionList(options, name) {
  if (!options || !Array.isArray(options[name])) throw serviceUnavailable()
  return options[name].map(option => ({ id: option.id, label: option.label, kind: option.kind }))
}

function toExportArticle(entry, storeCode) {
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
}

function toStatusRow(entry, storeCode, statusLabel) {
  return [
    entry.summary.id,
    storeCode,
    entry.summary.batch,
    entry.summary.sku,
    entry.summary.skuName,
    entry.summary.totalQtyIncomplete,
    statusLabel,
  ]
}

function committedSourceVersionOf(rows) {
  return sourceVersion(rows.map(row => ({ ...row, sourceStatus: 'Done', downloadStatus: 'NO' })))
}

function resolveOptionIdStrict(list, rawLabel) {
  if (rawLabel === '') return ''
  const option = list.find(entry => entry.label === rawLabel)
  if (option) return option.id
  if (rawLabel.length > 64) {
    let sentinel = `~${rawLabel}`
    while (list.some(entry => entry.id === sentinel)) sentinel = `~${sentinel}`
    return sentinel
  }
  let sentinel = '~NOT_IN_MASTER~'
  while (list.some(entry => entry.id === sentinel)) sentinel = `${sentinel}~`
  return sentinel
}

function bodyFromCellsStrict(cells, sourceVersionValue, snapshot) {
  const raw = Object.fromEntries(INPUT_KEYS.map((key, index) => [key, cells[7 + index] ?? '']))
  return {
    sourceVersion: sourceVersionValue,
    tpSlocId: resolveOptionIdStrict(snapshot.tpSlocs, raw.tpSlocId.trim()),
    qtyTp: raw.qtyTp.trim(),
    articleDocument: raw.articleDocument.trim(),
    reasonId: resolveOptionIdStrict(snapshot.reasons, raw.reasonId.trim()),
    receipt: raw.receipt.trim(),
    previousDestination: raw.previousDestination.trim(),
    previousDocument: raw.previousDocument.trim(),
    detailReason: raw.detailReason.trim(),
  }
}

function hasSelectedMasterChanged(body, snapshot, freshOptions) {
  const checks = [
    [snapshot.tpSlocs, freshOptions.tpSlocs, body.tpSlocId],
    [snapshot.reasons, freshOptions.reasons, body.reasonId],
  ]
  for (const [frozen, fresh, selectedId] of checks) {
    if (selectedId === '') continue
    const before = frozen.find(option => option.id === selectedId)
    if (!before) continue
    const after = fresh.find(option => option.id === selectedId)
    if (!after || after.label !== before.label || after.kind !== before.kind) {
      return true
    }
  }
  return false
}

function canonicalBody(body) {
  return {
    sourceVersion: body.sourceVersion,
    ...Object.fromEntries(INPUT_KEYS.map(key => [key, body[key]])),
  }
}

function digestOrderedRows(rows) {
  const canonical = rows.map(row => ({
    articleId: row.articleId,
    excelRow: row.excelRow,
    body: canonicalBody(row.body),
  }))
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex')
}

function sortIssues(issues) {
  return [...issues].sort((a, b) => (
    a.row - b.row
    || (COLUMN_ORDER.get(a.column) ?? 100) - (COLUMN_ORDER.get(b.column) ?? 100)
    || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
  ))
}

function boundMessage(text) {
  const flat = String(text ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (flat.length <= MAX_MESSAGE_CHARS) return flat
  return `${flat.slice(0, MAX_MESSAGE_CHARS - 3)}...`
}

function boundSafeInputCells(cells) {
  let truncated = false
  const bounded = Array.from({ length: INPUT_HEADERS.length }, (_, i) => {
    const value = typeof cells[i] === 'string' ? cells[i] : ''
    if (value.length <= MAX_SAFE_CELL_CHARS) return value
    truncated = true
    return `${value.slice(0, MAX_SAFE_CELL_CHARS - 3)}...`
  })
  return { cells: bounded, truncated }
}

function boundFileNotes(notes) {
  if (notes.length <= MAX_FILE_ERROR_NOTES) {
    return notes.map(note => ({ ...note, message: boundMessage(note.message) }))
  }
  const kept = notes.slice(0, MAX_FILE_ERROR_NOTES - 1).map(note => ({
    ...note,
    message: boundMessage(note.message),
  }))
  kept.push({
    row: 0,
    column: 'File',
    code: 'REPORT_TRUNCATED',
    message: 'Sebagian rincian kesalahan dipotong karena batas ukuran laporan.',
  })
  return kept
}

function formatOldInputReference(articleId, inputCells) {
  const pairs = []
  for (let i = 0; i < INPUT_HEADERS.length; i += 1) {
    const val = (inputCells[i] ?? '').trim()
    if (val !== '') {
      pairs.push(`${INPUT_HEADERS[i]}=${val}`)
    }
  }
  if (pairs.length === 0) return null
  return boundMessage(`Referensi input lama (${articleId}): ${pairs.join('; ')}`)
}

function syntheticSnapshotFromOperation(op) {
  return {
    id: op.id,
    actorId: op.actorId,
    storeCode: op.storeCode,
    articles: op.selectedArticles,
  }
}

async function packZipParts(partBuffers, maxZipBytes) {
  const zip = new JSZip()
  partBuffers.forEach((buffer, index) => {
    const filename = `feedback-${String(index + 1).padStart(3, '0')}.xlsx`
    zip.file(filename, buffer, { compression: 'STORE' })
  })
  const finalBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
  if (finalBuffer.length > maxZipBytes) {
    throw fault('EXPORT_PACKAGE_TOO_LARGE')
  }
  return finalBuffer
}

export function createProgressiveFeedbackImportService({
  loadFreshBucketSource,
  loadFreshFeedbackOptions,
  store,
  writer,
  invalidateBucketCache,
  now = Date.now,
  randomId = randomUUID,
  workbooks = { buildProgressiveFeedbackWorkbook, parseFeedbackWorkbook },
  limits = PROGRESSIVE_LIMITS,
} = {}) {
  if (
    typeof loadFreshBucketSource !== 'function'
    || typeof loadFreshFeedbackOptions !== 'function'
  ) {
    throw serviceUnavailable()
  }
  if (!store || typeof store.createExport !== 'function') {
    throw serviceUnavailable()
  }
  if (typeof workbooks?.buildProgressiveFeedbackWorkbook !== 'function') {
    throw serviceUnavailable()
  }

  function requireProgressiveStore() {
    const required = [
      'createExport', 'getExport', 'createPreview', 'getPreview',
      'createOperation', 'getOperation', 'createCorrection', 'getCorrection',
      'createCorrectionPart', 'getCorrectionPart',
    ]
    for (const method of required) {
      if (typeof store?.[method] !== 'function') throw serviceUnavailable()
    }
  }

  function requireWriter() {
    if (typeof writer?.commitMany !== 'function' || typeof writer?.inspectMany !== 'function') {
      throw serviceUnavailable()
    }
  }

  async function cleanupCreated(created) {
    const steps = [
      [created.previewId, store.deletePreview],
      [created.operationId, store.deleteOperation],
      [created.correctionId, store.deleteCorrection],
      ...created.partIds.map(id => [id, store.deleteCorrectionPart]),
      ...created.exportIds.map(id => [id, store.deleteExport]),
    ]
    for (const [id, fn] of steps) {
      if (!id || typeof fn !== 'function') continue
      try {
        await fn.call(store, id)
      } catch {
        // Best-effort cleanup; Redis EXAT TTL is the fallback.
      }
    }
  }

  async function assertOperationCommitted(principal, operationId) {
    const storeCode = requirePrincipalStoreCode(principal)
    const actorId = requireActor(principal)
    if (typeof writer?.inspectMany !== 'function') throw serviceUnavailable()
    const op = await store.getOperation(operationId)
    if (!op || op.actorId !== actorId || op.storeCode !== storeCode) {
      throw faultWithStatus('WRITE_UNCONFIRMED', 409)
    }
    const inspected = await writer.inspectMany({ snapshot: syntheticSnapshotFromOperation(op) })
    if (inspected.state !== 'COMMITTED') {
      throw faultWithStatus('WRITE_UNCONFIRMED', 409)
    }
    return { op, inspected }
  }

  function buildCommittedReceipt(op, committedCount, fetchedAt, businessTimezone = op.businessTimezone) {
    return {
      ...op.counts,
      state: 'COMMITTED',
      previewId: op.id,
      committedCount,
      correctionId: op.correctionId,
      fetchedAt,
      businessTimezone,
    }
  }

  async function buildContinuationPlan({
    remainingItems,
    fileNotes,
    correctionId,
    sourceOperationId,
    actorId,
    storeCode,
    createdAt,
    expiresAt,
    tpSlocs,
    reasons,
  }) {
    const boundedNotes = boundFileNotes(fileNotes)
    const parts = []
    let cumulativePayloadBytes = 0
    let cumulativeSnapshotBytes = 0
    let cursor = 0

    while (cursor < remainingItems.length) {
      if (parts.length >= limits.maxParts) {
        throw fault('EXPORT_PACKAGE_TOO_LARGE')
      }

      let size = Math.min(limits.articlesPerPart, remainingItems.length - cursor)
      let childId = null

      while (true) {
        if (childId === null) childId = randomId()
        const slice = remainingItems.slice(cursor, cursor + size)
        const childSnapshot = {
          id: childId,
          version: TEMPLATE_VERSION_V2,
          actorId,
          storeCode,
          createdAt,
          expiresAt,
          articles: slice.map(item => item.freshArticle),
          tpSlocs,
          reasons,
          ...(sourceOperationId !== null ? { sourceOperationId } : {}),
        }

        const partRows = []
        const partIssues = []
        slice.forEach((item, index) => {
          const excelRow = index + 2
          partRows.push({
            articleId: item.freshArticle.id,
            excelRow,
            inputCells: item.safeInputCells,
          })
          for (const rowIssue of item.issues) {
            partIssues.push({
              row: excelRow,
              column: rowIssue.column,
              code: rowIssue.code,
              message: boundMessage(rowIssue.message),
            })
          }
        })
        if (parts.length === 0 && boundedNotes.length > 0) {
          partIssues.push(...boundedNotes)
        }

        const partData = {
          id: childId,
          correctionId,
          actorId,
          storeCode,
          expiresAt,
          rows: partRows,
          issues: partIssues,
        }

        const snapshotBytes = Buffer.byteLength(JSON.stringify(childSnapshot), 'utf8')
        const partDataBytes = Buffer.byteLength(JSON.stringify(partData), 'utf8')
        if (snapshotBytes > limits.snapshotRecordBytes || partDataBytes > limits.snapshotRecordBytes) {
          if (size > 1) {
            size = Math.floor(size / 2)
            continue
          }
          throw fault('EXPORT_PACKAGE_TOO_LARGE')
        }

        const renderRows = slice.map((item, index) => ({
          excelRow: index + 2,
          articleId: item.freshArticle.id,
          cells: [...item.freshArticle.sourceCells, ...item.safeInputCells],
        }))
        const buffer = await workbooks.buildProgressiveFeedbackWorkbook({
          snapshot: childSnapshot,
          rows: renderRows,
          issues: partIssues,
        })
        if (!Buffer.isBuffer(buffer)) throw serviceUnavailable()

        if (buffer.length > limits.xlsxBytes) {
          if (size > 1) {
            size = Math.floor(size / 2)
            continue
          }
          throw fault('EXPORT_PACKAGE_TOO_LARGE')
        }

        if (cumulativeSnapshotBytes + snapshotBytes > limits.totalSnapshotBytes) {
          throw fault('EXPORT_PACKAGE_TOO_LARGE')
        }

        const nextPayloadBytes = cumulativePayloadBytes + buffer.length
        const isMultiPart = parts.length > 0 || cursor + size < remainingItems.length
        if (isMultiPart && nextPayloadBytes > limits.zipBytes) {
          throw fault('EXPORT_PACKAGE_TOO_LARGE')
        }

        parts.push({ childSnapshot, partData, buffer })
        cumulativeSnapshotBytes += snapshotBytes
        cumulativePayloadBytes = nextPayloadBytes
        cursor += size
        break
      }
    }

    if (parts.length > 1) {
      await packZipParts(parts.map(part => part.buffer), limits.zipBytes)
    }

    const manifest = {
      id: correctionId,
      actorId,
      storeCode,
      sourceOperationId,
      createdAt,
      expiresAt,
      articleCount: remainingItems.length,
      editableCount: remainingItems.length,
      operatorCount: 0,
      partCount: parts.length,
      partIds: parts.map(part => part.childSnapshot.id),
    }
    if (Buffer.byteLength(JSON.stringify(manifest), 'utf8') > limits.snapshotRecordBytes) {
      throw fault('EXPORT_PACKAGE_TOO_LARGE')
    }

    return { manifest, parts }
  }

  return {
    async exportAll(principal, input) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      parseEmptyInput(input)

      if (activeExportJob) {
        throw fault('FILE_PROCESSING_BUSY')
      }
      activeExportJob = true

      try {
        const [rawSource, rawOptions] = await Promise.all([
          loadFreshBucketSource(),
          loadFreshFeedbackOptions(),
        ])
        const { groups } = buildStoreGroups(rawSource, storeCode)
        if (groups.length === 0) {
          throw fault('NO_STORE_ARTICLES')
        }

        const tpSlocs = optionList(rawOptions, 'tpSlocs')
        const reasons = optionList(rawOptions, 'reasons')

        const editableItems = []
        const statusItems = []
        let operatorCount = 0

        for (const entry of groups) {
          if (entry.summary.status === 'PENDING') {
            if (entry.rows.length > limits.sourceRowsPerGroup) {
              statusItems.push({
                kind: 'status',
                entry,
                row: toStatusRow(entry, storeCode, OPERATOR_STATUS_LABEL),
              })
              operatorCount += 1
            } else {
              editableItems.push({
                kind: 'editable',
                entry,
                article: toExportArticle(entry, storeCode),
              })
            }
          } else {
            statusItems.push({
              kind: 'status',
              entry,
              row: toStatusRow(entry, storeCode, entry.summary.status),
            })
          }
        }

        let editableCount = editableItems.length
        const queue = [...editableItems, ...statusItems]
        const createdAt = now()
        const expiresAt = createdAt + IMPORT_LIMITS.exportTtlSeconds * 1000

        const parts = []
        let cumulativePayloadBytes = 0
        let cumulativeSnapshotBytes = 0
        let cursor = 0

        while (cursor < queue.length) {
          if (parts.length >= limits.maxParts) {
            throw fault('EXPORT_PACKAGE_TOO_LARGE')
          }

          let size = Math.min(limits.articlesPerPart, queue.length - cursor)
          let candidateId = null

          while (true) {
            const slice = queue.slice(cursor, cursor + size)
            const sliceEditable = slice.filter(item => item.kind === 'editable')
            const sliceStatus = slice.filter(item => item.kind === 'status')

            let snapshot = null
            let snapshotBytes = 0

            if (sliceEditable.length > 0) {
              if (candidateId === null) candidateId = randomId()
              snapshot = {
                id: candidateId,
                version: TEMPLATE_VERSION_V2,
                actorId,
                storeCode,
                createdAt,
                expiresAt,
                articles: sliceEditable.map(item => item.article),
                tpSlocs,
                reasons,
              }
              snapshotBytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')

              if (snapshotBytes > limits.snapshotRecordBytes) {
                if (size > 1) {
                  size = Math.floor(size / 2)
                  continue
                }
                // Single editable group snapshot exceeds 512 KiB: demote to read-only operator row.
                const demoted = queue[cursor]
                queue[cursor] = {
                  kind: 'status',
                  entry: demoted.entry,
                  row: toStatusRow(demoted.entry, storeCode, OPERATOR_STATUS_LABEL),
                }
                editableCount -= 1
                operatorCount += 1
                continue
              }
            }

            const buffer = await workbooks.buildProgressiveFeedbackWorkbook({
              snapshot,
              statusRows: sliceStatus.map(item => item.row),
            })

            if (!Buffer.isBuffer(buffer)) {
              throw serviceUnavailable()
            }

            if (buffer.length > limits.xlsxBytes) {
              if (size > 1) {
                size = Math.floor(size / 2)
                continue
              }
              if (sliceEditable.length === 1) {
                const demoted = queue[cursor]
                queue[cursor] = {
                  kind: 'status',
                  entry: demoted.entry,
                  row: toStatusRow(demoted.entry, storeCode, OPERATOR_STATUS_LABEL),
                }
                editableCount -= 1
                operatorCount += 1
                continue
              }
              throw fault('EXPORT_PACKAGE_TOO_LARGE')
            }

            if (cumulativeSnapshotBytes + snapshotBytes > limits.totalSnapshotBytes) {
              throw fault('EXPORT_PACKAGE_TOO_LARGE')
            }

            const nextPayloadBytes = cumulativePayloadBytes + buffer.length
            const isMultiPart = parts.length > 0 || cursor + size < queue.length
            if (isMultiPart && nextPayloadBytes > limits.zipBytes) {
              throw fault('EXPORT_PACKAGE_TOO_LARGE')
            }

            parts.push({ snapshot, snapshotBytes, buffer, articleCount: size })
            cumulativeSnapshotBytes += snapshotBytes
            cumulativePayloadBytes = nextPayloadBytes
            cursor += size
            break
          }
        }

        let finalBuffer
        let mime
        if (parts.length === 1) {
          finalBuffer = parts[0].buffer
          mime = XLSX_MIME
        } else {
          finalBuffer = await packZipParts(parts.map(part => part.buffer), limits.zipBytes)
          mime = ZIP_MIME
        }

        const createdIds = []
        try {
          for (const part of parts) {
            if (!part.snapshot) continue
            await store.createExport(part.snapshot)
            createdIds.push(part.snapshot.id)
          }
        } catch (error) {
          if (typeof store.deleteExport === 'function') {
            for (const id of createdIds) {
              try {
                await store.deleteExport(id)
              } catch {
                // Best-effort cleanup; Redis EXAT TTL is the fallback.
              }
            }
          }
          throw error
        }

        return {
          kind: 'file',
          buffer: finalBuffer,
          mime,
          articleCount: queue.length,
          editableCount,
          operatorCount,
          partCount: parts.length,
        }
      } finally {
        activeExportJob = false
      }
    },

    async validateAll(principal, buffer) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      const pic = requirePic(principal)
      requireProgressiveStore()
      if (typeof workbooks?.parseFeedbackWorkbook !== 'function') throw serviceUnavailable()
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw fault('INVALID_WORKBOOK')

      const parsed = await workbooks.parseFeedbackWorkbook(buffer)
      const rawExportId = parsed?.metadata?.exportId ?? ''
      if (typeof rawExportId !== 'string' || !UUID_PATTERN.test(rawExportId)) {
        throw fault('INVALID_WORKBOOK')
      }

      const exportId = rawExportId.toLowerCase()
      const snapshot = await store.getExport(exportId)
      if (!snapshot || snapshot.actorId !== actorId || snapshot.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }

      if (snapshot.version === TEMPLATE_VERSION) {
        const legacyError = fault('LEGACY_TEMPLATE')
        legacyError.legacyExportId = snapshot.id
        throw legacyError
      }

      if (snapshot.sourceOperationId) {
        await assertOperationCommitted(principal, snapshot.sourceOperationId)
      }

      const fileIssues = []
      const rowDecodeIssuesByRow = new Map()
      const sourceCellTypeIssues = []
      const sourceHeaderSet = new Set(SOURCE_HEADERS)

      for (const item of parsed.issues ?? []) {
        if (item.column === 'File' || item.row === 0) {
          fileIssues.push(item)
        } else if (sourceHeaderSet.has(item.column)) {
          sourceCellTypeIssues.push(item)
        } else {
          const list = rowDecodeIssuesByRow.get(item.row) ?? []
          list.push(item)
          rowDecodeIssuesByRow.set(item.row, list)
        }
      }

      if (parsed.metadata.templateVersion !== TEMPLATE_VERSION_V2) {
        fileIssues.push({
          row: 0,
          column: 'File',
          code: 'INVALID_METADATA',
          message: 'File: metadata template tidak sesuai.',
        })
      }

      const structureIssues = [...fileIssues, ...sourceCellTypeIssues]
      const articleById = new Map(snapshot.articles.map(article => [article.id, article]))
      const seen = new Set()
      const knownById = new Map()

      if (fileIssues.length === 0) {
        for (const row of parsed.rows ?? []) {
          const id = row.cells[0] ?? ''
          if (!articleById.has(id)) {
            structureIssues.push({
              row: row.excelRow,
              column: 'ID Artikel',
              code: 'UNKNOWN_ARTICLE',
              message: 'ID Artikel: artikel tidak termasuk dalam file export ini.',
            })
            continue
          }
          if (seen.has(id)) {
            structureIssues.push({
              row: row.excelRow,
              column: 'ID Artikel',
              code: 'DUPLICATE_ARTICLE',
              message: 'ID Artikel: artikel muncul lebih dari sekali.',
            })
            continue
          }
          seen.add(id)
          knownById.set(id, row)

          const article = articleById.get(id)
          for (let index = 1; index < SOURCE_HEADERS.length; index += 1) {
            if (row.cells[index] !== article.sourceCells[index]) {
              structureIssues.push({
                row: row.excelRow,
                column: SOURCE_HEADERS[index],
                code: 'SOURCE_TAMPERED',
                message: `${SOURCE_HEADERS[index]}: data sumber berubah di file; gunakan nilai template asli.`,
              })
            }
          }
        }

        for (const article of snapshot.articles) {
          if (!seen.has(article.id)) {
            structureIssues.push({
              row: 0,
              column: 'ID Artikel',
              code: 'MISSING_ARTICLE',
              message: 'ID Artikel: artikel dari template tidak ada di file.',
            })
          }
        }
      }

      if (structureIssues.length > 0) {
        const allIssues = sortIssues([
          ...structureIssues,
          ...[...rowDecodeIssuesByRow.values()].flat(),
        ])
        const corrRows = (parsed.rows ?? []).map(row => ({
          excelRow: row.excelRow,
          articleId: row.cells[0] ?? '',
          cells: row.cells,
        }))
        let corrBuffer
        try {
          corrBuffer = await workbooks.buildProgressiveFeedbackWorkbook({
            snapshot,
            rows: corrRows,
            issues: allIssues,
          })
        } catch {
          throw fault('INVALID_WORKBOOK')
        }
        if (!Buffer.isBuffer(corrBuffer) || corrBuffer.length > limits.xlsxBytes) {
          throw fault('INVALID_WORKBOOK')
        }
        return {
          kind: 'structure_correction',
          buffer: corrBuffer,
          exportId: snapshot.id,
          expiresAt: snapshot.expiresAt,
        }
      }

      const [freshSource, freshOptions] = await Promise.all([
        loadFreshBucketSource(),
        loadFreshFeedbackOptions(),
      ])
      const { groupsById } = buildStoreGroups(freshSource, storeCode)
      const freshTpSlocs = optionList(freshOptions, 'tpSlocs')
      const freshReasons = optionList(freshOptions, 'reasons')
      const freshOptionsClean = { tpSlocs: freshTpSlocs, reasons: freshReasons }
      const createdAt = now()
      const createdAtLabel = formatFeedbackCreatedAt(createdAt, freshSource.businessTimezone)
      const previewId = randomId()

      let readyCount = 0
      let blankCount = 0
      let invalidCount = 0
      let deferredCount = 0
      let skippedCount = 0
      let operatorCount = 0

      const selected = []
      const selectedPlans = []
      let selectedSourceRows = 0
      let deferredStarted = false
      let anyInputCellTruncated = false
      const remainingItems = []
      const fileNotes = []

      for (const article of snapshot.articles) {
        const row = knownById.get(article.id)
        const entry = groupsById.get(article.id)

        // 1. Fresh terminal / operator status first
        if (!entry) {
          skippedCount += 1
          operatorCount += 1
          continue
        }
        if (entry.summary.status === 'DONE') {
          skippedCount += 1
          continue
        }
        if (entry.summary.status !== 'PENDING') {
          skippedCount += 1
          operatorCount += 1
          continue
        }
        if (entry.rows.length > limits.sourceRowsPerGroup || entry.rows.length > MAX_BATCH_SOURCE_ROWS) {
          skippedCount += 1
          operatorCount += 1
          continue
        }

        const freshArticle = toExportArticle(entry, storeCode)
        const rawInputCells = row.cells.slice(SOURCE_HEADERS.length, SOURCE_HEADERS.length + INPUT_HEADERS.length)
        const safeInputCells = Array.from({ length: INPUT_HEADERS.length }, (_, i) => (
          typeof rawInputCells[i] === 'string' ? rawInputCells[i] : ''
        ))
        const rowDecodeIssues = rowDecodeIssuesByRow.get(row.excelRow) ?? []
        const body = bodyFromCellsStrict(row.cells, article.sourceVersion, snapshot)

        // 2. Source / master changed
        const sourceChanged = freshArticle.sourceVersion !== article.sourceVersion
        const masterChanged = hasSelectedMasterChanged(body, snapshot, freshOptionsClean)
        if (sourceChanged || masterChanged) {
          invalidCount += 1
          const oldRef = formatOldInputReference(article.id, safeInputCells)
          if (oldRef !== null) {
            fileNotes.push({
              row: 0,
              column: 'File',
              code: 'SOURCE_CHANGED_REF',
              message: oldRef,
            })
          }
          remainingItems.push({
            freshArticle,
            safeInputCells: Array(INPUT_HEADERS.length).fill(''),
            issues: [{
              column: 'ID Artikel',
              code: sourceChanged ? 'SOURCE_CHANGED' : 'MASTER_CHANGED',
              message: SOURCE_OR_MASTER_CHANGED_MESSAGE,
            }],
          })
          continue
        }

        // 3. Blank row (all H:O empty and no cell-type decode issue)
        if (rowDecodeIssues.length === 0 && safeInputCells.every(cell => cell.trim() === '')) {
          blankCount += 1
          remainingItems.push({
            freshArticle,
            safeInputCells: Array(INPUT_HEADERS.length).fill(''),
            issues: [],
          })
          continue
        }

        // 4. Cell-type or field validation issues
        const fieldIssues = collectFeedbackIssues(body, freshOptionsClean, row.excelRow)
        const combinedIssues = [...rowDecodeIssues, ...fieldIssues]
        if (combinedIssues.length > 0) {
          invalidCount += 1
          const bounded = boundSafeInputCells(safeInputCells)
          if (bounded.truncated) anyInputCellTruncated = true
          remainingItems.push({
            freshArticle,
            safeInputCells: bounded.cells,
            issues: combinedIssues.map(item => ({
              column: item.column,
              code: item.code,
              message: item.message,
            })),
          })
          continue
        }

        // 5. Ready candidate: validate body + preflight writer sizing
        const normalized = validateFeedbackBody(body, freshOptionsClean)
        const preflightPlan = {
          operationId: `${previewId}:${selectedPlans.length}`,
          groupId: entry.summary.id,
          actorId,
          pic,
          createdAt: createdAtLabel,
          sourceVersion: article.sourceVersion,
          committedSourceVersion: committedSourceVersionOf(entry.rows),
          sourceIds: entry.rows.map(r => r.id),
          payloadHash: createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex'),
          inputCells: buildInputCells({
            group: entry.summary,
            rows: entry.rows,
            normalized,
            principal,
            createdAt: createdAtLabel,
          }),
          dataRowIndexes: entry.rows.map(r => r.rowIndex0),
        }

        // Single group alone exceeds writer 1 MiB limit -> operator/skipped, never loops forever.
        if (!estimateBatchRequestBytes([preflightPlan]).fits) {
          skippedCount += 1
          operatorCount += 1
          continue
        }

        const nextGroupCount = selectedPlans.length + 1
        const nextSourceRows = selectedSourceRows + entry.rows.length
        const fitsBatch = !deferredStarted
          && nextGroupCount <= MAX_BATCH_GROUPS
          && nextSourceRows <= MAX_BATCH_SOURCE_ROWS
          && estimateBatchRequestBytes([...selectedPlans, preflightPlan]).fits

        if (fitsBatch) {
          readyCount += 1
          selectedSourceRows = nextSourceRows
          selectedPlans.push(preflightPlan)
          selected.push({
            article,
            excelRow: row.excelRow,
            body,
          })
        } else {
          deferredStarted = true
          deferredCount += 1
          const bounded = boundSafeInputCells(safeInputCells)
          if (bounded.truncated) anyInputCellTruncated = true
          remainingItems.push({
            freshArticle,
            safeInputCells: bounded.cells,
            issues: [],
          })
        }
      }

      if (anyInputCellTruncated) {
        fileNotes.push({
          row: 0,
          column: 'File',
          code: 'REPORT_TRUNCATED',
          message: 'Sebagian teks sel input yang terlalu panjang dipotong untuk file lanjutan; file asli pengguna tetap tersedia.',
        })
      }

      const articleCount = snapshot.articles.length
      const remainingCount = blankCount + invalidCount + deferredCount
      if (
        articleCount !== readyCount + blankCount + invalidCount + deferredCount + skippedCount
        || operatorCount > skippedCount
      ) {
        throw serviceUnavailable()
      }

      const counts = {
        articleCount,
        readyCount,
        blankCount,
        invalidCount,
        deferredCount,
        skippedCount,
        operatorCount,
        remainingCount,
      }

      const hasContinuation = remainingCount > 0
      const correctionId = hasContinuation ? randomId() : null
      let continuationPlan = null

      if (hasContinuation) {
        continuationPlan = await buildContinuationPlan({
          remainingItems,
          fileNotes,
          correctionId,
          sourceOperationId: readyCount > 0 ? previewId : null,
          actorId,
          storeCode,
          createdAt,
          expiresAt: snapshot.expiresAt,
          tpSlocs: freshTpSlocs,
          reasons: freshReasons,
        })
      }

      const created = {
        exportIds: [],
        partIds: [],
        correctionId: null,
        operationId: null,
        previewId: null,
      }

      try {
        if (continuationPlan) {
          for (const part of continuationPlan.parts) {
            await store.createExport(part.childSnapshot)
            created.exportIds.push(part.childSnapshot.id)
            await store.createCorrectionPart(part.partData)
            created.partIds.push(part.partData.id)
          }
          await store.createCorrection(continuationPlan.manifest)
          created.correctionId = continuationPlan.manifest.id
        }

        if (readyCount === 0) {
          return {
            state: 'NO_WRITE',
            correctionId,
            ...counts,
          }
        }

        const previewExpiresAt = Math.min(
          createdAt + IMPORT_LIMITS.previewTtlSeconds * 1000,
          snapshot.expiresAt,
        )
        const previewRows = selected.map(item => ({
          articleId: item.article.id,
          excelRow: item.excelRow,
          body: item.body,
        }))

        const operation = {
          id: previewId,
          exportId: snapshot.id,
          actorId,
          storeCode,
          createdAt,
          expiresAt: previewExpiresAt,
          recoveryExpiresAt: snapshot.expiresAt,
          businessTimezone: freshSource.businessTimezone,
          counts,
          selectedArticles: selected.map(item => ({
            id: item.article.id,
            sourceVersion: item.article.sourceVersion,
          })),
          correctionId,
        }

        const previewRecord = {
          id: previewId,
          exportId: snapshot.id,
          actorId,
          storeCode,
          expiresAt: previewExpiresAt,
          rows: previewRows,
          digest: digestOrderedRows(previewRows),
        }

        await store.createOperation(operation)
        created.operationId = operation.id
        await store.createPreview(previewRecord)
        created.previewId = previewRecord.id

        return {
          state: 'PREVIEW',
          previewId,
          expiresAt: previewExpiresAt,
          recoveryExpiresAt: snapshot.expiresAt,
          ...counts,
          articles: selected.map(item => ({
            id: item.article.id,
            sku: item.article.sourceCells[4],
            batch: item.article.sourceCells[3],
          })),
        }
      } catch (error) {
        await cleanupCreated(created)
        throw error
      }
    },

    async confirmRound(principal, previewId) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      const pic = requirePic(principal)
      requireProgressiveStore()
      requireWriter()
      const id = normalizeUuid(previewId)

      const op = await store.getOperation(id)
      if (!op || op.actorId !== actorId || op.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }

      const syntheticSnapshot = syntheticSnapshotFromOperation(op)
      const inspected = await writer.inspectMany({ snapshot: syntheticSnapshot })
      if (inspected.state === 'COMMITTED') {
        return buildCommittedReceipt(op, inspected.committedCount, new Date(now()).toISOString())
      }
      if (inspected.state === 'UNCONFIRMED') {
        throw faultWithStatus('WRITE_UNCONFIRMED', 409)
      }

      const preview = await store.getPreview(op.id)
      if (!preview) throw fault('PREVIEW_EXPIRED')
      if (preview.exportId !== op.exportId || preview.actorId !== actorId || preview.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }
      if (digestOrderedRows(preview.rows) !== preview.digest) {
        throw serviceUnavailable()
      }
      if (preview.rows.length !== op.selectedArticles.length) {
        throw serviceUnavailable()
      }
      for (let i = 0; i < preview.rows.length; i += 1) {
        if (
          preview.rows[i].articleId !== op.selectedArticles[i].id
          || preview.rows[i].body.sourceVersion !== op.selectedArticles[i].sourceVersion
        ) {
          throw serviceUnavailable()
        }
      }

      const snapshot = await store.getExport(op.exportId)
      if (!snapshot || snapshot.actorId !== actorId || snapshot.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }

      let result
      try {
        result = await writer.commitMany({
          operationId: op.id,
          inspectCommitted: async ({ tables, entries }) => {
            if (!Array.isArray(entries) || !tables?.dataRows || !tables?.inputRows) {
              return null
            }
            const verified = verifyExactOperationSet({
              operationId: op.id,
              actorId: op.actorId,
              articles: op.selectedArticles,
              entries,
              tables,
            })
            if (verified.state === 'COMMITTED') {
              return { feedbacks: verified.feedbacks }
            }
            return null
          },
          preparePlans: async ({ operationId }) => {
            const [freshSource, freshOptions] = await Promise.all([
              loadFreshBucketSource(),
              loadFreshFeedbackOptions(),
            ])
            const { groupsById } = buildStoreGroups(freshSource, storeCode)
            const freshOptionsClean = {
              tpSlocs: optionList(freshOptions, 'tpSlocs'),
              reasons: optionList(freshOptions, 'reasons'),
            }
            const createdAtLabel = formatFeedbackCreatedAt(now(), freshSource.businessTimezone)
            const articleById = new Map(snapshot.articles.map(article => [article.id, article]))
            const plans = []

            for (let index = 0; index < preview.rows.length; index += 1) {
              const row = preview.rows[index]
              const expectedArticle = op.selectedArticles[index]
              const frozenArticle = articleById.get(row.articleId)
              if (!frozenArticle || row.articleId !== expectedArticle.id) {
                throw fault('IMPORT_PREVIEW_STALE')
              }
              const entry = groupsById.get(row.articleId)
              if (!entry || entry.summary.status !== 'PENDING') {
                throw fault('IMPORT_PREVIEW_STALE')
              }
              const currentVersion = sourceVersion(entry.rows)
              if (currentVersion !== expectedArticle.sourceVersion || row.body.sourceVersion !== currentVersion) {
                throw fault('IMPORT_PREVIEW_STALE')
              }
              const freshArticle = toExportArticle(entry, storeCode)
              for (let col = 0; col < SOURCE_HEADERS.length; col += 1) {
                if (freshArticle.sourceCells[col] !== frozenArticle.sourceCells[col]) {
                  throw fault('IMPORT_PREVIEW_STALE')
                }
              }
              if (hasSelectedMasterChanged(row.body, snapshot, freshOptionsClean)) {
                throw fault('IMPORT_PREVIEW_STALE')
              }

              let normalized
              try {
                normalized = validateFeedbackBody(row.body, freshOptionsClean)
              } catch (err) {
                if (err?.code === 'INVALID_REQUEST') throw fault('IMPORT_PREVIEW_STALE')
                throw err
              }

              plans.push({
                operationId: `${operationId}:${index}`,
                groupId: entry.summary.id,
                actorId,
                pic,
                createdAt: createdAtLabel,
                sourceVersion: currentVersion,
                committedSourceVersion: committedSourceVersionOf(entry.rows),
                sourceIds: entry.rows.map(entryRow => entryRow.id),
                payloadHash: createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex'),
                inputCells: buildInputCells({
                  group: entry.summary,
                  rows: entry.rows,
                  normalized,
                  principal,
                  createdAt: createdAtLabel,
                }),
                dataRowIndexes: entry.rows.map(entryRow => entryRow.rowIndex0),
              })
            }

            return plans
          },
        })
      } catch (error) {
        if (error?.code === 'WRITE_UNCONFIRMED') {
          throw faultWithStatus('WRITE_UNCONFIRMED', 409)
        }
        throw error
      }

      if (typeof invalidateBucketCache === 'function') {
        try {
          await invalidateBucketCache()
        } catch {
          // Proven commit already happened; cache staleness is not a failed write.
        }
      }

      return buildCommittedReceipt(op, result.feedbacks.length, result.fetchedAt, result.businessTimezone)
    },

    async roundStatus(principal, previewId) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      requireProgressiveStore()
      if (typeof writer?.inspectMany !== 'function') throw serviceUnavailable()
      const id = normalizeUuid(previewId)

      const op = await store.getOperation(id)
      if (!op || op.actorId !== actorId || op.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }

      const inspected = await writer.inspectMany({ snapshot: syntheticSnapshotFromOperation(op) })
      if (inspected.state === 'COMMITTED') {
        return buildCommittedReceipt(op, inspected.committedCount, new Date(now()).toISOString())
      }
      return {
        previewId: op.id,
        state: inspected.state,
      }
    },

    async downloadCorrection(principal, correctionId) {
      const storeCode = requirePrincipalStoreCode(principal)
      const actorId = requireActor(principal)
      requireProgressiveStore()
      const id = normalizeUuid(correctionId)

      const manifest = await store.getCorrection(id)
      if (!manifest || manifest.actorId !== actorId || manifest.storeCode !== storeCode) {
        throw fault('NOT_FOUND')
      }

      if (manifest.sourceOperationId !== null) {
        await assertOperationCommitted(principal, manifest.sourceOperationId)
      }

      const partBuffers = []
      for (const partId of manifest.partIds) {
        const [childSnapshot, partData] = await Promise.all([
          store.getExport(partId),
          store.getCorrectionPart(partId),
        ])
        if (!childSnapshot || !partData) {
          throw fault('NOT_FOUND')
        }
        if (
          childSnapshot.actorId !== actorId
          || childSnapshot.storeCode !== storeCode
          || partData.actorId !== actorId
          || partData.storeCode !== storeCode
          || partData.correctionId !== manifest.id
        ) {
          throw fault('NOT_FOUND')
        }
        const articleById = new Map(childSnapshot.articles.map(article => [article.id, article]))
        const renderRows = partData.rows.map((row) => {
          const article = articleById.get(row.articleId)
          if (!article) throw serviceUnavailable()
          return {
            excelRow: row.excelRow,
            articleId: row.articleId,
            cells: [...article.sourceCells, ...row.inputCells],
          }
        })
        const buffer = await workbooks.buildProgressiveFeedbackWorkbook({
          snapshot: childSnapshot,
          rows: renderRows,
          issues: partData.issues,
        })
        if (!Buffer.isBuffer(buffer)) throw serviceUnavailable()
        partBuffers.push(buffer)
      }

      let finalBuffer
      let mime
      let filename
      if (partBuffers.length === 1) {
        finalBuffer = partBuffers[0]
        mime = XLSX_MIME
        filename = `feedback-${manifest.id}-lanjutan.xlsx`
      } else {
        finalBuffer = await packZipParts(partBuffers, limits.zipBytes)
        mime = ZIP_MIME
        filename = `feedback-${manifest.id}-lanjutan.zip`
      }

      return {
        kind: 'file',
        buffer: finalBuffer,
        mime,
        filename,
        correctionId: manifest.id,
        articleCount: manifest.articleCount,
        editableCount: manifest.editableCount,
        operatorCount: manifest.operatorCount,
        partCount: manifest.partCount,
      }
    },
  }
}
