import { fault } from './errors.js'

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/i

export function parseBearer(req) {
  if (req?.query && Object.hasOwn(req.query, 'token')) {
    throw fault('SESSION_INVALID')
  }

  let headerValue = null
  if (Array.isArray(req?.rawHeaders)) {
    let matches = 0
    for (let index = 0; index < req.rawHeaders.length; index += 2) {
      if (req.rawHeaders[index].toLowerCase() === 'authorization') {
        matches += 1
        headerValue = req.rawHeaders[index + 1]
      }
    }
    if (matches !== 1) throw fault('SESSION_INVALID')
  } else if (typeof req?.headers?.authorization === 'string') {
    headerValue = req.headers.authorization
  } else {
    throw fault('SESSION_INVALID')
  }

  const matched = BEARER_PATTERN.exec(headerValue)
  if (!matched) throw fault('SESSION_INVALID')
  return matched[1]
}

export function createRequireStore({ auth, limiter, config }) {
  return async function requireStore(req, res, next) {
    try {
      const token = parseBearer(req)
      const identity = await auth.authenticate(token)
      const rate = await limiter.consume({
        bucket: 'read-account',
        key: identity.user.id,
        limit: config.limits.readAccount.limit,
        windowSeconds: config.limits.readAccount.windowSeconds,
      })
      if (!rate.allowed) {
        res.set('Retry-After', String(rate.retryAfter))
        throw fault('RATE_LIMITED')
      }

      res.locals.principal = identity.user
      res.locals.session = identity
      next()
    } catch (error) {
      next(error)
    }
  }
}

export function assertStoreScope(principal, storeCode) {
  if (
    !principal
    || typeof principal.storeCode !== 'string'
    || principal.storeCode === ''
    || typeof storeCode !== 'string'
    || principal.storeCode !== storeCode
  ) {
    throw fault('NOT_FOUND')
  }
}
