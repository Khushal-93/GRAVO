import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { IpcMain } from 'electron'
import { createBackendServices } from '../src/main/backend'
import { registerIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import {
  evaluateMediaPermissionCheck,
  evaluateMediaPermissionRequest
} from '../src/main/backend/security/mediaPermissions'
import {
  validateAudioFramePacket,
  validateReportVoiceDeviceStatusRequest,
  validateSelectVoiceDeviceRequest,
  validateStartVoiceSessionRequest,
  validateStopVoiceSessionRequest
} from '../src/main/backend/validators'
import { GRAVO_IPC_CHANNELS } from '../src/shared/ipc'
import { VOICE_MAX_FRAME_SAMPLES, VOICE_SAMPLE_RATE } from '../src/shared/voice'

test('voice session and device validators reject invalid inputs and enforce bounds', () => {
  assert.equal(validateStartVoiceSessionRequest({ sampleRate: VOICE_SAMPLE_RATE }).ok, true)
  assert.equal(
    validateStartVoiceSessionRequest({ sampleRate: VOICE_SAMPLE_RATE, deviceId: 'mic-1' }).ok,
    true
  )
  assert.equal(validateStartVoiceSessionRequest({ sampleRate: 48000 }).ok, false)
  assert.equal(validateStartVoiceSessionRequest({ sampleRate: 16000, extra: true }).ok, false)
  assert.equal(validateStartVoiceSessionRequest({ sampleRate: 16000, deviceId: '' }).ok, false)

  assert.equal(
    validateStopVoiceSessionRequest({ sessionId: 'session_12345678', reason: 'user_stop' }).ok,
    true
  )
  assert.equal(validateStopVoiceSessionRequest({ sessionId: 'short' }).ok, false)
  assert.equal(validateStopVoiceSessionRequest({ sessionId: 'bad id with spaces!!' }).ok, false)
  assert.equal(
    validateStopVoiceSessionRequest({ sessionId: 'session_12345678', reason: 'shell_exec' }).ok,
    false
  )

  assert.equal(
    validateSelectVoiceDeviceRequest({ deviceId: 'default', label: 'Built-in Mic' }).ok,
    true
  )
  assert.equal(validateSelectVoiceDeviceRequest({ deviceId: '' }).ok, false)
  assert.equal(validateSelectVoiceDeviceRequest({ deviceId: 'default', extra: 1 }).ok, false)

  assert.equal(
    validateReportVoiceDeviceStatusRequest({
      micAvailable: true,
      permissionState: 'granted'
    }).ok,
    true
  )
  assert.equal(validateReportVoiceDeviceStatusRequest({ micAvailable: 'yes' }).ok, false)
  assert.equal(
    validateReportVoiceDeviceStatusRequest({ micAvailable: true, permissionState: 'root' }).ok,
    false
  )
})

test('validateAudioFramePacket rejects invalid sample rates, oversized frames, and stale session IDs', () => {
  const activeSession = 'session_valid_001'
  const validFrame = new Float32Array(512)

  assert.equal(
    validateAudioFramePacket(
      { sessionId: activeSession, sampleRate: VOICE_SAMPLE_RATE, samples: validFrame },
      activeSession
    ).ok,
    true
  )

  assert.equal(
    validateAudioFramePacket(
      { sessionId: activeSession, sampleRate: VOICE_SAMPLE_RATE, samples: validFrame },
      null
    ).ok,
    false
  )
  assert.equal(
    validateAudioFramePacket(
      { sessionId: 'stale_session_000', sampleRate: VOICE_SAMPLE_RATE, samples: validFrame },
      activeSession
    ).ok,
    false
  )
  assert.equal(
    validateAudioFramePacket(
      { sessionId: activeSession, sampleRate: 44100, samples: validFrame },
      activeSession
    ).ok,
    false
  )
  assert.equal(
    validateAudioFramePacket(
      {
        sessionId: activeSession,
        sampleRate: VOICE_SAMPLE_RATE,
        samples: new Float32Array(VOICE_MAX_FRAME_SAMPLES + 1)
      },
      activeSession
    ).ok,
    false
  )
  assert.equal(
    validateAudioFramePacket(
      { sessionId: activeSession, sampleRate: VOICE_SAMPLE_RATE, samples: new Float32Array(0) },
      activeSession
    ).ok,
    false
  )
  assert.equal(
    validateAudioFramePacket(
      { sessionId: activeSession, sampleRate: VOICE_SAMPLE_RATE, samples: new Int16Array(512) },
      activeSession
    ).ok,
    false
  )

  const dirtySamples = new Float32Array(512).fill(0.25)
  dirtySamples[0] = Number.NaN
  dirtySamples[1] = 2.5
  dirtySamples[2] = -2.5
  const sanitizedCheck = validateAudioFramePacket(
    {
      sessionId: activeSession,
      sampleRate: VOICE_SAMPLE_RATE,
      samples: dirtySamples,
      seq: 3,
      sourceSampleRate: 48000,
      deviceTrackSampleRate: 48000,
      resamplingLatencyMs: 2.35,
      filterConfig: {
        windowType: 'kaiser',
        beta: 6.8,
        cutoffHz: 7480,
        taps: 217,
        phaseCount: 1,
        groupDelayMs: 2.25
      }
    },
    activeSession
  )
  assert.equal(sanitizedCheck.ok, true)
  if (sanitizedCheck.ok) {
    assert.equal(sanitizedCheck.value.samples[0], 0)
    assert.equal(sanitizedCheck.value.samples[1], 1)
    assert.equal(sanitizedCheck.value.samples[2], -1)
    assert.equal(sanitizedCheck.value.deviceTrackSampleRate, 48000)
    assert.equal(sanitizedCheck.value.filterConfig?.windowType, 'kaiser')
  }
})

test('media permission policy enforces audio-only, trusted origin/frame, and active user-initiated session', () => {
  let activeCapture = false
  const ctx = {
    isDev: true,
    devServerOrigin: 'http://localhost:5173',
    expectedWebContentsId: 10,
    isUserInitiatedAudioActive: () => activeCapture
  }

  // Denied when user has not clicked mic (activeCapture = false)
  assert.equal(
    evaluateMediaPermissionCheck(
      {
        webContentsId: 10,
        permission: 'media',
        requestingOrigin: 'http://localhost:5173',
        mediaType: 'audio',
        isMainFrame: true
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'media',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio'],
        isMainFrame: true
      },
      ctx
    ),
    false
  )

  activeCapture = true

  // Allowed when audio-only from trusted main frame during active user session
  assert.equal(
    evaluateMediaPermissionCheck(
      {
        webContentsId: 10,
        permission: 'media',
        requestingOrigin: 'http://localhost:5173',
        mediaType: 'audio',
        isMainFrame: true
      },
      ctx
    ),
    true
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'media',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio'],
        isMainFrame: true
      },
      ctx
    ),
    true
  )

  // Always deny video, untrusted origin, wrong webContents, subframe, or unrelated permissions
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'media',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio', 'video'],
        isMainFrame: true
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionCheck(
      {
        webContentsId: 10,
        permission: 'media',
        requestingOrigin: 'http://localhost:5173',
        mediaType: 'video',
        isMainFrame: true
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'media',
        requestingUrl: 'https://evil.example/index.html',
        mediaTypes: ['audio'],
        isMainFrame: true
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 99,
        permission: 'media',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio'],
        isMainFrame: true
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'media',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio'],
        isMainFrame: false
      },
      ctx
    ),
    false
  )
  assert.equal(
    evaluateMediaPermissionRequest(
      {
        webContentsId: 10,
        permission: 'notifications',
        requestingUrl: 'http://localhost:5173/index.html',
        mediaTypes: ['audio'],
        isMainFrame: true
      },
      ctx
    ),
    false
  )
})

