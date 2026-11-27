import { fault } from './errors.js'

const MASTER_HEADERS = {
  user: ['id', 'user', 'Nama', 'password', 'role_id', 'store'],
  role: ['id', 'roles'],
  store: ['site', 'site_name'],
}

function unavailable(reason) {
  if (reason && process.env.NODE_ENV !== 'test') {
    console.error(`[master] ${reason}`)
  }
  return fault('SERVICE_UNAVAILABLE')
}

function indexHeaders(rows, required, sheetLabel) {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
    throw unavailable(`missing header row on ${sheetLabel}`)
  }

  const indexes = new Map()
  for (let index = 0; index < rows[0].length; index += 1) {
    const name = rows[0][index]
    if (typeof name !== 'string' || !required.includes(name)) continue
    if (indexes.has(name)) throw unavailable(`duplicate header "${name}" on ${sheetLabel}`)
    indexes.set(name, index)
  }
  if (indexes.size !== required.length) {
    const missing = required.filter(name => !indexes.has(name))
    throw unavailable(`missing required header(s) [${missing.join(', ')}] on ${sheetLabel}`)
  }
  return indexes
}

function dataRows(rows, sheetLabel) {
  if (!Array.isArray(rows)) throw unavailable(`invalid rows on ${sheetLabel}`)
  const result = []
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i]
    if (!Array.isArray(row)) throw unavailable(`invalid row structure on ${sheetLabel} row ${i + 1}`)
    if (row.every(cell => cell === undefined || cell === null || cell === '')) continue
    result.push({ row, rowNumber: i + 1 })
  }
  return result
}

function cellAt(row, index) {
  const value = row[index]
  return value === undefined || value === null ? '' : value
}

function requiredText(row, index, sheetLabel, field, rowNumber) {
  const value = cellAt(row, index)
  if (typeof value !== 'string' || value.trim() === '') {
    throw unavailable(`invalid/empty field "${field}" on ${sheetLabel} row ${rowNumber}`)
  }
  return value
}

function optionalText(row, index, sheetLabel, field, rowNumber) {
  const value = cellAt(row, index)
  if (typeof value !== 'string') {
    throw unavailable(`non-string field "${field}" on ${sheetLabel} row ${rowNumber}`)
  }
  return value
}

export function parseMaster(raw, _config) {
  if (raw === null || typeof raw !== 'object') throw unavailable('invalid raw master payload')

  const userRows = raw.userRows
  const roleRows = raw.roleRows
  const storeRows = raw.storeRows

  const userHeaders = indexHeaders(userRows, MASTER_HEADERS.user, 'user')
  const roleHeaders = indexHeaders(roleRows, MASTER_HEADERS.role, 'role')
  const storeHeaders = indexHeaders(storeRows, MASTER_HEADERS.store, 'store')

  const stores = new Map()
  for (const { row, rowNumber } of dataRows(storeRows, 'store')) {
    const site = requiredText(row, storeHeaders.get('site'), 'store', 'site', rowNumber)
    const name = requiredText(row, storeHeaders.get('site_name'), 'store', 'site_name', rowNumber)
    if (stores.has(site)) throw unavailable(`duplicate store site at row ${rowNumber}`)
    stores.set(site, { code: site, name })
  }

  const roleIds = new Set()
  for (const { row, rowNumber } of dataRows(roleRows, 'role')) {
    const id = requiredText(row, roleHeaders.get('id'), 'role', 'id', rowNumber)
    requiredText(row, roleHeaders.get('roles'), 'role', 'roles', rowNumber)
    if (roleIds.has(id)) throw unavailable(`duplicate role id at row ${rowNumber}`)
    roleIds.add(id)
  }

  const accounts = []
  const accountIds = new Set()
  for (const { row, rowNumber } of dataRows(userRows, 'user')) {
    const account = {
      id: requiredText(row, userHeaders.get('id'), 'user', 'id', rowNumber),
      nik: requiredText(row, userHeaders.get('user'), 'user', 'user', rowNumber),
      name: requiredText(row, userHeaders.get('Nama'), 'user', 'Nama', rowNumber),
      password: requiredText(row, userHeaders.get('password'), 'user', 'password', rowNumber),
      roleId: requiredText(row, userHeaders.get('role_id'), 'user', 'role_id', rowNumber),
      storeId: optionalText(row, userHeaders.get('store'), 'user', 'store', rowNumber),
    }
    if (accountIds.has(account.id)) throw unavailable(`duplicate user id at row ${rowNumber}`)
    accountIds.add(account.id)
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
    } catch (error) {
      const status = error?.status ?? error?.response?.status ?? error?.code ?? 'UNKNOWN'
      throw unavailable(`sheets batchGet failed (status=${status})`)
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
