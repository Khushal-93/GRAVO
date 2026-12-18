import {
  DEFAULT_SARVAM_LANGUAGE_CODE,
  DEFAULT_SARVAM_SPEAKER,
  DEFAULT_SARVAM_STT_MODE,
  type SarvamLanguageCode,
  type SarvamSttMode,
  type SpeechCloudFailureKind
} from '../../shared/speechProviders'
import {
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_MAX_CHUNK_SAMPLES,
  TTS_MAX_SAMPLE_RATE,
  TTS_MIN_SAMPLE_RATE,
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE
} from '../../shared/voice'

export const SARVAM_STT_WSS_ENDPOINT = 'wss://api.sarvam.ai/speech-to-text/ws'
export const SARVAM_TTS_WSS_ENDPOINT = 'wss://api.sarvam.ai/text-to-speech/ws'
export const SARVAM_STT_MODEL_ID = 'saaras:v4'
export const SARVAM_TTS_MODEL_ID = 'bulbul:v4-flash'
export const SARVAM_TTS_MAX_TEXT_CHARS = 2500
export const SARVAM_STT_MAX_KEYTERMS = 50
export const SARVAM_STT_MAX_KEYTERM_CHARS = 64

export interface SarvamSttStreamConfig {
  model: typeof SARVAM_STT_MODEL_ID
  sampleRate: 8000 | 16000
  inputAudioCodec: 'pcm_s16le'
  vadSignals: boolean
  highVadSensitivity: boolean
  flushSignal: boolean
  languageCode: SarvamLanguageCode
  mode: SarvamSttMode
  keyterms?: readonly string[]
}

export interface SarvamTtsStreamConfig {
  model: typeof SARVAM_TTS_MODEL_ID
  speaker: string
  languageCode: SarvamLanguageCode
  speechSampleRate: '8000' | '16000' | '22050' | '24000'
  outputAudioCodec: 'linear16' | 'wav' | 'mp3'
  pace: number
}

export interface SarvamWebSocketLike {
  readonly readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { code?: number; reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export type SarvamWebSocketFactory = (
  url: string,
  headers: Record<string, string>
) => SarvamWebSocketLike

export function createNodeSarvamWebSocket(
  url: string,
  headers: Record<string, string>
): SarvamWebSocketLike {
  if (!url.startsWith('wss://') && !url.startsWith('ws://127.0.0.1:')) {
    throw new Error('Insecure WebSocket URL rejected. Expected wss:// transport.')
  }
  const GlobalWs = globalThis.WebSocket as unknown as {
    new (targetUrl: string, opts: { headers: Record<string, string> }): SarvamWebSocketLike
  }
  if (typeof GlobalWs !== 'function') {
    throw new Error('Node WebSocket runtime is unavailable.')
  }
  return new GlobalWs(url, { headers })
}

export function classifyCloudFailure(
  rawMessage: string,
  closeCode?: number
): { kind: SpeechCloudFailureKind; message: string } {
  const lower = rawMessage.toLowerCase()
  if (
    closeCode === 1008 ||
    closeCode === 4001 ||
    closeCode === 4003 ||
    /\b(401|403|unauthori[sz]ed|forbidden|invalid.*key|subscription)\b/.test(lower)
  ) {
    return {
      kind: 'auth_error',
      message: 'Sarvam API key was rejected. Verify SARVAM_API_KEY in Electron main environment.'
    }
  }
  if (/\b(429|rate.?limit|quota|too many requests)\b/.test(lower)) {
    return {
      kind: 'rate_limited',
      message: 'Sarvam speech rate limit reached. Try again briefly or switch to local voice.'
    }
  }
  if (/\b(503|502|504|capacity|overloaded|unavailable)\b/.test(lower)) {
    return {
      kind: 'capacity_error',
      message: 'Sarvam cloud speech service is temporarily at capacity.'
    }
  }
  if (/\b(timeout|timed out)\b/.test(lower) || closeCode === 408) {
    return {
      kind: 'timeout',
      message: 'Sarvam speech WebSocket request timed out.'
    }
  }
  if (/\b(malformed|json|decode|invalid chunk|unsupported)\b/.test(lower)) {
    return {
      kind: 'malformed_message',
      message: 'Received malformed or invalid payload from Sarvam speech service.'
    }
  }
  if (closeCode && closeCode !== 1000) {
    return {
      kind: 'unexpected_disconnect',
      message: `Sarvam speech connection closed unexpectedly (code ${closeCode}).`
    }
  }
  return {
    kind: 'network_error',
    message: rawMessage || 'Sarvam cloud speech connection failed.'
  }
}

/**
 * Converts normalized 16 kHz mono Float32 PCM [-1, 1] into signed 16-bit little-endian PCM bytes
 * required by Sarvam Saaras Realtime WebSocket streaming without altering the local VAD pipeline.
 */
export function float32ToPcm16LeBytes(
  samples: Float32Array,
  maxSamples = VOICE_MAX_FRAME_SAMPLES
): Uint8Array {
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    return new Uint8Array(0)
  }
  const len = Math.min(samples.length, maxSamples)
  const buffer = new ArrayBuffer(len * 2)
  const view = new DataView(buffer)
  for (let i = 0; i < len; i += 1) {
    const raw = samples[i]
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0
    const s16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
    view.setInt16(i * 2, s16, true)
  }
  return new Uint8Array(buffer)
}

/**
 * Decodes bounded linear16 little-endian PCM bytes returned by Sarvam Bulbul streaming into
 * validated Float32Array chunks compatible with GRAVO's AudioContext scheduling queue.
 */
export function pcm16LeBytesToFloat32(
  bytes: Uint8Array,
  sampleRate = TTS_DEFAULT_SAMPLE_RATE
): { ok: true; samples: Float32Array; sampleRate: number } | { ok: false; message: string } {
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < TTS_MIN_SAMPLE_RATE ||
    sampleRate > TTS_MAX_SAMPLE_RATE
  ) {
    return { ok: false, message: `Unsupported Sarvam output sampleRate: ${sampleRate}.` }
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 2 || bytes.byteLength % 2 !== 0) {
    return { ok: false, message: 'Invalid linear16 PCM byte chunk.' }
  }
  const sampleCount = Math.min(bytes.byteLength / 2, TTS_MAX_CHUNK_SAMPLES)
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2)
  const out = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768
  }
  return { ok: true, samples: out, sampleRate }
}

