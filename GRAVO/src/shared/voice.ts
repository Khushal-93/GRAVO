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

export type VoiceSessionState = 'idle' | 'listening' | 'processing' | 'error'

export type VoiceProcessingStage = 'transcribing' | 'thinking' | null

export type VoicePermissionState = 'unknown' | 'prompt' | 'granted' | 'denied'

export type VadRuntimeState = 'uninitialized' | 'initializing' | 'ready' | 'error'

export type SttRuntimeState = 'not_installed' | 'corrupt' | 'initializing' | 'ready' | 'error'

export type TranscriptionStatus = 'ok' | 'empty' | 'cancelled' | 'unavailable' | 'error'

export type VoiceEventType =
  'speech-start' | 'speech-end' | 'silence' | 'device-error' | 'vad-error' | 'stt-error'

export interface AudioInputDeviceInfo {
  deviceId: string
  label: string
  isDefault: boolean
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
}

export interface StartVoiceSessionResponse {
  sessionId: string
  sampleRate: number
  frameSamples: number
  state: VoiceSessionState
}

export interface StopVoiceSessionRequest {
  sessionId: string
  reason?: 'user_stop' | 'device_disconnected' | 'capture_error'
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
  micActive: boolean
  errorMessage?: string
}

export interface VoiceVadEvent {
  sessionId: string
  type: VoiceEventType
  sampleCount?: number
  rmsLevel?: number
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
