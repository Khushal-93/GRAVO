# 01. Product Requirements Document (PRD) — NEXUS AI

**Status:** Draft Specification  
**Primary Platform:** Windows 11 (x64)  
**Document Owner:** Product & Architecture Leads

---

## 1. Product Vision

**NEXUS AI** is a hybrid, voice-first autonomous desktop AI assistant that operates a Windows 11 computer as an intelligent operator rather than a passive chat window. A user speaks naturally—hands-free via `"Hey Nexus"` or via push-to-talk—and NEXUS recalls relevant personal and project context, plans multi-step workflows, executes verified actions across Windows applications, the file system, terminal tools, and web browsers, enforces strict code-level safety gates, and responds conversationally with low latency.

---

## 2. Problem Statement

Conventional desktop AI tools suffer from four structural limitations:

1. **Text-First Friction:** Users must switch windows, type prompts, copy outputs, and manually paste results into their actual applications.
2. **High Conversational Latency:** Typical RAG pipelines add hundreds of milliseconds of remote vector lookup overhead, making voice conversations feel unnatural and unresponsive.
3. **Lack of Safe Autonomy:** Chatbots cannot reliably inspect UI state, run terminal or browser workflows, verify whether an action succeeded, or recover from partial failures—while naive computer-use agents expose users to catastrophic unguarded actions and prompt injection.
4. **Cloud-Only Fragility:** Pure cloud assistants fail completely without internet access and force sensitive local context to leave the device unnecessarily.

NEXUS AI addresses all four problems by combining **LiveKit Agents** voice orchestration, **Moss Inference** and **Moss local-first semantic retrieval**, **Ollama** offline fallback, isolated **Windows UIA + Playwright** execution engines, and a deterministic **Security Policy Engine**.

---

## 3. Target Users & Personas

### Target Users

- **Software Developers & Technical Builders** working across IDEs, terminals, documentation, and browsers on Windows 11.
- **Power Users & Knowledge Workers** managing multi-application workflows (documents, email/web portals, research, file organization).
- **Accessibility-Focused & Hands-Free Users** who benefit from reliable spoken control of desktop software.

### User Personas

| Persona | Profile | Primary Pain Points | Core NEXUS Value |
|---|---|---|---|
| **Alex — Full-Stack Developer** | 26, uses VS Code, Windows Terminal, Git, and Chrome daily | Context-switching between terminal commands, logs, browser docs, and tickets slows flow | Voice-triggered repo checks, test runs, browser lookup, and project-context recall |
| **Priya — Product Analyst / Knowledge Worker** | 31, switches between Excel/Notion/Chrome/Outlook | Repetitive file sorting, form entry, and cross-app summarization | Hands-free browser workflows, file organization with explicit approval previews |
| **Sam — Accessibility / Ergonomic User** | 38, limits repetitive keyboard/mouse strain | Standard voice dictation lacks multi-step app navigation and verification | Natural conversational control with barge-in, UIA element targeting, and Emergency Stop |

---

## 4. Core Objectives

1. **Sub-Second Conversational Feel:** Minimize speech-to-first-spoken-response latency using LiveKit streaming audio, local-first Moss semantic lookup, and `moss/fastlane-1` inference.
2. **Verified Computer Operation:** Execute multi-step Windows desktop, terminal, and browser tasks with explicit post-action verification and bounded failure recovery.
3. **Persistent Personal Memory:** Remember user preferences, active projects, and past task episodes across sessions using Moss semantic indexes and local structured storage.
4. **Enforced Safety Outside the LLM:** Guarantee that no destructive file, terminal, credential, or external submission action runs without deterministic policy validation and human approval.
5. **Hybrid Resilience:** Operate seamlessly via Moss Cloud when online and degrade gracefully to local Ollama inference when offline or in local-only privacy mode.

---

## 5. Functional Requirements

