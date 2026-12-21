import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"

import type { LocalDatabase } from "./db.ts"
import { deleteSetting, getSetting, setSetting } from "./repository.ts"
import { inspectDictionary, type DictionaryCardInfo } from "./dictionary-info.ts"
import {
  BUILTIN_DICTIONARY_IDS,
  DictionaryLibrary,
  inspectDictionarySqlite,
  listAddedDictionaries,
  type AddedDictionaryInfo,
} from "./dictionary-library.ts"
import type { Logger } from "./logger.ts"

export const DICTIONARY_PRIMARY_SETTING = "dictionaryPrimaryId"
export const DICTIONARY_DISABLED_SETTING = "dictionaryDisabledBuiltins"

export interface DictionaryConfig {
  primaryId: string | null
  disabledBuiltins: string[]
}

export interface AddedDictionaryCard {
  id: string
  name: string
  subtitle: string
  role: "added"
  status: "ready" | "unavailable"
  entries: number
  sizeBytes: number
  importedAt: string
  source: string
  path?: string
  primary?: boolean
}

export interface ManagedDictionaryCard extends DictionaryCardInfo {
  primary?: boolean
}

export interface DictionaryReport {
  ok: boolean
  path: string
  exists: boolean
  status: "ready" | "missing" | "error"
  sizeBytes: number
  sizeLabel: string
  error?: string
  totals: {
    entries: number
    aliases: number
    collocations: number
    collocationKeys: number
  }
  dictionaries: ManagedDictionaryCard[]
  added: AddedDictionaryCard[]
  primaryId: string | null
  primaryName: string | null
  disabledBuiltins: string[]
  available: boolean
  defaultPath: string
  isCustom: boolean
  dictionaryAvailable: boolean
  bridgePort: number | null
  checkedAt: string
}

export class DictionaryRegistryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "DictionaryRegistryError"
    this.code = code
  }
}

export function readDictionaryConfigFromDb(db: import("node:sqlite").DatabaseSync): DictionaryConfig {
  const rawPrimary = getSetting<unknown>(db, DICTIONARY_PRIMARY_SETTING)
  const primaryId = typeof rawPrimary === "string" && rawPrimary.trim() ? rawPrimary.trim() : null
  const rawDisabled = getSetting<unknown>(db, DICTIONARY_DISABLED_SETTING)
  const disabledBuiltins = [
    ...new Set(
      (Array.isArray(rawDisabled) ? rawDisabled : []).filter(
        (id): id is string => typeof id === "string" && (BUILTIN_DICTIONARY_IDS as readonly string[]).includes(id),
      ),
    ),
  ]
  return { primaryId, disabledBuiltins }
}

export async function readDictionaryConfig(database: LocalDatabase): Promise<DictionaryConfig> {
  return database.read((db) => readDictionaryConfigFromDb(db))
}

export async function createDictionaryLibrary(
  database: LocalDatabase,
  primaryPath: string,
  logger?: Logger,
): Promise<DictionaryLibrary> {
  const config = await readDictionaryConfig(database)
  const added = await listAddedDictionaries(database).catch(() => [])
  return new DictionaryLibrary({
    primaryPath,
    added,
    primaryId: config.primaryId,
    disabledBuiltins: config.disabledBuiltins,
    logger,
  })
}

function backupFileName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  return `dictionaries-config-${stamp}-${randomBytes(2).toString("hex")}.json`
}

export function backupDictionaryConfig(
  db: import("node:sqlite").DatabaseSync,
  backupsDir: string,
): string {
  fs.mkdirSync(backupsDir, { recursive: true })
  const config = readDictionaryConfigFromDb(db)
  const rows = db
    .prepare(
      "SELECT id, name, role, path, source, entries, size_bytes, status, imported_at, updated_at FROM dictionaries ORDER BY rowid ASC",
    )
    .all()
  const target = path.join(backupsDir, backupFileName())
  fs.writeFileSync(
    target,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        primaryId: config.primaryId,
        disabledBuiltins: config.disabledBuiltins,
        dictionaries: rows,
      },
      null,
      2,
    ),
    "utf8",
  )
  return target
}

function toAddedCard(info: AddedDictionaryInfo): AddedDictionaryCard {
  let ready = false
  try {
    ready = fs.existsSync(info.path) && inspectDictionarySqlite(info.path).ok
  } catch {
    ready = false
  }
  return {
    id: info.id,
    name: info.name,
    subtitle: info.source === "sqlite" ? "SQLite 词典" : "MDX 导入词典",
    role: "added",
    status: ready ? "ready" : "unavailable",
    entries: info.entries,
    sizeBytes: info.sizeBytes,
    importedAt: info.importedAt,
    source: info.source,
  }
}

