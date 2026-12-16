import assert from 'node:assert/strict'
import test from 'node:test'
import { createBackendServices, type BackendServices } from '../src/main/backend'
import { createIpcHandlers } from '../src/main/backend/ipcRouter'
import { createAppLogger, type LogRecord } from '../src/main/backend/logger'
import { GRAVO_IPC_CHANNELS } from '../src/shared/ipc'

function createTestServices(logSink?: (record: LogRecord) => void): BackendServices {
  const logger = createAppLogger({
    isDev: false,
    sink: logSink ?? (() => {})
  })
  return createBackendServices({
    runtimeEnv: {
      appName: 'GRAVO',
      appVersion: '1.0.0',
      isPackaged: false,
      isDev: false
    },
    processSnapshot: {
      platform: 'win32',
      arch: 'x64',
      electronVersion: '44.7.2',
      chromeVersion: '134.0.0.0',
      nodeVersion: '22.17.1',
      getUptimeSeconds: () => 12.4
    },
    logger,
    mossCredentials: () => ({ projectId: undefined, projectKey: undefined })
  })
}

test('system and provider services report real metadata and honest Not Connected status', async () => {
  const services = createTestServices()
  const handlers = createIpcHandlers(services)

  const appRes = await handlers[GRAVO_IPC_CHANNELS.APP_GET_INFO]()
  assert.equal(appRes.ok, true)
  if (appRes.ok) {
    assert.deepEqual(appRes.data, {
      name: 'GRAVO',
      version: '1.0.0',
      environment: 'production',
      isPackaged: false
    })
  }

  const sysRes = await handlers[GRAVO_IPC_CHANNELS.SYSTEM_GET_STATUS]()
  assert.equal(sysRes.ok, true)
  if (sysRes.ok) {
    const data = sysRes.data as {
      backendAvailable: boolean
      providerConnectionState: string
      providers: Array<{ id: string; statusLabel: string }>
    }
    assert.equal(data.backendAvailable, true)
    assert.equal(data.providerConnectionState, 'not_connected')
    assert.deepEqual(
      data.providers.map((p) => [p.id, p.statusLabel]),
      [
        ['moss', 'Not Connected'],
        ['ollama', 'Standby (Fallback)']
      ]
    )
  }
})

test('conversation and task services return honest unavailable / not implemented errors', async () => {
  const services = createTestServices()
  const handlers = createIpcHandlers(services)

  const saveRes = await handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SAVE_DRAFT]({
    text: 'Draft command'
  })
  assert.equal(saveRes.ok, true)

  const promptRes = await handlers[GRAVO_IPC_CHANNELS.CONVERSATIONS_SEND_PROMPT]({
    prompt: 'Draft command'
  })
  assert.equal(promptRes.ok, false)
  if (!promptRes.ok) {
    assert.equal(promptRes.error.code, 'UNAUTHORIZED')
  }

  const taskStatusRes = await handlers[GRAVO_IPC_CHANNELS.TASKS_GET_STATUS]()
  assert.equal(taskStatusRes.ok, true)
  if (taskStatusRes.ok) {
    assert.equal((taskStatusRes.data as { available: boolean }).available, false)
  }

  const taskCreateRes = await handlers[GRAVO_IPC_CHANNELS.TASKS_CREATE]({
    goal: 'Open notepad'
  })
  assert.equal(taskCreateRes.ok, false)
  if (!taskCreateRes.ok) {
    assert.equal(taskCreateRes.error.code, 'NOT_IMPLEMENTED')
  }
})

test('IPC router rejects invalid arguments and isolates unexpected internal errors', async () => {
  const logs: LogRecord[] = []
  const services = createTestServices((record) => logs.push(record))
  services.config.get = () => {
    throw new Error('Sensitive internal failure')
  }
  const handlers = createIpcHandlers(services)

  const invalidRes = await handlers[GRAVO_IPC_CHANNELS.CONFIG_UPDATE]({ badKey: true })
  assert.equal(invalidRes.ok, false)
  if (!invalidRes.ok) {
    assert.equal(invalidRes.error.code, 'INVALID_ARGUMENT')
  }

  const internalRes = await handlers[GRAVO_IPC_CHANNELS.CONFIG_GET]()
  assert.equal(internalRes.ok, false)
  if (!internalRes.ok) {
    assert.equal(internalRes.error.code, 'INTERNAL_ERROR')
    assert.equal(internalRes.error.message, 'An unexpected backend error occurred.')
  }
  assert.ok(logs.some((entry) => entry.level === 'error' && entry.scope === 'ipc'))
})

test('AppLogger redacts secrets and suppresses debug logs in production mode', () => {
  const prodLogs: LogRecord[] = []
  const prodLogger = createAppLogger({ isDev: false, sink: (r) => prodLogs.push(r) })
  prodLogger.debug('ipc', 'Should not emit in production')
  prodLogger.info('auth', 'Attempted check', {
    apiKey: 'secret-123',
    token: 'tok-abc',
    prompt: 'private user prompt',
    safeField: 'visible'
  })

  assert.equal(prodLogs.length, 1)
  assert.equal(prodLogs[0].meta?.['apiKey'], '[REDACTED]')
  assert.equal(prodLogs[0].meta?.['token'], '[REDACTED]')
  assert.equal(prodLogs[0].meta?.['prompt'], '[REDACTED]')
  assert.equal(prodLogs[0].meta?.['safeField'], 'visible')

  const patternLogs: LogRecord[] = []
  const patternLogger = createAppLogger({ isDev: false, sink: (r) => patternLogs.push(r) })
  patternLogger.error('moss', 'Request failed', {
    error: new Error('Bearer secret_id:secret_key rejected MOSS_PROJECT_KEY=abc123')
  })
  const errObj = patternLogs[0].meta?.['error'] as { message: string }
  assert.equal(errObj.message.includes('secret_id'), false)
  assert.equal(errObj.message.includes('abc123'), false)
})
