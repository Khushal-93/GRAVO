# 02. System Architecture — NEXUS AI

**Status:** Proposed Architecture  
**Primary OS:** Windows 11 (x64)

---

## 1. Architectural Principles

1. **Strict Process Isolation:** The Electron renderer UI, Node.js orchestration/security backend, Voice Engine, Windows UIA worker, and Playwright browser worker run in separate OS processes. A crash or forced kill in an automation worker cannot corrupt UI state or bypass security policy.
2. **Security Outside the LLM:** The AI model only proposes tool intents. Deterministic TypeScript code in the Backend Policy Engine decides what executes, what requires human confirmation, and what is denied.
3. **Low-Latency Voice Path:** Real-time conversational turns avoid heavy remote round-trips by combining streaming audio (LiveKit Agents), local-first Moss index lookups, and `moss/fastlane-1` inference.
4. **Provider-Agnostic Adapters:** Inference (Moss, Ollama), STT/TTS, and Database (SQLite/PostgreSQL) sit behind strict interfaces so providers can be swapped or upgraded without rewriting runtime logic.

---

## 2. High-Level System Architecture

```mermaid
flowchart TB
    subgraph ClientLayer["Desktop Presentation Layer (Electron)"]
        Renderer["React + TypeScript UI\n(Voice Orb, Task Panel, Approvals, Memory, Settings)"]
        Main["Electron Main Process\n(Tray, Global Hotkeys, Window Mgmt, DPAPI SafeStorage)"]
        Preload["Context-Isolated Preload Bridge"]
        Renderer <-->|"contextBridge IPC"| Preload
        Preload <-->|"ipcMain / ipcRenderer"| Main
    end

    subgraph CoreBackend["Core Orchestration & Security Layer (Node.js + TS)"]
        WSGateway["Local WebSocket & RPC Gateway"]
        AgentRuntime["Autonomous Agent Runtime\n(Intent, Planner, State Machine, Verifier)"]
        ModelRouter["Hybrid Inference Router"]
        PolicyEngine["Security Policy & Permission Engine"]
        MemoryMgr["Memory Manager"]
        DBLayer["Database Repository\n(SQLite Default / PostgreSQL Optional)"]

        WSGateway <--> AgentRuntime
        AgentRuntime <--> ModelRouter
        AgentRuntime <--> PolicyEngine
        AgentRuntime <--> MemoryMgr
        AgentRuntime <--> DBLayer
        PolicyEngine --> DBLayer
        MemoryMgr --> DBLayer
    end

    subgraph VoicePlane["Voice Subsystem (Python + LiveKit Agents)"]
        WakeWord["Wake-Word Detector ('Hey Nexus')"]
        LKAgent["LiveKit Voice Pipeline\n(VAD, STT, Turn Detection, Barge-In, TTS)"]
        MossLocal["MossClient Local-First Index"]
        WakeWord -->|"Activate"| LKAgent
        LKAgent <--> MossLocal
    end

    subgraph ExecutionPlane["Isolated Execution Workers"]
        PCWorker["Desktop Automation Worker\n(Python + Windows UIA + OCR + Scoped Shell/FS)"]
        BrowserWorker["Browser Automation Worker\n(Node.js + Playwright)"]
    end

    subgraph ExternalAI["Inference & Cloud Services"]
        MossCloud["Moss Cloud\n(MossInference / moss/fastlane-1 + Index Sync)"]
        OllamaLocal["Ollama Local Runtime\n(127.0.0.1:11434)"]
        STTTTS["Cloud/Local STT & TTS Providers (TBD)"]
    end

    Main <-->|"Authenticated Local WS + IPC"| WSGateway
    LKAgent <-->|"Local WebSocket Stream"| WSGateway
    LKAgent <-->|"Audio / Control"| STTTTS
    LKAgent <-->|"Cloud Inference"| MossCloud
    ModelRouter <-->|"Primary Cloud"| MossCloud
    ModelRouter <-->|"Offline / Privacy Fallback"| OllamaLocal
    MemoryMgr <-->|"Index Sync & Query"| MossCloud
    PolicyEngine <-->|"Signed Tool Dispatch (Local RPC)"| PCWorker
    PolicyEngine <-->|"Signed Tool Dispatch (Local RPC)"| BrowserWorker
```

