import type { FetchLike } from '../backend/providers/ollamaProvider'
import type { MessageRecord } from '../database/types'
import {
  containsSensitiveCredentialOrPii,
  sanitizeCandidateContent,
  sanitizeMemoryCategory,
  tokenizeMemoryText
} from './memoryScoring'

export const MEMORY_EXTRACTION_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434'
export const MEMORY_EXTRACTION_MODEL = 'qwen3.5:4b'
const MEMORY_EXTRACTION_TIMEOUT_MS = 25_000

const EXTRACTION_SYSTEM_PROMPT = `You are a local privacy-first conversational memory extractor for GRAVO.
Analyze ONLY the USER statements in the conversation and extract durable, useful long-term facts, preferences, projects, instructions, or important commitments.
Respond ONLY with valid JSON matching:
{"candidates":[{"category":"personal_fact|preference|project|instruction|event|technical_knowledge","content":string,"sourceExcerpt":string,"confidence":number,"isTemporary":boolean,"isExplicitUserFact":boolean}]}

Strict Rules:
1. Extract ONLY facts explicitly stated or clearly confirmed by the USER. NEVER treat assistant claims as user facts.
2. NEVER extract casual greetings, one-off questions, jokes, transient debugging noise, or sensitive secrets (passwords, API keys, tokens, credentials).
3. Do NOT invent or extrapolate unstated details.
4. Keep "content" concise, factual, and in third-person or neutral phrasing (under 300 characters).
5. "sourceExcerpt" MUST be a short verbatim phrase from a USER message supporting the candidate.
6. If nothing is worth remembering long-term, return {"candidates":[]}.`

const EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'category',
          'content',
          'sourceExcerpt',
          'confidence',
          'isTemporary',
          'isExplicitUserFact'
        ],
        properties: {
          category: { type: 'string' },
          content: { type: 'string' },
          sourceExcerpt: { type: 'string' },
          confidence: { type: 'number' },
          isTemporary: { type: 'boolean' },
          isExplicitUserFact: { type: 'boolean' }
        }
      }
    }
  }
} as const

export interface ExtractedMemoryCandidate {
  category: string
  content: string
  sourceExcerpt: string
  confidence: number
  isTemporary: boolean
  isExplicitUserFact: boolean
}

export type ExtractionOutcome =
  | {
      ok: true
      candidates: ExtractedMemoryCandidate[]
      model: string
      httpStatus?: number
      durationMs?: number
      rawCount?: number
      rejectionReasons?: Record<string, number>
    }
  | {
      ok: false
      reason: 'unavailable' | 'timeout' | 'cancelled' | 'malformed_json' | 'error'
      message: string
      httpStatus?: number
      durationMs?: number
    }

function isGroundedInUserMessages(
  excerpt: string,
  content: string,
  userTextLower: string,
  userTokens: Set<string>
): boolean {
  const cleanExcerpt = excerpt.trim().toLowerCase()
  if (cleanExcerpt.length >= 4 && userTextLower.includes(cleanExcerpt)) {
    return true
  }
  const contentTokens = tokenizeMemoryText(content)
  if (contentTokens.length === 0) return false
  let overlap = 0
  for (const tok of contentTokens) {
    if (userTokens.has(tok)) overlap += 1
  }
  return overlap / contentTokens.length >= 0.4
}

export interface MemoryCandidateExtractor {
  extractFromMessages(
    messages: readonly MessageRecord[],
    options?: { signal?: AbortSignal; timeoutMs?: number; model?: string }
  ): Promise<ExtractionOutcome>
}

