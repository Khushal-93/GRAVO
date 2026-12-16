import assert from 'node:assert/strict'
import test from 'node:test'
import { InferenceError } from '@moss-js/moss'
import { createAppLogger } from '../src/main/backend/logger'
import { buildGravoSystemPrompt } from '../src/main/backend/prompts/systemPrompt'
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

test('buildGravoSystemPrompt establishes GRAVO desktop assistant identity and forbids false capability claims', () => {
  const prompt = buildGravoSystemPrompt({
    appName: 'GRAVO',
    appVersion: '1.0.0',
    platform: 'win32',
    arch: 'x64'
  })

  // Identity & purpose
  assert.match(prompt, /You are GRAVO/i)
  assert.match(prompt, /Windows 11/i)
  assert.match(prompt, /never describe GRAVO as a 3D content-generation model/i)
  assert.match(prompt, /not merely a chatbot/i)

  // Implemented vs planned distinction & no hallucinated execution
  assert.match(prompt, /Planned capabilities NOT yet implemented/i)
  assert.match(prompt, /Never claim to have opened apps, modified files, run commands/i)
  assert.match(
    prompt,
    /Never claim a capability exists or is active when it has not been implemented/i
  )
  assert.match(prompt, /Never fabricate system metrics, file contents/i)

  // Architecture & security boundaries
  assert.match(prompt, /moss\/fastlane-1/)
  assert.match(prompt, /qwen2\.5-coder:7b/)
  assert.match(prompt, /cannot execute arbitrary shell commands directly/i)
  assert.match(prompt, /explicit user confirmation/i)
  assert.match(prompt, /Never request, display, repeat, or expose API keys/i)

  // Ensure no placeholder/secret leaks
  assert.equal(prompt.includes('MOSS_PROJECT_KEY='), false)
  assert.equal(prompt.includes('MOSS_PROJECT_ID='), false)
})

test('ProviderManager sends central GRAVO system prompt to Moss instructions and Ollama system message', async () => {
  const logger = createAppLogger({ isDev: false, sink: () => {} })
  const promptContext = {
    appName: 'GRAVO',
    appVersion: '1.0.0',
    platform: 'win32',
    arch: 'x64'
  }
  const expectedSystemPrompt = buildGravoSystemPrompt(promptContext)

  let mossReceivedInstructions: string | null | undefined
  const mossFactory: MossClientFactory = () => ({
    responses: {
      async create(params) {
        mossReceivedInstructions = params.instructions
        return {
          id: 'resp_id_check',
          object: 'response',
          created_at: 0,
          status: 'completed',
          model: MOSS_DEFAULT_MODEL,
          output: [],
          output_text: 'I am GRAVO, your Windows 11 desktop assistant.',
          usage: null,
          error: null,
          incomplete_details: null,
          instructions: params.instructions ?? null,
          metadata: null
        }
      }
    }
  })

  const mossOkManager = createProviderManager({
    mossProvider: createMossProvider({
      getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
      clientFactory: mossFactory
    }),
    ollamaProvider: createOllamaProvider(),
    logger,
    promptContext
  })

  const mossRes = await mossOkManager.generateResponse('Who are you?')
  assert.equal(mossRes.ok, true)
  assert.equal(mossReceivedInstructions, expectedSystemPrompt)

  // Verify fallback passes the exact same central system prompt as Ollama system message
  let ollamaMessages: Array<{ role: string; content: string }> = []
  const ollamaFetch: FetchLike = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: OLLAMA_FALLBACK_MODEL }] }), {
        status: 200
      })
    }
    if (url.endsWith('/chat/completions')) {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>
      }
      ollamaMessages = parsed.messages ?? []
      return new Response(
        JSON.stringify({
          model: OLLAMA_FALLBACK_MODEL,
          choices: [{ message: { content: 'I am GRAVO running on local fallback.' } }]
        }),
        { status: 200 }
      )
    }
    return new Response('{}', { status: 404 })
  }) as FetchLike

  const fallbackManager = createProviderManager({
    mossProvider: createMossProvider({
      getCredentials: () => ({ projectId: 'pid', projectKey: 'pkey' }),
      clientFactory: () => ({
        responses: {
          async create() {
            throw new InferenceError('Timed out', { type: 'timeout' })
          }
        }
      })
    }),
    ollamaProvider: createOllamaProvider({ fetchImpl: ollamaFetch }),
    logger,
    promptContext
  })

  const fallbackRes = await fallbackManager.generateResponse('Who are you?')
  assert.equal(fallbackRes.ok, true)
  assert.equal(ollamaMessages.length, 2)
  assert.equal(ollamaMessages[0].role, 'system')
  assert.equal(ollamaMessages[0].content, expectedSystemPrompt)
  assert.equal(ollamaMessages[1].role, 'user')
  assert.equal(ollamaMessages[1].content, 'Who are you?')
})
