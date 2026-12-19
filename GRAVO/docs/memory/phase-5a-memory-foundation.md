# GRAVO — Phase 5A: Memory Foundation & Persistent Storage

**Date:** `2026-12-19`  
**Scope:** Local-first SQLite persistent storage foundation for conversations, messages, personal memory items, and future RAG knowledge documents.

---

## 1. Architecture Overview

- **Process Ownership:** Electron Main exclusively owns SQLite connections, migrations, and repositories (`src/main/database/`). The renderer and preload never touch SQLite, filesystem paths, or raw SQL.
- **SQLite Driver:** Node.js built-in **`node:sqlite` (`DatabaseSync`, `StatementSync`)**, bundled directly inside Electron 44's embedded Node (`24.23.0`) and host Node (`v22.17.1`), with full TypeScript types via `@types/node`. Zero external `.node` native rebuilds are required (`electron-builder.yml` keeps `npmRebuild: false`).
- **Database Location:** Resolved at runtime via `app.getPath('userData')` -> `<userData>/data/gravo.db` (outside the Git-tracked source tree; WAL sidecars `-wal`/`-shm` managed by SQLite).

```text
Renderer (React / gravoClient)
  │  Typed IPC channels only (no SQL, no DB paths)
  ▼
Preload (frozen window.gravo.conversations)
  │  senderFrame validation + runtime payload validators
  ▼
Main (ipcRouter -> ConversationService -> DatabaseManager)
  │  Parameterized prepared statements + ACID transactions
  ▼
<userData>/data/gravo.db (WAL + foreign_keys=ON + busy_timeout=5000)
```

---

## 2. Database Schema (`v1` — `001_initial_schema.ts`)

1. **`schema_migrations`:** Tracks applied migration `version` (PK), `name`, and `applied_at`.
2. **`conversations`:** `id` (PK), `title`, `created_at`, `updated_at`, `archived_at` (nullable), `metadata_json` (nullable). Indexed on `updated_at DESC` and `archived_at`.
3. **`messages`:** `id` (PK), `conversation_id` (FK -> `conversations.id ON DELETE CASCADE`), `role` (`user | assistant | system | tool`), `content`, `created_at`, `sequence_number`, `metadata_json`. Unique index on `(conversation_id, sequence_number)`.
4. **`memory_items`:** `id` (PK), `category` (`preference | project | fact | instruction | event`), `content`, `source_conversation_id` (FK -> `conversations.id ON DELETE SET NULL`), `confidence` (`0.0..1.0`), `created_at`, `updated_at`, `last_accessed_at`, `expires_at`, `status` (`pending | approved | archived | expired | deleted`), `metadata_json`. Indexed on `(status, category)` and `expires_at`.
5. **`knowledge_documents`:** `id` (PK), `filename`, `document_type`, `source_ref`, `content_hash` (unique index for duplicate detection), `file_size` (`>= 0`), `status` (`pending | indexed | reindexing | failed | deleted`), `created_at`, `updated_at`, `metadata_json`.
6. **`document_chunks`:** `id` (PK), `document_id` (FK -> `knowledge_documents.id ON DELETE CASCADE`), `chunk_index` (`>= 0`), `content`, `token_count`, `metadata_json`. Unique index on `(document_id, chunk_index)`.

---

## 3. Lifecycle & Migration Safety

- `openDatabaseConnection` creates the data directory (`0o700`), enables `PRAGMA foreign_keys = ON`, configures `WAL` mode (`synchronous = NORMAL`, `busy_timeout = 5000`, `temp_store = MEMORY`), and applies `0o600` file permissions where supported.
- `runDatabaseMigrations` sorts migrations strictly monotonically, executes each unapplied migration inside an atomic `BEGIN IMMEDIATE ... COMMIT` transaction, rolls back cleanly on failure, and **never** deletes or resets an existing user database.
- `src/main/index.ts` initializes `DatabaseManager` before window creation and closes it cleanly on `before-quit` and `window-all-closed`.

---

## 4. Repository & IPC Interfaces

- **Main-Process Repositories:** `conversationRepository.ts`, `messageRepository.ts`, `memoryRepository.ts`, `documentRepository.ts`, `documentChunkRepository.ts` — all expose async typed `Promise` interfaces backed by parameterized prepared statements (`?`).
- **Conversation Integration:** `ConversationService.sendPrompt()` preserves existing Moss-first / Ollama-fallback routing (`ProviderManager`) and persists the user + assistant message pair atomically via `messages.appendBatch()`. Write failures return an explicit error and never falsely claim persistence.
- **Typed IPC Operations:**
  - `gravo:conversations:create`
  - `gravo:conversations:list` (`includeArchived`, `limit` `1..200`, `offset` `0..100000`)
  - `gravo:conversations:get`
  - `gravo:conversations:get-messages` (`limit` `1..200`, `offset` `0..100000`)
  - `gravo:conversations:rename`
  - `gravo:conversations:archive`
  - `gravo:conversations:delete`

---

## 5. Privacy & Security Guarantees

- Local-only SQLite storage; zero cloud sync or automatic transcript upload.
- No secrets, API keys, raw microphone audio, or PCM buffers stored in SQLite.
- No automatic personal memory extraction in Phase 5A.
- `AppLogger` redacts `prompt`, `text`, `content`, `body`, `transcript`, `audio`, and credentials from logs.
- Zero generic SQL execution IPC channels; all IPC payloads undergo `senderFrame` + strict runtime schema validation (`validators.ts`).

---

## 6. Synthetic Performance Benchmark (`scripts/benchmark-memory-5a.mjs`)

Workload: 50 conversations, 100 single inserts + 500 batched inserts (`600` messages total), final DB size: `323,584` bytes (~316 KB).

| Operation                                | Sample Count | Median Latency (ms) | P95 Latency (ms) |
| :--------------------------------------- | :----------: | :-----------------: | :--------------: |
| Database initialization (`5` fresh DBs)  |      5       |       `8.370`       |     `9.916`      |
| Conversation creation                    |      50      |       `0.058`       |     `0.177`      |
| Single message persistence               |     100      |       `0.062`       |     `0.169`      |
| Batch message persistence (`20` rows/tx) |      25      |       `0.447`       |     `1.020`      |
| Conversation list retrieval              |      50      |       `0.094`       |     `0.172`      |
| Paginated message retrieval (`50` rows)  |      50      |       `0.104`       |     `0.263`      |

_Sub-millisecond per-turn SQLite persistence introduces negligible overhead relative to LLM inference latency and never blocks audio capture, VAD, STT, TTS, or barge-in._

---

## 7. Future RAG & Memory Strategy (Phase 5B–5D)

- **Phase 5B (Memory Lifecycle & Context Injection):** Build user-approved memory review UI and bounded context-window injection over `memory_items` without altering DB schema.
- **Phase 5C–5D (Document Ingestion & Vector/Hybrid Retrieval):** Populate `knowledge_documents` + `document_chunks` using SHA-256 deduplication and attach an embedding/FTS index keyed cleanly by `document_chunks.id` without breaking existing foreign keys or conversation history.
- **Known Limitations:** `ConfigService` UI flags (`reducedMotion`, `compactSidebar`, `showSystemVersions`) and transient `saveDraft` records remain in-memory until UI settings/history views migrate to persisted conversations.
