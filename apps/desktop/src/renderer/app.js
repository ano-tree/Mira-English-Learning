import { createOnboarding } from "./onboarding.js"

const api = window.englishLearning
let onboarding = null

const BASE_FORM_HINT_RE = /^已按原形\s+.+?\s+查询[。.]?$/
const SEARCH_DEBOUNCE_MS = 180
const POLL_INTERVAL_MS = 15000
const HISTORY_BATCH_SIZE = 80

const state = {
  bootstrap: null,
  filter: "all",
  query: "",
  snapshot: null,
  signature: "",
  selectedKey: null,
  selectedEvent: null,
  selectedEventKey: null,
  selectedEventId: null,
  detailToken: 0,
  historySeq: 0,
  historyInFlight: false,
  historyLoaded: false,
  historyError: null,
  historyStale: false,
  searchTimer: null,
  pairing: null,
  proxy: null,
  proxyBusy: false,
  legacy: null,
  tokenVisible: false,
  tokenRotating: false,
  revealedToken: null,
  legacyBusy: false,
  currentPage: "history",
  toastTimer: null,
  confirmResolver: null,
  historySelectMode: false,
  historySelected: new Set(),
  historyRenderLimit: 0,
  historyViewKey: "",
  historyMenu: null,
  historyActionStatus: "",
  historyBusy: false,
  dictUi: { selectedId: null, menu: null, busy: false },
  backups: [],
  backupsLoaded: false,
  autoStart: false,
  goal: { goal: "", updatedAt: "" },
  goalLoaded: false,
  goalDirty: false,
  goalSaving: false,
  pendingGoalDraft: null,
  pendingLearningSession: null,
  dictionary: null,
  dictionaryLoaded: false,
  dictAdding: false,
  models: { presets: [], providers: [], defaultModel: null, defaultModelValid: false, defaultModelLabel: null },
  modelsLoaded: false,
  modelUi: {
    selectedProviderId: null,
    mode: "detail",
    keyShown: false,
    keyFromStore: false,
    menuOpen: false,
    addingModel: false,
    editingModelId: null,
    formError: "",
    paneStatus: "",
    paneStatusKind: "",
    keyStatus: "",
    keyStatusKind: "",
    testBusy: false,
    draftNewModel: { modelId: "", tags: "" },
    editDraft: { modelId: "", tags: "" },
  },
  onboardingBoot: null,
  learning: {
    loaded: false,
    loading: false,
    generating: false,
    tab: "cards",
    snapshot: null,
    emptyReason: "",
    error: "",
    errorCode: "",
    fetchSeq: 0,
    cardQueue: [],
    cardTotal: 0,
    cardReviewed: new Set(),
    cardSessionReady: false,
    sessionDay: "",
    cardAskedAt: 0,
    flipped: false,
    cardBusy: false,
    practiceQueue: [],
    practiceBuilt: false,
    practicePos: 0,
    practiceAnswer: null,
    practiceTotal: 0,
    practiceDone: 0,
    practiceCorrect: 0,
    practiceAskedAt: 0,
    practiceBusy: false,
    spellingValue: "",
    mistakeBusy: false,
    speakingButton: null,
    speakTimer: null,
  },
}

const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function formatTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso || "")
  const now = new Date()
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86400000)
  const hh = String(date.getHours()).padStart(2, "0")
  const mm = String(date.getMinutes()).padStart(2, "0")
  const time = `${hh}:${mm}`
  if (dayDiff === 0) return `Today ${time}`
  if (dayDiff === 1) return `Yesterday ${time}`
  if (dayDiff > 1 && dayDiff < 7) return `${dayDiff} days ago`
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${time}`
}

function formatFullTime(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso || "")
  const pad = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function toast(message) {
  const el = $("#toast")
  if (!el) return
  el.textContent = message
  el.hidden = false
  if (state.toastTimer) clearTimeout(state.toastTimer)
  state.toastTimer = setTimeout(() => {
    el.hidden = true
  }, 3200)
}

function setStatusText(el, message, kind) {
  if (!el) return
  el.textContent = message
  el.classList.remove("is-ok", "is-error")
  if (kind) el.classList.add(`is-${kind}`)
}

function cleanNote(note, result) {
  const text = String(note ?? "").trim()
  if (!text) return ""
  if (result?.provider === "dictionary" && BASE_FORM_HINT_RE.test(text)) return ""
  return text
}

function sourceLabel(result) {
  if (!result) return ""
  if (result.provider === "ai") return "AI"
  if (result.sourceLabel) return result.sourceLabel
  if (result.source === "oald") return "牛津高阶"
  if (result.source === "merriam") return "韦氏高阶"
  return "本地词典"
}

function renderInline(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
}

function renderMarkdown(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n/g, "\n").split("\n")
  const html = []
  let inList = false
  let inCode = false
  let codeLines = []
  const closeList = () => {
    if (inList) {
      html.push("</ul>")
      inList = false
    }
  }
  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith("```")) {
      closeList()
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`)
        codeLines = []
        inCode = false
      } else {
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeLines.push(rawLine)
      continue
    }
    if (!trimmed) {
      closeList()
      continue
    }
    const heading = trimmed.match(/^#{1,4}\s+(.*)$/)
    if (heading) {
      closeList()
      html.push(`<p class="md-h">${renderInline(escapeHtml(heading[1]))}</p>`)
      continue
    }
    const bullet = trimmed.match(/^[-*+]\s+(.*)$/)
    if (bullet) {
      if (!inList) {
        html.push("<ul>")
        inList = true
      }
      html.push(`<li>${renderInline(escapeHtml(bullet[1]))}</li>`)
      continue
    }
    closeList()
    html.push(`<p>${renderInline(escapeHtml(trimmed))}</p>`)
  }
  closeList()
  if (inCode) html.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`)
  return html.join("")
}

function buildCopyText(event) {
  const result = event?.result
  if (!result) return String(event?.text ?? "")
  if (result.kind === "translation") {
    const lines = [result.headword || event.text]
    if (result.translation) lines.push(result.translation)
    for (const sense of result.senses || []) {
      const defs = (sense.definitions || []).filter(Boolean).join("；")
      if (defs) lines.push(`${sense.partOfSpeech ? `${sense.partOfSpeech} ` : ""}${defs}`)
    }
    for (const example of result.examples || []) {
      if (example?.en) lines.push(example.en)
      if (example?.zh) lines.push(example.zh)
    }
    return lines.join("\n") || event.text
  }
  if (result.kind === "ask") {
    return `Q: ${result.question || ""}\n\n${result.markdown || ""}`.trim()
  }
  return result.markdown || event.text
}

function extraDetailBlocks(event, result) {
  const blocks = []
  const note = cleanNote(result.note, result)
  if (note) {
    blocks.push(`<div class="detail-note"><b>Note</b><span>${escapeHtml(note)}</span></div>`)
  }
  const sentence = String(event.context?.sentence ?? "").trim()
  const eventText = String(event.text ?? "").trim()
  const resultText = String(result.text ?? "").trim()
  if (sentence && sentence !== eventText && sentence !== resultText) {
    blocks.push(`<div class="detail-note"><b>语境</b><span>${escapeHtml(sentence)}</span></div>`)
  }
  const sourceBits = []
  if (event.source?.title) sourceBits.push(String(event.source.title).trim())
  if (event.source?.url) sourceBits.push(String(event.source.url).trim())
  const sourceText = sourceBits.filter(Boolean).join(" · ")
  if (sourceText) {
    blocks.push(`<div class="detail-source"><b>来源</b><span>${escapeHtml(sourceText)}</span></div>`)
  }
  return blocks.join("")
}

function renderDetailError(message) {
  const container = $("#history-detail")
  if (!container) return
  container.innerHTML = `
    <div class="detail-empty">
      <b>详情读取失败</b>
      <span>${escapeHtml(message || "请稍后重试。")}</span>
      <div class="el-empty-actions"><button class="btn ghost" id="detail-retry-btn" type="button">重试</button></div>
    </div>
  `
}

function renderDetail(event, item) {
  const container = $("#history-detail")
  if (!container) return
  if (!event) {
    renderDetailError("这条记录可能已损坏或被移除。")
    return
  }
  const result = event.result
  const isTranslation = result.kind === "translation"
  const title = isTranslation ? result.headword || event.text : event.text
  const titleClass = String(title).length > 28 ? "detail-word is-long" : "detail-word"
  const badges = [
    `<span class="badge ${escapeHtml(event.type)}">${escapeHtml(event.type)}</span>`,
    `<span class="source-pill${result.provider === "ai" ? " ai" : ""}">${escapeHtml(sourceLabel(result))}</span>`,
    `<span class="count-pill">seen × ${Number(item?.count ?? 1)}</span>`,
  ].join("")

  let body = ""
  if (isTranslation) {
    const phoneticParts = []
    const phonetic = result.phonetic || {}
    if (phonetic.uk) phoneticParts.push(`UK ${escapeHtml(phonetic.uk)}`)
    if (phonetic.us) phoneticParts.push(`US ${escapeHtml(phonetic.us)}`)
    const phoneticHtml = phoneticParts.length
      ? `<div class="detail-phonetic">${phoneticParts.join(" · ")}</div>`
      : ""
    const senses = (Array.isArray(result.senses) ? result.senses : []).filter(
      (sense) =>
        sense &&
        Array.isArray(sense.definitions) &&
        sense.definitions.some((definition) => String(definition ?? "").trim().length > 0),
    )
    let sensesHtml = ""
    if (senses.length > 0) {
      sensesHtml =
        `<div class="detail-senses">` +
        senses
          .map((sense) => {
            const defs = (sense.definitions ?? []).filter(Boolean).map((d) => `<p>${escapeHtml(d)}</p>`).join("")
            return `<div class="sense"><span class="pos">${escapeHtml(sense.partOfSpeech || "")}</span><div class="defs">${defs}</div></div>`
          })
          .join("") +
        `</div>`
    } else if (result.translation) {
      sensesHtml = `<p class="detail-translation">${escapeHtml(result.translation)}</p>`
    }
    const examples = Array.isArray(result.examples) ? result.examples.filter((ex) => ex && ex.en) : []
    const examplesHtml = examples
      .slice(0, 2)
      .map(
        (ex) =>
          `<div class="detail-example"><div class="ex-en">${escapeHtml(ex.en)}</div>${ex.zh ? `<div class="ex-zh">${escapeHtml(ex.zh)}</div>` : ""}</div>`,
      )
      .join("")
    body = `${phoneticHtml}${sensesHtml}${examplesHtml}`
  } else {
    const question = result.kind === "ask" && result.question ? `<p class="detail-question">Q：${escapeHtml(result.question)}</p>` : ""
    const markdown = result.markdown ? `<div class="detail-markdown">${renderMarkdown(result.markdown)}</div>` : ""
    body = `${question}${markdown}`
  }

  const extras = extraDetailBlocks(event, result)
  container.innerHTML = `
    <div class="detail-head">
      <div class="detail-title-wrap">
        <h3 class="${titleClass}">${escapeHtml(title)}</h3>
        <div class="detail-badges">${badges}</div>
      </div>
    </div>
    ${body}
    ${extras}
    <div class="detail-foot">
      <span class="detail-meta">${escapeHtml(formatFullTime(event.createdAt))} · ${escapeHtml(event.action)}</span>
      <button class="btn subtle" type="button" data-copy-event="${escapeHtml(event.id)}">Copy result</button>
    </div>
  `
  const copyButton = $("[data-copy-event]", container)
  copyButton?.addEventListener("click", async () => {
    const response = await api.copyText(buildCopyText(event))
    if (response?.ok) {
      copyButton.textContent = "Copied"
      toast("已复制到剪贴板")
      setTimeout(() => {
        copyButton.textContent = "Copy result"
      }, 1600)
    } else {
      toast(response?.message || "复制失败")
    }
  })
}

function setSelectedRow(key) {
  for (const row of $$(".history-row", $("#history-list"))) {
    row.classList.toggle("is-selected", row.dataset.entryKey === key)
  }
}

async function selectHistoryItem(key, eventId, { skipIfCurrent = false } = {}) {
  if (!key || !eventId) return
  if (skipIfCurrent && state.selectedKey === key && state.selectedEventKey === key && state.selectedEvent?.id === eventId) {
    return
  }
  state.selectedKey = key
  state.selectedEventId = eventId
  setSelectedRow(key)
  const token = ++state.detailToken
  const detail = $("#history-detail")
  if (detail) detail.innerHTML = `<div class="detail-empty"><b>正在读取…</b></div>`
  try {
    const event = await api.historyGet(eventId)
    if (token !== state.detailToken || state.selectedKey !== key) return
    state.selectedEvent = event
    state.selectedEventKey = key
    const item = state.snapshot?.items?.find((entry) => entry.key === key)
    renderDetail(event, item)
  } catch (error) {
    if (token !== state.detailToken) return
    renderDetailError(error instanceof Error ? error.message : "读取详情失败，请重试。")
  }
}

function snapshotSignature(snapshot) {
  return JSON.stringify([
    state.filter,
    state.query.trim(),
    snapshot.totalEntries,
    snapshot.totalEvents,
    snapshot.counts,
    snapshot.items.map((item) => [
      item.key,
      item.text,
      item.type,
      item.count,
      item.latestEventId,
      item.preview,
      item.lastSeenAt,
      item.lastAction,
    ]),
  ])
}

function setHistoryBusy(busy) {
  const layout = $("#history-layout")
  const list = $("#history-list")
  if (layout) layout.classList.toggle("is-loading", busy)
  if (list) list.setAttribute("aria-busy", busy ? "true" : "false")
}

function syncFilterControls(snapshot) {
  const toolbar = $("#history-toolbar")
  if (!toolbar) return
  for (const chip of $$(".chip[data-filter]", toolbar)) {
    const filter = chip.dataset.filter
    const active = filter === state.filter
    chip.classList.toggle("is-active", active)
    chip.setAttribute("aria-pressed", active ? "true" : "false")
    const counter = $("[data-count]", chip)
    if (counter && snapshot) {
      const count = filter === "all" ? snapshot.totalEntries : snapshot.counts[filter] ?? 0
      counter.textContent = String(count)
    }
  }
}

function renderHistoryEmpty() {
  const list = $("#history-list")
  const layout = $("#history-layout")
  const detail = $("#history-detail")
  const toolbar = $("#history-toolbar")
  const meta = $("#history-meta")
  if (!list || !layout) return
  layout.classList.add("is-empty")
  if (toolbar) toolbar.hidden = true
  state.historySelectMode = false
  state.historySelected = new Set()
  state.historyActionStatus = ""
  closeHistoryMenu()
  const selbar = $("#history-selection-bar")
  if (selbar) selbar.hidden = true
  if (meta) meta.innerHTML = ""
  if (detail) detail.innerHTML = ""
  const legacy = state.legacy
  if (legacy?.available) {
    list.innerHTML = `
      <div class="el-empty">
        <h3>发现旧版数据</h3>
        <p><b>${legacy.events}</b> 条事件 / <b>${legacy.entries}</b> 个词条</p>
        <div class="el-empty-actions">
          <button class="btn primary" id="history-import-btn" type="button">导入旧版数据</button>
        </div>
        <p class="el-empty-status" id="history-import-status" role="status"></p>
      </div>
    `
  } else {
    list.innerHTML = `
      <div class="el-empty">
        <h3>还没有历史记录</h3>
        <p>在网页划词查词后，记录会出现在这里。</p>
      </div>
    `
  }
}

function renderNoMatches(snapshot) {
  const list = $("#history-list")
  const detail = $("#history-detail")
  const layout = $("#history-layout")
  if (!list || !detail || !layout) return
  layout.classList.remove("is-empty")
  const description = state.query.trim() ? `没有匹配“${state.query.trim()}”的词条。` : "没有匹配的词条。"
  list.innerHTML = `
    <div class="el-empty el-no-match">
      <h3>没有匹配的词条</h3>
      <p>${escapeHtml(description)}</p>
      <div class="el-empty-actions">
        <button class="btn ghost" id="history-clear-btn" type="button">清除筛选</button>
      </div>
    </div>
  `
  detail.innerHTML = `<div class="detail-empty"><b>没有匹配的词条</b></div>`
  syncHistorySelectionUi(snapshot)
}

