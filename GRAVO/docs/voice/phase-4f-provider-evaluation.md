# GRAVO Phase 4F — Speech Provider Evaluation & Integration Architecture

**Status:** Evaluation & Integration Design Complete (Local-first defaults preserved; live cloud providers **not** enabled by default).  
**Last Verified:** 2026-12-18 (Electron `44.12.2`, Node `22.17.1`, `sherpa-onnx-node` `2.0.4`).

---

## 1. Executive Recommendation

**Recommendation: Proceed in Phase 4G with _optional, opt-in_ integration of Sarvam `saaras:v4` (STT) and `bulbul:v4-flash` (TTS) behind strict main-process consent gates, while keeping Local Whisper (`base.en` INT8) + Silero VAD + Local Kokoro-82M INT8 as GRAVO's permanent offline default.**

Justification grounded in verified architecture audit, official API documentation, and local benchmarks:

1. **Default privacy & zero-cost offline baseline stays intact:** Local Whisper (`135–1,189 ms` latency, `0.066–0.225` RTF) and Kokoro-82M INT8 (`0` underruns, `0.60 ms` barge-in cancellation) require zero internet access, zero per-minute fees, and transmit zero audio off-device.
2. **Clear capability & latency gaps solved selectively by Sarvam (for users who opt in):**
   - **Multilingual / Hinglish / Indian English:** Local `whisper-base.en` and `kokoro-int8-en-v0_19` are English-only and cannot handle Hindi (`hi-IN`), Marathi (`mr-IN`), or Hinglish (`hi-en`) code-mixing. Sarvam `saaras:v4` supports 23 languages + `codemix` mode, and `bulbul:v4-flash` supports 11 languages + code-mixing.
   - **Technical vocabulary biasing:** On local Kokoro-loopback probes in `whisper-base.en`, domain jargon (`GRAVO`, `TypeScript`, `Ollama`, `Kokoro`, `Silero`, `ONNX`) produced `0.5833` WER. `saaras:v4` natively supports up to `50` `keyterms` (<= 64 chars) per stream.
   - **First-audio TTS responsiveness on CPU-bound laptops:** Local Kokoro measured `1,606–8,194 ms` time-to-first-audio (TTFA) on Windows CPU threads; `bulbul:v4-flash` documents sub-250 ms first-byte WebSocket streaming latency over `linear16` 24 kHz audio.
3. **Why cloud must NOT replace local or become mandatory:** Cloud WebSockets depend on network availability, add recurring usage cost (`₹0.49/min` STT, `₹2.00/1k chars` TTS on Pay-as-you-go), and upload sensitive voice audio externally — incompatible with GRAVO's local-first default guarantee.

---

## 2. Current GRAVO Voice Architecture (Stage A Audit)

Every file below was inspected directly in `C:\Users\Khushal\OneDrive\Desktop\MY AI\GRAVO`:

