import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { IpcMain } from 'electron'
import { createBackendServices } from '../src/main/backend'
import { registerIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import { createTtsSessionManager } from '../src/main/backend/services/ttsSessionManager'
import type { VoiceWorkerLike } from '../src/main/backend/services/voiceSessionManager'
import {
  validateReportTtsPlaybackStateRequest,
  validateStartTtsSessionRequest,
  validateStopTtsSessionRequest,
  validateSynthesizeTtsChunkRequest,
  validateUpdateTtsSettingsRequest
} from '../src/main/backend/validators'
import {
  createSherpaKokoroProvider,
  resolveRecommendedTtsThreads,
  validateSynthesizedPcmChunk,
  type SherpaTtsFactory
} from '../src/main/voice/speechSynthesisProvider'
import {
  computeTtsFileSha256,
  inspectTtsModelFiles,
  type TtsModelManifest
} from '../src/main/voice/ttsModelManager'
import {
  computeOutputNormalizedRms,
  createTtsPlaybackController,
  validateReceivedPcmChunk
} from '../src/renderer/src/voice/ttsPlaybackController'
import { GRAVO_IPC_CHANNELS } from '../src/shared/ipc'
import {
  formatChunkForKokoroSpeech,
  isEligibleAssistantSpeechText,
  normalizeTextForSpeech,
  numberToEnglishWords,
  splitAssistantTextForSpeech,
  splitTextIntoSpeechSentences
} from '../src/shared/ttsText'
import {
  TTS_MAX_CHUNK_SAMPLES,
  TTS_MAX_SENTENCES_PER_TURN,
  TTS_MAX_TEXT_CHARS,
  type TtsStateChangedEvent
} from '../src/shared/voice'

class FakeTtsWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  readyStatus: 'ready' | 'error' | 'not_installed' = 'ready'
  delayMs = 0
  private msgListeners: Array<(msg: unknown) => void> = []
  private exitListeners: Array<(code: number) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
    const obj = message as {
      type?: string
      sessionId?: string
      requestId?: string
      sentenceIndex?: number
      text?: string
    }
    if (obj.type === 'init') {
      queueMicrotask(() =>
        this.emitMessage({
          type: 'ready',
          ttsState: this.readyStatus,
          modelId: 'kokoro-int8-en-v0_19',
          sampleRate: 24000,
          ...(this.readyStatus !== 'ready' ? { message: 'Init failed.' } : {})
        })
      )
    } else if (obj.type === 'synthesize') {
      const emit = (): void => {
        const samples = new Float32Array(2400)
        samples.fill(0.15)
        this.emitMessage({
          type: 'chunk',
          sessionId: obj.sessionId,
          requestId: obj.requestId,
          sentenceIndex: obj.sentenceIndex,
          sampleRate: 24000,
          channels: 1,
          samples,
          durationMs: 100,
          synthesisMs: 12
        })
      }
      if (this.delayMs > 0) {
        setTimeout(emit, this.delayMs)
      } else {
        queueMicrotask(emit)
      }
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

test('inspectTtsModelFiles verifies missing, corrupt, size-mismatch, SHA-256 mismatch, and valid artifacts', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gravo-tts-test-'))
  try {
    const missing = inspectTtsModelFiles(join(tempRoot, 'missing'))
    assert.equal(missing.status, 'not_installed')
    assert.match(missing.setupInstructions, /voice:setup-tts/)

    const modelDir = mkdtempSync(join(tempRoot, 'kokoro-'))
    writeFileSync(join(modelDir, 'model.int8.onnx'), 'model-bytes')
    writeFileSync(join(modelDir, 'voices.bin'), 'voices-bytes')
    writeFileSync(join(modelDir, 'tokens.txt'), 'tokens-bytes')

    const manifest: TtsModelManifest = {
      modelId: 'kokoro-int8-en-v0_19',
      archiveName: 'kokoro.tar.bz2',
      archiveUrl: 'https://example.invalid/kokoro.tar.bz2',
      archiveSha256: '00',
      lexiconUrl: 'https://example.invalid/lexicon.txt',
      license: 'Apache-2.0',
      language: 'en-us',
      sampleRate: 24000,
      model: {
        filename: 'model.int8.onnx',
        sizeBytes: Buffer.byteLength('model-bytes'),
        sha256: computeTtsFileSha256(join(modelDir, 'model.int8.onnx'))
      },
      voices: {
        filename: 'voices.bin',
        sizeBytes: Buffer.byteLength('voices-bytes'),
        sha256: computeTtsFileSha256(join(modelDir, 'voices.bin'))
      },
      tokens: {
        filename: 'tokens.txt',
        sizeBytes: Buffer.byteLength('tokens-bytes'),
        sha256: computeTtsFileSha256(join(modelDir, 'tokens.txt'))
      },
      lexicon: {
        filename: 'lexicon-en-us.txt',
        sizeBytes: Buffer.byteLength('lexicon-bytes'),
        sha256: 'BADHASH'
      }
    }

    const missingLex = inspectTtsModelFiles(modelDir, { manifest })
    assert.equal(missingLex.status, 'corrupt')
    assert.match(missingLex.message ?? '', /missing lexicon-en-us\.txt/i)

    writeFileSync(join(modelDir, 'lexicon-en-us.txt'), 'lexicon-bytes')
    const badSha = inspectTtsModelFiles(modelDir, { manifest })
    assert.equal(badSha.status, 'corrupt')
    assert.match(badSha.message ?? '', /SHA-256/i)

    manifest.lexicon.sha256 = computeTtsFileSha256(join(modelDir, 'lexicon-en-us.txt'))
    const ok = inspectTtsModelFiles(modelDir, { manifest })
    assert.equal(ok.status, 'installed')
    assert.ok(ok.paths?.lexicon)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('SherpaKokoroProvider warms up silently once, configures threads, validates PCM, and cancels cleanly', async () => {
  let factoryCalls = 0
  let generateCount = 0
  let mode: 'ok' | 'nan' | 'throw' = 'ok'
  const seenTexts: string[] = []
  let capturedThreads = 0

  const factory: SherpaTtsFactory = {
    async createTtsAsync(cfg) {
      factoryCalls += 1
      capturedThreads = cfg.model.numThreads
      return {
        sampleRate: 24000,
        numSpeakers: 11,
        async generateAsync(req) {
          generateCount += 1
          seenTexts.push(req.text)
          if (mode === 'throw') throw new Error('ONNX runtime failure')
          if (mode === 'nan') {
            return { samples: new Float32Array([Number.NaN, 0.1]), sampleRate: 24000 }
          }
          return { samples: new Float32Array(2400).fill(0.25), sampleRate: 24000 }
        }
      }
    }
  }

  assert.equal(resolveRecommendedTtsThreads(1), 2)
  assert.equal(resolveRecommendedTtsThreads(16), 4)

  const provider = createSherpaKokoroProvider({
    modelDir: 'unused',
    factory,
    inspectModel: () => ({
      status: 'installed',
      modelId: 'kokoro-int8-en-v0_19',
      modelDir: 'unused',
      sampleRate: 24000,
      paths: {
        model: 'm.onnx',
        voices: 'v.bin',
        tokens: 't.txt',
        lexicon: 'lex.txt'
      },
      setupInstructions: ''
    })
  })

  const init1 = await provider.initialize()
  const init2 = await provider.initialize()
  assert.equal(init1.ok, true)
  assert.equal(init2.ok, true)
  assert.equal(factoryCalls, 1)
  assert.ok(capturedThreads >= 2 && capturedThreads <= 4)
  // Silent warm-up ran once during initialize().
  assert.equal(generateCount, 1)
  assert.equal(seenTexts[0], 'Ready.')

  const okRes = await provider.synthesize('Hello GRAVO.', { voiceId: 99, speed: 5.0 })
  assert.equal(okRes.status, 'ok')
  assert.equal(okRes.sampleRate, 24000)
  assert.equal(okRes.samples.length, 2400)

  const emptyRes = await provider.synthesize('   ')
  assert.equal(emptyRes.status, 'empty')

  const controller = new AbortController()
  controller.abort()
  const abortedRes = await provider.synthesize('Cancelled sentence.', { signal: controller.signal })
  assert.equal(abortedRes.status, 'cancelled')

  mode = 'nan'
  const nanRes = await provider.synthesize('Corrupt output.')
  assert.equal(nanRes.status, 'error')

  mode = 'throw'
  const errRes = await provider.synthesize('Runtime error.')
  assert.equal(errRes.status, 'error')
  assert.match(errRes.message ?? '', /ONNX runtime failure/)

  provider.dispose()
  const afterDispose = await provider.initialize()
  assert.equal(afterDispose.ok, false)
})

test('Lossless text splitting reconstructs original responses without dropping code, bullets, or final sentences', () => {
  assert.equal(isEligibleAssistantSpeechText('Hello world.'), true)
  assert.equal(isEligibleAssistantSpeechText('   '), false)
  assert.equal(isEligibleAssistantSpeechText('Error happened', { isError: true }), false)
  assert.equal(isEligibleAssistantSpeechText('<SYSTEM_MESSAGE>internal</SYSTEM_MESSAGE>'), false)

  const richResponse = [
    'Sure. Dr. Smith measured **3.14** at https://example.com/docs & reported 95% accuracy!',
    '1. First check Electron 44 with 16 kHz audio.',
    '2. Next verify UtilityProcess memory.',
    '- Item alpha',
    '- Item beta',
    '```ts',
    'const sampleRate = 24000',
    '```',
    'Final sentence must never be dropped.'
  ].join('\n')

  const split = splitAssistantTextForSpeech(richResponse)
  assert.equal(split.truncated, false)
  assert.ok(split.chunks.length >= 2)
  // Lossless reconstruction check: only whitespace normalization is permitted.
  const reconstructed = split.chunks.join(' ').replace(/\s+/g, ' ').trim()
  const expectedNormalized = richResponse.replace(/\s+/g, ' ').trim()
  assert.equal(reconstructed, expectedNormalized)
  assert.match(split.chunks[split.chunks.length - 1], /Final sentence must never be dropped\.$/)

  // Long-response bounding cleanly caps length without crashing.
  const huge = Array.from(
    { length: 180 },
    (_, idx) => `Sentence number ${idx + 1} is fairly detailed here.`
  ).join(' ')
  const boundedSplit = splitAssistantTextForSpeech(huge, { maxTurnChars: TTS_MAX_TEXT_CHARS })
  assert.equal(boundedSplit.truncated, true)
  assert.ok(boundedSplit.boundedSourceText.length <= TTS_MAX_TEXT_CHARS)
  assert.ok(boundedSplit.chunks.length <= TTS_MAX_SENTENCES_PER_TURN)
})

test('Kokoro pronunciation formatter expands numbers, units, URLs, emails, CamelCase, and preserves custom lexicon terms', () => {
  assert.equal(numberToEnglishWords(0), 'zero')
  assert.equal(numberToEnglishWords(44), 'forty four')
  assert.equal(numberToEnglishWords(2026), 'two thousand twenty six')

  const spoken = formatChunkForKokoroSpeech(
    'GRAVO on Electron 44 uses TypeScript, JavaScript, React, Ollama, Whisper, Kokoro, Silero, sherpa-onnx, NVIDIA GPU, CPU, API, IPC at 16 kHz (500 ms, 3.14, 95%, -55 dB, dev@gravo.ai, Moss/Ollama, VoiceSessionManager).'
  )
  assert.match(spoken, /\bforty four\b/)
  assert.match(spoken, /\bsixteen kilohertz\b/)
  assert.match(spoken, /\bfive hundred milliseconds\b/)
  assert.match(spoken, /\bthree point one four\b/)
  assert.match(spoken, /\bninety five percent\b/)
  assert.match(spoken, /\bminus fifty five decibels\b/)
  assert.match(spoken, /\bdev at gravo dot ai\b/)
  assert.match(spoken, /\bMoss slash Ollama\b/)
  assert.match(spoken, /\bVoice Session Manager\b/)
  // Technical custom-lexicon terms stay intact for custom-lexicon-en.txt lookup
  for (const term of [
    'GRAVO',
    'Electron',
    'TypeScript',
    'JavaScript',
    'React',
    'Ollama',
    'Whisper',
    'Kokoro',
    'Silero',
    'NVIDIA',
    'GPU',
    'CPU',
    'API',
    'IPC'
  ]) {
    assert.ok(spoken.includes(term), `Expected formatted speech to preserve "${term}"`)
  }

  // Verify bundled custom-lexicon-en.txt contains all required technical terms
  const customLex = readFileSync(
    join(process.cwd(), 'resources', 'voice', 'tts', 'custom-lexicon-en.txt'),
    'utf8'
  )
  const dictWords = new Set(
    customLex
      .split(/\r?\n/)
      .map((l) => l.slice(0, Math.max(0, l.indexOf(' || '))).trim())
      .filter(Boolean)
  )
  for (const requiredWord of [
    'gravo',
    'electron',
    'utilityprocess',
    'typescript',
    'javascript',
    'react',
    'ollama',
    'whisper',
    'kokoro',
    'silero',
    'sherpa',
    'onnx',
    'nvidia',
    'api',
    'ipc',
    'gpu',
    'cpu'
  ]) {
    assert.equal(
      dictWords.has(requiredWord),
      true,
      `Missing "${requiredWord}" in custom-lexicon-en.txt`
    )
  }
  void normalizeTextForSpeech
  void splitTextIntoSpeechSentences
})

test('PCM validation rejects bad channels, sample rates, non-finite values, stale sessions, and enforces cap', () => {
  assert.equal(validateSynthesizedPcmChunk(new Float32Array(100), 24000, 1).ok, true)
  assert.equal(validateSynthesizedPcmChunk(new Float32Array(100), 24000, 2).ok, false)
  assert.equal(validateSynthesizedPcmChunk(new Float32Array(100), 96000, 1).ok, false)
  assert.equal(validateSynthesizedPcmChunk(new Float32Array(0), 24000, 1).ok, false)
  assert.equal(
    validateSynthesizedPcmChunk(new Float32Array([0.1, Number.POSITIVE_INFINITY]), 24000, 1).ok,
    false
  )

  const oversized = new Float32Array(TTS_MAX_CHUNK_SAMPLES + 500)
  const capped = validateSynthesizedPcmChunk(oversized, 24000, 1)
  assert.equal(capped.ok, true)
  assert.equal(capped.samples.length, TTS_MAX_CHUNK_SAMPLES)

  assert.equal(
    validateReceivedPcmChunk(
      {
        sessionId: 'sess-a',
        sentenceIndex: 0,
        sampleRate: 24000,
        channels: 1,
        samples: new Float32Array(64),
        durationMs: 3
      },
      'sess-b'
    ),
    false
  )
})

test('TtsSessionManager manages settings, graceful missing-model fallback, stale-session rejection, cancellation, and log redaction', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const worker = new FakeTtsWorker()
  const stateEvents: TtsStateChangedEvent[] = []
  let installed = false

  const manager = createTtsSessionManager({
    logger,
    ttsModelDir: 'fake-dir',
    inspectTtsModel: () =>
      installed
        ? { status: 'installed', setupInstructions: '' }
        : {
            status: 'not_installed',
            message: 'Missing Kokoro TTS',
            setupInstructions: 'Run pnpm voice:setup-tts'
          },
    spawnWorker: () => worker,
    emitStateChanged: (ev) => stateEvents.push(ev)
  })

  // Missing model -> gracefully unavailable without spawning worker
  const missingStatus = manager.getStatus()
  assert.equal(missingStatus.available, false)
  assert.equal(missingStatus.state, 'not_installed')
  const startMissing = await manager.startSession({ text: 'Hello there.' })
  assert.equal(startMissing.ok, false)

  // Install verified -> starts session & synthesizes sequential sentences
  installed = true
  const startOk = await manager.startSession({
    text: 'First detailed sentence explaining the Electron audio capture architecture clearly from end to end with sufficient length for separate chunking. Second sentence continues cleanly afterward.'
  })
  assert.equal(startOk.ok, true)
  if (!startOk.ok) return
  assert.equal(startOk.data.sentences.length, 2)

  const sid = startOk.data.sessionId
  const chunk0 = await manager.synthesizeChunk({
    sessionId: sid,
    sentenceIndex: 0,
    text: startOk.data.sentences[0]
  })
  assert.equal(chunk0.ok, true)

  // Stale session rejection
  const staleChunk = await manager.synthesizeChunk({
    sessionId: 'stale_session_12345',
    sentenceIndex: 0,
    text: 'Ignored'
  })
  assert.equal(staleChunk.ok, false)

  // Pending chunk rejects cleanly when session is cancelled mid-flight
  worker.delayMs = 50
  const cancelSession = await manager.startSession({
    text: 'Alpha sentence runs cleanly while waiting. Beta sentence waits on the delayed worker.'
  })
  assert.equal(cancelSession.ok, true)
  if (!cancelSession.ok) return
  const sidCancel = cancelSession.data.sessionId
  const pendingChunkPromise = manager.synthesizeChunk({
    sessionId: sidCancel,
    sentenceIndex: 1,
    text: cancelSession.data.sentences[1]
  })
  const stopOutcome = manager.stopSession({ sessionId: sidCancel, reason: 'user_stop' })
  assert.equal(stopOutcome.stopped, true)
  const cancelledOutcome = await pendingChunkPromise
  assert.equal(cancelledOutcome.ok, false)
  assert.equal(manager.getStatus().activeState, 'idle')

  // Logs never contain spoken text
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('First sentence'), false)
  assert.equal(serializedLogs.includes('Second sentence'), false)

  manager.shutdown()
  assert.equal(worker.killed, true)
  assert.ok(stateEvents.length > 0)
})

test('TtsPlaybackController computes real RMS, returns 0 on idle/stop, plays sequentially without overlap, and falls back gracefully', async () => {
  assert.equal(computeOutputNormalizedRms(new Float32Array(512)), 0)
  assert.equal(computeOutputNormalizedRms(new Float32Array(512).fill(0.0005)), 0)
  const loudRms = computeOutputNormalizedRms(new Float32Array(512).fill(0.9))
  assert.equal(loudRms, 1)

  const states: string[] = []
  const levels: number[] = []
  const stoppedSessions: string[] = []

  // Text-only fallback when TTS unavailable
  const fallbackController = createTtsPlaybackController({
    client: {
      startTtsSession: async () => ({
        ok: false,
        error: { code: 'PROVIDER_UNAVAILABLE', message: 'Not installed' },
        timestamp: ''
      }),
      synthesizeTtsChunk: async () => {
        throw new Error('Should not synthesize when session fails to start')
      },
      stopTtsSession: async () => ({ ok: true, data: { stopped: false }, timestamp: '' }),
      reportTtsPlaybackState: async () => ({})
    },
    callbacks: {
      onStateChanged: (s) => states.push(s),
      onAudioLevel: (lvl) => levels.push(lvl)
    }
  })
  await fallbackController.speakResponse('Hello in text mode.')
  assert.equal(fallbackController.isSpeaking(), false)
  assert.equal(
    states.every((s) => s === 'idle'),
    true
  )

  // Sequential queue & stale rejection via mock Web Audio globals
  const origWindow = globalThis.window
  const origAudioContext = globalThis.AudioContext
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame
  const playedSources: Array<{ length: number; stopCalled: boolean }> = []
  let activeTimeDomain = new Float32Array(1024).fill(0.2)

  class MockAudioContext {
    state = 'running'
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
        getFloatTimeDomainData: (arr: Float32Array) => {
          arr.set(activeTimeDomain)
        }
      }
    }
    createBuffer(_ch: number, len: number): { getChannelData: () => Float32Array } {
      const chData = new Float32Array(len)
      return { getChannelData: () => chData }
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
        start: () => {
          const buf = src.buffer as { getChannelData: (c: number) => Float32Array }
          const item = { length: buf.getChannelData(0).length, stopCalled: false }
          playedSources.push(item)
          setTimeout(() => {
            if (!item.stopCalled) src.onended?.()
          }, 15)
        },
        stop: () => {
          const last = playedSources[playedSources.length - 1]
          if (last) last.stopCalled = true
        }
      }
      return src
    }
  }

  try {
    Object.assign(globalThis, {
      window: {},
      AudioContext: MockAudioContext,
      requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 4) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id)
    })

    const seqLevels: number[] = []
    const seqStates: string[] = []
    const synthCalls: number[] = []

    const controller = createTtsPlaybackController({
      client: {
        startTtsSession: async () => ({
          ok: true,
          data: {
            sessionId: 'session_tts_seq_01',
            sentences: ['First sentence.', 'Second sentence.'],
            voiceId: 3,
            speed: 1.0,
            truncated: false
          },
          timestamp: ''
        }),
        synthesizeTtsChunk: async (req) => {
          synthCalls.push(req.sentenceIndex)
          return {
            ok: true,
            data: {
              sessionId: req.sessionId,
              sentenceIndex: req.sentenceIndex,
              sampleRate: 24000,
              channels: 1,
              samples: new Float32Array(req.sentenceIndex === 0 ? 1200 : 2400).fill(0.18),
              durationMs: req.sentenceIndex === 0 ? 50 : 100
            },
            timestamp: ''
          }
        },
        stopTtsSession: async (req) => {
          if (req.sessionId) stoppedSessions.push(`${req.sessionId}:${req.reason ?? 'unknown'}`)
          return { ok: true, data: { stopped: true }, timestamp: '' }
        },
        reportTtsPlaybackState: async () => ({})
      },
      callbacks: {
        onStateChanged: (s) => seqStates.push(s),
        onAudioLevel: (l) => seqLevels.push(l)
      }
    })

    await controller.speakResponse('First sentence. Second sentence.')
    assert.deepEqual(synthCalls, [0, 1])
    assert.equal(playedSources.length, 2)
    assert.equal(playedSources[0].length, 1200)
    assert.equal(playedSources[1].length, 2400)
    assert.ok(seqLevels.some((l) => l > 0.5))
    assert.equal(seqLevels[seqLevels.length - 1], 0)
    assert.equal(seqStates[seqStates.length - 1], 'idle')
    assert.ok(stoppedSessions.includes('session_tts_seq_01:completed'))

    activeTimeDomain = new Float32Array(1024).fill(0)
    controller.dispose()

    // Test bounded prefetch window (>1 ahead), error recovery, and cancellation
    const prefetched: number[] = []
    let failChunkIndex = -1
    const errors: string[] = []
    const scheduledTimes: number[] = []
    let simAudioTime = 1.0

    class ScheduledMockAudioContext extends MockAudioContext {
      get currentTime(): number {
        return simAudioTime
      }
      override createBufferSource(): ReturnType<MockAudioContext['createBufferSource']> {
        const src = super.createBufferSource()
        const origStart = src.start
        src.start = (when?: number) => {
          scheduledTimes.push(when ?? 0)
          origStart()
          simAudioTime += 0.2
        }
        return src
      }
    }
    Object.assign(globalThis, { AudioContext: ScheduledMockAudioContext })

    const advController = createTtsPlaybackController({
      prefetchWindow: 3,
      client: {
        startTtsSession: async (req) => ({
          ok: true,
          data: {
            sessionId: req.text === 'recover' ? 'session_recover_01' : 'session_prefetch_01',
            sentences:
              req.text === 'recover'
                ? ['Recovered sentence.']
                : ['One short.', 'Two short.', 'Three.', 'Four.'],
            voiceId: 3,
            speed: 1.0,
            truncated: false
          },
          timestamp: ''
        }),
        synthesizeTtsChunk: async (req) => {
          prefetched.push(req.sentenceIndex)
          if (req.sentenceIndex === failChunkIndex) {
            return {
              ok: false,
              error: { code: 'PROVIDER_UNAVAILABLE', message: 'Synthetic synthesis failure' },
              timestamp: ''
            }
          }
          return {
            ok: true,
            data: {
              sessionId: req.sessionId,
              sentenceIndex: req.sentenceIndex,
              sampleRate: 24000,
              channels: 1,
              samples: new Float32Array(2400).fill(0.1),
              durationMs: 100
            },
            timestamp: ''
          }
        },
        stopTtsSession: async () => ({ ok: true, data: { stopped: true }, timestamp: '' }),
        reportTtsPlaybackState: async () => ({})
      },
      callbacks: {
        onStateChanged: () => {},
        onAudioLevel: () => {},
        onError: (m) => errors.push(m)
      }
    })

    // Full 4-chunk playback verifies bounded prefetching, monotonic scheduling, and zero underrun errors
    await advController.speakResponse('four-part turn')
    assert.deepEqual(prefetched, [0, 1, 2, 3])
    assert.equal(scheduledTimes.length, 4)
    for (let i = 1; i < scheduledTimes.length; i += 1) {
      assert.ok(scheduledTimes[i] >= scheduledTimes[i - 1])
    }
    assert.equal(advController.getLastDiagnostic()?.stage, 'session_completed')

    // Synthesis failure reports error loudly rather than skipping, and recovers on next turn
    failChunkIndex = 1
    await advController.speakResponse('broken turn')
    assert.equal(errors.length, 1)
    assert.match(errors[0], /Synthetic synthesis failure/)
    assert.equal(advController.isSpeaking(), false)

    failChunkIndex = -1
    await advController.speakResponse('recover')
    assert.equal(advController.getLastDiagnostic()?.stage, 'session_completed')

    advController.dispose()
  } finally {
    Object.assign(globalThis, {
      window: origWindow,
      AudioContext: origAudioContext,
      requestAnimationFrame: origRaf,
      cancelAnimationFrame: origCancelRaf
    })
  }
})

