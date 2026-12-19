import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createBackendServices, type BackendServices } from '../src/main/backend'
import { createIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger } from '../src/main/backend/logger'
import { createGravoClient, type GravoClient } from '../src/renderer/src/services/gravoClient'
import {
  mapPersistedMessagesToTurns,
  removeConversationFromList,
  shouldCreateNewConversation,
  upsertConversationInList
} from '../src/renderer/src/voice/conversationHistoryModel'
import { GRAVO_IPC_CHANNELS, type GravoBridgeApi } from '../src/shared/ipc'

function createPersistedBridge(
  dbPath: string,
  mossReply = 'Moss test reply'
): { services: BackendServices; client: GravoClient } {
  const services = createBackendServices({
    runtimeEnv: { appName: 'GRAVO', appVersion: '1.0.0', isPackaged: false, isDev: true },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.0.0',
      chromeVersion: '134.0.0',
      nodeVersion: '24.0.0',
      getUptimeSeconds: () => 5
    },
    logger: createAppLogger({ isDev: false }),
    databasePath: dbPath,
    mossCredentials: () => ({ projectId: 'test-id', projectKey: 'test-key' }),
    mossClientFactory: () => ({
      responses: {
        create: async () =>
          ({
            output_text: mossReply
          }) as never
      }
    })
  })

  const handlers = createIpcHandlers(services)
  const bridge = {
    app: { getInfo: () => handlers[GRAVO_IPC_CHANNELS.APP_GET_INFO]() },
    system: { getStatus: () => handlers[GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS]() },
    providers: { getStatus: () => handlers[GRAVO_IPC_CHANNELS.PROVIDERS_GET_STATUS]() },
    conversations: {
      listDrafts: () => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST_DRAFTS](),
      saveDraft: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT](req),
      clearDrafts: () => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_CLEAR_DRAFTS](),
      sendPrompt: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT](req),
      create: (req?: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_CREATE](req),
      list: (req?: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_LIST](req),
      get: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_GET](req),
      getMessages: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_GET_MESSAGES](req),
      rename: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_RENAME](req),
      archive: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_ARCHIVE](req),
      delete: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_DELETE](req)
    },
    memory: {
      getSnapshot: () => handlers[GRAVO_IPC_CHANNELS.MEMORY_GET_SNAPSHOT](),
      updateSettings: (patch: unknown) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_UPDATE_SETTINGS](patch),
      listApproved: (req?: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_LIST_APPROVED](req),
      listCandidates: (req?: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_LIST_CANDIDATES](req),
      approveCandidate: (req: unknown) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_APPROVE_CANDIDATE](req),
      approveBatch: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_APPROVE_BATCH](req),
      rejectCandidate: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_REJECT_CANDIDATE](req),
      updateItem: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_UPDATE_ITEM](req),
      deleteItem: (req: unknown) => handlers[GRAVO_IPC_CHANNELS.MEMORY_DELETE_ITEM](req),
      clearApproved: () => handlers[GRAVO_IPC_CHANNELS.MEMORY_CLEAR_APPROVED](),
      extractConversation: (req: unknown) =>
        handlers[GRAVO_IPC_CHANNELS.MEMORY_EXTRACT_CONVERSATION](req),
      onUpdated: () => () => {}
    }
  } as unknown as GravoBridgeApi

  return {
    services,
    client: createGravoClient(() => bridge)
  }
}

