import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'
import { ArrowUp, Mic } from 'lucide-react'

export interface CommandSubmitOutcome {
  ok: boolean
  message: string
}

interface CommandBarProps {
  onSubmitCommand: (commandText: string) => Promise<CommandSubmitOutcome>
}

export function CommandBar({ onSubmitCommand }: CommandBarProps): JSX.Element {
  const [inputValue, setInputValue] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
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
    if (!trimmed || submitting) return

    setSubmitting(true)
    const outcome = await onSubmitCommand(trimmed)
    setSubmitting(false)

    if (outcome.ok) {
      setInputValue('')
    }
    setNotice(outcome.message)
  }

  const handleMicClick = (): void => {
    setNotice('Voice engine is not connected yet.')
  }

  const hasText = inputValue.trim().length > 0

  return (
    <div className="ap-command-wrap">
      <form className="ap-command-bar" onSubmit={(e) => void handleSubmit(e)}>
        <input
          ref={inputRef}
          type="text"
          className="ap-command-input"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          placeholder="Ask GRAVO anything..."
          aria-label="Ask GRAVO anything"
          maxLength={400}
          disabled={submitting}
        />

        <div className="ap-command-actions">
          {!hasText && (
            <kbd className="ap-shortcut-hint" aria-hidden="true">
              Ctrl K
            </kbd>
          )}
          {hasText && (
            <button
              type="submit"
              className="ap-send-btn"
              aria-label="Save command draft"
              disabled={submitting}
            >
              <ArrowUp size={15} strokeWidth={1.85} />
            </button>
          )}
          <button
            type="button"
            className="ap-mic-btn"
            onClick={handleMicClick}
            aria-label="Microphone placeholder (voice engine not connected)"
            title="Voice engine not connected"
          >
            <Mic size={16} strokeWidth={1.6} />
          </button>
        </div>
      </form>

      {notice && (
        <p className="ap-command-note" role="status">
          {notice}
        </p>
      )}
    </div>
  )
}
