<div align="center">

<img src="docs/assets/gravo-hero.svg" alt="GRAVO Hybrid Cloud/Local Voice-First AI Assistant" width="100%" />

<br /><br />

[![Electron](https://img.shields.io/badge/Electron-44.7-18181b?style=for-the-badge&logo=electron&logoColor=fafafa)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19.3-18181b?style=for-the-badge&logo=react&logoColor=fafafa)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-18181b?style=for-the-badge&logo=typescript&logoColor=fafafa)](https://www.typescriptlang.org/)
[![Sherpa ONNX](https://img.shields.io/badge/sherpa--onnx--node-2.0.4-18181b?style=for-the-badge)](https://github.com/k2-fsa/sherpa-onnx)
[![Tests](https://img.shields.io/badge/Tests-45%20Passing-18181b?style=for-the-badge)](#verification--quality-gates)

<p>
  <strong>GRAVO</strong> is a hybrid cloud/local, voice-first Windows 11 desktop AI assistant built with strict Electron sandboxing, an isolated local Speech-to-Text worker pipeline, and monochrome kinetic particle visualization.
</p>

[Architecture](#architecture--security-boundaries) · [Voice Pipeline](#real-time-voice-pipeline) · [Audio Benchmarks](#verified-audio-pipeline--stt-benchmarks) · [Quickstart](#setup--development) · [Verification](#verification--quality-gates)

</div>

---

## Real-Time Voice Pipeline

Microphone audio is captured strictly inside the sandboxed renderer after an explicit user click, resampled in real time via a Blackman-windowed sinc polyphase `AudioWorklet`, streamed over a validated `MessagePortMain` bridge, segmented locally with Silero VAD + `500 ms` non-overlapping pre-speech recovery, and transcribed locally in an isolated Electron `UtilityProcess` using Whisper `base.en` INT8. Raw PCM audio never leaves the device or enters logs.

<div align="center">
  <img src="docs/assets/voice-pipeline-flow.svg" alt="GRAVO Local Voice Pipeline Animation" width="100%" />
</div>

---

## Architecture & Security Boundaries

### Process Isolation & IPC Topology

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (sandbox: true · contextIsolation: true)"]
    UI["VoiceOrb &amp; ParticleAgent\n(Real PCM RMS Visuals)"]
    Mic["AudioCaptureController\ngetUserMedia (audio-only)"]
    Worklet["AudioWorklet\nBlackman-Sinc 16 kHz FIR"]
    UI <--> Mic --> Worklet
  end

  subgraph Preload["Preload Bridge (contextBridge)"]
    API["Typed window.gravo API\n(Zero raw Node / fs / ipcRenderer)"]
  end

  subgraph Main["Electron Main Process"]
    Perm["mediaPermissions\nOrigin + Active Session Gate"]
    IPC["ipcRouter + validators\nsenderFrame Check"]
    VSM["VoiceSessionManager\nRate Limit &amp; Diagnostics"]
    Conv["ConversationService\nCentral GRAVO System Prompt"]
    Perm --> IPC --> VSM --> Conv
  end

  subgraph Utility["Electron UtilityProcess (voiceWorker.ts)"]
    Ring["CircularBuffer (30s + 500ms)"]
    VAD["Silero VAD v5\n(thresh 0.5 · EOT 650ms)"]
    STT["Whisper base.en INT8\n(CPU ONNX Runtime)"]
    Ring --> VAD --> STT
  end

  subgraph Providers["Hybrid AI Routing (Transcript Only)"]
    Moss["Primary: Moss Cloud\n(moss/fastlane-1)"]
    Ollama["Fallback: Local Ollama\n(qwen2.5-coder:7b)"]
  end

  Worklet -- "MessagePort (512f Float32)" --> VSM
  VSM -- "Session-Scoped Frames" --> Ring
  STT -- "Verified Transcript" --> Conv
  UI <--> API <--> IPC
  Conv --> Moss
  Moss -. "Timeout / Error Fallback" .-> Ollama
```

### End-to-End Voice Turn Sequence

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant UI as Renderer (CommandBar / VoiceOrb)
  participant Capture as AudioCaptureController + Worklet
  participant Main as VoiceSessionManager (Main)
  participant Worker as Voice UtilityProcess (Silero + Whisper)
  participant AI as ConversationService -> Moss / Ollama

  User->>UI: Click Microphone Button
  UI->>Main: voice:start-session (IPC)
  Main->>Main: Validate senderFrame &amp; allocate sessionId
  Main-->>UI: Transfer MessagePortMain channel
  UI->>Capture: Request getUserMedia (audio: true, video: false)
  Capture-->>Main: Electron mediaPermissionRequest verified
  loop Every 32 ms (512 samples @ 16 kHz)
    Capture->>Main: Float32 PCM + real RMS level via MessagePort
    Main->>Worker: Forward validated session frame
    Worker-->>UI: Live VAD + normalized RMS level
  end
  Note over Worker: 650 ms end-of-turn silence triggers speech-end
  Worker->>Worker: Stitch 500 ms non-overlapping pre-speech + segment
  Worker->>Worker: Whisper base.en INT8 offline decodeAsync()
  Worker-->>Main: Clean transcript (no raw audio sent)
  Main-->>UI: Render recognized user prompt
  Main->>AI: ConversationService.sendPrompt()
  AI-->>UI: Streamed/final assistant response -> idle state
```

### Visual State Machine (`AssistantVisualState`)

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> listening: User starts voice session &amp; permission granted
  listening --> processing: Silero VAD detects speech-end (650 ms silence)
  processing --> idle: Whisper transcript completes &amp; AI reply posted
  listening --> idle: User stops session or 8 s initial silence timeout
  processing --> idle: Cancellation / stale session / recoverable STT error
  listening --> speaking: Text prompt / response speech output state
  speaking --> idle: Response finished or stopped
```

---

## Verified Audio Pipeline & STT Benchmarks

The audio pipeline was benchmarked and verified on Windows 11 (`sherpa-onnx-node@2.0.4`, Whisper `base.en` INT8, `silero_vad.onnx`) using deterministic synthetic frequency sweeps (`48 kHz` / `44.1 kHz`) and official offline WAV fixtures (`0.wav`, `1.wav`, `8k.wav`).

<div align="center">
  <img src="docs/assets/audio-benchmark-graphs.svg" alt="Audio Resampler Stopband Response and WER Benchmark Graphs" width="100%" />
</div>

### Decode Latency Scaling (`numThreads` on CPU ONNX Runtime)

```mermaid
xychart-beta
  title "Whisper base.en INT8 CPU Decode Latency by Thread Count (ms)"
  x-axis ["1 Thread", "2 Threads (Default)", "4 Threads"]
  y-axis "Decode Time (ms)" 0 --> 4000
  bar [1993, 823, 612]
  line [3708, 1960, 1690]
```

> **Chart Legend:** Bars show `0.wav` (`6.2 s` speech: `1993 ms -> 823 ms -> 612 ms`); line shows `1.wav` (`17.4 s` speech: `3708 ms -> 1960 ms -> 1690 ms`).

### Measured Signal & Accuracy Summary

| Stage / Fixture                 | Metric / Configuration                                          | Measured Result                                                                                                 |
| ------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **48 kHz → 16 kHz Resampler**   | `97`-tap Blackman-sinc (`1` phase, cutoff `6.8 kHz`)            | `0 dB` (`0.3–4 kHz`), `-0.31 dB` (`6 kHz`), `-107.7 to -235.1 dB` (`>= 8 kHz`), `0` block diff                  |
| **44.1 kHz → 16 kHz Resampler** | `91`-tap Blackman-sinc (`160` rational phases, `160/441`)       | `0 dB` (`0.3–4 kHz`), `-0.28 dB` (`6 kHz`), `-93.2 to -129.1 dB` (`>= 8 kHz`), exact `160,000` samples / `10 s` |
| **Silero VAD Pre-Speech**       | Non-overlapping `500 ms` circular stitch vs `0 ms` baseline     | `overlapMismatch = 0`; `8k.wav` WER improved **`18.18% -> 0.00%`** (`"Yet these"` onset recovered)              |
| **Fixture End-to-End WER**      | `0.wav`, `1.wav`, `8k.wav` (`16 / 44.1 / 48 kHz -> VAD -> STT`) | `0.wav`: `0% WER / 0% CER` · `8k.wav`: `0% WER / 0% CER` · `1.wav`: `6.25% WER / 0.80% CER`                     |

> [!NOTE]
> Above latency and WER measurements reflect deterministic signal tests and offline WAV fixtures (`0.wav`, `1.wav`, `8k.wav`) run after the pipeline fixes; live spoken Windows microphone accuracy depends on physical room acoustics and hardware gain and should be verified directly in the running desktop app.

---

## Security & Privacy Architecture

| Security Control               | Implementation Details                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Renderer Sandboxing**        | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, typed `contextBridge` preload ([preload/index.ts](src/preload/index.ts)).                                                                                                                |
| **Explicit Media Permissions** | Audio-only permission requests validated against trusted origin/frame and active user-initiated voice session ([mediaPermissions.ts](src/main/backend/security/mediaPermissions.ts)).                                                                         |
| **Validated Audio Transport**  | `senderFrame` verification, session ID matching, frame-size clamping (`512` nominal / `2048` max), and `100 fps` rate limiting ([validators.ts](src/main/backend/validators.ts), [voiceSessionManager.ts](src/main/backend/services/voiceSessionManager.ts)). |
| **Local-Only Raw Audio**       | Capture, Silero VAD, circular buffering, and Whisper STT execute exclusively locally; zero raw PCM or transcript logging ([logger.ts](src/main/backend/logger.ts)).                                                                                           |
| **Model Integrity Gate**       | Offline Whisper artifacts are stored outside Git in `%APPDATA%\GRAVO\models\voice` and verified via exact byte size & SHA-256 ([sttModelManager.ts](src/main/voice/sttModelManager.ts)).                                                                      |

---

## Project Structure

```text
GRAVO/
├── docs/assets/                   # Animated monochrome SVGs & benchmark visualizations
├── resources/voice/vad/           # Bundled Silero VAD ONNX model (silero_vad.onnx)
├── scripts/
│   ├── setup-stt-model.mjs        # Verified Whisper base.en INT8 installer
│   ├── setup-tts-model.mjs        # Verified Kokoro-82M INT8 English installer
│   └── smoke-tts-utility.mjs      # Electron UtilityProcess TTS smoke test
├── src/
│   ├── main/
│   │   ├── backend/
│   │   │   ├── prompts/           # Centralized GRAVO system prompt
│   │   │   ├── providers/         # Moss Cloud (primary) & Ollama (fallback) adapters
│   │   │   ├── security/          # Media permission policy & origin/frame validation
│   │   │   └── services/          # ConversationService, VoiceSessionManager & TtsSessionManager
│   │   └── voice/                 # Isolated VAD/STT & TTS UtilityProcess workers + diagnostics
│   ├── preload/                   # Restricted contextBridge API surface
│   ├── renderer/
│   │   ├── public/                # Standalone CSP-compliant pcm-capture-worklet.js
│   │   └── src/
│   │       ├── components/        # Monochrome UI, VoiceOrb, ParticleAgent & ChatThread
│   │       └── voice/             # AudioCaptureController & TtsPlaybackController (Web Audio RMS)
│   └── shared/                    # Strict IPC contracts, voice constants & sentence splitter
└── tests/                         # Unit & integration test suites (45 tests)
```

---

## Setup & Development

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Configure Providers (`.env`)

Copy `.env.example` to `.env` and add your Moss Inference credentials (Ollama at `http://localhost:11434/v1` with `qwen2.5-coder:7b` acts as the local fallback):

```env
MOSS_PROJECT_ID=your_moss_project_id
MOSS_PROJECT_KEY=your_moss_project_key
```

### 3. Install & Verify Local Whisper STT Model

Downloads the MIT-licensed `sherpa-onnx-whisper-base.en` archive to `%APPDATA%\GRAVO\models\voice\sherpa-onnx-whisper-base.en` and verifies SHA-256 checksums for every artifact:

```bash
pnpm voice:setup-stt
```

| Model Artifact              | Size (Bytes)  | Expected SHA-256                                                   |
| --------------------------- | ------------- | ------------------------------------------------------------------ |
| `base.en-encoder.int8.onnx` | `29,120,534`  | `EF6B936F4C9B1D90A3B68634B60C4ED8576B26172B33C2535EC0E933C9EDB823` |
| `base.en-decoder.int8.onnx` | `130,669,978` | `F7162AD6DB2DBEF16CFAEAA7F945B9D7DD9C1B8D472F6ACA82F2273D185E4D41` |
| `base.en-tokens.txt`        | `835,554`     | `306CD27F03C1A714ECA7108E03D66B7DC042ABE8C258B44C199A7ED9838DD930` |

### 4. Install & Verify Local Neural TTS Model (Kokoro-82M INT8)

Downloads the Apache-2.0 licensed `kokoro-int8-en-v0_19` English neural TTS package and `lexicon-en-us.txt` from official `k2-fsa/sherpa-onnx` releases into `%APPDATA%\GRAVO\models\voice\kokoro-int8-en-v0_19` and verifies SHA-256 checksums for every file:

```bash
pnpm voice:setup-tts
```

| Model Artifact      | Size (Bytes)  | Expected SHA-256                                                   |
| ------------------- | ------------- | ------------------------------------------------------------------ |
| `model.int8.onnx`   | `134,186,977` | `E0530C5031C03C5DC957EDFC6D72582C2246E9B4566643FF67EEB03610C11641` |
| `voices.bin`        | `5,755,904`   | `A372C67B056EF0B695C375D39B99630D23FB07AD4C8D87AA32A19A62FCA523AD` |
| `tokens.txt`        | `1,078`       | `4F31C71282D14AF4E926CD12462078FE9D20D00C589E63FE2750A8F56D6D7F7B` |
| `lexicon-en-us.txt` | `6,305,773`   | `8B67AE549A465EEE78F92ECB74644AD90C3C58CE65F19C68BAF85878A10EF73A` |

### 5. Run in Development Mode

```bash
pnpm dev
```

---

## Verification & Quality Gates

All formatting, lint, test, typecheck, and production bundling checks pass:

```bash
pnpm format      # Prettier formatting check/write across all workspaces
pnpm lint        # ESLint flat config verification
pnpm test        # 45 / 45 tests passing (node:test + real Silero VAD, Kokoro TTS & resampler checks)
pnpm typecheck   # Strict TypeScript check for Node main/preload and Web renderer
pnpm build       # Production electron-vite bundle (main + preload + renderer)
```

### Packaging

```bash
# Windows
pnpm build:win

# macOS
pnpm build:mac

# Linux
pnpm build:linux
```

---

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode)
