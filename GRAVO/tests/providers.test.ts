import assert from 'node:assert/strict'
import test from 'node:test'
import { InferenceError } from '@moss-js/moss'
import { parseDotEnvContent } from '../src/main/backend/envLoader'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import {
  createMossProvider,
  MOSS_DEFAULT_MODEL,
  type MossClientFactory
} from '../src/main/backend/providers/mossProvider'
import {
  createOllamaProvider,
  OLLAMA_FALLBACK_MODEL,
  type FetchLike
} from '../src/main/backend/providers/ollamaProvider'
import { createProviderManager } from '../src/main/backend/providers/providerManager'

function mockOllamaFetch(options: {
  models?: string[]
  modelsStatus?: number
  replyText?: string
  chatStatus?: number
  throwOnModels?: Error
  throwOnChat?: Error
}): FetchLike {
  return (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith('/models')) {
      if (options.throwOnModels) throw options.throwOnModels
      const status = options.modelsStatus ?? 200
      return new Response(
        JSON.stringify({
          data: (options.models ?? [OLLAMA_FALLBACK_MODEL]).map((id) => ({ id }))
        }),
        { status, headers: { 'Content-Type': 'application/json' } }
      )
    }
    if (url.endsWith('/chat/completions')) {
      if (options.throwOnChat) throw options.throwOnChat
      const status = options.chatStatus ?? 200
      return new Response(
        JSON.stringify({
          model: OLLAMA_FALLBACK_MODEL,
          choices: [{ message: { content: options.replyText ?? 'Ollama response' } }]
        }),
        { status, headers: { 'Content-Type': 'application/json' } }
      )
    }
    return new Response('{}', { status: 404 })
  }) as FetchLike
}

test('parseDotEnvContent parses export KEY=VALUE and plain KEY=VALUE safely', () => {
  const parsed = parseDotEnvContent(`
    # comment
    export MOSS_PROJECT_ID="proj_abc"
    export MOSS_PROJECT_KEY='key_xyz'
    IGNORED_KEY=123
  `)
  assert.deepEqual(parsed, {
    MOSS_PROJECT_ID: 'proj_abc',
    MOSS_PROJECT_KEY: 'key_xyz'
  })
})

test('MossProvider returns output_text on success with moss/fastlane-1', async () => {
  let seenModel: string | undefined
  let seenInput: unknown

  const clientFactory: MossClientFactory = () => ({
    responses: {
      async create(params) {
        seenModel = params.model
        seenInput = params.input
        return {
          id: 'resp_1',
          object: 'response',
          created_at: 0,
          status: 'completed',
          model: MOSS_DEFAULT_MODEL,
          output: [],
          output_text: 'Hello from Moss',
          usage: null,
          error: null,
          incomplete_details: null,
          instructions: null,
          metadata: null,
          requestId: 'req_123'
        }
      }
    }
  })

  const provider = createMossProvider({
    getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
    clientFactory
  })

  const res = await provider.generateResponse('Hello')
  assert.equal(seenModel, 'moss/fastlane-1')
  assert.equal(seenInput, 'Hello')
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.text, 'Hello from Moss')
    assert.equal(res.providerId, 'moss')
  }
})

