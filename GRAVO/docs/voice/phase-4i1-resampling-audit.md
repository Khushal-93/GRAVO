# GRAVO Phase 4I.1 — Microphone Resampling & Capture Integrity Audit

**Audit Date:** `2026-12-19`  
**Files Inspected:** `src/renderer/public/pcm-capture-worklet.js`, `src/renderer/src/voice/audioCaptureController.ts`, `src/main/backend/services/voiceSessionManager.ts`, `src/main/voice/voiceWorker.ts`, `src/main/voice/voiceActivityService.ts`, `src/main/voice/speechRecognitionProvider.ts`, `src/main/voice/audioDiagnostics.ts`, `src/main/voice/benchmarkEngine.ts`, `scripts/benchmark-speech-providers.mjs`.

---

## 1. Current Implementation Findings

| Audit Question                                   | Verified State in Codebase                                                                                                                                                                                                                                                                                          | Gap / Risk Identified                                                                                                                                                                                                                                                                          |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Actual microphone & AudioContext sample rate** | `task-1534.log` recorded `sourceSampleRate: 48000` -> `targetSampleRate: 16000`. `AudioContext({ latencyHint: 'interactive' })` uses system output/default rate.                                                                                                                                                    | `MediaStreamTrack.getSettings().sampleRate` is **not inspected**, so browser-layer resampling between physical mic rate (e.g. 44.1 kHz / 96 kHz) and `AudioContext.sampleRate` (e.g. 48 kHz) is invisible. `processorOptions.sourceSampleRate` is not explicitly passed to `AudioWorkletNode`. |
| **Existing resampling algorithm**                | `pcm-capture-worklet.js` already upgraded from decimation to `createBandlimitedResampler` (polyphase **Blackman-windowed sinc FIR**, `FILTER_CUTOFF_HZ = 6800`, `16` output half-cycles, `97` taps at 48 kHz, `91` taps / `160` phases at 44.1 kHz). Meanwhile, `benchmarkEngine.ts` still has `resampleLinearPcm`. | At `FILTER_CUTOFF_HZ = 6800 Hz`, measured gain at **6.5 kHz** is **`-2.59 dB`** (48k) / **`-2.54 dB`** (44.1k), and at **7.0 kHz** drops to **`-9.55 dB`** (48k) / **`-9.64 dB`** (44.1k), failing a flat `0–7 kHz` passband target.                                                           |
| **Anti-aliasing & stopband attenuation**         | Measured `>= 93 dB` rejection at `10–20 kHz` and `< -120 dB` at `8 kHz` (`<= -50 dB` above 7.8 kHz).                                                                                                                                                                                                                | Needs steeper transition (e.g. **Kaiser window** `β ≈ 6.8` with `cutoffHz ≈ 7400 Hz`, `halfOutCycles ≈ 20`) so `0–7 kHz` remains flat (`                                                                                                                                                       | gain | <= 0.1 dB`) while `>= 8 kHz`stays attenuated by`>= 60 dB`. |
| **Filter state continuity across blocks**        | Persistent `workBuf`, `baseIndex`, `validLen`, `nextCenter`, `phaseNum`, and `floatPos` survive across `process()` callbacks with zero boundary loss (`0` error vs single-shot in `tests/audioResampler.test.ts`).                                                                                                  | Lacks an explicit `'flush'` message on `PcmCaptureProcessor.port` for deterministic trailing tail extraction without stopping permanently.                                                                                                                                                     |
| **Input sanitization & clipping guard**          | `audioDiagnostics.ts` tracks clipping on 16 kHz output frames (`peakAmplitude: 1.0002`, `0.01%` clipping observed in live `task-1534.log`).                                                                                                                                                                         | `pcm-capture-worklet.js` does **not** scrub `NaN`/`Infinity` input samples before the FIR delay line (a single non-finite sample can poison `taps` outputs), nor bound/count input vs output clipping inside the worklet.                                                                      |
| **RMS measurement location**                     | `pcm-capture-worklet.js` measures RMS **only after** resampling on outgoing `512`-sample frames (`rmsLevel`).                                                                                                                                                                                                       | Input RMS before resampling is missing; no input vs output RMS, input/output sample counts, resampling ratio, filter config, or resampling latency metadata are propagated.                                                                                                                    |
| **Frame integrity & pre-speech VAD**             | Monotonic `seq` tracking + `voiceActivityService.ts` bounded `500 ms` `CircularBuffer` pre-speech recovery aligned with `vad.front().start` (`0` missing/dup frames in `task-1534.log`).                                                                                                                            | Safe to preserve intact; expose `resamplerConfig` & `inputRms`/counts cleanly through `AudioFrameMeta` -> `SessionAudioDiagnosticSummary` without logging raw PCM/transcripts.                                                                                                                 |

