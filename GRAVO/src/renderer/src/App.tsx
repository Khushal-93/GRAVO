import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { SystemStatus, TaskRuntimeStatus } from '../../shared/ipc'
import {
  VOICE_SAMPLE_RATE,
  type AudioInputDeviceInfo,
  type VoiceProcessingStage,
  type VoiceRuntimeStatus,
  type VoiceSessionState
} from '../../shared/voice'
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
import {
  createAudioCaptureController,
  type AudioCaptureController
} from './voice/audioCaptureController'

function mapVoiceToVisualState(
  voiceState: VoiceSessionState,
  isSubmittingPrompt: boolean
): AssistantVisualState {
  if (voiceState === 'listening') return 'listening'
  if (voiceState === 'processing' || isSubmittingPrompt) return 'processing'
  return 'idle'
}

function App(): JSX.Element {
  const [introPhase, setIntroPhase] = useState<IntroPhase>(() => {
    const prefersReduced =
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    return prefersReduced ? 'revealing' : 'black'
  })
  const [activeSection, setActiveSection] = useState<NavSection>('home')
  const [preferences, setPreferences] = useState<UiPreferences>(DEFAULT_PREFERENCES)
  const [drafts, setDrafts] = useState<LocalCommandDraft[]>([])
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null)
  const [isSubmittingPrompt, setIsSubmittingPrompt] = useState(false)
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null)
  const [taskStatus, setTaskStatus] = useState<TaskRuntimeStatus | null>(null)
  const [voiceStatus, setVoiceStatus] = useState<VoiceRuntimeStatus | null>(null)
  const [audioInputDevices, setAudioInputDevices] = useState<AudioInputDeviceInfo[]>([])
  const [voiceState, setVoiceState] = useState<VoiceSessionState>('idle')
  const [voiceProcessingStage, setVoiceProcessingStage] = useState<VoiceProcessingStage>(null)
  const [audioLevel, setAudioLevel] = useState(0)
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null)
  const [backendLoadState, setBackendLoadState] = useState<'loading' | 'connected' | 'error'>(
    'loading'
  )
  const [backendError, setBackendError] = useState<string | null>(null)
  const introTimersRef = useRef<number[]>([])
  const activeVoiceSessionIdRef = useRef<string | null>(null)
  const captureControllerRef = useRef<AudioCaptureController | null>(null)
  const selectedDeviceIdRef = useRef<string>('default')
  const rendererFrameCountRef = useRef(0)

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

  const refreshAudioDevices = useCallback(async (): Promise<AudioInputDeviceInfo[]> => {
    const controller = captureControllerRef.current
    if (!controller) return []
    const devices = await controller.enumerateAudioInputs()
    setAudioInputDevices(devices)
    const reportRes = await gravoClient.reportVoiceDeviceStatus({
      micAvailable: devices.length > 0
    })
    if (reportRes.ok) {
      setVoiceStatus(reportRes.data)
    }
    return devices
  }, [])

  const loadBackendState = useCallback(async (): Promise<void> => {
    setBackendLoadState('loading')
    const [statusRes, configRes, draftsRes, taskRes, voiceRes] = await Promise.all([
      gravoClient.getSystemStatus(),
      gravoClient.getConfig(),
      gravoClient.listDrafts(),
      gravoClient.getTaskStatus(),
      gravoClient.getVoiceStatus()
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
    if (voiceRes.ok) {
      setVoiceStatus(voiceRes.data)
      selectedDeviceIdRef.current = voiceRes.data.selectedDeviceId
    }
    await refreshAudioDevices()
  }, [refreshAudioDevices])

  useEffect(() => {
    const controller = createAudioCaptureController({
      onFrame: (samples, rmsLevel, meta) => {
        const sid = activeVoiceSessionIdRef.current
        if (!sid) return
        setAudioLevel(rmsLevel)
        const sent = gravoClient.sendVoiceAudioFrame(sid, VOICE_SAMPLE_RATE, samples, meta)
        rendererFrameCountRef.current += 1
        if (
          import.meta.env?.DEV &&
          (rendererFrameCountRef.current === 1 || !sent || rendererFrameCountRef.current % 25 === 0)
        ) {
          console.debug('[voice-diag]', {
            stage: 'pcm_frame_batch',
            ok: sent,
            sid: sid.slice(0, 8),
            frameCount: rendererFrameCountRef.current,
            seq: meta?.seq,
            sourceSampleRate: meta?.sourceSampleRate,
            sampleCount: samples.length,
            sampleRate: VOICE_SAMPLE_RATE,
            rmsLevel: Number(rmsLevel.toFixed(4))
          })
        }
      },
      onError: (info) => {
        const sid = activeVoiceSessionIdRef.current
        activeVoiceSessionIdRef.current = null
        setAudioLevel(0)
        setVoiceState('error')
        setVoiceProcessingStage(null)
        setVoiceNotice(info.message)

        if (sid) {
          const reason =
            info.code === 'DEVICE_DISCONNECTED' ? 'device_disconnected' : 'capture_error'
          void gravoClient.stopVoiceSession({ sessionId: sid, reason })
        }
        void gravoClient
          .reportVoiceDeviceStatus({
            micAvailable: info.code !== 'NO_MICROPHONE' && info.code !== 'DEVICE_DISCONNECTED',
            ...(info.permissionState ? { permissionState: info.permissionState } : {}),
            errorCode: info.code,
            errorMessage: info.message
          })
          .then((res) => {
            if (res.ok) setVoiceStatus(res.data)
          })
      },
      onDevicesChanged: (devices) => {
        setAudioInputDevices(devices)
        void gravoClient
          .reportVoiceDeviceStatus({
            micAvailable: devices.length > 0
          })
          .then((res) => {
            if (res.ok) setVoiceStatus(res.data)
          })
      },
      onDiagnostic: (diag) => {
        if (import.meta.env?.DEV) {
          console.debug('[voice-diag]', diag)
        }
      }
    })
    captureControllerRef.current = controller

    const offState = gravoClient.onVoiceStateChanged((event) => {
      setVoiceState(event.state)
      setVoiceProcessingStage(event.processingStage ?? null)

      if (!event.micActive || event.state !== 'listening') {
        setAudioLevel(0)
        void controller.stopCapture()
      }
      if (event.state === 'idle' || event.state === 'error') {
        activeVoiceSessionIdRef.current = null
        rendererFrameCountRef.current = 0
        if (event.state === 'error') {
          setPendingPrompt(null)
        }
      }
      if (event.errorMessage) {
        setVoiceNotice(event.errorMessage)
      }
      void gravoClient.getVoiceStatus().then((res) => {
        if (res.ok) setVoiceStatus(res.data)
      })
    })

    const offVad = gravoClient.onVoiceVadEvent((event) => {
      if (event.type === 'speech-start') {
        setVoiceNotice(null)
      } else if (event.type === 'silence') {
        setVoiceNotice(event.message ?? 'No speech detected within 8 seconds.')
      } else if (
        event.type === 'vad-error' ||
        event.type === 'device-error' ||
        event.type === 'stt-error'
      ) {
        setVoiceNotice(event.message ?? 'Voice runtime error.')
      }
    })

    const offTranscript = gravoClient.onVoiceTranscript((event) => {
      if (import.meta.env?.DEV) {
        console.debug('[voice-diag]', {
          stage: 'renderer_stt_event',
          ok: event.status === 'ok',
          sid: event.sessionId.slice(0, 8),
          status: event.status,
          charCount: event.text?.length ?? 0
        })
      }
      if (event.status === 'ok' && event.text) {
        setPendingPrompt(event.text)
        setVoiceNotice(null)
      } else if (event.status === 'empty') {
        setPendingPrompt(null)
        setVoiceNotice(
          event.message ?? 'No clear speech recognized. Click microphone to try again.'
        )
      } else if (event.status === 'error' || event.status === 'unavailable') {
        setPendingPrompt(null)
        setVoiceNotice(event.message ?? 'Local transcription failed.')
      }
    })

    const offTurnCompleted = gravoClient.onVoiceTurnCompleted((event) => {
      if (import.meta.env?.DEV) {
        console.debug('[voice-diag]', {
          stage: 'renderer_ui_update',
          ok: event.ok,
          sid: event.sessionId.slice(0, 8)
        })
      }
      if (!event.ok && event.error) {
        setVoiceNotice(event.error.message)
      }
      void Promise.all([gravoClient.listDrafts(), gravoClient.getSystemStatus()]).then(
        ([draftsRes, statusRes]) => {
          setPendingPrompt(null)
          if (draftsRes.ok) {
            setDrafts([...draftsRes.data])
          }
          if (statusRes.ok) {
            setSystemStatus(statusRes.data)
          }
        }
      )
    })

    const initId = window.setTimeout(() => {
      void loadBackendState()
    }, 0)

    return () => {
      window.clearTimeout(initId)
      offState()
      offVad()
      offTranscript()
      offTurnCompleted()
      controller.dispose()
      captureControllerRef.current = null
    }
  }, [loadBackendState])

  const handleStopVoice = useCallback(async (): Promise<void> => {
    const sid = activeVoiceSessionIdRef.current
    activeVoiceSessionIdRef.current = null
    setAudioLevel(0)
    setPendingPrompt(null)
    setVoiceProcessingStage(null)
    await captureControllerRef.current?.stopCapture()
    if (sid) {
      await gravoClient.stopVoiceSession({ sessionId: sid, reason: 'user_stop' })
    }
    setVoiceState('idle')
    const res = await gravoClient.getVoiceStatus()
    if (res.ok) setVoiceStatus(res.data)
  }, [])

  const handleToggleVoice = useCallback(async (): Promise<void> => {
    if (activeVoiceSessionIdRef.current) {
      await handleStopVoice()
      return
    }

    setVoiceNotice(null)
    const devices = await refreshAudioDevices()
    if (devices.length === 0) {
      const msg = 'No microphone input device was found on this system.'
      setVoiceState('error')
      setVoiceNotice(msg)
      await gravoClient.reportVoiceDeviceStatus({
        micAvailable: false,
        errorCode: 'NO_MICROPHONE',
        errorMessage: msg
      })
      return
    }

    const startRes = await gravoClient.startVoiceSession({
      deviceId: selectedDeviceIdRef.current,
      sampleRate: VOICE_SAMPLE_RATE
    })

    if (!startRes.ok) {
      setVoiceState('error')
      setVoiceNotice(startRes.error.message)
      return
    }

    const sessionId = startRes.data.sessionId
    activeVoiceSessionIdRef.current = sessionId
    rendererFrameCountRef.current = 0
    if (import.meta.env?.DEV) {
      console.debug('[voice-diag]', {
        stage: 'mic_click_session_created',
        ok: true,
        sid: sessionId.slice(0, 8)
      })
    }
    try {
      await captureControllerRef.current?.startCapture(selectedDeviceIdRef.current)
      setVoiceState('listening')
      const reportRes = await gravoClient.reportVoiceDeviceStatus({
        micAvailable: true,
        permissionState: 'granted'
      })
      if (reportRes.ok) setVoiceStatus(reportRes.data)
    } catch {
      // onError callback in AudioCaptureController already stops the session and sets the notice.
    }
  }, [handleStopVoice, refreshAudioDevices])

  const handleSelectVoiceDevice = async (deviceId: string, label?: string): Promise<void> => {
    selectedDeviceIdRef.current = deviceId
    const res = await gravoClient.selectVoiceDevice({ deviceId, label })
    if (res.ok) {
      setVoiceStatus(res.data)
    }
  }

  const handleSubmitCommand = async (text: string): Promise<CommandSubmitOutcome> => {
    if (isSubmittingPrompt) {
      return { ok: false, message: 'A request is already in progress.' }
    }

    setIsSubmittingPrompt(true)
    setPendingPrompt(text)
    setBackendError(null)

    try {
      const promptRes = await gravoClient.sendPrompt(text)
      if (!promptRes.ok) {
        return {
          ok: false,
          message: promptRes.error.message
        }
      }

      const [draftsRes, statusRes] = await Promise.all([
        gravoClient.listDrafts(),
        gravoClient.getSystemStatus()
      ])
      if (draftsRes.ok) {
        setDrafts([...draftsRes.data])
      }
      if (statusRes.ok) {
        setSystemStatus(statusRes.data)
      }

      return { ok: true }
    } finally {
      setPendingPrompt(null)
      setIsSubmittingPrompt(false)
    }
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
  const assistantState = mapVoiceToVisualState(
    voiceState,
    isSubmittingPrompt || pendingPrompt !== null
  )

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
                audioLevel={audioLevel}
                voiceState={voiceState}
                voiceProcessingStage={voiceProcessingStage}
                voiceNotice={voiceNotice}
                reducedMotion={preferences.reducedMotion}
                isSubmittingPrompt={isSubmittingPrompt || voiceState === 'processing'}
                pendingPrompt={pendingPrompt}
                drafts={drafts}
                backendError={backendError}
                onClearHistory={handleClearDrafts}
                onSubmitCommand={handleSubmitCommand}
                onToggleVoice={handleToggleVoice}
                onStopVoice={handleStopVoice}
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
                voiceStatus={voiceStatus}
                audioInputDevices={audioInputDevices}
                backendLoadState={backendLoadState}
                backendError={backendError}
                onRefreshStatus={loadBackendState}
                onUpdatePreferences={handleUpdatePreferences}
                onSelectVoiceDevice={handleSelectVoiceDevice}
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
