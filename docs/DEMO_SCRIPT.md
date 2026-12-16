# 17. Hackathon Presentation & Live Demo Script — NEXUS AI

**Status:** Presentation Plan (Aligned Strictly with Planned MVP Scope)  
**Target Duration:** ~5 minutes (3 min product/demo + 2 min architecture, Moss & benchmarks)

> **Presenter Rule:** Demonstrate only implemented and verified MVP capabilities. Present only genuinely measured benchmarks recorded in [BENCHMARKS.md](BENCHMARKS.md) at the time of the hackathon; never quote unverified or fabricated numbers as measured results.

---

## 1. Opening Hook & Problem Statement (~35 seconds)

- **Hook:** *"Today's AI assistants live inside a text box. Every time you want help, you copy context into a chat window, wait for slow RAG lookups, and copy-paste actions back onto your computer."*
- **Problem:** Voice assistants can't safely operate your real Windows desktop, and desktop agents that rely on remote vector databases feel sluggish in live speech and expose users to unguarded destructive actions.
- **Solution:** *"Meet **NEXUS AI** — a hybrid, voice-first autonomous desktop operator for Windows 11 powered by **LiveKit Agents**, **Moss Inference & local-first semantic retrieval**, **Ollama offline fallback**, and a **code-enforced security engine**."*

---

## 2. Live Demonstration Sequence (~2 min 30 sec)

### Beat 1: Natural Voice + Persistent Moss Memory Recall (~45 sec)

1. Show the NEXUS dark glassmorphic UI with the **Central Voice Orb** in `STANDBY` and telemetry showing `Moss (moss/fastlane-1)`.
2. Speak naturally: **"Hey Nexus, remind me which project workspace and test command we configured for my demo app."**
3. Highlight on screen:
   - Voice Orb shifts `LISTENING` → `THINKING` → `SPEAKING`.
   - Context Rail shows Moss `MossClient` semantic index hit (`nexus-projects` / `nexus-user-prefs`) with real logged `retrieval_ms`.
   - NEXUS speaks the recalled project path and preferred test runner naturally.

### Beat 2: Barge-In Interruption + Autonomous Multi-Step Task (~60 sec)

1. Trigger a verbose response or multi-step explanation, then **interrupt mid-sentence**: **"Hold on Nexus — instead, open Playwright to the local docs page, summarize the key checklist, and save it to my demo workspace."**
2. Highlight:
   - TTS playback cuts off immediately (`voice.interrupted`).
   - Task Execution Panel displays the decomposed multi-step plan (`browser.navigate` → `browser.extract_dom` → `fs.write_file`).
   - Isolated Playwright window navigates and extracts content (tagged untrusted).

### Beat 3: Security Policy Gate & Human Approval (~30 sec)

1. When the plan reaches `fs.write_file` (or a `HIGH`-risk workspace modification / cleanup step), execution pauses at `AWAITING_APPROVAL`.
2. Show the **Permission Dialog** displaying risk tier (`HIGH`), exact canonical target path, and impact preview.
3. Click **Approve Once** → `desktop-worker` writes the file → Agent verifies file existence and size → NEXUS speaks confirmation.
4. *(Briefly point to the red **Emergency Stop `Ctrl+Shift+Esc`** button in the header as the non-LLM hardware kill switch.)*

### Beat 4: Hybrid Offline Resilience (~15 sec)

1. Toggle **Offline / Local-Only Mode** (or disable Wi-Fi) and ask: **"Hey Nexus, check git status in my demo workspace."**
2. Show HUD switching to `Ollama Fallback`, running `git status` safely via `desktop-worker`, and speaking the result completely offline.

---

## 3. Architecture & Moss Deep-Dive (~1 min 15 sec)

Walk through a single clean slide mirroring [ARCHITECTURE.md](ARCHITECTURE.md):

1. **Why Moss Matters Here:**
   - Conversational voice breaks down if RAG takes 300–500ms per turn.
   - NEXUS uses **`MossClient` local-first indexes** loaded directly into memory for ultra-fast semantic recall, paired with **`MossInference` (`moss/fastlane-1`)** for grounded low-latency generation.
2. **Safety Outside the LLM:**
   - Prompts never protect a PC. All tool calls pass through a deterministic TypeScript **Policy Engine** with canonical path validation, `shell=False` command allowlists, single-use approval tokens, and immutable audit logs.
3. **Measured Performance Slide:**
   - Display actual measured `p50` / `p95` numbers captured from the Milestone 12 benchmark run (Moss retrieval ms, Moss TTFT, TTFR, and task completion rate).

---

## 4. Future Scope & Closing (~30 seconds)

- **Next Steps:** Multimodal VLM fallback for non-UIA creative/canvas apps, optional PostgreSQL multi-device memory sync, custom scheduled routines, and signed Windows MSIX distribution.
- **Closing:** *"NEXUS AI turns voice from a toy chat interface into a fast, memory-grounded, and safely governed Windows operator."*

---

## 5. Pre-Demo Contingency Checklist

- Verify `MOSS_PROJECT_ID` / `MOSS_PROJECT_KEY` valid and Moss indexes pre-loaded before stepping on stage.
- Verify microphone input device and speakers (prefer directional mic or headset to minimize venue echo).
- Verify Ollama daemon running with pre-pulled fallback model so offline toggle works instantaneously.
- Keep Emergency Stop (`Ctrl+Shift+Esc`) tested and ready in case a live window focus race occurs.
