import { createDatabaseManager, type DatabaseManager } from '../database/databaseManager'
import { createMemoryManager, type MemoryManager } from '../memory/memoryManager'
import { createAppLogger, type AppLogger } from './logger'
import {
  createMossProvider,
  type MossClientFactory,
  type MossCredentials
} from './providers/mossProvider'
import { createOllamaProvider, type FetchLike } from './providers/ollamaProvider'
import { createProviderManager, type ProviderManager } from './providers/providerManager'
import {
  createAppInfoService,
  type AppInfoService,
  type AppRuntimeEnv
} from './services/appInfoService'
import { createConfigService, type ConfigService } from './services/configService'
import { createConversationService, type ConversationService } from './services/conversationService'
import { createProviderService, type ProviderService } from './services/providerService'
import {
  createSystemStatusService,
  type ProcessSnapshot,
  type SystemStatusService
} from './services/systemStatusService'
import { createTaskService, type TaskService } from './services/taskService'
import { createTtsSessionManager, type TtsSessionManager } from './services/ttsSessionManager'
import {
  createVoiceSessionManager,
  type ChannelPairLike,
  type VoiceSessionManager,
  type VoiceWorkerLike
} from './services/voiceSessionManager'
import {
  createSpeechProviderRegistry,
  type SpeechProviderRegistry
} from '../voice/speechProviderRegistry'
import {
  createTranscriptCorrectionService,
  type TranscriptCorrectionService
} from '../voice/transcriptCorrectionService'
import type { VoiceTurnCompletedEvent } from '../../shared/ipc'
import type {
  TtsStateChangedEvent,
  TtsStreamAudioChunkEvent,
  TtsStreamCompletedEvent,
  VoiceStateChangedEvent,
  VoiceTranscriptEvent,
  VoiceVadEvent
} from '../../shared/voice'

export interface BackendServices {
  logger: AppLogger
  providerManager: ProviderManager
  appInfo: AppInfoService
  providers: ProviderService
  systemStatus: SystemStatusService
  conversations: ConversationService
  tasks: TaskService
  config: ConfigService
  voice: VoiceSessionManager
  tts: TtsSessionManager
  speechProviders: SpeechProviderRegistry
  transcriptCorrection: TranscriptCorrectionService
  database: DatabaseManager | null
  memory: MemoryManager | null
}

function createNoopChannel(): ChannelPairLike {
  const noopPort = {
    on: (): void => {},
    start: (): void => {},
    close: (): void => {}
  }
  return { port1: noopPort, port2: noopPort }
}

function createUnavailableWorker(): VoiceWorkerLike {
  throw new Error('Voice worker factory is not configured in this environment.')
}

