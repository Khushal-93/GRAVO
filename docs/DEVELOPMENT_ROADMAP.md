# 12. Engineering Development Roadmap — NEXUS AI

**Status:** Proposed 14-Milestone Plan (Pre-Implementation)

Each milestone below is **independently testable** and aligns with [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md), and [TESTING_STRATEGY.md](TESTING_STRATEGY.md).

---

## Milestone Overview

```mermaid
flowchart LR
    M1["1. Foundation"] --> M2["2. Electron Shell"]
    M1 --> M3["3. Voice Engine"]
    M1 --> M4["4. Moss Integration"]
    M4 --> M5["5. Hybrid Inference"]
    M4 --> M6["6. Memory System"]
    M1 --> M7["7. Desktop Auto"]
    M1 --> M8["8. Browser Auto"]
    M5 & M6 & M7 & M8 --> M9["9. Agent Runtime"]
    M9 --> M10["10. Security & Perms"]
    M2 & M3 & M9 & M10 --> M11["11. UI Integration"]
    M11 --> M12["12. Test & Optimize"]
    M12 --> M13["13. Win Packaging"]
    M12 & M13 --> M14["14. Hackathon Demo"]
```

---

## Milestone 1: Project Foundation

- **Objective:** Establish Turborepo + PNPM monorepo, TypeScript shared contracts, Python worker environments, linting, and SQLite database migrations.
- **Prerequisites:** Approved engineering documentation.
- **Tasks:** Initialize root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `packages/shared-types`, `packages/database` (SQLite schema + migrations), `apps/backend` skeleton, and Python `pyproject.toml` environments for `services/voice-worker` and `services/desktop-worker`.
- **Dependencies:** None.
- **Expected Deliverables:** Building monorepo skeleton with working DB migration CLI and `hello-world` backend loopback WS server.
- **Testing Requirements:** Unit tests for DB migrations, schema validation, and session-token WebSocket handshake.
- **Definition of Done:** `pnpm build` and `pnpm test` pass cleanly on Windows 11.
- **Risks:** Python/Node toolchain path friction on Windows; mitigate via documented bootstrap script.

## Milestone 2: Electron Desktop Shell

- **Objective:** Build the Windows 11 Electron shell with strict security isolation, tray icon, global hotkeys, and DPAPI secret storage.
- **Prerequisites:** Milestone 1.
- **Tasks:** Configure `apps/desktop` (Electron main, `contextIsolation` preload bridge, React + Vite + TS renderer shell, dark theme tokens, global `Ctrl+Shift+Esc` and `Ctrl+Space` hotkeys, `safeStorage` wrapper).
- **Dependencies:** Milestone 1.
- **Expected Deliverables:** Launchable Electron window connected to `apps/backend` via authenticated WebSocket.
- **Testing Requirements:** IPC contract tests, CSP verification (`nodeIntegration: false`), hotkey registration check.
- **Definition of Done:** App launches, persists a test secret via DPAPI, and exchanges live WS ping events with backend.
- **Risks:** Electron/Node ABI mismatches with `better-sqlite3`; mitigate by keeping SQLite inside `apps/backend` Node runtime rather than Electron renderer/main.

## Milestone 3: Voice Engine

- **Objective:** Implement LiveKit Agents voice pipeline with wake-word, VAD, STT, turn detection, TTS, and barge-in interruption.
- **Prerequisites:** Milestone 1 (`TBD-002`, `TBD-003`, `TBD-004` evaluated).
- **Tasks:** Implement `services/voice-worker` with WASAPI audio capture, local `"Hey Nexus"` wake-word detection, Silero VAD, turn detection, STT/TTS adapters, RMS amplitude events, and barge-in audio buffer flush.
- **Dependencies:** Milestone 1.
- **Expected Deliverables:** Standalone voice echo/conversation worker emitting `voice.state_changed`, `voice.transcript`, and `voice.interrupted`.
- **Testing Requirements:** Replay pre-recorded WAV fixtures for wake-word trigger rate, EoT turn splitting, and barge-in cancellation latency.
- **Definition of Done:** Spoken utterance triggers transcription, receives streamed TTS, and stops playback `<150ms` (target) on user interruption.
- **Risks:** Acoustic echo causing self-triggering on laptop speakers; mitigate with AEC configuration + playback gate.

