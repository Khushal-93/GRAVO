import {
  DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
  DEFAULT_TRANSCRIPT_CORRECTION_SETTINGS,
  TRANSCRIPT_CORRECTION_MAX_INPUT_CHARS,
  TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS,
  TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS,
  TRANSCRIPT_CORRECTION_OLLAMA_ENDPOINT,
  type TranscriptCorrectionDiagnosticSummary,
  type TranscriptCorrectionResult,
  type TranscriptCorrectionRuntimeStatus,
  type TranscriptCorrectionSettings
} from '../../shared/transcriptCorrection'
import type { AppLogger } from '../backend/logger'
import type { FetchLike } from '../backend/providers/ollamaProvider'
import {
  createOllamaCorrectionAdapter,
  type OllamaCorrectionAdapter
} from './ollamaCorrectionAdapter'
import {
  createDeterministicCorrector,
  type DeterministicCorrector,
  type DeterministicVocabularyRule
} from './transcriptDeterministicCorrector'
import { analyzeTranscriptLanguage, extractProtectedEntities } from './transcriptLanguageAnalyzer'
import { shouldInvokeLocalLlm, validateCorrectedTranscript } from './transcriptValidation'

export interface CorrectTranscriptOptions {
  signal?: AbortSignal
  sessionId?: string
  forceLlm?: boolean
}

export interface TranscriptCorrectionService {
  correctTranscript(
    rawTranscript: string,
    options?: CorrectTranscriptOptions
  ): Promise<TranscriptCorrectionResult>
  getSettings(): TranscriptCorrectionSettings
  updateSettings(
    patch: Partial<TranscriptCorrectionSettings>
  ): Promise<TranscriptCorrectionRuntimeStatus>
  getStatus(refreshAvailability?: boolean): Promise<TranscriptCorrectionRuntimeStatus>
}

