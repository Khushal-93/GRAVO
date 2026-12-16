# NEXUS AI

**A hybrid, voice-first autonomous desktop AI assistant for Windows 11.**

> **Project Status:** Specification & Architecture Phase (Pre-Implementation). No application code or dependencies have been installed yet.

---

## Product Overview

**NEXUS AI** is designed as an intelligent computer operator rather than a conventional text chatbot. It combines low-latency voice interaction, persistent semantic memory, hybrid cloud/local inference, and deterministic policy-enforced execution to understand spoken intent, plan multi-step workflows, operate Windows 11 applications and browsers, verify outcomes, and recover from failures.

### Core Capabilities

- **Voice-First Interaction:** Wake-word activation (`"Hey Nexus"`), voice activity detection (VAD), streaming speech-to-text (STT), natural turn detection, real-time interruption (barge-in) handling, and streaming text-to-speech (TTS).
- **Moss Inference & Semantic Retrieval:** Mandatory integration with Moss (`moss/fastlane-1` and local-first `MossClient` semantic indexes) for low-latency conversational grounding and persistent context recall.
- **Hybrid Cloud + Local Inference:** Cloud inference and semantic grounding via Moss Inference, paired with local **Ollama** fallback for offline resilience and privacy-sensitive local tasks.
- **Autonomous Task Runtime:** Intent classification, multi-step task decomposition, explicit execution state machine, result verification, bounded retries, and failure recovery.
- **Windows 11 Desktop & Browser Automation:** Separated execution workers using Python + Windows UI Automation (UIA) for native desktop control and Playwright for deterministic browser automation.
- **Policy-Enforced Security:** Deterministic risk classification, non-bypassable human approval gates for sensitive actions, command/path allowlists, prompt-injection boundary controls, audit logging, and a global Emergency Stop.

---

## Architecture Overview

NEXUS AI separates user interaction, reasoning/orchestration, security enforcement, and OS/browser execution into isolated processes:

```mermaid
flowchart LR
    User["User (Voice / UI)"] <-->|"Audio & UI Events"| Desktop["Electron Desktop App (React + TS)"]
    Desktop <-->|"IPC / Local WebSocket"| Backend["Node.js Core Backend & Policy Engine"]
    Backend <-->|"WebSocket / RPC"| Voice["Voice Worker (Python + LiveKit Agents)"]
    Backend <-->|"Cloud HTTPS"| Moss["Moss Inference & Semantic Indexes"]
    Backend <-->|"Local HTTP (Fallback)"| Ollama["Ollama Local Inference"]
    Backend <-->|"Policy-Gated RPC"| PC["Desktop Automation Worker (Python + Win UIA)"]
    Backend <-->|"Policy-Gated RPC"| Browser["Browser Worker (Node.js + Playwright)"]
    Backend <-->|"SQL / Embeddings"| DB[("SQLite / PostgreSQL")]
```

---

## Proposed Technology Stack

| Layer | Proposed Technology | Notes |
|---|---|---|
| Desktop Shell | Electron | Windows 11 desktop container, global hotkeys, system tray, IPC bridge |
| Frontend UI | React + TypeScript | Dark glassmorphic UI, voice orb, task timeline, approval modals |
| Core Backend | Node.js + TypeScript | Agent orchestration, security policy engine, WebSocket hub, DB access |
| Voice Framework | LiveKit Agents | Streaming audio pipeline, VAD, turn detection, barge-in cancellation |
| Primary Cloud Inference & Retrieval | Moss Inference (`moss/fastlane-1`, `MossClient`) | Mandatory hackathon inference and low-latency semantic retrieval |
| Local Fallback Inference | Ollama | Offline / local-only LLM fallback |
| Desktop Automation | Python + Windows UI Automation | Native app control, screen inspection, restricted shell/file operations |
| Browser Automation | Playwright | Isolated browser contexts, DOM inspection, web workflows |
| Database | SQLite (default) / PostgreSQL (optional) | Persistent state, audit logs, task history, preference store |
| Internal Communication | WebSocket + Electron IPC + Local JSON-RPC | Real-time streaming and worker isolation |
| Monorepo & Package Management | Turborepo + PNPM | Workspace orchestration (Node.js packages) + Python virtualenvs for workers |

---

## Documentation Index

Start with [docs/INDEX.md](docs/INDEX.md) for the full navigation map, or jump directly to a specification:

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
| [11. UI/UX Guidelines](docs/UI_UX_GUIDELINES.md) | Visual design system, voice orb, task panel, approval dialogs |
| [12. Development Roadmap](docs/DEVELOPMENT_ROADMAP.md) | 14 testable milestones from foundation to hackathon demo |
| [13. Testing Strategy](docs/TESTING_STRATEGY.md) | Unit, integration, voice, agent, automation, and security tests |
| [14. Benchmarks](docs/BENCHMARKS.md) | Latency & reliability metrics, methodology, targets vs. measured |
| [15. Deployment](docs/DEPLOYMENT.md) | Windows 11 setup, env vars, packaging, logging, updates |
| [16. Contributing](docs/CONTRIBUTING.md) | Git workflow, Conventional Commits, TypeScript/Python standards |
| [17. Demo Script](docs/DEMO_SCRIPT.md) | Hackathon presentation and live demonstration flow |
| [Glossary](docs/GLOSSARY.md) | Canonical definitions of system and domain terms |
| [Architecture Decisions](docs/DECISIONS.md) | ADR log and unresolved technical questions (`TBD` items) |

---

## Development Setup (Placeholder)

> **Note:** Implementation has not started. The commands below represent the planned post-approval workspace layout and are non-executable until Milestone 1 is implemented.

- **Target OS:** Windows 11 (64-bit)
- **Planned Prerequisites:** Node.js LTS, PNPM, Python 3.11+, Ollama (for offline fallback), Moss Portal credentials (`MOSS_PROJECT_ID`, `MOSS_PROJECT_KEY`), LiveKit credentials/server (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- **Planned Setup Steps:**
  1. Clone repository and install JS/TS workspace dependencies via `pnpm install`.
  2. Provision Python virtual environments for `services/voice-worker` and `services/desktop-worker`.
  3. Configure `.env` from `.env.example` (never commit secrets).
  4. Initialize local database migrations and launch development processes via Turborepo.

---

## Security Notice

NEXUS AI operates on a live Windows desktop with file, terminal, application, and browser capabilities. **AI model prompts are never treated as a security boundary.** All tool invocations are mediated by a deterministic Policy & Permission Engine implemented in application code, enforcing:

- Explicit human-in-the-loop approval for `HIGH` and `CRITICAL` risk actions.
- Path allowlists/denylists and command restrictions outside the LLM.
- Untrusted content tagging to mitigate indirect prompt injection from screens, files, and web pages.
- Always-available Emergency Stop (`Ctrl+Shift+Esc` / UI kill switch) and immutable audit logging.

See [docs/SECURITY.md](docs/SECURITY.md) for the complete threat model and enforcement design.

---

## Roadmap Summary

Development is structured into **14 independently testable milestones**, progressing from monorepo foundation and Electron shell through Voice Engine, Moss Integration, Hybrid Inference, Memory, Desktop/Browser Automation, Agent Runtime, Security hardening, UI integration, Benchmarking, Windows packaging, and Hackathon Demo readiness. See [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md).
