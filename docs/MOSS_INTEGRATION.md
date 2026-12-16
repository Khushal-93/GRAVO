# 03. Moss Integration Specification — NEXUS AI

**Status:** Draft Specification (Hackathon Mandatory Component)  
**Primary Purpose:** Low-latency cloud inference (`MossInference`) and local-first semantic retrieval (`MossClient`)

> **Verification Notice:** Details marked **Confirmed** are grounded in official Moss (`moss.dev`) documentation inspected during specification drafting. Unverified limits, exact TypeScript package variants, and runtime behavior pending hands-on SDK testing are explicitly marked **`TBD`**.

---

## 1. Moss's Role in NEXUS AI

Moss serves a **dual mandatory role** in NEXUS AI:

1. **Primary Cloud Inference Engine (`MossInference`):** Powers low-latency conversational responses and memory-grounded voice turns via `moss/fastlane-1` (and optional BYOK upstream models routed through Moss when complex planning requires it — see `TBD-006`).
2. **Real-Time Semantic Retrieval Engine (`MossClient`):** Maintains compressed, local-first semantic indexes loaded directly into agent memory (`load_index` / `loadIndex`), enabling sub-10ms contextual retrieval for user preferences, project context, and episodic memory without remote vector-database round-trip delays.

---

## 2. Confirmed Official Moss Surface Area vs. `TBD` Items

### Confirmed from Official Moss Documentation

- **Python SDK:** Package `moss` (`pip install moss` / `uv add moss`), exporting `MossClient`, `MossInference`, and `QueryOptions`.
- **OpenAI-Compatible HTTP Endpoint:**
  - Base URL: `https://inference.moss.dev/v1`
  - Endpoints: `/v1/responses`, `/v1/chat/completions`, `/v1/models`
  - Flagship low-latency model: `moss/fastlane-1` (deprecated alias: `moss`)
- **Authentication:** Project-scoped credentials from the Moss Portal (`MOSS_PROJECT_ID` and `MOSS_PROJECT_KEY`):
  - HTTP Header: `Authorization: Bearer <MOSS_PROJECT_ID>:<MOSS_PROJECT_KEY>`
  - SDK Client Constructors: `MossClient(project_id, project_key)` / `MossInference(project_id, project_key)`
- **Retrieval & Grounding Parameters / Headers:**
  - `QueryOptions(top_k=..., alpha=...)` where `alpha` blends keyword and dense semantic vector search (hybrid retrieval), plus metadata filtering.
  - `X-Moss-Indexes: <index-name>` header (or `indexes: [...]` on `MossInference` calls) for automatic retrieval grounding during inference.
  - `X-Moss-Provider-Key: <key>` header for Bring Your Own Key (BYOK) third-party upstream model routing through Moss.
- **Core Index Lifecycle Methods (Python):** `create_index(...)`, `load_index(...)`, `query(...)` returning `results.docs` (`score`, `text`) and `results.time_taken_ms`.

### Items Explicitly Marked `TBD` (Do Not Assume Until Verified)

- **TBD-001 (TypeScript SDK Package Name & Full Method Parity):** Official web documentation and npm references show both `@moss-dev/moss` and `@moss-js/moss`. Before Milestone 4 implementation, verify the authoritative npm package name, version, and exact TypeScript signatures for incremental document upsert (`addDocs`), deletion (`deleteDocs`), and streaming responses.
- **TBD-005 (Rate Limits, Payload Caps, & Sync Behavior):** Exact requests-per-minute, max documents per index, max embedding chunk size, and background cloud-to-local index sync latency are `TBD` until inspected in the Moss Portal and measured in Milestone 4.
- **TBD-006 (Tool-Calling Reliability on `moss/fastlane-1`):** Confirm JSON schema / OpenAI `tools` parameter support and multi-step tool-calling accuracy on `moss/fastlane-1` versus routing complex multi-step plans via Moss BYOK.
- **TBD-011 (Delete / Update / Metadata Filter Exact Syntax):** Exact Python/TS filter expression syntax for metadata filtering and incremental index updates must be verified against the installed SDK version in Milestone 4.

---

## 3. Inference Integration Architecture

NEXUS AI wraps Moss behind a backend `InferenceProvider` adapter (`IMossInferenceAdapter` in [API_SPECIFICATION.md](API_SPECIFICATION.md)) and also binds `MossClient` directly inside `services/voice-worker` for zero-hop voice turn retrieval.

