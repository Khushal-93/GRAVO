import {
  VOICE_MAX_TRANSCRIPT_CHARS,
  VOICE_MAX_UTTERANCE_SEC,
  VOICE_SAMPLE_RATE,
  type SttRuntimeState,
  type TranscriptionStatus
} from '../../shared/voice'
import {
  inspectSttModelFiles,
  WHISPER_BASE_EN_MANIFEST,
  type SttModelInspectionResult
} from './sttModelManager'

export interface OfflineStreamLike {
  acceptWaveform(obj: { samples: Float32Array; sampleRate: number }): void
}

export interface OfflineRecognizerLike {
  createStream(): OfflineStreamLike
  decodeAsync(stream: OfflineStreamLike): Promise<{ text?: string }>
}

export interface SherpaAsrFactory {
  createRecognizerAsync(config: {
    featConfig: { sampleRate: number; featureDim: number }
    modelConfig: {
      whisper: {
        encoder: string
        decoder: string
        language: string
        task: string
      }
      tokens: string
      numThreads: number
      debug: boolean
      provider: string
    }
  }): Promise<OfflineRecognizerLike>
}

export interface SpeechRecognitionResult {
  status: TranscriptionStatus
  text: string
  durationMs: number
  audioDurationMs: number
  modelId: string
  message?: string
}

export interface SpeechRecognitionInitOutcome {
  ok: boolean
  state: SttRuntimeState
  modelId: string
  message?: string
}

export interface SpeechRecognitionProvider {
  readonly id: 'sherpa-onnx-whisper'
  readonly modelId: string
  initialize(): Promise<SpeechRecognitionInitOutcome>
  isReady(): boolean
  getState(): SttRuntimeState
  transcribe(
    samples: Float32Array,
    sampleRate: number,
    signal?: AbortSignal
  ): Promise<SpeechRecognitionResult>
  dispose(): void
}

