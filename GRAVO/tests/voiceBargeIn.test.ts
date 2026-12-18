import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import { createConversationService } from '../src/main/backend/services/conversationService'
import { createTtsSessionManager } from '../src/main/backend/services/ttsSessionManager'
import {
  createVoiceSessionManager,
  type PortLike,
  type VoiceWorkerLike
} from '../src/main/backend/services/voiceSessionManager'
import {
  validateStartVoiceSessionRequest,
  validateStopTtsSessionRequest
} from '../src/main/backend/validators'
import {
  createVoiceActivityService,
  type CircularBufferInstance,
  type VadEngineInstance
} from '../src/main/voice/voiceActivityService'
import { createTtsPlaybackController } from '../src/renderer/src/voice/ttsPlaybackController'
import {
  VOICE_BARGE_IN_CONFIRM_FRAMES,
  VOICE_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type TtsStateChangedEvent,
  type VoiceTranscriptEvent,
  type VoiceVadEvent
} from '../src/shared/voice'

class ScriptedVad implements VadEngineInstance {
  detected = false
  segments: Array<{ start: number; samples: Float32Array }> = []
  totalAccepted = 0
  cleared = false
  resetCalled = false
  flushed = false

  acceptWaveform(samples: Float32Array): void {
    this.totalAccepted += samples.length
  }
  isEmpty(): boolean {
    return this.segments.length === 0
  }
  isDetected(): boolean {
    return this.detected
  }
  front(): { start: number; samples: Float32Array } {
    return this.segments[0]
  }
  pop(): void {
    this.segments.shift()
  }
  clear(): void {
    this.cleared = true
    this.segments = []
    this.detected = false
  }
  reset(): void {
    this.resetCalled = true
    this.detected = false
  }
  flush(): void {
    this.flushed = true
  }
}

class MemoryCircularBuffer implements CircularBufferInstance {
  private buf: number[] = []
  private headIdx = 0
  constructor(private readonly cap: number) {}

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i += 1) {
      this.buf.push(samples[i])
    }
    if (this.buf.length > this.cap) {
      const overflow = this.buf.length - this.cap
      this.buf.splice(0, overflow)
      this.headIdx += overflow
    }
  }
  get(startIndex: number, n: number): Float32Array {
    const offset = startIndex - this.headIdx
    if (offset < 0 || offset + n > this.buf.length) return new Float32Array(0)
    return Float32Array.from(this.buf.slice(offset, offset + n))
  }
  pop(n: number): void {
    const cut = Math.min(n, this.buf.length)
    this.buf.splice(0, cut)
    this.headIdx += cut
  }
  size(): number {
    return this.buf.length
  }
  head(): number {
    return this.headIdx
  }
  reset(): void {
    this.buf = []
    this.headIdx = 0
  }
}

class MockChannelPort implements PortLike {
  private listener: ((event: { data: unknown }) => void) | null = null
  closed = false
  started = false
  on(_event: 'message', listener: (event: { data: unknown }) => void): void {
    this.listener = listener
  }
  start(): void {
    this.started = true
  }
  close(): void {
    this.closed = true
  }
  emitData(data: unknown): void {
    if (!this.closed && this.started) {
      this.listener?.({ data })
    }
  }
}

class InteractiveVoiceWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  private msgListeners: Array<(msg: unknown) => void> = []
  private exitListeners: Array<(code: number) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
    const obj = message as { type?: string }
    if (obj.type === 'init') {
      queueMicrotask(() => {
        this.emit({ type: 'ready', sttState: 'ready', sttModelId: 'sherpa-onnx-whisper-base.en' })
      })
    }
  }
  on(
    event: 'message' | 'exit',
    listener: ((msg: unknown) => void) | ((code: number) => void)
  ): void {
    if (event === 'message') this.msgListeners.push(listener as (msg: unknown) => void)
    else this.exitListeners.push(listener as (code: number) => void)
  }
  kill(): void {
    this.killed = true
  }
  emit(msg: unknown): void {
    for (const l of this.msgListeners) l(msg)
  }
}

class InteractiveTtsWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  delayMs = 0
  private msgListeners: Array<(msg: unknown) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
    const obj = message as {
      type?: string
      sessionId?: string
      requestId?: string
      sentenceIndex?: number
    }
    if (obj.type === 'init') {
      queueMicrotask(() =>
        this.emit({
          type: 'ready',
          ttsState: 'ready',
          modelId: 'kokoro-int8-en-v0_19',
          sampleRate: 24000
        })
      )
    } else if (obj.type === 'synthesize') {
      const send = (): void => {
        this.emit({
          type: 'chunk',
          sessionId: obj.sessionId,
          requestId: obj.requestId,
          sentenceIndex: obj.sentenceIndex,
          sampleRate: 24000,
          channels: 1,
          samples: new Float32Array(2400).fill(0.1),
          durationMs: 100,
          synthesisMs: 15
        })
      }
      if (this.delayMs > 0) setTimeout(send, this.delayMs)
      else queueMicrotask(send)
    }
  }
  on(event: 'message' | 'exit', listener: (arg: never) => void): void {
    if (event === 'message') this.msgListeners.push(listener as (msg: unknown) => void)
  }
  kill(): void {
    this.killed = true
  }
  emit(msg: unknown): void {
    for (const l of this.msgListeners) l(msg)
  }
}

test('Phase 4E validators accept barge_in voice mode and barge_in stop reasons safely', () => {
  assert.equal(
    validateStartVoiceSessionRequest({
      sampleRate: VOICE_SAMPLE_RATE,
      mode: 'barge_in',
      ttsActive: true
    }).ok,
    true
  )
  assert.equal(
    validateStartVoiceSessionRequest({
      sampleRate: VOICE_SAMPLE_RATE,
      mode: 'invalid_mode'
    }).ok,
    false
  )
  assert.equal(
    validateStopTtsSessionRequest({ sessionId: 'session_valid_123', reason: 'barge_in' }).ok,
    true
  )
})

test('Phase 4E VoiceActivityService detects sustained speech barge-in, rejects low-level echo/noise, suppresses silence during TTS, and recovers pre-speech audio', () => {
  const vad = new ScriptedVad()
  const svc = createVoiceActivityService({
    modelPath: 'silero_vad.onnx',
    initialSilenceTimeoutMs: 8000,
    preSpeechMs: 500,
    factory: {
      createVad: () => vad,
      createCircularBuffer: (cap) => new MemoryCircularBuffer(cap)
    }
  })

  svc.startSession({ nowMs: 1000, mode: 'barge_in', suppressSilenceTimeout: true })

  // 1. Silence timeout suppressed while TTS is speaking (even > 8s elapsed)
  const silentFrame = new Float32Array(VOICE_FRAME_SAMPLES)
  const atNineSeconds = svc.processFrame(silentFrame, 10_000)
  assert.equal(
    atNineSeconds.events.some((e) => e.type === 'silence'),
    false
  )

  // 2. Transient sub-threshold / echo bleed frames while detected do not interrupt TTS
  vad.detected = true
  const echoBleedFrame = new Float32Array(VOICE_FRAME_SAMPLES).fill(0.005) // normalized ~0.0225 < 0.08
  for (let i = 0; i < 6; i += 1) {
    const res = svc.processFrame(echoBleedFrame, 10_100 + i * 32)
    assert.equal(
      res.events.some((e) => e.type === 'speech-start'),
      false
    )
  }
  // Spurious short VAD segment prior to confirmation is discarded silently
  vad.segments.push({ start: 0, samples: echoBleedFrame })
  const discarded = svc.processFrame(echoBleedFrame, 10_300)
  assert.equal(discarded.events.length, 0)

  // 3. Sustained louder user speech above barge-in RMS triggers speech-start(bargeIn: true)
  const userSpeechFrame = new Float32Array(VOICE_FRAME_SAMPLES).fill(0.08) // normalized ~0.36 >= 0.08
  vad.detected = true
  let triggered = false
  for (let i = 0; i < VOICE_BARGE_IN_CONFIRM_FRAMES + 1; i += 1) {
    const res = svc.processFrame(userSpeechFrame, 10_400 + i * 32)
    const startEv = res.events.find((e) => e.type === 'speech-start')
    if (startEv) {
      assert.equal(startEv.bargeIn, true)
      triggered = true
    }
  }
  assert.equal(triggered, true)

  // 4. Completed barge-in utterance emits speech-end and preserves pre-speech audio
  vad.detected = false
  vad.segments.push({
    start: VOICE_FRAME_SAMPLES * 4,
    samples: new Float32Array(VOICE_FRAME_SAMPLES * 3).fill(0.08)
  })
  const endRes = svc.processFrame(silentFrame, 11_100)
  const endEv = endRes.events.find((e) => e.type === 'speech-end')
  assert.ok(endEv)
  assert.ok((endEv.completedSegment?.length ?? 0) > VOICE_FRAME_SAMPLES * 3)

  // 5. Post-TTS silence suppression removal restarts 8s window cleanly from current timestamp
  svc.startSession({ nowMs: 20_000, mode: 'barge_in', suppressSilenceTimeout: true })
  svc.setSilenceTimeoutSuppressed(false, 25_000)
  assert.equal(
    svc.processFrame(silentFrame, 32_999).events.some((e) => e.type === 'silence'),
    false
  )
  assert.equal(
    svc.processFrame(silentFrame, 33_000).events.some((e) => e.type === 'silence'),
    true
  )
})

