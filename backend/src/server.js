import { once } from 'node:events'
import { google } from 'googleapis'
import { createApp } from './app.js'
import { createArticleService } from './articles.js'
import { createAuth } from './auth.js'
import { createBucketLoader } from './bucket-source.js'
import { readConfig } from './config.js'
import { createMasterLoader } from './master.js'
import { createRedisClient, createRedisServices } from './redis.js'

const SHUTDOWN_TIMEOUT_MS = 10_000
const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly'

async function start() {
  const config = readConfig(process.env)
  const redisClient = createRedisClient({
    url: config.redisUrl,
    timeoutMs: config.upstreamTimeoutMs,
  })

  redisClient.on('error', error => {
    const code = typeof error?.code === 'string'
      ? error.code
      : (typeof error?.name === 'string' ? error.name : 'REDIS_ERROR')
    console.error(`[redis] connection error: ${code}`)
  })

  try {
    await redisClient.connect()
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'REDIS_CONNECT_FAILED'
    console.error(`[startup] gagal menghubungkan Redis: ${code}`)
    if (redisClient.isOpen) {
      await redisClient.close().catch(() => {})
    }
    process.exit(1)
  }

  const googleAuth = new google.auth.JWT({
    email: config.googleEmail,
    key: config.googlePrivateKey.replace(/\\n/g, '\n'),
    scopes: [SHEETS_READONLY_SCOPE],
  })
  const sheets = google.sheets({ version: 'v4', auth: googleAuth })
  const loadMaster = createMasterLoader({ sheets, config })
  const loadBucketSource = createBucketLoader({ sheets, config })
  const articles = createArticleService({ loadBucketSource })
  const { sessions, limiter } = createRedisServices({
    client: redisClient,
    namespace: config.namespace,
  })
  const auth = createAuth({
    loadMaster,
    sessions,
    ttlSeconds: config.sessionTtlSeconds,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  const app = createApp({ config, auth, limiter, articles })

  const server = app.listen(config.port, config.host)
  try {
    await once(server, 'listening')
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'LISTEN_FAILED'
    console.error(`[startup] gagal membuka HTTP listener: ${code}`)
    if (redisClient.isOpen) {
      await redisClient.close().catch(() => {})
    }
    process.exit(1)
  }

  console.info(`[startup] backend listening on ${config.host}:${config.port}`)

  let shuttingDown = false
  async function shutdown(signal) {
    if (shuttingDown) return
    shuttingDown = true
    console.info(`[shutdown] received ${signal}, closing server`)

    const forceTimer = setTimeout(() => {
      console.error('[shutdown] timeout exceeded, forcing exit')
      process.exit(1)
    }, SHUTDOWN_TIMEOUT_MS)
    forceTimer.unref()

    try {
      await new Promise((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()))
      })
      if (redisClient.isOpen) {
        await redisClient.close()
      }
      clearTimeout(forceTimer)
      process.exit(0)
    } catch {
      clearTimeout(forceTimer)
      process.exit(1)
    }
  }

  process.on('SIGINT', () => { void shutdown('SIGINT') })
  process.on('SIGTERM', () => { void shutdown('SIGTERM') })
}

start().catch(error => {
  const message = error instanceof Error && error.message.startsWith('Konfigurasi ')
    ? error.message
    : 'Startup gagal.'
  console.error(`[startup] ${message}`)
  process.exit(1)
})
