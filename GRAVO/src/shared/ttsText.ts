import { TTS_MAX_SENTENCE_CHARS, TTS_MAX_SENTENCES_PER_TURN, TTS_MAX_TEXT_CHARS } from './voice'

const NON_SPLITTING_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'fig',
  'no',
  'vol',
  'inc',
  'ltd',
  'corp',
  'co',
  'jan',
  'feb',
  'mar',
  'apr',
  'jun',
  'jul',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'u.s',
  'u.k'
])

// Words already handled natively by official lexicon-en-us.txt or custom-lexicon-en.txt
// that must remain whole rather than being split as CamelCase or spaced as acronyms.
const LEXICON_WHOLE_WORDS = new Set([
  'gravo',
  'electron',
  'utilityprocess',
  'typescript',
  'javascript',
  'react',
  'ollama',
  'whisper',
  'kokoro',
  'silero',
  'sherpa',
  'onnx',
  'nvidia',
  'api',
  'apis',
  'ipc',
  'gpu',
  'gpus',
  'cpu',
  'cpus',
  'tts',
  'vad',
  'stt',
  'pcm',
  'rms',
  'json',
  'wasm',
  'cmake',
  'http',
  'https',
  'url',
  'moss'
])

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen'
]

const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

export interface NormalizedSpeechTextResult {
  text: string
  truncated: boolean
}

export interface FidelitySpeechSplitResult {
  chunks: string[]
  boundedSourceText: string
  truncated: boolean
}

export function isEligibleAssistantSpeechText(
  rawText: string | null | undefined,
  options?: { isError?: boolean }
): boolean {
  if (options?.isError) {
    return false
  }
  if (typeof rawText !== 'string') {
    return false
  }
  const trimmed = rawText.trim()
  if (trimmed.length === 0) {
    return false
  }
  if (trimmed.startsWith('<SYSTEM_') || trimmed.startsWith('{"stage":')) {
    return false
  }
  return true
}

function integerBelowThousandToWords(n: number): string {
  const num = Math.floor(Math.abs(n))
  if (num < 20) {
    return ONES[num]
  }
  if (num < 100) {
    const ten = Math.floor(num / 10)
    const rem = num % 10
    return rem === 0 ? TENS[ten] : `${TENS[ten]} ${ONES[rem]}`
  }
  const hundred = Math.floor(num / 100)
  const rem = num % 100
  return rem === 0
    ? `${ONES[hundred]} hundred`
    : `${ONES[hundred]} hundred ${integerBelowThousandToWords(rem)}`
}

export function numberToEnglishWords(rawNumber: number): string {
  if (!Number.isFinite(rawNumber)) {
    return ''
  }
  if (rawNumber < 0) {
    return `minus ${numberToEnglishWords(-rawNumber)}`
  }
  const n = Math.floor(rawNumber)
  if (n === 0) return 'zero'
  if (n > 999_999_999) {
    return String(n)
      .split('')
      .map((d) => ONES[Number(d)])
      .join(' ')
  }

  const parts: string[] = []
  const millions = Math.floor(n / 1_000_000)
  const thousands = Math.floor((n % 1_000_000) / 1_000)
  const remainder = n % 1_000

  if (millions > 0) {
    parts.push(`${integerBelowThousandToWords(millions)} million`)
  }
  if (thousands > 0) {
    parts.push(`${integerBelowThousandToWords(thousands)} thousand`)
  }
  if (remainder > 0) {
    parts.push(integerBelowThousandToWords(remainder))
  }
  return parts.join(' ')
}

function formatDigitsSpoken(digitStr: string): string {
  return digitStr
    .split('')
    .map((d) => ONES[Number(d)] ?? d)
    .join(' ')
}

