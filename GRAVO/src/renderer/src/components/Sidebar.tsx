import type { JSX } from 'react'
import {
  CheckSquare,
  Home,
  Layers,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  type LucideIcon
} from 'lucide-react'
import type { NavSection } from '../types/gravo'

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
  onSelectSection: (section: NavSection) => void
  onToggleCollapse: () => void
}

export function Sidebar({
  activeSection,
  collapsed,
  onSelectSection,
  onToggleCollapse
}: SidebarProps): JSX.Element {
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
    </aside>
  )
}
