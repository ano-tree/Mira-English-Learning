import { MAX_EVENTS, STORAGE_KEYS } from "./constants.ts"
import type { ActionKind, HistoryEvent, HistoryItem, Profile, TextType } from "./types.ts"

export interface KV {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  remove?(key: string): Promise<void>
}

interface Settings {
  bridgeToken?: string
}

export function emptyProfile(): Profile {
  return { goal: "", updatedAt: "" }
}

export function stripMarkdown(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

export function previewOf(event: HistoryEvent): string {
  const result = event.result
  if (result.kind === "translation") return result.translation || result.headword || event.text
  if (result.kind === "explain") return stripMarkdown(result.markdown)
  return result.question + " — " + stripMarkdown(result.markdown)
}

function sortNewestFirst(events: HistoryEvent[]): HistoryEvent[] {
  return [...events].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
}

export function aggregateEvents(events: HistoryEvent[]): HistoryItem[] {
  const map = new Map<string, HistoryItem>()
  for (const event of events) {
    const existing = map.get(event.normalized)
    if (!existing) {
      map.set(event.normalized, {
        key: event.normalized,
        text: event.text,
        type: event.type,
        count: 1,
        lastSeenAt: event.createdAt,
        firstSeenAt: event.createdAt,
        lastAction: event.action,
        preview: previewOf(event),
        latestEventId: event.id,
      })
      continue
    }
    existing.count += 1
    if (event.createdAt >= existing.lastSeenAt) {
      existing.lastSeenAt = event.createdAt
      existing.text = event.text
      existing.type = event.type
      existing.lastAction = event.action
      existing.preview = previewOf(event)
      existing.latestEventId = event.id
    }
    if (event.createdAt < existing.firstSeenAt) existing.firstSeenAt = event.createdAt
  }
  return [...map.values()].sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : a.lastSeenAt > b.lastSeenAt ? -1 : 0))
}

export class VocabStore {
  private readonly kv: KV
  private writeChain: Promise<unknown> = Promise.resolve()

  constructor(kv: KV) {
    this.kv = kv
  }

  async getProfile(): Promise<Profile> {
    try {
      const raw = await this.kv.get(STORAGE_KEYS.profile)
      if (raw && typeof raw === "object") {
        const value = raw as Record<string, unknown>
        return {
          goal: typeof value.goal === "string" ? value.goal : "",
          updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
        }
      }
    } catch {
      // A read failure must not crash the history view; an empty profile is safe.
    }
    return emptyProfile()
  }

  async setProfile(goal: string): Promise<Profile> {
    const profile: Profile = { goal, updatedAt: new Date().toISOString() }
    await this.kv.set(STORAGE_KEYS.profile, profile)
    return profile
  }

  async getSettings(): Promise<Settings> {
    try {
      const raw = await this.kv.get(STORAGE_KEYS.settings)
      if (raw && typeof raw === "object") {
        const value = raw as Record<string, unknown>
        return typeof value.bridgeToken === "string" ? { bridgeToken: value.bridgeToken } : {}
      }
    } catch {
      // ignore
    }
    return {}
  }

  async setSettings(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...(await this.getSettings()), ...patch }
    await this.kv.set(STORAGE_KEYS.settings, next)
    return next
  }

  async readEvents(): Promise<HistoryEvent[]> {
    try {
      const raw = await this.kv.get(STORAGE_KEYS.events)
      if (!Array.isArray(raw)) {
        if (raw !== undefined && raw !== null) {
          // Keep the damaged payload for manual recovery instead of silently overwriting it.
          await this.kv.set(STORAGE_KEYS.events + "/corrupt/" + Date.now(), raw).catch(() => {})
        }
        return []
      }
      return raw.filter((event): event is HistoryEvent => {
        if (!event || typeof event !== "object") return false
        const value = event as Record<string, unknown>
        return typeof value.id === "string" && typeof value.text === "string" && typeof value.normalized === "string"
      })
    } catch {
      return []
    }
  }

  appendEvent(event: HistoryEvent): Promise<HistoryEvent> {
    const run = this.writeChain.catch(() => undefined).then(async () => {
      const events = await this.readEvents()
      events.push(event)
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
      await this.kv.set(STORAGE_KEYS.events, events)
      return event
    })
    this.writeChain = run.catch(() => undefined)
    return run
  }

  async getEvent(id: string): Promise<HistoryEvent | undefined> {
    const events = await this.readEvents()
    return events.find((event) => event.id === id)
  }

  async count(): Promise<number> {
    return (await this.readEvents()).length
  }

  async listAggregated(query?: string, type?: TextType): Promise<{ items: HistoryItem[]; total: number }> {
    const events = sortNewestFirst(await this.readEvents())
    const needle = (query ?? "").trim().toLowerCase()
    const filtered = events.filter((event) => {
      if (type && event.type !== type) return false
      if (!needle) return true
      return (
        event.text.toLowerCase().includes(needle) ||
        previewOf(event).toLowerCase().includes(needle)
      )
    })
    return { items: aggregateEvents(filtered), total: filtered.length }
  }

  async lastAction(): Promise<ActionKind | undefined> {
    const events = sortNewestFirst(await this.readEvents())
    return events[0]?.action
  }
}
