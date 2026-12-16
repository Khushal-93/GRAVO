# NEXUS AI — Architecture Decisions & Unresolved Questions

This log records foundational architectural decisions (**ADRs**) for NEXUS AI, including trade-offs, alternatives rejected, and open items marked `TBD` that require verification before or during early implementation.

---

## 1. Architecture Decision Records (ADRs)

### ADR-001: Separate Node.js Core Backend from Python Windows Worker and Node.js Browser Worker

- **Status:** Proposed
- **Context:** NEXUS AI uses Electron + React/TypeScript for the desktop UI, Node.js for backend orchestration, Python + Windows UI Automation for desktop control, and Playwright for browser automation.
- **Decision:** Run `apps/backend` (Node.js/TS) as the central orchestrator and Security Policy Engine, delegating OS-level automation to an isolated `services/desktop-worker` (Python) and browser automation to `services/browser-worker` (Node.js/Playwright) over local authenticated JSON-RPC/WebSocket.
- **Rationale:** Keeps the Policy Engine, database, and Electron integration in one strongly typed TypeScript backend while letting Windows UIA (`comtypes`/`uiautomation`) live in native Python and Playwright live in its first-class Node.js runtime. Worker crashes or emergency kills do not crash the UI or audit logger.
- **Alternatives Considered:** Putting all automation inside Electron main process (rejected: couples UI lifecycle with dangerous OS APIs and blocks event loops); writing the entire backend in Python (rejected: conflicts with proposed Node.js backend stack and shared TS contracts).

### ADR-002: LiveKit Agents in Python as Dedicated Voice Worker

- **Status:** Proposed (Open verification: LiveKit Python vs. Node.js SDK feature parity — see TBD-002)
- **Context:** LiveKit Agents orchestrates VAD, turn detection, STT, TTS, and interruption handling. Moss provides native `moss` Python SDK examples with LiveKit (`@function_tool`, `MossClient`, `MossInference`).
- **Decision:** Host the Voice Engine in `services/voice-worker` using Python `livekit-agents`, communicating session events, transcripts, and tool-invocation triggers to `apps/backend` via local WebSocket.
- **Rationale:** Python `livekit-agents` has verified integration patterns with `moss` (`MossClient` + `MossInference`) and mature local VAD/turn-detection plugins (e.g., Silero).
- **Alternatives Considered:** `@livekit/agents` in Node.js inside `apps/backend`. Documented as viable if Node.js SDK parity for turn detection, wake-word bridging, and Moss local-first indexing is verified in Milestone 3.

### ADR-003: SQLite Default Storage with Optional PostgreSQL Profile

