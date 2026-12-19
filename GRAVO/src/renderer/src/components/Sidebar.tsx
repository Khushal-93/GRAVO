import { useState, type JSX } from 'react'
import {
  Archive,
  Check,
  CheckSquare,
  Home,
  Layers,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Settings,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react'
import type { PersistedConversation } from '../../../shared/ipc'
import type { NavSection } from '../types/gravo'
import { formatConversationTimestamp } from '../voice/conversationHistoryModel'

interface NavItemConfig {
  id: NavSection
  label: string
  icon: LucideIcon
}

const NAV_ITEMS: readonly NavItemConfig[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'conversations', label: 'Conversations', icon: MessageSquare },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'memory', label: 'Memory', icon: Layers },
  { id: 'settings', label: 'Settings', icon: Settings }
]

interface SidebarProps {
  activeSection: NavSection
  collapsed: boolean
  conversations: readonly PersistedConversation[]
  activeConversationId: string | null
  isLoadingHistory: boolean
  onSelectSection: (section: NavSection) => void
  onToggleCollapse: () => void
  onNewConversation: () => Promise<void>
  onSelectConversation: (conversationId: string) => Promise<void>
  onRenameConversation: (conversationId: string, title: string) => Promise<boolean>
  onArchiveConversation: (conversationId: string, archived: boolean) => Promise<void>
  onDeleteConversation: (conversationId: string) => Promise<void>
}

export function Sidebar({
  activeSection,
  collapsed,
  conversations,
  activeConversationId,
  isLoadingHistory,
  onSelectSection,
  onToggleCollapse,
  onNewConversation,
  onSelectConversation,
  onRenameConversation,
  onArchiveConversation,
  onDeleteConversation
}: SidebarProps): JSX.Element {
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
    <aside
      className={`ap-sidebar ${collapsed ? 'ap-sidebar--collapsed' : ''}`}
      aria-label="Primary Navigation"
    >
      <div className="ap-sidebar__top">
        {!collapsed && <span className="ap-wordmark">GRAVO</span>}
        <button
          type="button"
          className="ap-icon-btn"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? (
            <PanelLeftOpen size={16} strokeWidth={1.6} />
          ) : (
            <PanelLeftClose size={16} strokeWidth={1.6} />
          )}
        </button>
      </div>

      <nav className="ap-sidebar__nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          const isActive = item.id === activeSection
          return (
            <button
              key={item.id}
              type="button"
              className={`ap-nav-item ${isActive ? 'ap-nav-item--active' : ''}`}
              onClick={() => onSelectSection(item.id)}
              aria-current={isActive ? 'page' : undefined}
              title={collapsed ? item.label : undefined}
            >
              <Icon size={16} strokeWidth={1.6} className="ap-nav-item__icon" />
              {!collapsed && <span>{item.label}</span>}
            </button>
          )
        })}
      </nav>

      {!collapsed && (
        <section className="ap-sidebar-history" aria-label="Conversation History">
          <div className="ap-sidebar-history__header">
            <span className="ap-sidebar-history__label">History</span>
            <button
              type="button"
              className="ap-icon-btn"
              onClick={() => void onNewConversation()}
              aria-label="New Conversation"
              title="New Conversation"
            >
              <Plus size={14} strokeWidth={1.6} />
            </button>
          </div>

          {isLoadingHistory ? (
            <p className="ap-sidebar-history__empty">Loading...</p>
          ) : conversations.length === 0 ? (
            <p className="ap-sidebar-history__empty">No saved chats</p>
          ) : (
            <div className="ap-sidebar-history__list" role="list">
              {conversations.slice(0, 20).map((conv) => {
                const isSelected = conv.id === activeConversationId
                const isEditing = editingId === conv.id
                const isConfirmingDelete = confirmDeleteId === conv.id

                return (
                  <div
                    key={conv.id}
                    role="listitem"
                    className={`ap-history-item ${isSelected ? 'ap-history-item--active' : ''}`}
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
                          aria-label="Rename conversation"
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setEditingId(null)
                              setEditingTitle('')
                            }
                          }}
                        />
                        <button
                          type="submit"
                          className="ap-history-action-btn"
                          aria-label="Save title"
                          title="Save"
                        >
                          <Check size={12} strokeWidth={1.7} />
                        </button>
                        <button
                          type="button"
                          className="ap-history-action-btn"
                          aria-label="Cancel rename"
                          title="Cancel"
                          onClick={() => {
                            setEditingId(null)
                            setEditingTitle('')
                          }}
                        >
                          <X size={12} strokeWidth={1.7} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ap-history-item__select"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            void onSelectConversation(conv.id)
                          }}
                          title={conv.title}
                        >
                          <span className="ap-history-item__title">{conv.title}</span>
                          <span className="ap-history-item__time">
                            {formatConversationTimestamp(conv.updatedAt)}
                          </span>
                        </button>

                        <div className="ap-history-item__actions">
                          {isConfirmingDelete ? (
                            <>
                              <button
                                type="button"
                                className="ap-history-action-btn ap-history-action-btn--confirm"
                                aria-label="Confirm delete"
                                title="Confirm delete"
                                onClick={() => {
                                  setConfirmDeleteId(null)
                                  void onDeleteConversation(conv.id)
                                }}
                              >
                                <Check size={12} strokeWidth={1.8} />
                              </button>
                              <button
                                type="button"
                                className="ap-history-action-btn"
                                aria-label="Cancel delete"
                                title="Cancel"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                <X size={12} strokeWidth={1.7} />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="ap-history-action-btn"
                                aria-label={`Rename ${conv.title}`}
                                title="Rename"
                                onClick={() => {
                                  setConfirmDeleteId(null)
                                  setEditingId(conv.id)
                                  setEditingTitle(conv.title)
                                }}
                              >
                                <Pencil size={11} strokeWidth={1.6} />
                              </button>
                              <button
                                type="button"
                                className="ap-history-action-btn"
                                aria-label={`Archive ${conv.title}`}
                                title="Archive"
                                onClick={() => void onArchiveConversation(conv.id, true)}
                              >
                                <Archive size={11} strokeWidth={1.6} />
                              </button>
                              <button
                                type="button"
                                className="ap-history-action-btn"
                                aria-label={`Delete ${conv.title}`}
                                title="Delete"
                                onClick={() => setConfirmDeleteId(conv.id)}
                              >
                                <Trash2 size={11} strokeWidth={1.6} />
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
    </aside>
  )
}
