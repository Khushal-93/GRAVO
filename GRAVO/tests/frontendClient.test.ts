import assert from 'node:assert/strict'
import test from 'node:test'
import { createBackendServices } from '../src/main/backend'
import { createIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger } from '../src/main/backend/logger'
import { createGravoClient } from '../src/renderer/src/services/gravoClient'
import {
  GRAVO_IPC_CHANNELS,
  type AppInfo,
  type ConversationDraftRecord,
  type GravoBridgeApi,
  type GravoConfig,
  type IpcResult,
  type PaginatedItems,
  type PersistedConversation,
  type PersistedMessage,
  type ProviderRegistryStatus,
  type SendPromptResponse,
  type SystemStatus,
  type TaskRuntimeStatus
} from '../src/shared/ipc'
import type { SpeechProvidersSnapshot } from '../src/shared/speechProviders'
import type {
  TranscriptCorrectionRuntimeStatus,
  TranscriptCorrectionSettings
} from '../src/shared/transcriptCorrection'
import type {
  StartTtsSessionResponse,
  StartVoiceSessionResponse,
  SynthesizeTtsChunkResponse,
  TtsRuntimeStatus,
  VoiceRuntimeStatus
} from '../src/shared/voice'

function createSimulatedBridge(): GravoBridgeApi {
  const services = createBackendServices({
    runtimeEnv: { appName: 'GRAVO', appVersion: '1.0.0', isPackaged: false, isDev: true },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.7.2',
      chromeVersion: '134.0.0.0',
      nodeVersion: '22.17.1',
      getUptimeSeconds: () => 5
    },
    logger: createAppLogger({ isDev: true, sink: () => {} }),
    mossCredentials: () => ({ projectId: 'test-id', projectKey: 'test-key' }),
    mossClientFactory: () => ({
      responses: {
        async create(params) {
          return {
            id: 'resp_test',
            object: 'response',
            created_at: 0,
            status: 'completed',
            model: 'moss/fastlane-1',
            output: [],
            output_text: `Mock reply to: ${String(params.input)}`,
            usage: null,
            error: null,
            incomplete_details: null,
            instructions: null,
            metadata: null
          }
        }
      }
    })
  })
  const handlers = createIpcHandlers(services)

  return {
    app: {
      getInfo: () => handlers[GRAVO_IPC_CHANNELS.APP_GET_INFO]() as Promise<IpcResult<AppInfo>>
    },
    system: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS]() as Promise<IpcResult<SystemStatus>>
    },
    providers: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.PROVIDERS_GET_STATUS]() as Promise<
          IpcResult<ProviderRegistryStatus>
        >
    },
    conversations: {
      listDrafts: () =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST_DRAFTS]() as Promise<
          IpcResult<readonly ConversationDraftRecord[]>
        >,
      saveDraft: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT](req) as Promise<
          IpcResult<ConversationDraftRecord>
        >,
      clearDrafts: () =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_CLEAR_DRAFTS]() as Promise<
          IpcResult<{ clearedCount: number }>
        >,
      sendPrompt: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT](req) as Promise<
          IpcResult<SendPromptResponse>
        >,
      create: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_CREATE](req) as Promise<
          IpcResult<PersistedConversation>
        >,
      list: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST](req) as Promise<
          IpcResult<PaginatedItems<PersistedConversation>>
        >,
      get: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_GET](req) as Promise<
          IpcResult<PersistedConversation>
        >,
      getMessages: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_GET_MESSAGES](req) as Promise<
          IpcResult<PaginatedItems<PersistedMessage>>
        >,
      rename: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME](req) as Promise<
          IpcResult<PersistedConversation>
        >,
      archive: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_ARCHIVE](req) as Promise<
          IpcResult<PersistedConversation>
        >,
      delete: (req) =>
        handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_DELETE](req) as Promise<
          IpcResult<{ deleted: boolean }>
        >
    },
    tasks: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.TASKS_GET_STATUS]() as Promise<IpcResult<TaskRuntimeStatus>>,
      create: (req) => handlers[GRAVO_IPC_CHANNELS.TASKS_CREATE](req) as Promise<IpcResult<never>>
    },
    config: {
      get: () => handlers[GRAVO_IPC_CHANNELS.CONFIG_GET]() as Promise<IpcResult<GravoConfig>>,
      update: (patch) =>
        handlers[GRAVO_IPC_CHANNELS.CONFIG_UPDATE](patch) as Promise<IpcResult<GravoConfig>>
    },
    voice: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.VOICE_GET_STATUS]() as Promise<IpcResult<VoiceRuntimeStatus>>,
      startSession: (req) =>
        handlers[GRAVO_IPC_CHANNELS.VOICE_START_SESSION](req) as Promise<
          IpcResult<StartVoiceSessionResponse>
        >,
      stopSession: (req) =>
        handlers[GRAVO_IPC_CHANNELS.VOICE_STOP_SESSION](req) as Promise<
          IpcResult<{ stopped: boolean }>
        >,
      selectDevice: (req) =>
        handlers[GRAVO_IPC_CHANNELS.VOICE_SELECT_DEVICE](req) as Promise<
          IpcResult<VoiceRuntimeStatus>
        >,
      reportDeviceStatus: (req) =>
        handlers[GRAVO_IPC_CHANNELS.VOICE_REPORT_DEVICE_STATUS](req) as Promise<
          IpcResult<VoiceRuntimeStatus>
        >,
      sendAudioFrame: (sessionId, sampleRate, samples) =>
        services.voice.handleIncomingAudioMessage({ sessionId, sampleRate, samples }),
      onStateChanged: () => () => {},
      onVadEvent: () => () => {},
      onTranscript: () => () => {},
      onTurnCompleted: () => () => {}
    },
    tts: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.TTS_GET_STATUS]() as Promise<IpcResult<TtsRuntimeStatus>>,
      updateSettings: (patch) =>
        handlers[GRAVO_IPC_CHANNELS.TTS_UPDATE_SETTINGS](patch) as Promise<
          IpcResult<TtsRuntimeStatus>
        >,
      startSession: (req) =>
        handlers[GRAVO_IPC_CHANNELS.TTS_START_SESSION](req) as Promise<
          IpcResult<StartTtsSessionResponse>
        >,
      synthesizeChunk: (req) =>
        handlers[GRAVO_IPC_CHANNELS.TTS_SYNTHESIZE_CHUNK](req) as Promise<
          IpcResult<SynthesizeTtsChunkResponse>
        >,
      stopSession: (req) =>
        handlers[GRAVO_IPC_CHANNELS.TTS_STOP_SESSION](req) as Promise<
          IpcResult<{ stopped: boolean }>
        >,
      reportPlaybackState: (req) =>
        handlers[GRAVO_IPC_CHANNELS.TTS_REPORT_PLAYBACK_STATE](req) as Promise<
          IpcResult<TtsRuntimeStatus>
        >,
      onStateChanged: () => () => {},
      onAudioChunk: () => () => {},
      onStreamCompleted: () => () => {}
    },
    speechProviders: {
      getSnapshot: () =>
        handlers[GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_GET_STATUS]() as Promise<
          IpcResult<SpeechProvidersSnapshot>
        >,
      updateSettings: (patch) =>
        handlers[GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_UPDATE_SETTINGS](patch) as Promise<
          IpcResult<SpeechProvidersSnapshot>
        >
    },
    transcriptCorrection: {
      getStatus: () =>
        handlers[GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS]() as Promise<
          IpcResult<TranscriptCorrectionRuntimeStatus>
        >,
      updateSettings: (patch: Partial<TranscriptCorrectionSettings>) =>
        handlers[GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_UPDATE_SETTINGS](patch) as Promise<
          IpcResult<TranscriptCorrectionRuntimeStatus>
        >
    },
    memory: {
      getSnapshot: () => handlers[GRAVO_IPC_CHANNELS.MEMORY_GET_SNAPSHOT]() as never,
      updateSettings: (patch) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_UPDATE_SETTINGS](patch) as never,
      listApproved: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_LIST_APPROVED](req) as never,
      listCandidates: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_LIST_CANDIDATES](req) as never,
      approveCandidate: (req) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_APPROVE_CANDIDATE](req) as never,
      approveBatch: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_APPROVE_BATCH](req) as never,
      rejectCandidate: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_REJECT_CANDIDATE](req) as never,
      updateItem: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_UPDATE_ITEM](req) as never,
      deleteItem: (req) => handlers[GRAVO_IPC_CHANNELS.MEMORY_DELETE_ITEM](req) as never,
      clearApproved: () => handlers[GRAVO_IPC_CHANNELS.MEMORY_CLEAR_APPROVED]() as never,
      extractConversation: (req) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_EXTRACT_CONVERSATION](req) as never,
      onUpdated: () => () => {}
    }
  }
}

