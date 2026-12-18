import {
  DEFAULT_SARVAM_LANGUAGE_CODE,
  DEFAULT_SARVAM_SPEAKER,
  DEFAULT_SARVAM_STT_MODE,
  DEFAULT_SPEECH_PROVIDER_CONSENT_SETTINGS,
  DEFAULT_STT_PROVIDER_ID,
  DEFAULT_TTS_PROVIDER_ID,
  type SarvamLanguageCode,
  type SarvamSttMode,
  type SpeechProviderConnectionStatus,
  type SpeechProviderConsentSettings,
  type SpeechProviderPolicyDecision,
  type SpeechProvidersSnapshot,
  type SttProviderId,
  type TtsProviderId
} from '../../shared/speechProviders'
import { sanitizeSarvamKeyterms } from './sarvamAudioAdapter'

const ALLOWED_LANGUAGES = new Set<SarvamLanguageCode>(['en-IN', 'hi-IN', 'mr-IN', 'unknown'])
const ALLOWED_MODES = new Set<SarvamSttMode>(['transcribe', 'codemix', 'translate'])

export interface SpeechProviderRegistry {
  getSettings(): SpeechProviderConsentSettings
  updateSettings(patch: Partial<SpeechProviderConsentSettings>): SpeechProviderConsentSettings
  evaluatePolicy(): SpeechProviderPolicyDecision
  getConnectionStatuses(): readonly SpeechProviderConnectionStatus[]
  getSnapshot(): SpeechProvidersSnapshot
  hasCloudCredentials(): boolean
  getSarvamApiKey(): string | null
}

