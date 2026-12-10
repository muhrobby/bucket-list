import { parseBucketSource } from '../src/bucket-source.js'
import { DATA_HEADERS, INPUT_HEADERS, dataRow, inputRow } from './bucket-fixtures.js'

export const batch = 'Batch : 02-12-2026'
export const older = 'Batch : 30-11-2026'
export const missing = 'Batch : 01-12-2026'
export const fetchedAt = '2026-12-08T02:30:00.000Z'
export const sku = '0010452528'
export const doneId = 'A492:0010452528:02-12-2026'

export function monitoringFixture() {
  function row(id, store, code, label, options = {}) {
    return dataRow({
      ID: id, 'Key D': 'event-' + id,
      'Store Code': store, 'Store Name': store === 'B001' ? '' : 'Toko ' + store,
      SKU: code, Batch: label, 'Key Unique': store + ':' + code + ':' + label.slice(8),
      ...options,
    })
  }
  return {
    ...parseBucketSource({
      dataRows: [
        DATA_HEADERS,
        row('d1', 'A492', sku, batch, { Status: 'Done', 'Status Download': 'NO' }),
        row('d2', 'A492', sku, batch, { Status: 'Done', 'Status Download': 'NO', 'Invoice No': '00002' }),
        row('d3', 'A492', '2', batch),
        row('d4', 'A492', '3', batch, { Status: 'Done' }),
        row('d5', 'B001', sku, batch),
        row('d6', 'C003', sku, older),
        row('d7', 'A492', sku, older),
      ],
      inputRows: [
        INPUT_HEADERS,
        inputRow({ id: doneId, Batch: batch, 'Detail Reason': 'Hasil fixture' }),
        inputRow({ id: 'A492:9:02-12-2026', SKU: '9', Batch: batch }),
      ],
    }),
    fetchedAt,
    businessTimezone: 'Asia/Jakarta',
  }
}
