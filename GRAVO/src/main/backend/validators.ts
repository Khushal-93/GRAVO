import type {
  CreateTaskRequest,
  GravoConfig,
  SaveDraftRequest,
  SendPromptRequest,
  UpdateConfigRequest
} from '../../shared/ipc'
import {
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type ReportVoiceDeviceStatusRequest,
  type SelectVoiceDeviceRequest,
  type StartVoiceSessionRequest,
  type StopVoiceSessionRequest,
  type VoicePermissionState
} from '../../shared/voice'

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; message: string }

const MAX_COMMAND_LENGTH = 400
const MAX_DEVICE_ID_LENGTH = 256
const MAX_LABEL_LENGTH = 200
const MAX_SESSION_ID_LENGTH = 64
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const ALLOWED_CONFIG_KEYS: ReadonlySet<keyof GravoConfig> = new Set([
  'reducedMotion',
  'compactSidebar',
  'showSystemVersions'
])
const ALLOWED_STOP_REASONS = new Set(['user_stop', 'device_disconnected', 'capture_error'])
const ALLOWED_PERMISSION_STATES = new Set<VoicePermissionState>([
  'unknown',
  'prompt',
  'granted',
  'denied'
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

export function validateStartVoiceSessionRequest(
  raw: unknown
): ValidationResult<StartVoiceSessionRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Voice start request must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'deviceId' && key !== 'sampleRate') {
      return { ok: false, message: `Unexpected field in voice start request: ${key}.` }
    }
  }
  if (raw['sampleRate'] !== VOICE_SAMPLE_RATE) {
    return {
      ok: false,
      message: `Invalid sampleRate. Expected ${VOICE_SAMPLE_RATE} Hz.`
    }
  }
  if (raw['deviceId'] !== undefined) {
    const devCheck = validateNonEmptyBoundedString(
      raw['deviceId'],
      'deviceId',
      MAX_DEVICE_ID_LENGTH
    )
    if (!devCheck.ok) return devCheck
    return { ok: true, value: { sampleRate: VOICE_SAMPLE_RATE, deviceId: devCheck.value } }
  }
  return { ok: true, value: { sampleRate: VOICE_SAMPLE_RATE } }
}

export function validateStopVoiceSessionRequest(
  raw: unknown
): ValidationResult<StopVoiceSessionRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Voice stop request must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'sessionId' && key !== 'reason') {
      return { ok: false, message: `Unexpected field in voice stop request: ${key}.` }
    }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['sessionId'],
    'sessionId',
    MAX_SESSION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  if (!SESSION_ID_PATTERN.test(idCheck.value)) {
    return { ok: false, message: 'Invalid sessionId format.' }
  }

  if (raw['reason'] !== undefined) {
    if (typeof raw['reason'] !== 'string' || !ALLOWED_STOP_REASONS.has(raw['reason'])) {
      return { ok: false, message: 'Invalid voice stop reason.' }
    }
    return {
      ok: true,
      value: {
        sessionId: idCheck.value,
        reason: raw['reason'] as StopVoiceSessionRequest['reason']
      }
    }
  }
  return { ok: true, value: { sessionId: idCheck.value } }
}

export function validateSelectVoiceDeviceRequest(
  raw: unknown
): ValidationResult<SelectVoiceDeviceRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Voice device selection must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'deviceId' && key !== 'label') {
      return { ok: false, message: `Unexpected field in voice device selection: ${key}.` }
    }
  }
  const idCheck = validateNonEmptyBoundedString(raw['deviceId'], 'deviceId', MAX_DEVICE_ID_LENGTH)
  if (!idCheck.ok) return idCheck

  if (raw['label'] !== undefined) {
    const labelCheck = validateNonEmptyBoundedString(raw['label'], 'label', MAX_LABEL_LENGTH)
    if (!labelCheck.ok) return labelCheck
    return { ok: true, value: { deviceId: idCheck.value, label: labelCheck.value } }
  }
  return { ok: true, value: { deviceId: idCheck.value } }
}