---

## 3. Component Architecture

### 3.1 Desktop Application (`apps/desktop` — Electron + React + TypeScript)

- **Main Process:** Manages application lifecycle, Windows 11 system tray, global shortcuts (Push-to-Talk, Emergency Stop `Ctrl+Shift+Esc`), single-instance lock, spawning/supervising local backend/worker child processes, and OS secret storage (`safeStorage`).
- **Preload Script:** Exposes a minimal, strongly typed `window.nexus` API via `contextBridge`. `nodeIntegration` is `false` and `contextIsolation` is `true`.
- **Renderer (React + TS):** Connects via IPC (for window/OS controls) and authenticated local WebSocket (for real-time streaming of transcripts, voice orb audio levels, task step updates, and approval requests).

### 3.2 Core Backend (`apps/backend` — Node.js + TypeScript)

- **WebSocket & Internal RPC Gateway:** Multiplexes real-time events to the Electron UI and coordinates `voice-worker`, `desktop-worker`, and `browser-worker`.
- **Agent Runtime:** Owns intent classification, task decomposition, execution state machine, tool registry, output verification, retry policies, and persisted task checkpoints. See [AGENT_RUNTIME.md](AGENT_RUNTIME.md).
- **Hybrid Inference Router:** Selects Moss Inference (primary) or Ollama (offline/privacy fallback), tracks latency metrics, and handles circuit-breaker fallback.
- **Security Policy & Permission Engine:** Validates every tool invocation against schemas, risk tiers, path/command policies, and single-use user approval tokens. See [SECURITY.md](SECURITY.md).
- **Memory Manager & Database Repository:** Coordinates short-term, episodic, and semantic memory across SQLite/PostgreSQL and Moss indexes. See [MEMORY_SYSTEM.md](MEMORY_SYSTEM.md) and [DATABASE.md](DATABASE.md).

### 3.3 Voice Architecture (`services/voice-worker` — Python + LiveKit Agents)

- Captures microphone audio via Windows WASAPI (or LiveKit room audio track — see `TBD-002` in [DECISIONS.md](DECISIONS.md)).
- Runs lightweight local wake-word detection (`"Hey Nexus"`) in standby so audio is not streamed externally until triggered.
- Uses LiveKit Agents for VAD, STT, semantic turn detection, TTS streaming, and instant barge-in cancellation.
- Bridges user turns to `apps/backend` for agent actions while allowing ultra-fast conversational turns directly through Moss Inference + `MossClient`. See [VOICE_ENGINE.md](VOICE_ENGINE.md).

### 3.4 AI Orchestration & Hybrid Inference Architecture

NEXUS separates **fast conversational turns** from **autonomous action planning**:

1. **Fast Conversational / Recall Path:** Speech → LiveKit STT → Moss `MossClient` local semantic recall (`<10ms` target) → `moss/fastlane-1` streaming response → LiveKit TTS.
2. **Autonomous Action Path:** Speech requires desktop/browser/file action → `apps/backend` Agent Runtime classifies intent → Planner generates structured step graph → Policy Engine validates each step → Workers execute → Verifier checks post-conditions → Response synthesized and spoken.

