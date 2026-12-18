import type { JSX } from 'react'
import { ArrowLeft, RefreshCw, Trash2 } from 'lucide-react'
import type { SystemStatus, TaskRuntimeStatus } from '../../../shared/ipc'
import {
  SARVAM_BULBUL_SPEAKER_OPTIONS,
  type SarvamLanguageCode,
  type SarvamSttMode,
  type SpeechProviderConsentSettings,
  type SpeechProvidersSnapshot,
  type SttProviderId,
  type TtsProviderId
} from '../../../shared/speechProviders'
import {
  DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
  type TranscriptCorrectionRuntimeStatus,
  type TranscriptCorrectionSettings
} from '../../../shared/transcriptCorrection'
import type {
  AudioInputDeviceInfo,
  AudioOutputDeviceInfo,
  TtsRuntimeStatus,
  UpdateTtsSettingsRequest,
  VoiceRuntimeStatus
} from '../../../shared/voice'
import { ChatThread } from './ChatThread'
import type {
  LocalCommandDraft,
  NavSection,
  ProviderStatusItem,
  UiPreferences
} from '../types/gravo'

interface PageHeaderProps {
  title: string
  subtitle: string
  action?: JSX.Element
}

function PageHeader({ title, subtitle, action }: PageHeaderProps): JSX.Element {
  return (
    <header className="ap-page-header">
      <div>
        <h1 className="ap-page-title">{title}</h1>
        <p className="ap-page-subtitle">{subtitle}</p>
      </div>
      {action && <div className="ap-page-actions">{action}</div>}
    </header>
  )
}

interface ConversationsViewProps {
  drafts: readonly LocalCommandDraft[]
  onClearDrafts: () => Promise<void>
  onBackHome: () => void
}

export function ConversationsView({
  drafts,
  onClearDrafts,
  onBackHome
}: ConversationsViewProps): JSX.Element {
  return (
    <div className="ap-page">
      <PageHeader
        title="Conversations"
        subtitle="Session prompt history managed by the local backend."
        action={
          <>
            {drafts.length > 0 && (
              <button type="button" className="ap-btn" onClick={() => void onClearDrafts()}>
                <Trash2 size={14} strokeWidth={1.6} />
                <span>Clear</span>
              </button>
            )}
            <button type="button" className="ap-btn" onClick={onBackHome}>
              <ArrowLeft size={14} strokeWidth={1.6} />
              <span>Home</span>
            </button>
          </>
        }
      />

      {drafts.length === 0 ? (
        <p className="ap-empty">No conversations yet.</p>
      ) : (
        <div className="ap-conversations-thread-wrap">
          <ChatThread turns={drafts} />
        </div>
      )}
    </div>
  )
}

interface TasksViewProps {
  taskStatus: TaskRuntimeStatus | null
}

export function TasksView({ taskStatus }: TasksViewProps): JSX.Element {
  return (
    <div className="ap-page">
      <PageHeader title="Tasks" subtitle="Autonomous planning and execution." />
      <div className="ap-list">
        <div className="ap-row">
          <div className="ap-row__main">
            <span className="ap-row__title">Task runtime</span>
            <span className="ap-row__sub">
              {taskStatus?.reason ?? 'Desktop and browser automation are not connected yet.'}
            </span>
          </div>
          <span className="ap-row__meta">
            {taskStatus?.available ? 'Available' : 'Not Connected'}
          </span>
        </div>
      </div>
    </div>
  )
}

export function MemoryView(): JSX.Element {
  return (
    <div className="ap-page">
      <PageHeader title="Memory" subtitle="Context, preferences, and semantic recall." />
      <div className="ap-list">
        <div className="ap-row">
          <div className="ap-row__main">
            <span className="ap-row__title">Session memory</span>
            <span className="ap-row__sub">In-memory local backend draft store</span>
          </div>
          <span className="ap-row__meta">Local</span>
        </div>
        <div className="ap-row">
          <div className="ap-row__main">
            <span className="ap-row__title">Moss semantic index</span>
            <span className="ap-row__sub">Persistent context retrieval</span>
          </div>
          <span className="ap-row__meta">Not Connected</span>
        </div>
        <div className="ap-row">
          <div className="ap-row__main">
            <span className="ap-row__title">Local database</span>
            <span className="ap-row__sub">Conversation and episodic history</span>
          </div>
          <span className="ap-row__meta">Not Connected</span>
        </div>
      </div>
    </div>
  )
}