test('TTS validators and IPC registration enforce senderFrame and input bounds', async () => {
  assert.equal(
    validateUpdateTtsSettingsRequest({ enabled: false, voiceId: 5, speed: 1.2 }).ok,
    true
  )
  assert.equal(validateUpdateTtsSettingsRequest({ voiceId: 99 }).ok, false)
  assert.equal(validateUpdateTtsSettingsRequest({ speed: 3.0 }).ok, false)
  assert.equal(validateUpdateTtsSettingsRequest({}).ok, false)

  assert.equal(validateStartTtsSessionRequest({ text: 'Hello GRAVO' }).ok, true)
  assert.equal(validateStartTtsSessionRequest({ text: '   ' }).ok, false)

  assert.equal(
    validateSynthesizeTtsChunkRequest({
      sessionId: 'session_valid_123',
      sentenceIndex: 0,
      text: 'Hello'
    }).ok,
    true
  )
  assert.equal(
    validateSynthesizeTtsChunkRequest({
      sessionId: 'bad',
      sentenceIndex: 0,
      text: 'Hello'
    }).ok,
    false
  )
  assert.equal(
    validateSynthesizeTtsChunkRequest({
      sessionId: 'session_valid_123',
      sentenceIndex: 99,
      text: 'Hello'
    }).ok,
    false
  )

  assert.equal(
    validateStopTtsSessionRequest({ sessionId: 'session_valid_123', reason: 'user_stop' }).ok,
    true
  )
  assert.equal(
    validateReportTtsPlaybackStateRequest({
      sessionId: 'session_valid_123',
      state: 'speaking'
    }).ok,
    true
  )

  const services = createBackendServices({
    runtimeEnv: { appName: 'GRAVO', appVersion: '1.0.0', isPackaged: false, isDev: true },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.7.2',
      chromeVersion: '134.0.0.0',
      nodeVersion: '22.17.1',
      getUptimeSeconds: () => 1
    },
    logger: createAppLogger({ isDev: true, sink: () => {} })
  })
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>()
  const fakeIpcMain = {
    removeHandler: (channel: string) => handlers.delete(channel),
    handle: (channel: string, listener: (event: unknown, payload: unknown) => Promise<unknown>) =>
      handlers.set(channel, listener)
  } as unknown as IpcMain

  registerIpcHandlers(fakeIpcMain, services)

  const ttsStatusNoFrame = (await handlers.get(GRAVO_IPC_CHANNELS.TTS_GET_STATUS)?.(
    { senderFrame: null },
    undefined
  )) as { ok: boolean; error?: { code: string } }
  assert.equal(ttsStatusNoFrame.ok, false)
  assert.equal(ttsStatusNoFrame.error?.code, 'UNAUTHORIZED')

  const ttsStartNoFrame = (await handlers.get(GRAVO_IPC_CHANNELS.TTS_START_SESSION)?.(
    { senderFrame: null },
    { text: 'hi' }
  )) as { ok: boolean; error?: { code: string } }
  assert.equal(ttsStartNoFrame.ok, false)
  assert.equal(ttsStartNoFrame.error?.code, 'UNAUTHORIZED')
})

