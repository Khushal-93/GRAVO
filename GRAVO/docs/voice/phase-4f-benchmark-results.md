# GRAVO Phase 4F — Speech Provider Benchmark Results

**Run Timestamp:** `2026-12-18T17:12:02.863Z` (`scripts/benchmark-speech-providers.mjs`, updated during Phase 4H)  
**Environment:** Windows 11 (`win32` `x64`), Electron `44.12.2`, Node `22.17.1`, NVIDIA RTX 5050 Laptop GPU 8 GB VRAM (local voice runtimes executing on CPU via `sherpa-onnx-node@2.0.4`).

> **Evidence Integrity Rule:** Every local and Cloud Bulbul value below comes directly from executing `scripts/benchmark-speech-providers.mjs` (`task-1660`, with `GRAVO_BENCHMARK_ALLOW_CLOUD_TTS=1` and zero user microphone audio uploaded). Because no permitted human speech `.wav` files are stored in the repository and live human STT upload requires explicit microphone session consent, **`cloud-sarvam-saaras` corpus benchmarks remain marked `NOT RUN`**, and `local-whisper` corpus rows reflect **synthetic Kokoro-loopback probes (`probeType: "synthetic-kokoro-loopback"`)**, not human microphone acoustic accuracy.

---

## 1. Runtime Initialization & Resource Footprint (Measured)

| Runtime / Component                  | Status      | Model / Artifact                              |    Init Time | Memory / Notes                                                          |
| ------------------------------------ | ----------- | --------------------------------------------- | -----------: | ----------------------------------------------------------------------- |
| Local STT (`sherpa-onnx-whisper`)    | `ready`     | `sherpa-onnx-whisper-base.en` INT8 (`16 kHz`) | **1,975 ms** | Offline CPU (`2` threads)                                               |
| Local TTS (`sherpa-onnx-kokoro`)     | `ready`     | `kokoro-int8-en-v0_19` (`24 kHz` mono)        | **7,656 ms** | Offline CPU (`4` threads); `3` OOV warnings on raw URL/email tokens     |
| Combined Electron Process Usage      | `measured`  | Full corpus + Chromium `AudioContext`         |            — | **578.8 MB** Main RSS, **23.8 MB** Main JS Heap, **14,609 ms** CPU time |
| Cloud TTS (`Sarvam bulbul:v4-flash`) | `measured`  | `wss://api.sarvam.ai/text-to-speech/ws`       |    streaming | `SARVAM_API_KEY` in Main `.env`; `GRAVO_BENCHMARK_ALLOW_CLOUD_TTS=1`    |
| Cloud STT (`Sarvam saaras:v4`)       | **NOT RUN** | `wss://api.sarvam.ai/speech-to-text/ws`       |            — | Corpus requires permitted human `externalWavPath` (none bundled)        |

---

## 2. Speech-to-Text Benchmark Results

Test corpus defined in [docs/voice/benchmark-corpus.json](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/docs/voice/benchmark-corpus.json). Audio segments passed through **Silero VAD** (`512`-sample frames) before decoding via **Local Whisper `base.en` INT8**.

| Corpus ID          | Category                    | Language | Provider              | Status       | Probe Type                    | First Partial | Final STT Latency | Audio Dur |   RTF |        WER |        CER | Failures |
| ------------------ | --------------------------- | -------- | --------------------- | ------------ | ----------------------------- | ------------: | ----------------: | --------: | ----: | ---------: | ---------: | -------: |
| `en_in_convo_01`   | Indian English phrasing     | `en-IN`  | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |            386 ms |  4,534 ms | 0.085 | **0.0000** | **0.0000** |        0 |
| `en_tech_vocab_01` | Technical vocabulary        | `en`     | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |            560 ms |  6,614 ms | 0.085 | **0.5833** | **0.0805** |        0 |
| `en_entities_01`   | Numbers, dates, URLs, email | `en`     | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |            771 ms | 11,542 ms | 0.067 | **0.2857** | **0.1856** |        0 |
| `hi_in_01`         | Hindi                       | `hi-IN`  | `local-whisper`       | **NOT RUN**  | `unrun-cloud-or-multilingual` |             — |                 — |         — |     — |          — |          — |        — |
| `mr_in_01`         | Marathi                     | `mr-IN`  | `local-whisper`       | **NOT RUN**  | `unrun-cloud-or-multilingual` |             — |                 — |         — |     — |          — |          — |        — |
| `hinglish_01`      | Hinglish code-mixing        | `hi-en`  | `local-whisper`       | **NOT RUN**  | `unrun-cloud-or-multilingual` |             — |                 — |         — |     — |          — |          — |        — |
| `en_short_01`      | Short utterance (3 words)   | `en`     | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |        **138 ms** |  1,238 ms | 0.111 | **0.0000** | **0.0000** |        0 |
| `en_long_01`       | Long multi-sentence         | `en`     | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |          1,213 ms | 16,278 ms | 0.075 | **0.2727** | **0.0595** |        0 |
| `en_quiet_01`      | Quiet amplitude (`0.2x`)    | `en`     | `local-whisper`       | **Measured** | `synthetic-kokoro-loopback`   | N/A _(batch)_ |            312 ms |  4,534 ms | 0.069 | **0.0000** | **0.0000** |        0 |
| All 9 items        | All categories              | Mixed    | `cloud-sarvam-saaras` | **NOT RUN**  | `unrun-cloud-or-multilingual` |             — |                 — |         — |     — |          — |          — |        — |

