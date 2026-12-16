import type {
  AppInfo,
  ConversationDraftRecord,
  CreateTaskRequest,
  GravoBridgeApi,
  GravoConfig,
  IpcResult,
  ProviderRegistryStatus,
  SendPromptResponse,
  SystemStatus,
  TaskRuntimeStatus,
  UpdateConfigRequest
} from '../../../shared/ipc'

function failureResult<T = never>(message: string): IpcResult<T> {
  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message
    },
    timestamp: new Date().toISOString()
  }
}

async function safeInvoke<T>(
  bridge: GravoBridgeApi | undefined,
  call: (api: GravoBridgeApi) => Promise<IpcResult<T>>
): Promise<IpcResult<T>> {
  if (!bridge) {
    return failureResult('Desktop IPC bridge is unavailable.')
  }
  try {
    return await call(bridge)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected IPC communication failure.'
    return failureResult(message)
  }
}

export interface GravoClient {
  getAppInfo(): Promise<IpcResult<AppInfo>>
  getSystemStatus(): Promise<IpcResult<SystemStatus>>
  getProvidersStatus(): Promise<IpcResult<ProviderRegistryStatus>>
  listDrafts(): Promise<IpcResult<readonly ConversationDraftRecord[]>>
  saveDraft(text: string): Promise<IpcResult<ConversationDraftRecord>>
  clearDrafts(): Promise<IpcResult<{ clearedCount: number }>>
  sendPrompt(prompt: string): Promise<IpcResult<SendPromptResponse>>
  getTaskStatus(): Promise<IpcResult<TaskRuntimeStatus>>
  createTask(req: CreateTaskRequest): Promise<IpcResult<never>>
  getConfig(): Promise<IpcResult<GravoConfig>>
  updateConfig(patch: UpdateConfigRequest): Promise<IpcResult<GravoConfig>>
}

export function createGravoClient(getBridge?: () => GravoBridgeApi | undefined): GravoClient {
  const resolveBridge = (): GravoBridgeApi | undefined =>
    getBridge ? getBridge() : typeof window !== 'undefined' ? window.gravo : undefined

  return {
    getAppInfo: () => safeInvoke(resolveBridge(), (api) => api.app.getInfo()),
    getSystemStatus: () => safeInvoke(resolveBridge(), (api) => api.system.getStatus()),
    getProvidersStatus: () => safeInvoke(resolveBridge(), (api) => api.providers.getStatus()),
    listDrafts: () => safeInvoke(resolveBridge(), (api) => api.conversations.listDrafts()),
    saveDraft: (text) =>
      safeInvoke(resolveBridge(), (api) => api.conversations.saveDraft({ text })),
    clearDrafts: () => safeInvoke(resolveBridge(), (api) => api.conversations.clearDrafts()),
    sendPrompt: (prompt) =>
      safeInvoke(resolveBridge(), (api) => api.conversations.sendPrompt({ prompt })),
    getTaskStatus: () => safeInvoke(resolveBridge(), (api) => api.tasks.getStatus()),
    createTask: (req) => safeInvoke(resolveBridge(), (api) => api.tasks.create(req)),
    getConfig: () => safeInvoke(resolveBridge(), (api) => api.config.get()),
    updateConfig: (patch) => safeInvoke(resolveBridge(), (api) => api.config.update(patch))
  }
}

export const gravoClient = createGravoClient()