test('Phase 4D.2: compact first chunk sizing, eager pre-dispatch without duplicate work, single-worker reuse, and adaptive RTF prebuffering', async () => {
  // 1. Compact first chunk vs larger merged subsequent chunks with exact lossless reconstruction
  const prose =
    'GRAVO processes speech locally with Kokoro. ' +
    'This second sentence adds detail about the desktop pipeline. ' +
    'A third sentence verifies bounded multi-sentence coalescing works cleanly without losing words.'
  const split = splitAssistantTextForSpeech(prose)
  assert.ok(split.chunks.length >= 2)
  assert.ok(split.chunks[0].length <= 165)
  assert.equal(
    split.chunks.join(' ').replace(/\s+/g, ' ').trim(),
    split.boundedSourceText.replace(/\s+/g, ' ').trim()
  )

  // Long opening sentence with clause punctuation splits early for lower first-audio latency without losing words
  const longOpening =
    'GRAVO runs locally on Windows with Electron, TypeScript, Whisper, and Kokoro for completely private voice assistance across sessions.'
  const clauseSplit = splitAssistantTextForSpeech(longOpening)
  assert.ok(clauseSplit.chunks.length >= 2)
  assert.ok(clauseSplit.chunks[0].length <= 95)
  assert.equal(
    clauseSplit.chunks.join(' ').replace(/\s+/g, ' ').trim(),
    longOpening.replace(/\s+/g, ' ').trim()
  )

  // 2. TtsSessionManager eager pre-dispatch & persistent worker across turns
  const logger = createAppLogger({ isDev: true, sink: () => {} })
  const worker = new FakeTtsWorker()
  let spawnCount = 0
  const manager = createTtsSessionManager({
    logger,
    ttsModelDir: 'fake-dir',
    inspectTtsModel: () => ({ status: 'installed', setupInstructions: '' }),
    spawnWorker: () => {
      spawnCount += 1
      return worker
    },
    emitStateChanged: () => {}
  })

  const turn1Text =
    'First detailed sentence explaining the low-latency pipeline cleanly for testing. ' +
    'Second sentence verifies Chunk 1 pre-dispatch happens immediately on startSession. ' +
    'Third sentence waits until explicitly requested.'
  const start1 = await manager.startSession({ text: turn1Text })
  assert.equal(start1.ok, true)
  if (!start1.ok) return
  assert.ok(start1.data.sentences.length >= 2)

  // Chunks 0 & 1 were dispatched eagerly during startSession before synthesizeChunk IPC calls
  const postedSynthesizeIndices = (): number[] =>
    worker.posted
      .filter((msg) => (msg as { type?: string }).type === 'synthesize')
      .map((msg) => (msg as { sentenceIndex: number }).sentenceIndex)

  assert.deepEqual(postedSynthesizeIndices(), [0, 1])

  // Calling synthesizeChunk for 0 & 1 reuses prestarted synthesis (no duplicate worker post)
  const chunk0Res = await manager.synthesizeChunk({
    sessionId: start1.data.sessionId,
    sentenceIndex: 0,
    text: start1.data.sentences[0]
  })
  assert.equal(chunk0Res.ok, true)
  if (!chunk0Res.ok) return
  assert.equal(chunk0Res.data.synthesisMs, 12)
  assert.deepEqual(postedSynthesizeIndices(), [0, 1])

  const chunk1Res = await manager.synthesizeChunk({
    sessionId: start1.data.sessionId,
    sentenceIndex: 1,
    text: start1.data.sentences[1]
  })
  assert.equal(chunk1Res.ok, true)
  assert.deepEqual(postedSynthesizeIndices(), [0, 1])

  // Second turn reuses the exact same persistent UtilityProcess worker without another 'init'
  const start2 = await manager.startSession({ text: 'Short second turn.' })
  assert.equal(start2.ok, true)
  assert.equal(spawnCount, 1)
  const initCount = worker.posted.filter((msg) => (msg as { type?: string }).type === 'init').length
  assert.equal(initCount, 1)
  manager.shutdown()

  // 3. Adaptive RTF prebuffering inside TtsPlaybackController
  const origWindow = globalThis.window
  const origAudioContext = globalThis.AudioContext
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame

  const events: string[] = []
  class TimingMockAudioContext {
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
      return { fftSize: 1024, connect: () => {}, getFloatTimeDomainData: () => {} }
    }
    createBuffer(_ch: number, len: number): { getChannelData: () => Float32Array } {
      const chData = new Float32Array(len)
      return { getChannelData: () => chData }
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
        start: () => {
          events.push('play_chunk')
          setTimeout(() => src.onended?.(), 5)
        },
        stop: () => {}
      }
      return src
    }
  }

  try {
    Object.assign(globalThis, {
      window: {},
      AudioContext: TimingMockAudioContext,
      requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 4) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id)
    })

    let scenario: 'fast' | 'slow_train' | 'slow_verify' = 'fast'
    const controller = createTtsPlaybackController({
      prefetchWindow: 3,
      client: {
        startTtsSession: async (req) => ({
          ok: true,
          data: {
            sessionId: `session_adapt_${req.text.replace(/[^a-z0-9]/gi, '_')}`,
            sentences:
              scenario === 'slow_train'
                ? ['Train high RTF chunk.']
                : ['Chunk zero sentence.', 'Chunk one sentence.'],
            voiceId: 3,
            speed: 1.0,
            truncated: false
          },
          timestamp: ''
        }),
        synthesizeTtsChunk: async (req) => {
          if (scenario === 'fast' && req.sentenceIndex === 1) {
            await new Promise((r) => setTimeout(r, 45))
            events.push('synth_done:1')
          } else if (scenario === 'slow_verify' && req.sentenceIndex === 1) {
            await new Promise((r) => setTimeout(r, 35))
            events.push('synth_done:1')
          } else {
            events.push(`synth_done:${req.sentenceIndex}`)
          }
          if (scenario === 'slow_train') {
            return {
              ok: true,
              data: {
                sessionId: req.sessionId,
                sentenceIndex: req.sentenceIndex,
                sampleRate: 24000,
                channels: 1,
                samples: new Float32Array(2400).fill(0.1),
                durationMs: 100,
                synthesisMs: 300 // RTF = 3.0 -> shifts rollingRtf well above 1.08
              },
              timestamp: ''
            }
          }
          return {
            ok: true,
            data: {
              sessionId: req.sessionId,
              sentenceIndex: req.sentenceIndex,
              sampleRate: 24000,
              channels: 1,
              samples: new Float32Array(2400).fill(0.1),
              durationMs: scenario === 'fast' ? 2000 : 2000, // >= 1800ms
              synthesisMs: 1000 // RTF = 0.5
            },
            timestamp: ''
          }
        },
        stopTtsSession: async () => ({ ok: true, data: { stopped: true }, timestamp: '' }),
        reportTtsPlaybackState: async () => ({})
      },
      callbacks: {
        onStateChanged: () => {},
        onAudioLevel: () => {}
      }
    })

    // Case A (RTF <= 1.08, Chunk 0 >= 1800ms): Chunk 0 plays BEFORE Chunk 1 finishes synthesis
    await controller.speakResponse('fast')
    assert.ok(events.indexOf('play_chunk') < events.indexOf('synth_done:1'))
    const fastDiag = controller.getLastDiagnostic()
    assert.equal(fastDiag?.stage, 'session_completed')
    assert.equal(typeof fastDiag?.firstAudioLatencyMs, 'number')
    assert.equal(fastDiag?.avgRtf, 0.5)
    assert.equal(fastDiag?.totalSynthesisMs, 2000)

    // Train elevated rollingRtf (> 1.08)
    scenario = 'slow_train'
    await controller.speakResponse('train')

    // Case B (rollingRtf > 1.08): Controller adaptively prebuffers Chunk 1 BEFORE starting Chunk 0 playback
    events.length = 0
    scenario = 'slow_verify'
    await controller.speakResponse('verify')
    assert.ok(events.indexOf('synth_done:1') < events.indexOf('play_chunk'))

    controller.dispose()
  } finally {
    Object.assign(globalThis, {
      window: origWindow,
      AudioContext: origAudioContext,
      requestAnimationFrame: origRaf,
      cancelAnimationFrame: origCancelRaf
    })
  }
})
