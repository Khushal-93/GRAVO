/* global AudioWorkletProcessor, registerProcessor, sampleRate */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
const TARGET_SAMPLE_RATE = 16000
const FRAME_SAMPLES = 512
const FILTER_CUTOFF_HZ = 6800
const FILTER_HALF_OUT_CYCLES = 16
const MAX_RATIONAL_PHASES = 1024

function gcd(a, b) {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y !== 0) {
    const t = x % y
    x = y
    y = t
  }
  return x || 1
}

function buildPhaseCoeffs(frac, halfWidth, taps, normFc, windowRadius) {
  const coeffs = new Float64Array(taps)
  let sum = 0
  for (let k = 0; k < taps; k += 1) {
    const d = k - halfWidth - frac
    const x = 2 * Math.PI * normFc * d
    const sinc = Math.abs(d) < 1e-12 ? 2 * normFc : Math.sin(x) / (Math.PI * d)
    const winArg = Math.max(0, Math.min(1, (d + windowRadius) / (2 * windowRadius)))
    const blackman =
      0.42 - 0.5 * Math.cos(2 * Math.PI * winArg) + 0.08 * Math.cos(4 * Math.PI * winArg)
    const value = sinc * blackman
    coeffs[k] = value
    sum += value
  }
  if (sum !== 0) {
    for (let k = 0; k < taps; k += 1) {
      coeffs[k] /= sum
    }
  }
  return coeffs
}

/**
 * Polyphase Blackman-windowed sinc resampler from arbitrary source rates
 * (48 kHz, 44.1 kHz, 16 kHz, etc.) to 16 kHz mono Float32 PCM with continuous
 * filter history across arbitrary input block sizes.
 */
function createBandlimitedResampler(sourceSampleRate, targetSampleRate = TARGET_SAMPLE_RATE) {
  const srcRate = Math.max(1, Math.round(sourceSampleRate))
  const dstRate = Math.max(1, Math.round(targetSampleRate))

  if (srcRate === dstRate) {
    return {
      sourceSampleRate: srcRate,
      targetSampleRate: dstRate,
      taps: 1,
      halfWidth: 0,
      phaseCount: 1,
      processBlock(input, onSample) {
        for (let i = 0; i < input.length; i += 1) {
          onSample(input[i])
        }
      },
      flush() {
        return undefined
      },
      reset() {
        return undefined
      }
    }
  }

  const ratio = srcRate / dstRate
  const halfWidth = Math.ceil(FILTER_HALF_OUT_CYCLES * Math.max(1, ratio))
  const taps = 2 * halfWidth + 1
  const windowRadius = halfWidth + 1
  // For downsampling, keep cutoff comfortably below target Nyquist (8 kHz) so
  // Blackman transition band suppresses aliasing above 8 kHz by >55 dB.
  const cutoffHz =
    ratio >= 1
      ? Math.min(FILTER_CUTOFF_HZ, 0.425 * dstRate)
      : Math.min(FILTER_CUTOFF_HZ, 0.425 * srcRate)
  const normFc = cutoffHz / srcRate

  const divisor = gcd(srcRate, dstRate)
  const exactUp = dstRate / divisor
  const exactDown = srcRate / divisor
  const useExactRational = exactUp <= MAX_RATIONAL_PHASES
  const phaseCount = useExactRational ? exactUp : 256

  const phaseBank = new Float64Array(phaseCount * taps)
  for (let p = 0; p < phaseCount; p += 1) {
    const frac = p / phaseCount
    const coeffs = buildPhaseCoeffs(frac, halfWidth, taps, normFc, windowRadius)
    phaseBank.set(coeffs, p * taps)
  }

  // Pre-allocated work buffer holds trailing filter history + current block.
  let workBuf = new Float32Array(taps + 2048)
  let baseIndex = -halfWidth
  let validLen = halfWidth
  let nextCenter = 0
  let phaseNum = 0
  let floatPos = 0

  function ensureCapacity(extraLen) {
    if (validLen + extraLen <= workBuf.length) {
      return
    }
    const grown = new Float32Array(validLen + extraLen + taps)
    grown.set(workBuf.subarray(0, validLen), 0)
    workBuf = grown
  }

  function stepSamples(onSample) {
    while (nextCenter + halfWidth < baseIndex + validLen) {
      const workStart = nextCenter - halfWidth - baseIndex
      let phaseIdx
      if (useExactRational) {
        phaseIdx = phaseNum
      } else {
        const frac = floatPos - nextCenter
        phaseIdx = Math.min(phaseCount - 1, Math.max(0, Math.round(frac * phaseCount)))
      }
      const bankOffset = phaseIdx * taps
      let acc = 0
      for (let k = 0; k < taps; k += 1) {
        acc += workBuf[workStart + k] * phaseBank[bankOffset + k]
      }
      onSample(acc)

      if (useExactRational) {
        const nextTotal = phaseNum + exactDown
        nextCenter += Math.floor(nextTotal / exactUp)
        phaseNum = nextTotal % exactUp
      } else {
        floatPos += ratio
        nextCenter = Math.floor(floatPos)
      }
    }

    const drop = Math.max(0, nextCenter - halfWidth - baseIndex)
    if (drop > 0) {
      const remain = validLen - drop
      if (remain > 0) {
        workBuf.copyWithin(0, drop, validLen)
      }
      baseIndex += drop
      validLen = Math.max(0, remain)
    }
  }

  return {
    sourceSampleRate: srcRate,
    targetSampleRate: dstRate,
    taps,
    halfWidth,
    phaseCount,
    processBlock(input, onSample) {
      if (!input || input.length === 0) {
        return
      }
      ensureCapacity(input.length)
      workBuf.set(input, validLen)
      validLen += input.length
      stepSamples(onSample)
    },
    flush(onSample) {
      if (typeof onSample !== 'function') {
        return
      }
      ensureCapacity(halfWidth)
      workBuf.fill(0, validLen, validLen + halfWidth)
      validLen += halfWidth
      stepSamples(onSample)
    },
    reset() {
      workBuf.fill(0)
      baseIndex = -halfWidth
      validLen = halfWidth
      nextCenter = 0
      phaseNum = 0
      floatPos = 0
    }
  }
}

