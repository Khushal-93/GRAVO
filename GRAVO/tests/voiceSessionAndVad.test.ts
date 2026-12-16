import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createAppLogger } from '../src/main/backend/logger'
import {
  createVoiceSessionManager,
  type ChannelPairLike,
  type PortLike,
  type VoiceWorkerLike
} from '../src/main/backend/services/voiceSessionManager'
import {
  computeNormalizedRms,
  createVoiceActivityService,
  type SherpaVadFactory
} from '../src/main/voice/voiceActivityService'
import { classifyCaptureError } from '../src/renderer/src/voice/audioCaptureController'
import type { VoiceStateChangedEvent, VoiceVadEvent } from '../src/shared/voice'

class FakePort implements PortLike {
  closed = false
  started = false
  private listeners: Array<(event: { data: unknown }) => void> = []

  on(_event: 'message', listener: (event: { data: unknown }) => void): void {
    this.listeners.push(listener)
  }

  emitMessage(data: unknown): void {
    if (this.closed) return
    for (const l of this.listeners) {
      l({ data })
    }
  }

  start(): void {
    this.started = true
  }

  close(): void {
    this.closed = true
  }
}

class FakeWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  private msgListeners: Array<(msg: unknown) => void> = []
  private exitListeners: Array<(code: number) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
    const obj = message as { type?: string }
    if (obj.type === 'init') {
      queueMicrotask(() =>
        this.emitMessage({
          type: 'ready',
          sttState: 'ready',
          sttModelId: 'sherpa-onnx-whisper-base.en'
        })
      )
    }
  }

  on(
    event: 'message' | 'exit',
    listener: ((msg: unknown) => void) | ((code: number) => void)
  ): void {
    if (event === 'message') {
      this.msgListeners.push(listener as (msg: unknown) => void)
    } else {
      this.exitListeners.push(listener as (code: number) => void)
    }
  }

  emitMessage(msg: unknown): void {
    for (const l of this.msgListeners) l(msg)
  }

  emitExit(code: number): void {
    for (const l of this.exitListeners) l(code)
  }

  kill(): void {
    this.killed = true
  }
}

test('computeNormalizedRms returns 0 on silence and real bounded [0, 1] values on speech', () => {
  assert.equal(computeNormalizedRms(new Float32Array(512)), 0)
  assert.equal(computeNormalizedRms(new Float32Array(512).fill(0.0005)), 0)

  const midSpeech = computeNormalizedRms(new Float32Array(512).fill(0.1))
  assert.ok(midSpeech > 0.3 && midSpeech < 0.6)

  const loudSpeech = computeNormalizedRms(new Float32Array(512).fill(0.9))
  assert.equal(loudSpeech, 1)
})

test('VoiceActivityService handles speech-start, speech-end, 8s silence timeout, and 30s max utterance', () => {
  let detected = false
  let flushedCount = 0
  const segments: Float32Array[] = []
  let ringSamples: number[] = []

  const factory: SherpaVadFactory = {
    createVad: () => ({
      acceptWaveform: (samples) => {
        const rms = computeNormalizedRms(samples)
        if (rms > 0.1) {
          detected = true
        } else if (detected) {
          detected = false
          segments.push(new Float32Array(1600))
        }
      },
      isEmpty: () => segments.length === 0,
      isDetected: () => detected,
      front: () => ({ start: 0, samples: segments[0] }),
      pop: () => {
        segments.shift()
      },
      clear: () => {
        segments.length = 0
      },
      reset: () => {
        detected = false
        segments.length = 0
      },
      flush: () => {
        flushedCount += 1
        detected = false
        segments.push(new Float32Array(16000))
      }
    }),
    createCircularBuffer: (capacity) => ({
      push: (s) => {
        ringSamples.push(...s)
      },
      get: (start, n) => new Float32Array(ringSamples.slice(start, start + n)),
      pop: (n) => {
        ringSamples.splice(0, n)
      },
      size: () => Math.min(ringSamples.length, capacity * 2),
      head: () => 0,
      reset: () => {
        ringSamples = []
      }
    })
  }

  const vad = createVoiceActivityService({
    modelPath: 'silero_vad.onnx',
    factory,
    initialSilenceTimeoutMs: 8000,
    maxUtteranceSec: 1
  })

  vad.startSession(1000)

  // Initial silence -> no timeout before 8000ms
  const quiet = vad.processFrame(new Float32Array(512), 5000)
  assert.equal(quiet.rmsLevel, 0)
  assert.equal(quiet.events.length, 0)

  // Silence timeout at 8000ms
  const timedOut = vad.processFrame(new Float32Array(512), 9000)
  assert.equal(timedOut.events[0]?.type, 'silence')

  // New session: speech-start -> max utterance flush -> speech-end
  vad.startSession(10000)
  const speechFrame = new Float32Array(512).fill(0.2)
  const startOut = vad.processFrame(speechFrame, 10100)
  assert.equal(startOut.speechActive, true)
  assert.ok(startOut.rmsLevel > 0)
  assert.equal(startOut.events[0]?.type, 'speech-start')

  // Feed until 1 second (16000 samples) triggers max utterance flush
  let sawEnd = false
  for (let i = 0; i < 32; i += 1) {
    const out = vad.processFrame(speechFrame, 10200 + i * 32)
    if (out.events.some((e) => e.type === 'speech-end')) {
      sawEnd = true
      break
    }
  }
  assert.equal(flushedCount, 1)
  assert.equal(sawEnd, true)
})

