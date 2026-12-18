import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import test from 'node:test'
import { parseDotEnvContent, loadMainEnvironment } from '../src/main/backend/envLoader'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import { createConversationService } from '../src/main/backend/services/conversationService'
import { createTtsSessionManager } from '../src/main/backend/services/ttsSessionManager'
import {
  createVoiceSessionManager,
  type PortLike,
  type VoiceWorkerLike
} from '../src/main/backend/services/voiceSessionManager'
import { validateUpdateSpeechProviderSettingsRequest } from '../src/main/backend/validators'
import { openSarvamSttStream } from '../src/main/voice/sarvamSttAdapter'
import { streamSarvamBulbulSpeech } from '../src/main/voice/sarvamTtsAdapter'
import { createSpeechProviderRegistry } from '../src/main/voice/speechProviderRegistry'
import { createTtsPlaybackController } from '../src/renderer/src/voice/ttsPlaybackController'
import {
  TTS_DEFAULT_SAMPLE_RATE,
  VOICE_SAMPLE_RATE,
  type TtsStateChangedEvent,
  type TtsStreamAudioChunkEvent,
  type TtsStreamCompletedEvent,
  type VoiceTranscriptEvent
} from '../src/shared/voice'

/**
 * Minimal RFC 6455 WebSocket test server over Node http for testing real Node WebSocket
 * handshakes, headers, binary/text frames, and disconnects without third-party dependencies.
 */
async function startMockWsServer(
  onConnection: (conn: {
    url: string
    headers: Record<string, string | string[] | undefined>
    sendText: (text: string) => void
    close: (code?: number) => void
    onClientMessage: (fn: (text: string) => void) => void
    onClose: (fn: () => void) => void
  }) => void
): Promise<{ wsUrl: string; closeServer: () => Promise<void> }> {
  const sockets = new Set<Socket>()
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })

  const encodeWsFrame = (opcode: number, payload: Buffer): Buffer => {
    const len = payload.length
    if (len < 126) {
      return Buffer.concat([Buffer.from([0x80 | opcode, len]), payload])
    }
    if (len < 65536) {
      const hdr = Buffer.alloc(4)
      hdr[0] = 0x80 | opcode
      hdr[1] = 126
      hdr.writeUInt16BE(len, 2)
      return Buffer.concat([hdr, payload])
    }
    const hdr = Buffer.alloc(10)
    hdr[0] = 0x80 | opcode
    hdr[1] = 127
    hdr.writeUInt32BE(0, 2)
    hdr.writeUInt32BE(len, 6)
    return Buffer.concat([hdr, payload])
  }

  server.on('upgrade', (req, sock) => {
    const socket = sock as unknown as Socket
    sockets.add(socket)
    const key = req.headers['sec-websocket-key']
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n'
      ].join('\r\n')
    )

    let msgHandler: ((text: string) => void) | null = null
    let closeHandler: (() => void) | null = null
    let rxBuf = Buffer.alloc(0)
    let closed = false

    const conn = {
      url: req.url ?? '/',
      headers: req.headers,
      sendText: (text: string): void => {
        if (!closed && !socket.destroyed) {
          socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')))
        }
      },
      close: (code = 1000): void => {
        if (closed || socket.destroyed) return
        closed = true
        const b = Buffer.alloc(2)
        b.writeUInt16BE(code, 0)
        socket.write(encodeWsFrame(0x8, b))
        socket.end()
      },
      onClientMessage: (fn: (text: string) => void): void => {
        msgHandler = fn
      },
      onClose: (fn: () => void): void => {
        closeHandler = fn
      }
    }

    socket.on('data', (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk])
      while (rxBuf.length >= 2) {
        const b0 = rxBuf[0]
        const b1 = rxBuf[1]
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let payloadLen = b1 & 0x7f
        let offset = 2
        if (payloadLen === 126) {
          if (rxBuf.length < 4) return
          payloadLen = rxBuf.readUInt16BE(2)
          offset = 4
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) return
          payloadLen = rxBuf.readUInt32BE(6)
          offset = 10
        }
        const maskLen = masked ? 4 : 0
        if (rxBuf.length < offset + maskLen + payloadLen) return
        const mask = masked ? rxBuf.subarray(offset, offset + 4) : null
        const rawPayload = Buffer.from(
          rxBuf.subarray(offset + maskLen, offset + maskLen + payloadLen)
        )
        if (mask) {
          for (let i = 0; i < rawPayload.length; i += 1) {
            rawPayload[i] ^= mask[i % 4]
          }
        }
        rxBuf = rxBuf.subarray(offset + maskLen + payloadLen)
        if (opcode === 0x8) {
          closed = true
          socket.end()
          closeHandler?.()
          return
        }
        if (opcode === 0x1 || opcode === 0x2) {
          msgHandler?.(rawPayload.toString('utf8'))
        }
      }
    })

    socket.on('close', () => {
      sockets.delete(socket)
      closeHandler?.()
    })

    onConnection(conn)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    wsUrl: `ws://127.0.0.1:${port}`,
    closeServer: async () => {
      for (const s of sockets) s.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

class MockPort implements PortLike {
  closed = false
  started = false
  on(_event: 'message', listener: (e: { data: unknown }) => void): void {
    void listener
  }
  start(): void {
    this.started = true
  }
  close(): void {
    this.closed = true
  }
}

class FakeVadWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  private listeners: Array<(m: unknown) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
    const msg = message as { type?: string; sessionId?: string }
    if (msg.type === 'init') {
      queueMicrotask(() =>
        this.emit({ type: 'ready', sttState: 'ready', sttModelId: 'sherpa-onnx-whisper-base.en' })
      )
    } else if (msg.type === 'transcribe-segment' && msg.sessionId) {
      queueMicrotask(() =>
        this.emit({
          type: 'stt-result',
          sessionId: msg.sessionId,
          status: 'ok',
          text: 'Fallback Whisper transcript',
          durationMs: 30,
          audioDurationMs: 1000
        })
      )
    }
  }
  on(event: 'message' | 'exit', listener: (arg: never) => void): void {
    if (event === 'message') this.listeners.push(listener as (m: unknown) => void)
  }
  kill(): void {
    this.killed = true
  }
  emit(msg: unknown): void {
    for (const l of this.listeners) l(msg)
  }
}

