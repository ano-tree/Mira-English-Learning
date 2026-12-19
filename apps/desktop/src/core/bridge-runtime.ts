import fs from "node:fs"
import { randomBytes } from "node:crypto"
import { startBridge, type BridgeObservedEvent } from "../../../../packages/plugin/src/core/bridge.ts"
import { DEFAULT_BRIDGE_PORT } from "../../../../packages/plugin/src/core/constants.ts"
import { ServiceError } from "../../../../packages/plugin/src/core/service.ts"
import { APP_VERSION } from "./paths.ts"
import { VocabService } from "../../../../packages/plugin/src/core/service.ts"
import { DictionaryLibrary, listAddedDictionaries } from "./dictionary-library.ts"
import type { LocalDatabase } from "./db.ts"
import type { Logger } from "./logger.ts"
import { getSetting, setSetting } from "./repository.ts"
import { SqliteKV } from "./sqlite-kv.ts"

export interface AppBridgeHandle {
  url: string
  port: number
  token: string
  dictionaryAvailable: boolean
  close: () => Promise<void>
}

export async function ensureBridgeToken(database: LocalDatabase): Promise<string> {
  return database.write((db) => {
    const existing = getSetting<string>(db, "bridgeToken")
    if (typeof existing === "string" && existing.trim().length >= 16) return existing
    const token = randomBytes(16).toString("hex")
    setSetting(db, "bridgeToken", token)
    return token
  })
}

export async function rotateBridgeToken(database: LocalDatabase): Promise<string> {
  return database.write((db) => {
    const token = randomBytes(16).toString("hex")
    setSetting(db, "bridgeToken", token)
    return token
  })
}

export async function startAppBridge(options: {
  database: LocalDatabase
  dictionaryPath: string
  port?: number
  logger?: Logger
  onChange?: (reason: string) => void
  generate?: (prompt: string) => Promise<string>
  onBridgeEvent?: (event: BridgeObservedEvent) => void
}): Promise<AppBridgeHandle> {
  const { database, dictionaryPath, logger } = options
  const token = await ensureBridgeToken(database)

  if (!fs.existsSync(dictionaryPath)) {
    logger?.warn("local dictionary file not found", { path: dictionaryPath })
  }
  const added = await listAddedDictionaries(database).catch(() => [])
  const library = new DictionaryLibrary({ primaryPath: dictionaryPath, added, logger })
  const dictionary = library.available ? library : undefined

  const generate =
    options.generate ??
    (async () => {
      throw new ServiceError(
        "AI_NOT_CONFIGURED",
        "尚未设置默认模型，请在 设置 → 模型设置 中添加供应商并选择默认模型。",
        400,
      )
    })
  const service = new VocabService({
    kv: new SqliteKV(database),
    dictionary,
    generate,
  })
  if (options.onChange) {
    const onChange = options.onChange
    service.onChange((reason) => {
      try {
        onChange(reason)
      } catch {
        // UI notification failures must never break a successful write.
      }
    })
  }

  const storedPort = await database.read((db) => getSetting<number>(db, "bridgePort"))
  const preferredPort =
    options.port !== undefined
      ? options.port
      : typeof storedPort === "number" && Number.isFinite(storedPort)
        ? storedPort
        : DEFAULT_BRIDGE_PORT

  const handle = await startBridge({
    service,
    token,
    port: preferredPort,
    version: APP_VERSION,
    onEvent: options.onBridgeEvent,
    logger: (level, message, data) => {
      const log = logger?.[level] ?? logger?.info
      log?.(`bridge: ${message}`, data)
    },
  })

  logger?.info("bridge started", { port: handle.port, dictionaryAvailable: Boolean(dictionary) })
  return {
    url: handle.url,
    port: handle.port,
    token,
    dictionaryAvailable: Boolean(dictionary),
    close: () => handle.close(),
  }
}
