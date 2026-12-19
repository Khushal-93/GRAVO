import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  MemoryCandidateRecord,
  MemoryCandidateStatus,
  PaginatedResult,
  PaginationParams
} from '../types'

interface CandidateRow {
  id: string
  category: string
  content: string
  normalized_hash: string
  source_conversation_id: string | null
  source_excerpt: string | null
  confidence: number
  importance_score: number
  status: MemoryCandidateStatus
  conflict_with_memory_id: string | null
  conflict_reason: string | null
  created_at: string
  updated_at: string
  reviewed_at: string | null
  expires_at: string | null
  approved_memory_id: string | null
}

function mapCandidateRow(row: CandidateRow): MemoryCandidateRecord {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    normalizedHash: row.normalized_hash,
    sourceConversationId: row.source_conversation_id,
    sourceExcerpt: row.source_excerpt,
    confidence: row.confidence,
    importanceScore: row.importance_score,
    status: row.status,
    conflictWithMemoryId: row.conflict_with_memory_id,
    conflictReason: row.conflict_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at,
    expiresAt: row.expires_at,
    approvedMemoryId: row.approved_memory_id
  }
}

export interface CreateCandidateInput {
  id?: string
  category: string
  content: string
  normalizedHash: string
  sourceConversationId?: string | null
  sourceExcerpt?: string | null
  confidence: number
  importanceScore: number
  status?: MemoryCandidateStatus
  conflictWithMemoryId?: string | null
  conflictReason?: string | null
  expiresAt?: string | null
}

export interface MemoryCandidateRepository {
  create(input: CreateCandidateInput): Promise<MemoryCandidateRecord>
  getById(id: string): Promise<MemoryCandidateRecord | null>
  findByNormalizedHash(normalizedHash: string): Promise<MemoryCandidateRecord | null>
  list(
    options?: PaginationParams & { status?: MemoryCandidateStatus }
  ): Promise<PaginatedResult<MemoryCandidateRecord>>
  markApproved(
    id: string,
    approvedMemoryId: string,
    editedContent?: string,
    category?: string
  ): Promise<MemoryCandidateRecord | null>
  markRejected(id: string): Promise<MemoryCandidateRecord | null>
}

export function createMemoryCandidateRepository(db: DatabaseSync): MemoryCandidateRepository {
  const insertStmt = db.prepare(`
    INSERT INTO memory_candidates (
      id, category, content, normalized_hash, source_conversation_id, source_excerpt,
      confidence, importance_score, status, conflict_with_memory_id, conflict_reason,
      created_at, updated_at, reviewed_at, expires_at, approved_memory_id
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)
  `)
  const getByIdStmt = db.prepare(`
    SELECT id, category, content, normalized_hash, source_conversation_id, source_excerpt,
           confidence, importance_score, status, conflict_with_memory_id, conflict_reason,
           created_at, updated_at, reviewed_at, expires_at, approved_memory_id
    FROM memory_candidates
    WHERE id = ?
  `)
  const findByHashStmt = db.prepare(`
    SELECT id, category, content, normalized_hash, source_conversation_id, source_excerpt,
           confidence, importance_score, status, conflict_with_memory_id, conflict_reason,
           created_at, updated_at, reviewed_at, expires_at, approved_memory_id
    FROM memory_candidates
    WHERE normalized_hash = ?
    ORDER BY updated_at DESC
    LIMIT 1
  `)
  const approveStmt = db.prepare(`
    UPDATE memory_candidates
    SET status = 'approved',
        content = COALESCE(?, content),
        category = COALESCE(?, category),
        approved_memory_id = ?,
        reviewed_at = ?,
        updated_at = ?
    WHERE id = ? AND status = 'pending'
  `)
  const rejectStmt = db.prepare(`
    UPDATE memory_candidates
    SET status = 'rejected',
        reviewed_at = ?,
        updated_at = ?
    WHERE id = ? AND status = 'pending'
  `)

  return {
    async create(input): Promise<MemoryCandidateRecord> {
      const id = input.id ?? randomUUID()
      const now = new Date().toISOString()
      insertStmt.run(
        id,
        input.category,
        input.content.trim(),
        input.normalizedHash,
        input.sourceConversationId ?? null,
        input.sourceExcerpt ?? null,
        input.confidence,
        input.importanceScore,
        input.status ?? 'pending',
        input.conflictWithMemoryId ?? null,
        input.conflictReason ?? null,
        now,
        now,
        input.expiresAt ?? null
      )
      const row = getByIdStmt.get(id) as CandidateRow | undefined
      if (!row) throw new Error('Failed to load newly inserted memory candidate.')
      return mapCandidateRow(row)
    },

    async getById(id): Promise<MemoryCandidateRecord | null> {
      const row = getByIdStmt.get(id) as CandidateRow | undefined
      return row ? mapCandidateRow(row) : null
    },

    async findByNormalizedHash(normalizedHash): Promise<MemoryCandidateRecord | null> {
      const row = findByHashStmt.get(normalizedHash) as CandidateRow | undefined
      return row ? mapCandidateRow(row) : null
    },

    async list(options): Promise<PaginatedResult<MemoryCandidateRecord>> {
      const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
      const offset = Math.max(0, options?.offset ?? 0)
      const hasStatus = options?.status !== undefined
      const whereSql = hasStatus ? 'WHERE status = ?' : ''
      const params: Array<string | number> = hasStatus ? [options.status!] : []

      const totalRow = db
        .prepare(`SELECT COUNT(*) AS total FROM memory_candidates ${whereSql}`)
        .get(...params) as { total: number } | undefined
      const total = totalRow?.total ?? 0
      const rows = db
        .prepare(
          `SELECT id, category, content, normalized_hash, source_conversation_id, source_excerpt,
                  confidence, importance_score, status, conflict_with_memory_id, conflict_reason,
                  created_at, updated_at, reviewed_at, expires_at, approved_memory_id
           FROM memory_candidates ${whereSql}
           ORDER BY importance_score DESC, updated_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as unknown as CandidateRow[]

      return {
        items: rows.map(mapCandidateRow),
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total
      }
    },

    async markApproved(
      id,
      approvedMemoryId,
      editedContent,
      category
    ): Promise<MemoryCandidateRecord | null> {
      const now = new Date().toISOString()
      const res = approveStmt.run(
        editedContent?.trim() ?? null,
        category ?? null,
        approvedMemoryId,
        now,
        now,
        id
      )
      if (res.changes === 0) return null
      const row = getByIdStmt.get(id) as CandidateRow | undefined
      return row ? mapCandidateRow(row) : null
    },

    async markRejected(id): Promise<MemoryCandidateRecord | null> {
      const now = new Date().toISOString()
      const res = rejectStmt.run(now, now, id)
      if (res.changes === 0) return null
      const row = getByIdStmt.get(id) as CandidateRow | undefined
      return row ? mapCandidateRow(row) : null
    }
  }
}
