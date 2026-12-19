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
  validateApproveMemoryCandidateRequest,
  validateApproveMemoryCandidatesBatchRequest,
  validateArchiveConversationRequest,
  validateCreateConversationRequest,
  validateCreateTaskRequest,
  validateDeleteConversationRequest,
  validateDeleteMemoryItemRequest,
  validateExtractConversationMemoryRequest,
  validateGetConversationMessagesRequest,
  validateGetConversationRequest,
  validateListConversationsRequest,
  validateListMemoryCandidatesRequest,
  validateListMemoryItemsRequest,
  validateRejectMemoryCandidateRequest,
  validateRenameConversationRequest,
  validateReportTtsPlaybackStateRequest,
  validateReportVoiceDeviceStatusRequest,
  validateSaveDraftRequest,
  validateSelectVoiceDeviceRequest,
  validateSendPromptRequest,
  validateStartTtsSessionRequest,
  validateStartVoiceSessionRequest,
  validateStopTtsSessionRequest,
  validateStopVoiceSessionRequest,
  validateSynthesizeTtsChunkRequest,
  validateUpdateConfigRequest,
  validateUpdateMemoryItemRequest,
  validateUpdateMemorySettingsRequest,
  validateUpdateSpeechProviderSettingsRequest,
  validateUpdateTranscriptCorrectionSettingsRequest,
  validateUpdateTtsSettingsRequest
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
  const {
    logger,
    appInfo,
    systemStatus,
    providers,
    conversations,
    tasks,
    config,
    voice,
    tts,
    speechProviders,
    transcriptCorrection,
    memory
  } = services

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
        // Cancel any pending background voice turn before servicing an explicit user prompt.
        voice.cancelPendingTurn()
        const outcome = await conversations.sendPrompt(validation.value.prompt, {
          conversationId: validation.value.conversationId
        })
        if (!outcome.ok) {
          return errResult(outcome.error)
        }
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_CREATE]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_CREATE,
      async (payload) => {
        const validation = validateCreateConversationRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid createConversation payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.createConversation(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        logger.info('conversations', 'Conversation created', { conversationId: outcome.data.id })
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST,
      async (payload) => {
        const validation = validateListConversationsRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid listConversations payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.listConversations(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_GET]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_GET,
      async (payload) => {
        const validation = validateGetConversationRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid getConversation payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.getConversation(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_GET_MESSAGES]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_GET_MESSAGES,
      async (payload) => {
        const validation = validateGetConversationMessagesRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid getMessages payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.getMessages(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME,
      async (payload) => {
        const validation = validateRenameConversationRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid renameConversation payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.renameConversation(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        logger.info('conversations', 'Conversation renamed', { conversationId: outcome.data.id })
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_ARCHIVE]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_ARCHIVE,
      async (payload) => {
        const validation = validateArchiveConversationRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid archiveConversation payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.archiveConversation(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        logger.info('conversations', 'Conversation archive updated', {
          conversationId: outcome.data.id,
          archived: outcome.data.archivedAt !== null
        })
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.CONVERSATIONS_DELETE]: wrap(
      GRAVO_IPC_CHANNELS.CONVERSATIONS_DELETE,
      async (payload) => {
        const validation = validateDeleteConversationRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid deleteConversation payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await conversations.deleteConversation(validation.value)
        if (!outcome.ok) return errResult(outcome.error)
        logger.info('conversations', 'Conversation deleted', {
          conversationId: validation.value.conversationId,
          deleted: outcome.data.deleted
        })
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
    ),

    [GRAVO_IPC_CHANNELS.TTS_GET_STATUS]: wrap(GRAVO_IPC_CHANNELS.TTS_GET_STATUS, () =>
      okResult(tts.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.TTS_UPDATE_SETTINGS]: wrap(
      GRAVO_IPC_CHANNELS.TTS_UPDATE_SETTINGS,
      (payload) => {
        const validation = validateUpdateTtsSettingsRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid TTS settings payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(tts.updateSettings(validation.value))
      }
    ),

    [GRAVO_IPC_CHANNELS.TTS_START_SESSION]: wrap(
      GRAVO_IPC_CHANNELS.TTS_START_SESSION,
      async (payload) => {
        const validation = validateStartTtsSessionRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid TTS start payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await tts.startSession(validation.value)
        if (!outcome.ok) {
          return errResult(outcome.error)
        }
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.TTS_SYNTHESIZE_CHUNK]: wrap(
      GRAVO_IPC_CHANNELS.TTS_SYNTHESIZE_CHUNK,
      async (payload) => {
        const validation = validateSynthesizeTtsChunkRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid TTS synthesize chunk payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const outcome = await tts.synthesizeChunk(validation.value)
        if (!outcome.ok) {
          return errResult(outcome.error)
        }
        return okResult(outcome.data)
      }
    ),

    [GRAVO_IPC_CHANNELS.TTS_STOP_SESSION]: wrap(GRAVO_IPC_CHANNELS.TTS_STOP_SESSION, (payload) => {
      const validation = validateStopTtsSessionRequest(payload)
      if (!validation.ok) {
        logger.warn('ipc', 'Invalid TTS stop payload', { reason: validation.message })
        return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
      }
      const res = tts.stopSession(validation.value)
      return okResult({ stopped: res.stopped })
    }),

    [GRAVO_IPC_CHANNELS.TTS_REPORT_PLAYBACK_STATE]: wrap(
      GRAVO_IPC_CHANNELS.TTS_REPORT_PLAYBACK_STATE,
      (payload) => {
        const validation = validateReportTtsPlaybackStateRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid TTS playback state payload', { reason: validation.message })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(
          tts.reportPlaybackState(
            validation.value.sessionId,
            validation.value.state,
            validation.value.errorMessage
          )
        )
      }
    ),

    [GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_GET_STATUS]: wrap(
      GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_GET_STATUS,
      () => okResult(speechProviders.getSnapshot())
    ),

    [GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_UPDATE_SETTINGS]: wrap(
      GRAVO_IPC_CHANNELS.SPEECH_PROVIDERS_UPDATE_SETTINGS,
      (payload) => {
        const validation = validateUpdateSpeechProviderSettingsRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid speech provider settings payload', {
            reason: validation.message
          })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        speechProviders.updateSettings(validation.value)
        const snapshot = speechProviders.getSnapshot()
        logger.info('voice', 'Updated speech provider settings', {
          sttProvider: snapshot.settings.sttProvider,
          ttsProvider: snapshot.settings.ttsProvider,
          cloudSpeechEnabled: snapshot.settings.cloudSpeechEnabled,
          cloudSttAudioUploadConsented: snapshot.settings.cloudSttAudioUploadConsented,
          cloudTtsSynthesisConsented: snapshot.settings.cloudTtsSynthesisConsented,
          hasSarvamCredentials: snapshot.hasSarvamCredentials
        })
        return okResult(snapshot)
      }
    ),

    [GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS]: wrap(
      GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_GET_STATUS,
      async () => okResult(await transcriptCorrection.getStatus())
    ),

    [GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_UPDATE_SETTINGS]: wrap(
      GRAVO_IPC_CHANNELS.TRANSCRIPT_CORRECTION_UPDATE_SETTINGS,
      async (payload) => {
        const validation = validateUpdateTranscriptCorrectionSettingsRequest(payload)
        if (!validation.ok) {
          logger.warn('ipc', 'Invalid transcript correction settings payload', {
            reason: validation.message
          })
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const status = await transcriptCorrection.updateSettings(validation.value)
        logger.info('voice', 'Updated transcript correction settings', {
          enabled: status.settings.enabled,
          useLocalLlm: status.settings.useLocalLlm,
          model: status.settings.model,
          timeoutMs: status.settings.timeoutMs,
          ollamaReachable: status.ollamaReachable,
          modelAvailable: status.modelAvailable
        })
        return okResult(status)
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_GET_SNAPSHOT]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_GET_SNAPSHOT,
      async () => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        return okResult(await memory.getSnapshot())
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_UPDATE_SETTINGS]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_UPDATE_SETTINGS,
      (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateUpdateMemorySettingsRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(memory.updateSettings(validation.value))
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_LIST_APPROVED]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_LIST_APPROVED,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateListMemoryItemsRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(await memory.listApprovedMemories(validation.value))
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_LIST_CANDIDATES]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_LIST_CANDIDATES,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateListMemoryCandidatesRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(await memory.listCandidates(validation.value))
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_APPROVE_CANDIDATE]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_APPROVE_CANDIDATE,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateApproveMemoryCandidateRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const approved = await memory.approveCandidate(validation.value.candidateId, {
          editedContent: validation.value.editedContent,
          category: validation.value.category
        })
        if (!approved) {
          return errResult({ code: 'INVALID_ARGUMENT', message: 'Memory candidate not found.' })
        }
        return okResult(approved)
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_APPROVE_BATCH]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_APPROVE_BATCH,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateApproveMemoryCandidatesBatchRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(await memory.approveCandidatesBatch(validation.value.candidateIds))
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_REJECT_CANDIDATE]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_REJECT_CANDIDATE,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateRejectMemoryCandidateRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const rejected = await memory.rejectCandidate(validation.value.candidateId)
        if (!rejected) {
          return errResult({ code: 'INVALID_ARGUMENT', message: 'Memory candidate not found.' })
        }
        return okResult(rejected)
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_UPDATE_ITEM]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_UPDATE_ITEM,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateUpdateMemoryItemRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        const updated = await memory.updateMemory(validation.value.id, {
          content: validation.value.content,
          category: validation.value.category
        })
        if (!updated) {
          return errResult({ code: 'INVALID_ARGUMENT', message: 'Memory item not found.' })
        }
        return okResult(updated)
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_DELETE_ITEM]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_DELETE_ITEM,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateDeleteMemoryItemRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult({ deleted: await memory.deleteMemory(validation.value.id) })
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_CLEAR_APPROVED]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_CLEAR_APPROVED,
      async () => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        return okResult({ clearedCount: await memory.clearApprovedMemories() })
      }
    ),

    [GRAVO_IPC_CHANNELS.MEMORY_EXTRACT_CONVERSATION]: wrap(
      GRAVO_IPC_CHANNELS.MEMORY_EXTRACT_CONVERSATION,
      async (payload) => {
        if (!memory) {
          return errResult({ code: 'INTERNAL_ERROR', message: 'Memory service is unavailable.' })
        }
        const validation = validateExtractConversationMemoryRequest(payload)
        if (!validation.ok) {
          return errResult({ code: 'INVALID_ARGUMENT', message: validation.message })
        }
        return okResult(await memory.extractConversationNow(validation.value.conversationId))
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