export async function buildDictionaryReport(options: {
  database: LocalDatabase
  activeDictionaryPath: string
  dictionaryAvailable?: boolean
  bridgePort?: number | null
  defaultPath: string
  logger?: Logger
}): Promise<DictionaryReport> {
  const { database, activeDictionaryPath, defaultPath } = options
  const base = inspectDictionary(activeDictionaryPath)
  const config = await readDictionaryConfig(database)
  const disabledSet = new Set(config.disabledBuiltins)
  const addedInfo = await listAddedDictionaries(database).catch((error) => {
    options.logger?.warn("added dictionary list failed", { error: error instanceof Error ? error.message : String(error) })
    return [] as AddedDictionaryInfo[]
  })
  const builtinCards: ManagedDictionaryCard[] = (base.dictionaries || [])
    .filter((card) => !disabledSet.has(card.id) && card.status === "ready")
    .map((card) => ({ ...card }))
  const addedCards: AddedDictionaryCard[] = addedInfo.map(toAddedCard)

  // Effective primary: configured id when it is ready, otherwise first lookup-capable ready card
  // (oald → merriam → added), with collocations only as a last label fallback.
  const readyIds = new Set<string>([
    ...builtinCards.filter((card) => card.status === "ready").map((card) => card.id),
    ...addedCards.filter((card) => card.status === "ready").map((card) => card.id),
  ])
  const lookupReadyIds = new Set<string>([
    ...builtinCards
      .filter((card) => card.id !== "collocations" && card.status === "ready")
      .map((card) => card.id),
    ...addedCards.filter((card) => card.status === "ready").map((card) => card.id),
  ])
  const fallbackOrder = [
    ...builtinCards.filter((card) => card.id !== "collocations").map((card) => card.id),
    ...addedCards.map((card) => card.id),
  ]
  let primaryId: string | null = null
  if (config.primaryId && readyIds.has(config.primaryId)) primaryId = config.primaryId
  else primaryId = fallbackOrder.find((id) => readyIds.has(id)) ?? null
  for (const card of builtinCards) card.primary = card.id === primaryId
  for (const card of addedCards) card.primary = card.id === primaryId
  const primaryName =
    [...builtinCards, ...addedCards].find((card) => card.id === primaryId)?.name ?? null

  // Totals describe the enabled built-in dictionaries (added dictionaries stay separate).
  const visibleById = new Map(builtinCards.map((card) => [card.id, card]))
  const oald = visibleById.get("oald")
  const merriam = visibleById.get("merriam")
  const collocations = visibleById.get("collocations")
  const totals = {
    entries:
      (oald?.status === "ready" ? Number(oald.entries ?? 0) : 0) +
      (merriam?.status === "ready" ? Number(merriam.entries ?? 0) : 0),
    aliases:
      (oald?.status === "ready" ? Number(oald.aliases ?? 0) : 0) +
      (merriam?.status === "ready" ? Number(merriam.aliases ?? 0) : 0),
    collocations: collocations?.status === "ready" ? Number(collocations.pairs ?? 0) : 0,
    collocationKeys: collocations?.status === "ready" ? Number(collocations.keys ?? 0) : 0,
  }
  return {
    ...base,
    totals,
    dictionaries: builtinCards,
    added: addedCards,
    primaryId,
    primaryName,
    disabledBuiltins: config.disabledBuiltins,
    available: lookupReadyIds.size > 0,
    defaultPath,
    isCustom: path.resolve(activeDictionaryPath) !== path.resolve(defaultPath),
    dictionaryAvailable: Boolean(options.dictionaryAvailable),
    bridgePort: options.bridgePort ?? null,
  }
}

function sortedCards(report: DictionaryReport): ManagedDictionaryCard[] {
  return [...report.dictionaries, ...report.added] as ManagedDictionaryCard[]
}

