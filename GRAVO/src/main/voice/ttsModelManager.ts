import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export interface TtsModelFileSpec {
  filename: string
  sizeBytes: number
  sha256: string
}

export interface TtsModelManifest {
  modelId: string
  archiveName: string
  archiveUrl: string
  archiveSha256: string
  lexiconUrl: string
  license: string
  language: string
  sampleRate: number
  model: TtsModelFileSpec
  voices: TtsModelFileSpec
  tokens: TtsModelFileSpec
  lexicon: TtsModelFileSpec
}

export const KOKORO_INT8_EN_MANIFEST: TtsModelManifest = {
  modelId: 'kokoro-int8-en-v0_19',
  archiveName: 'kokoro-int8-en-v0_19.tar.bz2',
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-en-v0_19.tar.bz2',
  archiveSha256: 'C9F0DD393615805B0BAB050C340834D5E684E732AEC91C0E860CD30E982C08BD',
  lexiconUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/lexicon-en-us.txt',
  license: 'Apache-2.0',
  language: 'en-us',
  sampleRate: 24000,
  model: {
    filename: 'model.int8.onnx',
    sizeBytes: 134_186_977,
    sha256: 'E0530C5031C03C5DC957EDFC6D72582C2246E9B4566643FF67EEB03610C11641'
  },
  voices: {
    filename: 'voices.bin',
    sizeBytes: 5_755_904,
    sha256: 'A372C67B056EF0B695C375D39B99630D23FB07AD4C8D87AA32A19A62FCA523AD'
  },
  tokens: {
    filename: 'tokens.txt',
    sizeBytes: 1_078,
    sha256: '4F31C71282D14AF4E926CD12462078FE9D20D00C589E63FE2750A8F56D6D7F7B'
  },
  lexicon: {
    filename: 'lexicon-en-us.txt',
    sizeBytes: 6_305_773,
    sha256: '8B67AE549A465EEE78F92ECB74644AD90C3C58CE65F19C68BAF85878A10EF73A'
  }
}

export interface TtsModelInspectionResult {
  status: 'installed' | 'not_installed' | 'corrupt'
  modelId: string
  modelDir: string
  sampleRate: number
  paths?: {
    model: string
    voices: string
    tokens: string
    lexicon: string
  }
  message?: string
  setupInstructions: string
}

export function resolveDefaultTtsModelDir(appDataRoot?: string): string {
  const base = appDataRoot ?? process.env['APPDATA'] ?? ''
  if (!base) {
    return join(process.cwd(), 'models', 'voice', KOKORO_INT8_EN_MANIFEST.modelId)
  }
  return join(base, 'GRAVO', 'models', 'voice', KOKORO_INT8_EN_MANIFEST.modelId)
}

export function buildTtsSetupInstructions(modelDir = resolveDefaultTtsModelDir()): string {
  return `Run "pnpm voice:setup-tts" to install the Apache-2.0 ${KOKORO_INT8_EN_MANIFEST.modelId} local voice model into ${modelDir}.`
}

export function computeTtsFileSha256(filePath: string): string {
  const bytes = readFileSync(filePath)
  return createHash('sha256').update(bytes).digest('hex').toUpperCase()
}

export function inspectTtsModelFiles(
  modelDir: string,
  options?: {
    verifyHashes?: boolean
    manifest?: TtsModelManifest
  }
): TtsModelInspectionResult {
  const manifest = options?.manifest ?? KOKORO_INT8_EN_MANIFEST
  const verifyHashes = options?.verifyHashes ?? true
  const setupInstructions = buildTtsSetupInstructions(modelDir)

  if (!existsSync(modelDir)) {
    return {
      status: 'not_installed',
      modelId: manifest.modelId,
      modelDir,
      sampleRate: manifest.sampleRate,
      message: `Local TTS model "${manifest.modelId}" is not installed.`,
      setupInstructions
    }
  }

  const modelPath = join(modelDir, manifest.model.filename)
  const voicesPath = join(modelDir, manifest.voices.filename)
  const tokensPath = join(modelDir, manifest.tokens.filename)
  const lexiconPath = join(modelDir, manifest.lexicon.filename)

  const requiredFiles: Array<{ spec: TtsModelFileSpec; path: string }> = [
    { spec: manifest.model, path: modelPath },
    { spec: manifest.voices, path: voicesPath },
    { spec: manifest.tokens, path: tokensPath },
    { spec: manifest.lexicon, path: lexiconPath }
  ]

  const existingCount = requiredFiles.filter((item) => existsSync(item.path)).length
  if (existingCount === 0) {
    return {
      status: 'not_installed',
      modelId: manifest.modelId,
      modelDir,
      sampleRate: manifest.sampleRate,
      message: `Local TTS model "${manifest.modelId}" is not installed.`,
      setupInstructions
    }
  }

  for (const item of requiredFiles) {
    if (!existsSync(item.path)) {
      return {
        status: 'corrupt',
        modelId: manifest.modelId,
        modelDir,
        sampleRate: manifest.sampleRate,
        message: `TTS model is incomplete: missing ${item.spec.filename}.`,
        setupInstructions
      }
    }

    const stats = statSync(item.path)
    if (stats.size !== item.spec.sizeBytes) {
      return {
        status: 'corrupt',
        modelId: manifest.modelId,
        modelDir,
        sampleRate: manifest.sampleRate,
        message: `TTS model file ${item.spec.filename} size mismatch (${stats.size} bytes).`,
        setupInstructions
      }
    }

    if (verifyHashes && computeTtsFileSha256(item.path) !== item.spec.sha256) {
      return {
        status: 'corrupt',
        modelId: manifest.modelId,
        modelDir,
        sampleRate: manifest.sampleRate,
        message: `TTS model file ${item.spec.filename} failed SHA-256 verification.`,
        setupInstructions
      }
    }
  }

  return {
    status: 'installed',
    modelId: manifest.modelId,
    modelDir,
    sampleRate: manifest.sampleRate,
    paths: {
      model: modelPath,
      voices: voicesPath,
      tokens: tokensPath,
      lexicon: lexiconPath
    },
    setupInstructions
  }
}