class DummyTtsWorker implements VoiceWorkerLike {
  posted: unknown[] = []
  killed = false
  private listeners: Array<(m: unknown) => void> = []
  postMessage(message: unknown): void {
    this.posted.push(message)
    const obj = message as { type?: string }
    if (obj.type === 'init') {
      queueMicrotask(() =>
        this.emit({ type: 'ready', ttsState: 'ready', modelId: 'kokoro', sampleRate: 24000 })
      )
    }
  }
  on(event: 'message' | 'exit', listener: (arg: never) => void): void {
    if (event === 'message') this.listeners.push(listener as (m: unknown) => void)
  }
  kill(): void {
    this.killed = true
  }
  emit(msg: unknown): void {
    for (const l of this.listeners) l(msg)
  }
}

test('Stage A & Security: SARVAM_API_KEY loads strictly in main dev env, never logs secrets, and validates settings payloads', () => {
  const parsed = parseDotEnvContent('SARVAM_API_KEY="sarvam_secret_key_999"\nOTHER_VAR=ignored')
  assert.equal(parsed['SARVAM_API_KEY'], 'sarvam_secret_key_999')
  assert.equal(parsed['OTHER_VAR'], undefined)

  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const prev = process.env['SARVAM_API_KEY']
  process.env['SARVAM_API_KEY'] = 'sarvam_secret_key_999'
  try {
    const summary = loadMainEnvironment({
      isPackaged: true,
      appPath: process.cwd(),
      logger
    })
    assert.equal(summary.hasSarvamCredentials, true)
    assert.equal(JSON.stringify(logs).includes('sarvam_secret_key_999'), false)
  } finally {
    if (prev === undefined) delete process.env['SARVAM_API_KEY']
    else process.env['SARVAM_API_KEY'] = prev
  }

  assert.equal(
    validateUpdateSpeechProviderSettingsRequest({
      sttProvider: 'cloud-sarvam-saaras',
      cloudSpeechEnabled: true,
      sarvamLanguageCode: 'hi-IN',
      sarvamSttMode: 'codemix',
      sarvamKeyterms: ['GRAVO', 'Electron']
    }).ok,
    true
  )
  assert.equal(validateUpdateSpeechProviderSettingsRequest({ sarvamSpeaker: '../bad!' }).ok, false)
  assert.equal(validateUpdateSpeechProviderSettingsRequest({}).ok, false)
})

