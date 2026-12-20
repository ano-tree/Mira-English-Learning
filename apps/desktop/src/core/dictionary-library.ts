import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

import {
  morphologyCandidates,
  normalizeLookupKey,
  type DictionaryHit,
  type DictionaryLookup,
} from "../../../../packages/plugin/src/core/dictionary.ts"
import type { DictionarySource, Example, Phonetic, Sense, TextType } from "../../../../packages/plugin/src/core/types.ts"
import type { LocalDatabase } from "./db.ts"
import type { Logger } from "./logger.ts"
import { REPO_ROOT } from "./paths.ts"

export interface AddedDictionaryInfo {
  id: string
  name: string
  path: string
  entries: number
  sizeBytes: number
  source: string
  importedAt: string
}

export interface DictionaryFileInspection {
  ok: boolean
  entries: number
  aliases: number
  error?: string
}

export interface ImportDictionaryOptions {
  sourcePath: string
  dataDir: string
  destDir: string
  logger?: Logger
}

export interface ImportDictionaryResult {
  ok: boolean
  skipped?: boolean
  info?: AddedDictionaryInfo
  error?: string
}

interface DictionaryRow {
  id: string
  name: string
  path: string
  source: string | null
  entries: number | bigint | null
  size_bytes: number | bigint | null
  imported_at: string | null
}

interface CustomEntryRow {
  source?: string
  headword: string
  phonetic_uk: string | null
  phonetic_us: string | null
  senses_json: string
  examples_json: string
}

export function addedDictionaryId(sourcePath: string): string {
  const normalized = path.resolve(sourcePath).toLowerCase()
  return `added-${createHash("sha256").update(normalized).digest("hex").slice(0, 16)}`
}

export function displayNameFromFile(sourcePath: string): string {
  const base = path.basename(sourcePath).replace(/\.(mdx|sqlite|sqlite3|db)$/i, "").trim()
  return (base || "新词典").slice(0, 80)
}

export async function listAddedDictionaries(database: LocalDatabase): Promise<AddedDictionaryInfo[]> {
  return database.read((db) => {
    const rows = db
      .prepare(
        "SELECT id, name, path, source, entries, size_bytes, imported_at FROM dictionaries WHERE role = 'added' AND status = 'ready' ORDER BY imported_at ASC, rowid ASC",
      )
      .all() as unknown as DictionaryRow[]
    return rows
      .filter((row) => typeof row.id === "string" && typeof row.path === "string" && row.path)
      .map((row) => ({
        id: row.id,
        name: row.name || displayNameFromFile(row.path),
        path: row.path,
        entries: Number(row.entries ?? 0),
        sizeBytes: Number(row.size_bytes ?? 0),
        source: row.source || "sqlite",
        importedAt: row.imported_at || "",
      }))
  })
}

async function saveAddedDictionary(database: LocalDatabase, info: AddedDictionaryInfo): Promise<void> {
  const now = new Date().toISOString()
  await database.write((db) => {
    db.prepare(
      `INSERT INTO dictionaries (id, name, role, path, source, entries, size_bytes, status, imported_at, updated_at)
       VALUES (?, ?, 'added', ?, ?, ?, ?, 'ready', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name, role = 'added', path = excluded.path, source = excluded.source,
         entries = excluded.entries, size_bytes = excluded.size_bytes, status = 'ready',
         imported_at = excluded.imported_at, updated_at = excluded.updated_at`,
    ).run(info.id, info.name, info.path, info.source, info.entries, info.sizeBytes, info.importedAt || now, now)
  })
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>
    return new Set(rows.map((row) => String(row.name || "")))
  } catch {
    return new Set()
  }
}

