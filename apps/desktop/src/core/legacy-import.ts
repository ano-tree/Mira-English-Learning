import fs from "node:fs"
import path from "node:path"
import { backup, DatabaseSync } from "node:sqlite"
import { PLUGIN_ID } from "../../../../packages/plugin/src/core/constants.ts"
import { aggregateEvents } from "../../../../packages/plugin/src/core/store.ts"
import type { HistoryEvent, Profile, TextType } from "../../../../packages/plugin/src/core/types.ts"
import type { LocalDatabase } from "./db.ts"
import {
  countEvents,
  getSetting,
  readEvents,
  readProfile,
  replaceEvents,
  setSetting,
  writeProfile,
} from "./repository.ts"
import type { Logger } from "./logger.ts"

export interface LegacyData {
  found: boolean
  events: HistoryEvent[]
  profile: Profile
  settings: {
    bridgeToken?: string
    bridgePort?: number
  }
}

export interface LegacyDetectSummary {
  available: boolean
  sourcePath: string
  events: number
  entries: number
  counts: Record<TextType, number>
  actions: Record<string, number>
  goalPresent: boolean
  tokenPresent: boolean
  error?: string
}

export interface LegacyImportSummary {
  ok: boolean
  code?:
    | "LEGACY_NOT_FOUND"
    | "NO_LEGACY_DATA"
    | "DESTINATION_NOT_EMPTY"
    | "IMPORT_FAILED"
    | "IMPORT_VERIFY_FAILED"
  message?: string
  sourcePath: string
  backupPath?: string
  importedAt?: string
  events?: number
  entries?: number
  counts?: Record<TextType, number>
  actions?: Record<string, number>
  goalPresent?: boolean
  goalMatches?: boolean
  tokenPresent?: boolean
  tokenMatches?: boolean
  existingEvents?: number
}

export interface ImportLegacyOptions {
  sourcePath: string
  backupsDir: string
  force?: boolean
  now?: () => Date
  logger?: Logger
}

export function legacyPluginPrefix(pluginId: string = PLUGIN_ID): string {
  // OpenCode stores plugin storage keys as plugin:<UTF-16BE hex of plugin id>:<key>.
  return "plugin:" + Buffer.from(pluginId, "utf16le").swap16().toString("hex") + ":"
}

function parseLooseJson(raw: unknown): unknown {
  let value = raw
  for (let depth = 0; depth < 4 && typeof value === "string"; depth += 1) {
    try {
      value = JSON.parse(value)
    } catch {
      break
    }
  }
  return value
}

function isHistoryEvent(value: unknown): value is HistoryEvent {
  if (!value || typeof value !== "object") return false
  const event = value as Record<string, unknown>
  if (typeof event.id !== "string" || typeof event.text !== "string" || typeof event.normalized !== "string") return false
  if (event.type !== "word" && event.type !== "phrase" && event.type !== "sentence") return false
  if (event.action !== "translate" && event.action !== "explain" && event.action !== "ask") return false
  if (typeof event.createdAt !== "string") return false
  const result = event.result as Record<string, unknown> | undefined
  return Boolean(result && typeof result === "object" && typeof result.kind === "string")
}

function cleanProfile(value: unknown): Profile {
  if (!value || typeof value !== "object") return { goal: "", updatedAt: "" }
  const profile = value as Record<string, unknown>
  return {
    goal: typeof profile.goal === "string" ? profile.goal : "",
    updatedAt: typeof profile.updatedAt === "string" ? profile.updatedAt : "",
  }
}

function readKvMap(dbPath: string): { prefix: string; entries: Map<string, unknown> } | undefined {
  if (!fs.existsSync(dbPath)) return undefined
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get()
    if (!table) return undefined
    const rows = db.prepare("SELECT key, value FROM kv WHERE key LIKE 'plugin:%'").all() as Array<{
      key: string
      value: unknown
    }>
    const preferred = legacyPluginPrefix()
    let prefix: string | undefined
    if (rows.some((row) => row.key.startsWith(preferred))) {
      prefix = preferred
    } else {
      const historyKeys = rows.filter((row) => row.key.endsWith(":history/events"))
      const prefixes = [...new Set(historyKeys.map((row) => row.key.slice(0, row.key.length - "history/events".length)))]
      if (prefixes.length === 1) prefix = prefixes[0]
    }
    if (!prefix) return undefined
    const entries = new Map<string, unknown>()
    for (const row of rows) {
      if (row.key.startsWith(prefix)) {
        entries.set(row.key.slice(prefix.length), parseLooseJson(row.value))
      }
    }
    return { prefix, entries }
  } finally {
    db.close()
  }
}