| Layer                     | File(s)                                                                                                                                                                         | Current Role & Extension Point                                                                                                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture & Resampling      | `src/renderer/public/pcm-capture-worklet.js`, `src/renderer/src/voice/audioCaptureController.ts`                                                                                | Captures mono mic audio (`echoCancellation`, `noiseSuppression`, `autoGainControl` = `true`), polyphase-resamples `48/44.1 kHz -> 16 kHz` `Float32Array`, emits `512`-sample (`32 ms`) frames with `ensureCapturing()` reuse across turns.                                                                                    |
| Transport & Validation    | `src/preload/index.ts`, `src/main/backend/ipcRouter.ts`, `src/main/backend/validators.ts`, `src/main/backend/security/mediaPermissions.ts`                                      | Frozen `window.gravo` `contextBridge`; `senderFrame` verified on all IPCs; `MessageChannelMain`/`MessagePort` carries validated `16 kHz` frames (capped `2048` samples, `100` fps limit); `mediaPermissions` allows audio-only for expected `webContentsId` during active sessions.                                           |
| VAD & Barge-in Worker     | `src/main/voice/voiceWorker.ts`, `src/main/voice/voiceActivityService.ts`                                                                                                       | Isolated Electron `UtilityProcess` running Silero VAD (`threshold: 0.5`, `minSpeechDuration: 0.25s`, `minSilenceDuration: 0.65s`, `maxUtterance: 30s`, `500 ms` circular pre-speech recovery). Supports `standard` vs `barge_in` confirmation (`>= 0.08` normalized RMS for `2` frames, silence timer suppressed during TTS). |
| Local STT Provider        | `src/main/voice/speechRecognitionProvider.ts`, `src/main/voice/sttModelManager.ts`                                                                                              | Loads `sherpa-onnx-whisper-base.en` INT8 (`OfflineRecognizer.createAsync`, `2` CPU threads, `language: 'en'`, `task: 'transcribe'`) in `%APPDATA%\GRAVO\models\voice\`.                                                                                                                                                       |
| Voice Orchestration & LLM | `src/main/backend/services/voiceSessionManager.ts`, `src/main/backend/services/conversationService.ts`, `src/main/backend/providers/providerManager.ts`                         | Owns session IDs, emits `speech-start`/`speech-end`/`stt-result`/`turn-completed`, calls `tts.stopSession({ reason: 'barge_in' })` on interruption, aborts stale in-flight turns via `AbortSignal`, preserves Moss-first / Ollama-fallback routing + centralized prompt.                                                      |
| Local TTS & Playback      | `src/main/voice/ttsWorker.ts`, `src/main/voice/speechSynthesisProvider.ts`, `src/main/backend/services/ttsSessionManager.ts`, `src/renderer/src/voice/ttsPlaybackController.ts` | Isolated `UtilityProcess` running `kokoro-int8-en-v0_19` (`4` CPU threads, `24 kHz` mono, `custom-lexicon-en.txt`, eager pre-dispatch for Chunks 0–1, measured-RTF adaptive prebuffering, sequential `AudioContext` `AudioBufferSourceNode` scheduling, synchronous `runSeq` + `detachAllSources()` cancellation).            |
| UI & Telemetry            | `src/renderer/src/App.tsx`, `src/renderer/src/components/CommandBar.tsx`                                                                                                        | Monochrome `VoiceOrb` driven strictly by real mic RMS or TTS output RMS; minimal `Speaking · Mic active` status pill and stop controls.                                                                                                                                                                                       |

**Safe Extension Strategy:** Extend cleanly at Main / `UtilityProcess` provider boundaries via `src/shared/speechProviders.ts`, `src/main/voice/speechProviderRegistry.ts`, and `src/main/voice/sarvamAudioAdapter.ts` without changing `AudioWorklet`, `Silero VAD`, `Moss/Ollama` routing, `contextIsolation`, or `sandbox`.

---

## 3. Provider Abstraction Design (Stage B)

Implemented foundational interfaces in [src/shared/speechProviders.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/shared/speechProviders.ts) and consent/policy enforcement in [src/main/voice/speechProviderRegistry.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/voice/speechProviderRegistry.ts):

- **Provider Identifiers:**
  - `SttProviderId`: `'local-whisper'` (default) | `'cloud-sarvam-saaras'`
  - `TtsProviderId`: `'local-kokoro'` (default) | `'cloud-sarvam-bulbul'`
- **Unified Contracts:**
  - `UnifiedSpeechRecognitionProvider`: wraps both batch (`Local Whisper`) and streaming partial + final (`Sarvam Saaras`) recognition with `sessionId`, `AbortSignal`, optional `keyterms`, and sanitized error states.
  - `UnifiedSpeechSynthesisProvider`: wraps both chunked `OfflineTts` (`Kokoro`) and streaming WebSocket audio (`Sarvam Bulbul`) producing bounded `Float32Array` PCM chunks fed into GRAVO's existing sequential `AudioContext` queue + barge-in cancellation.
- **Zero Disruption Switching:** Active sessions bind a snapshot of the selected provider on `startSession()`; mid-turn preference changes take effect cleanly on the next turn without disrupting in-flight ports, workers, or `AbortSignal`s.

---

## 4. Candidate API Feasibility (Stages C & D — Documentation-Derived Specifications)

All parameters below are verified directly against official Sarvam AI documentation (`docs.sarvam.ai`) as of 2026-12-18 (marked **Documentation-Derived**, not locally benchmarked without credentials):

### 4.1 Sarvam Saaras v4 Realtime WebSocket (STT)

- **Endpoint:** `wss://api.sarvam.ai/speech-to-text/ws?model=saaras:v4&sample_rate=16000` (realtime streaming endpoints `/speech-to-text/ws` & `/speech-to-text-realtime/ws`).
- **Authentication:** `Api-Subscription-Key: <key>` or `Authorization: Bearer <key>` HTTP header (Main/UtilityProcess Node WebSocket client — **never** renderer `api-subscription-key` browser subprotocol).
- **Audio Format Compatibility:** Supports `16000 Hz` (default) or `8000 Hz` mono `pcm_s16le` / `wav` / `pcm_raw`. GRAVO produces `16 kHz` mono `Float32Array` — `float32ToPcm16LeBytes()` in `sarvamAudioAdapter.ts` converts 512-sample frames directly (`1,024` bytes per frame) without touching `AudioWorklet` or Silero VAD!
- **Features & Control:**
  - Streaming interim/partial events (`transcript.partial`) + finalized segment events (`transcript.final`) with duration/latency metadata.
  - 23 languages (`hi-IN`, `mr-IN`, `en-IN`, etc.) & modes (`transcribe`, `translate`, `verbatim`, `translit`, `codemix`).
  - `keyterms`: JSON list of up to `50` domain terms (`<= 64` chars each — directly maps to Electron/TypeScript/Ollama/GRAVO jargon).
  - Server VAD (`vad_signals=true` emits `START_SPEECH`/`END_SPEECH`, tunable `positive_speech_threshold`, `pre_speech_pad_frames`) plus explicit `flush_signal=true` — **important:** GRAVO will keep **local Silero VAD** as the primary local speech gate so no silence frames or background room audio are ever streamed continuously to the cloud unless the user explicitly speaks after clicking Mic!
