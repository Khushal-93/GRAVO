import type {
  AiProviderId,
  ProviderConnectionState,
  ProviderRegistryStatus,
  ProviderStatusEntry
} from '../../../shared/ipc'
import type { AppLogger } from '../logger'
import { buildGravoSystemPrompt, type GravoPromptContext } from '../prompts/systemPrompt'
import { MOSS_DEFAULT_MODEL } from './mossProvider'
import { OLLAMA_FALLBACK_MODEL, type OllamaProvider } from './ollamaProvider'
import type { AiProvider, ProviderManagerOutcome } from './types'

export interface GenerateResponseOptions {
  memoryContext?: string
}

export interface ProviderManager {
  generateResponse(
    prompt: string,
    options?: GenerateResponseOptions
  ): Promise<ProviderManagerOutcome>
  getRegistryStatus(): ProviderRegistryStatus
}

export function createProviderManager(deps: {
  mossProvider: AiProvider & { isConfigured(): boolean }
  ollamaProvider: OllamaProvider
  logger: AppLogger
  promptContext?: GravoPromptContext
}): ProviderManager {
  const { mossProvider, ollamaProvider, logger, promptContext } = deps
  const systemPrompt = buildGravoSystemPrompt(promptContext)

  let lastActiveProvider: AiProviderId | null = null
  let mossLastState: ProviderConnectionState | null = null
  let ollamaLastState: ProviderConnectionState | null = null

  function getRegistryStatus(): ProviderRegistryStatus {
    const mossConfigured = mossProvider.isConfigured()
    const mossState: ProviderConnectionState =
      mossLastState ?? (mossConfigured ? 'configured' : 'not_connected')
    const ollamaState: ProviderConnectionState = ollamaLastState ?? 'not_connected'

    const mossLabel =
      mossState === 'connected'
        ? 'Connected'
        : mossState === 'configured'
          ? 'Configured'
          : mossState === 'unavailable'
            ? 'Unavailable'
            : 'Not Connected'

    const ollamaLabel =
      ollamaState === 'connected'
        ? 'Connected (Fallback)'
        : ollamaState === 'unavailable'
          ? 'Unavailable'
          : 'Standby (Fallback)'

    const providers: ProviderStatusEntry[] = [
      {
        id: 'moss',
        name: 'Moss Inference',
        role: 'Primary cloud inference',
        model: MOSS_DEFAULT_MODEL,
        connectionState: mossState,
        statusLabel: mossLabel
      },
      {
        id: 'ollama',
        name: 'Ollama',
        role: 'Local offline fallback',
        model: OLLAMA_FALLBACK_MODEL,
        connectionState: ollamaState,
        statusLabel: ollamaLabel
      }
    ]

    const overallState: ProviderConnectionState =
      mossState === 'connected' || ollamaState === 'connected'
        ? 'connected'
        : mossState === 'configured'
          ? 'configured'
          : 'not_connected'

    return {
      overallState,
      activeProviderId: lastActiveProvider,
      providers
    }
  }

  return {
    getRegistryStatus,

    async generateResponse(
      prompt: string,
      options?: GenerateResponseOptions
    ): Promise<ProviderManagerOutcome> {
      const effectiveSystemPrompt = options?.memoryContext
        ? `${systemPrompt}\n\n${options.memoryContext}`
        : systemPrompt
      logger.info('providers', 'Routing prompt to primary provider', { provider: 'moss' })
      const mossResult = await mossProvider.generateResponse(prompt, effectiveSystemPrompt)

      if (mossResult.ok) {
        mossLastState = 'connected'
        lastActiveProvider = 'moss'
        logger.info('providers', 'Moss Inference succeeded', {
          provider: 'moss',
          model: mossResult.model,
          requestId: mossResult.requestId
        })
        return {
          ok: true,
          providerId: 'moss',
          providerName: 'Moss Inference',
          model: mossResult.model,
          text: mossResult.text,
          fallbackUsed: false,
          requestId: mossResult.requestId
        }
      }

      if (!mossResult.retryableForFallback) {
        mossLastState =
          mossResult.kind === 'missing_credentials' || mossResult.kind === 'auth_error'
            ? 'not_connected'
            : 'unavailable'
        logger.warn('providers', 'Moss failed without fallback', {
          kind: mossResult.kind,
          status: mossResult.status
        })
        return {
          ok: false,
          code: mossResult.ipcErrorCode,
          message: mossResult.message,
          providerId: 'moss'
        }
      }

      mossLastState = 'unavailable'
      logger.warn('providers', 'Moss transient failure; attempting Ollama fallback', {
        kind: mossResult.kind,
        status: mossResult.status
      })

      const ollamaResult = await ollamaProvider.generateResponse(prompt, effectiveSystemPrompt)
      if (ollamaResult.ok) {
        ollamaLastState = 'connected'
        lastActiveProvider = 'ollama'
        logger.info('providers', 'Ollama fallback succeeded', {
          provider: 'ollama',
          model: ollamaResult.model
        })
        return {
          ok: true,
          providerId: 'ollama',
          providerName: 'Ollama',
          model: ollamaResult.model,
          text: ollamaResult.text,
          fallbackUsed: true,
          fallbackReason: mossResult.message
        }
      }

      ollamaLastState = 'unavailable'
      logger.error('providers', 'Both Moss and Ollama fallback failed', {
        mossKind: mossResult.kind,
        ollamaKind: ollamaResult.kind
      })

      return {
        ok: false,
        code: 'PROVIDER_UNAVAILABLE',
        message: `${mossResult.message} ${ollamaResult.message}`,
        providerId: 'ollama'
      }
    }
  }
}
