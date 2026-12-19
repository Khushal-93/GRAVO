import type {
  ArchiveConversationRequest,
  CreateConversationRequest,
  CreateTaskRequest,
  DeleteConversationRequest,
  GetConversationMessagesRequest,
  GetConversationRequest,
  GravoConfig,
  ListConversationsRequest,
  RenameConversationRequest,
  SaveDraftRequest,
  SendPromptRequest,
  UpdateConfigRequest
} from '../../shared/ipc'
import {
  INITIAL_MEMORY_CATEGORIES,
  MEMORY_MAX_CONTENT_CHARS,
  MEMORY_MAX_PER_PROMPT,
  MEMORY_MAX_SEARCH_CHARS,
  MEMORY_MIN_PER_PROMPT,
  type ApproveMemoryCandidateRequest,
  type ApproveMemoryCandidatesBatchRequest,
  type DeleteMemoryItemRequest,
  type ExtractConversationMemoryRequest,
  type ListMemoryCandidatesRequest,
  type ListMemoryItemsRequest,
  type MemoryCandidateStatus,
  type RejectMemoryCandidateRequest,
  type UpdateMemoryItemRequest,
  type UpdateMemorySettingsRequest
} from '../../shared/memory'
import type {
  SpeechProviderConsentSettings,
  SarvamLanguageCode,
  SarvamSttMode,
  SttProviderId,
  TtsProviderId
} from '../../shared/speechProviders'
import {
  TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS,
  TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS,
  type TranscriptCorrectionSettings
} from '../../shared/transcriptCorrection'
import {
  TTS_MAX_SENTENCES_PER_TURN,
  TTS_MAX_SENTENCE_CHARS,
  TTS_MAX_SPEED,
  TTS_MAX_TEXT_CHARS,
  TTS_MAX_VOICE_ID,
  TTS_MIN_SPEED,
  TTS_MIN_VOICE_ID,
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type AudioFrameMeta,
  type AudioResamplerFilterInfo,
  type ReportVoiceDeviceStatusRequest,
  type SelectVoiceDeviceRequest,
  type StartTtsSessionRequest,
  type StartVoiceSessionRequest,
  type StopTtsSessionRequest,
  type StopVoiceSessionRequest,
  type SynthesizeTtsChunkRequest,
  type TtsSessionState,
  type UpdateTtsSettingsRequest,
  type VoicePermissionState,
  type VoiceSessionMode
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
const ALLOWED_STOP_REASONS = new Set([
  'user_stop',
  'device_disconnected',
  'capture_error',
  'barge_in_cancelled',
  'superseded'
])
const ALLOWED_VOICE_MODES = new Set<VoiceSessionMode>(['standard', 'barge_in'])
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
  if (keys.some((k) => k !== 'prompt' && k !== 'conversationId')) {
    return { ok: false, message: 'Unexpected fields in sendPrompt request.' }
  }
  const promptCheck = validateNonEmptyBoundedString(raw['prompt'], 'prompt')
  if (!promptCheck.ok) return promptCheck
  if (raw['conversationId'] !== undefined) {
    const idCheck = validateNonEmptyBoundedString(raw['conversationId'], 'conversationId', 128)
    if (!idCheck.ok) return idCheck
    return { ok: true, value: { prompt: promptCheck.value, conversationId: idCheck.value } }
  }
  return { ok: true, value: { prompt: promptCheck.value } }
}

const MAX_CONVERSATION_TITLE_LENGTH = 160
const MAX_CONVERSATION_ID_LENGTH = 128

export function validateCreateConversationRequest(
  raw: unknown
): ValidationResult<CreateConversationRequest> {
  if (raw === undefined) {
    return { ok: true, value: {} }
  }
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'title')) {
    return { ok: false, message: 'Unexpected fields in createConversation request.' }
  }
  if (raw['title'] === undefined) {
    return { ok: true, value: {} }
  }
  const titleCheck = validateNonEmptyBoundedString(
    raw['title'],
    'title',
    MAX_CONVERSATION_TITLE_LENGTH
  )
  if (!titleCheck.ok) return titleCheck
  return { ok: true, value: { title: titleCheck.value } }
}

export function validateListConversationsRequest(
  raw: unknown
): ValidationResult<ListConversationsRequest> {
  if (raw === undefined) {
    return { ok: true, value: {} }
  }
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'includeArchived' && k !== 'limit' && k !== 'offset')) {
    return { ok: false, message: 'Unexpected fields in listConversations request.' }
  }
  const result: ListConversationsRequest = {}
  if (raw['includeArchived'] !== undefined) {
    if (typeof raw['includeArchived'] !== 'boolean') {
      return { ok: false, message: 'includeArchived must be a boolean.' }
    }
    result.includeArchived = raw['includeArchived']
  }
  if (raw['limit'] !== undefined) {
    const limit = raw['limit']
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      return { ok: false, message: 'limit must be an integer between 1 and 200.' }
    }
    result.limit = limit
  }
  if (raw['offset'] !== undefined) {
    const offset = raw['offset']
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 100000) {
      return { ok: false, message: 'offset must be an integer between 0 and 100000.' }
    }
    result.offset = offset
  }
  return { ok: true, value: result }
}

