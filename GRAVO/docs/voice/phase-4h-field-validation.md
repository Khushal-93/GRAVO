# GRAVO Phase 4H — Field Validation & Calibration Report

**Validation Timestamp:** `2026-12-18T17:12:02Z`  
**Device Configuration:** Windows 11 (`win32` `x64`), Alienware laptop, NVIDIA RTX 5050 Laptop GPU (8 GB VRAM), Electron `44.12.2`, Node `22.17.1`, `sherpa-onnx-node@2.0.4` (CPU execution provider).  
**Models Installed:** Local STT `sherpa-onnx-whisper-base.en` INT8 (`16 kHz`), VAD `silero_vad.onnx`, Local TTS `kokoro-int8-en-v0_19` (`24 kHz`), Optional Cloud `sarvam` (`saaras:v4` STT + `bulbul:v4-flash` TTS).

> **Phase 4H Completion Rule:** Automated pipeline tests, live local Kokoro + Cloud Bulbul benchmarks, and initial physical desktop logs are recorded below. Because physical multi-turn human speech accuracy (Indian English, Hindi, Marathi, Hinglish), physical speaker/headphone echo & barge-in timing tests, and live physical network-drop trials require direct human microphone/speaker participation, **Phase 4H manual hardware checks remain outstanding** until executed by the user.

---

## 1. Evidence Separation Matrix

| Evidence Category                        | Source / Command                                                          | What It Proves                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Measured Hardware Session (Physical)** | Live GRAVO run `task-1534.log` (`2026-12-18T16:56:27Z–16:57:07Z`)         | Real Windows 48 kHz mic capture -> AudioWorklet `16 kHz` -> Silero VAD -> Whisper -> Moss -> Kokoro |
| **Measured Electron + Cloud Bulbul Run** | `pnpm exec electron scripts/benchmark-speech-providers.mjs` (`task-1660`) | Apples-to-apples Local Kokoro vs. Cloud Bulbul `AudioContext` TTFA, RTF, gaps, and cancel speed     |
| **Live Sarvam Saaras Wire Handshake**    | Live Node probe against `wss://api.sarvam.ai/speech-to-text/ws`           | Caught `audio.encoding` rejection (`audio/pcm;rate=16000`) -> fixed to `'audio/wav'` (`372 ms`)     |
| **Synthetic Loopback Probes**            | `local-whisper` rows in `benchmark-speech-providers.mjs` (`task-1660`)    | Batch decode RTF (`0.067–0.111`), jargon WER (`0.5833`), not live human microphone acoustics        |
| **Automated Mocked Unit/Fault Suite**    | `pnpm test` (`61/61` passed in `task-1656`)                               | Stage E disconnect (`1011`), HTTP `503` capacity, malformed JSON, timeout, zero local->cloud leak   |
| **Vendor Documentation Claims**          | `docs.sarvam.ai`                                                          | 23 Saaras languages, 11 Bulbul languages, `< 250 ms` TTFA claim, indicative INR pricing             |
| **Not Run / Manual User Required**       | See Section 6 below                                                       | Live human Hindi/Marathi/Hinglish/Indian English WER, physical barge-in latency, acoustic echo      |

---

## 2. Stage A — Live Hardware Baseline (Captured from `task-1534.log`)

Two real spoken microphone turns on the user's Windows 11 laptop were captured in `task-1534.log` before the targeted fixes:

