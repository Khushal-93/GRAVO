import {
  TTS_MAX_CHUNK_SAMPLES,
  TTS_MAX_SAMPLE_RATE,
  TTS_MIN_SAMPLE_RATE,
  type AudioOutputDeviceInfo,
  type StartTtsSessionResponse,
  type SynthesizeTtsChunkResponse,
  type TtsSessionState,
  type TtsStreamAudioChunkEvent,
  type TtsStreamCompletedEvent
} from '../../../shared/voice'
import type { IpcResult } from '../../../shared/ipc'

const MAX_PREFETCH_WINDOW = 3
const SHORT_CHUNK_THRESHOLD_MS = 1800
const PREBUFFER_RTF_THRESHOLD = 1.08

export function computeOutputNormalizedRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]
    sumSq += s * s
  }
  const rms = Math.sqrt(sumSq / samples.length)
  if (!Number.isFinite(rms) || rms < 0.002) {
    return 0
  }
  return Math.min(1, Math.max(0, rms * 4.5))
}

export function validateReceivedPcmChunk(
  chunk: SynthesizeTtsChunkResponse,
  expectedSessionId: string | null
): boolean {
  if (!expectedSessionId || chunk.sessionId !== expectedSessionId) {
    return false
  }
  if (chunk.channels !== 1) {
    return false
  }
  if (
    !Number.isInteger(chunk.sampleRate) ||
    chunk.sampleRate < TTS_MIN_SAMPLE_RATE ||
    chunk.sampleRate > TTS_MAX_SAMPLE_RATE
  ) {
    return false
  }
  if (
    !(chunk.samples instanceof Float32Array) ||
    chunk.samples.length === 0 ||
    chunk.samples.length > TTS_MAX_CHUNK_SAMPLES
  ) {
    return false
  }
  for (let i = 0; i < chunk.samples.length; i += 1) {
    if (!Number.isFinite(chunk.samples[i])) {
      return false
    }
  }
  return true
}

export interface TtsPlaybackDiagnostic {
  stage:
    | 'session_started'
    | 'chunk_ready'
    | 'chunk_playing'
    | 'buffer_underrun'
    | 'session_completed'
    | 'session_cancelled'
    | 'session_error'
  audioSessionId: string
  sentenceIndex: number
  sentenceCount: number
  queueDepth: number
  underrunCount: number
  synthesisWaitMs?: number
  playbackDurationMs?: number
  firstAudioLatencyMs?: number
  avgRtf?: number
  totalSynthesisMs?: number
  cancellationReason?: string
}

export interface TtsClientTransport {
  startTtsSession(req: {
    text: string
    voiceId?: number
    speed?: number
  }): Promise<IpcResult<StartTtsSessionResponse>>
  synthesizeTtsChunk(req: {
    sessionId: string
    sentenceIndex: number
    text: string
    voiceId?: number
    speed?: number
  }): Promise<IpcResult<SynthesizeTtsChunkResponse>>
  stopTtsSession(req: {
    sessionId?: string
    reason?: 'user_stop' | 'completed' | 'superseded' | 'playback_error' | 'barge_in'
  }): Promise<IpcResult<{ stopped: boolean }>>
  reportTtsPlaybackState(req: {
    sessionId: string
    state: TtsSessionState
    errorMessage?: string
  }): Promise<unknown>
  onTtsAudioChunk?(listener: (event: TtsStreamAudioChunkEvent) => void): () => void
  onTtsStreamCompleted?(listener: (event: TtsStreamCompletedEvent) => void): () => void
}

export interface TtsPlaybackCallbacks {
  onStateChanged: (state: TtsSessionState, sessionId: string | null) => void
  onAudioLevel: (rmsLevel: number) => void
  onError?: (message: string) => void
  onOutputDevicesChanged?: (devices: AudioOutputDeviceInfo[]) => void
  onDiagnostic?: (diag: TtsPlaybackDiagnostic) => void
}

export interface TtsPlaybackController {
  unlockAudio(): Promise<void>
  enumerateAudioOutputs(): Promise<AudioOutputDeviceInfo[]>
  setOutputDevice(deviceId: string): Promise<boolean>
  speakResponse(text: string): Promise<void>
  stop(
    reason?: 'user_stop' | 'completed' | 'superseded' | 'playback_error' | 'barge_in',
    notifyMain?: boolean
  ): Promise<void>
  isSpeaking(): boolean
  getActiveSessionId(): string | null
  getLastDiagnostic(): TtsPlaybackDiagnostic | null
  dispose(): void
}

