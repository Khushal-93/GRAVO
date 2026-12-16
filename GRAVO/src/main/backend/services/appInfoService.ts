import type { AppInfo } from '../../../shared/ipc'

export interface AppRuntimeEnv {
  appName: string
  appVersion: string
  isPackaged: boolean
  isDev: boolean
}

export interface AppInfoService {
  getInfo(): AppInfo
}

export function createAppInfoService(env: AppRuntimeEnv): AppInfoService {
  return {
    getInfo(): AppInfo {
      return {
        name: env.appName,
        version: env.appVersion,
        environment: env.isDev ? 'development' : 'production',
        isPackaged: env.isPackaged
      }
    }
  }
}
