# 11. UI/UX Design System & Guidelines — NEXUS AI

**Status:** Draft Specification  
**Target Stack:** React + TypeScript inside Electron (Windows 11)

---

## 1. Product Design Philosophy

NEXUS AI is an **autonomous desktop operator**, not a text-scroll chatbot. The interface must communicate **live operational awareness**: what NEXUS is hearing, what context it recalled, what steps it is executing on the user's PC, what requires explicit human approval, and how to stop everything instantly.

### Visual Direction

- **Theme:** Deep obsidian-slate dark surface (`#070B14` base canvas, `#0E1525` elevated glass panels) with subtle `1px` translucent borders (`rgba(148, 163, 184, 0.14)`) and backdrop blur.
- **Accents:** Electric Cyan (`#22D3EE`) for active voice/listening/verified states and Luminous Violet/Purple (`#8B5CF6`) for reasoning, memory recall, and planning states; Semantic Amber (`#F59E0B`) for `HIGH` approvals and Crimson (`#EF4444`) for `CRITICAL` gates & Emergency Stop.
- **Typography:** Clean geometric sans-serif (`Inter` / `Segoe UI Variable` fallback) for UI prose + `JetBrains Mono` for terminal outputs, file paths, latency badges, and tool arguments.
- **Anti-Pattern Guardrail:** Avoid generic two-column ChatGPT clones where a giant message box dominates the screen. Primary focus belongs to the **Central Voice Orb**, **Live Task Execution Timeline**, and **System Status Telemetry**.

---

## 2. Desktop Layout Architecture

```
+-------------------------------------------------------------------------+
| [NEXUS Logo]  Provider: Moss (fastlane-1) | 184ms   [Privacy] [E-STOP]  |
+----------+------------------------------------------+-------------------+
|          |                                          |                   |
|   Nav    |          CENTRAL WORKSPACE               |   LIVE EXECUTION  |
|   Rail   |                                          |   & CONTEXT RAIL  |
|          |    (Voice Orb + Live Transcript +        |                   |
|  - Voice |     Active Mode View:                    |  - Active Plan    |
|  - Tasks |     Memory / History / Settings)         |  - Step Status    |
|  - Memory|                                          |  - Verifications  |
|  - Audit |                                          |  - Retrieved      |
|  - Set   |                                          |    Memories       |
+----------+------------------------------------------+-------------------+
| [Mic Toggle / PTT]  [Fallback Text Command Bar...]          [Send]      |
+-------------------------------------------------------------------------+
```

- **Top Telemetry Bar:** Always shows active inference mode (`Moss Cloud` vs. `Ollama Offline`), latency pill, Privacy/Local-Only toggle, and an unmistakable red **Emergency Stop (`Ctrl+Shift+Esc`)** button.
- **Left Navigation Rail:** Collapsible icon+label rail switching the central view between **Voice Stage**, **Tasks**, **Memory Viewer**, **Activity & Audit History**, and **Settings**.
- **Compact Mini-Overlay Mode:** Optional always-on-top floating pill/mini-orb when NEXUS is automating another window so the user can watch step progress and hit E-Stop without switching back to the full dashboard.

---

## 3. Core Screens & Components

### 3.1 Central Voice Orb & Voice Interaction Stage

The **Voice Orb** is the kinetic focal point of the main screen, driven in real time (`60fps` canvas/WebGL or SVG shader) by `voice.state_changed` and RMS audio amplitude:

| State | Visual Behavior |
|---|---|
| `STANDBY` | Slow calm cyan/purple ambient breathing ring; subtle `"Say 'Hey Nexus'"` label |
| `LISTENING` | Expanded bright cyan waveform ring pulsing smoothly with microphone RMS energy |
| `THINKING` | Rotating violet/cyan orbital arcs with `"Planning..."` / `"Searching Moss memory..."` micro-badge |
| `SPEAKING` | Rhythmic harmonic pulse synced to TTS output; displays subtle `"Interrupt anytime"` hint |
| `MUTED` | Dimmed slate ring with crossed-mic glyph; zero audio capture |
| `ESTOP` | Static crimson border until user explicitly clears Emergency Stop |