- **Failure & Cost:** Graceful `flush`/close code `1000` or abort socket teardown on barge-in/stop. Pay-as-you-go pricing: `₹0.49/min` (~$0.006/min, billed per second of audio; discounted on Pro `₹0.45`, Growth `₹0.41`, Business `₹0.38`).

### 4.2 Sarvam Bulbul v4 Flash Streaming WebSocket (TTS)

- **Endpoint:** `wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v4-flash`.
- **Authentication:** Same Main-process `Api-Subscription-Key` header.
- **Lifecycle:** Client sends `config` first -> one or more `text` payloads (`<= 2,500` chars per message) -> `flush` -> server streams base64 audio chunks (`60s` idle timeout requiring `ping` if kept open).
- **Format & Playback Integration:** Supports `speech_sample_rate` in `{ "8000", "16000", "22050", "24000" }` (`22050` default; **`24000 Hz` matches Kokoro & GRAVO's PCM validator**) and codecs including `linear16`, `wav`, `mp3`, `opus`. `pcm16LeBytesToFloat32()` decodes bounded `linear16` chunks into `Float32Array` directly consumable by `ttsPlaybackController`'s sequential `AudioContext` queue!
- **Voices & Latency:** `200+` persona voices across 11 languages + code-mixing (default `shubh_enhi_ads`), pace/pitch/loudness controls; documentation specifies **< 250 ms time-to-first-audio** over WebSocket/HTTP streaming.
- **Barge-In Cancellation:** On GRAVO barge-in (`runSeq` increment), Renderer immediately calls `detachAllSources()` (`~0.5 ms`), and Main aborts the WebSocket stream / sends close (`1000`) & rejects buffered chunks by `sessionId` so canceled cloud audio never resumes playback.
- **Cost:** Pay-as-you-go **`₹2.00` per `1,000` characters** (Pro `₹1.85`, Growth `₹1.70`, Business `₹1.60`).

---

## 5. Offline vs. Cloud Trade-Off Matrix

| Dimension                        | Local Baseline (Whisper `base.en` + Kokoro-82M)                                                       | Candidate Cloud (Sarvam `saaras:v4` + `bulbul:v4-flash`)                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Audio Privacy**                | 100% local on-device RAM/CPU (zero network upload)                                                    | Streams speech audio & reply text over HTTPS/WSS to Sarvam API (requires explicit opt-in consent)                                   |
| **Offline Operation**            | Full offline functionality                                                                            | Fails when offline (must surface clear error or optional cloud->local downgrade)                                                    |
| **STT Accuracy (English Prose)** | Verified `0.0000` WER on clean loopback English; high error (`0.5833` WER) on unprompted domain terms | Expected substantial improvement on Indian English, Hinglish, and `keyterms` technical terms _(Untested — NOT RUN without API key)_ |
| **Hindi / Marathi / Hinglish**   | **Unsupported** (`en-only` models)                                                                    | Supported natively across 23 STT / 11 TTS languages _(Documentation-derived; NOT RUN)_                                              |
| **STT Latency**                  | Verified `135–1,189 ms` final batch (no streaming partials)                                           | Streaming interim partials + utterance final _(Network-dependent; NOT RUN)_                                                         |
| **TTS First-Audio Latency**      | Verified `1,606–8,194 ms` on Windows CPU threads                                                      | Documented `< 250 ms` WebSocket TTFA _(Network-dependent; NOT RUN)_                                                                 |
| **Variable Dollar/INR Cost**     | `$0` / `₹0` (hardware power only)                                                                     | `₹0.49/min` STT + `₹2.00/1k chars` TTS                                                                                              |

---

## 6. Configuration, Consent & Security Audit (Stages F & G)

Implemented in [src/shared/speechProviders.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/shared/speechProviders.ts), [src/main/voice/speechProviderRegistry.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/voice/speechProviderRegistry.ts), and [src/main/voice/sarvamAudioAdapter.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/voice/sarvamAudioAdapter.ts):

1. **Disabled by Default & Explicit Consent Gates:**
   - `cloudSpeechEnabled: false`, `cloudSttAudioUploadConsented: false`, `cloudTtsSynthesisConsented: false` by default.
   - `evaluatePolicy()` fails closed: selecting `cloud-sarvam-saaras` or `cloud-sarvam-bulbul` **never** transmits unless master toggle + direction-specific consent + Main-process `SARVAM_API_KEY` all evaluate `true`.
2. **No Silent Local-to-Cloud Escalation:**
   - Selecting `local-whisper` or `local-kokoro` never falls back _upward_ to Sarvam cloud. Only downward fallback (`allowCloudToLocalFallback: true`) from misconfigured/unavailable cloud -> local offline models is permitted, with clear `statusMessage` / `blockedReason`.
3. **Credential Isolation & Transport Safety:**
   - `SARVAM_API_KEY` resides strictly in Electron Main (`envLoader.ts` allowlist pattern; never exposed in React/renderer/preload bundles, URL query strings, or `getConnectionStatuses()`).
   - Verified `sarvamAudioAdapter.ts` uses `wss://` TLS endpoints, clamps `Float32Array`/`Int16Array` PCM lengths to `VOICE_MAX_FRAME_SAMPLES` (`2048`) and `TTS_MAX_CHUNK_SAMPLES` (`24s * 48kHz`), rejects non-even bytes & out-of-range sample rates, and omits secrets from URLs.
4. **Electron Hardening Unchanged:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `senderFrame` validation, and zero raw audio/transcript persistence or diagnostic logging remain fully enforced.

---

## 7. Recommended Phased Integration Roadmap & Unresolved Risks

- **Phase 4G (If user enables cloud speech with a valid `SARVAM_API_KEY`):**
  1. Add `SARVAM_API_KEY` to `envLoader.ts` Main-process allowlist and add typed `SPEECH_PROVIDER_GET_STATUS` / `SPEECH_PROVIDER_UPDATE_SETTINGS` IPC channels + real consent controls in `SettingsView` (never auto-enabled).
  2. Implement `sarvamSttAdapter.ts` inside `UtilityProcess` / isolated Main service behind `UnifiedSpeechRecognitionProvider`, gated strictly by **local Silero VAD `speech-start`..`speech-end`** so background noise is never streamed when idle.
  3. Implement `sarvamTtsAdapter.ts` feeding decoded `24 kHz linear16` -> `Float32Array` chunks into `TtsSessionManager` / `TtsPlaybackController`, honoring `AbortSignal` and WebSocket `close(1000)` on `barge_in`.
  4. Re-run `scripts/benchmark-speech-providers.mjs` with live `SARVAM_API_KEY` and permitted Indian English / Hindi / Marathi / Hinglish human WAV recordings to verify real-world latency & WER before promoting out of experimental flag.

- **Unresolved Risks:**
  1. Live network jitter, corporate/ISP WebSocket proxy issues, and real-world Sarvam rate limits under concurrent barge-in rapid-cancel loops have not yet been measured (`SARVAM_API_KEY` absent).
  2. Acoustic Echo Cancellation behavior with `< 250 ms` rapid streaming speaker onset on Windows laptop speakers must be validated on physical hardware during Phase 4G.
  3. Pay-as-you-go character billing on long LLM outputs (`~500–1,000` chars/turn -> `₹1–2/turn`) requires an explicit turn character ceiling / budget guard if cloud TTS is later enabled.