test('Phase 4E TtsPlaybackController stops immediately on barge-in, cancels prefetched/queued chunks, discards stale async synthesis, handles rapid calls, and preserves normal playback', async () => {
  const origWindow = globalThis.window
  const origAudioContext = globalThis.AudioContext
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame

  const activeStopCalls: Array<{ sessionId?: string; reason?: string }> = []
  let sourceStopCount = 0
  let delayedChunkResolve: ((res: unknown) => void) | null = null
  const states: string[] = []
  const levels: number[] = []

  class BargeAudioContext {
    state = 'running'
    currentTime = 0
    destination = {}
    async resume(): Promise<void> {
      this.state = 'running'
    }
    async close(): Promise<void> {
      this.state = 'closed'
    }
    createAnalyser(): {
      fftSize: number
      connect: () => void
      getFloatTimeDomainData: (arr: Float32Array) => void
    } {
      return {
        fftSize: 1024,
        connect: () => {},
        getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0.15)
      }
    }
    createBuffer(_ch: number, len: number): { getChannelData: () => Float32Array } {
      const ch = new Float32Array(len)
      return { getChannelData: () => ch }
    }
    createBufferSource(): {
      buffer: unknown
      onended: (() => void) | null
      connect: () => void
      disconnect: () => void
      start: () => void
      stop: () => void
    } {
      const src = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {
          sourceStopCount += 1
        }
      }
      return src
    }
  }

  try {
    Object.assign(globalThis, {
      window: {},
      AudioContext: BargeAudioContext,
      requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 4) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id)
    })

    let synthDelayChunk1 = true
    let playedSentenceIndices = 0
    const controller = createTtsPlaybackController({
      prefetchWindow: 3,
      client: {
        startTtsSession: async (req) => ({
          ok: true,
          data: {
            sessionId: req.text.includes('normal') ? 'session_tts_norm01' : 'session_tts_barg01',
            sentences: [
              'First spoken sentence.',
              'Second prefetched sentence.',
              'Third queued sentence.'
            ],
            voiceId: 3,
            speed: 1.0,
            truncated: false
          },
          timestamp: ''
        }),
        synthesizeTtsChunk: async (req) => {
          if (req.sentenceIndex === 1 && synthDelayChunk1) {
            return (await new Promise<unknown>((resolve) => {
              delayedChunkResolve = resolve
            })) as never
          }
          return {
            ok: true,
            data: {
              sessionId: req.sessionId,
              sentenceIndex: req.sentenceIndex,
              sampleRate: 24000,
              channels: 1,
              samples: new Float32Array(2400).fill(0.1),
              durationMs: 2000,
              synthesisMs: 120
            },
            timestamp: ''
          }
        },
        stopTtsSession: async (req) => {
          activeStopCalls.push(req)
          return { ok: true, data: { stopped: true }, timestamp: '' }
        },
        reportTtsPlaybackState: async () => ({})
      },
      callbacks: {
        onStateChanged: (st) => states.push(st),
        onAudioLevel: (lvl) => levels.push(lvl)
      }
    })

    // Start speaking turn; chunk 0 starts playing while chunk 1 is delayed in-flight
    const speakPromise = controller.speakResponse('interruptible turn')
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(controller.isSpeaking(), true)

    // Measure interruption latency + rapid repeated calls
    const cancelT0 = performance.now()
    await Promise.all([
      controller.stop('barge_in'),
      controller.stop('barge_in'),
      controller.stop('barge_in')
    ])
    const cancelElapsedMs = performance.now() - cancelT0
    assert.ok(cancelElapsedMs < 50)
    assert.equal(controller.isSpeaking(), false)
    assert.equal(sourceStopCount, 1)
    assert.equal(levels[levels.length - 1], 0)
    // Stale stopTtsSession IPC sent at most once for the active session
    const bargeStops = activeStopCalls.filter((c) => c.reason === 'barge_in')
    assert.equal(bargeStops.length, 1)

    // Resolving delayed stale Chunk 1 AFTER barge-in must not play or revive speaking state
    const triggerDelayed = delayedChunkResolve as ((res: unknown) => void) | null
    triggerDelayed?.({
      ok: true,
      data: {
        sessionId: 'session_tts_barg01',
        sentenceIndex: 1,
        sampleRate: 24000,
        channels: 1,
        samples: new Float32Array(2400).fill(0.1),
        durationMs: 2000,
        synthesisMs: 120
      },
      timestamp: ''
    })
    await speakPromise
    assert.equal(controller.isSpeaking(), false)
    assert.equal(controller.getLastDiagnostic()?.stage, 'session_cancelled')

    // Normal uninterrupted playback still completes all chunks cleanly
    class AutoEndAudioContext extends BargeAudioContext {
      createBufferSource(): {
        buffer: unknown
        onended: (() => void) | null
        connect: () => void
        disconnect: () => void
        start: () => void
        stop: () => void
      } {
        const src = {
          buffer: null as unknown,
          onended: null as (() => void) | null,
          connect: (): void => {},
          disconnect: (): void => {},
          start: (): void => {
            playedSentenceIndices += 1
            setTimeout(() => src.onended?.(), 5)
          },
          stop: (): void => {
            sourceStopCount += 1
          }
        }
        return src
      }
    }
    // Wait: assign AutoEnd class after closing context? Even simpler: override AudioContext directly via dispose + re-init
    controller.dispose()
    Object.assign(globalThis, { AudioContext: AutoEndAudioContext })
    synthDelayChunk1 = false
    const normalController = createTtsPlaybackController({
      prefetchWindow: 3,
      client: {
        startTtsSession: async () => ({
          ok: true,
          data: {
            sessionId: 'session_tts_norm02',
            sentences: ['One.', 'Two.', 'Three.'],
            voiceId: 3,
            speed: 1.0,
            truncated: false
          },
          timestamp: ''
        }),
        synthesizeTtsChunk: async (req) => ({
          ok: true,
          data: {
            sessionId: req.sessionId,
            sentenceIndex: req.sentenceIndex,
            sampleRate: 24000,
            channels: 1,
            samples: new Float32Array(2400).fill(0.1),
            durationMs: 2000,
            synthesisMs: 120
          },
          timestamp: ''
        }),
        stopTtsSession: async () => ({ ok: true, data: { stopped: true }, timestamp: '' }),
        reportTtsPlaybackState: async () => ({})
      },
      callbacks: { onStateChanged: () => {}, onAudioLevel: () => {} }
    })
    await normalController.speakResponse('normal uninterrupted')
    assert.equal(playedSentenceIndices, 3)
    assert.equal(normalController.getLastDiagnostic()?.stage, 'session_completed')
    normalController.dispose()
  } finally {
    Object.assign(globalThis, {
      window: origWindow,
      AudioContext: origAudioContext,
      requestAnimationFrame: origRaf,
      cancelAnimationFrame: origCancelRaf
    })
  }
})