export function inspectDictionarySqlite(filePath: string): DictionaryFileInspection {
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(filePath, { readOnly: true })
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name),
    )
    if (!tables.has("entries") || !tables.has("aliases")) {
      return { ok: false, entries: 0, aliases: 0, error: "缺少 entries / aliases 表" }
    }
    const cols = tableColumns(db, "entries")
    for (const required of ["source", "normalized", "headword", "senses_json", "examples_json"]) {
      if (!cols.has(required)) return { ok: false, entries: 0, aliases: 0, error: `词条表缺少 ${required} 列` }
    }
    const entries = Number((db.prepare("SELECT COUNT(*) AS count FROM entries").get() as { count: number | bigint }).count)
    const aliases = Number((db.prepare("SELECT COUNT(*) AS count FROM aliases").get() as { count: number | bigint }).count)
    if (!Number.isFinite(entries) || entries <= 0) return { ok: false, entries: 0, aliases: 0, error: "词典里没有词条" }
    return { ok: true, entries, aliases }
  } catch (error) {
    return { ok: false, entries: 0, aliases: 0, error: error instanceof Error ? error.message : String(error) }
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
}

function runPython(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      process.env.ENGLISH_LEARNING_PYTHON || "python",
      args,
      { env, windowsHide: true, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const wrapped = error as Error & { stdout?: string; stderr?: string; killed?: boolean }
          const detail = String(stderr || wrapped.stderr || stdout || wrapped.message || error).trim()
          reject(new Error(wrapped.killed ? "解析超时，词典文件可能过大" : detail || "Python 解析失败"))
          return
        }
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") })
      },
    )
  })
}

function pythonEnv(dataDir: string): NodeJS.ProcessEnv {
  const depsCandidates = [
    process.env.ENGLISH_LEARNING_PYTHON_DEPS,
    path.join(dataDir, "python-deps"),
    path.join(REPO_ROOT, "scripts", ".python-deps"),
  ].filter((item): item is string => typeof item === "string" && item.trim().length > 0 && fs.existsSync(item))
  const existing = process.env.PYTHONPATH ? [process.env.PYTHONPATH] : []
  return { ...process.env, PYTHONPATH: [...depsCandidates, ...existing].join(path.delimiter) }
}

function pythonErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (/No module named ['"]?(readmdict|bs4|lxml|soupsieve)/i.test(raw)) {
    return "缺少 MDX 解析依赖（readmdict / beautifulsoup4 / lxml），请先安装到 Python 或数据目录 python-deps。"
  }
  if (/ENOENT/i.test(raw)) return "未找到 Python，无法解析 MDX 词典。"
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines.at(-1) || "词典导入失败").slice(0, 240)
}

export async function importDictionaryFile(
  database: LocalDatabase,
  options: ImportDictionaryOptions,
): Promise<ImportDictionaryResult> {
  const sourcePath = path.resolve(options.sourcePath)
  const ext = path.extname(sourcePath).toLowerCase()
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
    return { ok: false, error: "词典文件不存在" }
  }
  const id = addedDictionaryId(sourcePath)
  const existing = (await listAddedDictionaries(database)).find((item) => item.id === id)
  if (existing && fs.existsSync(existing.path)) {
    return { ok: true, skipped: true, info: existing }
  }
  fs.mkdirSync(options.destDir, { recursive: true })
  const destPath = path.join(options.destDir, `${id}.sqlite`)
  const tempPath = path.join(options.destDir, `${id}.importing.sqlite`)
  try {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true })
  } catch {
    // ignore old temp cleanup failure
  }

  let kind = "sqlite"
  try {
    if (ext === ".sqlite" || ext === ".db" || ext === ".sqlite3") {
      const inspection = inspectDictionarySqlite(sourcePath)
      if (!inspection.ok) return { ok: false, error: inspection.error || "不是有效的词典数据库" }
      fs.copyFileSync(sourcePath, tempPath)
    } else if (ext === ".mdx") {
      const scriptPath = path.join(REPO_ROOT, "scripts", "import-custom-dictionary.py")
      if (!fs.existsSync(scriptPath)) return { ok: false, error: "缺少 MDX 导入脚本" }
      const name = displayNameFromFile(sourcePath)
      let stdout = ""
      try {
        const result = await runPython(
          [scriptPath, "--input", sourcePath, "--out", tempPath, "--name", name],
          pythonEnv(options.dataDir),
          900_000,
        )
        stdout = result.stdout
      } catch (error) {
        return { ok: false, error: pythonErrorText(error) }
      }
      const lastJson = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .at(-1)
      try {
        const parsed = JSON.parse(lastJson || "{}") as { kind?: string }
        kind = String(parsed.kind || "mdx")
      } catch {
        kind = "mdx"
      }
    } else {
      return { ok: false, error: "仅支持 .mdx / .sqlite / .db 词典文件" }
    }

    const inspection = inspectDictionarySqlite(tempPath)
    if (!inspection.ok) return { ok: false, error: inspection.error || "生成的词典数据库无效" }
    if (fs.existsSync(destPath)) fs.rmSync(destPath, { force: true })
    fs.renameSync(tempPath, destPath)
    const info: AddedDictionaryInfo = {
      id,
      name: displayNameFromFile(sourcePath),
      path: destPath,
      entries: inspection.entries,
      sizeBytes: fs.statSync(destPath).size,
      source: kind,
      importedAt: new Date().toISOString(),
    }
    await saveAddedDictionary(database, info)
    return { ok: true, info }
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup failure
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    try {
      if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup failure
    }
  }
}

