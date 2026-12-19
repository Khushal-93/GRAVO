import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ConversationRecord, PaginatedResult, PaginationParams } from '../types'

interface ConversationRow {
  id: string
  title: string
  created_at: string
  updated_at: string
  archived_at: string | null
  metadata_json: string | null
}

function mapConversationRow(row: ConversationRow): ConversationRecord {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    metadataJson: row.metadata_json
  }
}

export interface CreateConversationInput {
  id?: string
  title: string
  metadataJson?: string | null
}

export interface ListConversationsOptions extends PaginationParams {
  includeArchived?: boolean
}

export interface ConversationRepository {
  create(input: CreateConversationInput): Promise<ConversationRecord>
  getById(id: string): Promise<ConversationRecord | null>
  list(options?: ListConversationsOptions): Promise<PaginatedResult<ConversationRecord>>
  rename(id: string, title: string): Promise<ConversationRecord | null>
  archive(id: string, archivedAt?: string | null): Promise<ConversationRecord | null>
  touch(id: string, updatedAt?: string): Promise<void>
  delete(id: string): Promise<boolean>
}

export function createConversationRepository(db: DatabaseSync): ConversationRepository {
  const insertStmt = db.prepare(`
    INSERT INTO conversations (id, title, created_at, updated_at, archived_at, metadata_json)
    VALUES (?, ?, ?, ?, NULL, ?)
  `)
  const getByIdStmt = db.prepare(`
    SELECT id, title, created_at, updated_at, archived_at, metadata_json
    FROM conversations
    WHERE id = ?
  `)
  const renameStmt = db.prepare(`
    UPDATE conversations
    SET title = ?, updated_at = ?
    WHERE id = ?
  `)
  const archiveStmt = db.prepare(`
    UPDATE conversations
    SET archived_at = ?, updated_at = ?
    WHERE id = ?
  `)
  const touchStmt = db.prepare(`
    UPDATE conversations
    SET updated_at = ?
    WHERE id = ?
  `)
  const deleteStmt = db.prepare(`
    DELETE FROM conversations
    WHERE id = ?
  `)
  const countActiveStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM conversations WHERE archived_at IS NULL
  `)
  const countAllStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM conversations
  `)
  const listActiveStmt = db.prepare(`
    SELECT id, title, created_at, updated_at, archived_at, metadata_json
    FROM conversations
    WHERE archived_at IS NULL
    ORDER BY updated_at DESC, rowid DESC
    LIMIT ? OFFSET ?
  `)
  const listAllStmt = db.prepare(`
    SELECT id, title, created_at, updated_at, archived_at, metadata_json
    FROM conversations
    ORDER BY updated_at DESC, rowid DESC
    LIMIT ? OFFSET ?
  `)

  return {
    async create(input): Promise<ConversationRecord> {
      const id = input.id ?? randomUUID()
      const now = new Date().toISOString()
      const title = input.title.trim() || 'New Conversation'
      insertStmt.run(id, title, now, now, input.metadataJson ?? null)
      const row = getByIdStmt.get(id) as ConversationRow | undefined
      if (!row) {
        throw new Error('Failed to load newly inserted conversation.')
      }
      return mapConversationRow(row)
    },

    async getById(id): Promise<ConversationRecord | null> {
      const row = getByIdStmt.get(id) as ConversationRow | undefined
      return row ? mapConversationRow(row) : null
    },

    async list(options): Promise<PaginatedResult<ConversationRecord>> {
      const includeArchived = options?.includeArchived ?? false
      const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
      const offset = Math.max(0, options?.offset ?? 0)
      const totalRow = (includeArchived ? countAllStmt.get() : countActiveStmt.get()) as {
        total: number
      }
      const total = totalRow?.total ?? 0
      const rows = (includeArchived
        ? listAllStmt.all(limit, offset)
        : listActiveStmt.all(limit, offset)) as unknown as ConversationRow[]
      return {
        items: rows.map(mapConversationRow),
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total
      }
    },

    async rename(id, title): Promise<ConversationRecord | null> {
      const cleanTitle = title.trim()
      if (!cleanTitle) {
        throw new Error('Conversation title must not be empty.')
      }
      const now = new Date().toISOString()
      const res = renameStmt.run(cleanTitle, now, id)
      if (res.changes === 0) return null
      const row = getByIdStmt.get(id) as ConversationRow | undefined
      return row ? mapConversationRow(row) : null
    },

    async archive(id, archivedAt): Promise<ConversationRecord | null> {
      const now = new Date().toISOString()
      const value = archivedAt === undefined ? now : archivedAt
      const res = archiveStmt.run(value, now, id)
      if (res.changes === 0) return null
      const row = getByIdStmt.get(id) as ConversationRow | undefined
      return row ? mapConversationRow(row) : null
    },

    async touch(id, updatedAt): Promise<void> {
      touchStmt.run(updatedAt ?? new Date().toISOString(), id)
    },

    async delete(id): Promise<boolean> {
      const res = deleteStmt.run(id)
      return Number(res.changes) > 0
    }
  }
}
