import { useState, type JSX } from 'react'
import { Archive, ArrowLeft, Check, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type { PersistedConversation, SystemStatus, TaskRuntimeStatus } from '../../../shared/ipc'
import {
  INITIAL_MEMORY_CATEGORIES,
  MEMORY_MAX_PER_PROMPT,
  MEMORY_MIN_PER_PROMPT,
  type MemoryRuntimeSnapshot,
  type MemorySettings,
  type PersistedMemoryCandidate,
  type PersistedMemoryItem,
  type UpdateMemorySettingsRequest
} from '../../../shared/memory'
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
import { formatConversationTimestamp } from '../voice/conversationHistoryModel'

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
  conversations: readonly PersistedConversation[]
  activeConversationId: string | null
  includeArchived: boolean
  isLoadingHistory: boolean
  isLoadingMessages: boolean
  conversationsHasMore: boolean
  messagesHasMore: boolean
  onNewConversation: () => Promise<void>
  onSelectConversation: (conversationId: string) => Promise<void>
  onRenameConversation: (conversationId: string, title: string) => Promise<boolean>
  onArchiveConversation: (conversationId: string, archived: boolean) => Promise<void>
  onDeleteConversation: (conversationId: string) => Promise<void>
  onToggleIncludeArchived: (next: boolean) => Promise<void>
  onLoadMoreConversations: () => Promise<void>
  onLoadMoreMessages: () => Promise<void>
  onBackHome: () => void
}

