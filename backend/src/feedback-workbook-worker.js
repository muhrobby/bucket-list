import { parentPort, workerData } from 'node:worker_threads'
import { decodeFeedbackWorkbook } from './feedback-workbook.js'
import { isPublicFault } from './errors.js'

async function main() {
  try {
    const result = await decodeFeedbackWorkbook(Buffer.from(workerData.buffer))
    parentPort.postMessage({ ok: true, result })
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      code: isPublicFault(error) ? error.code : 'INVALID_WORKBOOK',
    })
  }
}

main()