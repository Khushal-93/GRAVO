import type { AiProvider, ProviderResult } from './types'

export const OLLAMA_BASE_URL = 'http://localhost:11434/v1'
export const OLLAMA_FALLBACK_MODEL = 'qwen2.5-coder:7b'

const OLLAMA_CHECK_TIMEOUT_MS = 3_000
const OLLAMA_CHAT_TIMEOUT_MS = 45_000

export type FetchLike = typeof fetch

interface OllamaModelsPayload {
  data?: Array<{ id?: string }>
}

interface OllamaChatCompletionPayload {
  model?: string
  choices?: Array<{
    message?: {
      content?: string | null
    }
  }>
  error?: {
    message?: string
  }
}

export interface OllamaProvider extends AiProvider {
  checkModelAvailability(): Promise<{ available: boolean; reason?: string }>
}

export function createOllamaProvider(deps?: {
  baseUrl?: string
  model?: string
  fetchImpl?: FetchLike
  checkTimeoutMs?: number
  chatTimeoutMs?: number
}): OllamaProvider {
  const baseUrl = (deps?.baseUrl ?? OLLAMA_BASE_URL).replace(/\/+$/, '')
  const model = deps?.model ?? OLLAMA_FALLBACK_MODEL
  const fetchImpl: FetchLike = deps?.fetchImpl ?? fetch
  const checkTimeoutMs = deps?.checkTimeoutMs ?? OLLAMA_CHECK_TIMEOUT_MS
  const chatTimeoutMs = deps?.chatTimeoutMs ?? OLLAMA_CHAT_TIMEOUT_MS

  async function checkModelAvailability(): Promise<{ available: boolean; reason?: string }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), checkTimeoutMs)

    try {
      const res = await fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      })

      if (!res.ok) {
        return {
          available: false,
          reason: `Ollama models endpoint returned HTTP ${res.status}.`
        }
      }

      const body = (await res.json()) as OllamaModelsPayload
      const models = Array.isArray(body.data) ? body.data : []
      const hasModel = models.some((entry) => entry.id === model)

      if (!hasModel) {
        return {
          available: false,
          reason: `Ollama is running, but fallback model "${model}" is not available.`
        }
      }

      return { available: true }
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError'
      return {
        available: false,
        reason: isAbort
          ? 'Timed out while checking local Ollama availability.'
          : 'Local Ollama runtime is unreachable on http://localhost:11434.'
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    id: 'ollama',
    name: 'Ollama',
    model,
    checkModelAvailability,

    async generateResponse(prompt: string, systemPrompt?: string): Promise<ProviderResult> {
      const availability = await checkModelAvailability()
      if (!availability.available) {
        return {
          ok: false,
          providerId: 'ollama',
          kind: 'model_unavailable',
          retryableForFallback: false,
          ipcErrorCode: 'PROVIDER_UNAVAILABLE',
          message: availability.reason ?? `Local Ollama model "${model}" is unavailable.`
        }
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), chatTimeoutMs)

      try {
        const messages = [
          ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
          { role: 'user' as const, content: prompt }
        ]

        const res = await fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify({
            model,
            messages,
            stream: false
          }),
          signal: controller.signal
        })

        if (!res.ok) {
          return {
            ok: false,
            providerId: 'ollama',
            kind: 'provider_unavailable',
            retryableForFallback: false,
            ipcErrorCode: 'PROVIDER_UNAVAILABLE',
            message: `Ollama chat completion failed with HTTP ${res.status}.`,
            status: res.status
          }
        }

        const payload = (await res.json()) as OllamaChatCompletionPayload
        const content = payload.choices?.[0]?.message?.content
        const text = typeof content === 'string' ? content.trim() : ''

        if (!text) {
          return {
            ok: false,
            providerId: 'ollama',
            kind: 'provider_unavailable',
            retryableForFallback: false,
            ipcErrorCode: 'PROVIDER_UNAVAILABLE',
            message: 'Ollama returned an empty response.'
          }
        }

        return {
          ok: true,
          providerId: 'ollama',
          providerName: 'Ollama',
          model: payload.model || model,
          text
        }
      } catch (error) {
        const isAbort = error instanceof Error && error.name === 'AbortError'
        return {
          ok: false,
          providerId: 'ollama',
          kind: isAbort ? 'timeout' : 'network_error',
          retryableForFallback: false,
          ipcErrorCode: 'PROVIDER_UNAVAILABLE',
          message: isAbort
            ? 'Local Ollama inference timed out.'
            : 'Failed to connect to local Ollama inference.'
        }
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
