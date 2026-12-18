import {
  VOICE_SAMPLE_RATE,
  type AudioFrameMeta,
  type AudioInputDeviceInfo,
  type AudioResamplerFilterInfo,
  type VoicePermissionState
} from '../../../shared/voice'

export interface CaptureErrorInfo {
  code:
    'PERMISSION_DENIED' | 'NO_MICROPHONE' | 'DEVICE_DISCONNECTED' | 'DEVICE_BUSY' | 'CAPTURE_FAILED'
  permissionState?: VoicePermissionState
  message: string
}

export function classifyCaptureError(error: unknown): CaptureErrorInfo {
  const errName = error instanceof DOMException || error instanceof Error ? error.name : ''
  const rawMsg = error instanceof Error ? error.message : String(error ?? '')

  if (
    errName === 'NotAllowedError' ||
    errName === 'PermissionDeniedError' ||
    errName === 'SecurityError'
  ) {
    return {
      code: 'PERMISSION_DENIED',
      permissionState: 'denied',
      message:
        'Microphone access was denied. Allow microphone access in GRAVO and Windows Privacy Settings (Settings > Privacy & security > Microphone).'
    }
  }

  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return {
      code: 'NO_MICROPHONE',
      message: 'No microphone input device was found on this system.'
    }
  }

  if (errName === 'NotReadableError' || errName === 'TrackStartError') {
    return {
      code: 'DEVICE_BUSY',
      message:
        'Could not open microphone. It may be in use by another app or blocked by Windows Microphone Privacy settings.'
    }
  }

  if (errName === 'OverconstrainedError') {
    return {
      code: 'DEVICE_DISCONNECTED',
      message: 'The selected microphone is no longer available.'
    }
  }

  return {
    code: 'CAPTURE_FAILED',
    message: rawMsg
      ? `Microphone capture failed: ${rawMsg}`
      : 'Microphone capture initialization failed.'
  }
}

export type { AudioFrameMeta }

export interface AudioCaptureCallbacks {
  onFrame: (samples: Float32Array, rmsLevel: number, meta?: AudioFrameMeta) => void
  onError: (info: CaptureErrorInfo) => void
  onDevicesChanged?: (devices: AudioInputDeviceInfo[]) => void
  onDiagnostic?: (event: {
    stage: string
    ok: boolean
    trackCount?: number
    readyState?: string
    ctxState?: string
    deviceSampleRate?: number
    deviceTrackSampleRate?: number
    sampleRateMismatch?: boolean
  }) => void
}

export interface AudioCaptureController {
  enumerateAudioInputs(): Promise<AudioInputDeviceInfo[]>
  startCapture(deviceId?: string): Promise<void>
  ensureCapturing(deviceId?: string): Promise<void>
  stopCapture(): Promise<void>
  isCapturing(): boolean
  dispose(): void
}

