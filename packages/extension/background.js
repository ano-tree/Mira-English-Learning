"use strict"

const BRIDGE_NAME = "english-vocab-bridge"
const DEFAULT_PORTS = Array.from({ length: 10 }, (_, index) => 37821 + index)
const CONFIG_KEY = "vocabConfig"
const REQUEST_TIMEOUT_MS = 95_000
const HEARTBEAT_ALARM = "englishLearningHeartbeat"
const HEARTBEAT_PERIOD_MINUTES = 1

function normalizeBase(value) {
  const raw = typeof value === "string" ? value.trim() : ""
  if (!raw) return `http://127.0.0.1:${DEFAULT_PORTS[0]}`
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== "http:") return `http://127.0.0.1:${DEFAULT_PORTS[0]}`
    return `${url.protocol}//${url.host}`
  } catch {
    return `http://127.0.0.1:${DEFAULT_PORTS[0]}`
  }
}

async function getConfig() {
  try {
    const stored = await chrome.storage.local.get(CONFIG_KEY)
    const value = stored && stored[CONFIG_KEY] ? stored[CONFIG_KEY] : {}
    return {
      bridgeUrl: normalizeBase(value.bridgeUrl),
      token: typeof value.token === "string" ? value.token.trim() : "",
    }
  } catch {
    return { bridgeUrl: `http://127.0.0.1:${DEFAULT_PORTS[0]}`, token: "" }
  }
}

async function saveConfig(config) {
  await chrome.storage.local.set({ [CONFIG_KEY]: { bridgeUrl: normalizeBase(config.bridgeUrl), token: config.token || "" } })
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...(options || {}), signal: controller.signal, cache: "no-store" })
  } finally {
    clearTimeout(timer)
  }
}

async function probeBridge(base) {
  try {
    const response = await fetchWithTimeout(`${base}/v1/health`, { method: "GET" }, 1600)
    if (!response.ok) return null
    const data = await response.json()
    if (data && data.ok === true && data.name === BRIDGE_NAME) return data
  } catch {
    // Not this port.
  }
  return null
}

async function discoverBridge(preferredUrl) {
  const candidates = []
  const preferred = normalizeBase(preferredUrl)
  candidates.push(preferred)
  for (const port of DEFAULT_PORTS) {
    const base = `http://127.0.0.1:${port}`
    if (!candidates.includes(base)) candidates.push(base)
  }
  for (const base of candidates) {
    const health = await probeBridge(base)
    if (health) return { base, health }
  }
  return null
}

async function sendHeartbeat() {
  try {
    const config = await getConfig()
    if (!config.token) return
    const target = await discoverBridge(config.bridgeUrl)
    if (!target) return
    if (target.base !== config.bridgeUrl) {
      config.bridgeUrl = target.base
      await saveConfig(config).catch(() => undefined)
    }
    const version = chrome.runtime.getManifest().version
    await fetchWithTimeout(
      `${target.base}/v1/heartbeat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({ version }),
      },
      2500,
    )
  } catch {
    // Heartbeat failures are expected while the app is closed or the token was rotated.
  }
}

function ensureHeartbeatAlarm() {
  if (!chrome.alarms) return
  try {
    chrome.alarms.get(HEARTBEAT_ALARM, (existing) => {
      if (chrome.runtime.lastError || !existing) {
        chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: HEARTBEAT_PERIOD_MINUTES })
      }
    })
  } catch {
    // Alarms unavailable in a minimal test environment.
  }
}

async function callBridge({ method = "GET", path, body, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const config = await getConfig()
  const target = await discoverBridge(config.bridgeUrl)
  if (!target) {
    return {
      ok: false,
      code: "BRIDGE_UNAVAILABLE",
      message:
        "无法连接 English Learning 本地桥接，请确认软件正在运行（桥接随软件启动）；若开启了网络代理，请把 127.0.0.1 和 localhost 加入代理直连名单（可在软件 Pairing 页面一键加入）。",
    }
  }
  if (target.base !== config.bridgeUrl) {
    config.bridgeUrl = target.base
    await saveConfig(config).catch(() => undefined)
  }

  const headers = {}
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (config.token) headers.Authorization = `Bearer ${config.token}`

  let response
  try {
    response = await fetchWithTimeout(
      `${target.base}${path}`,
      { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined },
      timeoutMs,
    )
  } catch (error) {
    const timedOut = error && error.name === "AbortError"
    return {
      ok: false,
      code: timedOut ? "TIMEOUT" : "BRIDGE_UNAVAILABLE",
      message: timedOut
        ? "请求超时，AI 可能仍在处理中，请稍后重试。"
        : "与 English Learning 本地桥接的连接已断开，请确认软件仍在运行；若开启了网络代理，请检查 127.0.0.1 和 localhost 是否已加入直连名单。",
    }
  }

  let data = null
  try {
    data = await response.json()
  } catch {
    // Non-JSON response (for example a proxy error page).
  }

  if (!response.ok) {
    const error = data && data.error ? data.error : {}
    let code = error.code || `HTTP_${response.status}`
    let message = error.message || `Bridge request failed (${response.status}).`
    if (response.status === 401) {
      code = "UNAUTHORIZED"
      message =
        "配对 Token 缺失或不正确，请打开扩展选项页，从 English Learning 软件的 Pairing 页面复制正确 Token。"
    }
    return { ok: false, code, message, status: response.status }
  }
  return { ok: true, data }
}

async function handleTest(input) {
  const config = await getConfig()
  if (input && typeof input === "object") {
    if (typeof input.bridgeUrl === "string" && input.bridgeUrl.trim()) config.bridgeUrl = normalizeBase(input.bridgeUrl)
    if (typeof input.token === "string") config.token = input.token.trim()
    await saveConfig(config)
  }
  const target = await discoverBridge(config.bridgeUrl)
  if (!target) {
    return {
      ok: false,
      code: "BRIDGE_UNAVAILABLE",
      message:
        "无法连接桥接。请确认 English Learning 软件正在运行（桥接随软件启动），并检查 Bridge URL（默认 http://127.0.0.1:37821）；若开启了网络代理，请把 127.0.0.1 和 localhost 加入代理直连名单（可在软件 Pairing 页面一键加入）。",
    }
  }
  if (target.base !== config.bridgeUrl) {
    config.bridgeUrl = target.base
    await saveConfig(config).catch(() => undefined)
  }
  const result = await callBridge({ method: "GET", path: "/v1/status" })
  if (!result.ok) return result
  void sendHeartbeat()
  return {
    ok: true,
    bridgeUrl: target.base,
    health: target.health,
    status: result.data,
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return undefined

  if (message.type === "vocab-api") {
    callBridge({ method: message.method, path: message.path, body: message.body, timeoutMs: message.timeoutMs })
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, code: "INTERNAL", message: String(error && error.message ? error.message : error) }))
    return true
  }

  if (message.type === "vocab-test") {
    handleTest(message.config)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, code: "INTERNAL", message: String(error && error.message ? error.message : error) }))
    return true
  }

  if (message.type === "vocab-get-config") {
    getConfig()
      .then((config) => sendResponse({ ok: true, config }))
      .catch((error) => sendResponse({ ok: false, message: String(error) }))
    return true
  }

  return undefined
})

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage()
})

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm?.name === HEARTBEAT_ALARM) void sendHeartbeat()
})
chrome.runtime.onInstalled?.addListener(() => {
  ensureHeartbeatAlarm()
  void sendHeartbeat()
})
chrome.runtime.onStartup?.addListener(() => {
  ensureHeartbeatAlarm()
  void sendHeartbeat()
})
ensureHeartbeatAlarm()
void sendHeartbeat()
