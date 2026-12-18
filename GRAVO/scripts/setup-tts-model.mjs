/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const MANIFEST = {
  modelId: 'kokoro-int8-en-v0_19',
  license: 'Apache-2.0',
  archiveName: 'kokoro-int8-en-v0_19.tar.bz2',
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-en-v0_19.tar.bz2',
  archiveSha256: 'C9F0DD393615805B0BAB050C340834D5E684E732AEC91C0E860CD30E982C08BD',
  files: [
    {
      filename: 'model.int8.onnx',
      sizeBytes: 134_186_977,
      sha256: 'E0530C5031C03C5DC957EDFC6D72582C2246E9B4566643FF67EEB03610C11641'
    },
    {
      filename: 'voices.bin',
      sizeBytes: 5_755_904,
      sha256: 'A372C67B056EF0B695C375D39B99630D23FB07AD4C8D87AA32A19A62FCA523AD'
    },
    {
      filename: 'tokens.txt',
      sizeBytes: 1_078,
      sha256: '4F31C71282D14AF4E926CD12462078FE9D20D00C589E63FE2750A8F56D6D7F7B'
    }
  ],
  lexicon: {
    filename: 'lexicon-en-us.txt',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/lexicon-en-us.txt',
    sizeBytes: 6_305_773,
    sha256: '8B67AE549A465EEE78F92ECB74644AD90C3C58CE65F19C68BAF85878A10EF73A'
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').toUpperCase()
}

function isFileVerified(target, spec) {
  if (!existsSync(target)) return false
  const stats = statSync(target)
  if (stats.size !== spec.sizeBytes) return false
  return sha256File(target) === spec.sha256
}

function allFilesVerified(modelDir) {
  const baseValid = MANIFEST.files.every((file) =>
    isFileVerified(join(modelDir, file.filename), file)
  )
  return baseValid && isFileVerified(join(modelDir, MANIFEST.lexicon.filename), MANIFEST.lexicon)
}

async function downloadFile(url, destination) {
  const response = await fetch(url)
  if (!response.ok || !response.body) {
    throw new Error(`Download failed for ${url} with HTTP ${response.status}`)
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination))
}

async function main() {
  const appData = process.env['APPDATA']
  const voiceDir = appData
    ? join(appData, 'GRAVO', 'models', 'voice')
    : join(process.cwd(), 'models', 'voice')
  const modelDir = join(voiceDir, MANIFEST.modelId)
  const archivePath = join(voiceDir, MANIFEST.archiveName)
  const lexiconPath = join(modelDir, MANIFEST.lexicon.filename)

  mkdirSync(voiceDir, { recursive: true })

  if (allFilesVerified(modelDir)) {
    console.log(
      `TTS model ${MANIFEST.modelId} (${MANIFEST.license}) is already installed and SHA-256 verified at ${modelDir}`
    )
    return
  }

  const baseArchiveFilesValid = MANIFEST.files.every((file) =>
    isFileVerified(join(modelDir, file.filename), file)
  )

  if (!baseArchiveFilesValid) {
    console.log(
      `Downloading ${MANIFEST.archiveName} (${MANIFEST.license}) from k2-fsa/sherpa-onnx...`
    )
    await downloadFile(MANIFEST.archiveUrl, archivePath)

    const archiveHash = sha256File(archivePath)
    if (archiveHash !== MANIFEST.archiveSha256) {
      rmSync(archivePath, { force: true })
      throw new Error(
        `Archive SHA-256 mismatch: expected ${MANIFEST.archiveSha256}, got ${archiveHash}`
      )
    }

    console.log('Extracting Kokoro TTS archive...')
    execFileSync('tar', ['-xjf', archivePath, '-C', voiceDir], { stdio: 'inherit' })
    rmSync(archivePath, { force: true })
  }

  if (!isFileVerified(lexiconPath, MANIFEST.lexicon)) {
    console.log(`Downloading ${MANIFEST.lexicon.filename} from k2-fsa/sherpa-onnx...`)
    await downloadFile(MANIFEST.lexicon.url, lexiconPath)
    const lexHash = sha256File(lexiconPath)
    if (lexHash !== MANIFEST.lexicon.sha256) {
      rmSync(lexiconPath, { force: true })
      throw new Error(
        `Lexicon SHA-256 mismatch: expected ${MANIFEST.lexicon.sha256}, got ${lexHash}`
      )
    }
  }

  if (!allFilesVerified(modelDir)) {
    throw new Error('Extracted TTS model files failed size or SHA-256 verification.')
  }

  console.log(`Verified ${MANIFEST.modelId} (${MANIFEST.license}) installed at ${modelDir}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