interface SettingsViewProps {
  preferences: UiPreferences
  providers: readonly ProviderStatusItem[]
  systemStatus: SystemStatus | null
  voiceStatus: VoiceRuntimeStatus | null
  ttsStatus: TtsRuntimeStatus | null
  speechProvidersSnapshot: SpeechProvidersSnapshot | null
  transcriptCorrectionStatus: TranscriptCorrectionRuntimeStatus | null
  audioInputDevices: readonly AudioInputDeviceInfo[]
  audioOutputDevices: readonly AudioOutputDeviceInfo[]
  backendLoadState: 'loading' | 'connected' | 'error'
  backendError: string | null
  onRefreshStatus: () => Promise<void>
  onUpdatePreferences: (patch: Partial<UiPreferences>) => Promise<void>
  onSelectVoiceDevice: (deviceId: string, label?: string) => Promise<void>
  onUpdateTtsSettings: (patch: UpdateTtsSettingsRequest) => Promise<void>
  onUpdateSpeechProviderSettings: (patch: Partial<SpeechProviderConsentSettings>) => Promise<void>
  onUpdateTranscriptCorrectionSettings: (
    patch: Partial<TranscriptCorrectionSettings>
  ) => Promise<void>
  onNavigate: (section: NavSection) => void
}

function formatTtsLabel(ttsStatus: TtsRuntimeStatus | null): string {
  if (!ttsStatus) return 'Checking...'
  if (!ttsStatus.settings.enabled) return 'Disabled'
  if (ttsStatus.state === 'not_installed') return 'TTS Model Not Installed'
  if (ttsStatus.state === 'corrupt') return 'TTS Model Corrupt'
  if (ttsStatus.state === 'error') return 'TTS Error'
  if (ttsStatus.state === 'initializing') return 'Initializing...'
  if (ttsStatus.state === 'ready') return 'Kokoro TTS Ready'
  return ttsStatus.available ? 'Standby (Kokoro Installed)' : 'Unavailable'
}

function formatVadLabel(voiceStatus: VoiceRuntimeStatus | null): string {
  if (!voiceStatus) return 'Checking...'
  if (voiceStatus.vadState === 'error') return 'VAD Error'
  if (voiceStatus.sttState === 'not_installed') return 'STT Model Not Installed'
  if (voiceStatus.sttState === 'corrupt') return 'STT Model Corrupt'
  if (voiceStatus.sttState === 'error') return 'STT Error'
  if (voiceStatus.sttState === 'ready' && voiceStatus.vadState === 'ready') {
    return 'VAD + Whisper STT Ready'
  }
  if (voiceStatus.vadState === 'ready') return 'VAD Ready'
  if (voiceStatus.vadState === 'initializing' || voiceStatus.sttState === 'initializing') {
    return 'Initializing...'
  }
  return voiceStatus.vadModelReady || voiceStatus.available
    ? 'Standby (Local Voice Ready)'
    : 'Unavailable'
}

function formatPermissionLabel(voiceStatus: VoiceRuntimeStatus | null): string {
  if (!voiceStatus) return 'Unknown'
  if (voiceStatus.permissionState === 'granted') return 'Granted'
  if (voiceStatus.permissionState === 'denied') return 'Denied'
  if (voiceStatus.permissionState === 'prompt') return 'Ask on Mic Click'
  return 'Unknown'
}

