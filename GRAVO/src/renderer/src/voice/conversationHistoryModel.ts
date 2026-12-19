import type { PersistedConversation, PersistedMessage } from '../../../shared/ipc'
import type { LocalCommandDraft } from '../types/gravo'

export function formatConversationTimestamp(isoString: string): string {
  const date = new Date(isoString)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

/**
 * Converts chronological persisted SQLite messages (`sequenceNumber` ASC)
 * into newest-first `LocalCommandDraft` turns expected by `ChatThread`.
 */
export function mapPersistedMessagesToTurns(
  messages: readonly PersistedMessage[]
): LocalCommandDraft[] {
  const sorted = [...messages].sort((a, b) => a.sequenceNumber - b.sequenceNumber)
  const chronologicalTurns: LocalCommandDraft[] = []

  for (let i = 0; i < sorted.length; i += 1) {
    const current = sorted[i]
    if (current.role === 'user') {
      const next = sorted[i + 1]
      if (next && next.role === 'assistant') {
        chronologicalTurns.push({
          id: next.id,
          text: current.content,
          replyText: next.content,
          createdAt: formatConversationTimestamp(next.createdAt),
          statusLabel: 'Saved locally'
        })
        i += 1
      } else {
        chronologicalTurns.push({
          id: current.id,
          text: current.content,
          createdAt: formatConversationTimestamp(current.createdAt),
          statusLabel: 'Saved locally'
        })
      }
    } else if (current.role === 'assistant') {
      chronologicalTurns.push({
        id: current.id,
        text: '',
        replyText: current.content,
        createdAt: formatConversationTimestamp(current.createdAt),
        statusLabel: 'Saved locally'
      })
    }
  }

  return chronologicalTurns.reverse()
}

/**
 * Prevents creating unnecessary empty duplicate conversations when the user
 * already has an empty active conversation open.
 */
export function shouldCreateNewConversation(
  activeConversationId: string | null,
  activeMessagesCount: number
): boolean {
  if (activeConversationId === null) {
    return true
  }
  return activeMessagesCount > 0
}

export function upsertConversationInList(
  list: readonly PersistedConversation[],
  updated: PersistedConversation,
  includeArchived: boolean
): PersistedConversation[] {
  const filtered = list.filter((item) => item.id !== updated.id)
  if (updated.archivedAt !== null && !includeArchived) {
    return filtered
  }
  return [updated, ...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function removeConversationFromList(
  list: readonly PersistedConversation[],
  conversationId: string
): PersistedConversation[] {
  return list.filter((item) => item.id !== conversationId)
}