## Milestone 4: Moss Integration

- **Objective:** Verify and integrate mandatory Moss Inference and `MossClient` semantic retrieval, resolving `TBD-001`, `TBD-005`, `TBD-006`, and `TBD-011`.
- **Prerequisites:** Milestone 1, valid Moss Portal credentials.
- **Tasks:** Verify `@moss-dev/moss` vs `@moss-js/moss` npm package, implement `MossInferenceAdapter` (`https://inference.moss.dev/v1`, `moss/fastlane-1`) and `MossClient` index lifecycle (`create`, `load`, `query`), wire `provider_metrics` logging.
- **Dependencies:** Milestone 1.
- **Expected Deliverables:** Working Moss inference streaming + local-first index lookup in both backend and voice worker.
- **Testing Requirements:** Mocked HTTP contract tests + live credentialed smoke test measuring real `retrieval_ms` and `ttft_ms`.
- **Definition of Done:** Moss retrieves seeded context and streams `moss/fastlane-1` response with metrics persisted to SQLite.
- **Risks:** `moss/fastlane-1` tool-calling variance (`TBD-006`); mitigate by testing structured JSON tool calls early and preparing Moss BYOK fallback if needed.

## Milestone 5: Hybrid Inference

- **Objective:** Implement Ollama adapter and the deterministic Hybrid Model Router with circuit-breaker failover.
- **Prerequisites:** Milestone 4 (`TBD-007` local model evaluated).
- **Tasks:** Build `OllamaInferenceAdapter` (`127.0.0.1:11434`), implement `ModelRouter` (Moss primary, automatic offline fallback, explicit Local-Only Privacy Mode), and add health probes.
- **Dependencies:** Milestone 4.
- **Expected Deliverables:** Unified `IInferenceAdapter` router seamlessly switching between Moss and Ollama.
- **Testing Requirements:** Simulated network drop / `503` fault-injection tests confirming failover to Ollama without crashing active sessions.
- **Definition of Done:** Disconnecting Wi-Fi transitions next turn to Ollama and logs `fallback_triggered = 1`.
- **Risks:** Local Ollama cold-load VRAM spikes; mitigate with pre-warm option and model size guidelines.

## Milestone 6: Memory System

- **Objective:** Deliver short-term, preference, project, and episodic memory backed by SQLite + FTS5 + Moss semantic indexes.
- **Prerequisites:** Milestones 1, 4, 5.
- **Tasks:** Implement `MemoryManager`, secret scrubber, conflict/superseding writer, Moss background sync queue, SQLite FTS5 offline fallback, and TTL expiration job.
- **Dependencies:** Milestones 4, 5.
- **Expected Deliverables:** Persistent cross-session recall API (`IMemoryService`) with provenance and secret protection.
- **Testing Requirements:** Precision@5 evaluation set, conflict update tests, and secret-scrubber negative tests (API keys/passwords blocked).
- **Definition of Done:** Preferences and project facts stored in session 1 are recalled accurately in session 2 both online (Moss) and offline (FTS5).
- **Risks:** Memory poisoning from untrusted observations; mitigate by enforcing provenance rules in `MemoryManager`.

## Milestone 7: Desktop Automation

