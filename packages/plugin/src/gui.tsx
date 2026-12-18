import { Command, MenuItem, Panel, Plugin, type PanelTab } from "@opencode/plugin/gui"
import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from "solid-js"
import { EnglishVocab } from "./rpc.ts"

interface HistoryItem {
  key: string
  text: string
  type: "word" | "phrase" | "sentence"
  count: number
  lastSeenAt: string
  firstSeenAt: string
  lastAction: "translate" | "explain" | "ask"
  preview: string
  latestEventId: string
}

interface VocabEvent {
  id: string
  text: string
  normalized: string
  type: "word" | "phrase" | "sentence"
  action: "translate" | "explain" | "ask"
  result: Record<string, unknown>
  context?: { sentence?: string; paragraph?: string; before?: string; after?: string }
  source?: { url?: string; title?: string; app?: string }
  createdAt: string
}

interface VocabStatus {
  version: string
  bridgeUrl: string
  bridgePort: number
  token: string
  eventCount: number
  goal: string
}

type Filter = "all" | "word" | "phrase" | "sentence"

const historyTab: PanelTab = {
  id: "history",
  get title() {
    return "Vocabulary"
  },
  closable: "compact",
  fallback: true,
}

const TYPE_LABELS: Record<string, string> = { word: "word", phrase: "phrase", sentence: "sentence" }
const DICTIONARY_LABELS: Record<string, string> = { oald: "牛津高阶", merriam: "韦氏高阶" }
const BASE_FORM_HINT_RE = /^已按原形 .+ 查询。$/
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "word", label: "Words" },
  { id: "phrase", label: "Phrases" },
  { id: "sentence", label: "Sentences" },
]