export function createMemoryCandidateExtractor(deps?: {
  endpoint?: string
  model?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}): MemoryCandidateExtractor {
  const endpoint = (deps?.endpoint ?? MEMORY_EXTRACTION_OLLAMA_ENDPOINT).replace(/\/+$/, '')
  const defaultModel = deps?.model ?? MEMORY_EXTRACTION_MODEL
  const fetchImpl: FetchLike = deps?.fetchImpl ?? fetch
  const defaultTimeoutMs = deps?.timeoutMs ?? MEMORY_EXTRACTION_TIMEOUT_MS

  return {
    async extractFromMessages(messages, options): Promise<ExtractionOutcome> {
      const userMessages = messages.filter((m) => m.role === 'user' && m.content.trim().length > 0)
      if (userMessages.length === 0) {
        return { ok: true, candidates: [], model: options?.model ?? defaultModel }
      }

      const conversationTranscript = messages
        .slice(-16)
        .map((m) =>
          m.role === 'user'
            ? `USER: ${m.content.trim()}`
            : `ASSISTANT (not user fact): ${m.content.trim().slice(0, 240)}`
        )
        .join('\n')

      const timeoutMs = options?.timeoutMs ?? defaultTimeoutMs
      const model = options?.model ?? defaultModel
      const startedAtMs = Date.now()
      const controller = new AbortController()
      const onExternalAbort = (): void => controller.abort()
      options?.signal?.addEventListener('abort', onExternalAbort, { once: true })
      const timer = setTimeout(() => controller.abort(), timeoutMs)

      try {
        const res = await fetchImpl(`${endpoint}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            think: false,
            format: EXTRACTION_JSON_SCHEMA,
            options: { temperature: 0.1 },
            messages: [
              { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
              { role: 'user', content: conversationTranscript }
            ]
          }),
          signal: controller.signal
        })

        if (!res.ok) {
          return {
            ok: false,
            reason: 'unavailable',
            httpStatus: res.status,
            durationMs: Date.now() - startedAtMs,
            message: `Local Ollama extraction endpoint returned HTTP ${res.status}.`
          }
        }

        const data = (await res.json()) as {
          message?: { content?: string }
        }
        const rawContent = data?.message?.content
        if (typeof rawContent !== 'string' || !rawContent.trim()) {
          return {
            ok: false,
            reason: 'malformed_json',
            httpStatus: res.status,
            durationMs: Date.now() - startedAtMs,
            message: 'Empty extraction response from local Ollama model.'
          }
        }

        let parsed: unknown
        try {
          parsed = JSON.parse(rawContent)
        } catch {
          return {
            ok: false,
            reason: 'malformed_json',
            httpStatus: res.status,
            durationMs: Date.now() - startedAtMs,
            message: 'Local extraction response was not valid JSON.'
          }
        }

        const rawCandidates =
          parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { candidates?: unknown }).candidates)
            ? (parsed as { candidates: unknown[] }).candidates
            : null

        if (!rawCandidates) {
          return {
            ok: false,
            reason: 'malformed_json',
            httpStatus: res.status,
            durationMs: Date.now() - startedAtMs,
            message: 'Extraction JSON missing candidates array.'
          }
        }

        const combinedUserTextLower = userMessages.map((m) => m.content.toLowerCase()).join('\n')
        const combinedUserTokens = new Set(tokenizeMemoryText(combinedUserTextLower))

        const validated: ExtractedMemoryCandidate[] = []
        const rejectionReasons: Record<string, number> = {}
        const bumpReason = (reason: string): void => {
          rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1
        }

        for (const item of rawCandidates.slice(0, 8)) {
          if (!item || typeof item !== 'object') {
            bumpReason('invalid_shape')
            continue
          }
          const obj = item as Record<string, unknown>
          if (
            typeof obj['category'] !== 'string' ||
            typeof obj['content'] !== 'string' ||
            typeof obj['sourceExcerpt'] !== 'string' ||
            typeof obj['confidence'] !== 'number' ||
            !Number.isFinite(obj['confidence'])
          ) {
            bumpReason('invalid_shape')
            continue
          }

          const content = sanitizeCandidateContent(obj['content'])
          const sourceExcerpt = obj['sourceExcerpt'].trim().slice(0, 200)
          if (content.length < 6) {
            bumpReason('empty_or_short')
            continue
          }
          if (
            containsSensitiveCredentialOrPii(content) ||
            containsSensitiveCredentialOrPii(sourceExcerpt)
          ) {
            bumpReason('sensitive_filtered')
            continue
          }
          if (
            !isGroundedInUserMessages(
              sourceExcerpt,
              content,
              combinedUserTextLower,
              combinedUserTokens
            )
          ) {
            bumpReason('ungrounded')
            continue
          }

          validated.push({
            category: sanitizeMemoryCategory(obj['category']),
            content,
            sourceExcerpt,
            confidence: Math.max(0, Math.min(1, obj['confidence'])),
            isTemporary: Boolean(obj['isTemporary']),
            isExplicitUserFact: Boolean(obj['isExplicitUserFact'])
          })
        }

        return {
          ok: true,
          candidates: validated,
          model,
          httpStatus: res.status,
          durationMs: Date.now() - startedAtMs,
          rawCount: rawCandidates.length,
          rejectionReasons
        }
      } catch (error) {
        if (options?.signal?.aborted) {
          return {
            ok: false,
            reason: 'cancelled',
            durationMs: Date.now() - startedAtMs,
            message: 'Memory extraction cancelled.'
          }
        }
        if (error instanceof Error && error.name === 'AbortError') {
          return {
            ok: false,
            reason: 'timeout',
            durationMs: Date.now() - startedAtMs,
            message: 'Local memory extraction timed out.'
          }
        }
        return {
          ok: false,
          reason: 'unavailable',
          durationMs: Date.now() - startedAtMs,
          message: 'Local Ollama service is unavailable for memory extraction.'
        }
      } finally {
        clearTimeout(timer)
        options?.signal?.removeEventListener('abort', onExternalAbort)
      }
    }
  }
}
