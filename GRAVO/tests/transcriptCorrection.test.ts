import assert from 'node:assert/strict'
import test from 'node:test'
import { createBackendServices } from '../src/main/backend'
import { registerIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import { createConversationService } from '../src/main/backend/services/conversationService'
import {
  createVoiceSessionManager,
  type PortLike,
  type VoiceWorkerLike
} from '../src/main/backend/services/voiceSessionManager'
import { validateUpdateTranscriptCorrectionSettingsRequest } from '../src/main/backend/validators'
import { createOllamaCorrectionAdapter } from '../src/main/voice/ollamaCorrectionAdapter'
import { createTranscriptCorrectionService } from '../src/main/voice/transcriptCorrectionService'
import { createDeterministicCorrector } from '../src/main/voice/transcriptDeterministicCorrector'
import {
  analyzeTranscriptLanguage,
  extractProtectedEntities
} from '../src/main/voice/transcriptLanguageAnalyzer'
import {
  shouldInvokeLocalLlm,
  validateCorrectedTranscript
} from '../src/main/voice/transcriptValidation'
import { GRAVO_IPC_CHANNELS } from '../src/shared/ipc'
import { VOICE_SAMPLE_RATE, type VoiceTranscriptEvent } from '../src/shared/voice'

class FakePort implements PortLike {
  started = false
  closed = false
  on(): void {
    this.started = Boolean(this.started)
  }
  start(): void {
    this.started = true
  }
  close(): void {
    this.closed = true
  }
}

class FakeSttWorker implements VoiceWorkerLike {
  private readonly messageHandlers = new Set<(message: unknown) => void>()
  private readonly exitHandlers = new Set<(code: number) => void>()
  on(event: 'message', listener: (message: unknown) => void): void
  on(event: 'exit', listener: (code: number) => void): void
  on(
    event: 'message' | 'exit',
    listener: ((message: unknown) => void) | ((code: number) => void)
  ): void {
    if (event === 'message') {
      this.messageHandlers.add(listener as (message: unknown) => void)
    } else {
      this.exitHandlers.add(listener as (code: number) => void)
    }
  }
  emit(msg: unknown): void {
    for (const listener of this.messageHandlers) {
      listener(msg)
    }
  }
  postMessage(message: unknown): void {
    const payload = message as { type?: string }
    if (payload.type === 'init') {
      queueMicrotask(() => {
        this.emit({ type: 'ready', vadState: 'ready', sttState: 'ready' })
      })
    }
  }
  kill(): boolean {
    return true
  }
}

test('Phase 4J language analyzer detects English, Hindi, Marathi, Romanized/Devanagari Hinglish, and unknown safely', () => {
  assert.equal(analyzeTranscriptLanguage('Check Electron status now').language, 'en')
  assert.equal(analyzeTranscriptLanguage('नमस्ते आज का सिस्टम स्टेटस बताइए').language, 'hi')
  assert.equal(
    analyzeTranscriptLanguage('कृपया आजची प्रणाली स्थिती आणि मायक्रोफोन तपासणी सांगा').language,
    'mr'
  )
  // Technical Hindi & Marathi keeping English nouns must NOT collapse to English
  assert.equal(analyzeTranscriptLanguage('आज का Electron और Ollama स्टेटस बताइए').language, 'hi')
  assert.equal(analyzeTranscriptLanguage('कृपया Electron आणि Ollama ची स्थिती सांगा').language, 'mr')
  // Romanized Hinglish and Devanagari-English mixed speech
  assert.equal(
    analyzeTranscriptLanguage('Bhai Electron app open karo aur Ollama check karke batao').language,
    'hinglish'
  )
  assert.equal(
    analyzeTranscriptLanguage('आज हम local Ollama model को test कर रहे हैं और benchmark चलाना है')
      .language,
    'hinglish'
  )
  assert.equal(analyzeTranscriptLanguage('... ??? 12345').language, 'unknown')
})

test('Phase 4J deterministic corrector handles GRAVO vocabulary, custom rules, protected entities, and avoids false hits', () => {
  const corrector = createDeterministicCorrector({
    extraRules: [
      {
        id: 'custom_vitest',
        canonical: 'CustomBench',
        variants: ['custom bench']
      }
    ]
  })

  const tech = corrector.correct(
    'Compare graveau, typescrip, olama, elektron, co co row, see hero vad, sherpa onyx, and wispr with custom bench.'
  )
  assert.equal(
    tech.correctedText,
    'Compare GRAVO, TypeScript, Ollama, Electron, Kokoro, Silero VAD, sherpa-onnx, and Whisper with CustomBench.'
  )

  // Protected entities (URLs, paths, emails, code identifiers, numbers, versions, currencies) stay intact
  const entitiesInput =
    'Send email dev@graveau.ai, open https://olama.dev/graveau, read src/main/graveau/file.ts and v2.0.4 at ₹0.49.'
  const entityResult = corrector.correct(entitiesInput)
  assert.equal(entityResult.correctedText, entitiesInput)
  const extracted = extractProtectedEntities(entitiesInput)
  assert.ok(extracted.some((e) => e.kind === 'email' && e.value === 'dev@graveau.ai'))
  assert.ok(extracted.some((e) => e.kind === 'url' && e.value === 'https://olama.dev/graveau'))
  assert.ok(extracted.some((e) => e.kind === 'path' && e.value === 'src/main/graveau/file.ts'))

  // Ordinary English words are never falsely rewritten into technical terms
  const ordinary = 'I heard a quiet whisper while looking at green moss and rocks.'
  assert.equal(corrector.correct(ordinary).correctedText, ordinary)
  assert.equal(corrector.correct(ordinary).changed, false)
})

test('Phase 4J validator rejects malformed/unsafe corrections, script switching, dropped entities, and assistant replies', () => {
  const rawEntities = extractProtectedEntities('Check https://docs.gravo.dev port 11434 today.')

  // Drops protected URL/port -> rejected
  const dropped = validateCorrectedTranscript({
    rawTranscript: 'Check https://docs.gravo.dev port 11434 today.',
    workingTranscript: 'Check https://docs.gravo.dev port 11434 today.',
    candidateTranscript: 'Check documentation port today.',
    language: 'en',
    protectedEntities: rawEntities
  })
  assert.equal(dropped.valid, false)

  // Romanized Hinglish turned into Devanagari -> rejected
  const scriptConverted = validateCorrectedTranscript({
    rawTranscript: 'Bhai Electron open karo.',
    workingTranscript: 'Bhai Electron open karo.',
    candidateTranscript: 'भाई इलेक्ट्रॉन ओपन करो।',
    language: 'hinglish',
    protectedEntities: []
  })
  assert.equal(scriptConverted.valid, false)

  // Hindi Devanagari translated into English -> rejected
  const translated = validateCorrectedTranscript({
    rawTranscript: 'आज का मौसम कैसा है',
    workingTranscript: 'आज का मौसम कैसा है',
    candidateTranscript: 'How is the weather today?',
    language: 'hi',
    protectedEntities: []
  })
  assert.equal(translated.valid, false)

  // Assistant reply / excessive additions -> rejected
  const answered = validateCorrectedTranscript({
    rawTranscript: 'What is Electron?',
    workingTranscript: 'What is Electron?',
    candidateTranscript:
      'Sure, Electron is a framework for building desktop applications with web technologies.',
    language: 'en',
    protectedEntities: []
  })
  assert.equal(answered.valid, false)

  // Mixed script transliterating Latin words into Devanagari -> rejected
  const latinTranslit = validateCorrectedTranscript({
    rawTranscript: 'Aaj शाम को 5:30 PM पर Ollama और Whisper test karna hai.',
    workingTranscript: 'Aaj शाम को 5:30 PM पर Ollama और Whisper test karna hai.',
    candidateTranscript: 'आज शाम को 5:30 PM पर Ollama और Whisper टेस्ट करना है.',
    language: 'hinglish',
    protectedEntities: extractProtectedEntities(
      'Aaj शाम को 5:30 PM पर Ollama और Whisper test karna hai.'
    )
  })
  assert.equal(latinTranslit.valid, false)

  // Punctuation-only polishing on valid Hindi preserves exact fallback text
  const punctOnly = validateCorrectedTranscript({
    rawTranscript: 'नमस्ते आज का मौसम कैसा है?',
    workingTranscript: 'नमस्ते आज का मौसम कैसा है?',
    candidateTranscript: 'नमस्ते, आज का मौसम कैसा है?',
    language: 'hi',
    protectedEntities: []
  })
  assert.equal(punctOnly.valid, true)
  assert.equal(punctOnly.acceptedTranscript, 'नमस्ते आज का मौसम कैसा है?')
})

test('Phase 4J Ollama adapter enforces local loopback URL only, strict JSON schema, timeout, and AbortSignal', async () => {
  assert.throws(() => createOllamaCorrectionAdapter({ baseUrl: 'https://api.sarvam.ai' }))
  assert.throws(() => createOllamaCorrectionAdapter({ baseUrl: 'https://moss.example.com' }))

  let callCount = 0
  const malformedAdapter = createOllamaCorrectionAdapter({
    fetchImpl: async (url) => {
      callCount += 1
      assert.ok(String(url).startsWith('http://127.0.0.1:11434'))
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({ correctedTranscript: 'test', changed: true, extraField: 1 })
          }
        }),
        { status: 200 }
      )
    }
  })

  const badJsonRes = await malformedAdapter.correctTranscript({
    transcript: 'test graveau error',
    language: 'en',
    protectedEntities: []
  })
  assert.equal(badJsonRes.ok, false)
  if (!badJsonRes.ok) assert.equal(badJsonRes.reason, 'malformed_json')
  assert.equal(callCount, 1)

  // Timeout + AbortSignal fallback check
  const logger = createAppLogger({ isDev: false })
  const timeoutSvc = createTranscriptCorrectionService({
    logger,
    ollamaAdapter: createOllamaCorrectionAdapter({
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
    }),
    initialSettings: { enabled: true, useLocalLlm: true, timeoutMs: 40 }
  })

  const timedOut = await timeoutSvc.correctTranscript('olama graveau check karke batao')
  assert.equal(timedOut.finalTranscript, 'Ollama GRAVO check karke batao')
  assert.equal(timedOut.correctionMethod, 'deterministic')
  assert.ok(timedOut.warnings.some((w) => /timed out/i.test(w)))

  // Clean simple English does not call local Qwen at all
  const policySkip = shouldInvokeLocalLlm({
    rawTranscript: 'Check status now.',
    workingTranscript: 'Check status now.',
    language: 'en',
    appliedDeterministicCount: 0,
    useLocalLlm: true
  })
  assert.equal(policySkip.invoke, false)
})