export function validateGetConversationRequest(
  raw: unknown
): ValidationResult<GetConversationRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId')) {
    return { ok: false, message: 'Unexpected fields in getConversation request.' }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['conversationId'],
    'conversationId',
    MAX_CONVERSATION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  return { ok: true, value: { conversationId: idCheck.value } }
}

export function validateGetConversationMessagesRequest(
  raw: unknown
): ValidationResult<GetConversationMessagesRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId' && k !== 'limit' && k !== 'offset')) {
    return { ok: false, message: 'Unexpected fields in getMessages request.' }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['conversationId'],
    'conversationId',
    MAX_CONVERSATION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  const result: GetConversationMessagesRequest = { conversationId: idCheck.value }
  if (raw['limit'] !== undefined) {
    const limit = raw['limit']
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      return { ok: false, message: 'limit must be an integer between 1 and 200.' }
    }
    result.limit = limit
  }
  if (raw['offset'] !== undefined) {
    const offset = raw['offset']
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 100000) {
      return { ok: false, message: 'offset must be an integer between 0 and 100000.' }
    }
    result.offset = offset
  }
  return { ok: true, value: result }
}

export function validateRenameConversationRequest(
  raw: unknown
): ValidationResult<RenameConversationRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId' && k !== 'title')) {
    return { ok: false, message: 'Unexpected fields in renameConversation request.' }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['conversationId'],
    'conversationId',
    MAX_CONVERSATION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  const titleCheck = validateNonEmptyBoundedString(
    raw['title'],
    'title',
    MAX_CONVERSATION_TITLE_LENGTH
  )
  if (!titleCheck.ok) return titleCheck
  return { ok: true, value: { conversationId: idCheck.value, title: titleCheck.value } }
}

export function validateArchiveConversationRequest(
  raw: unknown
): ValidationResult<ArchiveConversationRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId' && k !== 'archived')) {
    return { ok: false, message: 'Unexpected fields in archiveConversation request.' }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['conversationId'],
    'conversationId',
    MAX_CONVERSATION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  if (raw['archived'] !== undefined && typeof raw['archived'] !== 'boolean') {
    return { ok: false, message: 'archived must be a boolean.' }
  }
  return {
    ok: true,
    value: {
      conversationId: idCheck.value,
      ...(raw['archived'] !== undefined ? { archived: raw['archived'] } : {})
    }
  }
}

export function validateDeleteConversationRequest(
  raw: unknown
): ValidationResult<DeleteConversationRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Request payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId')) {
    return { ok: false, message: 'Unexpected fields in deleteConversation request.' }
  }
  const idCheck = validateNonEmptyBoundedString(
    raw['conversationId'],
    'conversationId',
    MAX_CONVERSATION_ID_LENGTH
  )
  if (!idCheck.ok) return idCheck
  return { ok: true, value: { conversationId: idCheck.value } }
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
    if (key !== 'deviceId' && key !== 'sampleRate' && key !== 'mode' && key !== 'ttsActive') {
      return { ok: false, message: `Unexpected field in voice start request: ${key}.` }
    }
  }
  if (raw['sampleRate'] !== VOICE_SAMPLE_RATE) {
    return {
      ok: false,
      message: `Invalid sampleRate. Expected ${VOICE_SAMPLE_RATE} Hz.`
    }
  }
  const result: StartVoiceSessionRequest = { sampleRate: VOICE_SAMPLE_RATE }
  if (raw['deviceId'] !== undefined) {
    const devCheck = validateNonEmptyBoundedString(
      raw['deviceId'],
      'deviceId',
      MAX_DEVICE_ID_LENGTH
    )
    if (!devCheck.ok) return devCheck
    result.deviceId = devCheck.value
  }
  if (raw['mode'] !== undefined) {
    if (
      typeof raw['mode'] !== 'string' ||
      !ALLOWED_VOICE_MODES.has(raw['mode'] as VoiceSessionMode)
    ) {
      return { ok: false, message: 'Invalid voice session mode.' }
    }
    result.mode = raw['mode'] as VoiceSessionMode
  }
  if (raw['ttsActive'] !== undefined) {
    if (typeof raw['ttsActive'] !== 'boolean') {
      return { ok: false, message: 'ttsActive must be a boolean.' }
    }
    result.ttsActive = raw['ttsActive']
  }
  return { ok: true, value: result }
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

export interface ValidatedAudioFrame extends AudioFrameMeta {
  sessionId: string
  sampleRate: number
  samples: Float32Array
}