export function validateReportVoiceDeviceStatusRequest(
  raw: unknown
): ValidationResult<ReportVoiceDeviceStatusRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Device status payload must be a plain object.' }
  }
  const allowed = new Set([
    'micAvailable',
    'permissionState',
    'selectedDeviceId',
    'selectedDeviceLabel',
    'errorCode',
    'errorMessage'
  ])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      return { ok: false, message: `Unexpected field in device status payload: ${key}.` }
    }
  }
  if (typeof raw['micAvailable'] !== 'boolean') {
    return { ok: false, message: 'micAvailable must be a boolean.' }
  }

  const result: ReportVoiceDeviceStatusRequest = { micAvailable: raw['micAvailable'] }
  if (raw['permissionState'] !== undefined) {
    if (
      typeof raw['permissionState'] !== 'string' ||
      !ALLOWED_PERMISSION_STATES.has(raw['permissionState'] as VoicePermissionState)
    ) {
      return { ok: false, message: 'Invalid permissionState.' }
    }
    result.permissionState = raw['permissionState'] as VoicePermissionState
  }
  if (raw['selectedDeviceId'] !== undefined) {
    const devCheck = validateNonEmptyBoundedString(
      raw['selectedDeviceId'],
      'selectedDeviceId',
      MAX_DEVICE_ID_LENGTH
    )
    if (!devCheck.ok) return devCheck
    result.selectedDeviceId = devCheck.value
  }
  if (raw['selectedDeviceLabel'] !== undefined) {
    const lblCheck = validateNonEmptyBoundedString(
      raw['selectedDeviceLabel'],
      'selectedDeviceLabel',
      MAX_LABEL_LENGTH
    )
    if (!lblCheck.ok) return lblCheck
    result.selectedDeviceLabel = lblCheck.value
  }
  if (raw['errorCode'] !== undefined) {
    const codeCheck = validateNonEmptyBoundedString(raw['errorCode'], 'errorCode', 64)
    if (!codeCheck.ok) return codeCheck
    result.errorCode = codeCheck.value
  }
  if (raw['errorMessage'] !== undefined) {
    const msgCheck = validateNonEmptyBoundedString(raw['errorMessage'], 'errorMessage', 300)
    if (!msgCheck.ok) return msgCheck
    result.errorMessage = msgCheck.value
  }
  return { ok: true, value: result }
}

export interface ValidatedAudioFrame {
  sessionId: string
  sampleRate: number
  samples: Float32Array
  seq?: number
  sourceSampleRate?: number
}

export function validateAudioFramePacket(
  raw: unknown,
  expectedSessionId: string | null
): ValidationResult<ValidatedAudioFrame> {
  if (!expectedSessionId) {
    return { ok: false, message: 'No active voice session.' }
  }
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Audio frame packet must be a plain object.' }
  }
  if (raw['sessionId'] !== expectedSessionId) {
    return { ok: false, message: 'Stale or invalid voice sessionId.' }
  }
  if (raw['sampleRate'] !== VOICE_SAMPLE_RATE) {
    return { ok: false, message: `Invalid audio sampleRate; expected ${VOICE_SAMPLE_RATE}.` }
  }

  const rawSamples = raw['samples']
  let samples: Float32Array
  if (rawSamples instanceof Float32Array) {
    samples = rawSamples
  } else if (ArrayBuffer.isView(rawSamples)) {
    if (!(rawSamples instanceof Float32Array)) {
      return { ok: false, message: 'Audio samples must be Float32Array.' }
    }
    samples = rawSamples
  } else {
    return { ok: false, message: 'Audio samples must be Float32Array.' }
  }

  if (samples.length === 0 || samples.length > VOICE_MAX_FRAME_SAMPLES) {
    return {
      ok: false,
      message: `Audio frame length ${samples.length} out of bounds (1..${VOICE_MAX_FRAME_SAMPLES}).`
    }
  }

  const rawSeq = raw['seq']
  const seq =
    typeof rawSeq === 'number' && Number.isInteger(rawSeq) && rawSeq > 0 ? rawSeq : undefined
  const rawSrcRate = raw['sourceSampleRate']
  const sourceSampleRate =
    typeof rawSrcRate === 'number' && Number.isFinite(rawSrcRate) && rawSrcRate >= 8000
      ? rawSrcRate
      : undefined

  return {
    ok: true,
    value: {
      sessionId: expectedSessionId,
      sampleRate: VOICE_SAMPLE_RATE,
      samples,
      ...(seq !== undefined ? { seq } : {}),
      ...(sourceSampleRate !== undefined ? { sourceSampleRate } : {})
    }
  }
}
