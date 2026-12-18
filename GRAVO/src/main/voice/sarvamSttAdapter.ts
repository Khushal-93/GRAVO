import type {
  SarvamLanguageCode,
  SarvamSttMode,
  SpeechCloudFailureKind
} from '../../shared/speechProviders'
import {
  VOICE_MAX_TRANSCRIPT_CHARS,
  VOICE_MAX_UTTERANCE_SEC,
  VOICE_SAMPLE_RATE
} from '../../shared/voice'
import { sanitizeTranscriptText } from './speechRecognitionProvider'
import {
  buildSarvamSttConnectionPlan,
  classifyCloudFailure,
  createNodeSarvamWebSocket,
  float32ToPcm16LeBytes,
  type SarvamWebSocketFactory,
  type SarvamWebSocketLike
} from './sarvamAudioAdapter'

const MAX_UPLOAD_SAMPLES = VOICE_SAMPLE_RATE * VOICE_MAX_UTTERANCE_SEC
const MAX_QUEUED_CHUNKS = 200
const MAX_SERVER_MESSAGE_BYTES = 262_144
const DEFAULT_STT_CONNECT_TIMEOUT_MS = 8000
const DEFAULT_STT_FINAL_TIMEOUT_MS = 12_000

export interface SarvamSttStreamOutcome {
  status: 'ok' | 'empty' | 'cancelled' | 'error'
  text: string
  firstPartialLatencyMs: number | null
  durationMs: number
  audioDurationMs: number
  failureKind?: SpeechCloudFailureKind
  message?: string
}

export interface SarvamSttLiveSession {
  sendAudioFrame(samples: Float32Array): boolean
  flushAndComplete(timeoutMs?: number): Promise<SarvamSttStreamOutcome>
  cancel(): void
  isClosed(): boolean
}

export interface OpenSarvamSttStreamOptions {
  sessionId: string
  apiKey: string
  cloudUploadPermitted: boolean
  endpointUrl?: string
  sampleRate?: number
  languageCode?: SarvamLanguageCode
  mode?: SarvamSttMode
  keyterms?: readonly string[]
  signal?: AbortSignal
  socketFactory?: SarvamWebSocketFactory
  connectTimeoutMs?: number
  onPartialTranscript?: (text: string) => void
  onVadSignal?: (signal: 'START_SPEECH' | 'END_SPEECH') => void
  nowMs?: () => number
}

function encodeAudioChunkPayload(samples: Float32Array, sampleRate: number): string {
  const pcmBytes = float32ToPcm16LeBytes(samples, samples.length)
  const b64 = Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength).toString(
    'base64'
  )
  return JSON.stringify({
    audio: {
      data: b64,
      sample_rate: String(sampleRate),
      encoding: 'audio/wav',
      input_audio_codec: 'pcm_s16le'
    }
  })
}

