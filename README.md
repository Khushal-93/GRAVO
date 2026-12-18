# GRAVO AI

**A hybrid, voice-first autonomous desktop AI assistant for Windows 11.**

> **Project Status:** Active Development — The Electron + React + TypeScript desktop app, secure IPC backend, Moss Inference provider routing, and local voice pipeline (microphone capture, Silero VAD, and Whisper STT) are implemented. TTS, persistent storage, and Windows PC automation remain subject to their respective implementation and validation milestones.

---

## Product Overview

**GRAVO AI** is designed as an intelligent desktop operator for Windows 11 rather than a conventional chatbot. It combines an Apple-inspired monochrome desktop interface, real-time particle visualization, strict Electron security boundaries, and a modular local backend planned to integrate LiveKit voice orchestration, Moss Inference & semantic retrieval, Ollama offline fallback, and policy-gated Windows/browser automation.

### Implemented Today (`GRAVO/`)

- **Hybrid AI Provider Routing:** Moss Inference (`moss/fastlane-1`) integration with an Ollama fallback path.
- **Local Voice Input:** Secure microphone capture, Silero VAD, audio framing/resampling, and local Whisper speech recognition through the voice worker.
- **Electron Desktop Shell & Security:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP, navigation blocking, and frozen `window.gravo` preload bridge (`src/preload/index.ts`).
- **Apple-Inspired Monochrome Interface:**
  - Full-screen `GRAVO` typography intro sequence with blur transition and `prefers-reduced-motion` support (`IntroSequence.tsx`).
  - Centered WebGL monochrome volumetric particle assistant (`ParticleAgent` / `VoiceOrb.tsx`).
  - Minimal 5-item navigation (`Home`, `Conversations`, `Tasks`, `Memory`, `Settings`), `"Ask GRAVO anything..."` command bar (`Ctrl+K`), and collapsible recent drafts.
- **Phase 2 Secure IPC Backend Foundation:**
  - Typed IPC contracts (`src/shared/ipc.ts`) and strict runtime argument validation (`src/main/backend/validators.ts`).
  - Modular main-process services (`AppInfoService`, `ProviderService`, `SystemStatusService`, `ConversationService`, `TaskService`, `ConfigService`).
  - Structured, secret-redacting logger (`src/main/backend/logger.ts`) and 10 passing automated tests (`tests/`).

### Planned Capabilities (`docs/`)

- **Expanded Voice Interaction:** Wake-word activation and streaming voice behavior beyond the implemented capture/VAD/STT pipeline.
- **Semantic Retrieval:** Local-first `MossClient` semantic indexes and persistent retrieval workflows.
- **Autonomous Task Runtime & PC Control:** Multi-step planning, verification, Python + Windows UI Automation, Playwright browser automation, and code-enforced human approval gates.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["Electron Renderer (React + TS)"] <-->|"contextBridge (window.gravo) + Typed IPC"| Main["Electron Main Process & Backend Services"]
    Main -.->|"Planned: Local WS / RPC"| Voice["Voice Worker (Python + LiveKit Agents)"]
    Main -.->|"Planned: HTTPS"| Moss["Moss Inference & Semantic Indexes"]
    Main -.->|"Planned: Local HTTP"| Ollama["Ollama Local Fallback"]
    Main -.->|"Planned: Policy-Gated RPC"| PC["Desktop Worker (Python + Win UIA)"]
    Main -.->|"Planned: Policy-Gated RPC"| Browser["Browser Worker (Node.js + Playwright)"]