| Metric                               | Turn 1 (`sid: 8843b052`)            | Turn 2 (`sid: 7ad97bc0`)             | Notes                                                |
| ------------------------------------ | ----------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| Mic permission & AudioWorklet format | `48000 Hz -> 16000 Hz`, `ok`        | `48000 Hz -> 16000 Hz`, `ok`         | `resamplingConsistent: true`                         |
| Frame integrity                      | `55` rx, `0` missing, `0` dup       | `59` rx, `0` missing, `0` dup        | Bounded circular pre-speech intact                   |
| Signal & clipping                    | `RMS 0.0843`, `Peak 0.7299`, `0%`   | `RMS 0.1877`, `Peak 1.0002`, `0.01%` | Clean microphone signal levels                       |
| Worker startup / init                | `946 ms` (cold)                     | `0 ms` (warm reuse)                  | UtilityProcess reused across turns                   |
| VAD segment duration                 | `1,110 ms`                          | `1,238 ms`                           | Silero speech-start & speech-end triggered reliably  |
| Local Whisper decode (`base.en`)     | `239 ms` (`13` chars)               | `134 ms` (`11` chars)                | Fast offline decode (`allowCloudToLocalFallback`)    |
| Moss LLM (`moss/fastlane-1`)         | `3,541 ms`                          | `190 ms`                             | Normal Moss primary response routing                 |
| Local Kokoro TTS synthesis           | `6,458 ms` (`5,705 ms` audio)       | `5,124 ms` (`5,140 ms` audio)        | Offline CPU RTF ~`1.00–1.13`; high first-audio wait  |
| Barge-in session creation            | **FAILED** (`superseded` in `7 ms`) | **FAILED** (`superseded` in `2 ms`)  | **Caught live bug in `App.tsx` (fixed in Phase 4H)** |

---

## 3. Defects Discovered & Stage F Targeted Fixes

### Defect 1 (Critical Cloud STT Bug): Live `Saaras v4` Rejected `audio.encoding`

- **Root Cause:** `encodeAudioChunkPayload()` in [sarvamSttAdapter.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/voice/sarvamSttAdapter.ts) sent `encoding: 'audio/pcm;rate=16000'`. Live verification against `wss://api.sarvam.ai/speech-to-text/ws?model=saaras:v4` returned a Pydantic schema rejection (`Input should be 'audio/wav' [type=enum, input_value='audio/pcm;rate=16000', input_type=str]`), which mocked tests previously missed.
- **Fix:** Updated `encoding` to `'audio/wav'` in [sarvamSttAdapter.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/voice/sarvamSttAdapter.ts) and updated the assertion in [sarvamCloudSpeech.test.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/tests/sarvamCloudSpeech.test.ts).
- **Before vs. After Verification:**
  - **Before:** Live Sarvam STT failed in `97 ms` with schema validation error.
  - **After:** Live probe transcribed `"Check Gravo Electron TypeScript status now."` in **`372 ms`** (`status: "ok"` on `2,720 ms` synthetic PCM).

### Defect 2 (Live Barge-in Race): `barge_in` Session Cancelled Itself in 2–7 ms

- **Root Cause:** In [voiceSessionManager.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/main/backend/services/voiceSessionManager.ts), `emitTurnCompleted()` runs synchronously immediately before `terminateSessionInternal('idle')`. In [App.tsx](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/renderer/src/App.tsx), `offTurnCompleted` started an async `startVoiceSession({ mode: 'barge_in' })` request, and `1 ms` later `offState` received the outgoing turn's `idle` transition and cleared `voiceConversationActiveRef.current = false`. When `startVoiceSession` resolved `2 ms` later, `App.tsx` saw `voiceConversationActiveRef.current === false` and called `stopVoiceSession(reason: 'superseded')`.
- **Fix:** Added `bargeInTransitionTurnSeqRef` in [App.tsx](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/renderer/src/App.tsx) so an `idle` event from the completing turn does not wipe `voiceConversationActiveRef` or stop capture during the async `barge_in` handshake, while explicit Stop / `silence` / error / new turn actions still cancel cleanly.

### Defect 3 (Cloud Consent UX Clarity): Unclear Fallback When Consent Boxes Unchecked

- **Root Cause:** During live testing (`task-1534.log` lines 56–61), enabling **Enable cloud speech (Sarvam)** and picking Cloud providers without also checking the two separate consent checkboxes caused silent fallback to Local Whisper + Local Kokoro (`blockedReason` lacked explicit fallback context).
- **Fix:** Updated [SectionViews.tsx](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/src/renderer/src/components/SectionViews.tsx) to append `(Local Whisper fallback active)` / `(Local Kokoro fallback active)` or `(Blocked)` directly next to the blocked reason under each selector.

### Defect 4 (Stage C Benchmark Parity): `AudioContext` Parity Added for Bulbul

