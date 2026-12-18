import { randomUUID } from 'node:crypto'
import {
  VOICE_MAX_FRAMES_PER_SECOND,
  VOICE_MAX_TRANSCRIPT_CHARS,
  VOICE_SAMPLE_RATE,
  type ReportVoiceDeviceStatusRequest,
  type SelectVoiceDeviceRequest,
  type StartVoiceSessionRequest,
  type StartVoiceSessionResponse,
  type StopVoiceSessionRequest,
  type SttRuntimeState,
  type TranscriptionStatus,
  type VadRuntimeState,
  type VoiceEventType,
  type VoicePermissionState,
  type VoiceProcessingStage,
  type VoiceRuntimeStatus,
  type VoiceSessionMode,
  type VoiceSessionState,
  type VoiceStateChangedEvent,
  type VoiceTranscriptEvent,
  type VoiceVadEvent
} from '../../../shared/voice'
import type { IpcError, VoiceTurnCompletedEvent } from '../../../shared/ipc'
import {
  createSessionAudioDiagnostics,
  type SegmentAudioMetrics,
  type SessionAudioDiagnostics
} from '../../voice/audioDiagnostics'
import {
  buildSttSetupInstructions,
  inspectSttModelFiles,
  resolveDefaultSttModelDir,
  WHISPER_BASE_EN_MANIFEST
} from '../../voice/sttModelManager'
import type { SpeechProviderRegistry } from '../../voice/speechProviderRegistry'
import { openSarvamSttStream, type SarvamSttLiveSession } from '../../voice/sarvamSttAdapter'
import type { TranscriptCorrectionService } from '../../voice/transcriptCorrectionService'
import type { AppLogger } from '../logger'
import { validateAudioFramePacket } from '../validators'
import type { SendPromptServiceOutcome } from './conversationService'

function abbrevSessionId(sessionId: string | null | undefined): string {
  return sessionId ? sessionId.slice(0, 8) : 'none'
}

function measureRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    sumSq += samples[i] * samples[i]
  }
  return Number(Math.sqrt(sumSq / samples.length).toFixed(4))
}

export interface PortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  start(): void
  close(): void
}

export interface ChannelPairLike<TPort extends PortLike = PortLike> {
  port1: TPort
  port2: TPort
}

export interface VoiceWorkerLike {
  postMessage(message: unknown): void
  on(event: 'message', listener: (message: unknown) => void): void
  on(event: 'exit', listener: (code: number) => void): void
  kill(): void
}

export interface VoiceSessionManager {
  getStatus(): VoiceRuntimeStatus
  isMediaAccessAllowed(): boolean
  setTtsPlaybackActive(active: boolean): void
  cancelPendingTurn(): void
  startSession(
    req: StartVoiceSessionRequest,
    attachRendererPort: (port: PortLike, sessionId: string) => void
  ): Promise<{ ok: true; data: StartVoiceSessionResponse } | { ok: false; error: IpcError }>
  stopSession(req: StopVoiceSessionRequest): { ok: true; stopped: boolean }
  selectDevice(req: SelectVoiceDeviceRequest): VoiceRuntimeStatus
  reportDeviceStatus(req: ReportVoiceDeviceStatusRequest): VoiceRuntimeStatus
  handleIncomingAudioMessage(raw: unknown): boolean
  shutdown(): void
}

type WorkerInboundStatus =
  | {
      type: 'ready'
      sttState?: SttRuntimeState
      sttModelId?: string
      sttMessage?: string
    }
  | { type: 'vad-error'; sessionId?: string; message?: string }
  | {
      type: 'vad-event'
      sessionId?: string
      eventType?: VoiceEventType
      rmsLevel?: number
      sampleCount?: number
      bargeIn?: boolean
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
      sessionId?: string
      status?: TranscriptionStatus
      text?: string
      durationMs?: number
      audioDurationMs?: number
      message?: string
    }

