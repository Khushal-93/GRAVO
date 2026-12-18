import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)

// Executed via Electron (`electron scripts/smoke-tts-utility.mjs`) so `utilityProcess` is real.
const electron = require('electron')
const { app, utilityProcess } = electron

if (!app || !utilityProcess) {
  console.error('This smoke test must be launched via Electron.')
  process.exit(1)
}

const workerPath = join(process.cwd(), 'out', 'main', 'ttsWorker.js')
const customLexiconPath = join(process.cwd(), 'resources', 'voice', 'tts', 'custom-lexicon-en.txt')
const modelDir = join(app.getPath('appData'), 'GRAVO', 'models', 'voice', 'kokoro-int8-en-v0_19')

if (!existsSync(workerPath)) {
  console.error(`Built worker missing at ${workerPath}. Run "pnpm build" first.`)
  process.exit(1)
}

app.whenReady().then(() => {
  const worker = utilityProcess.fork(workerPath, [], {
    serviceName: 'gravo-voice-tts-smoke',
    stdio: 'pipe'
  })

  let stderrOut = ''
  worker.stderr?.on('data', (chunk) => {
    const s = chunk.toString()
    stderrOut += s
    process.stderr.write(`[worker-err] ${s}`)
  })

  const timeout = setTimeout(() => {
    console.error('Smoke test timed out after 60s.')
    worker.kill()
    app.exit(1)
  }, 60_000)

  const startedAt = Date.now()

  worker.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return

    if (msg.type === 'ready') {
      const initMs = Date.now() - startedAt
      if (msg.ttsState !== 'ready') {
        clearTimeout(timeout)
        console.error('TTS worker failed to reach ready state:', msg)
        worker.kill()
        app.exit(1)
        return
      }
      console.log('[smoke] ready (warmed):', { ...msg, initMs })
      worker.postMessage({
        type: 'synthesize',
        sessionId: 'smoke_session_01',
        requestId: 'smoke_req_01',
        sentenceIndex: 0,
        text: 'GRAVO on Electron forty four uses TypeScript, UtilityProcess, Kokoro, Ollama, Whisper, Silero, NVIDIA GPU, CPU, API, and IPC.',
        voiceId: 3,
        speed: 1.0
      })
      return
    }

    if (msg.type === 'chunk') {
      clearTimeout(timeout)
      const isFloat32 = msg.samples instanceof Float32Array
      const len = msg.samples?.length ?? 0
      const oovWarnings = (stderrOut.match(/OOV word skipped/g) ?? []).length
      if (!isFloat32 || len <= 0 || msg.sampleRate !== 24000 || oovWarnings > 0) {
        console.error('Smoke test validation failed:', {
          isFloat32,
          len,
          sampleRate: msg.sampleRate,
          oovWarnings
        })
        worker.kill()
        app.exit(1)
        return
      }
      console.log(
        JSON.stringify({
          ok: true,
          sampleRate: msg.sampleRate,
          sampleCount: len,
          durationMs: msg.durationMs,
          synthesisMs: msg.synthesisMs,
          rtf: Number((msg.synthesisMs / Math.max(1, msg.durationMs)).toFixed(2)),
          oovWarnings
        })
      )
      worker.postMessage({ type: 'shutdown' })
      setTimeout(() => app.exit(0), 200)
      return
    }

    if (msg.type === 'synth-error' || msg.type === 'tts-error') {
      clearTimeout(timeout)
      console.error('TTS worker returned error:', msg)
      worker.kill()
      app.exit(1)
    }
  })

  worker.postMessage({
    type: 'init',
    modelDir,
    customLexiconPath
  })
})
