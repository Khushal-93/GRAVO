import type { ProviderRegistryStatus, ProviderStatusEntry } from '../../../shared/ipc'

export interface ProviderService {
  getStatus(): ProviderRegistryStatus
}

const DEFAULT_PROVIDERS: readonly ProviderStatusEntry[] = [
  {
    id: 'moss',
    name: 'Moss Inference',
    role: 'Cloud inference and semantic memory',
    connectionState: 'not_connected',
    statusLabel: 'Not Connected'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    role: 'Local offline fallback',
    connectionState: 'not_connected',
    statusLabel: 'Not Connected'
  }
]

export function createProviderService(): ProviderService {
  return {
    getStatus(): ProviderRegistryStatus {
      return {
        overallState: 'not_connected',
        activeProviderId: null,
        providers: DEFAULT_PROVIDERS.map((provider) => ({ ...provider }))
      }
    }
  }
}
