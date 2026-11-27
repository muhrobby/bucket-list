export const DATA_HEADERS = [
  'ID', 'Incomplete Date', 'Invoice Date', 'BU', 'Channel', 'Store Code',
  'Store Name', 'Invoice No', 'SKU', 'SKU Name', 'Reason',
  'Total Unrealized Sales', 'QTY Incomplete', 'Status', 'Created at',
  'Upload By', 'Key Unique', 'Batch', 'Key D', 'Status Download',
]

export const INPUT_HEADERS = [
  'id', 'Key', 'Batch', 'Status Pengerjaan', 'Store', 'Invoice', 'SKU',
  'SKU Name', 'Qty Incomplete', 'Reason', 'TP Sloc', 'Qty TP',
  'No. Article Document', 'Reason Tidak di TP',
  'Input nomor receipt dari barang/invoice yang tidak di TP karena sudah terjual',
  'Sudah di TP Sebelumnya kemana?', 'Silahkan input nomor Article Dokumen TP',
  'Detail Reason', 'Pic', 'Created at',
]

export function dataRow(overrides = {}) {
  const fields = {
    ID: 'd1',
    'Incomplete Date': '6/20/2024 11:24:00',
    'Invoice Date': '6/19/2024 10:00:00',
    BU: '',
    Channel: 'RR MApps',
    'Store Code': 'A492',
    'Store Name': 'Toko A',
    'Invoice No': '00001',
    SKU: '0010452528',
    'SKU Name': 'Artikel A',
    Reason: 'Stok tidak tersedia',
    'Total Unrealized Sales': '1000.25',
    'QTY Incomplete': '1.25',
    Status: 'Not Done',
    'Created at': '11/23/2026 8:00:00',
    'Upload By': 'Admin fixture',
    'Key Unique': 'A492:0010452528:23-11-2026',
    Batch: 'Batch : 23-11-2026',
    'Key D': 'event-1',
    'Status Download': '',
    ...overrides,
  }
  return DATA_HEADERS.map(header => fields[header])
}

export function inputRow(overrides = {}) {
  const fields = {
    id: 'A492:0010452528:23-11-2026',
    Store: 'A492',
    SKU: '0010452528',
    Batch: 'Batch : 23-11-2026',
    'Status Pengerjaan': 'Not Done',
    ...overrides,
  }
  return INPUT_HEADERS.map(header => fields[header] ?? '')
}

export function rawSource() {
  return {
    dataRows: [
      DATA_HEADERS,
      dataRow(),
      dataRow({
        ID: 'd2',
        'Key D': 'event-2',
        'Incomplete Date': '6/20/2024 12:24:00',
        'QTY Incomplete': '2.5',
        'Total Unrealized Sales': '20.50',
      }),
      dataRow({
        ID: 'd3',
        'Key D': 'event-3',
        'Store Code': 'B001',
        'Store Name': 'Toko B',
        'Key Unique': 'B001:0010452528:23-11-2026',
      }),
    ],
    inputRows: [INPUT_HEADERS],
  }
}
