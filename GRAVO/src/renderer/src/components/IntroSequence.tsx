import type { JSX } from 'react'

export type IntroPhase = 'black' | 'wordmark' | 'blurring' | 'revealing' | 'done'

interface IntroSequenceProps {
  phase: IntroPhase
  onSkip: () => void
}

export function IntroSequence({ phase, onSkip }: IntroSequenceProps): JSX.Element | null {
  if (phase === 'done') return null

  const canSkip = phase !== 'revealing'

  return (
    <div
      className={`gravo-intro gravo-intro--${phase}`}
      aria-hidden={phase === 'revealing'}
      aria-label="GRAVO"
      onClick={canSkip ? onSkip : undefined}
    >
      <span className="gravo-intro__wordmark">GRAVO</span>
    </div>
  )
}
