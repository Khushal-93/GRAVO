import { useState, type JSX } from 'react'
import { ChevronDown, ChevronRight, Plus, Settings } from 'lucide-react'
import type {
  TtsSessionState,
  VoiceProcessingStage,
  VoiceSessionState
} from '../../../shared/voice'
import { ChatThread } from './ChatThread'
import { CommandBar, type CommandSubmitOutcome } from './CommandBar'
import { VoiceOrb } from './VoiceOrb'
import type { AssistantVisualState, LocalCommandDraft, NavSection } from '../types/gravo'

interface DashboardViewProps {
  assistantState: AssistantVisualState
  audioLevel: number
  voiceState: VoiceSessionState
  voiceProcessingStage: VoiceProcessingStage
  voiceNotice: string | null
  ttsState: TtsSessionState
  reducedMotion: boolean
  isSubmittingPrompt: boolean
  pendingPrompt: string | null
  drafts: readonly LocalCommandDraft[]
  isLoadingMessages?: boolean
  backendError: string | null
  onNewConversation: () => Promise<void>
  onSubmitCommand: (text: string) => Promise<CommandSubmitOutcome>
  onToggleVoice: () => Promise<void>
  onStopVoice: () => Promise<void>
  onStopTts: () => Promise<void>
  onNavigate: (section: NavSection) => void
}

export function DashboardView({
  assistantState,
  audioLevel,
  voiceState,
  voiceProcessingStage,
  voiceNotice,
  ttsState,
  reducedMotion,
  isSubmittingPrompt,
  pendingPrompt,
  drafts,
  isLoadingMessages = false,
  backendError,
  onNewConversation,
  onSubmitCommand,
  onToggleVoice,
  onStopVoice,
  onStopTts,
  onNavigate
}: DashboardViewProps): JSX.Element {
  const [previewCollapsed, setPreviewCollapsed] = useState(false)
  const hasConversation = drafts.length > 0 || pendingPrompt !== null || isLoadingMessages
  const showPreview = hasConversation && !previewCollapsed

  return (
    <div className={`ap-dashboard ${showPreview ? 'ap-dashboard--with-chat' : ''}`}>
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
        <VoiceOrb state={assistantState} audioLevel={audioLevel} reducedMotion={reducedMotion} />
      </section>

      <footer className="ap-bottom-dock">
        {hasConversation && (
          <div className="ap-chat-preview-shell">
            <div className="ap-chat-preview-bar">
              <button
                type="button"
                className="ap-recent-toggle"
                onClick={() => setPreviewCollapsed((prev) => !prev)}
                aria-expanded={!previewCollapsed}
              >
                <ChevronDown
                  size={13}
                  strokeWidth={1.6}
                  className={!previewCollapsed ? 'ap-chevron-open' : ''}
                />
                <span>History ({drafts.length})</span>
              </button>

              <div className="ap-chat-preview-actions">
                <button
                  type="button"
                  className="ap-link-btn"
                  onClick={() => void onNewConversation()}
                  title="Start a new conversation"
                >
                  <Plus size={12} strokeWidth={1.6} />
                  <span>New</span>
                </button>
                <button
                  type="button"
                  className="ap-link-btn"
                  onClick={() => onNavigate('conversations')}
                >
                  <span>Full view</span>
                  <ChevronRight size={13} strokeWidth={1.6} />
                </button>
              </div>
            </div>

            {!previewCollapsed &&
              (isLoadingMessages ? (
                <p className="ap-empty">Loading messages...</p>
              ) : (
                <ChatThread turns={drafts} pendingPrompt={pendingPrompt} compact />
              ))}
          </div>
        )}

        <CommandBar
          isSubmitting={isSubmittingPrompt}
          voiceState={voiceState}
          voiceProcessingStage={voiceProcessingStage}
          voiceNotice={voiceNotice}
          ttsState={ttsState}
          onSubmitCommand={onSubmitCommand}
          onToggleVoice={onToggleVoice}
          onStopVoice={onStopVoice}
          onStopTts={onStopTts}
        />

        {backendError && (
          <p className="ap-command-note" role="alert">
            {backendError}
          </p>
        )}
      </footer>
    </div>
  )
}