function historyRowHtml(item) {
  const checking = state.historySelectMode
  const checked = checking && state.historySelected.has(item.key)
  return `
      <button class="history-row${item.key === state.selectedKey ? " is-selected" : ""}${checking ? " is-check-mode" : ""}${checked ? " is-checked" : ""}" type="button" data-entry-key="${escapeHtml(item.key)}" data-event-id="${escapeHtml(item.latestEventId)}" data-entry-type="${escapeHtml(item.type)}" aria-pressed="${checked ? "true" : "false"}">
        ${checking ? `<span class="row-check${checked ? " is-checked" : ""}" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3.2 8.4 3.1 3.1 6.5-6.9" /></svg></span>` : ""}
        <span class="row-main">
          <span class="row-word">${escapeHtml(item.text)}</span>
          <span class="badge ${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
          <span class="row-count">× ${Number(item.count)}</span>
        </span>
        <span class="row-preview">${escapeHtml(item.preview)}</span>
        <span class="row-meta"><span>${escapeHtml(item.lastAction)}</span><i>·</i><span>${escapeHtml(formatTime(item.lastSeenAt))}</span></span>
      </button>
    `
}

function loadMoreHistoryRows() {
  const snapshot = state.snapshot
  const list = $("#history-list")
  if (!snapshot || !list) return 0
  const items = snapshot.items || []
  if (state.historyRenderLimit >= items.length) return 0
  const start = state.historyRenderLimit
  const end = Math.min(items.length, start + HISTORY_BATCH_SIZE)
  list.insertAdjacentHTML("beforeend", items.slice(start, end).map(historyRowHtml).join(""))
  state.historyRenderLimit = end
  return end - start
}

function renderHistory(snapshot) {
  const meta = $("#history-meta")
  const toolbar = $("#history-toolbar")
  const layout = $("#history-layout")
  const list = $("#history-list")
  const detail = $("#history-detail")
  if (!meta || !toolbar || !layout || !list || !detail) return

  state.snapshot = snapshot
  state.historyLoaded = true
  state.historyError = null
  state.historyStale = false
  state.signature = snapshotSignature(snapshot)
  const validKeys = new Set(snapshot.items.map((item) => item.key))
  for (const key of [...state.historySelected]) {
    if (!validKeys.has(key)) state.historySelected.delete(key)
  }

  meta.innerHTML =
    snapshot.totalEntries > 0
      ? `<span class="pill soft">${snapshot.totalEntries} entries</span><span class="pill">${snapshot.totalEvents} events</span>`
      : ""
  toolbar.hidden = snapshot.totalEntries === 0
  syncFilterControls(snapshot)

  if (snapshot.totalEntries === 0) {
    renderHistoryEmpty()
    return
  }
  layout.classList.remove("is-empty")
  if (snapshot.items.length === 0) {
    renderNoMatches(snapshot)
    return
  }

  const previousKey = state.selectedKey
  let selected = snapshot.items.find((item) => item.key === previousKey)
  if (!selected) selected = snapshot.items[0]
  state.selectedKey = selected.key
  const viewKey = `${state.query.trim()}\u0000${state.filter}`
  if (state.historyViewKey !== viewKey) {
    state.historyViewKey = viewKey
    state.historyRenderLimit = HISTORY_BATCH_SIZE
  } else {
    state.historyRenderLimit = Math.max(HISTORY_BATCH_SIZE, Math.min(snapshot.items.length, state.historyRenderLimit))
  }
  const initialEnd = Math.min(snapshot.items.length, state.historyRenderLimit)
  list.innerHTML = snapshot.items.slice(0, initialEnd).map(historyRowHtml).join("")
  state.historyRenderLimit = initialEnd
  syncHistorySelectionUi(snapshot)

  const keepDetail =
    state.selectedEvent &&
    state.selectedEventKey === selected.key &&
    state.selectedEvent.id === selected.latestEventId &&
    detail.querySelector(".detail-word, .detail-markdown")
  if (keepDetail) return
  selectHistoryItem(selected.key, selected.latestEventId, { skipIfCurrent: true })
}

function renderHistoryError(message) {
  const meta = $("#history-meta")
  const toolbar = $("#history-toolbar")
  const layout = $("#history-layout")
  const list = $("#history-list")
  const detail = $("#history-detail")
  if (!list || !layout) return
  state.historyError = message
  state.signature = ""
  state.historySelectMode = false
  state.historySelected = new Set()
  state.historyActionStatus = ""
  closeHistoryMenu()
  const selbar = $("#history-selection-bar")
  if (selbar) selbar.hidden = true
  if (meta) meta.innerHTML = ""
  if (toolbar) toolbar.hidden = true
  layout.classList.add("is-empty")
  if (detail) detail.innerHTML = ""
  list.innerHTML = `
    <div class="el-empty el-error">
      <h3>History 暂时无法读取</h3>
      <p>读取本地历史时出错：${escapeHtml(message || "未知错误")}</p>
      <div class="el-empty-actions">
        <button class="btn primary" id="history-retry-btn" type="button">重试</button>
      </div>
    </div>
  `
}

async function refreshHistory({ silent = false, reason = "manual" } = {}) {
  if (!api) return
  if (silent && state.historyInFlight) return
  state.historyInFlight = true
  const seq = ++state.historySeq
  if (!silent) setHistoryBusy(true)
  try {
    const snapshot = await api.historySnapshot({
      query: state.query.trim(),
      type: state.filter === "all" ? null : state.filter,
    })
    if (seq !== state.historySeq) return
    const signature = snapshotSignature(snapshot)
    if (silent && signature === state.signature && !state.historyError) return
    renderHistory(snapshot)
  } catch (error) {
    if (seq !== state.historySeq) return
    const message = error instanceof Error ? error.message : String(error || "未知错误")
    if (silent && state.historyLoaded && !state.historyError) {
      toast(`刷新历史失败：${message}`)
    } else {
      renderHistoryError(message)
    }
  } finally {
    if (seq === state.historySeq) {
      state.historyInFlight = false
      setHistoryBusy(false)
    }
  }
  void reason
}

/* ---------------- A1: History selection / right-click / delete / manual cards ---------------- */

function positionContextMenu(menu, x, y) {
  if (!menu) return
  const rect = menu.getBoundingClientRect()
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
}

function closeHistoryMenu() {
  const menu = $("#history-context-menu")
  if (menu) menu.hidden = true
  state.historyMenu = null
}

function closeDictMenu() {
  const menu = $("#dictionary-context-menu")
  if (menu) menu.hidden = true
  state.dictUi.menu = null
}

function closeAllContextMenus() {
  closeHistoryMenu()
  closeDictMenu()
}

function syncHistorySelectionUi(snapshot = state.snapshot) {
  const toggle = $("#history-select-toggle")
  const bar = $("#history-selection-bar")
  const count = $("#history-selected-count")
  const selectAllBtn = $("#history-select-all-btn")
  const makeBtn = $("#history-make-cards-btn")
  const deleteBtn = $("#history-delete-selected-btn")
  const status = $("#history-selection-status")
  const items = snapshot?.items || []
  const hasEntries = Boolean(snapshot && snapshot.totalEntries > 0)
  if (toggle) {
    toggle.hidden = !hasEntries
    toggle.textContent = state.historySelectMode ? "完成" : "选择"
    toggle.setAttribute("aria-pressed", state.historySelectMode ? "true" : "false")
  }
  if (bar) {
    bar.hidden = !state.historySelectMode || !hasEntries || items.length === 0
  }
  const selectedKeys = state.historySelected
  const selectedCount = items.filter((item) => selectedKeys.has(item.key)).length
  const selectedWords = items.filter(
    (item) => (item.type === "word" || item.type === "phrase") && selectedKeys.has(item.key),
  )
  if (count) count.textContent = `已选 ${selectedCount} 项`
  if (selectAllBtn) {
    const allSelected = items.length > 0 && items.every((item) => selectedKeys.has(item.key))
    selectAllBtn.textContent = allSelected ? "取消全选" : "全选"
    selectAllBtn.disabled = items.length === 0 || state.historyBusy
  }
  if (makeBtn) {
    makeBtn.disabled = state.historyBusy || selectedWords.length === 0
    makeBtn.textContent = state.historyBusy ? "处理中…" : "制作单词卡片"
  }
  if (deleteBtn) deleteBtn.disabled = state.historyBusy || selectedCount === 0
  if (status) status.textContent = state.historyActionStatus || ""
}

function setHistorySelectMode(on) {
  state.historySelectMode = Boolean(on)
  state.historySelected = new Set()
  state.historyActionStatus = ""
  closeHistoryMenu()
  if (state.snapshot) renderHistory(state.snapshot)
  else syncHistorySelectionUi()
}

function updateHistorySelectionDom() {
  const list = $("#history-list")
  if (list) {
    for (const row of $$(".history-row", list)) {
      const checked = state.historySelected.has(row.dataset.entryKey || "")
      row.classList.toggle("is-checked", state.historySelectMode && checked)
      row.setAttribute("aria-pressed", state.historySelectMode && checked ? "true" : "false")
      const box = $(".row-check", row)
      if (box) box.classList.toggle("is-checked", checked)
    }
  }
  syncHistorySelectionUi()
}

function toggleHistorySelected(key) {
  if (!key) return
  if (state.historySelected.has(key)) state.historySelected.delete(key)
  else state.historySelected.add(key)
  state.historyActionStatus = ""
  updateHistorySelectionDom()
}

function toggleHistorySelectAll() {
  const items = state.snapshot?.items || []
  if (items.length === 0) return
  const allSelected = items.every((item) => state.historySelected.has(item.key))
  state.historySelected = new Set(allSelected ? [] : items.map((item) => item.key))
  state.historyActionStatus = ""
  updateHistorySelectionDom()
}

function manualCardResultText(result) {
  const parts = []
  const listNames = (entries) => {
    const names = (entries || []).map((entry) => (typeof entry === "string" ? entry : entry.word)).filter(Boolean)
    if (names.length === 0) return ""
    return names.length > 6 ? `${names.slice(0, 6).join("、")} 等` : names.join("、")
  }
  if (result?.created?.length) parts.push(`已制作 ${result.created.length} 张卡片：${listNames(result.created)}`)
  if (result?.existing?.length) parts.push(`已有卡片：${listNames(result.existing)}`)
  if (result?.needsTranslation?.length) parts.push(`缺少可用翻译，请先翻译一次再制作：${listNames(result.needsTranslation)}`)
  if (result?.skipped?.length) parts.push(`已跳过：${listNames(result.skipped)}`)
  return parts.join("；") || "没有可制作的单词或词组"
}

async function runMakeCards(keys) {
  const validKeys = [...new Set((keys || []).filter((key) => typeof key === "string" && key))]
  if (validKeys.length === 0) {
    toast("请选择单词或词组记录")
    return null
  }
  if (state.historyBusy) return null
  state.historyBusy = true
  syncHistorySelectionUi()
  try {
    const result = await api.historyMakeCards(validKeys)
    if (!result?.ok) {
      toast(result?.message || "制作单词卡片失败")
      return null
    }
    const summary = manualCardResultText(result)
    state.historyActionStatus = summary
    toast(summary)
    return result
  } catch {
    toast("制作单词卡片失败，请查看日志")
    return null
  } finally {
    state.historyBusy = false
    syncHistorySelectionUi()
  }
}

async function makeSelectedHistoryCards() {
  const items = state.snapshot?.items || []
  const keys = items
    .filter((item) => (item.type === "word" || item.type === "phrase") && state.historySelected.has(item.key))
    .map((item) => item.key)
  if (keys.length === 0) {
    toast("请选择单词或词组记录")
    return
  }
  await runMakeCards(keys)
}

async function performDeleteHistory(keys) {
  if (state.historyBusy) return
  const validKeys = [...new Set((keys || []).filter((key) => typeof key === "string" && key))]
  if (validKeys.length === 0) return
  state.historyBusy = true
  closeHistoryMenu()
  syncHistorySelectionUi()
  try {
    const result = await api.historyDelete(validKeys)
    if (!result?.ok) {
      toast(result?.message || "删除历史记录失败")
      return
    }
    state.historySelected = new Set()
    state.historySelectMode = false
    state.historyActionStatus = ""
    toast(`已删除 ${Number(result.deletedEntries ?? validKeys.length)} 条记录`)
    await refreshHistory({ silent: false, reason: "delete" })
  } catch {
    toast("删除历史记录失败，请查看日志")
  } finally {
    state.historyBusy = false
    if (state.snapshot) syncHistorySelectionUi()
    else syncHistorySelectionUi(null)
  }
}

async function confirmAndDeleteHistory(keys) {
  const items = (state.snapshot?.items || []).filter((item) => keys.includes(item.key))
  if (items.length === 0) return
  const events = items.reduce((sum, item) => sum + Number(item.count || 0), 0)
  const single = items.length === 1
  const confirmed = await confirmAction({
    title: single ? "删除词条？" : "删除所选记录？",
    message: single
      ? `将删除“${items[0].text}”及其全部 ${events} 条事件，此操作不可恢复。`
      : `将删除 ${items.length} 条记录及其全部 ${events} 条事件，此操作不可恢复。`,
    confirmLabel: "删除",
    danger: true,
  })
  if (!confirmed) return
  await performDeleteHistory(keys)
}

function openHistoryContextMenu(row, event) {
  const key = row?.dataset?.entryKey
  const item = (state.snapshot?.items || []).find((entry) => entry.key === key)
  if (!item || (item.type !== "word" && item.type !== "phrase")) {
    closeHistoryMenu()
    return
  }
  state.historyMenu = { key: item.key, text: item.text, count: Number(item.count || 0) }
  if (item.key !== state.selectedKey || state.selectedEventId !== item.latestEventId) {
    void selectHistoryItem(item.key, item.latestEventId)
  }
  closeDictMenu()
  const menu = $("#history-context-menu")
  if (!menu) return
  menu.hidden = false
  positionContextMenu(menu, event.clientX, event.clientY)
}

function resetHistoryFilters() {
  state.query = ""
  state.filter = "all"
  if (state.searchTimer) {
    clearTimeout(state.searchTimer)
    state.searchTimer = null
  }
  const input = $("#history-search")
  if (input) input.value = ""
  for (const chip of $$(".chip[data-filter]")) {
    const active = chip.dataset.filter === "all"
    chip.classList.toggle("is-active", active)
    chip.setAttribute("aria-pressed", active ? "true" : "false")
  }
  refreshHistory({ silent: false, reason: "clear" })
}

function hidePairingToken() {
  state.tokenVisible = false
  state.revealedToken = null
  const code = $("#pair-token")
  if (code) code.textContent = "••••••••••••••••••••••••••••••••"
  const toggle = $("#pair-token-toggle")
  if (toggle) toggle.setAttribute("aria-label", "显示 Token")
}

function formatRelativeTime(iso) {
  const ms = Date.parse(iso || "")
  if (!Number.isFinite(ms)) return "—"
  const diff = Math.max(0, Date.now() - ms)
  if (diff < 10_000) return "刚刚"
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return formatFullTime(iso)
}

function describePairingActivity(pairing) {
  if (!pairing?.running) return { text: "—", kind: "", active: false, rejected: false }
  const activity = pairing.activity || {}
  const seenAt = activity.lastSeenAt || null
  const failAt = activity.lastAuthFailureAt || null
  const seenMs = seenAt ? Date.parse(seenAt) : NaN
  const failMs = failAt ? Date.parse(failAt) : NaN
  const rejected = Number.isFinite(failMs) && (!Number.isFinite(seenMs) || failMs >= seenMs)
  if (rejected) {
    return {
      text: `连接被拒绝（Token 不匹配）· ${formatRelativeTime(failAt)}`,
      kind: "error",
      active: false,
      rejected: true,
    }
  }
  if (Number.isFinite(seenMs)) {
    const version = activity.lastVersion ? ` · v${activity.lastVersion}` : ""
    const rel = formatRelativeTime(seenAt)
    return {
      text: activity.active ? `已连接 · ${rel}${version}` : `最近活动 ${rel}${version}`,
      kind: activity.active ? "ok" : "warn",
      active: Boolean(activity.active),
      rejected: false,
    }
  }
  return { text: "未检测到扩展", kind: "", active: false, rejected: false }
}

function renderPairing(pairing) {
  state.pairing = pairing
  const conflict = pairing?.portConflict || state.bootstrap?.portConflict
  const portWarning = $("#port-warning")
  const portWarningText = $("#port-warning-text")
  if (portWarning && portWarningText) {
    if (conflict?.occupied) {
      const activePort = pairing?.port ?? state.bootstrap?.bridge?.port ?? "—"
      portWarning.hidden = false
      portWarningText.textContent = `端口 ${conflict.port} 被占用，当前使用 ${activePort}。关闭占用端口的程序后重启软件；扩展可重新测试连接。`
    } else {
      portWarning.hidden = true
    }
  }
  const activity = describePairingActivity(pairing)
  const activityEl = $("#pair-activity")
  if (activityEl) {
    activityEl.textContent = activity.text
    activityEl.classList.remove("is-ok", "is-warn", "is-error")
    if (activity.kind) activityEl.classList.add(`is-${activity.kind}`)
  }

  const pill = $("#pair-status-pill")
  const label = $("#pair-status-label")
  const health = $("#pair-health-pill")
  const url = $("#pair-url")
  const port = $("#pair-port")
  const dict = $("#pair-dict")
  if (pill) pill.classList.remove("is-connected", "is-warn")
  if (pairing?.running && pairing?.healthy) {
    if (health) {
      health.textContent = "运行正常"
      health.className = "pill good"
    }
    if (activity.active) {
      pill?.classList.add("is-connected")
      if (label) label.textContent = "扩展已连接"
    } else if (activity.rejected) {
      pill?.classList.add("is-warn")
      if (label) label.textContent = "Token 不匹配"
    } else if (pairing?.activity?.lastSeenAt) {
      pill?.classList.add("is-warn")
      if (label) label.textContent = "扩展离线"
    } else {
      pill?.classList.add("is-connected")
      if (label) label.textContent = "桥接已连接"
    }
  } else if (pairing?.running) {
    pill?.classList.add("is-warn")
    if (label) label.textContent = "未响应"
    if (health) {
      health.textContent = "未响应"
      health.className = "pill warn"
    }
  } else {
    pill?.classList.add("is-warn")
    if (label) label.textContent = "未启动"
    if (health) {
      health.textContent = "未启动"
      health.className = "pill warn"
    }
  }
  if (url) url.textContent = pairing?.url || "—"
  if (port) port.textContent = pairing?.port != null ? String(pairing.port) : "—"
  if (dict) dict.textContent = pairing?.dictionaryAvailable ? "已就绪" : "未找到词典文件"

  const rotateBtn = $("#pair-token-rotate")
  if (rotateBtn) {
    rotateBtn.disabled = Boolean(state.tokenRotating) || !pairing?.tokenAvailable || !pairing?.running
    rotateBtn.textContent = state.tokenRotating ? "正在生成…" : "重新生成 Token"
  }
  const tokenPill = $("#pair-token-pill")
  if (tokenPill) tokenPill.textContent = pairing?.tokenAvailable ? "仅本机保存" : "不可用"

  if (!pairing?.tokenAvailable) {
    hidePairingToken()
    const code = $("#pair-token")
    if (code) code.textContent = "不可用"
  } else if (state.tokenVisible && state.revealedToken) {
    const code = $("#pair-token")
    if (code) code.textContent = state.revealedToken
  } else {
    hidePairingToken()
  }
}

function renderProxy(response) {
  const status = response?.status || null
  state.proxy = status
  const pill = $("#proxy-status-pill")
  const detail = $("#proxy-detail")
  const warning = $("#proxy-warning")
  const warningText = $("#proxy-warning-text")
  const fixBtn = $("#proxy-fix-btn")
  if (pill) pill.className = "pill"
  if (warning) warning.hidden = true
  if (warningText) warningText.textContent = ""
  if (fixBtn) fixBtn.hidden = true

  if (!response?.ok || !status) {
    if (pill) {
      pill.className = "pill warn"
      pill.textContent = "读取失败"
    }
    if (detail) detail.textContent = "无法读取系统代理设置"
    return
  }

  const missingText = (status.missingTokens || []).join(" / ") || "127.0.0.1 / localhost"
  const server = status.proxyServer || "系统代理"
  const showFix = (label) => {
    if (!fixBtn) return
    fixBtn.hidden = false
    fixBtn.disabled = Boolean(state.proxyBusy)
    fixBtn.textContent = state.proxyBusy ? "正在处理…" : label
  }

  if (status.state === "unsupported") {
    if (pill) {
      pill.className = "pill warn"
      pill.textContent = "无法检测"
    }
    if (detail) detail.textContent = "手动设置代理绕过"
    return
  }
  if (status.state === "off") {
    if (pill) pill.textContent = "未开启"
    if (detail) detail.textContent = "未开启"
    return
  }
  if (status.state === "pac") {
    if (pill) {
      pill.className = "pill warn"
      pill.textContent = "需手动确认"
    }
    if (detail) detail.textContent = "PAC 自动代理"
    if (warning) warning.hidden = false
    if (warningText) warningText.textContent = "请在 PAC 中把 127.0.0.1 与 localhost 设为直连（DIRECT）。"
    return
  }
  if (status.state === "missing") {
    if (pill) {
      pill.className = "pill warn"
      pill.textContent = "需要放行"
    }
    if (detail) detail.textContent = `已开启 · ${server} · 缺少 ${missingText}`
    if (warning) warning.hidden = false
    if (warningText) warningText.textContent = `本机直连名单缺少 ${missingText}。`
    showFix("加入本机直连白名单")
    return
  }

  if (pill) {
    pill.className = "pill good"
    pill.textContent = "已直连"
  }
  if (detail) detail.textContent = `已开启 · ${server}`
  showFix("确保本机直连")
}

async function refreshPairing({ withProxy = true } = {}) {
  const [pairing, proxyResponse] = await Promise.all([
    api.pairingStatus(),
    withProxy
      ? api.proxyStatus().catch(() => ({
          ok: false,
          status: null,
          message: "读取 Windows 系统代理设置失败；如使用代理，请手动把 127.0.0.1 和 localhost 加入直连名单。",
        }))
      : Promise.resolve(null),
  ])
  renderPairing(pairing)
  if (withProxy) renderProxy(proxyResponse)
}

function renderLegacyDetect(legacy) {
  state.legacy = legacy
  const detectText = $("#import-detect-text")
  const importBtn = $("#import-legacy-btn")
  if (detectText) {
    if (legacy?.available) {
      detectText.textContent = `发现旧版数据：${legacy.events} 条事件 / ${legacy.entries} 个词条`
    } else if (legacy?.error) {
      detectText.textContent = `检查失败：${legacy.error}`
    } else {
      detectText.textContent = "未发现旧版数据"
    }
  }
  if (importBtn) importBtn.disabled = !legacy?.available || state.legacyBusy
}

async function refreshLegacyDetect() {
  const legacy = await api.legacyDetect()
  renderLegacyDetect(legacy)
  return legacy
}

function setImportBusy(busy, message) {
  state.legacyBusy = busy
  for (const id of ["#import-legacy-btn", "#history-import-btn"]) {
    const button = $(id)
    if (button) button.disabled = busy || !state.legacy?.available
  }
  for (const id of ["#import-status", "#history-import-status"]) {
    const status = $(id)
    if (status && message !== undefined) setStatusText(status, message, "")
  }
}

function importSummaryMessage(result) {
  return `已导入 ${result.events} 条事件 / ${result.entries} 个词条。`
}

async function runLegacyImport(origin) {
  if (state.legacyBusy) return
  const statusId = origin === "history" ? "#history-import-status" : "#import-status"
  setImportBusy(true, "正在备份旧数据库并导入，请稍候…")
  setStatusText($(statusId), "正在备份旧数据库并导入，请稍候…", "")
  let result
  try {
    result = await api.legacyImport()
  } catch {
    result = { ok: false, code: "IMPORT_FAILED", message: "导入失败，请查看日志。" }
  }
  state.legacyBusy = false
  if (result?.ok) {
    const message = importSummaryMessage(result)
    for (const id of ["#import-status", "#history-import-status"]) {
      setStatusText($(id), message, "ok")
    }
    toast(message)
    state.query = ""
    state.filter = "all"
    const search = $("#history-search")
    if (search) search.value = ""
    await refreshLegacyDetect()
    await refreshHistory({ silent: false, reason: "import" })
    const importBtn = $("#import-legacy-btn")
    if (importBtn && !state.legacy?.available) importBtn.disabled = true
  } else {
    const message =
      result?.code === "DESTINATION_NOT_EMPTY"
        ? "本地已有历史数据，未重复导入。"
        : result?.message || "导入失败，请查看日志。"
    setStatusText($(statusId), message, "error")
    const other = $(origin === "history" ? "#import-status" : "#history-import-status")
    if (other) setStatusText(other, message, "error")
    toast(message)
    await refreshLegacyDetect()
  }
}

/* ---------------- M3: confirm modal ---------------- */

function confirmAction({ title, message, confirmLabel = "确认", danger = false, cancelLabel = "取消" }) {
  const backdrop = $("#confirm-backdrop")
  if (!backdrop) return Promise.resolve(false)
  $("#confirm-title").textContent = title
  $("#confirm-message").textContent = message
  const ok = $("#confirm-ok")
  const cancel = $("#confirm-cancel")
  ok.textContent = confirmLabel
  ok.classList.toggle("is-danger", Boolean(danger))
  if (cancel) cancel.textContent = cancelLabel
  backdrop.hidden = false
  ok.focus()
  return new Promise((resolve) => {
    state.confirmResolver = resolve
  })
}

function finishConfirm(result) {
  const backdrop = $("#confirm-backdrop")
  if (backdrop) backdrop.hidden = true
  const resolver = state.confirmResolver
  state.confirmResolver = null
  resolver?.(result)
}

/* ---------------- M3: Goal ---------------- */

function updateGoalCount() {
  const textarea = $("#goal-text")
  const counter = $("#goal-count")
  if (textarea && counter) counter.textContent = String(textarea.value.length)
}

function renderGoal() {
  const textarea = $("#goal-text")
  const status = $("#goal-save-status")
  if (!textarea) return
  textarea.value = state.goal?.goal || ""
  updateGoalCount()
  if (status) {
    status.classList.remove("is-ok", "is-error")
    if (state.goal?.updatedAt) {
      status.textContent = `上次保存 ${formatFullTime(state.goal.updatedAt)}`
    } else {
      status.textContent = "尚未设置学习目标。"
    }
  }
}

async function loadGoal(force = false) {
  if (state.goalLoaded && state.goalDirty && !force) return
  try {
    const profile = await api.goalGet()
    state.goal = profile || { goal: "", updatedAt: "" }
    state.goalLoaded = true
    if (typeof state.pendingGoalDraft === "string") {
      const textarea = $("#goal-text")
      if (textarea) textarea.value = state.pendingGoalDraft
      state.pendingGoalDraft = null
      state.goalDirty = true
      updateGoalCount()
      setStatusText($("#goal-save-status"), "有未保存的修改，点击“保存目标”后生效。", "")
      return
    }
    state.goalDirty = false
    renderGoal()
  } catch (error) {
    setStatusText($("#goal-save-status"), "读取学习目标失败，请稍后重试。", "error")
  }
}

async function saveGoalFromUi() {
  if (state.goalSaving) return
  const textarea = $("#goal-text")
  const status = $("#goal-save-status")
  const button = $("#goal-save-btn")
  const text = textarea ? textarea.value : ""
  if (!text.trim()) {
    setStatusText(status, "学习目标不能为空。", "error")
    toast("学习目标不能为空")
    return
  }
  if (text.length > 1000) {
    setStatusText(status, "学习目标不能超过 1000 个字符。", "error")
    return
  }
  state.goalSaving = true
  if (button) button.disabled = true
  setStatusText(status, "正在保存…", "")
  try {
    const result = await api.goalSave(text)
    if (result?.ok) {
      state.goal = { goal: result.goal, updatedAt: result.updatedAt }
      state.goalDirty = false
      if (textarea) textarea.value = result.goal
      updateGoalCount()
      setStatusText(status, `已保存 · ${formatFullTime(result.updatedAt)}`, "ok")
      toast("学习目标已保存")
    } else {
      setStatusText(status, result?.message || "保存学习目标失败。", "error")
      toast(result?.message || "保存学习目标失败")
    }
  } catch {
    setStatusText(status, "保存学习目标失败，请查看日志。", "error")
    toast("保存学习目标失败")
  } finally {
    state.goalSaving = false
    if (button) button.disabled = false
  }
}

/* ---------------- M3: Dictionary ---------------- */

function formatNumber(value) {
  const number = Number(value ?? 0)
  return Number.isFinite(number) ? number.toLocaleString("en-US") : "—"
}

function dictionaryGlyph(card) {
  if (card.id === "oald") return { glyph: "Aa", className: "dict-glyph" }
  if (card.id === "merriam") return { glyph: "W", className: "dict-glyph alt" }
  if (card.id === "collocations") return { glyph: "搭", className: "dict-glyph soft" }
  const text = String(card.name || "").trim()
  return { glyph: text ? Array.from(text)[0].toUpperCase() : "词", className: "dict-glyph soft" }
}

function dictionaryCardHtml(card) {
  const ready = card.status === "ready"
  const isPrimary = card.primary !== undefined ? Boolean(card.primary) : card.role === "primary" && ready
  const selected = state.dictUi.selectedId === card.id
  const { glyph, className } = dictionaryGlyph(card)
  let numbers = "<span>—</span>"
  if (ready && card.id === "collocations") {
    numbers = `<span><b>${formatNumber(card.pairs)}</b> pairs</span><span><b>${formatNumber(card.keys)}</b> keys</span>`
  } else if (ready && card.role === "added") {
    numbers = `<span><b>${formatNumber(card.entries)}</b> entries</span>`
  } else if (ready) {
    numbers = `<span><b>${formatNumber(card.entries)}</b> entries</span><span><b>${formatNumber(card.aliases)}</b> aliases</span>`
  }
  return `
    <article class="dict-card${isPrimary && ready ? " is-primary" : ""}${ready ? "" : " is-unavailable"}${selected ? " is-selected" : ""}" data-dict-id="${escapeHtml(card.id)}" data-dict-status="${ready ? "ready" : "unavailable"}" data-dict-primary="${isPrimary ? "true" : "false"}" tabindex="0" aria-selected="${selected}">
      <div class="dict-card-top"><span class="${className}">${escapeHtml(glyph)}</span>${isPrimary && ready ? '<span class="dict-primary-tag">主词典</span>' : ""}</div>
      <h3 class="dict-name">${escapeHtml(card.name)}</h3>
      <p class="dict-sub">${escapeHtml(card.subtitle)}</p>
      <div class="dict-numbers">${numbers}</div>
    </article>
  `
}

function dictionaryAddCardHtml() {
  return `
    <button class="dict-card dict-card-add" type="button" data-open-add-dict aria-label="添加新词典">
      <span class="dict-add-icon" aria-hidden="true">＋</span>
      <span class="dict-add-title">添加新词典</span>
      <span class="dict-add-sub">MDX · SQLite</span>
    </button>
  `
}

function renderDictionary(report) {
  if (!report) return
  const ok = Boolean(report.ok)
  closeDictMenu()
  const readyBuiltIn = (report.dictionaries || []).filter((card) => card.status === "ready")
  const allCards = [...readyBuiltIn, ...(report.added || [])]
  if (state.dictUi.selectedId && !allCards.some((card) => card.id === state.dictUi.selectedId)) {
    state.dictUi.selectedId = null
  }
  const setText = (selector, text) => {
    const el = $(selector)
    if (el) el.textContent = text
  }
  setText("#dict-total-entries", ok ? formatNumber(report.totals.entries) : formatNumber(report.totals?.entries ?? 0))
  setText("#dict-total-aliases", ok ? formatNumber(report.totals.aliases) : formatNumber(report.totals?.aliases ?? 0))
  setText("#dict-total-collocations", ok ? formatNumber(report.totals.collocations) : formatNumber(report.totals?.collocations ?? 0))
  setText("#dict-total-size", report.sizeLabel || (report.sizeBytes ? report.sizeLabel : "—"))
  const grid = $("#dict-grid")
  if (grid) {
    const builtIn = readyBuiltIn.map(dictionaryCardHtml).join("")
    const added = (report.added || []).map(dictionaryCardHtml).join("")
    const empty =
      allCards.length === 0
        ? `<div class="dict-empty-state"><b>尚未添加本地词典</b><span>查询将回退到 AI。可以在下方修改默认路径指向已有词典，或添加新的 MDX / SQLite 词典。</span></div>`
        : ""
    grid.innerHTML = empty + builtIn + added + dictionaryAddCardHtml()
  }
  setText("#dict-path", report.path || "—")
  const resetBtn = $("#dict-reset-path-btn")
  if (resetBtn) {
    resetBtn.hidden = !report.isCustom
    resetBtn.disabled = !report.isCustom
  }
  const status = $("#dict-action-status")
  const hasReady = report.available !== undefined ? Boolean(report.available) : allCards.some((card) => card.status === "ready")
  if (!hasReady) {
    setStatusText(status, "当前没有可用的本地词典，查询将回退到 AI。", "error")
  } else if (!ok && report.error) {
    setStatusText(status, `默认词典文件不可用：${report.error}`, "error")
  } else if (status && /^(默认词典不可用|默认词典文件不可用|当前没有可用的本地词典)/.test(status.textContent || "")) {
    setStatusText(status, "", "")
  }
}

function renderDictionarySelection() {
  const grid = $("#dict-grid")
  if (!grid) return
  for (const card of $$(".dict-card[data-dict-id]", grid)) {
    const selected = card.dataset.dictId === state.dictUi.selectedId
    card.classList.toggle("is-selected", selected)
    card.setAttribute("aria-selected", selected ? "true" : "false")
  }
}

function dictCardById(id) {
  const report = state.dictionary
  if (!report) return null
  return [...(report.dictionaries || []), ...(report.added || [])].find((card) => card.id === id) || null
}

function dictFallbackName(excludeId) {
  const report = state.dictionary
  if (!report) return ""
  const cards = [...(report.dictionaries || []), ...(report.added || [])]
  const fallback = cards.find((card) => card.id !== excludeId && card.status === "ready")
  return fallback?.name || ""
}

function openDictionaryContextMenu(card, event) {
  const id = card?.dataset?.dictId
  const info = id ? dictCardById(id) : null
  if (!info) {
    closeDictMenu()
    return
  }
  state.dictUi.selectedId = info.id
  renderDictionarySelection()
  closeHistoryMenu()
  const primaryBtn = $("#dict-menu-primary")
  if (primaryBtn) {
    primaryBtn.disabled = Boolean(info.primary) || info.status !== "ready"
    primaryBtn.textContent = info.primary ? "当前主词典" : "设为主词典"
  }
  const menu = $("#dictionary-context-menu")
  if (!menu) return
  state.dictUi.menu = { id: info.id }
  menu.hidden = false
  positionContextMenu(menu, event.clientX, event.clientY)
}

async function setDictionaryPrimaryCard(id) {
  const card = dictCardById(id)
  if (!card || state.dictUi.busy) return
  if (card.primary) {
    toast("这已经是主词典")
    return
  }
  state.dictUi.busy = true
  closeDictMenu()
  const status = $("#dict-action-status")
  setStatusText(status, `正在切换主词典…`, "")
  try {
    const result = await api.dictionarySetPrimary(id)
    if (!result?.ok) {
      const message = result?.message || "设置主词典失败。"
      setStatusText(status, message, "error")
      toast(message)
      return
    }
    state.dictionary = result.report
    state.dictionaryLoaded = true
    renderDictionary(result.report)
    const message = `主词典已切换为「${card.name}」`
    setStatusText($("#dict-action-status"), message, "ok")
    toast(message)
  } catch {
    setStatusText(status, "设置主词典失败，请查看日志。", "error")
    toast("设置主词典失败，请查看日志")
  } finally {
    state.dictUi.busy = false
  }
}

async function deleteDictionaryCard(id) {
  const card = dictCardById(id)
  if (!card || state.dictUi.busy) return
  const fallback = dictFallbackName(id)
  const impact = card.primary
    ? fallback
      ? `当前主词典将自动改用「${fallback}」。`
      : "删除后将没有可用的本地词典，查询会回退到 AI。"
    : ""
  const message =
    card.role === "added"
      ? `将删除应用管理的词典副本「${card.name}」。${impact}原始选择的 MDX / SQLite 文件不会被删除。`
      : `将从软件中移除内置词典「${card.name}」。${impact}原始词典数据库文件不会被删除。`
  const confirmed = await confirmAction({
    title: "删除词典？",
    message,
    confirmLabel: "删除",
    danger: true,
  })
  if (!confirmed) return
  state.dictUi.busy = true
  closeDictMenu()
  const status = $("#dict-action-status")
  setStatusText(status, `正在删除词典…`, "")
  try {
    const result = await api.dictionaryDelete(id)
    if (!result?.ok) {
      const errorMessage = result?.message || "删除词典失败。"
      setStatusText(status, errorMessage, "error")
      toast(errorMessage)
      return
    }
    state.dictionary = result.report
    state.dictionaryLoaded = true
    renderDictionary(result.report)
    if (state.dictUi.selectedId === id) state.dictUi.selectedId = null
    renderDictionarySelection()
    const message = result.fallbackPrimaryName
      ? `已删除「${card.name}」，主词典已切换为「${result.fallbackPrimaryName}」`
      : `已删除「${card.name}」`
    setStatusText($("#dict-action-status"), message, "ok")
    toast(message)
  } catch {
    setStatusText(status, "删除词典失败，请查看日志。", "error")
    toast("删除词典失败，请查看日志")
  } finally {
    state.dictUi.busy = false
  }
}

async function loadDictionary() {
  try {
    const report = await api.dictionaryGet()
    state.dictionary = report
    state.dictionaryLoaded = true
    renderDictionary(report)
  } catch {
    setStatusText($("#dict-action-status"), "读取词典信息失败，请查看日志。", "error")
  }
}

/* ---------------- M3: Model settings ---------------- */

const ICON_EYE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12s3.5-6.2 9.5-6.2S21.5 12 21.5 12s-3.5 6.2-9.5 6.2S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.7"/></svg>`
const ICON_COPY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.2a1.7 1.7 0 0 0-1.7-1.7H6.2a1.7 1.7 0 0 0-1.7 1.7v7.6a1.7 1.7 0 0 0 1.7 1.7h2.3"/></svg>`
const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L18.3 9.7a2.1 2.1 0 0 0-3-3L5 17z"/><path d="m13.8 6.2 3 3"/></svg>`

function providerLetter(name) {
  const text = String(name ?? "").trim()
  return text ? Array.from(text)[0].toUpperCase() : "?"
}

function providerStatus(provider) {
  if (!provider.enabled) return "gray"
  if (provider.keyState === "unreadable") return "gray"
  const hasEnabledModel = provider.models.some((model) => model.enabled)
  if (provider.hasKey && hasEnabledModel && provider.lastTestStatus === "success") return "green"
  return "orange"
}

function selectedProvider() {
  return state.models.providers.find((provider) => provider.id === state.modelUi.selectedProviderId) || null
}

function resetModelUiForProvider(providerId, mode = "detail") {
  const ui = state.modelUi
  ui.selectedProviderId = providerId
  ui.mode = mode
  ui.keyShown = false
  ui.keyFromStore = false
  ui.menuOpen = false
  ui.addingModel = false
  ui.editingModelId = null
  ui.formError = ""
  ui.paneStatus = ""
  ui.paneStatusKind = ""
  ui.keyStatus = ""
  ui.keyStatusKind = ""
  ui.testBusy = false
  ui.draftNewModel = { modelId: "", tags: "" }
  ui.editDraft = { modelId: "", tags: "" }
}

function endpointPreview(baseUrl, format) {
  const base = String(baseUrl ?? "").trim().replace(/\/+$/, "")
  if (!base) return "—"
  return format === "anthropic" ? `${base}/v1/messages` : `${base}/chat/completions`
}

function maskProviderKeyInput() {
  const ui = state.modelUi
  const input = $("#provider-key-input")
  if (input) {
    if (ui.keyFromStore) input.value = ""
    input.type = "password"
  }
  ui.keyShown = false
  ui.keyFromStore = false
  const toggle = $('[data-action="toggle-key-eye"]')
  if (toggle) toggle.setAttribute("aria-label", "显示 API Key")
}

async function refreshModels({ selectProviderId, mode } = {}) {
  let data
  try {
    data = await api.modelsState()
  } catch {
    toast("读取模型设置失败，请查看日志")
    return
  }
  state.models = data
  state.modelsLoaded = true
  const ui = state.modelUi
  if (selectProviderId !== undefined) {
    if (ui.selectedProviderId !== selectProviderId) resetModelUiForProvider(selectProviderId, mode || "detail")
    else if (mode) ui.mode = mode
  } else if (!data.providers.some((provider) => provider.id === ui.selectedProviderId)) {
    resetModelUiForProvider(data.providers[0]?.id ?? null, "detail")
  }
  ui.keyShown = false
  ui.keyFromStore = false
  ui.keyFromStore = false
  ui.menuOpen = false
  renderModels()
}

function renderDefaultModelBar() {
  const data = state.models
  const select = $("#default-model-select")
  const warning = $("#default-model-warning")
  if (!select) return
  const validSelection =
    data.defaultModelValid && data.defaultModel ? `${data.defaultModel.providerId}::${data.defaultModel.modelId}` : ""
  let html = `<option value="">${data.providers.length ? "选择默认模型…" : "尚未配置可用模型"}</option>`
  let optionCount = 0
  for (const provider of data.providers) {
    if (!provider.enabled) continue
    const models = provider.models.filter((model) => model.enabled)
    if (models.length === 0) continue
    const groupLabel = `${provider.name}${provider.hasKey ? "" : "（未配置 Key）"}`
    html += `<optgroup label="${escapeHtml(groupLabel)}">`
    for (const model of models) {
      const value = `${provider.id}::${model.modelId}`
      html += `<option value="${escapeHtml(value)}"${value === validSelection ? " selected" : ""}>${escapeHtml(`${provider.name} · ${model.modelId}`)}</option>`
      optionCount += 1
    }
    html += "</optgroup>"
  }
  select.innerHTML = html
  select.disabled = optionCount === 0
  if (optionCount === 0) select.value = ""
  if (warning) {
    if (data.defaultModel && !data.defaultModelValid) {
      warning.hidden = false
      warning.textContent = "默认模型不可用，请重新选择。"
    } else {
      warning.hidden = true
    }
  }
}

function renderProviderList() {
  const list = $("#provider-list")
  if (!list) return
  const providers = state.models.providers
  if (providers.length === 0) {
    list.innerHTML = `<div class="el-provider-list-empty">还没有供应商</div>`
    return
  }
  const rowHtml = (provider) => `
    <button class="el-provider-row${provider.id === state.modelUi.selectedProviderId && state.modelUi.mode === "detail" ? " is-active" : ""}" type="button" data-provider-id="${escapeHtml(provider.id)}">
      <span class="el-provider-icon">${escapeHtml(providerLetter(provider.name))}</span>
      <span class="el-provider-row-name">${escapeHtml(provider.name)}</span>
      <span class="el-provider-dot is-${providerStatus(provider)}" aria-hidden="true"></span>
    </button>
  `
  const presets = providers.filter((provider) => provider.kind === "preset")
  const custom = providers.filter((provider) => provider.kind === "custom")
  let html = ""
  if (presets.length) {
    html += `<div class="el-provider-group-label">预置供应商</div>` + presets.map(rowHtml).join("")
  }
  if (custom.length) {
    html += `<div class="el-provider-group-label">自定义供应商</div>` + custom.map(rowHtml).join("")
  }
  list.innerHTML = html
}

function renderAddProviderHtml() {
  const presets = state.models.presets || []
  const first = presets[0]
  const others = presets.slice(1)
  const card = (preset, extraClass = "") => `
    <button class="el-add-card${extraClass}" type="button" data-preset="${escapeHtml(preset.key)}">
      <span class="el-add-card-icon">${escapeHtml(providerLetter(preset.name))}</span>
      <span class="el-add-card-copy"><b>${escapeHtml(preset.name)}</b></span>
      <span class="el-add-card-chevron" aria-hidden="true">›</span>
    </button>
  `
  return `
    <div class="el-add-head">
      <button class="el-back-btn" type="button" data-action="back-to-provider">← 添加供应商</button>
    </div>
    <div class="el-add-grid">
      ${first ? `<div class="el-add-group-title">默认推荐</div>${card(first, " is-wide")}` : ""}
      ${others.length ? `<div class="el-add-group-title">其他预置</div>${others.map((preset) => card(preset)).join("")}` : ""}
      <div class="el-add-group-title">自定义</div>
      <button class="el-add-card is-wide" type="button" data-action="create-custom">
        <span class="el-add-card-icon">＋</span>
        <span class="el-add-card-copy"><b>创建自定义供应商</b></span>
        <span class="el-add-card-chevron" aria-hidden="true">›</span>
      </button>
    </div>
  `
}

function buildProviderDetailHtml(provider) {
  const ui = state.modelUi
  const preset = state.models.presets.find((item) => item.key === provider.presetKey)
  const keyUnreadable = provider.keyState === "unreadable"
  const keyPlaceholder = keyUnreadable
    ? "无法解密已保存的 Key，请清除后重新填写"
    : provider.hasKey
      ? "已保存（点击眼睛查看）"
      : "输入 API Key"
  const authHidden = provider.apiFormat === "anthropic" ? "" : " hidden"
  const statusText = ui.testBusy
    ? "正在测试连接…"
    : keyUnreadable
      ? "API Key 无法解密，请重新填写"
      : provider.lastTestStatus === "success"
        ? `上次测试成功 · ${formatFullTime(provider.lastTestAt)}`
        : provider.lastTestStatus === "error"
          ? `上次测试失败：${provider.lastTestError || "未知错误"}`
          : "尚未测试连接"
  const testClass = ui.testBusy
    ? ""
    : keyUnreadable
      ? "is-error"
      : provider.lastTestStatus === "success"
        ? "is-success"
        : provider.lastTestStatus === "error"
          ? "is-error"
          : ""

  let modelsHtml = ""
  if (ui.addingModel) {
    modelsHtml += `
      <div class="el-model-form" data-form="add-model">
        <div class="el-model-form-row">
          <input id="new-model-id" type="text" value="${escapeHtml(ui.draftNewModel.modelId)}" placeholder="模型 ID，例如 deepseek-v4.1-flash" autocomplete="off" />
          <input id="new-model-tags" type="text" value="${escapeHtml(ui.draftNewModel.tags)}" placeholder="标签，逗号分隔（如 1M, 视觉）" autocomplete="off" />
        </div>
        <div class="el-model-form-actions">
          <button class="btn primary" type="button" data-action="save-new-model">添加</button>
          <button class="btn ghost" type="button" data-action="cancel-add-model">取消</button>
        </div>
      </div>
    `
  }
  if (provider.models.length === 0 && !ui.addingModel) {
    modelsHtml += `<div class="el-models-empty">还没有模型</div>`
  }
  if (provider.models.length > 0) {
    const rows = provider.models
      .map((model) => {
        if (ui.editingModelId === model.id) {
          return `
            <div class="el-model-form" data-form="edit-model" data-model-id="${escapeHtml(model.id)}">
              <div class="el-model-form-row">
                <input id="edit-model-id" type="text" value="${escapeHtml(ui.editDraft.modelId)}" placeholder="模型 ID" autocomplete="off" />
                <input id="edit-model-tags" type="text" value="${escapeHtml(ui.editDraft.tags)}" placeholder="标签，逗号分隔" autocomplete="off" />
              </div>
              <div class="el-model-form-actions">
                <button class="btn primary" type="button" data-action="save-edit-model" data-model-id="${escapeHtml(model.id)}">保存</button>
                <button class="btn ghost" type="button" data-action="cancel-edit-model">取消</button>
                <button class="el-link-btn" type="button" data-action="delete-model" data-model-id="${escapeHtml(model.id)}">删除模型</button>
              </div>
            </div>
          `
        }
        const tags = model.tags.length
          ? `<span class="el-model-tags">${model.tags.map((tag) => `<span class="el-model-tag">${escapeHtml(tag)}</span>`).join("")}</span>`
          : ""
        return `
          <div class="el-model-row">
            <span class="el-model-id">${escapeHtml(model.modelId)}${tags}</span>
            <span class="el-model-actions">
              <button class="el-icon-btn" type="button" data-action="copy-model-id" data-model-id="${escapeHtml(model.id)}" aria-label="复制模型 ID" title="复制模型 ID">${ICON_COPY}</button>
              <button class="el-icon-btn" type="button" data-action="edit-model" data-model-id="${escapeHtml(model.id)}" aria-label="编辑模型" title="编辑模型">${ICON_EDIT}</button>
              <button class="el-switch${model.enabled ? " is-on" : ""}" type="button" role="switch" aria-checked="${model.enabled ? "true" : "false"}" aria-label="启用模型" data-action="toggle-model" data-model-id="${escapeHtml(model.id)}"></button>
            </span>
          </div>
        `
      })
      .join("")
    modelsHtml += `<div class="el-models-box">${rows}</div>`
  }
  if (ui.formError) {
    modelsHtml += `<div class="el-model-form-error">${escapeHtml(ui.formError)}</div>`
  }

  return `
    <div class="el-provider-head">
      <div class="el-provider-title">
        <span class="el-provider-icon">${escapeHtml(providerLetter(provider.name))}</span>
        <input class="el-provider-name-input" id="provider-name-input" type="text" value="${escapeHtml(provider.name)}" maxlength="80" aria-label="供应商名称" autocomplete="off" />
      </div>
      <div class="el-provider-head-actions">
        <button class="el-switch${provider.enabled ? " is-on" : ""}" type="button" role="switch" aria-checked="${provider.enabled ? "true" : "false"}" aria-label="启用供应商" data-action="toggle-provider"></button>
        <button class="el-provider-menu-btn" type="button" aria-label="更多操作" aria-haspopup="menu" data-action="toggle-menu">···</button>
        ${
          ui.menuOpen
            ? `<div class="el-menu" role="menu">
                <button type="button" role="menuitem" data-action="test-connection">测试连接</button>
                <button type="button" role="menuitem" data-action="copy-config">复制配置（不含 Key）</button>
                ${
                  provider.kind === "preset"
                    ? `<button type="button" role="menuitem" data-action="reset-provider">重置预置模板</button>`
                    : `<button type="button" role="menuitem" class="is-danger" data-action="delete-provider">删除供应商</button>`
                }
              </div>`
            : ""
        }
      </div>
    </div>

    <div class="el-field">
      <label for="provider-base-url">Base URL</label>
      <input id="provider-base-url" type="text" value="${escapeHtml(provider.baseUrl)}" placeholder="https://api.example.com/v1" autocomplete="off" spellcheck="false" />
      <div class="el-field-hint">最终请求地址：<code id="provider-endpoint-preview">${escapeHtml(endpointPreview(provider.baseUrl, provider.apiFormat))}</code></div>
    </div>

    <div class="el-field">
      <label for="provider-format">API 格式</label>
      <select id="provider-format">
        <option value="openai"${provider.apiFormat === "openai" ? " selected" : ""}>OpenAI Chat Completions (/chat/completions)</option>
        <option value="anthropic"${provider.apiFormat === "anthropic" ? " selected" : ""}>Anthropic Messages (/v1/messages)</option>
      </select>
    </div>

    <div class="el-field" id="provider-auth-row"${authHidden}>
      <label for="provider-auth-style">Anthropic 鉴权方式</label>
      <select id="provider-auth-style">
        <option value="x-api-key"${provider.authStyle === "x-api-key" ? " selected" : ""}>x-api-key（通用 Anthropic）</option>
        <option value="bearer"${provider.authStyle === "bearer" ? " selected" : ""}>Authorization: Bearer（如 OpenCode Go）</option>
        <option value="both"${provider.authStyle === "both" ? " selected" : ""}>两者都发送</option>
      </select>
    </div>

    <div class="el-field">
      <div class="el-field-label-row">
        <label for="provider-key-input">API Key</label>
        <span class="el-key-links">
          ${preset?.keyUrl ? `<button class="el-link-btn" type="button" data-action="open-key-url">获取 API Key</button>` : ""}
          ${provider.hasKey ? `<button class="el-link-btn" type="button" data-action="clear-key">清除 Key</button>` : ""}
        </span>
      </div>
      <div class="el-key-row">
        <input id="provider-key-input" type="password" value="" placeholder="${escapeHtml(keyPlaceholder)}" autocomplete="new-password" spellcheck="false" />
        <button class="el-icon-btn" type="button" data-action="toggle-key-eye" aria-label="显示 API Key" title="显示/隐藏 API Key">${ICON_EYE}</button>
      </div>
      <div class="el-key-actions">
        <button class="btn ghost" type="button" data-action="save-key">保存 Key</button>
        <span class="el-key-status${ui.keyStatusKind ? ` is-${ui.keyStatusKind}` : ""}" id="provider-key-status">${escapeHtml(ui.keyStatus)}</span>
      </div>
    </div>

    <div class="el-models-head">
      <h4>模型列表</h4>
      <button class="btn subtle" type="button" data-action="start-add-model">＋ 添加模型</button>
    </div>
    ${modelsHtml}

    <div class="el-test-row">
      <button class="btn ghost" type="button" data-action="test-connection"${ui.testBusy ? " disabled" : ""}>${ui.testBusy ? "测试中…" : "测试连接"}</button>
      <span class="el-test-status${testClass ? ` ${testClass}` : ""}" id="provider-test-status">${escapeHtml(statusText)}</span>
    </div>
    <p class="el-pane-status${ui.paneStatusKind ? ` is-${ui.paneStatusKind}` : ""}" id="provider-pane-status" role="status">${escapeHtml(ui.paneStatus)}</p>
  `
}

function renderProviderPane() {
  const pane = $("#provider-pane")
  if (!pane) return
  const ui = state.modelUi
  if (ui.mode === "add") {
    pane.innerHTML = renderAddProviderHtml()
    return
  }
  const provider = selectedProvider()
  if (!provider) {
    pane.innerHTML = `
      <div class="el-empty-pane">
        <h3>还没有供应商</h3>
        <button class="btn primary" type="button" data-action="open-add-provider">＋ 添加供应商</button>
      </div>
    `
    return
  }
  pane.innerHTML = buildProviderDetailHtml(provider)
}

function renderModels() {
  renderDefaultModelBar()
  renderProviderList()
  renderProviderPane()
}

function findModel(modelRowId) {
  const provider = selectedProvider()
  return provider?.models.find((model) => model.id === modelRowId) || null
}

async function saveProviderPatch(provider, patch, successMessage = "已保存") {
  const result = await api.providersUpdate(provider.id, patch)
  if (result?.ok) {
    state.modelUi.paneStatus = successMessage
    state.modelUi.paneStatusKind = "ok"
    await refreshModels()
    return true
  }
  const message = result?.message || "保存失败"
  state.modelUi.paneStatus = message
  state.modelUi.paneStatusKind = "error"
  toast(message)
  renderModels()
  return false
}

async function handleModelPaneClick(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  const pane = $("#provider-pane")
  if (!pane) return
  if (state.modelUi.keyFromStore && !target.closest(".el-key-row")) {
    maskProviderKeyInput()
  }

  const addPreset = target.closest("[data-preset]")
  if (addPreset) {
    const presetKey = addPreset.dataset.preset
    const result = await api.providersCreatePreset(presetKey)
    if (result?.ok) {
      await refreshModels({ selectProviderId: result.providerId, mode: "detail" })
      toast(result.created ? "已添加预置供应商，请填写 API Key 并测试连接" : "已打开该预置供应商")
    } else {
      toast(result?.message || "添加预置供应商失败")
    }
    return
  }

  const actionEl = target.closest("[data-action]")
  if (!actionEl) return
  const action = actionEl.dataset.action
  const provider = selectedProvider()

  if (action === "open-add-provider") {
    state.modelUi.mode = "add"
    state.modelUi.menuOpen = false
    renderModels()
    return
  }
  if (action === "back-to-provider") {
    state.modelUi.mode = "detail"
    renderModels()
    return
  }
  if (action === "create-custom") {
    const result = await api.providersCreateCustom()
    if (result?.ok) {
      await refreshModels({ selectProviderId: result.providerId, mode: "detail" })
      toast("已创建自定义供应商，请填写配置")
    } else {
      toast(result?.message || "创建自定义供应商失败")
    }
    return
  }
  if (!provider) return

  if (action === "toggle-menu") {
    state.modelUi.menuOpen = !state.modelUi.menuOpen
    renderProviderPane()
    return
  }
  if (action === "toggle-provider") {
    state.modelUi.menuOpen = false
    await saveProviderPatch(provider, { enabled: !provider.enabled }, provider.enabled ? "已停用" : "已启用")
    return
  }
  if (action === "copy-config") {
    state.modelUi.menuOpen = false
    const result = await api.providersCopyConfig(provider.id)
    toast(result?.ok ? "已复制配置（不含 API Key）" : result?.message || "复制配置失败")
    renderProviderPane()
    return
  }
  if (action === "reset-provider") {
    state.modelUi.menuOpen = false
    renderProviderPane()
    const confirmed = await confirmAction({
      title: "重置预置模板？",
      message: `将把「${provider.name}」的 Base URL、API 格式、鉴权方式与模型列表恢复为预置默认值；已保存的 API Key 会保留。`,
      confirmLabel: "重置",
    })
    if (!confirmed) return
    const result = await api.providersReset(provider.id)
    if (result?.ok) {
      state.modelUi.paneStatus = "已恢复预置模板"
      state.modelUi.paneStatusKind = "ok"
      await refreshModels()
      toast("已重置为预置模板")
    } else {
      toast(result?.message || "重置失败")
    }
    return
  }
  if (action === "delete-provider") {
    state.modelUi.menuOpen = false
    renderProviderPane()
    const confirmed = await confirmAction({
      title: "删除自定义供应商？",
      message: `将删除「${provider.name}」及其模型列表，并清除它保存的 API Key。此操作不可撤销。`,
      confirmLabel: "删除",
      danger: true,
    })
    if (!confirmed) return
    const result = await api.providersDelete(provider.id)
    if (result?.ok) {
      resetModelUiForProvider(null, "detail")
      await refreshModels()
      toast("已删除自定义供应商")
    } else {
      toast(result?.message || "删除失败")
    }
    return
  }
  if (action === "test-connection") {
    state.modelUi.menuOpen = false
    if (state.modelUi.testBusy) return
    state.modelUi.testBusy = true
    state.modelUi.paneStatus = ""
    state.modelUi.paneStatusKind = ""
    renderModels()
    const result = await api.providersTestConnection(provider.id)
    state.modelUi.testBusy = false
    if (result?.ok) {
      const retryNote = Number(result.attempts) > 1 ? " · 已自动重试后成功" : ""
      state.modelUi.paneStatus = `连接成功 · ${result.model || ""}${result.ms ? ` · ${result.ms} ms` : ""}${retryNote}`.trim()
      state.modelUi.paneStatusKind = "ok"
      toast(Number(result.attempts) > 1 ? "连接成功（已自动重试 1 次）" : "连接成功")
    } else {
      const message = result?.message || "连接失败"
      state.modelUi.paneStatus = `连接失败：${message}`
      state.modelUi.paneStatusKind = "error"
      toast(`连接失败：${message}`)
    }
    await refreshModels()
    return
  }
  if (action === "toggle-key-eye") {
    const input = $("#provider-key-input")
    if (!input) return
    if (state.modelUi.keyShown) {
      maskProviderKeyInput()
      return
    }
    if (input.value.trim()) {
      input.type = "text"
      state.modelUi.keyShown = true
      state.modelUi.keyFromStore = false
      actionEl.setAttribute("aria-label", "隐藏 API Key")
      return
    }
    if (!provider.hasKey) {
      toast("请先输入 API Key")
      return
    }
    const result = await api.providersRevealKey(provider.id)
    if (result?.ok && result.key) {
      input.value = result.key
      input.type = "text"
      state.modelUi.keyShown = true
      state.modelUi.keyFromStore = true
      actionEl.setAttribute("aria-label", "隐藏 API Key")
    } else {
      state.modelUi.keyStatus = result?.message || "无法读取已保存的 API Key。"
      state.modelUi.keyStatusKind = "error"
      const status = $("#provider-key-status")
      if (status) setStatusText(status, state.modelUi.keyStatus, "error")
      toast(state.modelUi.keyStatus)
    }
    return
  }
  if (action === "save-key") {
    const input = $("#provider-key-input")
    const status = $("#provider-key-status")
    const value = input ? input.value.trim() : ""
    const hasUsableKey = provider.hasKey && provider.keyState !== "unreadable"
    if (!value) {
      const message = hasUsableKey ? "API Key 已保存" : provider.keyState === "unreadable" ? "请先清除旧 Key，再输入新的 API Key" : "请输入 API Key"
      state.modelUi.keyStatus = message
      state.modelUi.keyStatusKind = hasUsableKey ? "ok" : "error"
      if (status) setStatusText(status, message, state.modelUi.keyStatusKind)
      if (!hasUsableKey) toast(message)
      return
    }
    if (state.modelUi.keyFromStore) {
      const message = "API Key 已保存"
      state.modelUi.keyStatus = message
      state.modelUi.keyStatusKind = "ok"
      if (status) setStatusText(status, message, "ok")
      return
    }
    const result = await api.providersSaveKey(provider.id, value)
    if (result?.ok) {
      state.modelUi.keyStatus = "已保存（加密存储）"
      state.modelUi.keyStatusKind = "ok"
      state.modelUi.keyShown = false
      state.modelUi.keyFromStore = false
      await refreshModels()
      toast("API Key 已保存")
    } else {
      const message = result?.message || "保存 API Key 失败"
      state.modelUi.keyStatus = message
      state.modelUi.keyStatusKind = "error"
      if (status) setStatusText(status, message, "error")
      toast(message)
    }
    return
  }
  if (action === "clear-key") {
    const confirmed = await confirmAction({
      title: "清除已保存的 API Key？",
      message: `将删除「${provider.name}」的 API Key；需要重新填写后才能调用 AI。`,
      confirmLabel: "清除",
      danger: true,
    })
    if (!confirmed) return
    const result = await api.providersClearKey(provider.id)
    if (result?.ok) {
      state.modelUi.keyStatus = "API Key 已清除"
      state.modelUi.keyStatusKind = "ok"
      await refreshModels()
      toast("API Key 已清除")
    } else {
      toast(result?.message || "清除 API Key 失败")
    }
    return
  }
  if (action === "open-key-url") {
    const preset = state.models.presets.find((item) => item.key === provider.presetKey)
    if (!preset?.keyUrl) return
    const result = await api.openExternal(preset.keyUrl)
    if (!result?.ok) toast(result?.message || "无法打开链接")
    return
  }
  if (action === "start-add-model") {
    state.modelUi.addingModel = true
    state.modelUi.editingModelId = null
    state.modelUi.formError = ""
    state.modelUi.draftNewModel = { modelId: "", tags: "" }
    renderModels()
    $("#new-model-id")?.focus()
    return
  }
  if (action === "cancel-add-model") {
    state.modelUi.addingModel = false
    state.modelUi.formError = ""
    renderModels()
    return
  }
  if (action === "save-new-model") {
    const modelId = $("#new-model-id")?.value ?? ""
    const tags = $("#new-model-tags")?.value ?? ""
    state.modelUi.draftNewModel = { modelId, tags }
    if (!modelId.trim()) {
      state.modelUi.formError = "模型 ID 不能为空。"
      renderModels()
      return
    }
    const result = await api.modelsAdd(provider.id, { modelId, tags })
    if (result?.ok) {
      state.modelUi.addingModel = false
      state.modelUi.formError = ""
      state.modelUi.draftNewModel = { modelId: "", tags: "" }
      await refreshModels()
      toast("模型已添加")
    } else {
      state.modelUi.formError = result?.message || "添加模型失败"
      renderModels()
    }
    return
  }
  if (action === "edit-model") {
    const model = findModel(actionEl.dataset.modelId)
    if (!model) return
    state.modelUi.editingModelId = model.id
    state.modelUi.addingModel = false
    state.modelUi.formError = ""
    state.modelUi.editDraft = { modelId: model.modelId, tags: model.tags.join(", ") }
    renderModels()
    $("#edit-model-id")?.focus()
    return
  }
  if (action === "cancel-edit-model") {
    state.modelUi.editingModelId = null
    state.modelUi.formError = ""
    renderModels()
    return
  }
  if (action === "save-edit-model") {
    const modelRowId = actionEl.dataset.modelId
    const modelId = $("#edit-model-id")?.value ?? ""
    const tags = $("#edit-model-tags")?.value ?? ""
    state.modelUi.editDraft = { modelId, tags }
    if (!modelId.trim()) {
      state.modelUi.formError = "模型 ID 不能为空。"
      renderModels()
      return
    }
    const result = await api.modelsUpdate(modelRowId, { modelId, tags })
    if (result?.ok) {
      state.modelUi.editingModelId = null
      state.modelUi.formError = ""
      await refreshModels()
      toast("模型已更新")
    } else {
      state.modelUi.formError = result?.message || "更新模型失败"
      renderModels()
    }
    return
  }
  if (action === "delete-model") {
    const model = findModel(actionEl.dataset.modelId)
    if (!model) return
    const confirmed = await confirmAction({
      title: "删除模型？",
      message: `将从「${provider.name}」中删除模型 ${model.modelId}。`,
      confirmLabel: "删除",
      danger: true,
    })
    if (!confirmed) return
    const result = await api.modelsDelete(model.id)
    if (result?.ok) {
      state.modelUi.editingModelId = null
      state.modelUi.formError = ""
      await refreshModels()
      toast("模型已删除")
    } else {
      toast(result?.message || "删除模型失败")
    }
    return
  }
  if (action === "copy-model-id") {
    const model = findModel(actionEl.dataset.modelId)
    if (!model) return
    const result = await api.copyText(model.modelId)
    toast(result?.ok ? "已复制模型 ID" : result?.message || "复制失败")
    return
  }
  if (action === "toggle-model") {
    const model = findModel(actionEl.dataset.modelId)
    if (!model) return
    const result = await api.modelsUpdate(model.id, { enabled: !model.enabled })
    if (result?.ok) {
      await refreshModels()
    } else {
      toast(result?.message || "更新模型开关失败")
    }
  }
}

async function handleModelPaneChange(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  const provider = selectedProvider()
  if (!provider) return
  if (target.id === "provider-name-input") {
    const value = target.value.trim()
    if (value === provider.name) return
    await saveProviderPatch(provider, { name: value }, "名称已保存")
    return
  }
  if (target.id === "provider-base-url") {
    const value = target.value.trim()
    if (value === provider.baseUrl) return
    await saveProviderPatch(provider, { baseUrl: value }, "Base URL 已保存")
    return
  }
  if (target.id === "provider-format") {
    const newFormat = target.value === "anthropic" ? "anthropic" : "openai"
    if (newFormat === provider.apiFormat) return
    const patch = { apiFormat: newFormat }
    if (provider.kind === "custom" && newFormat === "anthropic" && provider.authStyle === "bearer") {
      patch.authStyle = "x-api-key"
    }
    const preset = state.models.presets.find((item) => item.key === provider.presetKey)
    const baseInput = $("#provider-base-url")
    const currentBase = (baseInput ? baseInput.value : provider.baseUrl).trim()
    const presetBases = preset?.formatBaseUrls
    if (presetBases?.[newFormat]) {
      const oldDefault = presetBases[provider.apiFormat]
      if (!currentBase || currentBase === oldDefault || (preset && currentBase === preset.baseUrl)) {
        patch.baseUrl = presetBases[newFormat]
      }
    }
    await saveProviderPatch(provider, patch, "API 格式已保存")
    return
  }
  if (target.id === "provider-auth-style") {
    const value = target.value
    if (value === provider.authStyle) return
    await saveProviderPatch(provider, { authStyle: value }, "鉴权方式已保存")
  }
}

function handleModelPaneInput(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  if (target.id === "provider-base-url") {
    const format = $("#provider-format")?.value === "anthropic" ? "anthropic" : "openai"
    const preview = $("#provider-endpoint-preview")
    if (preview) preview.textContent = endpointPreview(target.value, format)
    return
  }
  if (target.id === "new-model-id") {
    state.modelUi.draftNewModel.modelId = target.value
    return
  }
  if (target.id === "new-model-tags") {
    state.modelUi.draftNewModel.tags = target.value
    return
  }
  if (target.id === "edit-model-id") {
    state.modelUi.editDraft.modelId = target.value
    return
  }
  if (target.id === "edit-model-tags") {
    state.modelUi.editDraft.tags = target.value
  }
}

function handleModelPaneFocusOut(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  if (target.id === "provider-key-input") {
    maskProviderKeyInput()
    return
  }
  if (state.modelUi.keyFromStore) {
    const related = event.relatedTarget
    if (!(related instanceof Element) || !related.closest(".el-key-row")) maskProviderKeyInput()
  }
}

function handleModelPaneFocusIn(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  if (state.modelUi.keyFromStore && !target.closest(".el-key-row")) {
    maskProviderKeyInput()
  }
}

async function handleDictionaryAction(action) {
  const status = $("#dict-action-status")
  if (action === "choose-path") {
    const result = await api.dictionaryChoosePath()
    if (result?.canceled) return
    if (result?.ok) {
      state.dictionary = result.report
      renderDictionary(result.report)
      setStatusText(status, "默认路径已更新。", "ok")
      toast("默认路径已更新")
    } else {
      setStatusText(status, result?.message || "修改默认路径失败。", "error")
      toast(result?.message || "修改默认路径失败")
    }
    return
  }
  if (action === "reset-default-path") {
    const result = await api.dictionaryResetDefaultPath()
    if (result?.ok) {
      state.dictionary = result.report
      renderDictionary(result.report)
      setStatusText(status, "已恢复默认路径。", "ok")
      toast("已恢复默认路径")
    } else {
      setStatusText(status, result?.message || "恢复默认路径失败。", "error")
      toast(result?.message || "恢复默认路径失败")
    }
  }
}

function openDictAddModal() {
  const backdrop = $("#dict-add-backdrop")
  if (!backdrop) return
  setStatusText($("#dict-add-status"), "", "")
  backdrop.hidden = false
  $("#dict-add-file-btn")?.focus()
}

function closeDictAddModal() {
  if (state.dictAdding) return
  const backdrop = $("#dict-add-backdrop")
  if (backdrop) backdrop.hidden = true
}

function setDictAddBusy(busy) {
  state.dictAdding = busy
  for (const id of ["#dict-add-file-btn", "#dict-add-folder-btn", "#dict-add-close"]) {
    const button = $(id)
    if (button) button.disabled = busy
  }
}

function dictionaryAddSummary(result) {
  const parts = []
  if (result?.added?.length) {
    parts.push(`已添加：${result.added.map((item) => `${item.name}（${formatNumber(item.entries)} 词条）`).join("、")}`)
  }
  if (result?.skipped?.length) {
    parts.push(`已存在：${result.skipped.map((item) => item.name).join("、")}`)
  }
  if (result?.failed?.length) {
    parts.push(`失败：${result.failed.map((item) => `${item.file}（${item.message}）`).join("、")}`)
  }
  return parts.join("；") || result?.message || "添加失败。"
}

async function addDictionaryPaths(paths) {
  if (state.dictAdding) return
  const status = $("#dict-add-status")
  setDictAddBusy(true)
  setStatusText(status, `正在添加 ${paths.length} 个词典…`, "")
  try {
    const result = await api.dictionaryAddFiles(paths)
    if (result?.report) {
      state.dictionary = result.report
      renderDictionary(result.report)
    }
    const message = dictionaryAddSummary(result)
    const ok = Boolean(result?.ok || result?.added?.length)
    setStatusText(status, message, ok ? "ok" : "error")
    toast(result?.added?.length ? "词典已添加" : ok ? "没有新词典" : "词典添加失败")
  } catch {
    setStatusText(status, "添加词典失败，请查看日志。", "error")
    toast("添加词典失败")
  } finally {
    setDictAddBusy(false)
  }
}

function serializeLearningSession() {
  const ln = state.learning
  if (!ln.snapshot && !ln.cardSessionReady && !ln.practiceBuilt) return null
  return {
    day: ln.snapshot?.today || ln.sessionDay || "",
    tab: ln.tab,
    cardQueue: ln.cardQueue.map((entry) => ({ cardId: entry.cardId, relearn: Boolean(entry.relearn) })).slice(0, 200),
    cardTotal: Number(ln.cardTotal) || 0,
    cardReviewed: [...ln.cardReviewed].filter((id) => typeof id === "string").slice(0, 500),
    cardSessionReady: Boolean(ln.cardSessionReady),
    flipped: Boolean(ln.flipped),
    practiceQueue: ln.practiceQueue.slice(0, 150),
    practiceBuilt: Boolean(ln.practiceBuilt),
    practicePos: Number(ln.practicePos) || 0,
    practiceAnswer: ln.practiceAnswer ? { ...ln.practiceAnswer } : null,
    practiceTotal: Number(ln.practiceTotal) || 0,
    practiceDone: Number(ln.practiceDone) || 0,
    practiceCorrect: Number(ln.practiceCorrect) || 0,
    spellingValue: String(ln.spellingValue || ""),
  }
}

function restoreLearningSessionIfValid() {
  const saved = state.pendingLearningSession
  state.pendingLearningSession = null
  if (!saved || typeof saved !== "object") return false
  const ln = state.learning
  const snapshot = ln.snapshot
  if (!snapshot) return false
  if (saved.day && saved.day !== snapshot.today) return false
  const cardIds = new Set((snapshot.cards || []).map((card) => card.id))
  let restored = false
  if (saved.cardSessionReady && Array.isArray(saved.cardQueue)) {
    const queue = saved.cardQueue.filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof entry.cardId === "string" &&
        cardIds.has(entry.cardId),
    )
    if (queue.length === saved.cardQueue.length) {
      ln.cardQueue = queue.map((entry) => ({ cardId: entry.cardId, relearn: Boolean(entry.relearn) })).slice(0, 200)
      ln.cardTotal = Math.max(ln.cardQueue.length, Number(saved.cardTotal) || 0)
      ln.cardReviewed = new Set(
        (Array.isArray(saved.cardReviewed) ? saved.cardReviewed : []).filter(
          (id) => typeof id === "string" && cardIds.has(id),
        ),
      )
      ln.cardSessionReady = true
      ln.flipped = Boolean(saved.flipped)
      restored = true
    }
  }
  if (saved.practiceBuilt && Array.isArray(saved.practiceQueue)) {
    const queue = saved.practiceQueue
    const valid =
      queue.length <= 150 &&
      queue.every(
        (question) =>
          question &&
          typeof question === "object" &&
          typeof question.cardId === "string" &&
          cardIds.has(question.cardId) &&
          (question.kind === "choice" || question.kind === "spelling") &&
          typeof question.qid === "string" &&
          (question.kind === "spelling"
            ? typeof question.answer === "string"
            : Array.isArray(question.options) &&
              question.options.length >= 2 &&
              Number.isInteger(question.correctIndex)),
      )
    if (valid) {
      ln.practiceQueue = queue.map((question) => ({
        ...question,
        options: Array.isArray(question.options) ? question.options.map(String) : undefined,
      }))
      ln.practiceBuilt = true
      ln.practicePos = Math.max(0, Math.min(ln.practiceQueue.length, Number(saved.practicePos) || 0))
      ln.practiceTotal = ln.practiceQueue.length
      ln.practiceDone = Math.max(0, Number(saved.practiceDone) || 0)
      ln.practiceCorrect = Math.max(0, Number(saved.practiceCorrect) || 0)
      ln.spellingValue = typeof saved.spellingValue === "string" ? saved.spellingValue : ""
      ln.practiceAnswer =
        ln.practicePos < ln.practiceQueue.length && saved.practiceAnswer && typeof saved.practiceAnswer === "object"
          ? { ...saved.practiceAnswer }
          : null
      ln.practiceBusy = false
      restored = true
    }
  }
  if (["cards", "practice", "mistakes"].includes(saved.tab)) ln.tab = saved.tab
  return restored
}