export function createTranscriptCorrectionService(deps: {
  logger: AppLogger
  ollamaFetch?: FetchLike
  ollamaAdapter?: OllamaCorrectionAdapter
  deterministicCorrector?: DeterministicCorrector
  extraRules?: readonly DeterministicVocabularyRule[]
  initialSettings?: Partial<TranscriptCorrectionSettings>
  nowMs?: () => number
}): TranscriptCorrectionService {
  const nowMs = deps.nowMs ?? (() => Date.now())
  const ollamaAdapter =
    deps.ollamaAdapter ??
    createOllamaCorrectionAdapter({
      baseUrl: TRANSCRIPT_CORRECTION_OLLAMA_ENDPOINT,
      fetchImpl: deps.ollamaFetch
    })
  const deterministicCorrector =
    deps.deterministicCorrector ?? createDeterministicCorrector({ extraRules: deps.extraRules })

  let settings: TranscriptCorrectionSettings = {
    ...DEFAULT_TRANSCRIPT_CORRECTION_SETTINGS,
    ...deps.initialSettings
  }

  let ollamaReachable = false
  let modelAvailable = false
  let availableModels: string[] = []
  let lastAvailabilityMessage = 'Checking local Ollama correction runtime.'
  let lastCheckAtMs = 0
  let lastDiagnostic: TranscriptCorrectionDiagnosticSummary | null = null

  async function refreshRuntimeAvailability(force = false): Promise<void> {
    const tNow = nowMs()
    if (!force && lastCheckAtMs > 0 && tNow - lastCheckAtMs < 10_000) {
      return
    }
    const check = await ollamaAdapter.checkAvailability(settings.model)
    lastCheckAtMs = nowMs()
    ollamaReachable = check.reachable
    modelAvailable = check.modelAvailable
    availableModels = check.availableModels
    lastAvailabilityMessage = check.reachable
      ? check.modelAvailable
        ? `Local Ollama ready (${settings.model})`
        : (check.reason ?? `Model ${settings.model} not installed; deterministic mode active`)
      : (check.reason ?? 'Local Ollama unavailable; deterministic mode active')
  }

  function recordDiagnostic(summary: TranscriptCorrectionDiagnosticSummary, sid?: string): void {
    lastDiagnostic = summary
    deps.logger.info('voice', 'Transcript correction completed', {
      stage: 'transcript_correction',
      ...(sid ? { sid: sid.slice(0, 8) } : {}),
      correctionMethod: summary.method,
      language: summary.language,
      correctionApplied: summary.correctionApplied,
      durationMs: summary.durationMs,
      warningsCount: summary.warningsCount,
      ...(summary.fallbackReason ? { fallbackReason: summary.fallbackReason } : {})
    })
  }

  return {
    getSettings(): TranscriptCorrectionSettings {
      return { ...settings }
    },

    async updateSettings(
      patch: Partial<TranscriptCorrectionSettings>
    ): Promise<TranscriptCorrectionRuntimeStatus> {
      const nextTimeout =
        typeof patch.timeoutMs === 'number' && Number.isInteger(patch.timeoutMs)
          ? Math.max(
              TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS,
              Math.min(TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS, patch.timeoutMs)
            )
          : settings.timeoutMs

      settings = {
        ...settings,
        ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
        ...(typeof patch.useLocalLlm === 'boolean' ? { useLocalLlm: patch.useLocalLlm } : {}),
        ...(typeof patch.model === 'string' && patch.model.trim().length > 0
          ? { model: patch.model.trim() }
          : {}),
        timeoutMs: nextTimeout
      }
      await refreshRuntimeAvailability(true)
      return this.getStatus(false)
    },

    async getStatus(refreshAvailability = true): Promise<TranscriptCorrectionRuntimeStatus> {
      if (refreshAvailability) {
        await refreshRuntimeAvailability(false)
      }
      return {
        settings: { ...settings },
        ollamaReachable,
        modelAvailable,
        availableModels: [...availableModels],
        localEndpoint: TRANSCRIPT_CORRECTION_OLLAMA_ENDPOINT,
        statusMessage: settings.enabled
          ? lastAvailabilityMessage
          : 'Transcript correction disabled (pass-through)',
        lastDiagnostic: lastDiagnostic ? { ...lastDiagnostic } : null
      }
    },

    async correctTranscript(
      rawInput: string,
      options?: CorrectTranscriptOptions
    ): Promise<TranscriptCorrectionResult> {
      const tStart = nowMs()
      const boundedRaw =
        typeof rawInput === 'string' ? rawInput.slice(0, TRANSCRIPT_CORRECTION_MAX_INPUT_CHARS) : ''
      const trimmedRaw = boundedRaw.trim()

      // Step 2: Reject empty, whitespace, or punctuation-only input safely without calling LLM.
      if (!trimmedRaw || !/[\p{L}\p{N}]/u.test(trimmedRaw)) {
        const lang = analyzeTranscriptLanguage(trimmedRaw).language
        recordDiagnostic(
          {
            method: 'none',
            durationMs: Math.max(0, nowMs() - tStart),
            language: lang,
            correctionApplied: false,
            fallbackReason: 'empty_or_non_lexical',
            warningsCount: 0
          },
          options?.sessionId
        )
        return {
          rawTranscript: boundedRaw,
          correctedTranscript: trimmedRaw,
          finalTranscript: trimmedRaw,
          language: lang,
          correctionApplied: false,
          correctionMethod: 'none',
          confidence: 'low',
          warnings: trimmedRaw ? ['Input contained no lexical characters.'] : ['Empty transcript.']
        }
      }

      // Step 4: Detect language category.
      const langAnalysis = analyzeTranscriptLanguage(trimmedRaw)
      const language = langAnalysis.language

      if (!settings.enabled) {
        recordDiagnostic(
          {
            method: 'none',
            durationMs: Math.max(0, nowMs() - tStart),
            language,
            correctionApplied: false,
            fallbackReason: 'disabled',
            warningsCount: 0
          },
          options?.sessionId
        )
        return {
          rawTranscript: boundedRaw,
          correctedTranscript: trimmedRaw,
          finalTranscript: trimmedRaw,
          language,
          correctionApplied: false,
          correctionMethod: 'none',
          confidence: 'medium',
          warnings: []
        }
      }

      // Step 5 & 6: Extract protected entities & apply safe deterministic vocabulary rules.
      const rawProtectedEntities = extractProtectedEntities(trimmedRaw)
      const deterministic = deterministicCorrector.correct(trimmedRaw)
      const workingText = deterministic.correctedText
      const deterministicChanged = workingText !== trimmedRaw
      const warnings: string[] = []

      // Step 7: Policy check whether local Qwen contextual correction is needed.
      const llmDecision = shouldInvokeLocalLlm({
        rawTranscript: trimmedRaw,
        workingTranscript: workingText,
        language,
        appliedDeterministicCount: deterministic.appliedFixes.length,
        useLocalLlm: settings.useLocalLlm,
        forceLlm: options?.forceLlm
      })

      if (!llmDecision.invoke || options?.signal?.aborted) {
        const method = deterministicChanged ? 'deterministic' : 'none'
        const fallbackReason = options?.signal?.aborted ? 'aborted' : llmDecision.reason
        recordDiagnostic(
          {
            method,
            durationMs: Math.max(0, nowMs() - tStart),
            language,
            correctionApplied: deterministicChanged,
            fallbackReason,
            warningsCount: warnings.length
          },
          options?.sessionId
        )
        return {
          rawTranscript: boundedRaw,
          correctedTranscript: workingText,
          finalTranscript: workingText,
          language,
          correctionApplied: deterministicChanged,
          correctionMethod: method,
          confidence: deterministicChanged ? 'high' : 'medium',
          warnings
        }
      }

      // Step 8: Invoke local Ollama (127.0.0.1:11434) strictly; never fall back to cloud.
      const llmOutcome = await ollamaAdapter.correctTranscript({
        transcript: workingText,
        language,
        protectedEntities: rawProtectedEntities,
        model: settings.model || DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
        timeoutMs: settings.timeoutMs,
        signal: options?.signal
      })

      if (!llmOutcome.ok) {
        if (llmOutcome.reason === 'unavailable' || llmOutcome.reason === 'model_missing') {
          ollamaReachable = llmOutcome.reason !== 'unavailable'
          modelAvailable = false
          lastAvailabilityMessage = llmOutcome.message
          lastCheckAtMs = nowMs()
        }
        warnings.push(llmOutcome.message)
        const method = deterministicChanged ? 'deterministic' : 'none'
        recordDiagnostic(
          {
            method,
            durationMs: Math.max(0, nowMs() - tStart),
            language,
            correctionApplied: deterministicChanged,
            fallbackReason: llmOutcome.reason,
            warningsCount: warnings.length
          },
          options?.sessionId
        )
        return {
          rawTranscript: boundedRaw,
          correctedTranscript: workingText,
          finalTranscript: workingText,
          language,
          correctionApplied: deterministicChanged,
          correctionMethod: method,
          confidence: deterministicChanged ? 'medium' : 'low',
          warnings
        }
      }

      ollamaReachable = true
      modelAvailable = true
      lastAvailabilityMessage = `Local Ollama ready (${llmOutcome.model})`
      lastCheckAtMs = nowMs()

      // Step 9: Validate LLM output against immutable source & protected entities.
      const validation = validateCorrectedTranscript({
        rawTranscript: trimmedRaw,
        workingTranscript: workingText,
        candidateTranscript: llmOutcome.correctedTranscript,
        language,
        protectedEntities: rawProtectedEntities
      })
      warnings.push(...validation.warnings)

      if (!validation.valid) {
        const method = deterministicChanged ? 'deterministic' : 'none'
        recordDiagnostic(
          {
            method,
            durationMs: Math.max(0, nowMs() - tStart),
            language,
            correctionApplied: deterministicChanged,
            fallbackReason: 'validation_rejected',
            warningsCount: warnings.length
          },
          options?.sessionId
        )
        return {
          rawTranscript: boundedRaw,
          correctedTranscript: workingText,
          finalTranscript: workingText,
          language,
          correctionApplied: deterministicChanged,
          correctionMethod: method,
          confidence: 'low',
          warnings
        }
      }

      // Step 10: Return validated final transcript.
      const finalText = validation.acceptedTranscript
      const llmChangedText = finalText !== workingText
      const overallChanged = finalText !== trimmedRaw
      const finalMethod = llmChangedText
        ? 'local-llm'
        : deterministicChanged
          ? 'deterministic'
          : 'none'

      recordDiagnostic(
        {
          method: finalMethod,
          durationMs: Math.max(0, nowMs() - tStart),
          language,
          correctionApplied: overallChanged,
          warningsCount: warnings.length
        },
        options?.sessionId
      )

      return {
        rawTranscript: boundedRaw,
        correctedTranscript: finalText,
        finalTranscript: finalText,
        language,
        correctionApplied: overallChanged,
        correctionMethod: finalMethod,
        confidence: finalMethod === 'none' ? 'medium' : 'high',
        warnings
      }
    }
  }
}
