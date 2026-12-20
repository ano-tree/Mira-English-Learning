import type { DatabaseSync } from "node:sqlite"
import { aggregateEvents, previewOf } from "../../../../packages/plugin/src/core/store.ts"
import type {
  ActionKind,
  HistoryEvent,
  HistoryItem,
  Profile,
  TextType,
} from "../../../../packages/plugin/src/core/types.ts"

export interface HistorySnapshot {
  items: HistoryItem[]
  totalEvents: number
  entries: number
  counts: Record<TextType, number>
}

export interface HistoryQueryOptions {
  query?: string
  type?: TextType | null
}

export interface HistoryQueryResult extends HistorySnapshot {
  totalEntries: number
  query: string
  type: TextType | null
}

interface EventRow {
  id: string
  text: string
  normalized: string
  type: string
  action: string
  result_json: string
  context_json: string | null
  source_json: string | null
  created_at: string
}

const TEXT_TYPES: TextType[] = ["word", "phrase", "sentence"]
const ACTIONS: ActionKind[] = ["translate", "explain", "ask"]

function isTextType(value: string): value is TextType {
  return (TEXT_TYPES as string[]).includes(value)
}

function isActionKind(value: string): value is ActionKind {
  return (ACTIONS as string[]).includes(value)
}

function parseJson(raw: string | null): unknown {
  if (raw === null || raw === undefined || raw === "") return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function rowToEvent(row: EventRow): HistoryEvent | undefined {
  if (!isTextType(row.type) || !isActionKind(row.action)) return undefined
  const result = parseJson(row.result_json)
  if (!result || typeof result !== "object" || typeof (result as { kind?: unknown }).kind !== "string") return undefined
  const event: Record<string, unknown> = {
    id: row.id,
    text: row.text,
    normalized: row.normalized,
    type: row.type,
    action: row.action,
    result,
    createdAt: row.created_at,
  }
  const context = parseJson(row.context_json)
  if (context && typeof context === "object") event.context = context
  const source = parseJson(row.source_json)
  if (source && typeof source === "object") event.source = source
  return event as unknown as HistoryEvent
}

export function readEvents(db: DatabaseSync): HistoryEvent[] {
  const rows = db
    .prepare(
      "SELECT id, text, normalized, type, action, result_json, context_json, source_json, created_at FROM events ORDER BY seq ASC",
    )
    .all() as unknown as EventRow[]
  const events: HistoryEvent[] = []
  for (const row of rows) {
    const event = rowToEvent(row)
    if (event) events.push(event)
  }
  return events
}

export function replaceEvents(db: DatabaseSync, events: HistoryEvent[]): void {
  db.exec("DELETE FROM events;")
  const insert = db.prepare(
    "INSERT INTO events (id, text, normalized, type, action, result_json, context_json, source_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
  const seen = new Set<string>()
  for (const event of events) {
    if (!event || typeof event.id !== "string" || seen.has(event.id)) continue
    seen.add(event.id)
    insert.run(
      event.id,
      String(event.text ?? ""),
      String(event.normalized ?? ""),
      String(event.type ?? "word"),
      String(event.action ?? "translate"),
      JSON.stringify(event.result ?? {}),
      event.context === undefined ? null : JSON.stringify(event.context),
      event.source === undefined ? null : JSON.stringify(event.source),
      String(event.createdAt ?? new Date().toISOString()),
    )
  }
}

export interface DeleteHistoryResult {
  deletedKeys: string[]
  deletedEntries: number
  deletedEvents: number
}

/**
 * Deletes every stored event belonging to the selected History entries (normalized keys),
 * including all actions/occurrences of those entries. Other entries, learning cards, profile,
 * settings and dictionary files are untouched.
 */
export function deleteHistoryEntries(db: DatabaseSync, rawKeys: unknown): DeleteHistoryResult {
  const keys = [
    ...new Set(
      (Array.isArray(rawKeys) ? rawKeys : [])
        .filter((key): key is string => typeof key === "string" && key.trim().length > 0)
        .map((key) => key.trim())
        .slice(0, 500),
    ),
  ]
  if (keys.length === 0) return { deletedKeys: [], deletedEntries: 0, deletedEvents: 0 }
  const placeholders = keys.map(() => "?").join(", ")
  const snapshot = getHistorySnapshot(db)
  const existing = snapshot.items.filter((item) => keys.includes(item.key))
  const deletedKeys = existing.map((item) => item.key)
  if (deletedKeys.length === 0) return { deletedKeys: [], deletedEntries: 0, deletedEvents: 0 }
  const deleteKeys = existing.map((item) => item.key)
  const deletePlaceholders = deleteKeys.map(() => "?").join(", ")
  const countRow = db
    .prepare(`SELECT COUNT(*) AS count FROM events WHERE normalized IN (${deletePlaceholders})`)
    .get(...deleteKeys) as { count: number | bigint }
  db.prepare(`DELETE FROM events WHERE normalized IN (${deletePlaceholders})`).run(...deleteKeys)
  void placeholders
  return {
    deletedKeys: deleteKeys,
    deletedEntries: deleteKeys.length,
    deletedEvents: Number(countRow?.count ?? 0),
  }
}

export function getEventById(db: DatabaseSync, id: string): HistoryEvent | undefined {
  const row = db
    .prepare(
      "SELECT id, text, normalized, type, action, result_json, context_json, source_json, created_at FROM events WHERE id = ? LIMIT 1",
    )
    .get(id) as unknown as EventRow | undefined
  return row ? rowToEvent(row) : undefined
}

export function countEvents(db: DatabaseSync): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number | bigint }
  return Number(row.count)
}

