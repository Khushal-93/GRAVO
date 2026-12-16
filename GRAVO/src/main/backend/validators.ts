import type {
  CreateTaskRequest,
  GravoConfig,
  SaveDraftRequest,
  SendPromptRequest,
  UpdateConfigRequest
} from '../../shared/ipc'

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; message: string }

const MAX_COMMAND_LENGTH = 400
const ALLOWED_CONFIG_KEYS: ReadonlySet<keyof GravoConfig> = new Set([
  'reducedMotion',
  'compactSidebar',
  'showSystemVersions'
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateNonEmptyBoundedString(
  raw: unknown,
  fieldName: string,
  maxLength = MAX_COMMAND_LENGTH
): ValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, message: `${fieldName} must be a string.` }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, message: `${fieldName} must not be empty.` }
  }
  if (trimmed.length > maxLength) {
    return { ok: false, message: `${fieldName} exceeds maximum length of ${maxLength} characters.` }
  }
  return { ok: true, value: trimmed }
}

export function validateSaveDraftRequest(raw: unknown): ValidationResult<SaveDraftRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'text')) {
    return { ok: false, message: 'Unexpected fields in saveDraft request.' }
  }
  const textCheck = validateNonEmptyBoundedString(raw['text'], 'text')
  if (!textCheck.ok) return textCheck
  return { ok: true, value: { text: textCheck.value } }
}

export function validateSendPromptRequest(raw: unknown): ValidationResult<SendPromptRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'prompt')) {
    return { ok: false, message: 'Unexpected fields in sendPrompt request.' }
  }
  const promptCheck = validateNonEmptyBoundedString(raw['prompt'], 'prompt')
  if (!promptCheck.ok) return promptCheck
  return { ok: true, value: { prompt: promptCheck.value } }
}

export function validateCreateTaskRequest(raw: unknown): ValidationResult<CreateTaskRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'goal')) {
    return { ok: false, message: 'Unexpected fields in createTask request.' }
  }
  const goalCheck = validateNonEmptyBoundedString(raw['goal'], 'goal')
  if (!goalCheck.ok) return goalCheck
  return { ok: true, value: { goal: goalCheck.value } }
}

export function validateUpdateConfigRequest(raw: unknown): ValidationResult<UpdateConfigRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Configuration patch must be a plain object.' }
  }

  const sanitized: UpdateConfigRequest = {}
  const entries = Object.entries(raw)
  if (entries.length === 0) {
    return { ok: false, message: 'Configuration patch must include at least one valid field.' }
  }

  for (const [key, value] of entries) {
    if (!ALLOWED_CONFIG_KEYS.has(key as keyof GravoConfig)) {
      return { ok: false, message: `Unsupported configuration key: ${key}.` }
    }
    if (typeof value !== 'boolean') {
      return { ok: false, message: `Configuration field "${key}" must be a boolean.` }
    }
    sanitized[key as keyof GravoConfig] = value
  }

  return { ok: true, value: sanitized }
}
