/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const MANIFEST = {
  modelId: 'sherpa-onnx-whisper-base.en',
  archiveName: 'sherpa-onnx-whisper-base.en.tar.bz2',
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-base.en.tar.bz2',
  archiveSha256: '475BC7052CE299C007F6D5D5407BA8601F819A2867F6EECEE510ED17DF581542',
  files: [
    {
      filename: 'base.en-encoder.int8.onnx',
      sizeBytes: 29_120_534,
      sha256: 'EF6B936F4C9B1D90A3B68634B60C4ED8576B26172B33C2535EC0E933C9EDB823'
    },
    {
      filename: 'base.en-decoder.int8.onnx',
      sizeBytes: 130_669_978,
      sha256: 'F7162AD6DB2DBEF16CFAEAA7F945B9D7DD9C1B8D472F6ACA82F2273D185E4D41'
    },
    {
      filename: 'base.en-tokens.txt',
      sizeBytes: 835_554,
      sha256: '306CD27F03C1A714ECA7108E03D66B7DC042ABE8C258B44C199A7ED9838DD930'
    }
  ]
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').toUpperCase()
}

function allFilesVerified(modelDir) {
  return MANIFEST.files.every((file) => {
    const target = join(modelDir, file.filename)
    if (!existsSync(target)) return false
    const stats = statSync(target)
    if (stats.size !== file.sizeBytes) return false
    return sha256File(target) === file.sha256
  })
}

async function main() {
  const appData = process.env['APPDATA']
  const voiceDir = appData
    ? join(appData, 'GRAVO', 'models', 'voice')
    : join(process.cwd(), 'models', 'voice')
  const modelDir = join(voiceDir, MANIFEST.modelId)
  const archivePath = join(voiceDir, MANIFEST.archiveName)

  mkdirSync(voiceDir, { recursive: true })

  if (allFilesVerified(modelDir)) {
    console.log(
      `STT model ${MANIFEST.modelId} is already installed and SHA-256 verified at ${modelDir}`
    )
    return
  }

  console.log(`Downloading ${MANIFEST.archiveName} from official k2-fsa/sherpa-onnx release...`)
  const response = await fetch(MANIFEST.archiveUrl)
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${response.status}`)
  }

  await pipeline(Readable.fromWeb(response.body), createWriteStream(archivePath))

  const archiveHash = sha256File(archivePath)
  if (archiveHash !== MANIFEST.archiveSha256) {
    rmSync(archivePath, { force: true })
    throw new Error(
      `Archive SHA-256 mismatch: expected ${MANIFEST.archiveSha256}, got ${archiveHash}`
    )
  }

  console.log('Extracting archive...')
  execFileSync('tar', ['-xjf', archivePath, '-C', voiceDir], { stdio: 'inherit' })
  rmSync(archivePath, { force: true })

  if (!allFilesVerified(modelDir)) {
    throw new Error('Extracted STT model files failed size or SHA-256 verification.')
  }

  console.log(`Verified ${MANIFEST.modelId} installed at ${modelDir}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