export function openSarvamSttStream(options: OpenSarvamSttStreamOptions): SarvamSttLiveSession {
  const nowMs = options.nowMs ?? (() => Date.now())
  const startedAtMs = nowMs()
  const sampleRate = options.sampleRate === 8000 ? 8000 : VOICE_SAMPLE_RATE
  const socketFactory = options.socketFactory ?? createNodeSarvamWebSocket

  let closed = false
  let cancelled = Boolean(options.signal?.aborted)
  let ws: SarvamWebSocketLike | null = null
  let isOpen = false
  let uploadedSamples = 0
  let firstPartialLatencyMs: number | null = null
  const accumulatedFinalParts: string[] = []
  let latestPartial = ''
  let flushSent = false

  const pendingPayloads: string[] = []
  let settledOutcome: SarvamSttStreamOutcome | null = null
  let resolveFinalWaiter: ((res: SarvamSttStreamOutcome) => void) | null = null
  let connectTimer: ReturnType<typeof setTimeout> | null = null
  let finalTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (connectTimer) {
      clearTimeout(connectTimer)
      connectTimer = null
    }
    if (finalTimer) {
      clearTimeout(finalTimer)
      finalTimer = null
    }
  }

  const audioDurationMs = (): number => Math.round((uploadedSamples / sampleRate) * 1000)

  const finish = (outcome: SarvamSttStreamOutcome): void => {
    if (settledOutcome) return
    settledOutcome = outcome
    closed = true
    clearTimers()
    if (ws) {
      try {
        ws.onopen = null
        ws.onmessage = null
        ws.onerror = null
        ws.onclose = null
        ws.close(1000, 'done')
      } catch {
        // Ignore close errors.
      }
      ws = null
    }
    pendingPayloads.length = 0
    if (resolveFinalWaiter) {
      const resolve = resolveFinalWaiter
      resolveFinalWaiter = null
      resolve(outcome)
    }
  }

  const cancel = (): void => {
    if (cancelled && settledOutcome) return
    cancelled = true
    finish({
      status: 'cancelled',
      text: '',
      firstPartialLatencyMs,
      durationMs: Math.max(0, nowMs() - startedAtMs),
      audioDurationMs: audioDurationMs()
    })
  }

  options.signal?.addEventListener('abort', cancel, { once: true })

  // Security & consent gate: fail closed unless both key & explicit STT audio upload consent exist.
  if (cancelled) {
    finish({
      status: 'cancelled',
      text: '',
      firstPartialLatencyMs: null,
      durationMs: 0,
      audioDurationMs: 0
    })
  } else if (!options.cloudUploadPermitted) {
    finish({
      status: 'error',
      text: '',
      firstPartialLatencyMs: null,
      durationMs: 0,
      audioDurationMs: 0,
      failureKind: 'consent_required',
      message: 'Explicit microphone upload consent is required for Sarvam Saaras.'
    })
  } else if (!options.apiKey || options.apiKey.trim().length === 0) {
    finish({
      status: 'error',
      text: '',
      firstPartialLatencyMs: null,
      durationMs: 0,
      audioDurationMs: 0,
      failureKind: 'missing_credentials',
      message: 'SARVAM_API_KEY is not configured in Electron main.'
    })
  } else {
    try {
      const plan = buildSarvamSttConnectionPlan({
        endpointUrl: options.endpointUrl,
        sampleRate,
        languageCode: options.languageCode,
        mode: options.mode,
        keyterms: options.keyterms,
        vadSignals: true
      })

      ws = socketFactory(plan.url, { 'Api-Subscription-Key': options.apiKey.trim() })

      connectTimer = setTimeout(() => {
        finish({
          status: 'error',
          text: '',
          firstPartialLatencyMs,
          durationMs: Math.max(0, nowMs() - startedAtMs),
          audioDurationMs: audioDurationMs(),
          failureKind: 'timeout',
          message: 'Timed out connecting to Sarvam Saaras speech WebSocket.'
        })
      }, options.connectTimeoutMs ?? DEFAULT_STT_CONNECT_TIMEOUT_MS)

      ws.onopen = (): void => {
        if (connectTimer) {
          clearTimeout(connectTimer)
          connectTimer = null
        }
        if (cancelled || closed || !ws) return
        isOpen = true
        while (pendingPayloads.length > 0 && ws && isOpen) {
          const next = pendingPayloads.shift()
          if (next) ws.send(next)
        }
      }

      ws.onmessage = (event): void => {
        if (cancelled || closed || settledOutcome) return
        const rawStr = typeof event.data === 'string' ? event.data : String(event.data ?? '')
        if (rawStr.length > MAX_SERVER_MESSAGE_BYTES) {
          finish({
            status: 'error',
            text: '',
            firstPartialLatencyMs,
            durationMs: Math.max(0, nowMs() - startedAtMs),
            audioDurationMs: audioDurationMs(),
            failureKind: 'malformed_message',
            message: 'Sarvam STT response exceeded maximum payload size.'
          })
          return
        }

        let parsed: Record<string, unknown>
        try {
          const json = JSON.parse(rawStr) as unknown
          if (!json || typeof json !== 'object' || Array.isArray(json)) {
            throw new Error('Malformed server object.')
          }
          parsed = json as Record<string, unknown>
        } catch {
          finish({
            status: 'error',
            text: '',
            firstPartialLatencyMs,
            durationMs: Math.max(0, nowMs() - startedAtMs),
            audioDurationMs: audioDurationMs(),
            failureKind: 'malformed_message',
            message: 'Received malformed JSON response from Sarvam Saaras.'
          })
          return
        }

        const msgType = typeof parsed['type'] === 'string' ? parsed['type'] : ''
        const data =
          parsed['data'] && typeof parsed['data'] === 'object'
            ? (parsed['data'] as Record<string, unknown>)
            : parsed

        if (msgType === 'error' || typeof parsed['error'] === 'string') {
          const errRaw =
            typeof data['message'] === 'string'
              ? data['message']
              : typeof parsed['error'] === 'string'
                ? parsed['error']
                : 'Sarvam STT error'
          const classified = classifyCloudFailure(errRaw)
          finish({
            status: 'error',
            text: '',
            firstPartialLatencyMs,
            durationMs: Math.max(0, nowMs() - startedAtMs),
            audioDurationMs: audioDurationMs(),
            failureKind: classified.kind,
            message: classified.message
          })
          return
        }

        if (msgType === 'events') {
          const sig = data['signal_type']
          if (sig === 'START_SPEECH' || sig === 'END_SPEECH') {
            options.onVadSignal?.(sig)
          }
          return
        }

        const isPartial =
          msgType === 'partial' || msgType === 'transcript.partial' || data['is_final'] === false

        if (isPartial) {
          const partialText = sanitizeTranscriptText(
            typeof data['transcript'] === 'string' ? data['transcript'] : ''
          )
          if (partialText) {
            if (firstPartialLatencyMs === null) {
              firstPartialLatencyMs = Math.max(0, nowMs() - startedAtMs)
            }
            latestPartial = partialText
            options.onPartialTranscript?.(partialText)
          }
          return
        }

        const isFinal =
          msgType === 'data' ||
          msgType === 'transcript.final' ||
          data['is_final'] === true ||
          typeof data['transcript'] === 'string'

        if (isFinal) {
          const chunkText = sanitizeTranscriptText(
            typeof data['transcript'] === 'string' ? data['transcript'] : ''
          )
          if (chunkText) {
            accumulatedFinalParts.push(chunkText)
          }
          if (flushSent || msgType === 'data' || msgType === 'transcript.final') {
            const combined = accumulatedFinalParts
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, VOICE_MAX_TRANSCRIPT_CHARS)
            finish(
              combined
                ? {
                    status: 'ok',
                    text: combined,
                    firstPartialLatencyMs,
                    durationMs: Math.max(0, nowMs() - startedAtMs),
                    audioDurationMs: audioDurationMs()
                  }
                : {
                    status: 'empty',
                    text: '',
                    firstPartialLatencyMs,
                    durationMs: Math.max(0, nowMs() - startedAtMs),
                    audioDurationMs: audioDurationMs(),
                    message: 'No clear speech recognized by Sarvam Saaras.'
                  }
            )
          }
        }
      }

      ws.onerror = (event): void => {
        if (cancelled || closed || settledOutcome) return
        const errMsg =
          event && typeof event === 'object' && 'message' in event
            ? String((event as { message: unknown }).message)
            : 'Sarvam Saaras WebSocket error.'
        const classified = classifyCloudFailure(errMsg)
        finish({
          status: 'error',
          text: '',
          firstPartialLatencyMs,
          durationMs: Math.max(0, nowMs() - startedAtMs),
          audioDurationMs: audioDurationMs(),
          failureKind: classified.kind,
          message: classified.message
        })
      }

      ws.onclose = (ev): void => {
        if (cancelled || settledOutcome) return
        if (ev.code === 1000 && accumulatedFinalParts.length > 0) {
          const combined = accumulatedFinalParts
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, VOICE_MAX_TRANSCRIPT_CHARS)
          finish({
            status: 'ok',
            text: combined,
            firstPartialLatencyMs,
            durationMs: Math.max(0, nowMs() - startedAtMs),
            audioDurationMs: audioDurationMs()
          })
          return
        }
        const classified = classifyCloudFailure('', ev.code)
        finish({
          status: 'error',
          text: '',
          firstPartialLatencyMs,
          durationMs: Math.max(0, nowMs() - startedAtMs),
          audioDurationMs: audioDurationMs(),
          failureKind: classified.kind,
          message: classified.message
        })
      }
    } catch (error) {
      const classified = classifyCloudFailure(
        error instanceof Error ? error.message : 'Unable to open Sarvam STT socket.'
      )
      finish({
        status: 'error',
        text: '',
        firstPartialLatencyMs: null,
        durationMs: Math.max(0, nowMs() - startedAtMs),
        audioDurationMs: 0,
        failureKind: classified.kind,
        message: classified.message
      })
    }
  }

  return {
    sendAudioFrame(samples: Float32Array): boolean {
      if (cancelled || closed || settledOutcome || !ws) {
        return false
      }
      if (!(samples instanceof Float32Array) || samples.length === 0) {
        return false
      }
      if (uploadedSamples + samples.length > MAX_UPLOAD_SAMPLES) {
        return false
      }
      uploadedSamples += samples.length
      const payload = encodeAudioChunkPayload(samples, sampleRate)
      if (isOpen) {
        ws.send(payload)
      } else {
        if (pendingPayloads.length >= MAX_QUEUED_CHUNKS) {
          pendingPayloads.shift()
        }
        pendingPayloads.push(payload)
      }
      return true
    },

    async flushAndComplete(
      timeoutMs = DEFAULT_STT_FINAL_TIMEOUT_MS
    ): Promise<SarvamSttStreamOutcome> {
      if (settledOutcome) {
        return settledOutcome
      }
      if (!ws || closed || cancelled) {
        return {
          status: cancelled ? 'cancelled' : 'error',
          text: '',
          firstPartialLatencyMs,
          durationMs: Math.max(0, nowMs() - startedAtMs),
          audioDurationMs: audioDurationMs()
        }
      }
      flushSent = true
      const flushPayload = JSON.stringify({ type: 'flush' })
      if (isOpen) {
        ws.send(flushPayload)
      } else {
        pendingPayloads.push(flushPayload)
      }

      return new Promise<SarvamSttStreamOutcome>((resolve) => {
        if (settledOutcome) {
          resolve(settledOutcome)
          return
        }
        resolveFinalWaiter = resolve
        finalTimer = setTimeout(() => {
          const fallbackCombined = (
            accumulatedFinalParts.length > 0 ? accumulatedFinalParts.join(' ') : latestPartial
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, VOICE_MAX_TRANSCRIPT_CHARS)

          if (accumulatedFinalParts.length > 0 && fallbackCombined) {
            finish({
              status: 'ok',
              text: fallbackCombined,
              firstPartialLatencyMs,
              durationMs: Math.max(0, nowMs() - startedAtMs),
              audioDurationMs: audioDurationMs()
            })
          } else {
            finish({
              status: 'error',
              text: '',
              firstPartialLatencyMs,
              durationMs: Math.max(0, nowMs() - startedAtMs),
              audioDurationMs: audioDurationMs(),
              failureKind: 'timeout',
              message: 'Timed out awaiting finalized transcript from Sarvam Saaras.'
            })
          }
        }, timeoutMs)
      })
    },

    cancel,

    isClosed(): boolean {
      return closed
    }
  }
}
