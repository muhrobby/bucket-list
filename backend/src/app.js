import express from 'express'
import helmet from 'helmet'
import { parseArticleQuery, validateArticleId } from './articles.js'
import { parseMonitoringQuery } from './monitoring.js'
import { fault, isPublicFault } from './errors.js'
import { validateFeedbackBodyShape } from './feedback.js'
import { createFeedbackImportRouter } from './feedback-import-routes.js'
import { IMPORT_BASE } from './feedback-import-contract.js'
import { createRequireStore, parseBearer } from './guards.js'
import { createSourceImportRouter, SOURCE_IMPORT_BASE } from './source-import-routes.js'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateLoginBody(body, config) {
  if (!isPlainObject(body)) throw fault('INVALID_REQUEST')
  const keys = Object.keys(body)
  if (keys.length !== 2 || !Object.hasOwn(body, 'nik') || !Object.hasOwn(body, 'password')) {
    throw fault('INVALID_REQUEST')
  }

  const { nik, password } = body
  if (typeof nik !== 'string' || typeof password !== 'string') throw fault('INVALID_REQUEST')
  if (nik.trim() === '' || password.trim() === '') throw fault('INVALID_REQUEST')
  if (nik.length > config.nikMaxLength || password.length > config.passwordMaxLength) {
    throw fault('INVALID_REQUEST')
  }

  return { nik, password }
}

function mapPublicError(error) {
  if (isPublicFault(error)) return error
  if (error?.type === 'entity.too.large' || error?.status === 413) {
    return fault('PAYLOAD_TOO_LARGE')
  }
  if (
    error?.type === 'entity.parse.failed'
    || (error instanceof SyntaxError && error?.status === 400)
    || (error instanceof URIError && error?.status === 400)
  ) {
    return fault('INVALID_REQUEST')
  }
  return fault('INTERNAL_ERROR')
}

