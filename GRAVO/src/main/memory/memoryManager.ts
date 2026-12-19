import {
  DEFAULT_MEMORY_SETTINGS,
  MEMORY_MAX_PER_PROMPT,
  MEMORY_MIN_PER_PROMPT,
  type ExplicitMemoryCommandResponse,
  type MemoryCandidateStatus,
  type MemoryRuntimeSnapshot,
  type MemorySettings,
  type PersistedMemoryCandidate,
  type PersistedMemoryItem,
  type UpdateMemorySettingsRequest
} from '../../shared/memory'
import type { PaginatedItems } from '../../shared/ipc'
import type { AppLogger } from '../backend/logger'
import type { DatabaseManager } from '../database/databaseManager'
import type { MemoryCandidateRecord, MemoryItemRecord } from '../database/types'
import { createMemoryApprovalService } from './memoryApprovalService'
import {
  createMemoryCandidateExtractor,
  MEMORY_EXTRACTION_MODEL,
  type MemoryCandidateExtractor
} from './memoryCandidateExtractor'
import { detectMemoryDuplicateOrConflict } from './memoryConflictResolver'
import {
  buildMemoryPromptContext,
  createMemoryRetrievalService,
  type MemoryRetrievalService,
  type RetrievedMemoryItem
} from './memoryRetrievalService'
import {
  computeNormalizedMemoryHash,
  containsSensitiveCredentialOrPii,
  sanitizeCandidateContent,
  sanitizeMemoryCategory,
  scoreMemoryImportance,
  tokenizeMemoryText
} from './memoryScoring'

function toPersistedMemoryItem(row: MemoryItemRecord): PersistedMemoryItem {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    sourceConversationId: row.sourceConversationId,
    confidence: row.confidence,
    importanceScore: row.importanceScore,
    version: row.version,
    conflictStatus: row.conflictStatus,
    supersededById: row.supersededById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastAccessedAt: row.lastAccessedAt,
    expiresAt: row.expiresAt,
    status: row.status
  }
}

function toPersistedCandidate(row: MemoryCandidateRecord): PersistedMemoryCandidate {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    normalizedHash: row.normalizedHash,
    sourceConversationId: row.sourceConversationId,
    sourceExcerpt: row.sourceExcerpt,
    confidence: row.confidence,
    importanceScore: row.importanceScore,
    status: row.status,
    conflictWithMemoryId: row.conflictWithMemoryId,
    conflictReason: row.conflictReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
    expiresAt: row.expiresAt,
    approvedMemoryId: row.approvedMemoryId
  }
}

export interface MemoryManager {
  getSettings(): MemorySettings
  updateSettings(patch: UpdateMemorySettingsRequest): MemorySettings
  getSnapshot(): Promise<MemoryRuntimeSnapshot>
  retrieveForPrompt(query: string): Promise<{
    items: readonly RetrievedMemoryItem[]
    promptContext: string
  }>
  scheduleExtraction(conversationId: string): void
  extractConversationNow(conversationId: string): Promise<{
    status: 'completed' | 'deferred' | 'skipped' | 'failed'
    createdCandidates: readonly PersistedMemoryCandidate[]
  }>
  retryDeferredExtractions(): Promise<number>
  handleExplicitCommand(
    commandText: string,
    conversationId?: string
  ): Promise<ExplicitMemoryCommandResponse>
  listApprovedMemories(options?: {
    category?: string
    search?: string
    limit?: number
    offset?: number
  }): Promise<PaginatedItems<PersistedMemoryItem>>
  listCandidates(options?: {
    status?: MemoryCandidateStatus
    limit?: number
    offset?: number
  }): Promise<PaginatedItems<PersistedMemoryCandidate>>
  approveCandidate(
    candidateId: string,
    options?: { editedContent?: string; category?: string }
  ): Promise<PersistedMemoryItem | null>
  approveCandidatesBatch(candidateIds: readonly string[]): Promise<readonly PersistedMemoryItem[]>
  rejectCandidate(candidateId: string): Promise<PersistedMemoryCandidate | null>
  updateMemory(
    id: string,
    patch: { content?: string; category?: string }
  ): Promise<PersistedMemoryItem | null>
  deleteMemory(id: string): Promise<boolean>
  clearApprovedMemories(): Promise<number>
}

