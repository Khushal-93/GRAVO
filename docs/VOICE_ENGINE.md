# 04. Voice Engine Specification — NEXUS AI

**Status:** Draft Specification  
**Primary Framework:** LiveKit Agents (`services/voice-worker`, Python)

---

## 1. Overview

The Voice Engine provides natural, hands-free, interruptible spoken interaction on Windows 11. It bridges Windows microphone/speaker hardware, local wake-word detection, Voice Activity Detection (VAD), Speech-to-Text (STT), semantic turn detection, Text-to-Speech (TTS), and real-time audio cancellation.

---

## 2. Voice Pipeline Architecture

```mermaid
stateDiagram-v2
    [*] --> STANDBY_WAKEWORD: App Boot / Mic Ready
    STANDBY_WAKEWORD --> LISTENING: Wake-Word ("Hey Nexus") OR Push-to-Talk
    LISTENING --> THINKING: End-of-Turn Detected (VAD + Turn Model)
    THINKING --> SPEAKING: First TTS Audio Chunk Ready
    SPEAKING --> LISTENING: Barge-In Detected (User Speech)
    SPEAKING --> LISTENING: Follow-Up Window (Conversational Mode)
    LISTENING --> STANDBY_WAKEWORD: Silence Timeout / User Says "Goodbye"
    THINKING --> STANDBY_WAKEWORD: Cancelled / Emergency Stop
    SPEAKING --> STANDBY_WAKEWORD: Cancelled / Emergency Stop
```

---

## 3. Wake-Word Detection

- **Trigger Phrase:** `"Hey Nexus"` (primary), with optional Push-to-Talk hotkey (`Ctrl+Space` or configurable) and UI Orb click-to-talk.
- **Local-Only Processing:** Wake-word inference runs 100% locally on CPU in `services/voice-worker` over a rolling 1–2 second ring buffer in RAM. **No audio leaves the machine while in `STANDBY_WAKEWORD` mode.**
- **Engine Selection (`TBD-004`):** Candidate local engines are `openWakeWord` (Apache 2.0, custom ONNX `"Hey Nexus"` model) or Picovoice Porcupine (commercial key constraints). Selection and false-positive/false-negative benchmarking occur in Milestone 3.
- **Anti-Self-Triggering:** Wake-word detection is suppressed or attenuated while NEXUS TTS audio is playing (Acoustic Echo Cancellation + playback gate) so NEXUS does not trigger on its own voice.

---

## 4. Microphone & Audio Device Management

- **Windows 11 Audio Backend:** Uses Windows WASAPI via PortAudio/`sounddevice` or LiveKit's local audio capture layer (`TBD-002`) with 16 kHz mono PCM frames (10ms–20ms frame size) for VAD/STT and 24 kHz / 48 kHz output for TTS.
- **Device Selection & Hot-Swap:**
  - Respects user-selected input/output devices saved in Settings (defaulting to Windows System Default Communication Device).
  - Handles USB headset plug/unplug events gracefully by re-initializing the audio stream and notifying the UI if no microphone is present.
- **Audio Preprocessing:** Software Acoustic Echo Cancellation (AEC), noise suppression, and automatic gain control (AGC) applied before VAD/STT to allow barge-in even when speakers (not headphones) are used.

---

## 5. Voice Activity Detection (VAD) & Turn Detection

### VAD (Acoustic Layer)

- Runs locally using Silero VAD (bundled in LiveKit Agents) to classify each 20–30ms audio frame as speech vs. silence/noise.
- Emits real-time speech RMS energy levels (`0.0`–`1.0`) over WebSocket to drive the Electron Voice Orb visual animation without sending raw audio to the UI.

### Turn Detection (Semantic + Prosodic Layer)

Natural speech includes pauses mid-sentence (e.g., *"Hey Nexus, open Chrome... uh... and search for LiveKit docs"*). Relying purely on a fixed 500ms silence threshold causes premature cutoffs:

- **Hybrid End-of-Turn (EoT):** Combines LiveKit Agents' turn-detection model (contextual EoT probability on partial transcript) with configurable silence thresholds:
  - High EoT confidence (complete sentence/question): fast commit (~250–350ms silence).
  - Low EoT confidence (trailing conjunction like *"and"*, *"then"*, *"because"*): extended patience window (~1,000–1,400ms) before finalizing turn.
- **Preemptive Preparation:** While waiting for EoT confirmation, partial transcripts can trigger read-only Moss local index prefetching (`MossClient.query`) so context is already warm when the turn commits.

---

## 6. Speech-to-Text (STT) & Text-to-Speech (TTS)

Because Moss provides text inference and retrieval rather than confirmed audio codecs, STT and TTS adapters are modular (`TBD-003` final provider selection in Milestone 3):

