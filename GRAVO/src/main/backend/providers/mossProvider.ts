import {
  InferenceError,
  MossInference,
  type InferenceRequestOptions,
  type MossInferenceOptions,
  type Response as MossResponse,
  type ResponseCreateParamsNonStreaming
} from '@moss-js/moss'
import type { AiProvider, ProviderFailure, ProviderResult } from './types'

export const MOSS_DEFAULT_MODEL = 'moss/fastlane-1'
const MOSS_DEFAULT_TIMEOUT_MS = 20_000

export interface MossCredentials {
  projectId: string | undefined
  projectKey: string | undefined
}

export interface MossClientLike {
  responses: {
    create(
      params: ResponseCreateParamsNonStreaming,
      options?: InferenceRequestOptions
    ): Promise<MossResponse>
  }
}

export type MossClientFactory = (
  projectId: string,
  projectKey: string,
  options?: MossInferenceOptions
) => MossClientLike

function classifyMossFailure(error: unknown): ProviderFailure {
  if (error instanceof InferenceError) {
    const status = error.status

    if (
      error.type === 'authentication_error' ||
      error.type === 'permission_error' ||
      status === 401 ||
      status === 403
    ) {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'auth_error',
        retryableForFallback: false,
        ipcErrorCode: 'UNAUTHORIZED',
        message: 'Moss authentication failed. Verify MOSS_PROJECT_ID and MOSS_PROJECT_KEY.',
        status
      }
    }

    if (error.type === 'invalid_request_error' || status === 400 || status === 422) {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'invalid_request',
        retryableForFallback: false,
        ipcErrorCode: 'INVALID_ARGUMENT',
        message: 'Moss rejected the inference request as invalid.',
        status
      }
    }

    if (error.type === 'rate_limit_error' || status === 429) {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'rate_limited',
        retryableForFallback: false,
        ipcErrorCode: 'RATE_LIMITED',
        message: 'Moss rate limit reached. Please wait before retrying.',
        status
      }
    }

    if (error.type === 'timeout') {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'timeout',
        retryableForFallback: true,
        ipcErrorCode: 'PROVIDER_UNAVAILABLE',
        message: 'Moss request timed out.',
        status
      }
    }

    if (
      error.type === 'connection_error' ||
      error.type === 'server_error' ||
      error.type === 'capacity' ||
      error.type === 'incomplete_stream' ||
      (status !== undefined && status >= 500)
    ) {
      return {
        ok: false,
        providerId: 'moss',
        kind: error.type === 'connection_error' ? 'network_error' : 'provider_unavailable',
        retryableForFallback: true,
        ipcErrorCode: 'PROVIDER_UNAVAILABLE',
        message: 'Moss Inference is temporarily unreachable.',
        status
      }
    }

    return {
      ok: false,
      providerId: 'moss',
      kind: 'internal_error',
      retryableForFallback: false,
      ipcErrorCode: 'INTERNAL_ERROR',
      message: 'Moss Inference returned an unexpected error.',
      status
    }
  }

  if (error instanceof Error) {
    const msg = error.message.toLowerCase()
    if (
      error.name === 'AbortError' ||
      error.name === 'TimeoutError' ||
      msg.includes('timed out') ||
      msg.includes('timeout')
    ) {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'timeout',
        retryableForFallback: true,
        ipcErrorCode: 'PROVIDER_UNAVAILABLE',
        message: 'Moss request timed out.'
      }
    }
    if (
      msg.includes('fetch') ||
      msg.includes('network') ||
      msg.includes('econnrefused') ||
      msg.includes('enotfound') ||
      msg.includes('eai_again')
    ) {
      return {
        ok: false,
        providerId: 'moss',
        kind: 'network_error',
        retryableForFallback: true,
        ipcErrorCode: 'PROVIDER_UNAVAILABLE',
        message: 'Network failure while contacting Moss Inference.'
      }
    }
  }

  return {
    ok: false,
    providerId: 'moss',
    kind: 'internal_error',
    retryableForFallback: false,
    ipcErrorCode: 'INTERNAL_ERROR',
    message: 'Unexpected Moss Inference failure.'
  }
}

export function createMossProvider(deps?: {
  getCredentials?: () => MossCredentials
  clientFactory?: MossClientFactory
  timeoutMs?: number
  maxRetries?: number
}): AiProvider & { isConfigured(): boolean } {
  const getCredentials =
    deps?.getCredentials ??
    (() => ({
      projectId: process.env['MOSS_PROJECT_ID'],
      projectKey: process.env['MOSS_PROJECT_KEY']
    }))
  const clientFactory: MossClientFactory =
    deps?.clientFactory ??
    ((projectId, projectKey, options) => new MossInference(projectId, projectKey, options))
  const timeoutMs = deps?.timeoutMs ?? MOSS_DEFAULT_TIMEOUT_MS
  const maxRetries = deps?.maxRetries ?? 1

  return {
    id: 'moss',
    name: 'Moss Inference',
    model: MOSS_DEFAULT_MODEL,

    isConfigured(): boolean {
      const creds = getCredentials()
      return Boolean(creds.projectId?.trim() && creds.projectKey?.trim())
    },

    async generateResponse(prompt: string, systemPrompt?: string): Promise<ProviderResult> {
      const creds = getCredentials()
      const projectId = creds.projectId?.trim()
      const projectKey = creds.projectKey?.trim()

      if (!projectId || !projectKey) {
        return {
          ok: false,
          providerId: 'moss',
          kind: 'missing_credentials',
          retryableForFallback: false,
          ipcErrorCode: 'UNAUTHORIZED',
          message: 'Moss credentials (MOSS_PROJECT_ID / MOSS_PROJECT_KEY) are not configured.'
        }
      }

      try {
        const client = clientFactory(projectId, projectKey, {
          timeout: timeoutMs,
          idleTimeout: timeoutMs,
          maxRetries
        })

        const response = await client.responses.create(
          {
            model: MOSS_DEFAULT_MODEL,
            ...(systemPrompt ? { instructions: systemPrompt } : {}),
            input: prompt
          },
          {
            timeout: timeoutMs,
            idleTimeout: timeoutMs,
            maxRetries
          }
        )

        const text = typeof response.output_text === 'string' ? response.output_text.trim() : ''
        if (!text) {
          return {
            ok: false,
            providerId: 'moss',
            kind: 'provider_unavailable',
            retryableForFallback: true,
            ipcErrorCode: 'PROVIDER_UNAVAILABLE',
            message: 'Moss Inference returned an empty response.'
          }
        }

        return {
          ok: true,
          providerId: 'moss',
          providerName: 'Moss Inference',
          model: response.model || MOSS_DEFAULT_MODEL,
          text,
          requestId: response.requestId
        }
      } catch (error) {
        return classifyMossFailure(error)
      }
    }
  }
}