- **Objective:** Build `services/desktop-worker` (Python + Windows UI Automation, input, OCR, scoped FS & terminal).
- **Prerequisites:** Milestone 1 (`TBD-008` evaluated).
- **Tasks:** Implement JSON-RPC server, UIA window/control inspection (`Invoke`/`SetValue`), DPI-aware `SendInput` + guaranteed modifier release, screen capture/OCR with sensitive-window masking, canonicalized FS sandbox, and `shell=False` terminal runner.
- **Dependencies:** Milestone 1.
- **Expected Deliverables:** Isolated Python desktop worker capable of launching apps, inspecting UIA trees, managing workspace files, and running `git`/`pnpm` checks.
- **Testing Requirements:** Sandbox path-traversal unit tests, UIA automation tests against Notepad/Calculator/VS Code, and modifier-release abort tests.
- **Definition of Done:** Worker executes UIA, FS, and terminal tools cleanly and blocks disallowed paths (`C:\Windows`, `~/.ssh`).
- **Risks:** UIPI blocking elevated windows; mitigate by explicit elevation detection and clear user messaging.

## Milestone 8: Browser Automation

- **Objective:** Build `services/browser-worker` (Node.js + Playwright) for isolated, verifiable web automation.
- **Prerequisites:** Milestone 1.
- **Tasks:** Implement isolated Playwright Chromium profile launcher, URL scheme filter (`https`/`http` only), structured DOM/accessibility extractor, click/fill/wait actions, and sensitive-page detector (payment/login/CAPTCHA pause).
- **Dependencies:** Milestone 1.
- **Expected Deliverables:** Working Playwright worker returning untrusted-tagged DOM summaries and verification states.
- **Testing Requirements:** Integration tests against local mock HTML test fixtures (navigation, form fill, blocked `file://` scheme, CAPTCHA handoff signal).
- **Definition of Done:** Multi-page search and extraction complete reliably inside isolated Chromium context.
- **Risks:** Dynamic SPA timing flakiness; mitigate with Playwright auto-wait locators and bounded retries.

## Milestone 9: Autonomous Agent Runtime

- **Objective:** Connect Intent Classifier, Planner, State Machine, Tool Registry, Verifier, and Failure Recovery across Moss/Ollama and both workers.
- **Prerequisites:** Milestones 5, 6, 7, 8.
- **Tasks:** Implement finite state machine (`QUEUED`..`COMPLETED`/`FAILED`/`ABORTED`), Zod tool registry, post-condition verifier, bounded replanning, and SQLite step checkpointing + crash recovery (`INTERRUPTED` state).
- **Dependencies:** Milestones 5, 6, 7, 8.
- **Expected Deliverables:** End-to-end multi-step execution pipeline controllable via backend API.
- **Testing Requirements:** Deterministic mock-worker state-machine tests + live 3-step cross-worker workflow test (browser → file write → verification).
- **Definition of Done:** Agent decomposes a multi-step goal, verifies each step, recovers from an injected transient failure, and persists checkpoints.
- **Risks:** Planner infinite loops; mitigate with `maxSteps`, `maxReplanCount=3`, and step-level retry caps.

## Milestone 10: Security & Permissions

- **Objective:** Harden the deterministic Policy & Permission Engine, human approval tokens, prompt-injection barriers, and global Emergency Stop.
- **Prerequisites:** Milestones 2, 9 (`TBD-009` resolved).
- **Tasks:** Implement 4-tier `PolicyEngine`, canonical-args SHA-256 binding for single-use `ApprovalToken`s, untrusted-data tagging audit, append-only `audit_logs`, and instant E-Stop process-tree termination.
- **Dependencies:** Milestones 2, 9.
- **Expected Deliverables:** Non-bypassable security enforcement layer tested against adversarial payloads.
- **Testing Requirements:** Red-team prompt-injection suite, argument-tampering token rejection tests, path-escape tests, and E-Stop `<150ms` halt test.
- **Definition of Done:** Zero `HIGH`/`CRITICAL` actions execute without valid UI token; E-Stop halts active workers immediately.
- **Risks:** Over-prompting hurting UX; mitigate by tuning `LOW`/`MEDIUM` defaults cleanly in Settings.

