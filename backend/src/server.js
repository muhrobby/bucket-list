import { once } from 'node:events'
import { google } from 'googleapis'
import { createApp } from './app.js'
import { createArticleService } from './articles.js'
import { createAuth } from './auth.js'
import { createBucketLoader } from './bucket-source.js'
import { createCachedLoader } from './cache.js'
import { readConfig } from './config.js'
import { createFeedbackImportService } from './feedback-import.js'
import { createProgressiveFeedbackImportService } from './feedback-import-progressive.js'
import { createFeedbackImportStore } from './feedback-import-store.js'
import { createFeedbackOptionsLoader } from './feedback-options.js'
import { createFeedbackWriter } from './feedback-writer.js'
import { createFeedbackService } from './feedback.js'
import { createMasterLoader } from './master.js'
import { createMonitoringService } from './monitoring.js'
import { createRedisClient, createRedisServices } from './redis.js'
import { createSourceImportService, createSourceSheetPort } from './source-import-service.js'
import { createSourceImportStore } from './source-import-store.js'

const SHUTDOWN_TIMEOUT_MS = 10_000
const MASTER_CACHE_TTL_SECONDS = 60
const BUCKET_CACHE_TTL_SECONDS = 30
const FEEDBACK_OPTIONS_CACHE_TTL_SECONDS = 300
const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly'
const SHEETS_WRITE_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'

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

  const privateKey = config.googlePrivateKey.replace(/\\n/g, '\n')
  const authGoogleAuth = new google.auth.JWT({
    email: config.googleEmail,
    key: privateKey,
    scopes: [SHEETS_READONLY_SCOPE],
  })
  const authSheets = google.sheets({ version: 'v4', auth: authGoogleAuth })

  const bucketGoogleAuth = new google.auth.JWT({
    email: config.googleEmail,
    key: privateKey,
    scopes: [SHEETS_WRITE_SCOPE],
  })
  const bucketSheets = google.sheets({ version: 'v4', auth: bucketGoogleAuth })

  const { sessions, limiter, writers, cache } = createRedisServices({
    client: redisClient,
    namespace: config.namespace,
  })
  const loadFreshMaster = createMasterLoader({ sheets: authSheets, config })
  const loadMaster = createCachedLoader({
    cache,
    key: 'master',
    ttlSeconds: MASTER_CACHE_TTL_SECONDS,
    load: loadFreshMaster,
    serialize: master => ({
      accounts: master.accounts,
      roleIds: [...master.roleIds],
      stores: [...master.stores.entries()],
    }),
    deserialize: raw => ({
      accounts: raw.accounts,
      roleIds: new Set(raw.roleIds),
      stores: new Map(raw.stores),
    }),
  })
  const loadFreshBucketSource = createBucketLoader({ sheets: bucketSheets, config })
  const loadBucketSource = createCachedLoader({
    cache,
    key: 'bucket-source',
    ttlSeconds: BUCKET_CACHE_TTL_SECONDS,
    load: loadFreshBucketSource,
  })
  const loadFreshFeedbackOptions = createFeedbackOptionsLoader({ sheets: bucketSheets, config })
  const loadFeedbackOptions = createCachedLoader({
    cache,
    key: 'feedback-options',
    ttlSeconds: FEEDBACK_OPTIONS_CACHE_TTL_SECONDS,
    load: loadFreshFeedbackOptions,
  })
  const articles = createArticleService({ loadBucketSource })
  const monitoring = createMonitoringService({ loadBucketSource })
  const feedbackWriter = createFeedbackWriter({
    sheets: bucketSheets,
    writers,
    config,
  })
  const feedback = createFeedbackService({
    loadBucketSource,
    loadFreshBucketSource,
    loadFeedbackOptions,
    loadFreshFeedbackOptions,
    invalidateBucketCache: () => cache.delete('bucket-source'),
    writer: feedbackWriter,
  })
  const importStore = createFeedbackImportStore({ client: redisClient, namespace: config.namespace })
  const feedbackImport = createFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store: importStore,
    writer: feedbackWriter,
    invalidateBucketCache: () => cache.delete('bucket-source'),
  })
  const progressiveFeedbackImport = createProgressiveFeedbackImportService({
    loadFreshBucketSource,
    loadFreshFeedbackOptions,
    store: importStore,
    writer: feedbackWriter,
    invalidateBucketCache: () => cache.delete('bucket-source'),
  })
  const auth = createAuth({
    loadMaster,
    sessions,
    ttlSeconds: config.sessionTtlSeconds,
    nikMaxLength: config.nikMaxLength,
    passwordMaxLength: config.passwordMaxLength,
  })
  const sourceSheetPort = createSourceSheetPort({
    sheets: bucketSheets,
    spreadsheetId: config.bucketSpreadsheetId,
    sheetName: config.bucketSheetNames.data,
    timeoutMs: config.upstreamTimeoutMs,
  })
  const sourceImport = createSourceImportService({
    readRows: sourceSheetPort.readRows,
    appendRows: sourceSheetPort.appendRows,
    store: createSourceImportStore({ client: redisClient, namespace: config.namespace }),
    writers,
    invalidateBucketCache: () => cache.delete('bucket-source'),
    timezone: config.businessTimezone,
  })
  const app = createApp({
    config,
    auth,
    limiter,
    articles,
    feedback,
    feedbackImport,
    progressiveFeedbackImport,
    monitoring,
    sourceImport,
  })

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
