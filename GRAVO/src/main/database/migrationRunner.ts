import type { DatabaseSync } from 'node:sqlite'
import type { MigrationDefinition, MigrationRunSummary } from './types'

export function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)
}

export function getAppliedMigrationVersions(db: DatabaseSync): Set<number> {
  ensureMigrationsTable(db)
  const rows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>
  return new Set(rows.map((r) => r.version))
}

export function runDatabaseMigrations(
  db: DatabaseSync,
  migrations: readonly MigrationDefinition[]
): MigrationRunSummary {
  ensureMigrationsTable(db)
  const sorted = [...migrations].sort((a, b) => a.version - b.version)

  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].version <= sorted[i - 1].version) {
      throw new Error(`Duplicate or non-monotonic migration version: ${sorted[i].version}`)
    }
  }

  const applied = getAppliedMigrationVersions(db)
  const appliedNow: number[] = []
  const insertStmt = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  )

  for (const migration of sorted) {
    if (applied.has(migration.version)) {
      continue
    }

    db.exec('BEGIN IMMEDIATE;')
    try {
      migration.up((sql) => db.exec(sql))
      insertStmt.run(migration.version, migration.name, new Date().toISOString())
      db.exec('COMMIT;')
      appliedNow.push(migration.version)
    } catch (error) {
      try {
        db.exec('ROLLBACK;')
      } catch {
        // Ignore rollback failure if transaction was already aborted.
      }
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Migration v${migration.version} (${migration.name}) failed; database left intact: ${reason}`,
        { cause: error }
      )
    }
  }

  const versionRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS currentVersion FROM schema_migrations')
    .get() as { currentVersion: number } | undefined

  return {
    appliedVersions: appliedNow,
    currentVersion: versionRow?.currentVersion ?? 0
  }
}