```

*(Solid lines represent implemented Electron IPC boundaries; dashed lines represent planned subsystems documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).)*

---

## Technology Stack

| Layer | Technology | Current Status |
|---|---|---|
| Desktop Application | Electron 44 | Implemented (`GRAVO/`) |
| Frontend | React 19 + TypeScript 5.9 + Tailwind CSS + Lucide | Implemented (`GRAVO/`) |
| Build & Tooling | Electron-Vite 6 + PNPM | Implemented (`GRAVO/`) |
| IPC & Backend Core | Typed Electron IPC + Node Main Services | Implemented (Phase 2) |
| Voice Input | Microphone capture + Silero VAD + Whisper STT | Implemented (local voice pipeline) |
| Primary Cloud AI | Moss Inference (`moss/fastlane-1`) | Implemented (provider routing) |
| Local Fallback Inference | Ollama | Implemented (fallback provider path) |
| Semantic Retrieval | MossClient indexes | Planned ([docs/MOSS_INTEGRATION.md](docs/MOSS_INTEGRATION.md)) |
| Desktop & Browser Automation | Python + Windows UIA / Playwright | Planned ([docs/PC_AUTOMATION.md](docs/PC_AUTOMATION.md)) |
| Persistent Database | SQLite (default) / PostgreSQL (optional) | Planned ([docs/DATABASE.md](docs/DATABASE.md)) |

---

## Quick Start (`GRAVO/`)

- **Target OS:** Windows 11 (64-bit)
- **Prerequisites:** Node.js 22+, PNPM 11+

```bash
cd GRAVO
pnpm install
pnpm dev
```

### Verification Commands

```bash
cd GRAVO
pnpm lint
pnpm test
pnpm typecheck
pnpm build
```

---

## Documentation Index

Start with [docs/INDEX.md](docs/INDEX.md) for the full navigation map, or open any specification directly:

| Document | Focus |
|---|---|
| [01. Product Requirements (PRD)](docs/PRD.md) | Vision, personas, functional/non-functional requirements, MVP vs. full scope |
| [02. System Architecture](docs/ARCHITECTURE.md) | Component boundaries, data flows, sequence diagrams, deployment topology |
| [03. Moss Integration](docs/MOSS_INTEGRATION.md) | Moss Inference, semantic retrieval, routing, auth, fallback behavior |
| [04. Voice Engine](docs/VOICE_ENGINE.md) | Wake-word, VAD, STT/TTS, turn detection, interruption handling |
| [05. Agent Runtime](docs/AGENT_RUNTIME.md) | Planning, state machine, tool registry, verification, recovery |
| [06. PC Automation](docs/PC_AUTOMATION.md) | Windows UIA, input control, terminal/file ops, worker isolation |
| [07. Memory System](docs/MEMORY_SYSTEM.md) | Short-term, episodic, and semantic memory via Moss + DB |
| [08. Security Architecture](docs/SECURITY.md) | Threat model, policy engine, risk tiers, human approvals, emergency stop |
| [09. Database Design](docs/DATABASE.md) | ER diagrams, schema, indexing, retention, migrations |
| [10. API Specification](docs/API_SPECIFICATION.md) | IPC, WebSocket events, adapter interfaces, error contracts |
| [11. UI/UX Guidelines](docs/UI_UX_GUIDELINES.md) | Interface architecture, flows, dialogs, accessibility |
| [12. Development Roadmap](docs/DEVELOPMENT_ROADMAP.md) | 14 testable milestones from foundation to hackathon demo |
| [13. Testing Strategy](docs/TESTING_STRATEGY.md) | Unit, integration, voice, agent, automation, and security tests |
| [14. Benchmarks](docs/BENCHMARKS.md) | Latency & reliability metrics, methodology, targets vs. measured |
| [15. Deployment](docs/DEPLOYMENT.md) | Windows 11 setup, env vars, packaging, logging, updates |
| [16. Contributing](docs/CONTRIBUTING.md) | Git workflow, Conventional Commits, TypeScript/Python standards |
| [17. Demo Script](docs/DEMO_SCRIPT.md) | Hackathon presentation and live demonstration flow |
| [Glossary](docs/GLOSSARY.md) | Canonical definitions of system and domain terms |
| [Architecture Decisions](docs/DECISIONS.md) | ADR log and unresolved technical questions (`TBD` items) |

---

## Security Notice

**GRAVO AI** never treats AI prompts as a security boundary. All critical restrictions are enforced in application code:

- Strict Electron `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and allowlisted IPC validation in the main process.
- No unrestricted filesystem, environment variable, or arbitrary shell command exposure to the renderer.
- Planned desktop/browser execution layers require deterministic risk classification, human-in-the-loop approval for `HIGH`/`CRITICAL` actions, secret scrubbing, and an always-available Emergency Stop.

See [docs/SECURITY.md](docs/SECURITY.md) for the complete security architecture.
