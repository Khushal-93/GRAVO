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
import {
  createVoiceSessionManager,
  type ChannelPairLike,
  type VoiceSessionManager,
  type VoiceWorkerLike
} from './services/voiceSessionManager'
import type { VoiceTurnCompletedEvent } from '../../shared/ipc'
import type {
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
  onVoiceStateChanged?: (event: VoiceStateChangedEvent) => void
  onVoiceVadEvent?: (event: VoiceVadEvent) => void
  onVoiceTranscript?: (event: VoiceTranscriptEvent) => void
  onVoiceTurnCompleted?: (event: VoiceTurnCompletedEvent) => void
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
  const conversations = createConversationService(providerManager)
  const tasks = createTaskService()
  const config = createConfigService()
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
    onTranscriptSubmit: (prompt) => conversations.sendPrompt(prompt)
  })

  return {
    logger,
    providerManager,
    appInfo,
    providers,
    systemStatus,
    conversations,
    tasks,
    config,
    voice
  }
}
