import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { Logger } from "./logger.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_HELPER = path.join(HERE, "speak-helper.ps1")

export interface SpeechOptions {
  logger?: Logger
  helperPath?: string
  /** Close the helper after this much idle time so it never sits in the background. */
  idleMs?: number
}

export interface SpeakResult {
  ok: boolean
  code?: string
  message?: string
}

/**
 * Persistent Windows SAPI speech helper.
 *
 * Why not renderer speechSynthesis: in Chromium/Edge on Windows voices can load asynchronously
 * (or be online-only), so the first several clicks are silent or delayed; cancel()+speak() on every
 * click can also leave utterances dropped. A warmed local System.Speech process answers a click
 * through stdin immediately and uses an installed offline English voice.
 */
export class SpeechService {
  private readonly logger?: Logger
  private readonly helperPath: string
  private readonly idleMs: number
  private proc: ChildProcessWithoutNullStreams | null = null
  private ready = false
  private starting: Promise<void> | null = null
  private closed = false
  private idleTimer: NodeJS.Timeout | null = null

  constructor(options: SpeechOptions = {}) {
    this.logger = options.logger
    this.helperPath = options.helperPath || DEFAULT_HELPER
    this.idleMs = Math.max(5000, Number(options.idleMs) || 45000)
  }

  warm(): void {
    if (this.closed) return
    this.start()
      .then(() => this.scheduleIdleClose())
      .catch((error) => {
        this.logger?.warn("speech helper unavailable", { error: error instanceof Error ? error.message : String(error) })
      })
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer()
    if (this.closed || !this.proc) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      this.stop()
    }, this.idleMs)
    this.idleTimer.unref?.()
  }

  /** Stop the helper process but keep this service reusable for the next click. */
  stop(): void {
    this.clearIdleTimer()
    const proc = this.proc
    this.proc = null
    this.ready = false
    this.starting = null
    if (!proc) return
    try {
      proc.stdin.write("__QUIT__\n")
      proc.stdin.end()
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!proc.killed) proc.kill()
      } catch {
        // ignore
      }
    }, 800).unref?.()
  }

  private start(): Promise<void> {
    if (this.ready && this.proc) return Promise.resolve()
    if (this.starting) return this.starting
    if (process.platform !== "win32") {
      return Promise.reject(new Error("Speech helper is only available on Windows."))
    }
    const run = new Promise<void>((resolve, reject) => {
      let settled = false
      let stderr = ""
      let readyTimer: NodeJS.Timeout | undefined
      let proc: ChildProcessWithoutNullStreams | undefined
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        if (readyTimer) clearTimeout(readyTimer)
        if (error) {
          this.ready = false
          this.starting = null
          if (this.proc === proc) this.proc = null
          try {
            proc?.kill()
          } catch {
            // ignore
          }
          reject(error)
        } else {
          this.ready = true
          this.starting = null
          resolve()
        }
      }
      try {
        proc = spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", this.helperPath],
          { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
        )
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        return
      }
      this.proc = proc
      const child = proc
      readyTimer = setTimeout(() => finish(new Error("Speech helper startup timed out.")), 8000)
      let stdoutBuffer = ""
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        stdoutBuffer += chunk
        let newline = stdoutBuffer.indexOf("\n")
        while (newline >= 0) {
          const line = stdoutBuffer.slice(0, newline).replace(/\r$/, "").trim()
          stdoutBuffer = stdoutBuffer.slice(newline + 1)
          if (line === "READY" && !settled) {
            this.logger?.info("speech helper ready")
            finish()
          }
          newline = stdoutBuffer.indexOf("\n")
        }
      })
      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk
      })
      child.on("error", (error) => finish(error instanceof Error ? error : new Error(String(error))))
      child.on("exit", (code) => {
        if (this.proc === child) {
          this.proc = null
          this.ready = false
        }
        if (!settled) finish(new Error(stderr.trim() || `Speech helper exited (${code ?? "unknown"}).`))
      })
      child.stdin.on("error", () => {
        // The exit handler clears state; avoid an unhandled stream error.
      })
    })
    this.starting = run
    return run
  }

  async speak(text: string): Promise<SpeakResult> {
    if (this.closed) return { ok: false, code: "CLOSED", message: "Audio unavailable." }
    const cleaned = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 160)
    if (!cleaned) return { ok: false, code: "INVALID_TEXT", message: "Audio unavailable." }
    if (process.platform !== "win32") return { ok: false, code: "UNSUPPORTED", message: "Audio unavailable." }
    if (!this.ready || !this.proc) {
      try {
        const startPromise = this.start()
        await Promise.race([
          startPromise,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Speech helper is still starting.")), 2500)),
        ])
      } catch (error) {
        this.logger?.warn("speech speak failed", { error: error instanceof Error ? error.message : String(error) })
        return { ok: false, code: "SPEECH_UNAVAILABLE", message: "Audio unavailable." }
      }
    }
    if (!this.proc || !this.proc.stdin.writable) return { ok: false, code: "SPEECH_UNAVAILABLE", message: "Audio unavailable." }
    try {
      const encoded = Buffer.from(cleaned, "utf8").toString("base64")
      this.proc.stdin.write(`${encoded}\n`)
      this.scheduleIdleClose()
      return { ok: true }
    } catch (error) {
      this.logger?.warn("speech write failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "SPEECH_UNAVAILABLE", message: "Audio unavailable." }
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.stop()
  }
}
