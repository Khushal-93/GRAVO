import type { SystemStatus } from '../../../shared/ipc'
import type { AppInfoService } from './appInfoService'
import type { ProviderService } from './providerService'

export interface ProcessSnapshot {
  platform: string
  arch: string
  electronVersion: string
  chromeVersion: string
  nodeVersion: string
  getUptimeSeconds: () => number
}

export interface SystemStatusService {
  getStatus(): SystemStatus
}

export function createSystemStatusService(deps: {
  appInfoService: AppInfoService
  providerService: ProviderService
  processSnapshot: ProcessSnapshot
}): SystemStatusService {
  const { appInfoService, providerService, processSnapshot } = deps

  return {
    getStatus(): SystemStatus {
      const appInfo = appInfoService.getInfo()
      const providerStatus = providerService.getStatus()

      return {
        appVersion: appInfo.version,
        platform: processSnapshot.platform,
        arch: processSnapshot.arch,
        electronVersion: processSnapshot.electronVersion,
        chromeVersion: processSnapshot.chromeVersion,
        nodeVersion: processSnapshot.nodeVersion,
        backendAvailable: true,
        uptimeSeconds: Math.max(0, Math.floor(processSnapshot.getUptimeSeconds())),
        providerConnectionState: providerStatus.overallState,
        providers: providerStatus.providers
      }
    }
  }
}