```mermaid
flowchart LR
    Voice["Voice Worker\n(LiveKit Agents)"] -->|"1. Local-First Query\n(MossClient.query)"| LocalIdx["In-Memory Loaded\nMoss Indexes"]
    Voice -->|"2. Streaming Turn\n(MossInference / fastlane-1)"| MossAPI["https://inference.moss.dev/v1"]
    Backend["Node.js Agent Runtime"] -->|"Planning / Verification /\nSynthesis"| Router["Hybrid Model Router"]
    Router -->|"Online (Primary)"| MossAdapter["Moss Inference Adapter"]
    MossAdapter -->|"HTTPS + Bearer ID:Key\n+ X-Moss-Indexes"| MossAPI
    Router -->|"Offline / Privacy Mode"| OllamaAdapter["Ollama Adapter\n(127.0.0.1:11434)"]
```

### Dual Integration Modes

1. **Native Grounded Voice Inference:** For direct Q&A and memory-assisted conversation, LiveKit Agents / `MossInference` calls `moss/fastlane-1` with `X-Moss-Indexes` attached so Moss retrieves context colocated with the model, minimizing Time to First Token (TTFT).
2. **Explicit Tool-Driven Retrieval:** Inside the Agent Runtime (or LiveKit `@function_tool`), NEXUS explicitly calls `MossClient.query()` against loaded local indexes so retrieved memories can be inspected, scored, tagged with source provenance, and filtered against prompt-injection rules before entering the planner prompt.

---

## 4. Semantic Retrieval & Persistent Memory Indexes

NEXUS partitions persistent semantic knowledge into logical Moss indexes per user profile (exact index naming convention):

| Index Name Pattern | Contents | Update Cadence | Typical `top_k` / `alpha` |
|---|---|---|---|
| `nexus-user-prefs-{profileId}` | Stable user preferences, favorite apps, paths, voice style | On preference change | `top_k=5`, `alpha=0.7` |
| `nexus-projects-{profileId}` | Repository paths, tech stack notes, active workspace conventions | On project scan / user update | `top_k=6`, `alpha=0.6` (higher keyword weight for exact paths/symbols) |
| `nexus-episodes-{profileId}` | Summarized past tasks, outcomes, resolved errors | Post-task completion | `top_k=5`, `alpha=0.8` |
| `nexus-knowledge-{profileId}` | User-pinned documents and reference notes | On explicit user ingestion | `top_k=6`, `alpha=0.75` |

> **Note:** Exact `alpha` values above are initial tuning hypotheses to be validated during Milestone 6 retrieval quality testing ([TESTING_STRATEGY.md](TESTING_STRATEGY.md)).

### Index Sync & Lifecycle Strategy

1. **Startup:** On backend/voice-worker boot, load core indexes (`load_index`) into memory asynchronously while reporting `MEMORY_WARMING` status to the UI.
2. **Runtime Write-Through:** SQLite/PostgreSQL is the canonical transactional store. New memory records are committed to the local DB first with `sync_status = PENDING`, then pushed to Moss index storage (via `create_index` / upsert method `TBD-011`) and marked `SYNCED`.
3. **Offline Queuing:** If offline when a memory is created, it remains `PENDING` in SQLite and is searchable locally via SQLite FTS5 fallback until connectivity returns and background reconciliation syncs it to Moss.

---

## 5. Model Routing Strategy

NEXUS uses a deterministic **Hybrid Model Router** (never controlled by user-text overrides inside untrusted data):

| Condition | Selected Provider & Model | Rationale |
|---|---|---|
| Online + Standard Voice Conversation / Recall | **Moss Inference** (`moss/fastlane-1`) | Mandatory hackathon engine; lowest conversational TTFT |
| Online + Multi-Step Tool Planning | **Moss Inference** (`moss/fastlane-1` primary; or Moss BYOK upstream model if `TBD-006` shows planner gap) | Keeps all cloud traffic observable under Moss routing |
| Offline (`network_down` or Moss health check failing) | **Ollama** (local model `TBD-007`) | Ensures continuous local assistant operation |
| User toggled **Strict Local Privacy Mode** | **Ollama** + SQLite FTS5 local retrieval | Zero external network egress for sensitive sessions |

### Anti-Bypass Rule

Ollama **must not** be selected as the default when online connectivity and valid Moss credentials exist. Every session logs `provider_used` (`moss` vs. `ollama`) and fallback reason in the `provider_metrics` table ([DATABASE.md](DATABASE.md)).