function readOptionalFiniteNumber(raw: unknown, min: number, max: number): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max
    ? raw
    : undefined
}

function readOptionalNonNegInt(raw: unknown, max: number): number | undefined {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= max
    ? raw
    : undefined
}

function readOptionalFilterConfig(raw: unknown): AudioResamplerFilterInfo | undefined {
  if (!isPlainObject(raw)) return undefined
  const windowType = raw['windowType']
  if (typeof windowType !== 'string' || windowType.length === 0 || windowType.length > 32) {
    return undefined
  }
  const beta = readOptionalFiniteNumber(raw['beta'], 0, 30)
  const cutoffHz = readOptionalFiniteNumber(raw['cutoffHz'], 100, 192000)
  const taps = readOptionalNonNegInt(raw['taps'], 4096)
  const phaseCount = readOptionalNonNegInt(raw['phaseCount'], 4096)
  const groupDelayMs = readOptionalFiniteNumber(raw['groupDelayMs'], 0, 1000)
  if (
    beta === undefined ||
    cutoffHz === undefined ||
    taps === undefined ||
    phaseCount === undefined ||
    groupDelayMs === undefined
  ) {
    return undefined
  }
  return {
    windowType,
    beta,
    cutoffHz,
    taps,
    phaseCount,
    groupDelayMs
  }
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

  let needsSanitize = false
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]
    if (!Number.isFinite(s) || s < -1 || s > 1) {
      needsSanitize = true
      break
    }
  }
  if (needsSanitize) {
    const clean = new Float32Array(samples.length)
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]
      clean[i] = Number.isFinite(s) ? Math.max(-1, Math.min(1, s)) : 0
    }
    samples = clean
  }

  const rawSeq = raw['seq']
  const seq =
    typeof rawSeq === 'number' && Number.isInteger(rawSeq) && rawSeq > 0 ? rawSeq : undefined
  const sourceSampleRate = readOptionalFiniteNumber(raw['sourceSampleRate'], 8000, 384000)
  const deviceTrackSampleRate = readOptionalFiniteNumber(raw['deviceTrackSampleRate'], 8000, 384000)
  const inputRms = readOptionalFiniteNumber(raw['inputRms'], 0, 100)
  const outputRms = readOptionalFiniteNumber(raw['outputRms'], 0, 100)
  const inputSampleCount = readOptionalNonNegInt(raw['inputSampleCount'], 1000000)
  const outputSampleCount = readOptionalNonNegInt(raw['outputSampleCount'], 1000000)
  const inputClippedCount = readOptionalNonNegInt(raw['inputClippedCount'], 1000000)
  const outputClippedCount = readOptionalNonNegInt(raw['outputClippedCount'], 1000000)
  const nonFiniteInputCount = readOptionalNonNegInt(raw['nonFiniteInputCount'], 1000000)
  const resamplingLatencyMs = readOptionalFiniteNumber(raw['resamplingLatencyMs'], 0, 5000)
  const filterConfig = readOptionalFilterConfig(raw['filterConfig'])

  return {
    ok: true,
    value: {
      sessionId: expectedSessionId,
      sampleRate: VOICE_SAMPLE_RATE,
      samples,
      ...(seq !== undefined ? { seq } : {}),
      ...(sourceSampleRate !== undefined ? { sourceSampleRate } : {}),
      ...(deviceTrackSampleRate !== undefined ? { deviceTrackSampleRate } : {}),
      ...(inputRms !== undefined ? { inputRms } : {}),
      ...(outputRms !== undefined ? { outputRms } : {}),
      ...(inputSampleCount !== undefined ? { inputSampleCount } : {}),
      ...(outputSampleCount !== undefined ? { outputSampleCount } : {}),
      ...(inputClippedCount !== undefined ? { inputClippedCount } : {}),
      ...(outputClippedCount !== undefined ? { outputClippedCount } : {}),
      ...(nonFiniteInputCount !== undefined ? { nonFiniteInputCount } : {}),
      ...(resamplingLatencyMs !== undefined ? { resamplingLatencyMs } : {}),
      ...(filterConfig !== undefined ? { filterConfig } : {})
    }
  }
}

const ALLOWED_TTS_SETTINGS_KEYS: ReadonlySet<keyof UpdateTtsSettingsRequest> = new Set([
  'enabled',
  'voiceId',
  'speed',
  'outputDeviceId'
])
const ALLOWED_TTS_STOP_REASONS = new Set([
  'user_stop',
  'completed',
  'superseded',
  'playback_error',
  'barge_in'
])
const ALLOWED_TTS_PLAYBACK_STATES = new Set<TtsSessionState>([
  'idle',
  'synthesizing',
  'speaking',
  'error'
])

