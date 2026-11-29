import { fault } from '../src/errors.js'

export function makeMaster() {
  return {
    accounts: [
      { id: 'u-a', nik: '00123', name: 'PIC A', password: ' pass ', roleId: 'r-store', storeId: 's-a' },
      { id: 'u-b', nik: '00123', name: 'PIC B', password: 'other', roleId: 'r-store', storeId: 's-b' },
      { id: 'u-admin', nik: '00999', name: 'Admin', password: 'admin-test', roleId: 'r-admin', storeId: 's-a' },
    ],
    roleIds: new Set(['r-store', 'r-admin']),
    stores: new Map([
      ['s-a', { code: 'A492', name: 'Toko A' }],
      ['s-b', { code: 'B001', name: 'Toko B' }],
    ]),
  }
}

export function makeSessions() {
  const rows = new Map()
  return {
    rows,
    async create(token, value) {
      if (rows.has(token)) throw fault('SERVICE_UNAVAILABLE')
      rows.set(token, structuredClone(value))
    },
    async get(token) {
      return structuredClone(rows.get(token) ?? null)
    },
    async delete(token) {
      rows.delete(token)
    },
  }
}

export function makeEnv() {
  return {
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3304',
    CORS_ORIGINS: 'http://localhost:5173',
    TRUST_PROXY: 'false',
    REDIS_URL: 'redis://127.0.0.1:6379',
    REDIS_NAMESPACE: 'bucket-list:test',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'test@example.invalid',
    GOOGLE_PRIVATE_KEY: 'dummy-test-only',
    GOOGLE_AUTH_SPREADSHEET_ID: 'dummy-auth',
    GOOGLE_BUCKETLIST_SPREADSHEET_ID: 'dummy-bucket',
    GOOGLE_USER_SHEET_NAME: 'user',
    GOOGLE_ROLE_SHEET_NAME: 'role',
    GOOGLE_STORE_SHEET_NAME: 'store',
    GOOGLE_BUCKET_DATA_SHEET_NAME: 'Bucket List Data',
    GOOGLE_BUCKET_INPUT_SHEET_NAME: 'Bucket List Input',
    GOOGLE_BUCKET_TP_SHEET_NAME: 'Bucket List Hasil TP',
    GOOGLE_BUCKET_REASON_SHEET_NAME: 'Bucket List Reason Tidak di TP',
    GOOGLE_BUCKET_AUDIT_SHEET_NAME: 'Bucket List Mutation Audit',
    SESSION_TTL_SECONDS: '28800',
    BUSINESS_TIMEZONE: 'Asia/Jakarta',
    LOGIN_NIK_MAX_LENGTH: '100',
    LOGIN_PASSWORD_MAX_LENGTH: '1024',
    LOGIN_RATE_LIMIT_WINDOW_SECONDS: '900',
    LOGIN_RATE_LIMIT_IP_MAX: '100',
    LOGIN_RATE_LIMIT_IDENTITY_IP_MAX: '10',
    READ_RATE_LIMIT_WINDOW_SECONDS: '60',
    READ_RATE_LIMIT_ACCOUNT_MAX: '120',
    SUBMIT_RATE_LIMIT_WINDOW_SECONDS: '60',
    SUBMIT_RATE_LIMIT_ACCOUNT_MAX: '5',
    SUBMIT_RATE_LIMIT_GROUP_MAX: '2',
    API_RATE_LIMIT_WINDOW_SECONDS: '60',
    API_RATE_LIMIT_IP_MAX: '300',
    JSON_BODY_LIMIT_BYTES: '16384',
    UPSTREAM_TIMEOUT_MS: '10000',
  }
}