---

## 6. Context Management

To prevent context bloat and keep Moss TTFT minimal:

1. **Token Budget Partitioning:**
   - System & tool-contract prompt: pinned, concise, deterministic.
   - Retrieved Moss memories: capped at top-$K$ chunks (e.g., max ~1,200 tokens total), sorted by relevance score and recency, wrapped in `<memory_context trust="data">` delimiters.
   - Short-term conversation buffer: rolling window of recent turns (e.g., last 8–12 turns) plus rolling session summary.
   - Active screen/browser snapshot: truncated and structured (never raw multi-megabyte HTML dumps).
2. **Untrusted Data Isolation:** External snippets retrieved from web pages or files are never inserted into Moss user-preference indexes without sanitization, preventing persistent indirect prompt injection ("memory poisoning").

---

## 7. Latency Measurement & Observability

Every Moss call emits structured telemetry into `provider_metrics`:

- `retrieval_ms`: Reported `results.time_taken_ms` plus JS/Python wrapper overhead.
- `ttft_ms`: Timestamp delta from HTTP/SDK request start to first streamed delta chunk.
- `total_inference_ms`: Request start to stream completion.
- `index_name`, `top_k`, `alpha`, `docs_returned`, `model_id`, `status_code`, `fallback_triggered`.

All targets and measurement protocols are governed by [BENCHMARKS.md](BENCHMARKS.md). No target number is reported as measured until Milestone 12 executes live benchmarks.

---

## 8. Error Handling & Local Fallback Behavior

| Failure Mode | Detection | Automatic Response | User Notification |
|---|---|---|---|
| Invalid/Missing Moss Credentials (`401`/`403`) | Startup validation & HTTP error | Halt cloud calls; offer offline Ollama mode; prompt user to fix API keys in Settings | Toast + Settings badge: `"Moss authentication failed"` |
| Transient Timeout / `5xx` / Rate Limit (`429`) | Configurable timeout (e.g., 5s connect / 15s total, tunable) + bounded exponential backoff (1 retry for voice, 2 for async planning) | Retry once if idempotent; if still failing, trip short-lived circuit breaker (60s) and fall back to Ollama | Subtle HUD status: `"Moss temporarily unreachable — using local Ollama fallback"` |
| Local Index Not Loaded / Stale | `MossClient.query` error or cold start | Fallback to SQLite FTS5 keyword search while reloading index asynchronously | Logged in telemetry; seamless to user |
| Network Disconnected | OS/DNS probe + socket error | Immediate switch to Ollama + SQLite local search; queue new memories for sync | Voice Orb badge switches to `OFFLINE (Ollama)` |

---

## 9. Authentication & Credential Management

- Required environment/secret values:
  - `MOSS_PROJECT_ID`
  - `MOSS_PROJECT_KEY`
  - Optional: `MOSS_BYOK_PROVIDER_KEY` (only if BYOK upstream routing is enabled)
- **Storage Rules:**
  - Development: `.env` file excluded via `.gitignore` (`.env.example` provides empty placeholders only).
  - Packaged Windows App: Encrypted at rest using Electron `safeStorage` (backed by Windows DPAPI), injected into `apps/backend` and `services/voice-worker` memory at runtime over authenticated local IPC—never written to plaintext logs, renderer `localStorage`, or SQLite tables.
- **Log Redaction:** All HTTP client wrappers strip `Authorization` and `X-Moss-Provider-Key` headers before logging errors.

---

## 10. Integration Testing Plan

Defined in detail in [TESTING_STRATEGY.md](TESTING_STRATEGY.md) and Milestone 4 of [DEVELOPMENT_ROADMAP.md](DEVELOPMENT_ROADMAP.md):

1. **Contract Tests (Mocked HTTP/SDK):** Verify `Authorization: Bearer <id>:<key>`, `X-Moss-Indexes`, error parsing, timeout cancellation, and circuit-breaker fallback to Ollama.
2. **Live Smoke Tests (Gated by `MOSS_PROJECT_ID`/`MOSS_PROJECT_KEY` in CI/Local):** Create ephemeral test index, load index, query expected top-1 match, stream response from `moss/fastlane-1`, record real `retrieval_ms` and `ttft_ms`, and tear down test index.
3. **Offline Chaos Test:** Block outbound HTTPS to `inference.moss.dev` and confirm automatic transition to Ollama within bounded timeout.