function serializeWindowState() {
  const pageEl = $(`.el-pages .page[data-page="${state.currentPage}"]`)
  const goalText = $("#goal-text")
  const activeSettingsTab = $(".el-settings-tab.is-active")?.dataset?.settingsTab || "models"
  return {
    page: state.currentPage,
    historyQuery: state.query,
    historyFilter: state.filter,
    selectedKey: state.selectedKey || null,
    historySelectMode: Boolean(state.historySelectMode),
    historySelected: [...state.historySelected],
    pageScrollTop: Number(pageEl?.scrollTop || 0),
    goalDirty: Boolean(state.goalDirty),
    goalDraft: state.goalDirty && goalText ? String(goalText.value || "") : null,
    dictSelectedId: state.dictUi.selectedId || null,
    learningTab: state.learning.tab || "cards",
    learningSession: serializeLearningSession(),
    settingsTab: activeSettingsTab,
    modelProviderId: state.modelUi.selectedProviderId || null,
    onboardingReplay: onboarding?.isReplay() || false,
    onboardingReturn: onboarding?.returnTarget() || "history",
    onboardingView: onboarding?.currentView() || "step",
  }
}

function applyRestoredUiState(raw) {
  if (!raw || typeof raw !== "object") return null
  if (typeof raw.historyQuery === "string" && raw.historyQuery.length <= 200) {
    state.query = raw.historyQuery
    const input = $("#history-search")
    if (input) input.value = raw.historyQuery
  }
  if (["all", "word", "phrase", "sentence"].includes(raw.historyFilter)) state.filter = raw.historyFilter
  if (typeof raw.selectedKey === "string" && raw.selectedKey) state.selectedKey = raw.selectedKey
  if (raw.historySelectMode) {
    state.historySelectMode = true
    state.historySelected = new Set(
      Array.isArray(raw.historySelected) ? raw.historySelected.filter((key) => typeof key === "string").slice(0, 2000) : [],
    )
  }
  if (raw.goalDirty && typeof raw.goalDraft === "string") state.pendingGoalDraft = raw.goalDraft.slice(0, 1000)
  if (raw.learningSession && typeof raw.learningSession === "object" && !Array.isArray(raw.learningSession)) {
    state.pendingLearningSession = raw.learningSession
  }
  if (typeof raw.dictSelectedId === "string") state.dictUi.selectedId = raw.dictSelectedId
  if (["cards", "practice", "mistakes"].includes(raw.learningTab)) state.learning.tab = raw.learningTab
  if (typeof raw.modelProviderId === "string") state.modelUi.selectedProviderId = raw.modelProviderId
  const page = ["history", "learning", "goal", "dictionary", "pairing", "settings", "onboarding"].includes(raw.page)
    ? raw.page
    : "history"
  return {
    page,
    scrollTop: Math.max(0, Number(raw.pageScrollTop) || 0),
    settingsTab: ["models", "data", "guide", "about"].includes(raw.settingsTab) ? raw.settingsTab : "models",
    onboardingReplay: Boolean(raw.onboardingReplay),
    onboardingReturn: ["history", "settings", "goal"].includes(raw.onboardingReturn) ? raw.onboardingReturn : "history",
    onboardingView: raw.onboardingView === "extension" ? "extension" : "step",
  }
}