test('Stage B: Sarvam Saaras Realtime STT WebSocket enforces auth headers, streams PCM16, emits interim partials, finalizes once on flush, and handles disconnects/timeouts', async () => {
  const partials: string[] = []
  const vadSignals: string[] = []
  let seenAuthHeader: string | string[] | undefined
  let audioFramesRx = 0
  let flushCount = 0

  const { wsUrl, closeServer } = await startMockWsServer((conn) => {
    seenAuthHeader = conn.headers['api-subscription-key']
    conn.onClientMessage((text) => {
      const msg = JSON.parse(text) as {
        type?: string
        audio?: { encoding?: string; data?: string }
      }
      if (msg.audio?.data) {
        audioFramesRx += 1
        assert.equal(msg.audio.encoding, 'audio/wav')
        if (audioFramesRx === 1) {
          conn.sendText(JSON.stringify({ type: 'events', data: { signal_type: 'START_SPEECH' } }))
          conn.sendText(JSON.stringify({ type: 'partial', data: { transcript: 'check server' } }))
        }
      } else if (msg.type === 'flush') {
        flushCount += 1
        conn.sendText(JSON.stringify({ type: 'events', data: { signal_type: 'END_SPEECH' } }))
        conn.sendText(
          JSON.stringify({
            type: 'data',
            data: { transcript: 'Check server status now', metrics: { audio_duration: 1.0 } }
          })
        )
      }
    })
  })

  try {
    // Unauthorized / unconsented session fails closed immediately without connecting
    const denied = openSarvamSttStream({
      sessionId: 'sess_denied',
      apiKey: 'secret_k',
      cloudUploadPermitted: false,
      endpointUrl: wsUrl
    })
    const deniedRes = await denied.flushAndComplete()
    assert.equal(deniedRes.status, 'error')
    assert.equal(deniedRes.failureKind, 'consent_required')
    assert.equal(audioFramesRx, 0)

    // Consented session streams over real Node WebSocket
    const session = openSarvamSttStream({
      sessionId: 'sess_saaras_01',
      apiKey: 'sarvam_live_mock_key',
      cloudUploadPermitted: true,
      endpointUrl: wsUrl,
      languageCode: 'en-IN',
      mode: 'codemix',
      keyterms: ['GRAVO', 'Electron'],
      onPartialTranscript: (txt) => partials.push(txt),
      onVadSignal: (sig) => vadSignals.push(sig)
    })

    session.sendAudioFrame(new Float32Array(512).fill(0.2))
    await new Promise((r) => setTimeout(r, 40))
    const finalRes = await session.flushAndComplete()

    assert.equal(seenAuthHeader, 'sarvam_live_mock_key')
    assert.equal(flushCount, 1)
    assert.deepEqual(vadSignals, ['START_SPEECH', 'END_SPEECH'])
    assert.deepEqual(partials, ['check server'])
    assert.equal(finalRes.status, 'ok')
    assert.equal(finalRes.text, 'Check server status now')
    assert.equal(session.isClosed(), true)

    // Cancellation stops late transmissions immediately
    const ac = new AbortController()
    const cancelStream = openSarvamSttStream({
      sessionId: 'sess_cancel_01',
      apiKey: 'sarvam_live_mock_key',
      cloudUploadPermitted: true,
      endpointUrl: wsUrl,
      signal: ac.signal
    })
    ac.abort()
    assert.equal(cancelStream.sendAudioFrame(new Float32Array(512).fill(0.1)), false)
    assert.equal((await cancelStream.flushAndComplete()).status, 'cancelled')
  } finally {
    await closeServer()
  }
})