const MIN_UTTERANCE_SAMPLES = Math.round(VOICE_SAMPLE_RATE * 0.1) // 100 ms minimum
const MAX_UTTERANCE_SAMPLES = VOICE_SAMPLE_RATE * VOICE_MAX_UTTERANCE_SEC
const WHISPER_NON_SPEECH_PATTERN = /^(?:\[[^\]]*\]|\([^)]*\)|[\s.,!?;:\-–—…'"`~_*]+)$/i

export function sanitizeTranscriptText(raw: string | undefined): string {
  if (typeof raw !== 'string') return ''
  let cleaned = raw
    .replace(/\[(?:BLANK_AUDIO|SILENCE|MUSIC|NOISE|INAUDIBLE|APPLAUSE|LAUGHTER)\]/gi, ' ')
    .replace(/\((?:silence|music|noise|inaudible|sighs?|coughing|background noise)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || WHISPER_NON_SPEECH_PATTERN.test(cleaned)) {
    return ''
  }

  if (cleaned.length > VOICE_MAX_TRANSCRIPT_CHARS) {
    cleaned = cleaned.slice(0, VOICE_MAX_TRANSCRIPT_CHARS).trim()
  }
  return cleaned
}

export function createSherpaWhisperProvider(deps: {
  modelDir: string
  factory: SherpaAsrFactory
  inspectModel?: (modelDir: string) => SttModelInspectionResult
  numThreads?: number
  nowMs?: () => number
}): SpeechRecognitionProvider {
  const inspectModel = deps.inspectModel ?? ((dir) => inspectSttModelFiles(dir))
  const numThreads = deps.numThreads ?? 2
  const nowMs = deps.nowMs ?? (() => Date.now())

  let recognizer: OfflineRecognizerLike | null = null
  let initPromise: Promise<SpeechRecognitionInitOutcome> | null = null
  let currentState: SttRuntimeState = 'not_installed'
  let disposed = false

  return {
    id: 'sherpa-onnx-whisper',
    modelId: WHISPER_BASE_EN_MANIFEST.modelId,

    getState(): SttRuntimeState {
      return currentState
    },

    isReady(): boolean {
      return recognizer !== null && currentState === 'ready' && !disposed
    },

    async initialize(): Promise<SpeechRecognitionInitOutcome> {
      if (disposed) {
        return {
          ok: false,
          state: 'error',
          modelId: WHISPER_BASE_EN_MANIFEST.modelId,
          message: 'Speech recognition provider has been disposed.'
        }
      }

      if (recognizer && currentState === 'ready') {
        return { ok: true, state: 'ready', modelId: WHISPER_BASE_EN_MANIFEST.modelId }
      }

      if (initPromise) {
        return initPromise
      }

      currentState = 'initializing'
      initPromise = (async () => {
        try {
          const inspection = inspectModel(deps.modelDir)
          if (inspection.status !== 'installed' || !inspection.paths) {
            currentState = inspection.status === 'corrupt' ? 'corrupt' : 'not_installed'
            return {
              ok: false,
              state: currentState,
              modelId: inspection.modelId,
              message: inspection.message
            }
          }

          const instance = await deps.factory.createRecognizerAsync({
            featConfig: { sampleRate: VOICE_SAMPLE_RATE, featureDim: 80 },
            modelConfig: {
              whisper: {
                encoder: inspection.paths.encoder,
                decoder: inspection.paths.decoder,
                language: WHISPER_BASE_EN_MANIFEST.language,
                task: 'transcribe'
              },
              tokens: inspection.paths.tokens,
              numThreads,
              debug: false,
              provider: 'cpu'
            }
          })

          if (disposed) {
            return {
              ok: false,
              state: 'error',
              modelId: inspection.modelId,
              message: 'Speech recognition provider was disposed during initialization.'
            }
          }

          recognizer = instance
          currentState = 'ready'
          return { ok: true, state: 'ready', modelId: inspection.modelId }
        } catch (error) {
          recognizer = null
          currentState = 'error'
          const message =
            error instanceof Error ? error.message : 'Failed to initialize local Whisper STT model.'
          return {
            ok: false,
            state: 'error',
            modelId: WHISPER_BASE_EN_MANIFEST.modelId,
            message
          }
        } finally {
          initPromise = null
        }
      })()

      return initPromise
    },

    async transcribe(
      samples: Float32Array,
      sampleRate: number,
      signal?: AbortSignal
    ): Promise<SpeechRecognitionResult> {
      const startMs = nowMs()
      const boundedSamples =
        samples.length > MAX_UTTERANCE_SAMPLES
          ? samples.subarray(0, MAX_UTTERANCE_SAMPLES)
          : samples
      const audioDurationMs =
        sampleRate > 0 ? Math.round((boundedSamples.length / sampleRate) * 1000) : 0

      if (signal?.aborted) {
        return {
          status: 'cancelled',
          text: '',
          durationMs: 0,
          audioDurationMs,
          modelId: WHISPER_BASE_EN_MANIFEST.modelId
        }
      }

      if (sampleRate !== VOICE_SAMPLE_RATE || boundedSamples.length < MIN_UTTERANCE_SAMPLES) {
        return {
          status: 'empty',
          text: '',
          durationMs: Math.max(0, nowMs() - startMs),
          audioDurationMs,
          modelId: WHISPER_BASE_EN_MANIFEST.modelId,
          message: 'Audio segment was too short or empty to transcribe.'
        }
      }

      if (!recognizer || currentState !== 'ready' || disposed) {
        const initRes = await this.initialize()
        if (!initRes.ok || !recognizer) {
          return {
            status: 'unavailable',
            text: '',
            durationMs: Math.max(0, nowMs() - startMs),
            audioDurationMs,
            modelId: WHISPER_BASE_EN_MANIFEST.modelId,
            message: initRes.message ?? 'Local Whisper STT recognizer is unavailable.'
          }
        }
      }

      if (signal?.aborted || disposed) {
        return {
          status: 'cancelled',
          text: '',
          durationMs: Math.max(0, nowMs() - startMs),
          audioDurationMs,
          modelId: WHISPER_BASE_EN_MANIFEST.modelId
        }
      }

      try {
        const stream = recognizer.createStream()
        stream.acceptWaveform({ samples: boundedSamples, sampleRate })
        const rawResult = await recognizer.decodeAsync(stream)

        if (signal?.aborted || disposed) {
          return {
            status: 'cancelled',
            text: '',
            durationMs: Math.max(0, nowMs() - startMs),
            audioDurationMs,
            modelId: WHISPER_BASE_EN_MANIFEST.modelId
          }
        }

        const text = sanitizeTranscriptText(rawResult?.text)
        const durationMs = Math.max(0, nowMs() - startMs)
        if (!text) {
          return {
            status: 'empty',
            text: '',
            durationMs,
            audioDurationMs,
            modelId: WHISPER_BASE_EN_MANIFEST.modelId,
            message: 'No intelligible speech was recognized.'
          }
        }

        return {
          status: 'ok',
          text,
          durationMs,
          audioDurationMs,
          modelId: WHISPER_BASE_EN_MANIFEST.modelId
        }
      } catch (error) {
        const durationMs = Math.max(0, nowMs() - startMs)
        const message =
          error instanceof Error ? error.message : 'Local Whisper transcription failed.'
        return {
          status: 'error',
          text: '',
          durationMs,
          audioDurationMs,
          modelId: WHISPER_BASE_EN_MANIFEST.modelId,
          message
        }
      }
    },

    dispose(): void {
      disposed = true
      recognizer = null
      initPromise = null
    }
  }
}