function wireWindowStateHandoff() {
  api.onWindowPrepareClose?.(() => {
    api.submitWindowState?.(serializeWindowState())
  })
}

function showPage(page) {
  closeAllContextMenus()
  if (page !== "history" && state.historySelectMode) {
    state.historySelectMode = false
    state.historySelected = new Set()
    state.historyActionStatus = ""
    const bar = $("#history-selection-bar")
    if (bar) bar.hidden = true
    const toggle = $("#history-select-toggle")
    if (toggle) toggle.textContent = "选择"
  }
  if (page !== "dictionary") {
    state.dictUi.selectedId = null
    renderDictionarySelection()
  }
  if (state.currentPage === "pairing" && page !== "pairing") {
    hidePairingToken()
    setStatusText($("#pair-token-status"), "", "")
    setStatusText($("#proxy-action-status"), "", "")
  }
  if (state.currentPage === "settings" && page !== "settings") maskProviderKeyInput()
  if (state.currentPage === "onboarding" && page !== "onboarding") onboarding?.onLeave()
  state.currentPage = page
  document.body.classList.toggle("is-onboarding", page === "onboarding")
  for (const button of $$(".el-nav-item")) {
    button.classList.toggle("is-active", button.dataset.page === page)
  }
  $(".el-settings-link")?.classList.toggle("is-active", page === "settings")
  for (const section of $$(".el-pages .page")) {
    section.classList.toggle("is-active", section.dataset.page === page)
  }
  if (page === "onboarding") onboarding?.onShowPage()
  if (page === "history") {
    refreshHistory({ silent: Boolean(state.historyLoaded && !state.historyError), reason: "page" })
  }
  if (page === "goal") loadGoal(false)
  if (page === "dictionary") loadDictionary(false)
  if (page === "learning") {
    void api.speechWarm?.().catch(() => {})
    openLearning()
  }
  if (page === "pairing") refreshPairing()
  if (page === "settings") {
    refreshLegacyDetect()
    refreshModels()
  }
  onboarding?.onPageChanged(page)
  syncPolling()
}

