(() => {
  "use strict"

  if (window.__englishVocabInjected) return
  window.__englishVocabInjected = true

  const HOST_ID = "english-vocab-host"
  const HIGHLIGHT_NAME = "english-vocab-selection"
  const MAX_TEXT_LENGTH = 600
  const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
  const LATIN = /[A-Za-z]/
  const WORD_RE = /^[A-Za-z][A-Za-z'’\-]*$/
  const DICTIONARY_LABELS = { oald: "牛津高阶", merriam: "韦氏高阶" }
  const BASE_FORM_HINT_RE = /^已按原形 .+ 查询。$/
  const EXTENSION_RELOADED_CODE = "EXTENSION_CONTEXT_INVALIDATED"
  const EXTENSION_RELOADED_MESSAGE = "扩展已更新或重新加载，请刷新当前页面后再试。"

  function providerLabel(result) {
    return result && result.provider === "dictionary"
      ? result.sourceLabel || DICTIONARY_LABELS[result.source] || "词典"
      : "AI"
  }

  const CSS = `
:host { all: initial; }
.ev-float {
  position: fixed; z-index: 2147483647; display: flex; flex-direction: column; gap: 10px;
  width: max-content; max-width: calc(100vw - 16px); pointer-events: auto;
  font-family: Inter, "Segoe UI", system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px; line-height: 1.5; color: var(--ev-fg); text-align: left;
  --ev-surface: #ffffff; --ev-fg: #0f172a; --ev-muted: #64748b;
  --ev-border: rgba(15, 23, 42, 0.09); --ev-blue: #2563eb; --ev-blue-soft: rgba(59, 130, 246, 0.10);
  --ev-soft: #f8fafc; --ev-code-bg: rgba(15, 23, 42, 0.06);
  -webkit-font-smoothing: antialiased;
}
@media (prefers-color-scheme: dark) {
  .ev-float {
    --ev-surface: #171b24; --ev-fg: #e8edf7; --ev-muted: #94a3b8;
    --ev-border: rgba(255, 255, 255, 0.10); --ev-blue: #7cb1ff; --ev-blue-soft: rgba(96, 165, 250, 0.16);
    --ev-soft: #1f2633; --ev-code-bg: rgba(255, 255, 255, 0.09);
  }
}
.ev-float[data-placement="above"] { flex-direction: column-reverse; }
.ev-hl-rect { position: fixed; pointer-events: none; background: rgba(59, 130, 246, 0.30); border-radius: 2px; }
.ev-float * { box-sizing: border-box; }
.ev-float button, .ev-float textarea, .ev-float input { font-family: inherit; }
.ev-toolbar {
  display: inline-flex; align-items: center; align-self: flex-start; gap: 2px; padding: 4px;
  background: var(--ev-surface); border: 1px solid var(--ev-border); border-radius: 13px;
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.03), 0 6px 16px rgba(15, 23, 42, 0.10), 0 18px 40px -18px rgba(15, 23, 42, 0.28);
}
.ev-btn {
  appearance: none; -webkit-appearance: none; border: 0; background: transparent; color: var(--ev-fg);
  font: inherit; font-size: 13px; font-weight: 520; height: 32px; padding: 0 10px; border-radius: 9px;
  display: inline-flex; align-items: center; justify-content: center; gap: 5px; cursor: pointer; white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
}
.ev-btn svg { width: 14px; height: 14px; flex: 0 0 auto; display: block; }
.ev-btn:hover { background: var(--ev-blue-soft); color: var(--ev-blue); }
.ev-btn:active { transform: translateY(0.5px); }
.ev-btn:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
.ev-btn.is-active { background: color-mix(in srgb, var(--ev-blue) 16%, transparent); color: var(--ev-blue); font-weight: 620; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ev-blue) 20%, transparent); }
.ev-btn.is-done { background: rgba(16, 185, 129, 0.14); color: #047857; }
@media (prefers-color-scheme: dark) { .ev-btn.is-done { color: #6ee7b7; } }
.ev-sep { width: 1px; height: 16px; background: var(--ev-border); flex: 0 0 auto; }
.ev-result {
  width: 344px; max-width: calc(100vw - 16px); max-height: var(--ev-result-max, 420px); padding: 16px 16px 13px;
  background: var(--ev-surface); color: var(--ev-fg); border: 1px solid var(--ev-border); border-radius: 16px;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05), 0 14px 34px -10px rgba(15, 23, 42, 0.22), 0 32px 64px -24px rgba(15, 23, 42, 0.28);
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: transparent transparent; animation: ev-in 0.14s ease-out;
}
.ev-result::-webkit-scrollbar { width: 7px; height: 7px; background: transparent; }
.ev-result::-webkit-scrollbar-track, .ev-result::-webkit-scrollbar-corner { background: transparent; }
.ev-result::-webkit-scrollbar-thumb {
  background: transparent; border-radius: 999px; border: 2px solid transparent; background-clip: padding-box;
  transition: background-color 0.28s ease;
}
.ev-result.is-scrolling { scrollbar-color: rgba(15, 23, 42, 0.26) transparent; }
.ev-result.is-scrolling::-webkit-scrollbar-thumb { background: rgba(15, 23, 42, 0.28); }
@media (prefers-color-scheme: dark) {
  .ev-result.is-scrolling { scrollbar-color: rgba(255, 255, 255, 0.3) transparent; }
  .ev-result.is-scrolling::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.3); }
}
.ev-result[hidden] { display: none; }
@keyframes ev-in { from { opacity: 0; transform: translateY(3px) scale(0.985); } to { opacity: 1; transform: none; } }
.ev-word { margin: 0; text-align: center; font-size: 26px; line-height: 1.22; font-weight: 700; letter-spacing: -0.02em; word-break: break-word; }
.ev-phon { display: flex; justify-content: center; flex-wrap: wrap; gap: 4px 14px; margin-top: 6px; color: var(--ev-muted); font-size: 13px; }
.ev-phon b { font-size: 10px; font-weight: 650; letter-spacing: 0.04em; margin-right: 4px; opacity: 0.8; }
.ev-rule { height: 1px; background: var(--ev-border); margin: 12px 0; }
.ev-eyebrow { display: flex; align-items: center; gap: 6px; margin: 0 0 7px; font-size: 10.5px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ev-muted); }
.ev-pill { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border-radius: 999px; font-size: 10px; font-weight: 600; letter-spacing: 0.02em; text-transform: none; background: var(--ev-blue-soft); color: var(--ev-blue); }
.ev-summary { margin: 0 0 12px; font-size: 15px; line-height: 1.55; font-weight: 560; }
.ev-lead { font-size: 16px; line-height: 1.62; font-weight: 540; margin-bottom: 10px; }
.ev-sense { display: flex; align-items: flex-start; gap: 8px; margin: 0 0 9px; }
.ev-pos { flex: 0 0 34px; padding-top: 1px; font-size: 12px; font-weight: 700; font-style: italic; color: var(--ev-blue); }
.ev-defs { flex: 1 1 auto; min-width: 0; margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.ev-defs li { padding-left: 0; }
.ev-example { margin: 8px 0; padding: 8px 10px; border-left: 2px solid color-mix(in srgb, var(--ev-blue) 48%, transparent); border-radius: 0 8px 8px 0; background: var(--ev-soft); }
.ev-ex-en { font-size: 13px; line-height: 1.5; }
.ev-ex-zh { margin-top: 2px; font-size: 12.5px; line-height: 1.5; color: var(--ev-muted); }
.ev-note { margin: 11px 0 0; padding: 8px 10px; border-radius: 10px; background: var(--ev-blue-soft); font-size: 12.5px; line-height: 1.55; }
.ev-note b { margin-right: 5px; color: var(--ev-blue); font-weight: 650; }
.ev-saved { display: flex; align-items: center; gap: 5px; margin-top: 12px; font-size: 11.5px; color: var(--ev-muted); }
.ev-saved svg { width: 12px; height: 12px; color: #10b981; }
.ev-md { font-size: 13px; line-height: 1.65; }
.ev-md h4 { margin: 11px 0 4px; font-size: 13px; font-weight: 660; }
.ev-md h4:first-child { margin-top: 0; }
.ev-md p { margin: 0 0 8px; }
.ev-md p:last-child { margin-bottom: 0; }
.ev-li { display: flex; gap: 6px; margin: 0 0 4px; }
.ev-dot { flex: 0 0 auto; color: var(--ev-blue); }
.ev-code { padding: 1px 4px; border-radius: 4px; background: var(--ev-code-bg); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.ev-md strong { font-weight: 650; }
.ev-loading { display: flex; flex-direction: column; gap: 9px; }
.ev-thinking { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--ev-muted); }
.ev-dots { display: inline-flex; gap: 3px; align-items: center; }
.ev-dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--ev-blue); animation: ev-bounce 1s infinite ease-in-out; }
.ev-dots i:nth-child(2) { animation-delay: 0.15s; }
.ev-dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes ev-bounce { 0%, 80%, 100% { opacity: 0.25; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }
.ev-skel { height: 11px; border-radius: 6px; background: linear-gradient(90deg, color-mix(in srgb, var(--ev-fg) 6%, transparent), color-mix(in srgb, var(--ev-fg) 12%, transparent), color-mix(in srgb, var(--ev-fg) 6%, transparent)); background-size: 200% 100%; animation: ev-shimmer 1.3s linear infinite; }
.ev-skel-title { height: 22px; width: 45%; margin: 2px auto 6px; }
.ev-skel-short { width: 62%; }
@keyframes ev-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.ev-error { display: flex; flex-direction: column; gap: 9px; }
.ev-error-head { display: flex; align-items: flex-start; gap: 9px; }
.ev-error-icon { flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: rgba(239, 68, 68, 0.12); color: #dc2626; font-size: 13px; font-weight: 700; }
.ev-error-title { margin: 0; font-size: 13.5px; font-weight: 650; }
.ev-error-msg { margin: 2px 0 0; font-size: 12.5px; line-height: 1.55; color: var(--ev-muted); word-break: break-word; }
.ev-error-actions { display: flex; gap: 6px; padding-left: 31px; }
.ev-action { appearance: none; border: 1px solid var(--ev-border); background: transparent; color: var(--ev-fg); font: inherit; font-size: 12px; font-weight: 550; height: 28px; padding: 0 11px; border-radius: 8px; cursor: pointer; }
.ev-action:hover { background: var(--ev-blue-soft); color: var(--ev-blue); border-color: color-mix(in srgb, var(--ev-blue) 35%, transparent); }
.ev-action:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px; }
.ev-action.is-primary { background: var(--ev-blue); border-color: var(--ev-blue); color: #fff; }
.ev-action.is-primary:hover { filter: brightness(1.05); color: #fff; }
.ev-action:disabled { opacity: 0.5; cursor: default; }
.ev-question { margin: 0 0 9px; padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, #8b5cf6 10%, transparent); font-size: 13px; line-height: 1.5; word-break: break-word; }
.ev-question b { display: block; margin-bottom: 2px; font-size: 10px; font-weight: 650; letter-spacing: 0.05em; text-transform: uppercase; color: #7c3aed; }
@media (prefers-color-scheme: dark) { .ev-question b { color: #c4b5fd; } }
.ev-ask-item { margin-bottom: 12px; }
.ev-ask-item:last-of-type { margin-bottom: 4px; }
.ev-ask-help { margin: 0 0 10px; font-size: 12.5px; line-height: 1.55; color: var(--ev-muted); }
.ev-ask-form { display: flex; align-items: flex-end; gap: 6px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--ev-border); }
.ev-ask-input { flex: 1 1 auto; min-width: 0; resize: none; height: 34px; max-height: 92px; padding: 7px 10px; border-radius: 10px; border: 1px solid var(--ev-border); background: var(--ev-soft); color: var(--ev-fg); font-size: 13px; line-height: 1.45; outline: none; display: block; }
.ev-ask-input::placeholder { color: var(--ev-muted); opacity: 0.85; }
.ev-ask-input:focus { border-color: color-mix(in srgb, var(--ev-blue) 65%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ev-blue) 15%, transparent); }
.ev-send { flex: 0 0 auto; height: 34px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--ev-blue); color: #fff; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.ev-send:hover { filter: brightness(1.06); }
.ev-send:disabled { opacity: 0.55; cursor: default; }
.ev-send:focus-visible { outline: 2px solid #3b82f6; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .ev-result, .ev-skel, .ev-dots i { animation: none !important; }
  .ev-btn { transition: none; }
}
`

  const ICONS = {
    copy: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.7" stroke="currentColor" stroke-width="1.4"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.2 8.4 3.1 3.1 6.5-6.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  }

  // ---------- state ----------
  let els = null
  let state = null
  let activeAction = null
  let view = "none" // none | loading | translation | explain | ask | error
  let requestSeq = 0
  let explainMarkdown = ""
  let lastTranslationText = ""
  let ask = { thread: [], pending: null }
  let copyTimer = null
  let copyFeedback = null
  let resizeObserver = null
  let repositionFrame = 0
  let repositioning = false

  // ---------- small utils ----------
  function normalize(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim()
  }

  function isValidSelection(text) {
    if (!text || text.length > MAX_TEXT_LENGTH) return false
    if (!LATIN.test(text)) return false
    if (CJK.test(text)) return false
    return true
  }

  function classify(text) {
    if (WORD_RE.test(text)) return "word"
    const words = text.split(" ").filter(Boolean)
    if (words.length <= 6 && !/[.!?;:]$/.test(text)) return "phrase"
    return "sentence"
  }

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild)
  }

  function detectBrowser() {
    const ua = navigator.userAgent || ""
    if (/Edg\//.test(ua)) return "edge"
    if (/Chrome\//.test(ua)) return "chrome"
    if (/Firefox\//.test(ua)) return "firefox"
    return "browser"
  }

  function isInsideCard(event) {
    if (!els) return false
    const path = typeof event.composedPath === "function" ? event.composedPath() : []
    return path.includes(els.host)
  }

  function nodeIsEditable(node) {
    let current = node && node.nodeType === 1 ? node : node && node.parentElement
    while (current) {
      const tag = current.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || current.isContentEditable) return true
      current = current.parentElement
    }
    return false
  }

  // ---------- highlight ----------
  // Painted as fixed overlay rectangles inside our shadow root, so it survives the native
  // selection collapsing when the card is clicked and works regardless of page CSP / Highlight API.
  function applyHighlight(range) {
    if (!els || !els.hlLayer) return
    clear(els.hlLayer)
    let rects = []
    try {
      rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
      if (!rects.length) {
        const rect = range.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) rects = [rect]
      }
    } catch {
      rects = []
    }
    for (const rect of rects) {
      const bar = document.createElement("div")
      bar.className = "ev-hl-rect"
      bar.style.left = `${rect.left}px`
      bar.style.top = `${rect.top}px`
      bar.style.width = `${rect.width}px`
      bar.style.height = `${rect.height}px`
      els.hlLayer.appendChild(bar)
    }
    els.host.dataset.evHighlight = rects.length ? "on" : "off"
  }

  function clearHighlight() {
    if (els && els.hlLayer) clear(els.hlLayer)
    if (els) els.host.dataset.evHighlight = "off"
  }

  // ---------- host / toolbar ----------
  function buildToolbar() {
    const toolbar = el("div", "ev-toolbar")
    toolbar.setAttribute("role", "toolbar")
    toolbar.setAttribute("aria-label", "English vocab actions")
    const defs = [
      { action: "copy", label: "Copy", icon: ICONS.copy, title: "Copy selected text" },
      { sep: true },
      { action: "translate", label: "Translation", title: "Show translation, phonetics and examples" },
      { sep: true },
      { action: "explain", label: "Explain", title: "Explain this in context with AI" },
      { sep: true },
      { action: "ask", label: "Ask AI", title: "Ask a question about this text" },
    ]
    for (const def of defs) {
      if (def.sep) {
        const sep = el("span", "ev-sep")
        sep.setAttribute("aria-hidden", "true")
        toolbar.appendChild(sep)
        continue
      }
      const button = document.createElement("button")
      button.type = "button"
      button.className = "ev-btn"
      button.dataset.action = def.action
      button.title = def.title
      button.setAttribute("aria-label", def.title)
      if (def.action === "copy") {
        button.innerHTML = def.icon + '<span class="ev-btn-label">Copy</span>'
      } else {
        const label = el("span", "ev-btn-label", def.label)
        button.appendChild(label)
      }
      toolbar.appendChild(button)
    }
    toolbar.addEventListener("click", (event) => {
      const button = event.target && event.target.closest ? event.target.closest("button[data-action]") : null
      if (!button) return
      event.preventDefault()
      event.stopPropagation()
      handleAction(button.dataset.action)
    })
    return toolbar
  }

  function ensureHost() {
    if (els && document.documentElement.contains(els.host)) return els
    if (!document.getElementById(HOST_ID)) {
      const host = document.createElement("div")
      host.id = HOST_ID
      host.style.cssText = "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;"
      document.documentElement.appendChild(host)
      const shadow = host.attachShadow({ mode: "open" })
      const style = document.createElement("style")
      style.textContent = CSS
      shadow.appendChild(style)
      const hlLayer = el("div", "ev-hl-layer")
      hlLayer.setAttribute("aria-hidden", "true")
      hlLayer.style.cssText = "position: fixed; inset: 0; pointer-events: none;"
      shadow.appendChild(hlLayer)
      const float = el("div", "ev-float")
      float.setAttribute("data-placement", "above")
      float.style.display = "none"
      shadow.appendChild(float)
      const toolbar = buildToolbar()
      float.appendChild(toolbar)
      const result = el("div", "ev-result")
      result.hidden = true
      result.setAttribute("role", "region")
      result.setAttribute("aria-live", "polite")
      let resultScrollTimer = 0
      result.addEventListener(
        "scroll",
        () => {
          result.classList.add("is-scrolling")
          clearTimeout(resultScrollTimer)
          resultScrollTimer = setTimeout(() => result.classList.remove("is-scrolling"), 650)
        },
        { passive: true },
      )
      float.appendChild(result)
      els = { host, shadow, hlLayer, float, toolbar, result }
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          // Runs before paint; reposition synchronously so a growing result card never covers
          // the selected text even for one frame.
          if (!repositioning) reposition()
        })
        resizeObserver.observe(float)
      }
      return els
    }
    return null
  }

  function syncToolbar() {
    if (!els) return
    const buttons = els.toolbar.querySelectorAll("button[data-action]")
    for (const button of buttons) {
      const action = button.dataset.action
      if (action === "copy") {
        const done = copyFeedback === "done"
        button.classList.toggle("is-done", done)
        button.classList.toggle("is-active", false)
        const label = button.querySelector(".ev-btn-label")
        if (label) label.textContent = copyFeedback === "done" ? "Copied" : copyFeedback === "fail" ? "Copy failed" : "Copy"
        const iconHost = button
        if (done && !button.querySelector("svg.ev-check")) {
          const old = button.querySelector("svg")
          if (old) old.remove()
          const temp = document.createElement("span")
          temp.innerHTML = ICONS.check
          const svg = temp.firstElementChild
          svg.classList.add("ev-check")
          button.insertBefore(svg, button.firstChild)
        } else if (!done) {
          const check = button.querySelector("svg.ev-check")
          if (check) check.remove()
          if (!button.querySelector("svg")) {
            const temp = document.createElement("span")
            temp.innerHTML = ICONS.copy
            button.insertBefore(temp.firstElementChild, button.firstChild)
          }
        }
        continue
      }
      const active = activeAction === action
      button.classList.toggle("is-active", active)
      button.setAttribute("aria-pressed", active ? "true" : "false")
    }
  }

  // ---------- selection and context ----------
  function readSelection() {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    const text = normalize(selection.toString())
    if (!isValidSelection(text)) return null
    const range = selection.getRangeAt(0)
    if (!range || !range.startContainer || !range.endContainer) return null
    if (nodeIsEditable(range.startContainer) || nodeIsEditable(range.endContainer)) return null
    if (els && (els.host.contains(range.startContainer) || els.host.contains(range.endContainer))) return null
    const rect = range.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return null
    return { text, range, rect }
  }

  function isBlockElement(element) {
    if (!element || element.nodeType !== 1) return false
    const tag = element.tagName
    if (/^(P|LI|H[1-6]|BLOCKQUOTE|TD|TH|DD|DT|FIGCAPTION|PRE|ARTICLE|SECTION)$/.test(tag)) return true
    try {
      const display = getComputedStyle(element).display
      return !display.startsWith("inline") && display !== "contents" && display !== "none"
    } catch {
      return false
    }
  }

  function extractSentence(full, start, length) {
    const END = /[.!?。！？]/
    let left = start
    let guard = 0
    while (left > 0 && guard < 400) {
      const ch = full[left - 1]
      if (END.test(ch)) break
      left -= 1
      guard += 1
    }
    let right = start + length
    guard = 0
    while (right < full.length && guard < 500) {
      const ch = full[right]
      right += 1
      if (END.test(ch)) {
        while (right < full.length && /["'”’)\]]/.test(full[right])) right += 1
        break
      }
      guard += 1
    }
    return normalize(full.slice(left, right))
  }

  function collectContext(range, text) {
    let block = range.startContainer
    if (block && block.nodeType !== 1) block = block.parentElement
    let candidate = block
    while (candidate && candidate !== document.body && candidate !== document.documentElement && !isBlockElement(candidate)) {
      candidate = candidate.parentElement
    }
    if (!candidate || candidate === document.body || candidate === document.documentElement) {
      candidate = range.commonAncestorContainer
      if (candidate && candidate.nodeType !== 1) candidate = candidate.parentElement
    }
    const full = normalize(candidate && candidate.textContent)
    let index = -1
    try {
      const pre = document.createRange()
      pre.selectNodeContents(candidate)
      pre.setEnd(range.startContainer, range.startOffset)
      const before = normalize(pre.toString())
      index = full.indexOf(text, Math.max(0, before.length - 40))
      if (index < 0) index = full.indexOf(text, Math.max(0, before.length - 120))
    } catch {
      // fall through
    }
    if (index < 0) index = full.indexOf(text)
    const context = {}
    if (index >= 0) {
      const sentence = extractSentence(full, index, text.length)
      if (sentence) context.sentence = sentence.slice(0, 500)
      if (full.length <= 400) context.paragraph = full.slice(0, 1200)
      else context.paragraph = full.slice(Math.max(0, index - 180), Math.min(full.length, index + text.length + 180)).trim().slice(0, 1200)
    } else if (full) {
      context.paragraph = full.slice(0, 400).slice(0, 1200)
      if (full.length <= 500) context.sentence = full.slice(0, 500)
    }
    return context
  }

  function collectSource() {
    const source = {}
    if (document.title) source.title = document.title.slice(0, 200)
    const href = location.href
    if (href && /^https?:/i.test(href)) source.url = href.slice(0, 500)
    source.app = detectBrowser()
    return source
  }

  // ---------- positioning ----------
  function reposition() {
    if (!state || !els || els.float.style.display === "none") return
    repositioning = true
    try {
      const vw = document.documentElement.clientWidth || window.innerWidth
      const vh = document.documentElement.clientHeight || window.innerHeight
      const margin = 8
      const gap = 10
      const anchor = state.anchor
      const aboveSpace = Math.max(0, anchor.top - gap - margin)
      const belowSpace = Math.max(0, vh - anchor.bottom - gap - margin)

      let placement = "above"
      if (aboveSpace < 64 && belowSpace > aboveSpace) placement = "below"
      else if (aboveSpace < 150 && belowSpace > 240) placement = "below"
      els.float.setAttribute("data-placement", placement)

      const toolbarHeight = els.toolbar.getBoundingClientRect().height || 42
      const space = placement === "above" ? aboveSpace : belowSpace
      const resultMax = Math.max(130, Math.min(460, space - toolbarHeight - gap))
      els.result.style.maxHeight = `${resultMax}px`

      const floatRect = els.float.getBoundingClientRect()
      const width = floatRect.width
      const height = floatRect.height
      let left = anchor.left + anchor.width / 2 - width / 2
      left = Math.max(margin, Math.min(left, vw - width - margin))

      let top
      if (placement === "above") {
        top = anchor.top - gap - height
        if (top < margin) top = margin
      } else {
        top = anchor.bottom + gap
        if (top + height > vh - margin) top = Math.max(margin, vh - margin - height)
      }
      els.float.style.left = `${Math.round(left)}px`
      els.float.style.top = `${Math.round(top)}px`
    } finally {
      repositioning = false
    }
  }

  function scheduleReposition() {
    if (repositionFrame) return
    repositionFrame = requestAnimationFrame(() => {
      repositionFrame = 0
      reposition()
    })
  }

  // ---------- open / close ----------
  function openForSelection(selection) {
    const env = ensureHost()
    if (!env) return
    requestSeq += 1
    activeAction = null
    view = "none"
    explainMarkdown = ""
    lastTranslationText = ""
    ask = { thread: [], pending: null }
    copyFeedback = null
    if (copyTimer) {
      clearTimeout(copyTimer)
      copyTimer = null
    }
    state = {
      text: selection.text,
      type: classify(selection.text),
      context: collectContext(selection.range, selection.text),
      source: collectSource(),
      anchor: {
        top: selection.rect.top,
        bottom: selection.rect.bottom,
        left: selection.rect.left,
        right: selection.rect.right,
        width: selection.rect.width,
        height: selection.rect.height,
      },
    }
    applyHighlight(selection.range)
    clear(els.result)
    els.result.hidden = true
    els.result.scrollTop = 0
    syncToolbar()
    els.float.style.display = "flex"
    els.float.style.visibility = "hidden"
    reposition()
    scheduleReposition()
    els.float.style.visibility = "visible"
  }

  function closeCard() {
    requestSeq += 1
    state = null
    activeAction = null
    view = "none"
    explainMarkdown = ""
    lastTranslationText = ""
    ask = { thread: [], pending: null }
    copyFeedback = null
    if (copyTimer) {
      clearTimeout(copyTimer)
      copyTimer = null
    }
    clearHighlight()
    if (els) {
      els.float.style.display = "none"
      els.result.hidden = true
      clear(els.result)
      syncToolbar()
    }
  }

  // ---------- copy ----------
  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Fall back to execCommand below.
    }
    try {
      const area = document.createElement("textarea")
      area.value = text
      area.setAttribute("readonly", "")
      area.style.cssText = "position: fixed; left: -9999px; top: 0; opacity: 0;"
      document.body.appendChild(area)
      area.focus()
      area.select()
      const ok = document.execCommand("copy")
      area.remove()
      return ok
    } catch {
      return false
    }
  }

  async function handleCopy() {
    if (!state) return
    const ok = await copyText(state.text)
    copyFeedback = ok ? "done" : "fail"
    syncToolbar()
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copyFeedback = null
      copyTimer = null
      syncToolbar()
    }, 1300)
  }

  // ---------- bridge ----------
  function extensionContextAlive() {
    try {
      return typeof chrome !== "undefined" && !!chrome && !!chrome.runtime && typeof chrome.runtime.id === "string" && chrome.runtime.id.length > 0
    } catch {
      return false
    }
  }

  function contextLostError() {
    return { ok: false, code: EXTENSION_RELOADED_CODE, message: EXTENSION_RELOADED_MESSAGE }
  }

  function bridgeRequest(method, path, body, timeoutMs) {
    return new Promise((resolve) => {
      // After the extension is reloaded/updated, old content scripts in already-open tabs keep
      // running but lose chrome.runtime ("Cannot read properties of undefined (reading 'sendMessage')").
      if (!extensionContextAlive()) {
        resolve(contextLostError())
        return
      }
      try {
        chrome.runtime.sendMessage({ type: "vocab-api", method, path, body, timeoutMs }, (response) => {
          let runtime = null
          try {
            runtime = typeof chrome !== "undefined" && chrome.runtime ? chrome.runtime : null
          } catch {
            runtime = null
          }
          const lastError = runtime ? runtime.lastError : { message: "Extension context invalidated." }
          if (lastError) {
            const text = lastError.message || "The extension background worker is unavailable."
            if (!runtime || /Extension context invalidated|message port closed/i.test(text)) {
              resolve(contextLostError())
              return
            }
            resolve({ ok: false, code: "EXTENSION_ERROR", message: text })
            return
          }
          resolve(response || { ok: false, code: "NO_RESPONSE", message: "No response from the extension background worker." })
        })
      } catch (error) {
        const text = String(error && error.message ? error.message : error)
        if (!extensionContextAlive() || /Extension context invalidated|reading 'sendMessage'|Cannot read properties of undefined/i.test(text)) {
          resolve(contextLostError())
          return
        }
        resolve({ ok: false, code: "EXTENSION_ERROR", message: text })
      }
    })
  }

  // ---------- rendering helpers ----------
  function showResultPanel() {
    els.result.hidden = false
    // Measure and reposition before the browser paints the new result/loading content.
    reposition()
  }

  function appendSavedFooter(dictionarySource, dictionaryLabel) {
    const saved = el("div", "ev-saved")
    const temp = document.createElement("span")
    temp.innerHTML = ICONS.check
    saved.appendChild(temp.firstElementChild)
    const label = dictionaryLabel || DICTIONARY_LABELS[dictionarySource] || "词典"
    const suffix = dictionarySource ? ` · ${label}` : ""
    saved.appendChild(document.createTextNode(`Saved to English Learning${suffix}`))
    els.result.appendChild(saved)
  }

  function showLoading(label, action) {
    view = "loading"
    activeAction = action
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const wrap = el("div", "ev-loading")
    wrap.setAttribute("role", "status")
    const thinking = el("div", "ev-thinking")
    const dots = el("span", "ev-dots")
    dots.appendChild(document.createElement("i"))
    dots.appendChild(document.createElement("i"))
    dots.appendChild(document.createElement("i"))
    thinking.appendChild(dots)
    thinking.appendChild(el("span", "", label))
    wrap.appendChild(thinking)
    wrap.appendChild(el("div", "ev-skel ev-skel-title"))
    wrap.appendChild(el("div", "ev-skel"))
    wrap.appendChild(el("div", "ev-skel ev-skel-short"))
    els.result.appendChild(wrap)
    showResultPanel()
  }

  function showError(message, retry, code) {
    const contextLost = code === EXTENSION_RELOADED_CODE
    view = "error"
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const wrap = el("div", "ev-error")
    wrap.setAttribute("role", "alert")
    wrap.dataset.code = code || ""
    const head = el("div", "ev-error-head")
    head.appendChild(el("div", "ev-error-icon", "!"))
    const body = el("div", "")
    body.appendChild(el("p", "ev-error-title", contextLost ? "This page needs a refresh" : "Couldn't finish that"))
    body.appendChild(el("p", "ev-error-msg", contextLost ? EXTENSION_RELOADED_MESSAGE : message || "Something went wrong. Please try again."))
    head.appendChild(body)
    wrap.appendChild(head)
    const actions = el("div", "ev-error-actions")
    const retryButton = el("button", "ev-action is-primary", contextLost ? "Reload page" : "Retry")
    retryButton.type = "button"
    retryButton.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (contextLost) {
        location.reload()
        return
      }
      if (state) retry()
    })
    const closeButton = el("button", "ev-action", "Close")
    closeButton.type = "button"
    closeButton.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      closeCard()
    })
    actions.appendChild(retryButton)
    actions.appendChild(closeButton)
    wrap.appendChild(actions)
    els.result.appendChild(wrap)
    showResultPanel()
  }

  function appendInline(parent, text) {
    const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g
    let last = 0
    let match
    while ((match = regex.exec(text))) {
      if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)))
      const token = match[0]
      if (token.startsWith("**")) {
        const strong = document.createElement("strong")
        strong.textContent = token.slice(2, -2)
        parent.appendChild(strong)
      } else {
        const code = document.createElement("code")
        code.className = "ev-code"
        code.textContent = token.slice(1, -1)
        parent.appendChild(code)
      }
      last = regex.lastIndex
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)))
  }

  function renderMarkdown(container, markdown) {
    const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n")
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith("```")) continue
      const heading = line.match(/^#{1,4}\s+(.*)$/)
      if (heading) {
        const h = el("h4", "")
        appendInline(h, heading[1])
        container.appendChild(h)
        continue
      }
      const bullet = line.match(/^(?:[-*+]|\d+[.)])\s+(.*)$/)
      if (bullet) {
        const item = el("div", "ev-li")
        item.appendChild(el("span", "ev-dot", "•"))
        const span = document.createElement("span")
        appendInline(span, bullet[1])
        item.appendChild(span)
        container.appendChild(item)
        continue
      }
      const p = el("p", "")
      appendInline(p, line)
      container.appendChild(p)
    }
  }

  function str(value) {
    return typeof value === "string" ? value : ""
  }

  function buildPhoneticRow(phonetic) {
    if (!phonetic || typeof phonetic !== "object") return null
    const uk = str(phonetic.uk)
    const us = str(phonetic.us)
    if (!uk && !us) return null
    const row = el("div", "ev-phon")
    if (uk) {
      const item = el("span", "")
      item.appendChild(el("b", "", "UK"))
      item.appendChild(document.createTextNode(uk))
      row.appendChild(item)
    }
    if (us) {
      const item = el("span", "")
      item.appendChild(el("b", "", "US"))
      item.appendChild(document.createTextNode(us))
      row.appendChild(item)
    }
    return row
  }

  function appendSenses(container, senses) {
    if (!Array.isArray(senses)) return
    for (const sense of senses) {
      if (!sense || typeof sense !== "object") continue
      const definitions = Array.isArray(sense.definitions) ? sense.definitions.map(str).filter(Boolean) : []
      if (!definitions.length) continue
      const row = el("div", "ev-sense")
      row.appendChild(el("span", "ev-pos", str(sense.partOfSpeech) || "释义"))
      const list = el("ul", "ev-defs")
      for (const definition of definitions) list.appendChild(el("li", "", definition))
      row.appendChild(list)
      container.appendChild(row)
    }
  }

  function appendExamples(container, examples) {
    if (!Array.isArray(examples)) return
    for (const example of examples) {
      if (!example || typeof example !== "object") continue
      const en = str(example.en)
      const zh = str(example.zh)
      if (!en) continue
      const card = el("div", "ev-example")
      card.appendChild(el("div", "ev-ex-en", en))
      if (zh) card.appendChild(el("div", "ev-ex-zh", zh))
      container.appendChild(card)
    }
  }

  function renderTranslation(result) {
    view = "translation"
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const type = result.type || (state ? state.type : "word")
    const headword = str(result.headword) || (state ? state.text : "")
    const translation = str(result.translation)
    const senses = Array.isArray(result.senses) ? result.senses : []
    const examples = Array.isArray(result.examples) ? result.examples : []
    const isDictionary = result.provider === "dictionary"
    const rawNote = str(result.note)
    // UI-002: silent base-form aliases must not show "已按原形 ... 查询。" hints (also hides old cached data).
    const note = isDictionary && BASE_FORM_HINT_RE.test(rawNote) ? "" : rawNote
    // Dictionary hits already carry POS-grouped definitions; showing the concatenated summary
    // above them would duplicate the first meaning and eat vertical space in the card.
    const showSummary = !!translation && !(isDictionary && senses.length > 0)

    if (type === "word") {
      if (headword) els.result.appendChild(el("h3", "ev-word", headword))
      const phon = buildPhoneticRow(result.phonetic)
      if (phon) els.result.appendChild(phon)
      const rule = el("div", "ev-rule")
      els.result.appendChild(rule)
      if (showSummary) els.result.appendChild(el("p", "ev-summary", translation))
      appendSenses(els.result, senses)
    } else {
      const eyebrow = el("div", "ev-eyebrow")
      eyebrow.appendChild(document.createTextNode(type === "phrase" ? "Phrase" : "Translation"))
      eyebrow.appendChild(el("span", "ev-pill", providerLabel(result)))
      els.result.appendChild(eyebrow)
      if (showSummary) els.result.appendChild(el("p", "ev-lead", translation))
      if (senses.length) {
        if (showSummary) {
          const rule = el("div", "ev-rule")
          els.result.appendChild(rule)
        }
        appendSenses(els.result, senses)
      }
    }
    appendExamples(els.result, examples)
    if (note) {
      const noteEl = el("div", "ev-note")
      noteEl.appendChild(el("b", "", isDictionary ? "提示" : "语境"))
      noteEl.appendChild(document.createTextNode(note))
      els.result.appendChild(noteEl)
    }
    appendSavedFooter(isDictionary ? result.source : undefined, isDictionary ? result.sourceLabel : undefined)
    showResultPanel()
  }

  function renderExplain(result) {
    view = "explain"
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const eyebrow = el("div", "ev-eyebrow")
    eyebrow.appendChild(document.createTextNode("Explain"))
    eyebrow.appendChild(el("span", "ev-pill", "with context"))
    els.result.appendChild(eyebrow)
    const markdown = str(result.markdown)
    const body = el("div", "ev-md")
    renderMarkdown(body, markdown)
    els.result.appendChild(body)
    appendSavedFooter()
    showResultPanel()
  }

  function showAsk() {
    activeAction = "ask"
    view = "ask"
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const eyebrow = el("div", "ev-eyebrow")
    eyebrow.appendChild(document.createTextNode("Ask AI"))
    eyebrow.appendChild(el("span", "ev-pill", "with context"))
    els.result.appendChild(eyebrow)
    if (!ask.thread.length && !ask.pending) {
      const help = el("p", "ev-ask-help", "Ask anything about this word or sentence. The surrounding context is sent with your question.")
      els.result.appendChild(help)
    }
    for (const item of ask.thread) {
      const wrap = el("div", "ev-ask-item")
      const question = el("div", "ev-question")
      question.appendChild(el("b", "", "You"))
      question.appendChild(document.createTextNode(item.question))
      wrap.appendChild(question)
      const md = el("div", "ev-md")
      renderMarkdown(md, item.markdown)
      wrap.appendChild(md)
      els.result.appendChild(wrap)
    }
    if (ask.pending) {
      const question = el("div", "ev-question")
      question.appendChild(el("b", "", "You"))
      question.appendChild(document.createTextNode(ask.pending.question))
      els.result.appendChild(question)
      const thinking = el("div", "ev-thinking")
      const dots = el("span", "ev-dots")
      dots.appendChild(document.createElement("i"))
      dots.appendChild(document.createElement("i"))
      dots.appendChild(document.createElement("i"))
      thinking.appendChild(dots)
      thinking.appendChild(el("span", "", "Thinking…"))
      els.result.appendChild(thinking)
    }
    const form = el("form", "ev-ask-form")
    const input = document.createElement("textarea")
    input.className = "ev-ask-input"
    input.rows = 1
    input.placeholder = ask.thread.length || ask.pending ? "Ask a follow-up…" : "Ask about this text…"
    input.setAttribute("aria-label", "Ask AI a question")
    input.disabled = !!ask.pending
    const send = el("button", "ev-send", ask.pending ? "Thinking…" : "Send")
    send.type = "submit"
    send.disabled = !!ask.pending
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        if (input.value.trim() && !ask.pending) form.requestSubmit ? form.requestSubmit() : submitAsk(input.value)
      }
    })
    input.addEventListener("input", () => {
      input.style.height = "34px"
      input.style.height = `${Math.min(92, Math.max(34, input.scrollHeight))}px`
    })
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      const question = normalize(input.value)
      if (!question || ask.pending) return
      submitAsk(question)
    })
    form.appendChild(input)
    form.appendChild(send)
    els.result.appendChild(form)
    if (ask.pending) appendSavedFooter()
    showResultPanel()
    if (!ask.pending) {
      setTimeout(() => {
        if (state && view === "ask" && els && els.result.contains(input)) input.focus({ preventScroll: true })
      }, 0)
    } else if (ask.thread.length) {
      els.result.scrollTop = els.result.scrollHeight
    }
  }

  // ---------- actions ----------
  async function runAction(action) {
    if (!state) return
    const myState = state
    const seq = ++requestSeq
    ask.pending = null
    if (action === "translate") showLoading("Translating…", "translate")
    else showLoading("Explaining…", "explain")
    const path = action === "translate" ? "/v1/translate" : "/v1/explain"
    const response = await bridgeRequest("POST", path, {
      text: myState.text,
      type: myState.type,
      context: myState.context,
      source: myState.source,
    })
    if (!state || state !== myState || seq !== requestSeq) return
    if (!response || !response.ok) {
      showError(
        (response && response.message) || "The request failed.",
        () => {
          if (state === myState) void runAction(action)
        },
        response && response.code,
      )
      return
    }
    const result = response.data && response.data.result ? response.data.result : {}
    if (action === "translate") {
      lastTranslationText = str(result.translation)
      renderTranslation(result)
    } else {
      explainMarkdown = str(result.markdown)
      renderExplain(result)
    }
  }

  async function submitAsk(question) {
    if (!state) return
    const myState = state
    const seq = ++requestSeq
    activeAction = "ask"
    view = "ask"
    ask.pending = { question }
    syncToolbar()
    clear(els.result)
    els.result.scrollTop = 0
    const eyebrow = el("div", "ev-eyebrow")
    eyebrow.appendChild(document.createTextNode("Ask AI"))
    eyebrow.appendChild(el("span", "ev-pill", "with context"))
    els.result.appendChild(eyebrow)
    for (const item of ask.thread) {
      const wrap = el("div", "ev-ask-item")
      const q = el("div", "ev-question")
      q.appendChild(el("b", "", "You"))
      q.appendChild(document.createTextNode(item.question))
      wrap.appendChild(q)
      const md = el("div", "ev-md")
      renderMarkdown(md, item.markdown)
      wrap.appendChild(md)
      els.result.appendChild(wrap)
    }
    const pendingQ = el("div", "ev-question")
    pendingQ.appendChild(el("b", "", "You"))
    pendingQ.appendChild(document.createTextNode(question))
    els.result.appendChild(pendingQ)
    const thinking = el("div", "ev-thinking")
    const dots = el("span", "ev-dots")
    dots.appendChild(document.createElement("i"))
    dots.appendChild(document.createElement("i"))
    dots.appendChild(document.createElement("i"))
    thinking.appendChild(dots)
    thinking.appendChild(el("span", "", "Thinking…"))
    els.result.appendChild(thinking)
    showResultPanel()
    els.result.scrollTop = els.result.scrollHeight

    const previous =
      explainMarkdown || (ask.thread.length ? ask.thread[ask.thread.length - 1].markdown : "") || lastTranslationText
    const response = await bridgeRequest("POST", "/v1/ask", {
      text: myState.text,
      type: myState.type,
      context: myState.context,
      source: myState.source,
      question,
      previous,
    })
    if (!state || state !== myState || seq !== requestSeq) return
    if (!response || !response.ok) {
      ask.pending = null
      showError(
        (response && response.message) || "The request failed.",
        () => {
          if (state === myState) void submitAsk(question)
        },
        response && response.code,
      )
      return
    }
    const result = response.data && response.data.result ? response.data.result : {}
    ask.thread.push({ question: str(result.question) || question, markdown: str(result.markdown) })
    ask.pending = null
    view = "ask"
    activeAction = "ask"
    showAsk()
    els.result.scrollTop = els.result.scrollHeight
  }

  function handleAction(action) {
    if (!state || !action) return
    if (action === "copy") {
      void handleCopy()
      return
    }
    if (action === "ask") {
      if (view === "ask" && activeAction === "ask") return
      if (view === "loading" && activeAction === "ask") return
      showAsk()
      return
    }
    if (action === "translate" || action === "explain") {
      const loadedView = action === "translate" ? "translation" : "explain"
      // Same action already showing or in flight: do not record duplicate events.
      if (activeAction === action && (view === loadedView || view === "loading")) return
      void runAction(action)
    }
  }

  // ---------- global listeners ----------
  let mouseUpTimer = 0

  function onMouseDown(event) {
    if (event.button !== 0 && event.button !== undefined) return
    if (!state) return
    if (isInsideCard(event)) return
    closeCard()
  }

  function onMouseUp(event) {
    if (event.button !== 0) return
    if (isInsideCard(event)) return
    if (mouseUpTimer) clearTimeout(mouseUpTimer)
    mouseUpTimer = setTimeout(() => {
      mouseUpTimer = 0
      const selection = readSelection()
      if (!selection) return
      openForSelection(selection)
    }, 0)
  }

  function onKeyDown(event) {
    if (event.key === "Escape" && state) {
      event.preventDefault()
      event.stopPropagation()
      closeCard()
    }
  }

  function onScroll(event) {
    if (!state) return
    if (els && event) {
      const path = typeof event.composedPath === "function" ? event.composedPath() : []
      // Scroll events inside our own cards are retargeted to the shadow host; ignore them.
      if (event.target === els.host || path.includes(els.result) || path.includes(els.float)) return
    }
    closeCard()
  }

  function onResize() {
    if (state) closeCard()
  }

  document.addEventListener("mousedown", onMouseDown, true)
  document.addEventListener("mouseup", onMouseUp, true)
  document.addEventListener("keydown", onKeyDown, true)
  window.addEventListener("scroll", onScroll, true)
  window.addEventListener("resize", onResize, true)
})()
