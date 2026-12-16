import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface SttModelFileSpec {
  filename: string
  sizeBytes: number
  sha256: string
}

export interface SttModelManifest {
  modelId: string
  archiveName: string
  archiveUrl: string
  archiveSha256: string
  license: string
  language: string
  encoder: SttModelFileSpec
  decoder: SttModelFileSpec
  tokens: SttModelFileSpec
}

export const WHISPER_BASE_EN_MANIFEST: SttModelManifest = {
  modelId: 'sherpa-onnx-whisper-base.en',
  archiveName: 'sherpa-onnx-whisper-base.en.tar.bz2',
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-base.en.tar.bz2',
  archiveSha256: '475BC7052CE299C007F6D5D5407BA8601F819A2867F6EECEE510ED17DF581542',
  license: 'MIT',
  language: 'en',
  encoder: {
    filename: 'base.en-encoder.int8.onnx',
    sizeBytes: 29_120_534,
    sha256: 'EF6B936F4C9B1D90A3B68634B60C4ED8576B26172B33C2535EC0E933C9EDB823'
  },
  decoder: {
    filename: 'base.en-decoder.int8.onnx',
    sizeBytes: 130_669_978,
    sha256: 'F7162AD6DB2DBEF16CFAEAA7F945B9D7DD9C1B8D472F6ACA82F2273D185E4D41'
  },
  tokens: {
    filename: 'base.en-tokens.txt',
    sizeBytes: 835_554,
    sha256: '306CD27F03C1A714ECA7108E03D66B7DC042ABE8C258B44C199A7ED9838DD930'
  }
}

export interface SttModelInspectionResult {
  status: 'installed' | 'not_installed' | 'corrupt'
  modelId: string
  modelDir: string
  paths?: {
    encoder: string
    decoder: string
    tokens: string
  }
  message?: string
  setupInstructions: string
}

export function resolveDefaultSttModelDir(appDataRoot?: string): string {
  const base = appDataRoot ?? process.env['APPDATA'] ?? ''
  if (!base) {
    return join(process.cwd(), 'models', 'voice', WHISPER_BASE_EN_MANIFEST.modelId)
  }
  return join(base, 'GRAVO', 'models', 'voice', WHISPER_BASE_EN_MANIFEST.modelId)
}

export function buildSttSetupInstructions(modelDir: string): string {
  return `Run "pnpm voice:setup-stt" to download and verify ${WHISPER_BASE_EN_MANIFEST.modelId} into ${modelDir}.`
}

export function computeFileSha256(filePath: string): string {
  const data = readFileSync(filePath)
  return createHash('sha256').update(data).digest('hex').toUpperCase()
}

export function inspectSttModelFiles(
  modelDir: string,
  options?: {
    verifyHashes?: boolean
    manifest?: SttModelManifest
  }
): SttModelInspectionResult {
  const manifest = options?.manifest ?? WHISPER_BASE_EN_MANIFEST
  const verifyHashes = options?.verifyHashes ?? true
  const setupInstructions = buildSttSetupInstructions(modelDir)

  const encoderPath = join(modelDir, manifest.encoder.filename)
  const decoderPath = join(modelDir, manifest.decoder.filename)
  const tokensPath = join(modelDir, manifest.tokens.filename)

  const specs: Array<{ spec: SttModelFileSpec; path: string }> = [
    { spec: manifest.encoder, path: encoderPath },
    { spec: manifest.decoder, path: decoderPath },
    { spec: manifest.tokens, path: tokensPath }
  ]

  if (!existsSync(modelDir) || specs.every((entry) => !existsSync(entry.path))) {
    return {
      status: 'not_installed',
      modelId: manifest.modelId,
      modelDir,
      message: `Local Whisper STT model (${manifest.modelId}) is not installed.`,
      setupInstructions
    }
  }

  for (const entry of specs) {
    if (!existsSync(entry.path)) {
      return {
        status: 'corrupt',
        modelId: manifest.modelId,
        modelDir,
        message: `Local STT model is incomplete: missing ${entry.spec.filename}.`,
        setupInstructions
      }
    }

    try {
      const stats = statSync(entry.path)
      if (
        !stats.isFile() ||
        stats.size === 0 ||
        (verifyHashes && stats.size !== entry.spec.sizeBytes)
      ) {
        return {
          status: 'corrupt',
          modelId: manifest.modelId,
          modelDir,
          message: `Local STT model file ${entry.spec.filename} has an unexpected size (${stats.size} bytes).`,
          setupInstructions
        }
      }

      if (verifyHashes) {
        const actualHash = computeFileSha256(entry.path)
        if (actualHash !== entry.spec.sha256) {
          return {
            status: 'corrupt',
            modelId: manifest.modelId,
            modelDir,
            message: `Local STT model file ${entry.spec.filename} failed SHA-256 verification.`,
            setupInstructions
          }
        }
      }
    } catch {
      return {
        status: 'corrupt',
        modelId: manifest.modelId,
        modelDir,
        message: `Unable to read local STT model file ${entry.spec.filename}.`,
        setupInstructions
      }
    }
  }

  return {
    status: 'installed',
    modelId: manifest.modelId,
    modelDir,
    paths: {
      encoder: encoderPath,
      decoder: decoderPath,
      tokens: tokensPath
    },
    setupInstructions
  }
}