function openSettingsTab(name) {
  showPage("settings")
  const tab = $(`.el-settings-tab[data-settings-tab="${name}"]`)
  if (tab instanceof HTMLElement) tab.click()
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function syncPolling(delay = POLL_INTERVAL_MS) {
  stopPolling()
  if (!state.bootstrap || document.hidden) return
  const page = state.currentPage
  if (page !== "history" && page !== "pairing") return
  const wait = page === "pairing" ? Math.min(delay, 4000) : delay
  pollTimer = setTimeout(async () => {
    pollTimer = null
    if (!document.hidden) {
      if (state.currentPage === "history") {
        await refreshHistory({ silent: true, reason: "poll" }).catch(() => undefined)
      } else if (state.currentPage === "pairing") {
        await refreshPairing({ withProxy: false }).catch(() => undefined)
      }
    }
    syncPolling(state.currentPage === "pairing" ? 4000 : POLL_INTERVAL_MS)
  }, wait)
}

let pollTimer = null

function formatBackupSize(bytes) {
  const n = Number(bytes || 0)
  if (!Number.isFinite(n) || n <= 0) return "0 KB"
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

function renderBackups() {
  const list = $("#backup-list")
  if (!list) return
  const backups = state.backups || []
  if (backups.length === 0) {
    list.innerHTML = `<div class="el-backup-empty">暂无备份</div>`
    return
  }
  list.innerHTML = backups
    .slice(0, 20)
    .map(
      (entry) => `
      <div class="el-backup-row">
        <div class="el-backup-row-info">
          <b>${escapeHtml(entry.name)}</b>
          <small>${escapeHtml(formatFullTime(entry.modifiedAt))} · ${escapeHtml(formatBackupSize(entry.sizeBytes))}</small>
        </div>
        <button class="btn subtle" type="button" data-restore-backup="${escapeHtml(entry.name)}">恢复</button>
      </div>
    `,
    )
    .join("")
}

async function refreshBackups() {
  try {
    const result = await api.listBackups()
    if (!result?.ok) {
      setStatusText($("#backup-status"), result?.message || "读取备份列表失败。", "error")
      return
    }
    state.backups = Array.isArray(result.backups) ? result.backups : []
    state.backupsLoaded = true
    renderBackups()
  } catch {
    setStatusText($("#backup-status"), "读取备份列表失败。", "error")
  }
}

async function refreshAutoStart() {
  try {
    const result = await api.getAutoStart()
    if (result?.ok) {
      state.autoStart = Boolean(result.enabled)
      const toggle = $("#auto-start-toggle")
      if (toggle) toggle.checked = state.autoStart
    }
  } catch {
    // ignore auto-start read failure
  }
}

async function restoreBackupByName(name) {
  const confirmed = await confirmAction({
    title: "恢复数据库备份？",
    message: `将用备份「${name}」覆盖当前数据库；当前数据会先自动备份，恢复后界面会重新加载。`,
    confirmLabel: "恢复",
    danger: true,
  })
  if (!confirmed) return
  const status = $("#backup-status")
  setStatusText(status, "正在恢复备份…", "")
  try {
    const result = await api.restoreBackup(name)
    if (!result?.ok) {
      const message = result?.message || "恢复备份失败。"
      setStatusText(status, message, "error")
      toast(message)
      return
    }
    try {
      sessionStorage.setItem("el-restored-backup", result.restoredFrom || name)
    } catch {
      // ignore sessionStorage failure
    }
    await api.reloadWindow()
  } catch {
    setStatusText(status, "恢复备份失败，请查看日志。", "error")
    toast("恢复备份失败，请查看日志")
  }
}

function wireEvents() {
  for (const button of $$("button[data-page]")) {
    button.addEventListener("click", () => showPage(button.dataset.page))
  }
  for (const tab of $$(".el-settings-tab")) {
    tab.addEventListener("click", () => {
      const name = tab.dataset.settingsTab
      for (const other of $$(".el-settings-tab")) other.classList.toggle("is-active", other === tab)
      for (const panel of $$(".el-settings-panel")) {
        panel.classList.toggle("is-active", panel.dataset.settingsPanel === name)
      }
      if (name === "models") refreshModels()
      if (name === "data") {
        refreshLegacyDetect()
        refreshBackups()
        refreshAutoStart()
      }
      if (name === "guide") onboarding?.refreshGuide()
      if (name !== "models") maskProviderKeyInput()
    })
  }

  // Goal
  const goalText = $("#goal-text")
  goalText?.addEventListener("input", () => {
    state.goalDirty = true
    updateGoalCount()
    const status = $("#goal-save-status")
    if (status && state.goalLoaded) setStatusText(status, "有未保存的修改，点击“保存目标”后生效。", "")
  })
  $("#goal-save-btn")?.addEventListener("click", saveGoalFromUi)
  for (const suggestion of $$("[data-goal-template]")) {
    suggestion.addEventListener("click", () => {
      const textarea = $("#goal-text")
      if (!textarea) return
      textarea.value = suggestion.dataset.goalTemplate || ""
      state.goalDirty = true
      updateGoalCount()
      setStatusText($("#goal-save-status"), "已填入模板，点击“保存目标”后生效。", "")
      textarea.focus()
    })
  }

  // Dictionary
  $("#dict-choose-path-btn")?.addEventListener("click", () => handleDictionaryAction("choose-path"))
  $("#dict-reset-path-btn")?.addEventListener("click", () => handleDictionaryAction("reset-default-path"))
  $("#dict-grid")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest("[data-open-add-dict]")) {
      openDictAddModal()
      return
    }
    const card = target?.closest(".dict-card[data-dict-id]")
    if (card) {
      state.dictUi.selectedId = card.dataset.dictId || null
      closeDictMenu()
      renderDictionarySelection()
      return
    }
    state.dictUi.selectedId = null
    closeDictMenu()
    renderDictionarySelection()
  })
  $("#dict-grid")?.addEventListener("contextmenu", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const card = target?.closest(".dict-card[data-dict-id]")
    if (!card) {
      closeDictMenu()
      return
    }
    event.preventDefault()
    openDictionaryContextMenu(card, event)
  })
  $("#dictionary-context-menu")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const button = target?.closest("button[data-dict-menu]")
    if (!(button instanceof HTMLButtonElement) || button.disabled) return
    const id = state.dictUi.menu?.id
    const action = button.dataset.dictMenu
    closeDictMenu()
    if (!id) return
    if (action === "primary") void setDictionaryPrimaryCard(id)
    else if (action === "delete") void deleteDictionaryCard(id)
  })
  $("#dict-add-file-btn")?.addEventListener("click", async () => {
    const picked = await api.dictionaryPickFiles()
    if (!picked?.ok) {
      if (!picked?.canceled) setStatusText($("#dict-add-status"), picked?.message || "无法选择词典文件。", "error")
      return
    }
    await addDictionaryPaths(picked.paths || [])
  })
  $("#dict-add-folder-btn")?.addEventListener("click", async () => {
    const picked = await api.dictionaryPickFolder()
    if (!picked?.ok) {
      if (!picked?.canceled) setStatusText($("#dict-add-status"), picked?.message || "无法选择文件夹。", "error")
      return
    }
    const files = picked.paths || []
    if (files.length === 0) {
      setStatusText($("#dict-add-status"), "文件夹中没有找到词典文件。", "error")
      return
    }
    await addDictionaryPaths(files)
  })
  $("#dict-add-close")?.addEventListener("click", closeDictAddModal)
  $("#dict-add-backdrop")?.addEventListener("click", (event) => {
    if (event.target === $("#dict-add-backdrop")) closeDictAddModal()
  })

  // Model settings
  $("#models-refresh-btn")?.addEventListener("click", async () => {
    await refreshModels()
    toast("模型设置已刷新")
  })
  $("#add-provider-btn")?.addEventListener("click", () => {
    maskProviderKeyInput()
    state.modelUi.mode = "add"
    state.modelUi.menuOpen = false
    state.modelUi.paneStatus = ""
    state.modelUi.paneStatusKind = ""
    renderModels()
  })
  $("#default-model-select")?.addEventListener("change", async (event) => {
    const select = event.target
    const value = select.value
    if (!value) return
    const separator = value.indexOf("::")
    if (separator <= 0) return
    const providerId = value.slice(0, separator)
    const modelId = value.slice(separator + 2)
    const result = await api.setDefaultModel({ providerId, modelId })
    if (result?.ok) {
      state.models = result.state
      state.modelsLoaded = true
      renderModels()
      toast("默认模型已更新")
    } else {
      toast(result?.message || "设置默认模型失败")
      await refreshModels()
    }
  })
  $("#provider-list")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const row = target?.closest(".el-provider-row")
    if (!row) return
    const providerId = row.dataset.providerId
    if (!providerId) return
    if (state.modelUi.selectedProviderId === providerId && state.modelUi.mode === "detail") {
      state.modelUi.menuOpen = false
      renderProviderPane()
      return
    }
    maskProviderKeyInput()
    resetModelUiForProvider(providerId, "detail")
    renderModels()
  })
  $("#provider-pane")?.addEventListener("click", (event) => {
    handleModelPaneClick(event).catch((error) => toast(error instanceof Error ? error.message : "操作失败"))
  })
  $("#provider-pane")?.addEventListener("change", (event) => {
    handleModelPaneChange(event).catch((error) => toast(error instanceof Error ? error.message : "保存失败"))
  })
  $("#provider-pane")?.addEventListener("input", handleModelPaneInput)
  $("#provider-pane")?.addEventListener("focusout", handleModelPaneFocusOut)
  $("#provider-pane")?.addEventListener("focusin", handleModelPaneFocusIn)

  // Confirm modal
  $("#confirm-ok")?.addEventListener("click", () => finishConfirm(true))
  $("#confirm-cancel")?.addEventListener("click", () => finishConfirm(false))
  $("#confirm-backdrop")?.addEventListener("click", (event) => {
    if (event.target === $("#confirm-backdrop")) finishConfirm(false)
  })
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.confirmResolver) {
      event.preventDefault()
      finishConfirm(false)
      return
    }
    if (event.key === "Escape" && (state.historyMenu || state.dictUi.menu)) {
      event.preventDefault()
      closeAllContextMenus()
      return
    }
    const dictBackdrop = $("#dict-add-backdrop")
    if (event.key === "Escape" && dictBackdrop && !dictBackdrop.hidden) {
      event.preventDefault()
      closeDictAddModal()
    }
  })
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (state.historyMenu && !target?.closest("#history-context-menu")) closeHistoryMenu()
    if (state.dictUi.menu && !target?.closest("#dictionary-context-menu")) closeDictMenu()
  })
  document.addEventListener("contextmenu", (event) => {
    if (event.defaultPrevented) return
    closeAllContextMenus()
  })

  const searchInput = $("#history-search")
  searchInput?.addEventListener("input", () => {
    state.query = searchInput.value
    if (state.searchTimer) clearTimeout(state.searchTimer)
    state.searchTimer = setTimeout(() => {
      state.searchTimer = null
      refreshHistory({ silent: false, reason: "search" })
    }, SEARCH_DEBOUNCE_MS)
  })
  searchInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault()
      if (state.searchTimer) {
        clearTimeout(state.searchTimer)
        state.searchTimer = null
      }
      refreshHistory({ silent: false, reason: "search-enter" })
    } else if (event.key === "Escape" && searchInput.value) {
      event.preventDefault()
      searchInput.value = ""
      state.query = ""
      if (state.searchTimer) {
        clearTimeout(state.searchTimer)
        state.searchTimer = null
      }
      refreshHistory({ silent: false, reason: "search-escape" })
    }
  })
  $("#history-chips")?.addEventListener("click", (event) => {
    const chip = event.target.closest?.(".chip[data-filter]")
    if (!chip) return
    const filter = chip.dataset.filter
    if (!["all", "word", "phrase", "sentence"].includes(filter) || filter === state.filter) return
    state.filter = filter
    for (const other of $$(".chip[data-filter]", $("#history-chips"))) {
      const active = other === chip
      other.classList.toggle("is-active", active)
      other.setAttribute("aria-pressed", active ? "true" : "false")
    }
    refreshHistory({ silent: false, reason: "filter" })
  })
  $("#history-select-toggle")?.addEventListener("click", () => {
    setHistorySelectMode(!state.historySelectMode)
  })
  $("#history-selection-bar")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (target.closest("#history-select-all-btn")) toggleHistorySelectAll()
    else if (target.closest("#history-make-cards-btn")) void makeSelectedHistoryCards()
    else if (target.closest("#history-delete-selected-btn")) void confirmAndDeleteHistory([...state.historySelected])
    else if (target.closest("#history-select-done-btn")) setHistorySelectMode(false)
  })
  $("#history-list")?.addEventListener("contextmenu", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const row = target?.closest(".history-row")
    event.preventDefault()
    if (!row || (row.dataset.entryType !== "word" && row.dataset.entryType !== "phrase")) {
      closeHistoryMenu()
      return
    }
    openHistoryContextMenu(row, event)
  })
  $("#history-context-menu")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const button = target?.closest("button[data-history-menu]")
    if (!button) return
    const menu = state.historyMenu
    const action = button.dataset.historyMenu
    closeHistoryMenu()
    if (!menu?.key) return
    if (action === "make-card") void runMakeCards([menu.key])
    else if (action === "delete") void confirmAndDeleteHistory([menu.key])
  })
  $("#history-list")?.addEventListener("click", (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const row = target.closest(".history-row")
    if (row) {
      if (state.historySelectMode) {
        toggleHistorySelected(row.dataset.entryKey)
        return
      }
      selectHistoryItem(row.dataset.entryKey, row.dataset.eventId)
      return
    }
    if (target.closest("#history-import-btn")) {
      runLegacyImport("history")
      return
    }
    if (target.closest("#history-clear-btn")) {
      resetHistoryFilters()
      return
    }
    if (target.closest("#history-retry-btn")) {
      refreshHistory({ silent: false, reason: "retry" })
    }
  })
  $("#history-detail")?.addEventListener("click", (event) => {
    const target = event.target
    if (target instanceof Element && target.closest("#detail-retry-btn")) {
      selectHistoryItem(state.selectedKey, state.selectedEventId)
    }
  })

  $("#pair-refresh-btn")?.addEventListener("click", async () => {
    setStatusText($("#proxy-action-status"), "", "")
    await refreshPairing()
    toast("已重新检测桥接与代理状态")
  })
  $("#proxy-fix-btn")?.addEventListener("click", async () => {
    if (state.proxyBusy) return
    state.proxyBusy = true
    renderProxy({ ok: true, status: state.proxy })
    const statusEl = $("#proxy-action-status")
    setStatusText(statusEl, "正在处理…", "")
    try {
      const result = await api.proxyEnsureLoopbackBypass()
      state.proxyBusy = false
      const nextStatus = result?.status || state.proxy
      renderProxy({ ok: result?.ok !== false, status: nextStatus })
      const message = result?.ok
        ? result.changed ? "已加入系统代理直连名单。" : "本机直连已就绪。"
        : result?.message || "修改失败。"
      setStatusText(statusEl, message, result?.ok ? "ok" : "error")
      toast(message)
    } catch (error) {
      state.proxyBusy = false
      renderProxy({ ok: true, status: state.proxy })
      const message = "修改系统代理设置失败，请手动把 127.0.0.1 与 localhost 加入代理直连列表。"
      setStatusText(statusEl, message, "error")
      toast(message)
    }
  })
  $("#pair-token-toggle")?.addEventListener("click", async () => {
    if (!state.pairing?.tokenAvailable) {
      toast("桥接尚未启动，暂时没有 Token")
      return
    }
    if (state.tokenVisible) {
      hidePairingToken()
      return
    }
    const token = await api.pairingRevealToken()
    if (!token) {
      toast("无法读取 Token")
      return
    }
    state.revealedToken = token
    state.tokenVisible = true
    const code = $("#pair-token")
    if (code) code.textContent = token
    $("#pair-token-toggle")?.setAttribute("aria-label", "隐藏 Token")
  })
  $("#pair-token-copy")?.addEventListener("click", async () => {
    const response = await api.pairingCopyToken()
    if (response?.ok) toast("Token 已复制到剪贴板")
    else toast(response?.message || "复制失败")
  })
  $("#pair-url-copy")?.addEventListener("click", async () => {
    const url = state.pairing?.url
    if (!url) {
      toast("桥接尚未启动")
      return
    }
    const response = await api.copyText(url)
    if (response?.ok) toast("Bridge URL 已复制到剪贴板")
    else toast(response?.message || "复制失败")
  })
  $("#pair-token-rotate")?.addEventListener("click", async () => {
    if (state.tokenRotating) return
    if (!state.pairing?.tokenAvailable || !state.pairing?.running) {
      toast("桥接尚未启动，无法重新生成 Token")
      return
    }
    const confirmed = await confirmAction({
      title: "重新生成 Token？",
      message: "旧 Token 会立即失效，当前已配对的浏览器扩展需要到扩展选项页填入新 Token，再点击“保存并测试连接”。",
      confirmLabel: "重新生成",
      danger: true,
    })
    if (!confirmed) return
    state.tokenRotating = true
    const statusEl = $("#pair-token-status")
    setStatusText(statusEl, "正在重新生成…", "")
    renderPairing(state.pairing)
    try {
      const result = await api.pairingRotateToken()
      state.tokenRotating = false
      if (result?.ok) {
        hidePairingToken()
        await refreshPairing()
        setStatusText(statusEl, "已生成新 Token，请在扩展选项页重新填入。", "ok")
        toast("Token 已重新生成")
      } else {
        renderPairing(state.pairing)
        setStatusText(statusEl, result?.message || "重新生成 Token 失败", "error")
        toast(result?.message || "重新生成 Token 失败")
      }
    } catch {
      state.tokenRotating = false
      renderPairing(state.pairing)
      setStatusText(statusEl, "重新生成 Token 失败，请查看日志。", "error")
      toast("重新生成 Token 失败")
    }
  })
  $("#open-data-btn")?.addEventListener("click", async () => {
    const response = await api.openDataFolder()
    if (!response?.ok) toast(response?.message || "无法打开数据文件夹")
  })
  $("#backup-db-btn")?.addEventListener("click", async () => {
    const button = $("#backup-db-btn")
    if (button) button.disabled = true
    const result = await api.backupDatabase()
    if (button) button.disabled = false
    if (result?.ok) {
      const name = String(result.path || "").split(/[\\/]/).pop()
      setStatusText($("#backup-status"), `数据库已备份：${name}`, "ok")
      toast("数据库备份完成")
      await refreshBackups()
    } else {
      setStatusText($("#backup-status"), result?.message || "备份失败", "error")
      toast(result?.message || "备份失败")
    }
  })
  $("#backup-list")?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null
    const button = target?.closest("[data-restore-backup]")
    if (!button) return
    const name = button.dataset.restoreBackup || ""
    if (name) void restoreBackupByName(name)
  })
  $("#auto-start-toggle")?.addEventListener("change", async (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement)) return
    input.disabled = true
    try {
      const result = await api.setAutoStart(input.checked)
      if (result?.ok) {
        state.autoStart = Boolean(result.enabled)
        input.checked = state.autoStart
        toast(state.autoStart ? "已开启开机自动启动" : "已关闭开机自动启动")
      } else {
        input.checked = state.autoStart
        toast(result?.message || "设置开机自动启动失败")
      }
    } catch {
      input.checked = state.autoStart
      toast("设置开机自动启动失败")
    } finally {
      input.disabled = false
    }
  })
  $("#import-legacy-btn")?.addEventListener("click", () => runLegacyImport("settings"))

  window.addEventListener("focus", () => {
    if (state.currentPage === "history") {
      refreshHistory({ silent: Boolean(state.historyLoaded && !state.historyError), reason: "focus" })
    } else if (state.currentPage === "pairing") {
      refreshPairing()
    }
  })
  window.addEventListener("blur", () => {
    if (state.tokenVisible) hidePairingToken()
    maskProviderKeyInput()
  })
}