test('Phase 4E integrated pipeline handles barge-in TTS cancellation, STT -> ConversationService routing, stale-turn abort, failed-STT recovery, and shutdown', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const voiceWorker = new InteractiveVoiceWorker()
  const ttsWorker = new InteractiveTtsWorker()
  const ports: MockChannelPort[] = []
  const vadEvents: VoiceVadEvent[] = []
  const transcripts: VoiceTranscriptEvent[] = []
  const turnOutcomes: Array<{ sessionId: string; ok: boolean; replyText?: string }> = []
  const ttsStates: TtsStateChangedEvent[] = []

  let resolveSlowLlm: (() => void) | null = null
  let llmCallCount = 0
  const convSvc = createConversationService({
    generateResponse: async (prompt) => {
      llmCallCount += 1
      if (prompt === 'Slow interrupted turn') {
        await new Promise<void>((resolve) => {
          resolveSlowLlm = resolve
        })
      }
      return {
        ok: true,
        providerId: 'moss',
        providerName: 'Moss Inference',
        model: 'moss/fastlane-1',
        text: `Reply to ${prompt}`,
        fallbackUsed: false
      }
    },
    getRegistryStatus: () => ({
      overallState: 'connected',
      activeProviderId: 'moss',
      providers: []
    })
  })

  let activeVoiceManager: ReturnType<typeof createVoiceSessionManager> | null = null
  const tts = createTtsSessionManager({
    logger,
    ttsModelDir: 'fake-tts',
    inspectTtsModel: () => ({ status: 'installed', setupInstructions: '' }),
    spawnWorker: () => ttsWorker,
    emitStateChanged: (ev) => {
      ttsStates.push(ev)
      activeVoiceManager?.setTtsPlaybackActive(
        ev.state === 'speaking' || ev.state === 'synthesizing'
      )
    }
  })

  const voiceRef = createVoiceSessionManager({
    logger,
    modelPath: 'silero_vad.onnx',
    sttModelDir: 'fake-stt',
    inspectSttModel: () => ({ status: 'installed' }),
    spawnWorker: () => voiceWorker,
    createChannel: () => {
      const ch = { port1: new MockChannelPort(), port2: new MockChannelPort() }
      ports.push(ch.port1)
      return ch
    },
    emitStateChanged: () => {},
    emitVadEvent: (ev) => vadEvents.push(ev),
    emitTranscript: (ev) => transcripts.push(ev),
    emitTurnCompleted: (ev) =>
      turnOutcomes.push({ sessionId: ev.sessionId, ok: ev.ok, replyText: ev.response?.replyText }),
    onBargeInDetected: () => {
      tts.stopSession({ reason: 'barge_in' })
    },
    onTranscriptSubmit: (prompt, options) => convSvc.sendPrompt(prompt, options)
  })
  activeVoiceManager = voiceRef

  // 1. Start TTS session cleanly (worker synthesis in progress)
  ttsWorker.delayMs = 40
  const ttsStart = await tts.startSession({
    text: 'Long explanation that the user will interrupt mid-playback. Second part continues.'
  })
  assert.equal(ttsStart.ok, true)
  if (!ttsStart.ok) return
  assert.equal(tts.getStatus().activeState, 'synthesizing')
  tts.reportPlaybackState(ttsStart.data.sessionId, 'speaking')
  assert.equal(tts.getStatus().activeState, 'speaking')

  // Pending pre-dispatched chunk promise rejects cleanly on barge-in
  const pendingSynth = tts.synthesizeChunk({
    sessionId: ttsStart.data.sessionId,
    sentenceIndex: 0,
    text: ttsStart.data.sentences[0]
  })

  // 2. Start barge-in monitoring voice session & simulate Silero speech-start(bargeIn: true)
  const voiceStart = await voiceRef.startSession(
    { sampleRate: VOICE_SAMPLE_RATE, mode: 'barge_in', ttsActive: true },
    () => {}
  )
  assert.equal(voiceStart.ok, true)
  if (!voiceStart.ok) return
  const sid1 = voiceStart.data.sessionId

  voiceWorker.emit({
    type: 'vad-event',
    sessionId: sid1,
    eventType: 'speech-start',
    bargeIn: true,
    rmsLevel: 0.42
  })

  // TTS stopped immediately on main process with reason: 'barge_in' & pending synth rejected cleanly
  assert.equal(tts.getStatus().activeState, 'idle')
  assert.equal(ttsStates[ttsStates.length - 1]?.reason, 'barge_in')
  const cancelledSynthRes = await pendingSynth
  assert.equal(cancelledSynthRes.ok, false)

  // 3. Interrupted speech finishes -> STT completes -> ConversationService receives transcript
  voiceWorker.emit({
    type: 'vad-event',
    sessionId: sid1,
    eventType: 'speech-end',
    sampleCount: 16000
  })
  voiceWorker.emit({
    type: 'stt-result',
    sessionId: sid1,
    status: 'ok',
    text: 'Check provider status',
    durationMs: 120,
    audioDurationMs: 1000
  })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(
    transcripts.some((t) => t.status === 'ok' && t.text === 'Check provider status'),
    true
  )
  assert.equal(
    turnOutcomes.some(
      (o) => o.sessionId === sid1 && o.ok && o.replyText === 'Reply to Check provider status'
    ),
    true
  )
  assert.equal(convSvc.listDrafts().length, 1)

  // 4. Stale in-flight LLM turn aborted when user stops mic / interrupts mid-thinking
  const startSlow = await voiceRef.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(startSlow.ok, true)
  if (!startSlow.ok) return
  const sidSlow = startSlow.data.sessionId
  voiceWorker.emit({
    type: 'stt-result',
    sessionId: sidSlow,
    status: 'ok',
    text: 'Slow interrupted turn',
    durationMs: 80,
    audioDurationMs: 800
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(llmCallCount, 2)
  voiceRef.stopSession({ sessionId: sidSlow, reason: 'user_stop' })
  const releaseSlow = resolveSlowLlm as (() => void) | null
  releaseSlow?.()
  await new Promise((r) => setTimeout(r, 20))
  // Aborted slow turn never added a stale draft or emitted a completion
  assert.equal(convSvc.listDrafts().length, 1)
  assert.equal(
    turnOutcomes.some((o) => o.sessionId === sidSlow),
    false
  )

  // 5. Failed transcription recovers cleanly on subsequent turn
  const startErr = await voiceRef.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(startErr.ok, true)
  if (!startErr.ok) return
  const sidErr = startErr.data.sessionId
  voiceWorker.emit({
    type: 'stt-result',
    sessionId: sidErr,
    status: 'error',
    durationMs: 10,
    audioDurationMs: 500,
    message: 'Synthetic STT failure'
  })
  assert.equal(voiceRef.getStatus().activeState, 'error')

  const startRecover = await voiceRef.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(startRecover.ok, true)
  if (!startRecover.ok) return
  assert.equal(voiceRef.getStatus().activeState, 'listening')

  // 6. Logs never contain transcripts or raw audio, and shutdown kills both workers cleanly
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('Check provider status'), false)
  assert.equal(serializedLogs.includes('Slow interrupted turn'), false)

  voiceRef.shutdown()
  tts.shutdown()
  assert.equal(voiceWorker.killed, true)
  assert.equal(ttsWorker.killed, true)
  assert.equal(
    ports.every((p) => p.closed),
    true
  )
})
