const api = window.englishLearning

const BASE_FORM_HINT_RE = /^已按原形\s+.+?\s+查询[。.]?$/
const SEARCH_DEBOUNCE_MS = 180
const POLL_INTERVAL_MS = 15000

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
  legacy: null,
  tokenVisible: false,
  revealedToken: null,
  legacyBusy: false,
  currentPage: "history",
  toastTimer: null,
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
  if (meta) meta.innerHTML = ""
  if (detail) detail.innerHTML = ""
  const legacy = state.legacy
  if (legacy?.available) {
    list.innerHTML = `
      <div class="el-empty">
        <h3>还没有本地历史</h3>
        <p>发现旧版 OpenCode 学习记录：<b>${legacy.events}</b> 条事件 / <b>${legacy.entries}</b> 个词条（${legacy.counts.word} words · ${legacy.counts.phrase} phrases · ${legacy.counts.sentence} sentences）。导入前会自动备份旧数据库，原数据不会被修改。</p>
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
        <p>在浏览器网页里用扩展划词翻译、讲解或追问后，记录会出现在这里。也可以在 设置 → 数据 中从旧版 OpenCode 导入。</p>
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
  const filters = []
  if (state.query.trim()) filters.push(`搜索 “${state.query.trim()}”`)
  if (state.filter !== "all") filters.push(`类型 ${state.filter}`)
  const description = filters.length
    ? `当前筛选（${filters.join("，")}）下没有匹配的词条。试试更短的关键词，或清除筛选查看全部 ${snapshot.totalEntries} 个词条。`
    : "没有匹配的词条。"
  list.innerHTML = `
    <div class="el-empty el-no-match">
      <h3>没有匹配的词条</h3>
      <p>${escapeHtml(description)}</p>
      <div class="el-empty-actions">
        <button class="btn ghost" id="history-clear-btn" type="button">清除筛选</button>
      </div>
    </div>
  `
  detail.innerHTML = `<div class="detail-empty"><b>没有匹配的词条</b><span>调整搜索词或切换类型筛选后，再选择一个词条查看详情。</span></div>`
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

  meta.innerHTML =
    snapshot.totalEntries > 0
      ? `<span class="pill soft">${snapshot.totalEntries} entries</span><span class="pill">${snapshot.totalEvents} events</span>`
      : ""
  toolbar.hidden = snapshot.totalEntries === 0
  syncFilterControls(snapshot)
  const hasFilters = Boolean(state.query.trim()) || state.filter !== "all"
  const countEl = $("#history-count")
  if (countEl) {
    countEl.textContent = `${snapshot.entries}${hasFilters ? ` / ${snapshot.totalEntries}` : ""} entries`
  }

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

  list.innerHTML = snapshot.items
    .map(
      (item) => `
      <button class="history-row${item.key === state.selectedKey ? " is-selected" : ""}" type="button" data-entry-key="${escapeHtml(item.key)}" data-event-id="${escapeHtml(item.latestEventId)}">
        <span class="row-main">
          <span class="row-word">${escapeHtml(item.text)}</span>
          <span class="badge ${escapeHtml(item.type)}">${escapeHtml(item.type)}</span>
          <span class="row-count">× ${Number(item.count)}</span>
        </span>
        <span class="row-preview">${escapeHtml(item.preview)}</span>
        <span class="row-meta"><span>${escapeHtml(item.lastAction)}</span><i>·</i><span>${escapeHtml(formatTime(item.lastSeenAt))}</span></span>
      </button>
    `,
    )
    .join("")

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

function applySidebarBridgeStatus(pairing) {
  const dot = $("#side-status-dot")
  const topDot = $(".el-top-dot")
  const title = $("#side-status-title")
  const sub = $("#side-status-sub")
  const topbar = $("#topbar-bridge")
  if (!dot || !title || !sub || !topbar) return
  dot.classList.remove("is-ready", "is-warn")
  topDot?.classList.remove("is-ready", "is-warn")
  if (pairing?.running && pairing?.healthy) {
    dot.classList.add("is-ready")
    topDot?.classList.add("is-ready")
    title.textContent = "桥接已连接"
    sub.textContent = `127.0.0.1:${pairing.port}`
    topbar.textContent = `桥接在线 · 端口 ${pairing.port}`
  } else if (pairing?.running) {
    dot.classList.add("is-warn")
    topDot?.classList.add("is-warn")
    title.textContent = "桥接未响应"
    sub.textContent = `127.0.0.1:${pairing.port}`
    topbar.textContent = "桥接未响应"
  } else {
    dot.classList.add("is-warn")
    topDot?.classList.add("is-warn")
    title.textContent = "桥接未启动"
    sub.textContent = pairing?.error ? "启动失败" : "等待启动"
    topbar.textContent = "桥接未启动"
  }
}

function renderPairing(pairing) {
  state.pairing = pairing
  applySidebarBridgeStatus(pairing)
  const pill = $("#pair-status-pill")
  const label = $("#pair-status-label")
  const health = $("#pair-health-pill")
  const summary = $("#pair-summary")
  const url = $("#pair-url")
  const port = $("#pair-port")
  const dict = $("#pair-dict")
  if (pill) pill.classList.remove("is-connected", "is-warn")
  if (pairing?.running && pairing?.healthy) {
    pill?.classList.add("is-connected")
    if (label) label.textContent = "已连接"
    if (health) {
      health.textContent = "运行正常"
      health.className = "pill good"
    }
    if (summary) summary.textContent = "桥接已启动，健康检查通过。浏览器扩展可以使用下面的地址和 Token 进行配对。"
  } else if (pairing?.running) {
    pill?.classList.add("is-warn")
    if (label) label.textContent = "未响应"
    if (health) {
      health.textContent = "未响应"
      health.className = "pill warn"
    }
    if (summary) summary.textContent = "桥接进程已启动，但健康检查没有通过。请尝试重新检测或重启软件。"
  } else {
    pill?.classList.add("is-warn")
    if (label) label.textContent = "未启动"
    if (health) {
      health.textContent = "未启动"
      health.className = "pill warn"
    }
    if (summary) summary.textContent = pairing?.error ? `桥接启动失败：${pairing.error}` : "桥接服务没有运行。"
  }
  if (url) url.textContent = pairing?.url || "—"
  if (port) port.textContent = pairing?.port != null ? String(pairing.port) : "—"
  if (dict) dict.textContent = pairing?.dictionaryAvailable ? "已就绪" : "未找到词典文件"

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

async function refreshPairing() {
  const pairing = await api.pairingStatus()
  renderPairing(pairing)
}

function renderLegacyDetect(legacy) {
  state.legacy = legacy
  const detectText = $("#import-detect-text")
  const importBtn = $("#import-legacy-btn")
  if (detectText) {
    if (legacy?.available) {
      detectText.textContent = `发现旧版数据：${legacy.events} 条事件 / ${legacy.entries} 个词条（${legacy.counts.word} words · ${legacy.counts.phrase} phrases · ${legacy.counts.sentence} sentences）。导入前会自动备份，原数据不变。`
    } else if (legacy?.error) {
      detectText.textContent = `检查旧版数据失败：${legacy.error}`
    } else {
      detectText.textContent = "未发现旧版 OpenCode 学习记录。"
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
  const wordBit = result.counts
    ? `（${result.counts.word} words · ${result.counts.phrase} phrases · ${result.counts.sentence} sentences）`
    : ""
  return `导入成功：${result.events} 条事件 / ${result.entries} 个词条${wordBit}，旧数据库已自动备份。`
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

function showPage(page) {
  if (state.currentPage === "pairing" && page !== "pairing") hidePairingToken()
  state.currentPage = page
  for (const button of $$(".el-nav-item")) {
    button.classList.toggle("is-active", button.dataset.page === page)
  }
  $(".el-settings-link")?.classList.toggle("is-active", page === "settings")
  for (const section of $$(".el-pages .page")) {
    section.classList.toggle("is-active", section.dataset.page === page)
  }
  if (page === "history") {
    refreshHistory({ silent: Boolean(state.historyLoaded && !state.historyError), reason: "page" })
  }
  if (page === "pairing") refreshPairing()
  if (page === "settings") refreshLegacyDetect()
}

function wireEvents() {
  for (const button of $$("[data-page]")) {
    button.addEventListener("click", () => showPage(button.dataset.page))
  }
  for (const tab of $$(".el-settings-tab")) {
    tab.addEventListener("click", () => {
      const name = tab.dataset.settingsTab
      for (const other of $$(".el-settings-tab")) other.classList.toggle("is-active", other === tab)
      for (const panel of $$(".el-settings-panel")) {
        panel.classList.toggle("is-active", panel.dataset.settingsPanel === name)
      }
      if (name === "data") refreshLegacyDetect()
    })
  }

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
  $("#history-list")?.addEventListener("click", (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const row = target.closest(".history-row")
    if (row) {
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
    await refreshPairing()
    toast("已重新检测桥接状态")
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
      setStatusText($("#import-status"), `数据库已备份：${name}`, "ok")
      toast("数据库备份完成")
    } else {
      setStatusText($("#import-status"), result?.message || "备份失败", "error")
      toast(result?.message || "备份失败")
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
  })
}

async function boot() {
  if (!api) {
    document.body.innerHTML = `<main style="padding:40px;font-family:sans-serif">应用初始化失败：preload 接口不可用。</main>`
    return
  }
  wireEvents()
  api.onHistoryChanged?.(() => {
    if (state.currentPage === "history") {
      refreshHistory({ silent: true, reason: "bridge" })
    } else {
      state.historyStale = true
    }
  })
  setInterval(() => {
    if (document.hidden) return
    if (state.currentPage === "history") refreshHistory({ silent: true, reason: "poll" })
  }, POLL_INTERVAL_MS)

  const bootstrap = await api.bootstrap()
  state.bootstrap = bootstrap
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

  await refreshLegacyDetect()
  await refreshHistory({ silent: false, reason: "boot" })
  await refreshPairing()
}

boot().catch((error) => {
  console.error(error)
  toast("启动界面时出错，请查看日志")
})