function ordinalSuffixToWords(numStr: string): string {
  const n = Number(numStr)
  if (!Number.isFinite(n) || n < 0) return numStr
  const mod100 = n % 100
  const mod10 = n % 10
  const exactMap: Record<number, string> = {
    1: 'first',
    2: 'second',
    3: 'third',
    5: 'fifth',
    8: 'eighth',
    9: 'ninth',
    12: 'twelfth'
  }
  if (n in exactMap) return exactMap[n]
  if (n < 20) return `${ONES[n]}th`
  const prefix = Math.floor(n / 100) > 0 ? `${numberToEnglishWords(n - mod100)} ` : ''
  if (mod100 in exactMap) return `${prefix}${exactMap[mod100]}`
  if (mod100 < 20) return `${prefix}${ONES[mod100]}th`
  const ten = Math.floor(mod100 / 10)
  if (mod10 === 0) return `${prefix}${TENS[ten].replace(/y$/, 'ieth')}`
  const unitWord = exactMap[mod10] ?? `${ONES[mod10]}th`
  return `${prefix}${TENS[ten]} ${unitWord}`
}

function endsWithProtectedToken(textBeforePeriod: string): boolean {
  const tokenMatch = textBeforePeriod.match(/([A-Za-z0-9.]+)$/)
  if (!tokenMatch) {
    return false
  }
  const token = tokenMatch[1].toLowerCase()
  if (NON_SPLITTING_ABBREVIATIONS.has(token)) {
    return true
  }
  if (/^(?:[a-z]\.){1,}[a-z]$/.test(token)) {
    return true
  }
  if (/^\d+$/.test(token) || /^v?\d+(?:\.\d+)*$/.test(token)) {
    return true
  }
  return false
}

function splitLongSpan(span: string, maxSpanChars: number): string[] {
  if (span.length <= maxSpanChars) {
    return [span]
  }
  const chunks: string[] = []
  let remaining = span.trim()

  while (remaining.length > maxSpanChars) {
    const window = remaining.slice(0, maxSpanChars + 1)
    let splitIdx = -1
    for (const sep of ['; ', ': ', ' — ', ' - ', ', ']) {
      const idx = window.lastIndexOf(sep)
      if (idx > Math.floor(maxSpanChars * 0.35) && idx > splitIdx) {
        splitIdx = idx + sep.trimEnd().length
      }
    }
    if (splitIdx <= 0) {
      splitIdx = window.lastIndexOf(' ')
    }
    if (splitIdx <= 0) {
      splitIdx = maxSpanChars
    }
    const part = remaining.slice(0, splitIdx).trim()
    if (part.length > 0) {
      chunks.push(part)
    }
    remaining = remaining.slice(splitIdx).trim()
  }

  if (remaining.length > 0) {
    chunks.push(remaining)
  }
  return chunks
}

function splitSingleBlockIntoSentences(blockText: string): string[] {
  const cleaned = blockText.replace(/\s+/g, ' ').trim()
  if (!cleaned) return []

  const out: string[] = []
  let segmentStart = 0

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (ch !== '.' && ch !== '!' && ch !== '?') {
      continue
    }

    const next = i + 1 < cleaned.length ? cleaned[i + 1] : ''
    const prev = i > 0 ? cleaned[i - 1] : ''

    if (ch === '.') {
      if (/\d/.test(prev) && /\d/.test(next)) continue
      if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) continue
      if (next === '.') continue
    }

    let endIdx = i + 1
    while (
      endIdx < cleaned.length &&
      (cleaned[endIdx] === '"' || cleaned[endIdx] === "'" || cleaned[endIdx] === ')')
    ) {
      endIdx += 1
    }

    if (endIdx < cleaned.length && !/\s/.test(cleaned[endIdx])) {
      continue
    }

    if (ch === '.') {
      const beforePeriod = cleaned.slice(segmentStart, i)
      if (endsWithProtectedToken(beforePeriod)) {
        continue
      }
    }

    const candidate = cleaned.slice(segmentStart, endIdx).trim()
    if (candidate.length > 0) {
      out.push(candidate)
    }
    segmentStart = endIdx
    while (segmentStart < cleaned.length && /\s/.test(cleaned[segmentStart])) {
      segmentStart += 1
    }
    i = segmentStart - 1
  }

  if (segmentStart < cleaned.length) {
    const tail = cleaned.slice(segmentStart).trim()
    if (tail.length > 0) {
      out.push(tail)
    }
  }
  return out
}

