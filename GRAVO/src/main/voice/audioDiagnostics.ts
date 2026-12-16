import { VOICE_FRAME_SAMPLES, VOICE_SAMPLE_RATE } from '../../shared/voice'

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
  totalSamples: number
  captureDurationMs: number
  rms: number
  peakAmplitude: number
  clippingPct: number
  speechToSilenceRatio: number
  sourceSampleRate: number | null
  targetSampleRate: number
  resamplingConsistent: boolean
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
  recordFrame(samples: Float32Array, meta?: { seq?: number; sourceSampleRate?: number }): void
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
  let highestSeq = 0
  const seenSeqs = new Set<number>()

  let totalSamples = 0
  let sumSq = 0
  let peakAmplitude = 0
  let clippedSamples = 0
  let activeRmsFrames = 0

  let firstSourceSampleRate: number | null = null
  let resamplingConsistent = true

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
        totalSamples,
        captureDurationMs: Math.max(0, Math.round(nowMs - sessionStartMs)),
        rms: totalSamples > 0 ? Number(Math.sqrt(sumSq / totalSamples).toFixed(4)) : 0,
        peakAmplitude: Number(peakAmplitude.toFixed(4)),
        clippingPct:
          totalSamples > 0 ? Number(((clippedSamples / totalSamples) * 100).toFixed(3)) : 0,
        speechToSilenceRatio:
          receivedFrames > 0 ? Number((activeRmsFrames / receivedFrames).toFixed(3)) : 0,
        sourceSampleRate: firstSourceSampleRate,
        targetSampleRate: VOICE_SAMPLE_RATE,
        resamplingConsistent,
        vadSpeechStartMs,
        vadSpeechEndMs,
        vadSegmentDurationMs
      }
    }
  }
}
