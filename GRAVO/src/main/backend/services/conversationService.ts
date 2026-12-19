import type { DatabaseManager, DatabaseRepositories } from '../../database/databaseManager'
import type { ConversationRecord } from '../../database/types'
import type { MemoryManager } from '../../memory/memoryManager'
import type {
  ArchiveConversationRequest,
  ConversationDraftRecord,
  CreateConversationRequest,
  DeleteConversationRequest,
  GetConversationMessagesRequest,
  GetConversationRequest,
  IpcError,
  ListConversationsRequest,
  PaginatedItems,
  PersistedConversation,
  PersistedMessage,
  RenameConversationRequest,
  SendPromptResponse
} from '../../../shared/ipc'
import type { AppLogger } from '../logger'
import type { ProviderManager } from '../providers/providerManager'

export type SendPromptServiceOutcome =
  { ok: true; data: SendPromptResponse } | { ok: false; error: IpcError }

export type PersistenceServiceOutcome<T> = { ok: true; data: T } | { ok: false; error: IpcError }

export interface ConversationPromptOptions {
  signal?: AbortSignal
  turnId?: string
  conversationId?: string
}

export interface ConversationService {
  listDrafts(): readonly ConversationDraftRecord[]
  saveDraft(text: string): ConversationDraftRecord
  clearDrafts(): number
  sendPrompt(prompt: string, options?: ConversationPromptOptions): Promise<SendPromptServiceOutcome>
  createConversation(
    req?: CreateConversationRequest
  ): Promise<PersistenceServiceOutcome<PersistedConversation>>
  listConversations(
    req?: ListConversationsRequest
  ): Promise<PersistenceServiceOutcome<PaginatedItems<PersistedConversation>>>
  getConversation(
    req: GetConversationRequest
  ): Promise<PersistenceServiceOutcome<PersistedConversation>>
  getMessages(
    req: GetConversationMessagesRequest
  ): Promise<PersistenceServiceOutcome<PaginatedItems<PersistedMessage>>>
  renameConversation(
    req: RenameConversationRequest
  ): Promise<PersistenceServiceOutcome<PersistedConversation>>
  archiveConversation(
    req: ArchiveConversationRequest
  ): Promise<PersistenceServiceOutcome<PersistedConversation>>
  deleteConversation(
    req: DeleteConversationRequest
  ): Promise<PersistenceServiceOutcome<{ deleted: boolean }>>
}

function toPersistedConversation(record: ConversationRecord): PersistedConversation {
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: record.archivedAt
  }
}

function deriveConversationTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= 64) return singleLine || 'New Conversation'
  return `${singleLine.slice(0, 61).trimEnd()}...`
}

function dbUnavailableError(): IpcError {
  return {
    code: 'INTERNAL_ERROR',
    service: 'conversations',
    message: 'Persistent conversation storage is unavailable.'
  }
}

