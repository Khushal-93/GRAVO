import type { JSX } from 'react'
import { ParticleAgent, type ParticleAgentState } from '@/components/ui/particle-agent'
import type { AssistantVisualState } from '../types/gravo'

interface VoiceOrbProps {
  state: AssistantVisualState
  audioLevel?: number
  reducedMotion: boolean
}

const AGENT_STATE_MAP: Record<AssistantVisualState, ParticleAgentState> = {
  idle: 'idle',
  listening: 'listening',
  processing: 'thinking',
  speaking: 'voice'
}

export function VoiceOrb({ state, audioLevel, reducedMotion }: VoiceOrbProps): JSX.Element {
  return (
    <div className="ap-orb-stage">
      <div className="ap-orb-circle">
        <ParticleAgent
          state={AGENT_STATE_MAP[state]}
          level={audioLevel ?? 0}
          followCursor={!reducedMotion}
          className="h-full w-full bg-black"
        />
        <div className="ap-orb-vignette" aria-hidden="true" />
      </div>
    </div>
  )
}