const CSS = `
.evp-root { height: 100%; min-height: 0; display: flex; flex-direction: column; color: inherit; font-size: 13px; line-height: 1.5; }
.evp-root * { box-sizing: border-box; }
.evp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 14px 8px; }
.evp-title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
.evp-count { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, #3b82f6 14%, transparent); color: #2563eb; }
.evp-head-actions { display: flex; align-items: center; gap: 2px; }
.evp-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 0; border-radius: 8px; background: transparent; color: color-mix(in srgb, currentColor 62%, transparent); cursor: pointer; transition: background .12s ease, color .12s ease; }
.evp-icon-btn:hover { background: color-mix(in srgb, #3b82f6 12%, transparent); color: #2563eb; }
.evp-icon-btn:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
.evp-icon-btn.is-on { background: color-mix(in srgb, #3b82f6 14%, transparent); color: #2563eb; }
.evp-tools { padding: 0 14px 10px; display: flex; flex-direction: column; gap: 8px; }
.evp-search { width: 100%; height: 34px; padding: 0 11px; border-radius: 10px; border: 1px solid color-mix(in srgb, currentColor 14%, transparent); background: color-mix(in srgb, currentColor 4%, transparent); color: inherit; font: inherit; outline: none; transition: border-color .12s ease, box-shadow .12s ease; }
.evp-search::placeholder { color: color-mix(in srgb, currentColor 45%, transparent); }
.evp-search:focus { border-color: color-mix(in srgb, #3b82f6 70%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, #3b82f6 16%, transparent); }
.evp-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.evp-chip { height: 26px; padding: 0 10px; border-radius: 999px; border: 1px solid color-mix(in srgb, currentColor 12%, transparent); background: transparent; color: color-mix(in srgb, currentColor 68%, transparent); font: inherit; font-size: 12px; cursor: pointer; transition: background .12s ease, color .12s ease, border-color .12s ease; }
.evp-chip:hover { background: color-mix(in srgb, #3b82f6 10%, transparent); color: #2563eb; }
.evp-chip.is-active { background: color-mix(in srgb, #3b82f6 15%, transparent); border-color: color-mix(in srgb, #3b82f6 40%, transparent); color: #2563eb; font-weight: 600; }
.evp-chip:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
.evp-connect { margin: 0 14px 10px; padding: 10px 11px; border-radius: 12px; border: 1px solid color-mix(in srgb, currentColor 12%, transparent); background: color-mix(in srgb, currentColor 4%, transparent); display: flex; flex-direction: column; gap: 7px; }
.evp-connect-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; }
.evp-connect-label { flex: 0 0 42px; color: color-mix(in srgb, currentColor 52%, transparent); }
.evp-connect code { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 6px; border-radius: 6px; background: color-mix(in srgb, currentColor 7%, transparent); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; }
.evp-mini-btn { flex: 0 0 auto; height: 24px; padding: 0 8px; border-radius: 7px; border: 1px solid color-mix(in srgb, currentColor 14%, transparent); background: transparent; color: inherit; font: inherit; font-size: 11px; cursor: pointer; }
.evp-mini-btn:hover { background: color-mix(in srgb, #3b82f6 12%, transparent); color: #2563eb; border-color: color-mix(in srgb, #3b82f6 35%, transparent); }
.evp-help { margin: 0; font-size: 11.5px; line-height: 1.55; color: color-mix(in srgb, currentColor 56%, transparent); }
.evp-help code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.evp-notice { margin: 0 14px 8px; padding: 8px 10px; border-radius: 10px; font-size: 12px; background: color-mix(in srgb, #ef4444 10%, transparent); color: #dc2626; border: 1px solid color-mix(in srgb, #ef4444 22%, transparent); display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.evp-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 0 8px 16px; }
.evp-group-label { padding: 10px 6px 5px; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: color-mix(in srgb, currentColor 48%, transparent); }
.evp-row { display: flex; flex-direction: column; gap: 3px; width: 100%; text-align: left; padding: 9px 8px; margin: 1px 0; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; cursor: pointer; transition: background .12s ease; }
.evp-row:hover { background: color-mix(in srgb, #3b82f6 9%, transparent); }
.evp-row:focus-visible { outline: 2px solid #3b82f6; outline-offset: -2px; }
.evp-row-top { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.evp-word { font-size: 13.5px; font-weight: 640; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto; }
.evp-badge { flex: 0 0 auto; font-size: 10.5px; font-weight: 600; padding: 0 6px; line-height: 17px; border-radius: 999px; background: color-mix(in srgb, #3b82f6 13%, transparent); color: #2563eb; }
.evp-badge.is-ask { background: color-mix(in srgb, #8b5cf6 14%, transparent); color: #7c3aed; }
.evp-repeat { flex: 0 0 auto; font-size: 11px; font-weight: 600; color: color-mix(in srgb, currentColor 52%, transparent); }
.evp-preview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 12px; line-height: 1.45; color: color-mix(in srgb, currentColor 64%, transparent); word-break: break-word; }
.evp-row-meta { display: flex; align-items: center; gap: 8px; margin-top: 1px; font-size: 11px; color: color-mix(in srgb, currentColor 42%, transparent); }
.evp-empty { padding: 36px 18px; text-align: center; color: color-mix(in srgb, currentColor 52%, transparent); display: flex; flex-direction: column; align-items: center; gap: 6px; }
.evp-empty strong { color: color-mix(in srgb, currentColor 74%, transparent); font-size: 13px; font-weight: 600; }
.evp-skeleton { height: 58px; margin: 4px 6px; border-radius: 10px; background: linear-gradient(90deg, color-mix(in srgb, currentColor 5%, transparent), color-mix(in srgb, currentColor 11%, transparent), color-mix(in srgb, currentColor 5%, transparent)); background-size: 200% 100%; animation: evp-shimmer 1.3s linear infinite; }
@keyframes evp-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.evp-detail { padding: 4px 8px 20px; }
.evp-back { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px 0 4px; margin-bottom: 8px; border: 0; border-radius: 8px; background: transparent; color: color-mix(in srgb, currentColor 66%, transparent); font: inherit; font-size: 12px; cursor: pointer; }
.evp-back:hover { background: color-mix(in srgb, #3b82f6 10%, transparent); color: #2563eb; }
.evp-detail-title { margin: 2px 0 6px; font-size: 22px; line-height: 1.25; font-weight: 700; letter-spacing: -0.02em; word-break: break-word; }
.evp-detail-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 12px; }
.evp-meta-pill { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, currentColor 7%, transparent); color: color-mix(in srgb, currentColor 60%, transparent); }
.evp-phonetic { display: flex; flex-wrap: wrap; gap: 12px; margin: -4px 0 10px; font-size: 13px; color: color-mix(in srgb, currentColor 66%, transparent); }
.evp-phonetic b { font-weight: 600; font-size: 10.5px; letter-spacing: .03em; color: color-mix(in srgb, currentColor 45%, transparent); margin-right: 4px; }
.evp-translation { margin: 0 0 12px; font-size: 15px; line-height: 1.55; font-weight: 560; }
.evp-divider { height: 1px; margin: 10px 0 12px; background: color-mix(in srgb, currentColor 11%, transparent); }
.evp-sense { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 9px; }
.evp-pos { flex: 0 0 34px; padding-top: 1px; font-size: 12px; font-weight: 700; font-style: italic; color: #2563eb; }
.evp-sense-list { flex: 1 1 auto; min-width: 0; margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.evp-sense-list li { padding-left: 0; }
.evp-example { margin: 8px 0; padding: 8px 10px; border-left: 2px solid color-mix(in srgb, #3b82f6 48%, transparent); border-radius: 0 8px 8px 0; background: color-mix(in srgb, currentColor 4%, transparent); }
.evp-example-en { font-size: 13px; line-height: 1.5; }
.evp-example-zh { margin-top: 2px; font-size: 12.5px; line-height: 1.5; color: color-mix(in srgb, currentColor 62%, transparent); }
.evp-note { margin: 12px 0 0; padding: 9px 10px; border-radius: 10px; background: color-mix(in srgb, #3b82f6 8%, transparent); font-size: 12.5px; line-height: 1.55; }
.evp-note b { color: #2563eb; font-weight: 650; }
.evp-md { font-size: 13px; line-height: 1.65; }
.evp-md h4 { margin: 12px 0 4px; font-size: 13px; font-weight: 650; }
.evp-md h4:first-child { margin-top: 0; }
.evp-md p { margin: 0 0 8px; }
.evp-li { display: flex; gap: 6px; margin: 0 0 4px; }
.evp-dot { flex: 0 0 auto; color: #2563eb; }
.evp-code { padding: 1px 4px; border-radius: 4px; background: color-mix(in srgb, currentColor 8%, transparent); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.evp-question { margin: 0 0 10px; padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, #8b5cf6 9%, transparent); font-size: 13px; line-height: 1.5; }
.evp-question b { display: block; margin-bottom: 2px; font-size: 11px; font-weight: 650; letter-spacing: .03em; text-transform: uppercase; color: #7c3aed; }
.evp-context { margin-top: 14px; display: flex; flex-direction: column; gap: 8px; }
.evp-context-block { padding: 9px 10px; border-radius: 10px; background: color-mix(in srgb, currentColor 4%, transparent); font-size: 12px; line-height: 1.55; color: color-mix(in srgb, currentColor 64%, transparent); word-break: break-word; }
.evp-context-label { display: block; margin-bottom: 3px; font-size: 10.5px; font-weight: 650; letter-spacing: .04em; text-transform: uppercase; color: color-mix(in srgb, currentColor 44%, transparent); }
.evp-context a { color: #2563eb; text-decoration: none; overflow-wrap: anywhere; }
.evp-detail-actions { display: flex; gap: 6px; margin-top: 12px; }
.evp-btn { height: 28px; padding: 0 10px; border-radius: 8px; border: 1px solid color-mix(in srgb, currentColor 14%, transparent); background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.evp-btn:hover { background: color-mix(in srgb, #3b82f6 11%, transparent); color: #2563eb; border-color: color-mix(in srgb, #3b82f6 35%, transparent); }
`

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (error && typeof error === "object") {
    const value = error as Record<string, unknown>
    if (typeof value.message === "string" && value.message) return value.message
    if (value.error && typeof value.error === "object") {
      const inner = value.error as Record<string, unknown>
      if (typeof inner.message === "string") return inner.message
    }
  }
  return "Request failed. Is the OpenCode plugin still loading?"
}