function splitFirstSentenceAtClause(sentence: string, targetChars: number): string[] {
  if (sentence.length <= targetChars) {
    return [sentence]
  }
  const window = sentence.slice(0, targetChars + 1)
  let splitIdx = -1
  for (const sep of ['; ', ': ', ' — ', ' - ', ', ']) {
    const idx = window.lastIndexOf(sep)
    if (idx >= 32 && idx > splitIdx) {
      splitIdx = idx + sep.trimEnd().length
    }
  }
  if (splitIdx <= 0) {
    return [sentence]
  }
  const head = sentence.slice(0, splitIdx).trim()
  const tail = sentence.slice(splitIdx).trim()
  if (head.length < 32 || tail.length < 24) {
    return [sentence]
  }
  return [head, tail]
}

/**
 * Losslessly splits raw assistant text into ordered playback chunks so concatenating
 * chunks matches the original text (modulo documented whitespace normalization).
 */
export function splitAssistantTextForSpeech(
  rawText: string,
  options?: {
    maxTurnChars?: number
    firstChunkTargetChars?: number
    targetChunkChars?: number
    minChunkChars?: number
    maxChunkChars?: number
    maxChunks?: number
  }
): FidelitySpeechSplitResult {
  const maxTurnChars = options?.maxTurnChars ?? TTS_MAX_TEXT_CHARS
  const firstChunkTargetChars = options?.firstChunkTargetChars ?? 95
  const targetChunkChars = options?.targetChunkChars ?? 120
  const minChunkChars = options?.minChunkChars ?? 50
  const maxChunkChars = options?.maxChunkChars ?? 150
  const maxChunks = options?.maxChunks ?? TTS_MAX_SENTENCES_PER_TURN

  if (!rawText || typeof rawText !== 'string') {
    return { chunks: [], boundedSourceText: '', truncated: false }
  }

  const lines = rawText
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  if (lines.length === 0) {
    return { chunks: [], boundedSourceText: '', truncated: false }
  }

  const allUnits: string[] = []
  for (const line of lines) {
    for (const s of splitSingleBlockIntoSentences(line)) {
      const initialParts =
        allUnits.length === 0 ? splitFirstSentenceAtClause(s, firstChunkTargetChars) : [s]
      for (const part of initialParts) {
        for (const bounded of splitLongSpan(part, maxChunkChars)) {
          allUnits.push(bounded)
        }
      }
    }
  }

  // Enforce bounded turn character cap without chopping inside a unit when avoidable.
  let truncated = false
  const turnUnits: string[] = []
  let accumulatedChars = 0
  for (const unit of allUnits) {
    const sep = turnUnits.length > 0 ? 1 : 0
    if (accumulatedChars + sep + unit.length > maxTurnChars) {
      if (turnUnits.length === 0) {
        const sliced = unit.slice(0, maxTurnChars)
        const lastSpace = sliced.lastIndexOf(' ')
        turnUnits.push((lastSpace > 40 ? sliced.slice(0, lastSpace) : sliced).trim())
      }
      truncated = true
      break
    }
    turnUnits.push(unit)
    accumulatedChars += sep + unit.length
  }

  // Coalesce ultra-short consecutive units while keeping Chunk 0 compact so first audio
  // begins rapidly and subsequent chunks match real-time synthesis cadence.
  const chunks: string[] = []
  let current = ''
  for (const unit of turnUnits) {
    if (!current) {
      current = unit
      continue
    }
    const mergedLen = current.length + 1 + unit.length
    const isFirstChunk = chunks.length === 0
    const activeTarget = isFirstChunk ? firstChunkTargetChars : targetChunkChars
    const shouldCoalesce =
      mergedLen <= maxChunkChars && (current.length < minChunkChars || mergedLen <= activeTarget)
    if (shouldCoalesce) {
      current = `${current} ${unit}`
    } else {
      chunks.push(current)
      current = unit
    }
  }
  if (current) {
    chunks.push(current)
  }

  if (chunks.length > maxChunks) {
    truncated = true
    chunks.length = maxChunks
  }

  const boundedSourceText = chunks.join(' ').replace(/\s+/g, ' ').trim()
  return { chunks, boundedSourceText, truncated }
}

