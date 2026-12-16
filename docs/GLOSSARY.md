# NEXUS AI — Glossary

Canonical definitions of technical, product, and architectural terms used across NEXUS AI documentation.

---

| Term | Definition |
|---|---|
| **Action / Tool Call** | A discrete, schema-validated operation proposed by the Agent Runtime (e.g., `fs.read_file`, `uia.click_element`, `browser.navigate`) that must pass the Security Policy Engine before execution. |
| **Agent Runtime** | The orchestration subsystem in the Node.js backend responsible for intent classification, planning, tool selection, state machine transitions, verification, and failure recovery. |
| **Approval Token** | A short-lived, single-use cryptographic or nonce-bound authorization issued only after explicit user confirmation in the Electron UI for a `HIGH` or `CRITICAL` risk action. |
| **Barge-In (Interruption)** | The capability of the Voice Engine to detect user speech while NEXUS is speaking or executing, immediately cancel active TTS playback/LLM streaming, and process the new utterance. |
| **Desktop Automation Worker (`desktop-worker`)** | The isolated Python process executing Windows UI Automation (UIA), screen inspection, mouse/keyboard input, and policy-restricted file/terminal operations. |
| **Emergency Stop (E-Stop)** | A non-LLM, hard-wired cancellation mechanism (global hotkey `Ctrl+Shift+Esc`, UI button, or dedicated voice stop path) that immediately halts active inference streams, browser actions, and desktop automation. |
| **Episodic Memory** | Time-ordered records of past tasks, user interactions, outcomes, and failures stored in the database and indexed for contextual recall. |
| **Fastlane (`moss/fastlane-1`)** | Moss Inference's low-latency conversational model designed to co-locate with Moss retrieval indexes for minimal time-to-first-token. |
| **Hybrid Inference** | Routing model requests between cloud inference (Moss Inference, mandatory primary) and local inference (Ollama) based on connectivity, latency, task complexity, and privacy settings. |
| **Intent Classification** | Categorizing an incoming user request into conversational response, memory lookup, direct single-step action, multi-step autonomous task, or system/control command (e.g., cancel/stop). |
| **LiveKit Agents** | The real-time voice orchestration framework used to manage audio streaming, VAD, turn detection, STT/TTS pipelines, and interruption lifecycle. |
| **Local-First Index (`MossClient`)** | Moss's mechanism of downloading and loading compressed semantic indexes into local process memory (`load_index` / `loadIndex`) for sub-10ms retrieval without a remote vector DB hop per turn. |
| **Moss Inference (`MossInference`)** | The mandatory cloud inference service (`https://inference.moss.dev/v1`) providing low-latency OpenAI-compatible completions/responses and native index grounding. |
| **Ollama** | A local LLM runtime (`http://127.0.0.1:11434`) providing offline fallback and optional local-only inference when internet is unavailable or strict local privacy mode is enabled. |
| **Playwright Worker (`browser-worker`)** | The isolated Node.js/Playwright execution worker responsible for controlled browser sessions, DOM inspection, navigation, form interaction, and web scraping. |
| **Policy & Permission Engine** | Deterministic application-code module in `apps/backend` that evaluates every proposed tool call against risk tiers, path/command allowlists, and approval state before any worker runs it. |
| **Prompt Injection** | Malicious or unintended instructions embedded inside untrusted external data (web pages, emails, files, terminal output, or UI text) attempting to hijack agent behavior. |
| **Risk Tier** | Four-level classification (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`) assigned deterministically to each tool action based on potential system, data, or security impact. |
| **Semantic Memory** | Long-term vector/hybrid-indexed knowledge representing user facts, preferences, project context, and distilled lessons retrieved via similarity and keyword search. |
| **Short-Term Memory** | Bounded active-session working context containing recent conversation turns, active task state, and currently referenced files or windows. |
| **TTFT (Time to First Token)** | Elapsed time from sending an inference request until the first output token is received by the backend. |
| **TTFA / TTFR (Time to First Spoken Response)** | Elapsed time from end of user speech (EoS) to the first audible TTS audio frame played to the user. |
| **Turn Detection** | Determining when a user has finished speaking versus pausing mid-thought, combining acoustic VAD with semantic/prosodic end-of-turn cues. |
| **UIA (Windows UI Automation)** | Microsoft's accessibility and automation framework used to inspect window trees, locate controls by AutomationId/Name/ControlType, and invoke UI actions reliably without brittle pixel coordinates. |
| **Untrusted Data Boundary** | The architectural rule that text captured from screens, web pages, files, or external APIs is encapsulated as untrusted data and never granted instruction privileges. |
| **VAD (Voice Activity Detection)** | Signal-processing/ML detection of human speech presence vs. silence/background noise in the microphone stream. |
| **Wake-Word** | A lightweight, always-listening local audio detector triggered by `"Hey Nexus"` before streaming audio to STT/cloud services. |
