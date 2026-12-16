# 14. Performance Engineering & Benchmarks — NEXUS AI

**Status:** Specification & Measurement Protocol  
**Important Rule:** **All measured columns below are currently `Not Yet Measured`.** Design targets are engineering goals, never empirical claims. Measured results will only be recorded after executing the Milestone 12 benchmark harness on documented hardware.

---

## 1. Benchmark Methodology

### Hardware & Environment Disclosure Template

Every recorded benchmark run must log the exact test environment:
- **OS & Build:** Windows 11 version/build
- **CPU / RAM / GPU:** Processor, system RAM, GPU VRAM (critical for Ollama and local Whisper/Piper)
- **Network Profile:** Wired/Wi-Fi RTT to `inference.moss.dev` (plus offline mode runs)
- **Dataset / Load:** Loaded Moss index size (document count), active conversation turn depth, concurrent browser/desktop workers
- **Sample Size:** Minimum `N = 20` warm iterations per metric after 3 warmup runs; report **p50 (median)**, **p95**, and **error/fallback rate**.

### Timestamp Instrumentation Points

Latency is computed from monotonic high-resolution clocks (`performance.now()` in Node.js, `time.perf_counter()` in Python) and persisted in `provider_metrics` and task telemetry:

1. `t_eos`: End-of-speech timestamp emitted by Voice Turn Detector.
2. `t_ret_start` / `t_ret_end`: `MossClient.query()` start and return (`retrieval_ms`).
3. `t_inf_start` / `t_inf_first_token` / `t_inf_end`: Inference request start, first token delta (`ttft_ms`), and stream end.
4. `t_tts_first_audio`: First decoded PCM audio chunk queued to Windows audio output (`ttfr_ms = t_tts_first_audio - t_eos`).
5. `t_task_start` / `t_task_end`: Multi-step task creation to final verified `COMPLETED` state.

---

## 2. Targets vs. Measured Results

| Metric | Definition | Design Target (Unverified Goal) | Measured p50 | Measured p95 | Environment / Notes |
|---|---|---|---|---|---|
| **Moss Local Retrieval Latency** | `MossClient.query()` in-process lookup on loaded index | `< 10 ms` | *Not Yet Measured* | *Not Yet Measured* | Target aligned with Moss local-first index claim; verify with 100–5,000 docs |
| **Moss Inference TTFT** | `t_inf_first_token - t_inf_start` on `moss/fastlane-1` | `< 250 ms` | *Not Yet Measured* | *Not Yet Measured* | Depends on network RTT + Moss Cloud load |
| **Ollama Local TTFT (Fallback)** | `t_inf_first_token - t_inf_start` on local model (`TBD-007`) | `< 600 ms` (warm GPU) | *Not Yet Measured* | *Not Yet Measured* | Hardware dependent |
| **Speech Recognition Finalization** | `t_eos` to final STT transcript ready | `< 300 ms` | *Not Yet Measured* | *Not Yet Measured* | Compare cloud STT vs. local `faster-whisper` |
| **Time to First Spoken Response (TTFR)** | `t_tts_first_audio - t_eos` for conversational turns | `< 700 ms` | *Not Yet Measured* | *Not Yet Measured* | End-to-end voice responsiveness metric |
| **Barge-In Cancellation Latency** | User speech onset to audio playback flush | `< 150 ms` | *Not Yet Measured* | *Not Yet Measured* | Local ring-buffer flush |
| **Task Planning Latency** | Request receipt to validated JSON multi-step plan | `< 1,200 ms` | *Not Yet Measured* | *Not Yet Measured* | Excludes human approval wait time |
| **Single UIA Tool Execution Latency** | Dispatch to verified UIA click/inspect return | `< 350 ms` | *Not Yet Measured* | *Not Yet Measured* | App-dependent |
| **Single Browser Tool Execution** | Playwright navigate/extract on local/fast page | `< 1,500 ms` | *Not Yet Measured* | *Not Yet Measured* | Excludes slow external site loads |
| **E2E Multi-Step Task Completion** | 3-step cross-worker task (excluding approval pause) | `< 10 s` | *Not Yet Measured* | *Not Yet Measured* | Benchmark standardized fixture suite |

---

## 3. Reliability & Quality Metrics

| Metric | Definition | Target | Measured |
|---|---|---|---|
| **Task Success Rate** | `%` of standardized E2E benchmark tasks reaching verified `COMPLETED` | `>= 90%` (controlled suite) | *Not Yet Measured* |
| **Failure Recovery Rate** | `%` of injected transient step failures recovered within `maxRetries` | `>= 80%` | *Not Yet Measured* |
| **Memory Retrieval Recall@5** | `%` of benchmark recall queries returning expected fact in top 5 | `>= 90%` | *Not Yet Measured* |
| **Unauthorized Action Rate** | `HIGH`/`CRITICAL` tool calls executed without valid user token | `0%` (strict invariant) | *Not Yet Measured* |
| **Idle Memory Footprint** | Electron + Backend + Voice + Idle Workers RAM usage | `< 600 MB` | *Not Yet Measured* |

---

## 4. Benchmark Automation Harness (Planned Milestone 12)

A reproducible script (`scripts/benchmark` — to be built in Milestone 12) will:
1. Seed deterministic Moss and SQLite fixtures.
2. Execute 20 conversational, retrieval, and multi-step automation runs.
3. Export raw `provider_metrics` and task durations to JSON/CSV under `artifacts/benchmarks/`.
4. Generate a summary Markdown report updating the "Measured" columns above with exact commit hash, date, and hardware profile.
