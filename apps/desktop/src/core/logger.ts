import fs from "node:fs"
import path from "node:path"

export type LogLevel = "debug" | "info" | "warn" | "error"

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void
  info(message: string, meta?: Record<string, unknown>): void
  warn(message: string, meta?: Record<string, unknown>): void
  error(message: string, meta?: Record<string, unknown>): void
}

export interface LoggerOptions {
  /**
   * Returned values are replaced anywhere they appear in logged strings.
   * Call this lazily so secrets loaded after logger creation are still redacted.
   */
  secrets?: () => Array<string | undefined>
  echoToConsole?: boolean
}

const SECRET_KEY_PATTERN = /token|key|secret|password|authorization|api[-_]?key/i
const BEARER_PATTERN = /\b(Bearer|x-api-key)\s+[A-Za-z0-9._~+/=-]+/gi
const SK_PATTERN = /\bsk-[A-Za-z0-9_-]{8,}\b/g
const HEX32_PATTERN = /\b[a-f0-9]{32}\b/gi

export function redactString(value: string, secrets: Array<string | undefined> = []): string {
  let text = value
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 6) {
      text = text.split(secret).join("[REDACTED]")
    }
  }
  return text
    .replace(BEARER_PATTERN, "$1 [REDACTED]")
    .replace(SK_PATTERN, "[REDACTED]")
    .replace(HEX32_PATTERN, "[REDACTED]")
}

export function sanitizeValue(value: unknown, secrets: Array<string | undefined>, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]"
  if (typeof value === "string") return redactString(value, secrets)
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message, secrets) }
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, secrets, depth + 1))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) {
        out[key] = entry === undefined || entry === null || typeof entry === "boolean" ? entry : "[REDACTED]"
      } else {
        out[key] = sanitizeValue(entry, secrets, depth + 1)
      }
    }
    return out
  }
  return value
}

const MAX_LOG_BYTES = 2 * 1024 * 1024

function rotateLogIfNeeded(file: string): void {
  try {
    if (!fs.existsSync(file)) return
    if (fs.statSync(file).size <= MAX_LOG_BYTES) return
    const previous = `${file}.1`
    if (fs.existsSync(previous)) fs.rmSync(previous, { force: true })
    fs.renameSync(file, previous)
  } catch {
    // Rotation failure must never block logging.
  }
}

export function createLogger(logDir: string, options: LoggerOptions = {}): Logger {
  fs.mkdirSync(logDir, { recursive: true })
  const file = path.join(logDir, "app.log")
  const secrets = options.secrets ?? (() => [process.env.OPENCODE_API_KEY])
  const echo = options.echoToConsole ?? false

  function write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    const activeSecrets = secrets()
    const safeMessage = redactString(message, activeSecrets)
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      message: safeMessage,
    }
    if (meta && Object.keys(meta).length > 0) {
      entry.meta = sanitizeValue(meta, activeSecrets)
    }
    let line = ""
    try {
      line = JSON.stringify(entry)
      rotateLogIfNeeded(file)
      fs.appendFileSync(file, line + "\n", "utf8")
    } catch {
      // Logging must never crash the app.
    }
    if (echo) {
      const text = `[${level}] ${safeMessage}`
      if (level === "error") console.error(text)
      else console.log(text)
    }
  }

  return {
    debug: (message, meta) => write("debug", message, meta),
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
  }
}
