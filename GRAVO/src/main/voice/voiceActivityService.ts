import {
  VOICE_BARGE_IN_CONFIRM_FRAMES,
  VOICE_BARGE_IN_MIN_RMS,
  VOICE_END_OF_TURN_SILENCE_SEC,
  VOICE_FRAME_SAMPLES,
  VOICE_INITIAL_SILENCE_TIMEOUT_MS,
  VOICE_MAX_FRAME_SAMPLES,
  VOICE_MAX_UTTERANCE_SEC,
  VOICE_MIN_SPEECH_DURATION_SEC,
  VOICE_PRE_SPEECH_MS,
  VOICE_SAMPLE_RATE,
  VOICE_VAD_THRESHOLD,
  type VoiceEventType,
  type VoiceSessionMode
} from '../../shared/voice'

export interface VadEngineInstance {
  acceptWaveform(samples: Float32Array): void
  isEmpty(): boolean
  isDetected(): boolean
  front(enableExternalBuffer?: boolean): { start: number; samples: Float32Array }
  pop(): void
  clear(): void
  reset(): void
  flush(): void
}

export interface CircularBufferInstance {
  push(samples: Float32Array): void
  get(startIndex: number, n: number, enableExternalBuffer?: boolean): Float32Array
  pop(n: number): void
  size(): number
  head(): number
  reset(): void
}

export interface SherpaVadFactory {
  createVad(config: {
    sileroVad: {
      model: string
      threshold: number
      minSilenceDuration: number
      minSpeechDuration: number
      windowSize: number
      maxSpeechDuration: number
    }
    sampleRate: number
    numThreads: number
    provider: string
    debug: boolean
  }): VadEngineInstance
  createCircularBuffer(capacity: number): CircularBufferInstance
}

export interface VadProcessedResult {
  rmsLevel: number
  speechActive: boolean
  events: Array<{
    type: VoiceEventType
    rmsLevel?: number
    sampleCount?: number
    bargeIn?: boolean
    completedSegment?: Float32Array
    message?: string
  }>
}

export function computeNormalizedRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]
    sumSq += s * s
  }
  const rms = Math.sqrt(sumSq / samples.length)
  if (!Number.isFinite(rms) || rms < 0.002) {
    return 0
  }
  // Scale typical conversational speech RMS (~0.01–0.25) smoothly into [0, 1].
  return Math.min(1, Math.max(0, rms * 4.5))
}

export interface VoiceSessionStartOptions {
  nowMs?: number
  mode?: VoiceSessionMode
  suppressSilenceTimeout?: boolean
}

export interface VoiceActivityService {
  startSession(nowMsOrOptions?: number | VoiceSessionStartOptions): void
  setSilenceTimeoutSuppressed(suppressed: boolean, nowMs?: number): void
  processFrame(samples: Float32Array, nowMs?: number): VadProcessedResult
  stopSession(): void
  dispose(): void
}

