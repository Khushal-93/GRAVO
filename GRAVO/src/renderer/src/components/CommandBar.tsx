import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import { ArrowUp, Loader2, Mic, RotateCcw, Square } from 'lucide-react'
import type {
  TtsSessionState,
  VoiceProcessingStage,
  VoiceSessionState
} from '../../../shared/voice'

export interface CommandSubmitOutcome {
  ok: boolean
  message?: string
}

interface CommandBarProps {
  isSubmitting: boolean
  voiceState: VoiceSessionState
  voiceProcessingStage: VoiceProcessingStage
  voiceNotice: string | null
  ttsState: TtsSessionState
  onSubmitCommand: (commandText: string) => Promise<CommandSubmitOutcome>
  onToggleVoice: () => Promise<void>
  onStopVoice: () => Promise<void>
  onStopTts: () => Promise<void>
}

export function CommandBar({
  isSubmitting,
  voiceState,
  voiceProcessingStage,
  voiceNotice,
  ttsState,
  onSubmitCommand,
  onToggleVoice,
  onStopVoice,
  onStopTts
}: CommandBarProps): JSX.Element {
  const [inputValue, setInputValue] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const inFlightRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = inputValue.trim()
    if (!trimmed || isSubmitting || inFlightRef.current) return

    inFlightRef.current = true
    setNotice(null)
    try {
      const outcome = await onSubmitCommand(trimmed)
      if (outcome.ok) {
        setInputValue('')
      }
      setNotice(outcome.message ?? null)
    } finally {
      inFlightRef.current = false
    }
  }

  const isListening = voiceState === 'listening'
  const isProcessing = voiceState === 'processing'
  const isVoiceBusy = isListening || isProcessing
  const isTtsSpeaking = ttsState === 'speaking'
  const isTtsSynthesizing = ttsState === 'synthesizing'
  const isTtsActive = isTtsSpeaking || isTtsSynthesizing
  const hasText = inputValue.trim().length > 0
  const displayedNote = voiceNotice ?? notice

  const processingLabel =
    voiceProcessingStage === 'transcribing'
      ? 'Transcribing...'
      : voiceProcessingStage === 'thinking'
        ? 'Thinking...'
        : 'Processing...'

  return (
    <div className="ap-command-wrap">
      <form className="ap-command-bar" onSubmit={(e) => void handleSubmit(e)}>
        <input
          ref={inputRef}
          type="text"
          className="ap-command-input"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          placeholder={
            isListening
              ? 'Listening... speak naturally'
              : isProcessing
                ? processingLabel
                : 'Ask GRAVO anything...'
          }
          aria-label="Ask GRAVO anything"
          maxLength={400}
          disabled={isSubmitting || isProcessing}
        />

        <div className="ap-command-actions">
          {(isVoiceBusy || isTtsActive) && (
            <span className="ap-voice-pill" role="status" aria-live="polite">
              <span className="ap-voice-pill__dot" aria-hidden="true" />
              <span>
                {isProcessing
                  ? processingLabel
                  : isTtsActive && isListening
                    ? 'Speaking · Mic active'
                    : isListening
                      ? 'Mic active'
                      : isTtsSpeaking
                        ? 'Speaking'
                        : 'Preparing voice...'}
              </span>
            </span>
          )}

          {!hasText && !isSubmitting && !isVoiceBusy && !isTtsActive && (
            <kbd className="ap-shortcut-hint" aria-hidden="true">
              Ctrl K
            </kbd>
          )}

          {(hasText || isSubmitting) && (
            <button
              type="submit"
              className="ap-send-btn"
              aria-label={isSubmitting ? 'Awaiting response' : 'Send prompt'}
              disabled={isSubmitting || isProcessing || !hasText}
            >
              {isSubmitting ? (
                <Loader2 size={15} strokeWidth={1.85} className="ap-spin" />
              ) : (
                <ArrowUp size={15} strokeWidth={1.85} />
              )}
            </button>
          )}

          {isTtsActive && isListening ? (
            <button
              type="button"
              className="ap-mic-btn ap-mic-btn--stop"
              onClick={() => {
                void onStopTts()
                void onStopVoice()
              }}
              aria-label="Stop speaking and microphone"
              title="Stop speaking and microphone"
            >
              <Square size={13} strokeWidth={1.9} />
            </button>
          ) : isListening ? (
            <button
              type="button"
              className="ap-mic-btn ap-mic-btn--stop"
              onClick={() => void onStopVoice()}
              aria-label="Stop microphone"
              title="Stop microphone"
            >
              <Square size={13} strokeWidth={1.9} />
            </button>
          ) : isTtsActive ? (
            <button
              type="button"
              className="ap-mic-btn ap-mic-btn--stop"
              onClick={() => void onStopTts()}
              aria-label="Stop speaking"
              title="Stop speaking"
            >
              <Square size={13} strokeWidth={1.9} />
            </button>
          ) : isProcessing ? (
            <button
              type="button"
              className="ap-mic-btn ap-mic-btn--stop"
              onClick={() => void onStopVoice()}
              aria-label="Cancel voice request"
              title="Cancel voice request"
            >
              <Loader2 size={15} strokeWidth={1.85} className="ap-spin" />
            </button>
          ) : voiceState === 'error' ? (
            <button
              type="button"
              className="ap-mic-btn"
              onClick={() => void onToggleVoice()}
              aria-label="Retry microphone"
              title="Retry microphone"
            >
              <RotateCcw size={15} strokeWidth={1.7} />
            </button>
          ) : (
            <button
              type="button"
              className="ap-mic-btn"
              onClick={() => void onToggleVoice()}
              aria-label="Start microphone"
              aria-pressed={false}
              title="Start microphone"
            >
              <Mic size={16} strokeWidth={1.6} />
            </button>
          )}
        </div>
      </form>

      {displayedNote && (
        <p className="ap-command-note" role={voiceState === 'error' ? 'alert' : 'status'}>
          {displayedNote}
        </p>
      )}
    </div>
  )
}
