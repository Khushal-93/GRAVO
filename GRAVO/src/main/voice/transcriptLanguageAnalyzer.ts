import type { TranscriptLanguageCategory } from '../../shared/transcriptCorrection'

export type ProtectedEntityKind =
  | 'url'
  | 'email'
  | 'path'
  | 'command'
  | 'code_identifier'
  | 'currency'
  | 'date_time'
  | 'version'
  | 'number'
  | 'product_name'

export interface ProtectedEntity {
  kind: ProtectedEntityKind
  value: string
  start: number
  end: number
}

export interface LanguageAnalysisResult {
  language: TranscriptLanguageCategory
  hasDevanagari: boolean
  hasLatin: boolean
  latinWordCount: number
  devanagariWordCount: number
  hinglishMarkerHits: number
  hindiMarkerHits: number
  marathiMarkerHits: number
}

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/
const MARATHI_DISTINCTIVE_CHAR_RE = /\u0933|\u0945|\u0949/ // ळ, ॅ, ॉ
const LETTER_RE = /\p{L}/u

const MARATHI_MARKERS = new Set([
  'आहे',
  'आहेत',
  'नाही',
  'कृपया',
  'स्थिती',
  'माहिती',
  'तुम्ही',
  'तुमचा',
  'तुमची',
  'तुमचे',
  'माझा',
  'माझी',
  'माझे',
  'मी',
  'करा',
  'सांगा',
  'दाखवा',
  'बघा',
  'चालवा',
  'उघडा',
  'तपासा',
  'तपासणी',
  'आणि',
  'किंवा',
  'कसे',
  'काय',
  'कुठे',
  'आजची',
  'आजचा',
  'आजचे',
  'मायक्रोफोन',
  'प्रणाली',
  'येथे'
])

const HINDI_MARKERS = new Set([
  'है',
  'हैं',
  'हूँ',
  'नहीं',
  'बताइए',
  'बताओ',
  'बताएं',
  'दिखाइए',
  'दिखाओ',
  'कीजिए',
  'करो',
  'करें',
  'करके',
  'और',
  'क्या',
  'कैसे',
  'कहाँ',
  'कब',
  'मैं',
  'मेरा',
  'मेरी',
  'मेरे',
  'आपका',
  'आपकी',
  'हमारा',
  'आज',
  'का',
  'की',
  'के',
  'को',
  'से',
  'में',
  'पर',
  'यह',
  'वह',
  'भाई',
  'नमस्ते',
  'सक्रिय',
  'मॉडल्स',
  'जानकारी',
  'स्टेटस'
])

// Unambiguous Romanized Hinglish discourse/function tokens (excludes common English words like "me", "to", "se", "on").
const ROMANIZED_HINGLISH_MARKERS = new Set([
  'hai',
  'hain',
  'nahi',
  'nahin',
  'karo',
  'karke',
  'karein',
  'batao',
  'bataiye',
  'dikhao',
  'dikhaiye',
  'chalao',
  'kholo',
  'aur',
  'kya',
  'kaise',
  'kahan',
  'kyu',
  'kyunki',
  'bhai',
  'yaar',
  'abhi',
  'accha',
  'theek',
  'mera',
  'meri',
  'tera',
  'hamara',
  'tumhara',
  'samjho',
  'chalu',
  'kuch',
  'sab',
  'yahan',
  'wahan',
  'kal',
  'aaj',
  'namaste',
  'namaskar',
  'dhanyawad',
  'shukriya',
  'aap',
  'tum'
])

/**
 * Classifies spoken transcript language while preserving the speaker's script choice
 * and avoiding false English classification when English technical nouns appear in Hindi/Marathi.
 */
