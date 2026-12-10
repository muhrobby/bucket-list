import { validateFeedbackBody } from './feedback.js'
import { fault, isPublicFault } from './errors.js'

export const IMPORT_LIMITS = Object.freeze({
  articles: 100,
  sourceRows: 500,
  uploadBytes: 2 * 1024 * 1024,
  zipEntries: 256,
  zipEntryBytes: 4 * 1024 * 1024,
  zipTotalBytes: 16 * 1024 * 1024,
  zipTimeoutMs: 5000,
  parseTimeoutMs: 15000,
  exportTtlSeconds: 604800,
  previewTtlSeconds: 900,
})

// Fixed v1 rate limits for offline file routes (no new env, per plan §1.4).
export const FILE_RATE_LIMITS = Object.freeze({
  account: Object.freeze({ bucket: 'feedback-file-account', limit: 10, windowSeconds: 60 }),
  store: Object.freeze({ bucket: 'feedback-file-store', limit: 20, windowSeconds: 60 }),
})

export const TEMPLATE_VERSION = '1'
export const TEMPLATE_VERSION_V2 = '2'
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const ZIP_MIME = 'application/zip'
export const IMPORT_BASE = '/api/v1/feedback-exports'

export const PROGRESSIVE_LIMITS = Object.freeze({
  articlesPerPart: 250,
  maxFeedbackRowsV2: 251,
  maxStatusRowsV2: 251,
  statusColumns: 7,
  xlsxBytes: 2 * 1024 * 1024,
  zipBytes: 16 * 1024 * 1024,
  maxParts: 40,
  snapshotRecordBytes: 512 * 1024,
  totalSnapshotBytes: 8 * 1024 * 1024,
  sourceRowsPerGroup: 500,
})

export const STATUS_HEADERS = [
  'ID', 'Toko', 'Batch', 'SKU', 'Nama Artikel', 'Qty Incomplete', 'Status',
]

export const OPERATOR_STATUS_LABEL = 'Perlu penanganan operator'

export const SOURCE_HEADERS = [
  'ID Artikel', 'Versi Sumber', 'Toko', 'Batch', 'SKU',
  'Nama Artikel', 'Qty Incomplete',
]

export const INPUT_HEADERS = [
  'TP/SLoc', 'Qty TP', 'No. Article Document', 'Reason Tidak di TP',
  'No. Receipt', 'Tujuan TP Sebelumnya', 'Dokumen TP Sebelumnya', 'Detail Reason',
]

export const ERROR_HEADER = 'Kesalahan'

export const INPUT_KEYS = [
  'tpSlocId', 'qtyTp', 'articleDocument', 'reasonId',
  'receipt', 'previousDestination', 'previousDocument', 'detailReason',
]

/** @typedef {{row:number, column:string, code:string, message:string}} ImportIssue */
/** @typedef {{id:string, sourceVersion:string, sourceCells:string[]}} ExportArticle */
/** @typedef {{id:string,label:string,kind:string}} MasterOption */
/** @typedef {{id:string, version:'1', actorId:string, storeCode:string,
 * createdAt:number, expiresAt:number, articles:ExportArticle[],
 * tpSlocs:MasterOption[], reasons:MasterOption[]}} ExportSnapshot */
/** @typedef {{articleId:string, excelRow:number, body:{sourceVersion:string,
 * tpSlocId:string, qtyTp:string, articleDocument:string, reasonId:string,
 * receipt:string, previousDestination:string, previousDocument:string,
 * detailReason:string}}} ImportDraftRow */
/** @typedef {{id:string, exportId:string, actorId:string, storeCode:string,
 * expiresAt:number, rows:ImportDraftRow[], digest:string}} ImportPreview */

const MAX_LENGTHS = Object.freeze({
  masterId: 64,
  qtyTp: 32,
  text: 256,
  detailReason: 2000,
})

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const POSITIVE_DIGIT_PATTERN = /[1-9]/

const COLUMN_ORDER = new Map(INPUT_KEYS.map((key, index) => [key, index]))
const HEADER_BY_KEY = Object.fromEntries(INPUT_KEYS.map((key, index) => [key, INPUT_HEADERS[index]]))

