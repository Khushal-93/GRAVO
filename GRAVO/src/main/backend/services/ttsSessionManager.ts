import { randomUUID } from 'node:crypto'
import type { IpcError } from '../../../shared/ipc'
import {
  formatChunkForKokoroSpeech,
  isEligibleAssistantSpeechText,
  splitAssistantTextForSpeech
} from '../../../shared/ttsText'
import {
  TTS_DEFAULT_MODEL_ID,
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_DEFAULT_SPEED,
  TTS_DEFAULT_VOICE_ID,
  TTS_KOKORO_VOICES,
  type StartTtsSessionRequest,
  type StartTtsSessionResponse,
  type StopTtsSessionRequest,
  type SynthesizeTtsChunkRequest,
  type SynthesizeTtsChunkResponse,
  type TtsRuntimeState,
  type TtsRuntimeStatus,
  type TtsSessionState,
  type TtsSettings,
  type TtsStateChangedEvent,
  type TtsStreamAudioChunkEvent,
  type TtsStreamCompletedEvent,
  type UpdateTtsSettingsRequest
} from '../../../shared/voice'
import { streamSarvamBulbulSpeech } from '../../voice/sarvamTtsAdapter'
import type { SpeechProviderRegistry } from '../../voice/speechProviderRegistry'
import {
  clampSpeechSpeed,
  clampVoiceId,
  validateSynthesizedPcmChunk
} from '../../voice/speechSynthesisProvider'
import {
  buildTtsSetupInstructions,
  inspectTtsModelFiles,
  resolveDefaultTtsModelDir
} from '../../voice/ttsModelManager'
import type { AppLogger } from '../logger'
import type { VoiceWorkerLike } from './voiceSessionManager'

const TTS_INIT_TIMEOUT_MS = 30_000
const TTS_CHUNK_SYNTH_TIMEOUT_MS = 60_000

function abbrevSessionId(sessionId: string | null | undefined): string {
  return sessionId ? sessionId.slice(0, 8) : 'none'
}

type TtsWorkerOutbound =
  | {
      type: 'ready'
      ttsState?: TtsRuntimeState
      modelId?: string
      sampleRate?: number
      message?: string
    }
  | {
      type: 'chunk'
      sessionId?: string
      requestId?: string
      sentenceIndex?: number
      sampleRate?: number
      channels?: number
      samples?: Float32Array
      durationMs?: number
      synthesisMs?: number
    }
  | {
      type: 'synth-error'
      sessionId?: string
      requestId?: string
      sentenceIndex?: number
      status?: 'empty' | 'cancelled' | 'unavailable' | 'error'
      message?: string
    }
  | { type: 'tts-error'; sessionId?: string; message?: string }

interface PendingSynthesis {
  sessionId: string
  requestId: string
  sentenceIndex: number
  timer: ReturnType<typeof setTimeout>
  resolve: (
    outcome: { ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; error: IpcError }
  ) => void
}

export interface TtsSessionManager {
  getStatus(): TtsRuntimeStatus
  warmUp(): Promise<boolean>
  updateSettings(patch: UpdateTtsSettingsRequest): TtsRuntimeStatus
  startSession(
    req: StartTtsSessionRequest
  ): Promise<{ ok: true; data: StartTtsSessionResponse } | { ok: false; error: IpcError }>
  synthesizeChunk(
    req: SynthesizeTtsChunkRequest
  ): Promise<{ ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; error: IpcError }>
  stopSession(req: StopTtsSessionRequest): { ok: true; stopped: boolean }
  reportPlaybackState(
    sessionId: string,
    state: TtsSessionState,
    errorMessage?: string
  ): TtsRuntimeStatus
  shutdown(): void
}

