import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

interface AudioResamplerFilterInfo {
  windowType: string
  beta: number
  cutoffHz: number
  taps: number
  phaseCount: number
  groupDelayMs: number
}

interface BandlimitedResampler {
  sourceSampleRate: number
  targetSampleRate: number
  taps: number
  halfWidth: number
  phaseCount: number
  cutoffHz: number
  windowType: string
  beta: number
  groupDelayMs: number
  processBlock: (input: Float32Array, onSample: (sample: number) => void) => void
  flush: (onSample: (sample: number) => void) => void
  reset: () => void
}

interface WorkletFrameMessage {
  type: 'frame'
  samples: Float32Array
  rmsLevel: number
  seq: number
  sourceSampleRate: number
  inputRms: number
  outputRms: number
  inputSampleCount: number
  outputSampleCount: number
  inputClippedCount: number
  outputClippedCount: number
  nonFiniteInputCount: number
  resamplingLatencyMs: number
  filterConfig: AudioResamplerFilterInfo
}

interface PcmCaptureProcessorInstance {
  port: {
    postMessage: (msg: WorkletFrameMessage, transfer?: ArrayBuffer[]) => void
    onmessage: ((event: { data: { type: string } }) => void) | null
  }
  process: (inputs: Float32Array[][]) => boolean
}

interface WorkletModule {
  TARGET_SAMPLE_RATE: number
  FRAME_SAMPLES: number
  createBandlimitedResampler: (srcRate: number, dstRate?: number) => BandlimitedResampler
  createLegacyBlackmanResampler: (srcRate: number, dstRate?: number) => BandlimitedResampler
  PcmCaptureProcessor: new (options?: {
    processorOptions?: { sourceSampleRate?: number }
  }) => PcmCaptureProcessorInstance
}

function loadWorkletModule(): WorkletModule {
  const workletPath = join(process.cwd(), 'src', 'renderer', 'public', 'pcm-capture-worklet.js')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(workletPath) as WorkletModule
}

function measureResampledGainDb(
  srcRate: number,
  freqHz: number,
  blockSize: number
): { gainDb: number; out: number[] } {
  const { createBandlimitedResampler } = loadWorkletModule()
  const resampler = createBandlimitedResampler(srcRate, 16000)
  const totalIn = srcRate * 2
  const input = new Float32Array(totalIn)
  for (let i = 0; i < totalIn; i += 1) {
    input[i] = Math.sin((2 * Math.PI * freqHz * i) / srcRate)
  }

  const out: number[] = []
  for (let off = 0; off < input.length; off += blockSize) {
    resampler.processBlock(input.subarray(off, Math.min(off + blockSize, input.length)), (s) => {
      out.push(s)
    })
  }

  // Skip initial and trailing filter settle samples before measuring RMS gain.
  let sumSq = 0
  let count = 0
  for (let i = 1000; i < out.length - 200; i += 1) {
    sumSq += out[i] * out[i]
    count += 1
  }
  const outRms = Math.sqrt(sumSq / count)
  const inRms = Math.SQRT1_2
  const gainDb = 20 * Math.log10(Math.max(1e-12, outRms / inRms))
  return { gainDb, out }
}

test('48 kHz to 16 kHz Kaiser FIR preserves 0-7 kHz passband and attenuates aliasing >= 65 dB', () => {
  for (const passFreq of [300, 1000, 3000, 5000, 6500, 7000]) {
    const pass = measureResampledGainDb(48000, passFreq, 128)
    assert.ok(
      Math.abs(pass.gainDb) <= 0.1,
      `Expected <= 0.1 dB passband ripple at ${passFreq} Hz (48 kHz in), got ${pass.gainDb} dB`
    )
  }

  // Output Nyquist is 8 kHz; signals >= 8 kHz must be strongly attenuated before decimation.
  for (const aliasFreq of [8000, 9000, 10000, 12000, 16000, 20000]) {
    const stop = measureResampledGainDb(48000, aliasFreq, 128)
    assert.ok(
      stop.gainDb <= -65,
      `Expected >= 65 dB stopband attenuation at ${aliasFreq} Hz (48 kHz in), got ${stop.gainDb} dB`
    )
  }
})

