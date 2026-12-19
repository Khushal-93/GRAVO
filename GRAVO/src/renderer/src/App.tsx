import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type {
  MemoryRuntimeSnapshot,
  PersistedMemoryCandidate,
  PersistedMemoryItem,
  UpdateMemorySettingsRequest
} from '../../shared/memory'
import type {
  PersistedConversation,
  PersistedMessage,
  SystemStatus,
  TaskRuntimeStatus
} from '../../shared/ipc'
import type {
  SpeechProviderConsentSettings,
  SpeechProvidersSnapshot
} from '../../shared/speechProviders'
import type {
  TranscriptCorrectionRuntimeStatus,
  TranscriptCorrectionSettings
} from '../../shared/transcriptCorrection'
import { isEligibleAssistantSpeechText } from '../../shared/ttsText'
import {
  VOICE_SAMPLE_RATE,
  type AudioInputDeviceInfo,
  type AudioOutputDeviceInfo,
  type TtsRuntimeStatus,
  type TtsSessionState,
  type UpdateTtsSettingsRequest,
  type VoiceProcessingStage,
  type VoiceRuntimeStatus,
  type VoiceSessionMode,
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
import {
  createTtsPlaybackController,
  type TtsPlaybackController
} from './voice/ttsPlaybackController'
import {
  mapPersistedMessagesToTurns,
  removeConversationFromList,
  shouldCreateNewConversation,
  upsertConversationInList
} from './voice/conversationHistoryModel'

function mapVoiceToVisualState(
  voiceState: VoiceSessionState,
  voiceMode: VoiceSessionMode,
  isSubmittingPrompt: boolean,
  ttsState: TtsSessionState
): AssistantVisualState {
  if (ttsState === 'speaking') return 'speaking'
  if (voiceState === 'processing' || isSubmittingPrompt || ttsState === 'synthesizing') {
    return 'processing'
  }
  if (voiceState === 'listening' && voiceMode !== 'barge_in') return 'listening'
  if (voiceState === 'listening') return 'listening'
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
  const [conversations, setConversations] = useState<PersistedConversation[]>([])
  const [conversationsHasMore, setConversationsHasMore] = useState(false)
  const [includeArchived, setIncludeArchived] = useState(false)
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null)
  const [activeMessages, setActiveMessages] = useState<PersistedMessage[]>([])
  const [messagesHasMore, setMessagesHasMore] = useState(false)
  const [isLoadingMessages, setIsLoadingMessages] = useState(false)
  const [memorySnapshot, setMemorySnapshot] = useState<MemoryRuntimeSnapshot | null>(null)
  const [approvedMemories, setApprovedMemories] = useState<PersistedMemoryItem[]>([])
  const [pendingCandidates, setPendingCandidates] = useState<PersistedMemoryCandidate[]>([])
  const [memoryCategoryFilter, setMemoryCategoryFilter] = useState<string>('all')
  const [memorySearchQuery, setMemorySearchQuery] = useState<string>('')
  const [isLoadingMemory, setIsLoadingMemory] = useState(false)
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null)
  const [isSubmittingPrompt, setIsSubmittingPrompt] = useState(false)
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null)
  const [taskStatus, setTaskStatus] = useState<TaskRuntimeStatus | null>(null)
  const [voiceStatus, setVoiceStatus] = useState<VoiceRuntimeStatus | null>(null)
  const [ttsStatus, setTtsStatus] = useState<TtsRuntimeStatus | null>(null)
  const [speechProvidersSnapshot, setSpeechProvidersSnapshot] =
    useState<SpeechProvidersSnapshot | null>(null)
  const [transcriptCorrectionStatus, setTranscriptCorrectionStatus] =
    useState<TranscriptCorrectionRuntimeStatus | null>(null)
  const [audioInputDevices, setAudioInputDevices] = useState<AudioInputDeviceInfo[]>([])
  const [audioOutputDevices, setAudioOutputDevices] = useState<AudioOutputDeviceInfo[]>([])
  const [voiceState, setVoiceState] = useState<VoiceSessionState>('idle')
  const [voiceMode, setVoiceMode] = useState<VoiceSessionMode>('standard')
  const [ttsState, setTtsState] = useState<TtsSessionState>('idle')
  const [voiceProcessingStage, setVoiceProcessingStage] = useState<VoiceProcessingStage>(null)
  const [audioLevel, setAudioLevel] = useState(0)
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null)
  const [backendLoadState, setBackendLoadState] = useState<'loading' | 'connected' | 'error'>(
    'loading'
  )
  const [backendError, setBackendError] = useState<string | null>(null)
  const introTimersRef = useRef<number[]>([])
  const activeVoiceSessionIdRef = useRef<string | null>(null)
  const voiceConversationActiveRef = useRef(false)
  const voiceStateRef = useRef<VoiceSessionState>('idle')
  const voiceModeRef = useRef<VoiceSessionMode>('standard')
  const ttsStateRef = useRef<TtsSessionState>('idle')
  const ttsStatusRef = useRef<TtsRuntimeStatus | null>(null)
  const speechProvidersRef = useRef<SpeechProvidersSnapshot | null>(null)
  const activeTurnSeqRef = useRef(0)
  const bargeInTransitionTurnSeqRef = useRef<number | null>(null)
  const activeConversationIdRef = useRef<string | null>(null)
  const includeArchivedRef = useRef(false)
  const memoryCategoryRef = useRef('all')
  const memorySearchRef = useRef('')
  const messageLoadSeqRef = useRef(0)
  const captureControllerRef = useRef<AudioCaptureController | null>(null)
  const ttsPlaybackRef = useRef<TtsPlaybackController | null>(null)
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
    const ttsController = ttsPlaybackRef.current
    if (!controller) return []
    const [devices, outputs] = await Promise.all([
      controller.enumerateAudioInputs(),
      ttsController ? ttsController.enumerateAudioOutputs() : Promise.resolve([])
    ])
    setAudioInputDevices(devices)
    setAudioOutputDevices(outputs)
    const reportRes = await gravoClient.reportVoiceDeviceStatus({
      micAvailable: devices.length > 0
    })
    if (reportRes.ok) {
      setVoiceStatus(reportRes.data)
    }
    return devices
  }, [])

  const refreshMemoryState = useCallback(
    async (categoryOverride?: string, searchOverride?: string): Promise<void> => {
      const cat = categoryOverride ?? memoryCategoryRef.current
      const q = searchOverride ?? memorySearchRef.current
      setIsLoadingMemory(true)
      const [snapRes, approvedRes, pendingRes] = await Promise.all([
        gravoClient.getMemorySnapshot(),
        gravoClient.listApprovedMemories({
          ...(cat !== 'all' ? { category: cat } : {}),
          ...(q.trim() ? { search: q.trim() } : {}),
          limit: 100,
          offset: 0
        }),
        gravoClient.listMemoryCandidates({ status: 'pending', limit: 50, offset: 0 })
      ])
      setIsLoadingMemory(false)
      if (snapRes.ok) setMemorySnapshot(snapRes.data)
      if (approvedRes.ok) setApprovedMemories([...approvedRes.data.items])
      if (pendingRes.ok) setPendingCandidates([...pendingRes.data.items])
    },
    []
  )

  const refreshConversationList = useCallback(async (withArchived?: boolean): Promise<void> => {
    const showArchived = withArchived ?? includeArchivedRef.current
    const res = await gravoClient.listConversations({
      includeArchived: showArchived,
      limit: 30,
      offset: 0
    })
    if (res.ok) {
      setConversations([...res.data.items])
      setConversationsHasMore(res.data.hasMore)
    }
  }, [])

  const loadConversationMessages = useCallback(async (conversationId: string): Promise<void> => {
    const seq = ++messageLoadSeqRef.current
    setIsLoadingMessages(true)
    const res = await gravoClient.getConversationMessages({
      conversationId,
      limit: 50,
      offset: 0
    })
    if (seq !== messageLoadSeqRef.current) {
      return
    }
    setIsLoadingMessages(false)
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    setActiveMessages([...res.data.items])
    setMessagesHasMore(res.data.hasMore)
    setDrafts(mapPersistedMessagesToTurns(res.data.items))
    setBackendError(null)
  }, [])

  const loadBackendState = useCallback(async (): Promise<void> => {
    setBackendLoadState('loading')
    setIsLoadingHistory(true)
    const [statusRes, configRes, convRes, taskRes, voiceRes, ttsRes, speechProvRes, corrRes] =
      await Promise.all([
        gravoClient.getSystemStatus(),
        gravoClient.getConfig(),
        gravoClient.listConversations({
          includeArchived: includeArchivedRef.current,
          limit: 30,
          offset: 0
        }),
        gravoClient.getTaskStatus(),
        gravoClient.getVoiceStatus(),
        gravoClient.getTtsStatus(),
        gravoClient.getSpeechProvidersSnapshot(),
        gravoClient.getTranscriptCorrectionStatus()
      ])
    setIsLoadingHistory(false)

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
    if (convRes.ok) {
      setConversations([...convRes.data.items])
      setConversationsHasMore(convRes.data.hasMore)
    }
    if (taskRes.ok) {
      setTaskStatus(taskRes.data)
    }
    if (voiceRes.ok) {
      setVoiceStatus(voiceRes.data)
      selectedDeviceIdRef.current = voiceRes.data.selectedDeviceId
    }
    if (ttsRes.ok) {
      ttsStatusRef.current = ttsRes.data
      setTtsStatus(ttsRes.data)
      void ttsPlaybackRef.current?.setOutputDevice(ttsRes.data.settings.outputDeviceId)
    }
    if (speechProvRes.ok) {
      speechProvidersRef.current = speechProvRes.data
      setSpeechProvidersSnapshot(speechProvRes.data)
    }
    if (corrRes.ok) {
      setTranscriptCorrectionStatus(corrRes.data)
    }
    await Promise.all([refreshAudioDevices(), refreshMemoryState()])
  }, [refreshAudioDevices, refreshMemoryState])

  useEffect(() => {
    const controller = createAudioCaptureController({
      onFrame: (samples, rmsLevel, meta) => {
        const sid = activeVoiceSessionIdRef.current
        if (!sid || voiceStateRef.current !== 'listening') return
        if (ttsStateRef.current !== 'speaking' && voiceModeRef.current !== 'barge_in') {
          setAudioLevel(rmsLevel)
        }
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
            deviceTrackSampleRate: meta?.deviceTrackSampleRate,
            sampleCount: samples.length,
            sampleRate: VOICE_SAMPLE_RATE,
            inputRms: meta?.inputRms,
            outputRms: meta?.outputRms,
            resamplingLatencyMs: meta?.resamplingLatencyMs,
            ...(meta?.filterConfig ? { filterConfig: meta.filterConfig } : {}),
            rmsLevel: Number(rmsLevel.toFixed(4))
          })
        }
      },
      onError: (info) => {
        const sid = activeVoiceSessionIdRef.current
        activeVoiceSessionIdRef.current = null
        voiceConversationActiveRef.current = false
        voiceStateRef.current = 'error'
        voiceModeRef.current = 'standard'
        setAudioLevel(0)
        setVoiceState('error')
        setVoiceMode('standard')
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

    const ttsPlayback = createTtsPlaybackController({
      client: gravoClient,
      callbacks: {
        onStateChanged: (nextState) => {
          ttsStateRef.current = nextState
          setTtsState(nextState)
          if (nextState !== 'speaking' && voiceModeRef.current !== 'standard') {
            setAudioLevel(0)
          } else if (nextState !== 'speaking' && !activeVoiceSessionIdRef.current) {
            setAudioLevel(0)
          }
          if (nextState === 'idle' || nextState === 'error') {
            void gravoClient.getTtsStatus().then((res) => {
              if (res.ok) {
                ttsStatusRef.current = res.data
                setTtsStatus(res.data)
              }
            })
          }
        },
        onAudioLevel: (rmsLevel) => {
          if (ttsStateRef.current === 'speaking' || !activeVoiceSessionIdRef.current) {
            setAudioLevel(rmsLevel)
          }
        },
        onError: (message) => {
          setVoiceNotice(message)
        },
        onOutputDevicesChanged: (devices) => {
          setAudioOutputDevices(devices)
        },
        onDiagnostic: (diag) => {
          if (import.meta.env?.DEV) {
            console.debug('[tts-diag]', diag)
          }
        }
      }
    })
    ttsPlaybackRef.current = ttsPlayback

    const offTtsState = gravoClient.onTtsStateChanged((event) => {
      if (event.reason === 'barge_in' && ttsPlayback.isSpeaking()) {
        ttsStateRef.current = 'idle'
        setTtsState('idle')
        void ttsPlayback.stop('barge_in', false)
      }
    })

    const offState = gravoClient.onVoiceStateChanged((event) => {
      const nextMode: VoiceSessionMode = event.mode ?? 'standard'
      voiceStateRef.current = event.state
      voiceModeRef.current = nextMode
      setVoiceState(event.state)
      setVoiceMode(nextMode)
      setVoiceProcessingStage(event.processingStage ?? null)

      if (!event.micActive || event.state !== 'listening') {
        if (ttsStateRef.current !== 'speaking') {
          setAudioLevel(0)
        }
        const transitioningToBargeIn =
          event.state === 'idle' && bargeInTransitionTurnSeqRef.current === activeTurnSeqRef.current
        if (
          (event.state !== 'processing' || !voiceConversationActiveRef.current) &&
          !transitioningToBargeIn
        ) {
          void controller.stopCapture()
        }
      }
      if (event.state === 'idle' || event.state === 'error') {
        const transitioningToBargeIn =
          event.state === 'idle' && bargeInTransitionTurnSeqRef.current === activeTurnSeqRef.current
        activeVoiceSessionIdRef.current = null
        rendererFrameCountRef.current = 0
        if (!transitioningToBargeIn) {
          bargeInTransitionTurnSeqRef.current = null
          voiceConversationActiveRef.current = false
        }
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
        if (
          event.bargeIn ||
          ttsPlayback.isSpeaking() ||
          ttsStateRef.current === 'speaking' ||
          ttsStateRef.current === 'synthesizing'
        ) {
          activeTurnSeqRef.current += 1
          bargeInTransitionTurnSeqRef.current = null
          voiceModeRef.current = 'standard'
          setVoiceMode('standard')
          ttsStateRef.current = 'idle'
          setTtsState('idle')
          void ttsPlayback.stop('barge_in')
        }
      } else if (event.type === 'silence') {
        bargeInTransitionTurnSeqRef.current = null
        voiceConversationActiveRef.current = false
        activeVoiceSessionIdRef.current = null
        setVoiceNotice(event.message ?? 'No speech detected within 8 seconds.')
        void controller.stopCapture()
      } else if (
        event.type === 'vad-error' ||
        event.type === 'device-error' ||
        event.type === 'stt-error'
      ) {
        bargeInTransitionTurnSeqRef.current = null
        voiceConversationActiveRef.current = false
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
      if ((event.status === 'partial' || event.status === 'ok') && event.text) {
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
      const turnSeq = ++activeTurnSeqRef.current
      if (!event.ok && event.error) {
        setVoiceNotice(event.error.message)
      }
      const canSpeakReply = Boolean(
        event.ok &&
        event.response?.replyText &&
        isEligibleAssistantSpeechText(event.response.replyText)
      )
      const cloudTtsReady = Boolean(
        speechProvidersRef.current?.policy.tts.effectiveProvider === 'cloud-sarvam-bulbul' &&
        speechProvidersRef.current.policy.tts.cloudSynthesisPermitted
      )
      const ttsReadyForBargeIn = Boolean(
        canSpeakReply &&
        voiceConversationActiveRef.current &&
        ttsStatusRef.current?.settings.enabled !== false &&
        (ttsStatusRef.current?.available !== false || cloudTtsReady)
      )

      if (canSpeakReply && event.response?.replyText) {
        // Trigger TTS session start immediately without waiting for drafts/status UI refresh IPCs.
        void ttsPlaybackRef.current?.speakResponse(event.response.replyText)
      }

      if (ttsReadyForBargeIn) {
        bargeInTransitionTurnSeqRef.current = turnSeq
        void gravoClient
          .startVoiceSession({
            deviceId: selectedDeviceIdRef.current,
            sampleRate: VOICE_SAMPLE_RATE,
            mode: 'barge_in',
            ttsActive: true
          })
          .then(async (bargeRes) => {
            if (bargeInTransitionTurnSeqRef.current === turnSeq) {
              bargeInTransitionTurnSeqRef.current = null
            }
            if (!bargeRes.ok) {
              voiceConversationActiveRef.current = false
              void controller.stopCapture()
              return
            }
            if (turnSeq !== activeTurnSeqRef.current || !voiceConversationActiveRef.current) {
              void gravoClient
                .stopVoiceSession({
                  sessionId: bargeRes.data.sessionId,
                  reason: 'superseded'
                })
                .catch(() => {})
              return
            }
            activeVoiceSessionIdRef.current = bargeRes.data.sessionId
            voiceStateRef.current = 'listening'
            voiceModeRef.current = 'barge_in'
            setVoiceState('listening')
            setVoiceMode('barge_in')
            try {
              await controller.ensureCapturing(selectedDeviceIdRef.current)
            } catch {
              // Capture controller error handler cleans up the session.
            }
          })
      } else if (voiceConversationActiveRef.current) {
        voiceConversationActiveRef.current = false
        void controller.stopCapture()
      }

      const cid = event.response?.conversationId
      if (cid) {
        activeConversationIdRef.current = cid
        setActiveConversationId(cid)
      }
      void Promise.all([
        cid ? loadConversationMessages(cid) : Promise.resolve(),
        refreshConversationList(),
        gravoClient.getSystemStatus()
      ]).then(([, , statusRes]) => {
        if (turnSeq !== activeTurnSeqRef.current) {
          return
        }
        setPendingPrompt(null)
        if (statusRes.ok) {
          setSystemStatus(statusRes.data)
        }
      })
    })

    const offMemoryUpdated = gravoClient.onMemoryUpdated(() => {
      void refreshMemoryState()
    })

    const initId = window.setTimeout(() => {
      void loadBackendState()
    }, 0)

    return () => {
      window.clearTimeout(initId)
      offTtsState()
      offState()
      offVad()
      offTranscript()
      offTurnCompleted()
      offMemoryUpdated()
      controller.dispose()
      captureControllerRef.current = null
      ttsPlayback.dispose()
      ttsPlaybackRef.current = null
    }
  }, [loadBackendState, loadConversationMessages, refreshConversationList, refreshMemoryState])

  const handleSelectSection = useCallback(
    (section: NavSection): void => {
      setActiveSection(section)
      if (section === 'memory') {
        void refreshMemoryState()
      }
    },
    [refreshMemoryState]
  )

  const handleStopVoice = useCallback(async (): Promise<void> => {
    const sid = activeVoiceSessionIdRef.current
    activeTurnSeqRef.current += 1
    bargeInTransitionTurnSeqRef.current = null
    voiceConversationActiveRef.current = false
    activeVoiceSessionIdRef.current = null
    voiceStateRef.current = 'idle'
    voiceModeRef.current = 'standard'
    setAudioLevel(0)
    setPendingPrompt(null)
    setVoiceProcessingStage(null)
    setVoiceMode('standard')
    await captureControllerRef.current?.stopCapture()
    if (sid) {
      await gravoClient.stopVoiceSession({ sessionId: sid, reason: 'user_stop' })
    }
    setVoiceState('idle')
    const res = await gravoClient.getVoiceStatus()
    if (res.ok) setVoiceStatus(res.data)
  }, [])

  const handleStopTts = useCallback(async (): Promise<void> => {
    await ttsPlaybackRef.current?.stop('user_stop')
    setAudioLevel(0)
  }, [])

  const handleToggleVoice = useCallback(async (): Promise<void> => {
    if (activeVoiceSessionIdRef.current) {
      await handleStopVoice()
      return
    }

    activeTurnSeqRef.current += 1
    bargeInTransitionTurnSeqRef.current = null
    voiceConversationActiveRef.current = true
    void ttsPlaybackRef.current?.unlockAudio()
    await ttsPlaybackRef.current?.stop('superseded')
    setVoiceNotice(null)
    const devices = await refreshAudioDevices()
    if (devices.length === 0) {
      voiceConversationActiveRef.current = false
      const msg = 'No microphone input device was found on this system.'
      voiceStateRef.current = 'error'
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
      sampleRate: VOICE_SAMPLE_RATE,
      mode: 'standard'
    })

    if (!startRes.ok) {
      voiceConversationActiveRef.current = false
      voiceStateRef.current = 'error'
      setVoiceState('error')
      setVoiceNotice(startRes.error.message)
      return
    }

    const sessionId = startRes.data.sessionId
    activeVoiceSessionIdRef.current = sessionId
    voiceStateRef.current = 'listening'
    voiceModeRef.current = 'standard'
    setVoiceMode('standard')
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
      voiceConversationActiveRef.current = false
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

  const handleUpdateTtsSettings = async (patch: UpdateTtsSettingsRequest): Promise<void> => {
    if (patch.enabled === false) {
      await ttsPlaybackRef.current?.stop('user_stop')
    }
    if (patch.outputDeviceId !== undefined) {
      await ttsPlaybackRef.current?.setOutputDevice(patch.outputDeviceId)
    }
    const res = await gravoClient.updateTtsSettings(patch)
    if (res.ok) {
      ttsStatusRef.current = res.data
      setTtsStatus(res.data)
    } else {
      setBackendError(res.error.message)
    }
  }

  const handleUpdateSpeechProviderSettings = async (
    patch: Partial<SpeechProviderConsentSettings>
  ): Promise<void> => {
    if (patch.cloudSpeechEnabled === false) {
      await ttsPlaybackRef.current?.stop('superseded')
    }
    const res = await gravoClient.updateSpeechProviderSettings(patch)
    if (res.ok) {
      speechProvidersRef.current = res.data
      setSpeechProvidersSnapshot(res.data)
      setBackendError(null)
    } else {
      setBackendError(res.error.message)
    }
  }

  const handleUpdateTranscriptCorrectionSettings = async (
    patch: Partial<TranscriptCorrectionSettings>
  ): Promise<void> => {
    const res = await gravoClient.updateTranscriptCorrectionSettings(patch)
    if (res.ok) {
      setTranscriptCorrectionStatus(res.data)
      setBackendError(null)
    } else {
      setBackendError(res.error.message)
    }
  }

  const handleSubmitCommand = async (text: string): Promise<CommandSubmitOutcome> => {
    if (isSubmittingPrompt) {
      return { ok: false, message: 'A request is already in progress.' }
    }

    const submitSeq = ++activeTurnSeqRef.current
    voiceConversationActiveRef.current = false
    if (activeVoiceSessionIdRef.current) {
      const sid = activeVoiceSessionIdRef.current
      activeVoiceSessionIdRef.current = null
      void captureControllerRef.current?.stopCapture()
      void gravoClient.stopVoiceSession({ sessionId: sid, reason: 'superseded' })
    }
    void ttsPlaybackRef.current?.unlockAudio()
    void ttsPlaybackRef.current?.stop('superseded')
    setIsSubmittingPrompt(true)
    setPendingPrompt(text)
    setBackendError(null)

    try {
      const targetCid = activeConversationIdRef.current ?? undefined
      const promptRes = await gravoClient.sendPrompt(text, targetCid)
      if (submitSeq !== activeTurnSeqRef.current) {
        return { ok: true }
      }
      if (!promptRes.ok) {
        return {
          ok: false,
          message: promptRes.error.message
        }
      }

      if (isEligibleAssistantSpeechText(promptRes.data.replyText)) {
        // Start local TTS synthesis immediately rather than blocking on history/status IPCs.
        void ttsPlaybackRef.current?.speakResponse(promptRes.data.replyText)
      }

      const persistedCid = promptRes.data.conversationId ?? targetCid
      if (persistedCid) {
        activeConversationIdRef.current = persistedCid
        setActiveConversationId(persistedCid)
      }

      const [, , statusRes] = await Promise.all([
        persistedCid ? loadConversationMessages(persistedCid) : Promise.resolve(),
        refreshConversationList(),
        gravoClient.getSystemStatus(),
        refreshMemoryState()
      ])
      if (statusRes.ok) {
        setSystemStatus(statusRes.data)
      }

      return { ok: true }
    } finally {
      setPendingPrompt(null)
      setIsSubmittingPrompt(false)
    }
  }

  const handleNewConversation = async (): Promise<void> => {
    messageLoadSeqRef.current += 1
    setIsLoadingMessages(false)
    setPendingPrompt(null)
    setBackendError(null)
    if (!shouldCreateNewConversation(activeConversationIdRef.current, activeMessages.length)) {
      return
    }
    const res = await gravoClient.createConversation({ title: 'New Conversation' })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    activeConversationIdRef.current = res.data.id
    setActiveConversationId(res.data.id)
    setActiveMessages([])
    setMessagesHasMore(false)
    setDrafts([])
    setConversations((prev) => upsertConversationInList(prev, res.data, includeArchivedRef.current))
    if (activeSection !== 'home' && activeSection !== 'conversations') {
      setActiveSection('home')
    }
  }

  const handleSelectConversation = async (conversationId: string): Promise<void> => {
    activeConversationIdRef.current = conversationId
    setActiveConversationId(conversationId)
    setActiveMessages([])
    setMessagesHasMore(false)
    setDrafts([])
    if (activeSection !== 'home' && activeSection !== 'conversations') {
      setActiveSection('home')
    }
    await loadConversationMessages(conversationId)
  }

  const handleRenameConversation = async (
    conversationId: string,
    title: string
  ): Promise<boolean> => {
    const res = await gravoClient.renameConversation({ conversationId, title })
    if (!res.ok) {
      setBackendError(res.error.message)
      return false
    }
    setConversations((prev) => upsertConversationInList(prev, res.data, includeArchivedRef.current))
    return true
  }

  const handleArchiveConversation = async (
    conversationId: string,
    archived: boolean
  ): Promise<void> => {
    const res = await gravoClient.archiveConversation({ conversationId, archived })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    setConversations((prev) => upsertConversationInList(prev, res.data, includeArchivedRef.current))
    if (
      conversationId === activeConversationIdRef.current &&
      archived &&
      !includeArchivedRef.current
    ) {
      activeConversationIdRef.current = null
      setActiveConversationId(null)
      setActiveMessages([])
      setMessagesHasMore(false)
      setDrafts([])
    }
  }

  const handleDeleteConversation = async (conversationId: string): Promise<void> => {
    const res = await gravoClient.deleteConversation({ conversationId })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    if (res.data.deleted) {
      setConversations((prev) => removeConversationFromList(prev, conversationId))
      if (conversationId === activeConversationIdRef.current) {
        messageLoadSeqRef.current += 1
        activeConversationIdRef.current = null
        setActiveConversationId(null)
        setActiveMessages([])
        setMessagesHasMore(false)
        setDrafts([])
      }
    }
  }

  const handleToggleIncludeArchived = async (next: boolean): Promise<void> => {
    includeArchivedRef.current = next
    setIncludeArchived(next)
    await refreshConversationList(next)
  }

  const handleMemorySearchChange = async (q: string): Promise<void> => {
    memorySearchRef.current = q
    setMemorySearchQuery(q)
    await refreshMemoryState(memoryCategoryRef.current, q)
  }

  const handleMemoryCategoryChange = async (cat: string): Promise<void> => {
    memoryCategoryRef.current = cat
    setMemoryCategoryFilter(cat)
    await refreshMemoryState(cat, memorySearchRef.current)
  }

  const handleApproveMemoryCandidate = async (
    candidateId: string,
    editedContent?: string,
    category?: string
  ): Promise<void> => {
    const res = await gravoClient.approveMemoryCandidate({
      candidateId,
      ...(editedContent !== undefined ? { editedContent } : {}),
      ...(category !== undefined ? { category } : {})
    })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleApproveMemoryBatch = async (candidateIds: readonly string[]): Promise<void> => {
    if (candidateIds.length === 0) return
    const res = await gravoClient.approveMemoryCandidatesBatch({
      candidateIds: [...candidateIds]
    })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleRejectMemoryCandidate = async (candidateId: string): Promise<void> => {
    const res = await gravoClient.rejectMemoryCandidate({ candidateId })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleUpdateMemoryItem = async (
    id: string,
    content: string,
    category?: string
  ): Promise<void> => {
    const res = await gravoClient.updateMemoryItem({
      id,
      content,
      ...(category ? { category } : {})
    })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleDeleteMemoryItem = async (id: string): Promise<void> => {
    const res = await gravoClient.deleteMemoryItem({ id })
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleClearApprovedMemories = async (): Promise<void> => {
    const res = await gravoClient.clearApprovedMemories()
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleUpdateMemorySettings = async (patch: UpdateMemorySettingsRequest): Promise<void> => {
    const res = await gravoClient.updateMemorySettings(patch)
    if (!res.ok) {
      setBackendError(res.error.message)
      return
    }
    await refreshMemoryState()
  }

  const handleLoadMoreConversations = async (): Promise<void> => {
    const res = await gravoClient.listConversations({
      includeArchived: includeArchivedRef.current,
      limit: 30,
      offset: conversations.length
    })
    if (res.ok) {
      setConversations((prev) => [...prev, ...res.data.items])
      setConversationsHasMore(res.data.hasMore)
    }
  }

  const handleLoadMoreMessages = async (): Promise<void> => {
    const cid = activeConversationIdRef.current
    if (!cid) return
    const seq = messageLoadSeqRef.current
    const res = await gravoClient.getConversationMessages({
      conversationId: cid,
      limit: 50,
      offset: activeMessages.length
    })
    if (seq !== messageLoadSeqRef.current || cid !== activeConversationIdRef.current) {
      return
    }
    if (res.ok) {
      const merged = [...activeMessages, ...res.data.items]
      setActiveMessages(merged)
      setMessagesHasMore(res.data.hasMore)
      setDrafts(mapPersistedMessagesToTurns(merged))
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
    voiceMode,
    isSubmittingPrompt || pendingPrompt !== null,
    ttsState
  )

  return (
    <div className={`ap-shell ${introPhase === 'revealing' ? 'ap-shell--revealing' : ''}`}>
      <IntroSequence phase={introPhase} onSkip={skipIntro} />

      {dashboardMounted && (
        <>
          <Sidebar
            activeSection={activeSection}
            collapsed={preferences.compactSidebar}
            conversations={conversations}
            activeConversationId={activeConversationId}
            isLoadingHistory={isLoadingHistory}
            onSelectSection={handleSelectSection}
            onToggleCollapse={() =>
              void handleUpdatePreferences({ compactSidebar: !preferences.compactSidebar })
            }
            onNewConversation={handleNewConversation}
            onSelectConversation={handleSelectConversation}
            onRenameConversation={handleRenameConversation}
            onArchiveConversation={handleArchiveConversation}
            onDeleteConversation={handleDeleteConversation}
          />

          <main className="ap-main">
            {activeSection === 'home' && (
              <DashboardView
                assistantState={assistantState}
                audioLevel={audioLevel}
                voiceState={voiceState}
                voiceProcessingStage={voiceProcessingStage}
                voiceNotice={voiceNotice}
                ttsState={ttsState}
                reducedMotion={preferences.reducedMotion}
                isSubmittingPrompt={isSubmittingPrompt || voiceState === 'processing'}
                pendingPrompt={pendingPrompt}
                drafts={drafts}
                isLoadingMessages={isLoadingMessages}
                backendError={backendError}
                onNewConversation={handleNewConversation}
                onSubmitCommand={handleSubmitCommand}
                onToggleVoice={handleToggleVoice}
                onStopVoice={handleStopVoice}
                onStopTts={handleStopTts}
                onNavigate={handleSelectSection}
              />
            )}

            {activeSection === 'conversations' && (
              <ConversationsView
                drafts={drafts}
                conversations={conversations}
                activeConversationId={activeConversationId}
                includeArchived={includeArchived}
                isLoadingHistory={isLoadingHistory}
                isLoadingMessages={isLoadingMessages}
                conversationsHasMore={conversationsHasMore}
                messagesHasMore={messagesHasMore}
                onNewConversation={handleNewConversation}
                onSelectConversation={handleSelectConversation}
                onRenameConversation={handleRenameConversation}
                onArchiveConversation={handleArchiveConversation}
                onDeleteConversation={handleDeleteConversation}
                onToggleIncludeArchived={handleToggleIncludeArchived}
                onLoadMoreConversations={handleLoadMoreConversations}
                onLoadMoreMessages={handleLoadMoreMessages}
                onBackHome={() => setActiveSection('home')}
              />
            )}

            {activeSection === 'tasks' && <TasksView taskStatus={taskStatus} />}
            {activeSection === 'memory' && (
              <MemoryView
                snapshot={memorySnapshot}
                approvedMemories={approvedMemories}
                pendingCandidates={pendingCandidates}
                categoryFilter={memoryCategoryFilter}
                searchQuery={memorySearchQuery}
                isLoading={isLoadingMemory}
                onRefresh={() => refreshMemoryState()}
                onSearchChange={handleMemorySearchChange}
                onCategoryChange={handleMemoryCategoryChange}
                onApproveCandidate={handleApproveMemoryCandidate}
                onApproveBatch={handleApproveMemoryBatch}
                onRejectCandidate={handleRejectMemoryCandidate}
                onUpdateMemory={handleUpdateMemoryItem}
                onDeleteMemory={handleDeleteMemoryItem}
                onClearApproved={handleClearApprovedMemories}
                onUpdateSettings={handleUpdateMemorySettings}
                onViewSourceConversation={async (cid) => {
                  setActiveSection('conversations')
                  await handleSelectConversation(cid)
                }}
              />
            )}

            {activeSection === 'settings' && (
              <SettingsView
                preferences={preferences}
                providers={INITIAL_PROVIDERS}
                systemStatus={systemStatus}
                voiceStatus={voiceStatus}
                ttsStatus={ttsStatus}
                speechProvidersSnapshot={speechProvidersSnapshot}
                transcriptCorrectionStatus={transcriptCorrectionStatus}
                audioInputDevices={audioInputDevices}
                audioOutputDevices={audioOutputDevices}
                backendLoadState={backendLoadState}
                backendError={backendError}
                onRefreshStatus={loadBackendState}
                onUpdatePreferences={handleUpdatePreferences}
                onSelectVoiceDevice={handleSelectVoiceDevice}
                onUpdateTtsSettings={handleUpdateTtsSettings}
                onUpdateSpeechProviderSettings={handleUpdateSpeechProviderSettings}
                onUpdateTranscriptCorrectionSettings={handleUpdateTranscriptCorrectionSettings}
                onNavigate={handleSelectSection}
              />
            )}
          </main>
        </>
      )}
    </div>
  )
}

export default App
