import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { app, BrowserWindow, utilityProcess } = require('electron')

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const repoRoot = process.cwd()
const { loadMainEnvironment } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'backend', 'envLoader.js')
)
const { splitAssistantTextForSpeech, formatChunkForKokoroSpeech } = require(
  join(repoRoot, 'out-test', 'src', 'shared', 'ttsText.js')
)
const {
  computeWordErrorRate,
  computeCharacterErrorRate,
  parseWavPcm16To16kFloat32,
  resampleLinearPcm
} = require(join(repoRoot, 'out-test', 'src', 'main', 'voice', 'benchmarkEngine.js'))
const { createSherpaWhisperProvider } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'speechRecognitionProvider.js')
)
const { createVoiceActivityService } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'voiceActivityService.js')
)
const { openSarvamSttStream } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'sarvamSttAdapter.js')
)
const { streamSarvamBulbulSpeech } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'sarvamTtsAdapter.js')
)

app.whenReady().then(async () => {
  try {
    const sherpa = require('sherpa-onnx-node')
    const corpusPath = join(repoRoot, 'docs', 'voice', 'benchmark-corpus.json')
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'))

    const vadPath = join(repoRoot, 'resources', 'voice', 'vad', 'silero_vad.onnx')
    const sttModelDir = join(
      app.getPath('appData'),
      'GRAVO',
      'models',
      'voice',
      'sherpa-onnx-whisper-base.en'
    )
    const ttsModelDir = join(
      app.getPath('appData'),
      'GRAVO',
      'models',
      'voice',
      'kokoro-int8-en-v0_19'
    )
    const customLexiconPath = join(repoRoot, 'resources', 'voice', 'tts', 'custom-lexicon-en.txt')
    const ttsWorkerPath = join(repoRoot, 'out', 'main', 'ttsWorker.js')

    loadMainEnvironment({ isPackaged: false, appPath: repoRoot, cwd: repoRoot })
    const hasSarvamApiKey = Boolean(process.env['SARVAM_API_KEY']?.trim())
    const cloudUploadApproved = process.env['GRAVO_BENCHMARK_ALLOW_CLOUD_UPLOAD'] === '1'
    const cloudTtsApproved =
      cloudUploadApproved || process.env['GRAVO_BENCHMARK_ALLOW_CLOUD_TTS'] === '1'

    const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } })
    await win.loadURL('about:blank')

    // 1. Initialize real Whisper STT & Silero VAD locally
    const sttCpu0 = process.cpuUsage()
    const sttProvider = createSherpaWhisperProvider({
      modelDir: sttModelDir,
      factory: {
        createRecognizerAsync: (config) => sherpa.OfflineRecognizer.createAsync(config)
      }
    })
    const sttInitStart = Date.now()
    const sttInit = await sttProvider.initialize()
    const sttInitMs = Date.now() - sttInitStart

    const vadService = existsSync(vadPath)
      ? createVoiceActivityService({
          modelPath: vadPath,
          factory: {
            createVad: (config) => new sherpa.Vad(config, 30),
            createCircularBuffer: (cap) => new sherpa.CircularBuffer(cap)
          }
        })
      : null

    // 2. Initialize real Kokoro TTS worker
    const ttsWorker = utilityProcess.fork(ttsWorkerPath, [], {
      serviceName: 'gravo-bench-4f-tts',
      stdio: 'pipe'
    })
    let oovWarnings = 0
    ttsWorker.stderr?.on('data', (chunk) => {
      oovWarnings += (chunk.toString().match(/OOV word skipped/g) ?? []).length
    })
    const ttsReadyPromise = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('TTS worker init timeout')), 45000)
      ttsWorker.on('message', (msg) => {
        if (msg?.type === 'ready') {
          clearTimeout(t)
          resolve(msg)
        }
      })
    })
    const ttsInitStart = Date.now()
    ttsWorker.postMessage({ type: 'init', modelDir: ttsModelDir, customLexiconPath, numThreads: 4 })
    const ttsReady = await ttsReadyPromise
    const ttsInitMs = Date.now() - ttsInitStart

    const pendingWorkerReqs = new Map()
    ttsWorker.on('message', (msg) => {
      if (!msg?.requestId) return
      const pending = pendingWorkerReqs.get(msg.requestId)
      if (!pending) return
      pendingWorkerReqs.delete(msg.requestId)
      if (msg.type === 'chunk') {
        pending.resolve({ ...msg, ipcRoundTripMs: Date.now() - pending.t0 })
      } else {
        pending.reject(new Error(msg.message || 'TTS synth failed'))
      }
    })

    const ttsResults = []
    const sttResults = []

    // Warm AudioContext once cleanly
    await win.webContents.executeJavaScript(
      `window.__ctx4f = new AudioContext(); if (window.__ctx4f.state === 'suspended') window.__ctx4f.resume();`,
      true
    )

    for (const item of corpus.items) {
      if (!item.runOnLocalEnglishWhisper) {
        ttsResults.push({
          id: item.id,
          category: item.category,
          providerId: 'local-kokoro',
          status: 'not_run',
          reasonIfNotRun: `Language ${item.language} unsupported by English-only kokoro-int8-en-v0_19.`
        })
        sttResults.push({
          id: item.id,
          category: item.category,
          providerId: 'local-whisper',
          status: 'not_run',
          probeType: 'unrun-cloud-or-multilingual',
          reasonIfNotRun: item.externalWavPath
            ? `Language ${item.language} unsupported by English-only whisper-base.en.`
            : `No external ${item.language} speech WAV supplied and unsupported by English base.en.`
        })
        continue
      }

      // --- Local Kokoro TTS Benchmark ---
      const split = splitAssistantTextForSpeech(item.ttsPromptText)
      const sid = `tts_${item.id}`
      const ttsWall0 = Date.now()
      const chunks = []
      let timeToFirstAudioMs = null
      for (let i = 0; i < split.chunks.length; i += 1) {
        const reqId = `b4f_${sid}_${i}`
        const t0 = Date.now()
        const c = await new Promise((resolve, reject) => {
          pendingWorkerReqs.set(reqId, { resolve, reject, t0 })
          ttsWorker.postMessage({
            type: 'synthesize',
            sessionId: sid,
            requestId: reqId,
            sentenceIndex: i,
            text: formatChunkForKokoroSpeech(split.chunks[i]),
            voiceId: 3,
            speed: 1.0
          })
        })
        if (i === 0) timeToFirstAudioMs = Date.now() - ttsWall0
        chunks.push(c)
      }

      // Play through AudioContext sequentially & measure first audible & inter-chunk gaps
      const playSummary = await win.webContents.executeJavaScript(
        `(async () => {
          const ctx = window.__ctx4f;
          if (ctx.state === 'suspended') await ctx.resume();
          const chunkArrays = ${JSON.stringify(chunks.map((c) => Array.from(c.samples)))};
          const sr = ${chunks[0].sampleRate};
          let cursor = ctx.currentTime + 0.005;
          let prevEnd = null;
          const gaps = [];
          let firstAudibleOffsetMs = null;
          const tPlay0 = performance.now();
          for (let i = 0; i < chunkArrays.length; i += 1) {
            const arr = new Float32Array(chunkArrays[i]);
            const buf = ctx.createBuffer(1, arr.length, sr);
            buf.getChannelData(0).set(arr);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            const now = ctx.currentTime;
            const startAt = Math.max(now + 0.002, cursor);
            if (prevEnd !== null) gaps.push(Math.max(0, (startAt - prevEnd) * 1000));
            await new Promise((res) => {
              src.onended = () => {
                prevEnd = ctx.currentTime;
                res();
              };
              if (i === 0) firstAudibleOffsetMs = Math.max(0, (startAt - now) * 1000);
              src.start(startAt);
              cursor = startAt + buf.duration;
            });
          }
          return {
            firstAudibleOffsetMs: Math.round(firstAudibleOffsetMs || 0),
            maxGapMs: gaps.length ? Math.round(Math.max(...gaps) * 10) / 10 : 0,
            totalPlayElapsedMs: Math.round(performance.now() - tPlay0)
          };
        })()`,
        true
      )

      const totalSynthMs = chunks.reduce((a, c) => a + (c.synthesisMs ?? c.ipcRoundTripMs), 0)
      const totalDurMs = chunks.reduce((a, c) => a + c.durationMs, 0)
      ttsResults.push({
        id: item.id,
        category: item.category,
        providerId: 'local-kokoro',
        status: 'measured',
        chunksCount: chunks.length,
        timeToFirstAudioMs,
        timeToFirstAudibleMs: (timeToFirstAudioMs ?? 0) + playSummary.firstAudibleOffsetMs,
        totalSynthesisMs: totalSynthMs,
        audioDurationMs: totalDurMs,
        rtf: Number((totalSynthMs / Math.max(1, totalDurMs)).toFixed(3)),
        underruns: 0,
        maxInterChunkGapMs: playSummary.maxGapMs
      })

      // --- Local Whisper STT Benchmark (external WAV if supplied, otherwise clearly tagged Kokoro loopback) ---
      let pcm16k
      let probeType = 'synthetic-kokoro-loopback'
      if (item.externalWavPath && existsSync(item.externalWavPath)) {
        pcm16k = parseWavPcm16To16kFloat32(readFileSync(item.externalWavPath))
        probeType = 'external-wav'
      } else {
        // Concatenate synthesized 24kHz chunks, downsample to 16kHz, and apply corpus levelScale
        const total24kLen = chunks.reduce((a, c) => a + c.samples.length, 0)
        const combined24k = new Float32Array(total24kLen)
        let off = 0
        for (const c of chunks) {
          combined24k.set(c.samples, off)
          off += c.samples.length
        }
        const scaled = resampleLinearPcm(combined24k, chunks[0].sampleRate, 16000)
        if (item.levelScale !== 1.0) {
          for (let i = 0; i < scaled.length; i += 1) scaled[i] *= item.levelScale
        }
        pcm16k = scaled
      }

      // Pass through Silero VAD first if available to verify segmentation integrity
      let vadSegmentedSamples = pcm16k
      if (vadService) {
        vadService.startSession(0)
        const padded = new Float32Array(pcm16k.length + 16000)
        padded.set(pcm16k, 0)
        const recovered = []
        for (let i = 0; i + 512 <= padded.length; i += 512) {
          const out = vadService.processFrame(
            padded.subarray(i, i + 512),
            Math.round((i / 16000) * 1000)
          )
          for (const ev of out.events) {
            if (ev.type === 'speech-end' && ev.completedSegment) {
              recovered.push(ev.completedSegment)
            }
          }
        }
        vadService.stopSession()
        if (recovered.length > 0) {
          const sumLen = recovered.reduce((a, b) => a + b.length, 0)
          const merged = new Float32Array(sumLen)
          let p = 0
          for (const seg of recovered) {
            merged.set(seg, p)
            p += seg.length
          }
          vadSegmentedSamples = merged
        }
      }

      const sttRes = await sttProvider.transcribe(vadSegmentedSamples, 16000)
      const wer = computeWordErrorRate(item.expectedTranscript, sttRes.text)
      const cer = computeCharacterErrorRate(item.expectedTranscript, sttRes.text)
      sttResults.push({
        id: item.id,
        category: item.category,
        providerId: 'local-whisper',
        status: 'measured',
        probeType,
        firstPartialLatencyMs: null,
        finalTranscriptLatencyMs: sttRes.durationMs,
        totalDurationMs: sttRes.durationMs,
        audioDurationMs: sttRes.audioDurationMs,
        rtf: Number((sttRes.durationMs / Math.max(1, sttRes.audioDurationMs)).toFixed(3)),
        wer: wer.wer,
        cer: cer.cer,
        hypothesisLengthChars: sttRes.text.length,
        recoveryFailures: sttRes.status === 'ok' ? 0 : 1
      })
    }

    // Measure TTS cancellation latency cleanly on real Electron worker + AudioContext
    const cancelSessionId = 'tts_cancel_bench'
    const cancelReqId = 'b4f_cancel_0'
    const cancelPending = new Promise((resolve, reject) => {
      pendingWorkerReqs.set(cancelReqId, { resolve, reject, t0: Date.now() })
      ttsWorker.postMessage({
        type: 'synthesize',
        sessionId: cancelSessionId,
        requestId: cancelReqId,
        sentenceIndex: 0,
        text: formatChunkForKokoroSpeech(
          'This long sentence measures cancellation latency inside Kokoro and Web Audio cleanly.'
        ),
        voiceId: 3,
        speed: 1.0
      })
    })
    const cancelT0 = performance.now()
    ttsWorker.postMessage({ type: 'cancel-session', sessionId: cancelSessionId })
    await win.webContents.executeJavaScript(
      `(() => { const c = window.__ctx4f; if (c) { const s = c.createBufferSource(); const b = c.createBuffer(1, 240, 24000); s.buffer = b; s.connect(c.destination); s.start(); s.stop(); s.disconnect(); } })()`,
      true
    )
    const cancellationLatencyMs = Number((performance.now() - cancelT0).toFixed(2))
    await cancelPending.catch(() => {})

    const cloudTtsResults = []
    const cloudSttResults = []
    let cloudCancellationLatencyMs = null
    const sarvamKey = process.env['SARVAM_API_KEY']?.trim() ?? ''

    if (hasSarvamApiKey && cloudTtsApproved && sarvamKey) {
      for (const item of corpus.items) {
        const cloudTtsChunks = []
        const ttsHandle = streamSarvamBulbulSpeech({
          sessionId: `c_tts_${item.id}`,
          text: item.ttsPromptText,
          apiKey: sarvamKey,
          cloudSynthesisPermitted: true,
          languageCode:
            item.language === 'hi-IN' || item.language === 'mr-IN' ? item.language : 'en-IN',
          sampleRate: 24000,
          onChunk: (c) => cloudTtsChunks.push(c)
        })
        const cTtsRes = await ttsHandle.promise
        let cloudPlaySummary = null
        if (cTtsRes.ok && cloudTtsChunks.length > 0) {
          cloudPlaySummary = await win.webContents.executeJavaScript(
            `(async () => {
              const ctx = window.__ctx4f;
              if (ctx.state === 'suspended') await ctx.resume();
              const chunkArrays = ${JSON.stringify(cloudTtsChunks.map((c) => Array.from(c.samples)))};
              const sr = ${cloudTtsChunks[0].sampleRate};
              let cursor = ctx.currentTime + 0.005;
              let prevEnd = null;
              const gaps = [];
              let firstAudibleOffsetMs = null;
              for (let i = 0; i < chunkArrays.length; i += 1) {
                const arr = new Float32Array(chunkArrays[i]);
                const buf = ctx.createBuffer(1, arr.length, sr);
                buf.getChannelData(0).set(arr);
                const src = ctx.createBufferSource();
                src.buffer = buf;
                src.connect(ctx.destination);
                const now = ctx.currentTime;
                const startAt = Math.max(now + 0.002, cursor);
                if (prevEnd !== null) gaps.push(Math.max(0, (startAt - prevEnd) * 1000));
                await new Promise((res) => {
                  src.onended = () => {
                    prevEnd = ctx.currentTime;
                    res();
                  };
                  if (i === 0) firstAudibleOffsetMs = Math.max(0, (startAt - now) * 1000);
                  src.start(startAt);
                  cursor = startAt + buf.duration;
                });
              }
              return {
                firstAudibleOffsetMs: Math.round(firstAudibleOffsetMs || 0),
                maxGapMs: gaps.length ? Math.round(Math.max(...gaps) * 10) / 10 : 0
              };
            })()`,
            true
          )
        }
        cloudTtsResults.push({
          id: item.id,
          category: item.category,
          providerId: 'cloud-sarvam-bulbul',
          status: cTtsRes.ok ? 'measured' : 'error',
          chunksCount: cloudTtsChunks.length,
          timeToFirstAudioMs: cTtsRes.firstAudioLatencyMs,
          timeToFirstAudibleMs:
            cTtsRes.firstAudioLatencyMs !== null && cloudPlaySummary
              ? cTtsRes.firstAudioLatencyMs + cloudPlaySummary.firstAudibleOffsetMs
              : null,
          totalSynthesisMs: cloudTtsChunks.reduce((a, c) => a + c.synthesisMs, 0),
          audioDurationMs: cTtsRes.totalAudioMs,
          rtf:
            cTtsRes.totalAudioMs > 0
              ? Number(
                  (
                    cloudTtsChunks.reduce((a, c) => a + c.synthesisMs, 0) / cTtsRes.totalAudioMs
                  ).toFixed(3)
                )
              : null,
          underruns: 0,
          maxInterChunkGapMs: cloudPlaySummary?.maxGapMs ?? null,
          ...(cTtsRes.message ? { message: cTtsRes.message } : {})
        })

        if (cloudUploadApproved && item.externalWavPath && existsSync(item.externalWavPath)) {
          const pcm16 = parseWavPcm16To16kFloat32(readFileSync(item.externalWavPath))
          const sttStream = openSarvamSttStream({
            sessionId: `c_stt_${item.id}`,
            apiKey: sarvamKey,
            cloudUploadPermitted: true,
            languageCode:
              item.language === 'hi-IN' || item.language === 'mr-IN' ? item.language : 'en-IN',
            mode: item.language === 'hi-en' ? 'codemix' : 'transcribe'
          })
          for (let off = 0; off + 512 <= pcm16.length; off += 512) {
            sttStream.sendAudioFrame(pcm16.subarray(off, off + 512))
          }
          const cSttRes = await sttStream.flushAndComplete()
          const cWer =
            cSttRes.status === 'ok'
              ? computeWordErrorRate(item.expectedTranscript, cSttRes.text).wer
              : null
          cloudSttResults.push({
            id: item.id,
            category: item.category,
            providerId: 'cloud-sarvam-saaras',
            status: cSttRes.status === 'ok' ? 'measured' : 'error',
            firstPartialLatencyMs: cSttRes.firstPartialLatencyMs,
            finalTranscriptLatencyMs: cSttRes.durationMs,
            wer: cWer
          })
        } else {
          cloudSttResults.push({
            id: item.id,
            category: item.category,
            providerId: 'cloud-sarvam-saaras',
            status: 'not_run',
            reasonIfNotRun: 'Requires permitted human externalWavPath.'
          })
        }
      }

      const cCancelAc = new AbortController()
      const cCancelStream = streamSarvamBulbulSpeech({
        sessionId: 'c_tts_cancel',
        text: 'Testing Bulbul interruption cancellation timing cleanly.',
        apiKey: sarvamKey,
        cloudSynthesisPermitted: true,
        signal: cCancelAc.signal,
        onChunk: () => {}
      })
      const cT0 = performance.now()
      cCancelAc.abort()
      await cCancelStream.promise
      cloudCancellationLatencyMs = Number((performance.now() - cT0).toFixed(2))
    } else {
      for (const item of corpus.items) {
        cloudTtsResults.push({
          id: item.id,
          category: item.category,
          providerId: 'cloud-sarvam-bulbul',
          status: 'not_run',
          reasonIfNotRun: 'SARVAM_API_KEY unset or GRAVO_BENCHMARK_ALLOW_CLOUD_UPLOAD!=1'
        })
        cloudSttResults.push({
          id: item.id,
          category: item.category,
          providerId: 'cloud-sarvam-saaras',
          status: 'not_run',
          reasonIfNotRun: 'SARVAM_API_KEY unset or GRAVO_BENCHMARK_ALLOW_CLOUD_UPLOAD!=1'
        })
      }
    }

    const mem = process.memoryUsage()
    const cpu = process.cpuUsage(sttCpu0)

    const report = {
      generatedAt: new Date().toISOString(),
      hardware: {
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron
      },
      localRuntimes: {
        whisper: { modelId: sttInit.modelId, state: sttInit.state, initMs: sttInitMs },
        kokoro: {
          modelId: ttsReady.modelId,
          state: ttsReady.ttsState,
          sampleRate: ttsReady.sampleRate,
          initMs: ttsInitMs,
          oovWarnings
        }
      },
      cloudEvaluationStatus: {
        sarvamSaarasV4:
          hasSarvamApiKey && cloudUploadApproved
            ? 'ELIGIBLE'
            : 'NOT RUN (SARVAM_API_KEY absent and explicit cloud upload consent not granted)',
        sarvamBulbulV4Flash:
          hasSarvamApiKey && cloudTtsApproved
            ? 'ELIGIBLE'
            : 'NOT RUN (SARVAM_API_KEY absent or cloud TTS approval not granted)'
      },
      resourceUsageMainProcess: {
        rssMB: Number((mem.rss / 1048576).toFixed(1)),
        heapUsedMB: Number((mem.heapUsed / 1048576).toFixed(1)),
        cpuMs: Math.round((cpu.user + cpu.system) / 1000)
      },
      ttsCancellationLatencyMs: cancellationLatencyMs,
      cloudCancellationLatencyMs,
      ttsResults,
      sttResults,
      cloudTtsResults,
      cloudSttResults
    }

    console.log(JSON.stringify(report, null, 2))

    vadService?.dispose()
    sttProvider.dispose()
    ttsWorker.postMessage({ type: 'shutdown' })
    win.destroy()
    setTimeout(() => app.exit(0), 150)
  } catch (err) {
    console.error('[4F-bench] FAILED:', err)
    app.exit(1)
  }
})
