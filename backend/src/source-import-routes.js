import { createHash } from 'node:crypto'
import express from 'express'
import { requirePrincipalStoreCode } from './articles.js'
import { fault } from './errors.js'
import { FILE_RATE_LIMITS, IMPORT_LIMITS, XLSX_MIME } from './feedback-import-contract.js'
import { createRequireStore, parseBearer } from './guards.js'

// Task 3: same API namespace and file rate limits as the feedback import routes.
export const SOURCE_IMPORT_BASE = '/api/v1/source-import'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const JSON_MIME = 'application/json'
const SALES_COLUMN = 10 // SOURCE_HEADERS[10] = 'Total Unrealized Sales'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The session record has no public id, so the bearer token itself identifies the
// session. Hash it to keep the raw token out of Redis.
function sessionId(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function actorOf(res) {
  const principal = res.locals.principal
  return { id: principal.id, name: principal.name, sessionId: res.locals.sessionId }
}

// Drop the sales value from every previewed row; never echo the uploaded workbook.
function publicPreview(result) {
  const rows = Array.isArray(result?.rows) ? result.rows.map(row => {
    const values = Array.isArray(row.values) ? [...row.values] : []
    if (values.length > SALES_COLUMN) values[SALES_COLUMN] = ''
    const item = { ...row, values }
    delete item.unrealizedSales
    delete item.totalUnrealizedSales
    return item
  }) : []
  return { ...result, rows }
}

export function createSourceImportRouter({ config, auth, limiter, sourceImport }) {
  const router = express.Router()
  const requireStore = createRequireStore({ auth, limiter, config })
  const parseJson = express.json({ limit: config.jsonBodyLimitBytes, strict: true })
  const parseUpload = express.raw({ type: [XLSX_MIME, 'text/csv'], limit: IMPORT_LIMITS.uploadBytes })

  const bindSession = (req, res, next) => {
    try {
      res.locals.sessionId = sessionId(parseBearer(req))
      next()
    } catch (error) {
      next(error)
    }
  }

  const requireAdminRole = (_req, res, next) => {
    const roleId = res.locals.principal?.roleId
    if (roleId !== '1' && roleId !== '2') return next(fault('ACCESS_DENIED'))
    return next()
  }

  const rejectQuery = (req, _res, next) => {
    try {
      if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
      next()
    } catch (error) {
      next(error)
    }
  }

  const requireContentType = type => (req, _res, next) => {
    try {
      if (!req.is(type)) throw fault('INVALID_REQUEST')
      next()
    } catch (error) {
      next(error)
    }
  }

  const applyFileLimits = async (req, res, next) => {
    try {
      const principal = res.locals.principal
      const storeCode = requirePrincipalStoreCode(principal)
      for (const [rule, key] of [[FILE_RATE_LIMITS.account, principal.id], [FILE_RATE_LIMITS.store, storeCode]]) {
        const rate = await limiter.consume({
          bucket: rule.bucket,
          key,
          limit: rule.limit,
          windowSeconds: rule.windowSeconds,
        })
        if (!rate.allowed) {
          res.set('Retry-After', String(rate.retryAfter))
          throw fault('RATE_LIMITED')
        }
      }
      next()
    } catch (error) {
      next(error)
    }
  }

  const wrap = fn => async (req, res, next) => {
    try {
      await fn(req, res)
    } catch (error) {
      if (error?.code === 'FILE_PROCESSING_BUSY') res.set('Retry-After', '5')
      next(error)
    }
  }

  const service = method => {
    if (typeof sourceImport?.[method] !== 'function') throw fault('SERVICE_UNAVAILABLE')
    return sourceImport[method].bind(sourceImport)
  }

  router.post(
    '/preview',
    requireStore,
    bindSession,
    requireAdminRole,
    rejectQuery,
    requireContentType([XLSX_MIME, 'text/csv']),
    applyFileLimits,
    parseUpload,
    wrap(async (req, res) => {
      const result = await service('preview')(actorOf(res), req.body)
      res.status(200).json(publicPreview(result))
    }),
  )

  router.post(
    '/confirm',
    requireStore,
    bindSession,
    requireAdminRole,
    rejectQuery,
    requireContentType(JSON_MIME),
    applyFileLimits,
    parseJson,
    wrap(async (req, res) => {
      if (!isPlainObject(req.body) || Object.keys(req.body).length !== 1
        || !Object.hasOwn(req.body, 'previewId') || typeof req.body.previewId !== 'string'
        || !UUID_PATTERN.test(req.body.previewId)) throw fault('INVALID_REQUEST')
      const result = await service('confirm')(actorOf(res), req.body.previewId)
      res.status(200).json(result)
    }),
  )

  router.get(
    '/operations/:previewId/status',
    requireStore,
    bindSession,
    requireAdminRole,
    rejectQuery,
    wrap(async (req, res) => {
      if (!UUID_PATTERN.test(req.params.previewId)) throw fault('INVALID_REQUEST')
      const result = await service('status')(actorOf(res), req.params.previewId)
      res.status(200).json({
        completedSteps: result.completedSteps,
        totalSteps: result.totalSteps,
        phase: result.phase,
        receipt: result.receipt,
      })
    }),
  )

  return router
}