export function analyzeTranscriptLanguage(text: string): LanguageAnalysisResult {
  const trimmed = text.trim()
  if (!trimmed || !LETTER_RE.test(trimmed)) {
    return {
      language: 'unknown',
      hasDevanagari: false,
      hasLatin: false,
      latinWordCount: 0,
      devanagariWordCount: 0,
      hinglishMarkerHits: 0,
      hindiMarkerHits: 0,
      marathiMarkerHits: 0
    }
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean)
  let latinWordCount = 0
  let devanagariWordCount = 0
  let hinglishMarkerHits = 0
  let hindiMarkerHits = 0
  let marathiMarkerHits = 0
  let hasMarathiChar = false

  for (const rawTok of tokens) {
    const cleanDev = rawTok.replace(/[^\u0900-\u097F]/g, '')
    const cleanLat = rawTok.replace(/[^A-Za-z]/g, '').toLowerCase()
    if (cleanDev.length > 0) {
      devanagariWordCount += 1
      if (MARATHI_DISTINCTIVE_CHAR_RE.test(cleanDev)) {
        hasMarathiChar = true
      }
      if (MARATHI_MARKERS.has(cleanDev)) {
        marathiMarkerHits += 1
      }
      if (HINDI_MARKERS.has(cleanDev)) {
        hindiMarkerHits += 1
      }
    } else if (cleanLat.length > 0) {
      latinWordCount += 1
      if (ROMANIZED_HINGLISH_MARKERS.has(cleanLat)) {
        hinglishMarkerHits += 1
      }
    }
  }

  const hasDevanagari = DEVANAGARI_CHAR_RE.test(trimmed)
  const hasLatin = latinWordCount > 0

  if (hasDevanagari) {
    // Pure Devanagari or Devanagari carrying English technical terms: distinguish hi / mr vs balanced code-mix.
    const totalWords = Math.max(1, devanagariWordCount + latinWordCount)
    const latinShare = latinWordCount / totalWords
    const isStrongHinglishMix =
      hinglishMarkerHits > 0 ||
      (latinWordCount >= 3 && latinShare >= 0.32 && devanagariWordCount >= 2)

    if (isStrongHinglishMix) {
      return {
        language: 'hinglish',
        hasDevanagari,
        hasLatin,
        latinWordCount,
        devanagariWordCount,
        hinglishMarkerHits,
        hindiMarkerHits,
        marathiMarkerHits
      }
    }

    if (
      marathiMarkerHits > hindiMarkerHits ||
      (hasMarathiChar && marathiMarkerHits >= hindiMarkerHits)
    ) {
      return {
        language: 'mr',
        hasDevanagari,
        hasLatin,
        latinWordCount,
        devanagariWordCount,
        hinglishMarkerHits,
        hindiMarkerHits,
        marathiMarkerHits
      }
    }

    return {
      language: 'hi',
      hasDevanagari,
      hasLatin,
      latinWordCount,
      devanagariWordCount,
      hinglishMarkerHits,
      hindiMarkerHits,
      marathiMarkerHits
    }
  }

  if (hasLatin) {
    if (hinglishMarkerHits >= 1) {
      return {
        language: 'hinglish',
        hasDevanagari,
        hasLatin,
        latinWordCount,
        devanagariWordCount,
        hinglishMarkerHits,
        hindiMarkerHits,
        marathiMarkerHits
      }
    }
    return {
      language: 'en',
      hasDevanagari,
      hasLatin,
      latinWordCount,
      devanagariWordCount,
      hinglishMarkerHits,
      hindiMarkerHits,
      marathiMarkerHits
    }
  }

  return {
    language: 'unknown',
    hasDevanagari,
    hasLatin,
    latinWordCount,
    devanagariWordCount,
    hinglishMarkerHits,
    hindiMarkerHits,
    marathiMarkerHits
  }
}

const ENTITY_PATTERNS: ReadonlyArray<{ kind: ProtectedEntityKind; pattern: RegExp }> = [
  { kind: 'url', pattern: /\b(?:https?:\/\/|www\.)[^\s<>"{}|\\^`[\]]+/gi },
  { kind: 'email', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  {
    kind: 'path',
    pattern:
      /(?:[A-Za-z]:\\[^\s,;"']+|\.\.?\/[A-Za-z0-9_.\-/]+|\b(?:src|out|docs|tests|scripts|resources)\/[A-Za-z0-9_.\-/]+)/g
  },
  {
    kind: 'command',
    pattern: /\b(?:pnpm|npm|npx|git|node|electron|ollama)\s+[a-z0-9:._/-]+(?:\s+--?[a-z0-9-]+)*/g
  },
  {
    kind: 'code_identifier',
    pattern:
      /\b(?:window\.[A-Za-z0-9_.]+|[a-z][a-zA-Z0-9]*_[a-zA-Z0-9_]+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z]+[A-Z][A-Za-z0-9]+)\b/g
  },
  {
    kind: 'currency',
    pattern: /(?:₹|\$|€|£|Rs\.?\s?|INR\s?)\d+(?:,\d{3})*(?:\.\d+)?/gi
  },
  {
    kind: 'date_time',
    pattern: /\b(?:\d{1,4}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}:\d{2}(?:\s?(?:AM|PM|am|pm))?)\b/g
  },
  {
    kind: 'version',
    pattern: /\b(?:[a-z0-9-]+:[a-z0-9._-]+|v\d+(?:\.\d+){1,2}|\d+\.\d+\.\d+|\d+M)\b/gi
  },
  {
    kind: 'number',
    pattern: /\b\d+(?:\.\d+)?%?/g
  },
  {
    kind: 'product_name',
    pattern:
      /\b(?:GRAVO|TypeScript|JavaScript|Node\.js|sherpa-onnx|NVIDIA|ONNX|Ollama|Whisper|Kokoro|Silero|Sarvam|Electron|React|Moss|GPU|CPU|IPC|PCM|VAD|STT|TTS)\b/g
  }
]

function overlapsAny(start: number, end: number, spans: readonly ProtectedEntity[]): boolean {
  for (const s of spans) {
    if (start < s.end && end > s.start) {
      return true
    }
  }
  return false
}

/**
 * Extracts protected spans (URLs, emails, paths, commands, code identifiers, numbers, versions,
 * dates/times, currencies, and already-canonical technical names) that must remain intact.
 */
export function extractProtectedEntities(text: string): ProtectedEntity[] {
  const found: ProtectedEntity[] = []
  for (const { kind, pattern } of ENTITY_PATTERNS) {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null = pattern.exec(text)
    while (match !== null) {
      const rawValue = match[0]
      const value =
        kind === 'url' || kind === 'path' ? rawValue.replace(/[.,!?;:)'"]+$/, '') : rawValue
      const start = match.index
      const end = start + value.length
      if (value.length > 0 && !overlapsAny(start, end, found)) {
        found.push({ kind, value, start, end })
      }
      match = pattern.exec(text)
    }
  }
  found.sort((a, b) => a.start - b.start)
  return found
}
