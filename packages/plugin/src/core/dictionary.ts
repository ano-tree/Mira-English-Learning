import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import type { DictionarySource, Example, Phonetic, Sense, TextType } from "./types.ts"

export type DictionaryMatch = "exact" | "alias" | "morphology"

export const DICTIONARY_LABELS: Record<string, string> = {
  oald: "牛津高阶",
  merriam: "韦氏高阶",
}

export interface DictionaryHit {
  source: DictionarySource
  sourceLabel?: string
  headword: string
  phonetic?: Phonetic
  senses: Sense[]
  examples: Example[]
  match: DictionaryMatch
}

export interface DictionaryLookup {
  lookup(text: string, type?: TextType): DictionaryHit | undefined
}

interface EntryRow {
  source: string
  headword: string
  phonetic_uk: string | null
  phonetic_us: string | null
  senses_json: string
  examples_json: string
}

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_DICTIONARY_PATH = resolve(HERE, "../../../../data/dictionaries/dictionary.sqlite")
const SOURCES: DictionarySource[] = ["oald", "merriam"]
const ENTRY_SQL = `SELECT source, headword, phonetic_uk, phonetic_us, senses_json, examples_json
  FROM entries WHERE source = ? AND normalized = ? LIMIT 1`
const ALIAS_SQL = `SELECT e.source AS source, e.headword AS headword, e.phonetic_uk AS phonetic_uk,
    e.phonetic_us AS phonetic_us, e.senses_json AS senses_json, e.examples_json AS examples_json
  FROM aliases a JOIN entries e ON e.source = a.source AND e.normalized = a.target
  WHERE a.source = ? AND a.normalized = ? LIMIT 1`

function isSource(value: unknown): value is DictionarySource {
  return value === "oald" || value === "merriam"
}

export function normalizeLookupKey(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase()
}

/**
 * Candidate base forms for common English inflections. Aliases in the imported dictionary
 * (MDX @@@LINK entries) are tried before these fallbacks; morphology is only a safety net.
 */
export function morphologyCandidates(word: string): string[] {
  const out: string[] = []
  const add = (candidate: string) => {
    if (candidate.length >= 2 && candidate !== word && !out.includes(candidate)) out.push(candidate)
  }
  if (word.endsWith("ies") && word.length > 3) add(`${word.slice(0, -3)}y`)
  if (word.endsWith("ves") && word.length > 3) {
    add(`${word.slice(0, -3)}f`)
    add(`${word.slice(0, -3)}fe`)
  }
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 2) add(word.slice(0, -1))
  if (word.endsWith("es") && word.length > 3) add(word.slice(0, -2))
  if (word.endsWith("ied") && word.length > 3) add(`${word.slice(0, -3)}y`)
  if (word.endsWith("ed") && word.length > 3) {
    const stem = word.slice(0, -2)
    add(`${stem}e`)
    add(stem)
    if (stem.length >= 2 && stem.at(-1) === stem.at(-2)) add(stem.slice(0, -1))
  }
  if (word.endsWith("ing") && word.length > 4) {
    const stem = word.slice(0, -3)
    add(`${stem}e`)
    add(stem)
    if (stem.length >= 2 && stem.at(-1) === stem.at(-2)) add(stem.slice(0, -1))
  }
  if (word.endsWith("ier") && word.length > 3) add(`${word.slice(0, -3)}y`)
  if (word.endsWith("iest") && word.length > 4) add(`${word.slice(0, -4)}y`)
  if (word.endsWith("er") && word.length > 3) {
    const stem = word.slice(0, -2)
    add(stem)
    add(`${stem}e`)
  }
  if (word.endsWith("est") && word.length > 4) {
    const stem = word.slice(0, -3)
    add(stem)
    add(`${stem}e`)
  }
  return out
}

function parseSenses(raw: string): Sense[] {
  try {
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    const out: Sense[] = []
    for (const item of value) {
      if (!item || typeof item !== "object") continue
      const sense = item as Record<string, unknown>
      const definitions = Array.isArray(sense.definitions)
        ? sense.definitions.filter((definition): definition is string => typeof definition === "string" && definition.trim().length > 0)
        : []
      if (definitions.length === 0) continue
      out.push({ partOfSpeech: typeof sense.partOfSpeech === "string" ? sense.partOfSpeech : "释义", definitions })
    }
    return out
  } catch {
    return []
  }
}

function parseExamples(raw: string): Example[] {
  try {
    const value = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    const out: Example[] = []
    for (const item of value) {
      if (!item || typeof item !== "object") continue
      const example = item as Record<string, unknown>
      if (typeof example.en !== "string" || !example.en.trim()) continue
      out.push({ en: example.en.trim(), zh: typeof example.zh === "string" ? example.zh.trim() : "" })
    }
    return out
  } catch {
    return []
  }
}

