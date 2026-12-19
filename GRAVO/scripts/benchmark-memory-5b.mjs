/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDatabaseManager } from '../out-test/src/main/database/databaseManager.js'
import { createMemoryManager } from '../out-test/src/main/memory/memoryManager.js'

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
  const dir = mkdtempSync(join(tmpdir(), 'gravo-bench-5b-'))
  const dbPath = join(dir, 'data', 'gravo.db')
  try {
    const db = createDatabaseManager({ dbPath })
    await db.initialize()
    const repos = db.getRepositories()
    const conv = await repos.conversations.create({ title: 'Benchmark Conversation' })
    await repos.messages.append({
      conversationId: conv.id,
      role: 'user',
      content: 'I am building GRAVO with Electron and TypeScript using local SQLite FTS5.'
    })

    const mgr = createMemoryManager({
      databaseManager: db,
      extractor: {
        extractFromMessages: async () => ({
          ok: true,
          model: 'qwen3.5:4b',
          candidates: [
            {
              category: 'project',
              content: 'GRAVO uses Electron, TypeScript, and local SQLite FTS5.',
              sourceExcerpt: 'building GRAVO with Electron and TypeScript',
              confidence: 0.94,
              isTemporary: false,
              isExplicitUserFact: true
            }
          ]
        })
      }
    })

    const extractTimes = []
    const t0 = performance.now()
    const extRes = await mgr.extractConversationNow(conv.id)
    extractTimes.push(performance.now() - t0)

    const approvalTimes = []
    for (const c of extRes.createdCandidates) {
      const a0 = performance.now()
      await mgr.approveCandidate(c.id)
      approvalTimes.push(performance.now() - a0)
    }

    // Seed 200 realistic approved memories for realistic FTS5 + weighted retrieval benchmark
    for (let i = 0; i < 200; i += 1) {
      await repos.memory.create({
        category: i % 2 === 0 ? 'project' : 'preference',
        content:
          i % 10 === 0
            ? `GRAVO module ${i} integrates Electron TypeScript and local speech pipelines.`
            : `Synthetic preference record #${i} for general formatting and workflow.`,
        confidence: 0.85,
        importanceScore: 0.5 + (i % 5) * 0.09,
        status: 'approved'
      })
    }

    const retrievalTimes = []
    let contextChars = 0
    for (let i = 0; i < 50; i += 1) {
      const r0 = performance.now()
      const res = await mgr.retrieveForPrompt('Electron TypeScript GRAVO speech')
      retrievalTimes.push(performance.now() - r0)
      contextChars = res.promptContext.length
    }

    await db.close()
    console.log(
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          approvedPoolSize: 201,
          promptContextChars: contextChars,
          latencies: {
            extractionPipelineSimulatedModel: summarize(extractTimes),
            candidateApproval: summarize(approvalTimes),
            retrievalFts5PlusRanking: summarize(retrievalTimes)
          }
        },
        null,
        2
      )
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

void run()
