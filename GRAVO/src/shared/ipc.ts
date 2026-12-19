import type {
  ApproveMemoryCandidateRequest,
  ApproveMemoryCandidatesBatchRequest,
  DeleteMemoryItemRequest,
  ExtractConversationMemoryRequest,
  ListMemoryCandidatesRequest,
  ListMemoryItemsRequest,
  MemoryRuntimeSnapshot,
  MemorySettings,
  PersistedMemoryCandidate,
  PersistedMemoryItem,
  RejectMemoryCandidateRequest,
  UpdateMemoryItemRequest,
  UpdateMemorySettingsRequest
} from './memory'
import type { SpeechProviderConsentSettings, SpeechProvidersSnapshot } from './speechProviders'
import type {
  TranscriptCorrectionRuntimeStatus,
  TranscriptCorrectionSettings
} from './transcriptCorrection'
import type {
  AudioFrameMeta,
  ReportVoiceDeviceStatusRequest,
  SelectVoiceDeviceRequest,
  StartTtsSessionRequest,
  StartTtsSessionResponse,
  StartVoiceSessionRequest,
  StartVoiceSessionResponse,
  StopTtsSessionRequest,
  StopVoiceSessionRequest,
  SynthesizeTtsChunkRequest,
  SynthesizeTtsChunkResponse,
  TtsRuntimeStatus,
  TtsSessionState,
  TtsStateChangedEvent,
  TtsStreamAudioChunkEvent,
  TtsStreamCompletedEvent,
  UpdateTtsSettingsRequest,
  VoiceRuntimeStatus,
  VoiceStateChangedEvent,
  VoiceTranscriptEvent,
  VoiceVadEvent
} from './voice'

export interface VoiceTurnCompletedEvent {
  sessionId: string
  ok: boolean
  response?: SendPromptResponse
  error?: IpcError
}

export const GRAVO_IPC_CHANNELS = {
  APP_GET_INFO: 'gravo:app:get-info',
  SYSTEM_GET_STATUS: 'gravo:system:get-status',
  PROVIDERS_GET_STATUS: 'gravo:providers:get-status',
  CONVERSATIONS_LIST_DRAFTS: 'gravo:conversations:list-drafts',
  CONVERSATIONS_SAVE_DRAFT: 'gravo:conversations:save-draft',
  CONVERSATIONS_CLEAR_DRAFTS: 'gravo:conversations:clear-drafts',
  CONVERSATIONS_SEND_PROMPT: 'gravo:conversations:send-prompt',
  CONVERSATIONS_CREATE: 'gravo:conversations:create',
  CONVERSATIONS_LIST: 'gravo:conversations:list',
  CONVERSATIONS_GET: 'gravo:conversations:get',
  CONVERSATIONS_GET_MESSAGES: 'gravo:conversations:get-messages',
  CONVERSATIONS_RENAME: 'gravo:conversations:rename',
  CONVERSATIONS_ARCHIVE: 'gravo:conversations:archive',
  CONVERSATIONS_DELETE: 'gravo:conversations:delete',
  TASKS_GET_STATUS: 'gravo:tasks:get-status',
  TASKS_CREATE: 'gravo:tasks:create',
  CONFIG_GET: 'gravo:config:get',
  CONFIG_UPDATE: 'gravo:config:update',
  VOICE_GET_STATUS: 'gravo:voice:get-status',
  VOICE_START_SESSION: 'gravo:voice:start-session',
  VOICE_STOP_SESSION: 'gravo:voice:stop-session',
  VOICE_SELECT_DEVICE: 'gravo:voice:select-device',
  VOICE_REPORT_DEVICE_STATUS: 'gravo:voice:report-device-status',
  TTS_GET_STATUS: 'gravo:tts:get-status',
  TTS_UPDATE_SETTINGS: 'gravo:tts:update-settings',
  TTS_START_SESSION: 'gravo:tts:start-session',
  TTS_SYNTHESIZE_CHUNK: 'gravo:tts:synthesize-chunk',
  TTS_STOP_SESSION: 'gravo:tts:stop-session',
  TTS_REPORT_PLAYBACK_STATE: 'gravo:tts:report-playback-state',
  SPEECH_PROVIDERS_GET_STATUS: 'gravo:speech:providers-get-status',
  SPEECH_PROVIDERS_UPDATE_SETTINGS: 'gravo:speech:providers-update-settings',
  TRANSCRIPT_CORRECTION_GET_STATUS: 'gravo:voice:correction-get-status',
  TRANSCRIPT_CORRECTION_UPDATE_SETTINGS: 'gravo:voice:correction-update-settings',
  MEMORY_GET_SNAPSHOT: 'gravo:memory:get-snapshot',
  MEMORY_UPDATE_SETTINGS: 'gravo:memory:update-settings',
  MEMORY_LIST_APPROVED: 'gravo:memory:list-approved',
  MEMORY_LIST_CANDIDATES: 'gravo:memory:list-candidates',
  MEMORY_APPROVE_CANDIDATE: 'gravo:memory:approve-candidate',
  MEMORY_APPROVE_BATCH: 'gravo:memory:approve-batch',
  MEMORY_REJECT_CANDIDATE: 'gravo:memory:reject-candidate',
  MEMORY_UPDATE_ITEM: 'gravo:memory:update-item',
  MEMORY_DELETE_ITEM: 'gravo:memory:delete-item',
  MEMORY_CLEAR_APPROVED: 'gravo:memory:clear-approved',
  MEMORY_EXTRACT_CONVERSATION: 'gravo:memory:extract-conversation'
} as const

