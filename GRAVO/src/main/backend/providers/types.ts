import type { AiProviderId, IpcErrorCode } from '../../../shared/ipc'

export type ProviderFailureKind =
  | 'missing_credentials'
  | 'auth_error'
  | 'invalid_request'
  | 'rate_limited'
  | 'timeout'
  | 'network_error'
  | 'provider_unavailable'
  | 'model_unavailable'
  | 'internal_error'

export interface ProviderFailure {
  ok: false
  providerId: AiProviderId
  kind: ProviderFailureKind
  retryableForFallback: boolean
  ipcErrorCode: IpcErrorCode
  message: string
  status?: number
}

export interface ProviderSuccess {
  ok: true
  providerId: AiProviderId
  providerName: 'Moss Inference' | 'Ollama'
  model: string
  text: string
  requestId?: string
}

export type ProviderResult = ProviderSuccess | ProviderFailure

export interface ManagedPromptResult {
  ok: true
  providerId: AiProviderId
  providerName: 'Moss Inference' | 'Ollama'
  model: string
  text: string
  fallbackUsed: boolean
  fallbackReason?: string
  requestId?: string
}

export interface ManagedPromptFailure {
  ok: false
  code: IpcErrorCode
  message: string
  providerId: AiProviderId
}

export type ProviderManagerOutcome = ManagedPromptResult | ManagedPromptFailure

export interface AiProvider {
  readonly id: AiProviderId
  readonly name: 'Moss Inference' | 'Ollama'
  readonly model: string
  generateResponse(prompt: string, systemPrompt?: string): Promise<ProviderResult>
}