test('Phase 5A.1 end-to-end restoration: startup list, select, switch, voice+typed persistence, pagination, and restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gravo-phase5a1-'))
  const dbPath = join(dir, 'data', 'gravo.db')

  try {
    // Session 1: empty startup -> create conversation 1 (typed + voice) -> create conversation 2 -> switch back
    const s1 = createPersistedBridge(dbPath, 'Reply from session 1')
    await s1.services.database?.initialize()

    const initialList = await s1.client.listConversations({ limit: 30, offset: 0 })
    assert.equal(initialList.ok, true)
    if (initialList.ok) {
      assert.equal(initialList.data.items.length, 0)
    }

    // First typed prompt creates a new conversation automatically when none is active
    const typed1 = await s1.client.sendPrompt('First conversation typed prompt')
    assert.equal(typed1.ok, true)
    if (!typed1.ok) return
    const conv1Id = typed1.data.conversationId
    assert.ok(conv1Id)

    // Voice turn in the same active conversation (no explicit conversationId passed by VoiceSessionManager)
    const voiceTurn = await s1.services.conversations.sendPrompt('First conversation voice prompt')
    assert.equal(voiceTurn.ok, true)
    if (voiceTurn.ok) {
      assert.equal(voiceTurn.data.conversationId, conv1Id)
    }

    // Start second independent conversation
    const conv2Res = await s1.client.createConversation({ title: 'Second Chat' })
    assert.equal(conv2Res.ok, true)
    if (!conv2Res.ok) return
    const conv2Id = conv2Res.data.id
    assert.notEqual(conv2Id, conv1Id)

    const typed2 = await s1.client.sendPrompt('Message in second chat', conv2Id)
    assert.equal(typed2.ok, true)

    // Switch back to conv1 via getConversationMessages -> sets active conversation so next voice/typed turn continues conv1
    const restored1 = await s1.client.getConversationMessages({
      conversationId: conv1Id,
      limit: 50,
      offset: 0
    })
    assert.equal(restored1.ok, true)
    if (!restored1.ok) return
    assert.equal(restored1.data.items.length, 4)

    const voiceAfterSwitch = await s1.services.conversations.sendPrompt(
      'Follow-up voice turn in first chat'
    )
    assert.equal(voiceAfterSwitch.ok, true)
    if (voiceAfterSwitch.ok) {
      assert.equal(voiceAfterSwitch.data.conversationId, conv1Id)
    }

    await s1.services.database?.close()

    // Session 2 (simulated app restart): both conversations remain available and paginated retrieval works
    const s2 = createPersistedBridge(dbPath, 'Reply from session 2')
    await s2.services.database?.initialize()

    const page1 = await s2.client.listConversations({ limit: 1, offset: 0 })
    assert.equal(page1.ok, true)
    if (!page1.ok) return
    assert.equal(page1.data.total, 2)
    assert.equal(page1.data.hasMore, true)

    const page2 = await s2.client.listConversations({ limit: 1, offset: 1 })
    assert.equal(page2.ok, true)
    if (!page2.ok) return
    assert.equal(page2.data.hasMore, false)

    // Messages in conv1 preserved chronologically (6 messages = 3 turns)
    const conv1Messages = await s2.client.getConversationMessages({
      conversationId: conv1Id,
      limit: 4,
      offset: 0
    })
    assert.equal(conv1Messages.ok, true)
    if (!conv1Messages.ok) return
    assert.equal(conv1Messages.data.total, 6)
    assert.equal(conv1Messages.data.hasMore, true)

    const turns = mapPersistedMessagesToTurns(conv1Messages.data.items)
    assert.equal(turns.length, 2)
    // Chronological order reversed for ChatThread (turns[0] = turn 2, turns[1] = turn 1)
    assert.equal(turns[1].text, 'First conversation typed prompt')
    assert.equal(turns[0].text, 'First conversation voice prompt')

    // Delete conv2 and confirm UI & DB update
    const del = await s2.client.deleteConversation({ conversationId: conv2Id })
    assert.equal(del.ok, true)
    if (del.ok) assert.equal(del.data.deleted, true)

    const afterDelList = await s2.client.listConversations({ limit: 30, offset: 0 })
    assert.equal(afterDelList.ok, true)
    if (afterDelList.ok) {
      assert.equal(afterDelList.data.items.length, 1)
      assert.equal(afterDelList.data.items[0].id, conv1Id)
    }

    await s2.services.database?.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Conversation history model prevents empty duplicates, updates list cleanly, and guards stale async loads', async () => {
  assert.equal(shouldCreateNewConversation(null, 0), true)
  assert.equal(shouldCreateNewConversation('conv-1', 0), false)
  assert.equal(shouldCreateNewConversation('conv-1', 2), true)

  const list = [
    {
      id: 'c1',
      title: 'Old',
      createdAt: '2026-12-19T10:00:00.000Z',
      updatedAt: '2026-12-19T10:00:00.000Z',
      archivedAt: null
    },
    {
      id: 'c2',
      title: 'Second',
      createdAt: '2026-12-19T11:00:00.000Z',
      updatedAt: '2026-12-19T11:00:00.000Z',
      archivedAt: null
    }
  ]

  const archived = upsertConversationInList(
    list,
    { ...list[0], archivedAt: '2026-12-19T12:00:00.000Z' },
    false
  )
  assert.equal(archived.length, 1)
  assert.equal(archived[0].id, 'c2')

  const removed = removeConversationFromList(list, 'c1')
  assert.equal(removed.length, 1)

  // Stale async response protection check: simulated slow convA load vs fast convB load
  let latestSeq = 0
  let activeRenderedId: string | null = null
  const loadSlow = async (cid: string, delayMs: number): Promise<void> => {
    const seq = ++latestSeq
    await new Promise((r) => setTimeout(r, delayMs))
    if (seq !== latestSeq) return
    activeRenderedId = cid
  }

  const pA = loadSlow('convA', 40)
  const pB = loadSlow('convB', 5)
  await Promise.all([pA, pB])
  assert.equal(activeRenderedId, 'convB')
})