test('VoiceSessionManager manages port lifecycle, rate limits, silence timeout, worker crash, and disconnect', async () => {
  const logger = createAppLogger({ isDev: false, sink: () => {} })
  const workers: FakeWorker[] = []
  const ports: FakePort[] = []
  const stateEvents: VoiceStateChangedEvent[] = []
  const vadEvents: VoiceVadEvent[] = []
  let now = 1000

  const manager = createVoiceSessionManager({
    logger,
    modelPath: 'resources/voice/vad/silero_vad.onnx',
    sttModelDir: 'mock-stt-dir',
    inspectSttModel: () => ({ status: 'installed' }),
    spawnWorker: () => {
      const w = new FakeWorker()
      workers.push(w)
      return w
    },
    createChannel: (): ChannelPairLike<FakePort> => {
      const p1 = new FakePort()
      const p2 = new FakePort()
      ports.push(p1)
      return { port1: p1, port2: p2 }
    },
    emitStateChanged: (e) => stateEvents.push(e),
    emitVadEvent: (e) => vadEvents.push(e),
    nowMs: () => now
  })

  let attachedSessionId = ''
  const startRes = await manager.startSession({ sampleRate: 16000 }, (_port, sid) => {
    attachedSessionId = sid
  })
  assert.equal(startRes.ok, true)
  assert.ok(attachedSessionId.length > 0)
  assert.equal(manager.isMediaAccessAllowed(), true)
  assert.equal(ports[0].started, true)

  // Valid frame forwarded; rate limit blocks > 100 frames in 1s window
  const frame = new Float32Array(512).fill(0.15)
  for (let i = 0; i < 105; i += 1) {
    const ok = manager.handleIncomingAudioMessage({
      sessionId: attachedSessionId,
      sampleRate: 16000,
      samples: frame
    })
    assert.equal(ok, i < 100)
  }

  // Next second resets rate window
  now += 1000
  assert.equal(
    manager.handleIncomingAudioMessage({
      sessionId: attachedSessionId,
      sampleRate: 16000,
      samples: frame
    }),
    true
  )

  // VAD speech-start and speech-end state transitions close capture port and enter transcribing
  workers[0].emitMessage({
    type: 'vad-event',
    sessionId: attachedSessionId,
    eventType: 'speech-start',
    rmsLevel: 0.42
  })
  workers[0].emitMessage({
    type: 'vad-event',
    sessionId: attachedSessionId,
    eventType: 'speech-end',
    sampleCount: 16000
  })
  assert.equal(manager.getStatus().activeState, 'processing')
  assert.equal(manager.getStatus().processingStage, 'transcribing')
  assert.equal(ports[0].closed, true)

  // Empty STT result returns cleanly to idle; start a fresh session for silence timeout
  workers[0].emitMessage({
    type: 'stt-result',
    sessionId: attachedSessionId,
    status: 'empty',
    durationMs: 40,
    audioDurationMs: 1000
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(manager.getStatus().activeState, 'idle')

  let silenceSessionId = ''
  const startSilence = await manager.startSession({ sampleRate: 16000 }, (_port, sid) => {
    silenceSessionId = sid
  })
  assert.equal(startSilence.ok, true)

  // Silence timeout closes session and port
  workers[0].emitMessage({
    type: 'vad-event',
    sessionId: silenceSessionId,
    eventType: 'silence',
    message: 'No speech detected within 8 seconds.'
  })
  assert.equal(ports[1].closed, true)
  assert.equal(manager.getStatus().activeState, 'idle')
  assert.equal(manager.isMediaAccessAllowed(), false)

  // Start next session, then simulate device disconnection
  const start2 = await manager.startSession({ sampleRate: 16000 }, () => {})
  assert.equal(start2.ok, true)
  manager.reportDeviceStatus({
    micAvailable: false,
    errorCode: 'DEVICE_DISCONNECTED',
    errorMessage: 'Microphone disconnected.'
  })
  assert.equal(ports[2].closed, true)
  assert.equal(manager.getStatus().activeState, 'error')
  assert.equal(
    vadEvents.some((e) => e.type === 'device-error'),
    true
  )

  // Recover device status, start next session, then simulate UtilityProcess crash
  manager.reportDeviceStatus({ micAvailable: true, permissionState: 'granted' })
  const start3 = await manager.startSession({ sampleRate: 16000 }, () => {})
  assert.equal(start3.ok, true)
  workers[0].emitExit(1)
  assert.equal(ports[3].closed, true)
  assert.equal(manager.getStatus().vadState, 'error')
  assert.equal(manager.getStatus().activeState, 'error')
  assert.equal(
    vadEvents.some((e) => e.type === 'vad-error'),
    true
  )

  // Respawn a fresh worker on new session and verify clean shutdown kills live worker & closes port
  const start4 = await manager.startSession({ sampleRate: 16000 }, () => {})
  assert.equal(start4.ok, true)
  assert.equal(workers.length, 2)

  manager.shutdown()
  assert.equal(workers[1].killed, true)
  assert.equal(ports[4].closed, true)
  assert.ok(stateEvents.length > 0)
})

test('ParticleAgent and VoiceOrb contain no synthetic sine-wave loudness loop and capture errors classify cleanly', () => {
  const particleSrc = readFileSync(
    join(process.cwd(), 'src/renderer/src/components/ui/particle-agent.tsx'),
    'utf8'
  )
  assert.equal(particleSrc.includes('phrase * syllable'), false)
  assert.equal(particleSrc.includes("state !== 'listening' && state !== 'voice'"), true)

  const orbSrc = readFileSync(
    join(process.cwd(), 'src/renderer/src/components/VoiceOrb.tsx'),
    'utf8'
  )
  assert.equal(orbSrc.includes('level={audioLevel ?? 0}'), true)

  const denied = classifyCaptureError(new DOMException('Permission denied', 'NotAllowedError'))
  assert.equal(denied.code, 'PERMISSION_DENIED')
  assert.equal(denied.permissionState, 'denied')

  const missing = classifyCaptureError(new DOMException('No device', 'NotFoundError'))
  assert.equal(missing.code, 'NO_MICROPHONE')

  const busy = classifyCaptureError(new DOMException('Busy', 'NotReadableError'))
  assert.equal(busy.code, 'DEVICE_BUSY')
})

function createStrictCircularBuffer(capacity: number): {
  push: (samples: Float32Array) => void
  get: (startIndex: number, n: number) => Float32Array
  pop: (n: number) => void
  size: () => number
  head: () => number
  reset: () => void
} {
  let headIdx = 0
  const data: number[] = []
  return {
    push(samples: Float32Array): void {
      for (let i = 0; i < samples.length; i += 1) {
        data.push(samples[i])
      }
      if (data.length > capacity) {
        const overflow = data.length - capacity
        data.splice(0, overflow)
        headIdx += overflow
      }
    },
    get(startIndex: number, n: number): Float32Array {
      const offset = startIndex - headIdx
      assert.ok(offset >= 0 && offset + n <= data.length, `Out-of-range get(${startIndex}, ${n})`)
      return new Float32Array(data.slice(offset, offset + n))
    },
    pop(n: number): void {
      const count = Math.min(n, data.length)
      data.splice(0, count)
      headIdx += count
    },
    size: () => data.length,
    head: () => headIdx,
    reset: () => {
      data.length = 0
      headIdx = 0
    }
  }
}

test('VoiceActivityService recovers non-overlapping pre-speech audio, handles wraparound, session start, and cleanup', () => {
  let globalSampleCursor = 0
  let speechStartAt = -1
  let detected = false
  const streamValues: number[] = []
  const segments: Array<{ start: number; samples: Float32Array }> = []
  let activeSegStart = 0
  let activeSegEnd = 0
  let triggerAt = -1
  let endAt = -1

  const factory: SherpaVadFactory = {
    createVad: () => ({
      acceptWaveform: (samples) => {
        for (let i = 0; i < samples.length; i += 1) {
          streamValues.push(samples[i])
        }
        const frameStart = globalSampleCursor
        globalSampleCursor += samples.length
        if (triggerAt >= 0 && frameStart <= triggerAt && globalSampleCursor > triggerAt) {
          detected = true
          activeSegStart = speechStartAt >= 0 ? speechStartAt : frameStart
        }
        if (endAt >= 0 && globalSampleCursor >= endAt) {
          detected = false
          activeSegEnd = endAt
          segments.push({
            start: activeSegStart,
            samples: new Float32Array(streamValues.slice(activeSegStart, activeSegEnd))
          })
          triggerAt = -1
          endAt = -1
        }
      },
      isEmpty: () => segments.length === 0,
      isDetected: () => detected,
      front: () => segments[0],
      pop: () => {
        segments.shift()
      },
      clear: () => {
        segments.length = 0
      },
      reset: () => {
        globalSampleCursor = 0
        streamValues.length = 0
        segments.length = 0
        detected = false
      },
      flush: () => {}
    }),
    createCircularBuffer: (capacity) => createStrictCircularBuffer(capacity)
  }

  const vad = createVoiceActivityService({
    modelPath: 'silero_vad.onnx',
    factory,
    preSpeechMs: 500,
    maxUtteranceSec: 2
  })

  function feedIndexedFrames(
    startSample: number,
    frameCount: number
  ): ReturnType<typeof vad.processFrame>[] {
    const results: ReturnType<typeof vad.processFrame>[] = []
    for (let f = 0; f < frameCount; f += 1) {
      const frame = new Float32Array(512)
      const base = startSample + f * 512
      for (let i = 0; i < 512; i += 1) {
        frame[i] = base + i
      }
      results.push(vad.processFrame(frame, 1000 + f * 32))
    }
    return results
  }

  // Case 1: Normal pre-speech recovery (500 ms = 8000 samples before segment.start = 16000) without overlap
  vad.startSession(1000)
  speechStartAt = 16000
  triggerAt = 18000
  endAt = 24000
  const outs1 = feedIndexedFrames(0, 50)
  const endEvent1 = outs1.flatMap((o) => o.events).find((e) => e.type === 'speech-end')
  assert.ok(endEvent1?.completedSegment)
  // Expected continuous monotonic range [8000 .. 23999] -> length 16000, zero overlap or gap
  assert.equal(endEvent1.completedSegment.length, 16000)
  for (let i = 0; i < endEvent1.completedSegment.length; i += 1) {
    assert.equal(endEvent1.completedSegment[i], 8000 + i)
  }

  // Case 2: Utterance starting near session start (segment.start = 2560 < 8000 pre-speech)
  vad.startSession(2000)
  speechStartAt = 2560
  triggerAt = 4096
  endAt = 8192
  const outs2 = feedIndexedFrames(0, 20)
  const endEvent2 = outs2.flatMap((o) => o.events).find((e) => e.type === 'speech-end')
  assert.ok(endEvent2?.completedSegment)
  assert.equal(endEvent2.completedSegment.length, 8192)
  assert.equal(endEvent2.completedSegment[0], 0)
  assert.equal(endEvent2.completedSegment[endEvent2.completedSegment.length - 1], 8191)

  // Case 3: Circular buffer wraparound (> maxRetainedSessionSamples pushed before utterance)
  vad.startSession(3000)
  speechStartAt = 64000 // 4 seconds into session (maxUtteranceSec = 2 -> wraparound occurred!)
  triggerAt = 65536
  endAt = 72000
  const outs3 = feedIndexedFrames(0, 145)
  const endEvent3 = outs3.flatMap((o) => o.events).find((e) => e.type === 'speech-end')
  assert.ok(endEvent3?.completedSegment)
  assert.equal(endEvent3.completedSegment.length, 16000)
  for (let i = 0; i < endEvent3.completedSegment.length; i += 1) {
    assert.equal(endEvent3.completedSegment[i], 56000 + i)
  }

  // Case 4: stopSession & dispose clean up pending state for next session
  vad.stopSession()
  vad.dispose()
})

test('Real sherpa CircularBuffer recovers soft speech onset and short utterances without overlap', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sherpa = require('sherpa-onnx-node') as typeof import('sherpa-onnx-node')

  const segStartSample = 21600 // Delayed trigger after 350ms soft onset [16000..21599]
  const segEndSample = 25600 // Short 250ms detected core [21600..25599]
  const recorded: number[] = []
  let cursor = 0
  let emitted = false
  let pendingSeg: { start: number; samples: Float32Array } | null = null

  const vadService = createVoiceActivityService({
    modelPath: 'silero_vad.onnx',
    factory: {
      createVad: () => ({
        acceptWaveform: (samples) => {
          for (let i = 0; i < samples.length; i += 1) recorded.push(samples[i])
          cursor += samples.length
          if (!emitted && cursor >= segEndSample) {
            emitted = true
            pendingSeg = {
              start: segStartSample,
              samples: new Float32Array(recorded.slice(segStartSample, segEndSample))
            }
          }
        },
        isEmpty: () => pendingSeg === null,
        isDetected: () => cursor >= segStartSample && cursor < segEndSample,
        front: () => pendingSeg!,
        pop: () => {
          pendingSeg = null
        },
        clear: () => {
          pendingSeg = null
        },
        reset: () => {
          recorded.length = 0
          cursor = 0
          emitted = false
          pendingSeg = null
        },
        flush: () => {}
      }),
      createCircularBuffer: (capacity) => new sherpa.CircularBuffer(capacity)
    },
    preSpeechMs: 500,
    maxUtteranceSec: 2
  })

  try {
    vadService.startSession(0)

    // Deterministic unique sample values across 2 seconds (32000 samples)
    const stream = new Float32Array(32000)
    for (let i = 0; i < stream.length; i += 1) {
      stream[i] = i
    }

    const completed: Float32Array[] = []
    for (let off = 0; off + 512 <= stream.length; off += 512) {
      const res = vadService.processFrame(
        stream.subarray(off, off + 512),
        Math.round((off / 16000) * 1000)
      )
      for (const ev of res.events) {
        if (ev.type === 'speech-end' && ev.completedSegment) {
          completed.push(ev.completedSegment)
        }
      }
    }

    assert.equal(completed.length, 1)
    // Expect 8000 samples pre-speech (13600..21599) + 4000 samples short utterance (21600..25599) = 12000
    assert.equal(completed[0].length, 12000)
    for (let i = 0; i < completed[0].length; i += 1) {
      assert.equal(completed[0][i], 13600 + i)
    }

    vadService.stopSession()
  } finally {
    vadService.dispose()
  }
})

test('Real Silero VAD handles quiet background frames and clean session restart without false triggers', () => {
  const modelPath = join(process.cwd(), 'resources', 'voice', 'vad', 'silero_vad.onnx')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sherpa = require('sherpa-onnx-node') as typeof import('sherpa-onnx-node')

  const vadService = createVoiceActivityService({
    modelPath,
    factory: {
      createVad: (config) => new sherpa.Vad(config, 30),
      createCircularBuffer: (capacity) => new sherpa.CircularBuffer(capacity)
    }
  })

  try {
    vadService.startSession(0)
    const quietHum = new Float32Array(512)
    for (let i = 0; i < 512; i += 1) {
      quietHum[i] = 0.0005 * Math.sin(i * 0.1)
    }
    for (let f = 0; f < 40; f += 1) {
      const out = vadService.processFrame(quietHum, f * 32)
      assert.equal(out.speechActive, false)
      assert.equal(
        out.events.some((e) => e.type === 'speech-start' || e.type === 'speech-end'),
        false
      )
    }
    vadService.stopSession()
    vadService.startSession(5000)
    const quietOut = vadService.processFrame(new Float32Array(512), 5032)
    assert.equal(quietOut.speechActive, false)
  } finally {
    vadService.dispose()
  }
})
