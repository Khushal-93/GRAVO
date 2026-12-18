import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import type { AppLogger } from './logger'

export interface EnvLoadSummary {
  loaded: boolean
  sourceFile: string | null
  hasMossCredentials: boolean
  hasSarvamCredentials: boolean
}

const ALLOWED_ENV_KEYS = new Set([
  'MOSS_PROJECT_ID',
  'MOSS_PROJECT_KEY',
  'MOSS_INFERENCE_URL',
  'SARVAM_API_KEY'
])

function stripQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

export function parseDotEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  const lines = content.split(/\r?\n/)

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed
    const eqIndex = withoutExport.indexOf('=')
    if (eqIndex <= 0) continue

    const key = withoutExport.slice(0, eqIndex).trim()
    if (!ALLOWED_ENV_KEYS.has(key)) continue

    const value = stripQuotes(withoutExport.slice(eqIndex + 1))
    if (value.length > 0) {
      parsed[key] = value
    }
  }

  return parsed
}

/**
 * Loads Moss credentials exclusively in the Electron main process during development.
 * Never loads .env in packaged production builds and never logs or returns secret values.
 */
export function loadMainEnvironment(options: {
  isPackaged: boolean
  appPath: string
  cwd?: string
  logger?: AppLogger
}): EnvLoadSummary {
  const { isPackaged, appPath, cwd = process.cwd(), logger } = options

  let sourceFile: string | null = null
  let loaded = false

  if (!isPackaged) {
    const candidatePaths = [resolve(appPath, '.env'), resolve(cwd, '.env')]
    const resolvedEnvPath = candidatePaths.find((candidate) => existsSync(candidate))

    if (resolvedEnvPath) {
      try {
        const content = readFileSync(resolvedEnvPath, 'utf8')
        const entries = parseDotEnvContent(content)
        for (const [key, value] of Object.entries(entries)) {
          if (!process.env[key] || process.env[key]?.trim().length === 0) {
            process.env[key] = value
          }
        }
        sourceFile = resolvedEnvPath
        loaded = true
      } catch (error) {
        logger?.warn('env', 'Failed to read development .env file', { error })
      }
    }
  }

  const hasMossCredentials = Boolean(
    process.env['MOSS_PROJECT_ID']?.trim() && process.env['MOSS_PROJECT_KEY']?.trim()
  )
  const hasSarvamCredentials = Boolean(process.env['SARVAM_API_KEY']?.trim())

  logger?.info('env', 'Environment credential check complete', {
    loaded,
    isPackaged,
    hasMossCredentials,
    hasSarvamCredentials
  })

  return {
    loaded,
    sourceFile,
    hasMossCredentials,
    hasSarvamCredentials
  }
}