function initAutoHideScrollbars() {
  const timers = new WeakMap()
  const hideDelay = 650
  const activate = (target) => {
    let el = target
    if (el === document || el === document.documentElement || el === document.body) el = document.documentElement
    if (!(el instanceof HTMLElement)) return
    el.classList.add("is-scrolling")
    const previous = timers.get(el)
    if (previous) clearTimeout(previous)
    timers.set(
      el,
      setTimeout(() => {
        el.classList.remove("is-scrolling")
        timers.delete(el)
      }, hideDelay),
    )
  }
  document.addEventListener(
    "scroll",
    (event) => {
      activate(event.target)
    },
    true,
  )
}

/* ---------------- M6: Learning (Cards / Practice / Mistakes) ---------------- */

const LN_NO_HISTORY_MESSAGE =
  "No cards today — too busy for English lately? Look up a few words while reading, then come back."
const LN_SPEAKER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2l4.3 3.5V6L7.2 9.5z"/><path d="M15 9a4.2 4.2 0 0 1 0 6"/><path d="M17.8 6.6a7.6 7.6 0 0 1 0 10.8"/></svg>'
const LN_RATINGS = [
  { key: "again", label: "Again", hint: "Forgot", className: "again" },
  { key: "hard", label: "Hard", hint: "Struggled", className: "hard" },
  { key: "good", label: "Good", hint: "Remembered", className: "good" },
  { key: "easy", label: "Easy", hint: "Easy", className: "easy" },
]

function lnCardById(id) {
  return state.learning.snapshot?.cards?.find((card) => card.id === id) || null
}

function lnCurrentCardEntry() {
  return state.learning.cardQueue[0] || null
}

function lnCurrentQuestion() {
  const ln = state.learning
  return ln.practiceQueue[ln.practicePos] || null
}

function applyLearningSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return
  const ln = state.learning
  const previousCards = ln.snapshot?.cards || []
  const previousIds = new Set(previousCards.map((card) => card.id))
  const hasNewCards =
    Boolean(ln.snapshot) && (snapshot.cards || []).some((card) => !previousIds.has(card.id))
  if (ln.sessionDay && snapshot.today && snapshot.today !== ln.sessionDay) {
    ln.cardSessionReady = false
    ln.cardQueue = []
    ln.cardTotal = 0
    ln.cardReviewed = new Set()
    ln.practiceBuilt = false
    ln.practiceQueue = []
    ln.practicePos = 0
    ln.practiceAnswer = null
    ln.practiceDone = 0
    ln.practiceCorrect = 0
    ln.spellingValue = ""
    ln.flipped = false
    ln.emptyReason = ""
    ln.error = ""
    ln.errorCode = ""
  } else if (hasNewCards && ln.practiceBuilt) {
    // Manual cards (or newly generated cards) joined today's pool; rebuild Practice on next open.
    ln.practiceBuilt = false
    ln.practiceQueue = []
    ln.practicePos = 0
    ln.practiceAnswer = null
    ln.practiceDone = 0
    ln.practiceCorrect = 0
    ln.practiceBusy = false
    ln.spellingValue = ""
  }
  ln.sessionDay = snapshot.today || ln.sessionDay
  ln.snapshot = snapshot
  ln.loaded = true
  if (hasNewCards && ln.cardSessionReady) lnAppendNewDueCards()
}

function lnSkillDue(skill, nowMs) {
  if (!skill || skill.state === "mastered") return false
  if (skill.state === "new") return true
  const due = Date.parse(skill.dueAt)
  return Number.isNaN(due) ? true : due <= nowMs
}

function lnDueCards(snapshot) {
  if (!snapshot) return []
  const nowMs = Date.parse(snapshot.now) || Date.now()
  const dailyCap = snapshot.limits?.dailyCap ?? 50
  const remaining = Math.max(0, dailyCap - (Number(snapshot.reviewedToday) || 0))
  const due = (snapshot.cards || []).filter((card) => lnSkillDue(card.skills?.recognition, nowMs))
  due.sort((a, b) => {
    const sa = a.skills?.recognition
    const sb = b.skills?.recognition
    const aNew = sa?.state === "new" ? 1 : 0
    const bNew = sb?.state === "new" ? 1 : 0
    if (aNew !== bNew) return aNew - bNew
    if (!aNew) {
      const dueDiff = (Date.parse(sa?.dueAt) || 0) - (Date.parse(sb?.dueAt) || 0)
      if (dueDiff) return dueDiff
    }
    const weightDiff = Number(sb?.wrongWeight || 0) - Number(sa?.wrongWeight || 0)
    if (weightDiff) return weightDiff
    return String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
  })
  return due.slice(0, remaining)
}

function buildCardSession() {
  const ln = state.learning
  ln.cardQueue = lnDueCards(ln.snapshot).map((card) => ({ cardId: card.id, relearn: false }))
  ln.cardTotal = ln.cardQueue.length
  ln.cardReviewed = new Set()
  ln.cardSessionReady = true
  ln.flipped = false
  ln.cardBusy = false
  ln.cardAskedAt = Date.now()
}

function lnAppendNewDueCards() {
  const ln = state.learning
  const inQueue = new Set(ln.cardQueue.map((entry) => entry.cardId))
  const reviewed = ln.cardReviewed
  let added = 0
  for (const card of lnDueCards(ln.snapshot)) {
    if (inQueue.has(card.id) || reviewed.has(card.id)) continue
    ln.cardQueue.push({ cardId: card.id, relearn: false })
    ln.cardTotal += 1
    inQueue.add(card.id)
    added += 1
  }
  return added
}

function lnMeaning(card) {
  const sense = card.senses?.find((item) => item && Array.isArray(item.definitions) && item.definitions.some(Boolean))
  if (!sense) return card.word
  const defs = sense.definitions.filter(Boolean).slice(0, 2).join("；")
  return `${sense.partOfSpeech ? `${sense.partOfSpeech} ` : ""}${defs}`.trim() || card.word
}

function lnSpellClue(card) {
  const sense = card.senses?.find((item) => item && Array.isArray(item.definitions) && item.definitions.some(Boolean))
  if (sense) {
    return {
      pos: sense.partOfSpeech || "",
      defs: sense.definitions.filter(Boolean).slice(0, 2),
    }
  }
  const example = card.examples?.find((item) => item && (item.zh || item.en))
  if (example?.zh) return { pos: "", defs: [example.zh] }
  return { pos: "", defs: ["Spell the word"] }
}

function lnBuildChoiceOptions(card, cards) {
  const correctText = lnMeaning(card)
  const pool = []
  const push = (text) => {
    const value = String(text || "").trim()
    if (!value || value === correctText || pool.includes(value)) return
    pool.push(value)
  }
  for (const other of cards) {
    if (!other || other.id === card.id) continue
    push(lnMeaning(other))
  }
  if (pool.length < 3) {
    for (const other of cards) {
      if (!other || other.id === card.id) continue
      for (const sense of other.senses || []) {
        for (const def of sense?.definitions || []) {
          push(`${sense.partOfSpeech ? `${sense.partOfSpeech} ` : ""}${def}`)
        }
      }
    }
  }
  if (pool.length < 3) {
    for (const sense of card.senses || []) {
      const defs = (sense?.definitions || []).filter(Boolean)
      for (let i = 1; i < defs.length; i += 1) {
        push(`${sense.partOfSpeech ? `${sense.partOfSpeech} ` : ""}${defs[i]}`)
      }
    }
  }
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  const options = [correctText, ...pool.slice(0, 3)]
  for (let i = options.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[options[i], options[j]] = [options[j], options[i]]
  }
  return { options, correctIndex: options.indexOf(correctText) }
}

function lnFallbackPracticePlan(snapshot) {
  const cards = snapshot.cards || []
  const nowMs = Date.parse(snapshot.now) || Date.now()
  const activeRecognition = (card) => Boolean(card.skills?.recognition && card.skills.recognition.state !== "mastered")
  const activeSpelling = (card) => Boolean(card.skills?.spelling && card.skills.spelling.state !== "mastered")
  const pool = cards
    .filter((card) => {
      if (!activeRecognition(card) && !activeSpelling(card)) return false
      if (card.day === snapshot.today) return true
      const active = [card.skills?.recognition, card.skills?.spelling].filter((skill) => skill && skill.state !== "mastered")
      return active.some((skill) => lnSkillDue(skill, nowMs) || Number(skill.wrongWeight || 0) > 0)
    })
    .sort((a, b) => {
      const weight = (card) => Math.max(Number(card.skills?.recognition?.wrongWeight || 0), Number(card.skills?.spelling?.wrongWeight || 0))
      const weightDiff = weight(b) - weight(a)
      if (weightDiff) return weightDiff
      const due = (card) =>
        Math.min(
          ...[card.skills?.recognition, card.skills?.spelling]
            .filter((skill) => skill && skill.state !== "mastered")
            .map((skill) => (skill.state === "new" ? 0 : Date.parse(skill.dueAt) || 0)),
        )
      const dueDiff = due(a) - due(b)
      if (dueDiff) return dueDiff
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
    })
  const choiceCap = snapshot.limits?.practiceChoiceCap ?? 50
  const spellingCap = snapshot.limits?.practiceSpellingCap ?? 50
  return {
    choiceCardIds: pool.filter(activeRecognition).slice(0, choiceCap).map((card) => card.id),
    spellingCardIds: pool.filter(activeSpelling).slice(0, spellingCap).map((card) => card.id),
  }
}

function buildPracticeSession() {
  const ln = state.learning
  ln.practiceQueue = []
  ln.practicePos = 0
  ln.practiceAnswer = null
  ln.practiceTotal = 0
  ln.practiceDone = 0
  ln.practiceCorrect = 0
  ln.practiceBusy = false
  ln.practiceBuilt = true
  ln.spellingValue = ""
  ln.practiceAskedAt = Date.now()
  const snapshot = ln.snapshot
  if (!snapshot) return
  const cards = snapshot.cards || []
  const plan =
    snapshot.practicePlan && Array.isArray(snapshot.practicePlan.choiceCardIds) && Array.isArray(snapshot.practicePlan.spellingCardIds)
      ? snapshot.practicePlan
      : lnFallbackPracticePlan(snapshot)
  // Phase 1: every choice question first.
  for (const cardId of plan.choiceCardIds) {
    const card = lnCardById(cardId)
    if (!card) continue
    const recognition = card.skills?.recognition
    if (!recognition || recognition.state === "mastered") continue
    const built = lnBuildChoiceOptions(card, cards)
    ln.practiceQueue.push({
      qid: `q-${card.id}-recognition`,
      cardId: card.id,
      phase: "choice",
      skill: "recognition",
      kind: "choice",
      priority: false,
      options: built.options,
      correctIndex: built.correctIndex,
      correctText: built.options[built.correctIndex],
      weight: Number(recognition.wrongWeight || 0),
    })
  }
  // Phase 2: every spelling question after all choice questions.
  for (const cardId of plan.spellingCardIds) {
    const card = lnCardById(cardId)
    if (!card) continue
    const spelling = card.skills?.spelling
    if (!spelling || spelling.state === "mastered") continue
    ln.practiceQueue.push({
      qid: `q-${card.id}-spelling`,
      cardId: card.id,
      phase: "spelling",
      skill: "spelling",
      kind: "spelling",
      priority: false,
      answer: card.word,
      weight: Number(spelling.wrongWeight || 0),
    })
  }
  ln.practiceTotal = ln.practiceQueue.length
}

function lnInsertPracticeRetry(question) {
  const ln = state.learning
  const retry = { ...question, priority: true, qid: `${question.qid}-retry` }
  let phaseEnd = ln.practiceQueue.length
  for (let i = ln.practicePos + 1; i < ln.practiceQueue.length; i += 1) {
    if (ln.practiceQueue[i].kind !== question.kind) {
      phaseEnd = i
      break
    }
  }
  const insertAt = Math.min(phaseEnd, ln.practicePos + 3)
  ln.practiceQueue.splice(insertAt, 0, retry)
}

function lnEmptyHtml({ glyph = "Aa", title, text = "", actions = "" }) {
  return `
    <div class="el-ln-empty">
      <span class="empty-glyph">${escapeHtml(glyph)}</span>
      <h3>${escapeHtml(title)}</h3>
      ${text ? `<p>${escapeHtml(text)}</p>` : ""}
      ${actions ? `<div class="end-actions">${actions}</div>` : ""}
    </div>
  `
}

