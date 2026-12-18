/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { app, utilityProcess } = require('electron')

const repoRoot = process.cwd()
const {
  createBandlimitedResampler,
  createLegacyBlackmanResampler,
  PcmCaptureProcessor,
  FRAME_SAMPLES
} = require(join(repoRoot, 'src', 'renderer', 'public', 'pcm-capture-worklet.js'))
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
const { splitAssistantTextForSpeech, formatChunkForKokoroSpeech } = require(
  join(repoRoot, 'out-test', 'src', 'shared', 'ttsText.js')
)

function measureFrequencyResponse(makeResampler, srcRate, freqs) {
  const out = {}
  for (const freqHz of freqs) {
    const r = makeResampler(srcRate, 16000)
    const totalIn = srcRate * 2
    const input = new Float32Array(totalIn)
    for (let i = 0; i < totalIn; i += 1) {
      input[i] = Math.sin((2 * Math.PI * freqHz * i) / srcRate)
    }
    const samples = []
    for (let off = 0; off < input.length; off += 128) {
      r.processBlock(input.subarray(off, Math.min(off + 128, input.length)), (s) => samples.push(s))
    }
    let sumSq = 0
    let count = 0
    for (let i = 1000; i < samples.length - 400; i += 1) {
      sumSq += samples[i] * samples[i]
      count += 1
    }
    const outRms = Math.sqrt(sumSq / count)
    const gainDb = 20 * Math.log10(Math.max(1e-12, outRms / Math.SQRT1_2))
    out[String(freqHz)] = Number(gainDb.toFixed(2))
  }
  return out
}

function measureCpuAndCounts(makeResampler, srcRate, seconds = 10) {
  const r = makeResampler(srcRate, 16000)
  const totalIn = srcRate * seconds
  const input = new Float32Array(totalIn)
  for (let i = 0; i < totalIn; i += 1) {
    input[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / srcRate)
  }
  let count = 0
  const t0 = performance.now()
  for (let off = 0; off < input.length; off += 128) {
    r.processBlock(input.subarray(off, Math.min(off + 128, input.length)), () => {
      count += 1
    })
  }
  r.flush(() => {
    count += 1
  })
  const elapsedMs = performance.now() - t0
  return {
    srcRate,
    durationSec: seconds,
    expectedSamples: 16000 * seconds,
    actualSamples: count,
    sampleError: count - 16000 * seconds,
    cpuMs: Number(elapsedMs.toFixed(2)),
    cpuMsPerSecAudio: Number((elapsedMs / seconds).toFixed(3)),
    taps: r.taps,
    cutoffHz: r.cutoffHz ?? null,
    groupDelayMs: r.groupDelayMs ?? 0
  }
}

function runThroughWorkletFrames(samplesAtSrcRate, srcRate) {
  const processor = new PcmCaptureProcessor({ processorOptions: { sourceSampleRate: srcRate } })
  const frames = []
  let seqOk = true
  let prevSeq = 0
  let latencySum = 0
  processor.port.postMessage = (msg) => {
    if (msg.type === 'frame') {
      if (msg.seq !== prevSeq + 1) seqOk = false
      prevSeq = msg.seq
      latencySum += msg.resamplingLatencyMs ?? 0
      frames.push(msg.samples)
    }
  }
  for (let off = 0; off < samplesAtSrcRate.length; off += 128) {
    const slice = samplesAtSrcRate.subarray(off, Math.min(off + 128, samplesAtSrcRate.length))
    processor.process([[slice]])
  }
  processor.port.onmessage({ data: { type: 'flush' } })
  const totalOut = new Float32Array(frames.length * FRAME_SAMPLES)
  for (let i = 0; i < frames.length; i += 1) {
    totalOut.set(frames[i], i * FRAME_SAMPLES)
  }
  return {
    pcm16k: totalOut,
    frameCount: frames.length,
    seqContinuous: seqOk,
    avgResamplingLatencyMs: frames.length ? Number((latencySum / frames.length).toFixed(3)) : 0
  }
}

