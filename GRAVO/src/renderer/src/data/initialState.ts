import type { ProviderStatusItem, UiPreferences } from '../types/gravo'

export const INITIAL_PROVIDERS: readonly ProviderStatusItem[] = [
  {
    id: 'moss',
    name: 'Moss Inference',
    role: 'Primary cloud inference',
    model: 'moss/fastlane-1',
    status: 'Not Connected'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    role: 'Local offline fallback',
    model: 'qwen2.5-coder:7b',
    status: 'Standby (Fallback)'
  }
]

export const DEFAULT_PREFERENCES: UiPreferences = {
  reducedMotion: false,
  compactSidebar: false,
  showSystemVersions: true
}