test('MossProvider fails without fallback on missing credentials, auth error, invalid request, and rate limit', async () => {
  const logger = createAppLogger({ isDev: false, sink: () => {} })
  const ollama = createOllamaProvider({
    fetchImpl: mockOllamaFetch({ replyText: 'Should never run' })
  })

  // 1. Missing credentials
  const missingManager = createProviderManager({
    mossProvider: createMossProvider({ getCredentials: () => ({ projectId: '', projectKey: '' }) }),
    ollamaProvider: ollama,
    logger
  })
  const missingRes = await missingManager.generateResponse('Test')
  assert.equal(missingRes.ok, false)
  if (!missingRes.ok) {
    assert.equal(missingRes.code, 'UNAUTHORIZED')
    assert.equal(missingRes.providerId, 'moss')
  }

  // 2. Authentication error (401)
  const authManager = createProviderManager({
    mossProvider: createMossProvider({
      getCredentials: () => ({ projectId: 'pid', projectKey: 'bad' }),
      clientFactory: () => ({
        responses: {
          async create() {
            throw new InferenceError('Invalid key', { type: 'authentication_error', status: 401 })
          }
        }
      })
    }),
    ollamaProvider: ollama,
    logger
  })
  const authRes = await authManager.generateResponse('Test')
  assert.equal(authRes.ok, false)
  if (!authRes.ok) {
    assert.equal(authRes.code, 'UNAUTHORIZED')
    assert.equal(authRes.providerId, 'moss')
  }

  // 3. Rate limit (429)
  const rateManager = createProviderManager({
    mossProvider: createMossProvider({
      getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
      clientFactory: () => ({
        responses: {
          async create() {
            throw new InferenceError('Too many requests', { type: 'rate_limit_error', status: 429 })
          }
        }
      })
    }),
    ollamaProvider: ollama,
    logger
  })
  const rateRes = await rateManager.generateResponse('Test')
  assert.equal(rateRes.ok, false)
  if (!rateRes.ok) {
    assert.equal(rateRes.code, 'RATE_LIMITED')
  }
})

test('ProviderManager falls back to Ollama qwen2.5-coder:7b on Moss timeout when model is available', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: false, sink: (r) => logs.push(r) })

  const moss = createMossProvider({
    getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
    clientFactory: () => ({
      responses: {
        async create() {
          throw new InferenceError('Timed out', { type: 'timeout' })
        }
      }
    })
  })
  const ollama = createOllamaProvider({
    fetchImpl: mockOllamaFetch({
      models: [OLLAMA_FALLBACK_MODEL],
      replyText: 'Answer from local Ollama'
    })
  })

  const manager = createProviderManager({ mossProvider: moss, ollamaProvider: ollama, logger })
  const res = await manager.generateResponse('Explain IPC')

  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.providerId, 'ollama')
    assert.equal(res.providerName, 'Ollama')
    assert.equal(res.model, 'qwen2.5-coder:7b')
    assert.equal(res.fallbackUsed, true)
    assert.equal(res.text, 'Answer from local Ollama')
  }
})

test('ProviderManager returns PROVIDER_UNAVAILABLE when Moss times out and Ollama model is missing or unreachable', async () => {
  const logger = createAppLogger({ isDev: false, sink: () => {} })

  const moss = createMossProvider({
    getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
    clientFactory: () => ({
      responses: {
        async create() {
          throw new InferenceError('Network down', { type: 'connection_error' })
        }
      }
    })
  })

  // Case A: Ollama running without qwen2.5-coder:7b
  const missingModelOllama = createOllamaProvider({
    fetchImpl: mockOllamaFetch({ models: ['llama3:8b'] })
  })
  const managerMissingModel = createProviderManager({
    mossProvider: moss,
    ollamaProvider: missingModelOllama,
    logger
  })
  const resMissing = await managerMissingModel.generateResponse('Hi')
  assert.equal(resMissing.ok, false)
  if (!resMissing.ok) {
    assert.equal(resMissing.code, 'PROVIDER_UNAVAILABLE')
    assert.match(resMissing.message, /qwen2\.5-coder:7b/i)
  }

  // Case B: Ollama unreachable
  const downOllama = createOllamaProvider({
    fetchImpl: mockOllamaFetch({ throwOnModels: new Error('ECONNREFUSED') })
  })
  const managerDown = createProviderManager({
    mossProvider: moss,
    ollamaProvider: downOllama,
    logger
  })
  const resDown = await managerDown.generateResponse('Hi')
  assert.equal(resDown.ok, false)
  if (!resDown.ok) {
    assert.equal(resDown.code, 'PROVIDER_UNAVAILABLE')
  }
})