function pad(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

function dayLabel(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return "Earlier"
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const that = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((today - that) / 86_400_000)
  if (days === 0) return "Today"
  if (days === 1) return "Yesterday"
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function clock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function str(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function inline(text: string): JSX.Element[] {
  const out: JSX.Element[] = []
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = regex.exec(text))) {
    if (match.index > last) out.push(<span>{text.slice(last, match.index)}</span>)
    const token = match[0]
    if (token.startsWith("**")) out.push(<strong>{token.slice(2, -2)}</strong>)
    else out.push(<code class="evp-code">{token.slice(1, -1)}</code>)
    last = regex.lastIndex
    index += 1
  }
  if (last < text.length) out.push(<span>{text.slice(last)}</span>)
  if (index === 0) return [<span>{text}</span>]
  return out
}

function Markdown(props: { text: string }): JSX.Element {
  const blocks = createMemo(() => {
    const lines = props.text.replace(/\r\n/g, "\n").split("\n")
    const out: Array<{ type: "p" | "h" | "li"; text: string }> = []
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith("```")) continue
      const heading = line.match(/^#{1,4}\s+(.*)$/)
      if (heading) {
        out.push({ type: "h", text: heading[1] })
        continue
      }
      const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/)
      if (bullet) {
        out.push({ type: "li", text: bullet[1] })
        continue
      }
      out.push({ type: "p", text: line })
    }
    return out
  })
  return (
    <div class="evp-md">
      <For each={blocks()}>
        {(block) =>
          block.type === "h" ? (
            <h4>{inline(block.text)}</h4>
          ) : block.type === "li" ? (
            <div class="evp-li">
              <span class="evp-dot">•</span>
              <span>{inline(block.text)}</span>
            </div>
          ) : (
            <p>{inline(block.text)}</p>
          )
        }
      </For>
    </div>
  )
}