function lnSpeakButtonHtml(word) {
  return `<button class="v2-speak-btn" type="button" data-ln-action="speak" data-word="${escapeHtml(word)}" aria-label="Play pronunciation" title="Play pronunciation">${LN_SPEAKER_ICON}</button>`
}

function lnIpaHtml(card) {
  const parts = []
  if (card.ipaUk) parts.push(`<span>UK ${escapeHtml(card.ipaUk)}</span>`)
  if (card.ipaUs) parts.push(`<span>US ${escapeHtml(card.ipaUs)}</span>`)
  return parts.length ? `<div class="v2-ipa">${parts.join("<i>·</i>")}</div>` : ""
}

function lnCardFrontHtml(card) {
  const type = card.type === "phrase" ? "phrase" : "word"
  const ipa = lnIpaHtml(card)
  return `
    <div class="flip-face flip-front">
      <div class="v2-card-top"><span class="pill primary">${escapeHtml(type)}</span></div>
      <div class="v2-card-center">
        <h2 class="v2-word${type === "phrase" ? " is-phrase" : ""}">${escapeHtml(card.word)}</h2>
        <div class="v2-ipa-row">
          ${ipa}
          ${lnSpeakButtonHtml(card.word)}
        </div>
      </div>
      <div class="v2-card-bottom"><span class="v2-flip-mark">—— Click to flip</span></div>
    </div>
  `
}

function lnCardBackHtml(card) {
  const type = card.type === "phrase" ? "phrase" : "word"
  const senses = (card.senses || []).filter(
    (sense) => sense && Array.isArray(sense.definitions) && sense.definitions.some((def) => String(def || "").trim()),
  )
  const sensesHtml = senses.length
    ? `<div class="v2-senses">${senses
        .map(
          (sense) =>
            `<div class="v2-sense"><span class="v2-pos">${escapeHtml(sense.partOfSpeech || "")}</span><div>${sense.definitions
              .filter(Boolean)
              .map((definition) => `<p>${escapeHtml(definition)}</p>`)
              .join("")}</div></div>`,
        )
        .join("")}</div>`
    : ""
  const examples = (card.examples || []).filter((example) => example && example.en).slice(0, 2)
  const examplesHtml = examples
    .map(
      (example) =>
        `<div class="v2-example"><p class="en">${escapeHtml(example.en)}</p>${example.zh ? `<p class="zh">${escapeHtml(example.zh)}</p>` : ""}</div>`,
    )
    .join("")
  const sourceHtml = card.sourceLabel ? `<div class="v2-source">${escapeHtml(card.sourceLabel)}</div>` : ""
  return `
    <div class="flip-face flip-back">
      <div class="v2-card-top"><span class="pill primary">${escapeHtml(type)}</span></div>
      <div class="v2-back-body">
        <div class="v2-back-head">
          <h2 class="v2-word-back">${escapeHtml(card.word)}</h2>
          ${lnSpeakButtonHtml(card.word)}
        </div>
        ${sensesHtml}
        ${examplesHtml}
        ${sourceHtml}
      </div>
    </div>
  `
}

function lnRenderCards() {
  const ln = state.learning
  const entry = lnCurrentCardEntry()
  if (!entry) {
    if (ln.cardTotal === 0) {
      return `
        <div class="session-end">
          <span class="end-glyph">✓</span>
          <h2>All caught up</h2>
          <div class="end-actions">
            <button class="btn primary" type="button" data-ln-action="go-practice">Open Practice</button>
            ${ln.snapshot?.mistakes?.length ? '<button class="btn ghost" type="button" data-ln-action="go-mistakes">Open Mistakes</button>' : ""}
          </div>
        </div>
      `
    }
    return `
      <div class="session-end">
        <span class="end-glyph">✓</span>
        <h2>Cards done</h2>
        <div class="end-actions">
          <button class="btn primary" type="button" data-ln-action="go-practice">Open Practice</button>
          <button class="btn ghost" type="button" data-ln-action="go-mistakes">Open Mistakes</button>
        </div>
      </div>
    `
  }
  const card = lnCardById(entry.cardId)
  if (!card) {
    return lnEmptyHtml({ glyph: "Aa", title: "All caught up" })
  }
  const disabled = ln.cardBusy ? " disabled" : ""
  const flipped = Boolean(ln.flipped)
  const ratingButtons = LN_RATINGS.map(
    (rating) => `
      <button class="rate-card ${rating.className}" type="button" data-ln-action="rate" data-rating="${rating.key}"${disabled}>
        <span class="rate-top"><b>${rating.label}</b><em>${rating.key === "again" ? "1" : rating.key === "hard" ? "2" : rating.key === "good" ? "3" : "4"}</em></span>
        <small>${rating.hint}</small>
      </button>
    `,
  ).join("")
  return `
    <article class="flip-card${flipped ? " is-flipped" : ""}" data-ln-action="flip" tabindex="0" role="button" aria-label="${flipped ? "Flip back to the front" : "Flip to reveal the meaning"}">
      <div class="flip-inner">
        ${lnCardFrontHtml(card)}
        ${lnCardBackHtml(card)}
      </div>
    </article>
    <div class="v2-rating-wrap">
      <div class="v2-ratings" role="group" aria-label="Rate your recall">${ratingButtons}</div>
      <div class="v2-minor-actions">
        <button type="button" data-ln-action="too-easy"${disabled}>Too easy</button><span>·</span><button type="button" data-ln-action="skip"${disabled}>Skip</button>
      </div>
    </div>
  `
}

function lnSpellBoxesHtml(question) {
  const ln = state.learning
  const answer = String(question.answer || "")
  const value = String(ln.spellingValue || "")
  const judged = Boolean(ln.practiceAnswer)
  let html = ""
  for (let i = 0; i < answer.length; i += 1) {
    const expected = answer[i]
    const char = value[i] || ""
    let cls = "spell-box"
    if (char) cls += char.toLowerCase() === expected.toLowerCase() ? " is-correct" : " is-wrong"
    else if (!judged && i === value.length) cls += " is-current"
    html += `<span class="${cls}">${escapeHtml(char)}</span>`
  }
  return html
}

function lnPracticeFeedback(question, answer) {
  const correctAnswer = question.kind === "choice" ? question.options[question.correctIndex] : question.answer
  const nextBtn = '<div class="next-row"><button class="btn primary" type="button" data-ln-action="next-question">Next question</button></div>'
  if (answer.correct) {
    return `
      <div class="feedback is-correct">
        <b>Correct</b>
        ${question.priority ? '<span class="feedback-detail">Priority retry cleared.</span>' : ""}
      </div>
      ${nextBtn}
    `
  }
  return `
    <div class="feedback is-wrong">
      <b>Not quite</b>
      <span class="feedback-detail">${answer.reveal ? "Answer shown. " : ""}Correct answer: ${escapeHtml(correctAnswer)} · Added to Mistakes</span>
    </div>
    ${nextBtn}
  `
}

function lnRenderPractice() {
  const ln = state.learning
  const question = lnCurrentQuestion()
  if (!question) {
    if (ln.practiceQueue.length === 0) {
      const snapshot = ln.snapshot
      let title = "No questions yet"
      let text = ""
      if (!snapshot?.cards?.length) {
        title = "No cards to practice"
      } else {
        title = "No questions due"
      }
      return lnEmptyHtml({
        glyph: "Aa",
        title,
        text,
        actions: '<button class="btn ghost" type="button" data-ln-action="go-cards">Back to Cards</button>',
      })
    }
    return `
      <div class="session-end">
        <span class="end-glyph">✓</span>
        <h2>Practice complete</h2>
        <p class="v2-end-score">${ln.practiceCorrect} / ${ln.practiceDone} correct</p>
        <div class="end-actions">
          <button class="btn primary" type="button" data-ln-action="go-cards">Back to Cards</button>
          <button class="btn ghost" type="button" data-ln-action="go-mistakes">Open Mistakes</button>
          <button class="btn ghost" type="button" data-ln-action="restart-practice">Practice again</button>
        </div>
      </div>
    `
  }
  const card = lnCardById(question.cardId)
  if (!card) {
    return lnEmptyHtml({ glyph: "Aa", title: "No questions due" })
  }
  const answer = ln.practiceAnswer
  const answered = Boolean(answer)
  const kindLabel = question.kind === "choice" ? "Choice" : "Spelling"
  const meta = `
    <div class="question-meta">
      <span><b>${kindLabel}${question.priority ? " · Priority retry" : ""}</b></span>
    </div>
  `
  if (question.kind === "choice") {
    const optionsHtml = question.options
      .map((option, index) => {
        let cls = "choice-btn"
        if (answered) {
          if (index === question.correctIndex) cls += " is-correct"
          else if (index === answer.selected) cls += " is-wrong"
          else cls += " is-muted"
        }
        return `<button class="${cls}" type="button" data-ln-action="choose" data-option="${index}"${answered ? " disabled" : ""}>
          <span class="choice-key">${index + 1}</span><span>${escapeHtml(option)}</span>
        </button>`
      })
      .join("")
    const ipa = card.ipaUk || card.ipaUs || ""
    return `
      <article class="practice-card">
        ${meta}
        <h2 class="question-prompt">Choose the closest meaning</h2>
        <div class="question-word">
          <strong>${escapeHtml(card.word)}</strong>
          ${ipa ? `<span>${escapeHtml(ipa)}</span>` : ""}
          ${lnSpeakButtonHtml(card.word)}
        </div>
        <div class="choice-grid">${optionsHtml}</div>
        ${answered ? lnPracticeFeedback(question, answer) : ""}
      </article>
    `
  }
  const clue = lnSpellClue(card)
  return `
    <article class="practice-card">
      ${meta}
      <h2 class="question-prompt">Write the English word</h2>
      <div class="spelling-prompt">
        ${clue.pos ? `<span class="v2-pos">${escapeHtml(clue.pos)}</span>` : ""}
        ${clue.defs.map((definition) => `<p>${escapeHtml(definition)}</p>`).join("")}
      </div>
      <div class="spelling-area" id="spelling-area" role="group" aria-label="Type the English word">
        ${lnSpellBoxesHtml(question)}
        <input class="spell-real-input" id="spell-input" type="text" value="${escapeHtml(ln.spellingValue)}" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Spell the word"${answered ? " disabled" : ""} />
      </div>
      ${
        answered
          ? lnPracticeFeedback(question, answer)
          : `<div class="spelling-actions">
              <button class="btn subtle" type="button" data-ln-action="spell-hint">Hint</button>
              <button class="btn subtle" type="button" data-ln-action="spell-reveal">Show answer</button>
              <span class="spelling-hint">${String(question.answer || "").length} letters</span>
            </div>`
      }
    </article>
  `
}

function lnRenderMistakes() {
  const ln = state.learning
  const mistakes = ln.snapshot?.mistakes || []
  const head = (withClear) => `
    <div class="mistakes-head">
      <h2>Mistakes <span class="el-ln-count is-warn">${mistakes.length}</span></h2>
      ${withClear ? '<button class="btn subtle" type="button" data-ln-action="clear-mistakes">Clear all</button>' : ""}
    </div>
  `
  if (mistakes.length === 0) {
    return `
      ${head(false)}
      <div class="el-ln-empty">
        <span class="empty-glyph">✓</span>
        <h3>No mistakes</h3>
        <div class="end-actions"><button class="btn primary" type="button" data-ln-action="go-practice">Open Practice</button></div>
      </div>
    `
  }
  const now = Date.now()
  const cards = mistakes
    .map((item) => {
      const stamp = Date.parse(item.updatedAt || item.createdAt || "")
      const fresh = !Number.isNaN(stamp) && now - stamp >= 0 && now - stamp < 120000
      const when = fresh ? "Just now" : formatTime(item.updatedAt || item.createdAt)
      const multiplier = Number((1 + Math.max(0, Number(item.weight) || 0)).toFixed(2))
      return `
        <article class="mistake-card${fresh ? " is-new" : ""}">
          <div class="mistake-word">
            <strong>${escapeHtml(item.word)}</strong>
            <small>${escapeHtml(item.kind)} · ${escapeHtml(when)}</small>
          </div>
          <div class="mistake-answer is-wrong"><span>Your answer</span><b>${escapeHtml(item.yourAnswer)}</b></div>
          <div class="mistake-answer is-right"><span>Correct answer</span><b>${escapeHtml(item.correctAnswer)}</b></div>
          <div class="mistake-side">
            <span class="pill danger">Priority ×${multiplier}</span>
            <button class="btn subtle" type="button" data-ln-action="mark-mastered" data-mistake-id="${escapeHtml(item.id)}">Mark mastered</button>
          </div>
        </article>
      `
    })
    .join("")
  return `${head(true)}<div class="mistake-list">${cards}</div>`
}

function renderLearningTabs() {
  const tabs = $("#learning-tabs")
  if (!tabs) return
  const ln = state.learning
  const cardCount = ln.cardSessionReady ? ln.cardQueue.length : 0
  const plannedPracticeCount =
    (ln.snapshot?.practicePlan?.choiceCardIds?.length || 0) + (ln.snapshot?.practicePlan?.spellingCardIds?.length || 0)
  const practiceCount = ln.practiceBuilt
    ? Math.max(0, ln.practiceQueue.length - ln.practicePos)
    : plannedPracticeCount
  const mistakeCount = ln.snapshot?.mistakes?.length || 0
  const tabButton = (id, label, count, warn) => `
    <button class="el-ln-tab${ln.tab === id ? " is-active" : ""}" type="button" role="tab" aria-selected="${ln.tab === id}" data-ln-action="tab" data-tab="${id}">
      ${label}<span class="el-ln-count${warn ? " is-warn" : ""}">${count}</span>
    </button>
  `
  tabs.innerHTML =
    tabButton("cards", "Cards", cardCount, false) +
    tabButton("practice", "Practice", practiceCount, false) +
    tabButton("mistakes", "Mistakes", mistakeCount, mistakeCount > 0)
}

function renderLearningView() {
  const view = $("#learning-view")
  if (!view) return
  const ln = state.learning
  if ((!ln.snapshot && ln.loading) || (ln.generating && !ln.snapshot?.cards?.length)) {
    view.innerHTML = lnEmptyHtml({ glyph: "…", title: "Building today's cards…" })
    return
  }
  if (ln.error && !ln.snapshot?.cards?.length) {
    view.innerHTML = lnEmptyHtml({
      glyph: "!",
      title: "Couldn't build today's cards",
      text: ln.error,
      actions: '<button class="btn primary" type="button" data-ln-action="retry-generate">Try again</button>',
    })
    return
  }
  if (!ln.snapshot) {
    view.innerHTML = lnEmptyHtml({ glyph: "Aa", title: "Learning" })
    return
  }
  if (!ln.snapshot.cards?.length) {
    const title = ln.errorCode === "NO_NEW_WORDS" ? "No new cards today" : "No cards today"
    const text = ln.emptyReason || (ln.generating ? "" : "No cards yet.")
    const actions = `<button class="btn ghost" type="button" data-ln-action="open-history">Open History</button>`
    view.innerHTML = lnEmptyHtml({ glyph: "Aa", title, text, actions })
    return
  }
  if (ln.tab === "mistakes") {
    view.innerHTML = lnRenderMistakes()
    return
  }
  if (ln.tab === "practice") {
    if (!ln.practiceBuilt) buildPracticeSession()
    view.innerHTML = lnRenderPractice()
    return
  }
  if (!ln.cardSessionReady) buildCardSession()
  view.innerHTML = lnRenderCards()
}

function lnProgressVisible() {
  const ln = state.learning
  const snapshot = ln.snapshot
  if (!snapshot) return false
  if (ln.tab === "mistakes") return false
  if (!snapshot.cards?.length) return false
  if (ln.tab === "cards") return ln.cardSessionReady && (ln.cardTotal > 0 || ln.cardQueue.length > 0)
  if (ln.tab === "practice") return ln.practiceBuilt
  return false
}

function renderLearningProgress() {
  const panel = $("#learning-progress")
  const stage = $("#learning-stage")
  if (!panel || !stage) return
  const ln = state.learning
  const visible = lnProgressVisible()
  stage.classList.toggle("is-solo", !visible)
  if (!visible) {
    panel.innerHTML = ""
    return
  }
  if (ln.tab === "cards") {
    const total = ln.cardTotal
    const reviewed = Math.min(total, ln.cardReviewed.size)
    const pct = total ? Math.round((reviewed / total) * 100) : 0
    const items = ln.cardQueue
      .slice(0, 8)
      .map((entry, index) => {
        const card = lnCardById(entry.cardId)
        if (!card) return ""
        const tag = index === 0 ? '<span class="p-tag">now</span>' : entry.relearn ? '<span class="p-tag again">again</span>' : ""
        return `
          <li class="progress-item${index === 0 ? " is-current" : ""}">
            <span class="p-num">${String(index + 1).padStart(2, "0")}</span>
            <span class="p-word">${escapeHtml(card.word)}</span>
            ${tag}
          </li>
        `
      })
      .join("")
    panel.innerHTML = `
      <section class="progress-card panel" aria-label="Today's card progress">
        <div class="progress-head">
          <h3>Today</h3>
          <span class="pill">${total} ${total === 1 ? "card" : "cards"}</span>
        </div>
        ${items ? `<ol class="progress-queue">${items}</ol>` : ""}
        <div class="progress-foot">
          <div class="progress-head-line"><span>Reviewed today</span><b>${reviewed} / ${total}</b></div>
          <div class="progress-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        </div>
      </section>
    `
    return
  }
  if (ln.tab === "practice") {
    const total = ln.practiceQueue.length
    const answered = ln.practiceDone
    const pct = total ? Math.round((answered / total) * 100) : 0
    const items = ln.practiceQueue
      .slice(ln.practicePos, ln.practicePos + 8)
      .map((question, index) => {
        const card = lnCardById(question.cardId)
        if (!card) return ""
        // Never reveal an unanswered spelling answer in the side progress card.
        const masked = question.kind === "spelling"
        const wordLabel = masked ? "••••••" : card.word
        const tag =
          index === 0 ? '<span class="p-tag">now</span>' : question.priority ? '<span class="p-tag again">retry</span>' : ""
        return `
          <li class="progress-item${index === 0 ? " is-current" : ""}">
            <span class="p-num">${String(ln.practicePos + index + 1).padStart(2, "0")}</span>
            <span class="p-word${masked ? " is-masked" : ""}">${escapeHtml(wordLabel)}</span>
            ${tag}
          </li>
        `
      })
      .join("")
    panel.innerHTML = `
      <section class="progress-card panel" aria-label="Today's practice progress">
        <div class="progress-head">
          <h3>Today</h3>
          <span class="pill">${total} ${total === 1 ? "question" : "questions"}</span>
        </div>
        ${items ? `<ol class="progress-queue">${items}</ol>` : ""}
        <div class="progress-foot">
          <div class="progress-head-line"><span>Answered</span><b>${answered} / ${total}</b></div>
          <div class="progress-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>
        </div>
      </section>
    `
  }
}

function renderLearning() {
  renderLearningTabs()
  renderLearningView()
  renderLearningProgress()
}

async function lnEnsureDailyCards() {
  const ln = state.learning
  const snapshot = ln.snapshot
  if (!snapshot || ln.generating) return
  if (snapshot.deckGeneratedToday) {
    ln.emptyReason = ""
    return
  }
  if ((Number(snapshot.historyWordCount) || 0) === 0) {
    if (!snapshot.cards?.length) {
      ln.emptyReason = LN_NO_HISTORY_MESSAGE
      ln.errorCode = "NO_HISTORY"
    }
    return
  }
  ln.generating = true
  ln.error = ""
  ln.errorCode = ""
  renderLearning()
  let res
  try {
    res = await api.learningGenerate()
  } catch {
    res = { ok: false, code: "GENERATE_FAILED", message: "Could not build today's cards. Try again." }
  }
  ln.generating = false
  if (res?.ok && res.state) {
    applyLearningSnapshot(res.state)
    ln.emptyReason = ""
    ln.error = ""
    ln.errorCode = ""
    if (!ln.cardSessionReady || ln.cardReviewed.size === 0) buildCardSession()
    else lnAppendNewDueCards()
    if (ln.practiceBuilt && ln.practiceDone === 0 && !ln.practiceAnswer && !ln.practiceBusy) {
      ln.practiceBuilt = false
      ln.practiceQueue = []
      ln.practicePos = 0
    }
    return
  }
  const code = res?.code || "GENERATE_FAILED"
  const hasCards = Boolean(snapshot.cards?.length)
  if (code === "NO_HISTORY") {
    if (!hasCards) {
      ln.emptyReason = res?.message || LN_NO_HISTORY_MESSAGE
      ln.errorCode = "NO_HISTORY"
    }
    return
  }
  if (code === "NO_NEW_WORDS") {
    if (!hasCards) {
      ln.emptyReason = res?.message || "No new words from History to learn today."
      ln.errorCode = "NO_NEW_WORDS"
    }
    return
  }
  if (code === "IN_PROGRESS") return
  if (hasCards) {
    toast(res?.message || "Could not build new cards today.")
    return
  }
  ln.emptyReason = ""
  ln.error = res?.message || "Could not build today's cards. Try again."
  ln.errorCode = code
}

async function openLearning() {
  const ln = state.learning
  if (ln.loading) return
  ln.loading = true
  if (!ln.snapshot) renderLearning()
  let res
  try {
    res = await api.learningState()
  } catch {
    res = { ok: false, code: "LOAD_FAILED", message: "Could not load Learning. Try again." }
  }
  ln.loading = false
  if (!res?.ok || !res.state) {
    if (ln.snapshot) {
      toast(res?.message || "Could not refresh Learning.")
      renderLearning()
    } else {
      ln.error = res?.message || "Could not load Learning. Try again."
      ln.errorCode = res?.code || "LOAD_FAILED"
      renderLearning()
    }
    return
  }
  applyLearningSnapshot(res.state)
  const restoredSession = restoreLearningSessionIfValid()
  if (!restoredSession) {
    if (!ln.cardSessionReady) buildCardSession()
    else lnAppendNewDueCards()
    await lnEnsureDailyCards()
  }
  renderLearning()
  if (ln.tab === "practice") lnFocusSpellInput()
}

