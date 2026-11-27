import { fault } from './errors.js'

const MASTER_HEADERS = {
  user: ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
  role: ['id', 'roles'],
  store: ['site', 'site_name'],
}

function unavailable() {
  return fault('SERVICE_UNAVAILABLE')
}

function indexHeaders(rows, required) {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
    throw unavailable()
  }

  const indexes = new Map()
  for (let index = 0; index < rows[0].length; index += 1) {
    const name = rows[0][index]
    if (typeof name !== 'string' || !required.includes(name)) continue
    if (indexes.has(name)) throw unavailable()
    indexes.set(name, index)
  }
  if (indexes.size !== required.length) throw unavailable()
  return indexes
}

function dataRows(rows) {
  if (!Array.isArray(rows)) throw unavailable()
  return rows.slice(1).filter(row => {
    if (!Array.isArray(row)) throw unavailable()
    return !row.every(cell => cell === undefined || cell === null || cell === '')
  })
}

function cellAt(row, index) {
  const value = row[index]
  return value === undefined || value === null ? '' : value
}

function requiredText(row, index) {
  const value = cellAt(row, index)
  if (typeof value !== 'string' || value.trim() === '') throw unavailable()
  return value
}

export function parseMaster(raw, _config) {
  if (raw === null || typeof raw !== 'object') throw unavailable()

  const userRows = raw.userRows
  const roleRows = raw.roleRows
  const storeRows = raw.storeRows

  const userHeaders = indexHeaders(userRows, MASTER_HEADERS.user)
  const roleHeaders = indexHeaders(roleRows, MASTER_HEADERS.role)
  const storeHeaders = indexHeaders(storeRows, MASTER_HEADERS.store)

  const stores = new Map()
  for (const row of dataRows(storeRows)) {
    const site = requiredText(row, storeHeaders.get('site'))
    const name = requiredText(row, storeHeaders.get('site_name'))
    if (stores.has(site)) throw unavailable()
    stores.set(site, { code: site, name })
  }

  const roleIds = new Set()
  for (const row of dataRows(roleRows)) {
    const id = requiredText(row, roleHeaders.get('id'))
    requiredText(row, roleHeaders.get('roles'))
    if (roleIds.has(id)) throw unavailable()
    roleIds.add(id)
  }

  const accounts = []
  const accountIds = new Set()
  for (const row of dataRows(userRows)) {
    const account = {
      id: requiredText(row, userHeaders.get('id')),
      nik: requiredText(row, userHeaders.get('user')),
      name: requiredText(row, userHeaders.get('Nama')),
      password: requiredText(row, userHeaders.get('password')),
      roleId: requiredText(row, userHeaders.get('role_id')),
      storeId: requiredText(row, userHeaders.get('store')),
    }
    if (accountIds.has(account.id)) throw unavailable()
    accountIds.add(account.id)
    if (!roleIds.has(account.roleId)) throw unavailable()
    if (!stores.has(account.storeId)) throw unavailable()
    accounts.push(account)
  }

  return { accounts, roleIds, stores }
}

function rangeFor(sheetName) {
  return `'${sheetName.replaceAll("'", "''")}'!A:ZZ`
}

function valueRows(valueRange) {
  if (!valueRange || !Array.isArray(valueRange.values) || valueRange.values.length === 0) {
    throw unavailable()
  }
  return valueRange.values
}

export function createMasterLoader({ sheets, config }) {
  const values = sheets?.spreadsheets?.values
  const batchGet = values?.batchGet
  if (typeof batchGet !== 'function') throw unavailable()

  const ranges = [
    rangeFor(config.sheetNames.user),
    rangeFor(config.sheetNames.role),
    rangeFor(config.sheetNames.store),
  ]

  return async function loadMaster() {
    let response
    try {
      response = await batchGet.call(values, {
        spreadsheetId: config.authSpreadsheetId,
        ranges,
        valueRenderOption: 'FORMATTED_VALUE',
      }, { timeout: config.upstreamTimeoutMs })
    } catch {
      throw unavailable()
    }

    const valueRanges = response?.data?.valueRanges
    if (!Array.isArray(valueRanges) || valueRanges.length !== 3) throw unavailable()

    return parseMaster({
      userRows: valueRows(valueRanges[0]),
      roleRows: valueRows(valueRanges[1]),
      storeRows: valueRows(valueRanges[2]),
    }, config)
  }
}
