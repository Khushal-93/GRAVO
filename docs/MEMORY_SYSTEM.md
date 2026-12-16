# 07. Memory Engineering Specification — NEXUS AI

**Status:** Draft Specification  
**Primary Stores:** SQLite / PostgreSQL (Canonical Structured Store) + Moss (`MossClient` Local-First Semantic Indexes)

---

## 1. Memory Architecture Overview

NEXUS AI models human-like assistant recall across four distinct memory layers, balancing speed (`<10ms` local Moss retrieval target), precision, privacy, and bounded context size:

| Memory Tier | Lifespan | Storage Backing | Retrieval Mechanism | Example Content |
|---|---|---|---|---|
| **Short-Term (Working)** | Active session / turn | Backend RAM + active `messages` rows | Direct context window injection | Last 10 turns, currently open project, active task step |
| **User Preferences** | Persistent until updated/deleted | SQLite `memories` + Moss `nexus-user-prefs-{id}` | Deterministic injection + Moss query | Preferred editor (`VS Code`), workspace root, concise voice style |
| **Project Context** | Persistent per project | SQLite `memories` + Moss `nexus-projects-{id}` | Hybrid search (`alpha=0.6`) | Repo paths, tech stack, build commands, architectural notes |
| **Episodic Memory** | Long-term (with TTL/archival) | SQLite `tasks` + distilled summaries in Moss `nexus-episodes-{id}` | Semantic + recency ranking (`alpha=0.8`) | *"Yesterday we fixed the SQLite lock by enabling WAL mode"* |

---

## 2. Short-Term Memory

- Maintains a bounded ring buffer of the active conversation (`maxTurns = 12` or token budget cap).
- Tracks **session anchors**: active workspace directory, recently referenced file paths, active Playwright tab URL, and truncated speech offset if the user interrupted NEXUS mid-sentence.
- When a conversation grows long, older turns are compressed into a rolling **Session Summary** stored on the `conversations` record so context does not overflow `moss/fastlane-1` or Ollama context windows.

---

## 3. Long-Term Semantic Memory & Moss Integration

Long-term memories are authored as concise, atomic, provenance-tagged facts rather than raw chat dumps:

1. **Extraction (Post-Turn / Post-Task):** A background summarization pass inspects completed turns or tasks for durable facts (e.g., *"User prefers pnpm over npm"*, *"Project MY AI docs live in OneDrive/Desktop/MY AI"*).
2. **Deduplication & Conflict Resolution:** Before inserting a new memory, NEXUS queries the target Moss index (`top_k=3`). If a semantically equivalent or contradictory preference exists (e.g., user changed preferred browser from Chrome to Edge), the old memory row is marked `superseded_by` in SQLite and replaced in the Moss index.
3. **Local-First Retrieval (`MossClient`):** Indexes are synced from Moss Cloud and loaded into memory (`load_index` / `loadIndex`), allowing sub-10ms local retrieval during live voice turns (`QueryOptions(top_k=5, alpha=...)`).
4. **Offline Fallback:** If a Moss index is unavailable or offline changes have not synced yet, `MemoryManager` queries SQLite FTS5 (`memories_fts`) seamlessly.

---

## 4. Episodic Memory

Every completed, failed, or aborted multi-step task generates a structured **Episode Summary**:

- **Stored Fields:** User goal, key tools used, outcome (`COMPLETED`/`FAILED`), root cause (if failed), key artifact paths, and timestamp.
- **Value:** Enables continuity across days (e.g., *"Retry the invoice organization task from Tuesday"* or *"What error blocked the backend build last week?"*) without bloating prompts with raw stdout logs.

---

## 5. User Preferences & Project Context

- **User Preferences:** Explicitly editable in the **Memory Viewer** UI (`Settings` / `Memory` tab). Examples: spoken verbosity (`concise` vs. `detailed`), default code editor, confirmation thresholds for low-risk scratch directories, and wake-word sensitivity.
- **Project Context:** Scoped to a workspace root path. When the user says *"Work on my Nexus project"*, NEXUS retrieves the registered `project_root`, preferred test command, and recent decisions associated with that project.

---

## 6. Memory Retrieval & Ranking

```mermaid
flowchart LR
    Query["User Utterance + Active Project"] --> Parallel{"Parallel Lookup"}
    Parallel -->|"1. Sub-10ms Local"| Moss["MossClient.query()\n(prefs, projects, episodes)"]
    Parallel -->|"2. Exact SQL"| SQL["SQLite Exact Keys\n(pinned prefs & active session)"]
    Moss --> Rank["Score & Deduplicate\n(Similarity * Recency * Pinned Boost)"]
    SQL --> Rank
    Rank --> Filter["Policy & Trust Filter\n(Strip expired / untrusted injections)"]
    Filter --> Budget["Token Budget Cap (~1,200 tokens)"]
    Budget --> Prompt["Inject into Inference Context"]
```

- **Pinned Memories:** User-pinned preferences bypass semantic cutoff and are always available (bounded to max 15 pinned items).
- **Scoring:** Combines Moss hybrid relevance score with exponential time-decay for episodic memories so stale episodes from months ago do not override yesterday's active work.

---

## 7. Memory Updates, Expiration & Privacy

- **Updates & Deletion:** Users can view, edit, pin, export, or delete any stored memory in the UI Memory Viewer or by voice (*"Forget my previous workspace path"*). Deletions remove the row from SQLite and queue deletion from the corresponding Moss index (`TBD-011` verify exact SDK delete call).
- **Expiration (TTL):**
  - Ephemeral session notes: expire after 24–72 hours.
  - Episodic task summaries: default 90-day retention (configurable in Settings).
  - User preferences & pinned knowledge: no auto-expiration until modified or deleted.
- **Privacy & Secret Exclusion (Mandatory):**
  - A deterministic **Secret Scrubber** runs before any memory is persisted or synced to Moss Cloud, blocking API keys, bearer tokens, passwords, SSNs, credit card patterns, and `.env` file contents.
  - Memories marked `local_only = true` are stored exclusively in SQLite and **never synced** to Moss Cloud.
  - **Memory Poisoning Defense:** Untrusted web/screen text cannot directly write `user_preference` or `instruction` memories; only user-originated statements or verified task summaries pass the memory writer.

---

## 8. Memory Evaluation

Memory quality is evaluated continuously using a curated regression dataset in Milestone 6 and Milestone 12 ([TESTING_STRATEGY.md](TESTING_STRATEGY.md)):

- **Retrieval Precision@K & Recall@K:** Accuracy of retrieving the right project/preference within `top_k=5`.
- **Conflict Resolution Accuracy:** Confirming updated preferences supersede outdated ones.
- **Secret Leak Rate:** `0` secrets persisted in test suites containing synthetic API keys/passwords.
- **Query Latency:** `p50` and `p95` `MossClient.query` latency recorded in [BENCHMARKS.md](BENCHMARKS.md).
