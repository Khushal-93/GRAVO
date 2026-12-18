import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const repoRoot = process.cwd()

const { computeWordErrorRate, computeCharacterErrorRate } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'benchmarkEngine.js')
)
const { createAppLogger } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'backend', 'logger.js')
)
const { createTranscriptCorrectionService } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'transcriptCorrectionService.js')
)
const { createOllamaCorrectionAdapter } = require(
  join(repoRoot, 'out-test', 'src', 'main', 'voice', 'ollamaCorrectionAdapter.js')
)

Promise.resolve()
  .then(async () => {
    const corpusPath = join(repoRoot, 'docs', 'voice', 'phase-4j-correction-corpus.json')
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'))

    const logger = createAppLogger({ isDev: false })
    const adapter = createOllamaCorrectionAdapter()
    const availability = await adapter.checkAvailability('qwen3.5:4b')

    const detOnlyService = createTranscriptCorrectionService({
      logger,
      initialSettings: { enabled: true, useLocalLlm: false, model: 'qwen3.5:4b', timeoutMs: 4000 }
    })

    const fullService = createTranscriptCorrectionService({
      logger,
      ollamaAdapter: adapter,
      initialSettings: { enabled: true, useLocalLlm: true, model: 'qwen3.5:4b', timeoutMs: 12000 }
    })

    const rows = []
    let coldLatencyMs = null
    const warmLatenciesMs = []

    for (const item of corpus.items) {
      const baseWer = computeWordErrorRate(item.expectedTranscript, item.rawTranscript).wer
      const baseCer = computeCharacterErrorRate(item.expectedTranscript, item.rawTranscript).cer

      const detRes = await detOnlyService.correctTranscript(item.rawTranscript)
      const detWer = computeWordErrorRate(item.expectedTranscript, detRes.finalTranscript).wer
      const detCer = computeCharacterErrorRate(item.expectedTranscript, detRes.finalTranscript).cer

      let llmRes = null
      let llmLatencyMs = null
      if (availability.reachable && availability.modelAvailable) {
        const t0 = Date.now()
        llmRes = await fullService.correctTranscript(item.rawTranscript, {
          forceLlm: item.forceLlmEvaluation
        })
        llmLatencyMs = Date.now() - t0
        if (llmRes.correctionMethod === 'local-llm' || item.forceLlmEvaluation) {
          if (coldLatencyMs === null) coldLatencyMs = llmLatencyMs
          else warmLatenciesMs.push(llmLatencyMs)
        }
      }

      const finalText = llmRes ? llmRes.finalTranscript : detRes.finalTranscript
      const finalWer = computeWordErrorRate(item.expectedTranscript, finalText).wer
      const finalCer = computeCharacterErrorRate(item.expectedTranscript, finalText).cer

      const protectedOk = (item.protectedTokens || []).every((tok) =>
        finalText.toLowerCase().includes(tok.toLowerCase())
      )

      rows.push({
        id: item.id,
        language: item.language,
        category: item.category,
        isCleanControl: item.isCleanControl,
        detectedLanguage: (llmRes || detRes).language,
        methodUsed: (llmRes || detRes).correctionMethod,
        baselineWer: Number(baseWer.toFixed(4)),
        baselineCer: Number(baseCer.toFixed(4)),
        detWer: Number(detWer.toFixed(4)),
        detCer: Number(detCer.toFixed(4)),
        finalWer: Number(finalWer.toFixed(4)),
        finalCer: Number(finalCer.toFixed(4)),
        falseCorrection: item.isCleanControl && finalText !== item.expectedTranscript,
        protectedEntitiesPreserved: protectedOk,
        latencyMs: llmLatencyMs
      })
    }

    const cleanControls = rows.filter((r) => r.isCleanControl)
    const summary = {
      generatedAt: new Date().toISOString(),
      ollamaStatus: availability,
      itemCount: rows.length,
      meanBaselineWer: Number(
        (rows.reduce((a, r) => a + r.baselineWer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      meanDeterministicWer: Number(
        (rows.reduce((a, r) => a + r.detWer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      meanFinalWer: Number(
        (rows.reduce((a, r) => a + r.finalWer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      meanBaselineCer: Number(
        (rows.reduce((a, r) => a + r.baselineCer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      meanDeterministicCer: Number(
        (rows.reduce((a, r) => a + r.detCer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      meanFinalCer: Number(
        (rows.reduce((a, r) => a + r.finalCer, 0) / Math.max(1, rows.length)).toFixed(4)
      ),
      falseCorrectionCount: cleanControls.filter((r) => r.falseCorrection).length,
      cleanControlTotal: cleanControls.length,
      protectedEntityFailures: rows.filter((r) => !r.protectedEntitiesPreserved).length,
      coldOllamaLatencyMs: coldLatencyMs,
      medianWarmOllamaLatencyMs:
        warmLatenciesMs.length > 0
          ? [...warmLatenciesMs].sort((a, b) => a - b)[Math.floor(warmLatenciesMs.length / 2)]
          : null,
      rows
    }

    console.log(JSON.stringify(summary, null, 2))
  })
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
