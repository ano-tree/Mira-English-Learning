"use strict"

const bridgeInput = document.getElementById("bridge-url")
const tokenInput = document.getElementById("token")
const toggleToken = document.getElementById("toggle-token")
const testButton = document.getElementById("test")
const statusPill = document.getElementById("status-pill")
const statusText = document.getElementById("status-text")

function sendMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const error = chrome.runtime.lastError
        if (error) {
          resolve({ ok: false, code: "EXTENSION_ERROR", message: error.message || "Extension background worker unavailable." })
          return
        }
        resolve(response || { ok: false, code: "NO_RESPONSE", message: "No response from the extension background worker." })
      })
    } catch (error) {
      resolve({ ok: false, code: "EXTENSION_ERROR", message: String(error && error.message ? error.message : error) })
    }
  })
}

function setStatus(kind, pill, text) {
  statusPill.className = `pill ${kind === "ok" ? "pill-ok" : kind === "bad" ? "pill-bad" : kind === "wait" ? "pill-wait" : "pill-idle"}`
  statusPill.textContent = pill
  statusText.className = `status-text${kind === "ok" ? " ok" : kind === "bad" ? " bad" : ""}`
  statusText.textContent = text
}

function setBusy(busy) {
  testButton.disabled = busy
  testButton.textContent = busy ? "测试中…" : "保存并测试连接"
}

async function testConnection(save) {
  setBusy(true)
  setStatus("wait", "检测中", "正在连接本机桥接服务…")
  const config = save
    ? { bridgeUrl: bridgeInput.value.trim(), token: tokenInput.value.trim() }
    : undefined
  const result = await sendMessage({ type: "vocab-test", config })
  setBusy(false)
  if (result && result.ok) {
    if (result.bridgeUrl) bridgeInput.value = result.bridgeUrl
    const status = result.status || {}
    const bridgeVersion = (result.health && result.health.version) || status.version || "?"
    setStatus(
      "ok",
      "已连接",
      `连接成功 · ${result.bridgeUrl} · 桥接 v${bridgeVersion} · 历史 ${status.eventCount ?? 0} 条`,
    )
    return
  }
  const code = result && result.code
  const pill = code === "BRIDGE_UNAVAILABLE" ? "桥接未启动" : code === "UNAUTHORIZED" ? "需要配对" : code === "TIMEOUT" ? "超时" : "未连接"
  setStatus("bad", pill, (result && result.message) || "测试失败。")
}

async function init() {
  const response = await sendMessage({ type: "vocab-get-config" })
  if (response && response.ok) {
    bridgeInput.value = response.config.bridgeUrl || "http://127.0.0.1:37821"
    tokenInput.value = response.config.token || ""
    if (response.config.token) {
      await testConnection(false)
    } else {
      setStatus("idle", "未配对", "未配对")
    }
  } else {
    setStatus("bad", "读取失败", (response && response.message) || "无法读取扩展配置。")
  }
}

toggleToken.addEventListener("click", () => {
  const reveal = tokenInput.type === "password"
  tokenInput.type = reveal ? "text" : "password"
  toggleToken.textContent = reveal ? "隐藏" : "显示"
})

testButton.addEventListener("click", () => {
  void testConnection(true)
})

bridgeInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault()
    void testConnection(true)
  }
})

tokenInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault()
    void testConnection(true)
  }
})

let scrollTimer = 0
window.addEventListener(
  "scroll",
  () => {
    document.documentElement.classList.add("is-scrolling")
    clearTimeout(scrollTimer)
    scrollTimer = setTimeout(() => document.documentElement.classList.remove("is-scrolling"), 650)
  },
  { passive: true },
)

void init()
