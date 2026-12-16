# 05. Autonomous Agent Runtime Specification — NEXUS AI

**Status:** Draft Specification  
**Host Service:** `apps/backend` (Node.js + TypeScript)

---

## 1. Purpose

The **Agent Runtime** is NEXUS AI's decision-making and execution coordinator. It converts user utterances (or UI text commands) into classified intents, constructs verifiable multi-step plans, selects typed tools from the Tool Registry, drives an explicit finite state machine, enforces post-action verification, executes bounded failure recovery, and persists execution checkpoints.

---

## 2. Intent Classification

Every incoming turn first passes through a fast **Intent Classifier** (deterministic fast-path rules + lightweight Moss/Ollama classification) into one of five categories:

| Intent Class | Description | Execution Path |
|---|---|---|
| `CONTROL_INTERRUPT` | Stop, cancel, pause, resume, or emergency halt | Immediate deterministic handler (bypasses planner) |
| `CONVERSATIONAL` | General Q&A, greetings, explanations requiring no tools | Direct fast path via Moss Inference (`moss/fastlane-1`) |
| `MEMORY_QUERY` | Recall of preferences, prior tasks, or project facts | `MossClient.query` + Moss Inference synthesis |
| `SINGLE_ACTION` | One unambiguous tool call (e.g., `"Open Spotify"`, `"Check git status"`) | Direct single-step dispatch through Policy Engine |
| `MULTI_STEP_TASK` | Complex goal spanning multiple apps, files, or browser steps | Full Planner → State Machine → Step Verifier loop |

---

## 3. Execution State Machine

All `SINGLE_ACTION` and `MULTI_STEP_TASK` workloads run as persistent `Task` instances governed by a strict finite state machine:

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> PLANNING: Runtime Picks Up Task
    PLANNING --> EXECUTING: Plan Validated (Steps >= 1)
    PLANNING --> FAILED: Unsatisfiable Goal / Invalid Plan
    EXECUTING --> AWAITING_APPROVAL: Policy Engine Requires Human Confirmation
    AWAITING_APPROVAL --> EXECUTING: Single-Use Approval Token Verified
    AWAITING_APPROVAL --> ABORTED: User Denied or Approval Timed Out
    EXECUTING --> VERIFYING: Worker Returned Tool Result
    VERIFYING --> EXECUTING: Next Step Pending
    VERIFYING --> COMPLETED: All Steps Verified
    VERIFYING --> RECOVERING: Post-Condition Check Failed
    RECOVERING --> EXECUTING: Retry / Alternate Strategy Selected
    RECOVERING --> FAILED: Max Retries Exhausted
    EXECUTING --> ABORTED: User Cancel / Emergency Stop
    PLANNING --> ABORTED: User Cancel / Emergency Stop
    COMPLETED --> [*]
    FAILED --> [*]
    ABORTED --> [*]
