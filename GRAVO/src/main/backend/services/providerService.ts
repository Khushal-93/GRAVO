import type { ProviderRegistryStatus } from '../../../shared/ipc'
import type { ProviderManager } from '../providers/providerManager'

export interface ProviderService {
  getStatus(): ProviderRegistryStatus
}

export function createProviderService(providerManager: ProviderManager): ProviderService {
  return {
    getStatus(): ProviderRegistryStatus {
      return providerManager.getRegistryStatus()
    }
  }
}
