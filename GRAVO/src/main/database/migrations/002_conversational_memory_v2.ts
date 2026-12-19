import type { MigrationDefinition } from '../types'

export const conversationalMemoryV2Migration: MigrationDefinition = {
  version: 2,
  name: 'conversational_memory_v2_candidates_audit_fts5',
  up(execSql): void {
    execSql(`
      CREATE TABLE memory_items_v2 (
        id TEXT PRIMARY KEY NOT NULL,
        category TEXT NOT NULL CHECK(length(trim(category)) > 0),
        content TEXT NOT NULL,
        source_conversation_id TEXT,
        confidence REAL NOT NULL CHECK(confidence >= 0.0 AND confidence <= 1.0),
        importance_score REAL NOT NULL DEFAULT 0.5 CHECK(importance_score >= 0.0 AND importance_score <= 1.0),
        version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
        conflict_status TEXT NOT NULL DEFAULT 'none' CHECK(conflict_status IN ('none', 'potential_conflict', 'resolved')),
        superseded_by_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_accessed_at TEXT,
        expires_at TEXT,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'archived', 'expired', 'deleted')),
        metadata_json TEXT,
        FOREIGN KEY (source_conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
      );

      INSERT INTO memory_items_v2 (
        id, category, content, source_conversation_id, confidence,
        importance_score, version, conflict_status, superseded_by_id,
        created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
      )
      SELECT
        id, category, content, source_conversation_id, confidence,
        0.5, 1, 'none', NULL,
        created_at, updated_at, last_accessed_at, expires_at, status, metadata_json
      FROM memory_items;

      DROP TABLE memory_items;
      ALTER TABLE memory_items_v2 RENAME TO memory_items;

      CREATE INDEX IF NOT EXISTS idx_memory_items_status_category
        ON memory_items(status, category);

      CREATE INDEX IF NOT EXISTS idx_memory_items_expires_at
        ON memory_items(expires_at);

      CREATE INDEX IF NOT EXISTS idx_memory_items_importance
        ON memory_items(status, importance_score DESC, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS memory_items_fts USING fts5(
        memory_id UNINDEXED,
        category,
        content,
        tokenize='unicode61'
      );

      INSERT INTO memory_items_fts (memory_id, category, content)
      SELECT id, category, content
      FROM memory_items
      WHERE status = 'approved';

      CREATE TRIGGER IF NOT EXISTS trg_memory_items_ai AFTER INSERT ON memory_items
      WHEN NEW.status = 'approved'
      BEGIN
        INSERT INTO memory_items_fts (memory_id, category, content)
        VALUES (NEW.id, NEW.category, NEW.content);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_memory_items_au AFTER UPDATE ON memory_items
      BEGIN
        DELETE FROM memory_items_fts WHERE memory_id = OLD.id;
        INSERT INTO memory_items_fts (memory_id, category, content)
        SELECT NEW.id, NEW.category, NEW.content
        WHERE NEW.status = 'approved';
      END;

      CREATE TRIGGER IF NOT EXISTS trg_memory_items_ad AFTER DELETE ON memory_items
      BEGIN
        DELETE FROM memory_items_fts WHERE memory_id = OLD.id;
      END;

      CREATE TABLE IF NOT EXISTS memory_candidates (
        id TEXT PRIMARY KEY NOT NULL,
        category TEXT NOT NULL CHECK(length(trim(category)) > 0),
        content TEXT NOT NULL,
        normalized_hash TEXT NOT NULL,
        source_conversation_id TEXT,
        source_excerpt TEXT,
        confidence REAL NOT NULL CHECK(confidence >= 0.0 AND confidence <= 1.0),
        importance_score REAL NOT NULL CHECK(importance_score >= 0.0 AND importance_score <= 1.0),
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'deferred')),
        conflict_with_memory_id TEXT,
        conflict_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        reviewed_at TEXT,
        expires_at TEXT,
        approved_memory_id TEXT,
        FOREIGN KEY (source_conversation_id) REFERENCES conversations(id) ON DELETE SET NULL,
        FOREIGN KEY (conflict_with_memory_id) REFERENCES memory_items(id) ON DELETE SET NULL,
        FOREIGN KEY (approved_memory_id) REFERENCES memory_items(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_candidates_status
        ON memory_candidates(status, importance_score DESC, updated_at DESC);

      CREATE INDEX IF NOT EXISTS idx_memory_candidates_hash
        ON memory_candidates(normalized_hash);

      CREATE TABLE IF NOT EXISTS memory_audit_log (
        id TEXT PRIMARY KEY NOT NULL,
        entity_type TEXT NOT NULL CHECK(entity_type IN ('memory_item', 'memory_candidate', 'memory_settings')),
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        previous_value_json TEXT,
        new_value_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memory_audit_entity
        ON memory_audit_log(entity_type, entity_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS memory_extraction_jobs (
        conversation_id TEXT PRIMARY KEY NOT NULL,
        last_message_seq INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK(status IN ('pending', 'completed', 'deferred', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
    `)
  }
}