export function readProfile(db: DatabaseSync): Profile {
  const row = db.prepare("SELECT goal, updated_at FROM profile WHERE id = 1").get() as
    | { goal?: string; updated_at?: string }
    | undefined
  return {
    goal: typeof row?.goal === "string" ? row.goal : "",
    updatedAt: typeof row?.updated_at === "string" ? row.updated_at : "",
  }
}

export function writeProfile(db: DatabaseSync, goal: string, updatedAt: string): void {
  db.prepare(
    "INSERT INTO profile (id, goal, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET goal = excluded.goal, updated_at = excluded.updated_at",
  ).run(goal, updatedAt)
}

export function getSetting<T = unknown>(db: DatabaseSync, key: string): T | undefined {
  const row = db.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as
    | { value_json: string }
    | undefined
  if (!row) return undefined
  try {
    return JSON.parse(row.value_json) as T
  } catch {
    return undefined
  }
}

export function setSetting(db: DatabaseSync, key: string, value: unknown, now = new Date().toISOString()): void {
  db.prepare(
    "INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
  ).run(key, JSON.stringify(value), now)
}

export function deleteSetting(db: DatabaseSync, key: string): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(key)
}

function sortNewestFirst(events: HistoryEvent[]): HistoryEvent[] {
  return [...events].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
}

export function buildHistorySnapshot(events: HistoryEvent[]): HistorySnapshot {
  const sorted = sortNewestFirst(events)
  const items = aggregateEvents(sorted)
  const counts: Record<TextType, number> = { word: 0, phrase: 0, sentence: 0 }
  for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1
  return {
    items,
    totalEvents: sorted.length,
    entries: items.length,
    counts,
  }
}

export function getHistorySnapshot(db: DatabaseSync): HistorySnapshot {
  return buildHistorySnapshot(readEvents(db))
}

/**
 * Full History page query: totals/counts always describe all aggregated entries so filter chips
 * remain stable; `items` and `entries` describe the filtered list.
 */
export function queryHistory(db: DatabaseSync, options: HistoryQueryOptions = {}): HistoryQueryResult {
  const all = getHistorySnapshot(db)
  const query = typeof options.query === "string" ? options.query.trim() : ""
  const type = options.type === "word" || options.type === "phrase" || options.type === "sentence" ? options.type : null
  const needle = query.toLowerCase()
  const items = all.items.filter((item) => {
    if (type && item.type !== type) return false
    if (!needle) return true
    return `${item.text} ${item.preview}`.toLowerCase().includes(needle)
  })
  return {
    items,
    entries: items.length,
    totalEntries: all.entries,
    totalEvents: all.totalEvents,
    counts: all.counts,
    query,
    type,
  }
}

// Keep previewOf reachable for consumers that build preview text outside the snapshot.
export { previewOf }

export function copyTextForEvent(event: HistoryEvent): string {
  if (event.result.kind === "translation") {
    const result = event.result
    const lines: string[] = []
    lines.push(result.headword || event.text)
    if (result.translation) lines.push(result.translation)
    for (const sense of result.senses ?? []) {
      const defs = (sense.definitions ?? []).filter(Boolean).join("；")
      if (defs) lines.push(`${sense.partOfSpeech ? `${sense.partOfSpeech} ` : ""}${defs}`)
    }
    for (const example of result.examples ?? []) {
      if (example?.en) lines.push(example.en)
      if (example?.zh) lines.push(example.zh)
    }
    return lines.join("\n") || event.text
  }
  if (event.result.kind === "ask") {
    return `Q: ${event.result.question || ""}\n\n${event.result.markdown || ""}`.trim()
  }
  return event.result.markdown || event.text
}