const REQUIRED_MESSAGES = {
  tpSlocId: 'TP/SLoc: wajib diisi.',
  reasonId: 'Reason Tidak di TP: wajib diisi untuk Tidak di TP.',
  qtyTp: 'Qty TP: wajib diisi untuk TP.',
  articleDocument: 'No. Article Document: wajib diisi untuk TP.',
  receipt: 'No. Receipt: wajib diisi untuk reason terjual.',
  previousDestination: 'Tujuan TP Sebelumnya: wajib diisi untuk TP sebelumnya.',
  previousDocument: 'Dokumen TP Sebelumnya: wajib diisi untuk TP sebelumnya.',
  detailReason: 'Detail Reason: wajib diisi untuk reason lainnya.',
}

const NOT_TP_COMMON_EMPTY = ['qtyTp', 'articleDocument']

// NOT_TP_COMMON_EMPTY is reported for every NOT_TP row before the reason is
// resolved, so branch-specific rules list only their own extra empty fields.
const BRANCH_RULES = Object.freeze({
  TP: {
    required: ['qtyTp', 'articleDocument'],
    empty: ['reasonId', 'receipt', 'previousDestination', 'previousDocument', 'detailReason'],
  },
  SOLD: {
    required: ['receipt'],
    empty: ['previousDestination', 'previousDocument'],
  },
  PREVIOUS_TP: {
    required: ['previousDestination', 'previousDocument'],
    empty: ['receipt'],
  },
  OTHER: {
    required: ['detailReason'],
    empty: ['receipt', 'previousDestination', 'previousDocument'],
  },
  GENERAL: {
    required: [],
    empty: ['receipt', 'previousDestination', 'previousDocument'],
  },
})

const MESSAGES = {
  NOT_IN_MASTER: header => `${header}: nilai tidak tersedia dalam master.`,
  MUST_BE_EMPTY: header => `${header}: harus kosong untuk pilihan ini.`,
  INVALID_DECIMAL: header => `${header}: gunakan angka desimal positif, contoh 1.5.`,
  TOO_LONG: header => `${header}: melebihi batas panjang.`,
  INVALID_CELL_TYPE: header => `${header}: tipe sel tidak didukung.`,
  SOURCE_TAMPERED: header => `${header}: data sumber berubah di file; gunakan nilai template asli.`,
  SOURCE_CHANGED: header => `${header}: data sumber sudah berubah; ekspor ulang artikel.`,
  ARTICLE_NOT_PENDING: () => 'ID Artikel: artikel sudah tidak berstatus PENDING.',
  DUPLICATE_ARTICLE: () => 'ID Artikel: artikel muncul lebih dari sekali.',
  MISSING_ARTICLE: () => 'ID Artikel: artikel dari template tidak ada di file.',
  UNKNOWN_ARTICLE: () => 'ID Artikel: artikel tidak termasuk dalam file export ini.',
  INVALID_HEADERS: () => 'File: header kolom tidak sesuai template.',
  INVALID_METADATA: () => 'File: metadata template tidak sesuai.',
  INVALID_STRUCTURE: () => 'File: struktur file tidak valid.',
}

function pushIssue(issues, row, key, code) {
  const header = HEADER_BY_KEY[key]
  const message = code === 'REQUIRED' ? REQUIRED_MESSAGES[key] : MESSAGES[code](header)
  issues.push({ row, column: header, code, message })
}

function isValidPositiveDecimal(value) {
  return DECIMAL_PATTERN.test(value) && POSITIVE_DIGIT_PATTERN.test(value)
}

function sortIssues(issues) {
  issues.sort((a, b) => (
    a.row - b.row
    || (COLUMN_ORDER.get(a.column) ?? INPUT_KEYS.length) - (COLUMN_ORDER.get(b.column) ?? INPUT_KEYS.length)
    || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
  ))
  return issues
}

/**
 * Collect every issue for one article row without short-circuiting, then require the
 * online validator to accept the row before reporting it as valid.
 */
