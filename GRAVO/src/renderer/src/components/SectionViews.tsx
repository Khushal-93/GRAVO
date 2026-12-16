import type { JSX } from 'react'
import { ArrowLeft, RefreshCw, Trash2 } from 'lucide-react'
import type { SystemStatus, TaskRuntimeStatus } from '../../../shared/ipc'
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
        <div className="ap-list">
          {drafts.map((draft) => (
            <div key={draft.id} className="ap-row">
              <div className="ap-row__main">
                <span className="ap-row__title">{draft.text}</span>
                {draft.replyText && <span className="ap-row__reply">{draft.replyText}</span>}
                <span className="ap-row__sub">{draft.statusLabel}</span>
              </div>
              <span className="ap-row__meta">{draft.createdAt}</span>
            </div>
          ))}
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
  backendLoadState: 'loading' | 'connected' | 'error'
  backendError: string | null
  onRefreshStatus: () => Promise<void>
  onUpdatePreferences: (patch: Partial<UiPreferences>) => Promise<void>
  onNavigate: (section: NavSection) => void
}

export function SettingsView({
  preferences,
  providers,
  systemStatus,
  backendLoadState,
  backendError,
  onRefreshStatus,
  onUpdatePreferences,
  onNavigate
}: SettingsViewProps): JSX.Element {
  const providerRows = systemStatus?.providers ?? providers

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
              <span className="ap-row__sub">Microphone and speech pipeline</span>
            </div>
            <span className="ap-row__meta">Not Connected</span>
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
    </div>
  )
}