const WorkletBase =
  typeof AudioWorkletProcessor === 'function'
    ? AudioWorkletProcessor
    : class {
        constructor() {
          this.port = { postMessage: () => undefined, onmessage: null }
        }
      }

class PcmCaptureProcessor extends WorkletBase {
  constructor(options) {
    super()
    const processorSampleRate =
      options && options.processorOptions && options.processorOptions.sourceSampleRate
        ? options.processorOptions.sourceSampleRate
        : typeof sampleRate === 'number'
          ? sampleRate
          : TARGET_SAMPLE_RATE
    this.active = true
    this.sourceSampleRate = processorSampleRate
    this.pendingBuffer = new Float32Array(FRAME_SAMPLES)
    this.pendingOffset = 0
    this.monoScratch = new Float32Array(1024)
    this.frameSeq = 0
    this.resampler = createBandlimitedResampler(processorSampleRate, TARGET_SAMPLE_RATE)
    this.emitSample = this.pushOutputSample.bind(this)

    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') {
        this.active = false
        this.pendingOffset = 0
        this.resampler.reset()
      }
    }
  }

  pushOutputSample(sample) {
    this.pendingBuffer[this.pendingOffset] = sample
    this.pendingOffset += 1

    if (this.pendingOffset === FRAME_SAMPLES) {
      const out = new Float32Array(FRAME_SAMPLES)
      out.set(this.pendingBuffer)
      let sumSq = 0
      for (let j = 0; j < FRAME_SAMPLES; j += 1) {
        sumSq += out[j] * out[j]
      }
      const rawRms = Math.sqrt(sumSq / FRAME_SAMPLES)
      const rmsLevel = rawRms < 0.002 ? 0 : Math.min(1, rawRms * 4.5)
      this.frameSeq += 1
      this.port.postMessage(
        {
          type: 'frame',
          samples: out,
          rmsLevel,
          seq: this.frameSeq,
          sourceSampleRate: this.sourceSampleRate
        },
        [out.buffer]
      )
      this.pendingOffset = 0
    }
  }

  process(inputs) {
    if (!this.active) {
      return false
    }

    const inputChannels = inputs[0]
    if (!inputChannels || inputChannels.length === 0 || inputChannels[0].length === 0) {
      return true
    }

    const frameCount = inputChannels[0].length
    const channelCount = inputChannels.length

    let monoInput
    if (channelCount === 1) {
      monoInput = inputChannels[0]
    } else {
      if (this.monoScratch.length < frameCount) {
        this.monoScratch = new Float32Array(frameCount)
      }
      monoInput = this.monoScratch.subarray(0, frameCount)
      for (let i = 0; i < frameCount; i += 1) {
        let sum = 0
        for (let ch = 0; ch < channelCount; ch += 1) {
          sum += inputChannels[ch][i]
        }
        monoInput[i] = sum / channelCount
      }
    }

    this.resampler.processBlock(monoInput, this.emitSample)
    return true
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('gravo-pcm-capture', PcmCaptureProcessor)
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TARGET_SAMPLE_RATE,
    FRAME_SAMPLES,
    createBandlimitedResampler,
    PcmCaptureProcessor
  }
}