| Role | Online Primary Candidate (`TBD-003`) | Offline Local Fallback (`TBD-003`) | Key Requirements |
|---|---|---|---|
| **STT** | Streaming WebSocket STT (e.g., Deepgram Nova via LiveKit plugin) | `faster-whisper` (local CTranslate2 on GPU/CPU) | Interim partial transcripts, punctuation, low latency (`<300ms` finalization) |
| **TTS** | Streaming Neural TTS (e.g., Cartesia Sonic / ElevenLabs via LiveKit plugin) | Local Piper ONNX or Kokoro TTS | Chunked PCM streaming, low time-to-first-byte (`<200ms`), immediate stream abort support |

All STT/TTS providers implement unified `ISTTAdapter` and `ITTSAdapter` interfaces so online-to-offline switching happens automatically when network is lost or Privacy Mode is enabled.

---

## 7. Natural Conversations, Interruptions & Cancellation

### Barge-In (User Interrupts Assistant)

1. While NEXUS is in `SPEAKING`, AEC filters out NEXUS's own TTS output from the microphone signal.
2. If VAD detects sustained human speech above threshold (e.g., >150–200ms contiguous speech frames to reject brief coughs/clicks):
   - `services/voice-worker` **immediately flushes** the local audio playback ring buffer (`<150ms` target).
   - Sends `voice.interrupted` to `apps/backend`, aborting in-flight Moss/Ollama token streaming and TTS synthesis via `AbortController`.
   - Records the truncated spoken offset in short-term memory (`[Assistant interrupted after "..."]`) so the LLM knows what the user actually heard.
   - Transitions directly to `LISTENING` for the interrupting utterance.

### Conversational Follow-Up Window

After NEXUS finishes speaking a reply, it remains in `LISTENING` for a configurable follow-up window (default 6–8 seconds) without requiring `"Hey Nexus"` again, allowing natural multi-turn back-and-forth before returning to `STANDBY_WAKEWORD`.

### Voice-Activated Cancellation & Stop

- Phrases like `"Nexus stop"`, `"Cancel that"`, or `"Abort"` trigger high-priority intent detection.
- Hard emergency keywords (`"Nexus emergency stop"`) bypass the planner and assert the Backend Emergency Stop latch directly alongside `Ctrl+Shift+Esc`.

---

## 8. Audio Streaming & Latency Optimization

Techniques applied to minimize **Time to First Spoken Response (TTFR)**:

1. **Sentence-Level Chunked TTS:** Stream tokens from `moss/fastlane-1` into a lightweight sentence/clause boundary chunker; begin TTS synthesis on the first complete clause rather than waiting for the full LLM response.
2. **Pre-Warming:** Keep Moss `MossClient` indexes loaded in RAM, HTTP/TLS connections pooled (`keep-alive`), and TTS WebSocket sessions pre-warmed on wake-word detection.
3. **Co-located Moss Grounding:** Use Moss local-first index lookup (`<10ms` target) instead of remote DB queries during conversational turns.
4. **Spoken Text Normalization:** Strip markdown formatting (`**`, code fences, URLs, long file paths) via a fast voice-formatter before TTS so NEXUS speaks naturally (e.g., *"I saved the report to your Documents folder"* instead of reading `C backslash Users backslash...`).

---

## 9. Privacy Controls

- **Hardware/Software Mute:** One-click Mute button and keyboard shortcut immediately stops microphone capture at the OS audio stream level (not just muting VAD), reflected by a distinct muted Orb state and system tray icon.
- **No Unsolicited Audio Storage:** Raw PCM audio stays strictly in volatile RAM ring buffers and is discarded immediately after wake-word/STT processing.
- **Privacy Mode:** Toggling **Local-Only Mode** forces local wake-word + local STT + Ollama + local TTS so zero voice audio or transcripts leave the Windows PC.
- **Visual Recording Indicator:** Whenever the microphone is actively streaming to STT (cloud or local), the Voice Orb and Windows tray icon display an unmistakable active listening indicator.

---

## 10. Error Handling

| Error Scenario | Recovery Behavior |
|---|---|
| Microphone disconnected or permission denied in Windows Privacy Settings | Transition Voice Engine to `ERROR_NO_MIC`, surface actionable Windows Settings prompt in UI, keep text input functional |
| Cloud STT/TTS WebSocket disconnect mid-utterance | Automatically fail over to local `faster-whisper` / Piper TTS if installed; otherwise display text transcript/response in UI |
| LiveKit worker crash | `apps/backend` / Electron Main detects exit code, restarts `services/voice-worker` with exponential backoff (max 3 retries), preserves conversation state in SQLite |
| High ambient noise causing false barge-ins | Auto-adjust VAD threshold or notify user to enable Push-to-Talk / raise noise gate in Settings |
