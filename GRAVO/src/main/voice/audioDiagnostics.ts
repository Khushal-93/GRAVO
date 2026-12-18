import {
  VOICE_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type AudioFrameMeta,
  type AudioResamplerFilterInfo
} from '../../shared/voice'

export interface SegmentAudioMetrics {
  sampleCount: number
  durationMs: number
  rms: number
  peakAmplitude: number
  clippingPct: number
  speechToSilenceRatio: number
}

export interface SessionAudioDiagnosticSummary {
  receivedFrames: number
  missingFrames: number
  duplicateFrames: number
  droppedFrames: number
  totalSamples: number
  inputSampleCount: number
  outputSampleCount: number
  captureDurationMs: number
  rms: number
  inputRms: number | null
  peakAmplitude: number
  clippingPct: number
  inputClippingPct: number | null
  nonFiniteInputSamples: number
  speechToSilenceRatio: number
  sourceSampleRate: number | null
  deviceTrackSampleRate: number | null
  targetSampleRate: number
  resamplingRatio: number | null
  resamplingConsistent: boolean
  avgResamplingLatencyMs: number | null
  maxResamplingLatencyMs: number | null
  filterConfig: AudioResamplerFilterInfo | null
  vadSpeechStartMs: number | null
  vadSpeechEndMs: number | null
  vadSegmentDurationMs: number | null
}

const CLIP_THRESHOLD = 0.999
const ACTIVE_FRAME_RMS_THRESHOLD = 0.01

export function analyzeAudioSegment(
  samples: Float32Array,
  sampleRate = VOICE_SAMPLE_RATE
): SegmentAudioMetrics {
  if (samples.length === 0 || sampleRate <= 0) {
    return {
      sampleCount: 0,
      durationMs: 0,
      rms: 0,
      peakAmplitude: 0,
      clippingPct: 0,
      speechToSilenceRatio: 0
    }
  }

  let sumSq = 0
  let peak = 0
  let clipped = 0

  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i]
    const abs = Math.abs(v)
    if (abs > peak) peak = abs
    if (abs >= CLIP_THRESHOLD) clipped += 1
    sumSq += v * v
  }

  const totalFrames = Math.floor(samples.length / VOICE_FRAME_SAMPLES)
  let activeFrames = 0
  for (let f = 0; f < totalFrames; f += 1) {
    let fSumSq = 0
    const base = f * VOICE_FRAME_SAMPLES
    for (let j = 0; j < VOICE_FRAME_SAMPLES; j += 1) {
      const s = samples[base + j]
      fSumSq += s * s
    }
    if (Math.sqrt(fSumSq / VOICE_FRAME_SAMPLES) >= ACTIVE_FRAME_RMS_THRESHOLD) {
      activeFrames += 1
    }
  }

  return {
    sampleCount: samples.length,
    durationMs: Math.round((samples.length / sampleRate) * 1000),
    rms: Number(Math.sqrt(sumSq / samples.length).toFixed(4)),
    peakAmplitude: Number(peak.toFixed(4)),
    clippingPct: Number(((clipped / samples.length) * 100).toFixed(3)),
    speechToSilenceRatio: totalFrames > 0 ? Number((activeFrames / totalFrames).toFixed(3)) : 0
  }
}

export interface SessionAudioDiagnostics {
  recordFrame(samples: Float32Array, meta?: AudioFrameMeta): void
  recordDroppedFrame(): void
  recordVadSpeechStart(elapsedMs: number): void
  recordVadSpeechEnd(elapsedMs: number, segmentSampleCount?: number): void
  getSummary(nowMs?: number): SessionAudioDiagnosticSummary
}

