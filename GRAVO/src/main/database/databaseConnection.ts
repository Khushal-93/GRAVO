import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface OpenDatabaseOptions {
  dbPath: string
  busyTimeoutMs?: number
}

export interface DatabaseConnectionHandle {
  readonly db: DatabaseSync
  readonly dbPath: string
  readonly isInMemory: boolean
  close(): void
}

export function resolveDefaultDatabasePath(userDataDir: string): string {
  return join(userDataDir, 'data', 'gravo.db')
}

export function openDatabaseConnection(options: OpenDatabaseOptions): DatabaseConnectionHandle {
  const isInMemory = options.dbPath === ':memory:' || options.dbPath.startsWith('file::memory:')
  if (!isInMemory) {
    const dir = dirname(options.dbPath)
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
  }

  const db = new DatabaseSync(options.dbPath)
  const busyTimeoutMs = Math.max(500, Math.min(30000, options.busyTimeoutMs ?? 5000))

  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`)
  db.exec('PRAGMA foreign_keys = ON;')
  if (!isInMemory) {
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec('PRAGMA synchronous = NORMAL;')
  }
  db.exec('PRAGMA temp_store = MEMORY;')

  if (!isInMemory && existsSync(options.dbPath)) {
    try {
      chmodSync(options.dbPath, 0o600)
    } catch {
      // Windows NTFS ignores POSIX mode bits cleanly; keep best-effort cross-platform behavior.
    }
  }

  let closed = false
  return {
    db,
    dbPath: options.dbPath,
    isInMemory,
    close(): void {
      if (closed) return
      closed = true
      db.close()
    }
  }
}
