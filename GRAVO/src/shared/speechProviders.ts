import type { SttRuntimeState, TranscriptionStatus, TtsRuntimeState } from './voice'

export type SttProviderId = 'local-whisper' | 'cloud-sarvam-saaras'
export type TtsProviderId = 'local-kokoro' | 'cloud-sarvam-bulbul'
export type SarvamLanguageCode = 'en-IN' | 'hi-IN' | 'mr-IN' | 'unknown'
export type SarvamSttMode = 'transcribe' | 'codemix' | 'translate'

export const DEFAULT_STT_PROVIDER_ID: SttProviderId = 'local-whisper'
export const DEFAULT_TTS_PROVIDER_ID: TtsProviderId = 'local-kokoro'
export const DEFAULT_SARVAM_LANGUAGE_CODE: SarvamLanguageCode = 'en-IN'
export const DEFAULT_SARVAM_STT_MODE: SarvamSttMode = 'transcribe'
export const DEFAULT_SARVAM_SPEAKER = 'shubh_enhi_ads'

export const SARVAM_BULBUL_SPEAKER_OPTIONS = [
  { id: 'shubh_enhi_ads', label: 'Shubh (EN-IN / Hinglish)' },
  { id: 'simran_en_customer', label: 'Simran (Indian English)' },
  { id: 'ishita_hi_devotional', label: 'Ishita (Hindi)' }
] as const

export interface SpeechProviderConsentSettings {
  sttProvider: SttProviderId
  ttsProvider: TtsProviderId
  cloudSpeechEnabled: boolean
  cloudSttAudioUploadConsented: boolean
  cloudTtsSynthesisConsented: boolean
  allowCloudToLocalFallback: boolean
  sarvamLanguageCode?: SarvamLanguageCode
  sarvamSttMode?: SarvamSttMode
  sarvamSpeaker?: string
  sarvamKeyterms?: readonly string[]
}

export const DEFAULT_SPEECH_PROVIDER_CONSENT_SETTINGS: Readonly<SpeechProviderConsentSettings> = {
  sttProvider: DEFAULT_STT_PROVIDER_ID,
  ttsProvider: DEFAULT_TTS_PROVIDER_ID,
  cloudSpeechEnabled: false,
  cloudSttAudioUploadConsented: false,
  cloudTtsSynthesisConsented: false,
  allowCloudToLocalFallback: true,
  sarvamLanguageCode: DEFAULT_SARVAM_LANGUAGE_CODE,
  sarvamSttMode: DEFAULT_SARVAM_STT_MODE,
  sarvamSpeaker: DEFAULT_SARVAM_SPEAKER,
  sarvamKeyterms: []
}

export interface SpeechProvidersSnapshot {
  settings: SpeechProviderConsentSettings
  policy: SpeechProviderPolicyDecision
  statuses: readonly SpeechProviderConnectionStatus[]
  hasSarvamCredentials: boolean
}

export type SpeechCloudFailureKind =
  | 'missing_credentials'
  | 'consent_required'
  | 'auth_error'
  | 'network_error'
  | 'timeout'
  | 'rate_limited'
  | 'capacity_error'
  | 'malformed_message'
  | 'decode_error'
  | 'cancelled'
  | 'unexpected_disconnect'

export interface SpeechProviderConnectionStatus {
  providerId: SttProviderId | TtsProviderId
  kind: 'stt' | 'tts'
  transport: 'local' | 'cloud-wss'
  selected: boolean
  available: boolean
  requiresConsent: boolean
  consentGranted: boolean
  credentialsConfigured: boolean
  statusMessage: string
}

export interface SpeechProviderPolicyDecision {
  stt: {
    effectiveProvider: SttProviderId
    requestedProvider: SttProviderId
    cloudUploadPermitted: boolean
    blockedReason?: string
  }
  tts: {
    effectiveProvider: TtsProviderId
    requestedProvider: TtsProviderId
    cloudSynthesisPermitted: boolean
    blockedReason?: string
  }
}

export interface StreamingSttSessionOptions {
  sessionId: string
  sampleRate: number
  language?: string
  keyterms?: readonly string[]
  signal?: AbortSignal
  onPartialTranscript?: (event: { sessionId: string; text: string; elapsedMs: number }) => void
}

export interface UnifiedSttResult {
  providerId: SttProviderId
  modelId: string
  status: TranscriptionStatus
  text: string
  firstPartialLatencyMs: number | null
  finalTranscriptLatencyMs: number
  audioDurationMs: number
  message?: string
}

export interface UnifiedSpeechRecognitionProvider {
  readonly id: SttProviderId
  readonly modelId: string
  readonly isCloud: boolean
  getState(): SttRuntimeState
  transcribe(
    samples: Float32Array,
    sampleRate: number,
    options?: Partial<StreamingSttSessionOptions>
  ): Promise<UnifiedSttResult>
  dispose(): void
}

export interface StreamingTtsChunk {
  sessionId: string
  chunkIndex: number
  samples: Float32Array
  sampleRate: number
  channels: 1
  durationMs: number
  synthesisMs: number
}

export interface UnifiedSpeechSynthesisOptions {
  sessionId: string
  voiceIdOrPersona?: number | string
  speed?: number
  languageCode?: string
  signal?: AbortSignal
  onChunk?: (chunk: StreamingTtsChunk) => void
}

export interface UnifiedTtsResult {
  providerId: TtsProviderId
  modelId: string
  status: 'ok' | 'empty' | 'cancelled' | 'unavailable' | 'error'
  firstAudioLatencyMs: number | null
  totalSynthesisMs: number
  audioDurationMs: number
  chunks: readonly StreamingTtsChunk[]
  message?: string
}

export interface UnifiedSpeechSynthesisProvider {
  readonly id: TtsProviderId
  readonly modelId: string
  readonly isCloud: boolean
  getState(): TtsRuntimeState
  synthesize(text: string, options: UnifiedSpeechSynthesisOptions): Promise<UnifiedTtsResult>
  dispose(): void
}
