import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

interface BandlimitedResampler {
  sourceSampleRate: number
  targetSampleRate: number
  taps: number
  halfWidth: number
  phaseCount: number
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

test('48 kHz to 16 kHz windowed-sinc resampler preserves passband and attenuates aliasing > 50 dB', () => {
  const pass1k = measureResampledGainDb(48000, 1000, 128)
  const pass4k = measureResampledGainDb(48000, 4000, 128)
  assert.ok(Math.abs(pass1k.gainDb) < 0.05, `Expected 1 kHz gain near 0 dB, got ${pass1k.gainDb}`)
  assert.ok(Math.abs(pass4k.gainDb) < 0.05, `Expected 4 kHz gain near 0 dB, got ${pass4k.gainDb}`)

  // Output Nyquist is 8 kHz; signals above 8 kHz must be strongly attenuated before decimation.
  for (const aliasFreq of [8000, 10000, 12000, 16000, 20000]) {
    const stop = measureResampledGainDb(48000, aliasFreq, 128)
    assert.ok(
      stop.gainDb <= -50,
      `Expected >= 50 dB stopband attenuation at ${aliasFreq} Hz (48 kHz in), got ${stop.gainDb} dB`
    )
  }
})

test('44.1 kHz to 16 kHz windowed-sinc resampler preserves exact sample count, passband, and > 50 dB stopband', () => {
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

  const pass1k = measureResampledGainDb(44100, 1000, 128)
  const pass4k = measureResampledGainDb(44100, 4000, 128)
  assert.ok(Math.abs(pass1k.gainDb) < 0.05)
  assert.ok(Math.abs(pass4k.gainDb) < 0.05)

  for (const aliasFreq of [8000, 10000, 12000, 16000, 20000]) {
    const stop = measureResampledGainDb(44100, aliasFreq, 128)
    assert.ok(
      stop.gainDb <= -50,
      `Expected >= 50 dB stopband attenuation at ${aliasFreq} Hz (44.1 kHz in), got ${stop.gainDb} dB`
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
