/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDatabaseManager } from '../out-test/src/main/database/databaseManager.js'

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Number(sorted[idx].toFixed(3))
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    count: samples.length,
    medianMs: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3))
  }
}

async function run() {
  const dir = mkdtempSync(join(tmpdir(), 'gravo-bench-5a-'))
  const dbPath = join(dir, 'data', 'gravo.db')
  try {
    const initTimes = []
    for (let i = 0; i < 5; i += 1) {
      const iterPath = join(dir, `init_${i}.db`)
      const t0 = performance.now()
      const mgr = createDatabaseManager({ dbPath: iterPath })
      await mgr.initialize()
      initTimes.push(performance.now() - t0)
      await mgr.close()
    }

    const db = createDatabaseManager({ dbPath })
    await db.initialize()
    const repos = db.getRepositories()

    const convCreateTimes = []
    const convIds = []
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now()
      const c = await repos.conversations.create({ title: `Synthetic Conv ${i}` })
      convCreateTimes.push(performance.now() - t0)
      convIds.push(c.id)
    }

    const singleMsgTimes = []
    for (let i = 0; i < 100; i += 1) {
      const t0 = performance.now()
      await repos.messages.append({
        conversationId: convIds[0],
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Synthetic single message payload #${i} testing persistent latency.`
      })
      singleMsgTimes.push(performance.now() - t0)
    }

    const batchMsgTimes = []
    for (let b = 0; b < 25; b += 1) {
      const batch = Array.from({ length: 20 }, (_, j) => ({
        conversationId: convIds[1],
        role: j % 2 === 0 ? 'user' : 'assistant',
        content: `Synthetic batch message ${b}-${j} for throughput evaluation.`
      }))
      const t0 = performance.now()
      await repos.messages.appendBatch(batch)
      batchMsgTimes.push(performance.now() - t0)
    }

    const convListTimes = []
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now()
      await repos.conversations.list({ limit: 25, offset: 0 })
      convListTimes.push(performance.now() - t0)
    }

    const msgPageTimes = []
    for (let i = 0; i < 50; i += 1) {
      const t0 = performance.now()
      await repos.messages.listByConversation(convIds[1], { limit: 50, offset: (i % 10) * 50 })
      msgPageTimes.push(performance.now() - t0)
    }

    await db.close()
    const dbSizeBytes = statSync(dbPath).size

    const report = {
      timestamp: new Date().toISOString(),
      workload: {
        conversationsCreated: 50,
        singleMessagesInserted: 100,
        batchMessagesInserted: 500,
        totalPersistedMessages: 600
      },
      dbSizeBytes,
      latencies: {
        databaseInitialization: summarize(initTimes),
        conversationCreation: summarize(convCreateTimes),
        singleMessagePersistence: summarize(singleMsgTimes),
        batchMessagePersistence20Rows: summarize(batchMsgTimes),
        conversationRetrieval: summarize(convListTimes),
        paginatedMessageRetrieval: summarize(msgPageTimes)
      }
    }
    console.log(JSON.stringify(report, null, 2))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void run()
