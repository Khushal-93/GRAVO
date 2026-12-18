import { existsSync } from 'node:fs'
import { cpus } from 'node:os'
import {
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_DEFAULT_SPEED,
  TTS_DEFAULT_VOICE_ID,
  TTS_MAX_CHUNK_SAMPLES,
  TTS_MAX_SENTENCE_CHARS,
  TTS_MAX_SAMPLE_RATE,
  TTS_MAX_SPEED,
  TTS_MAX_VOICE_ID,
  TTS_MIN_SAMPLE_RATE,
  TTS_MIN_SPEED,
  TTS_MIN_VOICE_ID,
  type TtsRuntimeState
} from '../../shared/voice'
import {
  inspectTtsModelFiles,
  KOKORO_INT8_EN_MANIFEST,
  type TtsModelInspectionResult
} from './ttsModelManager'

export interface OfflineTtsLike {
  readonly sampleRate: number
  readonly numSpeakers: number
  generateAsync(request: {
    text: string
    sid: number
    speed: number
    enableExternalBuffer?: boolean
    onProgress?: (info: { samples: Float32Array; progress: number }) => number | boolean | void
  }): Promise<{ samples: Float32Array; sampleRate: number }>
}

export interface SherpaTtsFactory {
  createTtsAsync(config: {
    model: {
      kokoro: {
        model: string
        voices: string
        tokens: string
        lexicon: string
      }
      numThreads: number
      provider: string
      debug: boolean
    }
    maxNumSentences: number
  }): Promise<OfflineTtsLike>
}

export interface SpeechSynthesisInitOutcome {
  ok: boolean
  state: TtsRuntimeState
  modelId: string
  sampleRate: number
  numSpeakers: number
  numThreads: number
  warmUpMs?: number
  message?: string
}

export interface SpeechSynthesisResult {
  status: 'ok' | 'empty' | 'cancelled' | 'unavailable' | 'error'
  samples: Float32Array
  sampleRate: number
  channels: 1
  durationMs: number
  synthesisMs: number
  modelId: string
  message?: string
}

export interface SpeechSynthesisProvider {
  readonly id: 'sherpa-onnx-kokoro'
  readonly modelId: string
  initialize(): Promise<SpeechSynthesisInitOutcome>
  isReady(): boolean
  getState(): TtsRuntimeState
  getSampleRate(): number
  synthesize(
    text: string,
    options?: {
      voiceId?: number
      speed?: number
      signal?: AbortSignal
    }
  ): Promise<SpeechSynthesisResult>
  dispose(): void
}

export interface PcmValidationOutcome {
  ok: boolean
  samples: Float32Array
  sampleRate: number
  channels: 1
  durationMs: number
  message?: string
}

export function validateSynthesizedPcmChunk(
  rawSamples: unknown,
  sampleRate: unknown,
  channels: unknown = 1
): PcmValidationOutcome {
  if (channels !== 1) {
    return {
      ok: false,
      samples: new Float32Array(0),
      sampleRate: TTS_DEFAULT_SAMPLE_RATE,
      channels: 1,
      durationMs: 0,
      message: 'Synthesized audio must be single-channel mono PCM.'
    }
  }

  if (
    typeof sampleRate !== 'number' ||
    !Number.isInteger(sampleRate) ||
    sampleRate < TTS_MIN_SAMPLE_RATE ||
    sampleRate > TTS_MAX_SAMPLE_RATE
  ) {
    return {
      ok: false,
      samples: new Float32Array(0),
      sampleRate: TTS_DEFAULT_SAMPLE_RATE,
      channels: 1,
      durationMs: 0,
      message: 'Synthesized audio sample rate is out of bounds.'
    }
  }

  if (!(rawSamples instanceof Float32Array)) {
    return {
      ok: false,
      samples: new Float32Array(0),
      sampleRate,
      channels: 1,
      durationMs: 0,
      message: 'Synthesized PCM buffer must be a Float32Array.'
    }
  }

  if (rawSamples.length === 0) {
    return {
      ok: false,
      samples: new Float32Array(0),
      sampleRate,
      channels: 1,
      durationMs: 0,
      message: 'Synthesis returned empty audio samples.'
    }
  }

  const cappedLen = Math.min(rawSamples.length, TTS_MAX_CHUNK_SAMPLES)
  const sanitized = new Float32Array(cappedLen)
  for (let i = 0; i < cappedLen; i += 1) {
    const v = rawSamples[i]
    if (!Number.isFinite(v)) {
      return {
        ok: false,
        samples: new Float32Array(0),
        sampleRate,
        channels: 1,
        durationMs: 0,
        message: 'Synthesized audio contains non-finite PCM samples.'
      }
    }
    sanitized[i] = Math.max(-1, Math.min(1, v))
  }

  return {
    ok: true,
    samples: sanitized,
    sampleRate,
    channels: 1,
    durationMs: Math.round((sanitized.length / sampleRate) * 1000)
  }
}

