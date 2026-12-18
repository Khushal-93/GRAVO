import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  computeCharacterErrorRate,
  computeWordErrorRate,
  normalizeTranscriptForScoring,
  parseWavPcm16To16kFloat32,
  resampleLinearPcm,
  type BenchmarkCorpusEntry
} from '../src/main/voice/benchmarkEngine'
import {
  buildSarvamSttConnectionPlan,
  buildSarvamTtsConnectionPlan,
  float32ToPcm16LeBytes,
  pcm16LeBytesToFloat32
} from '../src/main/voice/sarvamAudioAdapter'
import { createSpeechProviderRegistry } from '../src/main/voice/speechProviderRegistry'
import { DEFAULT_SPEECH_PROVIDER_CONSENT_SETTINGS } from '../src/shared/speechProviders'

test('Benchmark WER and CER engine scores exact match, substitutions, deletions, insertions, and Unicode safely', () => {
  assert.equal(normalizeTranscriptForScoring('  Hello, Electron 44!  '), 'hello electron 44')

  const exact = computeWordErrorRate(
    'GRAVO runs Electron and TypeScript.',
    'gravo runs electron and typescript'
  )
  assert.equal(exact.wer, 0)
  assert.equal(exact.substitutions, 0)
  assert.equal(exact.deletions, 0)
  assert.equal(exact.insertions, 0)

  const edited = computeWordErrorRate(
    'check local server status now',
    'check server state now please'
  )
  // check [local DEL] server [status->state SUB] now [please INS] => 3 / 5 = 0.6
  assert.equal(edited.wer, 0.6)
  assert.equal(edited.deletions, 1)
  assert.equal(edited.substitutions, 1)
  assert.equal(edited.insertions, 1)

  const cer = computeCharacterErrorRate('abc', 'ab')
  assert.equal(cer.cer, Number((1 / 3).toFixed(4)))
  assert.equal(cer.edits, 1)

  const resampled = resampleLinearPcm(new Float32Array(2400).fill(0.25), 24000, 16000)
  assert.equal(resampled.length, 1600)
  assert.throws(() => parseWavPcm16To16kFloat32(Buffer.from('NOT_WAV')), /Invalid WAV/)
})

test('Benchmark corpus covers all 8 required speech categories with separate expected transcripts', () => {
  const corpusPath = join(process.cwd(), 'docs', 'voice', 'benchmark-corpus.json')
  const parsed = JSON.parse(readFileSync(corpusPath, 'utf8')) as { items: BenchmarkCorpusEntry[] }
  assert.ok(Array.isArray(parsed.items))

  const categories = new Set(parsed.items.map((item) => item.category))
  for (const requiredCategory of [
    'indian_english',
    'technical_vocab',
    'numbers_dates_urls_abbrev',
    'hindi',
    'marathi',
    'hinglish',
    'short_vs_long',
    'quiet_vs_normal'
  ]) {
    assert.equal(categories.has(requiredCategory as BenchmarkCorpusEntry['category']), true)
  }

  for (const item of parsed.items) {
    assert.ok(item.ttsPromptText.length > 0)
    assert.ok(item.expectedTranscript.length > 0)
  }
})