test('Stage C: Sarvam Bulbul v4 Flash WebSocket authenticates, streams 24 kHz linear16 chunks incrementally, handles cancellation/errors safely', async () => {
  let seenAuthHeader: string | string[] | undefined
  let seenSpeaker: unknown
  let serverSocket: { close: (code?: number) => void } | null = null

  const { wsUrl, closeServer } = await startMockWsServer((conn) => {
    seenAuthHeader = conn.headers['api-subscription-key']
    serverSocket = conn
    conn.onClientMessage((text) => {
      const msg = JSON.parse(text) as {
        type?: string
        data?: { speaker?: string; speech_sample_rate?: number }
      }
      if (msg.type === 'config') {
        seenSpeaker = msg.data?.speaker
        assert.equal(msg.data?.speech_sample_rate, 24000)
      } else if (msg.type === 'flush') {
        // Send two sequential 24 kHz Int16 PCM chunks followed by final completion event
        const pcm1 = Buffer.alloc(2400 * 2)
        for (let i = 0; i < 2400; i += 1) pcm1.writeInt16LE(3276, i * 2)
        conn.sendText(
          JSON.stringify({
            type: 'audio',
            data: { audio: pcm1.toString('base64'), content_type: 'audio/l16' }
          })
        )
        setTimeout(() => {
          conn.sendText(
            JSON.stringify({
              type: 'audio',
              data: { audio: pcm1.toString('base64'), content_type: 'audio/l16' }
            })
          )
          conn.sendText(JSON.stringify({ type: 'event', data: { event_type: 'final' } }))
        }, 60)
      }
    })
  })

  try {
    const receivedChunks: TtsStreamAudioChunkEvent[] = []
    const stream = streamSarvamBulbulSpeech({
      sessionId: 'tts_bulbul_01',
      text: 'Hello from Bulbul four flash.',
      apiKey: 'sarvam_tts_mock_key',
      cloudSynthesisPermitted: true,
      endpointUrl: wsUrl,
      speaker: 'simran_en_customer',
      sampleRate: TTS_DEFAULT_SAMPLE_RATE,
      onChunk: (c) => receivedChunks.push(c)
    })

    const res = await stream.promise
    assert.equal(seenAuthHeader, 'sarvam_tts_mock_key')
    assert.equal(seenSpeaker, 'simran_en_customer')
    assert.equal(res.ok, true)
    assert.equal(res.chunkCount, 2)
    assert.equal(receivedChunks[0].chunkIndex, 0)
    assert.equal(receivedChunks[1].chunkIndex, 1)
    assert.equal(receivedChunks[0].sampleRate, 24000)
    assert.ok(Math.abs(receivedChunks[0].samples[0] - 3276 / 32768) < 0.001)

    // Barge-in cancellation stops socket cleanly & discards late frames
    const afterCancelChunks: TtsStreamAudioChunkEvent[] = []
    let notifyFirstChunk: (() => void) | undefined
    const firstChunkArrived = new Promise<void>((resolve) => {
      notifyFirstChunk = resolve
    })
    const ac = new AbortController()
    const abortable = streamSarvamBulbulSpeech({
      sessionId: 'tts_bulbul_abort',
      text: 'Cancel mid stream cleanly.',
      apiKey: 'sarvam_tts_mock_key',
      cloudSynthesisPermitted: true,
      endpointUrl: wsUrl,
      sampleRate: TTS_DEFAULT_SAMPLE_RATE,
      signal: ac.signal,
      onChunk: (c) => {
        afterCancelChunks.push(c)
        if (afterCancelChunks.length === 1 && notifyFirstChunk) {
          notifyFirstChunk()
        }
      }
    })
    await firstChunkArrived
    ac.abort()
    const cancelledRes = await abortable.promise
    assert.equal(cancelledRes.status, 'cancelled')
    assert.equal(afterCancelChunks.length, 1)
    void serverSocket
  } finally {
    await closeServer()
  }
})