interface SinkCapableAudioContext extends AudioContext {
  setSinkId?: (sinkId: string) => Promise<void>
}

export function createTtsPlaybackController(deps: {
  client: TtsClientTransport
  callbacks: TtsPlaybackCallbacks
  prefetchWindow?: number
}): TtsPlaybackController {
  const prefetchWindow = Math.max(1, Math.min(4, deps.prefetchWindow ?? MAX_PREFETCH_WINDOW))

  let audioContext: SinkCapableAudioContext | null = null
  let analyserNode: AnalyserNode | null = null
  const activeSources = new Set<AudioBufferSourceNode>()
  let rafId: number | null = null
  let timeDomainScratch = new Float32Array(1024)

  let activeSessionId: string | null = null
  let currentState: TtsSessionState = 'idle'
  let lastEmittedSid: string | null = null
  let runSeq = 0
  let selectedOutputDeviceId = 'default'
  let disposed = false
  let lastDiagnostic: TtsPlaybackDiagnostic | null = null
  let rollingRtf = 0.85
  const pendingWaiters = new Set<() => void>()

  const streamChunksBySession = new Map<string, Map<number, SynthesizeTtsChunkResponse>>()
  const streamCompletedBySession = new Map<string, TtsStreamCompletedEvent>()
  const streamWaiters = new Set<() => void>()

  const wakeStreamWaiters = (): void => {
    for (const wake of streamWaiters) {
      wake()
    }
  }

  const offAudioChunk =
    deps.client.onTtsAudioChunk?.((ev) => {
      if (disposed || !ev.sessionId) return
      let bucket = streamChunksBySession.get(ev.sessionId)
      if (!bucket) {
        if (streamChunksBySession.size > 4) {
          streamChunksBySession.clear()
        }
        bucket = new Map()
        streamChunksBySession.set(ev.sessionId, bucket)
      }
      if (bucket.size >= 48) {
        return
      }
      const normalized: SynthesizeTtsChunkResponse = {
        sessionId: ev.sessionId,
        sentenceIndex: ev.chunkIndex,
        sampleRate: ev.sampleRate,
        channels: ev.channels,
        samples: ev.samples,
        durationMs: ev.durationMs,
        synthesisMs: ev.synthesisMs
      }
      if (!validateReceivedPcmChunk(normalized, ev.sessionId)) {
        return
      }
      bucket.set(ev.chunkIndex, normalized)
      wakeStreamWaiters()
    }) ?? null

  const offStreamCompleted =
    deps.client.onTtsStreamCompleted?.((ev) => {
      if (disposed || !ev.sessionId) return
      streamCompletedBySession.set(ev.sessionId, ev)
      wakeStreamWaiters()
    }) ?? null

  function emitDiagnostic(diag: TtsPlaybackDiagnostic): void {
    lastDiagnostic = diag
    deps.callbacks.onDiagnostic?.(diag)
  }

  function setState(nextState: TtsSessionState, sid: string | null): void {
    if (nextState === currentState && sid === lastEmittedSid) {
      return
    }
    currentState = nextState
    lastEmittedSid = sid
    deps.callbacks.onStateChanged(nextState, sid)
  }

  function stopRmsLoop(): void {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    deps.callbacks.onAudioLevel(0)
  }

  function startRmsLoop(sessionToken: number): void {
    stopRmsLoop()
    if (!analyserNode || typeof requestAnimationFrame !== 'function') {
      return
    }
    const analyser = analyserNode
    if (timeDomainScratch.length !== analyser.fftSize) {
      timeDomainScratch = new Float32Array(analyser.fftSize)
    }

    const tick = (): void => {
      if (
        disposed ||
        sessionToken !== runSeq ||
        currentState !== 'speaking' ||
        activeSources.size === 0
      ) {
        rafId = null
        deps.callbacks.onAudioLevel(0)
        return
      }
      analyser.getFloatTimeDomainData(timeDomainScratch)
      deps.callbacks.onAudioLevel(computeOutputNormalizedRms(timeDomainScratch))
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
  }

  function detachAllSources(): void {
    stopRmsLoop()
    for (const source of activeSources) {
      try {
        source.onended = null
        source.stop()
      } catch {
        // Source may already be stopped.
      }
      try {
        source.disconnect()
      } catch {
        // Ignore disconnect error.
      }
    }
    activeSources.clear()
    for (const resolveFn of pendingWaiters) {
      resolveFn()
    }
    pendingWaiters.clear()
  }

  async function applyOutputDeviceToContext(
    ctx: SinkCapableAudioContext,
    deviceId: string
  ): Promise<boolean> {
    if (typeof ctx.setSinkId !== 'function') {
      return deviceId === 'default'
    }
    try {
      await ctx.setSinkId(deviceId === 'default' ? '' : deviceId)
      return true
    } catch {
      return false
    }
  }

  async function ensureAudioContext(): Promise<SinkCapableAudioContext> {
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') {
      throw new Error('Web Audio output is unavailable in this environment.')
    }
    if (!audioContext || audioContext.state === 'closed') {
      audioContext = new AudioContext() as SinkCapableAudioContext
      analyserNode = audioContext.createAnalyser()
      analyserNode.fftSize = 1024
      analyserNode.connect(audioContext.destination)
      timeDomainScratch = new Float32Array(analyserNode.fftSize)
      if (selectedOutputDeviceId !== 'default') {
        await applyOutputDeviceToContext(audioContext, selectedOutputDeviceId)
      }
    }
    if (audioContext.state === 'suspended') {
      await audioContext.resume()
    }
    return audioContext
  }

  async function enumerateAudioOutputs(): Promise<AudioOutputDeviceInfo[]> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return []
    }
    const devices = await navigator.mediaDevices.enumerateDevices()
    const outputs = devices.filter((d) => d.kind === 'audiooutput')
    return outputs.map((d, idx) => ({
      deviceId: d.deviceId,
      label:
        d.label.trim() ||
        (d.deviceId === 'default' ? 'System Default Speaker' : `Speaker ${idx + 1}`),
      isDefault: d.deviceId === 'default' || idx === 0
    }))
  }

  const handleDeviceChange = (): void => {
    void enumerateAudioOutputs()
      .then((list) => {
        deps.callbacks.onOutputDevicesChanged?.(list)
        if (
          selectedOutputDeviceId !== 'default' &&
          !list.some((d) => d.deviceId === selectedOutputDeviceId)
        ) {
          selectedOutputDeviceId = 'default'
          if (audioContext && audioContext.state !== 'closed') {
            void applyOutputDeviceToContext(audioContext, 'default')
          }
        }
      })
      .catch(() => {})
  }

  if (
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.addEventListener === 'function'
  ) {
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange)
  }

  function scheduleChunkPlayback(
    ctx: SinkCapableAudioContext,
    chunk: SynthesizeTtsChunkResponse,
    scheduledStartTime: number,
    sessionToken: number
  ): Promise<void> {
    if (!analyserNode) {
      throw new Error('Audio analyser node is uninitialized.')
    }
    const buffer = ctx.createBuffer(1, chunk.samples.length, chunk.sampleRate)
    const channelData = buffer.getChannelData(0)
    channelData.set(chunk.samples)

    return new Promise((resolve, reject) => {
      if (disposed || sessionToken !== runSeq) {
        resolve()
        return
      }
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(analyserNode!)
      activeSources.add(source)

      let settled = false
      const settle = (): void => {
        pendingWaiters.delete(settle)
        activeSources.delete(source)
        try {
          source.disconnect()
        } catch {
          // Ignore already-disconnected node.
        }
        if (!settled) {
          settled = true
          resolve()
        }
      }

      pendingWaiters.add(settle)
      source.onended = settle

      try {
        source.start(scheduledStartTime)
      } catch (err) {
        pendingWaiters.delete(settle)
        activeSources.delete(source)
        if (!settled) {
          settled = true
          reject(err)
        }
      }
    })
  }

  async function stop(
    reason: 'user_stop' | 'completed' | 'superseded' | 'playback_error' | 'barge_in' = 'user_stop',
    notifyMain = true
  ): Promise<void> {
    runSeq += 1
    const previousSid = activeSessionId
    activeSessionId = null
    if (previousSid) {
      streamChunksBySession.delete(previousSid)
      streamCompletedBySession.delete(previousSid)
    }
    wakeStreamWaiters()
    detachAllSources()
    if (previousSid) {
      emitDiagnostic({
        stage: 'session_cancelled',
        audioSessionId: previousSid.slice(0, 8),
        sentenceIndex: 0,
        sentenceCount: 0,
        queueDepth: 0,
        underrunCount: 0,
        cancellationReason: reason
      })
    }
    setState('idle', null)
    if (previousSid && notifyMain) {
      await deps.client.stopTtsSession({ sessionId: previousSid, reason }).catch(() => {})
    }
  }

  return {
    async unlockAudio(): Promise<void> {
      try {
        await ensureAudioContext()
      } catch {
        // Defer error reporting until an explicit spoken playback attempt occurs.
      }
    },

    enumerateAudioOutputs,

    async setOutputDevice(deviceId: string): Promise<boolean> {
      selectedOutputDeviceId = deviceId || 'default'
      if (audioContext && audioContext.state !== 'closed') {
        return applyOutputDeviceToContext(audioContext, selectedOutputDeviceId)
      }
      return true
    },

    async speakResponse(text: string): Promise<void> {
      if (disposed) return

      await stop('superseded')
      const token = (runSeq += 1)

      const startRes = await deps.client.startTtsSession({ text })
      if (disposed || token !== runSeq) {
        if (startRes.ok) {
          void deps.client
            .stopTtsSession({ sessionId: startRes.data.sessionId, reason: 'superseded' })
            .catch(() => {})
        }
        return
      }

      if (!startRes.ok) {
        setState('idle', null)
        return
      }

      const { sessionId, sentences, voiceId, speed } = startRes.data
      if (sentences.length === 0) {
        await deps.client.stopTtsSession({ sessionId, reason: 'completed' }).catch(() => {})
        setState('idle', null)
        return
      }

      activeSessionId = sessionId
      const shortSid = sessionId.slice(0, 8)
      setState('synthesizing', sessionId)
      emitDiagnostic({
        stage: 'session_started',
        audioSessionId: shortSid,
        sentenceIndex: 0,
        sentenceCount: sentences.length,
        queueDepth: 0,
        underrunCount: 0
      })

      let ctx: SinkCapableAudioContext
      try {
        ctx = await ensureAudioContext()
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start audio output playback.'
        await deps.client
          .reportTtsPlaybackState({ sessionId, state: 'error', errorMessage: msg })
          .catch(() => {})
        activeSessionId = null
        setState('error', null)
        deps.callbacks.onError?.(msg)
        return
      }

      if (disposed || token !== runSeq) {
        return
      }

      if (startRes.data.mode === 'streaming') {
        const streamStartWall = Date.now()
        let nextStartTime = typeof ctx.currentTime === 'number' ? ctx.currentTime + 0.005 : 0
        let underrunCount = 0
        let totalPlaybackMs = 0
        let totalSynthesisMs = 0
        let firstAudioLatencyMs: number | undefined
        let nextChunkIdx = 0

        try {
          while (!disposed && token === runSeq && activeSessionId === sessionId) {
            const bucket = streamChunksBySession.get(sessionId)
            const chunk = bucket?.get(nextChunkIdx)
            if (chunk) {
              bucket?.delete(nextChunkIdx)
              totalSynthesisMs += chunk.synthesisMs ?? 0
              if (ctx.state === 'suspended') {
                await ctx.resume()
              }
              const nowAudioTime = typeof ctx.currentTime === 'number' ? ctx.currentTime : 0
              if (nextChunkIdx > 0 && nowAudioTime > nextStartTime + 0.015) {
                underrunCount += 1
                nextStartTime = nowAudioTime + 0.005
              }
              const scheduledStart = Math.max(nowAudioTime, nextStartTime)
              nextStartTime = scheduledStart + chunk.samples.length / chunk.sampleRate
              totalPlaybackMs += chunk.durationMs
              if (firstAudioLatencyMs === undefined) {
                firstAudioLatencyMs = Date.now() - streamStartWall
              }
              if (currentState !== 'speaking') {
                setState('speaking', sessionId)
                void deps.client
                  .reportTtsPlaybackState({ sessionId, state: 'speaking' })
                  .catch(() => {})
                startRmsLoop(token)
              }
              emitDiagnostic({
                stage: 'chunk_playing',
                audioSessionId: shortSid,
                sentenceIndex: nextChunkIdx,
                sentenceCount: 1,
                queueDepth: bucket?.size ?? 0,
                underrunCount,
                playbackDurationMs: chunk.durationMs,
                firstAudioLatencyMs
              })
              await scheduleChunkPlayback(ctx, chunk, scheduledStart, token)
              nextChunkIdx += 1
              continue
            }

            const completed = streamCompletedBySession.get(sessionId)
            if (completed) {
              if (!completed.ok) {
                throw new Error(completed.errorMessage ?? 'Sarvam cloud TTS stream failed.')
              }
              if (nextChunkIdx >= completed.chunkCount) {
                break
              }
            }

            await new Promise<void>((resolve) => {
              const onWake = (): void => {
                streamWaiters.delete(onWake)
                resolve()
              }
              streamWaiters.add(onWake)
            })
          }

          if (disposed || token !== runSeq || activeSessionId !== sessionId) {
            return
          }
          stopRmsLoop()
          streamChunksBySession.delete(sessionId)
          streamCompletedBySession.delete(sessionId)
          activeSessionId = null
          emitDiagnostic({
            stage: 'session_completed',
            audioSessionId: shortSid,
            sentenceIndex: Math.max(0, nextChunkIdx - 1),
            sentenceCount: Math.max(1, nextChunkIdx),
            queueDepth: 0,
            underrunCount,
            playbackDurationMs: totalPlaybackMs,
            firstAudioLatencyMs,
            totalSynthesisMs
          })
          setState('idle', null)
          await deps.client.stopTtsSession({ sessionId, reason: 'completed' }).catch(() => {})
        } catch (err) {
          if (disposed || token !== runSeq) return
          detachAllSources()
          streamChunksBySession.delete(sessionId)
          streamCompletedBySession.delete(sessionId)
          const msg = err instanceof Error ? err.message : 'Cloud speech playback failed.'
          activeSessionId = null
          emitDiagnostic({
            stage: 'session_error',
            audioSessionId: shortSid,
            sentenceIndex: nextChunkIdx,
            sentenceCount: 1,
            queueDepth: 0,
            underrunCount,
            cancellationReason: msg
          })
          setState('error', null)
          deps.callbacks.onError?.(msg)
          await deps.client.stopTtsSession({ sessionId, reason: 'playback_error' }).catch(() => {})
        }
        return
      }

      // Bounded prefetch pipeline keeps up to `prefetchWindow` chunks ready/in-flight ahead of playback.
      const readyChunks = new Map<number, SynthesizeTtsChunkResponse>()
      const failedChunks = new Map<number, string>()
      type FetchOutcome =
        { ok: true; data: SynthesizeTtsChunkResponse } | { ok: false; message: string }
      const inFlight = new Map<number, Promise<FetchOutcome>>()
      let nextDispatchIdx = 0

      const pumpPrefetch = (playheadIdx: number): void => {
        if (disposed || token !== runSeq || activeSessionId !== sessionId) {
          return
        }
        while (
          nextDispatchIdx < sentences.length &&
          readyChunks.size + inFlight.size < prefetchWindow &&
          nextDispatchIdx - playheadIdx < prefetchWindow
        ) {
          const targetIdx = nextDispatchIdx
          nextDispatchIdx += 1
          const p = deps.client
            .synthesizeTtsChunk({
              sessionId,
              sentenceIndex: targetIdx,
              text: sentences[targetIdx],
              voiceId,
              speed
            })
            .then((chunkRes): FetchOutcome => {
              inFlight.delete(targetIdx)
              if (disposed || token !== runSeq || activeSessionId !== sessionId) {
                const msg = 'TTS session cancelled.'
                failedChunks.set(targetIdx, msg)
                return { ok: false, message: msg }
              }
              if (!chunkRes.ok) {
                failedChunks.set(targetIdx, chunkRes.error.message)
                return { ok: false, message: chunkRes.error.message }
              }
              if (!validateReceivedPcmChunk(chunkRes.data, activeSessionId)) {
                const msg = 'Received invalid or stale PCM audio chunk.'
                failedChunks.set(targetIdx, msg)
                return { ok: false, message: msg }
              }
              readyChunks.set(targetIdx, chunkRes.data)
              emitDiagnostic({
                stage: 'chunk_ready',
                audioSessionId: shortSid,
                sentenceIndex: targetIdx,
                sentenceCount: sentences.length,
                queueDepth: readyChunks.size,
                underrunCount: 0
              })
              return { ok: true, data: chunkRes.data }
            })
            .catch((err): FetchOutcome => {
              inFlight.delete(targetIdx)
              const msg = err instanceof Error ? err.message : 'TTS synthesis request failed.'
              failedChunks.set(targetIdx, msg)
              return { ok: false, message: msg }
            })
          inFlight.set(targetIdx, p)
        }
      }

      const waitForChunk = async (
        idx: number,
        playheadIdx: number
      ): Promise<SynthesizeTtsChunkResponse> => {
        pumpPrefetch(playheadIdx)
        const cached = readyChunks.get(idx)
        if (cached) {
          return cached
        }
        const errMsg = failedChunks.get(idx)
        if (errMsg !== undefined) {
          throw new Error(errMsg)
        }
        const pending = inFlight.get(idx)
        if (pending) {
          const outcome = await pending
          if (!outcome.ok) {
            throw new Error(outcome.message)
          }
          return outcome.data
        }
        throw new Error(`Missing synthesis task for sentence ${idx + 1}.`)
      }

      try {
        const sessionTurnStart = Date.now()
        pumpPrefetch(0)
        let chunk0WaitStart = sessionTurnStart
        const chunk0 = await waitForChunk(0, 0)
        if (disposed || token !== runSeq || activeSessionId !== sessionId) {
          return
        }

        const chunk0Rtf =
          typeof chunk0.synthesisMs === 'number' && chunk0.durationMs > 0
            ? chunk0.synthesisMs / chunk0.durationMs
            : rollingRtf
        rollingRtf = Number(
          Math.max(0.4, Math.min(3.0, 0.6 * rollingRtf + 0.4 * chunk0Rtf)).toFixed(3)
        )

        // Adaptive prebuffer: if measured synthesis is keeping pace (<= 1.08x) and chunk 0 spans
        // >= 1.8s, begin playback immediately; otherwise prebuffer chunk 1 to shield against gaps.
        const needsExtraPrebuffer =
          sentences.length > 1 &&
          (chunk0.durationMs < SHORT_CHUNK_THRESHOLD_MS || rollingRtf > PREBUFFER_RTF_THRESHOLD)
        if (needsExtraPrebuffer) {
          await waitForChunk(1, 0)
          if (disposed || token !== runSeq || activeSessionId !== sessionId) {
            return
          }
        }

        let nextStartTime = typeof ctx.currentTime === 'number' ? ctx.currentTime + 0.005 : 0
        let underrunCount = 0
        let totalPlaybackMs = 0
        let totalSynthesisMs = 0
        let firstAudioLatencyMs: number | undefined

        for (let idx = 0; idx < sentences.length; idx += 1) {
          if (disposed || token !== runSeq || activeSessionId !== sessionId) {
            return
          }

          const waitStart = idx === 0 ? chunk0WaitStart : Date.now()
          const chunk = await waitForChunk(idx, idx)
          readyChunks.delete(idx)
          if (disposed || token !== runSeq || activeSessionId !== sessionId) {
            return
          }

          const chunkSynthMs =
            typeof chunk.synthesisMs === 'number' ? chunk.synthesisMs : Date.now() - waitStart
          totalSynthesisMs += chunkSynthMs
          if (chunk.durationMs > 0 && chunkSynthMs > 0) {
            const sampleRtf = chunkSynthMs / chunk.durationMs
            rollingRtf = Number(
              Math.max(0.4, Math.min(3.0, 0.6 * rollingRtf + 0.4 * sampleRtf)).toFixed(3)
            )
          }

          // Immediately refill pipeline for upcoming chunks while this chunk plays.
          pumpPrefetch(idx + 1)

          if (ctx.state === 'suspended') {
            await ctx.resume()
          }

          const nowAudioTime = typeof ctx.currentTime === 'number' ? ctx.currentTime : 0
          const synthesisWaitMs = Date.now() - waitStart
          if (idx > 0 && nowAudioTime > nextStartTime + 0.015) {
            underrunCount += 1
            emitDiagnostic({
              stage: 'buffer_underrun',
              audioSessionId: shortSid,
              sentenceIndex: idx,
              sentenceCount: sentences.length,
              queueDepth: readyChunks.size,
              underrunCount,
              synthesisWaitMs,
              avgRtf: rollingRtf
            })
            nextStartTime = nowAudioTime + 0.005
          }

          const scheduledStart = Math.max(nowAudioTime, nextStartTime)
          const chunkDurationSec = chunk.samples.length / chunk.sampleRate
          nextStartTime = scheduledStart + chunkDurationSec
          totalPlaybackMs += chunk.durationMs

          if (firstAudioLatencyMs === undefined) {
            firstAudioLatencyMs = Date.now() - sessionTurnStart
          }

          if (currentState !== 'speaking') {
            setState('speaking', sessionId)
            void deps.client
              .reportTtsPlaybackState({ sessionId, state: 'speaking' })
              .catch(() => {})
            startRmsLoop(token)
          }

          emitDiagnostic({
            stage: 'chunk_playing',
            audioSessionId: shortSid,
            sentenceIndex: idx,
            sentenceCount: sentences.length,
            queueDepth: readyChunks.size,
            underrunCount,
            playbackDurationMs: chunk.durationMs,
            firstAudioLatencyMs,
            avgRtf: rollingRtf
          })

          // Schedule current chunk sequentially and await exact completion before stepping,
          // ensuring zero overlapping playback while upcoming chunks synthesize in parallel.
          await scheduleChunkPlayback(ctx, chunk, scheduledStart, token)
          chunk0WaitStart = Date.now()
        }

        if (disposed || token !== runSeq || activeSessionId !== sessionId) {
          return
        }

        stopRmsLoop()
        activeSessionId = null
        emitDiagnostic({
          stage: 'session_completed',
          audioSessionId: shortSid,
          sentenceCount: sentences.length,
          sentenceIndex: sentences.length - 1,
          queueDepth: 0,
          underrunCount,
          playbackDurationMs: totalPlaybackMs,
          firstAudioLatencyMs,
          totalSynthesisMs,
          avgRtf:
            totalPlaybackMs > 0
              ? Number((totalSynthesisMs / totalPlaybackMs).toFixed(3))
              : rollingRtf
        })
        setState('idle', null)
        await deps.client.stopTtsSession({ sessionId, reason: 'completed' }).catch(() => {})
      } catch (err) {
        if (disposed || token !== runSeq) {
          return
        }
        // Cancel any other in-flight requests cleanly and report failure loudly.
        detachAllSources()
        readyChunks.clear()
        const msg = err instanceof Error ? err.message : 'Speech playback failed.'
        activeSessionId = null
        emitDiagnostic({
          stage: 'session_error',
          audioSessionId: shortSid,
          sentenceIndex: 0,
          sentenceCount: sentences.length,
          queueDepth: 0,
          underrunCount: 0,
          cancellationReason: msg
        })
        setState('error', null)
        deps.callbacks.onError?.(msg)
        await deps.client.stopTtsSession({ sessionId, reason: 'playback_error' }).catch(() => {})
      }
    },

    stop,

    isSpeaking(): boolean {
      return currentState === 'speaking' || currentState === 'synthesizing'
    },

    getActiveSessionId(): string | null {
      return activeSessionId
    },

    getLastDiagnostic(): TtsPlaybackDiagnostic | null {
      return lastDiagnostic
    },

    dispose(): void {
      disposed = true
      runSeq += 1
      activeSessionId = null
      streamChunksBySession.clear()
      streamCompletedBySession.clear()
      wakeStreamWaiters()
      offAudioChunk?.()
      offStreamCompleted?.()
      detachAllSources()
      if (
        typeof navigator !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.removeEventListener === 'function'
      ) {
        navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange)
      }
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(() => {})
        audioContext = null
      }
    }
  }
}