export const GRAVO_VOICE_EVENT_CHANNELS = {
  PORT_ATTACH: 'gravo:voice:port',
  STATE_CHANGED: 'gravo:voice:state-changed',
  VAD_EVENT: 'gravo:voice:vad-event',
  STT_RESULT: 'gravo:voice:stt-result',
  TURN_COMPLETED: 'gravo:voice:turn-completed',
  TTS_STATE_CHANGED: 'gravo:tts:state-changed',
  TTS_AUDIO_CHUNK: 'gravo:tts:audio-chunk',
  TTS_STREAM_COMPLETED: 'gravo:tts:stream-completed',
  MEMORY_UPDATED: 'gravo:memory:updated'
} as const

export type GravoIpcChannel = (typeof GRAVO_IPC_CHANNELS)[keyof typeof GRAVO_IPC_CHANNELS]

export type IpcErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NOT_IMPLEMENTED'
  | 'PROVIDER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'UNAUTHORIZED'
  | 'INTERNAL_ERROR'

export interface IpcError {
  code: IpcErrorCode
  message: string
  service?: string
}

export type IpcResult<T> =
  { ok: true; data: T; timestamp: string } | { ok: false; error: IpcError; timestamp: string }

export interface AppInfo {
  name: string
  version: string
  environment: 'development' | 'production'
  isPackaged: boolean
}

export type AiProviderId = 'moss' | 'ollama'

export type ProviderConnectionState = 'configured' | 'connected' | 'not_connected' | 'unavailable'

export interface ProviderStatusEntry {
  id: AiProviderId
  name: string
  role: string
  model: string
  connectionState: ProviderConnectionState
  statusLabel: string
}

export interface ProviderRegistryStatus {
  overallState: ProviderConnectionState
  activeProviderId: AiProviderId | null
  providers: readonly ProviderStatusEntry[]
}

export interface SystemStatus {
  appVersion: string
  platform: string
  arch: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  backendAvailable: boolean
  uptimeSeconds: number
  providerConnectionState: ProviderConnectionState
  providers: readonly ProviderStatusEntry[]
}

export interface ConversationDraftRecord {
  id: string
  text: string
  replyText?: string
  providerId?: AiProviderId
  providerName?: string
  model?: string
  fallbackUsed?: boolean
  createdAt: string
  statusLabel: string
}

export interface SaveDraftRequest {
  text: string
}