export function readLegacyData(sourcePath: string): LegacyData {
  const kv = readKvMap(sourcePath)
  if (!kv) return { found: false, events: [], profile: { goal: "", updatedAt: "" }, settings: {} }
  const rawEvents = kv.entries.get("history/events")
  const events = Array.isArray(rawEvents) ? rawEvents.filter(isHistoryEvent) : []
  const profile = cleanProfile(kv.entries.get("profile"))
  const rawSettings = kv.entries.get("settings")
  const settings: LegacyData["settings"] = {}
  if (rawSettings && typeof rawSettings === "object") {
    const record = rawSettings as Record<string, unknown>
    if (typeof record.bridgeToken === "string" && record.bridgeToken) settings.bridgeToken = record.bridgeToken
    if (typeof record.bridgePort === "number" && Number.isFinite(record.bridgePort)) settings.bridgePort = record.bridgePort
  }
  return { found: true, events, profile, settings }
}

function summarizeLegacy(legacy: LegacyData) {
  const sorted = [...legacy.events].sort((a, b) =>
    a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
  )
  const items = aggregateEvents(sorted)
  const counts: Record<TextType, number> = { word: 0, phrase: 0, sentence: 0 }
  for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1
  const actions: Record<string, number> = {}
  for (const event of legacy.events) actions[event.action] = (actions[event.action] ?? 0) + 1
  return { entries: items.length, counts, actions }
}

