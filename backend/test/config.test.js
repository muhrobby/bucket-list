import test from 'node:test'
import assert from 'node:assert/strict'
import { readConfig } from '../src/config.js'
import { makeEnv } from './helpers.js'

test('config valid dan field kanonik', () => {
  const c = readConfig(makeEnv())
  assert.equal(c.port, 3304)
  assert.equal(c.trustProxy, false)
  assert.equal(c.sessionTtlSeconds, 28800)
  assert.deepEqual(c.allowedRoleIds, ['r-store'])
  assert.equal(c.masterHeaders.userPassword, 'Secret')
  assert.deepEqual(c.sheetNames, { user: 'user', role: 'role', store: 'store' })
  assert.deepEqual(c.limits, {
    loginIp: { limit: 100, windowSeconds: 900 },
    loginIdentityIp: { limit: 10, windowSeconds: 900 },
    readAccount: { limit: 120, windowSeconds: 60 },
    apiIp: { limit: 300, windowSeconds: 60 },
  })
})

test('kontrak master disahkan memakai kolom site untuk ID dan kode toko', () => {
  const c = readConfig({
    ...makeEnv(),
    GOOGLE_USER_PASSWORD_HEADER: 'password',
    GOOGLE_ROLE_ID_HEADER: 'id',
    GOOGLE_STORE_ID_HEADER: 'site',
    GOOGLE_STORE_CODE_HEADER: 'site',
    GOOGLE_STORE_NAME_HEADER: 'site_name',
    GOOGLE_STORE_REFERENCE_KIND: 'id',
  })
  assert.deepEqual(c.masterHeaders, {
    userPassword: 'password',
    roleId: 'id',
    storeId: 'site',
    storeCode: 'site',
    storeName: 'site_name',
  })
  assert.equal(c.storeReferenceKind, 'id')
})

test('config mempertahankan nilai credential tanpa trim', () => {
  const env = { ...makeEnv(), GOOGLE_PRIVATE_KEY: '  key-with-spaces  ' }
  assert.equal(readConfig(env).googlePrivateKey, '  key-with-spaces  ')
})

for (const patch of [
  { STORE_ROLE_IDS: '' },
  { STORE_ROLE_IDS: 'r-store, r-store' },
  { SESSION_TTL_SECONDS: '0' },
  { PORT: '3304oops' },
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
  { GOOGLE_USER_PASSWORD_HEADER: '' },
  { GOOGLE_SERVICE_ACCOUNT_EMAIL: '' },
  { GOOGLE_PRIVATE_KEY: '' },
  { GOOGLE_AUTH_SPREADSHEET_ID: '' },
  { GOOGLE_STORE_REFERENCE_KIND: 'name' },
  { GOOGLE_STORE_NAME_HEADER: 'StoreID' },
  { GOOGLE_STORE_NAME_HEADER: 'Code' },
  { JSON_BODY_LIMIT_BYTES: '-1' },
  { UPSTREAM_TIMEOUT_MS: '1.5' },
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

test('error tidak membocorkan secret', () => {
  assert.throws(
    () => readConfig({ ...makeEnv(), REDIS_URL: 'secret-marker' }),
    error => !error.message.includes('secret-marker'),
  )
})
