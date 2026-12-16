import type { ConversationDraftRecord, IpcError } from '../../../shared/ipc'

export interface ConversationService {
  listDrafts(): readonly ConversationDraftRecord[]
  saveDraft(text: string): ConversationDraftRecord
  clearDrafts(): number
  sendPrompt(prompt: string): IpcError
}

export function createConversationService(): ConversationService {
  let drafts: ConversationDraftRecord[] = []
  let sequence = 0

  return {
    listDrafts(): readonly ConversationDraftRecord[] {
      return drafts.map((item) => ({ ...item }))
    },

    saveDraft(text: string): ConversationDraftRecord {
      sequence += 1
      const draft: ConversationDraftRecord = {
        id: `draft-${Date.now()}-${sequence}`,
        text,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        statusLabel: 'Saved in local backend memory — AI provider not connected'
      }
      drafts = [draft, ...drafts].slice(0, 100)
      return { ...draft }
    },

    clearDrafts(): number {
      const count = drafts.length
      drafts = []
      return count
    },

    sendPrompt(_prompt: string): IpcError {
      void _prompt
      return {
        code: 'PROVIDER_UNAVAILABLE',
        service: 'conversations',
        message: 'AI inference providers (Moss and Ollama) are not connected in Phase 2.'
      }
    }
  }
}