export function createVoiceActivityService(deps: {
  modelPath: string
  factory: SherpaVadFactory
  initialSilenceTimeoutMs?: number
  maxUtteranceSec?: number
  preSpeechMs?: number
}): VoiceActivityService {
  const initialSilenceTimeoutMs = deps.initialSilenceTimeoutMs ?? VOICE_INITIAL_SILENCE_TIMEOUT_MS
  const maxUtteranceSamples = (deps.maxUtteranceSec ?? VOICE_MAX_UTTERANCE_SEC) * VOICE_SAMPLE_RATE
  const preSpeechCapacitySamples = Math.round(
    ((deps.preSpeechMs ?? VOICE_PRE_SPEECH_MS) / 1000) * VOICE_SAMPLE_RATE
  )
  // Keep enough rolling session samples in lockstep with VAD monotonic segment.start
  // so up to maxUtteranceSamples + preSpeechCapacitySamples can be recovered without overlap.
  const maxRetainedSessionSamples =
    maxUtteranceSamples + preSpeechCapacitySamples + VOICE_FRAME_SAMPLES * 4
  const circularBufferCapacity = maxRetainedSessionSamples + VOICE_MAX_FRAME_SAMPLES

  const vad = deps.factory.createVad({
    sileroVad: {
      model: deps.modelPath,
      threshold: VOICE_VAD_THRESHOLD,
      minSilenceDuration: VOICE_END_OF_TURN_SILENCE_SEC,
      minSpeechDuration: VOICE_MIN_SPEECH_DURATION_SEC,
      windowSize: VOICE_FRAME_SAMPLES,
      maxSpeechDuration: deps.maxUtteranceSec ?? VOICE_MAX_UTTERANCE_SEC
    },
    sampleRate: VOICE_SAMPLE_RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: false
  })

  const sessionBuffer = deps.factory.createCircularBuffer(circularBufferCapacity)

  let sessionStartedAtMs = 0
  let speechDetectedInSession = false
  let currentlyInSpeech = false
  let activeSpeechSamples = 0
  let silenceTimeoutEmitted = false
  let sessionMode: VoiceSessionMode = 'standard'
  let silenceTimeoutSuppressed = false
  let bargeInConfirmFrames = 0

  function resetState(
    nowMs: number,
    mode: VoiceSessionMode = 'standard',
    suppressSilence = false
  ): void {
    vad.clear()
    vad.reset()
    sessionBuffer.reset()
    sessionStartedAtMs = nowMs
    speechDetectedInSession = false
    currentlyInSpeech = false
    activeSpeechSamples = 0
    silenceTimeoutEmitted = false
    sessionMode = mode
    silenceTimeoutSuppressed = suppressSilence
    bargeInConfirmFrames = 0
  }

  function recoverSegmentWithPreSpeech(segment: {
    start: number
    samples: Float32Array
  }): Float32Array {
    const rawSegment = segment.samples
    if (rawSegment.length === 0) {
      return rawSegment
    }

    if (preSpeechCapacitySamples <= 0 || segment.start <= 0) {
      return rawSegment.length > maxUtteranceSamples
        ? rawSegment.slice(0, maxUtteranceSamples)
        : rawSegment
    }

    const bufferHead = sessionBuffer.head()
    const bufferSize = sessionBuffer.size()
    const bufferEnd = bufferHead + bufferSize
    const requestedPreStart = Math.max(0, segment.start - preSpeechCapacitySamples)
    const preStart = Math.max(bufferHead, requestedPreStart)
    const preCount = Math.max(0, Math.min(preSpeechCapacitySamples, segment.start - preStart))

    let preSlice: Float32Array = new Float32Array(0)
    if (preCount > 0 && preStart >= bufferHead && preStart + preCount <= bufferEnd) {
      const candidate = sessionBuffer.get(preStart, preCount, false)
      if (candidate.length > 0) {
        // Double-check boundary alignment if buffer retains samples at segment.start.
        preSlice = candidate.length > preCount ? candidate.subarray(0, preCount) : candidate
      }
    }

    if (preSlice.length === 0) {
      return rawSegment.length > maxUtteranceSamples
        ? rawSegment.slice(0, maxUtteranceSamples)
        : rawSegment
    }

    const maxRawLen = Math.max(0, maxUtteranceSamples - preSlice.length)
    const boundedRaw =
      rawSegment.length > maxRawLen ? rawSegment.subarray(0, maxRawLen) : rawSegment
    const combined = new Float32Array(preSlice.length + boundedRaw.length)
    combined.set(preSlice, 0)
    combined.set(boundedRaw, preSlice.length)
    return combined
  }

  return {
    startSession(nowMsOrOptions?: number | VoiceSessionStartOptions): void {
      if (typeof nowMsOrOptions === 'number') {
        resetState(nowMsOrOptions, 'standard', false)
      } else {
        const opts = nowMsOrOptions ?? {}
        resetState(
          opts.nowMs ?? Date.now(),
          opts.mode ?? 'standard',
          Boolean(opts.suppressSilenceTimeout)
        )
      }
    },

    setSilenceTimeoutSuppressed(suppressed: boolean, nowMs = Date.now()): void {
      if (silenceTimeoutSuppressed && !suppressed) {
        // Begin fresh silence countdown once assistant audio stops.
        sessionStartedAtMs = nowMs
        silenceTimeoutEmitted = false
      }
      silenceTimeoutSuppressed = suppressed
    },

    processFrame(samples: Float32Array, nowMs = Date.now()): VadProcessedResult {
      const rmsLevel = computeNormalizedRms(samples)
      const events: VadProcessedResult['events'] = []

      // Maintain bounded monotonic sample history aligned 1:1 with vad.front().start.
      sessionBuffer.push(samples)
      const overflow = sessionBuffer.size() - maxRetainedSessionSamples
      if (overflow > 0) {
        sessionBuffer.pop(overflow)
      }

      vad.acceptWaveform(samples)
      const detected = vad.isDetected()

      if (sessionMode === 'barge_in') {
        if (detected && rmsLevel >= VOICE_BARGE_IN_MIN_RMS) {
          bargeInConfirmFrames += 1
        } else if (!detected) {
          bargeInConfirmFrames = 0
        }

        if (bargeInConfirmFrames >= VOICE_BARGE_IN_CONFIRM_FRAMES) {
          sessionMode = 'standard'
          silenceTimeoutSuppressed = false
          currentlyInSpeech = true
          speechDetectedInSession = true
          activeSpeechSamples = samples.length * bargeInConfirmFrames
          events.push({ type: 'speech-start', rmsLevel, bargeIn: true })
        }

        while (!vad.isEmpty()) {
          if (sessionMode === 'barge_in') {
            // Discard transient sub-threshold acoustic spikes before barge-in confirmation.
            vad.pop()
          } else {
            const segment = vad.front(false)
            vad.pop()
            const completedSegment = recoverSegmentWithPreSpeech(segment)
            currentlyInSpeech = false
            activeSpeechSamples = 0
            events.push({
              type: 'speech-end',
              sampleCount: completedSegment.length,
              ...(completedSegment.length > 0 ? { completedSegment } : {}),
              rmsLevel: 0
            })
          }
        }

        if (
          sessionMode === 'barge_in' &&
          !silenceTimeoutSuppressed &&
          !speechDetectedInSession &&
          !silenceTimeoutEmitted &&
          nowMs - sessionStartedAtMs >= initialSilenceTimeoutMs
        ) {
          silenceTimeoutEmitted = true
          events.push({
            type: 'silence',
            rmsLevel: 0,
            message: 'No speech detected within 8 seconds.'
          })
        }

        return {
          rmsLevel: sessionMode === 'standard' && detected ? rmsLevel : 0,
          speechActive: sessionMode === 'standard' && detected,
          events
        }
      }

      if (detected && !currentlyInSpeech) {
        currentlyInSpeech = true
        speechDetectedInSession = true
        activeSpeechSamples = samples.length
        events.push({ type: 'speech-start', rmsLevel })
      } else if (detected && currentlyInSpeech) {
        activeSpeechSamples += samples.length
        if (activeSpeechSamples >= maxUtteranceSamples) {
          vad.flush()
          currentlyInSpeech = false
          activeSpeechSamples = 0
        }
      } else if (!detected && currentlyInSpeech) {
        currentlyInSpeech = false
        activeSpeechSamples = 0
      }

      while (!vad.isEmpty()) {
        const segment = vad.front(false)
        vad.pop()
        const completedSegment = recoverSegmentWithPreSpeech(segment)
        currentlyInSpeech = false
        activeSpeechSamples = 0
        events.push({
          type: 'speech-end',
          sampleCount: completedSegment.length,
          ...(completedSegment.length > 0 ? { completedSegment } : {}),
          rmsLevel: 0
        })
      }

      if (
        !silenceTimeoutSuppressed &&
        !speechDetectedInSession &&
        !silenceTimeoutEmitted &&
        nowMs - sessionStartedAtMs >= initialSilenceTimeoutMs
      ) {
        silenceTimeoutEmitted = true
        events.push({
          type: 'silence',
          rmsLevel: 0,
          message: 'No speech detected within 8 seconds.'
        })
      }

      return {
        rmsLevel: detected ? rmsLevel : 0,
        speechActive: detected,
        events
      }
    },

    stopSession(): void {
      vad.clear()
      vad.reset()
      sessionBuffer.reset()
      speechDetectedInSession = false
      currentlyInSpeech = false
      activeSpeechSamples = 0
      silenceTimeoutEmitted = false
      sessionMode = 'standard'
      silenceTimeoutSuppressed = false
      bargeInConfirmFrames = 0
    },

    dispose(): void {
      vad.clear()
      vad.reset()
      sessionBuffer.reset()
    }
  }
}