function runLegacyResampler(samplesAtSrcRate, srcRate, makeResampler) {
  if (!makeResampler) {
    return resampleLinearPcm(samplesAtSrcRate, srcRate, 16000)
  }
  const r = makeResampler(srcRate, 16000)
  const out = []
  for (let off = 0; off < samplesAtSrcRate.length; off += 128) {
    r.processBlock(
      samplesAtSrcRate.subarray(off, Math.min(off + 128, samplesAtSrcRate.length)),
      (s) => out.push(s)
    )
  }
  r.flush((s) => out.push(s))
  return new Float32Array(out)
}

function resampleWithKaiser(samples, srcRate, dstRate) {
  const r = createBandlimitedResampler(srcRate, dstRate)
  const out = []
  for (let off = 0; off < samples.length; off += 256) {
    r.processBlock(samples.subarray(off, Math.min(off + 256, samples.length)), (s) => out.push(s))
  }
  r.flush((s) => out.push(s))
  return new Float32Array(out)
}

function injectUltrasonicTone(samples, sampleRate, toneHz = 11500, amplitude = 0.25) {
  const noisy = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) {
    noisy[i] = Math.max(
      -1,
      Math.min(1, samples[i] + amplitude * Math.sin((2 * Math.PI * toneHz * i) / sampleRate))
    )
  }
  return noisy
}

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

    // 1. DSP Filter & CPU Benchmarks
    const passFreqs = [300, 1000, 3000, 5000, 6500, 7000]
    const stopFreqs = [8000, 9000, 10000, 12000, 16000, 20000]
    const dsp = {
      rates: {}
    }
    for (const rate of [48000, 44100]) {
      dsp.rates[String(rate)] = {
        legacyBlackman: {
          cpu: measureCpuAndCounts(createLegacyBlackmanResampler, rate, 10),
          passbandDb: measureFrequencyResponse(createLegacyBlackmanResampler, rate, passFreqs),
          stopbandDb: measureFrequencyResponse(createLegacyBlackmanResampler, rate, stopFreqs)
        },
        upgradedKaiser: {
          cpu: measureCpuAndCounts(createBandlimitedResampler, rate, 10),
          passbandDb: measureFrequencyResponse(createBandlimitedResampler, rate, passFreqs),
          stopbandDb: measureFrequencyResponse(createBandlimitedResampler, rate, stopFreqs)
        }
      }
    }

    // 2. Real STT + VAD Corpus Comparison (Linear vs Legacy Blackman vs Upgraded Kaiser)
    const sttProvider = createSherpaWhisperProvider({
      modelDir: sttModelDir,
      factory: {
        createRecognizerAsync: (config) => sherpa.OfflineRecognizer.createAsync(config)
      }
    })
    const sttInit = await sttProvider.initialize()
    const vadService = existsSync(vadPath)
      ? createVoiceActivityService({
          modelPath: vadPath,
          factory: {
            createVad: (config) => new sherpa.Vad(config, 30),
            createCircularBuffer: (cap) => new sherpa.CircularBuffer(cap)
          }
        })
      : null

    let sttComparison = { available: sttInit.ok, items: [], summary: {} }
    if (sttInit.ok && existsSync(ttsModelDir)) {
      const ttsWorker = utilityProcess.fork(ttsWorkerPath, [], {
        serviceName: 'gravo-bench-4i1-tts',
        stdio: 'pipe'
      })
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('TTS init timeout')), 45000)
        ttsWorker.on('message', (msg) => {
          if (msg?.type === 'ready') {
            clearTimeout(t)
            resolve(msg)
          }
        })
        ttsWorker.postMessage({
          type: 'init',
          modelDir: ttsModelDir,
          customLexiconPath,
          numThreads: 4
        })
      })

      const synthOne = (id, text) =>
        new Promise((resolve, reject) => {
          const reqId = `b4i1_${id}_${Date.now()}`
          const onMsg = (msg) => {
            if (msg?.requestId === reqId) {
              ttsWorker.off('message', onMsg)
              if (msg.type === 'chunk') resolve(msg)
              else reject(new Error(msg.message || 'TTS synth failed'))
            }
          }
          ttsWorker.on('message', onMsg)
          ttsWorker.postMessage({
            type: 'synthesize',
            sessionId: `s_${id}`,
            requestId: reqId,
            sentenceIndex: 0,
            text,
            voiceId: 3,
            speed: 1.0
          })
        })

      async function evaluateSignal(pcm16k) {
        let vadAudio = pcm16k
        if (vadService) {
          vadService.startSession(0)
          const padded = new Float32Array(pcm16k.length + 16000)
          padded.set(pcm16k, 0)
          const segs = []
          for (let i = 0; i + 512 <= padded.length; i += 512) {
            const out = vadService.processFrame(
              padded.subarray(i, i + 512),
              Math.round((i / 16000) * 1000)
            )
            for (const ev of out.events) {
              if (ev.type === 'speech-end' && ev.completedSegment) {
                segs.push(ev.completedSegment)
              }
            }
          }
          vadService.stopSession()
          if (segs.length > 0) {
            const merged = new Float32Array(segs.reduce((a, b) => a + b.length, 0))
            let p = 0
            for (const seg of segs) {
              merged.set(seg, p)
              p += seg.length
            }
            vadAudio = merged
          }
        }
        return sttProvider.transcribe(vadAudio, 16000)
      }

      const itemsOut = []
      const evalList = corpus.items
        .filter((it) => it.runOnLocalEnglishWhisper)
        .map((it) => ({
          id: it.id,
          sourceType: 'kokoro-corpus',
          ttsPromptText: it.ttsPromptText,
          expectedTranscript: it.expectedTranscript,
          externalWavPath: it.externalWavPath,
          levelScale: it.levelScale
        }))

      const transPath = join(sttModelDir, 'test_wavs', 'trans.txt')
      if (existsSync(transPath)) {
        const lines = readFileSync(transPath, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        for (const line of lines) {
          const sp = line.indexOf(' ')
          if (sp > 0) {
            const wavName = line.slice(0, sp)
            const wavTranscript = line.slice(sp + 1).trim()
            const wavFull = join(sttModelDir, 'test_wavs', wavName)
            if (existsSync(wavFull)) {
              evalList.push({
                id: `human_wav_${wavName}`,
                sourceType: 'human-speech-wav',
                ttsPromptText: null,
                expectedTranscript: wavTranscript,
                externalWavPath: wavFull,
                levelScale: 1.0
              })
            }
          }
        }
      }

      for (const item of evalList) {
        let base48k
        if (item.externalWavPath && existsSync(item.externalWavPath)) {
          const wav16k = parseWavPcm16To16kFloat32(readFileSync(item.externalWavPath))
          base48k = resampleWithKaiser(wav16k, 16000, 48000)
        } else {
          const split = splitAssistantTextForSpeech(item.ttsPromptText)
          const chunks = []
          for (let c = 0; c < split.chunks.length; c += 1) {
            chunks.push(
              await synthOne(`${item.id}_${c}`, formatChunkForKokoroSpeech(split.chunks[c]))
            )
          }
          const combined24k = new Float32Array(chunks.reduce((a, b) => a + b.samples.length, 0))
          let off = 0
          for (const c of chunks) {
            combined24k.set(c.samples, off)
            off += c.samples.length
          }
          if (item.levelScale !== 1.0) {
            for (let i = 0; i < combined24k.length; i += 1) combined24k[i] *= item.levelScale
          }
          // Upsample cleanly from 24 kHz to 48 kHz and 44.1 kHz to test capture pipeline identically
          base48k = resampleWithKaiser(combined24k, 24000, 48000)
        }

        const base441k = resampleWithKaiser(base48k, 48000, 44100)
        // Also test aliased stress condition: ultrasonic 11.5 kHz interference mixed at 48 kHz
        const stressed48k = injectUltrasonicTone(base48k, 48000, 11500, 0.25)

        const lin48 = runLegacyResampler(base48k, 48000, null)
        const blk48 = runLegacyResampler(base48k, 48000, createLegacyBlackmanResampler)
        const kai48Wrap = runThroughWorkletFrames(base48k, 48000)
        const kai441Wrap = runThroughWorkletFrames(base441k, 44100)
        const linStress = runLegacyResampler(stressed48k, 48000, null)
        const kaiStressWrap = runThroughWorkletFrames(stressed48k, 48000)

        const resLin48 = await evaluateSignal(lin48)
        const resBlk48 = await evaluateSignal(blk48)
        const resKai48 = await evaluateSignal(kai48Wrap.pcm16k)
        const resKai441 = await evaluateSignal(kai441Wrap.pcm16k)
        const resLinStress = await evaluateSignal(linStress)
        const resKaiStress = await evaluateSignal(kaiStressWrap.pcm16k)

        itemsOut.push({
          id: item.id,
          sourceType: item.sourceType,
          linear48k: {
            wer: computeWordErrorRate(item.expectedTranscript, resLin48.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resLin48.text).cer
          },
          legacyBlackman48k: {
            wer: computeWordErrorRate(item.expectedTranscript, resBlk48.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resBlk48.text).cer
          },
          kaiser48k: {
            wer: computeWordErrorRate(item.expectedTranscript, resKai48.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resKai48.text).cer,
            seqContinuous: kai48Wrap.seqContinuous,
            avgResamplingLatencyMs: kai48Wrap.avgResamplingLatencyMs
          },
          kaiser441k: {
            wer: computeWordErrorRate(item.expectedTranscript, resKai441.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resKai441.text).cer,
            seqContinuous: kai441Wrap.seqContinuous,
            avgResamplingLatencyMs: kai441Wrap.avgResamplingLatencyMs
          },
          ultrasonicStressLinear48k: {
            wer: computeWordErrorRate(item.expectedTranscript, resLinStress.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resLinStress.text).cer
          },
          ultrasonicStressKaiser48k: {
            wer: computeWordErrorRate(item.expectedTranscript, resKaiStress.text).wer,
            cer: computeCharacterErrorRate(item.expectedTranscript, resKaiStress.text).cer
          }
        })
      }

      const avg = (arr) =>
        arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : null

      sttComparison = {
        available: true,
        corpusCount: itemsOut.length,
        summary: {
          linear48kMeanWer: avg(itemsOut.map((x) => x.linear48k.wer)),
          linear48kMeanCer: avg(itemsOut.map((x) => x.linear48k.cer)),
          legacyBlackman48kMeanWer: avg(itemsOut.map((x) => x.legacyBlackman48k.wer)),
          legacyBlackman48kMeanCer: avg(itemsOut.map((x) => x.legacyBlackman48k.cer)),
          kaiser48kMeanWer: avg(itemsOut.map((x) => x.kaiser48k.wer)),
          kaiser48kMeanCer: avg(itemsOut.map((x) => x.kaiser48k.cer)),
          kaiser441kMeanWer: avg(itemsOut.map((x) => x.kaiser441k.wer)),
          kaiser441kMeanCer: avg(itemsOut.map((x) => x.kaiser441k.cer)),
          ultrasonicStressLinearMeanWer: avg(itemsOut.map((x) => x.ultrasonicStressLinear48k.wer)),
          ultrasonicStressKaiserMeanWer: avg(itemsOut.map((x) => x.ultrasonicStressKaiser48k.wer))
        },
        items: itemsOut
      }
      ttsWorker.kill()
    }

    sttProvider.dispose()
    vadService?.dispose()

    const report = {
      timestamp: new Date().toISOString(),
      dsp,
      sttComparison
    }

    const scratchDir = join(repoRoot, 'docs', 'voice')
    mkdirSync(scratchDir, { recursive: true })
    writeFileSync(
      join(scratchDir, 'phase-4i1-benchmark-results.json'),
      JSON.stringify(report, null, 2),
      'utf8'
    )
    console.log(JSON.stringify(report, null, 2))
    app.exit(0)
  } catch (err) {
    console.error('[benchmark-4i1] Failed:', err)
    app.exit(1)
  }
})
