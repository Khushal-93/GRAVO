import type { TranscriptLanguageCategory } from '../../shared/transcriptCorrection'
import { computeCharacterErrorRate, normalizeTranscriptForScoring } from './benchmarkEngine'
import { extractProtectedEntities, type ProtectedEntity } from './transcriptLanguageAnalyzer'

export interface LlmInvocationDecision {
  invoke: boolean
  reason: string
}

export interface CorrectionValidationOutcome {
  valid: boolean
  acceptedTranscript: string
  warnings: string[]
}

const SIMPLE_CLEAN_ENGLISH_ALLOWLIST_RE =
  /^(?:check|show|open|close|stop|start|clear|list|what|how|why|when|where|can|could|please|hello|hi|hey|yes|no|thanks|thank)\b/i

// Suspected speech recognition artifacts that merit contextual local LLM review.
const SUSPECTED_ASR_NOISE_RE =
  /\b(?:(?:[a-z]\s+){2,}[a-z]|([a-z]{2,})\s+\1|grav|olama|elektron|typescrip|javascrip|whispr|kokro|silaro|sarwam|see hero|co co|pie pc|no js|node js|o lama)\b/i

const NON_MUTABLE_ENTITY_KINDS = new Set([
  'url',
  'email',
  'path',
  'command',
  'code_identifier',
  'currency',
  'date_time',
  'version',
  'number'
])

const ASSISTANT_REPLY_LEAK_RE =
  /^(?:sure[,!.]|certainly[,!.]|here is|here's|i cannot|i can't|i am an ai|as an ai|corrected transcript:|note:)/i

const DEVANAGARI_RE = /[\u0900-\u097F]/

/**
 * Selective invocation policy: skips Qwen on trivial clean sentences to avoid latency tax,
 * invoking it only when phonetic artifacts, multilingual/code-switched complexity, or long
 * context justifies a semantic pass.
 */
export function shouldInvokeLocalLlm(input: {
  rawTranscript: string
  workingTranscript: string
  language: TranscriptLanguageCategory
  appliedDeterministicCount: number
  useLocalLlm: boolean
  forceLlm?: boolean
}): LlmInvocationDecision {
  if (!input.useLocalLlm) {
    return { invoke: false, reason: 'local_llm_disabled' }
  }
  if (input.language === 'unknown') {
    return { invoke: false, reason: 'unknown_or_non_verbal_input' }
  }
  if (input.forceLlm) {
    return { invoke: true, reason: 'explicit_evaluation_override' }
  }

  const text = input.workingTranscript.trim()
  const words = text.split(/\s+/).filter(Boolean)

  if (words.length <= 2 && input.language === 'en' && !SUSPECTED_ASR_NOISE_RE.test(text)) {
    return { invoke: false, reason: 'short_clean_utterance' }
  }

  if (SUSPECTED_ASR_NOISE_RE.test(text)) {
    return { invoke: true, reason: 'suspected_phonetic_noise' }
  }

  if (input.language === 'hinglish' || input.language === 'hi' || input.language === 'mr') {
    return { invoke: true, reason: `multilingual_${input.language}_contextual_check` }
  }

  if (words.length <= 6 && SIMPLE_CLEAN_ENGLISH_ALLOWLIST_RE.test(text)) {
    return { invoke: false, reason: 'simple_clean_english_command' }
  }

  if (words.length >= 7) {
    return { invoke: true, reason: 'long_english_contextual_check' }
  }

  return { invoke: false, reason: 'deterministic_sufficient' }
}

/**
 * Runtime safety gate ensuring an LLM candidate preserves protected entities, original script,
 * and semantic length bounds rather than answering, translating, or hallucinating.
 */
