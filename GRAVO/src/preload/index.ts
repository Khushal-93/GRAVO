import { contextBridge, ipcRenderer } from 'electron'
import {
  GRAVO_IPC_CHANNELS,
  GRAVO_VOICE_EVENT_CHANNELS,
  type ArchiveConversationRequest,
  type CreateConversationRequest,
  type CreateTaskRequest,
  type DeleteConversationRequest,
  type GetConversationMessagesRequest,
  type GetConversationRequest,
  type GravoBridgeApi,
  type ListConversationsRequest,
  type RenameConversationRequest,
  type SaveDraftRequest,
  type SendPromptRequest,
  type UpdateConfigRequest,
  type VoiceTurnCompletedEvent
} from '../shared/ipc'
import type {
  ApproveMemoryCandidateRequest,
  ApproveMemoryCandidatesBatchRequest,
  DeleteMemoryItemRequest,
  ExtractConversationMemoryRequest,
  ListMemoryCandidatesRequest,
  ListMemoryItemsRequest,
  RejectMemoryCandidateRequest,
  UpdateMemoryItemRequest,
  UpdateMemorySettingsRequest
} from '../shared/memory'
import type { SpeechProviderConsentSettings } from '../shared/speechProviders'
import type { TranscriptCorrectionSettings } from '../shared/transcriptCorrection'
import {
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_SAMPLE_RATE,
  type AudioFrameMeta,
  type ReportVoiceDeviceStatusRequest,
  type SelectVoiceDeviceRequest,
  type StartTtsSessionRequest,
  type StartVoiceSessionRequest,
  type StopTtsSessionRequest,
  type StopVoiceSessionRequest,
  type SynthesizeTtsChunkRequest,
  type TtsSessionState,
  type TtsStateChangedEvent,
  type TtsStreamAudioChunkEvent,
  type TtsStreamCompletedEvent,
  type UpdateTtsSettingsRequest,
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
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT, req),
    create: (req?: CreateConversationRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_CREATE, req),
    list: (req?: ListConversationsRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST, req),
    get: (req: GetConversationRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_GET, req),
    getMessages: (req: GetConversationMessagesRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_GET_MESSAGES, req),
    rename: (req: RenameConversationRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME, req),
    archive: (req: ArchiveConversationRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_ARCHIVE, req),
    delete: (req: DeleteConversationRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.CONVERSATIONS_DELETE, req)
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
      meta?: AudioFrameMeta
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
      const packet: Record<string, unknown> = {
        sessionId,
        sampleRate,
        samples: copy
      }
      if (meta) {
        if (typeof meta.seq === 'number' && Number.isInteger(meta.seq) && meta.seq > 0) {
          packet['seq'] = meta.seq
        }
        if (
          typeof meta.sourceSampleRate === 'number' &&
          Number.isFinite(meta.sourceSampleRate) &&
          meta.sourceSampleRate >= 8000
        ) {
          packet['sourceSampleRate'] = meta.sourceSampleRate
        }
        if (
          typeof meta.deviceTrackSampleRate === 'number' &&
          Number.isFinite(meta.deviceTrackSampleRate) &&
          meta.deviceTrackSampleRate >= 8000
        ) {
          packet['deviceTrackSampleRate'] = meta.deviceTrackSampleRate
        }
        if (typeof meta.inputRms === 'number' && Number.isFinite(meta.inputRms)) {
          packet['inputRms'] = meta.inputRms
        }
        if (typeof meta.outputRms === 'number' && Number.isFinite(meta.outputRms)) {
          packet['outputRms'] = meta.outputRms
        }
        if (
          typeof meta.inputSampleCount === 'number' &&
          Number.isInteger(meta.inputSampleCount) &&
          meta.inputSampleCount >= 0
        ) {
          packet['inputSampleCount'] = meta.inputSampleCount
        }
        if (
          typeof meta.outputSampleCount === 'number' &&
          Number.isInteger(meta.outputSampleCount) &&
          meta.outputSampleCount >= 0
        ) {
          packet['outputSampleCount'] = meta.outputSampleCount
        }
        if (
          typeof meta.inputClippedCount === 'number' &&
          Number.isInteger(meta.inputClippedCount) &&
          meta.inputClippedCount >= 0
        ) {
          packet['inputClippedCount'] = meta.inputClippedCount
        }
        if (
          typeof meta.outputClippedCount === 'number' &&
          Number.isInteger(meta.outputClippedCount) &&
          meta.outputClippedCount >= 0
        ) {
          packet['outputClippedCount'] = meta.outputClippedCount
        }
        if (
          typeof meta.nonFiniteInputCount === 'number' &&
          Number.isInteger(meta.nonFiniteInputCount) &&
          meta.nonFiniteInputCount >= 0
        ) {
          packet['nonFiniteInputCount'] = meta.nonFiniteInputCount
        }
        if (
          typeof meta.resamplingLatencyMs === 'number' &&
          Number.isFinite(meta.resamplingLatencyMs) &&
          meta.resamplingLatencyMs >= 0
        ) {
          packet['resamplingLatencyMs'] = meta.resamplingLatencyMs
        }
        if (meta.filterConfig && typeof meta.filterConfig === 'object') {
          packet['filterConfig'] = {
            windowType: String(meta.filterConfig.windowType),
            beta: Number(meta.filterConfig.beta),
            cutoffHz: Number(meta.filterConfig.cutoffHz),
            taps: Number(meta.filterConfig.taps),
            phaseCount: Number(meta.filterConfig.phaseCount),
            groupDelayMs: Number(meta.filterConfig.groupDelayMs)
          }
        }
      }
      activeAudioPort.postMessage(packet)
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
  },
  tts: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_GET_STATUS),
    updateSettings: (patch: UpdateTtsSettingsRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_UPDATE_SETTINGS, patch),
    startSession: (req: StartTtsSessionRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_START_SESSION, req),
    synthesizeChunk: (req: SynthesizeTtsChunkRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_SYNTHESIZE_CHUNK, req),
    stopSession: (req: StopTtsSessionRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_STOP_SESSION, req),
    reportPlaybackState: (req: {
      sessionId: string
      state: TtsSessionState
      errorMessage?: string
    }) => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TTS_REPORT_PLAYBACK_STATE, req),
    onStateChanged: (listener: (event: TtsStateChangedEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: TtsStateChangedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.TTS_STATE_CHANGED, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.TTS_STATE_CHANGED, wrapped)
    },
    onAudioChunk: (listener: (event: TtsStreamAudioChunkEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: TtsStreamAudioChunkEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.TTS_AUDIO_CHUNK, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.TTS_AUDIO_CHUNK, wrapped)
    },
    onStreamCompleted: (listener: (event: TtsStreamCompletedEvent) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: TtsStreamCompletedEvent): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.TTS_STREAM_COMPLETED, wrapped)
      return () =>
        ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.TTS_STREAM_COMPLETED, wrapped)
    }
  },
  speechProviders: {
    getSnapshot: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_GET_STATUS),
    updateSettings: (patch: Partial<SpeechProviderConsentSettings>) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_UPDATE_SETTINGS, patch)
  },
  transcriptCorrection: {
    getStatus: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS),
    updateSettings: (patch: Partial<TranscriptCorrectionSettings>) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_UPDATE_SETTINGS, patch)
  },
  memory: {
    getSnapshot: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_GET_SNAPSHOT),
    updateSettings: (patch: UpdateMemorySettingsRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_UPDATE_SETTINGS, patch),
    listApproved: (req?: ListMemoryItemsRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_LIST_APPROVED, req),
    listCandidates: (req?: ListMemoryCandidatesRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_LIST_CANDIDATES, req),
    approveCandidate: (req: ApproveMemoryCandidateRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_APPROVE_CANDIDATE, req),
    approveBatch: (req: ApproveMemoryCandidatesBatchRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_APPROVE_BATCH, req),
    rejectCandidate: (req: RejectMemoryCandidateRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_REJECT_CANDIDATE, req),
    updateItem: (req: UpdateMemoryItemRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_UPDATE_ITEM, req),
    deleteItem: (req: DeleteMemoryItemRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_DELETE_ITEM, req),
    clearApproved: () => ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_CLEAR_APPROVED),
    extractConversation: (req: ExtractConversationMemoryRequest) =>
      ipcRenderer.invoke(GRAVO_IPC_CHANNELS.MEMORY_EXTRACT_CONVERSATION, req),
    onUpdated: (listener: (event: { reason: string }) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, data: { reason: string }): void => {
        listener(data)
      }
      ipcRenderer.on(GRAVO_VOICE_EVENT_CHANNELS.MEMORY_UPDATED, wrapped)
      return () => ipcRenderer.removeListener(GRAVO_VOICE_EVENT_CHANNELS.MEMORY_UPDATED, wrapped)
    }
  }
}

if (!process.contextIsolated) {
  throw new Error('GRAVO security invariant violated: contextIsolation must be enabled.')
}

contextBridge.exposeInMainWorld('gravo', Object.freeze(gravoApi))