### Key STT Observations

- **Measured Offline Speed:** Real-time factors ranged between **`0.067` and `0.111`** (`138 ms` to `1,213 ms` total decode), with zero failed recoveries across all 6 English runs and `0.0000` WER degradation at `0.2x` quiet amplitude (`en_quiet_01`).
- **Measured Technical & Entity Weaknesses:** Without custom keyterm biasing, `whisper-base.en` showed `0.5833` WER (`0.0805` CER) on `GRAVO/TypeScript/JavaScript/Ollama/Kokoro/Silero/ONNX` and `0.2857` WER on dates/URLs/emails.
- **Multilingual Gap:** `hi-IN`, `mr-IN`, and `hi-en` cannot run on `whisper-base.en` (English-only weights) and await user-supplied human WAV recordings or consented live mic testing with `saaras:v4`.

---

## 3. Text-to-Speech Benchmark Results (Local Kokoro vs. Cloud Sarvam Bulbul v4 Flash)

Both providers drove real Chromium Web Audio `AudioContext` (`24 kHz` mono) inside an Electron `BrowserWindow`:

| Corpus ID          | Category                | Language | Local Kokoro TTFA / Audible | Kokoro RTF | Kokoro Chunks / Underruns / Max Gap | Cloud Bulbul TTFA / Audible | Bulbul RTF | Bulbul Chunks / Underruns / Max Gap |
| ------------------ | ----------------------- | -------- | --------------------------: | ---------: | ----------------------------------: | --------------------------: | ---------: | ----------------------------------: |
| `en_in_convo_01`   | Indian English phrasing | `en-IN`  |            8,388 / 8,390 ms |      1.810 |                      1 / 0 / 0.0 ms |                215 / 220 ms |      0.134 |                      4 / 0 / 2.0 ms |
| `en_tech_vocab_01` | Technical vocabulary    | `en`     |            5,694 / 5,699 ms |      0.843 |                      1 / 0 / 0.0 ms |                191 / 196 ms |      0.105 |                      6 / 0 / 2.0 ms |
| `en_entities_01`   | Numbers, dates, URLs    | `en`     |            8,243 / 8,248 ms |      0.707 |                      1 / 0 / 0.0 ms |                148 / 153 ms |      0.090 |                      8 / 0 / 2.0 ms |
| `hi_in_01`         | Hindi                   | `hi-IN`  |     **NOT RUN** _(en-only)_ |          — |                                   — |                168 / 170 ms |      0.115 |                      4 / 0 / 2.0 ms |
| `mr_in_01`         | Marathi                 | `mr-IN`  |     **NOT RUN** _(en-only)_ |          — |                                   — |                156 / 161 ms |      0.141 |                      4 / 0 / 2.0 ms |
| `hinglish_01`      | Hinglish code-mixing    | `hi-en`  |     **NOT RUN** _(en-only)_ |          — |                                   — |                153 / 158 ms |      0.118 |                      4 / 0 / 2.0 ms |
| `en_short_01`      | Short 3-word reply      | `en`     |            1,638 / 1,643 ms |      1.172 |                      1 / 0 / 0.0 ms |                149 / 154 ms |      0.217 |                      3 / 0 / 2.0 ms |
| `en_long_01`       | Long 3-chunk reply      | `en`     |            4,869 / 4,874 ms |      0.751 |                      3 / 0 / 2.0 ms |            **142 / 147 ms** |  **0.090** |                     12 / 0 / 2.0 ms |
| `en_quiet_01`      | Quiet target text       | `en`     |            3,316 / 3,321 ms |      0.785 |                      1 / 0 / 0.0 ms |                186 / 191 ms |      0.199 |                      4 / 0 / 2.0 ms |

**Measured TTS Cancellation Latency:**

- **Local Kokoro (`ttsCancellationLatencyMs`):** **`0.40 ms`** (`cancel-session` to `ttsWorker.js` + `AudioBufferSourceNode.stop()`).
- **Cloud Sarvam Bulbul (`cloudCancellationLatencyMs`):** **`2.04 ms`** (`AbortController.abort()` + WebSocket close).

### Key TTS Observations

- **Continuity:** Both Local Kokoro and Cloud Bulbul achieved **`0` underruns** and **`<= 2.0 ms` max inter-chunk gap** inside `AudioContext`.
- **Measured First-Audio Speedup:** On identical English corpus items, Cloud Sarvam `bulbul:v4-flash` reduced Time-to-First-Audible playback from **`1,643–8,390 ms`** (Local Kokoro CPU) down to **`147–220 ms`**, and added full support for Hindi, Marathi, and Hinglish (`158–170 ms` TTFA).

---

## 4. Reproducing With Live Human WAV Recordings

To evaluate true human acoustic WER across English, Hindi, Marathi, and Hinglish:

1. Place permitted `16-bit PCM` `.wav` files locally (not committed to Git unless public/licensed).
2. Update `externalWavPath` on target items in [docs/voice/benchmark-corpus.json](file:///C:/Users/Khushal/OneDrive/Desktop/MY%20AI/GRAVO/docs/voice/benchmark-corpus.json).
3. Run:
   ```powershell
   pnpm test
   pnpm build
   $env:GRAVO_BENCHMARK_ALLOW_CLOUD_UPLOAD='1'
   pnpm exec electron scripts/benchmark-speech-providers.mjs
   ```