export function validateCorrectedTranscript(input: {
  rawTranscript: string
  workingTranscript: string
  candidateTranscript: string
  language: TranscriptLanguageCategory
  protectedEntities: readonly ProtectedEntity[]
}): CorrectionValidationOutcome {
  const candidate = input.candidateTranscript.replace(/\s+/g, ' ').trim()
  const fallback = input.workingTranscript.replace(/\s+/g, ' ').trim()
  const raw = input.rawTranscript.replace(/\s+/g, ' ').trim()
  const warnings: string[] = []

  if (!candidate || !/\p{L}|\p{N}/u.test(candidate)) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected empty or punctuation-only correction output.']
    }
  }

  if (ASSISTANT_REPLY_LEAK_RE.test(candidate) && !ASSISTANT_REPLY_LEAK_RE.test(raw)) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected correction that resembled an assistant reply or refusal.']
    }
  }

  // Script fidelity guard: never translate Devanagari -> English, never convert Romanized -> Devanagari,
  // and never transliterate existing Latin words inside mixed Devanagari+Latin speech into Devanagari.
  const rawHasDev = DEVANAGARI_RE.test(raw)
  const candHasDev = DEVANAGARI_RE.test(candidate)
  if (rawHasDev && !candHasDev) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected correction that stripped Devanagari script (possible translation).']
    }
  }
  if (!rawHasDev && candHasDev) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected correction that converted Romanized speech into Devanagari.']
    }
  }

  const countLatinWords = (s: string): number =>
    s
      .split(/\s+/)
      .filter((tok) => /^[A-Za-z][A-Za-z0-9._'-]*$/.test(tok.replace(/[.,!?;:)'"]+$/, ''))).length
  const baseLatinWords = countLatinWords(fallback)
  const candLatinWords = countLatinWords(candidate)
  if (rawHasDev && baseLatinWords > 0 && candLatinWords < baseLatinWords) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected correction that transliterated Latin/English words into Devanagari.']
    }
  }

  // Conservative punctuation-only guard: never alter punctuation on valid text purely for polish.
  if (
    candidate !== fallback &&
    normalizeTranscriptForScoring(candidate) === normalizeTranscriptForScoring(fallback)
  ) {
    return {
      valid: true,
      acceptedTranscript: fallback,
      warnings: ['Preserved original punctuation; skipped punctuation-only LLM re-styling.']
    }
  }

  // Reject unmatched or newly added wrapping quotation marks.
  if (
    (/^["']/.test(candidate) && !/^["']/.test(fallback)) ||
    (/["']$/.test(candidate) && !/["']$/.test(fallback))
  ) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected extraneous quotation marks added by model.']
    }
  }

  // Protected entities extracted from raw must remain preserved verbatim.
  const lowerCand = candidate.toLowerCase()
  const rawEntities =
    input.protectedEntities.length > 0 ? input.protectedEntities : extractProtectedEntities(raw)
  for (const entity of rawEntities) {
    if (!NON_MUTABLE_ENTITY_KINDS.has(entity.kind)) continue
    if (!lowerCand.includes(entity.value.toLowerCase())) {
      return {
        valid: false,
        acceptedTranscript: fallback,
        warnings: [`Rejected correction that dropped or altered protected ${entity.kind}.`]
      }
    }
  }

  // Conservative length & edit-distance guard to prevent summarization or hallucinated additions.
  const baseWords = fallback.split(/\s+/).filter(Boolean).length
  const candWords = candidate.split(/\s+/).filter(Boolean).length
  const maxAllowedWords = Math.max(baseWords + 3, Math.ceil(baseWords * 1.45))
  const minAllowedWords = Math.max(1, Math.floor(baseWords * 0.5))

  if (candWords > maxAllowedWords || candWords < minAllowedWords) {
    return {
      valid: false,
      acceptedTranscript: fallback,
      warnings: ['Rejected correction due to excessive word additions or omissions.']
    }
  }

  if (fallback.length >= 12) {
    const cer = computeCharacterErrorRate(fallback, candidate).cer
    if (cer > 0.3) {
      return {
        valid: false,
        acceptedTranscript: fallback,
        warnings: ['Rejected correction due to excessive character divergence from source.']
      }
    }
  }

  if (candidate === fallback) {
    return { valid: true, acceptedTranscript: fallback, warnings }
  }

  return {
    valid: true,
    acceptedTranscript: candidate,
    warnings
  }
}
