import type { ConversationDraftRecord, IpcError, SendPromptResponse } from '../../../shared/ipc'
import type { ProviderManager } from '../providers/providerManager'

export type SendPromptServiceOutcome =
  { ok: true; data: SendPromptResponse } | { ok: false; error: IpcError }

export interface ConversationService {
  listDrafts(): readonly ConversationDraftRecord[]
  saveDraft(text: string): ConversationDraftRecord
  clearDrafts(): number
  sendPrompt(prompt: string): Promise<SendPromptServiceOutcome>
}

export function createConversationService(providerManager: ProviderManager): ConversationService {
  let records: ConversationDraftRecord[] = []
  let sequence = 0

  return {
    listDrafts(): readonly ConversationDraftRecord[] {
      return records.map((item) => ({ ...item }))
    },

    saveDraft(text: string): ConversationDraftRecord {
      sequence += 1
      const draft: ConversationDraftRecord = {
        id: `draft-${Date.now()}-${sequence}`,
        text,
        createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        statusLabel: 'Saved locally'
      }
      records = [draft, ...records].slice(0, 100)
      return { ...draft }
    },

    clearDrafts(): number {
      const count = records.length
      records = []
      return count
    },

    async sendPrompt(prompt: string): Promise<SendPromptServiceOutcome> {
      const outcome = await providerManager.generateResponse(prompt)

      if (!outcome.ok) {
        return {
          ok: false,
          error: {
            code: outcome.code,
            service: 'conversations',
            message: outcome.message
          }
        }
      }

      sequence += 1
      const createdAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      const id = `msg-${Date.now()}-${sequence}`

      const entry: ConversationDraftRecord = {
        id,
        text: prompt,
        replyText: outcome.text,
        providerId: outcome.providerId,
        providerName: outcome.providerName,
        model: outcome.model,
        fallbackUsed: outcome.fallbackUsed,
        createdAt,
        statusLabel: outcome.fallbackUsed
          ? `${outcome.providerName} · ${outcome.model} (fallback)`
          : `${outcome.providerName} · ${outcome.model}`
      }
      records = [entry, ...records].slice(0, 100)

      return {
        ok: true,
        data: {
          id,
          prompt,
          replyText: outcome.text,
          providerId: outcome.providerId,
          providerName: outcome.providerName,
          model: outcome.model,
          fallbackUsed: outcome.fallbackUsed,
          ...(outcome.fallbackReason ? { fallbackReason: outcome.fallbackReason } : {}),
          createdAt
        }
      }
    }
  }
}
