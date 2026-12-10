import express from 'express'
import { requirePrincipalStoreCode } from './articles.js'
import { fault } from './errors.js'
import { FILE_RATE_LIMITS, IMPORT_LIMITS, XLSX_MIME } from './feedback-import-contract.js'
import { createRequireStore } from './guards.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const JSON_MIME = 'application/json'

function sendXlsx(res, status, result) {
  if (status === 422) {
    res.set('X-Feedback-Result', 'rejected')
    res.set('Content-Disposition', `attachment; filename="feedback-${result.exportId}-koreksi.xlsx"`)
  } else {
    res.set('X-Export-Id', result.exportId)
    // Export expiry is a server-generated epoch-ms integer, never uploaded text.
    res.set('X-Export-Expires-At', String(result.expiresAt))
    if (Number.isInteger(result.articleCount)) {
      res.set('X-Export-Count', String(result.articleCount))
    }
    if (Number.isInteger(result.totalPendingCount)) {
      res.set('X-Export-Total-Pending', String(result.totalPendingCount))
    }
    res.set('Content-Disposition', `attachment; filename="feedback-${result.exportId}.xlsx"`)
  }
  res.status(status).type(XLSX_MIME).send(result.buffer)
}

// ponytail: fixed v1 file limits stay constants; move to config only if the
// owner asks to tune them per deployment.
export function createFeedbackImportRouter({ config, auth, limiter, feedbackImport }) {
  const router = express.Router()
  const requireStore = createRequireStore({ auth, limiter, config })
  const parseJson = express.json({ limit: config.jsonBodyLimitBytes, strict: true })
  // Raw parser is per-route only; never mount it globally.
  const parseUpload = express.raw({ type: XLSX_MIME, limit: IMPORT_LIMITS.uploadBytes })

  const rejectQuery = (req, _res, next) => {
    try {
      if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
      next()
    } catch (error) {
      next(error)
    }
  }

  const requireUuid = (req, _res, next) => {
    try {
      if (!UUID_PATTERN.test(req.params.exportId)) throw fault('NOT_FOUND')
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
      const checks = [
        [FILE_RATE_LIMITS.account, principal.id],
        [FILE_RATE_LIMITS.store, storeCode],
      ]
      for (const [rule, key] of checks) {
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
    if (typeof feedbackImport?.[method] !== 'function') throw fault('SERVICE_UNAVAILABLE')
    return feedbackImport[method].bind(feedbackImport)
  }

  router.post(
    '/',
    requireStore,
    rejectQuery,
    requireContentType(JSON_MIME),
    applyFileLimits,
    parseJson,
    wrap(async (req, res) => {
      const result = await service('exportFile')(res.locals.principal, req.body)
      if (result?.kind !== 'file') throw fault('INTERNAL_ERROR')
      sendXlsx(res, 201, result)
    }),
  )

  router.post(
    '/:exportId/validate',
    requireStore,
    rejectQuery,
    requireUuid,
    requireContentType(XLSX_MIME),
    applyFileLimits,
    parseUpload,
    wrap(async (req, res) => {
      const result = await service('validateFile')(res.locals.principal, req.params.exportId, req.body)
      if (result?.kind === 'file') return sendXlsx(res, 422, result)
      if (result?.kind !== 'preview') throw fault('INTERNAL_ERROR')
      return res.status(200).json(result.value)
    }),
  )

  router.post(
    '/:exportId/confirm',
    requireStore,
    rejectQuery,
    requireUuid,
    requireContentType(JSON_MIME),
    applyFileLimits,
    parseJson,
    wrap(async (req, res) => {
      const result = await service('confirm')(res.locals.principal, req.params.exportId, req.body)
      if (result?.kind === 'file') return sendXlsx(res, 422, result)
      if (result?.kind !== 'committed') throw fault('INTERNAL_ERROR')
      return res.status(200).json(result.value)
    }),
  )

  router.get(
    '/:exportId/status',
    requireStore,
    rejectQuery,
    requireUuid,
    wrap(async (req, res) => {
      const result = await service('status')(res.locals.principal, req.params.exportId)
      res.status(200).json(result)
    }),
  )

  return router
}