export function createSpeechProviderRegistry(deps: {
  isLocalWhisperReady: () => boolean
  isLocalKokoroReady: () => boolean
  getSarvamApiKey?: () => string | undefined
  initialSettings?: Partial<SpeechProviderConsentSettings>
}): SpeechProviderRegistry {
  let settings: SpeechProviderConsentSettings = {
    ...DEFAULT_SPEECH_PROVIDER_CONSENT_SETTINGS,
    ...deps.initialSettings
  }

  const getSarvamApiKey = (): string | null => {
    const raw = deps.getSarvamApiKey ? deps.getSarvamApiKey() : process.env['SARVAM_API_KEY']
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null
  }

  const hasCloudCredentials = (): boolean => getSarvamApiKey() !== null

  const evaluatePolicy = (): SpeechProviderPolicyDecision => {
    const credsReady = hasCloudCredentials()

    // STT: Never silently fall back from local Whisper to cloud audio upload.
    let sttEffective: SttProviderId = settings.sttProvider
    let sttBlockedReason: string | undefined
    const cloudSttPermitted =
      settings.cloudSpeechEnabled && settings.cloudSttAudioUploadConsented && credsReady

    if (settings.sttProvider === 'cloud-sarvam-saaras' && !cloudSttPermitted) {
      if (!settings.cloudSpeechEnabled) {
        sttBlockedReason = 'Cloud speech is disabled.'
      } else if (!settings.cloudSttAudioUploadConsented) {
        sttBlockedReason = 'Explicit microphone audio upload consent is required for Sarvam Saaras.'
      } else {
        sttBlockedReason = 'SARVAM_API_KEY is not configured in Electron main process.'
      }
      sttEffective = settings.allowCloudToLocalFallback
        ? DEFAULT_STT_PROVIDER_ID
        : 'cloud-sarvam-saaras'
    }

    // TTS: Require explicit cloud toggle + synthesis consent + main-process credentials.
    let ttsEffective: TtsProviderId = settings.ttsProvider
    let ttsBlockedReason: string | undefined
    const cloudTtsPermitted =
      settings.cloudSpeechEnabled && settings.cloudTtsSynthesisConsented && credsReady

    if (settings.ttsProvider === 'cloud-sarvam-bulbul' && !cloudTtsPermitted) {
      if (!settings.cloudSpeechEnabled) {
        ttsBlockedReason = 'Cloud speech is disabled.'
      } else if (!settings.cloudTtsSynthesisConsented) {
        ttsBlockedReason = 'Explicit cloud TTS consent is required for Sarvam Bulbul.'
      } else {
        ttsBlockedReason = 'SARVAM_API_KEY is not configured in Electron main process.'
      }
      ttsEffective = settings.allowCloudToLocalFallback
        ? DEFAULT_TTS_PROVIDER_ID
        : 'cloud-sarvam-bulbul'
    }

    return {
      stt: {
        effectiveProvider: sttEffective,
        requestedProvider: settings.sttProvider,
        cloudUploadPermitted: settings.sttProvider === 'cloud-sarvam-saaras' && cloudSttPermitted,
        ...(sttBlockedReason ? { blockedReason: sttBlockedReason } : {})
      },
      tts: {
        effectiveProvider: ttsEffective,
        requestedProvider: settings.ttsProvider,
        cloudSynthesisPermitted:
          settings.ttsProvider === 'cloud-sarvam-bulbul' && cloudTtsPermitted,
        ...(ttsBlockedReason ? { blockedReason: ttsBlockedReason } : {})
      }
    }
  }

  return {
    getSettings(): SpeechProviderConsentSettings {
      return { ...settings }
    },

    updateSettings(patch: Partial<SpeechProviderConsentSettings>): SpeechProviderConsentSettings {
      settings = {
        ...settings,
        ...(patch.sttProvider === 'local-whisper' || patch.sttProvider === 'cloud-sarvam-saaras'
          ? { sttProvider: patch.sttProvider }
          : {}),
        ...(patch.ttsProvider === 'local-kokoro' || patch.ttsProvider === 'cloud-sarvam-bulbul'
          ? { ttsProvider: patch.ttsProvider }
          : {}),
        ...(typeof patch.cloudSpeechEnabled === 'boolean'
          ? { cloudSpeechEnabled: patch.cloudSpeechEnabled }
          : {}),
        ...(typeof patch.cloudSttAudioUploadConsented === 'boolean'
          ? { cloudSttAudioUploadConsented: patch.cloudSttAudioUploadConsented }
          : {}),
        ...(typeof patch.cloudTtsSynthesisConsented === 'boolean'
          ? { cloudTtsSynthesisConsented: patch.cloudTtsSynthesisConsented }
          : {}),
        ...(typeof patch.allowCloudToLocalFallback === 'boolean'
          ? { allowCloudToLocalFallback: patch.allowCloudToLocalFallback }
          : {}),
        ...(patch.sarvamLanguageCode && ALLOWED_LANGUAGES.has(patch.sarvamLanguageCode)
          ? { sarvamLanguageCode: patch.sarvamLanguageCode }
          : {}),
        ...(patch.sarvamSttMode && ALLOWED_MODES.has(patch.sarvamSttMode)
          ? { sarvamSttMode: patch.sarvamSttMode }
          : {}),
        ...(typeof patch.sarvamSpeaker === 'string' &&
        /^[a-zA-Z0-9_]{2,64}$/.test(patch.sarvamSpeaker.trim())
          ? { sarvamSpeaker: patch.sarvamSpeaker.trim() }
          : {}),
        ...(Array.isArray(patch.sarvamKeyterms)
          ? { sarvamKeyterms: sanitizeSarvamKeyterms(patch.sarvamKeyterms) }
          : {})
      }
      return {
        ...settings,
        sarvamLanguageCode: settings.sarvamLanguageCode ?? DEFAULT_SARVAM_LANGUAGE_CODE,
        sarvamSttMode: settings.sarvamSttMode ?? DEFAULT_SARVAM_STT_MODE,
        sarvamSpeaker: settings.sarvamSpeaker ?? DEFAULT_SARVAM_SPEAKER,
        sarvamKeyterms: [...(settings.sarvamKeyterms ?? [])]
      }
    },

    evaluatePolicy,

    hasCloudCredentials,

    getSarvamApiKey,

    getSnapshot(): SpeechProvidersSnapshot {
      return {
        settings: {
          ...settings,
          sarvamKeyterms: [...(settings.sarvamKeyterms ?? [])]
        },
        policy: evaluatePolicy(),
        statuses: this.getConnectionStatuses(),
        hasSarvamCredentials: hasCloudCredentials()
      }
    },

    getConnectionStatuses(): readonly SpeechProviderConnectionStatus[] {
      const creds = hasCloudCredentials()
      const policy = evaluatePolicy()
      const localSttReady = deps.isLocalWhisperReady()
      const localTtsReady = deps.isLocalKokoroReady()

      return [
        {
          providerId: 'local-whisper',
          kind: 'stt',
          transport: 'local',
          selected: policy.stt.effectiveProvider === 'local-whisper',
          available: localSttReady,
          requiresConsent: false,
          consentGranted: true,
          credentialsConfigured: true,
          statusMessage: localSttReady
            ? 'Ready (offline sherpa-onnx Whisper base.en INT8)'
            : 'Local Whisper model not ready'
        },
        {
          providerId: 'cloud-sarvam-saaras',
          kind: 'stt',
          transport: 'cloud-wss',
          selected: policy.stt.effectiveProvider === 'cloud-sarvam-saaras',
          available: creds && settings.cloudSpeechEnabled && settings.cloudSttAudioUploadConsented,
          requiresConsent: true,
          consentGranted: settings.cloudSpeechEnabled && settings.cloudSttAudioUploadConsented,
          credentialsConfigured: creds,
          statusMessage: policy.stt.blockedReason ?? 'Configured (Sarvam Saaras v4 WSS)'
        },
        {
          providerId: 'local-kokoro',
          kind: 'tts',
          transport: 'local',
          selected: policy.tts.effectiveProvider === 'local-kokoro',
          available: localTtsReady,
          requiresConsent: false,
          consentGranted: true,
          credentialsConfigured: true,
          statusMessage: localTtsReady
            ? 'Ready (offline sherpa-onnx Kokoro-82M INT8)'
            : 'Local Kokoro model not ready'
        },
        {
          providerId: 'cloud-sarvam-bulbul',
          kind: 'tts',
          transport: 'cloud-wss',
          selected: policy.tts.effectiveProvider === 'cloud-sarvam-bulbul',
          available: creds && settings.cloudSpeechEnabled && settings.cloudTtsSynthesisConsented,
          requiresConsent: true,
          consentGranted: settings.cloudSpeechEnabled && settings.cloudTtsSynthesisConsented,
          credentialsConfigured: creds,
          statusMessage: policy.tts.blockedReason ?? 'Configured (Sarvam Bulbul v4 Flash WSS)'
        }
      ]
    }
  }
}
