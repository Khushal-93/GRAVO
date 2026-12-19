export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogRecord {
  timestamp: string
  level: LogLevel
  scope: string
  message: string
  meta?: Record<string, unknown>
}

export interface AppLogger {
  debug(scope: string, message: string, meta?: Record<string, unknown>): void
  info(scope: string, message: string, meta?: Record<string, unknown>): void
  warn(scope: string, message: string, meta?: Record<string, unknown>): void
  error(scope: string, message: string, meta?: Record<string, unknown>): void
}

const SENSITIVE_KEY_PATTERN =
  /(secret|token|key|password|passphrase|auth|cookie|credential|env|prompt|text|content|body|transcript|samples|pcm|audio)/i

function redactKnownPatterns(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._:-]+/gi, 'Bearer [REDACTED]')
    .replace(/MOSS_PROJECT_(?:ID|KEY)=[^\s"']+/gi, 'MOSS_PROJECT_SECRET=[REDACTED]')
}

function sanitizeValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    return '[REDACTED]'
  }
  if (value instanceof Error) {
    return { name: value.name, message: redactKnownPatterns(value.message) }
  }
  if (typeof value === 'string') {
    const scrubbed = redactKnownPatterns(value)
    return scrubbed.length > 200 ? `${scrubbed.slice(0, 200)}...` : scrubbed
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue(key, item))
  }
  if (value !== null && typeof value === 'object') {
    return sanitizeMeta(value as Record<string, unknown>)
  }
  return value
}

export function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(meta)) {
    clean[k] = sanitizeValue(k, v)
  }
  return clean
}

export function createAppLogger(options: {
  isDev: boolean
  sink?: (record: LogRecord) => void
}): AppLogger {
  const { isDev, sink } = options

  const emit = (
    level: LogLevel,
    scope: string,
    message: string,
    meta?: Record<string, unknown>
  ): void => {
    if (level === 'debug' && !isDev) return

    const record: LogRecord = {
      timestamp: new Date().toISOString(),
      level,
      scope,
      message,
      ...(meta ? { meta: sanitizeMeta(meta) } : {})
    }

    if (sink) {
      sink(record)
      return
    }

    const line = isDev
      ? `[${record.timestamp}] [${level.toUpperCase()}] [${scope}] ${message}${
          record.meta ? ` ${JSON.stringify(record.meta)}` : ''
        }`
      : JSON.stringify(record)

    if (level === 'error') {
      console.error(line)
    } else if (level === 'warn') {
      console.warn(line)
    } else {
      console.log(line)
    }
  }

  return {
    debug: (scope, message, meta) => emit('debug', scope, message, meta),
    info: (scope, message, meta) => emit('info', scope, message, meta),
    warn: (scope, message, meta) => emit('warn', scope, message, meta),
    error: (scope, message, meta) => emit('error', scope, message, meta)
  }
}
