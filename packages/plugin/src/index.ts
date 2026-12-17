import { randomBytes } from "node:crypto"
import { resolve } from "node:path"
import { Plugin } from "@opencode/plugin"
import { startBridge, type BridgeHandle } from "./core/bridge.ts"
import { BRIDGE_NAME, DEFAULT_BRIDGE_PORT, PLUGIN_ID, VERSION } from "./core/constants.ts"
import { Dictionary, DEFAULT_DICTIONARY_PATH } from "./core/dictionary.ts"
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
  // Closes the bridge owner's dictionary handle when the last instance releases the bridge.
  onClose?: () => void
  // Build version that owns the current bridge; older hot-reloaded builds are replaced.
  version?: string
  replacing?: Promise<void>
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

    // Plugins are loaded once per OpenCode location, all inside the same server process and sharing
    // plugin storage. Keep one local HTTP bridge for the whole process and reference-count it.
    // Only the bridge owner opens / queries the dictionary database.
    const registry = globalThis as unknown as Record<symbol, SharedBridge | undefined>
    let shared = registry[BRIDGE_REGISTRY]

    // If another instance is currently replacing an older bridge, wait for it first.
    while (shared && shared.version !== VERSION && shared.replacing) {
      await shared.replacing.catch(() => undefined)
      shared = registry[BRIDGE_REGISTRY]
    }

    let takeover = false
    let releaseTakeover: (() => void) | undefined
    if (shared && shared.version !== VERSION) {
      // The bridge was started by an older build (possibly one that is no longer being reloaded).
      // Take it over: this instance becomes the owner of a fresh bridge for the current code.
      takeover = true
      shared.replacing = new Promise<void>((resolveReady) => {
        releaseTakeover = resolveReady
      })
    }
    const ownsBridge = !shared || takeover

    let dictionary: Dictionary | undefined
    if (ownsBridge) {
      const dictionaryPath =
        typeof options.dictionaryPath === "string" && options.dictionaryPath.trim()
          ? resolve(options.dictionaryPath.trim())
          : DEFAULT_DICTIONARY_PATH
      try {
        dictionary = new Dictionary(dictionaryPath)
        const stats = dictionary.stats()
        log("info", "dictionary loaded", { path: dictionaryPath, ...stats })
      } catch (error) {
        dictionary = undefined
        log("warn", "dictionary not available; falling back to AI for Translation", {
          path: dictionaryPath,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const service = new VocabService({ kv, generate, dictionary })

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

    let bridge: BridgeHandle
    if (shared && !takeover) {
      shared.refs += 1
      bridge = shared.handle
      token = shared.token
      log("info", "reusing shared bridge", { bridge: bridge.url, refs: shared.refs, storage: ctx.location?.directory })
    } else {
      const stale = takeover ? shared : undefined
      try {
        if (stale) {
          log("info", "replacing stale shared bridge", { version: stale.version ?? "unknown", bridge: stale.handle.url })
          await stale.handle.close().catch(() => undefined)
          try {
            stale.onClose?.()
          } catch {
            // ignore cleanup errors from the old bridge owner
          }
        }
        bridge = await startBridge({
          service,
          token,
          port: preferredPort,
          logger: (level, message, data) => log(level, message, data),
        })
      } catch (error) {
        dictionary?.close()
        if (stale) {
          if (registry[BRIDGE_REGISTRY] === stale) delete registry[BRIDGE_REGISTRY]
          stale.replacing = undefined
          releaseTakeover?.()
        }
        log("error", "bridge failed to start", { error: error instanceof Error ? error.message : String(error) })
        throw error
      }

      if (stale) {
        // Mutate the shared record in place so other instances' cleanup/notify references stay valid.
        stale.handle = bridge
        stale.token = token
        stale.version = VERSION
        stale.refs += 1
        stale.onClose = () => dictionary?.close()
        if (!stale.listeners) stale.listeners = new Set()
        stale.replacing = undefined
        shared = stale
        releaseTakeover?.()
        log("info", "took over shared bridge", { bridge: bridge.url, version: VERSION })
      } else {
        shared = {
          handle: bridge,
          token,
          refs: 1,
          listeners: new Set(),
          onClose: () => dictionary?.close(),
          version: VERSION,
        }
        registry[BRIDGE_REGISTRY] = shared
        log("info", "plugin ready", { bridge: bridge.url, storage: ctx.location?.directory })
      }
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
            bridgeUrl: shared!.handle.url,
            bridgePort: shared!.handle.port,
            token: shared!.token,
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
      const current = registry[BRIDGE_REGISTRY]
      if (current === shared) {
        current.refs -= 1
        if (current.refs <= 0) {
          delete registry[BRIDGE_REGISTRY]
          await shared.handle.close().catch(() => undefined)
          shared.onClose?.()
        }
      }
      log("error", "rpc registration failed", { error: error instanceof Error ? error.message : String(error) })
      throw error
    }

    const sharedBridge = shared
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
      sharedBridge.listeners?.delete(notify)
      await rpcRegistration?.dispose().catch(() => undefined)
      const current = registry[BRIDGE_REGISTRY]
      if (current === sharedBridge) {
        current.refs -= 1
        if (current.refs <= 0) {
          delete registry[BRIDGE_REGISTRY]
          await current.handle.close().catch(() => undefined)
          current.onClose?.()
        }
      }
    }
  },
})
