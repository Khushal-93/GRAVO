import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { INITIAL_MEMORY_CATEGORIES } from '../../../shared/memory'
import type {
  MemoryCategory,
  MemoryConflictStatus,
  MemoryItemRecord,
  MemoryStatus,
  PaginatedResult,
  PaginationParams
} from '../types'

interface MemoryRow {
  id: string
  category: MemoryCategory
  content: string
  source_conversation_id: string | null
  confidence: number
  importance_score: number
  version: number
  conflict_status: MemoryConflictStatus
  superseded_by_id: string | null
  created_at: string
  updated_at: string
  last_accessed_at: string | null
  expires_at: string | null
  status: MemoryStatus
  metadata_json: string | null
}

const VALID_MEMORY_CATEGORIES: ReadonlySet<string> = new Set<string>(INITIAL_MEMORY_CATEGORIES)

const VALID_MEMORY_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'approved',
  'archived',
  'expired',
  'deleted'
])

function mapMemoryRow(row: MemoryRow): MemoryItemRecord {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    sourceConversationId: row.source_conversation_id,
    confidence: row.confidence,
    importanceScore: row.importance_score,
    version: row.version,
    conflictStatus: row.conflict_status,
    supersededById: row.superseded_by_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastAccessedAt: row.last_accessed_at,
    expiresAt: row.expires_at,
    status: row.status,
    metadataJson: row.metadata_json
  }
}

export interface CreateMemoryInput {
  id?: string
  category: MemoryCategory
  content: string
  sourceConversationId?: string | null
  confidence: number
  importanceScore?: number
  version?: number
  conflictStatus?: MemoryConflictStatus
  supersededById?: string | null
  status?: MemoryStatus
  expiresAt?: string | null
  metadataJson?: string | null
}

export interface UpdateMemoryInput {
  category?: MemoryCategory
  content?: string
  confidence?: number
  importanceScore?: number
  version?: number
  conflictStatus?: MemoryConflictStatus
  supersededById?: string | null
  status?: MemoryStatus
  lastAccessedAt?: string | null
  expiresAt?: string | null
  metadataJson?: string | null
}

export interface ListMemoryOptions extends PaginationParams {
  category?: MemoryCategory
  status?: MemoryStatus
  search?: string
}

export interface FtsSearchHit {
  item: MemoryItemRecord
  bm25Score: number
}

export interface MemoryRepository {
  create(input: CreateMemoryInput): Promise<MemoryItemRecord>
  getById(id: string): Promise<MemoryItemRecord | null>
  list(options?: ListMemoryOptions): Promise<PaginatedResult<MemoryItemRecord>>
  searchApprovedFts(ftsQuery: string, limit?: number): Promise<readonly FtsSearchHit[]>
  listApprovedCandidatesForRanking(limit?: number): Promise<readonly MemoryItemRecord[]>
  update(id: string, patch: UpdateMemoryInput): Promise<MemoryItemRecord | null>
  markAccessed(ids: readonly string[], accessedAt?: string): Promise<void>
  expireStale(nowIso?: string): Promise<number>
  clearApproved(): Promise<number>
  delete(id: string): Promise<boolean>
}

