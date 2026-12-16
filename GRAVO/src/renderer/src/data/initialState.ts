import type { ProviderStatusItem, UiPreferences } from '../types/gravo'

export const INITIAL_PROVIDERS: readonly ProviderStatusItem[] = [
  {
    id: 'moss',
    name: 'Moss Inference',
    role: 'Cloud inference and semantic memory',
    status: 'Not Connected'
  },
  {
    id: 'ollama',
    name: 'Ollama',
    role: 'Local offline fallback',
    status: 'Not Connected'
  }
]

export const DEFAULT_PREFERENCES: UiPreferences = {
  reducedMotion: false,
  compactSidebar: false,
  showSystemVersions: true
}