export function SettingsView({
  preferences,
  providers,
  systemStatus,
  voiceStatus,
  ttsStatus,
  speechProvidersSnapshot,
  transcriptCorrectionStatus,
  audioInputDevices,
  audioOutputDevices,
  backendLoadState,
  backendError,
  onRefreshStatus,
  onUpdatePreferences,
  onSelectVoiceDevice,
  onUpdateTtsSettings,
  onUpdateSpeechProviderSettings,
  onUpdateTranscriptCorrectionSettings,
  onNavigate
}: SettingsViewProps): JSX.Element {
  const providerRows = systemStatus?.providers ?? providers
  const spSettings = speechProvidersSnapshot?.settings
  const sttPolicy = speechProvidersSnapshot?.policy.stt
  const ttsPolicy = speechProvidersSnapshot?.policy.tts
  const sarvamKeyConfigured = speechProvidersSnapshot?.hasSarvamCredentials ?? false
  const selectedSttStatus = speechProvidersSnapshot?.statuses.find(
    (s) => s.providerId === (spSettings?.sttProvider ?? 'local-whisper')
  )
  const selectedTtsStatus = speechProvidersSnapshot?.statuses.find(
    (s) => s.providerId === (spSettings?.ttsProvider ?? 'local-kokoro')
  )

  return (
    <div className="ap-page">
      <PageHeader
        title="Settings"
        subtitle="Interface preferences and local backend status."
        action={
          <>
            <button type="button" className="ap-btn" onClick={() => void onRefreshStatus()}>
              <RefreshCw size={14} strokeWidth={1.6} />
              <span>Refresh</span>
            </button>
            <button type="button" className="ap-btn" onClick={() => onNavigate('home')}>
              <ArrowLeft size={14} strokeWidth={1.6} />
              <span>Home</span>
            </button>
          </>
        }
      />

      <section className="ap-section">
        <h2 className="ap-section-heading">Interface</h2>
        <div className="ap-list">
          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Reduce motion</span>
              <span className="ap-row__sub">Disable cursor tracking on the visualization</span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              checked={preferences.reducedMotion}
              onChange={(e) => void onUpdatePreferences({ reducedMotion: e.target.checked })}
            />
          </label>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Compact sidebar</span>
              <span className="ap-row__sub">Show icons only in the navigation rail</span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              checked={preferences.compactSidebar}
              onChange={(e) => void onUpdatePreferences({ compactSidebar: e.target.checked })}
            />
          </label>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">System versions</span>
              <span className="ap-row__sub">Show desktop runtime details below</span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              checked={preferences.showSystemVersions}
              onChange={(e) => void onUpdatePreferences({ showSystemVersions: e.target.checked })}
            />
          </label>
        </div>
      </section>

      <section className="ap-section">
        <h2 className="ap-section-heading">System &amp; Connections</h2>
        <div className="ap-list">
          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Local backend</span>
              <span className="ap-row__sub">
                {backendError ??
                  (systemStatus
                    ? `v${systemStatus.appVersion} · ${systemStatus.platform} (${systemStatus.arch})`
                    : 'Connecting via secure Electron IPC')}
              </span>
            </div>
            <span className="ap-row__meta">
              {backendLoadState === 'loading'
                ? 'Checking...'
                : backendLoadState === 'error'
                  ? 'Unavailable'
                  : 'Connected'}
            </span>
          </div>

          {providerRows.map((provider) => (
            <div key={provider.id} className="ap-row">
              <div className="ap-row__main">
                <span className="ap-row__title">{provider.name}</span>
                <span className="ap-row__sub">{provider.role}</span>
              </div>
              <span className="ap-row__meta">
                {'statusLabel' in provider ? provider.statusLabel : provider.status}
              </span>
            </div>
          ))}

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Voice engine</span>
              <span className="ap-row__sub">
                {voiceStatus?.errorMessage
                  ? voiceStatus.errorMessage
                  : voiceStatus?.sttSetupInstructions
                    ? voiceStatus.sttSetupInstructions
                    : `Mic: ${voiceStatus?.micAvailable === false ? 'No Microphone' : 'Available'} · Permission: ${formatPermissionLabel(voiceStatus)} · STT: ${voiceStatus?.sttModelId ?? 'sherpa-onnx-whisper-base.en'}`}
              </span>
            </div>
            <span className="ap-row__meta">{formatVadLabel(voiceStatus)}</span>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Microphone input</span>
              <span className="ap-row__sub">
                {audioInputDevices.length === 0
                  ? 'No audio input devices detected'
                  : 'Select microphone for local Silero VAD capture (16 kHz mono)'}
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Microphone input device"
              value={voiceStatus?.selectedDeviceId ?? 'default'}
              disabled={audioInputDevices.length === 0 || Boolean(voiceStatus?.micActive)}
              onChange={(e) => {
                const selected = audioInputDevices.find((d) => d.deviceId === e.target.value)
                void onSelectVoiceDevice(e.target.value, selected?.label)
              }}
            >
              <option value="default">System Default Microphone</option>
              {audioInputDevices
                .filter((d) => d.deviceId !== 'default')
                .map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
            </select>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Speech output (TTS)</span>
              <span className="ap-row__sub">
                {ttsStatus?.errorMessage
                  ? ttsStatus.errorMessage
                  : ttsStatus?.setupInstructions
                    ? ttsStatus.setupInstructions
                    : `Model: ${ttsStatus?.modelId ?? 'kokoro-int8-en-v0_19'} · ${ttsStatus?.sampleRate ?? 24000} Hz local synthesis`}
              </span>
            </div>
            <span className="ap-row__meta">{formatTtsLabel(ttsStatus)}</span>
          </div>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Speak responses</span>
              <span className="ap-row__sub">
                Read successful assistant replies aloud via local neural TTS
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              checked={ttsStatus?.settings.enabled ?? true}
              onChange={(e) => void onUpdateTtsSettings({ enabled: e.target.checked })}
            />
          </label>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Speech voice</span>
              <span className="ap-row__sub">Kokoro-82M speaker profile</span>
            </div>
            <select
              className="ap-select"
              aria-label="Speech voice"
              value={String(ttsStatus?.settings.voiceId ?? 3)}
              disabled={!ttsStatus?.settings.enabled}
              onChange={(e) => void onUpdateTtsSettings({ voiceId: Number(e.target.value) })}
            >
              {(ttsStatus?.voices ?? []).map((voice) => (
                <option key={voice.id} value={String(voice.id)}>
                  {voice.label}
                </option>
              ))}
            </select>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Speech speed</span>
              <span className="ap-row__sub">Synthesis speaking rate multiplier (0.75x – 1.5x)</span>
            </div>
            <select
              className="ap-select"
              aria-label="Speech speed"
              value={String(ttsStatus?.settings.speed ?? 1)}
              disabled={!ttsStatus?.settings.enabled}
              onChange={(e) => void onUpdateTtsSettings({ speed: Number(e.target.value) })}
            >
              <option value="0.75">0.75x</option>
              <option value="0.9">0.90x</option>
              <option value="1">1.00x</option>
              <option value="1.15">1.15x</option>
              <option value="1.3">1.30x</option>
              <option value="1.5">1.50x</option>
            </select>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Audio output</span>
              <span className="ap-row__sub">
                {audioOutputDevices.length === 0
                  ? 'System default speaker output'
                  : 'Select playback device for synthesized speech'}
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Audio output device"
              value={ttsStatus?.settings.outputDeviceId ?? 'default'}
              disabled={!ttsStatus?.settings.enabled}
              onChange={(e) => void onUpdateTtsSettings({ outputDeviceId: e.target.value })}
            >
              <option value="default">System Default Speaker</option>
              {audioOutputDevices
                .filter((d) => d.deviceId !== 'default')
                .map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </option>
                ))}
            </select>
          </div>

          {preferences.showSystemVersions && systemStatus && (
            <div className="ap-row">
              <div className="ap-row__main">
                <span className="ap-row__title">Desktop runtime</span>
                <span className="ap-row__sub">
                  Electron {systemStatus.electronVersion} · Chromium {systemStatus.chromeVersion} ·
                  Node {systemStatus.nodeVersion}
                </span>
              </div>
              <span className="ap-row__meta">Active</span>
            </div>
          )}
        </div>
      </section>

      <section className="ap-section">
        <h2 className="ap-section-heading">Speech Providers &amp; Cloud Privacy</h2>
        <div className="ap-list">
          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Speech recognition</span>
              <span className="ap-row__sub">
                {sttPolicy?.blockedReason
                  ? `${sttPolicy.blockedReason} (${spSettings?.allowCloudToLocalFallback !== false ? 'Local Whisper fallback active' : 'Blocked'})`
                  : (selectedSttStatus?.statusMessage ??
                    'Local Whisper base.en INT8 (100% offline default)')}
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Speech recognition provider"
              value={spSettings?.sttProvider ?? 'local-whisper'}
              disabled={Boolean(voiceStatus?.micActive)}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({
                  sttProvider: e.target.value as SttProviderId
                })
              }
            >
              <option value="local-whisper">Local Whisper base.en</option>
              <option value="cloud-sarvam-saaras">Cloud Sarvam Saaras v4</option>
            </select>
          </div>

          {spSettings?.sttProvider === 'cloud-sarvam-saaras' && (
            <div className="ap-row">
              <div className="ap-row__main">
                <span className="ap-row__title">Saaras v4 language &amp; mode</span>
                <span className="ap-row__sub">
                  Streamed via wss://api.sarvam.ai after local Silero VAD speech detection
                </span>
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <select
                  className="ap-select"
                  aria-label="Sarvam speech language"
                  value={spSettings.sarvamLanguageCode ?? 'en-IN'}
                  onChange={(e) =>
                    void onUpdateSpeechProviderSettings({
                      sarvamLanguageCode: e.target.value as SarvamLanguageCode
                    })
                  }
                >
                  <option value="en-IN">Indian English (en-IN)</option>
                  <option value="hi-IN">Hindi (hi-IN)</option>
                  <option value="mr-IN">Marathi (mr-IN)</option>
                  <option value="unknown">Auto / Multilingual</option>
                </select>
                <select
                  className="ap-select"
                  aria-label="Sarvam STT mode"
                  value={spSettings.sarvamSttMode ?? 'transcribe'}
                  onChange={(e) =>
                    void onUpdateSpeechProviderSettings({
                      sarvamSttMode: e.target.value as SarvamSttMode
                    })
                  }
                >
                  <option value="transcribe">Transcribe</option>
                  <option value="codemix">Codemix (Hinglish)</option>
                  <option value="translate">Translate to EN</option>
                </select>
              </div>
            </div>
          )}

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Speech synthesis</span>
              <span className="ap-row__sub">
                {ttsPolicy?.blockedReason
                  ? `${ttsPolicy.blockedReason} (${spSettings?.allowCloudToLocalFallback !== false ? 'Local Kokoro fallback active' : 'Blocked'})`
                  : (selectedTtsStatus?.statusMessage ??
                    'Local Kokoro-82M INT8 (100% offline default)')}
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Speech synthesis provider"
              value={spSettings?.ttsProvider ?? 'local-kokoro'}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({
                  ttsProvider: e.target.value as TtsProviderId
                })
              }
            >
              <option value="local-kokoro">Local Kokoro-82M</option>
              <option value="cloud-sarvam-bulbul">Cloud Sarvam Bulbul v4 Flash</option>
            </select>
          </div>

          {spSettings?.ttsProvider === 'cloud-sarvam-bulbul' && (
            <div className="ap-row">
              <div className="ap-row__main">
                <span className="ap-row__title">Bulbul v4 persona</span>
                <span className="ap-row__sub">24 kHz linear16 streaming WebSocket speaker</span>
              </div>
              <select
                className="ap-select"
                aria-label="Sarvam Bulbul speaker"
                value={spSettings.sarvamSpeaker ?? 'shubh_enhi_ads'}
                onChange={(e) =>
                  void onUpdateSpeechProviderSettings({ sarvamSpeaker: e.target.value })
                }
              >
                {SARVAM_BULBUL_SPEAKER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Enable cloud speech (Sarvam)</span>
              <span className="ap-row__sub">
                {sarvamKeyConfigured
                  ? 'Sarvam API key configured in Main process. Cloud audio is OFF by default. Indicative docs pricing: Saaras ₹0.49/min · Bulbul ₹2.00/1k chars (not guaranteed billing).'
                  : 'Sarvam API key not configured in Main process (.env). Offline Whisper + Kokoro remain active. Indicative docs pricing: Saaras ₹0.49/min · Bulbul ₹2.00/1k chars.'}
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              aria-label="Enable cloud speech"
              checked={spSettings?.cloudSpeechEnabled ?? false}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({ cloudSpeechEnabled: e.target.checked })
              }
            />
          </label>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Consent to upload microphone audio (STT)</span>
              <span className="ap-row__sub">
                Required before uploading VAD-detected user speech to Sarvam Saaras v4 over WSS
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              aria-label="Consent to upload microphone audio"
              checked={spSettings?.cloudSttAudioUploadConsented ?? false}
              disabled={!spSettings?.cloudSpeechEnabled}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({
                  cloudSttAudioUploadConsented: e.target.checked
                })
              }
            />
          </label>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Consent to send text to cloud TTS</span>
              <span className="ap-row__sub">
                Required before sending assistant replies to Sarvam Bulbul v4 Flash over WSS
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              aria-label="Consent to send text to cloud TTS"
              checked={spSettings?.cloudTtsSynthesisConsented ?? false}
              disabled={!spSettings?.cloudSpeechEnabled}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({
                  cloudTtsSynthesisConsented: e.target.checked
                })
              }
            />
          </label>

          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Fallback to local offline engine on cloud error</span>
              <span className="ap-row__sub">
                Uses local Whisper or Kokoro if opted-in Sarvam fails; never escalates local speech
                to cloud
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              aria-label="Fallback to local engine on cloud error"
              checked={spSettings?.allowCloudToLocalFallback ?? true}
              onChange={(e) =>
                void onUpdateSpeechProviderSettings({
                  allowCloudToLocalFallback: e.target.checked
                })
              }
            />
          </label>
        </div>
      </section>

      <section className="ap-section">
        <h2 className="ap-section-heading">Transcript Correction (Local-Only)</h2>
        <div className="ap-list">
          <label className="ap-row ap-row--interactive">
            <div className="ap-row__main">
              <span className="ap-row__title">Local transcript correction</span>
              <span className="ap-row__sub">
                {transcriptCorrectionStatus?.statusMessage ??
                  'Fixes STT errors locally via deterministic vocabulary + Ollama (never sent to cloud)'}
              </span>
            </div>
            <input
              type="checkbox"
              className="ap-checkbox"
              aria-label="Local transcript correction"
              checked={transcriptCorrectionStatus?.settings.enabled ?? true}
              onChange={(e) =>
                void onUpdateTranscriptCorrectionSettings({ enabled: e.target.checked })
              }
            />
          </label>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Correction model (Ollama)</span>
              <span className="ap-row__sub">
                Runs strictly on{' '}
                {transcriptCorrectionStatus?.localEndpoint ?? 'http://127.0.0.1:11434'}
                {transcriptCorrectionStatus?.modelAvailable
                  ? ' · Ready'
                  : ' · Deterministic fallback when offline'}
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Local transcript correction model"
              value={
                transcriptCorrectionStatus?.settings.model ?? DEFAULT_TRANSCRIPT_CORRECTION_MODEL
              }
              disabled={!transcriptCorrectionStatus?.settings.enabled}
              onChange={(e) => void onUpdateTranscriptCorrectionSettings({ model: e.target.value })}
            >
              {Array.from(
                new Set([
                  DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
                  transcriptCorrectionStatus?.settings.model ?? DEFAULT_TRANSCRIPT_CORRECTION_MODEL,
                  ...(transcriptCorrectionStatus?.availableModels ?? [])
                ])
              ).map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Correction timeout</span>
              <span className="ap-row__sub">
                Maximum wait for local Ollama before falling back cleanly
              </span>
            </div>
            <select
              className="ap-select"
              aria-label="Transcript correction timeout"
              value={String(transcriptCorrectionStatus?.settings.timeoutMs ?? 2500)}
              disabled={!transcriptCorrectionStatus?.settings.enabled}
              onChange={(e) =>
                void onUpdateTranscriptCorrectionSettings({ timeoutMs: Number(e.target.value) })
              }
            >
              <option value="1500">1.5s</option>
              <option value="2500">2.5s</option>
              <option value="5000">5.0s</option>
              <option value="8000">8.0s</option>
            </select>
          </div>
        </div>
      </section>
    </div>
  )
}