export function createVoiceSessionManager(deps: {
  logger: AppLogger
  modelPath: string | null
  sttModelDir?: string
  inspectSttModel?: (dir: string) => {
    status: 'installed' | 'not_installed' | 'corrupt'
    message?: string
  }
  spawnWorker: () => VoiceWorkerLike
  createChannel: () => ChannelPairLike
  emitStateChanged: (event: VoiceStateChangedEvent) => void
  emitVadEvent: (event: VoiceVadEvent) => void
  emitTranscript?: (event: VoiceTranscriptEvent) => void
  emitTurnCompleted?: (event: VoiceTurnCompletedEvent) => void
  onBargeInDetected?: (sessionId: string) => void
  onTranscriptSubmit?: (
    prompt: string,
    options?: { signal?: AbortSignal; turnId?: string }
  ) => Promise<SendPromptServiceOutcome>
  speechProviderRegistry?: SpeechProviderRegistry
  transcriptCorrectionService?: TranscriptCorrectionService
  openCloudSttStream?: typeof openSarvamSttStream
  nowMs?: () => number
}): VoiceSessionManager {
  const nowMs = deps.nowMs ?? (() => Date.now())
  const sttModelDir = deps.sttModelDir ?? resolveDefaultSttModelDir()
  const sttModelId = WHISPER_BASE_EN_MANIFEST.modelId
  const sttSetupInstructions = buildSttSetupInstructions(sttModelDir)

  const initialSttCheck = deps.inspectSttModel
    ? deps.inspectSttModel(sttModelDir)
    : inspectSttModelFiles(sttModelDir, { verifyHashes: false })

  let worker: VoiceWorkerLike | null = null
  let workerReadyPromise: Promise<boolean> | null = null
  let vadState: VadRuntimeState = deps.modelPath ? 'uninitialized' : 'error'
  let sttState: SttRuntimeState =
    initialSttCheck.status === 'installed'
      ? 'initializing'
      : initialSttCheck.status === 'corrupt'
        ? 'corrupt'
        : 'not_installed'
  let vadErrorMessage: string | undefined = deps.modelPath
    ? undefined
    : 'Silero VAD model file (silero_vad.onnx) was not found.'
  let sttErrorMessage: string | undefined = initialSttCheck.message

  let activeSessionId: string | null = null
  let activeState: VoiceSessionState = 'idle'
  let activeMode: VoiceSessionMode = 'standard'
  let ttsPlaybackActive = false
  let turnAbortController: AbortController | null = null
  let processingStage: VoiceProcessingStage = null
  let sessionUseCloudStt = false
  let sessionAllowLocalFallback = true
  let sessionSttSubmitted = false
  let cloudSpeechStarted = false
  let cloudPreSpeechRing: Float32Array[] = []
  let cloudSttStream: SarvamSttLiveSession | null = null
  let activeMainPort: PortLike | null = null
  let permissionState: VoicePermissionState = 'prompt'
  let micAvailable = true
  let selectedDeviceId = 'default'
  let selectedDeviceLabel = 'System Default Microphone'
  let lastErrorMessage: string | undefined

  let rateWindowStartMs = 0
  let rateWindowFrameCount = 0
  let droppedFramesInWindow = 0
  let sessionStartedAtMs = 0
  let sessionRxFrames = 0
  let sessionForwardedFrames = 0
  let sessionDiagnostics: SessionAudioDiagnostics | null = null

  function emitState(): void {
    deps.emitStateChanged({
      sessionId: activeSessionId,
      state: activeState,
      processingStage,
      mode: activeMode,
      micActive: activeSessionId !== null && activeState === 'listening',
      ...(lastErrorMessage ? { errorMessage: lastErrorMessage } : {})
    })
  }

  function releaseActivePort(): void {
    if (activeMainPort) {
      try {
        activeMainPort.close()
      } catch {
        // Ignore already-closed ports.
      }
      activeMainPort = null
    }
  }

  function resetRateLimiter(): void {
    rateWindowStartMs = nowMs()
    rateWindowFrameCount = 0
    droppedFramesInWindow = 0
  }

  function abortPendingConversationTurn(): void {
    if (turnAbortController) {
      turnAbortController.abort()
      turnAbortController = null
    }
  }

  function releaseCloudStt(): void {
    if (cloudSttStream) {
      try {
        cloudSttStream.cancel()
      } catch {
        // Ignore cancel cleanup failures.
      }
      cloudSttStream = null
    }
    cloudSpeechStarted = false
    cloudPreSpeechRing = []
  }

  function terminateSessionInternal(nextState: VoiceSessionState, errorMsg?: string): void {
    const prevSessionId = activeSessionId
    activeSessionId = null
    activeState = nextState
    activeMode = 'standard'
    processingStage = null
    lastErrorMessage = errorMsg
    sessionUseCloudStt = false
    sessionSttSubmitted = false
    releaseCloudStt()
    abortPendingConversationTurn()
    releaseActivePort()
    resetRateLimiter()
    if (prevSessionId && sessionDiagnostics) {
      deps.logger.info('voice', 'Session audio quality summary', {
        stage: 'session_audio_summary',
        ok: nextState !== 'error',
        sid: abbrevSessionId(prevSessionId),
        ...sessionDiagnostics.getSummary(nowMs())
      })
    }
    sessionDiagnostics = null
    sessionRxFrames = 0
    sessionForwardedFrames = 0

    if (prevSessionId && worker) {
      try {
        worker.postMessage({ type: 'stop-session', sessionId: prevSessionId })
      } catch {
        // Ignore if worker already exited.
      }
    }
    emitState()
  }

  async function handleSttResult(
    msg: Extract<WorkerInboundStatus, { type: 'stt-result' }>
  ): Promise<void> {
    const sid = msg.sessionId
    if (!sid || sid !== activeSessionId) {
      return
    }

    const status = msg.status ?? 'error'
    deps.logger.info('voice', 'Stage stt_result_rx', {
      stage: 'stt_result_rx',
      ok: status === 'ok',
      sid: abbrevSessionId(sid),
      status,
      durationMs: msg.durationMs ?? 0,
      sampleDurationMs: msg.audioDurationMs ?? 0,
      charCount: typeof msg.text === 'string' ? msg.text.trim().length : 0,
      elapsedMs: Math.max(0, nowMs() - sessionStartedAtMs)
    })

    if (status === 'cancelled' || status === 'partial') {
      return
    }

    if (sessionSttSubmitted) {
      return
    }
    sessionSttSubmitted = true

    if (status === 'empty') {
      const message = msg.message ?? 'No clear speech recognized. Click microphone to try again.'
      deps.emitTranscript?.({
        sessionId: sid,
        status: 'empty',
        durationMs: msg.durationMs,
        audioDurationMs: msg.audioDurationMs,
        message
      })
      terminateSessionInternal('idle')
      return
    }

    if (status === 'unavailable' || status === 'error') {
      const message = msg.message ?? 'Local speech-to-text transcription failed.'
      deps.emitTranscript?.({
        sessionId: sid,
        status,
        durationMs: msg.durationMs,
        audioDurationMs: msg.audioDurationMs,
        message
      })
      terminateSessionInternal('error', message)
      return
    }

    const rawTranscript =
      typeof msg.text === 'string' ? msg.text.trim().slice(0, VOICE_MAX_TRANSCRIPT_CHARS) : ''
    if (!rawTranscript) {
      deps.emitTranscript?.({
        sessionId: sid,
        status: 'empty',
        durationMs: msg.durationMs,
        audioDurationMs: msg.audioDurationMs,
        message: 'No clear speech recognized. Click microphone to try again.'
      })
      terminateSessionInternal('idle')
      return
    }

    activeState = 'processing'
    processingStage = 'thinking'
    emitState()

    abortPendingConversationTurn()
    const turnController = new AbortController()
    turnAbortController = turnController

    let finalTranscript = rawTranscript
    if (deps.transcriptCorrectionService) {
      try {
        const correctionResult = await deps.transcriptCorrectionService.correctTranscript(
          rawTranscript,
          {
            signal: turnController.signal,
            sessionId: sid
          }
        )
        if (activeSessionId !== sid || turnController.signal.aborted) {
          deps.logger.warn('voice', 'Discarded stale transcript correction result', {
            stage: 'transcript_correction',
            ok: false,
            sid: abbrevSessionId(sid)
          })
          return
        }
        if (correctionResult.finalTranscript.trim().length > 0) {
          finalTranscript = correctionResult.finalTranscript
        }
      } catch {
        // Fallback safely to rawTranscript if correction throws unexpectedly.
        if (activeSessionId !== sid || turnController.signal.aborted) {
          return
        }
      }
    }

    deps.emitTranscript?.({
      sessionId: sid,
      status: 'ok',
      text: finalTranscript,
      durationMs: msg.durationMs,
      audioDurationMs: msg.audioDurationMs
    })

    if (!deps.onTranscriptSubmit) {
      terminateSessionInternal('idle')
      return
    }

    try {
      const submitStartMs = nowMs()
      const outcome = await deps.onTranscriptSubmit(finalTranscript, {
        signal: turnController.signal,
        turnId: sid
      })
      // Stale-session protection: user may have stopped or started a new session while awaiting LLM.
      if (activeSessionId !== sid || turnController.signal.aborted) {
        deps.logger.warn('voice', 'Discarded stale conversation outcome', {
          stage: 'conversation_submit',
          ok: false,
          sid: abbrevSessionId(sid)
        })
        return
      }

      deps.logger.info('voice', 'Stage conversation_submit', {
        stage: 'conversation_submit',
        ok: outcome.ok,
        sid: abbrevSessionId(sid),
        elapsedMs: Math.max(0, nowMs() - submitStartMs),
        ...(outcome.ok ? { providerId: outcome.data.providerId } : { code: outcome.error.code })
      })

      if (outcome.ok) {
        deps.emitTurnCompleted?.({
          sessionId: sid,
          ok: true,
          response: outcome.data
        })
        terminateSessionInternal('idle')
      } else {
        deps.emitTurnCompleted?.({
          sessionId: sid,
          ok: false,
          error: outcome.error
        })
        terminateSessionInternal('error', outcome.error.message)
      }
    } catch (error) {
      if (activeSessionId !== sid) {
        return
      }
      const message =
        error instanceof Error ? error.message : 'Failed to process recognized voice prompt.'
      deps.emitTurnCompleted?.({
        sessionId: sid,
        ok: false,
        error: { code: 'INTERNAL_ERROR', service: 'voice', message }
      })
      terminateSessionInternal('error', message)
    }
  }

  function ensureWorkerReady(): Promise<boolean> {
    if (!deps.modelPath) {
      vadState = 'error'
      vadErrorMessage = 'Silero VAD model file (silero_vad.onnx) was not found.'
      return Promise.resolve(false)
    }

    if (worker && vadState === 'ready') {
      return Promise.resolve(true)
    }
    if (workerReadyPromise) {
      return workerReadyPromise
    }

    vadState = 'initializing'
    vadErrorMessage = undefined

    workerReadyPromise = new Promise<boolean>((resolve) => {
      let settled = false
      const settle = (ok: boolean): void => {
        if (settled) return
        settled = true
        workerReadyPromise = null
        resolve(ok)
      }

      try {
        const child = deps.spawnWorker()
        worker = child

        const timer = setTimeout(() => {
          vadState = 'error'
          vadErrorMessage = 'Voice worker initialization timed out.'
          deps.logger.error('voice', vadErrorMessage)
          settle(false)
        }, 15_000)

        child.on('message', (raw) => {
          const msg = raw as WorkerInboundStatus | undefined
          if (!msg || typeof msg !== 'object') return

          if (msg.type === 'ready') {
            clearTimeout(timer)
            vadState = 'ready'
            vadErrorMessage = undefined
            if (msg.sttState) {
              sttState = msg.sttState
              sttErrorMessage = msg.sttMessage
            }
            deps.logger.info('voice', 'Voice VAD/STT worker initialized', { sttState })
            settle(true)
            return
          }

          if (msg.type === 'vad-error') {
            clearTimeout(timer)
            const errMsg = msg.message ?? 'Silero VAD runtime error.'
            vadState = 'error'
            vadErrorMessage = errMsg
            deps.logger.error('voice', 'Voice worker reported error', { reason: errMsg })

            if (activeSessionId && (!msg.sessionId || msg.sessionId === activeSessionId)) {
              const failedSession = activeSessionId
              terminateSessionInternal('error', errMsg)
              deps.emitVadEvent({
                sessionId: failedSession,
                type: 'vad-error',
                message: errMsg
              })
            }
            settle(false)
            return
          }

          if (msg.type === 'diagnostic') {
            deps.logger.debug('voice', `Worker stage ${msg.stage}`, {
              stage: msg.stage,
              ok: msg.ok,
              sid: abbrevSessionId(msg.sessionId),
              ...(msg.frameCount !== undefined ? { frameCount: msg.frameCount } : {}),
              ...(msg.sampleCount !== undefined ? { sampleCount: msg.sampleCount } : {}),
              ...(msg.rmsLevel !== undefined ? { rmsLevel: msg.rmsLevel } : {}),
              ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
              ...(msg.status !== undefined ? { status: msg.status } : {}),
              ...(msg.segmentMetrics ? { segmentMetrics: msg.segmentMetrics } : {}),
              ...(msg.message ? { reason: msg.message } : {})
            })
            return
          }

          if (msg.type === 'stt-result') {
            void handleSttResult(msg)
            return
          }

          if (
            msg.type === 'vad-event' &&
            msg.sessionId &&
            msg.sessionId === activeSessionId &&
            msg.eventType
          ) {
            if (msg.eventType === 'speech-end') {
              // End capture on utterance completion so mic turns off while transcribing/thinking.
              sessionDiagnostics?.recordVadSpeechEnd(nowMs() - sessionStartedAtMs, msg.sampleCount)
              releaseActivePort()
              activeState = 'processing'
              processingStage = 'transcribing'
              emitState()

              if (sessionUseCloudStt) {
                const sid = msg.sessionId
                const activeStream = cloudSttStream
                cloudSttStream = null
                cloudSpeechStarted = false
                cloudPreSpeechRing = []
                if (!activeStream) {
                  void handleSttResult({
                    type: 'stt-result',
                    sessionId: sid,
                    status: 'empty',
                    durationMs: 0,
                    audioDurationMs: 0,
                    message: 'No clear speech captured for Sarvam Saaras.'
                  })
                } else {
                  void activeStream.flushAndComplete().then((cloudOutcome) => {
                    if (activeSessionId !== sid) return
                    if (cloudOutcome.status === 'error') {
                      if (sessionAllowLocalFallback && sttState === 'ready' && worker) {
                        deps.logger.warn(
                          'voice',
                          'Sarvam Saaras failed; falling back to local Whisper as permitted',
                          { sid: abbrevSessionId(sid), failureKind: cloudOutcome.failureKind }
                        )
                        worker.postMessage({ type: 'transcribe-segment', sessionId: sid })
                        return
                      }
                      void handleSttResult({
                        type: 'stt-result',
                        sessionId: sid,
                        status: 'error',
                        durationMs: cloudOutcome.durationMs,
                        audioDurationMs: cloudOutcome.audioDurationMs,
                        message: cloudOutcome.message
                      })
                      return
                    }
                    void handleSttResult({
                      type: 'stt-result',
                      sessionId: sid,
                      status: cloudOutcome.status,
                      text: cloudOutcome.text,
                      durationMs: cloudOutcome.durationMs,
                      audioDurationMs: cloudOutcome.audioDurationMs,
                      message: cloudOutcome.message
                    })
                  })
                }
              }
            } else if (msg.eventType === 'speech-start') {
              const triggeredBargeIn = activeMode === 'barge_in' || Boolean(msg.bargeIn)
              if (triggeredBargeIn) {
                activeMode = 'standard'
                ttsPlaybackActive = false
                deps.logger.info('voice', 'Stage barge_in_triggered', {
                  stage: 'barge_in_triggered',
                  ok: true,
                  sid: abbrevSessionId(msg.sessionId),
                  elapsedMs: Math.max(0, nowMs() - sessionStartedAtMs)
                })
                deps.onBargeInDetected?.(msg.sessionId)
              }
              if (sessionUseCloudStt && !cloudSpeechStarted) {
                const registry = deps.speechProviderRegistry
                const policy = registry?.evaluatePolicy()
                const cloudSettings = registry?.getSettings()
                const apiKey = registry?.getSarvamApiKey()
                if (policy?.stt.cloudUploadPermitted && apiKey) {
                  cloudSpeechStarted = true
                  const sid = msg.sessionId
                  const openStreamFn = deps.openCloudSttStream ?? openSarvamSttStream
                  cloudSttStream = openStreamFn({
                    sessionId: sid,
                    apiKey,
                    cloudUploadPermitted: true,
                    sampleRate: VOICE_SAMPLE_RATE,
                    languageCode: cloudSettings?.sarvamLanguageCode,
                    mode: cloudSettings?.sarvamSttMode,
                    keyterms: cloudSettings?.sarvamKeyterms,
                    onPartialTranscript: (partialText) => {
                      if (activeSessionId === sid && !sessionSttSubmitted) {
                        deps.emitTranscript?.({
                          sessionId: sid,
                          status: 'partial',
                          text: partialText
                        })
                      }
                    }
                  })
                  for (const buffered of cloudPreSpeechRing) {
                    cloudSttStream.sendAudioFrame(buffered)
                  }
                  cloudPreSpeechRing = []
                }
              }
              sessionDiagnostics?.recordVadSpeechStart(nowMs() - sessionStartedAtMs)
              activeState = 'listening'
              processingStage = null
              emitState()
            } else if (msg.eventType === 'silence') {
              const sid = activeSessionId
              deps.emitVadEvent({
                sessionId: sid,
                type: 'silence',
                message: msg.message ?? 'No speech detected within 8 seconds.'
              })
              terminateSessionInternal('idle')
              return
            }

            deps.emitVadEvent({
              sessionId: msg.sessionId,
              type: msg.eventType,
              ...(msg.rmsLevel !== undefined ? { rmsLevel: msg.rmsLevel } : {}),
              ...(msg.sampleCount !== undefined ? { sampleCount: msg.sampleCount } : {}),
              ...(msg.bargeIn ? { bargeIn: true } : {}),
              ...(msg.message ? { message: msg.message } : {})
            })
          }
        })

        child.on('exit', (code) => {
          clearTimeout(timer)
          if (worker === child) {
            worker = null
          }
          if (code !== 0) {
            vadState = 'error'
            vadErrorMessage = `Voice worker exited unexpectedly (code ${code}).`
            deps.logger.error('voice', 'Voice worker crashed', { exitCode: code })
            if (activeSessionId) {
              const sid = activeSessionId
              terminateSessionInternal('error', vadErrorMessage)
              deps.emitVadEvent({
                sessionId: sid,
                type: 'vad-error',
                message: vadErrorMessage
              })
            }
            settle(false)
          } else {
            settle(false)
          }
        })

        child.postMessage({
          type: 'init',
          modelPath: deps.modelPath,
          sttModelDir
        })
      } catch (error) {
        vadState = 'error'
        vadErrorMessage = error instanceof Error ? error.message : 'Failed to spawn voice worker.'
        deps.logger.error('voice', 'Failed to spawn voice worker', { error })
        settle(false)
      }
    })

    return workerReadyPromise
  }

  function handleIncomingAudioMessage(raw: unknown): boolean {
    if (activeState !== 'listening') {
      return false
    }

    const check = validateAudioFramePacket(raw, activeSessionId)
    if (!check.ok) {
      deps.logger.warn('voice', 'Stage main_port_rx rejected frame', {
        stage: 'main_port_rx',
        ok: false,
        sid: abbrevSessionId(activeSessionId),
        reason: check.message
      })
      return false
    }

    sessionDiagnostics?.recordFrame(check.value.samples, check.value)
    sessionRxFrames += 1
    if (sessionRxFrames === 1 || sessionRxFrames % 25 === 0) {
      deps.logger.debug('voice', 'Stage main_port_rx', {
        stage: 'main_port_rx',
        ok: true,
        sid: abbrevSessionId(check.value.sessionId),
        frameCount: sessionRxFrames,
        sampleCount: check.value.samples.length,
        sampleRate: check.value.sampleRate,
        ...(check.value.sourceSampleRate !== undefined
          ? { sourceSampleRate: check.value.sourceSampleRate }
          : {}),
        ...(check.value.deviceTrackSampleRate !== undefined
          ? { deviceTrackSampleRate: check.value.deviceTrackSampleRate }
          : {}),
        ...(check.value.inputRms !== undefined ? { inputRms: check.value.inputRms } : {}),
        rmsLevel: measureRms(check.value.samples),
        ...(check.value.resamplingLatencyMs !== undefined
          ? { resamplingLatencyMs: check.value.resamplingLatencyMs }
          : {}),
        elapsedMs: Math.max(0, nowMs() - sessionStartedAtMs)
      })
    }

    const currentMs = nowMs()
    if (currentMs - rateWindowStartMs >= 1000) {
      rateWindowStartMs = currentMs
      rateWindowFrameCount = 0
      droppedFramesInWindow = 0
    }
    rateWindowFrameCount += 1
    if (rateWindowFrameCount > VOICE_MAX_FRAMES_PER_SECOND) {
      droppedFramesInWindow += 1
      sessionDiagnostics?.recordDroppedFrame()
      if (droppedFramesInWindow === 1) {
        deps.logger.warn('voice', 'Rate-limited incoming audio frames', {
          stage: 'main_to_worker_forward',
          ok: false,
          sid: abbrevSessionId(activeSessionId),
          limitPerSec: VOICE_MAX_FRAMES_PER_SECOND
        })
      }
      return false
    }

    if (!worker || vadState !== 'ready') {
      deps.logger.warn('voice', 'Stage main_to_worker_forward worker unavailable', {
        stage: 'main_to_worker_forward',
        ok: false,
        sid: abbrevSessionId(activeSessionId),
        vadState
      })
      return false
    }

    worker.postMessage({
      type: 'audio-frame',
      sessionId: check.value.sessionId,
      samples: check.value.samples
    })
    if (sessionUseCloudStt) {
      if (cloudSpeechStarted && cloudSttStream) {
        cloudSttStream.sendAudioFrame(check.value.samples)
      } else {
        cloudPreSpeechRing.push(new Float32Array(check.value.samples))
        if (cloudPreSpeechRing.length > 16) {
          cloudPreSpeechRing.shift()
        }
      }
    }
    sessionForwardedFrames += 1
    if (sessionForwardedFrames === 1 || sessionForwardedFrames % 25 === 0) {
      deps.logger.debug('voice', 'Stage main_to_worker_forward', {
        stage: 'main_to_worker_forward',
        ok: true,
        sid: abbrevSessionId(check.value.sessionId),
        frameCount: sessionForwardedFrames,
        sampleCount: check.value.samples.length
      })
    }
    return true
  }

  return {
    getStatus(): VoiceRuntimeStatus {
      return {
        available: vadState !== 'error' && deps.modelPath !== null,
        vadState,
        vadModelReady: vadState === 'ready',
        sttState,
        sttModelId,
        sttModelDir,
        ...(sttState !== 'ready' ? { sttSetupInstructions } : {}),
        permissionState,
        activeState,
        processingStage,
        mode: activeMode,
        activeSessionId,
        selectedDeviceId,
        selectedDeviceLabel,
        micAvailable,
        micActive: activeSessionId !== null && activeState === 'listening',
        ...((lastErrorMessage ?? vadErrorMessage ?? sttErrorMessage)
          ? { errorMessage: lastErrorMessage ?? vadErrorMessage ?? sttErrorMessage }
          : {})
      }
    },

    isMediaAccessAllowed(): boolean {
      return activeSessionId !== null && activeState === 'listening'
    },

    setTtsPlaybackActive(active: boolean): void {
      if (ttsPlaybackActive === active) {
        return
      }
      ttsPlaybackActive = active
      if (worker && vadState === 'ready' && activeSessionId && activeState === 'listening') {
        try {
          worker.postMessage({ type: 'set-barge-in-tts-state', ttsActive: active })
        } catch {
          // Ignore worker state sync failures.
        }
      }
    },

    cancelPendingTurn(): void {
      if (activeSessionId && activeState === 'processing') {
        terminateSessionInternal('idle')
      } else {
        abortPendingConversationTurn()
      }
    },

    async startSession(req, attachRendererPort) {
      if (activeSessionId) {
        terminateSessionInternal('idle')
      }

      if (req.deviceId) {
        selectedDeviceId = req.deviceId
      }

      const requestedMode: VoiceSessionMode = req.mode ?? 'standard'
      const suppressSilence = req.ttsActive ?? (requestedMode === 'barge_in' && ttsPlaybackActive)

      const registryPolicy = deps.speechProviderRegistry?.evaluatePolicy()
      const registrySettings = deps.speechProviderRegistry?.getSettings()
      if (
        registryPolicy &&
        registryPolicy.stt.requestedProvider === 'cloud-sarvam-saaras' &&
        !registryPolicy.stt.cloudUploadPermitted &&
        !registrySettings?.allowCloudToLocalFallback
      ) {
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'voice',
            message:
              registryPolicy.stt.blockedReason ??
              'Sarvam Saaras STT is selected without required consent or API key.'
          }
        }
      }

      const useCloudForSession = Boolean(
        registryPolicy?.stt.effectiveProvider === 'cloud-sarvam-saaras' &&
        registryPolicy.stt.cloudUploadPermitted &&
        deps.speechProviderRegistry?.getSarvamApiKey()
      )

      const sessionId = randomUUID()
      sessionStartedAtMs = nowMs()
      sessionDiagnostics = createSessionAudioDiagnostics(sessionStartedAtMs)
      sessionRxFrames = 0
      sessionForwardedFrames = 0
      activeSessionId = sessionId
      activeState = 'listening'
      activeMode = requestedMode
      ttsPlaybackActive = suppressSilence
      sessionUseCloudStt = useCloudForSession
      sessionAllowLocalFallback = registrySettings?.allowCloudToLocalFallback ?? true
      sessionSttSubmitted = false
      cloudSpeechStarted = false
      cloudPreSpeechRing = []
      processingStage = null
      lastErrorMessage = undefined
      resetRateLimiter()

      const ready = await ensureWorkerReady()
      if (!ready || !worker) {
        terminateSessionInternal('error', vadErrorMessage ?? 'Voice runtime is unavailable.')
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'voice',
            message: vadErrorMessage ?? 'Voice runtime is unavailable.'
          }
        }
      }

      if (!useCloudForSession && sttState !== 'ready') {
        const msg =
          sttErrorMessage ?? `Local STT model (${sttModelId}) is not ready. ${sttSetupInstructions}`
        terminateSessionInternal('error', msg)
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'voice',
            message: msg
          }
        }
      }

      if (activeSessionId !== sessionId) {
        return {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            service: 'voice',
            message: 'Voice session was cancelled during startup.'
          }
        }
      }

      const channel = deps.createChannel()
      activeMainPort = channel.port1
      activeMainPort.on('message', (event) => {
        handleIncomingAudioMessage(event.data)
      })
      activeMainPort.start()

      worker.postMessage({
        type: 'start-session',
        sessionId,
        mode: requestedMode,
        ttsActive: suppressSilence,
        skipLocalStt: useCloudForSession
      })
      attachRendererPort(channel.port2, sessionId)
      emitState()

      deps.logger.info('voice', 'Stage voice_session_create', {
        stage: 'voice_session_create',
        ok: true,
        sid: abbrevSessionId(sessionId),
        mode: requestedMode,
        sampleRate: VOICE_SAMPLE_RATE,
        elapsedMs: Math.max(0, nowMs() - sessionStartedAtMs)
      })

      return {
        ok: true,
        data: {
          sessionId,
          sampleRate: VOICE_SAMPLE_RATE,
          frameSamples: 512,
          state: 'listening',
          mode: requestedMode
        }
      }
    },

    stopSession(req) {
      if (!activeSessionId || activeSessionId !== req.sessionId) {
        return { ok: true, stopped: false }
      }
      const nextState: VoiceSessionState =
        req.reason === 'device_disconnected' || req.reason === 'capture_error' ? 'error' : 'idle'
      const errMsg =
        req.reason === 'device_disconnected'
          ? 'Microphone disconnected.'
          : req.reason === 'capture_error'
            ? 'Microphone capture failed.'
            : undefined

      deps.logger.info('voice', 'Voice session stopped', {
        sessionId: req.sessionId,
        reason: req.reason ?? 'user_stop'
      })
      terminateSessionInternal(nextState, errMsg)
      return { ok: true, stopped: true }
    },

    selectDevice(req) {
      selectedDeviceId = req.deviceId
      selectedDeviceLabel =
        req.label ?? (req.deviceId === 'default' ? 'System Default Microphone' : req.deviceId)
      deps.logger.info('voice', 'Selected microphone device updated')
      return this.getStatus()
    },

    reportDeviceStatus(req) {
      micAvailable = req.micAvailable
      if (req.permissionState) {
        permissionState = req.permissionState
      }
      if (req.selectedDeviceId) {
        selectedDeviceId = req.selectedDeviceId
      }
      if (req.selectedDeviceLabel) {
        selectedDeviceLabel = req.selectedDeviceLabel
      }
      if (req.errorMessage) {
        lastErrorMessage = req.errorMessage
        if (activeSessionId) {
          const sid = activeSessionId
          terminateSessionInternal('error', req.errorMessage)
          deps.emitVadEvent({
            sessionId: sid,
            type: 'device-error',
            message: req.errorMessage
          })
        } else {
          emitState()
        }
      } else if (req.micAvailable && permissionState === 'granted' && activeState === 'error') {
        lastErrorMessage = undefined
        activeState = 'idle'
        emitState()
      }
      return this.getStatus()
    },

    handleIncomingAudioMessage,

    shutdown() {
      if (activeSessionId) {
        terminateSessionInternal('idle')
      } else {
        releaseActivePort()
      }
      if (worker) {
        try {
          worker.postMessage({ type: 'shutdown' })
        } catch {
          // Ignore if already closed.
        }
        try {
          worker.kill()
        } catch {
          // Ignore if already exited.
        }
        worker = null
      }
      vadState = deps.modelPath ? 'uninitialized' : 'error'
    }
  }
}
