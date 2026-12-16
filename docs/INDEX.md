# NEXUS AI — Documentation Index

This index is the entry point for all engineering, product, design, and operational documentation for **NEXUS AI**. All documents are maintained as a single coherent specification; architectural choices and open `TBD` questions are tracked in [DECISIONS.md](DECISIONS.md).

---

## Reading Order by Role

- **Product & Hackathon Judges:** [PRD.md](PRD.md) → [ARCHITECTURE.md](ARCHITECTURE.md) → [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md) → [DEMO_SCRIPT.md](DEMO_SCRIPT.md)
- **Core Backend & Agent Engineers:** [ARCHITECTURE.md](ARCHITECTURE.md) → [AGENT_RUNTIME.md](AGENT_RUNTIME.md) → [API_SPECIFICATION.md](API_SPECIFICATION.md) → [DATABASE.md](DATABASE.md) → [SECURITY.md](SECURITY.md)
- **Voice & AI Engineers:** [VOICE_ENGINE.md](VOICE_ENGINE.md) → [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md) → [MEMORY_SYSTEM.md](MEMORY_SYSTEM.md) → [BENCHMARKS.md](BENCHMARKS.md)
- **Windows & Browser Automation Engineers:** [PC_AUTOMATION.md](PC_AUTOMATION.md) → [SECURITY.md](SECURITY.md) → [API_SPECIFICATION.md](API_SPECIFICATION.md)
- **Frontend & Design Engineers:** [UI_UX_GUIDELINES.md](UI_UX_GUIDELINES.md) → [API_SPECIFICATION.md](API_SPECIFICATION.md)
- **QA, Release & Contributors:** [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md) → [TESTING_STRATEGY.md](TESTING_STRATEGY.md) → [DEPLOYMENT.md](DEPLOYMENT.md) → [CONTRIBUTING.md](CONTRIBUTING.md)

---

## Complete Document Catalog

### Product & Architecture

| # | Document | Purpose |
|---|---|---|
| 01 | [PRD.md](PRD.md) | Problem statement, personas, functional & non-functional requirements, MVP vs. full scope, acceptance criteria |
| 02 | [ARCHITECTURE.md](ARCHITECTURE.md) | High-level system topology, component boundaries, hybrid inference, data flow, sequence & deployment diagrams |
| 03 | [MOSS_INTEGRATION.md](MOSS_INTEGRATION.md) | Mandatory Moss Inference & semantic retrieval integration, routing, context management, auth, fallback rules |

### Subsystems & Engineering Specifications

| # | Document | Purpose |
|---|---|---|
| 04 | [VOICE_ENGINE.md](VOICE_ENGINE.md) | Wake-word detection, microphone/audio pipeline, VAD, STT, turn detection, barge-in interruption, TTS |
| 05 | [AGENT_RUNTIME.md](AGENT_RUNTIME.md) | Intent classification, planner, state machine, tool registry, verification, retries, recovery, persistence |
| 06 | [PC_AUTOMATION.md](PC_AUTOMATION.md) | Windows 11 UI Automation, input control, screen inspection, terminal/file ops, Playwright integration, sandboxing |
| 07 | [MEMORY_SYSTEM.md](MEMORY_SYSTEM.md) | Short-term, episodic, and semantic memory tiers, user preferences, project context, expiration, privacy |
| 08 | [SECURITY.md](SECURITY.md) | Threat model, security boundaries, risk classification, human approvals, prompt-injection defense, emergency stop |
| 09 | [DATABASE.md](DATABASE.md) | ER model, SQLite/PostgreSQL schemas, tables for tasks/memories/approvals/audits/metrics, indexing, retention |
| 10 | [API_SPECIFICATION.md](API_SPECIFICATION.md) | Electron IPC, WebSocket events, worker RPC, Moss/Ollama adapter interfaces, TypeScript contracts |
| 11 | [UI_UX_GUIDELINES.md](UI_UX_GUIDELINES.md) | Visual design language, desktop layout, voice orb, task timeline, memory viewer, approval dialogs, accessibility |

### Delivery, Quality & Operations

| # | Document | Purpose |
|---|---|---|
| 12 | [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md) | 14 testable milestones with prerequisites, deliverables, test gates, definitions of done, and risks |
| 13 | [TESTING_STRATEGY.md](TESTING_STRATEGY.md) | Test pyramid across unit, integration, voice, agent, UIA, Playwright, security, memory, and E2E scenarios |
| 14 | [BENCHMARKS.md](BENCHMARKS.md) | Performance engineering methodology, TTFT/latency/success metrics, and targets vs. measured results template |
| 15 | [DEPLOYMENT.md](DEPLOYMENT.md) | Windows 11 dev setup, env configuration, local services, installer packaging, logging, updates, troubleshooting |
| 16 | [CONTRIBUTING.md](CONTRIBUTING.md) | Git workflow, Conventional Commits, TypeScript & Python standards, documentation rules, PR checklist |
| 17 | [DEMO_SCRIPT.md](DEMO_SCRIPT.md) | Structured hackathon pitch, live demo sequence, fallback protocol, and benchmark presentation |

### Reference & Governance

| Document | Purpose |
|---|---|
| [GLOSSARY.md](GLOSSARY.md) | Standardized definitions for NEXUS AI technical, voice, agent, and security terminology |
| [DECISIONS.md](DECISIONS.md) | Architecture Decision Records (ADRs) and open `TBD` verification items |
| [../README.md](../README.md) | Repository root overview |

---

## Documentation Conventions

1. **Confirmed vs. Proposed vs. TBD:** Capabilities directly verified from official third-party documentation are marked as confirmed; planned NEXUS behaviors are described as proposed; unverified third-party limits, package names, or schemas are explicitly marked `TBD`.
2. **No Fabricated Metrics:** All latency or accuracy numbers in [BENCHMARKS.md](BENCHMARKS.md) and [PRD.md](PRD.md) distinguish design **targets** from **measured** results (all measured values remain `Not Yet Measured` until implementation).
3. **Single Source of Truth:** Cross-document references link back to the canonical owner document rather than duplicating schema or interface definitions.
