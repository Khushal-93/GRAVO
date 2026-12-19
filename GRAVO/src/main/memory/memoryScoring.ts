import { createHash } from 'node:crypto'
import { INITIAL_MEMORY_CATEGORIES, MEMORY_MAX_CONTENT_CHARS } from '../../shared/memory'

const CATEGORY_DURABILITY: Record<string, number> = {
  personal_fact: 0.9,
  preference: 0.88,
  project: 0.85,
  instruction: 0.92,
  technical_knowledge: 0.8,
  fact: 0.78,
  event: 0.45
}

const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._:-]{12,}\b/i,
  /\b(?:MOSS_PROJECT_KEY|MOSS_PROJECT_ID|SARVAM_API_KEY|OPENAI_API_KEY)\s*[:=]/i,
  /\b(?:password|passphrase|secret\s*key|api\s*key|access\s*token|private\s*key|pin\s*code)\b/i,
  /\b(?:\d{3}-\d{2}-\d{4}|\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4})\b/
]

const TEMPORARY_CUE_PATTERN =
  /\b(today only|right now|this afternoon|tonight|currently testing|just for a moment|temporarily)\b/i

const ALLOWED_CATEGORY_SET = new Set<string>(INITIAL_MEMORY_CATEGORIES)

export function normalizeMemoryText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function computeNormalizedMemoryHash(content: string): string {
  return createHash('sha256').update(normalizeMemoryText(content)).digest('hex')
}

export function tokenizeMemoryText(text: string): string[] {
  return normalizeMemoryText(text)
    .split(' ')
    .filter((w) => w.length >= 2)
}

export function containsSensitiveCredentialOrPii(text: string): boolean {
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text))
}

export function sanitizeMemoryCategory(rawCategory: string): string {
  const normalized = rawCategory.trim().toLowerCase().replace(/\s+/g, '_')
  if (normalized === 'facts' || normalized === 'personal_facts') return 'personal_fact'
  if (normalized === 'preferences') return 'preference'
  if (normalized === 'projects') return 'project'
  if (normalized === 'instructions') return 'instruction'
  if (normalized === 'events' || normalized === 'important_events') return 'event'
  if (normalized === 'technical' || normalized === 'tech') return 'technical_knowledge'
  return ALLOWED_CATEGORY_SET.has(normalized) ? normalized : 'fact'
}

export function sanitizeCandidateContent(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MEMORY_MAX_CONTENT_CHARS)
}

export interface MemoryScoringInput {
  category: string
  content: string
  confidence: number
  isExplicitUserStatement: boolean
  isTemporary?: boolean
  repetitionCount?: number
}

export function scoreMemoryImportance(input: MemoryScoringInput): number {
  const durability = CATEGORY_DURABILITY[input.category] ?? 0.65
  const explicitBonus = input.isExplicitUserStatement ? 0.14 : 0.0
  const repetitionBonus = Math.min(0.12, Math.max(0, (input.repetitionCount ?? 0) * 0.05))
  const temporaryPenalty =
    input.isTemporary || TEMPORARY_CUE_PATTERN.test(input.content) ? 0.35 : 0.0
  const clampedConfidence = Math.max(0, Math.min(1, input.confidence))

  const rawScore =
    0.42 * durability +
    0.34 * clampedConfidence +
    0.12 * (input.content.length >= 20 ? 1 : 0.6) +
    explicitBonus +
    repetitionBonus -
    temporaryPenalty

  return Number(Math.max(0, Math.min(1, rawScore)).toFixed(3))
}