test('Stage D & F: VoiceSessionManager gates idle audio from cloud, keeps partials provisional, submits final once, and falls back to Whisper when allowed', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const worker = new FakeVadWorker()
  const transcripts: VoiceTranscriptEvent[] = []
  const submittedPrompts: string[] = []

  const convSvc = createConversationService({
    generateResponse: async (prompt) => {
      submittedPrompts.push(prompt)
      return {
        ok: true,
        providerId: 'moss',
        providerName: 'Moss Inference',
        model: 'moss/fastlane-1',
        text: `Answered: ${prompt}`,
        fallbackUsed: false
      }
    },
    getRegistryStatus: () => ({
      overallState: 'connected',
      activeProviderId: 'moss',
      providers: []
    })
  })

  const registry = createSpeechProviderRegistry({
    isLocalWhisperReady: () => true,
    isLocalKokoroReady: () => true,
    getSarvamApiKey: () => 'sarvam_test_secret'
  })
  registry.updateSettings({
    sttProvider: 'cloud-sarvam-saaras',
    cloudSpeechEnabled: true,
    cloudSttAudioUploadConsented: true,
    allowCloudToLocalFallback: true
  })

  let sentFramesToCloud = 0
  let flushTriggers = 0
  let failNextCloudTurn = false
  let partialCb: ((t: string) => void) | undefined

  const voice = createVoiceSessionManager({
    logger,
    modelPath: 'silero_vad.onnx',
    sttModelDir: 'fake-stt',
    inspectSttModel: () => ({ status: 'installed' }),
    spawnWorker: () => worker,
    createChannel: () => ({ port1: new MockPort(), port2: new MockPort() }),
    emitStateChanged: () => {},
    emitVadEvent: () => {},
    emitTranscript: (ev) => transcripts.push(ev),
    onTranscriptSubmit: (prompt, opts) => convSvc.sendPrompt(prompt, opts),
    speechProviderRegistry: registry,
    openCloudSttStream: (opts) => {
      partialCb = opts.onPartialTranscript
      return {
        sendAudioFrame: (): boolean => {
          sentFramesToCloud += 1
          return true
        },
        flushAndComplete: async () => {
          flushTriggers += 1
          if (failNextCloudTurn) {
            return {
              status: 'error',
              text: '',
              firstPartialLatencyMs: null,
              durationMs: 25,
              audioDurationMs: 500,
              failureKind: 'capacity_error',
              message: 'Service busy'
            }
          }
          return {
            status: 'ok',
            text: 'Final cloud transcript',
            firstPartialLatencyMs: 20,
            durationMs: 45,
            audioDurationMs: 1000
          }
        },
        cancel: (): void => {},
        isClosed: (): boolean => false
      }
    }
  })

  // Turn 1: Idle frames before speech-start stay local; only after speech-start do they upload
  const s1 = await voice.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(s1.ok, true)
  if (!s1.ok) return

  voice.handleIncomingAudioMessage({
    sessionId: s1.data.sessionId,
    sampleRate: VOICE_SAMPLE_RATE,
    samples: new Float32Array(512) // idle noise -> held locally in pre-speech ring only!
  })
  assert.equal(sentFramesToCloud, 0)

  worker.emit({ type: 'vad-event', sessionId: s1.data.sessionId, eventType: 'speech-start' })
  // Pre-speech ring flushed on speech-start
  assert.equal(sentFramesToCloud, 1)

  partialCb?.('Final cloud')
  assert.equal(
    transcripts.some((t) => t.status === 'partial' && t.text === 'Final cloud'),
    true
  )
  // Interim partial MUST NOT trigger Moss/ConversationService!
  assert.equal(submittedPrompts.length, 0)

  worker.emit({
    type: 'vad-event',
    sessionId: s1.data.sessionId,
    eventType: 'speech-end',
    sampleCount: 512
  })
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(flushTriggers, 1)
  assert.deepEqual(submittedPrompts, ['Final cloud transcript'])

  // Turn 2: Cloud failure triggers local Whisper fallback cleanly when allowCloudToLocalFallback is true
  failNextCloudTurn = true
  const s2 = await voice.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(s2.ok, true)
  if (!s2.ok) return
  worker.emit({ type: 'vad-event', sessionId: s2.data.sessionId, eventType: 'speech-start' })
  worker.emit({
    type: 'vad-event',
    sessionId: s2.data.sessionId,
    eventType: 'speech-end',
    sampleCount: 512
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(submittedPrompts, ['Final cloud transcript', 'Fallback Whisper transcript'])

  // Logs never expose secrets or full transcripts
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('sarvam_test_secret'), false)
  assert.equal(serializedLogs.includes('Final cloud transcript'), false)
  voice.shutdown()
})