export function createMemoryRepository(db: DatabaseSync): MemoryRepository {
  const insertStmt = db.prepare(`
    INSERT INTO memory_items (
      id, category, content, source_conversation_id, confidence,
      importance_score, version, conflict_status, superseded_by_id,
      created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
  `)
  const getByIdStmt = db.prepare(`
    SELECT id, category, content, source_conversation_id, confidence,
           importance_score, version, conflict_status, superseded_by_id,
           created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
    FROM memory_items
    WHERE id = ?
  `)
  const updateStmt = db.prepare(`
    UPDATE memory_items
    SET category = ?, content = ?, confidence = ?, importance_score = ?,
        version = ?, conflict_status = ?, superseded_by_id = ?,
        status = ?, last_accessed_at = ?, expires_at = ?, metadata_json = ?, updated_at = ?
    WHERE id = ?
  `)
  const ftsSearchStmt = db.prepare(`
    SELECT m.id, m.category, m.content, m.source_conversation_id, m.confidence,
           m.importance_score, m.version, m.conflict_status, m.superseded_by_id,
           m.created_at, m.updated_at, m.last_accessed_at, m.expires_at, m.status, m.metadata_json,
           bm25(memory_items_fts) AS rank
    FROM memory_items_fts f
    JOIN memory_items m ON m.id = f.memory_id
    WHERE memory_items_fts MATCH ?
      AND m.status = 'approved'
      AND (m.expires_at IS NULL OR m.expires_at > ?)
    ORDER BY rank ASC, m.importance_score DESC
    LIMIT ?
  `)
  const listApprovedTopStmt = db.prepare(`
    SELECT id, category, content, source_conversation_id, confidence,
           importance_score, version, conflict_status, superseded_by_id,
           created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
    FROM memory_items
    WHERE status = 'approved'
      AND (expires_at IS NULL OR expires_at > ?)
    ORDER BY importance_score DESC, updated_at DESC
    LIMIT ?
  `)
  const touchAccessStmt = db.prepare(`
    UPDATE memory_items SET last_accessed_at = ? WHERE id = ?
  `)
  const expireStmt = db.prepare(`
    UPDATE memory_items
    SET status = 'expired', updated_at = ?
    WHERE expires_at IS NOT NULL
      AND expires_at <= ?
      AND status IN ('pending', 'approved')
  `)
  const clearApprovedStmt = db.prepare(`
    DELETE FROM memory_items WHERE status = 'approved'
  `)
  const deleteStmt = db.prepare(`
    DELETE FROM memory_items WHERE id = ?
  `)

  return {
    async create(input): Promise<MemoryItemRecord> {
      if (!VALID_MEMORY_CATEGORIES.has(input.category)) {
        throw new Error(`Invalid memory category: ${String(input.category)}`)
      }
      if (
        typeof input.confidence !== 'number' ||
        !Number.isFinite(input.confidence) ||
        input.confidence < 0 ||
        input.confidence > 1
      ) {
        throw new Error(`Invalid memory confidence (expected 0..1): ${String(input.confidence)}`)
      }
      const importanceScore = input.importanceScore ?? 0.5
      if (
        typeof importanceScore !== 'number' ||
        !Number.isFinite(importanceScore) ||
        importanceScore < 0 ||
        importanceScore > 1
      ) {
        throw new Error(
          `Invalid memory importanceScore (expected 0..1): ${String(importanceScore)}`
        )
      }
      const status = input.status ?? 'pending'
      if (!VALID_MEMORY_STATUSES.has(status)) {
        throw new Error(`Invalid memory status: ${String(status)}`)
      }
      const content = input.content.trim()
      if (!content) {
        throw new Error('Memory item content must not be empty.')
      }

      const id = input.id ?? randomUUID()
      const now = new Date().toISOString()
      insertStmt.run(
        id,
        input.category,
        content,
        input.sourceConversationId ?? null,
        input.confidence,
        importanceScore,
        input.version ?? 1,
        input.conflictStatus ?? 'none',
        input.supersededById ?? null,
        now,
        now,
        input.expiresAt ?? null,
        status,
        input.metadataJson ?? null
      )
      const row = getByIdStmt.get(id) as MemoryRow | undefined
      if (!row) {
        throw new Error('Failed to load newly inserted memory item.')
      }
      return mapMemoryRow(row)
    },

    async getById(id): Promise<MemoryItemRecord | null> {
      const row = getByIdStmt.get(id) as MemoryRow | undefined
      return row ? mapMemoryRow(row) : null
    },

    async list(options): Promise<PaginatedResult<MemoryItemRecord>> {
      const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
      const offset = Math.max(0, options?.offset ?? 0)
      const clauses: string[] = []
      const params: Array<string | number> = []

      if (options?.category) {
        if (!VALID_MEMORY_CATEGORIES.has(options.category)) {
          throw new Error(`Invalid memory category: ${String(options.category)}`)
        }
        clauses.push('category = ?')
        params.push(options.category)
      }
      if (options?.status) {
        if (!VALID_MEMORY_STATUSES.has(options.status)) {
          throw new Error(`Invalid memory status: ${String(options.status)}`)
        }
        clauses.push('status = ?')
        params.push(options.status)
      }
      if (options?.search && options.search.trim().length > 0) {
        clauses.push('LOWER(content) LIKE ?')
        params.push(`%${options.search.trim().toLowerCase()}%`)
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
      const totalRow = db
        .prepare(`SELECT COUNT(*) AS total FROM memory_items ${whereSql}`)
        .get(...params) as { total: number } | undefined
      const total = totalRow?.total ?? 0
      const rows = db
        .prepare(
          `SELECT id, category, content, source_conversation_id, confidence,
                  importance_score, version, conflict_status, superseded_by_id,
                  created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
           FROM memory_items ${whereSql}
           ORDER BY updated_at DESC, rowid DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, offset) as unknown as MemoryRow[]

      return {
        items: rows.map(mapMemoryRow),
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total
      }
    },

    async searchApprovedFts(ftsQuery, limit = 25): Promise<readonly FtsSearchHit[]> {
      if (!ftsQuery.trim()) return []
      const boundedLimit = Math.max(1, Math.min(100, limit))
      const nowIso = new Date().toISOString()
      const rows = ftsSearchStmt.all(ftsQuery, nowIso, boundedLimit) as unknown as Array<
        MemoryRow & { rank: number }
      >
      return rows.map((row) => ({
        item: mapMemoryRow(row),
        bm25Score: typeof row.rank === 'number' ? row.rank : 0
      }))
    },

    async listApprovedCandidatesForRanking(limit = 60): Promise<readonly MemoryItemRecord[]> {
      const boundedLimit = Math.max(1, Math.min(200, limit))
      const nowIso = new Date().toISOString()
      const rows = listApprovedTopStmt.all(nowIso, boundedLimit) as unknown as MemoryRow[]
      return rows.map(mapMemoryRow)
    },

    async update(id, patch): Promise<MemoryItemRecord | null> {
      const existing = getByIdStmt.get(id) as MemoryRow | undefined
      if (!existing) return null

      const nextCategory = patch.category ?? existing.category
      if (!VALID_MEMORY_CATEGORIES.has(nextCategory)) {
        throw new Error(`Invalid memory category: ${String(nextCategory)}`)
      }
      const nextConfidence = patch.confidence ?? existing.confidence
      if (
        typeof nextConfidence !== 'number' ||
        !Number.isFinite(nextConfidence) ||
        nextConfidence < 0 ||
        nextConfidence > 1
      ) {
        throw new Error(`Invalid memory confidence (expected 0..1): ${String(nextConfidence)}`)
      }
      const nextImportance = patch.importanceScore ?? existing.importance_score
      if (
        typeof nextImportance !== 'number' ||
        !Number.isFinite(nextImportance) ||
        nextImportance < 0 ||
        nextImportance > 1
      ) {
        throw new Error(`Invalid memory importanceScore (expected 0..1): ${String(nextImportance)}`)
      }
      const nextStatus = patch.status ?? existing.status
      if (!VALID_MEMORY_STATUSES.has(nextStatus)) {
        throw new Error(`Invalid memory status: ${String(nextStatus)}`)
      }
      const nextContent = (patch.content ?? existing.content).trim()
      if (!nextContent) {
        throw new Error('Memory item content must not be empty.')
      }

      const now = new Date().toISOString()
      updateStmt.run(
        nextCategory,
        nextContent,
        nextConfidence,
        nextImportance,
        patch.version ?? existing.version,
        patch.conflictStatus ?? existing.conflict_status,
        patch.supersededById !== undefined ? patch.supersededById : existing.superseded_by_id,
        nextStatus,
        patch.lastAccessedAt !== undefined ? patch.lastAccessedAt : existing.last_accessed_at,
        patch.expiresAt !== undefined ? patch.expiresAt : existing.expires_at,
        patch.metadataJson !== undefined ? patch.metadataJson : existing.metadata_json,
        now,
        id
      )
      const updated = getByIdStmt.get(id) as MemoryRow | undefined
      return updated ? mapMemoryRow(updated) : null
    },

    async markAccessed(ids, accessedAt): Promise<void> {
      if (ids.length === 0) return
      const now = accessedAt ?? new Date().toISOString()
      db.exec('BEGIN IMMEDIATE;')
      try {
        for (const id of ids) {
          touchAccessStmt.run(now, id)
        }
        db.exec('COMMIT;')
      } catch (error) {
        try {
          db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback failure.
        }
        throw error
      }
    },

    async expireStale(nowIso): Promise<number> {
      const now = nowIso ?? new Date().toISOString()
      const res = expireStmt.run(now, now)
      return Number(res.changes)
    },

    async clearApproved(): Promise<number> {
      const res = clearApprovedStmt.run()
      return Number(res.changes)
    },

    async delete(id): Promise<boolean> {
      const res = deleteStmt.run(id)
      return Number(res.changes) > 0
    }
  }
}
