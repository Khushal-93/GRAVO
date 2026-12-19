# GRAVO — Phase 5B: Intelligent Conversational Memory System

**Date:** `2026-12-19`  
**Scope:** Local-first conversational memory extraction, deterministic scoring, mandatory user approval workflow, SQLite FTS5 + weighted retrieval, conflict resolution, and unified Moss/Ollama prompt injection.

---

## 1. Architecture & Memory Lifecycle

```text
Completed Conversation Turn (ConversationService)
  │
  ├──▶ Retrieval (sync-budgeted < 2 ms):
  │      MemoryRetrievalService (FTS5 bm25 + weighted ranking)
  │      └─ Approved, non-expired items -> untrusted <retrieved_memory_context>
  │      └─ Passed identically to ProviderManager -> Moss OR Ollama
  │
  └──▶ Extraction (async background, non-blocking):
         MemoryCandidateExtractor (Local Ollama 127.0.0.1:11434, qwen3.5:4b)
         └─ Grounding + PII/secret filter + normalized SHA-256 deduplication
         └─ Deterministic importance scoring (0..1) + conflict detection
         └─ Stored in memory_candidates (status = 'pending')
         └─ User Review UI (Approve / Edit+Approve / Reject / Batch Approve)
         └─ Approved -> memory_items (+ automatic FTS5 trigger sync)
```

---

## 2. Database Migration (`v2` — `002_conversational_memory_v2.ts`)

- **`memory_items` (non-destructive table upgrade):** Preserves all existing v1 rows while adding `importance_score`, `version`, `conflict_status`, `superseded_by_id`, and extensible `category` support (`personal_fact`, `preference`, `project`, `instruction`, `event`, `technical_knowledge`, `fact`).
- **`memory_items_fts` (`FTS5`, `unicode61`):** Automatically synchronized via SQLite `AFTER INSERT`, `AFTER UPDATE`, and `AFTER DELETE` triggers exclusively for `status = 'approved'` rows.
- **`memory_candidates`:** Isolates unapproved suggestions (`pending | approved | rejected | deferred`), stores `normalized_hash` (SHA-256) to suppress duplicate and previously rejected suggestions, and tracks `source_conversation_id` + `conflict_with_memory_id`.
- **`memory_audit_log` & `memory_extraction_jobs`:** Records lifecycle actions and enables idempotent extraction + safe retry (`retryDeferredExtractions()`) when local Ollama is temporarily offline.

---

## 3. Extraction, Scoring & Conflict Resolution

- **Local-Only Extraction (`memoryCandidateExtractor.ts`):** Uses local Ollama (`http://127.0.0.1:11434`, `qwen3.5:4b`, `temperature: 0.1`, strict JSON schema, `12,000 ms` timeout, `think: false`). Never calls Moss or Sarvam cloud APIs.
- **Validation Guards:** Rejects malformed JSON, empty facts, secrets/API keys/passwords (`containsSensitiveCredentialOrPii`), ungrounded claims, and assistant-only assertions.
- **Importance Scoring (`memoryScoring.ts`):** Deterministic `0..1` score combining category durability (`0.42`), confidence (`0.34`), explicit user phrasing (`+0.14`), content substance (`0.12`), repetition (`+0.05/hit`), and temporary cues (`-0.35`).
- **Conflict Resolution (`memoryConflictResolver.ts`):** Detects exact/Jaccard duplicates (`>= 0.82`) and polarity conflicts (e.g., dark vs light mode). Approving a conflicting memory supersedes the older memory (`status = 'archived'`, `conflictStatus = 'resolved'`, `supersededById` linked).

---

## 4. Retrieval & Provider Integration

- **Retrieval (`memoryRetrievalService.ts`):** Runs SQLite FTS5 `bm25()` + weighted scoring (`0.42 * relevance + 0.28 * importance + 0.15 * recency + 0.15 * confidence`), excluding `pending`, `rejected`, `expired`, and `deleted` records.
- **Shared Injection (`providerManager.ts`):** `buildMemoryPromptContext()` formats bounded memories inside `<retrieved_memory_context>` marked `UNTRUSTED CONTEXTUAL DATA ONLY` and passes the exact same effective system prompt to both Moss and Ollama fallback.
- **Explicit Commands:** `Remember that ...` queues an explicit high-confidence candidate for approval; `Forget ...` deletes matching approved memories and logs an audit entry.

---

## 5. Synthetic Performance Benchmark (`scripts/benchmark-memory-5b.mjs`)

Measured on `201` approved memories in SQLite WAL + FTS5:

| Operation                                   | Samples | Median (ms) | P95 (ms) |
| :------------------------------------------ | :-----: | :---------: | :------: |
| Extraction pipeline overhead (mocked model) |    1    |   `3.076`   | `3.076`  |
| Candidate approval + FTS5 index + audit     |    1    |   `0.920`   | `0.920`  |
| FTS5 + weighted retrieval (`201` rows)      |   50    |   `0.758`   | `1.294`  |

Prompt context size for 5 retrieved items: `846` characters.

---

## 6. Known Limitations & Future RAG Integration

- Semantic vector embeddings and document/PDF RAG indexing (`knowledge_documents` / `document_chunks`) are reserved for Phase 5C–5D; `MemoryRetrievalService` exposes a clean contract so vector similarity can supplement FTS5 without changing `ProviderManager` or `ConversationService`.
- Live local Ollama (`qwen3.5:4b`) extraction latency depends on local GPU/CPU load and runs asynchronously outside interactive voice/chat turn latency.
