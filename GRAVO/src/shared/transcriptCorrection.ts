export type TranscriptLanguageCategory = 'en' | 'hi' | 'mr' | 'hinglish' | 'unknown'

export type TranscriptCorrectionMethod = 'none' | 'deterministic' | 'local-llm'

export type TranscriptCorrectionConfidence = 'high' | 'medium' | 'low'

export const DEFAULT_TRANSCRIPT_CORRECTION_MODEL = 'qwen3.5:4b'
export const TRANSCRIPT_CORRECTION_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'
export const TRANSCRIPT_CORRECTION_DEFAULT_TIMEOUT_MS = 2500
export const TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS = 500
export const TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS = 15000
export const TRANSCRIPT_CORRECTION_MAX_INPUT_CHARS = 2000

export interface TranscriptCorrectionResult {
  rawTranscript: string
  correctedTranscript: string
  finalTranscript: string
  language: TranscriptLanguageCategory
  correctionApplied: boolean
  correctionMethod: TranscriptCorrectionMethod
  confidence: TranscriptCorrectionConfidence
  warnings: string[]
}

export interface TranscriptCorrectionSettings {
  enabled: boolean
  model: string
  timeoutMs: number
  useLocalLlm: boolean
}

export const DEFAULT_TRANSCRIPT_CORRECTION_SETTINGS: Readonly<TranscriptCorrectionSettings> = {
  enabled: true,
  model: DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
  timeoutMs: TRANSCRIPT_CORRECTION_DEFAULT_TIMEOUT_MS,
  useLocalLlm: true
}

export interface TranscriptCorrectionDiagnosticSummary {
  method: TranscriptCorrectionMethod
  durationMs: number
  language: TranscriptLanguageCategory
  correctionApplied: boolean
  fallbackReason?: string
  warningsCount: number
}

export interface TranscriptCorrectionRuntimeStatus {
  settings: TranscriptCorrectionSettings
  ollamaReachable: boolean
  modelAvailable: boolean
  availableModels: readonly string[]
  localEndpoint: string
  statusMessage: string
  lastDiagnostic: TranscriptCorrectionDiagnosticSummary | null
}