test('gravoClient communicates end-to-end with backend IPC handlers', async () => {
  const bridge = createSimulatedBridge()
  const client = createGravoClient(() => bridge)

  const statusRes = await client.getSystemStatus()
  assert.equal(statusRes.ok, true)
  if (statusRes.ok) {
    assert.equal(statusRes.data.backendAvailable, true)
    assert.equal(statusRes.data.providerConnectionState, 'configured')
  }

  const saved = await client.saveDraft('Hello GRAVO')
  assert.equal(saved.ok, true)

  const promptRes = await client.sendPrompt('Ping')
  assert.equal(promptRes.ok, true)
  if (promptRes.ok) {
    assert.equal(promptRes.data.providerId, 'moss')
    assert.equal(promptRes.data.replyText, 'Mock reply to: Ping')
  }

  const list = await client.listDrafts()
  assert.equal(list.ok, true)
  if (list.ok) {
    assert.equal(list.data.length, 2)
    assert.equal(list.data[0].text, 'Ping')
  }

  const updatedCfg = await client.updateConfig({ reducedMotion: true })
  assert.equal(updatedCfg.ok, true)
  if (updatedCfg.ok) {
    assert.equal(updatedCfg.data.reducedMotion, true)
  }
})

test('gravoClient handles missing bridge and rejected IPC promises gracefully', async () => {
  const missingClient = createGravoClient(() => undefined)
  const missingRes = await missingClient.getSystemStatus()
  assert.equal(missingRes.ok, false)
  if (!missingRes.ok) {
    assert.equal(missingRes.error.code, 'INTERNAL_ERROR')
    assert.match(missingRes.error.message, /unavailable/i)
  }

  const failingBridge = createSimulatedBridge()
  failingBridge.system.getStatus = async () => {
    throw new Error('IPC channel disconnected')
  }
  const throwingClient = createGravoClient(() => failingBridge)
  const failRes = await throwingClient.getSystemStatus()
  assert.equal(failRes.ok, false)
  if (!failRes.ok) {
    assert.equal(failRes.error.message, 'IPC channel disconnected')
  }
})
