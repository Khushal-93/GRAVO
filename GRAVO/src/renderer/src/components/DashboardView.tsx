import { useState, type JSX } from 'react'
import { ChevronDown, ChevronRight, Settings, X } from 'lucide-react'
import { CommandBar, type CommandSubmitOutcome } from './CommandBar'
import { VoiceOrb } from './VoiceOrb'
import type {
  AssistantVisualState,
  LatestAiReply,
  LocalCommandDraft,
  NavSection
} from '../types/gravo'

interface DashboardViewProps {
  assistantState: AssistantVisualState
  reducedMotion: boolean
  isSubmittingPrompt: boolean
  latestReply: LatestAiReply | null
  drafts: readonly LocalCommandDraft[]
  backendError: string | null
  onDismissReply: () => void
  onSubmitCommand: (text: string) => Promise<CommandSubmitOutcome>
  onNavigate: (section: NavSection) => void
}

export function DashboardView({
  assistantState,
  reducedMotion,
  isSubmittingPrompt,
  latestReply,
  drafts,
  backendError,
  onDismissReply,
  onSubmitCommand,
  onNavigate
}: DashboardViewProps): JSX.Element {
  const [recentExpanded, setRecentExpanded] = useState(false)
  const recentDrafts = drafts.slice(0, 3)

  return (
    <div className="ap-dashboard">
      <header className="ap-top-bar">
        <span className="ap-top-brand">GRAVO</span>
        <button
          type="button"
          className="ap-icon-btn"
          onClick={() => onNavigate('settings')}
          aria-label="Open Settings"
          title="Settings"
        >
          <Settings size={15} strokeWidth={1.6} />
        </button>
      </header>

      <section className="ap-hero-stage" aria-label="GRAVO Assistant">
        <VoiceOrb state={assistantState} reducedMotion={reducedMotion} />
      </section>

      <footer className="ap-bottom-dock">
        {latestReply && (
          <article className="ap-reply-card" aria-live="polite">
            <div className="ap-reply-card__header">
              <span className="ap-reply-card__prompt">{latestReply.prompt}</span>
              <button
                type="button"
                className="ap-icon-btn"
                onClick={onDismissReply}
                aria-label="Dismiss response"
                title="Dismiss"
              >
                <X size={14} strokeWidth={1.6} />
              </button>
            </div>
            <p className="ap-reply-card__body">{latestReply.replyText}</p>
            <div className="ap-reply-card__meta">
              <span>
                {latestReply.providerName} · {latestReply.model}
                {latestReply.fallbackUsed ? ' (fallback)' : ''}
              </span>
              <span>{latestReply.createdAt}</span>
            </div>
          </article>
        )}

        <CommandBar isSubmitting={isSubmittingPrompt} onSubmitCommand={onSubmitCommand} />

        {backendError && (
          <p className="ap-command-note" role="alert">
            {backendError}
          </p>
        )}

        {recentDrafts.length > 0 && (
          <div className="ap-recent-compact">
            <div className="ap-recent-compact__bar">
              <button
                type="button"
                className="ap-recent-toggle"
                onClick={() => setRecentExpanded((prev) => !prev)}
                aria-expanded={recentExpanded}
              >
                <ChevronDown
                  size={13}
                  strokeWidth={1.6}
                  className={recentExpanded ? 'ap-chevron-open' : ''}
                />
                <span>Recent ({drafts.length})</span>
              </button>

              {recentExpanded && (
                <button
                  type="button"
                  className="ap-link-btn"
                  onClick={() => onNavigate('conversations')}
                >
                  <span>View all</span>
                  <ChevronRight size={13} strokeWidth={1.6} />
                </button>
              )}
            </div>

            {recentExpanded && (
              <ul className="ap-recent__list">
                {recentDrafts.map((draft) => (
                  <li key={draft.id}>
                    <button
                      type="button"
                      className="ap-recent__item"
                      onClick={() => onNavigate('conversations')}
                    >
                      <span className="ap-recent__text">{draft.text}</span>
                      <span className="ap-recent__time">{draft.createdAt}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </footer>
    </div>
  )
}
