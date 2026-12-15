const definitions = {
  INVALID_REQUEST: [400, 'Permintaan tidak valid.'],
  INVALID_WORKBOOK: [400, 'File tidak dapat dibaca dengan aman. Gunakan template export asli.'],
  READ_ONLY_WORKBOOK: [400, 'File ini hanya untuk dibaca dan tidak dapat diunggah.'],
  INVALID_CREDENTIALS: [401, 'NIK atau password tidak valid.'],
  SESSION_INVALID: [401, 'Sesi tidak valid atau sudah berakhir.'],
  ACCESS_DENIED: [403, 'Akses tidak diizinkan.'],
  NOT_FOUND: [404, 'Data tidak ditemukan.'],
  SOURCE_CHANGED: [409, 'Data sumber berubah. Muat ulang artikel.'],
  FEEDBACK_EXISTS: [409, 'Feedback sudah tersimpan. Muat hasil feedback.'],
  REVIEW_REQUIRED: [409, 'Data perlu review melalui AppSheet.'],
  WRITE_BUSY: [409, 'Penulisan sedang berlangsung atau menunggu pemeriksaan operator.'],
  PAYLOAD_TOO_LARGE: [413, 'Permintaan terlalu besar.'],
  EXPORT_PACKAGE_TOO_LARGE: [413, 'Paket toko melebihi ukuran unduhan. Hubungi operator untuk pembagian file.'],
  BATCH_LIMIT_EXCEEDED: [400, 'Jumlah artikel dalam satu file melebihi batas.'],
  EXPORT_LIMIT_EXCEEDED: [400, 'Pilihan export melebihi batas artikel atau baris sumber.'],
  NO_PENDING_ARTICLES: [409, 'Tidak ada artikel PENDING untuk diekspor.'],
  NO_STORE_ARTICLES: [409, 'Belum ada artikel untuk diunduh.'],
  EXPORT_EXPIRED: [410, 'File export sudah kedaluwarsa. Export ulang artikel.'],
  PREVIEW_EXPIRED: [409, 'Preview sudah kedaluwarsa. Validasi ulang file.'],
  PREVIEW_CHANGED: [409, 'Jumlah kejadian baru berubah. Preview ulang file.'],
  IMPORT_PREVIEW_STALE: [409, 'Data sumber atau pilihan master berubah. Validasi ulang file yang sama.'],
  LEGACY_TEMPLATE: [409, 'Template versi lama terdeteksi. Gunakan alur unggah template lama.'],
  RATE_LIMITED: [429, 'Terlalu banyak permintaan. Coba lagi nanti.'],
  FILE_PROCESSING_BUSY: [429, 'File sedang diproses. Coba lagi sebentar.'],
  SERVICE_UNAVAILABLE: [503, 'Layanan sementara tidak tersedia.'],
  WRITE_UNCONFIRMED: [503, 'Hasil simpan belum terkonfirmasi. Periksa hasil sebelum mencoba lagi.'],
  INTERNAL_ERROR: [500, 'Terjadi kesalahan.'],
}

const PUBLIC_FAULT = Symbol('publicFault')

export function fault(code) {
  const [status, message] = definitions[code] ?? definitions.INTERNAL_ERROR
  return Object.assign(new Error(message), {
    code: definitions[code] ? code : 'INTERNAL_ERROR',
    status,
    [PUBLIC_FAULT]: true,
  })
}

export function isPublicFault(error) {
  return error !== null && typeof error === 'object' && error[PUBLIC_FAULT] === true
}