- **Root Cause:** `scripts/benchmark-speech-providers.mjs` previously skipped `.env` loading and skipped Chromium `AudioContext` playback timing for `cloud-sarvam-bulbul`.
- **Fix:** Updated [benchmark-speech-providers.mjs](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/scripts/benchmark-speech-providers.mjs) to load `.env` in Main via `loadMainEnvironment` and measure Bulbul chunks through real `AudioContext` (`timeToFirstAudibleMs`, `underruns`, `maxInterChunkGapMs`), producing measured `147–220 ms` TTFA (`0` underruns, `2.0 ms` max gap) across English, Hindi, Marathi, and Hinglish.

---

## 4. Stage E — Network Failure & Recovery Results (Automated Mock WS + Integration)

Verified in [sarvamCloudSpeech.test.ts](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/tests/sarvamCloudSpeech.test.ts) (`test 27`, passing in `61/61` suite):

| Scenario Tested                     | Component Tested           | Observed Behaviour                                                                      |
| ----------------------------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| WebSocket unexpected close (`1011`) | `openSarvamSttStream`      | Fails cleanly with `failureKind: 'unexpected_disconnect'`, zero crash                   |
| Server `503` overloaded error       | `openSarvamSttStream`      | Classifies `'capacity_error'`; `VoiceSessionManager` falls back to Whisper if enabled   |
| Malformed JSON frame (`{not_valid`) | `streamSarvamBulbulSpeech` | Classifies `'malformed_message'`, `0` chunks emitted                                    |
| Slow network / stream timeout       | `streamSarvamBulbulSpeech` | Classifies `'timeout'`, closes socket and cleans timers                                 |
| User barge-in during hung stream    | `streamSarvamBulbulSpeech` | `AbortSignal` produces `status: 'cancelled'`, `0` stale audio chunks emitted            |
| Local TTS error with cloud enabled  | `TtsSessionManager`        | Local `synth-error` returns failure; **zero escalation** (`cloudCalledForLocal: false`) |

---

## 5. Quality Gates & Known Limitations

- **Format (`pnpm format`):** Passed (`task-1656`).
- **Lint (`pnpm lint`):** Passed with `0` warnings/errors (`task-1656`).
- **Automated Tests (`pnpm test`):** **`61/61` passed, `0` failed, `0` skipped** (`task-1656`).
- **Typecheck & Build (`pnpm typecheck`, `pnpm build`):** Passed cleanly (`task-1656`).

**Known Limitations:**

1. Local `kokoro-int8-en-v0_19` and `whisper-base.en` are English-only and still run on CPU (`1.6–8.4 s` Kokoro TTFA on laptop CPU).
2. Live human acoustic WER for `en-IN`, `hi-IN`, `mr-IN`, and `hi-en` on physical microphones is **NOT RUN** in automated CI and requires the manual test pass below.

---

## 6. Manual Physical Tests Required From User

1. **Enable Cloud Consent & Verify Cloud Routing:**
   - Open **Settings**, ensure **Enable cloud speech (Sarvam)** AND **Consent to upload microphone audio (STT)** AND **Consent to send text to cloud TTS** are all checked.
   - Select **Cloud Sarvam Saaras v4** + **Cloud Sarvam Bulbul v4 Flash**.
2. **Stage B — Live Multilingual Mic Recognition (`Saaras v4`):**
   - Test with your real microphone:
     - **Indian English** + technical terms (_"Explain how Electron UtilityProcess, TypeScript, Ollama, Whisper, Kokoro, and Silero work in GRAVO"_).
     - **Hindi** (`hi-IN`), **Marathi** (`mr-IN`), and **Hinglish** (`codemix`).
   - Observe provisional partial text, final transcript accuracy, and missing/repeated technical terms.
3. **Stage C & D — Physical Speaker Playback, Barge-in & Echo Rejection:**
   - Listen via laptop **speakers** first, then **headphones**: compare Local Kokoro vs. Sarvam Bulbul pronunciation (technical terms, dates, numbers, URLs).
   - Speak **early in the reply**, **mid-paragraph**, and **repeatedly** while GRAVO is speaking to confirm `< 250 ms` subjective audio stop, zero stale audio tail, and that speaker echo / typing a text prompt does **not** falsely trigger the microphone.
4. **Stage E — Live Network Drop Trial:**
   - Temporarily toggle Wi-Fi OFF mid-turn while cloud STT/TTS is selected, confirm clean recovery/fallback to Local Whisper/Kokoro without duplicate turns or hung `processing` UI.