export function isDictionaryFileName(filePath: string): boolean {
  return /\.(mdx|sqlite|sqlite3|db)$/i.test(filePath)
}

export function scanDictionaryFolder(folderPath: string, maxDepth = 4, limit = 100): string[] {
  const root = path.resolve(folderPath)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return []
  const found: string[] = []
  const walk = (dir: string, depth: number) => {
    if (found.length >= limit || depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (found.length >= limit) return
      if (entry.name.startsWith(".")) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.isFile() && isDictionaryFileName(full)) {
        // .mdd resource files are not dictionaries.
        found.push(full)
      }
    }
  }
  walk(root, 0)
  return found
}

function parseJsonArray(raw: string): unknown[] {
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function parseSenses(raw: string): Sense[] {
  const result: Sense[] = []
  for (const item of parseJsonArray(raw)) {
    if (!item || typeof item !== "object") continue
    const sense = item as Record<string, unknown>
    const definitions = Array.isArray(sense.definitions)
      ? sense.definitions.filter((definition): definition is string => typeof definition === "string" && definition.trim().length > 0)
      : []
    if (definitions.length === 0) continue
    result.push({
      partOfSpeech: typeof sense.partOfSpeech === "string" ? sense.partOfSpeech : "释义",
      definitions,
    })
  }
  return result
}

function parseExamples(raw: string): Example[] {
  const result: Example[] = []
  for (const item of parseJsonArray(raw)) {
    if (!item || typeof item !== "object") continue
    const example = item as Record<string, unknown>
    if (typeof example.en !== "string" || !example.en.trim()) continue
    result.push({ en: example.en.trim(), zh: typeof example.zh === "string" ? example.zh.trim() : "" })
  }
  return result
}

function rowToCustomHit(row: CustomEntryRow | undefined, id: string, name: string, match: DictionaryHit["match"]): DictionaryHit | undefined {
  if (!row) return undefined
  const senses = parseSenses(row.senses_json)
  const examples = parseExamples(row.examples_json)
  if (senses.length === 0 && examples.length === 0) return undefined
  const hit: DictionaryHit = {
    source: `custom:${id}` as DictionarySource,
    sourceLabel: name,
    headword: String(row.headword || ""),
    senses,
    examples,
    match,
  }
  const phonetic: Phonetic = {}
  if (row.phonetic_uk) phonetic.uk = row.phonetic_uk
  if (row.phonetic_us) phonetic.us = row.phonetic_us
  if (phonetic.uk || phonetic.us) hit.phonetic = phonetic
  return hit
}

type BuiltinSource = "oald" | "merriam"
const BUILTIN_SOURCES: BuiltinSource[] = ["oald", "merriam"]
export const BUILTIN_DICTIONARY_IDS = ["oald", "merriam", "collocations"] as const

interface LookupProvider {
  id: string
  kind: "builtin" | "added"
  path: string
  sources: BuiltinSource[]
  info?: AddedDictionaryInfo
}

function rowToBuiltinHit(row: CustomEntryRow | undefined, match: DictionaryHit["match"]): DictionaryHit | undefined {
  if (!row) return undefined
  const source = String(row.source || "")
  if (source !== "oald" && source !== "merriam") return undefined
  const senses = parseSenses(row.senses_json)
  const examples = parseExamples(row.examples_json)
  if (senses.length === 0 && examples.length === 0) return undefined
  const hit: DictionaryHit = {
    source: source as DictionarySource,
    headword: String(row.headword || ""),
    senses,
    examples,
    match,
  }
  const phonetic: Phonetic = {}
  if (row.phonetic_uk) phonetic.uk = row.phonetic_uk
  if (row.phonetic_us) phonetic.us = row.phonetic_us
  if (phonetic.uk || phonetic.us) hit.phonetic = phonetic
  return hit
}

function lookupAddedDirect(db: DatabaseSync, info: AddedDictionaryInfo, key: string): DictionaryHit | undefined {
  const direct = db
    .prepare(
      "SELECT source, headword, phonetic_uk, phonetic_us, senses_json, examples_json FROM entries WHERE normalized = ? ORDER BY rowid LIMIT 1",
    )
    .get(key) as unknown as CustomEntryRow | undefined
  return rowToCustomHit(direct, info.id, info.name, "exact")
}

function lookupAddedAlias(db: DatabaseSync, info: AddedDictionaryInfo, key: string): DictionaryHit | undefined {
  const alias = db
    .prepare(
      `SELECT e.source AS source, e.headword AS headword, e.phonetic_uk AS phonetic_uk, e.phonetic_us AS phonetic_us,
              e.senses_json AS senses_json, e.examples_json AS examples_json
       FROM aliases a JOIN entries e ON e.source = a.source AND e.normalized = a.target
       WHERE a.normalized = ? ORDER BY a.rowid LIMIT 1`,
    )
    .get(key) as unknown as CustomEntryRow | undefined
  return rowToCustomHit(alias, info.id, info.name, "alias")
}

function lookupBuiltinDirect(db: DatabaseSync, sources: BuiltinSource[], key: string): DictionaryHit | undefined {
  if (sources.length === 0) return undefined
  const stmt = db.prepare(
    "SELECT source, headword, phonetic_uk, phonetic_us, senses_json, examples_json FROM entries WHERE source = ? AND normalized = ? LIMIT 1",
  )
  for (const source of sources) {
    const row = stmt.get(source, key) as unknown as CustomEntryRow | undefined
    const hit = rowToBuiltinHit(row, "exact")
    if (hit) return hit
  }
  return undefined
}

function lookupBuiltinAlias(db: DatabaseSync, sources: BuiltinSource[], key: string): DictionaryHit | undefined {
  if (sources.length === 0) return undefined
  const stmt = db.prepare(
    `SELECT e.source AS source, e.headword AS headword, e.phonetic_uk AS phonetic_uk, e.phonetic_us AS phonetic_us,
            e.senses_json AS senses_json, e.examples_json AS examples_json
     FROM aliases a JOIN entries e ON e.source = a.source AND e.normalized = a.target
     WHERE a.source = ? AND a.normalized = ? LIMIT 1`,
  )
  for (const source of sources) {
    const row = stmt.get(source, key) as unknown as CustomEntryRow | undefined
    const hit = rowToBuiltinHit(row, "alias")
    if (hit) return hit
  }
  return undefined
}

export interface DictionaryLibraryOptions {
  primaryPath?: string
  added?: AddedDictionaryInfo[]
  /** Stable id of the user-selected primary dictionary ("oald", "merriam", "collocations", or an added id). */
  primaryId?: string | null
  /** Built-in dictionary cards removed from the app (e.g. ["oald"]). */
  disabledBuiltins?: string[]
  logger?: Logger
}

export class DictionaryLibrary implements DictionaryLookup {
  private readonly providers: LookupProvider[]
  readonly available: boolean

  constructor(options: DictionaryLibraryOptions) {
    const primaryId = typeof options.primaryId === "string" && options.primaryId.trim() ? options.primaryId.trim() : null
    const disabledBuiltins = new Set(
      (Array.isArray(options.disabledBuiltins) ? options.disabledBuiltins : []).filter(
        (id): id is string =>
          typeof id === "string" && (BUILTIN_DICTIONARY_IDS as readonly string[]).includes(id),
      ),
    )
    const enabledSources = BUILTIN_SOURCES.filter((source) => !disabledBuiltins.has(source))
    const primaryBuiltin = primaryId === "oald" || primaryId === "merriam" ? (primaryId as BuiltinSource) : null
    const builtinSources: BuiltinSource[] =
      primaryBuiltin && enabledSources.includes(primaryBuiltin)
        ? [primaryBuiltin, ...enabledSources.filter((source) => source !== primaryBuiltin)]
        : [...enabledSources]
    const primaryPath = options.primaryPath || ""
    let builtinUsable = false
    if (builtinSources.length > 0 && primaryPath && fs.existsSync(primaryPath)) {
      try {
        const probe = new DatabaseSync(primaryPath, { readOnly: true })
        try {
          probe.prepare("SELECT source, normalized FROM entries LIMIT 0")
          probe.prepare("SELECT source, normalized, target FROM aliases LIMIT 0")
          builtinUsable = true
        } finally {
          probe.close()
        }
      } catch (error) {
        options.logger?.warn("primary dictionary unavailable", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const addedProviders: LookupProvider[] = []
    for (const item of options.added || []) {
      if (!fs.existsSync(item.path)) {
        options.logger?.warn("added dictionary file missing", { id: item.id })
        continue
      }
      const inspection = inspectDictionarySqlite(item.path)
      if (!inspection.ok) {
        options.logger?.warn("added dictionary invalid", { id: item.id, error: inspection.error })
        continue
      }
      addedProviders.push({ id: item.id, kind: "added", path: item.path, sources: [], info: item })
    }
    const builtinProvider: LookupProvider | null = builtinUsable
      ? { id: "builtin", kind: "builtin", path: primaryPath, sources: builtinSources }
      : null
    // Priority: a user-selected added dictionary goes first, then built-ins (with source order
    // honoring a selected built-in primary), then the remaining added dictionaries in import order.
    const ordered: LookupProvider[] = []
    const primaryAdded = primaryId
      ? addedProviders.find((item) => item.kind === "added" && item.id === primaryId)
      : undefined
    if (primaryAdded) ordered.push(primaryAdded)
    if (builtinProvider) ordered.push(builtinProvider)
    for (const item of addedProviders) {
      if (item === primaryAdded) continue
      ordered.push(item)
    }
    this.providers = ordered
    this.available = ordered.length > 0
  }

  lookup(text: string, _type?: TextType): DictionaryHit | undefined {
    const key = normalizeLookupKey(text)
    if (!key || this.providers.length === 0) return undefined
    const opened: Array<{ provider: LookupProvider; db: DatabaseSync }> = []
    try {
      for (const provider of this.providers) {
        try {
          opened.push({ provider, db: new DatabaseSync(provider.path, { readOnly: true }) })
        } catch {
          // Skip a temporarily unreadable file; the next dictionary still works.
        }
      }
      const direct = (provider: LookupProvider, db: DatabaseSync, lookupKey: string) =>
        provider.kind === "builtin"
          ? lookupBuiltinDirect(db, provider.sources, lookupKey)
          : lookupAddedDirect(db, provider.info!, lookupKey)
      const alias = (provider: LookupProvider, db: DatabaseSync, lookupKey: string) =>
        provider.kind === "builtin"
          ? lookupBuiltinAlias(db, provider.sources, lookupKey)
          : lookupAddedAlias(db, provider.info!, lookupKey)
      // Direct articles across all dictionaries in priority order beat aliases; aliases beat morphology.
      for (const { provider, db } of opened) {
        const hit = direct(provider, db, key)
        if (hit) return hit
      }
      for (const { provider, db } of opened) {
        const hit = alias(provider, db, key)
        if (hit) return hit
      }
      // Phrase lookup stays exact; only single lexical words get inflection fallbacks.
      if (!/^[a-z][a-z'’-]*$/.test(key)) return undefined
      for (const candidate of morphologyCandidates(key)) {
        for (const { provider, db } of opened) {
          const hit = direct(provider, db, candidate)
          if (hit) return { ...hit, match: "morphology" }
        }
        for (const { provider, db } of opened) {
          const hit = alias(provider, db, candidate)
          if (hit) return { ...hit, match: "morphology" }
        }
      }
      return undefined
    } finally {
      for (const { db } of opened) {
        try {
          db.close()
        } catch {
          // ignore close failures
        }
      }
    }
  }

  close(): void {
    // Lookups use short-lived read-only connections; nothing persistent to close.
  }
}