export function createSessionAudioDiagnostics(
  sessionStartMs = Date.now()
): SessionAudioDiagnostics {
  let receivedFrames = 0
  let missingFrames = 0
  let duplicateFrames = 0
  let droppedFrames = 0
  let highestSeq = 0
  const seenSeqs = new Set<number>()

  let totalSamples = 0
  let totalInputSamples = 0
  let totalOutputSamples = 0
  let sumSq = 0
  let inputSumSqWeighted = 0
  let inputRmsSampleCount = 0
  let peakAmplitude = 0
  let clippedSamples = 0
  let inputClippedSamples = 0
  let hasInputClipMetric = false
  let nonFiniteInputSamples = 0
  let activeRmsFrames = 0

  let firstSourceSampleRate: number | null = null
  let deviceTrackSampleRate: number | null = null
  let resamplingConsistent = true
  let latencySumMs = 0
  let latencySamples = 0
  let maxResamplingLatencyMs: number | null = null
  let filterConfig: AudioResamplerFilterInfo | null = null

  let vadSpeechStartMs: number | null = null
  let vadSpeechEndMs: number | null = null
  let vadSegmentDurationMs: number | null = null

  return {
    recordFrame(samples, meta): void {
      receivedFrames += 1
      totalSamples += samples.length

      let frameSumSq = 0
      for (let i = 0; i < samples.length; i += 1) {
        const v = samples[i]
        const abs = Math.abs(v)
        if (abs > peakAmplitude) peakAmplitude = abs
        if (abs >= CLIP_THRESHOLD) clippedSamples += 1
        frameSumSq += v * v
      }
      sumSq += frameSumSq
      if (
        samples.length > 0 &&
        Math.sqrt(frameSumSq / samples.length) >= ACTIVE_FRAME_RMS_THRESHOLD
      ) {
        activeRmsFrames += 1
      }

      if (meta?.sourceSampleRate !== undefined && Number.isFinite(meta.sourceSampleRate)) {
        if (firstSourceSampleRate === null) {
          firstSourceSampleRate = meta.sourceSampleRate
        } else if (meta.sourceSampleRate !== firstSourceSampleRate) {
          resamplingConsistent = false
        }
      }
      if (
        deviceTrackSampleRate === null &&
        meta?.deviceTrackSampleRate !== undefined &&
        Number.isFinite(meta.deviceTrackSampleRate)
      ) {
        deviceTrackSampleRate = meta.deviceTrackSampleRate
      }

      const outCount =
        meta?.outputSampleCount !== undefined && meta.outputSampleCount >= 0
          ? meta.outputSampleCount
          : samples.length
      totalOutputSamples += outCount

      if (meta?.inputSampleCount !== undefined && meta.inputSampleCount >= 0) {
        totalInputSamples += meta.inputSampleCount
        if (
          meta.inputRms !== undefined &&
          Number.isFinite(meta.inputRms) &&
          meta.inputSampleCount > 0
        ) {
          inputSumSqWeighted += meta.inputRms * meta.inputRms * meta.inputSampleCount
          inputRmsSampleCount += meta.inputSampleCount
        }
        if (meta.inputClippedCount !== undefined && meta.inputClippedCount >= 0) {
          inputClippedSamples += meta.inputClippedCount
          hasInputClipMetric = true
        }
      }

      if (meta?.nonFiniteInputCount !== undefined && meta.nonFiniteInputCount > 0) {
        nonFiniteInputSamples += meta.nonFiniteInputCount
      }

      if (meta?.resamplingLatencyMs !== undefined && Number.isFinite(meta.resamplingLatencyMs)) {
        latencySumMs += meta.resamplingLatencyMs
        latencySamples += 1
        maxResamplingLatencyMs =
          maxResamplingLatencyMs === null
            ? meta.resamplingLatencyMs
            : Math.max(maxResamplingLatencyMs, meta.resamplingLatencyMs)
      }

      if (filterConfig === null && meta?.filterConfig) {
        filterConfig = meta.filterConfig
      }

      if (meta?.seq !== undefined && Number.isInteger(meta.seq) && meta.seq > 0) {
        if (seenSeqs.has(meta.seq)) {
          duplicateFrames += 1
        } else {
          if (meta.seq > highestSeq + 1) {
            missingFrames += meta.seq - highestSeq - 1
          }
          if (meta.seq > highestSeq) {
            highestSeq = meta.seq
          }
          seenSeqs.add(meta.seq)
          if (seenSeqs.size > 4096) {
            seenSeqs.clear()
          }
        }
      }
    },

    recordDroppedFrame(): void {
      droppedFrames += 1
    },

    recordVadSpeechStart(elapsedMs): void {
      if (vadSpeechStartMs === null) {
        vadSpeechStartMs = Math.max(0, Math.round(elapsedMs))
      }
    },

    recordVadSpeechEnd(elapsedMs, segmentSampleCount): void {
      vadSpeechEndMs = Math.max(0, Math.round(elapsedMs))
      if (segmentSampleCount !== undefined && segmentSampleCount > 0) {
        vadSegmentDurationMs = Math.round((segmentSampleCount / VOICE_SAMPLE_RATE) * 1000)
      }
    },

    getSummary(nowMs = Date.now()): SessionAudioDiagnosticSummary {
      return {
        receivedFrames,
        missingFrames,
        duplicateFrames,
        droppedFrames,
        totalSamples,
        inputSampleCount: totalInputSamples,
        outputSampleCount: totalOutputSamples,
        captureDurationMs: Math.max(0, Math.round(nowMs - sessionStartMs)),
        rms: totalSamples > 0 ? Number(Math.sqrt(sumSq / totalSamples).toFixed(4)) : 0,
        inputRms:
          inputRmsSampleCount > 0
            ? Number(Math.sqrt(inputSumSqWeighted / inputRmsSampleCount).toFixed(4))
            : null,
        peakAmplitude: Number(peakAmplitude.toFixed(4)),
        clippingPct:
          totalSamples > 0 ? Number(((clippedSamples / totalSamples) * 100).toFixed(3)) : 0,
        inputClippingPct:
          hasInputClipMetric && totalInputSamples > 0
            ? Number(((inputClippedSamples / totalInputSamples) * 100).toFixed(3))
            : null,
        nonFiniteInputSamples,
        speechToSilenceRatio:
          receivedFrames > 0 ? Number((activeRmsFrames / receivedFrames).toFixed(3)) : 0,
        sourceSampleRate: firstSourceSampleRate,
        deviceTrackSampleRate,
        targetSampleRate: VOICE_SAMPLE_RATE,
        resamplingRatio:
          firstSourceSampleRate !== null
            ? Number((firstSourceSampleRate / VOICE_SAMPLE_RATE).toFixed(5))
            : null,
        resamplingConsistent,
        avgResamplingLatencyMs:
          latencySamples > 0 ? Number((latencySumMs / latencySamples).toFixed(3)) : null,
        maxResamplingLatencyMs:
          maxResamplingLatencyMs !== null ? Number(maxResamplingLatencyMs.toFixed(3)) : null,
        filterConfig,
        vadSpeechStartMs,
        vadSpeechEndMs,
        vadSegmentDurationMs
      }
    }
  }
}
