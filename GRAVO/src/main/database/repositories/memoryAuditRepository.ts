import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type {
  MemoryAuditRecord,
  MemoryExtractionJobRecord,
  MemoryExtractionJobStatus
} from '../types'

interface AuditRow {
  id: string
  entity_type: 'memory_item' | 'memory_candidate' | 'memory_settings'
  entity_id: string
  action: string
  previous_value_json: string | null
  new_value_json: string | null
  created_at: string
}

interface JobRow {
  conversation_id: string
  last_message_seq: number
  status: MemoryExtractionJobStatus
  attempts: number
  last_error: string | null
  updated_at: string
}

export interface MemoryAuditRepository {
  log(entry: {
    entityType: 'memory_item' | 'memory_candidate' | 'memory_settings'
    entityId: string
    action: string
    previousValueJson?: string | null
    newValueJson?: string | null
  }): Promise<MemoryAuditRecord>
  listByEntity(entityId: string, limit?: number): Promise<readonly MemoryAuditRecord[]>
  getExtractionJob(conversationId: string): Promise<MemoryExtractionJobRecord | null>
  upsertExtractionJob(input: {
    conversationId: string
    lastMessageSeq: number
    status: MemoryExtractionJobStatus
    attempts: number
    lastError?: string | null
  }): Promise<void>
  listDeferredJobs(limit?: number): Promise<readonly MemoryExtractionJobRecord[]>
}

export function createMemoryAuditRepository(db: DatabaseSync): MemoryAuditRepository {
  const insertAuditStmt = db.prepare(`
    INSERT INTO memory_audit_log (
      id, entity_type, entity_id, action, previous_value_json, new_value_json, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const listByEntityStmt = db.prepare(`
    SELECT id, entity_type, entity_id, action, previous_value_json, new_value_json, created_at
    FROM memory_audit_log
    WHERE entity_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `)
  const getJobStmt = db.prepare(`
    SELECT conversation_id, last_message_seq, status, attempts, last_error, updated_at
    FROM memory_extraction_jobs
    WHERE conversation_id = ?
  `)
  const upsertJobStmt = db.prepare(`
    INSERT INTO memory_extraction_jobs (
      conversation_id, last_message_seq, status, attempts, last_error, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET
      last_message_seq = excluded.last_message_seq,
      status = excluded.status,
      attempts = excluded.attempts,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at
  `)
  const listDeferredStmt = db.prepare(`
    SELECT conversation_id, last_message_seq, status, attempts, last_error, updated_at
    FROM memory_extraction_jobs
    WHERE status IN ('deferred', 'failed', 'pending')
    ORDER BY updated_at ASC
    LIMIT ?
  `)

  return {
    async log(entry): Promise<MemoryAuditRecord> {
      const id = randomUUID()
      const createdAt = new Date().toISOString()
      insertAuditStmt.run(
        id,
        entry.entityType,
        entry.entityId,
        entry.action,
        entry.previousValueJson ?? null,
        entry.newValueJson ?? null,
        createdAt
      )
      return {
        id,
        entityType: entry.entityType,
        entityId: entry.entityId,
        action: entry.action,
        previousValueJson: entry.previousValueJson ?? null,
        newValueJson: entry.newValueJson ?? null,
        createdAt
      }
    },

    async listByEntity(entityId, limit = 25): Promise<readonly MemoryAuditRecord[]> {
      const rows = listByEntityStmt.all(
        entityId,
        Math.max(1, Math.min(100, limit))
      ) as unknown as AuditRow[]
      return rows.map((r) => ({
        id: r.id,
        entityType: r.entity_type,
        entityId: r.entity_id,
        action: r.action,
        previousValueJson: r.previous_value_json,
        newValueJson: r.new_value_json,
        createdAt: r.created_at
      }))
    },

    async getExtractionJob(conversationId): Promise<MemoryExtractionJobRecord | null> {
      const row = getJobStmt.get(conversationId) as JobRow | undefined
      return row
        ? {
            conversationId: row.conversation_id,
            lastMessageSeq: row.last_message_seq,
            status: row.status,
            attempts: row.attempts,
            lastError: row.last_error,
            updatedAt: row.updated_at
          }
        : null
    },

    async upsertExtractionJob(input): Promise<void> {
      upsertJobStmt.run(
        input.conversationId,
        input.lastMessageSeq,
        input.status,
        input.attempts,
        input.lastError ?? null,
        new Date().toISOString()
      )
    },

    async listDeferredJobs(limit = 10): Promise<readonly MemoryExtractionJobRecord[]> {
      const rows = listDeferredStmt.all(Math.max(1, Math.min(50, limit))) as unknown as JobRow[]
      return rows.map((row) => ({
        conversationId: row.conversation_id,
        lastMessageSeq: row.last_message_seq,
        status: row.status,
        attempts: row.attempts,
        lastError: row.last_error,
        updatedAt: row.updated_at
      }))
    }
  }
}