- **Status:** Proposed
- **Context:** The proposed stack lists `PostgreSQL / SQLite`. NEXUS AI is a single-user Windows 11 desktop application that must install cleanly for a hackathon demo and offline use.
- **Decision:** Use **SQLite** (local file under `%LOCALAPPDATA%\NexusAI\data\`, WAL mode) via a repository/ORM abstraction as the **default runtime database**, while keeping schemas portable to **PostgreSQL** for optional multi-device sync, team deployments, or heavy telemetry workloads.
- **Rationale:** Zero external database daemon required on Windows 11, deterministic offline operation, and fast local transactional audit logging.
- **Trade-off:** Concurrent multi-writer scaling is lower than PostgreSQL, mitigated by single-backend writer ownership (`apps/backend` exclusively writes to SQLite).

### ADR-004: Moss Inference Mandatory Primary + Ollama Local Fallback

- **Status:** Locked (Project Constraint)
- **Context:** Moss Inference is mandatory for the hackathon; Ollama is required for offline fallback.
- **Decision:** All cloud conversational inference and low-latency semantic retrieval route through **Moss Inference** (`moss/fastlane-1`) and **MossClient** indexes. **Ollama** activates automatically on network outage, Moss service failure (after bounded retry), or when the user explicitly toggles **Offline / Local-Only Mode** for sensitive local tasks.
- **Rationale:** Satisfies hackathon requirements while maintaining desktop utility offline. Never routes normal online voice requests away from Moss to avoid defeating Moss latency/grounding benchmarks.

### ADR-005: Deterministic Policy Engine Outside the LLM

- **Status:** Locked (Security Constraint)
- **Context:** Autonomous desktop agents face prompt injection and unintended destructive actions.
- **Decision:** The LLM only proposes structured tool calls. `apps/backend` enforces a deterministic Policy & Permission Engine in TypeScript code (risk classification, path/command allowlists, single-use UI approval tokens, rate limits, and Emergency Stop) before dispatching to any worker.
- **Rationale:** Prompts are advisory and bypassable via prompt injection; code-level enforcement is mandatory for OS safety.

### ADR-006: Turborepo + PNPM for JS/TS with Managed Python Environments

- **Status:** Proposed
- **Context:** The stack combines Electron/React/Node.js with Python workers.
- **Decision:** Use Turborepo + PNPM for `apps/*` and `packages/*`, and pinned Python virtual environments (`uv` or `venv` + `pyproject.toml`) invoked via Turborepo wrapper scripts for `services/voice-worker` and `services/desktop-worker`.
- **Rationale:** Preserves unified root dev/test commands (`pnpm dev`, `pnpm test`) without forcing Python tooling into Node package managers.

---

## 2. Unresolved Questions & `TBD` Verification Registry

Items below **must not be assumed** and require empirical verification against official docs or Milestone prototypes before implementation:

| ID | Area | Question / Unverified Detail | Owner Document | Target Resolution Milestone |
|---|---|---|---|---|
| **TBD-001** | Moss TS SDK | Exact active npm package name and API parity: search results show both `@moss-dev/moss` and `@moss-js/moss` references. Verify current npm registry package and `addDocs` / `deleteDocs` signatures. | [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md) | Milestone 4 |
| **TBD-002** | LiveKit SDK & Topology | Decide whether LiveKit runs via a **local self-hosted LiveKit Server binary** on Windows or **LiveKit Cloud** during offline/hybrid modes, and verify whether `livekit-agents` Python vs. Node.js has better Windows WASAPI audio device integration. | [VOICE_ENGINE.md](VOICE_ENGINE.md) | Milestone 3 |
| **TBD-003** | STT & TTS Providers | Confirm concrete STT (e.g., Deepgram cloud + local Whisper/faster-whisper fallback) and TTS (e.g., Cartesia/ElevenLabs cloud + local Piper/Kokoro fallback) providers, plus whether Moss offers native audio endpoints or text-only. | [VOICE_ENGINE.md](VOICE_ENGINE.md) | Milestone 3 |
| **TBD-004** | Wake-Word Engine | Select local wake-word library for `"Hey Nexus"` on Windows 11 (e.g., `openWakeWord`, Picovoice Porcupine, or custom ONNX model) and verify licensing/offline CPU footprint. | [VOICE_ENGINE.md](VOICE_ENGINE.md) | Milestone 3 |
| **TBD-005** | Moss Quotas & Limits | Verify Moss Inference rate limits, token limits, max index document count, index sync frequency, and SLA/error codes from official Moss Portal docs. | [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md) | Milestone 4 |
| **TBD-006** | Moss Tool Calling & Reasoning | Verify `moss/fastlane-1` function/tool-calling schema accuracy for multi-step desktop planning vs. routing complex multi-step planning to a frontier model via Moss BYOK (`X-Moss-Provider-Key`). | [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md), [AGENT_RUNTIME.md](AGENT_RUNTIME.md) | Milestone 4–5 |
| **TBD-007** | Ollama Default Model | Select default local Ollama model(s) balancing Windows 11 consumer GPU/CPU RAM (e.g., 8GB–16GB VRAM) and JSON tool-calling reliability (e.g., Qwen2.5/Llama3.x class — benchmark in Milestone 5). | [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md), [BENCHMARKS.md](BENCHMARKS.md) | Milestone 5 |
| **TBD-008** | Screen Understanding / VLM | Determine whether screen inspection relies primarily on Windows UIA trees + OCR, or also sends cropped screenshots to a Vision-Language Model (and which cloud/local VLM is supported). | [PC_AUTOMATION.md](PC_AUTOMATION.md) | Milestone 7 |
| **TBD-009** | Credential & DB Encryption | Confirm Windows DPAPI integration via Electron `safeStorage` vs. `keytar`/Credential Manager, and whether SQLite uses SQLCipher at rest. | [SECURITY.md](SECURITY.md), [DATABASE.md](DATABASE.md) | Milestone 10 |
| **TBD-010** | Electron Code Signing | Determine Windows installer format (NSIS via `electron-builder` vs. MSIX) and code-signing strategy for hackathon vs. public release. | [DEPLOYMENT.md](DEPLOYMENT.md) | Milestone 13 |