Below the Orb appears a clean **Live Transcript & Spoken Response Card** (latest turn + collapsible recent turns), never crowding out the task telemetry.

### 3.2 Dashboard & Task Execution Panel

- **Active Task Stepper:** Displays each decomposed `TaskStep` vertically with status icons (`Pending`, `Running` spinner, `Awaiting Approval` amber lock, `Verified` cyan check, `Recovering` orange retry badge, `Failed`/`Aborted`).
- **Expandable Step Inspector:** Clicking a step reveals the exact tool name, sanitized arguments, target worker (`desktop-worker` / `browser-worker`), verification assertion result, and duration in `ms`.

### 3.3 Permission & Approval Dialogs

When `approval.requested` fires:

- Non-dismissible (requires explicit **Approve** or **Deny**, or expires safely to Deny) centered glass modal with dimmed backdrop.
- Displays:
  1. Clear **Risk Badge** (`HIGH` in Amber or `CRITICAL` in Red).
  2. **Plain-English Impact Summary** (e.g., *"Move 6 PDF files from Downloads to Documents/Invoices"*).
  3. **Exact Canonical Target / Command** in monospace (scrollable, highlighted diff if overwriting).
  4. **Countdown Timer** to expiration.
  5. Distinct **Deny (Esc)** and **Approve Once** buttons (separated spatially to prevent misclicks; `CRITICAL` requires holding or deliberate click).

### 3.4 Memory Viewer

- Filterable by tier (`Preferences`, `Project Context`, `Episodic`, `Knowledge`) and sync status (`Moss Synced`, `Local Only`, `Pending`).
- Allows users to **inspect, pin, edit, mark Local-Only, or delete** any memory item, plus search live via Moss/SQLite to verify what NEXUS remembers.

### 3.5 Activity History & Provider Telemetry

- Chronological, filterable timeline of past tasks, tool executions, approval decisions, and `audit_logs`.
- Displays summary latency indicators (Moss `retrieval_ms`, `ttft_ms`, Ollama fallback events) clearly labeled with real recorded timestamps.

### 3.6 Settings Screen

Organized into clear sections:
1. **Voice & Audio:** Input/output device selectors, wake-word toggle, Push-to-Talk keybind, follow-up window duration.
2. **Inference & Moss:** `MOSS_PROJECT_ID` / `MOSS_PROJECT_KEY` secure configuration (masked inputs stored via DPAPI), Ollama endpoint/model selector, Hybrid vs. Local-Only mode toggle.
3. **Automation & Safety:** Allowed workspace directory list, confirmation policy toggles (`MEDIUM` auto vs. prompt), browser profile isolation toggle.
4. **Data & Privacy:** Memory TTL retention, one-click export, purge history/indexes.

---

## 4. Loading, Error & Empty States

- **Startup Warming:** Show non-blocking skeleton/status pill while Moss indexes load (`"Loading local memory indexes..."`); allow text/voice input immediately once ready.
- **Offline / Provider Errors:** Clear amber banner (`"Moss unreachable — switched to Ollama offline mode"`) with manual retry button; never show raw stack traces to the user.
- **Empty States:** Helpful suggested starter voice commands (e.g., *"Try: 'Hey Nexus, inspect my current project folder'"*) on first launch.

---

## 5. Accessibility & Responsive Desktop Behavior

- **Keyboard Navigation:** Full `Tab` order, visible focus rings (`2px` cyan outline), `Space`/`Enter` activation, `Esc` to deny/close non-critical modals, `Ctrl+Space` Push-to-Talk, `Ctrl+Shift+Esc` global Emergency Stop.
- **Reduced Motion:** Respect Windows `prefers-reduced-motion` by replacing orb particle/pulse animations with static high-contrast state indicators.
- **Minimum Window Size & DPI Scaling:** Responsive flexbox/grid layout down to `960×640` logical pixels and clean scaling across Windows 11 100%–200% DPI displays; right Context Rail collapses into a drawer below `1180px` width.
