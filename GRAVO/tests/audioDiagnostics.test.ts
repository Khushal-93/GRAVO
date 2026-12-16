import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyzeAudioSegment,
  createSessionAudioDiagnostics
} from '../src/main/voice/audioDiagnostics'

test('analyzeAudioSegment measures RMS, peak, clipping, duration, and speech-to-silence ratio', () => {
  const silence = new Float32Array(1600)
  const quiet = analyzeAudioSegment(silence, 16000)
  assert.equal(quiet.sampleCount, 1600)
  assert.equal(quiet.durationMs, 100)
  assert.equal(quiet.rms, 0)
  assert.equal(quiet.peakAmplitude, 0)
  assert.equal(quiet.clippingPct, 0)
  assert.equal(quiet.speechToSilenceRatio, 0)

  // 1024 samples (2 frames): frame 0 clipped speech (1.0), frame 1 silent (0)
  const mixed = new Float32Array(1024)
  mixed.fill(1.0, 0, 512)
  const stats = analyzeAudioSegment(mixed, 16000)
  assert.equal(stats.sampleCount, 1024)
  assert.equal(stats.durationMs, 64)
  assert.equal(stats.peakAmplitude, 1)
  assert.equal(stats.clippingPct, 50)
  assert.equal(stats.speechToSilenceRatio, 0.5)
})

test('createSessionAudioDiagnostics detects missing frames, duplicates, resampling consistency, and VAD timestamps', () => {
  const diag = createSessionAudioDiagnostics(1000)
  const speech = new Float32Array(512).fill(0.2)

  diag.recordFrame(speech, { seq: 1, sourceSampleRate: 48000 })
  diag.recordFrame(speech, { seq: 2, sourceSampleRate: 48000 })
  diag.recordFrame(speech, { seq: 2, sourceSampleRate: 48000 }) // duplicate
  diag.recordFrame(speech, { seq: 5, sourceSampleRate: 48000 }) // missing seq 3, 4

  diag.recordVadSpeechStart(120)
  diag.recordVadSpeechEnd(950, 12800)

  const summary = diag.getSummary(2000)
  assert.equal(summary.receivedFrames, 4)
  assert.equal(summary.duplicateFrames, 1)
  assert.equal(summary.missingFrames, 2)
  assert.equal(summary.totalSamples, 2048)
  assert.equal(summary.captureDurationMs, 1000)
  assert.equal(summary.sourceSampleRate, 48000)
  assert.equal(summary.targetSampleRate, 16000)
  assert.equal(summary.resamplingConsistent, true)
  assert.equal(summary.vadSpeechStartMs, 120)
  assert.equal(summary.vadSpeechEndMs, 950)
  assert.equal(summary.vadSegmentDurationMs, 800)

  diag.recordFrame(speech, { seq: 6, sourceSampleRate: 44100 })
  assert.equal(diag.getSummary(2100).resamplingConsistent, false)
})
