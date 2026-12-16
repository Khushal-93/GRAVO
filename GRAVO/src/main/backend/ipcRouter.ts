import type { IpcMain, MessagePortMain } from 'electron'
import {
  GRAVO_IPC_CHANNELS,
  GRAVO_VOICE_EVENT_CHANNELS,
  type GravoIpcChannel,
  type IpcError,
  type IpcResult
} from '../../shared/ipc'
import type { BackendServices } from './index'
import type { PortLike } from './services/voiceSessionManager'
import {
  validateCreateTaskRequest,
  validateReportVoiceDeviceStatusRequest,
  validateSaveDraftRequest,
  validateSelectVoiceDeviceRequest,
  validateSendPromptRequest,
  validateStartVoiceSessionRequest,
  validateStopVoiceSessionRequest,
  validateUpdateConfigRequest
} from './validators'

function okResult<T>(data: T): IpcResult<T> {
  return {
    ok: true,
    data,
    timestamp: new Date().toISOString()
  }
}

function errResult<T = never>(error: IpcError): IpcResult<T> {
  return {
    ok: false,
    error,
    timestamp: new Date().toISOString()
  }
}

export interface IpcInvocationContext {
  attachRendererPort?: (port: PortLike, sessionId: string) => void
}

export type IpcHandlerFn = (
  payload?: unknown,
  context?: IpcInvocationContext
) => Promise<IpcResult<unknown>> | IpcResult<unknown>

export function createIpcHandlers(
  services: BackendServices
): Record<GravoIpcChannel, IpcHandlerFn> {
  const { logger, appInfo, systemStatus, providers, conversations, tasks, config, voice } = services

  const wrap = (channel: GravoIpcChannel, fn: IpcHandlerFn): IpcHandlerFn => {
    return async (payload?: unknown, context?: IpcInvocationContext) => {
      try {
        logger.debug('ipc', `Handling ${channel}`)
        return await fn(payload, context)
      } catch (error) {
        logger.error('ipc', `Unhandled error in ${channel}`, { error })
        return errResult({
          code: 'INTERNAL_ERROR',
          message: 'An unexpected backend error occurred.'
        })
      }
    }
  }

  return {
    [GRAVO_IPC_CHANNELS.APP_GET_INFO]: wrap(GRAVO_IPC_CHANNELS.APP_GET_INFO, () =>
      okResult(appInfo.getInfo())
    ),

    [GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS]: wrap(GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS, () =>
      okResult(systemStatus.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.PROVIDERS_GET_STATUS]: wrap(GRAVO_IPC_CHANNELS.PROVIDERS_GET_STATUS, () =>
      okResult(providers.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST_DRAFTS]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST_DRAFTS,
      () => okResult(conversations.listDrafts())
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT,
      (payload) => {
        const validation = validateSaveDraftRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid saveDraft payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const saved = conversations.saveDraft(validation.value.text)
        logger.info('conversations', 'Session draft stored', { draftId: saved.id })
        return okResult(saved)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_CLEAR_DRAFTS]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_CLEAR_DRAFTS,
      () => {
        const clearedCount = conversations.clearDrafts()
        logger.info('conversations', 'Session drafts cleared', { clearedCount })
        return okResult({ clearedCount })
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT,
      async (payload) => {
        const validation = validateSendPromptRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid sendPrompt payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.sendPrompt(validation.value.prompt)
        if (!outcome.ok) {
          return errResult(outcome.error)
        }
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.TASKS_GET_STATUS]: wrap(GRAVO_IPC_CHANNELS.TASKS_GET_STATUS, () =>
      okResult(tasks.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.TASKS_CREATE]: wrap(GRAVO_IPC_CHANNELS.TASKS_CREATE, (payload) => {
      const validation = validateCreateTaskRequest(payload)
      if (!validation.ok) {
        logger.warn('ipc', 'Invalid createTask payload', { reason: validation.message })
        return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
      }
      return errResult(tasks.createTask(validation.value.goal))
    }),

    [GRAVO_IPC_CHANNELS.CONFIG_GET]: wrap(GRAVO_IPC_CHANNELS.CONFIG_GET, () =>
      okResult(config.get())
    ),

    [GRAVO_IPC_CHANNELS.CONFIG_UPDATE]: wrap(GRAVO_IPC_CHANNELS.CONFIG_UPDATE, (payload) => {
      const validation = validateUpdateConfigRequest(payload)
      if (!validation.ok) {
        logger.warn('ipc', 'Invalid config update payload', { reason: validation.message })
        return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
      }
      const updated = config.update(validation.value)
      logger.info('config', 'UI preferences updated', { ...updated })
      return okResult(updated)
    }),

    [GRAVO_IPC_CHANNELS.VOICE_GET_STATUS]: wrap(GRAVO_IPC_CHANNELS.VOICE_GET_STATUS, () =>
      okResult(voice.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.VOICE_START_SESSION]: wrap(
      GRAVO_IPC_CHANNELS.VOICE_START_SESSION,
      async (payload, context) => {
        const validation = validateStartVoiceSessionRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid voice start payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await voice.startSession(validation.value, (port, sessionId) => {
          context?.attachRendererPort?.(port, sessionId)
        })
        if (!outcome.ok) {
          return errResult(outcome.error)
        }
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.VOICE_STOP_SESSION]: wrap(
      GRAVO_IPC_CHANNELS.VOICE_STOP_SESSION,
      (payload) => {
        const validation = validateStopVoiceSessionRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid voice stop payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const res = voice.stopSession(validation.value)
        return okResult({ stopped: res.stopped })
      }
    ),

    [GRAVO_IPC_CHANNELS.VOICE_SELECT_DEVICE]: wrap(
      GRAVO_IPC_CHANNELS.VOICE_SELECT_DEVICE,
      (payload) => {
        const validation = validateSelectVoiceDeviceRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid voice device payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(voice.selectDevice(validation.value))
      }
    ),

    [GRAVO_IPC_CHANNELS.VOICE_REPORT_DEVICE_STATUS]: wrap(
      GRAVO_IPC_CHANNELS.VOICE_REPORT_DEVICE_STATUS,
      (payload) => {
        const validation = validateReportVoiceDeviceStatusRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid voice device status payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(voice.reportDeviceStatus(validation.value))
      }
    )
  }
}

export function registerIpcHandlers(ipcMain: IpcMain, services: BackendServices): void {
  const handlers = createIpcHandlers(services)
  for (const channel of Object.values(GRAVO_IPC_CHANNELS)) {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, payload: unknown) => {
      if (!event.senderFrame) {
        services.logger.warn('ipc', 'Rejected IPC call without senderFrame', { channel })
        return errResult({
          code: 'UNAUTHORIZED',
          message: 'Unauthorized IPC sender.'
        })
      }
      return handlers[channel](payload, {
        attachRendererPort: (port, sessionId) => {
          event.sender.postMessage(GRAVO_VOICE_EVENT_CHANNELS.PORT_ATTACH, { sessionId }, [
            port as unknown as MessagePortMain
          ])
        }
      })
    })
  }
  services.logger.info('ipc', 'Registered secure IPC channels', {
    count: Object.keys(handlers).length
  })
}
