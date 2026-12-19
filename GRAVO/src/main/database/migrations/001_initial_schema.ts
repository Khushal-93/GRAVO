import type { MigrationDefinition } from '../types'

export const initialSchemaMigration: MigrationDefinition = {
  version: 1,
  name: 'initial_memory_and_conversation_schema',
  up(execSql): void {
    execSql(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        metadata_json TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_updated_at
        ON conversations(updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_conversations_archived_at
        ON conversations(archived_at);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system', 'tool')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        sequence_number INTEGER NOT NULL CHECK(sequence_number >= 1),
        metadata_json TEXT,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_conv_seq
        ON messages(conversation_id, sequence_number);

      CREATE INDEX IF NOT EXISTS idx_messages_conv_created
        ON messages(conversation_id, created_at);

      CREATE TABLE IF NOT EXISTS memory_items (
        id TEXT PRIMARY KEY NOT NULL,
        category TEXT NOT NULL CHECK(category IN ('preference', 'project', 'fact', 'instruction', 'event')),
        content TEXT NOT NULL,
        source_conversation_id TEXT,
        confidence REAL NOT NULL CHECK(confidence >= 0.0 AND confidence <= 1.0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_accessed_at TEXT,
        expires_at TEXT,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'archived', 'expired', 'deleted')),
        metadata_json TEXT,
        FOREIGN KEY (source_conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_items_status_category
        ON memory_items(status, category);

      CREATE INDEX IF NOT EXISTS idx_memory_items_expires_at
        ON memory_items(expires_at);

      CREATE TABLE IF NOT EXISTS knowledge_documents (
        id TEXT PRIMARY KEY NOT NULL,
        filename TEXT NOT NULL,
        document_type TEXT NOT NULL,
        source_ref TEXT,
        content_hash TEXT NOT NULL,
        file_size INTEGER NOT NULL CHECK(file_size >= 0),
        status TEXT NOT NULL CHECK(status IN ('pending', 'indexed', 'reindexing', 'failed', 'deleted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        metadata_json TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_docs_hash
        ON knowledge_documents(content_hash);

      CREATE INDEX IF NOT EXISTS idx_knowledge_docs_status
        ON knowledge_documents(status);

      CREATE TABLE IF NOT EXISTS document_chunks (
        id TEXT PRIMARY KEY NOT NULL,
        document_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL CHECK(chunk_index >= 0),
        content TEXT NOT NULL,
        token_count INTEGER CHECK(token_count IS NULL OR token_count >= 0),
        metadata_json TEXT,
        FOREIGN KEY (document_id) REFERENCES knowledge_documents(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_document_chunks_doc_idx
        ON document_chunks(document_id, chunk_index);
    `)
  }
}