export function createAudioCaptureController(
  callbacks: AudioCaptureCallbacks
): AudioCaptureController {
  let mediaStream: MediaStream | null = null
  let audioContext: AudioContext | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let workletNode: AudioWorkletNode | null = null
  let capturing = false
  let capturedDeviceId = 'default'

  async function enumerateAudioInputs(): Promise<AudioInputDeviceInfo[]> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return []
    }
    const devices = await navigator.mediaDevices.enumerateDevices()
    const audioInputs = devices.filter((d) => d.kind === 'audioinput')
    return audioInputs.map((d, idx) => ({
      deviceId: d.deviceId,
      label:
        d.label.trim() ||
        (d.deviceId === 'default' ? 'System Default Microphone' : `Microphone ${idx + 1}`),
      isDefault: d.deviceId === 'default' || idx === 0
    }))
  }

  const handleDeviceChange = (): void => {
    void enumerateAudioInputs()
      .then((list) => {
        callbacks.onDevicesChanged?.(list)
        if (capturing && list.length === 0) {
          void stopCapture().then(() => {
            callbacks.onError({
              code: 'DEVICE_DISCONNECTED',
              message: 'Microphone disconnected.'
            })
          })
        }
      })
      .catch(() => {})
  }

  const handleBeforeUnload = (): void => {
    void stopCapture()
  }

  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', handleBeforeUnload)
  }

  async function cleanupAudioGraph(): Promise<void> {
    capturing = false

    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: 'stop' })
        workletNode.port.onmessage = null
        workletNode.disconnect()
      } catch {
        // Ignore teardown errors.
      }
      workletNode = null
    }

    if (sourceNode) {
      try {
        sourceNode.disconnect()
      } catch {
        // Ignore.
      }
      sourceNode = null
    }

    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        track.onended = null
        try {
          track.stop()
        } catch {
          // Ignore.
        }
      }
      mediaStream = null
    }

    if (audioContext) {
      try {
        await audioContext.close()
      } catch {
        // Ignore.
      }
      audioContext = null
    }
  }

  async function startCapture(deviceId?: string): Promise<void> {
    await cleanupAudioGraph()

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      const err: CaptureErrorInfo = {
        code: 'CAPTURE_FAILED',
        message: 'Web media capture APIs are unavailable in this environment.'
      }
      callbacks.onError(err)
      throw new Error(err.message)
    }

    try {
      const requestedDeviceId = deviceId || 'default'
      capturedDeviceId = requestedDeviceId
      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : {})
      }

      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false
      })

      const tracks = mediaStream.getAudioTracks()
      if (tracks.length === 0) {
        throw new DOMException('No audio track returned.', 'NotFoundError')
      }
      const trackSettings =
        typeof tracks[0]?.getSettings === 'function' ? tracks[0].getSettings() : undefined
      const deviceTrackSampleRate =
        typeof trackSettings?.sampleRate === 'number' && Number.isFinite(trackSettings.sampleRate)
          ? trackSettings.sampleRate
          : undefined
      callbacks.onDiagnostic?.({
        stage: 'get_user_media',
        ok: true,
        trackCount: tracks.length,
        readyState: tracks[0]?.readyState,
        deviceTrackSampleRate
      })

      for (const track of tracks) {
        track.onended = () => {
          if (!capturing) return
          void cleanupAudioGraph().then(() => {
            callbacks.onError({
              code: 'DEVICE_DISCONNECTED',
              message: 'Microphone was disconnected during capture.'
            })
          })
        }
      }

      // Use native device sample rate and resample in AudioWorklet to 16 kHz mono Float32.
      audioContext = new AudioContext({ latencyHint: 'interactive' })
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      const workletUrl = new URL('./pcm-capture-worklet.js', window.location.href).toString()
      await audioContext.audioWorklet.addModule(workletUrl)
      callbacks.onDiagnostic?.({
        stage: 'audio_context_worklet_init',
        ok: true,
        ctxState: audioContext.state,
        deviceSampleRate: audioContext.sampleRate,
        deviceTrackSampleRate,
        sampleRateMismatch:
          deviceTrackSampleRate !== undefined && deviceTrackSampleRate !== audioContext.sampleRate
      })

      sourceNode = audioContext.createMediaStreamSource(mediaStream)
      workletNode = new AudioWorkletNode(audioContext, 'gravo-pcm-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        processorOptions: {
          sourceSampleRate: audioContext.sampleRate
        }
      })

      capturing = true
      workletNode.port.onmessage = (
        event: MessageEvent<{
          type?: string
          samples?: Float32Array
          rmsLevel?: number
          seq?: number
          sourceSampleRate?: number
          inputRms?: number
          outputRms?: number
          inputSampleCount?: number
          outputSampleCount?: number
          inputClippedCount?: number
          outputClippedCount?: number
          nonFiniteInputCount?: number
          resamplingLatencyMs?: number
          filterConfig?: AudioResamplerFilterInfo
        }>
      ) => {
        if (!capturing) return
        const payload = event.data
        if (!payload || payload.type !== 'frame' || !(payload.samples instanceof Float32Array)) {
          return
        }
        const rms =
          typeof payload.rmsLevel === 'number' && Number.isFinite(payload.rmsLevel)
            ? Math.min(1, Math.max(0, payload.rmsLevel))
            : 0
        callbacks.onFrame(payload.samples, rms, {
          seq: payload.seq,
          sourceSampleRate: payload.sourceSampleRate,
          deviceTrackSampleRate,
          inputRms: payload.inputRms,
          outputRms: payload.outputRms,
          inputSampleCount: payload.inputSampleCount,
          outputSampleCount: payload.outputSampleCount,
          inputClippedCount: payload.inputClippedCount,
          outputClippedCount: payload.outputClippedCount,
          nonFiniteInputCount: payload.nonFiniteInputCount,
          resamplingLatencyMs: payload.resamplingLatencyMs,
          ...(payload.seq === 1 && payload.filterConfig
            ? { filterConfig: payload.filterConfig }
            : {})
        })
      }

      sourceNode.connect(workletNode)

      // Refresh device list now that permission has been granted so labels populate.
      const updatedDevices = await enumerateAudioInputs()
      callbacks.onDevicesChanged?.(updatedDevices)
    } catch (error) {
      await cleanupAudioGraph()
      const classified = classifyCaptureError(error)
      callbacks.onError(classified)
      throw new Error(classified.message, { cause: error })
    }
  }

  async function ensureCapturing(deviceId?: string): Promise<void> {
    const requestedDeviceId = deviceId || 'default'
    const tracks = mediaStream?.getAudioTracks() ?? []
    const hasLiveTrack = tracks.some((t) => t.readyState === 'live')
    if (
      capturing &&
      capturedDeviceId === requestedDeviceId &&
      hasLiveTrack &&
      audioContext &&
      audioContext.state !== 'closed'
    ) {
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }
      return
    }
    await startCapture(deviceId)
  }

  async function stopCapture(): Promise<void> {
    await cleanupAudioGraph()
  }

  return {
    enumerateAudioInputs,
    startCapture,
    ensureCapturing,
    stopCapture,
    isCapturing: () => capturing,
    dispose: () => {
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
        navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', handleBeforeUnload)
      }
      void cleanupAudioGraph()
    }
  }
}

export { VOICE_SAMPLE_RATE }
