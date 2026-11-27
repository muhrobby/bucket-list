import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { fault } from './errors.js'

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest()
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return timingSafeEqual(digest(left), digest(right))
}

function invalidCredentials() {
  return fault('INVALID_CREDENTIALS')
}

function serviceUnavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function isCredential(value, maxLength) {
  return typeof value === 'string' && value !== '' && value.trim() !== '' && value.length <= maxLength
}

function isSession(value) {
  return value !== null && typeof value === 'object'
    && typeof value.accountId === 'string' && value.accountId !== ''
    && typeof value.roleId === 'string' && value.roleId !== ''
    && typeof value.storeCode === 'string' && value.storeCode !== ''
    && Number.isFinite(value.issuedAt) && Number.isFinite(value.expiresAt)
    && value.expiresAt > value.issuedAt
}

function isMaster(value) {
  return value !== null && typeof value === 'object'
    && Array.isArray(value.accounts)
    && value.roleIds instanceof Set
    && value.stores instanceof Map
}

function principalFor(account, store) {
  return {
    id: account.id,
    nik: account.nik,
    name: account.name,
    roleId: account.roleId,
    storeCode: store.code,
    storeName: store.name,
  }
}

export function createAuth({
  loadMaster,
  sessions,
  ttlSeconds,
  now = Date.now,
  randomToken = () => randomBytes(32).toString('base64url'),
  nikMaxLength,
  passwordMaxLength,
}) {
  async function readMaster() {
    let master
    try {
      master = await loadMaster()
    } catch {
      throw serviceUnavailable()
    }
    if (!isMaster(master)) throw serviceUnavailable()
    return master
  }

  async function createSession(token, session) {
    try {
      await sessions.create(token, session)
    } catch {
      throw serviceUnavailable()
    }
  }

  async function readSession(token) {
    let session
    try {
      session = await sessions.get(token)
    } catch {
      throw serviceUnavailable()
    }
    return session ?? null
  }

  async function deleteSession(token) {
    try {
      await sessions.delete(token)
    } catch {
      throw serviceUnavailable()
    }
  }

  function resolveAccount(master, nik, password) {
    let matched = null
    let matches = 0

    for (const account of master.accounts) {
      const nikMatches = safeEqual(nik, account.nik)
      const passwordMatches = safeEqual(password, account.password)
      if (nikMatches && passwordMatches) {
        matches += 1
        matched = account
      }
    }

    return matches === 1 ? matched : null
  }

  async function login(nik, password) {
    if (!isCredential(nik, nikMaxLength) || !isCredential(password, passwordMaxLength)) {
      throw invalidCredentials()
    }

    const master = await readMaster()
    const account = resolveAccount(master, nik, password)
    if (!account) throw invalidCredentials()

    const store = master.stores.get(account.storeId)
    if (!store || !master.roleIds.has(account.roleId)) throw invalidCredentials()

    const token = randomToken()
    if (typeof token !== 'string' || token === '') throw serviceUnavailable()

    const issuedAt = now()
    const expiresAt = issuedAt + ttlSeconds * 1000
    await createSession(token, {
      accountId: account.id,
      roleId: account.roleId,
      storeCode: store.code,
      issuedAt,
      expiresAt,
    })

    return { token, user: principalFor(account, store), expiresAt }
  }

  async function authenticate(token) {
    if (typeof token !== 'string' || token === '') throw fault('SESSION_INVALID')

    const session = await readSession(token)
    if (session === null) throw fault('SESSION_INVALID')
    if (!isSession(session)) throw serviceUnavailable()

    if (now() >= session.expiresAt) {
      await deleteSession(token)
      throw fault('SESSION_INVALID')
    }

    const master = await readMaster()
    const accounts = master.accounts.filter(account => account.id === session.accountId)
    if (accounts.length !== 1) {
      await deleteSession(token)
      throw fault('SESSION_INVALID')
    }

    const account = accounts[0]
    const store = master.stores.get(account.storeId)
    const roleStillValid = master.roleIds.has(session.roleId)
    if (!roleStillValid || account.roleId !== session.roleId || !store || store.code !== session.storeCode) {
      await deleteSession(token)
      throw fault('ACCESS_DENIED')
    }

    return { user: principalFor(account, store), expiresAt: session.expiresAt }
  }

  async function logout(token) {
    if (typeof token !== 'string' || token === '') throw fault('SESSION_INVALID')
    await deleteSession(token)
  }

  return { login, authenticate, logout }
}
