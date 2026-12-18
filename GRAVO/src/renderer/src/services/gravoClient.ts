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
  UpdateConfigRequest,
  VoiceTurnCompletedEvent
} from '../../../shared/ipc'
import type {
  SpeechProviderConsentSettings,
  SpeechProvidersSnapshot
} from '../../../shared/speechProviders'
import type {
  TranscriptCorrectionRuntimeStatus,
  TranscriptCorrectionSettings
} from '../../../shared/transcriptCorrection'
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
} from '../../../shared/voice'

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
  getVoiceStatus(): Promise<IpcResult<VoiceRuntimeStatus>>
  startVoiceSession(req: StartVoiceSessionRequest): Promise<IpcResult<StartVoiceSessionResponse>>
  stopVoiceSession(req: StopVoiceSessionRequest): Promise<IpcResult<{ stopped: boolean }>>
  selectVoiceDevice(req: SelectVoiceDeviceRequest): Promise<IpcResult<VoiceRuntimeStatus>>
  reportVoiceDeviceStatus(
    req: ReportVoiceDeviceStatusRequest
  ): Promise<IpcResult<VoiceRuntimeStatus>>
  sendVoiceAudioFrame(
    sessionId: string,
    sampleRate: number,
    samples: Float32Array,
    meta?: AudioFrameMeta
  ): boolean
  onVoiceStateChanged(listener: (event: VoiceStateChangedEvent) => void): () => void
  onVoiceVadEvent(listener: (event: VoiceVadEvent) => void): () => void
  onVoiceTranscript(listener: (event: VoiceTranscriptEvent) => void): () => void
  onVoiceTurnCompleted(listener: (event: VoiceTurnCompletedEvent) => void): () => void
  getTtsStatus(): Promise<IpcResult<TtsRuntimeStatus>>
  updateTtsSettings(patch: UpdateTtsSettingsRequest): Promise<IpcResult<TtsRuntimeStatus>>
  startTtsSession(req: StartTtsSessionRequest): Promise<IpcResult<StartTtsSessionResponse>>
  synthesizeTtsChunk(req: SynthesizeTtsChunkRequest): Promise<IpcResult<SynthesizeTtsChunkResponse>>
  stopTtsSession(req: StopTtsSessionRequest): Promise<IpcResult<{ stopped: boolean }>>
  reportTtsPlaybackState(req: {
    sessionId: string
    state: TtsSessionState
    errorMessage?: string
  }): Promise<IpcResult<TtsRuntimeStatus>>
  onTtsStateChanged(listener: (event: TtsStateChangedEvent) => void): () => void
  onTtsAudioChunk(listener: (event: TtsStreamAudioChunkEvent) => void): () => void
  onTtsStreamCompleted(listener: (event: TtsStreamCompletedEvent) => void): () => void
  getSpeechProvidersSnapshot(): Promise<IpcResult<SpeechProvidersSnapshot>>
  updateSpeechProviderSettings(
    patch: Partial<SpeechProviderConsentSettings>
  ): Promise<IpcResult<SpeechProvidersSnapshot>>
  getTranscriptCorrectionStatus(): Promise<IpcResult<TranscriptCorrectionRuntimeStatus>>
  updateTranscriptCorrectionSettings(
    patch: Partial<TranscriptCorrectionSettings>
  ): Promise<IpcResult<TranscriptCorrectionRuntimeStatus>>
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
    updateConfig: (patch) => safeInvoke(resolveBridge(), (api) => api.config.update(patch)),
    getVoiceStatus: () => safeInvoke(resolveBridge(), (api) => api.voice.getStatus()),
    startVoiceSession: (req) => safeInvoke(resolveBridge(), (api) => api.voice.startSession(req)),
    stopVoiceSession: (req) => safeInvoke(resolveBridge(), (api) => api.voice.stopSession(req)),
    selectVoiceDevice: (req) => safeInvoke(resolveBridge(), (api) => api.voice.selectDevice(req)),
    reportVoiceDeviceStatus: (req) =>
      safeInvoke(resolveBridge(), (api) => api.voice.reportDeviceStatus(req)),
    sendVoiceAudioFrame: (sessionId, sampleRate, samples, meta) => {
      const bridge = resolveBridge()
      if (!bridge) return false
      return bridge.voice.sendAudioFrame(sessionId, sampleRate, samples, meta)
    },
    onVoiceStateChanged: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.voice.onStateChanged(listener)
    },
    onVoiceVadEvent: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.voice.onVadEvent(listener)
    },
    onVoiceTranscript: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.voice.onTranscript(listener)
    },
    onVoiceTurnCompleted: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.voice.onTurnCompleted(listener)
    },
    getTtsStatus: () => safeInvoke(resolveBridge(), (api) => api.tts.getStatus()),
    updateTtsSettings: (patch) =>
      safeInvoke(resolveBridge(), (api) => api.tts.updateSettings(patch)),
    startTtsSession: (req) => safeInvoke(resolveBridge(), (api) => api.tts.startSession(req)),
    synthesizeTtsChunk: (req) => safeInvoke(resolveBridge(), (api) => api.tts.synthesizeChunk(req)),
    stopTtsSession: (req) => safeInvoke(resolveBridge(), (api) => api.tts.stopSession(req)),
    reportTtsPlaybackState: (req) =>
      safeInvoke(resolveBridge(), (api) => api.tts.reportPlaybackState(req)),
    onTtsStateChanged: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.tts.onStateChanged(listener)
    },
    onTtsAudioChunk: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.tts.onAudioChunk(listener)
    },
    onTtsStreamCompleted: (listener) => {
      const bridge = resolveBridge()
      if (!bridge) return () => {}
      return bridge.tts.onStreamCompleted(listener)
    },
    getSpeechProvidersSnapshot: () =>
      safeInvoke(resolveBridge(), (api) => api.speechProviders.getSnapshot()),
    updateSpeechProviderSettings: (patch) =>
      safeInvoke(resolveBridge(), (api) => api.speechProviders.updateSettings(patch)),
    getTranscriptCorrectionStatus: () =>
      safeInvoke(resolveBridge(), (api) => api.transcriptCorrection.getStatus()),
    updateTranscriptCorrectionSettings: (patch) =>
      safeInvoke(resolveBridge(), (api) => api.transcriptCorrection.updateSettings(patch))
  } as GravoClient
}

export const gravoClient = createGravoClient()
