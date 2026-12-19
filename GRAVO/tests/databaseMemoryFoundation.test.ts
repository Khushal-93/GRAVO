import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createBackendServices } from '../src/main/backend'
import { createIpcHandlers, registerIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import type { ProviderManager } from '../src/main/backend/providers/providerManager'
import { createConversationService } from '../src/main/backend/services/conversationService'
import { createDatabaseManager } from '../src/main/database/databaseManager'
import { DATABASE_MIGRATIONS } from '../src/main/database/migrations'
import type { MigrationDefinition } from '../src/main/database/types'
import { GRAVO_IPC_CHANNELS } from '../src/shared/ipc'

function createTempDbPath(prefix = 'gravo-phase5a-'): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return { dir, dbPath: join(dir, 'data', 'gravo.db') }
}

function createMockProviderManager(replyText = 'Mock assistant reply.'): ProviderManager {
  return {
    generateResponse: async () => ({
      ok: true,
      providerId: 'moss',
      providerName: 'Moss Inference',
      model: 'moss/fastlane-1',
      text: replyText,
      fallbackUsed: false
    }),
    getRegistryStatus: () => ({
      overallState: 'connected',
      activeProviderId: 'moss',
      providers: []
    })
  }
}

test('DatabaseManager initializes SQLite on disk, enforces foreign keys, reopens cleanly, and closes safely', async () => {
  const { dir, dbPath } = createTempDbPath()
  try {
    const db1 = createDatabaseManager({ dbPath })
    const summary1 = await db1.initialize()
    assert.equal(summary1.currentVersion, 2)
    assert.deepEqual(summary1.appliedVersions, [1, 2])
    assert.equal(db1.isReady(), true)
    assert.equal(existsSync(dbPath), true)

    const health1 = db1.getHealth()
    assert.equal(health1.ready, true)
    assert.equal(health1.schemaVersion, 2)
    assert.equal(health1.journalMode.toLowerCase(), 'wal')
    assert.equal(health1.foreignKeysEnabled, true)

    const repos1 = db1.getRepositories()
    const created = await repos1.conversations.create({ title: 'Persistent Test' })
    await repos1.messages.append({
      conversationId: created.id,
      role: 'user',
      content: 'Hello across restart'
    })

    await db1.close()
    assert.equal(db1.isReady(), false)
    assert.equal(db1.getHealth().ready, false)

    // Reopen existing database and verify idempotent migration + preserved data
    const db2 = createDatabaseManager({ dbPath })
    const summary2 = await db2.initialize()
    assert.equal(summary2.currentVersion, 2)
    assert.deepEqual(summary2.appliedVersions, [])

    const repos2 = db2.getRepositories()
    const fetched = await repos2.conversations.getById(created.id)
    assert.equal(fetched?.title, 'Persistent Test')
    const messages = await repos2.messages.listByConversation(created.id)
    assert.equal(messages.items.length, 1)
    assert.equal(messages.items[0].content, 'Hello across restart')

    // Foreign key enforcement blocks orphan messages
    await assert.rejects(() =>
      repos2.messages.append({
        conversationId: 'missing-conv-id',
        role: 'user',
        content: 'Should fail FK'
      })
    )

    // Duplicate primary ID is rejected
    await assert.rejects(() =>
      repos2.conversations.create({ id: created.id, title: 'Duplicate ID' })
    )

    await db2.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Migration failure rolls back atomically and preserves existing user data without deleting DB', async () => {
  const { dir, dbPath } = createTempDbPath()
  try {
    const db1 = createDatabaseManager({ dbPath })
    await db1.initialize()
    const conv = await db1.getRepositories().conversations.create({ title: 'Preserve Me' })
    await db1.close()

    const failingMigration: MigrationDefinition = {
      version: 3,
      name: 'failing_v3',
      up(execSql): void {
        execSql('CREATE TABLE temp_partial (id TEXT PRIMARY KEY);')
        execSql('INSERT INTO non_existent_table VALUES (1);')
      }
    }

    const db2 = createDatabaseManager({
      dbPath,
      migrations: [...DATABASE_MIGRATIONS, failingMigration]
    })
    await assert.rejects(() => db2.initialize(), /Migration v3 \(failing_v3\) failed/)
    assert.equal(db2.isReady(), false)
    assert.equal(existsSync(dbPath), true)

    // Reopen with valid migrations -> user data intact at v2
    const db3 = createDatabaseManager({ dbPath })
    const summary3 = await db3.initialize()
    assert.equal(summary3.currentVersion, 2)
    const preserved = await db3.getRepositories().conversations.getById(conv.id)
    assert.equal(preserved?.title, 'Preserve Me')
    await db3.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('withTransaction rolls back partial writes on error', async () => {
  const db = createDatabaseManager({ dbPath: ':memory:' })
  await db.initialize()

  await assert.rejects(
    () =>
      db.withTransaction((repos) => {
        void repos.conversations.create({ id: 'tx-conv-1', title: 'Should Rollback' })
        throw new Error('Abort transaction')
      }),
    /Abort transaction/
  )

  const check = await db.getRepositories().conversations.getById('tx-conv-1')
  assert.equal(check, null)
  await db.close()
})

test('ConversationService persists ordered turns across restarts, supports CRUD + pagination, and never fakes failed writes', async () => {
  const { dir, dbPath } = createTempDbPath()
  try {
    const db1 = createDatabaseManager({ dbPath })
    await db1.initialize()
    const svc1 = createConversationService(createMockProviderManager('First reply'), {
      databaseManager: db1
    })

    const created = await svc1.createConversation({ title: 'Project Alpha' })
    assert.equal(created.ok, true)
    if (!created.ok) return

    const turn1 = await svc1.sendPrompt('First question', { conversationId: created.data.id })
    assert.equal(turn1.ok, true)
    if (!turn1.ok) return
    assert.equal(turn1.data.persisted, true)
    assert.equal(turn1.data.conversationId, created.data.id)

    const turn2 = await svc1.sendPrompt('Second question', { conversationId: created.data.id })
    assert.equal(turn2.ok, true)

    await db1.close()

    // Reopen and verify ordered retrieval + pagination + rename + archive + cascade delete
    const db2 = createDatabaseManager({ dbPath })
    await db2.initialize()
    const svc2 = createConversationService(createMockProviderManager('Later reply'), {
      databaseManager: db2
    })

    const page1 = await svc2.getMessages({
      conversationId: created.data.id,
      limit: 2,
      offset: 0
    })
    assert.equal(page1.ok, true)
    if (!page1.ok) return
    assert.equal(page1.data.total, 4)
    assert.equal(page1.data.hasMore, true)
    assert.deepEqual(
      page1.data.items.map((m) => [m.sequenceNumber, m.role, m.content]),
      [
        [1, 'user', 'First question'],
        [2, 'assistant', 'First reply']
      ]
    )

    const page2 = await svc2.getMessages({
      conversationId: created.data.id,
      limit: 2,
      offset: 2
    })
    assert.equal(page2.ok, true)
    if (!page2.ok) return
    assert.equal(page2.data.hasMore, false)
    assert.deepEqual(
      page2.data.items.map((m) => [m.sequenceNumber, m.role, m.content]),
      [
        [3, 'user', 'Second question'],
        [4, 'assistant', 'First reply']
      ]
    )

    const renamed = await svc2.renameConversation({
      conversationId: created.data.id,
      title: 'Project Alpha Renamed'
    })
    assert.equal(renamed.ok, true)
    if (renamed.ok) assert.equal(renamed.data.title, 'Project Alpha Renamed')

    const archived = await svc2.archiveConversation({
      conversationId: created.data.id,
      archived: true
    })
    assert.equal(archived.ok, true)
    if (archived.ok) assert.ok(archived.data.archivedAt !== null)

    const activeOnly = await svc2.listConversations({ includeArchived: false })
    assert.equal(activeOnly.ok, true)
    if (activeOnly.ok) assert.equal(activeOnly.data.items.length, 0)

    const withArchived = await svc2.listConversations({ includeArchived: true })
    assert.equal(withArchived.ok, true)
    if (withArchived.ok) assert.equal(withArchived.data.items.length, 1)

    const deleted = await svc2.deleteConversation({ conversationId: created.data.id })
    assert.equal(deleted.ok, true)
    if (deleted.ok) assert.equal(deleted.data.deleted, true)

    // Verify cascaded message cleanup
    const orphanCount = await db2.getRepositories().messages.countByConversation(created.data.id)
    assert.equal(orphanCount, 0)

    // Verify closed DB never falsely reports prompt turn as persisted
    await db2.close()
    const failedTurn = await svc2.sendPrompt('Should fail persistence')
    assert.equal(failedTurn.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MemoryRepository enforces categories, confidence bounds, CRUD, and expiration cleanly', async () => {
  const db = createDatabaseManager({ dbPath: ':memory:' })
  await db.initialize()
  const repos = db.getRepositories()

  const conv = await repos.conversations.create({ title: 'Memory Provenance' })
  const mem = await repos.memory.create({
    category: 'preference',
    content: 'Prefer concise TypeScript answers.',
    sourceConversationId: conv.id,
    confidence: 0.92,
    status: 'approved',
    expiresAt: '2026-01-01T00:00:00.000Z'
  })
  assert.equal(mem.category, 'preference')
  assert.equal(mem.confidence, 0.92)

  const loaded = await repos.memory.getById(mem.id)
  assert.equal(loaded?.content, 'Prefer concise TypeScript answers.')

  const updated = await repos.memory.update(mem.id, { confidence: 0.98, status: 'approved' })
  assert.equal(updated?.confidence, 0.98)

  const expiredCount = await repos.memory.expireStale('2026-06-01T00:00:00.000Z')
  assert.equal(expiredCount, 1)
  const afterExpire = await repos.memory.getById(mem.id)
  assert.equal(afterExpire?.status, 'expired')

  await assert.rejects(() =>
    repos.memory.create({
      category: 'invalid_cat' as never,
      content: 'Bad category',
      confidence: 0.5
    })
  )
  await assert.rejects(() =>
    repos.memory.create({
      category: 'fact',
      content: 'Out of range confidence',
      confidence: 1.5
    })
  )

  assert.equal(await repos.memory.delete(mem.id), true)
  assert.equal(await repos.memory.getById(mem.id), null)
  await db.close()
})

test('DocumentRepository and DocumentChunkRepository handle ordered chunks, duplicate hashes, re-indexing, and cascade delete', async () => {
  const db = createDatabaseManager({ dbPath: ':memory:' })
  await db.initialize()
  const repos = db.getRepositories()

  const doc = await repos.documents.create({
    filename: 'architecture.md',
    documentType: 'markdown',
    sourceRef: 'managed://docs/architecture.md',
    contentHash: 'sha256_abc123',
    fileSize: 4096,
    status: 'pending'
  })

  await repos.documentChunks.insertMany([
    { documentId: doc.id, chunkIndex: 1, content: 'Second chunk', tokenCount: 2 },
    { documentId: doc.id, chunkIndex: 0, content: 'First chunk', tokenCount: 2 }
  ])

  const ordered = await repos.documentChunks.listByDocumentId(doc.id)
  assert.deepEqual(
    ordered.map((c) => [c.chunkIndex, c.content]),
    [
      [0, 'First chunk'],
      [1, 'Second chunk']
    ]
  )

  // Duplicate content hash blocked cleanly & lookup finds original
  const dup = await repos.documents.findByContentHash('sha256_abc123')
  assert.equal(dup?.id, doc.id)
  await assert.rejects(() =>
    repos.documents.create({
      filename: 'architecture-copy.md',
      documentType: 'markdown',
      contentHash: 'sha256_abc123',
      fileSize: 4096
    })
  )

  // Re-indexing status transition
  const reindexing = await repos.documents.updateStatus(doc.id, 'reindexing')
  assert.equal(reindexing?.status, 'reindexing')
  const indexed = await repos.documents.updateStatus(doc.id, 'indexed')
  assert.equal(indexed?.status, 'indexed')

  // Deleting document removes associated chunks atomically
  assert.equal(await repos.documents.delete(doc.id), true)
  const remainingChunks = await repos.documentChunks.listByDocumentId(doc.id)
  assert.equal(remainingChunks.length, 0)

  await db.close()
})

test('IPC security enforces senderFrame, payload validation, parameterized safety, and zero sensitive log leakage', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: true, sink: (r) => logs.push(r) })
  const services = createBackendServices({
    runtimeEnv: { appName: 'GRAVO', appVersion: '1.0.0', isPackaged: false, isDev: true },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.0.0',
      chromeVersion: '134.0.0',
      nodeVersion: '24.0.0',
      getUptimeSeconds: () => 1
    },
    logger,
    databasePath: ':memory:'
  })
  await services.database?.initialize()

  const handlers = createIpcHandlers(services)

  // Reject SQL-like / oversized / unexpected payloads
  const badList = await handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST]({ limit: 999 })
  assert.equal(badList.ok, false)

  const badRename = await handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME]({
    conversationId: 'c1',
    title: '',
    extraSql: 'DROP TABLE conversations;'
  })
  assert.equal(badRename.ok, false)

  // SQL injection string in conversationId is strictly parameterized and never executes SQL
  const sqliGet = await handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_GET]({
    conversationId: "' OR '1'='1'; DROP TABLE conversations;--"
  })
  assert.equal(sqliGet.ok, false)
  if (!sqliGet.ok) assert.equal(sqliGet.error.code, 'INVALID_ARGUMENT')

  // Untrusted senderFrame rejected by registerIpcHandlers
  const registered: Record<
    string,
    (event: { senderFrame: unknown }, payload?: unknown) => unknown
  > = {}
  registerIpcHandlers(
    {
      removeHandler: () => undefined,
      handle(
        channel: string,
        listener: (event: { senderFrame: unknown }, payload?: unknown) => unknown
      ) {
        registered[channel] = listener
      }
    } as never,
    services
  )
  const untrustedRes = (await registered[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST](
    { senderFrame: null },
    { limit: 10 }
  )) as { ok: boolean; error?: { code: string } }
  assert.equal(untrustedRes.ok, false)
  assert.equal(untrustedRes.error?.code, 'UNAUTHORIZED')

  // Ensure no generic SQL channel exists and sensitive text fields are redacted in logs
  assert.equal('gravo:db:query' in handlers, false)
  logger.info('conversations', 'Test redaction check', {
    prompt: 'Sensitive secret user prompt',
    content: 'Sensitive private message content'
  })
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('Sensitive secret user prompt'), false)
  assert.equal(serializedLogs.includes('Sensitive private message content'), false)

  await services.database?.close()
})
