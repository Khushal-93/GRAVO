export const VOICE_SAMPLE_RATE = 16000
export const VOICE_FRAME_SAMPLES = 512
export const VOICE_MAX_FRAME_SAMPLES = 2048
export const VOICE_MAX_FRAMES_PER_SECOND = 100
export const VOICE_INITIAL_SILENCE_TIMEOUT_MS = 8000
export const VOICE_MIN_SPEECH_DURATION_SEC = 0.25
export const VOICE_END_OF_TURN_SILENCE_SEC = 0.65
export const VOICE_MAX_UTTERANCE_SEC = 30
export const VOICE_PRE_SPEECH_MS = 500
export const VOICE_VAD_THRESHOLD = 0.5
export const VOICE_MAX_TRANSCRIPT_CHARS = 2000
export const VOICE_BARGE_IN_MIN_RMS = 0.08
export const VOICE_BARGE_IN_CONFIRM_FRAMES = 2

export type VoiceSessionMode = 'standard' | 'barge_in'

export type VoiceSessionState = 'idle' | 'listening' | 'processing' | 'error'

export type VoiceProcessingStage = 'transcribing' | 'thinking' | null

export type VoicePermissionState = 'unknown' | 'prompt' | 'granted' | 'denied'

export type VadRuntimeState = 'uninitialized' | 'initializing' | 'ready' | 'error'

export type SttRuntimeState = 'not_installed' | 'corrupt' | 'initializing' | 'ready' | 'error'

export type TranscriptionStatus = 'ok' | 'partial' | 'empty' | 'cancelled' | 'unavailable' | 'error'

export type VoiceEventType =
  'speech-start' | 'speech-end' | 'silence' | 'device-error' | 'vad-error' | 'stt-error'

export interface AudioInputDeviceInfo {
  deviceId: string
  label: string
  isDefault: boolean
}

export interface AudioResamplerFilterInfo {
  windowType: string
  beta: number
  cutoffHz: number
  taps: number
  phaseCount: number
  groupDelayMs: number
}

export interface AudioFrameMeta {
  seq?: number
  sourceSampleRate?: number
  deviceTrackSampleRate?: number
  inputRms?: number
  outputRms?: number
  inputSampleCount?: number
  outputSampleCount?: number
  inputClippedCount?: number
  outputClippedCount?: number
  nonFiniteInputCount?: number
  resamplingLatencyMs?: number
  filterConfig?: AudioResamplerFilterInfo
}

export interface VoiceRuntimeStatus {
  available: boolean
  vadState: VadRuntimeState
  vadModelReady: boolean
  sttState: SttRuntimeState
  sttModelId: string
  sttModelDir: string
  sttSetupInstructions?: string
  permissionState: VoicePermissionState
  activeState: VoiceSessionState
  processingStage: VoiceProcessingStage
  mode?: VoiceSessionMode
  activeSessionId: string | null
  selectedDeviceId: string
  selectedDeviceLabel: string
  micAvailable: boolean
  micActive: boolean
  errorMessage?: string
}

export interface StartVoiceSessionRequest {
  deviceId?: string
  sampleRate: number
  mode?: VoiceSessionMode
  ttsActive?: boolean
}

export interface StartVoiceSessionResponse {
  sessionId: string
  sampleRate: number
  frameSamples: number
  state: VoiceSessionState
  mode?: VoiceSessionMode
}

export interface StopVoiceSessionRequest {
  sessionId: string
  reason?:
    'user_stop' | 'device_disconnected' | 'capture_error' | 'barge_in_cancelled' | 'superseded'
}

export interface SelectVoiceDeviceRequest {
  deviceId: string
  label?: string
}

export interface ReportVoiceDeviceStatusRequest {
  micAvailable: boolean
  permissionState?: VoicePermissionState
  selectedDeviceId?: string
  selectedDeviceLabel?: string
  errorCode?: string
  errorMessage?: string
}

export interface VoiceStateChangedEvent {
  sessionId: string | null
  state: VoiceSessionState
  processingStage?: VoiceProcessingStage
  mode?: VoiceSessionMode
  micActive: boolean
  errorMessage?: string
}

export interface VoiceVadEvent {
  sessionId: string
  type: VoiceEventType
  rmsLevel?: number
  sampleCount?: number
  bargeIn?: boolean
  message?: string
}

export interface VoiceTranscriptEvent {
  sessionId: string
  status: TranscriptionStatus
  text?: string
  durationMs?: number
  audioDurationMs?: number
  message?: string
}