export function detectLegacy(sourcePath: string): LegacyDetectSummary {
  try {
    if (!fs.existsSync(sourcePath)) {
      return {
        available: false,
        sourcePath,
        events: 0,
        entries: 0,
        counts: { word: 0, phrase: 0, sentence: 0 },
        actions: {},
        goalPresent: false,
        tokenPresent: false,
      }
    }
    const legacy = readLegacyData(sourcePath)
    const summary = summarizeLegacy(legacy)
    return {
      available: legacy.found && legacy.events.length > 0,
      sourcePath,
      events: legacy.events.length,
      entries: summary.entries,
      counts: summary.counts,
      actions: summary.actions,
      goalPresent: Boolean(legacy.profile.goal),
      tokenPresent: Boolean(legacy.settings.bridgeToken),
    }
  } catch (error) {
    return {
      available: false,
      sourcePath,
      events: 0,
      entries: 0,
      counts: { word: 0, phrase: 0, sentence: 0 },
      actions: {},
      goalPresent: false,
      tokenPresent: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function aggregateCountMap(events: HistoryEvent[]): Map<string, number> {
  const sorted = [...events].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  const map = new Map<string, number>()
  for (const item of aggregateEvents(sorted)) map.set(item.key, item.count)
  return map
}

function eventIdsMatch(a: HistoryEvent[], b: HistoryEvent[]): boolean {
  if (a.length !== b.length) return false
  const left = a.map((event) => event.id).sort()
  const right = b.map((event) => event.id).sort()
  return left.every((id, index) => id === right[index])
}

function mapsEqual(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false
  for (const [key, value] of a) {
    if (b.get(key) !== value) return false
  }
  return true
}

function timestampForFile(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-")
}

async function backupSourceDatabase(sourcePath: string, backupPath: string): Promise<void> {
  const source = new DatabaseSync(sourcePath, { readOnly: true })
  try {
    await backup(source, backupPath)
  } finally {
    try {
      source.close()
    } catch {
      // ignore
    }
  }
}

export async function importLegacyIntoLocal(
  database: LocalDatabase,
  options: ImportLegacyOptions,
): Promise<LegacyImportSummary> {
  const { sourcePath, backupsDir, force = false, now = () => new Date(), logger } = options
  if (!fs.existsSync(sourcePath)) {
    return { ok: false, code: "LEGACY_NOT_FOUND", message: "未找到旧版 OpenCode 数据库。", sourcePath }
  }

  const existingEvents = await database.read((db) => countEvents(db))
  if (existingEvents > 0 && !force) {
    return {
      ok: false,
      code: "DESTINATION_NOT_EMPTY",
      message: "本地已有历史数据，未重复导入。",
      sourcePath,
      existingEvents,
    }
  }

  fs.mkdirSync(backupsDir, { recursive: true })
  const importedAt = now().toISOString()
  const backupPath = path.join(backupsDir, `opencode-pre-import-${timestampForFile(now())}.db`)

  try {
    await backupSourceDatabase(sourcePath, backupPath)
  } catch (error) {
    return {
      ok: false,
      code: "IMPORT_FAILED",
      message: `备份旧版数据库失败：${error instanceof Error ? error.message : String(error)}`,
      sourcePath,
    }
  }

  let legacy: LegacyData
  try {
    legacy = readLegacyData(backupPath)
  } catch (error) {
    return {
      ok: false,
      code: "IMPORT_FAILED",
      message: `读取旧版数据失败：${error instanceof Error ? error.message : String(error)}`,
      sourcePath,
      backupPath,
    }
  }
  if (!legacy.found || legacy.events.length === 0) {
    return {
      ok: false,
      code: "NO_LEGACY_DATA",
      message: "备份中没有找到旧版英语学习数据。",
      sourcePath,
      backupPath,
    }
  }

  const summaryLegacy = summarizeLegacy(legacy)
  const expectedCounts = summaryLegacy.counts
  const expectedActions = summaryLegacy.actions

  try {
    await database.write((db) => {
      replaceEvents(db, legacy.events)
      if (legacy.profile.goal || legacy.profile.updatedAt) {
        writeProfile(db, legacy.profile.goal, legacy.profile.updatedAt)
      }
      if (legacy.settings.bridgeToken) setSetting(db, "bridgeToken", legacy.settings.bridgeToken, importedAt)
      if (legacy.settings.bridgePort !== undefined) {
        setSetting(db, "bridgePort", legacy.settings.bridgePort, importedAt)
      }

      const importedEvents = readEvents(db)
      const importedProfile = readProfile(db)
      const importedToken = getSetting<string>(db, "bridgeToken")
      const eventsMatch = eventIdsMatch(importedEvents, legacy.events)
      const entriesMatch = mapsEqual(aggregateCountMap(importedEvents), aggregateCountMap(legacy.events))
      const goalMatches =
        importedProfile.goal === legacy.profile.goal && importedProfile.updatedAt === legacy.profile.updatedAt
      const tokenMatches = (legacy.settings.bridgeToken ?? undefined) === (importedToken ?? undefined)
      if (!eventsMatch || !entriesMatch || !goalMatches || !tokenMatches) {
        throw new Error("IMPORT_VERIFY_FAILED")
      }
      setSetting(
        db,
        "legacyImport",
        {
          importedAt,
          events: importedEvents.length,
          entries: aggregateEvents(
            [...importedEvents].sort((a, b) =>
              a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
            ),
          ).length,
          goalPresent: Boolean(importedProfile.goal),
          tokenPresent: Boolean(importedToken),
        },
        importedAt,
      )
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const verifyFailed = message === "IMPORT_VERIFY_FAILED"
    logger?.error("legacy import failed", { code: verifyFailed ? "IMPORT_VERIFY_FAILED" : "IMPORT_FAILED" })
    return {
      ok: false,
      code: verifyFailed ? "IMPORT_VERIFY_FAILED" : "IMPORT_FAILED",
      message: verifyFailed ? "导入后核对不一致，已撤回本次导入。" : `导入失败：${message}`,
      sourcePath,
      backupPath,
    }
  }

  const result: LegacyImportSummary = {
    ok: true,
    sourcePath,
    backupPath,
    importedAt,
    events: legacy.events.length,
    entries: summaryLegacy.entries,
    counts: expectedCounts,
    actions: expectedActions,
    goalPresent: Boolean(legacy.profile.goal),
    goalMatches: true,
    tokenPresent: Boolean(legacy.settings.bridgeToken),
    tokenMatches: true,
  }
  logger?.info("legacy import complete", {
    events: result.events,
    entries: result.entries,
    counts: result.counts,
    goalPresent: result.goalPresent,
    tokenPresent: result.tokenPresent,
  })
  return result
}