export function createTtsSessionManager(deps: {
  logger: AppLogger
  ttsModelDir?: string
  customLexiconPath?: string | null
  inspectTtsModel?: (dir: string) => {
    status: 'installed' | 'not_installed' | 'corrupt'
    message?: string
    setupInstructions?: string
  }
  spawnWorker: () => VoiceWorkerLike
  emitStateChanged?: (event: TtsStateChangedEvent) => void
  emitAudioChunk?: (event: TtsStreamAudioChunkEvent) => void
  emitStreamCompleted?: (event: TtsStreamCompletedEvent) => void
  speechProviderRegistry?: SpeechProviderRegistry
  streamCloudTts?: typeof streamSarvamBulbulSpeech
  initialSettings?: Partial<TtsSettings>
}): TtsSessionManager {
  const ttsModelDir = deps.ttsModelDir ?? resolveDefaultTtsModelDir()
  let verifiedHashesOnce = false
  const inspectTtsModel =
    deps.inspectTtsModel ??
    ((dir) => {
      const result = inspectTtsModelFiles(dir, { verifyHashes: !verifiedHashesOnce })
      if (result.status === 'installed') {
        verifiedHashesOnce = true
      } else {
        verifiedHashesOnce = false
      }
      return result
    })

  let settings: TtsSettings = {
    enabled: deps.initialSettings?.enabled ?? true,
    voiceId: clampVoiceId(deps.initialSettings?.voiceId ?? TTS_DEFAULT_VOICE_ID),
    speed: clampSpeechSpeed(deps.initialSettings?.speed ?? TTS_DEFAULT_SPEED),
    outputDeviceId: deps.initialSettings?.outputDeviceId ?? 'default'
  }

  let runtimeState: TtsRuntimeState = 'not_installed'
  let modelId = TTS_DEFAULT_MODEL_ID
  let sampleRate = TTS_DEFAULT_SAMPLE_RATE
  let setupInstructions: string | undefined = buildTtsSetupInstructions(ttsModelDir)
  let errorMessage: string | undefined

  let activeState: TtsSessionState = 'idle'
  let activeSessionId: string | null = null
  let activeSentences: string[] = []
  let activeVoiceId = settings.voiceId
  let activeSpeed = settings.speed
  const prestartedChunks = new Map<
    number,
    Promise<{ ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; error: IpcError }>
  >()

  let worker: VoiceWorkerLike | null = null
  let workerReadyPromise: Promise<void> | null = null
  let workerReadyResolve: (() => void) | null = null
  let activeCloudStreamCancel: (() => void) | null = null
  let disposed = false

  const pendingByRequestId = new Map<string, PendingSynthesis>()

  function refreshModelInspection(): {
    status: 'installed' | 'not_installed' | 'corrupt'
    message?: string
    setupInstructions?: string
  } {
    const check = inspectTtsModel(ttsModelDir)
    setupInstructions =
      check.status === 'installed'
        ? undefined
        : (check.setupInstructions ?? buildTtsSetupInstructions(ttsModelDir))

    if (check.status !== 'installed') {
      runtimeState = check.status
      errorMessage = check.message
    } else if (runtimeState === 'not_installed' || runtimeState === 'corrupt') {
      // Installed on disk; ready to load asynchronously on demand.
      errorMessage = undefined
    }
    return check
  }

  refreshModelInspection()

  function emitState(reason?: StopTtsSessionRequest['reason']): void {
    deps.emitStateChanged?.({
      sessionId: activeSessionId,
      state: activeState,
      ...(reason ? { reason } : {}),
      ...(errorMessage ? { errorMessage } : {})
    })
  }

  function rejectPendingForSession(sessionId: string | null, reasonMessage: string): void {
    for (const [reqId, pending] of pendingByRequestId.entries()) {
      if (sessionId === null || pending.sessionId === sessionId) {
        clearTimeout(pending.timer)
        pendingByRequestId.delete(reqId)
        pending.resolve({
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message: reasonMessage
          }
        })
      }
    }
  }

  function handleWorkerMessage(raw: unknown): void {
    const msg = raw as TtsWorkerOutbound | undefined
    if (!msg || typeof msg !== 'object') {
      return
    }

    if (msg.type === 'ready') {
      runtimeState = msg.ttsState ?? 'error'
      modelId = msg.modelId ?? TTS_DEFAULT_MODEL_ID
      sampleRate = msg.sampleRate ?? TTS_DEFAULT_SAMPLE_RATE
      errorMessage = msg.ttsState === 'ready' ? undefined : msg.message
      deps.logger.info('voice', 'TTS worker ready state updated', {
        ttsState: runtimeState,
        sampleRate
      })
      if (workerReadyResolve) {
        workerReadyResolve()
        workerReadyResolve = null
      }
      workerReadyPromise = null
      return
    }

    if (msg.type === 'chunk') {
      const reqId = msg.requestId
      if (!reqId) return
      const pending = pendingByRequestId.get(reqId)
      if (!pending) return

      clearTimeout(pending.timer)
      pendingByRequestId.delete(reqId)

      if (
        !activeSessionId ||
        msg.sessionId !== activeSessionId ||
        msg.sessionId !== pending.sessionId
      ) {
        pending.resolve({
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message: 'TTS session is no longer active.'
          }
        })
        return
      }

      const validation = validateSynthesizedPcmChunk(msg.samples, msg.sampleRate, msg.channels)
      if (!validation.ok) {
        deps.logger.warn('voice', 'Rejected invalid TTS PCM chunk from worker', {
          sid: abbrevSessionId(pending.sessionId),
          reason: validation.message
        })
        pending.resolve({
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            service: 'tts',
            message: validation.message ?? 'Invalid PCM audio generated.'
          }
        })
        return
      }

      deps.logger.debug('voice', 'TTS sentence chunk synthesized', {
        sid: abbrevSessionId(pending.sessionId),
        sentenceIndex: pending.sentenceIndex,
        sampleRate: validation.sampleRate,
        durationMs: validation.durationMs,
        synthesisMs: msg.synthesisMs ?? 0
      })

      pending.resolve({
        ok: true,
        data: {
          sessionId: pending.sessionId,
          sentenceIndex: pending.sentenceIndex,
          sampleRate: validation.sampleRate,
          channels: 1,
          samples: validation.samples,
          durationMs: validation.durationMs,
          synthesisMs: msg.synthesisMs ?? 0
        }
      })
      return
    }

    if (msg.type === 'synth-error') {
      const reqId = msg.requestId
      if (!reqId) return
      const pending = pendingByRequestId.get(reqId)
      if (!pending) return
      clearTimeout(pending.timer)
      pendingByRequestId.delete(reqId)

      pending.resolve({
        ok: false,
        error: {
          code: 'PROVIDER_UNAVAILABLE',
          service: 'tts',
          message: msg.message ?? 'Speech synthesis failed.'
        }
      })
      return
    }

    if (msg.type === 'tts-error') {
      runtimeState = 'error'
      errorMessage = msg.message ?? 'TTS worker encountered an error.'
      deps.logger.error('voice', 'TTS worker reported error', {
        sid: abbrevSessionId(msg.sessionId),
        message: errorMessage
      })
    }
  }

  async function ensureWorkerReady(): Promise<boolean> {
    if (disposed) {
      return false
    }

    const inspection = refreshModelInspection()
    if (inspection.status !== 'installed') {
      return false
    }

    if (worker && runtimeState === 'ready') {
      return true
    }

    if (!worker) {
      try {
        runtimeState = 'initializing'
        errorMessage = undefined
        worker = deps.spawnWorker()
        worker.on('message', handleWorkerMessage)
        worker.on('exit', (code) => {
          deps.logger.warn('voice', 'TTS worker exited', { code })
          worker = null
          workerReadyPromise = null
          workerReadyResolve = null
          if (!disposed) {
            rejectPendingForSession(null, 'TTS worker terminated unexpectedly.')
            if (activeSessionId) {
              activeSessionId = null
              activeSentences = []
              activeState = 'error'
              errorMessage = 'Speech synthesis worker stopped unexpectedly.'
              emitState()
            } else if (runtimeState === 'ready' || runtimeState === 'initializing') {
              runtimeState = 'error'
            }
          }
        })

        workerReadyPromise = new Promise<void>((resolve) => {
          workerReadyResolve = resolve
        })
        worker.postMessage({
          type: 'init',
          modelDir: ttsModelDir,
          ...(deps.customLexiconPath ? { customLexiconPath: deps.customLexiconPath } : {})
        })
      } catch (error) {
        worker = null
        workerReadyPromise = null
        workerReadyResolve = null
        runtimeState = 'error'
        errorMessage = error instanceof Error ? error.message : 'Unable to start local TTS worker.'
        return false
      }
    }

    if (workerReadyPromise) {
      await Promise.race([
        workerReadyPromise,
        new Promise<void>((resolve) => {
          setTimeout(() => {
            if (workerReadyResolve) {
              runtimeState = 'error'
              errorMessage = 'Timed out initializing local Kokoro TTS model.'
              workerReadyResolve()
              workerReadyResolve = null
              workerReadyPromise = null
            }
            resolve()
          }, TTS_INIT_TIMEOUT_MS)
        })
      ])
    }

    return runtimeState === 'ready'
  }

  function cancelSessionInternal(
    targetSessionId: string | null,
    reasonMessage: string,
    stopReason?: StopTtsSessionRequest['reason']
  ): boolean {
    const hadSession = activeSessionId !== null
    if (targetSessionId && activeSessionId !== targetSessionId) {
      return false
    }
    const cancellingId = activeSessionId
    if (activeCloudStreamCancel) {
      try {
        activeCloudStreamCancel()
      } catch {
        // Ignore cloud TTS cancel cleanup errors.
      }
      activeCloudStreamCancel = null
    }
    if (cancellingId && worker) {
      try {
        worker.postMessage({ type: 'cancel-session', sessionId: cancellingId })
      } catch {
        // Worker already gone.
      }
    }
    rejectPendingForSession(cancellingId, reasonMessage)
    prestartedChunks.clear()
    activeSessionId = null
    activeSentences = []
    if (activeState !== 'idle') {
      activeState = 'idle'
      emitState(stopReason)
    }
    return hadSession
  }

  function dispatchSynthesisToWorker(
    sessionId: string,
    sentenceIndex: number,
    canonicalText: string,
    voiceId: number,
    speed: number
  ): Promise<{ ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; error: IpcError }> {
    if (!worker || runtimeState !== 'ready') {
      return Promise.resolve({
        ok: false,
        error: {
          code: 'PROVIDER_UNAVAILABLE',
          service: 'tts',
          message: 'TTS runtime is not ready.'
        }
      })
    }

    const spokenText = formatChunkForKokoroSpeech(canonicalText)
    if (!/[A-Za-z0-9]/.test(spokenText)) {
      const silenceSamples = new Float32Array(Math.round(sampleRate * 0.15))
      return Promise.resolve({
        ok: true,
        data: {
          sessionId,
          sentenceIndex,
          sampleRate,
          channels: 1,
          samples: silenceSamples,
          durationMs: 150,
          synthesisMs: 0
        }
      })
    }

    const requestId = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingByRequestId.delete(requestId)
        resolve({
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message: 'Timed out waiting for local speech synthesis.'
          }
        })
      }, TTS_CHUNK_SYNTH_TIMEOUT_MS)

      pendingByRequestId.set(requestId, {
        sessionId,
        requestId,
        sentenceIndex,
        timer,
        resolve
      })

      try {
        worker?.postMessage({
          type: 'synthesize',
          sessionId,
          requestId,
          sentenceIndex,
          text: spokenText,
          voiceId,
          speed
        })
      } catch (error) {
        clearTimeout(timer)
        pendingByRequestId.delete(requestId)
        resolve({
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            service: 'tts',
            message:
              error instanceof Error ? error.message : 'Failed to dispatch synthesis request.'
          }
        })
      }
    })
  }

  return {
    async warmUp(): Promise<boolean> {
      if (disposed || !settings.enabled) {
        return false
      }
      const inspection = refreshModelInspection()
      if (inspection.status !== 'installed') {
        return false
      }
      return ensureWorkerReady()
    },

    getStatus(): TtsRuntimeStatus {
      const inspection = refreshModelInspection()
      return {
        available: inspection.status === 'installed' && runtimeState !== 'error',
        state: inspection.status === 'installed' ? runtimeState : inspection.status,
        modelId,
        modelDir: ttsModelDir,
        sampleRate,
        ...(setupInstructions ? { setupInstructions } : {}),
        settings: { ...settings },
        voices: TTS_KOKORO_VOICES,
        activeState,
        activeSessionId,
        ...(errorMessage ? { errorMessage } : {})
      }
    },

    updateSettings(patch: UpdateTtsSettingsRequest): TtsRuntimeStatus {
      settings = {
        ...settings,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.voiceId !== undefined ? { voiceId: clampVoiceId(patch.voiceId) } : {}),
        ...(patch.speed !== undefined ? { speed: clampSpeechSpeed(patch.speed) } : {}),
        ...(patch.outputDeviceId !== undefined ? { outputDeviceId: patch.outputDeviceId } : {})
      }
      if (!settings.enabled && activeSessionId) {
        cancelSessionInternal(activeSessionId, 'Text-to-speech disabled in settings.')
      }
      deps.logger.info('voice', 'Updated TTS settings', {
        enabled: settings.enabled,
        voiceId: settings.voiceId,
        speed: settings.speed
      })
      return this.getStatus()
    },

    async startSession(
      req: StartTtsSessionRequest
    ): Promise<{ ok: true; data: StartTtsSessionResponse } | { ok: false; error: IpcError }> {
      if (disposed) {
        return {
          ok: false,
          error: { code: 'PROVIDER_UNAVAILABLE', service: 'tts', message: 'TTS is unavailable.' }
        }
      }

      if (!settings.enabled) {
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message: 'Text-to-speech is disabled.'
          }
        }
      }

      if (!isEligibleAssistantSpeechText(req.text)) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'tts',
            message: 'Assistant text is not eligible for speech synthesis.'
          }
        }
      }

      const providerPolicy = deps.speechProviderRegistry?.evaluatePolicy()
      const providerSettings = deps.speechProviderRegistry?.getSettings()
      if (
        providerPolicy &&
        providerPolicy.tts.requestedProvider === 'cloud-sarvam-bulbul' &&
        !providerPolicy.tts.cloudSynthesisPermitted &&
        !providerSettings?.allowCloudToLocalFallback
      ) {
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message:
              providerPolicy.tts.blockedReason ??
              'Sarvam Bulbul TTS is selected without required consent or API key.'
          }
        }
      }

      const useCloudTts = Boolean(
        providerPolicy?.tts.effectiveProvider === 'cloud-sarvam-bulbul' &&
        providerPolicy.tts.cloudSynthesisPermitted &&
        deps.speechProviderRegistry?.getSarvamApiKey() &&
        deps.emitAudioChunk
      )

      if (useCloudTts) {
        const apiKey = deps.speechProviderRegistry!.getSarvamApiKey()!
        if (activeSessionId) {
          cancelSessionInternal(activeSessionId, 'Superseded by new speech response.')
        }
        const sessionId = randomUUID()
        const boundedText = req.text.trim().slice(0, 8000)
        activeSessionId = sessionId
        activeSentences = [boundedText]
        activeVoiceId = clampVoiceId(req.voiceId ?? settings.voiceId)
        activeSpeed = clampSpeechSpeed(req.speed ?? settings.speed)
        activeState = 'synthesizing'
        errorMessage = undefined
        emitState()

        const streamFn = deps.streamCloudTts ?? streamSarvamBulbulSpeech
        const streamHandle = streamFn({
          sessionId,
          text: boundedText,
          apiKey,
          cloudSynthesisPermitted: true,
          speaker: providerSettings?.sarvamSpeaker,
          languageCode: providerSettings?.sarvamLanguageCode,
          sampleRate: TTS_DEFAULT_SAMPLE_RATE,
          pace: activeSpeed,
          onChunk: (chunk) => {
            if (activeSessionId === sessionId) {
              deps.emitAudioChunk?.(chunk)
            }
          }
        })
        activeCloudStreamCancel = streamHandle.cancel
        void streamHandle.promise.then((res) => {
          if (activeCloudStreamCancel === streamHandle.cancel) {
            activeCloudStreamCancel = null
          }
          if (activeSessionId !== sessionId || res.status === 'cancelled') {
            return
          }
          deps.emitStreamCompleted?.({
            sessionId,
            chunkCount: res.chunkCount,
            ok: res.ok,
            ...(res.message ? { errorMessage: res.message } : {})
          })
        })

        return {
          ok: true,
          data: {
            sessionId,
            sentences: [boundedText],
            voiceId: activeVoiceId,
            speed: activeSpeed,
            truncated: req.text.trim().length > 8000,
            mode: 'streaming'
          }
        }
      }

      const ready = await ensureWorkerReady()
      if (!ready) {
        return {
          ok: false,
          error: {
            code: 'PROVIDER_UNAVAILABLE',
            service: 'tts',
            message: errorMessage ?? setupInstructions ?? 'Local TTS model is unavailable.'
          }
        }
      }

      const split = splitAssistantTextForSpeech(req.text)
      const sentences = split.chunks
      if (sentences.length === 0) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'tts',
            message: 'No speakable sentences remain in assistant response.'
          }
        }
      }

      if (activeSessionId) {
        cancelSessionInternal(activeSessionId, 'Superseded by new speech response.')
      }

      const sessionId = randomUUID()
      activeSessionId = sessionId
      activeSentences = sentences
      activeVoiceId = clampVoiceId(req.voiceId ?? settings.voiceId)
      activeSpeed = clampSpeechSpeed(req.speed ?? settings.speed)
      activeState = 'synthesizing'
      errorMessage = undefined
      emitState()

      deps.logger.info('voice', 'Started TTS session', {
        sid: abbrevSessionId(sessionId),
        sentenceCount: sentences.length,
        truncated: split.truncated,
        voiceId: activeVoiceId,
        speed: activeSpeed
      })

      // Eagerly dispatch Chunk 0 (and Chunk 1 when present) immediately inside startSession()
      // to eliminate an extra Main<->Renderer IPC round trip before Kokoro starts synthesis.
      const eagerCount = Math.min(2, sentences.length)
      for (let idx = 0; idx < eagerCount; idx += 1) {
        prestartedChunks.set(
          idx,
          dispatchSynthesisToWorker(sessionId, idx, sentences[idx], activeVoiceId, activeSpeed)
        )
      }

      return {
        ok: true,
        data: {
          sessionId,
          sentences,
          voiceId: activeVoiceId,
          speed: activeSpeed,
          truncated: split.truncated
        }
      }
    },

    async synthesizeChunk(
      req: SynthesizeTtsChunkRequest
    ): Promise<{ ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; error: IpcError }> {
      if (!activeSessionId || req.sessionId !== activeSessionId) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'tts',
            message: 'TTS session is inactive or stale.'
          }
        }
      }

      if (
        !Number.isInteger(req.sentenceIndex) ||
        req.sentenceIndex < 0 ||
        req.sentenceIndex >= activeSentences.length
      ) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'tts',
            message: 'Requested sentenceIndex is out of range.'
          }
        }
      }

      const voiceId = clampVoiceId(req.voiceId ?? activeVoiceId)
      const speed = clampSpeechSpeed(req.speed ?? activeSpeed)

      const prestarted = prestartedChunks.get(req.sentenceIndex)
      if (prestarted && voiceId === activeVoiceId && speed === activeSpeed) {
        prestartedChunks.delete(req.sentenceIndex)
        return prestarted
      }
      prestartedChunks.delete(req.sentenceIndex)

      return dispatchSynthesisToWorker(
        req.sessionId,
        req.sentenceIndex,
        activeSentences[req.sentenceIndex],
        voiceId,
        speed
      )
    },

    stopSession(req: StopTtsSessionRequest): { ok: true; stopped: boolean } {
      const targetId = req.sessionId ?? activeSessionId
      if (!targetId) {
        return { ok: true, stopped: false }
      }
      const stopReason = req.reason ?? 'user_stop'
      const stopped = cancelSessionInternal(
        targetId,
        `TTS session stopped (${stopReason}).`,
        stopReason
      )
      if (stopped) {
        deps.logger.info('voice', 'Stopped TTS session', {
          sid: abbrevSessionId(targetId),
          reason: req.reason ?? 'user_stop'
        })
      }
      return { ok: true, stopped }
    },

    reportPlaybackState(
      sessionId: string,
      state: TtsSessionState,
      errMsg?: string
    ): TtsRuntimeStatus {
      if (sessionId && activeSessionId === sessionId) {
        if (state === 'idle') {
          activeSessionId = null
          activeSentences = []
        }
        activeState = state
        errorMessage = errMsg
        emitState()
      }
      return this.getStatus()
    },

    shutdown(): void {
      disposed = true
      cancelSessionInternal(null, 'Application shutting down.')
      if (worker) {
        try {
          worker.postMessage({ type: 'shutdown' })
        } catch {
          // Ignore post errors during shutdown.
        }
        worker.kill()
        worker = null
      }
    }
  }
}
