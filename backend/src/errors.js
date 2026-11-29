const definitions = {
  INVALID_REQUEST: [400, 'Permintaan tidak valid.'],
  INVALID_CREDENTIALS: [401, 'NIK atau password tidak valid.'],
  SESSION_INVALID: [401, 'Sesi tidak valid atau sudah berakhir.'],
  ACCESS_DENIED: [403, 'Akses tidak diizinkan.'],
  NOT_FOUND: [404, 'Data tidak ditemukan.'],
  SOURCE_CHANGED: [409, 'Data sumber berubah. Muat ulang artikel.'],
  FEEDBACK_EXISTS: [409, 'Feedback sudah tersimpan. Muat hasil feedback.'],
  REVIEW_REQUIRED: [409, 'Data perlu review melalui AppSheet.'],
  WRITE_BUSY: [409, 'Penulisan sedang berlangsung atau menunggu pemeriksaan operator.'],
  PAYLOAD_TOO_LARGE: [413, 'Permintaan terlalu besar.'],
  RATE_LIMITED: [429, 'Terlalu banyak permintaan. Coba lagi nanti.'],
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
