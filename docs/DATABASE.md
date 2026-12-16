# 09. Database Design Specification — NEXUS AI

**Status:** Draft Specification  
**Default Engine:** SQLite 3 (WAL Mode, Embedded Local Store)  
**Optional Profile:** PostgreSQL 16+ (Multi-Device / Heavy Telemetry Profile)

---

## 1. Storage Strategy

Per [ADR-003](DECISIONS.md), NEXUS AI uses **SQLite** as the default embedded database under `%LOCALAPPDATA%\NexusAI\data\nexus.db` so Windows 11 installation requires zero external database services and works offline. All schema definitions use portable SQL types via a typed ORM/query layer (e.g., Drizzle ORM) so an optional **PostgreSQL** profile can be enabled without altering business logic.

---

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ CONVERSATIONS : owns
    USERS ||--o{ MEMORIES : owns
    USERS ||--o{ TASKS : initiates
    CONVERSATIONS ||--o{ MESSAGES : contains
    CONVERSATIONS ||--o{ TASKS : spawns
    TASKS ||--o{ TASK_STEPS : decomposes_into
    TASK_STEPS ||--o{ TOOL_EXECUTIONS : runs
    TOOL_EXECUTIONS ||--o| APPROVALS : gated_by
    USERS ||--o{ AUDIT_LOGS : generates
    TASKS ||--o{ AUDIT_LOGS : records
    CONVERSATIONS ||--o{ PROVIDER_METRICS : logs
    TASKS ||--o{ PROVIDER_METRICS : logs

    USERS {
        text id PK
        text display_name
        text preferences_json
        text privacy_mode
        datetime created_at
        datetime updated_at
    }
    CONVERSATIONS {
        text id PK
        text user_id FK
        text title
        text summary
        text status
        datetime started_at
        datetime last_active_at
    }
    MESSAGES {
        text id PK
        text conversation_id FK
        text role
        text modality
        text content
        integer was_interrupted
        integer spoken_char_offset
        datetime created_at
    }
    MEMORIES {
        text id PK
        text user_id FK
        text tier
        text moss_index_name
        text content
        text metadata_json
        integer pinned
        integer local_only
        text sync_status
        text superseded_by FK
        datetime expires_at
        datetime created_at
    }
    TASKS {
        text id PK
        text user_id FK
        text conversation_id FK
        text goal_text
        text intent_type
        text state
        integer replan_count
        text result_summary
        text error_message
        datetime created_at
        datetime completed_at
    }
    TASK_STEPS {
        text id PK
        text task_id FK
        integer step_index
        text title
        text tool_name
        text args_json
        text expected_outcome
        text state
        integer attempt_count
        text verification_json
        datetime started_at
        datetime completed_at
    }
    TOOL_EXECUTIONS {
        text id PK
        text step_id FK
        text worker_name
        text risk_tier
        text args_canonical_hash
        text status
        text output_summary
        integer duration_ms
        datetime created_at
    }
    APPROVALS {
        text id PK
        text tool_execution_id FK
        text risk_tier
        text action_preview
        text args_hash
        text decision
        text decided_via
        datetime expires_at
        datetime decided_at
    }
    AUDIT_LOGS {
        text id PK
        text user_id FK
        text task_id FK
        text event_type
        text actor
        text policy_decision
        text detail_json
        datetime created_at
    }
    PROVIDER_METRICS {
        text id PK
        text conversation_id FK
        text task_id FK
        text provider
        text model_id
        text operation
        integer retrieval_ms
        integer ttft_ms
        integer total_ms
        integer fallback_triggered
        text status
        datetime created_at
    }
```

---

## 3. Core Table Definitions (SQLite Canonical Proposal)

> **Types Note:** IDs use UUIDv7/ULID text strings (`TEXT PRIMARY KEY`) for monotonic ordering and Postgres `UUID` compatibility. Timestamps use UTC ISO-8601 strings in SQLite (`TIMESTAMPTZ` in Postgres).

### 3.1 `users`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | Local single-user profile ID (multi-profile ready) |
| `display_name` | `TEXT` | `NOT NULL` | User display name |
| `preferences_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | Structured UI, voice device, and allowlist settings |
| `privacy_mode` | `TEXT` | `NOT NULL DEFAULT 'HYBRID'` | `HYBRID` or `LOCAL_ONLY` |
| `created_at` | `TEXT` | `NOT NULL` | UTC timestamp |
| `updated_at` | `TEXT` | `NOT NULL` | UTC timestamp |

### 3.2 `conversations` & `messages`

- **`conversations`:** `id`, `user_id` (FK), `title`, `summary` (rolling compressed context), `status` (`ACTIVE` / `ARCHIVED`), `started_at`, `last_active_at`.
- **`messages`:** `id`, `conversation_id` (FK), `role` (`USER` / `ASSISTANT` / `SYSTEM`), `modality` (`VOICE` / `TEXT`), `content` (secret-scrubbed), `was_interrupted` (`INTEGER 0/1`), `spoken_char_offset` (`INTEGER`, tracks barge-in point), `created_at`.

### 3.3 `memories`

- Columns: `id`, `user_id` (FK), `tier` (`PREFERENCE` / `PROJECT` / `EPISODIC` / `KNOWLEDGE`), `moss_index_name`, `content`, `metadata_json`, `pinned` (`0/1`), `local_only` (`0/1`), `sync_status` (`PENDING` / `SYNCED` / `FAILED` / `LOCAL_ONLY`), `superseded_by` (nullable self-FK), `expires_at` (nullable), `created_at`, `updated_at`.
- **Full-Text Fallback:** Virtual table `memories_fts` (SQLite FTS5) synchronized via triggers for offline/fallback keyword search.

### 3.4 `tasks`, `task_steps`, & `tool_executions`

- **`tasks`:** `id`, `user_id`, `conversation_id`, `goal_text`, `intent_type`, `state` (`QUEUED`, `PLANNING`, `EXECUTING`, `AWAITING_APPROVAL`, `VERIFYING`, `RECOVERING`, `COMPLETED`, `FAILED`, `ABORTED`, `INTERRUPTED`), `replan_count`, `result_summary`, `error_message`, `created_at`, `completed_at`.
- **`task_steps`:** `id`, `task_id` (FK), `step_index`, `title`, `tool_name`, `args_json`, `expected_outcome`, `state`, `attempt_count`, `verification_json`, `started_at`, `completed_at`.
- **`tool_executions`:** `id`, `step_id` (FK), `worker_name` (`backend` / `desktop-worker` / `browser-worker`), `risk_tier` (`LOW` / `MEDIUM` / `HIGH` / `CRITICAL`), `args_canonical_hash`, `status` (`ALLOWED` / `DENIED` / `SUCCEEDED` / `FAILED` / `ABORTED`), `output_summary`, `duration_ms`, `created_at`.

### 3.5 `approvals`

- Tracks every `HIGH`/`CRITICAL` gate: `id`, `tool_execution_id` (FK), `risk_tier`, `action_preview` (human-readable path/command preview), `args_hash` (SHA-256 of canonical args), `decision` (`PENDING` / `APPROVED` / `DENIED` / `EXPIRED`), `decided_via` (`UI_CLICK` / `VOICE_HIGH_ONLY`), `expires_at`, `decided_at`.

### 3.6 `audit_logs`

- **Append-Only Security Log:** `id`, `user_id`, `task_id` (nullable), `event_type` (`POLICY_EVAL`, `APPROVAL_DECISION`, `WORKER_DISPATCH`, `EMERGENCY_STOP`, `AUTH_ERROR`, `MEMORY_PURGE`), `actor` (`USER`, `AGENT`, `POLICY_ENGINE`, `SYSTEM`), `policy_decision`, `detail_json` (secret-scrubbed), `created_at`.
- Application code prohibits `UPDATE`/`DELETE` on `audit_logs` during normal operation (only explicit full user data purge removes history).

### 3.7 `provider_metrics`

- Tracks empirical performance and routing compliance: `id`, `conversation_id`, `task_id`, `provider` (`moss`, `ollama`, `stt`, `tts`), `model_id`, `operation` (`inference`, `retrieval`, `stt`, `tts`), `retrieval_ms`, `ttft_ms`, `total_ms`, `fallback_triggered` (`0/1`), `fallback_reason`, `status`, `created_at`.

---

## 4. Indexing Strategy

| Table | Index | Purpose |
|---|---|---|
| `messages` | `idx_messages_conv_created (conversation_id, created_at DESC)` | Fast recent turn window retrieval |
| `memories` | `idx_memories_sync (sync_status, local_only)` | Background Moss sync queue scan |
| `memories` | `idx_memories_tier_exp (user_id, tier, expires_at)` | TTL cleanup and preference queries |
| `tasks` | `idx_tasks_state_created (state, created_at DESC)` | Startup interrupted-task recovery & active dashboard |
| `task_steps` | `idx_steps_task_idx (task_id, step_index ASC)` | Ordered step replay and UI timeline rendering |
| `audit_logs` | `idx_audit_created (created_at DESC, event_type)` | Activity History filtering |
| `provider_metrics` | `idx_metrics_provider_created (provider, operation, created_at DESC)` | Benchmark aggregation & fallback auditing |

---

## 5. Migrations & Data Retention

- **Migrations:** Managed via versioned, forward-only SQL migration files (`packages/database/migrations/`), executed transactionally inside `apps/backend` on startup before opening the WebSocket gateway. Automated pre-migration SQLite `.bak` snapshot created prior to applying schema upgrades.
- **Data Retention Defaults (User Configurable in Settings):**
  - `conversations` & `messages`: Retained indefinitely until user deletes or archives.
  - `memories` (Episodic): 90-day default TTL unless pinned.
  - `provider_metrics`: 30-day rolling retention (or exportable JSON/CSV for benchmark analysis).
  - `audit_logs`: 180-day default retention, with one-click export and explicit purge option.
- **Encryption at Rest (`TBD-009`):** Evaluate SQLCipher or Windows EFS/DPAPI key wrapping for SQLite in Milestone 10.
