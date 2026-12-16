import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import {
  createMossProvider,
  type MossClientFactory
} from '../src/main/backend/providers/mossProvider'
import { createOllamaProvider } from '../src/main/backend/providers/ollamaProvider'
import { createProviderManager } from '../src/main/backend/providers/providerManager'
import { createConversationService } from '../src/main/backend/services/conversationService'
import {
  createVoiceSessionManager,
  type ChannelPairLike,
  type PortLike,
  type VoiceWorkerLike
} from '../src/main/backend/services/voiceSessionManager'
import {
  createSherpaWhisperProvider,
  sanitizeTranscriptText,
  type SherpaAsrFactory
} from '../src/main/voice/speechRecognitionProvider'
import {
  computeFileSha256,
  inspectSttModelFiles,
  type SttModelManifest
} from '../src/main/voice/sttModelManager'
import {
  createVoiceActivityService,
  type SherpaVadFactory
} from '../src/main/voice/voiceActivityService'
import type { VoiceTurnCompletedEvent } from '../src/shared/ipc'
import {
  VOICE_MAX_UTTERANCE_SEC,
  VOICE_SAMPLE_RATE,
  type VoiceStateChangedEvent,
  type VoiceTranscriptEvent
} from '../src/shared/voice'

test('inspectSttModelFiles detects missing, corrupt, and SHA-256 verified models', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'gravo-stt-test-'))
  try {
    const missingDir = join(tempRoot, 'missing')
    const missing = inspectSttModelFiles(missingDir)
    assert.equal(missing.status, 'not_installed')
    assert.match(missing.setupInstructions, /voice:setup-stt/)

    const modelDir = join(tempRoot, 'model')
    mkdtempSync(join(tempRoot, 'sub'))
    const encPath = join(modelDir, 'enc.onnx')
    const decPath = join(modelDir, 'dec.onnx')
    const tokPath = join(modelDir, 'tok.txt')

    // Create partial directory missing files
    rmSync(modelDir, { recursive: true, force: true })
    const partialDir = mkdtempSync(join(tempRoot, 'partial-'))
    writeFileSync(join(partialDir, 'enc.onnx'), 'encoder-bytes')

    const customManifest: SttModelManifest = {
      modelId: 'test-whisper',
      archiveName: 'test.tar.bz2',
      archiveUrl: 'https://example.invalid/test.tar.bz2',
      archiveSha256: '00',
      license: 'MIT',
      language: 'en',
      encoder: {
        filename: 'enc.onnx',
        sizeBytes: Buffer.byteLength('encoder-bytes'),
        sha256: computeFileSha256(join(partialDir, 'enc.onnx'))
      },
      decoder: {
        filename: 'dec.onnx',
        sizeBytes: Buffer.byteLength('decoder-bytes'),
        sha256: 'BADHASH'
      },
      tokens: {
        filename: 'tok.txt',
        sizeBytes: Buffer.byteLength('tokens-bytes'),
        sha256: 'BADHASH'
      }
    }

    const missingFile = inspectSttModelFiles(partialDir, { manifest: customManifest })
    assert.equal(missingFile.status, 'corrupt')
    assert.match(missingFile.message ?? '', /missing dec\.onnx/i)

    writeFileSync(join(partialDir, 'dec.onnx'), 'decoder-bytes')
    writeFileSync(join(partialDir, 'tok.txt'), 'tokens-bytes')
    const badHash = inspectSttModelFiles(partialDir, { manifest: customManifest })
    assert.equal(badHash.status, 'corrupt')
    assert.match(badHash.message ?? '', /SHA-256/i)

    // Fix hashes to match exact bytes
    customManifest.decoder.sha256 = computeFileSha256(join(partialDir, 'dec.onnx'))
    customManifest.tokens.sha256 = computeFileSha256(join(partialDir, 'tok.txt'))

    const verified = inspectSttModelFiles(partialDir, { manifest: customManifest })
    assert.equal(verified.status, 'installed')
    assert.ok(verified.paths)
    void encPath
    void decPath
    void tokPath
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('SherpaWhisperProvider loads once, transcribes, filters blanks, handles errors, cancellation, and max utterance cap', async () => {
  let factoryCalls = 0
  let lastSamplesLength = 0
  let decodeBehavior: 'ok' | 'blank' | 'throw' | 'slow' = 'ok'

  const fakeFactory: SherpaAsrFactory = {
    async createRecognizerAsync() {
      factoryCalls += 1
      return {
        createStream() {
          return {
            acceptWaveform({ samples }) {
              lastSamplesLength = samples.length
            }
          }
        },
        async decodeAsync() {
          if (decodeBehavior === 'throw') {
            throw new Error('ONNX decode failed')
          }
          if (decodeBehavior === 'slow') {
            await new Promise((r) => setTimeout(r, 40))
            return { text: 'Should be cancelled' }
          }
          if (decodeBehavior === 'blank') {
            return { text: ' [BLANK_AUDIO] (silence) ... ' }
          }
          return { text: '  Open settings and check status.  ' }
        }
      }
    }
  }

  const provider = createSherpaWhisperProvider({
    modelDir: 'mock-dir',
    factory: fakeFactory,
    inspectModel: () => ({
      status: 'installed',
      modelId: 'sherpa-onnx-whisper-base.en',
      modelDir: 'mock-dir',
      paths: { encoder: 'e.onnx', decoder: 'd.onnx', tokens: 't.txt' },
      setupInstructions: ''
    })
  })

  // Concurrent initialize calls load recognizer only once
  const [init1, init2] = await Promise.all([provider.initialize(), provider.initialize()])
  assert.equal(init1.ok, true)
  assert.equal(init2.ok, true)
  assert.equal(factoryCalls, 1)
  assert.equal(provider.isReady(), true)

  // Successful transcription
  const speech = new Float32Array(16000).fill(0.1)
  const okRes = await provider.transcribe(speech, VOICE_SAMPLE_RATE)
  assert.equal(okRes.status, 'ok')
  assert.equal(okRes.text, 'Open settings and check status.')
  assert.equal(okRes.audioDurationMs, 1000)
  assert.equal(factoryCalls, 1)

  // Empty / short / invalid sample rate
  const tooShort = await provider.transcribe(new Float32Array(400), VOICE_SAMPLE_RATE)
  assert.equal(tooShort.status, 'empty')
  const badRate = await provider.transcribe(speech, 44100)
  assert.equal(badRate.status, 'empty')

  // Blank/artifact filter
  decodeBehavior = 'blank'
  const blankRes = await provider.transcribe(speech, VOICE_SAMPLE_RATE)
  assert.equal(blankRes.status, 'empty')
  assert.equal(blankRes.text, '')
  assert.equal(sanitizeTranscriptText('[MUSIC]'), '')

  // Decode failure returns error safely
  decodeBehavior = 'throw'
  const errRes = await provider.transcribe(speech, VOICE_SAMPLE_RATE)
  assert.equal(errRes.status, 'error')
  assert.match(errRes.message ?? '', /ONNX decode failed/)

  // Oversized >30s utterance is safely capped at 30 * 16000 samples
  decodeBehavior = 'ok'
  const oversized = new Float32Array(VOICE_SAMPLE_RATE * (VOICE_MAX_UTTERANCE_SEC + 5)).fill(0.05)
  const cappedRes = await provider.transcribe(oversized, VOICE_SAMPLE_RATE)
  assert.equal(cappedRes.status, 'ok')
  assert.equal(lastSamplesLength, VOICE_SAMPLE_RATE * VOICE_MAX_UTTERANCE_SEC)

  // Cancellation mid-decode returns cancelled without inventing transcript
  decodeBehavior = 'slow'
  const abortController = new AbortController()
  const pending = provider.transcribe(speech, VOICE_SAMPLE_RATE, abortController.signal)
  abortController.abort()
  const cancelledRes = await pending
  assert.equal(cancelledRes.status, 'cancelled')
  assert.equal(cancelledRes.text, '')

  provider.dispose()
})

test('VAD segmentation passes bounded utterance audio on speech-end', () => {
  const segments: Float32Array[] = []
  let detected = false

  const vadFactory: SherpaVadFactory = {
    createVad: () => ({
      acceptWaveform: (samples) => {
        if (samples[0] > 0.05) {
          detected = true
        } else if (detected) {
          detected = false
          segments.push(new Float32Array(32000).fill(0.12))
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
        detected = false
        segments.push(new Float32Array(20000).fill(0.1))
      }
    }),
    createCircularBuffer: () => ({
      push: () => {},
      get: () => new Float32Array(0),
      pop: () => {},
      size: () => 0,
      head: () => 0,
      reset: () => {}
    })
  }

  const vad = createVoiceActivityService({
    modelPath: 'silero_vad.onnx',
    factory: vadFactory,
    maxUtteranceSec: 1
  })
  vad.startSession(0)
  vad.processFrame(new Float32Array(512).fill(0.2), 100)
  const endRes = vad.processFrame(new Float32Array(512).fill(0), 200)
  const speechEnd = endRes.events.find((e) => e.type === 'speech-end')
  assert.ok(speechEnd?.completedSegment)
  assert.equal(speechEnd.completedSegment.length, VOICE_SAMPLE_RATE)
})

test('VoiceSessionManager integrates STT with ConversationService, enforces stale-session guard, and never logs transcripts', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })

  const mossFactory: MossClientFactory = () => ({
    responses: {
      async create(params) {
        return {
          id: 'resp_voice_1',
          object: 'response',
          created_at: 0,
          status: 'completed',
          model: 'moss/fastlane-1',
          output: [],
          output_text: `Voice reply for: ${String(params.input)}`,
          usage: null,
          error: null,
          incomplete_details: null,
          instructions: params.instructions ?? null,
          metadata: null
        }
      }
    }
  })

  const providerManager = createProviderManager({
    mossProvider: createMossProvider({
      getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
      clientFactory: mossFactory
    }),
    ollamaProvider: createOllamaProvider(),
    logger
  })
  const conversationService = createConversationService(providerManager)

  class MockWorker implements VoiceWorkerLike {
    killed = false
    private msgListeners: Array<(m: unknown) => void> = []
    private exitListeners: Array<(c: number) => void> = []
    postMessage(msg: unknown): void {
      if ((msg as { type?: string }).type === 'init') {
        queueMicrotask(() =>
          this.emit({ type: 'ready', sttState: 'ready', sttModelId: 'sherpa-onnx-whisper-base.en' })
        )
      }
    }
    on(event: 'message' | 'exit', l: ((m: unknown) => void) | ((c: number) => void)): void {
      if (event === 'message') this.msgListeners.push(l as (m: unknown) => void)
      else this.exitListeners.push(l as (c: number) => void)
    }
    emit(msg: unknown): void {
      for (const l of this.msgListeners) l(msg)
    }
    kill(): void {
      this.killed = true
    }
  }

  const worker = new MockWorker()
  const stateEvents: VoiceStateChangedEvent[] = []
  const transcriptEvents: VoiceTranscriptEvent[] = []
  const turnEvents: VoiceTurnCompletedEvent[] = []

  const makePort = (): PortLike => ({ on: () => {}, start: () => {}, close: () => {} })
  const makeChannel = (): ChannelPairLike => ({ port1: makePort(), port2: makePort() })

  const manager = createVoiceSessionManager({
    logger,
    modelPath: 'silero_vad.onnx',
    sttModelDir: 'mock-stt-dir',
    inspectSttModel: () => ({ status: 'installed' }),
    spawnWorker: () => worker,
    createChannel: makeChannel,
    emitStateChanged: (e) => stateEvents.push(e),
    emitVadEvent: () => {},
    emitTranscript: (e) => transcriptEvents.push(e),
    emitTurnCompleted: (e) => turnEvents.push(e),
    onTranscriptSubmit: (prompt) => conversationService.sendPrompt(prompt)
  })

  // 1. Complete end-to-end voice turn: VAD -> STT -> ConversationService -> Moss
  let sid1 = ''
  const s1 = await manager.startSession({ sampleRate: 16000 }, (_p, id) => {
    sid1 = id
  })
  assert.equal(s1.ok, true)

  worker.emit({ type: 'vad-event', sessionId: sid1, eventType: 'speech-end', sampleCount: 16000 })
  assert.equal(manager.getStatus().activeState, 'processing')
  assert.equal(manager.getStatus().processingStage, 'transcribing')

  const sensitiveSpokenPhrase = 'check my secret quarterly budget'
  worker.emit({
    type: 'stt-result',
    sessionId: sid1,
    status: 'ok',
    text: sensitiveSpokenPhrase,
    durationMs: 320,
    audioDurationMs: 1000
  })

  await new Promise((r) => setTimeout(r, 20))
  assert.equal(transcriptEvents.length, 1)
  assert.equal(transcriptEvents[0].text, sensitiveSpokenPhrase)
  assert.equal(turnEvents.length, 1)
  assert.equal(turnEvents[0].ok, true)
  assert.equal(turnEvents[0].response?.replyText, `Voice reply for: ${sensitiveSpokenPhrase}`)
  assert.equal(conversationService.listDrafts().length, 1)
  assert.equal(conversationService.listDrafts()[0].text, sensitiveSpokenPhrase)
  assert.equal(manager.getStatus().activeState, 'idle')

  // Verify neither transcript nor raw audio leaked into logs
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes(sensitiveSpokenPhrase), false)

  // 2. Stale-session protection: cancelled/stopped session transcript is discarded
  let sid2 = ''
  await manager.startSession({ sampleRate: 16000 }, (_p, id) => {
    sid2 = id
  })
  manager.stopSession({ sessionId: sid2, reason: 'user_stop' })
  worker.emit({
    type: 'stt-result',
    sessionId: sid2,
    status: 'ok',
    text: 'Stale transcript after stop',
    durationMs: 100,
    audioDurationMs: 500
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(conversationService.listDrafts().length, 1)
  assert.equal(turnEvents.length, 1)

  // 3. Error recovery when STT fails
  let sid3 = ''
  await manager.startSession({ sampleRate: 16000 }, (_p, id) => {
    sid3 = id
  })
  worker.emit({
    type: 'stt-result',
    sessionId: sid3,
    status: 'error',
    message: 'Local recognizer crashed',
    durationMs: 5,
    audioDurationMs: 500
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(manager.getStatus().activeState, 'error')
  assert.match(manager.getStatus().errorMessage ?? '', /Local recognizer crashed/)

  manager.shutdown()
  assert.ok(stateEvents.length > 0)
})