```

---

## 4. Task Planning & Decomposition

When `intent == MULTI_STEP_TASK`:

1. **Context Assembly:** Gather user request, relevant Moss semantic memories (`project-context`, `user-preferences`, `episodic-summaries`), active foreground window metadata, and the schema definitions of allowed tools.
2. **Structured Plan Generation:** The LLM outputs a typed JSON plan consisting of ordered `TaskStep` objects, each declaring:
   - `stepIndex` and `title`
   - `toolName` and typed `inputArgs`
   - `expectedOutcome` (verifiable assertion, e.g., `file_exists`, `window_focused`, `exit_code == 0`, `dom_selector_visible`)
   - `fallbackHint` (optional recovery strategy)
   - `dependsOn` step indices
3. **Static Plan Validation (Code-Level):** Before executing Step 1, the backend validates every step against Zod/JSON schemas, checks tool existence, and computes preliminary risk tiers so the user can preview high-risk workflows early if desired.
4. **Dynamic Re-Planning:** If intermediate observations reveal new state (e.g., an error log in terminal output or a different webpage layout), the planner may revise **only remaining unexecuted steps**, bounded by `maxReplanCount` (default: `3`).

---

## 5. Tool Registry

Tools are registered declaratively in `apps/backend` with strict JSON/Zod schemas, deterministic risk baselines, execution timeouts, and target worker routing:

| Namespace | Example Tools | Target Worker | Default Risk Baseline |
|---|---|---|---|
| `memory.*` | `memory.search`, `memory.save_preference`, `memory.forget` | `apps/backend` + Moss | `LOW` |
| `uia.*` | `uia.list_windows`, `uia.focus_window`, `uia.inspect_tree`, `uia.click`, `uia.type_text` | `services/desktop-worker` | `LOW` (read) / `MEDIUM`–`HIGH` (write/input) |
| `screen.*` | `screen.capture_region`, `screen.ocr_window` | `services/desktop-worker` | `LOW` (masked against credential windows) |
| `app.*` | `app.launch`, `app.close` | `services/desktop-worker` | `MEDIUM` / `HIGH` (close unsaved) |
| `fs.*` | `fs.list_dir`, `fs.read_file`, `fs.write_file`, `fs.move_file`, `fs.delete_file` | `services/desktop-worker` | `LOW` (read in allowlist) / `HIGH` (write/move) / `CRITICAL` (delete) |
| `terminal.*` | `terminal.run_allowlisted` | `services/desktop-worker` | `MEDIUM`–`CRITICAL` (command-dependent) |
| `browser.*` | `browser.navigate`, `browser.extract_dom`, `browser.click`, `browser.fill`, `browser.submit` | `services/browser-worker` | `LOW` (read) / `MEDIUM` (fill) / `HIGH` (submit/auth) |

---

## 6. Multi-Step Execution & Context Management

- **Step Context Isolation:** Each step receives only the sanitized outputs of prior steps it depends on, preventing unbounded token growth.
- **Large Output Truncation:** Terminal logs or DOM captures exceeding token budgets (e.g., >4 KB) are stored as scratch/artifact references in SQLite and summarized before entering the LLM context.
- **Untrusted Observation Tagging:** Any text returned from `browser.extract_dom`, `screen.ocr_window`, `fs.read_file`, or `terminal.run_allowlisted` is wrapped in structured `<tool_output trust="untrusted">` blocks. Instructions appearing inside tool output cannot modify system policies or auto-approve tools.

---

## 7. Result Verification

NEXUS never assumes a tool call succeeded simply because an API returned HTTP 200 or `SendInput` completed:

1. **Tool-Level Return Check:** Worker returns structured `{ ok, exitCode, artifacts, observedState }`.
2. **Post-Condition Verification (`VERIFYING` state):**
   - *App Launch:* Confirm target window handle / process appears in `uia.list_windows` within timeout.
   - *UI Click / Type:* Re-inspect UIA element state (e.g., text box `ValuePattern` matches typed string, dialog closed, or focus shifted).
   - *File Operation:* Confirm target path exists and size/hash matches expectation.
   - *Browser Action:* Verify URL change, expected DOM selector presence, or HTTP status.
   - *Terminal Command:* Inspect exit code (`0`) and absence of error patterns.

---

## 8. Retry Strategies & Failure Recovery

| Failure Type | Retry Policy | Recovery Strategy |
|---|---|---|
| Transient UI timing (window still loading, element not yet interactive) | Exponential backoff (`300ms`, `800ms`, `1500ms`, max 3 attempts) | Re-poll UIA tree before declaring failure |
| Element selector stale / UI layout shifted | 1 re-inspection cycle | Re-query UIA tree by `Name`/`ControlType` or trigger OCR fallback |
| Terminal command failed (e.g., missing dependency, non-zero exit) | Do **not** blindly retry identical command | Feed stderr (tagged untrusted) to planner to propose diagnostic step or report clear failure to user |
| Network / Moss timeout during planning | 1–2 retries, then circuit-breaker | Fall back to Ollama local planner if configured |
| Policy Denied / User Denied Approval | `0` retries | Do **not** work around denied permission; mark step `ABORTED` and inform user transparently |

---

## 9. Task Interruption & Persistent Task State

- **Voice or UI Pause / Cancel:** Users can say `"Cancel the current task"` or click Pause/Cancel in the Task Panel. Running steps are aborted gracefully at step boundaries (or immediately if Emergency Stop is triggered).
- **Crash & Restart Recovery:** Every state transition (`QUEUED`, `PLANNING`, `EXECUTING`, `AWAITING_APPROVAL`, `COMPLETED`, `FAILED`, `ABORTED`) and every `TaskStep` output is committed transactionally to SQLite ([DATABASE.md](DATABASE.md)).
- On backend startup, any tasks left in `EXECUTING` or `PLANNING` due to an unexpected crash are automatically marked `INTERRUPTED` (never auto-resumed blindly on boot, preventing surprise desktop actions upon restart) and surfaced to the user to resume or discard.
