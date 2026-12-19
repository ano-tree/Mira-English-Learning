import fs from "node:fs"
import { DatabaseSync } from "node:sqlite"

export interface DictionaryCardInfo {
  id: "oald" | "merriam" | "collocations"
  name: string
  subtitle: string
  role: "primary" | "secondary" | "bonus"
  status: "ready" | "unavailable"
  entries?: number
  aliases?: number
  pairs?: number
  keys?: number
}

export interface DictionaryInfo {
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
  dictionaries: DictionaryCardInfo[]
  checkedAt: string
}

function unavailableCards(): DictionaryCardInfo[] {
  return [
    {
      id: "oald",
      name: "牛津高阶英汉双解词典",
      subtitle: "Oxford Advanced Learner's Dictionary · 9th ed.",
      role: "primary",
      status: "unavailable",
    },
    {
      id: "merriam",
      name: "韦氏高阶英汉双解词典",
      subtitle: "Merriam-Webster's Advanced Learner's EN-ZH",
      role: "secondary",
      status: "unavailable",
    },
    {
      id: "collocations",
      name: "牛津英语搭配词典",
      subtitle: "Oxford Collocations Dictionary · 2nd ed. (汉英反查)",
      role: "bonus",
      status: "unavailable",
    },
  ]
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB"
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function inspectDictionary(filePath: string, now: () => Date = () => new Date()): DictionaryInfo {
  const checkedAt = now().toISOString()
  const exists = Boolean(filePath) && fs.existsSync(filePath)
  if (!exists) {
    return {
      ok: false,
      path: filePath,
      exists: false,
      status: "missing",
      sizeBytes: 0,
      sizeLabel: "0 MB",
      error: "未找到本地词典数据库文件。",
      totals: { entries: 0, aliases: 0, collocations: 0, collocationKeys: 0 },
      dictionaries: unavailableCards(),
      checkedAt,
    }
  }
  const sizeBytes = fs.statSync(filePath).size
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(filePath, { readOnly: true })
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name),
    )
    if (!tables.has("entries") || !tables.has("aliases")) {
      throw new Error("词典数据库缺少 entries / aliases 表。")
    }
    const entriesBySource = new Map<string, number>()
    for (const row of db.prepare("SELECT source, COUNT(*) AS count FROM entries GROUP BY source").all() as Array<{
      source: string
      count: number | bigint
    }>) {
      entriesBySource.set(String(row.source), Number(row.count))
    }
    const aliasesBySource = new Map<string, number>()
    for (const row of db.prepare("SELECT source, COUNT(*) AS count FROM aliases GROUP BY source").all() as Array<{
      source: string
      count: number | bigint
    }>) {
      aliasesBySource.set(String(row.source), Number(row.count))
    }
    const oaldEntries = entriesBySource.get("oald") ?? 0
    const merriamEntries = entriesBySource.get("merriam") ?? 0
    const totalEntries = oaldEntries + merriamEntries
    const totalAliases = [...aliasesBySource.values()].reduce((sum, value) => sum + value, 0)
    let collocationCount = 0
    let collocationKeys = 0
    const hasCollocations = tables.has("collocations")
    if (hasCollocations) {
      const countRow = db.prepare("SELECT COUNT(*) AS count FROM collocations").get() as { count: number | bigint }
      collocationCount = Number(countRow.count)
      const keyRow = db.prepare("SELECT COUNT(DISTINCT zh_key) AS count FROM collocations").get() as {
        count: number | bigint
      }
      collocationKeys = Number(keyRow.count)
    }
    if (totalEntries === 0) throw new Error("词典数据库里没有词条。")
    return {
      ok: true,
      path: filePath,
      exists: true,
      status: "ready",
      sizeBytes,
      sizeLabel: formatSize(sizeBytes),
      totals: {
        entries: totalEntries,
        aliases: totalAliases,
        collocations: collocationCount,
        collocationKeys,
      },
      dictionaries: [
        {
          id: "oald",
          name: "牛津高阶英汉双解词典",
          subtitle: "Oxford Advanced Learner's Dictionary · 9th ed.",
          role: "primary",
          status: oaldEntries > 0 ? "ready" : "unavailable",
          entries: oaldEntries,
          aliases: aliasesBySource.get("oald") ?? 0,
        },
        {
          id: "merriam",
          name: "韦氏高阶英汉双解词典",
          subtitle: "Merriam-Webster's Advanced Learner's EN-ZH",
          role: "secondary",
          status: merriamEntries > 0 ? "ready" : "unavailable",
          entries: merriamEntries,
          aliases: aliasesBySource.get("merriam") ?? 0,
        },
        {
          id: "collocations",
          name: "牛津英语搭配词典",
          subtitle: "Oxford Collocations Dictionary · 2nd ed. (汉英反查)",
          role: "bonus",
          status: hasCollocations ? "ready" : "unavailable",
          pairs: collocationCount,
          keys: collocationKeys,
        },
      ],
      checkedAt,
    }
  } catch (error) {
    return {
      ok: false,
      path: filePath,
      exists: true,
      status: "error",
      sizeBytes,
      sizeLabel: formatSize(sizeBytes),
      error: error instanceof Error ? error.message : String(error),
      totals: { entries: 0, aliases: 0, collocations: 0, collocationKeys: 0 },
      dictionaries: unavailableCards(),
      checkedAt,
    }
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
}