| ID | Category | Requirement | Priority | Target Scope |
|---|---|---|---|---|
| **FR-01** | Voice | Support always-on local wake-word activation (`"Hey Nexus"`) with mute/privacy toggle and push-to-talk hotkey. | P0 | MVP |
| **FR-02** | Voice | Perform Voice Activity Detection (VAD), streaming Speech-to-Text (STT), end-of-turn detection, and streaming Text-to-Speech (TTS). | P0 | MVP |
| **FR-03** | Voice | Support real-time barge-in: user speech during TTS playback immediately cancels audio output and aborts or supersedes the active response turn. | P0 | MVP |
| **FR-04** | Inference | Integrate **Moss Inference** (`moss/fastlane-1`) as the mandatory primary cloud inference provider. | P0 | MVP |
| **FR-05** | Inference | Route inference to **Ollama** automatically when offline or when local-only privacy mode is enabled. | P0 | MVP |
| **FR-06** | Memory | Maintain short-term session context, episodic task history, user preferences, and long-term semantic memory backed by Moss indexes + SQLite/PostgreSQL. | P0 | MVP |
| **FR-07** | Agent | Classify user intent (conversation, memory recall, single action, multi-step task, system control) and decompose multi-step requests into typed steps. | P0 | MVP |
| **FR-08** | Agent | Execute an explicit finite state machine (`IDLE` → `PLANNING` → `EXECUTING` → `VERIFYING` → `COMPLETED` / `RECOVERING` / `FAILED` / `ABORTED`) with persisted checkpoints. | P0 | MVP |
| **FR-09** | Agent | Verify step outcomes against expected post-conditions (UI element state, file existence, exit code, DOM state) and attempt bounded recovery on failure. | P0 | MVP |
| **FR-10** | PC Control | Launch, focus, inspect, and control native Windows 11 applications via Windows UI Automation (UIA) and controlled keyboard/mouse input. | P0 | MVP |
| **FR-11** | PC Control | Perform scoped file management (list, read, create, move, rename) inside policy-approved directories. | P0 | MVP |
| **FR-12** | PC Control | Execute allowlisted developer/terminal commands with captured stdout/stderr, exit codes, and working-directory confinement. | P0 | MVP |
| **FR-13** | Browser | Automate web navigation, DOM inspection, search, and form interaction via isolated Playwright browser contexts. | P0 | MVP |
| **FR-14** | Security | Enforce deterministic risk tiers (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) in backend code; require explicit UI/voice-paired confirmation for `HIGH` and `CRITICAL` actions. | P0 | MVP |
| **FR-15** | Security | Provide a global Emergency Stop (`Ctrl+Shift+Esc`, UI button, and voice stop phrase) that halts all active inference and worker execution immediately. | P0 | MVP |
| **FR-16** | UI | Provide a dark glassmorphic desktop workspace featuring a central voice orb, live task execution panel, approval dialog, memory viewer, activity log, and settings. | P0 | MVP |
| **FR-17** | Observability | Record immutable audit logs and provider latency metrics (TTFT, retrieval ms, TTS latency, task outcomes) viewable in the Activity History screen. | P1 | MVP |
| **FR-18** | Extensibility | Support custom user-defined workflow macros/routines and scheduled/proactive triggers. | P2 | Full Product |
| **FR-19** | Collaboration | Support optional PostgreSQL backend for multi-device memory sync and remote telemetry. | P2 | Full Product |
| **FR-20** | Vision | Support VLM-assisted screen understanding when UIA trees are unavailable (e.g., canvas apps, games, custom DirectX UIs). | P1 | Full Product |

---

## 6. Non-Functional Requirements

| ID | Category | Requirement | Design Target (Not Yet Measured) |
|---|---|---|---|
| **NFR-01** | Latency | Local Moss semantic index query execution time. | `< 10 ms` (per Moss local-first design claim; benchmark in Milestone 12) |
| **NFR-02** | Latency | Moss Inference Time to First Token (TTFT). | `< 250 ms` target (to be measured under [BENCHMARKS.md](BENCHMARKS.md)) |
| **NFR-03** | Latency | End-of-speech to first spoken TTS audio frame (conversational turns). | `< 700 ms` target |
| **NFR-04** | Latency | Barge-in audio cancellation latency after speech detection. | `< 150 ms` target |
| **NFR-05** | Reliability | Backend crash or worker termination must leave SQLite state consistent and never orphan active OS input holds (e.g., stuck modifier keys). | `100%` cleanup invariant |
| **NFR-06** | Security | Zero `HIGH`/`CRITICAL` tool calls executed without an unspoofable UI-issued single-use approval token. | `0` unauthorized executions |
| **NFR-07** | Privacy | Microphone audio is buffered only in RAM during wake-word listening; raw audio is not persisted to disk unless diagnostic opt-in is enabled. | Zero unsolicited disk audio |
| **NFR-08** | Resource Usage | Idle Electron + backend + wake-word listener memory footprint on Windows 11. | `< 600 MB` RAM target (excluding Ollama when loaded) |
| **NFR-09** | Maintainability | Strict TypeScript (`strict: true`) and typed Python (`mypy`/`pyright`) with modular adapters for Moss, Ollama, STT/TTS, and workers. | CI-enforced |

---

## 7. User Stories

1. **Hands-Free Developer Workflow:** *As a developer, I want to say "Hey Nexus, check why the backend tests are failing in my project and open the failing file in VS Code" so I can diagnose issues without breaking focus.*
2. **Memory-Grounded Continuation:** *As a returning user, I want to ask "What did we decide about the auth schema yesterday?" so NEXUS retrieves prior project decisions in milliseconds without me searching notes.*
3. **Guarded Destructive Action:** *As a user, when NEXUS proposes deleting files, modifying system settings, or sending an external message, I want a clear preview and explicit Approve/Deny prompt so I remain in full control.*
4. **Natural Interruption:** *As a user, when NEXUS is reading a long summary, I want to interrupt mid-sentence with "Stop, just give me the top two points" so the interaction feels natural.*
5. **Offline Continuity:** *As a traveler without Wi-Fi, I want NEXUS to switch seamlessly to Ollama so I can still inspect local files, launch apps, and run local queries.*
6. **Emergency Halt:** *As a user, if an automated click or script behaves unexpectedly, I want to hit `Ctrl+Shift+Esc` and stop everything instantaneously.*