test('Phase 4J integrates with VoiceSessionManager cleanly: skips partials & typed prompts, cancels stale turns, and logs zero transcripts', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const worker = new FakeSttWorker()
  const submittedPrompts: string[] = []
  const emittedTranscripts: VoiceTranscriptEvent[] = []
  let ollamaCalls = 0
  let resolveSlowLlm: (() => void) | undefined
  let blockSlowLlm = false

  const convSvc = createConversationService({
    generateResponse: async (prompt) => {
      submittedPrompts.push(prompt)
      return {
        ok: true,
        providerId: 'moss',
        providerName: 'Moss Inference',
        model: 'moss/fastlane-1',
        text: `Reply: ${prompt}`,
        fallbackUsed: false
      }
    },
    getRegistryStatus: () => ({
      overallState: 'connected',
      activeProviderId: 'moss',
      providers: []
    })
  })

  const correctionSvc = createTranscriptCorrectionService({
    logger,
    ollamaAdapter: {
      checkAvailability: async () => ({
        reachable: true,
        modelAvailable: true,
        availableModels: ['qwen3.5:4b']
      }),
      correctTranscript: async (req) => {
        ollamaCalls += 1
        if (blockSlowLlm) {
          await new Promise<void>((resolve) => {
            resolveSlowLlm = resolve
          })
        }
        if (req.signal?.aborted) {
          return { ok: false, reason: 'cancelled', message: 'cancelled' }
        }
        return {
          ok: true,
          correctedTranscript: req.transcript.replace('typescrip', 'TypeScript'),
          changed: true,
          model: 'qwen3.5:4b'
        }
      }
    }
  })

  const voice = createVoiceSessionManager({
    logger,
    modelPath: 'silero_vad.onnx',
    sttModelDir: 'fake-stt',
    inspectSttModel: () => ({ status: 'installed' }),
    spawnWorker: () => worker,
    createChannel: () => ({ port1: new FakePort(), port2: new FakePort() }),
    emitStateChanged: () => {},
    emitVadEvent: () => {},
    emitTranscript: (ev) => emittedTranscripts.push(ev),
    onTranscriptSubmit: (prompt, opts) => convSvc.sendPrompt(prompt, opts),
    transcriptCorrectionService: correctionSvc
  })

  // Turn 1: partial ignored, final corrected once, submitted once, zero transcripts in logs
  const s1 = await voice.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(s1.ok, true)
  if (!s1.ok) return

  worker.emit({
    type: 'stt-result',
    sessionId: s1.data.sessionId,
    status: 'partial',
    text: 'graveau'
  })
  assert.equal(ollamaCalls, 0)

  worker.emit({
    type: 'stt-result',
    sessionId: s1.data.sessionId,
    status: 'ok',
    text: 'Please check graveau and typescrip status with olama.'
  })
  await new Promise((r) => setTimeout(r, 30))

  assert.equal(submittedPrompts.length, 1)
  assert.equal(submittedPrompts[0], 'Please check GRAVO and TypeScript status with Ollama.')
  assert.equal(emittedTranscripts[0].text, 'Please check GRAVO and TypeScript status with Ollama.')

  // Typed prompt directly through ConversationService is completely unaffected
  await convSvc.sendPrompt('graveau raw typed prompt')
  assert.equal(submittedPrompts[1], 'graveau raw typed prompt')

  // Cancelled/superseded turn during slow Ollama request must never submit duplicate/stale prompt
  blockSlowLlm = true
  const s2 = await voice.startSession({ sampleRate: VOICE_SAMPLE_RATE }, () => {})
  assert.equal(s2.ok, true)
  if (!s2.ok) return

  worker.emit({
    type: 'stt-result',
    sessionId: s2.data.sessionId,
    status: 'ok',
    text: 'bhai olama graveau open karo aur check karo'
  })
  await new Promise((r) => setTimeout(r, 15))
  voice.stopSession({ sessionId: s2.data.sessionId, reason: 'user_stop' })
  if (resolveSlowLlm) {
    resolveSlowLlm()
  }
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(submittedPrompts.length, 2)

  // Logger never leaked transcript contents
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('typescrip'), false)
  assert.equal(serializedLogs.includes('GRAVO and TypeScript'), false)
  assert.equal(serializedLogs.includes('open karo'), false)
})

