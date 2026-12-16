import { createAppLogger, type AppLogger } from './logger'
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

export interface BackendServices {
  logger: AppLogger
  appInfo: AppInfoService
  providers: ProviderService
  systemStatus: SystemStatusService
  conversations: ConversationService
  tasks: TaskService
  config: ConfigService
}

export function createBackendServices(deps: {
  runtimeEnv: AppRuntimeEnv
  processSnapshot: ProcessSnapshot
  logger?: AppLogger
}): BackendServices {
  const logger = deps.logger ?? createAppLogger({ isDev: deps.runtimeEnv.isDev })
  const appInfo = createAppInfoService(deps.runtimeEnv)
  const providers = createProviderService()
  const systemStatus = createSystemStatusService({
    appInfoService: appInfo,
    providerService: providers,
    processSnapshot: deps.processSnapshot
  })
  const conversations = createConversationService()
  const tasks = createTaskService()
  const config = createConfigService()

  return {
    logger,
    appInfo,
    providers,
    systemStatus,
    conversations,
    tasks,
    config
  }
}