export function createBackendServices(deps: {
  runtimeEnv: AppRuntimeEnv
  processSnapshot: ProcessSnapshot
  logger?: AppLogger
  mossCredentials?: () => MossCredentials
  mossClientFactory?: MossClientFactory
  ollamaFetch?: FetchLike
  mossTimeoutMs?: number
  voiceModelPath?: string | null
  voiceSttModelDir?: string
  voiceWorkerFactory?: () => VoiceWorkerLike
  voiceChannelFactory?: () => ChannelPairLike
  voiceTtsModelDir?: string
  voiceTtsCustomLexiconPath?: string | null
  ttsWorkerFactory?: () => VoiceWorkerLike
  onVoiceStateChanged?: (event: VoiceStateChangedEvent) => void
  onVoiceVadEvent?: (event: VoiceVadEvent) => void
  onVoiceTranscript?: (event: VoiceTranscriptEvent) => void
  onVoiceTurnCompleted?: (event: VoiceTurnCompletedEvent) => void
  onTtsStateChanged?: (event: TtsStateChangedEvent) => void
  onTtsAudioChunk?: (event: TtsStreamAudioChunkEvent) => void
  onTtsStreamCompleted?: (event: TtsStreamCompletedEvent) => void
  onMemoryUpdated?: (event: { reason: string }) => void
  getSarvamApiKey?: () => string | undefined
  databasePath?: string
  databaseManager?: DatabaseManager
  memoryManager?: MemoryManager
}): BackendServices {
  const logger = deps.logger ?? createAppLogger({ isDev: deps.runtimeEnv.isDev })
  const mossProvider = createMossProvider({
    getCredentials: deps.mossCredentials,
    clientFactory: deps.mossClientFactory,
    timeoutMs: deps.mossTimeoutMs
  })
  const ollamaProvider = createOllamaProvider({
    fetchImpl: deps.ollamaFetch
  })
  const providerManager = createProviderManager({
    mossProvider,
    ollamaProvider,
    logger,
    promptContext: {
      appName: deps.runtimeEnv.appName,
      appVersion: deps.runtimeEnv.appVersion,
      platform: deps.processSnapshot.platform,
      arch: deps.processSnapshot.arch
    }
  })

  const appInfo = createAppInfoService(deps.runtimeEnv)
  const providers = createProviderService(providerManager)
  const systemStatus = createSystemStatusService({
    appInfoService: appInfo,
    providerService: providers,
    processSnapshot: deps.processSnapshot
  })
  const database =
    deps.databaseManager ??
    (deps.databasePath ? createDatabaseManager({ dbPath: deps.databasePath, logger }) : null)
  const memory =
    deps.memoryManager ??
    (database
      ? createMemoryManager({
          databaseManager: database,
          logger,
          onMemoryUpdated: deps.onMemoryUpdated
        })
      : null)
  const conversations = createConversationService(providerManager, {
    databaseManager: database ?? undefined,
    memoryManager: memory ?? undefined,
    logger
  })
  const tasks = createTaskService()
  const config = createConfigService()
  let ttsManagerRef: TtsSessionManager | null = null
  let voiceManagerRef: VoiceSessionManager | null = null
  const speechProviders = createSpeechProviderRegistry({
    isLocalWhisperReady: () => voiceManagerRef?.getStatus().sttState === 'ready',
    isLocalKokoroReady: () => ttsManagerRef?.getStatus().available ?? false,
    getSarvamApiKey: deps.getSarvamApiKey
  })
  const transcriptCorrection = createTranscriptCorrectionService({
    logger,
    ollamaFetch: deps.ollamaFetch
  })

  const voice = createVoiceSessionManager({
    logger,
    modelPath: deps.voiceModelPath ?? null,
    sttModelDir: deps.voiceSttModelDir,
    spawnWorker: deps.voiceWorkerFactory ?? createUnavailableWorker,
    createChannel: deps.voiceChannelFactory ?? createNoopChannel,
    emitStateChanged: deps.onVoiceStateChanged ?? (() => {}),
    emitVadEvent: deps.onVoiceVadEvent ?? (() => {}),
    emitTranscript: deps.onVoiceTranscript,
    emitTurnCompleted: deps.onVoiceTurnCompleted,
    onBargeInDetected: () => {
      ttsManagerRef?.stopSession({ reason: 'barge_in' })
    },
    onTranscriptSubmit: (prompt, options) => conversations.sendPrompt(prompt, options),
    speechProviderRegistry: speechProviders,
    transcriptCorrectionService: transcriptCorrection
  })
  voiceManagerRef = voice
  const tts = createTtsSessionManager({
    logger,
    ttsModelDir: deps.voiceTtsModelDir,
    customLexiconPath: deps.voiceTtsCustomLexiconPath,
    spawnWorker: deps.ttsWorkerFactory ?? createUnavailableWorker,
    emitStateChanged: (event) => {
      voice.setTtsPlaybackActive(event.state === 'speaking' || event.state === 'synthesizing')
      deps.onTtsStateChanged?.(event)
    },
    emitAudioChunk: deps.onTtsAudioChunk,
    emitStreamCompleted: deps.onTtsStreamCompleted,
    speechProviderRegistry: speechProviders
  })
  ttsManagerRef = tts

  return {
    logger,
    providerManager,
    appInfo,
    providers,
    systemStatus,
    conversations,
    tasks,
    config,
    voice,
    tts,
    speechProviders,
    transcriptCorrection,
    database,
    memory
  }
}