export function validateUpdateTtsSettingsRequest(
  raw: unknown
): ValidationResult<UpdateTtsSettingsRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'TTS settings patch must be a plain object.' }
  }
  const entries = Object.entries(raw)
  if (entries.length === 0) {
    return { ok: false, message: 'TTS settings patch must include at least one field.' }
  }

  const result: UpdateTtsSettingsRequest = {}
  for (const [key, value] of entries) {
    if (!ALLOWED_TTS_SETTINGS_KEYS.has(key as keyof UpdateTtsSettingsRequest)) {
      return { ok: false, message: `Unsupported TTS setting key: ${key}.` }
    }
    if (key === 'enabled') {
      if (typeof value !== 'boolean') {
        return { ok: false, message: 'TTS enabled setting must be a boolean.' }
      }
      result.enabled = value
    } else if (key === 'voiceId') {
      if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < TTS_MIN_VOICE_ID ||
        value > TTS_MAX_VOICE_ID
      ) {
        return {
          ok: false,
          message: `TTS voiceId must be an integer between ${TTS_MIN_VOICE_ID} and ${TTS_MAX_VOICE_ID}.`
        }
      }
      result.voiceId = value
    } else if (key === 'speed') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < TTS_MIN_SPEED ||
        value > TTS_MAX_SPEED
      ) {
        return {
          ok: false,
          message: `TTS speed must be a finite number between ${TTS_MIN_SPEED} and ${TTS_MAX_SPEED}.`
        }
      }
      result.speed = Number(value.toFixed(2))
    } else if (key === 'outputDeviceId') {
      const devCheck = validateNonEmptyBoundedString(value, 'outputDeviceId', MAX_DEVICE_ID_LENGTH)
      if (!devCheck.ok) return devCheck
      result.outputDeviceId = devCheck.value
    }
  }

  return { ok: true, value: result }
}

export function validateStartTtsSessionRequest(
  raw: unknown
): ValidationResult<StartTtsSessionRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'TTS start request must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'text' && key !== 'voiceId' && key !== 'speed') {
      return { ok: false, message: `Unexpected field in TTS start request: ${key}.` }
    }
  }
  // Allow larger raw Markdown LLM responses up to 4x TTS_MAX_TEXT_CHARS prior to normalization/truncation.
  const textCheck = validateNonEmptyBoundedString(raw['text'], 'text', TTS_MAX_TEXT_CHARS * 4)
  if (!textCheck.ok) return textCheck

  const result: StartTtsSessionRequest = { text: textCheck.value }
  if (raw['voiceId'] !== undefined) {
    if (
      typeof raw['voiceId'] !== 'number' ||
      !Number.isInteger(raw['voiceId']) ||
      raw['voiceId'] < TTS_MIN_VOICE_ID ||
      raw['voiceId'] > TTS_MAX_VOICE_ID
    ) {
      return { ok: false, message: 'Invalid TTS voiceId.' }
    }
    result.voiceId = raw['voiceId']
  }
  if (raw['speed'] !== undefined) {
    if (
      typeof raw['speed'] !== 'number' ||
      !Number.isFinite(raw['speed']) ||
      raw['speed'] < TTS_MIN_SPEED ||
      raw['speed'] > TTS_MAX_SPEED
    ) {
      return { ok: false, message: 'Invalid TTS speed.' }
    }
    result.speed = Number(raw['speed'].toFixed(2))
  }
  return { ok: true, value: result }
}

export function validateSynthesizeTtsChunkRequest(
  raw: unknown
): ValidationResult<SynthesizeTtsChunkRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'TTS synthesis request must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (
      key !== 'sessionId' &&
      key !== 'sentenceIndex' &&
      key !== 'text' &&
      key !== 'voiceId' &&
      key !== 'speed'
    ) {
      return { ok: false, message: `Unexpected field in TTS chunk request: ${key}.` }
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

  const sentenceIndex = raw['sentenceIndex']
  if (
    typeof sentenceIndex !== 'number' ||
    !Number.isInteger(sentenceIndex) ||
    sentenceIndex < 0 ||
    sentenceIndex >= TTS_MAX_SENTENCES_PER_TURN
  ) {
    return { ok: false, message: 'Invalid TTS sentenceIndex.' }
  }

  const textCheck = validateNonEmptyBoundedString(raw['text'], 'text', TTS_MAX_SENTENCE_CHARS * 2)
  if (!textCheck.ok) return textCheck

  const result: SynthesizeTtsChunkRequest = {
    sessionId: idCheck.value,
    sentenceIndex,
    text: textCheck.value
  }
  if (raw['voiceId'] !== undefined) {
    if (
      typeof raw['voiceId'] !== 'number' ||
      !Number.isInteger(raw['voiceId']) ||
      raw['voiceId'] < TTS_MIN_VOICE_ID ||
      raw['voiceId'] > TTS_MAX_VOICE_ID
    ) {
      return { ok: false, message: 'Invalid TTS voiceId.' }
    }
    result.voiceId = raw['voiceId']
  }
  if (raw['speed'] !== undefined) {
    if (
      typeof raw['speed'] !== 'number' ||
      !Number.isFinite(raw['speed']) ||
      raw['speed'] < TTS_MIN_SPEED ||
      raw['speed'] > TTS_MAX_SPEED
    ) {
      return { ok: false, message: 'Invalid TTS speed.' }
    }
    result.speed = Number(raw['speed'].toFixed(2))
  }
  return { ok: true, value: result }
}