export async function setDictionaryPrimary(
  database: LocalDatabase,
  id: unknown,
  options: { activeDictionaryPath: string; backupsDir: string; defaultPath: string; logger?: Logger },
): Promise<{ backupFile: string; primaryId: string }> {
  if (typeof id !== "string" || !id.trim()) {
    throw new DictionaryRegistryError("INVALID_DICTIONARY", "词典 ID 无效。")
  }
  const targetId = id.trim()
  const report = await buildDictionaryReport({
    database,
    activeDictionaryPath: options.activeDictionaryPath,
    defaultPath: options.defaultPath,
    logger: options.logger,
  })
  const card = sortedCards(report).find((item) => item.id === targetId)
  if (!card) throw new DictionaryRegistryError("NOT_FOUND", "词典不存在或已被移除。")
  if (card.status !== "ready") {
    throw new DictionaryRegistryError("NOT_AVAILABLE", "这本词典当前不可用，无法设为主词典。")
  }
  const backupFile = await database.write((db) => {
    const target = backupDictionaryConfig(db, options.backupsDir)
    setSetting(db, DICTIONARY_PRIMARY_SETTING, targetId)
    return target
  })
  return { backupFile, primaryId: targetId }
}

export interface DeleteDictionaryResult {
  deletedId: string
  deletedName: string
  kind: "builtin" | "added"
  fallbackPrimaryId: string | null
  fallbackPrimaryName: string | null
  removedFile: boolean
  backupFile: string
}

export async function deleteDictionary(
  database: LocalDatabase,
  id: unknown,
  options: {
    activeDictionaryPath: string
    dictDir: string
    backupsDir: string
    defaultPath: string
    logger?: Logger
  },
): Promise<DeleteDictionaryResult> {
  if (typeof id !== "string" || !id.trim()) {
    throw new DictionaryRegistryError("INVALID_DICTIONARY", "词典 ID 无效。")
  }
  const targetId = id.trim()
  const report = await buildDictionaryReport({
    database,
    activeDictionaryPath: options.activeDictionaryPath,
    defaultPath: options.defaultPath,
    logger: options.logger,
  })
  const cards = sortedCards(report)
  const card = cards.find((item) => item.id === targetId)
  if (!card) throw new DictionaryRegistryError("NOT_FOUND", "词典不存在或已被移除。")
  const isBuiltin = (BUILTIN_DICTIONARY_IDS as readonly string[]).includes(targetId)
  const addedInfo = isBuiltin ? undefined : (await listAddedDictionaries(database)).find((item) => item.id === targetId)
  if (!isBuiltin && !addedInfo) throw new DictionaryRegistryError("NOT_FOUND", "词典不存在或已被移除。")

  const fallback =
    report.primaryId === targetId
      ? cards.find(
          (item) => item.id !== targetId && item.id !== "collocations" && item.status === "ready",
        ) ?? null
      : null
  const managedFile = addedInfo?.path || ""
  const dictRoot = path.resolve(options.dictDir)
  const resolvedFile = managedFile ? path.resolve(managedFile) : ""
  const isManagedCopy = Boolean(
    resolvedFile && (resolvedFile === dictRoot || resolvedFile.startsWith(`${dictRoot}${path.sep}`)),
  )

  const backupFile = await database.write((db) => {
    const target = backupDictionaryConfig(db, options.backupsDir)
    const config = readDictionaryConfigFromDb(db)
    if (isBuiltin) {
      const disabled = [...new Set([...config.disabledBuiltins, targetId])]
      setSetting(db, DICTIONARY_DISABLED_SETTING, disabled)
    } else {
      db.prepare("DELETE FROM dictionaries WHERE id = ? AND role = 'added'").run(targetId)
    }
    const shouldUpdatePrimary =
      config.primaryId === targetId || report.primaryId === targetId || (isBuiltin && config.primaryId === targetId)
    if (shouldUpdatePrimary) {
      if (fallback) setSetting(db, DICTIONARY_PRIMARY_SETTING, fallback.id)
      else deleteSetting(db, DICTIONARY_PRIMARY_SETTING)
    }
    return target
  })

  let removedFile = false
  if (!isBuiltin && isManagedCopy && resolvedFile && fs.existsSync(resolvedFile)) {
    try {
      fs.rmSync(resolvedFile, { force: true })
      removedFile = true
    } catch (error) {
      options.logger?.warn("dictionary managed copy delete failed", {
        id: targetId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  options.logger?.info("dictionary deleted", {
    id: targetId,
    kind: isBuiltin ? "builtin" : "added",
    removedFile,
    fallbackPrimaryId: fallback?.id ?? null,
  })
  return {
    deletedId: targetId,
    deletedName: card.name,
    kind: isBuiltin ? "builtin" : "added",
    fallbackPrimaryId: fallback?.id ?? null,
    fallbackPrimaryName: fallback?.name ?? null,
    removedFile,
    backupFile,
  }
}