async function lnRetryGenerate() {
  const ln = state.learning
  if (ln.generating) return
  ln.error = ""
  ln.errorCode = ""
  ln.emptyReason = ""
  renderLearning()
  if (!ln.cardSessionReady && ln.snapshot?.cards?.length) buildCardSession()
  await lnEnsureDailyCards()
  renderLearning()
}

function lnSetTab(tab) {
  if (!["cards", "practice", "mistakes"].includes(tab)) return
  const ln = state.learning
  if (ln.tab === tab) return
  ln.tab = tab
  ln.flipped = false
  if (tab === "practice" && !ln.practiceBuilt) buildPracticeSession()
  renderLearning()
  if (tab === "practice") lnFocusSpellInput()
}

function lnFlipCard(force) {
  const ln = state.learning
  if (!lnCurrentCardEntry()) return
  ln.flipped = typeof force === "boolean" ? force : !ln.flipped
  const el = $("#learning-view .flip-card")
  if (el) {
    el.classList.toggle("is-flipped", ln.flipped)
    el.setAttribute("aria-label", ln.flipped ? "Flip back to the front" : "Flip to reveal the meaning")
  }
}

function lnSetCardControlsDisabled(disabled) {
  const view = $("#learning-view")
  if (!view) return
  for (const button of $$(".rate-card, .v2-minor-actions button", view)) {
    button.disabled = disabled
  }
}

function lnFormatInterval(dueAt, nowIso) {
  const due = Date.parse(dueAt)
  const now = Date.parse(nowIso) || Date.now()
  if (Number.isNaN(due)) return ""
  const minutes = Math.max(1, Math.round((due - now) / 60000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hr`
  const days = Math.round(hours / 24)
  return `${days} ${days === 1 ? "day" : "days"}`
}

async function lnRateCard(rating) {
  const ln = state.learning
  if (ln.cardBusy || !ln.flipped) return
  const ratingKey = LN_RATINGS.some((item) => item.key === rating) ? rating : null
  if (!ratingKey) return
  const entry = lnCurrentCardEntry()
  if (!entry) return
  const card = lnCardById(entry.cardId)
  if (!card) {
    ln.cardQueue.shift()
    ln.flipped = false
    renderLearning()
    return
  }
  if ((Number(ln.snapshot?.reviewedToday) || 0) >= (ln.snapshot?.limits?.dailyCap ?? 50)) {
    ln.cardQueue = []
    ln.flipped = false
    renderLearning()
    toast("Daily review limit reached. Come back tomorrow.")
    return
  }
  ln.cardBusy = true
  lnSetCardControlsDisabled(true)
  let res
  try {
    res = await api.learningReview({
      cardId: card.id,
      skill: "recognition",
      rating: ratingKey,
      mode: "cards",
      elapsedMs: Math.max(0, Date.now() - (ln.cardAskedAt || Date.now())),
    })
  } catch {
    res = { ok: false, message: "Could not save your rating. Try again." }
  }
  ln.cardBusy = false
  if (!res?.ok || !res.state) {
    toast(res?.message || "Could not save your rating. Try again.")
    renderLearning()
    return
  }
  applyLearningSnapshot(res.state)
  const current = ln.cardQueue.shift()
  if (current) {
    ln.cardReviewed.add(current.cardId)
    if ((ratingKey === "again" || ratingKey === "hard") && !current.relearn) {
      ln.cardQueue.splice(Math.min(1, ln.cardQueue.length), 0, { ...current, relearn: true })
    }
  }
  ln.flipped = false
  ln.cardAskedAt = Date.now()
  const meta = LN_RATINGS.find((item) => item.key === ratingKey)
  const skill = res.state.cards?.find((item) => item.id === card.id)?.skills?.recognition
  const interval = lnFormatInterval(skill?.dueAt, res.state.now)
  toast(`${card.word} · ${meta?.label || ratingKey}${interval ? ` · ${interval}` : ""}`)
  renderLearning()
}

async function lnTooEasy() {
  const ln = state.learning
  if (ln.cardBusy) return
  const entry = lnCurrentCardEntry()
  if (!entry) return
  const card = lnCardById(entry.cardId)
  if (!card) return
  ln.cardBusy = true
  lnSetCardControlsDisabled(true)
  let res
  try {
    res = await api.learningTooEasy(card.id)
  } catch {
    res = { ok: false, message: "Could not update the card. Try again." }
  }
  ln.cardBusy = false
  if (!res?.ok || !res.state) {
    toast(res?.message || "Could not update the card. Try again.")
    renderLearning()
    return
  }
  applyLearningSnapshot(res.state)
  ln.cardQueue.shift()
  ln.cardReviewed.add(card.id)
  ln.flipped = false
  ln.cardAskedAt = Date.now()
  // A mastered card must not remain in a previously built Practice session.
  ln.practiceBuilt = false
  ln.practiceQueue = []
  ln.practicePos = 0
  ln.practiceAnswer = null
  ln.practiceBusy = false
  ln.spellingValue = ""
  toast(`${card.word} · mastered`)
  renderLearning()
}

function lnSkipCard() {
  const ln = state.learning
  if (ln.cardBusy) return
  const entry = ln.cardQueue.shift()
  if (!entry) return
  ln.cardQueue.push({ ...entry })
  ln.flipped = false
  ln.cardAskedAt = Date.now()
  toast("Skipped")
  renderLearning()
}

async function lnSpeak(word, button) {
  const ln = state.learning
  const text = String(word || "").trim()
  if (!text) return
  if (ln.speakingButton && ln.speakingButton !== button) ln.speakingButton.classList.remove("is-speaking")
  if (ln.speakTimer) clearTimeout(ln.speakTimer)
  if (button && button.classList) {
    button.classList.add("is-speaking")
    ln.speakingButton = button
    ln.speakTimer = setTimeout(() => {
      button.classList.remove("is-speaking")
      if (ln.speakingButton === button) ln.speakingButton = null
      ln.speakTimer = null
    }, 900)
  }
  let res
  try {
    res = await api.speak(text)
  } catch {
    res = { ok: false }
  }
  if (!res?.ok) toast("Audio unavailable")
}

function lnFocusSpellInput() {
  const ln = state.learning
  if (ln.tab !== "practice" || ln.practiceAnswer || ln.practiceBusy) return
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "spelling") return
  requestAnimationFrame(() => {
    const input = $("#spell-input")
    if (input && !input.disabled) input.focus({ preventScroll: true })
  })
}

function lnUpdateSpellDom() {
  const ln = state.learning
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "spelling") return
  const area = $("#spelling-area")
  if (!area) return
  const answer = String(question.answer || "")
  const value = String(ln.spellingValue || "")
  const boxes = Array.from(area.querySelectorAll(".spell-box"))
  boxes.forEach((box, index) => {
    const char = value[index] || ""
    let cls = "spell-box"
    if (char) cls += char.toLowerCase() === answer[index]?.toLowerCase() ? " is-correct" : " is-wrong"
    else if (index === value.length) cls += " is-current"
    box.className = cls
    box.textContent = char
  })
  const input = $("#spell-input")
  if (input && input.value !== value) input.value = value
}

async function lnRecordPracticeAnswer(question, correct, extra) {
  const ln = state.learning
  if (ln.practiceBusy || ln.practiceAnswer) return
  ln.practiceBusy = true
  const correctAnswer = question.kind === "choice" ? question.correctText : question.answer
  const yourAnswer =
    extra?.yourAnswer ?? (question.kind === "choice" ? question.options[extra?.selected ?? -1] : ln.spellingValue || "(blank)")
  let res
  try {
    res = await api.learningReview({
      cardId: question.cardId,
      skill: question.skill,
      rating: correct ? "good" : "again",
      mode: "practice",
      correct,
      questionKind: question.kind === "choice" ? "Choice" : "Spelling",
      yourAnswer,
      correctAnswer,
      elapsedMs: Math.max(0, Date.now() - (ln.practiceAskedAt || Date.now())),
    })
  } catch {
    res = { ok: false, message: "Could not save that answer. Try again." }
  }
  ln.practiceBusy = false
  if (!res?.ok || !res.state) {
    toast(res?.message || "Could not save that answer. Try again.")
    renderLearning()
    return
  }
  applyLearningSnapshot(res.state)
  ln.practiceAnswer = {
    selected: extra?.selected ?? -1,
    correct,
    yourAnswer: String(yourAnswer ?? ""),
    correctAnswer: String(correctAnswer ?? ""),
    reveal: Boolean(extra?.reveal),
  }
  ln.practiceDone += 1
  if (correct) ln.practiceCorrect += 1
  if (!correct && !question.priority) {
    lnInsertPracticeRetry(question)
  }
  renderLearning()
}

function lnChooseOption(index) {
  const ln = state.learning
  if (ln.practiceBusy || ln.practiceAnswer) return
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "choice") return
  if (!Number.isInteger(index) || index < 0 || index >= question.options.length) return
  void lnRecordPracticeAnswer(question, index === question.correctIndex, {
    selected: index,
    yourAnswer: question.options[index],
    reveal: false,
  })
}

async function lnJudgeSpelling(revealed) {
  const ln = state.learning
  if (ln.practiceBusy || ln.practiceAnswer) return
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "spelling") return
  const answer = String(question.answer || "")
  const typed = String(ln.spellingValue || "").trim()
  const correct = !revealed && typed.toLowerCase() === answer.toLowerCase()
  if (revealed) {
    ln.spellingValue = answer
    lnUpdateSpellDom()
  }
  await lnRecordPracticeAnswer(question, correct, {
    selected: -1,
    yourAnswer: revealed ? "(revealed answer)" : typed || "(blank)",
    reveal: Boolean(revealed),
  })
}

function lnSpellingInput(event) {
  const ln = state.learning
  const input = event.target
  if (!(input instanceof HTMLInputElement) || input.id !== "spell-input") return
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "spelling" || ln.practiceAnswer || ln.practiceBusy) return
  const answer = String(question.answer || "")
  const cleaned = input.value.replace(/[^a-zA-Z]/g, "").toLowerCase().slice(0, answer.length)
  if (input.value !== cleaned) input.value = cleaned
  ln.spellingValue = cleaned
  lnUpdateSpellDom()
  if (cleaned.length >= answer.length) void lnJudgeSpelling(false)
}

function lnSpellHint() {
  const ln = state.learning
  if (ln.practiceAnswer || ln.practiceBusy) return
  const question = lnCurrentQuestion()
  if (!question || question.kind !== "spelling") return
  if (!ln.spellingValue) {
    ln.spellingValue = String(question.answer || "")[0] || ""
    lnUpdateSpellDom()
    lnFocusSpellInput()
  }
}

function lnNextPractice() {
  const ln = state.learning
  if (!ln.practiceAnswer || ln.practiceBusy) return
  ln.practicePos += 1
  ln.practiceAnswer = null
  ln.spellingValue = ""
  ln.practiceAskedAt = Date.now()
  renderLearning()
  lnFocusSpellInput()
}

function lnRestartPractice() {
  const ln = state.learning
  buildPracticeSession()
  renderLearning()
  lnFocusSpellInput()
}

async function lnMarkMastered(id) {
  const ln = state.learning
  if (!id || ln.mistakeBusy) return
  const item = ln.snapshot?.mistakes?.find((mistake) => mistake.id === id)
  ln.mistakeBusy = true
  let res
  try {
    res = await api.learningMarkMastered(id)
  } catch {
    res = { ok: false, message: "Could not update Mistakes. Try again." }
  }
  ln.mistakeBusy = false
  if (!res?.ok || !res.state) {
    toast(res?.message || "Could not update Mistakes. Try again.")
    return
  }
  applyLearningSnapshot(res.state)
  if (item) toast(`${item.word} marked mastered`)
  renderLearning()
}

async function lnRequestClearMistakes() {
  const ln = state.learning
  const count = ln.snapshot?.mistakes?.length || 0
  if (!count || ln.mistakeBusy) return
  const confirmed = await confirmAction({
    title: "Clear all mistakes?",
    message: `Remove ${count} saved mistake${count === 1 ? "" : "s"} from Mistakes.`,
    confirmLabel: "Clear all",
    cancelLabel: "Cancel",
    danger: true,
  })
  if (!confirmed) return
  ln.mistakeBusy = true
  let res
  try {
    res = await api.learningClearMistakes()
  } catch {
    res = { ok: false, message: "Could not clear Mistakes. Try again." }
  }
  ln.mistakeBusy = false
  if (!res?.ok || !res.state) {
    toast(res?.message || "Could not clear Mistakes. Try again.")
    return
  }
  applyLearningSnapshot(res.state)
  toast("Mistakes cleared")
  renderLearning()
}

function handleLearningClick(event) {
  const app = $("#learning-app")
  if (!app) return
  const target = event.target instanceof Element ? event.target.closest("[data-ln-action]") : null
  if (!target || !app.contains(target)) return
  const action = target.dataset.lnAction
  if (action === "speak") {
    void lnSpeak(target.dataset.word || "", target)
  } else if (action === "flip") {
    lnFlipCard()
  } else if (action === "tab") {
    lnSetTab(target.dataset.tab || "")
  } else if (action === "rate") {
    void lnRateCard(target.dataset.rating || "")
  } else if (action === "too-easy") {
    void lnTooEasy()
  } else if (action === "skip") {
    lnSkipCard()
  } else if (action === "go-practice") {
    lnSetTab("practice")
  } else if (action === "go-cards") {
    lnSetTab("cards")
  } else if (action === "go-mistakes") {
    lnSetTab("mistakes")
  } else if (action === "restart-practice") {
    lnRestartPractice()
  } else if (action === "choose") {
    lnChooseOption(Number(target.dataset.option))
  } else if (action === "spell-hint") {
    lnSpellHint()
  } else if (action === "spell-reveal") {
    void lnJudgeSpelling(true)
  } else if (action === "next-question") {
    lnNextPractice()
  } else if (action === "mark-mastered") {
    void lnMarkMastered(target.dataset.mistakeId || "")
  } else if (action === "clear-mistakes") {
    void lnRequestClearMistakes()
  } else if (action === "retry-generate") {
    void lnRetryGenerate()
  } else if (action === "open-history") {
    showPage("history")
  }
}

function handleLearningKeydown(event) {
  if (state.currentPage !== "learning") return
  const backdrop = $("#confirm-backdrop")
  if (backdrop && !backdrop.hidden) return
  const ln = state.learning
  const target = event.target
  const tag = target instanceof HTMLElement ? target.tagName : ""
  const inInput = tag === "INPUT" || tag === "TEXTAREA" || (target instanceof HTMLElement && target.isContentEditable)
  const onButton = target instanceof HTMLButtonElement
  if (ln.tab === "cards") {
    if (inInput) return
    if ((event.key === " " || event.key === "Enter") && !onButton) {
      if (!lnCurrentCardEntry()) return
      event.preventDefault()
      lnFlipCard()
      return
    }
    if (ln.flipped && ["1", "2", "3", "4"].includes(event.key) && !onButton) {
      event.preventDefault()
      const key = LN_RATINGS[Number(event.key) - 1]?.key
      if (key) void lnRateCard(key)
    }
    return
  }
  if (ln.tab === "practice") {
    if (event.key === "Enter" && ln.practiceAnswer && !onButton && !ln.practiceBusy) {
      event.preventDefault()
      lnNextPractice()
    }
  }
}

function wireLearning() {
  const app = $("#learning-app")
  app?.addEventListener("click", handleLearningClick)
  app?.addEventListener("input", lnSpellingInput)
  window.addEventListener("keydown", handleLearningKeydown)
}

async function boot() {
  if (!api) {
    document.body.innerHTML = `<main style="padding:40px;font-family:sans-serif">应用初始化失败：preload 接口不可用。</main>`
    return
  }
  document.body.classList.add("el-booting")
  onboarding = createOnboarding({
    api,
    state,
    $,
    escapeHtml,
    renderMarkdown,
    formatNumber,
    toast,
    showPage,
    openSettingsTab,
  })
  onboarding.wire()
  initAutoHideScrollbars()
  wireEvents()
  wireLearning()
  wireWindowStateHandoff()
  $("#page-history")?.addEventListener(
    "scroll",
    (event) => {
      const page = event.currentTarget
      if (!(page instanceof HTMLElement) || state.currentPage !== "history") return
      if (page.scrollTop + page.clientHeight >= page.scrollHeight - 200) loadMoreHistoryRows()
    },
    { passive: true },
  )
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPolling()
    else syncPolling()
  })
  api.onHistoryChanged?.(() => {
    if (state.currentPage === "history") {
      refreshHistory({ silent: true, reason: "bridge" })
    } else {
      state.historyStale = true
    }
  })

  const bootstrap = await api.bootstrap()
  state.bootstrap = bootstrap
  state.onboardingBoot = bootstrap.onboarding || null
  onboarding.setBootstrap(bootstrap.onboarding)
  const versionText = `v${bootstrap.version}`
  for (const selector of ["#app-version", "#about-version"]) {
    const el = $(selector)
    if (el) el.textContent = versionText
  }
  const dataDir = $("#data-dir")
  if (dataDir) dataDir.textContent = bootstrap.dataDir
  const dataDb = $("#data-db")
  if (dataDb) dataDb.textContent = bootstrap.dbPath
  const electronEl = $("#about-electron")
  if (electronEl) electronEl.textContent = bootstrap.electron || "—"
  const nodeEl = $("#about-node")
  if (nodeEl) nodeEl.textContent = bootstrap.node || "—"
  const restored = applyRestoredUiState(bootstrap.uiState)

  await refreshLegacyDetect()
  await refreshHistory({ silent: false, reason: "boot" })
  await refreshPairing()
  state.autoStart = Boolean(bootstrap.autoStart)
  const autoToggle = $("#auto-start-toggle")
  if (autoToggle) autoToggle.checked = state.autoStart
  let restoredBackupName = ""
  try {
    restoredBackupName = sessionStorage.getItem("el-restored-backup") || ""
    if (restoredBackupName) sessionStorage.removeItem("el-restored-backup")
  } catch {
    // ignore sessionStorage failure
  }
  if (bootstrap.portConflict?.occupied) {
    toast(`端口 ${bootstrap.portConflict.port} 被占用，桥接已自动改用端口 ${bootstrap.bridge?.port ?? ""}`)
  } else if (state.proxy?.needsLoopbackBypass) {
    toast("系统代理未放行本机地址，请到 Pairing 页面处理")
  }
  if (restoredBackupName) toast(`已从备份恢复：${restoredBackupName}`)
  const crash = bootstrap.crashRecovery
  if (crash?.detected) {
    if (crash.latestBackup) {
      const confirmed = await confirmAction({
        title: "检测到上次异常退出",
        message: `上次软件可能没有正常关闭。当前数据仍可用；也可以从最近备份「${crash.latestBackup}」恢复（恢复前会自动备份当前数据）。`,
        confirmLabel: "从备份恢复",
        cancelLabel: "继续使用",
        danger: false,
      })
      if (confirmed) {
        const result = await api.restoreBackup(crash.latestBackup)
        if (result?.ok) {
          try {
            sessionStorage.setItem("el-restored-backup", result.restoredFrom || crash.latestBackup)
          } catch {
            // ignore
          }
          try {
            await api.ackCrashRecovery()
          } catch {
            // ignore
          }
          await api.reloadWindow()
          return
        }
        toast(result?.message || "恢复备份失败")
      }
    } else {
      toast("检测到上次软件异常退出，已继续使用当前数据")
    }
    try {
      await api.ackCrashRecovery()
    } catch {
      // ignore
    }
  }
  const obInfo = bootstrap.onboarding || null
  const obStatus = obInfo?.state?.status
  let openedOnboarding = false
  if (restored && restored.page === "onboarding" && obStatus === "in_progress") {
    await onboarding.open({
      replay: false,
      returnTarget: restored.onboardingReturn || "history",
      view: restored.onboardingView === "extension" ? "extension" : "step",
    })
    openedOnboarding = true
  } else if (restored && restored.page === "onboarding" && obStatus === "completed" && restored.onboardingReplay) {
    await onboarding.open({
      replay: true,
      returnTarget: restored.onboardingReturn || "settings",
      view: restored.onboardingView === "extension" ? "extension" : "step",
    })
    openedOnboarding = true
  } else if (!restored && obStatus === "in_progress") {
    await onboarding.open({ replay: false, returnTarget: "history", view: "step" })
    openedOnboarding = true
  }
  if (!openedOnboarding && restored) {
    if (restored.page === "onboarding") {
      showPage("history")
    } else {
      if (restored.page !== "history") showPage(restored.page)
      if (restored.page === "settings" && restored.settingsTab !== "models") {
        $(`.el-settings-tab[data-settings-tab="${restored.settingsTab}"]`)?.click()
      }
    }
    if (restored.scrollTop > 0 && restored.page !== "onboarding") {
      const pageEl = $(`.el-pages .page[data-page="${restored.page}"]`)
      if (pageEl) {
        requestAnimationFrame(() => {
          pageEl.scrollTop = restored.scrollTop
        })
      }
    }
  }
  onboarding.onPageChanged(state.currentPage)
  document.body.classList.remove("el-booting")
  syncPolling()
}

boot().catch((error) => {
  console.error(error)
  document.body.classList.remove("el-booting")
  toast("启动界面时出错，请查看日志")
})
