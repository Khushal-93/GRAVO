import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  app,
  shell,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  session,
  utilityProcess,
  type MediaAccessPermissionRequest
} from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { createBackendServices, type BackendServices } from './backend'
import { loadMainEnvironment } from './backend/envLoader'
import { registerIpcHandlers } from './backend/ipcRouter'
import { createAppLogger } from './backend/logger'
import { resolveDefaultDatabasePath } from './database/databaseConnection'
import {
  evaluateMediaPermissionCheck,
  evaluateMediaPermissionRequest
} from './backend/security/mediaPermissions'
import { resolveDefaultSttModelDir } from './voice/sttModelManager'
import { resolveDefaultTtsModelDir } from './voice/ttsModelManager'
import { GRAVO_VOICE_EVENT_CHANNELS } from '../shared/ipc'

let mainWindowRef: BrowserWindow | null = null
let backendServicesRef: BackendServices | null = null

function resolveSileroVadModelPath(): string | null {
  const candidates = [
    join(app.getAppPath(), 'resources/voice/vad/silero_vad.onnx'),
    join(process.resourcesPath, 'app.asar.unpacked/resources/voice/vad/silero_vad.onnx'),
    join(process.resourcesPath, 'resources/voice/vad/silero_vad.onnx'),
    join(process.cwd(), 'resources/voice/vad/silero_vad.onnx')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function resolveCustomTtsLexiconPath(): string | null {
  const candidates = [
    join(app.getAppPath(), 'resources/voice/tts/custom-lexicon-en.txt'),
    join(process.resourcesPath, 'app.asar.unpacked/resources/voice/tts/custom-lexicon-en.txt'),
    join(process.resourcesPath, 'resources/voice/tts/custom-lexicon-en.txt'),
    join(process.cwd(), 'resources/voice/tts/custom-lexicon-en.txt')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

function getDevServerOrigin(): string | null {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!is.dev || !devUrl) return null
  try {
    return new URL(devUrl).origin
  } catch {
    return null
  }
}

function configureMediaPermissions(services: BackendServices): void {
  const devServerOrigin = getDevServerOrigin()
  const ses = session.defaultSession

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const allowed = evaluateMediaPermissionCheck(
      {
        webContentsId: webContents?.id ?? null,
        permission,
        requestingOrigin,
        mediaType: details.mediaType,
        isMainFrame: details.isMainFrame
      },
      {
        isDev: is.dev,
        devServerOrigin,
        expectedWebContentsId: mainWindowRef?.webContents.id ?? -1,
        isUserInitiatedAudioActive: () => services.voice.isMediaAccessAllowed()
      }
    )
    if (permission === 'media') {
      services.logger.debug('security', 'Stage media_permission_check', {
        stage: 'media_permission_check',
        ok: allowed,
        mediaType: details.mediaType ?? 'unknown'
      })
    }
    return allowed
  })

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaDetails = details as MediaAccessPermissionRequest
    const allowed = evaluateMediaPermissionRequest(
      {
        webContentsId: webContents.id,
        permission,
        requestingUrl: details.requestingUrl,
        mediaTypes: mediaDetails.mediaTypes,
        isMainFrame: details.isMainFrame
      },
      {
        isDev: is.dev,
        devServerOrigin,
        expectedWebContentsId: mainWindowRef?.webContents.id ?? -1,
        isUserInitiatedAudioActive: () => services.voice.isMediaAccessAllowed()
      }
    )
    if (permission === 'media') {
      services.logger.info('security', 'Stage media_permission_request', {
        stage: 'media_permission_request',
        ok: allowed,
        mediaTypes: mediaDetails.mediaTypes
      })
    } else if (!allowed) {
      services.logger.warn('security', 'Denied permission request', {
        permission,
        mediaTypes: mediaDetails.mediaTypes
      })
    }
    callback(allowed)
  })
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#000000',
    title: 'GRAVO',
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  })

  mainWindowRef = mainWindow

  mainWindow.on('closed', () => {
    if (mainWindowRef === mainWindow) {
      mainWindowRef = null
    }
    backendServicesRef?.voice.shutdown()
    backendServicesRef?.tts.shutdown()
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
      shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (is.dev && devUrl && targetUrl.startsWith(devUrl)) {
      return
    }
    event.preventDefault()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.gravo.desktop')

  const logger = createAppLogger({ isDev: is.dev })
  loadMainEnvironment({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    cwd: process.cwd(),
    logger
  })

  const voiceModelPath = resolveSileroVadModelPath()
  if (!voiceModelPath) {
    logger.warn('voice', 'Silero VAD model file not found at startup')
  }

  const backendServices = createBackendServices({
    logger,
    runtimeEnv: {
      appName: 'GRAVO',
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      isDev: is.dev
    },
    processSnapshot: {
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      nodeVersion: process.versions.node,
      getUptimeSeconds: () => process.uptime()
    },
    voiceModelPath,
    voiceSttModelDir: resolveDefaultSttModelDir(app.getPath('appData')),
    voiceWorkerFactory: () =>
      utilityProcess.fork(join(__dirname, './voiceWorker.js'), [], {
        serviceName: 'gravo-voice-vad'
      }),
    voiceChannelFactory: () => new MessageChannelMain(),
    voiceTtsModelDir: resolveDefaultTtsModelDir(app.getPath('appData')),
    voiceTtsCustomLexiconPath: resolveCustomTtsLexiconPath(),
    databasePath: resolveDefaultDatabasePath(app.getPath('userData')),
    ttsWorkerFactory: () =>
      utilityProcess.fork(join(__dirname, './ttsWorker.js'), [], {
        serviceName: 'gravo-voice-tts'
      }),
    onVoiceStateChanged: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.STATE_CHANGED, event)
      }
    },
    onVoiceVadEvent: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.VAD_EVENT, event)
      }
    },
    onVoiceTranscript: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.STT_RESULT, event)
      }
    },
    onVoiceTurnCompleted: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.TURN_COMPLETED, event)
      }
    },
    onTtsStateChanged: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.TTS_STATE_CHANGED, event)
      }
    },
    onTtsAudioChunk: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.TTS_AUDIO_CHUNK, event)
      }
    },
    onTtsStreamCompleted: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.TTS_STREAM_COMPLETED, event)
      }
    },
    onMemoryUpdated: (event) => {
      if (mainWindowRef && !mainWindowRef.isDestroyed()) {
        mainWindowRef.webContents.send(GRAVO_VOICE_EVENT_CHANNELS.MEMORY_UPDATED, event)
      }
    }
  })

  backendServicesRef = backendServices
  if (backendServices.database) {
    try {
      await backendServices.database.initialize()
    } catch (error) {
      logger.error('database', 'Failed to initialize persistent storage at startup', { error })
    }
  }
  configureMediaPermissions(backendServices)
  registerIpcHandlers(ipcMain, backendServices)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  createWindow()

  // Warm up local Kokoro TTS UtilityProcess in the background without blocking startup.
  setTimeout(() => {
    void backendServices.tts.warmUp()
    void backendServices.memory?.retryDeferredExtractions()
  }, 500)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  backendServicesRef?.voice.shutdown()
  backendServicesRef?.tts.shutdown()
  void backendServicesRef?.database?.close()
})

app.on('window-all-closed', () => {
  backendServicesRef?.voice.shutdown()
  backendServicesRef?.tts.shutdown()
  void backendServicesRef?.database?.close()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