test('registerIpcHandlers rejects voice IPC calls without senderFrame and logger redacts audio/transcript metadata', async () => {
  const logs: LogRecord[] = []
  const logger = createAppLogger({ isDev: false, sink: (r) => logs.push(r) })
  logger.info('voice', 'Attempted log', {
    transcript: 'secret spoken words',
    samples: [0.1, 0.2],
    pcm: 'raw',
    audio: 'blob'
  })
  assert.equal(logs[0].meta?.['transcript'], '[REDACTED]')
  assert.equal(logs[0].meta?.['samples'], '[REDACTED]')
  assert.equal(logs[0].meta?.['pcm'], '[REDACTED]')
  assert.equal(logs[0].meta?.['audio'], '[REDACTED]')

  const services = createBackendServices({
    runtimeEnv: { appName: 'GRAVO', appVersion: '1.0.0', isPackaged: false, isDev: false },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.7.2',
      chromeVersion: '134.0.0.0',
      nodeVersion: '22.17.1',
      getUptimeSeconds: () => 1
    },
    logger
  })

  const registered = new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>()
  const fakeIpcMain = {
    removeHandler: (channel: string) => registered.delete(channel),
    handle: (channel: string, fn: (event: unknown, payload?: unknown) => Promise<unknown>) => {
      registered.set(channel, fn)
    }
  } as unknown as IpcMain

  registerIpcHandlers(fakeIpcMain, services)

  const voiceHandler = registered.get(GRAVO_IPC_CHANNELS.VOICE_START_SESSION)
  assert.ok(voiceHandler)
  const denied = (await voiceHandler({ senderFrame: null }, { sampleRate: 16000 })) as {
    ok: boolean
    error?: { code: string }
  }
  assert.equal(denied.ok, false)
  assert.equal(denied.error?.code, 'UNAUTHORIZED')

  // Guard against Electron MessagePortMain ArrayBuffer-transfer bug (returns null event.data in Main)
  const preloadSrc = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
  assert.equal(preloadSrc.includes('[copy.buffer]'), false)
})