function rowToHit(row: EntryRow, match: DictionaryMatch): DictionaryHit | undefined {
  if (!isSource(row.source)) return undefined
  const senses = parseSenses(row.senses_json)
  const examples = parseExamples(row.examples_json)
  if (senses.length === 0 && examples.length === 0) return undefined
  const hit: DictionaryHit = {
    source: row.source,
    headword: row.headword,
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

function findDirect(db: DatabaseSync, key: string, sources: readonly string[] = SOURCES): DictionaryHit | undefined {
  const statement = db.prepare(ENTRY_SQL)
  for (const source of sources) {
    const row = statement.get(source, key) as unknown as EntryRow | undefined
    if (row) {
      const hit = rowToHit(row, "exact")
      if (hit) return hit
    }
  }
  return undefined
}

function findAlias(db: DatabaseSync, key: string, sources: readonly string[] = SOURCES): DictionaryHit | undefined {
  const statement = db.prepare(ALIAS_SQL)
  for (const source of sources) {
    // The JOIN guarantees we only return hits whose target article actually exists.
    const row = statement.get(source, key) as unknown as EntryRow | undefined
    if (row) {
      const hit = rowToHit(row, "alias")
      if (hit) return hit
    }
  }
  return undefined
}

/**
 * Read-only local dictionary. Each lookup opens and closes the SQLite file so the dictionary
 * database can be re-imported / replaced while the OpenCode server is running, and so idle
 * plugin instances keep no file handle open.
 */
export class Dictionary implements DictionaryLookup {
  readonly path: string

  constructor(path: string) {
    this.path = path
    if (!existsSync(path)) throw new Error(`Dictionary database not found: ${path}`)
    // Validate the file is a readable SQLite database and has the expected tables.
    this.withDb((db) => {
      db.prepare("SELECT source, normalized FROM entries LIMIT 0")
      db.prepare("SELECT source, normalized, target FROM aliases LIMIT 0")
    })
  }

  private withDb<T>(work: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(this.path, { readOnly: true })
    try {
      return work(db)
    } finally {
      try {
        db.close()
      } catch {
        // ignore close failures
      }
    }
  }

  stats(): { entries: number; aliases: number; bySource: Record<string, number> } {
    return this.withDb((db) => {
      const entries = Number((db.prepare("SELECT COUNT(*) AS count FROM entries").get() as { count: number | bigint }).count)
      const aliases = Number((db.prepare("SELECT COUNT(*) AS count FROM aliases").get() as { count: number | bigint }).count)
      const rows = db.prepare("SELECT source, COUNT(*) AS count FROM entries GROUP BY source").all() as Array<{
        source: string
        count: number | bigint
      }>
      const bySource: Record<string, number> = {}
      for (const row of rows) bySource[String(row.source)] = Number(row.count)
      return { entries, aliases, bySource }
    })
  }

  lookupDirect(text: string, sources: readonly string[] = SOURCES): DictionaryHit | undefined {
    const key = normalizeLookupKey(text)
    if (!key) return undefined
    return this.withDb((db) => findDirect(db, key, sources))
  }

  lookupAlias(text: string, sources: readonly string[] = SOURCES): DictionaryHit | undefined {
    const key = normalizeLookupKey(text)
    if (!key) return undefined
    return this.withDb((db) => findAlias(db, key, sources))
  }

  lookup(text: string, _type?: TextType, sources: readonly string[] = SOURCES): DictionaryHit | undefined {
    const key = normalizeLookupKey(text)
    if (!key) return undefined
    return this.withDb((db) => {
      // A real article in either dictionary beats a redirect in the other: OALD redirects a few
      // derived words to a less precise root (implementation -> implement, latency -> latent),
      // while Merriam-Webster carries the actual headword.
      const direct = findDirect(db, key, sources)
      if (direct) return direct
      const alias = findAlias(db, key, sources)
      if (alias) return alias

      // Phrase lookup stays exact; only single lexical words get inflection fallbacks.
      if (!/^[a-z][a-z'’-]*$/.test(key)) return undefined
      for (const candidate of morphologyCandidates(key)) {
        const hit = findDirect(db, candidate, sources) ?? findAlias(db, candidate, sources)
        if (hit) return { ...hit, match: "morphology" }
      }
      return undefined
    })
  }

  /** Kept for lifecycle symmetry with the plugin cleanup; lookups hold no persistent handle. */
  close(): void {
    // no-op
  }
}
