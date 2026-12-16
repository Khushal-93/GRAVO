import { existsSync } from 'node:fs'
import { analyzeAudioSegment, type SegmentAudioMetrics } from './audioDiagnostics'
import {
  createSherpaWhisperProvider,
  type SpeechRecognitionProvider
} from './speechRecognitionProvider'
import { createVoiceActivityService, type VoiceActivityService } from './voiceActivityService'
import {
  VOICE_SAMPLE_RATE,
  type SttRuntimeState,
  type TranscriptionStatus,
  type VoiceEventType
} from '../../shared/voice'

type WorkerInboundMessage =
  | { type: 'init'; modelPath: string; sttModelDir?: string }
  | { type: 'start-session'; sessionId: string }
  | { type: 'audio-frame'; sessionId: string; samples: Float32Array }
  | { type: 'stop-session'; sessionId: string }
  | { type: 'shutdown' }

type WorkerOutboundMessage =
  | {
      type: 'ready'
      sttState: SttRuntimeState
      sttModelId: string
      sttMessage?: string
    }
  | { type: 'vad-error'; sessionId?: string; message: string }
  | {
      type: 'vad-event'
      sessionId: string
      eventType: VoiceEventType
      rmsLevel?: number
      sampleCount?: number
      message?: string
    }
  | {
      type: 'diagnostic'
      stage: string
      ok: boolean
      sessionId?: string
      frameCount?: number
      sampleCount?: number
      rmsLevel?: number
      durationMs?: number
      status?: string
      segmentMetrics?: SegmentAudioMetrics
      message?: string
    }
  | {
      type: 'stt-result'
      sessionId: string
      status: TranscriptionStatus
      text?: string
      durationMs: number
      audioDurationMs: number
      message?: string
    }

const port = process.parentPort

if (!port) {
  throw new Error('voiceWorker must run inside an Electron UtilityProcess.')
}

let vadService: VoiceActivityService | null = null
let sttProvider: SpeechRecognitionProvider | null = null
let activeSessionId: string | null = null
let transcribeAbort: AbortController | null = null
let workerFrameCount = 0

function post(msg: WorkerOutboundMessage): void {
  port.postMessage(msg)
}

function abortInFlightTranscription(): void {
  if (transcribeAbort) {
    transcribeAbort.abort()
    transcribeAbort = null
  }
}

async function runTranscription(sessionId: string, samples: Float32Array): Promise<void> {
  if (!sttProvider) {
    post({
      type: 'stt-result',
      sessionId,
      status: 'unavailable',
      durationMs: 0,
      audioDurationMs: Math.round((samples.length / VOICE_SAMPLE_RATE) * 1000),
      message: 'Local Whisper STT provider is not configured.'
    })
    return
  }

  abortInFlightTranscription()
  const controller = new AbortController()
  transcribeAbort = controller

  const result = await sttProvider.transcribe(samples, VOICE_SAMPLE_RATE, controller.signal)
  if (transcribeAbort === controller) {
    transcribeAbort = null
  }

  post({
    type: 'diagnostic',
    stage: 'whisper_decode_async',
    ok: result.status === 'ok',
    sessionId,
    sampleCount: samples.length,
    durationMs: result.durationMs,
    status: result.status,
    ...(result.message ? { message: result.message } : {})
  })

  if (controller.signal.aborted || activeSessionId !== sessionId) {
    return
  }

  post({
    type: 'stt-result',
    sessionId,
    status: result.status,
    ...(result.text ? { text: result.text } : {}),
    durationMs: result.durationMs,
    audioDurationMs: result.audioDurationMs,
    ...(result.message ? { message: result.message } : {})
  })
}

