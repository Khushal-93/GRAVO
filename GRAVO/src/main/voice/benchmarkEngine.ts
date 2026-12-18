export type CorpusCategory =
  | 'indian_english'
  | 'technical_vocab'
  | 'numbers_dates_urls_abbrev'
  | 'hindi'
  | 'marathi'
  | 'hinglish'
  | 'short_vs_long'
  | 'quiet_vs_normal'

export interface BenchmarkCorpusEntry {
  id: string
  category: CorpusCategory
  language: string
  levelScale: number
  ttsPromptText: string
  expectedTranscript: string
  externalWavPath: string | null
  runOnLocalEnglishWhisper: boolean
  notes?: string
}

export interface WerBreakdown {
  wer: number
  substitutions: number
  deletions: number
  insertions: number
  referenceWords: number
  hypothesisWords: number
}

export interface CerBreakdown {
  cer: number
  edits: number
  referenceChars: number
  hypothesisChars: number
}

export interface SttBenchmarkMeasurement {
  id: string
  category: CorpusCategory
  providerId: string
  status: 'measured' | 'not_run'
  probeType: 'external-wav' | 'synthetic-kokoro-loopback' | 'unrun-cloud-or-multilingual'
  reasonIfNotRun?: string
  firstPartialLatencyMs: number | null
  finalTranscriptLatencyMs: number | null
  totalDurationMs: number | null
  audioDurationMs: number | null
  rtf: number | null
  wer: number | null
  cer: number | null
  recoveryFailures: number
}

export interface TtsBenchmarkMeasurement {
  id: string
  category: CorpusCategory
  providerId: string
  status: 'measured' | 'not_run'
  reasonIfNotRun?: string
  timeToFirstAudioMs: number | null
  timeToFirstAudibleMs: number | null
  totalSynthesisMs: number | null
  audioDurationMs: number | null
  rtf: number | null
  underruns: number
  maxInterChunkGapMs: number | null
  cancellationLatencyMs: number | null
}

/**
 * Normalizes text consistently for speech accuracy scoring (lowercase, collapses whitespace,
 * strips standard sentence punctuation while keeping alphanumeric Unicode letters/digits intact).
 */
export function normalizeTranscriptForScoring(text: string): string {
  return text
    .toLowerCase()
    .replace(/([.,!?;:]+)(?=\s|$)/g, ' ')
    .replace(/[^\p{L}\p{N}\s@.+\-:/]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function computeWordErrorRate(reference: string, hypothesis: string): WerBreakdown {
  const refWords = normalizeTranscriptForScoring(reference).split(' ').filter(Boolean)
  const hypWords = normalizeTranscriptForScoring(hypothesis).split(' ').filter(Boolean)

  const n = refWords.length
  const m = hypWords.length
  if (n === 0) {
    return {
      wer: m === 0 ? 0 : 1,
      substitutions: 0,
      deletions: 0,
      insertions: m,
      referenceWords: 0,
      hypothesisWords: m
    }
  }

  // DP table storing total cost + operation counts for exact S/D/I breakdown.
  const cost = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  const op = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)) // 0=match/sub, 1=del, 2=ins

  for (let i = 1; i <= n; i += 1) {
    cost[i][0] = i
    op[i][0] = 1
  }
  for (let j = 1; j <= m; j += 1) {
    cost[0][j] = j
    op[0][j] = 2
  }

  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const subCost = cost[i - 1][j - 1] + (refWords[i - 1] === hypWords[j - 1] ? 0 : 1)
      const delCost = cost[i - 1][j] + 1
      const insCost = cost[i][j - 1] + 1
      if (subCost <= delCost && subCost <= insCost) {
        cost[i][j] = subCost
        op[i][j] = 0
      } else if (delCost <= insCost) {
        cost[i][j] = delCost
        op[i][j] = 1
      } else {
        cost[i][j] = insCost
        op[i][j] = 2
      }
    }
  }

  let substitutions = 0
  let deletions = 0
  let insertions = 0
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    const code = op[i][j]
    if (i > 0 && j > 0 && code === 0) {
      if (refWords[i - 1] !== hypWords[j - 1]) {
        substitutions += 1
      }
      i -= 1
      j -= 1
    } else if (i > 0 && (j === 0 || code === 1)) {
      deletions += 1
      i -= 1
    } else {
      insertions += 1
      j -= 1
    }
  }

  return {
    wer: Number((cost[n][m] / n).toFixed(4)),
    substitutions,
    deletions,
    insertions,
    referenceWords: n,
    hypothesisWords: m
  }
}

export function computeCharacterErrorRate(reference: string, hypothesis: string): CerBreakdown {
  const refChars = Array.from(normalizeTranscriptForScoring(reference))
  const hypChars = Array.from(normalizeTranscriptForScoring(hypothesis))
  const n = refChars.length
  const m = hypChars.length
  if (n === 0) {
    return {
      cer: m === 0 ? 0 : 1,
      edits: m,
      referenceChars: 0,
      hypothesisChars: m
    }
  }

  let prev = new Uint32Array(m + 1)
  let curr = new Uint32Array(m + 1)
  for (let j = 0; j <= m; j += 1) prev[j] = j

  for (let i = 1; i <= n; i += 1) {
    curr[0] = i
    for (let j = 1; j <= m; j += 1) {
      const sub = prev[j - 1] + (refChars[i - 1] === hypChars[j - 1] ? 0 : 1)
      const del = prev[j] + 1
      const ins = curr[j - 1] + 1
      curr[j] = Math.min(sub, del, ins)
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }

  return {
    cer: Number((prev[m] / n).toFixed(4)),
    edits: prev[m],
    referenceChars: n,
    hypothesisChars: m
  }
}

export function resampleLinearPcm(
  input: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  if (srcRate === dstRate || input.length === 0) return input
  const outLen = Math.floor((input.length * dstRate) / srcRate)
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i += 1) {
    const pos = (i * srcRate) / dstRate
    const idx0 = Math.floor(pos)
    const idx1 = Math.min(input.length - 1, idx0 + 1)
    const frac = pos - idx0
    out[i] = input[idx0] * (1 - frac) + input[idx1] * frac
  }
  return out
}

export function parseWavPcm16To16kFloat32(buf: Buffer): Float32Array {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV container header.')
  }
  let offset = 12
  let sampleRate = 16000
  let channels = 1
  let bitsPerSample = 16
  let audioData: Buffer | null = null

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4)
    const chunkSize = buf.readUInt32LE(offset + 4)
    const bodyStart = offset + 8
    if (chunkId === 'fmt ') {
      channels = buf.readUInt16LE(bodyStart + 2)
      sampleRate = buf.readUInt32LE(bodyStart + 4)
      bitsPerSample = buf.readUInt16LE(bodyStart + 14)
    } else if (chunkId === 'data') {
      audioData = buf.subarray(bodyStart, Math.min(buf.length, bodyStart + chunkSize))
      break
    }
    offset = bodyStart + chunkSize + (chunkSize % 2)
  }

  if (!audioData || bitsPerSample !== 16) {
    throw new Error('Unsupported WAV PCM format (expected 16-bit PCM).')
  }
  const frameCount = Math.floor(audioData.length / (2 * channels))
  const mono = new Float32Array(frameCount)
  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0
    for (let ch = 0; ch < channels; ch += 1) {
      sum += audioData.readInt16LE((i * channels + ch) * 2) / 32768
    }
    mono[i] = sum / channels
  }
  return resampleLinearPcm(mono, sampleRate, 16000)
}