test('Phase 4J validators & IPC enforce senderFrame checks and bounded settings', async () => {
  assert.equal(validateUpdateTranscriptCorrectionSettingsRequest({}).ok, false)
  assert.equal(validateUpdateTranscriptCorrectionSettingsRequest({ unknownKey: true }).ok, false)
  assert.equal(validateUpdateTranscriptCorrectionSettingsRequest({ timeoutMs: 50 }).ok, false)
  assert.equal(
    validateUpdateTranscriptCorrectionSettingsRequest({ model: 'bad model!!' }).ok,
    false
  )
  assert.equal(
    validateUpdateTranscriptCorrectionSettingsRequest({
      enabled: true,
      model: 'qwen3.5:4b',
      timeoutMs: 2500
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
    ollamaFetch: async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }), { status: 200 })
  })

  const handlers = new Map<string, (e: unknown, p: unknown) => Promise<unknown>>()
  registerIpcHandlers(
    {
      removeHandler: () => {},
      handle: (ch: string, fn: (e: unknown, p: unknown) => Promise<unknown>) => handlers.set(ch, fn)
    } as unknown as Electron.IpcMain,
    services
  )

  const unauth = (await handlers.get(GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS)?.(
    {},
    undefined
  )) as { ok: boolean; error?: { code: string } }
  assert.equal(unauth.ok, false)
  assert.equal(unauth.error?.code, 'UNAUTHORIZED')

  const valid = (await handlers.get(GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS)?.(
    { senderFrame: {}, sender: { postMessage: () => {} } },
    undefined
  )) as { ok: boolean; data?: { modelAvailable: boolean; localEndpoint: string } }
  assert.equal(valid.ok, true)
  assert.equal(valid.data?.modelAvailable, true)
  assert.equal(valid.data?.localEndpoint, 'http://127.0.0.1:11434')
})