export function collectFeedbackIssues(body, options, excelRow) {
  const raw = body !== null && typeof body === 'object' ? body : {}
  const issues = []

  for (const key of INPUT_KEYS) {
    if (typeof raw[key] !== 'string') {
      pushIssue(issues, excelRow, key, 'INVALID_CELL_TYPE')
    }
  }

  const text = Object.fromEntries(
    INPUT_KEYS.map(key => [key, typeof raw[key] === 'string' ? raw[key].trim() : '']),
  )

  if (text.tpSlocId.length > MAX_LENGTHS.masterId) pushIssue(issues, excelRow, 'tpSlocId', 'TOO_LONG')
  if (text.reasonId.length > MAX_LENGTHS.masterId) pushIssue(issues, excelRow, 'reasonId', 'TOO_LONG')
  if (text.qtyTp.length > MAX_LENGTHS.qtyTp) pushIssue(issues, excelRow, 'qtyTp', 'TOO_LONG')
  if (text.detailReason.length > MAX_LENGTHS.detailReason) pushIssue(issues, excelRow, 'detailReason', 'TOO_LONG')
  for (const key of ['articleDocument', 'receipt', 'previousDestination', 'previousDocument']) {
    if (text[key].length > MAX_LENGTHS.text) pushIssue(issues, excelRow, key, 'TOO_LONG')
  }

  const tpOption = Array.isArray(options?.tpSlocs)
    ? options.tpSlocs.find(option => option.id === text.tpSlocId)
    : undefined

  if (text.tpSlocId === '') {
    pushIssue(issues, excelRow, 'tpSlocId', 'REQUIRED')
  } else if (!tpOption) {
    pushIssue(issues, excelRow, 'tpSlocId', 'NOT_IN_MASTER')
  }

  let branch = null
  if (tpOption?.kind === 'TP') {
    branch = 'TP'
  } else if (tpOption?.kind === 'NOT_TP') {
    // Every NOT_TP branch forbids these fields, so report them even when the
    // reason is missing or unknown instead of guessing a branch.
    for (const key of NOT_TP_COMMON_EMPTY) {
      if (text[key] !== '') pushIssue(issues, excelRow, key, 'MUST_BE_EMPTY')
    }
    const reasonOption = Array.isArray(options.reasons)
      ? options.reasons.find(option => option.id === text.reasonId)
      : undefined
    if (text.reasonId === '') {
      pushIssue(issues, excelRow, 'reasonId', 'REQUIRED')
    } else if (!reasonOption) {
      pushIssue(issues, excelRow, 'reasonId', 'NOT_IN_MASTER')
    } else if (BRANCH_RULES[reasonOption.kind]) {
      branch = reasonOption.kind
    } else {
      throw fault('SERVICE_UNAVAILABLE')
    }
  } else if (tpOption) {
    throw fault('SERVICE_UNAVAILABLE')
  }

  if (branch) {
    const rules = BRANCH_RULES[branch]
    for (const key of rules.required) {
      if (text[key] === '') pushIssue(issues, excelRow, key, 'REQUIRED')
    }
    for (const key of rules.empty) {
      if (text[key] !== '') pushIssue(issues, excelRow, key, 'MUST_BE_EMPTY')
    }
    if (branch === 'TP' && text.qtyTp !== '' && !isValidPositiveDecimal(text.qtyTp)) {
      pushIssue(issues, excelRow, 'qtyTp', 'INVALID_DECIMAL')
    }
  }

  sortIssues(issues)

  if (issues.length > 0) {
    return issues
  }

  try {
    validateFeedbackBody({
      sourceVersion: typeof raw.sourceVersion === 'string' ? raw.sourceVersion : '',
      ...text,
    }, options)
  } catch (error) {
    if (isPublicFault(error) && error.code === 'INVALID_REQUEST') {
      return [{
        row: excelRow,
        column: 'File',
        code: 'INVALID_STRUCTURE',
        message: MESSAGES.INVALID_STRUCTURE(),
      }]
    }
    throw error
  }

  return issues
}