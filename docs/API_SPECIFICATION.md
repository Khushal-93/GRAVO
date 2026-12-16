# 10. Internal API & Interface Contracts — NEXUS AI

**Status:** Draft Specification  
**Scope:** Electron IPC, Local WebSocket Events, Worker JSON-RPC, and Inference/Memory Adapters

---

## 1. Authentication & Transport Rules

- **Loopback Isolation:** All local HTTP/WebSocket servers bind exclusively to `127.0.0.1`.
- **Per-Session Bearer Token:** Electron Main / `apps/backend` generates a 256-bit cryptographic session secret on launch and passes it to authorized child workers (`voice-worker`, `desktop-worker`, `browser-worker`) via secure stdin/env injection and to the Electron renderer via `contextBridge`.
- **Handshake Validation:** Every WebSocket connection must present `Authorization: Bearer <LOCAL_SESSION_TOKEN>` during upgrade; unauthorized local connections are rejected with `401`.

---

## 2. Standard Error Envelope

All IPC, WebSocket, and worker RPC errors conform to a single typed contract:

```typescript
export type NexusErrorCode =
  | 'UNAUTHORIZED'
  | 'VALIDATION_ERROR'
  | 'POLICY_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_EXPIRED'
  | 'EMERGENCY_STOP_ACTIVE'
  | 'PROVIDER_UNAVAILABLE'
  | 'WORKER_TIMEOUT'
  | 'WORKER_CRASHED'
  | 'VERIFICATION_FAILED'
  | 'INTERNAL_ERROR';

export interface NexusError {
  code: NexusErrorCode;
  message: string;           // Human-safe summary (never contains secrets)
  retryable: boolean;
  correlationId: string;
  details?: Record<string, unknown>;
}
```

---

## 3. Electron IPC Contract (Renderer ↔ Preload ↔ Main)

Exposed via `window.nexus` (`contextIsolation: true`, `nodeIntegration: false`):

```typescript
export interface NexusDesktopBridge {
  getBootstrapConfig(): Promise<{ wsUrl: string; sessionToken: string }>;
  triggerEmergencyStop(source: 'UI_BUTTON' | 'HOTKEY'): Promise<void>;
  resetEmergencyStop(): Promise<void>;
  setSecret(key: 'MOSS_PROJECT_ID' | 'MOSS_PROJECT_KEY' | 'BYOK_KEY', value: string): Promise<void>;
  hasSecret(key: 'MOSS_PROJECT_ID' | 'MOSS_PROJECT_KEY' | 'BYOK_KEY'): Promise<boolean>;
  toggleMuteMicrophone(muted: boolean): Promise<void>;
  openPathInExplorer(safePath: string): Promise<void>;
  onGlobalHotkey(cb: (action: 'PTT_DOWN' | 'PTT_UP' | 'ESTOP') => void): () => void;
}
```

---

## 4. Backend ↔ UI & Voice WebSocket Event Contracts

All real-time events share an envelope:

```typescript
export interface WSEventEnvelope<TType extends string, TPayload> {
  id: string;
  type: TType;
  timestamp: string; // UTC ISO-8601
  correlationId: string;
  payload: TPayload;
}
```

### Key Event Types

| Event Type | Direction | Payload Summary |
|---|---|---|
| `voice.state_changed` | Voice/Backend → UI | `{ state: 'STANDBY' | 'LISTENING' | 'THINKING' | 'SPEAKING' | 'MUTED' | 'ERROR', rmsLevel: number }` |
| `voice.transcript` | Voice → Backend → UI | `{ conversationId: string, text: string, isFinal: boolean }` |
| `voice.interrupted` | Voice → Backend → UI | `{ conversationId: string, messageId: string, spokenCharOffset: number }` |
| `task.updated` | Backend → UI | `{ taskId: string, state: TaskState, steps: TaskStepSummary[] }` |
| `approval.requested` | Backend → UI | `{ approvalId: string, taskId: string, stepId: string, riskTier: 'HIGH' | 'CRITICAL', preview: string, toolName: string, expiresAt: string }` |
| `approval.submitted` | UI → Backend | `{ approvalId: string, decision: 'APPROVED' | 'DENIED', decidedVia: 'UI_CLICK' }` |
| `provider.status` | Backend → UI | `{ activeProvider: 'moss' | 'ollama', mode: 'HYBRID' | 'OFFLINE_FALLBACK' | 'LOCAL_ONLY', lastTtftMs?: number }` |
| `system.emergency_stop` | Any → Backend → All | `{ active: boolean, reason: string }` |