export function ConversationsView({
  drafts,
  conversations,
  activeConversationId,
  includeArchived,
  isLoadingHistory,
  isLoadingMessages,
  conversationsHasMore,
  messagesHasMore,
  onNewConversation,
  onSelectConversation,
  onRenameConversation,
  onArchiveConversation,
  onDeleteConversation,
  onToggleIncludeArchived,
  onLoadMoreConversations,
  onLoadMoreMessages,
  onBackHome
}: ConversationsViewProps): JSX.Element {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const submitRename = async (id: string): Promise<void> => {
    const trimmed = editingTitle.trim()
    if (trimmed) {
      await onRenameConversation(id, trimmed)
    }
    setEditingId(null)
    setEditingTitle('')
  }

  return (
    <div className="ap-page">
      <PageHeader
        title="Conversations"
        subtitle="Persistent local SQLite conversation history."
        action={
          <>
            <button
              type="button"
              className="ap-btn"
              onClick={() => void onToggleIncludeArchived(!includeArchived)}
            >
              <span>{includeArchived ? 'Hide archived' : 'Show archived'}</span>
            </button>
            <button type="button" className="ap-btn" onClick={() => void onNewConversation()}>
              <Plus size={14} strokeWidth={1.6} />
              <span>New</span>
            </button>
            <button type="button" className="ap-btn" onClick={onBackHome}>
              <ArrowLeft size={14} strokeWidth={1.6} />
              <span>Home</span>
            </button>
          </>
        }
      />

      {isLoadingHistory ? (
        <p className="ap-empty">Loading conversations...</p>
      ) : conversations.length === 0 ? (
        <p className="ap-empty">No persisted conversations yet.</p>
      ) : (
        <div className="ap-conversations-layout">
          <div className="ap-conversations-list" role="list" aria-label="Saved Conversations">
            {conversations.map((conv) => {
              const isSelected = conv.id === activeConversationId
              const isEditing = editingId === conv.id
              const isConfirming = confirmDeleteId === conv.id
              return (
                <div
                  key={conv.id}
                  role="listitem"
                  className={`ap-conv-row ${isSelected ? 'ap-conv-row--active' : ''}`}
                >
                  {isEditing ? (
                    <form
                      className="ap-history-rename-form"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void submitRename(conv.id)
                      }}
                    >
                      <input
                        type="text"
                        className="ap-history-rename-input"
                        value={editingTitle}
                        maxLength={160}
                        autoFocus
                        onChange={(e) => setEditingTitle(e.target.value)}
                      />
                      <button type="submit" className="ap-icon-btn" aria-label="Save title">
                        <Check size={13} strokeWidth={1.7} />
                      </button>
                      <button
                        type="button"
                        className="ap-icon-btn"
                        aria-label="Cancel rename"
                        onClick={() => setEditingId(null)}
                      >
                        <X size={13} strokeWidth={1.7} />
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="ap-conv-row__select"
                        onClick={() => {
                          setConfirmDeleteId(null)
                          void onSelectConversation(conv.id)
                        }}
                      >
                        <span className="ap-conv-row__title">
                          {conv.title}
                          {conv.archivedAt ? ' (Archived)' : ''}
                        </span>
                        <span className="ap-conv-row__time">
                          {formatConversationTimestamp(conv.updatedAt)}
                        </span>
                      </button>
                      <div className="ap-conv-row__actions">
                        {isConfirming ? (
                          <>
                            <button
                              type="button"
                              className="ap-btn"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeleteConversation(conv.id)
                              }}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="ap-btn"
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="ap-icon-btn"
                              title="Rename"
                              aria-label={`Rename ${conv.title}`}
                              onClick={() => {
                                setEditingId(conv.id)
                                setEditingTitle(conv.title)
                              }}
                            >
                              <Pencil size={13} strokeWidth={1.6} />
                            </button>
                            <button
                              type="button"
                              className="ap-icon-btn"
                              title={conv.archivedAt ? 'Unarchive' : 'Archive'}
                              aria-label={conv.archivedAt ? 'Unarchive' : 'Archive'}
                              onClick={() =>
                                void onArchiveConversation(conv.id, conv.archivedAt === null)
                              }
                            >
                              <Archive size={13} strokeWidth={1.6} />
                            </button>
                            <button
                              type="button"
                              className="ap-icon-btn"
                              title="Delete"
                              aria-label={`Delete ${conv.title}`}
                              onClick={() => setConfirmDeleteId(conv.id)}
                            >
                              <Trash2 size={13} strokeWidth={1.6} />
                            </button>
                          </>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            })}
            {conversationsHasMore && (
              <button
                type="button"
                className="ap-btn"
                onClick={() => void onLoadMoreConversations()}
              >
                Load more conversations
              </button>
            )}
          </div>

          <div className="ap-conversations-thread-wrap">
            {isLoadingMessages ? (
              <p className="ap-empty">Loading messages...</p>
            ) : !activeConversationId ? (
              <p className="ap-empty">Select a conversation or start a new one.</p>
            ) : drafts.length === 0 ? (
              <p className="ap-empty">No messages in this conversation yet.</p>
            ) : (
              <>
                {messagesHasMore && (
                  <button
                    type="button"
                    className="ap-btn"
                    onClick={() => void onLoadMoreMessages()}
                  >
                    Load more messages
                  </button>
                )}
                <ChatThread turns={drafts} />
              </>
            )}
          </div>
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

interface MemoryViewProps {
  snapshot: MemoryRuntimeSnapshot | null
  approvedMemories: readonly PersistedMemoryItem[]
  pendingCandidates: readonly PersistedMemoryCandidate[]
  categoryFilter: string
  searchQuery: string
  isLoading: boolean
  onRefresh: () => Promise<void>
  onSearchChange: (q: string) => Promise<void>
  onCategoryChange: (cat: string) => Promise<void>
  onApproveCandidate: (
    candidateId: string,
    editedContent?: string,
    category?: string
  ) => Promise<void>
  onApproveBatch: (candidateIds: readonly string[]) => Promise<void>
  onRejectCandidate: (candidateId: string) => Promise<void>
  onUpdateMemory: (id: string, content: string, category?: string) => Promise<void>
  onDeleteMemory: (id: string) => Promise<void>
  onClearApproved: () => Promise<void>
  onUpdateSettings: (patch: UpdateMemorySettingsRequest) => Promise<void>
  onViewSourceConversation: (conversationId: string) => Promise<void>
}

export function MemoryView({
  snapshot,
  approvedMemories,
  pendingCandidates,
  categoryFilter,
  searchQuery,
  isLoading,
  onRefresh,
  onSearchChange,
  onCategoryChange,
  onApproveCandidate,
  onApproveBatch,
  onRejectCandidate,
  onUpdateMemory,
  onDeleteMemory,
  onClearApproved,
  onUpdateSettings,
  onViewSourceConversation
}: MemoryViewProps): JSX.Element {
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null)
  const [editingCandidateText, setEditingCandidateText] = useState('')
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null)
  const [editingMemoryText, setEditingMemoryText] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  const settings: MemorySettings = snapshot?.settings ?? {
    extractionEnabled: true,
    retrievalEnabled: true,
    maxMemoriesPerPrompt: 5
  }

  return (
    <div className="ap-page">
      <PageHeader
        title="Memory"
        subtitle="Local-first conversational memory with explicit user approval."
        action={
          <button type="button" className="ap-btn" onClick={() => void onRefresh()}>
            <RefreshCw size={14} strokeWidth={1.6} />
            <span>Refresh</span>
          </button>
        }
      />

      <div className="ap-settings-group">
        <div className="ap-settings-group__header">
          <h2 className="ap-section-label">Pending Review ({pendingCandidates.length})</h2>
          {pendingCandidates.length > 1 && (
            <button
              type="button"
              className="ap-btn"
              onClick={() => void onApproveBatch(pendingCandidates.map((c) => c.id))}
            >
              <Check size={13} strokeWidth={1.6} />
              <span>Approve all</span>
            </button>
          )}
        </div>

        {isLoading ? (
          <p className="ap-empty">Loading memory candidates...</p>
        ) : pendingCandidates.length === 0 ? (
          <p className="ap-empty">No pending memory suggestions.</p>
        ) : (
          <div className="ap-list">
            {pendingCandidates.map((cand) => {
              const isEditing = editingCandidateId === cand.id
              return (
                <div key={cand.id} className="ap-row ap-memory-row">
                  <div className="ap-row__main">
                    {isEditing ? (
                      <form
                        className="ap-history-rename-form"
                        onSubmit={(e) => {
                          e.preventDefault()
                          const trimmed = editingCandidateText.trim()
                          if (trimmed) {
                            void onApproveCandidate(cand.id, trimmed, cand.category)
                          }
                          setEditingCandidateId(null)
                        }}
                      >
                        <input
                          type="text"
                          className="ap-history-rename-input"
                          value={editingCandidateText}
                          maxLength={500}
                          autoFocus
                          onChange={(e) => setEditingCandidateText(e.target.value)}
                        />
                        <button type="submit" className="ap-btn">
                          Approve
                        </button>
                        <button
                          type="button"
                          className="ap-btn"
                          onClick={() => setEditingCandidateId(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="ap-row__title">{cand.content}</span>
                        <span className="ap-row__sub">
                          Category: {cand.category} · Importance: {cand.importanceScore.toFixed(2)}
                          {cand.conflictReason ? ` · ${cand.conflictReason}` : ''}
                        </span>
                      </>
                    )}
                  </div>
                  {!isEditing && (
                    <div className="ap-memory-actions">
                      {cand.sourceConversationId && (
                        <button
                          type="button"
                          className="ap-btn"
                          onClick={() => void onViewSourceConversation(cand.sourceConversationId!)}
                        >
                          Source
                        </button>
                      )}
                      <button
                        type="button"
                        className="ap-btn"
                        onClick={() => void onApproveCandidate(cand.id)}
                      >
                        <Check size={13} strokeWidth={1.6} />
                        <span>Approve</span>
                      </button>
                      <button
                        type="button"
                        className="ap-icon-btn"
                        title="Edit before approval"
                        aria-label="Edit candidate"
                        onClick={() => {
                          setEditingCandidateId(cand.id)
                          setEditingCandidateText(cand.content)
                        }}
                      >
                        <Pencil size={13} strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        className="ap-icon-btn"
                        title="Reject"
                        aria-label="Reject candidate"
                        onClick={() => void onRejectCandidate(cand.id)}
                      >
                        <X size={13} strokeWidth={1.6} />
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="ap-settings-group">
        <div className="ap-settings-group__header">
          <h2 className="ap-section-label">Approved Memories ({approvedMemories.length})</h2>
          <div className="ap-memory-filters">
            <input
              type="text"
              className="ap-history-rename-input"
              placeholder="Search memories..."
              aria-label="Search approved memories"
              value={searchQuery}
              onChange={(e) => void onSearchChange(e.target.value)}
            />
            <select
              className="ap-select"
              aria-label="Filter memory category"
              value={categoryFilter}
              onChange={(e) => void onCategoryChange(e.target.value)}
            >
              <option value="all">All categories</option>
              {INITIAL_MEMORY_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        {approvedMemories.length === 0 ? (
          <p className="ap-empty">No approved memories stored yet.</p>
        ) : (
          <div className="ap-list">
            {approvedMemories.map((mem) => {
              const isEditing = editingMemoryId === mem.id
              return (
                <div key={mem.id} className="ap-row ap-memory-row">
                  <div className="ap-row__main">
                    {isEditing ? (
                      <form
                        className="ap-history-rename-form"
                        onSubmit={(e) => {
                          e.preventDefault()
                          const trimmed = editingMemoryText.trim()
                          if (trimmed) {
                            void onUpdateMemory(mem.id, trimmed, mem.category)
                          }
                          setEditingMemoryId(null)
                        }}
                      >
                        <input
                          type="text"
                          className="ap-history-rename-input"
                          value={editingMemoryText}
                          maxLength={500}
                          autoFocus
                          onChange={(e) => setEditingMemoryText(e.target.value)}
                        />
                        <button type="submit" className="ap-btn">
                          Save
                        </button>
                        <button
                          type="button"
                          className="ap-btn"
                          onClick={() => setEditingMemoryId(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="ap-row__title">{mem.content}</span>
                        <span className="ap-row__sub">
                          {mem.category} · Updated {formatConversationTimestamp(mem.updatedAt)} · v
                          {mem.version}
                        </span>
                      </>
                    )}
                  </div>
                  {!isEditing && (
                    <div className="ap-memory-actions">
                      {mem.sourceConversationId && (
                        <button
                          type="button"
                          className="ap-btn"
                          onClick={() => void onViewSourceConversation(mem.sourceConversationId!)}
                        >
                          Source
                        </button>
                      )}
                      <button
                        type="button"
                        className="ap-icon-btn"
                        title="Edit memory"
                        aria-label="Edit memory"
                        onClick={() => {
                          setEditingMemoryId(mem.id)
                          setEditingMemoryText(mem.content)
                        }}
                      >
                        <Pencil size={13} strokeWidth={1.6} />
                      </button>
                      <button
                        type="button"
                        className="ap-icon-btn"
                        title="Delete memory"
                        aria-label="Delete memory"
                        onClick={() => void onDeleteMemory(mem.id)}
                      >
                        <Trash2 size={13} strokeWidth={1.6} />
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="ap-settings-group">
        <h2 className="ap-section-label">Memory Controls</h2>
        <div className="ap-list">
          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Automatic candidate extraction</span>
              <span className="ap-row__sub">
                Local Ollama ({snapshot?.extractionModel ?? 'qwen3.5:4b'}) analyzes completed turns
                asynchronously
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.extractionEnabled}
              className={`ap-toggle ${settings.extractionEnabled ? 'ap-toggle--on' : ''}`}
              onClick={() =>
                void onUpdateSettings({ extractionEnabled: !settings.extractionEnabled })
              }
            >
              <span className="ap-toggle__thumb" />
            </button>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Memory context retrieval</span>
              <span className="ap-row__sub">
                Inject relevant approved memories into Moss and Ollama prompts
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.retrievalEnabled}
              className={`ap-toggle ${settings.retrievalEnabled ? 'ap-toggle--on' : ''}`}
              onClick={() =>
                void onUpdateSettings({ retrievalEnabled: !settings.retrievalEnabled })
              }
            >
              <span className="ap-toggle__thumb" />
            </button>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Max memories per prompt</span>
              <span className="ap-row__sub">Bound injected context size</span>
            </div>
            <select
              className="ap-select"
              aria-label="Max memories per prompt"
              value={settings.maxMemoriesPerPrompt}
              onChange={(e) =>
                void onUpdateSettings({
                  maxMemoriesPerPrompt: Math.max(
                    MEMORY_MIN_PER_PROMPT,
                    Math.min(MEMORY_MAX_PER_PROMPT, Number(e.target.value))
                  )
                })
              }
            >
              {[1, 2, 3, 5, 8, 10, 12].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <div className="ap-row">
            <div className="ap-row__main">
              <span className="ap-row__title">Clear approved memories</span>
              <span className="ap-row__sub">Permanently delete all approved memory items</span>
            </div>
            {confirmClear ? (
              <div className="ap-memory-actions">
                <button
                  type="button"
                  className="ap-btn"
                  onClick={() => {
                    setConfirmClear(false)
                    void onClearApproved()
                  }}
                >
                  Confirm clear
                </button>
                <button type="button" className="ap-btn" onClick={() => setConfirmClear(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button type="button" className="ap-btn" onClick={() => setConfirmClear(true)}>
                Clear all
              </button>
            )}
          </div>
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
