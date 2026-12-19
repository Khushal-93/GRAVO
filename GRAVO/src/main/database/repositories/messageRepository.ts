import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { MessageRecord, MessageRole, PaginatedResult, PaginationParams } from '../types'

interface MessageRow {
  id: string
  conversation_id: string
  role: MessageRole
  content: string
  created_at: string
  sequence_number: number
  metadata_json: string | null
}

function mapMessageRow(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    sequenceNumber: row.sequence_number,
    metadataJson: row.metadata_json
  }
}

export interface AppendMessageInput {
  id?: string
  conversationId: string
  role: MessageRole
  content: string
  createdAt?: string
  metadataJson?: string | null
}

export interface MessageRepository {
  append(input: AppendMessageInput): Promise<MessageRecord>
  appendBatch(inputs: readonly AppendMessageInput[]): Promise<readonly MessageRecord[]>
  listByConversation(
    conversationId: string,
    pagination?: PaginationParams
  ): Promise<PaginatedResult<MessageRecord>>
  countByConversation(conversationId: string): Promise<number>
  deleteByConversation(conversationId: string): Promise<number>
}

export function createMessageRepository(db: DatabaseSync): MessageRepository {
  const nextSeqStmt = db.prepare(`
    SELECT COALESCE(MAX(sequence_number), 0) + 1 AS nextSeq
    FROM messages
    WHERE conversation_id = ?
  `)
  const insertStmt = db.prepare(`
    INSERT INTO messages (
      id, conversation_id, role, content, created_at, sequence_number, metadata_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const touchConversationStmt = db.prepare(`
    UPDATE conversations SET updated_at = ? WHERE id = ?
  `)
  const getByIdStmt = db.prepare(`
    SELECT id, conversation_id, role, content, created_at, sequence_number, metadata_json
    FROM messages
    WHERE id = ?
  `)
  const countStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM messages WHERE conversation_id = ?
  `)
  const listStmt = db.prepare(`
    SELECT id, conversation_id, role, content, created_at, sequence_number, metadata_json
    FROM messages
    WHERE conversation_id = ?
    ORDER BY sequence_number ASC
    LIMIT ? OFFSET ?
  `)
  const deleteByConvStmt = db.prepare(`
    DELETE FROM messages WHERE conversation_id = ?
  `)

  function insertOneSync(input: AppendMessageInput, explicitSeq?: number): MessageRecord {
    const id = input.id ?? randomUUID()
    const createdAt = input.createdAt ?? new Date().toISOString()
    const seqRow =
      explicitSeq === undefined
        ? (nextSeqStmt.get(input.conversationId) as { nextSeq: number } | undefined)
        : undefined
    const sequenceNumber = explicitSeq ?? seqRow?.nextSeq ?? 1

    insertStmt.run(
      id,
      input.conversationId,
      input.role,
      input.content,
      createdAt,
      sequenceNumber,
      input.metadataJson ?? null
    )
    touchConversationStmt.run(createdAt, input.conversationId)

    const row = getByIdStmt.get(id) as MessageRow | undefined
    if (!row) {
      throw new Error('Failed to load newly inserted message.')
    }
    return mapMessageRow(row)
  }

  return {
    async append(input): Promise<MessageRecord> {
      return insertOneSync(input)
    },

    async appendBatch(inputs): Promise<readonly MessageRecord[]> {
      if (inputs.length === 0) return []
      const inserted: MessageRecord[] = []
      const seqByConv = new Map<string, number>()

      db.exec('BEGIN IMMEDIATE;')
      try {
        for (const item of inputs) {
          let nextSeq = seqByConv.get(item.conversationId)
          if (nextSeq === undefined) {
            const row = nextSeqStmt.get(item.conversationId) as { nextSeq: number } | undefined
            nextSeq = row?.nextSeq ?? 1
          }
          const rec = insertOneSync(item, nextSeq)
          seqByConv.set(item.conversationId, nextSeq + 1)
          inserted.push(rec)
        }
        db.exec('COMMIT;')
        return inserted
      } catch (error) {
        try {
          db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback error if transaction already aborted.
        }
        throw error
      }
    },

    async listByConversation(conversationId, pagination): Promise<PaginatedResult<MessageRecord>> {
      const limit = Math.max(1, Math.min(200, pagination?.limit ?? 50))
      const offset = Math.max(0, pagination?.offset ?? 0)
      const countRow = countStmt.get(conversationId) as { total: number } | undefined
      const total = countRow?.total ?? 0
      const rows = listStmt.all(conversationId, limit, offset) as unknown as MessageRow[]
      return {
        items: rows.map(mapMessageRow),
        total,
        limit,
        offset,
        hasMore: offset + rows.length < total
      }
    },

    async countByConversation(conversationId): Promise<number> {
      const row = countStmt.get(conversationId) as { total: number } | undefined
      return row?.total ?? 0
    },

    async deleteByConversation(conversationId): Promise<number> {
      const res = deleteByConvStmt.run(conversationId)
      return Number(res.changes)
    }
  }
}