---

## 5. Agent Orchestration & Tool Execution Interfaces

```typescript
export type RiskTier = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface ToolCallProposal {
  stepId: string;
  toolName: string;
  args: Record<string, unknown>;
  expectedOutcome: string;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  riskTier: RiskTier | 'DENIED';
  requiresHumanApproval: boolean;
  canonicalArgsHash: string;
  denialReason?: string;
  approvalRequestId?: string;
}

export interface WorkerExecutionRequest {
  executionId: string;
  toolName: string;
  canonicalArgs: Record<string, unknown>;
  timeoutMs: number;
  approvalToken?: string; // Present when riskTier is HIGH or CRITICAL
}

export interface WorkerExecutionResult {
  executionId: string;
  ok: boolean;
  observedState: Record<string, unknown>;
  untrustedOutput?: string; // Always tagged untrusted before LLM consumption
  error?: NexusError;
  durationMs: number;
}
```

---

## 6. Memory Interface

```typescript
export type MemoryTier = 'PREFERENCE' | 'PROJECT' | 'EPISODIC' | 'KNOWLEDGE';

export interface MemoryQueryRequest {
  queryText: string;
  tiers?: MemoryTier[];
  topK?: number;
  alpha?: number; // Keyword vs semantic blend (Moss QueryOptions.alpha)
  includeLocalOnly?: boolean;
}

export interface MemoryMatch {
  id: string;
  tier: MemoryTier;
  content: string;
  score: number;
  source: 'MOSS_LOCAL_INDEX' | 'SQLITE_FTS' | 'SQLITE_PINNED';
  createdAt: string;
}

export interface IMemoryService {
  query(req: MemoryQueryRequest): Promise<{ matches: MemoryMatch[]; retrievalMs: number }>;
  upsert(entry: { tier: MemoryTier; content: string; localOnly?: boolean; pinned?: boolean }): Promise<string>;
  delete(memoryId: string): Promise<void>;
}
```

---

## 7. Inference Adapter Abstractions (Moss & Ollama)

Both Moss and Ollama implement a unified backend inference interface so the Hybrid Router can stream tokens, invoke tools, and measure `ttftMs` consistently:

```typescript
export interface InferenceMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
}

export interface InferenceRequest {
  model?: string;
  messages: InferenceMessage[];
  mossIndexes?: string[];   // Used by MossAdapter via X-Moss-Indexes / indexes[]
  tools?: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;     // Used for barge-in & E-Stop cancellation
}

export interface InferenceChunk {
  deltaText?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
  done: boolean;
  metrics?: {
    provider: 'moss' | 'ollama';
    modelId: string;
    ttftMs: number;
    totalMs: number;
    retrievalMs?: number;
  };
}

export interface IInferenceAdapter {
  readonly providerName: 'moss' | 'ollama';
  healthCheck(): Promise<{ healthy: boolean; latencyMs: number }>;
  streamChat(req: InferenceRequest): AsyncIterable<InferenceChunk>;
}
```

### Adapter Notes

- **`MossInferenceAdapter`:** Targets `https://inference.moss.dev/v1` (or verified `@moss-dev/moss` / `@moss-js/moss` SDK `TBD-001`), attaches `Authorization: Bearer ${projectId}:${projectKey}` and optional `X-Moss-Indexes` header, defaults to `moss/fastlane-1`.
- **`OllamaInferenceAdapter`:** Targets `http://127.0.0.1:11434/api/chat` (or OpenAI-compatible `/v1/chat/completions`), streams NDJSON/SSE chunks, and aborts cleanly via `AbortSignal` on barge-in.
