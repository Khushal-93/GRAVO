import type { ConversationDraftRecord, SendPromptResponse } from '../../../shared/ipc'

export type NavSection = 'home' | 'conversations' | 'tasks' | 'memory' | 'settings'

/**
 * Future real voice/agent states. Rendered purely via particle motion (never text labels).
 */
export type AssistantVisualState = 'idle' | 'listening' | 'processing' | 'speaking'

export type LocalCommandDraft = ConversationDraftRecord

export type LatestAiReply = SendPromptResponse

export interface ProviderStatusItem {
  id: 'moss' | 'ollama'
  name: string
  role: string
  model: string
  status: string
}

export interface UiPreferences {
  reducedMotion: boolean
  compactSidebar: boolean
  showSystemVersions: boolean
}