test('Sarvam audio adapter converts bounded Float32 <-> Int16 PCM accurately and sanitizes WSS configs', () => {
  const src = new Float32Array([0, 0.5, -0.5, 1.5, -1.5, Number.NaN])
  const bytes = float32ToPcm16LeBytes(src, 64)
  assert.equal(bytes.byteLength, 12)

  const roundTrip = pcm16LeBytesToFloat32(bytes, 24000)
  assert.equal(roundTrip.ok, true)
  if (!roundTrip.ok) return
  assert.equal(roundTrip.samples.length, 6)
  assert.equal(roundTrip.samples[0], 0)
  assert.ok(Math.abs(roundTrip.samples[1] - 0.5) < 0.001)
  assert.ok(Math.abs(roundTrip.samples[2] + 0.5) < 0.001)
  // Oversized / NaN values clamped safely
  assert.ok(Math.abs(roundTrip.samples[3] - 1) < 0.001)
  assert.equal(roundTrip.samples[4], -1)
  assert.equal(roundTrip.samples[5], 0)

  // Invalid sample rates & uneven buffers rejected cleanly
  assert.equal(pcm16LeBytesToFloat32(new Uint8Array([1, 2, 3]), 24000).ok, false)
  assert.equal(pcm16LeBytesToFloat32(new Uint8Array([1, 2]), 96000).ok, false)

  // WSS plans keep API keys out of URLs and enforce Sarvam parameter bounds
  const sttPlan = buildSarvamSttConnectionPlan({
    sampleRate: 16000,
    keyterms: ['GRAVO', 'Electron', ''],
    vadSignals: true
  })
  assert.match(sttPlan.url, /^wss:\/\/api\.sarvam\.ai\/speech-to-text\/ws/)
  assert.equal(sttPlan.config.model, 'saaras:v4')
  assert.equal(sttPlan.config.inputAudioCodec, 'pcm_s16le')
  assert.deepEqual(sttPlan.config.keyterms, ['GRAVO', 'Electron'])

  const ttsPlan = buildSarvamTtsConnectionPlan({ sampleRate: 24000, pace: 1.1 })
  assert.match(ttsPlan.url, /^wss:\/\/api\.sarvam\.ai\/text-to-speech\/ws\?model=bulbul%3Av4-flash/)
  assert.equal(ttsPlan.config.speechSampleRate, '24000')
  assert.equal(ttsPlan.config.outputAudioCodec, 'linear16')
})

test('SpeechProviderRegistry enforces local defaults, explicit cloud consent, credential privacy, and zero silent local-to-cloud fallback', () => {
  let fakeKey = ''
  const registry = createSpeechProviderRegistry({
    isLocalWhisperReady: () => true,
    isLocalKokoroReady: () => true,
    getSarvamApiKey: () => fakeKey
  })

  // 1. Defaults: purely local, cloud disabled
  const defaults = registry.getSettings()
  assert.deepEqual(defaults, DEFAULT_SPEECH_PROVIDER_CONSENT_SETTINGS)
  assert.equal(defaults.cloudSpeechEnabled, false)
  assert.equal(defaults.sttProvider, 'local-whisper')
  assert.equal(defaults.ttsProvider, 'local-kokoro')

  // 2. Selecting cloud without master switch or explicit consent never permits upload
  registry.updateSettings({
    sttProvider: 'cloud-sarvam-saaras',
    ttsProvider: 'cloud-sarvam-bulbul'
  })
  let policy = registry.evaluatePolicy()
  assert.equal(policy.stt.cloudUploadPermitted, false)
  assert.equal(policy.stt.effectiveProvider, 'local-whisper')
  assert.equal(policy.tts.cloudSynthesisPermitted, false)
  assert.equal(policy.tts.effectiveProvider, 'local-kokoro')

  // 3. Even with cloudSpeechEnabled + consent, missing API key keeps cloud disabled cleanly
  registry.updateSettings({
    cloudSpeechEnabled: true,
    cloudSttAudioUploadConsented: true,
    cloudTtsSynthesisConsented: true
  })
  policy = registry.evaluatePolicy()
  assert.equal(policy.stt.cloudUploadPermitted, false)
  assert.equal(policy.tts.cloudSynthesisPermitted, false)
  assert.match(policy.stt.blockedReason ?? '', /SARVAM_API_KEY/)

  // 4. Granting all consents + setting main-only key enables cloud without exposing secret text in status
  fakeKey = 'sk_sarvam_secret_value_12345'
  policy = registry.evaluatePolicy()
  assert.equal(policy.stt.cloudUploadPermitted, true)
  assert.equal(policy.stt.effectiveProvider, 'cloud-sarvam-saaras')
  assert.equal(policy.tts.cloudSynthesisPermitted, true)
  assert.equal(policy.tts.effectiveProvider, 'cloud-sarvam-bulbul')

  const serializedStatus = JSON.stringify(registry.getConnectionStatuses())
  assert.equal(serializedStatus.includes('sk_sarvam_secret_value_12345'), false)

  // 5. Selecting local never silently escalates to cloud
  registry.updateSettings({ sttProvider: 'local-whisper', ttsProvider: 'local-kokoro' })
  policy = registry.evaluatePolicy()
  assert.equal(policy.stt.effectiveProvider, 'local-whisper')
  assert.equal(policy.stt.cloudUploadPermitted, false)
})
