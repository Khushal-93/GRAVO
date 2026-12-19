import type { AppLogger } from '../backend/logger'
import { openDatabaseConnection, type DatabaseConnectionHandle } from './databaseConnection'
import { runDatabaseMigrations } from './migrationRunner'
import { DATABASE_MIGRATIONS } from './migrations'
import {
  createConversationRepository,
  type ConversationRepository
} from './repositories/conversationRepository'
import {
  createDocumentChunkRepository,
  type DocumentChunkRepository
} from './repositories/documentChunkRepository'
import {
  createDocumentRepository,
  type DocumentRepository
} from './repositories/documentRepository'
import {
  createMemoryAuditRepository,
  type MemoryAuditRepository
} from './repositories/memoryAuditRepository'
import {
  createMemoryCandidateRepository,
  type MemoryCandidateRepository
} from './repositories/memoryCandidateRepository'
import { createMemoryRepository, type MemoryRepository } from './repositories/memoryRepository'
import { createMessageRepository, type MessageRepository } from './repositories/messageRepository'
import type { DatabaseHealth, MigrationDefinition, MigrationRunSummary } from './types'

export interface DatabaseRepositories {
  conversations: ConversationRepository
  messages: MessageRepository
  memory: MemoryRepository
  memoryCandidates: MemoryCandidateRepository
  memoryAudit: MemoryAuditRepository
  documents: DocumentRepository
  documentChunks: DocumentChunkRepository
}

export interface DatabaseManager {
  initialize(): Promise<MigrationRunSummary>
  isReady(): boolean
  getHealth(): DatabaseHealth
  getRepositories(): DatabaseRepositories
  withTransaction<T>(fn: (repos: DatabaseRepositories) => T): Promise<T>
  close(): Promise<void>
}

export function createDatabaseManager(options: {
  dbPath: string
  logger?: AppLogger
  migrations?: readonly MigrationDefinition[]
  busyTimeoutMs?: number
}): DatabaseManager {
  const migrations = options.migrations ?? DATABASE_MIGRATIONS
  let handle: DatabaseConnectionHandle | null = null
  let repositories: DatabaseRepositories | null = null
  let initPromise: Promise<MigrationRunSummary> | null = null
  let ready = false
  let schemaVersion = 0
  let lastError: string | undefined

  function buildRepositories(conn: DatabaseConnectionHandle): DatabaseRepositories {
    return {
      conversations: createConversationRepository(conn.db),
      messages: createMessageRepository(conn.db),
      memory: createMemoryRepository(conn.db),
      memoryCandidates: createMemoryCandidateRepository(conn.db),
      memoryAudit: createMemoryAuditRepository(conn.db),
      documents: createDocumentRepository(conn.db),
      documentChunks: createDocumentChunkRepository(conn.db)
    }
  }

  return {
    async initialize(): Promise<MigrationRunSummary> {
      if (ready && handle) {
        return { appliedVersions: [], currentVersion: schemaVersion }
      }
      if (initPromise) {
        return initPromise
      }

      initPromise = (async () => {
        try {
          handle = openDatabaseConnection({
            dbPath: options.dbPath,
            busyTimeoutMs: options.busyTimeoutMs
          })
          const summary = runDatabaseMigrations(handle.db, migrations)
          repositories = buildRepositories(handle)
          schemaVersion = summary.currentVersion
          ready = true
          lastError = undefined
          options.logger?.info('database', 'SQLite database initialized', {
            schemaVersion: summary.currentVersion,
            appliedCount: summary.appliedVersions.length,
            inMemory: handle.isInMemory
          })
          return summary
        } catch (error) {
          ready = false
          lastError = error instanceof Error ? error.message : String(error)
          options.logger?.error('database', 'SQLite initialization failed', { error })
          if (handle) {
            try {
              handle.close()
            } catch {
              // Ignore cleanup error after init failure.
            }
            handle = null
          }
          repositories = null
          throw error
        } finally {
          initPromise = null
        }
      })()

      return initPromise
    },

    isReady(): boolean {
      return ready && handle !== null && repositories !== null
    },

    getHealth(): DatabaseHealth {
      if (!ready || !handle) {
        return {
          ready: false,
          schemaVersion,
          journalMode: 'unavailable',
          foreignKeysEnabled: false,
          ...(lastError ? { errorMessage: lastError } : {})
        }
      }
      const fkRow = handle.db.prepare('PRAGMA foreign_keys;').get() as
        { foreign_keys?: number } | undefined
      const jmRow = handle.db.prepare('PRAGMA journal_mode;').get() as
        { journal_mode?: string } | undefined
      return {
        ready: true,
        schemaVersion,
        journalMode: jmRow?.journal_mode ?? (handle.isInMemory ? 'memory' : 'unknown'),
        foreignKeysEnabled: fkRow?.foreign_keys === 1
      }
    },

    getRepositories(): DatabaseRepositories {
      if (!ready || !repositories) {
        throw new Error('DatabaseManager is not initialized.')
      }
      return repositories
    },

    async withTransaction<T>(fn: (repos: DatabaseRepositories) => T): Promise<T> {
      if (!ready || !handle || !repositories) {
        throw new Error('DatabaseManager is not initialized.')
      }
      handle.db.exec('BEGIN IMMEDIATE;')
      try {
        const result = fn(repositories)
        handle.db.exec('COMMIT;')
        return result
      } catch (error) {
        try {
          handle.db.exec('ROLLBACK;')
        } catch {
          // Ignore rollback failure if transaction already aborted.
        }
        throw error
      }
    },

    async close(): Promise<void> {
      ready = false
      repositories = null
      if (handle) {
        handle.close()
        handle = null
        options.logger?.info('database', 'SQLite database closed')
      }
    }
  }
}
