import { contextBridge, ipcRenderer } from 'electron'
import {
  GRAVO_IPC_CHANNELS,
  type CreateTaskRequest,
  type GravoBridgeApi,
  type SaveDraftRequest,
  type SendPromptRequest,
  type UpdateConfigRequest
} from '../shared/ipc'

const gravoApi: GravoBridgeApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.APP_GET_INFO)
  },
  system: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS)
  },
  providers: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.PROVIDERS_GET_STATUS)
  },
  conversations: {
    listDrafts: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST_DRAFTS),
    saveDraft: (req: SaveDraftRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT, req),
    clearDrafts: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_CLEAR_DRAFTS),
    sendPrompt: (req: SendPromptRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT, req)
  },
  tasks: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TASKS_GET_STATUS),
    create: (req: CreateTaskRequest) => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TASKS_CREATE, req)
  },
  config: {
    get: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONFIG_GET),
    update: (patch: UpdateConfigRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONFIG_UPDATE, patch)
  }
}

if (!process.contextIsolated) {
  throw new Error('GRAVO security invariant violated: contextIsolation must be enabled.')
}

contextBridge.exposeInMainWorld('gravo', Object.freeze(gravoApi))
