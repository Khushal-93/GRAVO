import type { DatabaseManager } from '../database/databaseManager'
import type { MemoryCandidateRecord, MemoryItemRecord } from '../database/types'
import { detectMemoryDuplicateOrConflict } from './memoryConflictResolver'
import {
  computeNormalizedMemoryHash,
  sanitizeCandidateContent,
  sanitizeMemoryCategory
} from './memoryScoring'

export interface MemoryApprovalService {
  approveCandidate(
    candidateId: string,
    options?: { editedContent?: string; category?: string }
  ): Promise<MemoryItemRecord | null>
  approveBatch(candidateIds: readonly string[]): Promise<readonly MemoryItemRecord[]>
  rejectCandidate(candidateId: string): Promise<MemoryCandidateRecord | null>
}

export function createMemoryApprovalService(deps: {
  databaseManager: DatabaseManager
}): MemoryApprovalService {
  async function approveOne(
    candidateId: string,
    options?: { editedContent?: string; category?: string }
  ): Promise<MemoryItemRecord | null> {
    const repos = deps.databaseManager.getRepositories()
    const candidate = await repos.memoryCandidates.getById(candidateId)
    if (!candidate || candidate.status !== 'pending') {
      return null
    }

    const finalContent = sanitizeCandidateContent(options?.editedContent ?? candidate.content)
    if (!finalContent) {
      throw new Error('Approved memory content must not be empty.')
    }
    const finalCategory = sanitizeMemoryCategory(options?.category ?? candidate.category)
    const edited =
      options?.editedContent !== undefined && options.editedContent.trim() !== candidate.content

    const existingApproved = await repos.memory.list({ status: 'approved', limit: 200, offset: 0 })
    const conflictCheck = detectMemoryDuplicateOrConflict(
      finalContent,
      finalCategory,
      existingApproved.items
    )

    if (conflictCheck.isDuplicate && conflictCheck.duplicateOfId) {
      const existing = await repos.memory.getById(conflictCheck.duplicateOfId)
      if (existing) {
        const bumped = await repos.memory.update(existing.id, {
          confidence: Math.max(existing.confidence, candidate.confidence),
          importanceScore: Math.max(existing.importanceScore, candidate.importanceScore),
          version: existing.version + 1
        })
        await repos.memoryCandidates.markApproved(
          candidate.id,
          existing.id,
          finalContent,
          finalCategory
        )
        await repos.memoryAudit.log({
          entityType: 'memory_item',
          entityId: existing.id,
          action: 'updated',
          newValueJson: JSON.stringify({ candidateId: candidate.id, version: existing.version + 1 })
        })
        return bumped
      }
    }

    const created = await repos.memory.create({
      category: finalCategory,
      content: finalContent,
      sourceConversationId: candidate.sourceConversationId,
      confidence: candidate.confidence,
      importanceScore: candidate.importanceScore,
      status: 'approved',
      conflictStatus: conflictCheck.hasConflict ? 'resolved' : 'none',
      expiresAt: candidate.expiresAt
    })

    if (conflictCheck.hasConflict && conflictCheck.conflictWithId) {
      await repos.memory.update(conflictCheck.conflictWithId, {
        status: 'archived',
        conflictStatus: 'resolved',
        supersededById: created.id
      })
      await repos.memoryAudit.log({
        entityType: 'memory_item',
        entityId: conflictCheck.conflictWithId,
        action: 'conflict_resolved',
        newValueJson: JSON.stringify({ supersededById: created.id })
      })
    }

    await repos.memoryCandidates.markApproved(candidate.id, created.id, finalContent, finalCategory)
    await repos.memoryAudit.log({
      entityType: 'memory_candidate',
      entityId: candidate.id,
      action: edited ? 'edited_and_approved' : 'approved',
      newValueJson: JSON.stringify({
        memoryId: created.id,
        normalizedHash: computeNormalizedMemoryHash(finalContent)
      })
    })

    return created
  }

  return {
    approveCandidate: approveOne,
    async approveBatch(candidateIds): Promise<readonly MemoryItemRecord[]> {
      const approved: MemoryItemRecord[] = []
      for (const id of candidateIds) {
        const res = await approveOne(id)
        if (res) approved.push(res)
      }
      return approved
    },
    async rejectCandidate(candidateId): Promise<MemoryCandidateRecord | null> {
      const repos = deps.databaseManager.getRepositories()
      const rejected = await repos.memoryCandidates.markRejected(candidateId)
      if (!rejected) return null
      await repos.memoryAudit.log({
        entityType: 'memory_candidate',
        entityId: candidateId,
        action: 'rejected',
        newValueJson: JSON.stringify({ normalizedHash: rejected.normalizedHash })
      })
      return rejected
    }
  }
}