/**
 * Formats an already-split speech chunk for Kokoro's English lexicon tokenizer:
 * converts numbers, units, versions, emails, URLs, slashes, Markdown syntax, and CamelCase
 * into pronounceable tokens so Kokoro C++ never drops words as OOV.
 * Original visible text in ChatThread remains untouched.
 */
export function formatChunkForKokoroSpeech(rawChunk: string): string {
  if (!rawChunk || typeof rawChunk !== 'string') {
    return ''
  }

  let text = rawChunk
    // Strip Markdown code fences & inline backticks without removing words inside.
    .replace(/```([a-zA-Z0-9_-]*)/g, (_m, lang: string) => (lang ? ` ${lang} code: ` : ' '))
    .replace(/`/g, '')
    // Markdown links: [label](url) -> spoken label (avoid long URL syntax interruptions).
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    // Emails: user@domain.com -> user at domain dot com
    .replace(
      /\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+)\.([A-Za-z]{2,})\b/g,
      (_m, user: string, domain: string, tld: string) =>
        `${user.replace(/\./g, ' dot ')} at ${domain.replace(/\./g, ' dot ')} dot ${tld}`
    )
    // Bare URLs: https://a.b/c/d -> https a dot b slash c slash d
    .replace(
      /\b(https?):\/\/([A-Za-z0-9.-]+)([^\s]*)/gi,
      (_m, proto: string, host: string, rest: string) => {
        const cleanRest = rest
          .replace(/[.,;!?)]+$/, '')
          .split('/')
          .filter(Boolean)
          .join(' slash ')
        return `${proto.toLowerCase()} ${host.replace(/\./g, ' dot ')}${cleanRest ? ` slash ${cleanRest}` : ''}`
      }
    )
    // Strip Markdown heading/blockquote/bullet markers.
    .replace(/^\s{0,3}(?:#{1,6}|>+)\s+/gm, '')
    .replace(/(?:^|\s)[-*+]\s+/g, ', ')
    .replace(/(\*\*|__|\*|~~)/g, '')

  // Domain names / file extensions (e.g. index.ts, example.com -> spoken dot separation).
  text = text.replace(
    /\b([A-Za-z][A-Za-z0-9_-]*)\.(com|org|net|io|ai|dev|js|ts|tsx|mjs|onnx|wav|txt|json|md)\b/gi,
    (_m, name: string, ext: string) => `${name} dot ${ext}`
  )

  // Slashes between tokens (e.g. Moss/Ollama, src/main -> "Moss slash Ollama").
  text = text.replace(/([A-Za-z0-9])\s*\/\s*([A-Za-z0-9])/g, '$1 slash $2')

  // Underscores -> spaces so identifier words resolve individually.
  text = text.replace(/([A-Za-z0-9])_([A-Za-z0-9])/g, '$1 $2')

  // Units attached to numbers before number expansion.
  text = text
    .replace(/(\d+(?:\.\d+)?)\s*kHz\b/gi, '$1 kilohertz')
    .replace(/(\d+(?:\.\d+)?)\s*MHz\b/gi, '$1 megahertz')
    .replace(/(\d+(?:\.\d+)?)\s*GHz\b/gi, '$1 gigahertz')
    .replace(/(\d+(?:\.\d+)?)\s*Hz\b/gi, '$1 hertz')
    .replace(/(\d+(?:\.\d+)?)\s*ms\b/g, '$1 milliseconds')
    .replace(/(\d+(?:\.\d+)?)\s*GB\b/g, '$1 gigabytes')
    .replace(/(\d+(?:\.\d+)?)\s*MB\b/g, '$1 megabytes')
    .replace(/(\d+(?:\.\d+)?)\s*KB\b/g, '$1 kilobytes')
    .replace(/(-?\d+(?:\.\d+)?)\s*dB\b/gi, '$1 decibels')
    .replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/=/g, ' equals ')

  // Semantic versions like v2.0.4 or 4D.1
  text = text.replace(/\bv(\d+(?:\.\d+)+)\b/gi, (_m, ver: string) => {
    const parts = ver.split('.').map((p) => numberToEnglishWords(Number(p)))
    return `version ${parts.join(' point ')}`
  })
  text = text.replace(/\b(\d+\.\d+(?:\.\d+)+)\b/g, (ver: string) =>
    ver
      .split('.')
      .map((p) => numberToEnglishWords(Number(p)))
      .join(' point ')
  )

  // Ordinals (1st, 2nd, 3rd, 44th).
  text = text.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_m, digits: string) =>
    ordinalSuffixToWords(digits)
  )

  // Decimals (3.14 -> three point one four) & negative/comma integers.
  text = text.replace(/-?\d[\d,]*(?:\.\d+)?/g, (numToken: string) => {
    const isNeg = numToken.startsWith('-')
    const unsigned = (isNeg ? numToken.slice(1) : numToken).replace(/,/g, '')
    if (unsigned.includes('.')) {
      const [intPart, fracPart] = unsigned.split('.')
      const intWords = numberToEnglishWords(Number(intPart || '0'))
      const fracWords = formatDigitsSpoken(fracPart)
      return `${isNeg ? 'minus ' : ''}${intWords} point ${fracWords}`
    }
    const parsed = Number(unsigned)
    if (!Number.isFinite(parsed)) return numToken
    return `${isNeg ? 'minus ' : ''}${numberToEnglishWords(parsed)}`
  })

  // Separate alphanumeric combinations (e.g. Phase4D -> Phase 4 D, int8 -> int 8, Float32 -> Float 32)
  // while leaving already expanded words intact.
  text = text.replace(/([A-Za-z])(\d)/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')

  // Expand any remaining numbers formed from alphanumeric splits (e.g. "float 32" -> "float thirty two").
  text = text.replace(/\b\d+\b/g, (d) => numberToEnglishWords(Number(d)))

  // Split CamelCase identifiers (e.g. VoiceSessionManager -> Voice Session Manager),
  // preserving known whole custom-lexicon terms like UtilityProcess & TypeScript.
  text = text.replace(/\b[A-Za-z][A-Za-z0-9]*(?:'s)?\b/g, (word: string) => {
    const lower = word.toLowerCase()
    if (LEXICON_WHOLE_WORDS.has(lower)) {
      return word
    }
    // Leave standard all-lowercase/regular words intact; split internal transitions like voiceOrb / ChatThread.
    const splitCamel = word
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    if (splitCamel !== word) {
      return splitCamel
    }
    // Spell unknown pure-uppercase short acronyms (2..5 chars, e.g. RTX, SDK, CLI, USB)
    // so Kokoro uses single-letter dictionary entries instead of dropping them as OOV.
    if (/^[A-Z]{2,5}$/.test(word)) {
      return word.split('').join(' ')
    }
    return word
  })

  return text.replace(/\s+/g, ' ').trim()
}

export function normalizeTextForSpeech(
  rawText: string,
  maxChars = TTS_MAX_TEXT_CHARS
): NormalizedSpeechTextResult {
  const { boundedSourceText, truncated } = splitAssistantTextForSpeech(rawText, {
    maxTurnChars: maxChars
  })
  return {
    text: formatChunkForKokoroSpeech(boundedSourceText),
    truncated
  }
}

export function splitTextIntoSpeechSentences(
  inputText: string,
  options?: {
    maxSentenceChars?: number
    maxSentences?: number
  }
): string[] {
  const { chunks } = splitAssistantTextForSpeech(inputText, {
    maxChunkChars: options?.maxSentenceChars ?? TTS_MAX_SENTENCE_CHARS,
    maxChunks: options?.maxSentences ?? TTS_MAX_SENTENCES_PER_TURN
  })
  return chunks
}