/**
 * Builds validated WSS request headers + query config for Sarvam Saaras v4 without leaking keys.
 */
export function sanitizeSarvamKeyterms(rawTerms: readonly string[] | undefined): string[] {
  return (rawTerms ?? [])
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t.length <= SARVAM_STT_MAX_KEYTERM_CHARS)
    .slice(0, SARVAM_STT_MAX_KEYTERMS)
}

export function buildSarvamSttConnectionPlan(options: {
  endpointUrl?: string
  sampleRate?: number
  languageCode?: SarvamLanguageCode
  mode?: SarvamSttMode
  keyterms?: readonly string[]
  vadSignals?: boolean
}): {
  url: string
  config: SarvamSttStreamConfig
} {
  const sampleRate = options.sampleRate === 8000 ? 8000 : VOICE_SAMPLE_RATE
  const languageCode = options.languageCode ?? DEFAULT_SARVAM_LANGUAGE_CODE
  const mode = options.mode ?? DEFAULT_SARVAM_STT_MODE
  const boundedKeyterms = sanitizeSarvamKeyterms(options.keyterms)
  const baseEndpoint = options.endpointUrl || SARVAM_STT_WSS_ENDPOINT

  const params = new URLSearchParams({
    model: SARVAM_STT_MODEL_ID,
    sample_rate: String(sampleRate),
    input_audio_codec: 'pcm_s16le',
    vad_signals: String(options.vadSignals ?? true),
    flush_signal: 'true',
    language_code: languageCode,
    mode
  })
  if (boundedKeyterms.length > 0) {
    params.set('keyterms', JSON.stringify(boundedKeyterms))
  }

  return {
    url: `${baseEndpoint}?${params.toString()}`,
    config: {
      model: SARVAM_STT_MODEL_ID,
      sampleRate,
      inputAudioCodec: 'pcm_s16le',
      vadSignals: options.vadSignals ?? true,
      highVadSensitivity: false,
      flushSignal: true,
      languageCode,
      mode,
      ...(boundedKeyterms.length > 0 ? { keyterms: boundedKeyterms } : {})
    }
  }
}

export function buildSarvamTtsConnectionPlan(options?: {
  endpointUrl?: string
  speaker?: string
  languageCode?: SarvamLanguageCode
  sampleRate?: 8000 | 16000 | 22050 | 24000
  pace?: number
}): {
  url: string
  config: SarvamTtsStreamConfig
} {
  const sr = options?.sampleRate ?? 24000
  const pace = Number.isFinite(options?.pace)
    ? Math.max(0.5, Math.min(2.0, Number(options?.pace)))
    : 1.0
  const baseEndpoint = options?.endpointUrl || SARVAM_TTS_WSS_ENDPOINT
  const params = new URLSearchParams({
    model: SARVAM_TTS_MODEL_ID,
    send_completion_event: 'true'
  })
  return {
    url: `${baseEndpoint}?${params.toString()}`,
    config: {
      model: SARVAM_TTS_MODEL_ID,
      speaker: options?.speaker?.trim() || DEFAULT_SARVAM_SPEAKER,
      languageCode: options?.languageCode ?? DEFAULT_SARVAM_LANGUAGE_CODE,
      speechSampleRate: String(sr) as SarvamTtsStreamConfig['speechSampleRate'],
      outputAudioCodec: 'linear16',
      pace
    }
  }
}