## Milestone 11: UI Integration

- **Objective:** Deliver the complete React/TypeScript glassmorphic desktop experience wired to live backend/voice streams.
- **Prerequisites:** Milestones 2, 3, 9, 10.
- **Tasks:** Build Central Voice Orb (60fps RMS-reactive), Live Transcript card, Task Execution Stepper, Permission Approval Modal, Memory Viewer, Activity History & Telemetry view, Settings screen, and Mini-Overlay mode.
- **Dependencies:** Milestones 2, 3, 9, 10.
- **Expected Deliverables:** Cohesive desktop UI matching [UI_UX_GUIDELINES.md](UI_UX_GUIDELINES.md).
- **Testing Requirements:** Component tests (React Testing Library), keyboard accessibility/focus audit, and end-to-end UI approval flow tests.
- **Definition of Done:** All user journeys from [PRD.md](PRD.md) can be completed purely through Voice + Electron UI without CLI tools.
- **Risks:** UI lag during high-frequency WebSocket updates; mitigate by throttling RMS orb updates (`~30-60Hz`) and memoizing timeline rows.

## Milestone 12: Testing & Optimization

- **Objective:** Execute full E2E suite, tune latency bottlenecks, and capture verified baseline metrics for [BENCHMARKS.md](BENCHMARKS.md).
- **Prerequisites:** Milestone 11.
- **Tasks:** Run full test matrix, profile Moss TTFT/retrieval, LiveKit EoT/TTS chunking, and UIA step latency; populate actual measured benchmark tables.
- **Dependencies:** Milestone 11.
- **Expected Deliverables:** Green CI/local E2E report and empirical benchmark report.
- **Testing Requirements:** Full regression suite + 20-run benchmark harness.
- **Definition of Done:** All MVP acceptance criteria in [PRD.md](PRD.md) pass with recorded measurements.
- **Risks:** Latency regressions from cold connections; mitigate via persistent HTTP keep-alive and pre-warmed indexes.

## Milestone 13: Windows Packaging

- **Objective:** Package NEXUS AI as a clean Windows 11 installer bundling Electron, Node backend, and Python worker runtimes.
- **Prerequisites:** Milestone 12 (`TBD-010` resolved).
- **Tasks:** Configure `electron-builder` NSIS installer (or MSIX), bundle embedded Python runtime / wheel dependencies + Playwright browser setup step, implement clean uninstaller and rotating file logs.
- **Dependencies:** Milestone 12.
- **Expected Deliverables:** Reproducible Windows 11 `.exe` installer tested on a clean Windows 11 VM/user profile.
- **Testing Requirements:** Clean-machine install, first-run onboarding, upgrade, and clean uninstall tests.
- **Definition of Done:** Fresh Windows 11 machine installs and launches NEXUS AI without manual developer setup.
- **Risks:** Large bundle size due to Python + Chromium; mitigate with slimmed runtime and first-run Playwright browser fetch option.

## Milestone 14: Hackathon Demonstration

- **Objective:** Rehearse, stabilize, and verify the live hackathon presentation following [DEMO_SCRIPT.md](DEMO_SCRIPT.md).
- **Prerequisites:** Milestones 12, 13.
- **Tasks:** Seed clean demo workspace and Moss memory profile, verify recorded fallback clip (only as disaster backup), run 3 consecutive full dry runs on demo hardware.
- **Dependencies:** Milestones 12, 13.
- **Expected Deliverables:** Rehearsed 5-minute live demo + verified benchmark slides.
- **Testing Requirements:** 3/3 consecutive clean rehearsal runs with live mic, Moss Cloud, and offline fallback toggle.
- **Definition of Done:** Demo runs reliably on target laptop without manual intervention or workarounds.
- **Risks:** Conference Wi-Fi instability; mitigate by pre-loading local Moss indexes + having live Ollama fallback seamlessly demonstrable.
