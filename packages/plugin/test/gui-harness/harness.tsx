import { render } from "solid-js/web"
import plugin from "../../src/gui.tsx"
import { createSeedEvents, type MockEvent } from "./data.ts"
import { MenuItem, Panel } from "./mock-gui.ts"

const events: MockEvent[] = createSeedEvents()
const listeners: Array<(event: unknown) => void> = []
let statusCalls = 0

function stripMarkdown(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}

function previewOf(event: MockEvent): string {
  const result = event.result
  if (result.kind === "translation") return String(result.translation || result.headword || event.text)
  if (result.kind === "explain") return stripMarkdown(String(result.markdown || ""))
  return `${result.question} — ${stripMarkdown(String(result.markdown || ""))}`
}

function aggregate(list: MockEvent[]) {
  const map = new Map<string, Record<string, unknown>>()
  for (const event of [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))) {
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
    } else {
      existing.count = Number(existing.count) + 1
      existing.firstSeenAt = event.createdAt
    }
  }
  return [...map.values()]
}

const rpc = {
  status: async () => {
    statusCalls += 1
    return {
      version: "0.11.0",
      bridgeUrl: "http://127.0.0.1:37821",
      bridgePort: 37821,
      token: "ev_demo_token_0123456789abcdef",
      eventCount: events.length,
      goal: "能流畅阅读英文资料，并把英语用到自己的日常学习或工作中。",
    }
  },
  historyList: async (input?: { query?: string; type?: string; limit?: number }) => {
    const query = (input?.query ?? "").trim().toLowerCase()
    const filtered = events.filter((event) => {
      if (input?.type && event.type !== input.type) return false
      if (!query) return true
      return event.text.toLowerCase().includes(query) || previewOf(event).toLowerCase().includes(query)
    })
    return { items: aggregate(filtered).slice(0, input?.limit ?? 200), total: filtered.length }
  },
  historyGet: async (input: { id: string }) => {
    const event = events.find((item) => item.id === input.id)
    if (!event) throw new Error("History item not found")
    return { event }
  },
  events: {
    on: (_name: string, handler: (event: unknown) => void) => {
      listeners.push(handler)
      return () => {
        const index = listeners.indexOf(handler)
        if (index >= 0) listeners.splice(index, 1)
      }
    },
  },
}

const contributions: Array<{ kind: symbol; item: Record<string, unknown> }> = []
const ctx = {
  id: "english-vocab",
  client: { rpc: () => rpc },
  add: (kind: symbol, item: unknown) => {
    const value = typeof item === "function" ? (item as () => Record<string, unknown>)() : (item as Record<string, unknown>)
    contributions.push({ kind, item: value })
    return () => undefined
  },
  sessions: { current: () => ({ id: "ses_demo", directory: "D:\\workspace\\english-vocab" }) },
  layout: { state: () => "visible", open: () => undefined, toggle: () => undefined },
  t: (key: string) => key,
  ui: {},
}

;(plugin as { setup: (ctx: unknown) => void }).setup(ctx)

const panelEntry = contributions.find((entry) => entry.kind === Panel)
const menuEntry = contributions.find((entry) => entry.kind === MenuItem)
if (!panelEntry) throw new Error("GUI plugin did not register a Panel")
const panel = panelEntry.item as { render: (props: Record<string, unknown>) => unknown }

const root = document.getElementById("root")!
render(() => panel.render({}) as never, root)

// Test hooks used by gui-check.mjs
;(window as unknown as Record<string, unknown>).__harness = {
  events,
  menu: menuEntry?.item ?? null,
  statusCalls: () => statusCalls,
  addMockEvent: (event: MockEvent) => {
    events.push(event)
    for (const listener of listeners) listener({ type: "rpc.english-vocab.historyChanged", data: { reason: "test" } })
  },
}