---

## 2. Baseline Measurements (Blackman, `6800 Hz` Cutoff)

Directly measured via `createBandlimitedResampler`:

- **48 kHz -> 16 kHz (`97` taps, `1` phase):**
  - `1,000 Hz`: `0.00 dB` · `4,000 Hz`: `0.00 dB` · `5,500 Hz`: `0.00 dB`
  - `6,500 Hz`: **`-2.59 dB`** · `6,800 Hz`: **`-6.02 dB`** · `7,000 Hz`: **`-9.55 dB`**
  - `7,500 Hz`: `-24.62 dB` · `8,000 Hz`: `-240.00 dB` · `10,000 Hz`: `-118.61 dB` · `12,000 Hz`: `-107.73 dB`
- **44.1 kHz -> 16 kHz (`91` taps, `160` phases):**
  - `1,000 Hz`: `0.00 dB` · `4,000 Hz`: `0.00 dB` · `5,500 Hz`: `0.00 dB`
  - `6,500 Hz`: **`-2.54 dB`** · `6,800 Hz`: **`-6.02 dB`** · `7,000 Hz`: **`-9.64 dB`**
  - `7,500 Hz`: `-25.27 dB` · `8,000 Hz`: `-126.48 dB` · `10,000 Hz`: `-93.24 dB` · `12,000 Hz`: `-98.92 dB`

---

## 3. Upgraded Kaiser Polyphase FIR Design & Benchmark Verification

**Upgraded Parameters (`createBandlimitedResampler` in `pcm-capture-worklet.js`):**

- Window: Kaiser (`β = 6.8`), `halfOutCycles = 36`, cutoff `7,480 Hz` (downsampling to `16,000 Hz`; `0.45 * srcRate` when upsampling).
- **48 kHz -> 16 kHz:** `217` taps (`halfWidth = 108`), `1` rational phase, group delay `2.25 ms`, CPU time `4.047 ms/sec` (`0.405%` single core).
- **44.1 kHz -> 16 kHz:** `201` taps (`halfWidth = 100`), `160` exact rational phases (`gcd = 100`), group delay `2.268 ms`, CPU time `3.658 ms/sec` (`0.366%` single core).
- **Safety & Diagnostics:** Input `NaN`/`Infinity` scrubbing prior to FIR delay line, `[-1, 1]` output bounding, `deviceTrackSampleRate` + `audioContext.sampleRate` propagation, input vs output RMS, clipping & non-finite sample counters, and `'flush'` support.

### DSP Comparison (Identical 10s & Sweep Inputs)

| Rate         | Resampler             | 0.3–5 kHz Gain | 6.5 kHz Gain  | 7.0 kHz Gain  | 8–20 kHz Stopband  | Sample Error (10s) | CPU / 1s Audio |
| :----------- | :-------------------- | :------------- | :------------ | :------------ | :----------------- | :----------------- | :------------- |
| **48 kHz**   | Blackman (Baseline)   | `0.00 dB`      | `-2.59 dB`    | `-9.55 dB`    | `<= -92.63 dB`     | `0`                | `1.891 ms`     |
| **48 kHz**   | **Kaiser (Upgraded)** | **`0.00 dB`**  | **`0.00 dB`** | **`0.00 dB`** | **`<= -86.90 dB`** | **`0`**            | `4.047 ms`     |
| **44.1 kHz** | Blackman (Baseline)   | `0.00 dB`      | `-2.54 dB`    | `-9.64 dB`    | `<= -93.24 dB`     | `0`                | `1.929 ms`     |
| **44.1 kHz** | **Kaiser (Upgraded)** | **`0.00 dB`**  | **`0.00 dB`** | **`0.00 dB`** | **`<= -86.85 dB`** | **`0`**            | `3.658 ms`     |

### Whisper `base.en` + Silero VAD Comparison (9 Items: 6 Kokoro Corpus + 3 Human WAVs)

- **Clean band-limited speech (`48 kHz`):** Mean WER remained equal (`0.1338` Linear, `0.1338` Blackman, `0.1338` Kaiser 48k, `0.1338` Kaiser 44.1k), while Kaiser held `0.0371` CER vs Blackman `0.0405` CER and maintained `seqContinuous: true` (`0` dropped/duplicate frames, `~2.39–2.51 ms` worklet latency).
- **Out-of-band `11.5 kHz` ultrasonic interference stress (`48 kHz`):**
  - Mean WER: **Linear `0.2348` -> Kaiser `0.1338`**.
  - On `en_quiet_01`: **Linear collapsed to `0.9091` WER (`0.9600` CER)** due to `11.5 kHz` aliasing folding into `4.5 kHz` speech formants, while **Kaiser maintained `0.0000` WER (`0.0000` CER)**.
