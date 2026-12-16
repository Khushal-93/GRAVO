import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { SystemStatus, TaskRuntimeStatus } from '../../shared/ipc'
import type { CommandSubmitOutcome } from './components/CommandBar'
import { DashboardView } from './components/DashboardView'
import { IntroSequence, type IntroPhase } from './components/IntroSequence'
import { ConversationsView, MemoryView, SettingsView, TasksView } from './components/SectionViews'
import { Sidebar } from './components/Sidebar'
import { DEFAULT_PREFERENCES, INITIAL_PROVIDERS } from './data/initialState'
import { gravoClient } from './services/gravoClient'
import type {
  AssistantVisualState,
  LocalCommandDraft,
  NavSection,
  UiPreferences
} from './types/gravo'

function App(): JSX.Element {
  const [introPhase, setIntroPhase] = useState<IntroPhase>(() => {
    const prefersReduced =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    return prefersReduced ? 'revealing' : 'black'
  })
  const [activeSection, setActiveSection] = useState<NavSection>('home')
  // Calm idle visual until real voice/inference backends are integrated.
  const [assistantState] = useState<AssistantVisualState>('idle')
  const [preferences, setPreferences] = useState<UiPreferences>(DEFAULT_PREFERENCES)
  const [drafts, setDrafts] = useState<LocalCommandDraft[]>([])
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null)
  const [taskStatus, setTaskStatus] = useState<TaskRuntimeStatus | null>(null)
  const [backendLoadState, setBackendLoadState] = useState<'loading' | 'connected' | 'error'>(
    'loading'
  )
  const [backendError, setBackendError] = useState<string | null>(null)
  const introTimersRef = useRef<number[]>([])

  const skipIntro = useCallback((): void => {
    introTimersRef.current.forEach((id) => window.clearTimeout(id))
    introTimersRef.current = []
    setIntroPhase((prev) => (prev === 'done' ? 'done' : 'revealing'))
    const doneId = window.setTimeout(() => setIntroPhase('done'), 320)
    introTimersRef.current = [doneId]
  }, [])

  // Mount-only intro lifecycle (~3.8s total); never replays on state updates or navigation.
  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (prefersReduced) {
      const quickTimer = window.setTimeout(() => setIntroPhase('done'), 220)
      introTimersRef.current = [quickTimer]
      return () => window.clearTimeout(quickTimer)
    }

    introTimersRef.current = [
      window.setTimeout(() => setIntroPhase('wordmark'), 120),
      window.setTimeout(() => setIntroPhase('blurring'), 1700),
      window.setTimeout(() => setIntroPhase('revealing'), 2750),
      window.setTimeout(() => setIntroPhase('done'), 3800)
    ]

    return () => {
      introTimersRef.current.forEach((id) => window.clearTimeout(id))
      introTimersRef.current = []
    }
  }, [])

  // Allow keyboard skip only while the intro is visible.
  useEffect(() => {
    if (introPhase === 'done' || introPhase === 'revealing') return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        skipIntro()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [introPhase, skipIntro])

  const loadBackendState = useCallback(async (): Promise<void> => {
    setBackendLoadState('loading')
    const [statusRes, configRes, draftsRes, taskRes] = await Promise.all([
      gravoClient.getSystemStatus(),
      gravoClient.getConfig(),
      gravoClient.listDrafts(),
      gravoClient.getTaskStatus()
    ])

    if (!statusRes.ok) {
      setBackendLoadState('error')
      setBackendError(statusRes.error.message)
      return
    }

    setSystemStatus(statusRes.data)
    setBackendError(null)
    setBackendLoadState('connected')

    if (configRes.ok) {
      setPreferences(configRes.data)
    }
    if (draftsRes.ok) {
      setDrafts([...draftsRes.data])
    }
    if (taskRes.ok) {
      setTaskStatus(taskRes.data)
    }
  }, [])

  useEffect(() => {
    const initId = window.setTimeout(() => {
      void loadBackendState()
    }, 0)
    return () => window.clearTimeout(initId)
  }, [loadBackendState])

  const handleSubmitCommand = async (text: string): Promise<CommandSubmitOutcome> => {
    const saveRes = await gravoClient.saveDraft(text)
    if (!saveRes.ok) {
      return { ok: false, message: saveRes.error.message }
    }

    setDrafts((prev) => [saveRes.data, ...prev])
    const promptRes = await gravoClient.sendPrompt(text)
    if (!promptRes.ok) {
      return {
        ok: true,
        message: `Saved locally. ${promptRes.error.message}`
      }
    }
    return { ok: true, message: 'Saved locally.' }
  }

  const handleClearDrafts = async (): Promise<void> => {
    const res = await gravoClient.clearDrafts()
    if (res.ok) {
      setDrafts([])
    } else {
      setBackendError(res.error.message)
    }
  }

  const handleUpdatePreferences = async (patch: Partial<UiPreferences>): Promise<void> => {
    const optimistic = { ...preferences, ...patch }
    setPreferences(optimistic)
    const res = await gravoClient.updateConfig(patch)
    if (res.ok) {
      setPreferences(res.data)
      setBackendError(null)
    } else {
      setPreferences(preferences)
      setBackendError(res.error.message)
    }
  }

  const dashboardMounted = introPhase === 'revealing' || introPhase === 'done'

  return (
    <div className={`ap-shell ${introPhase === 'revealing' ? 'ap-shell--revealing' : ''}`}>
      <IntroSequence phase={introPhase} onSkip={skipIntro} />

      {dashboardMounted && (
        <>
          <Sidebar
            activeSection={activeSection}
            collapsed={preferences.compactSidebar}
            onSelectSection={setActiveSection}
            onToggleCollapse={() =>
              void handleUpdatePreferences({ compactSidebar: !preferences.compactSidebar })
            }
          />

          <main className="ap-main">
            {activeSection === 'home' && (
              <DashboardView
                assistantState={assistantState}
                reducedMotion={preferences.reducedMotion}
                drafts={drafts}
                backendError={backendError}
                onSubmitCommand={handleSubmitCommand}
                onNavigate={setActiveSection}
              />
            )}

            {activeSection === 'conversations' && (
              <ConversationsView
                drafts={drafts}
                onClearDrafts={handleClearDrafts}
                onBackHome={() => setActiveSection('home')}
              />
            )}

            {activeSection === 'tasks' && <TasksView taskStatus={taskStatus} />}
            {activeSection === 'memory' && <MemoryView />}

            {activeSection === 'settings' && (
              <SettingsView
                preferences={preferences}
                providers={INITIAL_PROVIDERS}
                systemStatus={systemStatus}
                backendLoadState={backendLoadState}
                backendError={backendError}
                onRefreshStatus={loadBackendState}
                onUpdatePreferences={handleUpdatePreferences}
                onNavigate={setActiveSection}
              />
            )}
          </main>
        </>
      )}
    </div>
  )
}

export default App