```mermaid
flowchart TD
    Input["User Utterance + Context"] --> Router{"Connectivity &\nPrivacy Mode?"}
    Router -->|"Online + Standard"| Intent{"Intent Type?"}
    Router -->|"Offline OR Local-Only Mode"| Ollama["Ollama Local LLM\n(Offline Fallback)"]
    Intent -->|"Chat / Memory Q&A"| MossFast["Moss Inference\n(moss/fastlane-1 + Indexes)"]
    Intent -->|"Multi-Step Tool Action"| PlannerCheck{"Complex Planning\nCapability Needed?"}
    PlannerCheck -->|"Fastlane Sufficient"| MossFast
    PlannerCheck -->|"Frontier Reasoning (TBD-006)"| MossBYOK["Moss Inference BYOK\n(X-Moss-Provider-Key)"]
    MossFast --> PolicyGate["Policy Engine & Tool Execution"]
    MossBYOK --> PolicyGate
    Ollama --> PolicyGate
```

### 3.5 Memory Architecture

Three complementary tiers work together:

1. **Short-Term Working Memory (In-Memory + Session Cache):** Active conversation window, current active window metadata, and in-flight task variables.
2. **Episodic & Structured Memory (SQLite / PostgreSQL):** Exact conversation logs, task execution records, user preferences, and audit history.
3. **Semantic Memory (Moss Indexes):** Compressed local-first semantic indexes (`user-preferences`, `project-context`, `episodic-summaries`) synced with Moss Cloud and loaded into RAM via `MossClient` for sub-10ms retrieval.

### 3.6 Desktop & Browser Execution Architecture