export function validateStopTtsSessionRequest(
  raw: unknown
): ValidationResult<StopTtsSessionRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'TTS stop request must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'sessionId' && key !== 'reason') {
      return { ok: false, message: `Unexpected field in TTS stop request: ${key}.` }
    }
  }
  const result: StopTtsSessionRequest = {}
  if (raw['sessionId'] !== undefined) {
    const idCheck = validateNonEmptyBoundedString(
      raw['sessionId'],
      'sessionId',
      MAX_SESSION_ID_LENGTH
    )
    if (!idCheck.ok) return idCheck
    if (!SESSION_ID_PATTERN.test(idCheck.value)) {
      return { ok: false, message: 'Invalid sessionId format.' }
    }
    result.sessionId = idCheck.value
  }
  if (raw['reason'] !== undefined) {
    if (typeof raw['reason'] !== 'string' || !ALLOWED_TTS_STOP_REASONS.has(raw['reason'])) {
      return { ok: false, message: 'Invalid TTS stop reason.' }
    }
    result.reason = raw['reason'] as StopTtsSessionRequest['reason']
  }
  return { ok: true, value: result }
}

export function validateReportTtsPlaybackStateRequest(raw: unknown): ValidationResult<{
  sessionId: string
  state: TtsSessionState
  errorMessage?: string
}> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'TTS playback state payload must be a plain object.' }
  }
  for (const key of Object.keys(raw)) {
    if (key !== 'sessionId' && key !== 'state' && key !== 'errorMessage') {
      return { ok: false, message: `Unexpected field in TTS state payload: ${key}.` }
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
  if (
    typeof raw['state'] !== 'string' ||
    !ALLOWED_TTS_PLAYBACK_STATES.has(raw['state'] as TtsSessionState)
  ) {
    return { ok: false, message: 'Invalid TTS playback state.' }
  }
  const result: { sessionId: string; state: TtsSessionState; errorMessage?: string } = {
    sessionId: idCheck.value,
    state: raw['state'] as TtsSessionState
  }
  if (raw['errorMessage'] !== undefined) {
    const msgCheck = validateNonEmptyBoundedString(raw['errorMessage'], 'errorMessage', 300)
    if (!msgCheck.ok) return msgCheck
    result.errorMessage = msgCheck.value
  }
  return { ok: true, value: result }
}

const ALLOWED_STT_PROVIDERS = new Set<SttProviderId>(['local-whisper', 'cloud-sarvam-saaras'])
const ALLOWED_TTS_PROVIDERS = new Set<TtsProviderId>(['local-kokoro', 'cloud-sarvam-bulbul'])
const ALLOWED_SARVAM_LANGUAGES = new Set<SarvamLanguageCode>(['en-IN', 'hi-IN', 'mr-IN', 'unknown'])
const ALLOWED_SARVAM_MODES = new Set<SarvamSttMode>(['transcribe', 'codemix', 'translate'])
const ALLOWED_SPEECH_PROVIDER_KEYS = new Set([
  'sttProvider',
  'ttsProvider',
  'cloudSpeechEnabled',
  'cloudSttAudioUploadConsented',
  'cloudTtsSynthesisConsented',
  'allowCloudToLocalFallback',
  'sarvamLanguageCode',
  'sarvamSttMode',
  'sarvamSpeaker',
  'sarvamKeyterms'
])

export function validateUpdateSpeechProviderSettingsRequest(
  raw: unknown
): ValidationResult<Partial<SpeechProviderConsentSettings>> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Speech provider settings patch must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.length === 0) {
    return { ok: false, message: 'Speech provider settings patch cannot be empty.' }
  }
  for (const key of keys) {
    if (!ALLOWED_SPEECH_PROVIDER_KEYS.has(key)) {
      return { ok: false, message: `Unsupported speech provider setting: ${key}.` }
    }
  }

  const out: Partial<SpeechProviderConsentSettings> = {}
  if (raw['sttProvider'] !== undefined) {
    if (
      typeof raw['sttProvider'] !== 'string' ||
      !ALLOWED_STT_PROVIDERS.has(raw['sttProvider'] as SttProviderId)
    ) {
      return { ok: false, message: 'Invalid STT provider ID.' }
    }
    out.sttProvider = raw['sttProvider'] as SttProviderId
  }
  if (raw['ttsProvider'] !== undefined) {
    if (
      typeof raw['ttsProvider'] !== 'string' ||
      !ALLOWED_TTS_PROVIDERS.has(raw['ttsProvider'] as TtsProviderId)
    ) {
      return { ok: false, message: 'Invalid TTS provider ID.' }
    }
    out.ttsProvider = raw['ttsProvider'] as TtsProviderId
  }
  for (const boolKey of [
    'cloudSpeechEnabled',
    'cloudSttAudioUploadConsented',
    'cloudTtsSynthesisConsented',
    'allowCloudToLocalFallback'
  ] as const) {
    if (raw[boolKey] !== undefined) {
      if (typeof raw[boolKey] !== 'boolean') {
        return { ok: false, message: `${boolKey} must be a boolean.` }
      }
      out[boolKey] = raw[boolKey]
    }
  }
  if (raw['sarvamLanguageCode'] !== undefined) {
    if (
      typeof raw['sarvamLanguageCode'] !== 'string' ||
      !ALLOWED_SARVAM_LANGUAGES.has(raw['sarvamLanguageCode'] as SarvamLanguageCode)
    ) {
      return { ok: false, message: 'Invalid Sarvam language code.' }
    }
    out.sarvamLanguageCode = raw['sarvamLanguageCode'] as SarvamLanguageCode
  }
  if (raw['sarvamSttMode'] !== undefined) {
    if (
      typeof raw['sarvamSttMode'] !== 'string' ||
      !ALLOWED_SARVAM_MODES.has(raw['sarvamSttMode'] as SarvamSttMode)
    ) {
      return { ok: false, message: 'Invalid Sarvam STT mode.' }
    }
    out.sarvamSttMode = raw['sarvamSttMode'] as SarvamSttMode
  }
  if (raw['sarvamSpeaker'] !== undefined) {
    if (
      typeof raw['sarvamSpeaker'] !== 'string' ||
      !/^[A-Za-z0-9_]{2,64}$/.test(raw['sarvamSpeaker'].trim())
    ) {
      return { ok: false, message: 'Invalid Sarvam speaker identifier.' }
    }
    out.sarvamSpeaker = raw['sarvamSpeaker'].trim()
  }
  if (raw['sarvamKeyterms'] !== undefined) {
    if (!Array.isArray(raw['sarvamKeyterms']) || raw['sarvamKeyterms'].length > 50) {
      return { ok: false, message: 'sarvamKeyterms must be an array of at most 50 terms.' }
    }
    const cleanTerms: string[] = []
    for (const term of raw['sarvamKeyterms']) {
      if (typeof term !== 'string' || term.trim().length === 0 || term.trim().length > 64) {
        return { ok: false, message: 'Each Sarvam keyterm must be a 1–64 character string.' }
      }
      cleanTerms.push(term.trim())
    }
    out.sarvamKeyterms = cleanTerms
  }

  return { ok: true, value: out }
}

