import test from 'node:test'
import assert from 'node:assert/strict'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'

test('config valid dan field kanonik', () => {
  const c = readConfig(makeEnv())
  assert.equal(c.port, 3305)
  assert.equal(c.trustProxy, false)
  assert.equal(c.sessionTtlSeconds, 28800)
  assert.deepEqual(c.sheetNames, { user: 'user', role: 'role', store: 'store' })
  assert.deepEqual(c.limits, {
    loginIp: { limit: 100, windowSeconds: 900 },
    loginIdentityIp: { limit: 10, windowSeconds: 900 },
    readAccount: { limit: 120, windowSeconds: 60 },
    submitAccount: { limit: 5, windowSeconds: 60 },
    submitGroup: { limit: 2, windowSeconds: 60 },
    apiIp: { limit: 300, windowSeconds: 60 },
  })
})

test('config mempertahankan nilai credential tanpa trim', () => {
  const env = { ...makeEnv(), GOOGLE_PRIVATE_KEY: '  key-with-spaces  ' }
  assert.equal(readConfig(env).googlePrivateKey, '  key-with-spaces  ')
})

for (const patch of [
  { SESSION_TTL_SECONDS: '0' },
  { PORT: '3305oops' },
  { PORT: '65536' },
  { REDIS_NAMESPACE: 'portal:v1' },
  { CORS_ORIGINS: '*' },
  { CORS_ORIGINS: 'null' },
  { CORS_ORIGINS: 'http://localhost:5173/' },
  { CORS_ORIGINS: 'http://localhost:5173/app' },
  { CORS_ORIGINS: 'http://user:pass@localhost:5173' },
  { TRUST_PROXY: 'true' },
  { TRUST_PROXY: '1' },
  { TRUST_PROXY: 'not-an-address' },
  { GOOGLE_SERVICE_ACCOUNT_EMAIL: '' },
  { GOOGLE_PRIVATE_KEY: '' },
  { GOOGLE_AUTH_SPREADSHEET_ID: '' },
  { JSON_BODY_LIMIT_BYTES: '-1' },
  { UPSTREAM_TIMEOUT_MS: '1.5' },
  { SUBMIT_RATE_LIMIT_WINDOW_SECONDS: '0' },
  { SUBMIT_RATE_LIMIT_ACCOUNT_MAX: '' },
  { SUBMIT_RATE_LIMIT_GROUP_MAX: '-2' },
  { NODE_ENV: 'staging' },
  { NODE_ENV: 'production', REDIS_URL: 'redis://127.0.0.1:6379' },
  { NODE_ENV: 'production', CORS_ORIGINS: 'http://localhost:5173', REDIS_URL: 'rediss://redis.example.invalid:6380' },
]) {
  test(`config menolak ${Object.entries(patch).map(([key]) => key).join(',')}`, () => {
    assert.throws(() => readConfig({ ...makeEnv(), ...patch }))
  })
}

test('config menerima production HTTPS dan Redis TLS', () => {
  const c = readConfig({
    ...makeEnv(),
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://bucket-list.example.invalid',
    REDIS_URL: 'rediss://redis.example.invalid:6380',
  })
  assert.deepEqual(c.corsOrigins, ['https://bucket-list.example.invalid'])
  assert.equal(c.redisUrl, 'rediss://redis.example.invalid:6380')
})

test('TRUST_PROXY menerima daftar proxy address/subnet', () => {
  const c = readConfig({ ...makeEnv(), TRUST_PROXY: '127.0.0.1, 10.0.0.0/8' })
  assert.deepEqual(c.trustProxy, ['127.0.0.1', '10.0.0.0/8'])
})

test('production Redis plaintext memerlukan opt-in internal eksplisit', () => {
  const env = {
    ...makeEnv(),
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://bucket-list.example.invalid',
    REDIS_URL: 'redis://internal-redis:6379',
  }
  for (const flag of [undefined, 'false']) {
    assert.throws(() => readConfig({ ...env, REDIS_ALLOW_INSECURE_INTERNAL: flag }), /REDIS_URL/)
  }
  assert.equal(readConfig({ ...env, REDIS_ALLOW_INSECURE_INTERNAL: 'true' }).redisUrl, env.REDIS_URL)
  for (const flag of ['', 'TRUE', '1', 'yes']) {
    assert.throws(() => readConfig({ ...env, REDIS_ALLOW_INSECURE_INTERNAL: flag }), /REDIS_ALLOW_INSECURE_INTERNAL/)
  }
  for (const url of ['https://internal-redis', 'invalid-url', 'redis://']) {
    assert.throws(() => readConfig({ ...env, REDIS_URL: url, REDIS_ALLOW_INSECURE_INTERNAL: 'true' }), /REDIS_URL/)
  }
})

test('error tidak membocorkan secret', () => {
  assert.throws(
    () => readConfig({ ...makeEnv(), REDIS_URL: 'secret-marker' }),
    error => !error.message.includes('secret-marker'),
  )
})

test('konfigurasi bucket eksplisit tanpa fallback auth', () => {
  const config = readConfig(makeEnv())
  assert.equal(config.bucketSpreadsheetId, 'dummy-bucket')
  assert.deepEqual(config.bucketSheetNames, {
    data: 'Bucket List Data',
    input: 'Bucket List Input',
    tp: 'Bucket List Hasil TP',
    reason: 'Bucket List Reason Tidak di TP',
    audit: 'Bucket List Mutation Audit',
  })
  assert.equal(config.businessTimezone, 'Asia/Jakarta')
  for (const field of [
    'GOOGLE_BUCKETLIST_SPREADSHEET_ID',
    'GOOGLE_BUCKET_DATA_SHEET_NAME',
    'GOOGLE_BUCKET_INPUT_SHEET_NAME',
    'GOOGLE_BUCKET_TP_SHEET_NAME',
    'GOOGLE_BUCKET_REASON_SHEET_NAME',
    'GOOGLE_BUCKET_AUDIT_SHEET_NAME',
    'BUSINESS_TIMEZONE',
  ]) {
    assert.throws(() => readConfig({ ...makeEnv(), [field]: '' }))
  }
  assert.throws(() => readConfig({ ...makeEnv(), BUSINESS_TIMEZONE: 'invalid/zone' }))
  assert.throws(() => readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_INPUT_SHEET_NAME: 'Bucket List Data',
  }))
  assert.throws(() => readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_TP_SHEET_NAME: 'Bucket List Input',
  }))
  assert.throws(() => readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_REASON_SHEET_NAME: 'Bucket List Hasil TP',
  }))
  assert.throws(() => readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_AUDIT_SHEET_NAME: 'Bucket List Data',
  }))
  assert.throws(() => readConfig({
    ...makeEnv(),
    GOOGLE_BUCKET_AUDIT_SHEET_NAME: 'Bucket List Reason Tidak di TP',
  }))
})