test('Stage C & E: TtsSessionManager streams Bulbul chunks sequentially into TtsPlaybackController and halts immediately on barge-in', async () => {
  const origWindow = globalThis.window
  const origAudioContext = globalThis.AudioContext
  const origRaf = globalThis.requestAnimationFrame
  const origCancelRaf = globalThis.cancelAnimationFrame

  let activeStopped = 0
  const playedChunkLengths: number[] = []
  const rmsLevels: number[] = []

  class StreamingMockAudioContext {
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
        connect: (): void => {},
        getFloatTimeDomainData: (arr: Float32Array): void => {
          arr.fill(0.18)
        }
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
        connect: (): void => {},
        disconnect: (): void => {},
        start: (): void => {
          const buf = src.buffer as { getChannelData: (c: number) => Float32Array }
          playedChunkLengths.push(buf.getChannelData(0).length)
          setTimeout(() => src.onended?.(), 15)
        },
        stop: (): void => {
          activeStopped += 1
        }
      }
      return src
    }
  }

  try {
    Object.assign(globalThis, {
      window: {},
      AudioContext: StreamingMockAudioContext,
      requestAnimationFrame: (cb: FrameRequestCallback) =>
        setTimeout(() => cb(performance.now()), 4) as unknown as number,
      cancelAnimationFrame: (id: number) => clearTimeout(id)
    })

    const chunkListeners = new Set<(e: TtsStreamAudioChunkEvent) => void>()
    const doneListeners = new Set<(e: TtsStreamCompletedEvent) => void>()
    const stateListeners = new Set<(e: TtsStateChangedEvent) => void>()

    const registry = createSpeechProviderRegistry({
      isLocalWhisperReady: () => true,
      isLocalKokoroReady: () => true,
      getSarvamApiKey: () => 'sarvam_stream_key'
    })
    registry.updateSettings({
      ttsProvider: 'cloud-sarvam-bulbul',
      cloudSpeechEnabled: true,
      cloudTtsSynthesisConsented: true
    })

    let cloudCancelled = false
    const tts = createTtsSessionManager({
      logger: createAppLogger({ isDev: true, sink: () => {} }),
      ttsModelDir: 'fake-tts',
      inspectTtsModel: () => ({ status: 'installed', setupInstructions: '' }),
      spawnWorker: () => new DummyTtsWorker(),
      speechProviderRegistry: registry,
      emitStateChanged: (ev) => {
        for (const l of stateListeners) l(ev)
      },
      emitAudioChunk: (ev) => {
        for (const l of chunkListeners) l(ev)
      },
      emitStreamCompleted: (ev) => {
        for (const l of doneListeners) l(ev)
      },
      streamCloudTts: (opts) => {
        let timer1: ReturnType<typeof setTimeout> | null = null
        let resolveP!: (v: {
          ok: boolean
          status: 'ok' | 'cancelled'
          chunkCount: number
          totalAudioMs: number
          firstAudioLatencyMs: number
        }) => void
        const promise = new Promise<{
          ok: boolean
          status: 'ok' | 'cancelled'
          chunkCount: number
          totalAudioMs: number
          firstAudioLatencyMs: number
        }>((r) => {
          resolveP = r
        })

        // Emit chunk 0 immediately, chunk 1 slightly later unless barge-in cancels
        queueMicrotask(() => {
          if (cloudCancelled) return
          opts.onChunk({
            sessionId: opts.sessionId,
            chunkIndex: 0,
            sampleRate: 24000,
            channels: 1,
            samples: new Float32Array(1200).fill(0.15),
            durationMs: 50,
            synthesisMs: 10
          })
          timer1 = setTimeout(() => {
            if (cloudCancelled) return
            opts.onChunk({
              sessionId: opts.sessionId,
              chunkIndex: 1,
              sampleRate: 24000,
              channels: 1,
              samples: new Float32Array(2400).fill(0.15),
              durationMs: 100,
              synthesisMs: 15
            })
            resolveP({
              ok: true,
              status: 'ok',
              chunkCount: 2,
              totalAudioMs: 150,
              firstAudioLatencyMs: 10
            })
          }, 5)
        })

        return {
          promise,
          cancel: (): void => {
            cloudCancelled = true
            if (timer1) clearTimeout(timer1)
            resolveP({
              ok: false,
              status: 'cancelled',
              chunkCount: 1,
              totalAudioMs: 50,
              firstAudioLatencyMs: 10
            })
          }
        }
      }
    })

    const playback = createTtsPlaybackController({
      client: {
        startTtsSession: (req) => tts.startSession(req).then((r) => ({ ...r, timestamp: '' })),
        synthesizeTtsChunk: (req) =>
          tts.synthesizeChunk(req).then((r) => ({ ...r, timestamp: '' })),
        stopTtsSession: async (req) => ({ ok: true, data: tts.stopSession(req), timestamp: '' }),
        reportTtsPlaybackState: async (req) => ({
          ok: true,
          data: tts.reportPlaybackState(req.sessionId, req.state, req.errorMessage),
          timestamp: ''
        }),
        onTtsAudioChunk: (l) => {
          chunkListeners.add(l)
          return () => chunkListeners.delete(l)
        },
        onTtsStreamCompleted: (l) => {
          doneListeners.add(l)
          return () => doneListeners.delete(l)
        }
      },
      callbacks: {
        onStateChanged: () => {},
        onAudioLevel: (lvl) => rmsLevels.push(lvl)
      }
    })

    await playback.speakResponse('Streaming Bulbul response works seamlessly.')
    assert.deepEqual(playedChunkLengths, [1200, 2400])
    assert.equal(playback.getLastDiagnostic()?.stage, 'session_completed')
    assert.equal(rmsLevels[rmsLevels.length - 1], 0)

    // Verify barge-in mid-stream cancels Bulbul adapter & halts active AudioBufferSourceNode
    cloudCancelled = false
    const speakTurn2 = playback.speakResponse('Interruptible Bulbul stream.')
    await new Promise((r) => setTimeout(r, 8))
    await playback.stop('barge_in')
    await speakTurn2
    assert.ok(activeStopped >= 1 || cloudCancelled)
    assert.equal(playback.isSpeaking(), false)

    playback.dispose()
    tts.shutdown()
  } finally {
    Object.assign(globalThis, {
      window: origWindow,
      AudioContext: origAudioContext,
      requestAnimationFrame: origRaf,
      cancelAnimationFrame: origCancelRaf
    })
  }
})