const ALLOWED_MEMORY_CATEGORIES = new Set<string>(INITIAL_MEMORY_CATEGORIES)
const ALLOWED_CANDIDATE_STATUSES = new Set<MemoryCandidateStatus>([
  'pending',
  'approved',
  'rejected',
  'deferred'
])

export function validateUpdateMemorySettingsRequest(
  raw: unknown
): ValidationResult<UpdateMemorySettingsRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Memory settings payload must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (
    keys.some(
      (k) => k !== 'extractionEnabled' && k !== 'retrievalEnabled' && k !== 'maxMemoriesPerPrompt'
    )
  ) {
    return { ok: false, message: 'Unexpected fields in memory settings request.' }
  }
  const out: UpdateMemorySettingsRequest = {}
  if (raw['extractionEnabled'] !== undefined) {
    if (typeof raw['extractionEnabled'] !== 'boolean') {
      return { ok: false, message: 'extractionEnabled must be a boolean.' }
    }
    out.extractionEnabled = raw['extractionEnabled']
  }
  if (raw['retrievalEnabled'] !== undefined) {
    if (typeof raw['retrievalEnabled'] !== 'boolean') {
      return { ok: false, message: 'retrievalEnabled must be a boolean.' }
    }
    out.retrievalEnabled = raw['retrievalEnabled']
  }
  if (raw['maxMemoriesPerPrompt'] !== undefined) {
    const val = raw['maxMemoriesPerPrompt']
    if (
      typeof val !== 'number' ||
      !Number.isInteger(val) ||
      val < MEMORY_MIN_PER_PROMPT ||
      val > MEMORY_MAX_PER_PROMPT
    ) {
      return {
        ok: false,
        message: `maxMemoriesPerPrompt must be an integer between ${MEMORY_MIN_PER_PROMPT} and ${MEMORY_MAX_PER_PROMPT}.`
      }
    }
    out.maxMemoriesPerPrompt = val
  }
  return { ok: true, value: out }
}

