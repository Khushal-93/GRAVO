/* global AudioWorkletProcessor, registerProcessor, sampleRate */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
const TARGET_SAMPLE_RATE = 16000
const FRAME_SAMPLES = 512
const FILTER_CUTOFF_HZ = 7480
const FILTER_HALF_OUT_CYCLES = 36
const KAISER_BETA = 6.8
const LEGACY_BLACKMAN_CUTOFF_HZ = 6800
const LEGACY_BLACKMAN_HALF_OUT_CYCLES = 16
const MAX_RATIONAL_PHASES = 1024
const CLIP_THRESHOLD = 0.999

function getClockMs() {
  const perf = typeof globalThis !== 'undefined' ? globalThis.performance : undefined
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now()
}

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

function besselI0(x) {
  let sum = 1
  let term = 1
  const halfX = 0.5 * x
  for (let k = 1; k <= 24; k += 1) {
    term *= (halfX / k) * (halfX / k)
    sum += term
    if (term < sum * 1e-15) {
      break
    }
  }
  return sum
}

function buildPhaseCoeffs(frac, halfWidth, taps, normFc, windowRadius, windowType, beta) {
  const coeffs = new Float64Array(taps)
  const invI0Beta = windowType === 'kaiser' ? 1 / besselI0(beta) : 1
  let sum = 0
  for (let k = 0; k < taps; k += 1) {
    const d = k - halfWidth - frac
    const x = 2 * Math.PI * normFc * d
    const sinc = Math.abs(d) < 1e-12 ? 2 * normFc : Math.sin(x) / (Math.PI * d)
    let win
    if (windowType === 'kaiser') {
      const r = d / windowRadius
      const arg = 1 - r * r
      win = arg > 0 ? besselI0(beta * Math.sqrt(arg)) * invI0Beta : 0
    } else {
      const winArg = Math.max(0, Math.min(1, (d + windowRadius) / (2 * windowRadius)))
      win = 0.42 - 0.5 * Math.cos(2 * Math.PI * winArg) + 0.08 * Math.cos(4 * Math.PI * winArg)
    }
    const value = sinc * win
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

function createPolyphaseSincResampler(sourceSampleRate, targetSampleRate, options) {
  const srcRate = Math.max(1, Math.round(sourceSampleRate))
  const dstRate = Math.max(1, Math.round(targetSampleRate))
  const windowType = options.windowType
  const beta = options.beta
  const halfOutCycles = options.halfOutCycles
  const maxCutoffHz = options.cutoffHz

  if (srcRate === dstRate) {
    return {
      sourceSampleRate: srcRate,
      targetSampleRate: dstRate,
      taps: 1,
      halfWidth: 0,
      phaseCount: 1,
      cutoffHz: dstRate * 0.5,
      windowType: 'passthrough',
      beta: 0,
      groupDelayMs: 0,
      processBlock(input, onSample) {
        if (!input || input.length === 0) return
        for (let i = 0; i < input.length; i += 1) {
          const s = input[i]
          onSample(Number.isFinite(s) ? Math.max(-1, Math.min(1, s)) : 0)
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
  const halfWidth = Math.ceil(halfOutCycles * Math.max(1, ratio))
  const taps = 2 * halfWidth + 1
  const windowRadius = halfWidth + 1
  const cutoffHz =
    ratio >= 1
      ? Math.min(maxCutoffHz, (maxCutoffHz / TARGET_SAMPLE_RATE) * dstRate)
      : Math.min(maxCutoffHz, 0.45 * srcRate)
  const normFc = cutoffHz / srcRate

  const divisor = gcd(srcRate, dstRate)
  const exactUp = dstRate / divisor
  const exactDown = srcRate / divisor
  const useExactRational = exactUp <= MAX_RATIONAL_PHASES
  const phaseCount = useExactRational ? exactUp : 512

  const phaseBank = new Float64Array(phaseCount * taps)
  for (let p = 0; p < phaseCount; p += 1) {
    const frac = p / phaseCount
    const coeffs = buildPhaseCoeffs(frac, halfWidth, taps, normFc, windowRadius, windowType, beta)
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
      onSample(Number.isFinite(acc) ? Math.max(-1, Math.min(1, acc)) : 0)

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
    cutoffHz: Number(cutoffHz.toFixed(2)),
    windowType,
    beta: windowType === 'kaiser' ? beta : 0,
    groupDelayMs: Number(((halfWidth / srcRate) * 1000).toFixed(3)),
    processBlock(input, onSample) {
      if (!input || input.length === 0) {
        return
      }
      ensureCapacity(input.length)
      for (let i = 0; i < input.length; i += 1) {
        const s = input[i]
        workBuf[validLen + i] = Number.isFinite(s) ? s : 0
      }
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

/**
 * Polyphase Kaiser-windowed sinc resampler from arbitrary source rates
 * (48 kHz, 44.1 kHz, 96 kHz, 32 kHz, 16 kHz, etc.) to 16 kHz mono Float32 PCM
 * preserving 0-7 kHz passband while achieving >70 dB aliasing attenuation >=8 kHz.
 */
function createBandlimitedResampler(sourceSampleRate, targetSampleRate = TARGET_SAMPLE_RATE) {
  return createPolyphaseSincResampler(sourceSampleRate, targetSampleRate, {
    windowType: 'kaiser',
    beta: KAISER_BETA,
    halfOutCycles: FILTER_HALF_OUT_CYCLES,
    cutoffHz: FILTER_CUTOFF_HZ
  })
}

/**
 * Baseline Blackman-windowed resampler preserved strictly for Phase 4I.1
 * before/after benchmark comparisons.
 */
function createLegacyBlackmanResampler(sourceSampleRate, targetSampleRate = TARGET_SAMPLE_RATE) {
  return createPolyphaseSincResampler(sourceSampleRate, targetSampleRate, {
    windowType: 'blackman',
    beta: 0,
    halfOutCycles: LEGACY_BLACKMAN_HALF_OUT_CYCLES,
    cutoffHz: LEGACY_BLACKMAN_CUTOFF_HZ
  })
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
    this.inputWindowSumSq = 0
    this.inputWindowSamples = 0
    this.inputWindowClipped = 0
    this.nonFiniteInputCount = 0
    this.windowProcessMs = 0
    this.resampler = createBandlimitedResampler(processorSampleRate, TARGET_SAMPLE_RATE)
    this.filterConfig = Object.freeze({
      windowType: this.resampler.windowType,
      beta: this.resampler.beta,
      cutoffHz: this.resampler.cutoffHz,
      taps: this.resampler.taps,
      phaseCount: this.resampler.phaseCount,
      groupDelayMs: this.resampler.groupDelayMs
    })
    this.emitSample = this.pushOutputSample.bind(this)

    this.port.onmessage = (event) => {
      const msg = event && event.data
      if (!msg) return
      if (msg.type === 'flush') {
        if (!this.active) return
        const flushStart = getClockMs()
        this.resampler.flush(this.emitSample)
        this.windowProcessMs += Math.max(0, getClockMs() - flushStart)
        if (this.pendingOffset > 0) {
          this.pendingBuffer.fill(0, this.pendingOffset, FRAME_SAMPLES)
          this.emitPendingFrame()
        }
        return
      }
      if (msg.type === 'stop') {
        this.active = false
        this.pendingOffset = 0
        this.inputWindowSumSq = 0
        this.inputWindowSamples = 0
        this.inputWindowClipped = 0
        this.nonFiniteInputCount = 0
        this.windowProcessMs = 0
        this.resampler.reset()
      }
    }
  }

  emitPendingFrame() {
    const out = new Float32Array(FRAME_SAMPLES)
    out.set(this.pendingBuffer)
    let sumSq = 0
    let outputClipped = 0
    for (let j = 0; j < FRAME_SAMPLES; j += 1) {
      const sample = out[j]
      if (Math.abs(sample) >= CLIP_THRESHOLD) {
        outputClipped += 1
      }
      sumSq += sample * sample
    }
    const rawRms = Math.sqrt(sumSq / FRAME_SAMPLES)
    const rmsLevel = rawRms < 0.002 ? 0 : Math.min(1, rawRms * 4.5)
    const inputRms =
      this.inputWindowSamples > 0 ? Math.sqrt(this.inputWindowSumSq / this.inputWindowSamples) : 0

    this.frameSeq += 1
    this.port.postMessage(
      {
        type: 'frame',
        samples: out,
        rmsLevel,
        seq: this.frameSeq,
        sourceSampleRate: this.sourceSampleRate,
        inputRms: Number(inputRms.toFixed(5)),
        outputRms: Number(rawRms.toFixed(5)),
        inputSampleCount: this.inputWindowSamples,
        outputSampleCount: FRAME_SAMPLES,
        inputClippedCount: this.inputWindowClipped,
        outputClippedCount: outputClipped,
        nonFiniteInputCount: this.nonFiniteInputCount,
        resamplingLatencyMs: Number(
          (this.windowProcessMs + this.resampler.groupDelayMs).toFixed(3)
        ),
        filterConfig: this.filterConfig
      },
      [out.buffer]
    )

    this.pendingOffset = 0
    this.inputWindowSumSq = 0
    this.inputWindowSamples = 0
    this.inputWindowClipped = 0
    this.nonFiniteInputCount = 0
    this.windowProcessMs = 0
  }

  pushOutputSample(sample) {
    const bounded = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0
    this.pendingBuffer[this.pendingOffset] = bounded
    this.pendingOffset += 1

    if (this.pendingOffset === FRAME_SAMPLES) {
      this.emitPendingFrame()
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
      for (let i = 0; i < frameCount; i += 1) {
        const raw = monoInput[i]
        if (!Number.isFinite(raw)) {
          this.nonFiniteInputCount += 1
        } else {
          const abs = Math.abs(raw)
          if (abs >= CLIP_THRESHOLD) {
            this.inputWindowClipped += 1
          }
          this.inputWindowSumSq += raw * raw
        }
      }
    } else {
      if (this.monoScratch.length < frameCount) {
        this.monoScratch = new Float32Array(frameCount)
      }
      monoInput = this.monoScratch.subarray(0, frameCount)
      for (let i = 0; i < frameCount; i += 1) {
        let sum = 0
        let validChannels = 0
        for (let ch = 0; ch < channelCount; ch += 1) {
          const chSample = inputChannels[ch][i]
          if (Number.isFinite(chSample)) {
            sum += chSample
            validChannels += 1
          } else {
            this.nonFiniteInputCount += 1
          }
        }
        const mono = validChannels > 0 ? sum / validChannels : 0
        monoInput[i] = mono
        if (Math.abs(mono) >= CLIP_THRESHOLD) {
          this.inputWindowClipped += 1
        }
        this.inputWindowSumSq += mono * mono
      }
    }
    this.inputWindowSamples += frameCount

    const startMs = getClockMs()
    this.resampler.processBlock(monoInput, this.emitSample)
    this.windowProcessMs += Math.max(0, getClockMs() - startMs)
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
    createLegacyBlackmanResampler,
    PcmCaptureProcessor
  }
}