test('44.1 kHz to 16 kHz Kaiser FIR preserves exact sample count, 0-7 kHz passband, and >= 65 dB stopband', () => {
  const { createBandlimitedResampler } = loadWorkletModule()
  const resampler = createBandlimitedResampler(44100, 16000)

  // 10 seconds at 44100 Hz should yield 160000 samples after flushing causal lookahead tail.
  const tenSec = new Float32Array(441000)
  for (let i = 0; i < tenSec.length; i += 1) {
    tenSec[i] = Math.sin((2 * Math.PI * 500 * i) / 44100)
  }
  let count = 0
  for (let off = 0; off < tenSec.length; off += 128) {
    resampler.processBlock(tenSec.subarray(off, Math.min(off + 128, tenSec.length)), () => {
      count += 1
    })
  }
  resampler.flush(() => {
    count += 1
  })
  assert.equal(count, 160000)

  for (const passFreq of [300, 1000, 4000, 6500, 7000]) {
    const pass = measureResampledGainDb(44100, passFreq, 128)
    assert.ok(
      Math.abs(pass.gainDb) <= 0.1,
      `Expected <= 0.1 dB passband ripple at ${passFreq} Hz (44.1 kHz in), got ${pass.gainDb} dB`
    )
  }

  for (const aliasFreq of [8000, 9000, 10000, 12000, 16000, 20000]) {
    const stop = measureResampledGainDb(44100, aliasFreq, 128)
    assert.ok(
      stop.gainDb <= -65,
      `Expected >= 65 dB stopband attenuation at ${aliasFreq} Hz (44.1 kHz in), got ${stop.gainDb} dB`
    )
  }
})

test('Continuous multi-block resampling matches single-shot buffer with zero boundary duplication or sample loss', () => {
  const { createBandlimitedResampler } = loadWorkletModule()

  for (const srcRate of [48000, 44100, 16000]) {
    const input = new Float32Array(srcRate * 2)
    for (let i = 0; i < input.length; i += 1) {
      input[i] =
        0.5 * Math.sin((2 * Math.PI * 440 * i) / srcRate) +
        0.3 * Math.cos((2 * Math.PI * 1950 * i) / srcRate)
    }

    const rBlock = createBandlimitedResampler(srcRate, 16000)
    const blockOut: number[] = []
    for (let off = 0; off < input.length; off += 128) {
      rBlock.processBlock(input.subarray(off, Math.min(off + 128, input.length)), (s) => {
        blockOut.push(s)
      })
    }
    rBlock.flush((s) => blockOut.push(s))

    const rSingle = createBandlimitedResampler(srcRate, 16000)
    const singleOut: number[] = []
    rSingle.processBlock(input, (s) => singleOut.push(s))
    rSingle.flush((s) => singleOut.push(s))

    assert.equal(blockOut.length, 32000, `Unexpected output sample count for ${srcRate} Hz`)
    assert.equal(blockOut.length, singleOut.length)

    let maxDiff = 0
    for (let i = 0; i < blockOut.length; i += 1) {
      const d = Math.abs(blockOut[i] - singleOut[i])
      if (d > maxDiff) maxDiff = d
    }
    assert.equal(maxDiff, 0, `Block boundary mismatch at ${srcRate} Hz: ${maxDiff}`)
  }
})

test('PcmCaptureProcessor emits 512-sample mono 16 kHz frames with monotonic seq and clean stop', () => {
  const { PcmCaptureProcessor, FRAME_SAMPLES } = loadWorkletModule()
  const processor = new PcmCaptureProcessor({ processorOptions: { sourceSampleRate: 48000 } })

  const messages: Array<{ msg: WorkletFrameMessage; transferCount: number }> = []
  processor.port.postMessage = (msg, transfer): void => {
    messages.push({ msg, transferCount: transfer ? transfer.length : 0 })
  }

  // Feed 0.5 seconds of stereo 48 kHz audio (188 blocks of 128 samples = 24064 input samples)
  for (let block = 0; block < 188; block += 1) {
    const ch0 = new Float32Array(128)
    const ch1 = new Float32Array(128)
    for (let i = 0; i < 128; i += 1) {
      const t = block * 128 + i
      const val = 0.2 * Math.sin((2 * Math.PI * 600 * t) / 48000)
      ch0[i] = val
      ch1[i] = val
    }
    const keepRunning = processor.process([[ch0, ch1]])
    assert.equal(keepRunning, true)
  }

  assert.equal(messages.length, 15)
  for (let i = 0; i < messages.length; i += 1) {
    const { msg, transferCount } = messages[i]
    assert.equal(msg.type, 'frame')
    assert.equal(msg.samples.length, FRAME_SAMPLES)
    assert.equal(msg.seq, i + 1)
    assert.equal(msg.sourceSampleRate, 48000)
    assert.equal(transferCount, 1)
    assert.ok(msg.rmsLevel > 0.1 && msg.rmsLevel <= 1)
  }

  processor.port.onmessage?.({ data: { type: 'stop' } })
  assert.equal(processor.process([[new Float32Array(128)]]), false)
})

