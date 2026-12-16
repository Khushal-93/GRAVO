import { contextBridge, ipcRenderer } from 'electron'
import {
  GRAVO_IPC_CHANNELS,
  GRAVO_VOICE_EVENT_CHANNELS,
  type CreateTaskRequest,
  type GravoBridgeApi,
  type SaveDraftRequest,
  type SendPromptRequest,
  type UpdateConfigRequest,
  type VoiceTurnCompletedEvent
} from '../shared/ipc'
import {
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type ReportVoiceDeviceStatusRequest,
  type SelectVoiceDeviceRequest,
  type StartVoiceSessionRequest,
  type StopVoiceSessionRequest,
  type VoiceStateChangedEvent,
  type VoiceTranscriptEvent,
  type VoiceVadEvent
} from '../shared/voice'

let activeAudioPort: MessagePort | null = null
let activeAudioPortSessionId: string | null = null

function closeActiveAudioPort(): void {
  if (activeAudioPort) {
    try {
      activeAudioPort.close()
    } catch {
      // Ignore already-closed port.
    }
    activeAudioPort = null
  }
  activeAudioPortSessionId = null
}

ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.PORT_ATTACH, (event, payload: { sessionId?: string }) => {
  const [port] = event.ports
  if (!port || typeof payload?.sessionId !== 'string') {
    return
  }
  closeActiveAudioPort()
  activeAudioPort = port
  activeAudioPortSessionId = payload.sessionId
  port.start()
})

ipcRenderer.on(
  GRAVO_VOICE_EVENT_CHANNELS.STATE_CHANGED,
  (_event, payload: VoiceStateChangedEvent) => {
    if (
      payload &&
      (payload.state !== 'listening' || !payload.micActive || payload.sessionId === null)
    ) {
      closeActiveAudioPort()
    }
  }
)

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
  },
  voice: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.VOICE_GET_STATUS),
    startSession: (req: StartVoiceSessionRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.VOICE_START_SESSION, req),
    stopSession: async (req: StopVoiceSessionRequest) => {
      if (req.sessionId === activeAudioPortSessionId) {
        closeActiveAudioPort()
      }
      return ipcRenderer.invoke(GRAVO_IPC_CHANNELS.VOICE_STOP_SESSION, req)
    },
    selectDevice: (req: SelectVoiceDeviceRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.VOICE_SELECT_DEVICE, req),
    reportDeviceStatus: (req: ReportVoiceDeviceStatusRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.VOICE_REPORT_DEVICE_STATUS, req),
    sendAudioFrame: (
      sessionId: string,
      sampleRate: number,
      samples: Float32Array,
      meta?: { seq?: number; sourceSampleRate?: number }
    ): boolean => {
      if (
        !activeAudioPort ||
        sessionId !== activeAudioPortSessionId ||
        sampleRate !== VOICE_SAMPLE_RATE ||
        !(samples instanceof Float32Array) ||
        samples.length === 0 ||
        samples.length > VOICE_MAX_FRAME_SAMPLES
      ) {
        return false
      }
      const copy = new Float32Array(samples)
      // Electron's MessagePortMain returns null for event.data when transferring an ArrayBuffer
      // from a renderer MessagePort; structured-clone the 512-sample Float32Array directly instead.
      activeAudioPort.postMessage({
        sessionId,
        sampleRate,
        samples: copy,
        ...(typeof meta?.seq === 'number' && Number.isInteger(meta.seq) ? { seq: meta.seq } : {}),
        ...(typeof meta?.sourceSampleRate === 'number' && Number.isFinite(meta.sourceSampleRate)
          ? { sourceSampleRate: meta.sourceSampleRate }
          : {})
      })
      return true
    },
    onStateChanged: (listener: (event: VoiceStateChangedEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: VoiceStateChangedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.STATE_CHANGED, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.STATE_CHANGED, wrapped)
    },
    onVadEvent: (listener: (event: VoiceVadEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: VoiceVadEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.VAD_EVENT, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.VAD_EVENT, wrapped)
    },
    onTranscript: (listener: (event: VoiceTranscriptEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: VoiceTranscriptEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.STT_RESULT, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.STT_RESULT, wrapped)
    },
    onTurnCompleted: (listener: (event: VoiceTurnCompletedEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: VoiceTurnCompletedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.TURN_COMPLETED, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.TURN_COMPLETED, wrapped)
    }
  }
}

if (!process.contextIsolated) {
  throw new Error('GRAVO security invariant violated: contextIsolation must be enabled.')
}

contextBridge.exposeInMainWorld('gravo', Object.freeze(gravoApi))