export function createConversationService(
  providerManager: ProviderManager,
  deps?: {
    databaseManager?: DatabaseManager
    memoryManager?: MemoryManager
    logger?: AppLogger
  }
): ConversationService {
  let records: ConversationDraftRecord[] = []
  let sequence = 0
  let activeConversationId: string | null = null

  function getReadyRepos(): DatabaseRepositories | null {
    const db = deps?.databaseManager
    if (!db || !db.isReady()) return null
    return db.getRepositories()
  }

  async function resolveTargetConversationId(
    requestedId: string | undefined,
    fallbackTitle: string
  ): Promise<{ ok: true; id: string } | { ok: false; error: IpcError }> {
    const repos = getReadyRepos()
    if (!repos) return { ok: false, error: dbUnavailableError() }

    if (requestedId) {
      const existing = await repos.conversations.getById(requestedId)
      if (!existing) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'conversations',
            message: 'Conversation was not found.'
          }
        }
      }
      activeConversationId = existing.id
      return { ok: true, id: existing.id }
    }

    if (activeConversationId) {
      const current = await repos.conversations.getById(activeConversationId)
      if (current && !current.archivedAt) {
        return { ok: true, id: current.id }
      }
      activeConversationId = null
    }

    const created = await repos.conversations.create({
      title: deriveConversationTitle(fallbackTitle)
    })
    activeConversationId = created.id
    return { ok: true, id: created.id }
  }

  return {
    listDrafts(): readonly ConversationDraftRecord[] {
      return records.map((item) => ({ ...item }))
    },

    saveDraft(text: string): ConversationDraftRecord {
      sequence += 1
      const draft: ConversationDraftRecord = {
        id: `draft-${Date.now()}-${sequence}`,
        text,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        statusLabel: 'Saved locally'
      }
      records = [draft, ...records].slice(0, 100)
      return { ...draft }
    },

    clearDrafts(): number {
      const count = records.length
      records = []
      return count
    },

    async sendPrompt(
      prompt: string,
      options?: ConversationPromptOptions
    ): Promise<SendPromptServiceOutcome> {
      if (options?.signal?.aborted) {
        return {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            service: 'conversations',
            message: 'Conversation turn was cancelled.'
          }
        }
      }

      const dbConfigured = Boolean(deps?.databaseManager)
      let targetConversationId: string | undefined
      if (dbConfigured) {
        const resolved = await resolveTargetConversationId(options?.conversationId, prompt)
        if (!resolved.ok) {
          return { ok: false, error: resolved.error }
        }
        targetConversationId = resolved.id
      }

      let memoryContext = ''
      if (deps?.memoryManager) {
        try {
          await deps.memoryManager.handleExplicitCommand(prompt, targetConversationId)
          const retrieved = await deps.memoryManager.retrieveForPrompt(prompt)
          memoryContext = retrieved.promptContext
        } catch (error) {
          deps.logger?.warn('memory', 'Memory retrieval skipped due to non-fatal error', { error })
        }
      }

      const outcome = await providerManager.generateResponse(
        prompt,
        memoryContext ? { memoryContext } : undefined
      )

      if (options?.signal?.aborted) {
        return {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            service: 'conversations',
            message: 'Conversation turn was superseded before completion.'
          }
        }
      }

      if (!outcome.ok) {
        return {
          ok: false,
          error: {
            code: outcome.code,
            service: 'conversations',
            message: outcome.message
          }
        }
      }

      sequence += 1
      const createdAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      let id = `msg-${Date.now()}-${sequence}`
      let persisted = false

      if (dbConfigured) {
        const repos = getReadyRepos()
        if (!repos || !targetConversationId) {
          return { ok: false, error: dbUnavailableError() }
        }
        try {
          const assistantMeta = JSON.stringify({
            providerId: outcome.providerId,
            providerName: outcome.providerName,
            model: outcome.model,
            fallbackUsed: outcome.fallbackUsed
          })
          const inserted = await repos.messages.appendBatch([
            {
              conversationId: targetConversationId,
              role: 'user',
              content: prompt
            },
            {
              conversationId: targetConversationId,
              role: 'assistant',
              content: outcome.text,
              metadataJson: assistantMeta
            }
          ])
          id = inserted[1]?.id ?? id
          persisted = true
          deps?.memoryManager?.scheduleExtraction(targetConversationId)
        } catch (error) {
          deps?.logger?.error('conversations', 'Failed to persist conversation messages', { error })
          return {
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              service: 'conversations',
              message: 'Response was generated, but failed to persist locally.'
            }
          }
        }
      }

      const entry: ConversationDraftRecord = {
        id,
        text: prompt,
        replyText: outcome.text,
        providerId: outcome.providerId,
        providerName: outcome.providerName,
        model: outcome.model,
        fallbackUsed: outcome.fallbackUsed,
        createdAt,
        statusLabel: outcome.fallbackUsed
          ? `${outcome.providerName} · ${outcome.model} (fallback)`
          : `${outcome.providerName} · ${outcome.model}`
      }
      records = [entry, ...records].slice(0, 100)

      return {
        ok: true,
        data: {
          id,
          ...(targetConversationId ? { conversationId: targetConversationId } : {}),
          prompt,
          replyText: outcome.text,
          providerId: outcome.providerId,
          providerName: outcome.providerName,
          model: outcome.model,
          fallbackUsed: outcome.fallbackUsed,
          ...(outcome.fallbackReason ? { fallbackReason: outcome.fallbackReason } : {}),
          ...(dbConfigured ? { persisted } : {}),
          createdAt
        }
      }
    },

    async createConversation(req): Promise<PersistenceServiceOutcome<PersistedConversation>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const created = await repos.conversations.create({
        title: req?.title?.trim() || 'New Conversation'
      })
      activeConversationId = created.id
      return { ok: true, data: toPersistedConversation(created) }
    },

    async listConversations(
      req
    ): Promise<PersistenceServiceOutcome<PaginatedItems<PersistedConversation>>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const page = await repos.conversations.list(req)
      return {
        ok: true,
        data: {
          items: page.items.map(toPersistedConversation),
          total: page.total,
          limit: page.limit,
          offset: page.offset,
          hasMore: page.hasMore
        }
      }
    },

    async getConversation(req): Promise<PersistenceServiceOutcome<PersistedConversation>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const found = await repos.conversations.getById(req.conversationId)
      if (!found) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'conversations',
            message: 'Conversation was not found.'
          }
        }
      }
      if (!found.archivedAt) {
        activeConversationId = found.id
      }
      return { ok: true, data: toPersistedConversation(found) }
    },

    async getMessages(req): Promise<PersistenceServiceOutcome<PaginatedItems<PersistedMessage>>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const conv = await repos.conversations.getById(req.conversationId)
      if (!conv) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'conversations',
            message: 'Conversation was not found.'
          }
        }
      }
      if (!conv.archivedAt && (req.offset === undefined || req.offset === 0)) {
        activeConversationId = conv.id
      }
      const page = await repos.messages.listByConversation(req.conversationId, {
        limit: req.limit,
        offset: req.offset
      })
      return {
        ok: true,
        data: {
          items: page.items.map((m) => ({
            id: m.id,
            conversationId: m.conversationId,
            role: m.role,
            content: m.content,
            createdAt: m.createdAt,
            sequenceNumber: m.sequenceNumber
          })),
          total: page.total,
          limit: page.limit,
          offset: page.offset,
          hasMore: page.hasMore
        }
      }
    },

    async renameConversation(req): Promise<PersistenceServiceOutcome<PersistedConversation>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const updated = await repos.conversations.rename(req.conversationId, req.title)
      if (!updated) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'conversations',
            message: 'Conversation was not found.'
          }
        }
      }
      return { ok: true, data: toPersistedConversation(updated) }
    },

    async archiveConversation(req): Promise<PersistenceServiceOutcome<PersistedConversation>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const archivedAt = req.archived === false ? null : new Date().toISOString()
      const updated = await repos.conversations.archive(req.conversationId, archivedAt)
      if (!updated) {
        return {
          ok: false,
          error: {
            code: 'INVALID_ARGUMENT',
            service: 'conversations',
            message: 'Conversation was not found.'
          }
        }
      }
      if (activeConversationId === updated.id && updated.archivedAt !== null) {
        activeConversationId = null
      }
      return { ok: true, data: toPersistedConversation(updated) }
    },

    async deleteConversation(req): Promise<PersistenceServiceOutcome<{ deleted: boolean }>> {
      const repos = getReadyRepos()
      if (!repos) return { ok: false, error: dbUnavailableError() }
      const deleted = await repos.conversations.delete(req.conversationId)
      if (deleted && activeConversationId === req.conversationId) {
        activeConversationId = null
      }
      return { ok: true, data: { deleted } }
    }
  }
}
