import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DocumentChunkRecord } from '../types'

interface DocumentChunkRow {
  id: string
  document_id: string
  chunk_index: number
  content: string
  token_count: number | null
  metadata_json: string | null
}

function mapChunkRow(row: DocumentChunkRow): DocumentChunkRecord {
  return {
    id: row.id,
    documentId: row.document_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    tokenCount: row.token_count,
    metadataJson: row.metadata_json
  }
}

export interface CreateDocumentChunkInput {
  id?: string
  documentId: string
  chunkIndex: number
  content: string
  tokenCount?: number | null
  metadataJson?: string | null
}

export interface DocumentChunkRepository {
  insertMany(chunks: readonly CreateDocumentChunkInput[]): Promise<readonly DocumentChunkRecord[]>
  listByDocumentId(documentId: string): Promise<readonly DocumentChunkRecord[]>
  deleteByDocumentId(documentId: string): Promise<number>
}

export function createDocumentChunkRepository(db: DatabaseSync): DocumentChunkRepository {
  const insertStmt = db.prepare(`
    INSERT INTO document_chunks (id, document_id, chunk_index, content, token_count, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const listStmt = db.prepare(`
    SELECT id, document_id, chunk_index, content, token_count, metadata_json
    FROM document_chunks
    WHERE document_id = ?
    ORDER BY chunk_index ASC
  `)
  const deleteByDocStmt = db.prepare(`
    DELETE FROM document_chunks WHERE document_id = ?
  `)

  return {
    async insertMany(chunks): Promise<readonly DocumentChunkRecord[]> {
      if (chunks.length === 0) return []
      const created: DocumentChunkRecord[] = []

      db.exec('BEGIN IMMEDIATE;')
      try {
        for (const chunk of chunks) {
          const id = chunk.id ?? randomUUID()
          insertStmt.run(
            id,
            chunk.documentId,
            chunk.chunkIndex,
            chunk.content,
            chunk.tokenCount ?? null,
            chunk.metadataJson ?? null
          )
          created.push({
            id,
            documentId: chunk.documentId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            tokenCount: chunk.tokenCount ?? null,
            metadataJson: chunk.metadataJson ?? null
          })
        }
        db.exec('COMMIT;')
        return created
      } catch (error) {
        try {
          db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback error if transaction already aborted.
        }
        throw error
      }
    },

    async listByDocumentId(documentId): Promise<readonly DocumentChunkRecord[]> {
      const rows = listStmt.all(documentId) as unknown as DocumentChunkRow[]
      return rows.map(mapChunkRow)
    },

    async deleteByDocumentId(documentId): Promise<number> {
      const res = deleteByDocStmt.run(documentId)
      return Number(res.changes)
    }
  }
}
