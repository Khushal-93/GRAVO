import {
  TTS_DEFAULT_MODEL_ID,
  TTS_DEFAULT_SAMPLE_RATE,
  type TtsRuntimeState
} from '../../shared/voice'
import { createSherpaKokoroProvider, type SpeechSynthesisProvider } from './speechSynthesisProvider'

type TtsWorkerInboundMessage =
  | { type: 'init'; modelDir: string; customLexiconPath?: string | null; numThreads?: number }
  | {
      type: 'synthesize'
      sessionId: string
      requestId: string
      sentenceIndex: number
      text: string
      voiceId: number
      speed: number
    }
  | { type: 'cancel-session'; sessionId: string }
  | { type: 'shutdown' }

type TtsWorkerOutboundMessage =
  | {
      type: 'ready'
      ttsState: TtsRuntimeState
      modelId: string
      sampleRate: number
      message?: string
    }
  | {
      type: 'chunk'
      sessionId: string
      requestId: string
      sentenceIndex: number
      sampleRate: number
      channels: 1
      samples: Float32Array
      durationMs: number
      synthesisMs: number
    }
  | {
      type: 'synth-error'
      sessionId: string
      requestId: string
      sentenceIndex: number
      status: 'empty' | 'cancelled' | 'unavailable' | 'error'
      message?: string
    }
  | { type: 'tts-error'; sessionId?: string; message: string }

const port = process.parentPort

if (!port) {
  throw new Error('ttsWorker must run inside an Electron UtilityProcess.')
}

let ttsProvider: SpeechSynthesisProvider | null = null
let activeSessionId: string | null = null
let synthAbort: AbortController | null = null
let synthQueue: Promise<void> = Promise.resolve()

function post(msg: TtsWorkerOutboundMessage): void {
  port.postMessage(msg)
}

function abortActiveSynthesis(): void {
  if (synthAbort) {
    synthAbort.abort()
    synthAbort = null
  }
}

port.on('message', (event) => {
  const msg = event.data as TtsWorkerInboundMessage | undefined
  if (!msg || typeof msg !== 'object') {
    return
  }

  if (msg.type === 'init') {
    void (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const sherpa = require('sherpa-onnx-node') as typeof import('sherpa-onnx-node')
        ttsProvider = createSherpaKokoroProvider({
          modelDir: msg.modelDir,
          customLexiconPath: msg.customLexiconPath,
          ...(typeof msg.numThreads === 'number' ? { numThreads: msg.numThreads } : {}),
          factory: {
            createTtsAsync: (config) => sherpa.OfflineTts.createAsync(config)
          }
        })
        const outcome = await ttsProvider.initialize()
        post({
          type: 'ready',
          ttsState: outcome.state,
          modelId: outcome.modelId,
          sampleRate: outcome.sampleRate,
          ...(outcome.message ? { message: outcome.message } : {})
        })
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to initialize TTS worker runtime.'
        post({
          type: 'ready',
          ttsState: 'error',
          modelId: TTS_DEFAULT_MODEL_ID,
          sampleRate: TTS_DEFAULT_SAMPLE_RATE,
          message
        })
      }
    })()
    return
  }

  if (msg.type === 'cancel-session') {
    if (!activeSessionId || msg.sessionId === activeSessionId) {
      abortActiveSynthesis()
      activeSessionId = null
    }
    return
  }

  if (msg.type === 'synthesize') {
    if (!ttsProvider) {
      post({
        type: 'synth-error',
        sessionId: msg.sessionId,
        requestId: msg.requestId,
        sentenceIndex: msg.sentenceIndex,
        status: 'unavailable',
        message: 'TTS worker is not initialized.'
      })
      return
    }

    if (activeSessionId && activeSessionId !== msg.sessionId) {
      abortActiveSynthesis()
    }
    if (activeSessionId !== msg.sessionId || !synthAbort || synthAbort.signal.aborted) {
      activeSessionId = msg.sessionId
      synthAbort = new AbortController()
    }
    const sessionController = synthAbort

    synthQueue = synthQueue
      .then(async () => {
        if (sessionController.signal.aborted || activeSessionId !== msg.sessionId || !ttsProvider) {
          post({
            type: 'synth-error',
            sessionId: msg.sessionId,
            requestId: msg.requestId,
            sentenceIndex: msg.sentenceIndex,
            status: 'cancelled'
          })
          return
        }

        const result = await ttsProvider.synthesize(msg.text, {
          voiceId: msg.voiceId,
          speed: msg.speed,
          signal: sessionController.signal
        })

        if (result.status !== 'ok' || activeSessionId !== msg.sessionId) {
          post({
            type: 'synth-error',
            sessionId: msg.sessionId,
            requestId: msg.requestId,
            sentenceIndex: msg.sentenceIndex,
            status:
              activeSessionId !== msg.sessionId
                ? 'cancelled'
                : result.status === 'ok'
                  ? 'cancelled'
                  : result.status,
            ...(result.message ? { message: result.message } : {})
          })
          return
        }

        post({
          type: 'chunk',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          sentenceIndex: msg.sentenceIndex,
          sampleRate: result.sampleRate,
          channels: result.channels,
          samples: result.samples,
          durationMs: result.durationMs,
          synthesisMs: result.synthesisMs
        })
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : 'TTS worker synthesis error.'
        post({
          type: 'synth-error',
          sessionId: msg.sessionId,
          requestId: msg.requestId,
          sentenceIndex: msg.sentenceIndex,
          status: 'error',
          message
        })
      })
    return
  }

  if (msg.type === 'shutdown') {
    activeSessionId = null
    abortActiveSynthesis()
    ttsProvider?.dispose()
    ttsProvider = null
    process.exit(0)
  }
})