port.on('message', (event) => {
  const msg = event.data as WorkerInboundMessage | undefined
  if (!msg || typeof msg !== 'object') return

  if (msg.type === 'init') {
    void (async () => {
      try {
        if (!msg.modelPath || !existsSync(msg.modelPath)) {
          post({
            type: 'vad-error',
            message: 'Silero VAD model file (silero_vad.onnx) was not found.'
          })
          return
        }

        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const sherpa = require('sherpa-onnx-node') as typeof import('sherpa-onnx-node')
        vadService = createVoiceActivityService({
          modelPath: msg.modelPath,
          factory: {
            createVad: (config) => new sherpa.Vad(config, 30),
            createCircularBuffer: (capacity) => new sherpa.CircularBuffer(capacity)
          }
        })

        let sttState: SttRuntimeState = 'not_installed'
        let sttModelId = 'sherpa-onnx-whisper-base.en'
        let sttMessage: string | undefined

        if (msg.sttModelDir) {
          sttProvider = createSherpaWhisperProvider({
            modelDir: msg.sttModelDir,
            factory: {
              createRecognizerAsync: (config) => sherpa.OfflineRecognizer.createAsync(config)
            }
          })
          const initOutcome = await sttProvider.initialize()
          sttState = initOutcome.state
          sttModelId = initOutcome.modelId
          sttMessage = initOutcome.message
        }

        post({
          type: 'ready',
          sttState,
          sttModelId,
          ...(sttMessage ? { sttMessage } : {})
        })
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to initialize voice worker.'
        post({ type: 'vad-error', message })
      }
    })()
    return
  }

  if (msg.type === 'start-session') {
    if (!vadService) {
      post({
        type: 'vad-error',
        sessionId: msg.sessionId,
        message: 'VAD runtime is not initialized.'
      })
      return
    }
    abortInFlightTranscription()
    activeSessionId = msg.sessionId
    workerFrameCount = 0
    vadService.startSession()
    return
  }

  if (msg.type === 'audio-frame') {
    if (!vadService || !activeSessionId || msg.sessionId !== activeSessionId) {
      return
    }
    try {
      const samples =
        msg.samples instanceof Float32Array ? msg.samples : new Float32Array(msg.samples)
      workerFrameCount += 1
      const outcome = vadService.processFrame(samples)
      for (const ev of outcome.events) {
        if (ev.type === 'speech-start') {
          post({
            type: 'diagnostic',
            stage: 'vad_speech_start',
            ok: true,
            sessionId: activeSessionId,
            frameCount: workerFrameCount,
            rmsLevel: ev.rmsLevel
          })
        } else if (ev.type === 'speech-end') {
          const segmentMetrics =
            ev.completedSegment && ev.completedSegment.length > 0
              ? analyzeAudioSegment(ev.completedSegment, VOICE_SAMPLE_RATE)
              : undefined
          post({
            type: 'diagnostic',
            stage: 'vad_speech_end',
            ok: true,
            sessionId: activeSessionId,
            frameCount: workerFrameCount,
            sampleCount: ev.completedSegment?.length ?? ev.sampleCount ?? 0,
            ...(segmentMetrics ? { segmentMetrics } : {})
          })
        }

        post({
          type: 'vad-event',
          sessionId: activeSessionId,
          eventType: ev.type,
          rmsLevel: ev.rmsLevel,
          sampleCount: ev.sampleCount,
          message: ev.message
        })

        if (ev.type === 'speech-end') {
          const turnSessionId = activeSessionId
          if (ev.completedSegment && ev.completedSegment.length > 0) {
            void runTranscription(turnSessionId, ev.completedSegment)
          } else {
            post({
              type: 'stt-result',
              sessionId: turnSessionId,
              status: 'empty',
              durationMs: 0,
              audioDurationMs: 0,
              message: 'Captured speech segment was empty.'
            })
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'VAD frame processing failed.'
      post({ type: 'vad-error', sessionId: activeSessionId, message })
    }
    return
  }

  if (msg.type === 'stop-session') {
    if (activeSessionId === msg.sessionId) {
      activeSessionId = null
      abortInFlightTranscription()
      vadService?.stopSession()
    }
    return
  }

  if (msg.type === 'shutdown') {
    activeSessionId = null
    abortInFlightTranscription()
    vadService?.dispose()
    vadService = null
    sttProvider?.dispose()
    sttProvider = null
    process.exit(0)
  }
})