test('Phase 4H Stage E: Saaras & Bulbul handle disconnect, timeout, server errors, malformed JSON, and barge-in without stale audio or local->cloud escalation', async () => {
  // 1. Unexpected disconnect, server 503/429, and malformed JSON over real local Node WebSocket
  let scenario: 'disconnect' | 'server_503' | 'malformed' | 'slow_hang' = 'disconnect'
  const { wsUrl, closeServer } = await startMockWsServer((conn) => {
    conn.onClientMessage((text) => {
      const msg = JSON.parse(text) as { type?: string; audio?: { data?: string } }
      if (scenario === 'disconnect' && msg.audio?.data) {
        conn.close(1011)
      } else if (scenario === 'server_503' && (msg.type === 'flush' || msg.type === 'config')) {
        conn.sendText(
          JSON.stringify({ type: 'error', data: { message: '503 service overloaded' } })
        )
      } else if (scenario === 'malformed' && (msg.type === 'flush' || msg.type === 'config')) {
        conn.sendText('{not_valid_json')
      } else if (scenario === 'slow_hang') {
        // Intentionally never respond to verify timeout recovery.
      }
    })
  })

  try {
    scenario = 'disconnect'
    const sttDrop = openSarvamSttStream({
      sessionId: '4h_drop',
      apiKey: 'mock_key',
      cloudUploadPermitted: true,
      endpointUrl: wsUrl
    })
    sttDrop.sendAudioFrame(new Float32Array(512).fill(0.1))
    const dropRes = await sttDrop.flushAndComplete(200)
    assert.equal(dropRes.status, 'error')
    assert.equal(dropRes.failureKind, 'unexpected_disconnect')

    scenario = 'server_503'
    const stt503 = openSarvamSttStream({
      sessionId: '4h_503',
      apiKey: 'mock_key',
      cloudUploadPermitted: true,
      endpointUrl: wsUrl
    })
    stt503.sendAudioFrame(new Float32Array(512).fill(0.1))
    const res503 = await stt503.flushAndComplete(200)
    assert.equal(res503.status, 'error')
    assert.equal(res503.failureKind, 'capacity_error')

    scenario = 'malformed'
    const ttsMalformedChunks: TtsStreamAudioChunkEvent[] = []
    const ttsBad = await streamSarvamBulbulSpeech({
      sessionId: '4h_tts_malformed',
      text: 'Malformed payload test.',
      apiKey: 'mock_key',
      cloudSynthesisPermitted: true,
      endpointUrl: wsUrl,
      onChunk: (c) => ttsMalformedChunks.push(c)
    }).promise
    assert.equal(ttsBad.ok, false)
    assert.equal(ttsBad.failureKind, 'malformed_message')
    assert.equal(ttsMalformedChunks.length, 0)

    scenario = 'slow_hang'
    const ttsTimeout = await streamSarvamBulbulSpeech({
      sessionId: '4h_tts_timeout',
      text: 'Slow network timeout test.',
      apiKey: 'mock_key',
      cloudSynthesisPermitted: true,
      endpointUrl: wsUrl,
      connectTimeoutMs: 300,
      streamTimeoutMs: 50,
      onChunk: () => {}
    }).promise
    assert.equal(ttsTimeout.ok, false)
    assert.equal(ttsTimeout.failureKind, 'timeout')

    // Slow hang interrupted mid-wait by user barge-in reports clean cancelled with zero stale chunks
    const bargeAc = new AbortController()
    const bargeChunks: TtsStreamAudioChunkEvent[] = []
    const ttsInterrupted = streamSarvamBulbulSpeech({
      sessionId: '4h_tts_barge',
      text: 'Interrupt during slow stream.',
      apiKey: 'mock_key',
      cloudSynthesisPermitted: true,
      endpointUrl: wsUrl,
      connectTimeoutMs: 1000,
      streamTimeoutMs: 1000,
      signal: bargeAc.signal,
      onChunk: (c) => bargeChunks.push(c)
    })
    setTimeout(() => bargeAc.abort(), 15)
    const bargeRes = await ttsInterrupted.promise
    assert.equal(bargeRes.status, 'cancelled')
    assert.equal(bargeChunks.length, 0)
  } finally {
    await closeServer()
  }

  // 2. Verify TtsSessionManager falls back to local Kokoro ONLY when allowCloudToLocalFallback=true
  //    and NEVER escalates local Kokoro errors to cloud Bulbul.
  const localOnlyRegistry = createSpeechProviderRegistry({
    isLocalWhisperReady: () => true,
    isLocalKokoroReady: () => true,
    getSarvamApiKey: () => 'mock_key'
  })
  localOnlyRegistry.updateSettings({
    ttsProvider: 'local-kokoro',
    cloudSpeechEnabled: true,
    cloudTtsSynthesisConsented: true
  })
  let cloudCalledForLocal = false
  const localTtsMgr = createTtsSessionManager({
    logger: createAppLogger({ isDev: false }),
    ttsModelDir: 'fake',
    customLexiconPath: 'fake',
    inspectTtsModel: () => ({ status: 'installed', setupInstructions: '' }),
    spawnWorker: () => {
      const m: Record<string, Set<(...a: unknown[]) => void>> = {}
      return {
        on: (ev, fn) => {
          m[ev] = m[ev] ?? new Set()
          m[ev].add(fn)
        },
        postMessage: (msg: unknown) => {
          const d = msg as { type: string; requestId?: string }
          if (d.type === 'init') {
            setTimeout(() => {
              m['message']?.forEach((fn) =>
                fn({ type: 'ready', ttsState: 'ready', sampleRate: 24000 })
              )
            }, 0)
          } else if (d.type === 'synthesize') {
            setTimeout(() => {
              m['message']?.forEach((fn) =>
                fn({
                  type: 'synth-error',
                  requestId: d.requestId,
                  message: 'Simulated local synth failure'
                })
              )
            }, 0)
          }
        },
        kill: () => true
      }
    },
    emitStateChanged: () => {},
    emitAudioChunk: () => {},
    emitStreamCompleted: () => {},
    speechProviderRegistry: localOnlyRegistry,
    streamCloudTts: () => {
      cloudCalledForLocal = true
      return {
        promise: Promise.resolve({
          ok: true,
          status: 'ok',
          chunkCount: 0,
          totalAudioMs: 0,
          firstAudioLatencyMs: 0
        }),
        cancel: () => {}
      }
    }
  })

  const startedLocal = await localTtsMgr.startSession({ text: 'Stay offline only.' })
  assert.equal(startedLocal.ok, true)
  if (startedLocal.ok) {
    const synthAttempt = await localTtsMgr.synthesizeChunk({
      sessionId: startedLocal.data.sessionId,
      sentenceIndex: 0,
      text: 'Stay offline only.'
    })
    assert.equal(synthAttempt.ok, false)
  }
  assert.equal(cloudCalledForLocal, false)
  localTtsMgr.shutdown()
})