export function createMemoryManager(deps: {
  databaseManager: DatabaseManager
  logger?: AppLogger
  extractor?: MemoryCandidateExtractor
  initialSettings?: Partial<MemorySettings>
  onMemoryUpdated?: (event: { reason: string }) => void
}): MemoryManager {
  const extractor = deps.extractor ?? createMemoryCandidateExtractor()
  const approvalService = createMemoryApprovalService({ databaseManager: deps.databaseManager })
  let settings: MemorySettings = {
    ...DEFAULT_MEMORY_SETTINGS,
    ...deps.initialSettings
  }
  let lastExtractionStatus: MemoryRuntimeSnapshot['lastExtractionStatus'] = 'idle'
  const activeExtractions = new Set<string>()

  function getRetrievalService(): MemoryRetrievalService {
    return createMemoryRetrievalService({
      memoryRepo: deps.databaseManager.getRepositories().memory
    })
  }

  async function queueCandidateIfNovel(input: {
    category: string
    content: string
    sourceConversationId?: string | null
    sourceExcerpt?: string | null
    confidence: number
    importanceScore: number
    expiresAt?: string | null
  }): Promise<PersistedMemoryCandidate | null> {
    const repos = deps.databaseManager.getRepositories()
    const cleanContent = sanitizeCandidateContent(input.content)
    if (!cleanContent || containsSensitiveCredentialOrPii(cleanContent)) {
      return null
    }
    const normalizedHash = computeNormalizedMemoryHash(cleanContent)

    // Suppress duplicate or previously rejected candidates unless materially changed
    const existingCandidate = await repos.memoryCandidates.findByNormalizedHash(normalizedHash)
    if (
      existingCandidate &&
      (existingCandidate.status === 'pending' ||
        existingCandidate.status === 'rejected' ||
        existingCandidate.status === 'approved')
    ) {
      return null
    }

    const approvedList = await repos.memory.list({ status: 'approved', limit: 200, offset: 0 })
    const conflict = detectMemoryDuplicateOrConflict(
      cleanContent,
      input.category,
      approvedList.items
    )
    if (conflict.isDuplicate) {
      return null
    }

    const created = await repos.memoryCandidates.create({
      category: input.category,
      content: cleanContent,
      normalizedHash,
      sourceConversationId: input.sourceConversationId ?? null,
      sourceExcerpt: input.sourceExcerpt ?? null,
      confidence: input.confidence,
      importanceScore: input.importanceScore,
      status: 'pending',
      conflictWithMemoryId: conflict.conflictWithId,
      conflictReason: conflict.conflictReason,
      expiresAt: input.expiresAt ?? null
    })

    await repos.memoryAudit.log({
      entityType: 'memory_candidate',
      entityId: created.id,
      action: 'extracted',
      newValueJson: JSON.stringify({
        category: created.category,
        importanceScore: created.importanceScore
      })
    })
    return toPersistedCandidate(created)
  }

  async function extractConversationNow(conversationId: string): Promise<{
    status: 'completed' | 'deferred' | 'skipped' | 'failed'
    createdCandidates: readonly PersistedMemoryCandidate[]
  }> {
    if (!settings.extractionEnabled || !deps.databaseManager.isReady()) {
      return { status: 'skipped', createdCandidates: [] }
    }
    if (activeExtractions.has(conversationId)) {
      return { status: 'skipped', createdCandidates: [] }
    }

    activeExtractions.add(conversationId)
    lastExtractionStatus = 'queued'
    const repos = deps.databaseManager.getRepositories()

    try {
      const msgPage = await repos.messages.listByConversation(conversationId, {
        limit: 50,
        offset: 0
      })
      const messages = msgPage.items
      if (messages.length === 0) {
        lastExtractionStatus = 'completed'
        return { status: 'skipped', createdCandidates: [] }
      }

      const latestSeq = messages[messages.length - 1].sequenceNumber
      const existingJob = await repos.memoryAudit.getExtractionJob(conversationId)
      if (
        existingJob &&
        existingJob.status === 'completed' &&
        existingJob.lastMessageSeq >= latestSeq
      ) {
        lastExtractionStatus = 'completed'
        return { status: 'skipped', createdCandidates: [] }
      }

      const attempts = (existingJob?.attempts ?? 0) + 1
      const outcome = await extractor.extractFromMessages(messages)
      if (!outcome.ok) {
        const nextStatus =
          outcome.reason === 'unavailable' || outcome.reason === 'timeout' ? 'deferred' : 'failed'
        lastExtractionStatus = nextStatus
        await repos.memoryAudit.upsertExtractionJob({
          conversationId,
          lastMessageSeq: latestSeq,
          status: nextStatus,
          attempts,
          lastError: outcome.message
        })
        deps.logger?.warn('memory', 'Conversation memory extraction deferred/failed', {
          conversationId: conversationId.slice(0, 8),
          reason: outcome.reason,
          httpStatus: outcome.httpStatus,
          durationMs: outcome.durationMs,
          attempts
        })
        return { status: nextStatus, createdCandidates: [] }
      }

      const createdCandidates: PersistedMemoryCandidate[] = []
      let lowScoreSkipped = 0
      let duplicateOrRejectedSkipped = 0
      for (const cand of outcome.candidates) {
        const importanceScore = scoreMemoryImportance({
          category: cand.category,
          content: cand.content,
          confidence: cand.confidence,
          isExplicitUserStatement: cand.isExplicitUserFact,
          isTemporary: cand.isTemporary
        })
        if (importanceScore < 0.35) {
          lowScoreSkipped += 1
          continue
        }
        const saved = await queueCandidateIfNovel({
          category: cand.category,
          content: cand.content,
          sourceConversationId: conversationId,
          sourceExcerpt: cand.sourceExcerpt,
          confidence: cand.confidence,
          importanceScore
        })
        if (saved) {
          createdCandidates.push(saved)
        } else {
          duplicateOrRejectedSkipped += 1
        }
      }

      await repos.memoryAudit.upsertExtractionJob({
        conversationId,
        lastMessageSeq: latestSeq,
        status: 'completed',
        attempts,
        lastError: null
      })
      lastExtractionStatus = 'completed'
      deps.logger?.info('memory', 'Conversation memory extraction completed', {
        conversationId: conversationId.slice(0, 8),
        httpStatus: outcome.httpStatus,
        durationMs: outcome.durationMs,
        rawCount: outcome.rawCount,
        validatedCount: outcome.candidates.length,
        persistedCount: createdCandidates.length,
        lowScoreSkipped,
        duplicateOrRejectedSkipped,
        rejectionReasons: outcome.rejectionReasons
      })
      if (createdCandidates.length > 0) {
        deps.onMemoryUpdated?.({ reason: 'extracted' })
      }
      return { status: 'completed', createdCandidates }
    } finally {
      activeExtractions.delete(conversationId)
    }
  }

  async function retryDeferredExtractions(): Promise<number> {
    if (!deps.databaseManager.isReady()) return 0
    const repos = deps.databaseManager.getRepositories()
    const deferred = await repos.memoryAudit.listDeferredJobs(5)
    let retried = 0
    for (const job of deferred) {
      if (job.attempts >= 8) continue
      const res = await extractConversationNow(job.conversationId)
      if (res.status === 'completed') retried += 1
    }
    return retried
  }

  return {
    getSettings(): MemorySettings {
      return { ...settings }
    },

    updateSettings(patch): MemorySettings {
      settings = {
        extractionEnabled:
          patch.extractionEnabled !== undefined
            ? patch.extractionEnabled
            : settings.extractionEnabled,
        retrievalEnabled:
          patch.retrievalEnabled !== undefined ? patch.retrievalEnabled : settings.retrievalEnabled,
        maxMemoriesPerPrompt:
          patch.maxMemoriesPerPrompt !== undefined
            ? Math.max(
                MEMORY_MIN_PER_PROMPT,
                Math.min(MEMORY_MAX_PER_PROMPT, Math.round(patch.maxMemoriesPerPrompt))
              )
            : settings.maxMemoriesPerPrompt
      }
      return { ...settings }
    },

    async getSnapshot(): Promise<MemoryRuntimeSnapshot> {
      if (!deps.databaseManager.isReady()) {
        return {
          settings: { ...settings },
          approvedCount: 0,
          pendingCount: 0,
          extractionModel: MEMORY_EXTRACTION_MODEL,
          lastExtractionStatus
        }
      }
      const repos = deps.databaseManager.getRepositories()
      const [approved, pending] = await Promise.all([
        repos.memory.list({ status: 'approved', limit: 1, offset: 0 }),
        repos.memoryCandidates.list({ status: 'pending', limit: 1, offset: 0 })
      ])
      return {
        settings: { ...settings },
        approvedCount: approved.total,
        pendingCount: pending.total,
        extractionModel: MEMORY_EXTRACTION_MODEL,
        lastExtractionStatus
      }
    },

    async retrieveForPrompt(query): Promise<{
      items: readonly RetrievedMemoryItem[]
      promptContext: string
    }> {
      if (!settings.retrievalEnabled || !deps.databaseManager.isReady()) {
        return { items: [], promptContext: '' }
      }
      const items = await getRetrievalService().retrieve(query, {
        maxResults: settings.maxMemoriesPerPrompt
      })
      return {
        items,
        promptContext: buildMemoryPromptContext(items)
      }
    },

    scheduleExtraction(conversationId): void {
      if (!settings.extractionEnabled || !deps.databaseManager.isReady()) return
      setTimeout(() => {
        void extractConversationNow(conversationId)
          .then((res) => {
            if (res.status === 'completed') {
              void retryDeferredExtractions()
            }
          })
          .catch((error) => {
            deps.logger?.warn('memory', 'Background memory extraction failed', { error })
          })
      }, 25)
    },

    extractConversationNow,

    retryDeferredExtractions,

    async handleExplicitCommand(
      commandText,
      conversationId
    ): Promise<ExplicitMemoryCommandResponse> {
      const trimmed = commandText.trim()
      const rememberMatch = trimmed.match(/^(?:please\s+)?remember(?:\s+that)?\s+(.+)$/i)
      if (rememberMatch && rememberMatch[1]) {
        const rawFact = sanitizeCandidateContent(rememberMatch[1])
        if (containsSensitiveCredentialOrPii(rawFact)) {
          return {
            handled: true,
            action: 'none',
            message: 'Refused to store sensitive credentials or secrets in memory.'
          }
        }
        const category = /\bprefer|preference|like|style\b/i.test(rawFact)
          ? 'preference'
          : /\bproject|repo|codebase\b/i.test(rawFact)
            ? 'project'
            : /\balways|never|respond\b/i.test(rawFact)
              ? 'instruction'
              : 'personal_fact'
        const importanceScore = scoreMemoryImportance({
          category,
          content: rawFact,
          confidence: 0.95,
          isExplicitUserStatement: true
        })
        const saved = await queueCandidateIfNovel({
          category,
          content: rawFact,
          sourceConversationId: conversationId ?? null,
          sourceExcerpt: trimmed.slice(0, 200),
          confidence: 0.95,
          importanceScore
        })
        if (!saved) {
          return {
            handled: true,
            action: 'none',
            message: 'This memory is already tracked or matches an existing item.'
          }
        }
        return {
          handled: true,
          action: 'remember_queued',
          candidate: saved,
          message: 'Memory candidate queued for your approval in Memory.'
        }
      }

      const forgetMatch = trimmed.match(/^(?:please\s+)?forget(?:\s+about|\s+that|\s+my)?\s+(.+)$/i)
      if (forgetMatch && forgetMatch[1]) {
        const repos = deps.databaseManager.getRepositories()
        const targetTokens = new Set(tokenizeMemoryText(forgetMatch[1]))
        const approved = await repos.memory.list({ status: 'approved', limit: 200, offset: 0 })
        let deletedCount = 0
        for (const item of approved.items) {
          const itemTokens = tokenizeMemoryText(item.content)
          const matches = itemTokens.filter((t) => targetTokens.has(t)).length
          if (matches >= Math.max(1, Math.min(2, targetTokens.size))) {
            if (await repos.memory.delete(item.id)) {
              deletedCount += 1
              await repos.memoryAudit.log({
                entityType: 'memory_item',
                entityId: item.id,
                action: 'explicit_forget'
              })
            }
          }
        }
        return {
          handled: true,
          action: 'forget_deleted',
          deletedCount,
          message:
            deletedCount > 0
              ? `Deleted ${deletedCount} matching approved ${deletedCount === 1 ? 'memory' : 'memories'}.`
              : 'No matching approved memories were found to delete.'
        }
      }

      return { handled: false, action: 'none', message: 'Not an explicit memory command.' }
    },

    async listApprovedMemories(options): Promise<PaginatedItems<PersistedMemoryItem>> {
      const repos = deps.databaseManager.getRepositories()
      const page = await repos.memory.list({
        status: 'approved',
        category: options?.category,
        search: options?.search,
        limit: options?.limit,
        offset: options?.offset
      })
      return {
        items: page.items.map(toPersistedMemoryItem),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        hasMore: page.hasMore
      }
    },

    async listCandidates(options): Promise<PaginatedItems<PersistedMemoryCandidate>> {
      const repos = deps.databaseManager.getRepositories()
      const page = await repos.memoryCandidates.list({
        status: options?.status ?? 'pending',
        limit: options?.limit,
        offset: options?.offset
      })
      return {
        items: page.items.map(toPersistedCandidate),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        hasMore: page.hasMore
      }
    },

    async approveCandidate(candidateId, options): Promise<PersistedMemoryItem | null> {
      const approved = await approvalService.approveCandidate(candidateId, options)
      return approved ? toPersistedMemoryItem(approved) : null
    },

    async approveCandidatesBatch(candidateIds): Promise<readonly PersistedMemoryItem[]> {
      const approved = await approvalService.approveBatch(candidateIds)
      return approved.map(toPersistedMemoryItem)
    },

    async rejectCandidate(candidateId): Promise<PersistedMemoryCandidate | null> {
      const rejected = await approvalService.rejectCandidate(candidateId)
      return rejected ? toPersistedCandidate(rejected) : null
    },

    async updateMemory(id, patch): Promise<PersistedMemoryItem | null> {
      const repos = deps.databaseManager.getRepositories()
      const existing = await repos.memory.getById(id)
      if (!existing) return null
      const cleanContent =
        patch.content !== undefined ? sanitizeCandidateContent(patch.content) : undefined
      if (cleanContent !== undefined && containsSensitiveCredentialOrPii(cleanContent)) {
        throw new Error('Refused to store sensitive credentials or secrets in memory.')
      }
      const updated = await repos.memory.update(id, {
        ...(cleanContent !== undefined ? { content: cleanContent } : {}),
        ...(patch.category !== undefined
          ? { category: sanitizeMemoryCategory(patch.category) }
          : {}),
        version: existing.version + 1
      })
      if (updated) {
        await repos.memoryAudit.log({
          entityType: 'memory_item',
          entityId: id,
          action: 'updated',
          newValueJson: JSON.stringify({ version: updated.version })
        })
      }
      return updated ? toPersistedMemoryItem(updated) : null
    },

    async deleteMemory(id): Promise<boolean> {
      const repos = deps.databaseManager.getRepositories()
      const deleted = await repos.memory.delete(id)
      if (deleted) {
        await repos.memoryAudit.log({
          entityType: 'memory_item',
          entityId: id,
          action: 'deleted'
        })
      }
      return deleted
    },

    async clearApprovedMemories(): Promise<number> {
      const repos = deps.databaseManager.getRepositories()
      const cleared = await repos.memory.clearApproved()
      if (cleared > 0) {
        await repos.memoryAudit.log({
          entityType: 'memory_settings',
          entityId: 'approved_memories',
          action: 'cleared',
          newValueJson: JSON.stringify({ cleared })
        })
      }
      return cleared
    }
  }
}
