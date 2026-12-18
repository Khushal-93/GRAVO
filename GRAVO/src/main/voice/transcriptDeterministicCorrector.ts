import { extractProtectedEntities, type ProtectedEntity } from './transcriptLanguageAnalyzer'

export interface DeterministicVocabularyRule {
  id: string
  canonical: string
  variants: readonly string[]
  requiresTechnicalContext?: boolean
  preserveExactVariants?: boolean
}

export interface AppliedDeterministicFix {
  ruleId: string
  canonical: string
  count: number
}

export interface DeterministicCorrectionOutput {
  correctedText: string
  changed: boolean
  appliedFixes: AppliedDeterministicFix[]
  protectedEntities: ProtectedEntity[]
}

const TECHNICAL_CONTEXT_RE =
  /\b(?:gravo|ai|assistant|model|models|voice|speech|audio|stt|tts|vad|llm|local|cloud|app|electron|typescript|javascript|react|node|ollama|kokoro|silero|sherpa|sarvam|onnx|nvidia|gpu|cpu|ipc|pcm|runtime|worker|server|api|code|terminal|transcribe|synthesis|provider|routing|fallback)\b|[\u0900-\u097F]/i

const DEFAULT_VOCABULARY_RULES: readonly DeterministicVocabularyRule[] = [
  {
    id: 'term_gravo',
    canonical: 'GRAVO',
    variants: ['graveau', 'grabo', 'grav oh', 'grav-o', 'gravo']
  },
  {
    id: 'term_electron',
    canonical: 'Electron',
    variants: ['elektron', 'elec tron', 'elektra on', 'electron']
  },
  {
    id: 'term_typescript',
    canonical: 'TypeScript',
    variants: ['type script', 'typescrip', 'type-script', 'typescript']
  },
  {
    id: 'term_javascript',
    canonical: 'JavaScript',
    variants: ['java script', 'javascrip', 'java-script', 'javascript']
  },
  {
    id: 'term_react',
    canonical: 'React',
    variants: ['re act'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_nodejs',
    canonical: 'Node.js',
    variants: ['node js', 'nodejs', 'node dot js', 'node-js', 'node.js']
  },
  {
    id: 'term_ollama',
    canonical: 'Ollama',
    variants: ['olama', 'o llama', 'allama', 'ohlama', 'o lama', 'ollama']
  },
  {
    id: 'term_whisper_variants',
    canonical: 'Whisper',
    variants: ['whispr', 'wisper', 'wispr']
  },
  {
    id: 'term_whisper',
    canonical: 'Whisper',
    variants: ['whisper'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_kokoro',
    canonical: 'Kokoro',
    variants: ['co co row', 'cocoro', 'ko ko ro', 'koko row', 'kokoro']
  },
  {
    id: 'term_silero',
    canonical: 'Silero',
    variants: ['see hero', 'silhero', 'silaro', 'cillero', 'silero']
  },
  {
    id: 'term_sherpa_onnx',
    canonical: 'sherpa-onnx',
    variants: ['sherpa onnx', 'sherpa onyx', 'sharpa onnx', 'sherpa-onyx', 'sherpa-onnx']
  },
  {
    id: 'term_sarvam',
    canonical: 'Sarvam',
    variants: ['sarwam', 'sarvom', 'servam', 'sar vam', 'sarvam']
  },
  {
    id: 'term_moss',
    canonical: 'Moss',
    variants: ['moss'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_onnx',
    canonical: 'ONNX',
    variants: ['onyx', 'on nx', 'onex', 'onnx'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_nvidia',
    canonical: 'NVIDIA',
    variants: ['n vidia', 'invidia', 'envidia', 'nvidia']
  },
  {
    id: 'term_gpu',
    canonical: 'GPU',
    variants: ['g p u', 'gee pee you', 'gpu']
  },
  {
    id: 'term_cpu',
    canonical: 'CPU',
    variants: ['c p u', 'see pee you', 'cpu']
  },
  {
    id: 'term_ipc',
    canonical: 'IPC',
    variants: ['i p c', 'pie pc', 'eye pee see', 'ipc'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_pcm',
    canonical: 'PCM',
    variants: ['p c m', 'pee see em', 'pcm'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_vad',
    canonical: 'VAD',
    variants: ['v a d', 'vee ay dee', 'vad'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_stt',
    canonical: 'STT',
    variants: ['s t t', 'ess tee tee', 'stt'],
    requiresTechnicalContext: true
  },
  {
    id: 'term_tts',
    canonical: 'TTS',
    variants: ['t t s', 'tee tee ess', 'tts'],
    requiresTechnicalContext: true
  }
]

// Protected spans whose substrings must NEVER be rewritten by deterministic vocabulary rules.
const NON_REWRITABLE_KINDS = new Set([
  'url',
  'email',
  'path',
  'command',
  'code_identifier',
  'version',
  'currency',
  'date_time',
  'number',
  'product_name'
])

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isProtectedSpan(
  start: number,
  end: number,
  entities: readonly ProtectedEntity[]
): boolean {
  for (const entity of entities) {
    if (!NON_REWRITABLE_KINDS.has(entity.kind)) continue
    if (start < entity.end && end > entity.start) {
      return true
    }
  }
  return false
}

export interface DeterministicCorrector {
  correct(text: string): DeterministicCorrectionOutput
  getRules(): readonly DeterministicVocabularyRule[]
}

/**
 * Creates a deterministic, word-boundary-safe technical vocabulary corrector.
 * Extra rules can be supplied via configuration without editing core service code.
 */
export function createDeterministicCorrector(options?: {
  extraRules?: readonly DeterministicVocabularyRule[]
}): DeterministicCorrector {
  const rules: readonly DeterministicVocabularyRule[] = [
    ...DEFAULT_VOCABULARY_RULES,
    ...(options?.extraRules ?? [])
  ]

  const compiled = rules.map((rule) => {
    const sortedVariants = [...rule.variants]
      .map((v) => v.trim())
      .filter((v) => v.length > 0)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex)
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_-])(?:${sortedVariants.join('|')})(?![\\p{L}\\p{N}_-])`,
      'giu'
    )
    return { rule, pattern }
  })

  return {
    getRules(): readonly DeterministicVocabularyRule[] {
      return rules
    },

    correct(text: string): DeterministicCorrectionOutput {
      const protectedEntities = extractProtectedEntities(text)
      let current = text
      const appliedFixes: AppliedDeterministicFix[] = []

      for (const { rule, pattern } of compiled) {
        if (rule.requiresTechnicalContext && !TECHNICAL_CONTEXT_RE.test(current)) {
          continue
        }

        // Recompute non-rewritable protected spans on current text so offsets stay exact after edits.
        const currentProtected = extractProtectedEntities(current)
        pattern.lastIndex = 0
        let match: RegExpExecArray | null = pattern.exec(current)
        let replacementsInRule = 0
        let nextText = ''
        let cursor = 0

        while (match !== null) {
          const matched = match[0]
          const start = match.index
          const end = start + matched.length

          if (!isProtectedSpan(start, end, currentProtected) && matched !== rule.canonical) {
            nextText += current.slice(cursor, start) + rule.canonical
            cursor = end
            replacementsInRule += 1
          }
          match = pattern.exec(current)
        }

        if (replacementsInRule > 0) {
          nextText += current.slice(cursor)
          current = nextText
          appliedFixes.push({
            ruleId: rule.id,
            canonical: rule.canonical,
            count: replacementsInRule
          })
        }
      }

      const normalized = current.replace(/\s{2,}/g, ' ').trim()
      return {
        correctedText: normalized,
        changed: normalized !== text.trim(),
        appliedFixes,
        protectedEntities
      }
    }
  }
}