- **`services/desktop-worker` (Python + Win UIA):** Runs as a non-elevated child process by default. Uses Windows UI Automation (`uiautomation` / `comtypes`), screen capture (`mss`), OCR (Windows Media OCR / Tesseract `TBD`), `SendInput` wrappers, and scoped filesystem/terminal handlers.
- **`services/browser-worker` (Node.js + Playwright):** Launches dedicated Playwright browser contexts with isolated profile directories (separate from the user's primary personal browser profile unless explicitly opted in), enforcing URL allow/block rules and untrusted-DOM labeling.

---

## 4. Inter-Service Communication

All local inter-process communication binds strictly to `127.0.0.1` using ephemeral or configured loopback ports and a per-session random shared bearer secret generated at launch by `apps/backend` / Electron Main.

| Channel | Protocol | Format | Direction | Purpose |
|---|---|---|---|---|
| Electron Renderer ↔ Main | Electron IPC | Structured Clone JSON | Bidirectional | Window controls, hotkey triggers, DPAPI settings, E-Stop |
| Electron Renderer ↔ Backend | Local WebSocket | JSON Event Envelope | Bidirectional | Transcripts, orb states, task timeline, approval prompts |
| Voice Worker ↔ Backend | Local WebSocket | JSON Event Envelope | Bidirectional | Final/partial transcripts, TTS commands, barge-in abort signals |
| Backend ↔ Desktop Worker | Local WebSocket / JSON-RPC over stdio | JSON-RPC 2.0 | Request / Stream | Policy-approved UIA, screen, file, and terminal tool calls |
| Backend ↔ Browser Worker | Local WebSocket / JSON-RPC over stdio | JSON-RPC 2.0 | Request / Stream | Policy-approved Playwright actions and DOM/screenshot results |

---

## 5. End-to-End Sequence Diagrams

### 5.1 Autonomous Task Execution with Approval & Verification

```mermaid
sequenceDiagram
    participant Voice as Voice Worker
    participant BE as Backend Agent Runtime
    participant Policy as Security Policy Engine
    participant UI as Electron UI
    participant Worker as Desktop / Browser Worker
    participant DB as SQLite / Postgres

    Voice->>BE: user.utterance("Organize Downloads PDFs into Docs/Invoices")
    BE->>DB: Persist user message & create Task (PLANNING)
    BE->>BE: Generate plan [1: list_dir, 2: inspect_pdf_names, 3: move_files]
    BE->>Policy: Validate Step 1 (fs.list_dir, LOW)
    Policy-->>Worker: Dispatch list_dir
    Worker-->>BE: Return file list (LOW verified)
    BE->>Policy: Validate Step 3 (fs.move_files, HIGH - bulk move)
    Policy->>DB: Create ApprovalRequest (PENDING)
    Policy->>UI: Emit approval.required (diff preview + risk badge)
    BE->>Voice: Speak("I found 6 PDFs. Please confirm moving them to Docs/Invoices.")
    UI-->>Policy: User clicks Approve (single-use approvalToken)
    Policy->>DB: Record ApprovalDecision (APPROVED)
    Policy-->>Worker: Dispatch fs.move_files with token validation
    Worker-->>BE: Return moved paths + checksums/existence
    BE->>BE: Verify destination files exist & source paths cleared
    BE->>DB: Update Task (COMPLETED) & write AuditLog
    BE->>Voice: Speak("Moved all 6 invoices and verified the destination folder.")
```

### 5.2 Real-Time Barge-In & Emergency Stop

```mermaid
sequenceDiagram
    actor User
    participant Voice as Voice Worker
    participant BE as Backend Gateway
    participant Policy as Policy Engine
    participant Workers as Desktop / Browser Workers

    Note over Voice,User: NEXUS is speaking TTS or running a multi-step task
    alt Natural Voice Interruption (Barge-In)
        User->>Voice: Starts speaking ("Wait, stop—open Chrome instead")
        Voice->>Voice: VAD triggers barge-in -> Flush TTS audio buffer immediately
        Voice->>BE: Emit voice.interrupted + cancel active LLM stream
        BE->>BE: Transition active conversational turn to CANCELLED
        Voice->>BE: Stream new utterance
    else Emergency Stop (Ctrl+Shift+Esc / UI Kill / "Nexus Stop")
        User->>BE: Trigger E-Stop signal (bypasses LLM)
        BE->>Policy: Set global E_STOP_ACTIVE latch
        Policy->>Workers: Send immediate ABORT + release held modifier keys
        Policy->>Voice: Flush TTS & mute active execution
        BE->>DB: Log EMERGENCY_STOP audit event
    end
```

---

## 6. Deployment Architecture (Windows 11 Local Hybrid)

```mermaid
flowchart LR
    subgraph Win11["Windows 11 User Machine (Localhost 127.0.0.1)"]
        E["Electron Desktop App\n(UI + Main Supervisor)"]
        B["Node.js Core Backend\n(:47100 loopback WS/HTTP)"]
        V["Python Voice Worker\n(LiveKit Agent + MossClient)"]
        D["Python Desktop Worker\n(Win UIA / FS / Terminal)"]
        P["Node.js Browser Worker\n(Playwright Chromium)"]
        S[("SQLite DB\n%LOCALAPPDATA%/NexusAI/")]
        O["Ollama Daemon\n(:11434 loopback)"]

        E <--> B
        B <--> V
        B <--> D
        B <--> P
        B <--> S
        B <--> O
    end

    subgraph Cloud["External Cloud (HTTPS / WSS)"]
        M["Moss Cloud\ninference.moss.dev/v1"]
        LK["LiveKit Server / Cloud (TBD-002)"]
        STT["STT / TTS Cloud APIs (TBD-003)"]
    end

    B -->|"TLS + Bearer Project Key"| M
    V -->|"TLS"| M
    V <-->|"WSS"| LK
    V <-->|"TLS"| STT
```

---

## 7. Trade-Offs Summary

| Choice | Benefit | Cost / Mitigation |
|---|---|---|
| Multi-process workers (Node + Python) | Native Win UIA in Python + first-class Playwright in Node + crash isolation | Slightly higher local IPC complexity; mitigated via shared JSON-RPC envelope & supervisor health checks |
| SQLite default over mandatory Postgres | Zero-config Windows install, works offline immediately | Single-writer constraint; mitigated by keeping `apps/backend` as sole DB writer |
| Cloud Moss primary + Ollama fallback | Sub-second online voice UX + offline resilience | Requires dual-adapter maintenance & consistent tool-call JSON formatting across both |
