import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { KnowledgeDocumentRecord, KnowledgeDocumentStatus } from '../types'

interface KnowledgeDocumentRow {
  id: string
  filename: string
  document_type: string
  source_ref: string | null
  content_hash: string
  file_size: number
  status: KnowledgeDocumentStatus
  created_at: string
  updated_at: string
  metadata_json: string | null
}

const VALID_DOCUMENT_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'indexed',
  'reindexing',
  'failed',
  'deleted'
])

function mapDocumentRow(row: KnowledgeDocumentRow): KnowledgeDocumentRecord {
  return {
    id: row.id,
    filename: row.filename,
    documentType: row.document_type,
    sourceRef: row.source_ref,
    contentHash: row.content_hash,
    fileSize: row.file_size,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    metadataJson: row.metadata_json
  }
}

export interface CreateKnowledgeDocumentInput {
  id?: string
  filename: string
  documentType: string
  sourceRef?: string | null
  contentHash: string
  fileSize: number
  status?: KnowledgeDocumentStatus
  metadataJson?: string | null
}

export interface DocumentRepository {
  create(input: CreateKnowledgeDocumentInput): Promise<KnowledgeDocumentRecord>
  getById(id: string): Promise<KnowledgeDocumentRecord | null>
  findByContentHash(contentHash: string): Promise<KnowledgeDocumentRecord | null>
  updateStatus(
    id: string,
    status: KnowledgeDocumentStatus,
    metadataJson?: string | null
  ): Promise<KnowledgeDocumentRecord | null>
  delete(id: string): Promise<boolean>
}

export function createDocumentRepository(db: DatabaseSync): DocumentRepository {
  const insertStmt = db.prepare(`
    INSERT INTO knowledge_documents (
      id, filename, document_type, source_ref, content_hash,
      file_size, status, created_at, updated_at, metadata_json
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const getByIdStmt = db.prepare(`
    SELECT id, filename, document_type, source_ref, content_hash,
           file_size, status, created_at, updated_at, metadata_json
    FROM knowledge_documents
    WHERE id = ?
  `)
  const findByHashStmt = db.prepare(`
    SELECT id, filename, document_type, source_ref, content_hash,
           file_size, status, created_at, updated_at, metadata_json
    FROM knowledge_documents
    WHERE content_hash = ?
  `)
  const updateStatusStmt = db.prepare(`
    UPDATE knowledge_documents
    SET status = ?, metadata_json = COALESCE(?, metadata_json), updated_at = ?
    WHERE id = ?
  `)
  const deleteStmt = db.prepare(`
    DELETE FROM knowledge_documents WHERE id = ?
  `)

  return {
    async create(input): Promise<KnowledgeDocumentRecord> {
      const status = input.status ?? 'pending'
      if (!VALID_DOCUMENT_STATUSES.has(status)) {
        throw new Error(`Invalid document status: ${String(status)}`)
      }
      if (!Number.isInteger(input.fileSize) || input.fileSize < 0) {
        throw new Error(`Invalid file size: ${String(input.fileSize)}`)
      }
      const id = input.id ?? randomUUID()
      const now = new Date().toISOString()
      insertStmt.run(
        id,
        input.filename,
        input.documentType,
        input.sourceRef ?? null,
        input.contentHash,
        input.fileSize,
        status,
        now,
        now,
        input.metadataJson ?? null
      )
      const row = getByIdStmt.get(id) as KnowledgeDocumentRow | undefined
      if (!row) {
        throw new Error('Failed to load newly inserted knowledge document.')
      }
      return mapDocumentRow(row)
    },

    async getById(id): Promise<KnowledgeDocumentRecord | null> {
      const row = getByIdStmt.get(id) as KnowledgeDocumentRow | undefined
      return row ? mapDocumentRow(row) : null
    },

    async findByContentHash(contentHash): Promise<KnowledgeDocumentRecord | null> {
      const row = findByHashStmt.get(contentHash) as KnowledgeDocumentRow | undefined
      return row ? mapDocumentRow(row) : null
    },

    async updateStatus(id, status, metadataJson): Promise<KnowledgeDocumentRecord | null> {
      if (!VALID_DOCUMENT_STATUSES.has(status)) {
        throw new Error(`Invalid document status: ${String(status)}`)
      }
      const res = updateStatusStmt.run(status, metadataJson ?? null, new Date().toISOString(), id)
      if (res.changes === 0) return null
      const row = getByIdStmt.get(id) as KnowledgeDocumentRow | undefined
      return row ? mapDocumentRow(row) : null
    },

    async delete(id): Promise<boolean> {
      const res = deleteStmt.run(id)
      return Number(res.changes) > 0
    }
  }
}
