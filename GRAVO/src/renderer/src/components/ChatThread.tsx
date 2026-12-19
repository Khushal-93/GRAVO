import { useEffect, useRef, type JSX } from 'react'
import { Loader2 } from 'lucide-react'
import type { LocalCommandDraft } from '../types/gravo'

interface ChatThreadProps {
  turns: readonly LocalCommandDraft[]
  pendingPrompt?: string | null
  compact?: boolean
}

export function ChatThread({
  turns,
  pendingPrompt = null,
  compact = false
}: ChatThreadProps): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)

  // Backend stores newest-first; render chronologically (oldest -> newest) like a chat thread.
  const chronologicalTurns = [...turns].reverse()

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [turns.length, pendingPrompt])

  return (
    <div
      ref={scrollRef}
      className={`ap-chat-thread ${compact ? 'ap-chat-thread--compact' : ''}`}
      aria-live="polite"
    >
      {chronologicalTurns.map((turn) => (
        <div key={turn.id} className="ap-chat-turn">
          {turn.text && (
            <div className="ap-chat-msg ap-chat-msg--user">
              <div className="ap-chat-bubble ap-chat-bubble--user">
                <p className="ap-chat-text">{turn.text}</p>
              </div>
            </div>
          )}

          {turn.replyText && (
            <div className="ap-chat-msg ap-chat-msg--assistant">
              <div className="ap-chat-bubble ap-chat-bubble--assistant">
                <div className="ap-chat-meta-top">
                  <span className="ap-chat-sender">GRAVO</span>
                  <span className="ap-chat-time">{turn.createdAt}</span>
                </div>
                <p className="ap-chat-text">{turn.replyText}</p>
                <span className="ap-chat-provider">{turn.statusLabel}</span>
              </div>
            </div>
          )}
        </div>
      ))}

      {pendingPrompt && (
        <div className="ap-chat-turn">
          <div className="ap-chat-msg ap-chat-msg--user">
            <div className="ap-chat-bubble ap-chat-bubble--user">
              <p className="ap-chat-text">{pendingPrompt}</p>
            </div>
          </div>
          <div className="ap-chat-msg ap-chat-msg--assistant">
            <div className="ap-chat-bubble ap-chat-bubble--assistant ap-chat-bubble--pending">
              <span className="ap-chat-sender">GRAVO</span>
              <Loader2 size={14} strokeWidth={1.75} className="ap-spin" aria-label="Loading" />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