---

## 8. User Journeys

### Journey A: Voice-Initiated Multi-Step Research & Local File Creation

```mermaid
sequenceDiagram
    actor User
    participant Voice as Voice Engine
    participant Agent as Agent Runtime
    participant Moss as Moss Inference + Index
    participant Sec as Policy Engine
    participant Browser as Playwright Worker
    participant PC as Desktop Worker

    User->>Voice: "Hey Nexus, compare Vite and Turbopack startup notes and save a summary to my workspace."
    Voice->>Agent: Final transcript + session context
    Agent->>Moss: Query user preferences & workspace path index
    Moss-->>Agent: Preferred editor + workspace root (e.g., ~/Projects/notes)
    Agent->>Moss: Plan task via Moss Inference
    Moss-->>Agent: Plan [1: Browser search/read, 2: Synthesize, 3: Write markdown file]
    Agent->>Sec: Evaluate Step 1 (browser.navigate/extract - LOW/MEDIUM)
    Sec-->>Browser: Execute isolated read-only browse
    Browser-->>Agent: Extracted content (tagged UNTRUSTED_DATA)
    Agent->>Sec: Evaluate Step 3 (fs.write_file - MEDIUM/HIGH depending on path)
    Sec->>User: Show Approval Card if overwrite/outside scratch or confirm write
    User-->>Sec: Approves target path
    Sec-->>PC: Execute file write
    PC-->>Agent: File written + verified size > 0
    Agent->>Voice: Stream spoken confirmation
    Voice-->>User: "Done. I saved the comparison to notes/vite-vs-turbopack.md."
```

---

## 9. Feature Prioritization & Scope Boundaries

### MVP Scope (Hackathon & Core Release — Milestones 1–14)

- Electron + React/TS desktop shell with central Voice Orb, Task Execution Panel, Permission Dialogs, Memory Viewer, Activity History, and Settings.
- LiveKit Agents voice loop with `"Hey Nexus"` wake-word, VAD, STT, turn detection, TTS, and barge-in interruption.
- Mandatory **Moss Inference** (`moss/fastlane-1`) + **MossClient** local-first semantic retrieval.
- **Ollama** offline/privacy fallback router.
- Core **Agent Runtime** state machine with planning, tool registry, post-condition verification, retries, and persistence.
- **Desktop Worker** (Python + Win UIA): app launch/focus, UI element inspection/click/type, screen capture/OCR, allowlisted file & terminal ops.
- **Browser Worker** (Playwright): tab/session management, navigation, DOM extraction, form fill, click/verify.
- Deterministic **Security Policy Engine**, human approval modal, audit log, and global Emergency Stop.
- SQLite persistent storage for conversations, memories, tasks, steps, approvals, audits, and latency metrics.

### Complete Product Scope (Post-MVP Extensions)

- Optional PostgreSQL + remote sync backend for multi-device continuity.
- Multi-modal Vision-Language Model (VLM) fallback for non-UIA graphical applications.
- User-trainable recurring workflows, calendar/email native connectors, and plugin SDK.
- Speaker verification (voice biometrics) to restrict wake-word/approvals to enrolled users.
- MSIX signed distribution and auto-update channel.

### Out-of-Scope Features (Explicitly Excluded)

- macOS and Linux desktop automation support (Windows 11 is the sole primary target).
- Fully unattended `CRITICAL` actions (e.g., financial transfers, registry deletion, arbitrary elevated PowerShell) without human confirmation.
- Kernel-level drivers, global keyloggers, or DRM/anti-cheat bypass mechanisms.
- Multi-tenant SaaS hosting or team RBAC administration portal.
- Autonomous self-modifying source code deployment without user review.

---

## 10. Acceptance Criteria (Release Gate)

The MVP is accepted when all of the following pass in Milestone 12–14 verification:

1. **Voice Loop:** `"Hey Nexus"` reliably activates listening; a conversational turn completes end-to-end via LiveKit + Moss; speaking mid-TTS interrupts playback within target latency.
2. **Moss Integration:** At least one persistent semantic index is populated, loaded via Moss, queried during live turns, and logged with measured retrieval and TTFT latency.
3. **Hybrid Fallback:** Disconnecting network connectivity automatically routes subsequent turns to Ollama without crashing the UI or voice session, and notifies the user of Offline Mode.
4. **Autonomous Multi-Step Execution:** A voice command triggers a >=3-step plan spanning Browser + Desktop/File or Terminal tools, verifies completion of each step, and recovers from at least one simulated transient step failure.
5. **Security Enforcement:** Attempting a `HIGH`/`CRITICAL` action (e.g., deleting a file or running a restricted command) is blocked by code until the user clicks Approve in the UI; Emergency Stop halts a running multi-step task immediately.
6. **Audit & Persistence:** Restarting NEXUS preserves conversation history, memories, and audit logs in SQLite.