export const TTS_DEFAULT_MODEL_ID = 'kokoro-int8-en-v0_19'
export const TTS_DEFAULT_SAMPLE_RATE = 24000
export const TTS_MIN_SAMPLE_RATE = 8000
export const TTS_MAX_SAMPLE_RATE = 48000
export const TTS_DEFAULT_VOICE_ID = 3
export const TTS_MIN_VOICE_ID = 0
export const TTS_MAX_VOICE_ID = 10
export const TTS_DEFAULT_SPEED = 1.0
export const TTS_MIN_SPEED = 0.6
export const TTS_MAX_SPEED = 1.6
export const TTS_MAX_TEXT_CHARS = 8000
export const TTS_MAX_SENTENCE_CHARS = 320
export const TTS_MAX_SENTENCES_PER_TURN = 48
export const TTS_MAX_CHUNK_SECONDS = 30
export const TTS_MAX_CHUNK_SAMPLES = TTS_MAX_SAMPLE_RATE * TTS_MAX_CHUNK_SECONDS

export interface TtsVoiceOption {
  id: number
  name: string
  label: string
  accent: string
}

export const TTS_KOKORO_VOICES: readonly TtsVoiceOption[] = [
  { id: 0, name: 'af', label: 'Default (US Female)', accent: 'en-US' },
  { id: 1, name: 'af_bella', label: 'Bella (US Female)', accent: 'en-US' },
  { id: 2, name: 'af_nicole', label: 'Nicole (US Female)', accent: 'en-US' },
  { id: 3, name: 'af_sarah', label: 'Sarah (US Female)', accent: 'en-US' },
  { id: 4, name: 'af_sky', label: 'Sky (US Female)', accent: 'en-US' },
  { id: 5, name: 'am_adam', label: 'Adam (US Male)', accent: 'en-US' },
  { id: 6, name: 'am_michael', label: 'Michael (US Male)', accent: 'en-US' },
  { id: 7, name: 'bf_emma', label: 'Emma (UK Female)', accent: 'en-GB' },
  { id: 8, name: 'bf_isabella', label: 'Isabella (UK Female)', accent: 'en-GB' },
  { id: 9, name: 'bm_george', label: 'George (UK Male)', accent: 'en-GB' },
  { id: 10, name: 'bm_lewis', label: 'Lewis (UK Male)', accent: 'en-GB' }
] as const

export type TtsRuntimeState = 'not_installed' | 'corrupt' | 'initializing' | 'ready' | 'error'

export type TtsSessionState = 'idle' | 'synthesizing' | 'speaking' | 'error'

export interface AudioOutputDeviceInfo {
  deviceId: string
  label: string
  isDefault: boolean
}

export interface TtsSettings {
  enabled: boolean
  voiceId: number
  speed: number
  outputDeviceId: string
}

export type UpdateTtsSettingsRequest = Partial<TtsSettings>

export interface TtsRuntimeStatus {
  available: boolean
  state: TtsRuntimeState
  modelId: string
  modelDir: string
  sampleRate: number
  setupInstructions?: string
  settings: TtsSettings
  voices: readonly TtsVoiceOption[]
  activeState: TtsSessionState
  activeSessionId: string | null
  errorMessage?: string
}

export interface StartTtsSessionRequest {
  text: string
  voiceId?: number
  speed?: number
}

export interface StartTtsSessionResponse {
  sessionId: string
  sentences: readonly string[]
  voiceId: number
  speed: number
  truncated: boolean
  mode?: 'chunked' | 'streaming'
}

export interface TtsStreamAudioChunkEvent {
  sessionId: string
  chunkIndex: number
  sampleRate: number
  channels: 1
  samples: Float32Array
  durationMs: number
  synthesisMs: number
}

export interface TtsStreamCompletedEvent {
  sessionId: string
  chunkCount: number
  ok: boolean
  errorMessage?: string
}

export interface SynthesizeTtsChunkRequest {
  sessionId: string
  sentenceIndex: number
  text: string
  voiceId?: number
  speed?: number
}

export interface SynthesizeTtsChunkResponse {
  sessionId: string
  sentenceIndex: number
  sampleRate: number
  channels: 1
  samples: Float32Array
  durationMs: number
  synthesisMs?: number
}

export interface StopTtsSessionRequest {
  sessionId?: string
  reason?: 'user_stop' | 'completed' | 'superseded' | 'playback_error' | 'barge_in'
}

export interface TtsStateChangedEvent {
  sessionId: string | null
  state: TtsSessionState
  reason?: StopTtsSessionRequest['reason']
  errorMessage?: string
}
