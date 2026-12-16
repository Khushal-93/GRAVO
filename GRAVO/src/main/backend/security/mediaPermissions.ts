export interface MediaPermissionPolicyContext {
  isDev: boolean
  devServerOrigin: string | null
  expectedWebContentsId: number
  isUserInitiatedAudioActive: () => boolean
}

export interface PermissionCheckInput {
  webContentsId: number | null
  permission: string
  requestingOrigin: string
  mediaType?: 'video' | 'audio' | 'unknown'
  isMainFrame?: boolean
}

export interface PermissionRequestInput {
  webContentsId: number
  permission: string
  requestingUrl: string
  mediaTypes?: readonly ('video' | 'audio')[]
  isMainFrame?: boolean
}

function isTrustedOriginOrUrl(originOrUrl: string, context: MediaPermissionPolicyContext): boolean {
  if (!originOrUrl) return false
  try {
    const parsed = new URL(originOrUrl)
    if (context.isDev && context.devServerOrigin) {
      return parsed.origin === context.devServerOrigin
    }
    return parsed.protocol === 'file:'
  } catch {
    return false
  }
}

export function evaluateMediaPermissionCheck(
  input: PermissionCheckInput,
  context: MediaPermissionPolicyContext
): boolean {
  if (input.permission !== 'media') {
    return false
  }
  if (input.webContentsId !== context.expectedWebContentsId) {
    return false
  }
  if (input.isMainFrame === false) {
    return false
  }
  if (input.mediaType === 'video') {
    return false
  }
  if (!isTrustedOriginOrUrl(input.requestingOrigin, context)) {
    return false
  }
  return context.isUserInitiatedAudioActive()
}

export function evaluateMediaPermissionRequest(
  input: PermissionRequestInput,
  context: MediaPermissionPolicyContext
): boolean {
  if (input.permission !== 'media') {
    return false
  }
  if (input.webContentsId !== context.expectedWebContentsId) {
    return false
  }
  if (input.isMainFrame === false) {
    return false
  }
  if (!isTrustedOriginOrUrl(input.requestingUrl, context)) {
    return false
  }
  if (!input.mediaTypes || input.mediaTypes.length === 0) {
    return false
  }
  if (input.mediaTypes.includes('video')) {
    return false
  }
  if (!input.mediaTypes.includes('audio')) {
    return false
  }
  return context.isUserInitiatedAudioActive()
}