export function clampVoiceId(voiceId: number | undefined, maxSpeakerId = TTS_MAX_VOICE_ID): number {
  if (typeof voiceId !== 'number' || !Number.isInteger(voiceId)) {
    return Math.min(TTS_DEFAULT_VOICE_ID, Math.max(TTS_MIN_VOICE_ID, maxSpeakerId))
  }
  return Math.max(TTS_MIN_VOICE_ID, Math.min(maxSpeakerId, voiceId))
}

export function clampSpeechSpeed(speed: number | undefined): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) {
    return TTS_DEFAULT_SPEED
  }
  return Number(Math.max(TTS_MIN_SPEED, Math.min(TTS_MAX_SPEED, speed)).toFixed(2))
}

export function resolveRecommendedTtsThreads(cpuCount = cpus().length): number {
  if (!Number.isFinite(cpuCount) || cpuCount <= 0) {
    return 4
  }
  // Empirically measured on Windows 11 x64 Kokoro INT8: 4 threads beats 6 under sustained thermal/UI load while staying responsive.
  return Math.max(2, Math.min(4, Math.floor(cpuCount)))
}

export function createSherpaKokoroProvider(deps: {
  modelDir: string
  customLexiconPath?: string | null
  factory: SherpaTtsFactory
  inspectModel?: (dir: string) => TtsModelInspectionResult
  numThreads?: number
  warmUpOnInit?: boolean
  nowMs?: () => number
}): SpeechSynthesisProvider {
  const inspectModel = deps.inspectModel ?? ((dir) => inspectTtsModelFiles(dir))
  const numThreads = deps.numThreads ?? resolveRecommendedTtsThreads()
  const warmUpOnInit = deps.warmUpOnInit ?? true
  const nowMs = deps.nowMs ?? (() => Date.now())

  let ttsEngine: OfflineTtsLike | null = null
  let initPromise: Promise<SpeechSynthesisInitOutcome> | null = null
  let currentState: TtsRuntimeState = 'not_installed'
  let sampleRate = KOKORO_INT8_EN_MANIFEST.sampleRate
  let numSpeakers = 11
  let disposed = false

  return {
    id: 'sherpa-onnx-kokoro',
    modelId: KOKORO_INT8_EN_MANIFEST.modelId,

    getState(): TtsRuntimeState {
      return currentState
    },

    getSampleRate(): number {
      return sampleRate
    },

    isReady(): boolean {
      return ttsEngine !== null && currentState === 'ready' && !disposed
    },

    async initialize(): Promise<SpeechSynthesisInitOutcome> {
      if (disposed) {
        return {
          ok: false,
          state: 'error',
          modelId: KOKORO_INT8_EN_MANIFEST.modelId,
          sampleRate,
          numSpeakers: 0,
          numThreads,
          message: 'TTS provider has been disposed.'
        }
      }

      if (ttsEngine && currentState === 'ready') {
        return {
          ok: true,
          state: 'ready',
          modelId: KOKORO_INT8_EN_MANIFEST.modelId,
          sampleRate,
          numSpeakers,
          numThreads
        }
      }

      if (initPromise) {
        return initPromise
      }

      initPromise = (async () => {
        currentState = 'initializing'
        try {
          const inspection = inspectModel(deps.modelDir)
          if (inspection.status !== 'installed' || !inspection.paths) {
            currentState = inspection.status === 'corrupt' ? 'corrupt' : 'not_installed'
            return {
              ok: false,
              state: currentState,
              modelId: inspection.modelId,
              sampleRate: inspection.sampleRate,
              numSpeakers: 0,
              numThreads,
              message: inspection.message ?? inspection.setupInstructions
            }
          }

          const customLexicon =
            deps.customLexiconPath && existsSync(deps.customLexiconPath)
              ? deps.customLexiconPath
              : null
          const combinedLexicon = customLexicon
            ? `${customLexicon},${inspection.paths.lexicon}`
            : inspection.paths.lexicon

          const instance = await deps.factory.createTtsAsync({
            model: {
              kokoro: {
                model: inspection.paths.model,
                voices: inspection.paths.voices,
                tokens: inspection.paths.tokens,
                lexicon: combinedLexicon
              },
              numThreads,
              provider: 'cpu',
              debug: false
            },
            maxNumSentences: 1
          })

          if (disposed) {
            currentState = 'error'
            return {
              ok: false,
              state: 'error',
              modelId: inspection.modelId,
              sampleRate,
              numSpeakers: 0,
              numThreads,
              message: 'TTS provider disposed during initialization.'
            }
          }

          let warmUpMs: number | undefined
          if (warmUpOnInit) {
            const warmStart = nowMs()
            try {
              // Silent warm-up allocates ONNX graph buffers ahead of the first spoken turn; output is discarded.
              await instance.generateAsync({
                text: 'Ready.',
                sid: TTS_DEFAULT_VOICE_ID,
                speed: TTS_DEFAULT_SPEED,
                enableExternalBuffer: false
              })
              warmUpMs = Math.max(0, nowMs() - warmStart)
            } catch {
              // Keep initialization resilient even if optional warmup fails.
            }
          }

          ttsEngine = instance
          sampleRate = instance.sampleRate || KOKORO_INT8_EN_MANIFEST.sampleRate
          numSpeakers = Math.max(1, instance.numSpeakers || 11)
          currentState = 'ready'
          return {
            ok: true,
            state: 'ready',
            modelId: inspection.modelId,
            sampleRate,
            numSpeakers,
            numThreads,
            ...(warmUpMs !== undefined ? { warmUpMs } : {})
          }
        } catch (error) {
          ttsEngine = null
          currentState = 'error'
          const message =
            error instanceof Error ? error.message : 'Failed to initialize Kokoro TTS runtime.'
          return {
            ok: false,
            state: 'error',
            modelId: KOKORO_INT8_EN_MANIFEST.modelId,
            sampleRate,
            numSpeakers: 0,
            numThreads,
            message
          }
        } finally {
          initPromise = null
        }
      })()

      return initPromise
    },

    async synthesize(
      text: string,
      options?: { voiceId?: number; speed?: number; signal?: AbortSignal }
    ): Promise<SpeechSynthesisResult> {
      const startedAt = nowMs()
      const modelId = KOKORO_INT8_EN_MANIFEST.modelId
      const signal = options?.signal

      if (signal?.aborted || disposed) {
        return {
          status: 'cancelled',
          samples: new Float32Array(0),
          sampleRate,
          channels: 1,
          durationMs: 0,
          synthesisMs: 0,
          modelId
        }
      }

      if (!ttsEngine || currentState !== 'ready') {
        return {
          status: 'unavailable',
          samples: new Float32Array(0),
          sampleRate,
          channels: 1,
          durationMs: 0,
          synthesisMs: 0,
          modelId,
          message: 'Local Kokoro TTS model is not ready.'
        }
      }

      const trimmed =
        typeof text === 'string' ? text.trim().slice(0, TTS_MAX_SENTENCE_CHARS * 2) : ''
      if (!trimmed) {
        return {
          status: 'empty',
          samples: new Float32Array(0),
          sampleRate,
          channels: 1,
          durationMs: 0,
          synthesisMs: 0,
          modelId,
          message: 'No speakable text in chunk.'
        }
      }

      const sid = clampVoiceId(options?.voiceId, Math.max(0, numSpeakers - 1))
      const speed = clampSpeechSpeed(options?.speed)

      try {
        const audio = await ttsEngine.generateAsync({
          text: trimmed,
          sid,
          speed,
          enableExternalBuffer: false,
          onProgress: () => (signal?.aborted || disposed ? 0 : 1)
        })

        if (signal?.aborted || disposed) {
          return {
            status: 'cancelled',
            samples: new Float32Array(0),
            sampleRate,
            channels: 1,
            durationMs: 0,
            synthesisMs: Math.max(0, nowMs() - startedAt),
            modelId
          }
        }

        const pcmCheck = validateSynthesizedPcmChunk(
          audio?.samples,
          audio?.sampleRate ?? sampleRate,
          1
        )
        if (!pcmCheck.ok) {
          return {
            status: 'error',
            samples: new Float32Array(0),
            sampleRate,
            channels: 1,
            durationMs: 0,
            synthesisMs: Math.max(0, nowMs() - startedAt),
            modelId,
            message: pcmCheck.message
          }
        }

        return {
          status: 'ok',
          samples: pcmCheck.samples,
          sampleRate: pcmCheck.sampleRate,
          channels: 1,
          durationMs: pcmCheck.durationMs,
          synthesisMs: Math.max(0, nowMs() - startedAt),
          modelId
        }
      } catch (error) {
        if (signal?.aborted || disposed) {
          return {
            status: 'cancelled',
            samples: new Float32Array(0),
            sampleRate,
            channels: 1,
            durationMs: 0,
            synthesisMs: Math.max(0, nowMs() - startedAt),
            modelId
          }
        }
        const message =
          error instanceof Error ? error.message : 'Local neural speech synthesis failed.'
        return {
          status: 'error',
          samples: new Float32Array(0),
          sampleRate,
          channels: 1,
          durationMs: 0,
          synthesisMs: Math.max(0, nowMs() - startedAt),
          modelId,
          message
        }
      }
    },

    dispose(): void {
      disposed = true
      ttsEngine = null
    }
  }
}
