export const GRAVO_IPC_CHANNELS = {
  APP_GET_INFO: 'gravo:app:get-info',
  SYSTEM_GET_STATUS: 'gravo:system:get-status',
  PROVIDERS_GET_STATUS: 'gravo:providers:get-status',
  CONVERSATIONS_LIST_DRAFTS: 'gravo:conversations:list-drafts',
  CONVERSATIONS_SAVE_DRAFT: 'gravo:conversations:save-draft',
  CONVERSATIONS_CLEAR_DRAFTS: 'gravo:conversations:clear-drafts',
  CONVERSATIONS_SEND_PROMPT: 'gravo:conversations:send-prompt',
  TASKS_GET_STATUS: 'gravo:tasks:get-status',
  TASKS_CREATE: 'gravo:tasks:create',
  CONFIG_GET: 'gravo:config:get',
  CONFIG_UPDATE: 'gravo:config:update'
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
}

export interface SendPromptResponse {
  id: string
  prompt: string
  replyText: string
  providerId: AiProviderId
  providerName: 'Moss Inference' | 'Ollama'
  model: string
  fallbackUsed: boolean
  fallbackReason?: string
  createdAt: string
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
  }
  tasks: {
    getStatus: () => Promise<IpcResult<TaskRuntimeStatus>>
    create: (req: CreateTaskRequest) => Promise<IpcResult<never>>
  }
  config: {
    get: () => Promise<IpcResult<GravoConfig>>
    update: (patch: UpdateConfigRequest) => Promise<IpcResult<GravoConfig>>
  }
}
