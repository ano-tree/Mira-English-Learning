import { randomBytes } from "node:crypto"
import { Plugin } from "@opencode/plugin"
import { startBridge, type BridgeHandle } from "./core/bridge.ts"
import { BRIDGE_NAME, DEFAULT_BRIDGE_PORT, PLUGIN_ID, VERSION } from "./core/constants.ts"
import { VocabService, type GenerateText } from "./core/service.ts"
import type { KV } from "./core/store.ts"
import { EnglishVocab } from "./rpc.ts"

const AI_TIMEOUT_MS = 90_000
const BRIDGE_REGISTRY = Symbol.for("opencode.english-vocab.bridge")

interface SharedBridge {
  handle: BridgeHandle
  token: string
  refs: number
  // Every plugin instance (one per OpenCode location) registers its own RPC emitter here, so a
  // request handled by the shared bridge notifies panels in every location.
  listeners: Set<(reason: string) => void>
}

function log(level: "debug" | "info" | "warn" | "error", message: string, data?: Record<string, unknown>): void {
  const prefix = `[${PLUGIN_ID}] ${message}`
  if (level === "error") console.error(prefix, data ?? "")
  else if (level === "warn") console.warn(prefix, data ?? "")
  else console.log(prefix, data ?? "")
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Record<string, unknown>
    const kv: KV = {
      get: (key) => ctx.storage.get(key),
      set: (key, value) => ctx.storage.set(key, value as never),
    }

    const generate: GenerateText = async (prompt: string) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("AI request timed out after 90 seconds.")), AI_TIMEOUT_MS)
        })
        const request = ctx.experimental.generate.text({ prompt }).then((result) => result.text ?? "")
        return await Promise.race([request, timeout])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    const service = new VocabService({ kv, generate })

    // Keep the initial profile ready without blocking plugin startup on storage errors.
    try {
      await service.ensureProfile()
    } catch (error) {
      log("warn", "could not initialize profile", { error: error instanceof Error ? error.message : String(error) })
    }

    // Resolve the bridge token: config option > stored setting > freshly generated.
    let token = typeof options.bridgeToken === "string" ? options.bridgeToken.trim() : ""
    if (!token) {
      try {
        const settings = await service.store.getSettings()
        token = settings.bridgeToken ?? ""
      } catch {
        // ignore
      }
    }
    if (!token) {
      token = randomBytes(24).toString("base64url")
    }
    try {
      const settings = await service.store.getSettings()
      if (settings.bridgeToken !== token) await service.store.setSettings({ bridgeToken: token })
    } catch (error) {
      log("warn", "could not persist bridge token", { error: error instanceof Error ? error.message : String(error) })
    }

    const rawPort = Number(options.bridgePort)
    const preferredPort =
      Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : DEFAULT_BRIDGE_PORT

    // Plugins are loaded once per OpenCode location, all inside the same server process and sharing
    // plugin storage. Keep one local HTTP bridge for the whole process and reference-count it.
    const registry = globalThis as unknown as Record<symbol, SharedBridge | undefined>
    let shared = registry[BRIDGE_REGISTRY]
    let bridge: BridgeHandle
    if (shared) {
      shared.refs += 1
      bridge = shared.handle
      token = shared.token
      log("info", "reusing shared bridge", { bridge: bridge.url, refs: shared.refs, storage: ctx.location?.directory })
    } else {
      try {
        bridge = await startBridge({
          service,
          token,
          port: preferredPort,
          logger: (level, message, data) => log(level, message, data),
        })
      } catch (error) {
        log("error", "bridge failed to start", { error: error instanceof Error ? error.message : String(error) })
        throw error
      }
      shared = { handle: bridge, token, refs: 1, listeners: new Set() }
      registry[BRIDGE_REGISTRY] = shared
      log("info", "plugin ready", { bridge: bridge.url, storage: ctx.location?.directory })
    }

    let rpcRegistration:
      | {
          events: { emit(name: "historyChanged", data: { reason: string }): Promise<void> }
          dispose(): Promise<void>
        }
      | undefined
    try {
      rpcRegistration = await ctx.rpc.register(EnglishVocab, {
        status: async () => {
          const status = await service.status()
          return {
            version: status.version,
            bridgeUrl: bridge.url,
            bridgePort: bridge.port,
            token,
            eventCount: status.eventCount,
            goal: status.goal,
          }
        },
        historyList: async (input) => {
          const params = (input ?? {}) as { query?: string; type?: string; limit?: number }
          return await service.historyList(params)
        },
        historyGet: async (input, context) => {
          const { id } = (input ?? {}) as { id?: string }
          const event = await service.historyGet(id)
          if (!event) return context.error("not_found", "History item not found", { id: id ?? "" })
          return { event: event as unknown as Record<string, unknown> }
        },
        setGoal: async (input) => {
          const { goal } = (input ?? {}) as { goal?: string }
          return await service.setGoal(goal)
        },
      })
    } catch (error) {
      await bridge.close().catch(() => undefined)
      log("error", "rpc registration failed", { error: error instanceof Error ? error.message : String(error) })
      throw error
    }

    const sharedBridge = shared
    // Hot reload can reuse a bridge record created by an older build of this plugin; tolerate
    // records that predate a field instead of failing the whole plugin setup.
    if (!sharedBridge.listeners) sharedBridge.listeners = new Set()
    const notify = (reason: string) => {
      void rpcRegistration?.events.emit("historyChanged", { reason }).catch((error) => {
        log("warn", "could not emit historyChanged", { error: error instanceof Error ? error.message : String(error) })
      })
    }
    sharedBridge.listeners.add(notify)
    const unsubscribe = service.onChange((reason) => {
      for (const listener of sharedBridge.listeners) {
        try {
          listener(reason)
        } catch {
          // One location failing to emit must not block the others.
        }
      }
    })

    log("info", "rpc registered", { rpc: EnglishVocab.id, bridgeName: BRIDGE_NAME, version: VERSION })

    return async () => {
      unsubscribe()
      sharedBridge.listeners.delete(notify)
      await rpcRegistration?.dispose().catch(() => undefined)
      const current = registry[BRIDGE_REGISTRY]
      if (current === shared) {
        current.refs -= 1
        if (current.refs <= 0) {
          delete registry[BRIDGE_REGISTRY]
          await bridge.close().catch(() => undefined)
        }
      }
    }
  },
})