test('Other supported input sample rates (96k, 88.2k, 32k, 24k, 22.05k, 8k, 16k) produce exact counts and clean passband', () => {
  const { createBandlimitedResampler } = loadWorkletModule()

  for (const srcRate of [96000, 88200, 32000, 24000, 22050, 16000, 8000]) {
    const r = createBandlimitedResampler(srcRate, 16000)
    const twoSec = new Float32Array(srcRate * 2)
    for (let i = 0; i < twoSec.length; i += 1) {
      twoSec[i] = 0.75 * Math.sin((2 * Math.PI * 1000 * i) / srcRate)
    }

    const out: number[] = []
    for (let off = 0; off < twoSec.length; off += 128) {
      r.processBlock(twoSec.subarray(off, Math.min(off + 128, twoSec.length)), (s) => out.push(s))
    }
    r.flush((s) => out.push(s))

    assert.equal(out.length, 32000, `Expected 32000 samples for 2s at ${srcRate} Hz`)
    let sumSq = 0
    let count = 0
    for (let i = 1000; i < out.length - 500; i += 1) {
      sumSq += out[i] * out[i]
      count += 1
    }
    const rmsDb = 20 * Math.log10(Math.sqrt(sumSq / count) / (0.75 * Math.SQRT1_2))
    assert.ok(Math.abs(rmsDb) < 0.1, `Expected 1 kHz gain near 0 dB at ${srcRate} Hz, got ${rmsDb}`)
  }
})

test('Long-duration 30-second resampling sustains zero sample-count and timing drift across arbitrary block sizes', () => {
  const { createBandlimitedResampler } = loadWorkletModule()
  const blockSizes = [31, 64, 128, 333, 512, 1024]

  for (const srcRate of [48000, 44100]) {
    const totalIn = srcRate * 30
    const input = new Float32Array(totalIn)
    for (let i = 0; i < totalIn; i += 1) {
      input[i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / srcRate)
    }

    const rStream = createBandlimitedResampler(srcRate, 16000)
    const streamOut = new Float32Array(480000)
    let outIdx = 0
    let off = 0
    let bIdx = 0
    while (off < totalIn) {
      const len = Math.min(blockSizes[bIdx % blockSizes.length], totalIn - off)
      rStream.processBlock(input.subarray(off, off + len), (s) => {
        streamOut[outIdx] = s
        outIdx += 1
      })
      off += len
      bIdx += 1
    }
    rStream.flush((s) => {
      streamOut[outIdx] = s
      outIdx += 1
    })

    assert.equal(outIdx, 480000, `Expected 480000 samples over 30s at ${srcRate} Hz`)

    // Verify phase at the final second (29s-30s) remains locked to 440 Hz with zero drift.
    let dot = 0
    let energy = 0
    const startSample = 464000
    for (let n = startSample; n < 479500; n += 1) {
      const expected = 0.6 * Math.sin((2 * Math.PI * 440 * n) / 16000)
      dot += streamOut[n] * expected
      energy += expected * expected
    }
    const corr = dot / energy
    assert.ok(
      corr > 0.999,
      `Expected coherent phase tracking at t=29..30s (${srcRate} Hz), got ${corr}`
    )
  }
})

