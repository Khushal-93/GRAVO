import type { SarvamLanguageCode, SpeechCloudFailureKind } from '../../shared/speechProviders'
import { TTS_DEFAULT_SAMPLE_RATE, TTS_MAX_TEXT_CHARS } from '../../shared/voice'
import { validateSynthesizedPcmChunk } from './speechSynthesisProvider'
import {
  buildSarvamTtsConnectionPlan,
  classifyCloudFailure,
  createNodeSarvamWebSocket,
  pcm16LeBytesToFloat32,
  SARVAM_TTS_MAX_TEXT_CHARS,
  type SarvamWebSocketFactory,
  type SarvamWebSocketLike
} from './sarvamAudioAdapter'

const MAX_STREAM_CHUNKS = 240
const MAX_AUDIO_BASE64_BYTES = 1_500_000
const DEFAULT_TTS_CONNECT_TIMEOUT_MS = 8000
const DEFAULT_TTS_STREAM_TIMEOUT_MS = 30_000

export interface SarvamTtsAudioChunk {
  sessionId: string
  chunkIndex: number
  sampleRate: number
  channels: 1
  samples: Float32Array
  durationMs: number
  synthesisMs: number
}

export interface SarvamTtsStreamResult {
  ok: boolean
  status: 'ok' | 'empty' | 'cancelled' | 'error'
  chunkCount: number
  totalAudioMs: number
  firstAudioLatencyMs: number | null
  failureKind?: SpeechCloudFailureKind
  message?: string
}

export interface StreamSarvamTtsOptions {
  sessionId: string
  text: string
  apiKey: string
  cloudSynthesisPermitted: boolean
  endpointUrl?: string
  speaker?: string
  languageCode?: SarvamLanguageCode
  sampleRate?: 8000 | 16000 | 22050 | 24000
  pace?: number
  signal?: AbortSignal
  socketFactory?: SarvamWebSocketFactory
  connectTimeoutMs?: number
  streamTimeoutMs?: number
  onChunk: (chunk: SarvamTtsAudioChunk) => void
  nowMs?: () => number
}

function splitTextForSarvamLimit(
  rawText: string,
  maxSegmentChars = SARVAM_TTS_MAX_TEXT_CHARS
): string[] {
  const bounded = rawText.replace(/\s+/g, ' ').trim().slice(0, TTS_MAX_TEXT_CHARS)
  if (!bounded) return []
  const segments: string[] = []
  let rest = bounded
  while (rest.length > maxSegmentChars) {
    const slice = rest.slice(0, maxSegmentChars + 1)
    const cut = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '))
    const breakAt =
      cut > 200 ? cut + 1 : slice.lastIndexOf(' ') > 200 ? slice.lastIndexOf(' ') : maxSegmentChars
    segments.push(rest.slice(0, breakAt).trim())
    rest = rest.slice(breakAt).trim()
  }
  if (rest.length > 0) {
    segments.push(rest)
  }
  return segments
}

function stripWavHeaderIfPresent(bytes: Uint8Array): Uint8Array {
  if (
    bytes.byteLength > 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    return bytes.subarray(44)
  }
  return bytes
}

