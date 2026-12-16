import type { GravoConfig, UpdateConfigRequest } from '../../../shared/ipc'

export interface ConfigService {
  get(): GravoConfig
  update(patch: UpdateConfigRequest): GravoConfig
}

const DEFAULT_CONFIG: GravoConfig = {
  reducedMotion: false,
  compactSidebar: false,
  showSystemVersions: true
}

export function createConfigService(initial?: Partial<GravoConfig>): ConfigService {
  let config: GravoConfig = {
    ...DEFAULT_CONFIG,
    ...initial
  }

  return {
    get(): GravoConfig {
      return { ...config }
    },

    update(patch: UpdateConfigRequest): GravoConfig {
      config = {
        ...config,
        ...(patch.reducedMotion !== undefined ? { reducedMotion: patch.reducedMotion } : {}),
        ...(patch.compactSidebar !== undefined ? { compactSidebar: patch.compactSidebar } : {}),
        ...(patch.showSystemVersions !== undefined
          ? { showSystemVersions: patch.showSystemVersions }
          : {})
      }
      return { ...config }
    }
  }
}