test('Impulse response, unity DC gain, reset state isolation, and boundary symmetry behave deterministically', () => {
  const { createBandlimitedResampler } = loadWorkletModule()
  const r = createBandlimitedResampler(48000, 16000)

  const impulse = new Float32Array(4800)
  impulse[1200] = 1.0 // Center at n = 1200 -> exact output sample 400
  const out: number[] = []
  r.processBlock(impulse, (s) => out.push(s))
  r.flush((s) => out.push(s))

  assert.equal(out.length, 1600)
  const expectedPeak = (2 * 7480) / 48000
  const peakVal = out[400]
  assert.ok(
    Math.abs(peakVal - expectedPeak) < 0.002,
    `Expected sinc impulse center ~${expectedPeak.toFixed(4)}, got ${peakVal}`
  )
  let impulseSum = 0
  for (let i = 0; i < out.length; i += 1) impulseSum += out[i]
  assert.ok(
    Math.abs(impulseSum - 1 / 3) < 1e-4,
    `Expected decimated impulse integral ~0.3333, got ${impulseSum}`
  )
  for (let k = 1; k <= 40; k += 1) {
    assert.ok(
      Math.abs(out[400 - k] - out[400 + k]) < 1e-6,
      `Expected symmetric zero-phase impulse skirt at offset ${k}`
    )
  }

  // DC unity gain: step input must converge cleanly to 1.0.
  r.reset()
  const ones = new Float32Array(4800).fill(1.0)
  const dcOut: number[] = []
  r.processBlock(ones, (s) => dcOut.push(s))
  assert.ok(Math.abs(dcOut[dcOut.length - 1] - 1.0) < 1e-6)
})

test('PcmCaptureProcessor sanitizes non-finite and clipped samples, reports diagnostics, and handles flush/restart', () => {
  const { PcmCaptureProcessor, FRAME_SAMPLES } = loadWorkletModule()
  const processor = new PcmCaptureProcessor({ processorOptions: { sourceSampleRate: 48000 } })
  const frames: WorkletFrameMessage[] = []
  processor.port.postMessage = (msg): void => {
    frames.push(msg)
  }

  // Block 1: pure silence -> rmsLevel must stay 0.
  for (let i = 0; i < 20; i += 1) {
    processor.process([[new Float32Array(128)]])
  }
  assert.ok(frames.length >= 1)
  assert.equal(frames[0].rmsLevel, 0)
  assert.equal(frames[0].inputRms, 0)
  assert.equal(frames[0].filterConfig.windowType, 'kaiser')
  assert.equal(frames[0].filterConfig.taps, 217)

  // Block 2: inject NaN, Infinity, -Infinity, and over-scale (+1.5 / -1.5) samples, then normal speech-range tone.
  const dirty = new Float32Array(128).fill(0.05)
  dirty[10] = Number.NaN
  dirty[11] = Number.POSITIVE_INFINITY
  dirty[12] = Number.NEGATIVE_INFINITY
  dirty[20] = 1.5
  dirty[21] = -1.5
  processor.process([[dirty]])
  for (let b = 0; b < 30; b += 1) {
    const clean = new Float32Array(128).fill(0.01) // -40 dB quiet amplitude
    processor.process([[clean]])
  }

  // Flush remaining tail and confirm every output frame is strictly finite and bounded to [-1, 1].
  processor.port.onmessage?.({ data: { type: 'flush' } })
  assert.ok(frames.length >= 3)
  let sawNonFiniteCount = 0
  let sawInputClipCount = 0
  for (const frame of frames) {
    assert.equal(frame.samples.length, FRAME_SAMPLES)
    sawNonFiniteCount += frame.nonFiniteInputCount
    sawInputClipCount += frame.inputClippedCount
    for (let i = 0; i < frame.samples.length; i += 1) {
      assert.ok(Number.isFinite(frame.samples[i]), 'Output PCM sample must always be finite')
      assert.ok(frame.samples[i] >= -1 && frame.samples[i] <= 1, 'Output must stay in [-1, 1]')
    }
  }
  assert.equal(sawNonFiniteCount, 3)
  assert.equal(sawInputClipCount, 2)

  // Verify stop disables further processing cleanly.
  processor.port.onmessage?.({ data: { type: 'stop' } })
  const countBeforeStop = frames.length
  assert.equal(processor.process([[new Float32Array(512).fill(0.5)]]), false)
  processor.port.onmessage?.({ data: { type: 'flush' } })
  assert.equal(frames.length, countBeforeStop)
})