export function streamSarvamBulbulSpeech(options: StreamSarvamTtsOptions): {
  promise: Promise<SarvamTtsStreamResult>
  cancel: () => void
} {
  const nowMs = options.nowMs ?? (() => Date.now())
  const startedAtMs = nowMs()
  const sampleRate = options.sampleRate ?? TTS_DEFAULT_SAMPLE_RATE
  const socketFactory = options.socketFactory ?? createNodeSarvamWebSocket

  let cancelled = Boolean(options.signal?.aborted)
  let ws: SarvamWebSocketLike | null = null
  let settled = false
  let chunkIndex = 0
  let totalAudioMs = 0
  let firstAudioLatencyMs: number | null = null
  let lastChunkAtMs = startedAtMs
  let connectTimer: ReturnType<typeof setTimeout> | null = null
  let streamTimer: ReturnType<typeof setTimeout> | null = null
  let resolvePromise!: (res: SarvamTtsStreamResult) => void

  const promise = new Promise<SarvamTtsStreamResult>((resolve) => {
    resolvePromise = resolve
  })

  const cleanup = (result: SarvamTtsStreamResult): void => {
    if (settled) return
    settled = true
    if (connectTimer) {
      clearTimeout(connectTimer)
      connectTimer = null
    }
    if (streamTimer) {
      clearTimeout(streamTimer)
      streamTimer = null
    }
    if (ws) {
      try {
        ws.onopen = null
        ws.onmessage = null
        ws.onerror = null
        ws.onclose = null
        ws.close(1000, 'done')
      } catch {
        // Ignore close failures.
      }
      ws = null
    }
    resolvePromise(result)
  }

  const cancel = (): void => {
    cancelled = true
    cleanup({
      ok: false,
      status: 'cancelled',
      chunkCount: chunkIndex,
      totalAudioMs,
      firstAudioLatencyMs,
      failureKind: 'cancelled',
      message: 'Sarvam TTS stream was cancelled.'
    })
  }

  options.signal?.addEventListener('abort', cancel, { once: true })

  const textSegments = splitTextForSarvamLimit(options.text)

  if (cancelled) {
    cleanup({
      ok: false,
      status: 'cancelled',
      chunkCount: 0,
      totalAudioMs: 0,
      firstAudioLatencyMs: null,
      failureKind: 'cancelled',
      message: 'Sarvam TTS stream cancelled before start.'
    })
    return { promise, cancel }
  }

  if (!options.cloudSynthesisPermitted) {
    cleanup({
      ok: false,
      status: 'error',
      chunkCount: 0,
      totalAudioMs: 0,
      firstAudioLatencyMs: null,
      failureKind: 'consent_required',
      message: 'Explicit cloud TTS consent is required for Sarvam Bulbul.'
    })
    return { promise, cancel }
  }

  if (!options.apiKey || options.apiKey.trim().length === 0) {
    cleanup({
      ok: false,
      status: 'error',
      chunkCount: 0,
      totalAudioMs: 0,
      firstAudioLatencyMs: null,
      failureKind: 'missing_credentials',
      message: 'SARVAM_API_KEY is not configured in Electron main.'
    })
    return { promise, cancel }
  }

  if (textSegments.length === 0) {
    cleanup({
      ok: true,
      status: 'empty',
      chunkCount: 0,
      totalAudioMs: 0,
      firstAudioLatencyMs: null
    })
    return { promise, cancel }
  }

  try {
    const plan = buildSarvamTtsConnectionPlan({
      endpointUrl: options.endpointUrl,
      speaker: options.speaker,
      languageCode: options.languageCode,
      sampleRate,
      pace: options.pace
    })

    ws = socketFactory(plan.url, { 'Api-Subscription-Key': options.apiKey.trim() })

    connectTimer = setTimeout(() => {
      cleanup({
        ok: false,
        status: 'error',
        chunkCount: chunkIndex,
        totalAudioMs,
        firstAudioLatencyMs,
        failureKind: 'timeout',
        message: 'Timed out connecting to Sarvam Bulbul TTS WebSocket.'
      })
    }, options.connectTimeoutMs ?? DEFAULT_TTS_CONNECT_TIMEOUT_MS)

    streamTimer = setTimeout(() => {
      cleanup({
        ok: false,
        status: 'error',
        chunkCount: chunkIndex,
        totalAudioMs,
        firstAudioLatencyMs,
        failureKind: 'timeout',
        message: 'Sarvam Bulbul TTS stream timed out.'
      })
    }, options.streamTimeoutMs ?? DEFAULT_TTS_STREAM_TIMEOUT_MS)

    ws.onopen = (): void => {
      if (connectTimer) {
        clearTimeout(connectTimer)
        connectTimer = null
      }
      if (cancelled || settled || !ws) return
      // Step 1: Config frame first (required by Bulbul WS protocol).
      ws.send(
        JSON.stringify({
          type: 'config',
          data: {
            target_language_code:
              plan.config.languageCode === 'unknown' ? 'en-IN' : plan.config.languageCode,
            speaker: plan.config.speaker,
            output_audio_codec: plan.config.outputAudioCodec,
            speech_sample_rate: sampleRate,
            pace: plan.config.pace
          }
        })
      )
      // Step 2: Bounded text segments (<= 2500 chars each), followed by Step 3 flush.
      for (const segment of textSegments) {
        ws.send(
          JSON.stringify({
            type: 'text',
            data: { text: segment }
          })
        )
      }
      ws.send(JSON.stringify({ type: 'flush' }))
    }

    ws.onmessage = (event): void => {
      if (cancelled || settled) return
      const rawStr = typeof event.data === 'string' ? event.data : String(event.data ?? '')
      if (rawStr.length > MAX_AUDIO_BASE64_BYTES) {
        cleanup({
          ok: false,
          status: 'error',
          chunkCount: chunkIndex,
          totalAudioMs,
          firstAudioLatencyMs,
          failureKind: 'malformed_message',
          message: 'Sarvam TTS message exceeded safe payload limit.'
        })
        return
      }

      let parsed: Record<string, unknown>
      try {
        const json = JSON.parse(rawStr) as unknown
        if (!json || typeof json !== 'object' || Array.isArray(json)) {
          throw new Error('Malformed JSON frame.')
        }
        parsed = json as Record<string, unknown>
      } catch {
        cleanup({
          ok: false,
          status: 'error',
          chunkCount: chunkIndex,
          totalAudioMs,
          firstAudioLatencyMs,
          failureKind: 'malformed_message',
          message: 'Malformed JSON chunk from Sarvam Bulbul.'
        })
        return
      }

      const msgType = typeof parsed['type'] === 'string' ? parsed['type'] : ''
      const data =
        parsed['data'] && typeof parsed['data'] === 'object'
          ? (parsed['data'] as Record<string, unknown>)
          : parsed

      if (msgType === 'error' || typeof parsed['error'] === 'string') {
        const errMsg =
          typeof data['message'] === 'string'
            ? data['message']
            : typeof parsed['error'] === 'string'
              ? parsed['error']
              : 'Sarvam TTS error'
        const classified = classifyCloudFailure(errMsg)
        cleanup({
          ok: false,
          status: 'error',
          chunkCount: chunkIndex,
          totalAudioMs,
          firstAudioLatencyMs,
          failureKind: classified.kind,
          message: classified.message
        })
        return
      }

      if (msgType === 'audio') {
        const b64 = typeof data['audio'] === 'string' ? data['audio'] : ''
        if (!b64) {
          cleanup({
            ok: false,
            status: 'error',
            chunkCount: chunkIndex,
            totalAudioMs,
            firstAudioLatencyMs,
            failureKind: 'decode_error',
            message: 'Empty audio frame from Sarvam Bulbul.'
          })
          return
        }
        if (chunkIndex >= MAX_STREAM_CHUNKS) {
          cleanup({
            ok: true,
            status: 'ok',
            chunkCount: chunkIndex,
            totalAudioMs,
            firstAudioLatencyMs
          })
          return
        }

        const decodedBytes = stripWavHeaderIfPresent(Buffer.from(b64, 'base64'))
        const pcmConv = pcm16LeBytesToFloat32(decodedBytes, sampleRate)
        if (!pcmConv.ok) {
          cleanup({
            ok: false,
            status: 'error',
            chunkCount: chunkIndex,
            totalAudioMs,
            firstAudioLatencyMs,
            failureKind: 'decode_error',
            message: pcmConv.message
          })
          return
        }
        const validated = validateSynthesizedPcmChunk(pcmConv.samples, sampleRate, 1)
        if (!validated.ok) {
          cleanup({
            ok: false,
            status: 'error',
            chunkCount: chunkIndex,
            totalAudioMs,
            firstAudioLatencyMs,
            failureKind: 'decode_error',
            message: validated.message ?? 'Invalid synthesized cloud PCM chunk.'
          })
          return
        }

        if (cancelled || settled || options.signal?.aborted) {
          return
        }

        const tNow = nowMs()
        if (firstAudioLatencyMs === null) {
          firstAudioLatencyMs = Math.max(0, tNow - startedAtMs)
        }
        const synthesisMs = Math.max(0, tNow - lastChunkAtMs)
        lastChunkAtMs = tNow
        totalAudioMs += validated.durationMs

        const idx = chunkIndex
        chunkIndex += 1
        options.onChunk({
          sessionId: options.sessionId,
          chunkIndex: idx,
          sampleRate: validated.sampleRate,
          channels: 1,
          samples: validated.samples,
          durationMs: validated.durationMs,
          synthesisMs
        })
        return
      }

      if (msgType === 'event' && data['event_type'] === 'final') {
        cleanup({
          ok: chunkIndex > 0,
          status: chunkIndex > 0 ? 'ok' : 'empty',
          chunkCount: chunkIndex,
          totalAudioMs,
          firstAudioLatencyMs,
          ...(chunkIndex === 0 ? { message: 'Sarvam TTS completed without audio output.' } : {})
        })
      }
    }

    ws.onerror = (event): void => {
      if (cancelled || settled) return
      const errMsg =
        event && typeof event === 'object' && 'message' in event
          ? String((event as { message: unknown }).message)
          : 'Sarvam Bulbul WebSocket error.'
      const classified = classifyCloudFailure(errMsg)
      cleanup({
        ok: false,
        status: 'error',
        chunkCount: chunkIndex,
        totalAudioMs,
        firstAudioLatencyMs,
        failureKind: classified.kind,
        message: classified.message
      })
    }

    ws.onclose = (ev): void => {
      if (cancelled || settled) return
      if (ev.code === 1000 && chunkIndex > 0) {
        cleanup({
          ok: true,
          status: 'ok',
          chunkCount: chunkIndex,
          totalAudioMs,
          firstAudioLatencyMs
        })
        return
      }
      const classified = classifyCloudFailure('', ev.code)
      cleanup({
        ok: false,
        status: 'error',
        chunkCount: chunkIndex,
        totalAudioMs,
        firstAudioLatencyMs,
        failureKind: classified.kind,
        message: classified.message
      })
    }
  } catch (error) {
    const classified = classifyCloudFailure(
      error instanceof Error ? error.message : 'Unable to start Sarvam Bulbul stream.'
    )
    cleanup({
      ok: false,
      status: 'error',
      chunkCount: chunkIndex,
      totalAudioMs,
      firstAudioLatencyMs,
      failureKind: classified.kind,
      message: classified.message
    })
  }

  return { promise, cancel }
}
