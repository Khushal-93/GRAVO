export type NavSection = 'home' | 'conversations' | 'tasks' | 'memory' | 'settings'

/**
 * Future real voice/agent states. Rendered purely via particle motion (never text labels).
 * Currently remains `'idle'` until voice and inference backends are connected.
 */
export type AssistantVisualState = 'idle' | 'listening' | 'processing' | 'speaking'

export interface LocalCommandDraft {
  id: string
  text: string
  createdAt: string
  statusLabel: string
}

export interface ProviderStatusItem {
  id: 'moss' | 'ollama'
  name: string
  role: string
  status: 'Not Connected'
}

export interface UiPreferences {
  reducedMotion: boolean
  compactSidebar: boolean
  showSystemVersions: boolean
}