export function createApp({
  config,
  auth,
  limiter,
  articles,
  feedback,
  feedbackImport,
  progressiveFeedbackImport,
  monitoring,
  sourceImport,
}) {
  const app = express()
  const allowedOrigins = new Set(config.corsOrigins)
  const requireStore = createRequireStore({ auth, limiter, config })
  const parseJson = express.json({ limit: config.jsonBodyLimitBytes, strict: true })

  app.set('trust proxy', config.trustProxy)
  app.disable('x-powered-by')

  // 1. Security headers + no-store for all API responses (including errors/404)
  app.use(helmet({
    frameguard: { action: 'deny' },
  }))
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })

  // 2. Exact CORS allowlist; preflight returns 204 without touching limiter/auth/master
  app.use((req, res, next) => {
    res.vary('Origin')
    const origin = req.get('Origin')
    if (origin === undefined) {
      return next()
    }
    if (!allowedOrigins.has(origin)) {
      return next(fault('ACCESS_DENIED'))
    }

    res.set('Access-Control-Allow-Origin', origin)
    res.set(
      'Access-Control-Expose-Headers',
      'Retry-After, Content-Disposition, X-Export-Id, X-Export-Expires-At, X-Export-Count, X-Export-Total-Pending, X-Export-Editable-Count, X-Export-Operator-Count, X-Export-Part-Count, X-Feedback-Result, X-Feedback-Legacy-Export-Id',
    )

    if (req.method === 'OPTIONS') {
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
      return res.status(204).end()
    }
    return next()
  })

  // 3. API IP limiter before JSON parsing
  app.use(async (req, res, next) => {
    try {
      const rate = await limiter.consume({
        bucket: 'api-ip',
        key: req.ip ?? 'unknown',
        limit: config.limits.apiIp.limit,
        windowSeconds: config.limits.apiIp.windowSeconds,
      })
      if (!rate.allowed) {
        res.set('Retry-After', String(rate.retryAfter))
        throw fault('RATE_LIMITED')
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  // Health / liveness check sederhana pada root
  app.get('/', (_req, res) => {
    res.status(200).json({ status: 'ok' })
  })

  // 4-5. Login route: login IP limiter -> JSON Content-Type & strict parser -> field validation -> identity+IP limiter -> auth.login
  app.post(
    '/api/v1/auth/login',
    async (req, res, next) => {
      try {
        const rate = await limiter.consume({
          bucket: 'login-ip',
          key: req.ip ?? 'unknown',
          limit: config.limits.loginIp.limit,
          windowSeconds: config.limits.loginIp.windowSeconds,
        })
        if (!rate.allowed) {
          res.set('Retry-After', String(rate.retryAfter))
          throw fault('RATE_LIMITED')
        }
        next()
      } catch (error) {
        next(error)
      }
    },
    (req, _res, next) => {
      if (!req.is('application/json')) return next(fault('INVALID_REQUEST'))
      return next()
    },
    parseJson,
    async (req, res, next) => {
      try {
        const { nik, password } = validateLoginBody(req.body, config)
        const rate = await limiter.consume({
          bucket: 'login-identity-ip',
          key: JSON.stringify([nik, req.ip ?? 'unknown']),
          limit: config.limits.loginIdentityIp.limit,
          windowSeconds: config.limits.loginIdentityIp.windowSeconds,
        })
        if (!rate.allowed) {
          res.set('Retry-After', String(rate.retryAfter))
          throw fault('RATE_LIMITED')
        }

        const result = await auth.login(nik, password)
        res.status(200).json({
          token: result.token,
          user: result.user,
          expiresAt: result.expiresAt,
        })
      } catch (error) {
        next(error)
      }
    },
  )

  // 6. /me: parseBearer -> auth.authenticate -> readAccount limiter -> public identity
  app.get('/api/v1/auth/me', requireStore, (_req, res) => {
    res.status(200).json({
      user: res.locals.principal,
      expiresAt: res.locals.session.expiresAt,
    })
  })

  // 7. /logout: parseBearer -> auth.logout (without loadMaster or readAccount)
  app.post('/api/v1/auth/logout', async (req, res, next) => {
    try {
      const token = parseBearer(req)
      await auth.logout(token)
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  // 7b. Protected read-only store articles (list & detail)
  app.get('/api/v1/articles', requireStore, async (req, res, next) => {
    try {
      const query = parseArticleQuery(req.query)
      if (!articles) throw fault('SERVICE_UNAVAILABLE')
      res.status(200).json(await articles.list(res.locals.principal, query))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/v1/articles/:id', requireStore, async (req, res, next) => {
    try {
      if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
      if (!articles) throw fault('SERVICE_UNAVAILABLE')
      res.status(200).json(await articles.detail(res.locals.principal, req.params.id))
    } catch (error) {
      next(error)
    }
  })

  // 7c. Protected read-only feedback options & feedback results
  app.get('/api/v1/feedback-options', requireStore, async (req, res, next) => {
    try {
      if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
      if (!feedback) throw fault('SERVICE_UNAVAILABLE')
      res.status(200).json(await feedback.options(res.locals.principal))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/v1/articles/:id/feedback', requireStore, async (req, res, next) => {
    try {
      if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
      if (!feedback) throw fault('SERVICE_UNAVAILABLE')
      res.status(200).json(await feedback.read(res.locals.principal, req.params.id))
    } catch (error) {
      next(error)
    }
  })

  // 7d. Protected store feedback submission
  app.post(
    '/api/v1/articles/:id/feedback',
    requireStore,
    (req, _res, next) => {
      try {
        if (Object.keys(req.query).length !== 0) throw fault('INVALID_REQUEST')
        validateArticleId(req.params.id)
        if (!req.is('application/json')) throw fault('INVALID_REQUEST')
        next()
      } catch (error) {
        next(error)
      }
    },
    parseJson,
    async (req, res, next) => {
      try {
        validateFeedbackBodyShape(req.body)
        if (!feedback || typeof feedback.submit !== 'function') {
          throw fault('SERVICE_UNAVAILABLE')
        }

        const accountRate = await limiter.consume({
          bucket: 'submit-account',
          key: res.locals.principal.id,
          limit: config.limits.submitAccount.limit,
          windowSeconds: config.limits.submitAccount.windowSeconds,
        })
        if (!accountRate.allowed) {
          res.set('Retry-After', String(accountRate.retryAfter))
          throw fault('RATE_LIMITED')
        }

        const groupRate = await limiter.consume({
          bucket: 'submit-group',
          key: req.params.id,
          limit: config.limits.submitGroup.limit,
          windowSeconds: config.limits.submitGroup.windowSeconds,
        })
        if (!groupRate.allowed) {
          res.set('Retry-After', String(groupRate.retryAfter))
          throw fault('RATE_LIMITED')
        }

        res.status(200).json(
          await feedback.submit(res.locals.principal, req.params.id, req.body),
        )
      } catch (error) {
        next(error)
      }
    },
  )

  // 7e. Protected offline feedback export/import routes
  app.use(
    IMPORT_BASE,
    feedbackImport || progressiveFeedbackImport
      ? createFeedbackImportRouter({ config, auth, limiter, feedbackImport, progressiveFeedbackImport })
      // Absent dependency keeps old callers working while routes answer 503.
      : (_req, _res, next) => next(fault('SERVICE_UNAVAILABLE')),
  )

  // 7f. Cross-store monitoring is read-only and role-gated after authentication.
  function monitoringHandler(kind) {
    return async (req, res, next) => {
      try {
        const roleId = res.locals.principal.roleId
        if (roleId !== '1' && roleId !== '2') throw fault('ACCESS_DENIED')
        if (!monitoring) throw fault('SERVICE_UNAVAILABLE')
        const query = parseMonitoringQuery(kind, req.query)
        const payload = kind === 'detail'
          ? await monitoring.detail({ ...query, id: req.params.id })
          : await monitoring[kind](query)
        res.status(200).json(payload)
      } catch (error) {
        next(error)
      }
    }
  }

  for (const path of ['/summary', '/articles', '/articles/:id']) {
    app.head('/api/v1/monitoring' + path, (_req, _res, next) => next(fault('NOT_FOUND')))
  }
  app.get('/api/v1/monitoring/summary', requireStore, monitoringHandler('summary'))
  app.get('/api/v1/monitoring/articles', requireStore, monitoringHandler('list'))
  app.get('/api/v1/monitoring/articles/:id', requireStore, monitoringHandler('detail'))

  // 7g. Source import upload is admin-only; guard + role gate run before any parser.
  app.use(
    SOURCE_IMPORT_BASE,
    sourceImport
      ? createSourceImportRouter({ config, auth, limiter, sourceImport })
      : (_req, _res, next) => next(fault('SERVICE_UNAVAILABLE')),
  )

  // 8. Unknown route 404 + centralized error middleware
  app.use((_req, _res, next) => {
    next(fault('NOT_FOUND'))
  })

  app.use((error, _req, res, _next) => {
    res.set('Cache-Control', 'no-store')
    const publicError = mapPublicError(error)
    res.status(publicError.status).json({
      error: {
        code: publicError.code,
        message: publicError.message,
      },
    })
  })

  return app
}