export interface SendPromptRequest {
  prompt: string
  conversationId?: string
}

export interface SendPromptResponse {
  id: string
  conversationId?: string
  prompt: string
  replyText: string
  providerId: AiProviderId
  providerName: 'Moss Inference' | 'Ollama'
  model: string
  fallbackUsed: boolean
  fallbackReason?: string
  persisted?: boolean
  createdAt: string
}

export type PersistedMessageRole = 'user' | 'assistant' | 'system' | 'tool'

export interface PersistedConversation {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
}

export interface PersistedMessage {
  id: string
  conversationId: string
  role: PersistedMessageRole
  content: string
  createdAt: string
  sequenceNumber: number
}

export interface PaginatedItems<T> {
  items: readonly T[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface CreateConversationRequest {
  title?: string
}

export interface ListConversationsRequest {
  includeArchived?: boolean
  limit?: number
  offset?: number
}

export interface GetConversationRequest {
  conversationId: string
}

export interface GetConversationMessagesRequest {
  conversationId: string
  limit?: number
  offset?: number
}

export interface RenameConversationRequest {
  conversationId: string
  title: string
}

export interface ArchiveConversationRequest {
  conversationId: string
  archived?: boolean
}

export interface DeleteConversationRequest {
  conversationId: string
}

export interface TaskRuntimeStatus {
  available: boolean
  state: 'unavailable'
  reason: string
}

export interface CreateTaskRequest {
  goal: string
}

export interface GravoConfig {
  reducedMotion: boolean
  compactSidebar: boolean
  showSystemVersions: boolean
}

export type UpdateConfigRequest = Partial<GravoConfig>

export interface GravoBridgeApi {
  app: {
    getInfo: () => Promise<IpcResult<AppInfo>>
  }
  system: {
    getStatus: () => Promise<IpcResult<SystemStatus>>
  }
  providers: {
    getStatus: () => Promise<IpcResult<ProviderRegistryStatus>>
  }
  conversations: {
    listDrafts: () => Promise<IpcResult<readonly ConversationDraftRecord[]>>
    saveDraft: (req: SaveDraftRequest) => Promise<IpcResult<ConversationDraftRecord>>
    clearDrafts: () => Promise<IpcResult<{ clearedCount: number }>>
    sendPrompt: (req: SendPromptRequest) => Promise<IpcResult<SendPromptResponse>>
    create: (req?: CreateConversationRequest) => Promise<IpcResult<PersistedConversation>>
    list: (
      req?: ListConversationsRequest
    ) => Promise<IpcResult<PaginatedItems<PersistedConversation>>>
    get: (req: GetConversationRequest) => Promise<IpcResult<PersistedConversation>>
    getMessages: (
      req: GetConversationMessagesRequest
    ) => Promise<IpcResult<PaginatedItems<PersistedMessage>>>
    rename: (req: RenameConversationRequest) => Promise<IpcResult<PersistedConversation>>
    archive: (req: ArchiveConversationRequest) => Promise<IpcResult<PersistedConversation>>
    delete: (req: DeleteConversationRequest) => Promise<IpcResult<{ deleted: boolean }>>
  }
  tasks: {
    getStatus: () => Promise<IpcResult<TaskRuntimeStatus>>
    create: (req: CreateTaskRequest) => Promise<IpcResult<never>>
  }
  config: {
    get: () => Promise<IpcResult<GravoConfig>>
    update: (patch: UpdateConfigRequest) => Promise<IpcResult<GravoConfig>>
  }
  voice: {
    getStatus: () => Promise<IpcResult<VoiceRuntimeStatus>>
    startSession: (req: StartVoiceSessionRequest) => Promise<IpcResult<StartVoiceSessionResponse>>
    stopSession: (req: StopVoiceSessionRequest) => Promise<IpcResult<{ stopped: boolean }>>
    selectDevice: (req: SelectVoiceDeviceRequest) => Promise<IpcResult<VoiceRuntimeStatus>>
    reportDeviceStatus: (
      req: ReportVoiceDeviceStatusRequest
    ) => Promise<IpcResult<VoiceRuntimeStatus>>
    sendAudioFrame: (
      sessionId: string,
      sampleRate: number,
      samples: Float32Array,
      meta?: AudioFrameMeta
    ) => boolean
    onStateChanged: (listener: (event: VoiceStateChangedEvent) => void) => () => void
    onVadEvent: (listener: (event: VoiceVadEvent) => void) => () => void
    onTranscript: (listener: (event: VoiceTranscriptEvent) => void) => () => void
    onTurnCompleted: (listener: (event: VoiceTurnCompletedEvent) => void) => () => void
  }
  tts: {
    getStatus: () => Promise<IpcResult<TtsRuntimeStatus>>
    updateSettings: (patch: UpdateTtsSettingsRequest) => Promise<IpcResult<TtsRuntimeStatus>>
    startSession: (req: StartTtsSessionRequest) => Promise<IpcResult<StartTtsSessionResponse>>
    synthesizeChunk: (
      req: SynthesizeTtsChunkRequest
    ) => Promise<IpcResult<SynthesizeTtsChunkResponse>>
    stopSession: (req: StopTtsSessionRequest) => Promise<IpcResult<{ stopped: boolean }>>
    reportPlaybackState: (req: {
      sessionId: string
      state: TtsSessionState
      errorMessage?: string
    }) => Promise<IpcResult<TtsRuntimeStatus>>
    onStateChanged: (listener: (event: TtsStateChangedEvent) => void) => () => void
    onAudioChunk: (listener: (event: TtsStreamAudioChunkEvent) => void) => () => void
    onStreamCompleted: (listener: (event: TtsStreamCompletedEvent) => void) => () => void
  }
  speechProviders: {
    getSnapshot: () => Promise<IpcResult<SpeechProvidersSnapshot>>
    updateSettings: (
      patch: Partial<SpeechProviderConsentSettings>
    ) => Promise<IpcResult<SpeechProvidersSnapshot>>
  }
  transcriptCorrection: {
    getStatus: () => Promise<IpcResult<TranscriptCorrectionRuntimeStatus>>
    updateSettings: (
      patch: Partial<TranscriptCorrectionSettings>
    ) => Promise<IpcResult<TranscriptCorrectionRuntimeStatus>>
  }
  memory: {
    getSnapshot: () => Promise<IpcResult<MemoryRuntimeSnapshot>>
    updateSettings: (patch: UpdateMemorySettingsRequest) => Promise<IpcResult<MemorySettings>>
    listApproved: (
      req?: ListMemoryItemsRequest
    ) => Promise<IpcResult<PaginatedItems<PersistedMemoryItem>>>
    listCandidates: (
      req?: ListMemoryCandidatesRequest
    ) => Promise<IpcResult<PaginatedItems<PersistedMemoryCandidate>>>
    approveCandidate: (
      req: ApproveMemoryCandidateRequest
    ) => Promise<IpcResult<PersistedMemoryItem>>
    approveBatch: (
      req: ApproveMemoryCandidatesBatchRequest
    ) => Promise<IpcResult<readonly PersistedMemoryItem[]>>
    rejectCandidate: (
      req: RejectMemoryCandidateRequest
    ) => Promise<IpcResult<PersistedMemoryCandidate>>
    updateItem: (req: UpdateMemoryItemRequest) => Promise<IpcResult<PersistedMemoryItem>>
    deleteItem: (req: DeleteMemoryItemRequest) => Promise<IpcResult<{ deleted: boolean }>>
    clearApproved: () => Promise<IpcResult<{ clearedCount: number }>>
    extractConversation: (req: ExtractConversationMemoryRequest) => Promise<
      IpcResult<{
        status: 'completed' | 'deferred' | 'skipped' | 'failed'
        createdCandidates: readonly PersistedMemoryCandidate[]
      }>
    >
    onUpdated: (listener: (event: { reason: string }) => void) => () => void
  }
}
