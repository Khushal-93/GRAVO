# 16. Contributing & Engineering Standards — NEXUS AI

**Status:** Draft Standards  
**Scope:** All contributors working in TypeScript, Python, and Engineering Documentation.

---

## 1. Git Workflow & Branch Naming

- **Main Branch:** `main` — always green, protected by lint, typecheck, and test gates.
- **Integration / Feature Branches:** Branch directly from `main`:
  - `feat/<milestone-or-topic>` (e.g., `feat/m4-moss-adapter`)
  - `fix/<issue-slug>` (e.g., `fix/uia-dpi-scaling`)
  - `docs/<topic>` (e.g., `docs/update-benchmarks`)
  - `sec/<topic>` (e.g., `sec/path-canonicalization`)
- Keep PRs focused on one milestone task or bug fix; avoid bundling unrelated refactors.

---

## 2. Conventional Commits

All commits must follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<scope>): <imperative summary>
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `build`, `ci`, `chore`, `security`
- **Scopes:** `desktop`, `backend`, `voice`, `moss`, `agent`, `pc-worker`, `browser`, `memory`, `security`, `db`, `ui`, `docs`
- **Examples:**
  - `feat(moss): implement MossInference streaming adapter and TTFT telemetry`
  - `security(pc-worker): enforce realpath canonicalization on file operations`
  - `docs(benchmarks): record Milestone 12 p50/p95 measurements`

---

## 3. Pull Request Guidelines & Code Review Checklist

Every PR must include:
1. Summary of changes and linked milestone/issue.
2. Verification evidence (exact commands run and observed pass/fail output—never fabricate results).
3. Updated documentation if interfaces, schemas, or ADRs changed.

### Reviewer Checklist

- [ ] No AI prompt is treated as a security boundary; restrictions enforced in code.
- [ ] `HIGH`/`CRITICAL` tool paths require valid single-use UI approval tokens.
- [ ] No hardcoded secrets, API keys, or unredacted sensitive logs.
- [ ] All Moss API/SDK usages match verified SDK signatures (no guessed endpoints).
- [ ] Untrusted outputs (web DOM, OCR, file reads, terminal stdout) are tagged untrusted.
- [ ] Shared types updated in `packages/shared-types` rather than duplicated.
- [ ] Unit/integration tests cover new logic and failure paths.

---

## 4. Coding Standards

### TypeScript (`apps/desktop`, `apps/backend`, `services/browser-worker`, `packages/*`)

- Strict compiler options: `"strict": true`, `"noUncheckedIndexedAccess": true`, `"exactOptionalPropertyTypes": true`.
- Validate all external/IPC/WebSocket/LLM JSON inputs at runtime using **Zod** schemas.
- Never use `any` without a justified comment; prefer discriminated unions for state machines and WS events.
- Formatter & Linter: **ESLint + Prettier** enforced via Turborepo (`pnpm lint`, `pnpm typecheck`).
- Always pass `AbortSignal` into async inference/HTTP calls to support barge-in and Emergency Stop cancellation.

### Python (`services/voice-worker`, `services/desktop-worker`)

- Target Python 3.11+ with full type annotations checked by `pyright` or `mypy`.
- Linter & Formatter: **Ruff** (`ruff check`, `ruff format`).
- Use `asyncio` cleanly for LiveKit and RPC I/O; offload blocking Win32/UIA/OCR calls to bounded thread executors so heartbeats never stall.
- Never use `subprocess(..., shell=True)` for user- or LLM-influenced commands.
- Always wrap `SendInput` / modifier key actions in `try ... finally` blocks that release `Ctrl`, `Alt`, `Shift`, and `Win`.

---

## 5. Documentation & Testing Requirements

- **Docs Sync Rule:** Any PR modifying database tables, IPC/WS contracts, risk tiers, or Moss routing must update the corresponding `docs/*.md` file in the same PR.
- **No Unverified Claims:** Mark unconfirmed external specs `TBD` and never report target performance numbers as measured results.
- **Test Gate:** All PRs must pass `pnpm test` (unit + integration), `pnpm typecheck`, and Python `pytest` + `ruff` checks before merge.