function DetailView(props: { event: VocabEvent; onBack: () => void; onCopy: (text: string, label: string) => void; copied: string }): JSX.Element {
  const result = () => props.event.result ?? {}
  const kind = () => str(result().kind) || props.event.action
  const isDictionary = () => str(result().provider) === "dictionary"
  const senseList = () => (Array.isArray(result().senses) ? (result().senses as Array<Record<string, unknown>>) : [])
  const dictionaryLabel = () => DICTIONARY_LABELS[str(result().source)] ?? ""
  // UI-002: hide the old alias hint on already-recorded history items, and never show it for new records.
  const visibleNote = () => {
    const note = str(result().note)
    return isDictionary() && BASE_FORM_HINT_RE.test(note) ? "" : note
  }
  const copyText = () => {
    if (kind() === "translation") {
      const lines: string[] = []
      const headword = str(result().headword)
      if (headword) lines.push(headword)
      const translation = str(result().translation)
      if (translation && !(isDictionary() && senseList().length > 0)) lines.push(translation)
      const senses = senseList()
      for (const sense of senses) {
        const defs = Array.isArray(sense.definitions) ? (sense.definitions as unknown[]).map(str).filter(Boolean) : []
        if (defs.length) lines.push(`${str(sense.partOfSpeech) || "释义"} ${defs.join("；")}`)
      }
      const examples = Array.isArray(result().examples) ? (result().examples as Array<Record<string, unknown>>) : []
      for (const example of examples) {
        if (str(example.en)) lines.push(`${str(example.en)} ${str(example.zh)}`.trim())
      }
      return lines.join("\n")
    }
    if (kind() === "explain") return str(result().markdown)
    return `${str(result().question)}\n\n${str(result().markdown)}`
  }

  return (
    <div class="evp-detail">
      <button class="evp-back" onClick={props.onBack}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M9.5 3.5 5 8l4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        Back to history
      </button>
      <div class="evp-detail-title">{props.event.text}</div>
      <div class="evp-detail-meta">
        <span class="evp-badge">{TYPE_LABELS[props.event.type] ?? props.event.type}</span>
        <span class="evp-meta-pill">{props.event.action}</span>
        <Show when={isDictionary() && dictionaryLabel()}>
          <span class="evp-meta-pill">{dictionaryLabel()}</span>
        </Show>
        <span class="evp-meta-pill">{dayLabel(props.event.createdAt)} {clock(props.event.createdAt)}</span>
      </div>

      <Show when={kind() === "translation"}>
        <Show when={(result().phonetic as Record<string, unknown> | undefined)?.uk || (result().phonetic as Record<string, unknown> | undefined)?.us}>
          <div class="evp-phonetic">
            <Show when={str((result().phonetic as Record<string, unknown> | undefined)?.uk)}>
              <span><b>UK</b>{str((result().phonetic as Record<string, unknown>).uk)}</span>
            </Show>
            <Show when={str((result().phonetic as Record<string, unknown> | undefined)?.us)}>
              <span><b>US</b>{str((result().phonetic as Record<string, unknown>).us)}</span>
            </Show>
          </div>
        </Show>
        <Show when={str(result().translation) && !(isDictionary() && senseList().length > 0)}>
          <p class="evp-translation">{str(result().translation)}</p>
        </Show>
        <Show when={senseList().length > 0}>
          <div class="evp-divider" />
          <For each={senseList()}>
            {(sense) => (
              <div class="evp-sense">
                <span class="evp-pos">{str(sense.partOfSpeech) || "释义"}</span>
                <ul class="evp-sense-list">
                  <For each={Array.isArray(sense.definitions) ? (sense.definitions as unknown[]).map(str).filter(Boolean) : []}>
                    {(definition) => <li>{definition}</li>}
                  </For>
                </ul>
              </div>
            )}
          </For>
        </Show>
        <For each={Array.isArray(result().examples) ? (result().examples as Array<Record<string, unknown>>) : []}>
          {(example) => (
            <Show when={str(example.en)}>
              <div class="evp-example">
                <div class="evp-example-en">{str(example.en)}</div>
                <Show when={str(example.zh)}>
                  <div class="evp-example-zh">{str(example.zh)}</div>
                </Show>
              </div>
            </Show>
          )}
        </For>
        <Show when={visibleNote()}>
          <div class="evp-note"><b>{isDictionary() ? "提示" : "语境"}</b>　{visibleNote()}</div>
        </Show>
      </Show>

      <Show when={kind() === "explain"}>
        <Markdown text={str(result().markdown)} />
      </Show>

      <Show when={kind() === "ask"}>
        <Show when={str(result().question)}>
          <div class="evp-question"><b>Question</b>{str(result().question)}</div>
        </Show>
        <Markdown text={str(result().markdown)} />
      </Show>

      <div class="evp-detail-actions">
        <button class="evp-btn" onClick={() => props.onCopy(copyText(), "detail")}>
          {props.copied === "detail" ? "Copied" : "Copy result"}
        </button>
      </div>

      <Show when={props.event.context?.sentence || props.event.context?.paragraph || props.event.source?.title || props.event.source?.url}>
        <div class="evp-context">
          <Show when={props.event.context?.sentence}>
            <div class="evp-context-block"><span class="evp-context-label">Context sentence</span>{props.event.context?.sentence}</div>
          </Show>
          <Show when={props.event.context?.paragraph && props.event.context.paragraph !== props.event.context.sentence}>
            <div class="evp-context-block"><span class="evp-context-label">Paragraph</span>{props.event.context?.paragraph}</div>
          </Show>
          <Show when={props.event.source?.title || props.event.source?.url}>
            <div class="evp-context-block">
              <span class="evp-context-label">Source</span>
              <Show when={props.event.source?.title}>{props.event.source?.title}<br /></Show>
              <Show when={props.event.source?.url}>
                <a href={props.event.source?.url} target="_blank" rel="noreferrer">{props.event.source?.url}</a>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}

export default Plugin.define({
  setup(ctx) {
    const rpc = () => ctx.client.rpc(EnglishVocab)

    function HistoryPanel(): JSX.Element {
      const [items, setItems] = createSignal<HistoryItem[]>([])
      const [total, setTotal] = createSignal(0)
      const [query, setQuery] = createSignal("")
      const [filter, setFilter] = createSignal<Filter>("all")
      const [loading, setLoading] = createSignal(false)
      const [error, setError] = createSignal("")
      const [selected, setSelected] = createSignal<VocabEvent | null>(null)
      const [detailLoading, setDetailLoading] = createSignal(false)
      const [status, setStatus] = createSignal<VocabStatus | null>(null)
      const [showConnect, setShowConnect] = createSignal(false)
      const [showToken, setShowToken] = createSignal(false)
      const [copied, setCopied] = createSignal("")
      let listSeq = 0
      let searchTimer: ReturnType<typeof setTimeout> | undefined
      let copiedTimer: ReturnType<typeof setTimeout> | undefined

      const grouped = createMemo(() => {
        const groups: Array<{ label: string; entries: HistoryItem[] }> = []
        for (const item of items()) {
          const label = dayLabel(item.lastSeenAt)
          const last = groups[groups.length - 1]
          if (last && last.label === label) last.entries.push(item)
          else groups.push({ label, entries: [item] })
        }
        return groups
      })

      async function loadHistory(spinner = false): Promise<void> {
        const seq = ++listSeq
        if (spinner) setLoading(true)
        try {
          const input: { query?: string; type?: Filter; limit: number } = { limit: 200 }
          const text = query().trim()
          if (text) input.query = text
          if (filter() !== "all") input.type = filter()
          const result = (await rpc().historyList(input as never)) as unknown as { items: HistoryItem[]; total: number }
          if (seq !== listSeq) return
          setItems(result.items ?? [])
          setTotal(result.total ?? 0)
          setError("")
        } catch (cause) {
          if (seq === listSeq) setError(errorMessage(cause))
        } finally {
          if (seq === listSeq) setLoading(false)
        }
      }

      async function loadStatus(): Promise<void> {
        try {
          const value = (await rpc().status({})) as unknown as VocabStatus
          setStatus(value)
        } catch {
          // Keep the last known connection info; a server restart may be in progress.
        }
      }

      async function refresh(): Promise<void> {
        await Promise.all([loadHistory(false), loadStatus()])
      }

      function onQuery(value: string): void {
        setQuery(value)
        if (searchTimer) clearTimeout(searchTimer)
        searchTimer = setTimeout(() => void loadHistory(true), 220)
      }

      function setType(next: Filter): void {
        if (filter() === next) return
        setFilter(next)
        void loadHistory(true)
      }

      async function openDetail(id: string): Promise<void> {
        setDetailLoading(true)
        setError("")
        try {
          const result = (await rpc().historyGet({ id })) as unknown as { event: VocabEvent }
          setSelected(result.event)
        } catch (cause) {
          setError(errorMessage(cause))
        } finally {
          setDetailLoading(false)
        }
      }

      async function copy(text: string, label: string): Promise<void> {
        if (!text) return
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          const area = document.createElement("textarea")
          area.value = text
          area.style.position = "fixed"
          area.style.opacity = "0"
          document.body.appendChild(area)
          area.select()
          try {
            document.execCommand("copy")
          } catch {
            // ignore
          }
          area.remove()
        }
        setCopied(label)
        if (copiedTimer) clearTimeout(copiedTimer)
        copiedTimer = setTimeout(() => setCopied(""), 1500)
      }

      onMount(() => {
        void loadHistory(true)
        void loadStatus()
        let off: (() => void) | undefined
        try {
          off = rpc().events.on("historyChanged", () => {
            void loadHistory(false)
            void loadStatus()
          })
        } catch {
          // Events are a convenience; polling and the refresh button still work.
        }
        const timer = setInterval(() => void refresh(), 5_000)
        const onFocus = () => void refresh()
        window.addEventListener("focus", onFocus)
        onCleanup(() => {
          off?.()
          clearInterval(timer)
          if (searchTimer) clearTimeout(searchTimer)
          if (copiedTimer) clearTimeout(copiedTimer)
          window.removeEventListener("focus", onFocus)
        })
      })

      const closeDetail = () => setSelected(null)

      return (
        <div class="evp-root">
          <style>{CSS}</style>
          <div class="evp-head">
            <div class="evp-title">
              Vocabulary
              <span class="evp-count" title="Saved entries">{items().length}</span>
            </div>
            <div class="evp-head-actions">
              <button class="evp-icon-btn" title="Refresh" aria-label="Refresh history" onClick={() => void loadHistory(false)}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M13 8a5 5 0 1 1-1.5-3.55M13 3v2.5h-2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <button
                class="evp-icon-btn"
                classList={{ "is-on": showConnect() }}
                title="Connect browser extension"
                aria-label="Connection info"
                onClick={() => {
                  setShowConnect(!showConnect())
                  if (!showConnect()) void loadStatus()
                }}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M2.5 5.5h11v7h-11zM5.5 5.5V3.8h5v1.7M5 9h.01M8 9h.01M11 9h.01" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
            </div>
          </div>

          <Show when={showConnect()}>
            <div class="evp-connect">
              <div class="evp-connect-row">
                <span class="evp-connect-label">Bridge</span>
                <code title={status()?.bridgeUrl}>{status()?.bridgeUrl ?? "Not available"}</code>
                <button class="evp-mini-btn" disabled={!status()?.bridgeUrl} onClick={() => void copy(status()?.bridgeUrl ?? "", "url")}>
                  {copied() === "url" ? "Copied" : "Copy"}
                </button>
              </div>
              <div class="evp-connect-row">
                <span class="evp-connect-label">Token</span>
                <code title={showToken() ? status()?.token : undefined}>{showToken() ? status()?.token ?? "—" : "••••••••••••"}</code>
                <button class="evp-mini-btn" onClick={() => setShowToken(!showToken())}>{showToken() ? "Hide" : "Show"}</button>
                <button class="evp-mini-btn" disabled={!status()?.token} onClick={() => void copy(status()?.token ?? "", "token")}>
                  {copied() === "token" ? "Copied" : "Copy"}
                </button>
              </div>
              <p class="evp-help">
                Load <code>packages/extension</code> in Chrome or Edge (Developer mode → Load unpacked), then paste the bridge URL and token
                into the extension options. Translation and explanations use OpenCode's current default model.
              </p>
            </div>
          </Show>

          <Show when={error()}>
            <div class="evp-notice">
              <span>{error()}</span>
              <button class="evp-mini-btn" onClick={() => { setError(""); void refresh() }}>Retry</button>
            </div>
          </Show>

          <Show when={selected()} fallback={
            <>
              <div class="evp-tools">
                <input
                  class="evp-search"
                  type="search"
                  placeholder="Search words, phrases, sentences…"
                  aria-label="Search history"
                  value={query()}
                  onInput={(event) => onQuery(event.currentTarget.value)}
                />
                <div class="evp-chips" role="tablist" aria-label="Filter by type">
                  <For each={FILTERS}>
                    {(entry) => (
                      <button
                        class="evp-chip"
                        classList={{ "is-active": filter() === entry.id }}
                        role="tab"
                        aria-selected={filter() === entry.id}
                        onClick={() => setType(entry.id)}
                      >
                        {entry.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>
              <div class="evp-scroll">
                <Show when={!detailLoading()} fallback={<div class="evp-skeleton" />}>
                  <Show when={!loading() || items().length > 0}>
                    <Show
                      when={items().length > 0}
                      fallback={
                        <div class="evp-empty">
                          <strong>{query().trim() || filter() !== "all" ? "No matching entries" : "Nothing saved yet"}</strong>
                          <span>
                            {query().trim() || filter() !== "all"
                              ? "Try another search or filter."
                              : "Select English text on a web page and click Translation, Explain, or Ask AI. Your lookups will appear here."}
                          </span>
                        </div>
                      }
                    >
                      <For each={grouped()}>
                        {(group) => (
                          <>
                            <div class="evp-group-label">{group.label}</div>
                            <For each={group.entries}>
                              {(item) => (
                                <button class="evp-row" onClick={() => void openDetail(item.latestEventId)}>
                                  <div class="evp-row-top">
                                    <span class="evp-word">{item.text}</span>
                                    <span class="evp-badge" classList={{ "is-ask": item.lastAction === "ask" }}>{TYPE_LABELS[item.type] ?? item.type}</span>
                                    <Show when={item.count > 1}>
                                      <span class="evp-repeat">×{item.count}</span>
                                    </Show>
                                  </div>
                                  <div class="evp-preview">{item.preview}</div>
                                  <div class="evp-row-meta">
                                    <span>{item.lastAction}</span>
                                    <span>{clock(item.lastSeenAt)}</span>
                                  </div>
                                </button>
                              )}
                            </For>
                          </>
                        )}
                      </For>
                    </Show>
                  </Show>
                  <Show when={loading() && items().length === 0}>
                    <div class="evp-skeleton" />
                    <div class="evp-skeleton" />
                    <div class="evp-skeleton" />
                  </Show>
                </Show>
              </div>
            </>
          }>
            {(event) => <div class="evp-scroll"><DetailView event={event()} onBack={closeDetail} onCopy={(text, label) => void copy(text, label)} copied={copied()} /></div>}
          </Show>
        </div>
      )
    }

    ctx.add(Panel, {
      id: "history",
      region: "side",
      width: 360,
      mobile: { title: "Vocabulary", order: 60, kind: "menu", icon: "graduation-cap" },
      list: (input) => (input.open.includes("history") ? [historyTab] : []),
      render: () => <HistoryPanel />,
    })

    ctx.add(
      Command,
      (): Command => ({
        id: "open",
        title: "Open Vocabulary",
        description: "Translation & explanation history",
        keywords: "english vocab dictionary history 生词本 历史",
        group: "Vocabulary",
        section: "general",
        bind: "mod+alt+v",
        run: () => {
          const current = ctx.sessions.current()
          if (current) ctx.layout.open(`${ctx.id}:history`, current)
        },
      }),
    )

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "history",
        title: "Vocabulary",
        icon: "graduation-cap",
        order: 40,
        description: "Translation & explanation history",
        opened: !!session && ctx.layout.state(`${ctx.id}:history`, session) !== "closed",
        run: () => {
          const current = ctx.sessions.current()
          if (current) ctx.layout.open(`${ctx.id}:history`, current)
        },
      }
    })
  },
})