export function validateListMemoryItemsRequest(
  raw: unknown
): ValidationResult<ListMemoryItemsRequest> {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Memory list request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'category' && k !== 'search' && k !== 'limit' && k !== 'offset')) {
    return { ok: false, message: 'Unexpected fields in listMemoryItems request.' }
  }
  const out: ListMemoryItemsRequest = {}
  if (raw['category'] !== undefined) {
    if (typeof raw['category'] !== 'string' || !ALLOWED_MEMORY_CATEGORIES.has(raw['category'])) {
      return { ok: false, message: 'Invalid memory category filter.' }
    }
    out.category = raw['category']
  }
  if (raw['search'] !== undefined) {
    if (typeof raw['search'] !== 'string' || raw['search'].length > MEMORY_MAX_SEARCH_CHARS) {
      return { ok: false, message: 'Invalid memory search query.' }
    }
    out.search = raw['search'].trim()
  }
  if (raw['limit'] !== undefined) {
    if (
      typeof raw['limit'] !== 'number' ||
      !Number.isInteger(raw['limit']) ||
      raw['limit'] < 1 ||
      raw['limit'] > 200
    ) {
      return { ok: false, message: 'limit must be an integer between 1 and 200.' }
    }
    out.limit = raw['limit']
  }
  if (raw['offset'] !== undefined) {
    if (
      typeof raw['offset'] !== 'number' ||
      !Number.isInteger(raw['offset']) ||
      raw['offset'] < 0 ||
      raw['offset'] > 100000
    ) {
      return { ok: false, message: 'offset must be an integer between 0 and 100000.' }
    }
    out.offset = raw['offset']
  }
  return { ok: true, value: out }
}

export function validateListMemoryCandidatesRequest(
  raw: unknown
): ValidationResult<ListMemoryCandidatesRequest> {
  if (raw === undefined) return { ok: true, value: {} }
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Candidate list request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'status' && k !== 'limit' && k !== 'offset')) {
    return { ok: false, message: 'Unexpected fields in listMemoryCandidates request.' }
  }
  const out: ListMemoryCandidatesRequest = {}
  if (raw['status'] !== undefined) {
    if (
      typeof raw['status'] !== 'string' ||
      !ALLOWED_CANDIDATE_STATUSES.has(raw['status'] as MemoryCandidateStatus)
    ) {
      return { ok: false, message: 'Invalid candidate status.' }
    }
    out.status = raw['status'] as MemoryCandidateStatus
  }
  if (raw['limit'] !== undefined) {
    if (
      typeof raw['limit'] !== 'number' ||
      !Number.isInteger(raw['limit']) ||
      raw['limit'] < 1 ||
      raw['limit'] > 200
    ) {
      return { ok: false, message: 'limit must be an integer between 1 and 200.' }
    }
    out.limit = raw['limit']
  }
  if (raw['offset'] !== undefined) {
    if (
      typeof raw['offset'] !== 'number' ||
      !Number.isInteger(raw['offset']) ||
      raw['offset'] < 0 ||
      raw['offset'] > 100000
    ) {
      return { ok: false, message: 'offset must be an integer between 0 and 100000.' }
    }
    out.offset = raw['offset']
  }
  return { ok: true, value: out }
}

export function validateApproveMemoryCandidateRequest(
  raw: unknown
): ValidationResult<ApproveMemoryCandidateRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Approve candidate request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'candidateId' && k !== 'editedContent' && k !== 'category')) {
    return { ok: false, message: 'Unexpected fields in approveCandidate request.' }
  }
  const idCheck = validateNonEmptyBoundedString(raw['candidateId'], 'candidateId', 128)
  if (!idCheck.ok) return idCheck
  const out: ApproveMemoryCandidateRequest = { candidateId: idCheck.value }
  if (raw['editedContent'] !== undefined) {
    const contentCheck = validateNonEmptyBoundedString(
      raw['editedContent'],
      'editedContent',
      MEMORY_MAX_CONTENT_CHARS
    )
    if (!contentCheck.ok) return contentCheck
    out.editedContent = contentCheck.value
  }
  if (raw['category'] !== undefined) {
    if (typeof raw['category'] !== 'string' || !ALLOWED_MEMORY_CATEGORIES.has(raw['category'])) {
      return { ok: false, message: 'Invalid memory category.' }
    }
    out.category = raw['category']
  }
  return { ok: true, value: out }
}

export function validateApproveMemoryCandidatesBatchRequest(
  raw: unknown
): ValidationResult<ApproveMemoryCandidatesBatchRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Batch approve request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'candidateIds')) {
    return { ok: false, message: 'Unexpected fields in approveBatch request.' }
  }
  const ids = raw['candidateIds']
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50) {
    return { ok: false, message: 'candidateIds must be an array of 1..50 IDs.' }
  }
  const validated: string[] = []
  for (const item of ids) {
    const check = validateNonEmptyBoundedString(item, 'candidateId', 128)
    if (!check.ok) return check
    validated.push(check.value)
  }
  return { ok: true, value: { candidateIds: validated } }
}

export function validateRejectMemoryCandidateRequest(
  raw: unknown
): ValidationResult<RejectMemoryCandidateRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Reject candidate request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'candidateId')) {
    return { ok: false, message: 'Unexpected fields in rejectCandidate request.' }
  }
  const idCheck = validateNonEmptyBoundedString(raw['candidateId'], 'candidateId', 128)
  if (!idCheck.ok) return idCheck
  return { ok: true, value: { candidateId: idCheck.value } }
}

export function validateUpdateMemoryItemRequest(
  raw: unknown
): ValidationResult<UpdateMemoryItemRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Update memory request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'id' && k !== 'content' && k !== 'category')) {
    return { ok: false, message: 'Unexpected fields in updateMemoryItem request.' }
  }
  const idCheck = validateNonEmptyBoundedString(raw['id'], 'id', 128)
  if (!idCheck.ok) return idCheck
  const out: UpdateMemoryItemRequest = { id: idCheck.value }
  if (raw['content'] !== undefined) {
    const c = validateNonEmptyBoundedString(raw['content'], 'content', MEMORY_MAX_CONTENT_CHARS)
    if (!c.ok) return c
    out.content = c.value
  }
  if (raw['category'] !== undefined) {
    if (typeof raw['category'] !== 'string' || !ALLOWED_MEMORY_CATEGORIES.has(raw['category'])) {
      return { ok: false, message: 'Invalid memory category.' }
    }
    out.category = raw['category']
  }
  return { ok: true, value: out }
}

export function validateDeleteMemoryItemRequest(
  raw: unknown
): ValidationResult<DeleteMemoryItemRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Delete memory request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'id')) {
    return { ok: false, message: 'Unexpected fields in deleteMemoryItem request.' }
  }
  const idCheck = validateNonEmptyBoundedString(raw['id'], 'id', 128)
  if (!idCheck.ok) return idCheck
  return { ok: true, value: { id: idCheck.value } }
}

export function validateExtractConversationMemoryRequest(
  raw: unknown
): ValidationResult<ExtractConversationMemoryRequest> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Extract memory request must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.some((k) => k !== 'conversationId')) {
    return { ok: false, message: 'Unexpected fields in extractConversation request.' }
  }
  const idCheck = validateNonEmptyBoundedString(raw['conversationId'], 'conversationId', 128)
  if (!idCheck.ok) return idCheck
  return { ok: true, value: { conversationId: idCheck.value } }
}

const ALLOWED_TRANSCRIPT_CORRECTION_KEYS = new Set(['enabled', 'model', 'timeoutMs', 'useLocalLlm'])
const OLLAMA_MODEL_NAME_PATTERN = /^[A-Za-z0-9._:/-]{2,80}$/

export function validateUpdateTranscriptCorrectionSettingsRequest(
  raw: unknown
): ValidationResult<Partial<TranscriptCorrectionSettings>> {
  if (!isPlainObject(raw)) {
    return { ok: false, message: 'Transcript correction settings patch must be a plain object.' }
  }
  const keys = Object.keys(raw)
  if (keys.length === 0) {
    return { ok: false, message: 'Transcript correction settings patch cannot be empty.' }
  }
  for (const key of keys) {
    if (!ALLOWED_TRANSCRIPT_CORRECTION_KEYS.has(key)) {
      return { ok: false, message: `Unsupported transcript correction setting: ${key}.` }
    }
  }

  const out: Partial<TranscriptCorrectionSettings> = {}
  if (raw['enabled'] !== undefined) {
    if (typeof raw['enabled'] !== 'boolean') {
      return { ok: false, message: 'enabled must be a boolean.' }
    }
    out.enabled = raw['enabled']
  }
  if (raw['useLocalLlm'] !== undefined) {
    if (typeof raw['useLocalLlm'] !== 'boolean') {
      return { ok: false, message: 'useLocalLlm must be a boolean.' }
    }
    out.useLocalLlm = raw['useLocalLlm']
  }
  if (raw['model'] !== undefined) {
    if (typeof raw['model'] !== 'string' || !OLLAMA_MODEL_NAME_PATTERN.test(raw['model'].trim())) {
      return { ok: false, message: 'Invalid local Ollama correction model identifier.' }
    }
    out.model = raw['model'].trim()
  }
  if (raw['timeoutMs'] !== undefined) {
    if (
      typeof raw['timeoutMs'] !== 'number' ||
      !Number.isInteger(raw['timeoutMs']) ||
      raw['timeoutMs'] < TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS ||
      raw['timeoutMs'] > TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS
    ) {
      return {
        ok: false,
        message: `timeoutMs must be an integer between ${TRANSCRIPT_CORRECTION_MIN_TIMEOUT_MS} and ${TRANSCRIPT_CORRECTION_MAX_TIMEOUT_MS}.`
      }
    }
    out.timeoutMs = raw['timeoutMs']
  }

  return { ok: true, value: out }
}
