import electron from "electron"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"

const { app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, safeStorage, screen, shell } = electron
const HERE = path.dirname(fileURLToPath(import.meta.url))
const loadCore = (name) => import(pathToFileURL(path.join(HERE, "core", name)).href)
const DEFAULT_BRIDGE_PORT = 37821

// The UI is local-only paper-style markup; trim Chromium services this app never uses.
app.disableHardwareAcceleration()
app.commandLine.appendSwitch("disable-background-networking")
app.commandLine.appendSwitch("disable-component-update")
app.commandLine.appendSwitch("disable-domain-reliability")
app.commandLine.appendSwitch("disable-sync")
app.commandLine.appendSwitch("metrics-recording-only")
app.commandLine.appendSwitch("no-pings")
app.commandLine.appendSwitch(
  "disable-features",
  "Spellcheck,Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,AutofillServerCommunication",
)

// safeStorage keys live in Chromium's userData "Local State". Keep the profile path stable and
// independent of the package name so renaming the app never breaks previously encrypted API keys.
function prepareStableUserData() {
  try {
    const appData = process.env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming")
    const canonical = path.join(appData, "mira-desktop")
    const legacyProfileDirs = ["english-learning-desktop", "Electron", "mira-desktop"].map((name) =>
      path.join(appData, name),
    )
    const canonicalState = path.join(canonical, "Local State")
    if (!fs.existsSync(canonicalState)) {
      const candidate = legacyProfileDirs
        .map((dir) => ({ dir, file: path.join(dir, "Local State") }))
        .filter((item) => fs.existsSync(item.file))
        .sort((a, b) => fs.statSync(b.file).mtimeMs - fs.statSync(a.file).mtimeMs)[0]
      fs.mkdirSync(canonical, { recursive: true })
      if (candidate) fs.copyFileSync(candidate.file, canonicalState)
    } else {
      fs.mkdirSync(canonical, { recursive: true })
    }
    app.setPath("userData", canonical)
    return { canonical, legacyProfileDirs, error: "" }
  } catch (error) {
    return { canonical: "", legacyProfileDirs: [], error: error instanceof Error ? error.message : String(error) }
  }
}

const stableProfile = prepareStableUserData()

let paths
let logger
let database
let secretStore
let core
let bridgeHandle
let bridgeError = null
let bridgeTokenCache = ""
let bridgePortConflict = null
let activeDictionaryPath = ""
let providerSessionId = randomUUID()
let mainWindow = null
let legacyImportInFlight = false
let historyNotifyTimer = null
let systemProxy = null
let proxyEnsureInFlight = false
let pairingRotateInFlight = false
let dictionaryImportInFlight = false
let learningGenerateInFlight = false
let speechService = null
let speechStarting = null
let tray = null
let isQuitting = false
let runtimeVersion = ""
let sessionMarkerPath = ""
let crashRecoveryInfo = { detected: false, previousStartedAt: null, latestBackup: null }
let dataRestoreInFlight = false
let bridgeActivity = createEmptyBridgeActivity()
let shutdownComplete = false
let shuttingDown = false
let pendingUiState = null
let savedUiState = null
let savedWindowBounds = null
let windowHiding = null
let windowCreating = null
let stateWaiter = null
let reconcileProviderKeysImpl = null
let onboardingBoot = null

function sessionMarkerFile() {
  return path.join(paths.dataDir, "running.lock")
}

function readCrashMarker() {
  try {
    const marker = sessionMarkerFile()
    if (!fs.existsSync(marker)) return { detected: false, previousStartedAt: null }
    let previousStartedAt = null
    try {
      const parsed = JSON.parse(fs.readFileSync(marker, "utf8"))
      if (parsed && typeof parsed.startedAt === "string") previousStartedAt = parsed.startedAt
    } catch {
      // Damaged marker still means the previous session did not shut down cleanly.
    }
    return { detected: true, previousStartedAt }
  } catch {
    return { detected: false, previousStartedAt: null }
  }
}

function writeSessionMarker() {
  try {
    fs.writeFileSync(
      sessionMarkerPath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), version: runtimeVersion }),
      "utf8",
    )
  } catch (error) {
    logger?.warn("session marker write failed", { error: error instanceof Error ? error.message : String(error) })
  }
}

function removeSessionMarker() {
  if (!sessionMarkerPath) return
  try {
    fs.rmSync(sessionMarkerPath, { force: true })
  } catch {
    // ignore marker cleanup failure
  }
}

function sanitizeUiState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  try {
    const text = JSON.stringify(raw)
    if (!text || text.length > 500_000) return null
    return JSON.parse(text)
  } catch {
    return null
  }
}

function takePendingUiState() {
  const value = pendingUiState
  pendingUiState = null
  return value
}

function requestRendererUiState(win) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (stateWaiter === waiter) stateWaiter = null
      resolve(sanitizeUiState(value))
    }
    const waiter = (value) => finish(value)
    stateWaiter = waiter
    timer = setTimeout(() => finish(null), 350)
    try {
      win.webContents.send("window:prepare-close")
    } catch {
      finish(null)
    }
  })
}

function validWindowBounds(bounds) {
  if (!bounds || typeof bounds !== "object") return null
  const width = Math.max(1180, Math.round(Number(bounds.width) || 0))
  const height = Math.max(760, Math.round(Number(bounds.height) || 0))
  const x = Math.round(Number(bounds.x))
  const y = Math.round(Number(bounds.y))
  if (!Number.isFinite(x) || !Number.isFinite(y) || width < 1180 || height < 760) return { width, height }
  try {
    const rect = { x, y, width, height }
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      const overlapX = Math.max(0, Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x))
      const overlapY = Math.max(0, Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y))
      return overlapX >= 120 && overlapY >= 80
    })
    return visible ? rect : { width, height }
  } catch {
    return { width, height }
  }
}

async function hideToTray() {
  if (windowHiding) return windowHiding
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  windowHiding = (async () => {
    try {
      try {
        savedWindowBounds = validWindowBounds(win.getBounds())
      } catch {
        // keep previous bounds
      }
      const uiState = await requestRendererUiState(win)
      if (uiState) savedUiState = uiState
      try {
        speechService?.stop?.()
      } catch {
        // ignore speech stop failure
      }
      if (!win.isDestroyed()) win.destroy()
    } finally {
      windowHiding = null
    }
  })()
  return windowHiding
}

async function showMainWindow() {
  if (windowHiding) await windowHiding.catch(() => undefined)
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } catch {
      // ignore window focus failures
    }
    return
  }
  if (windowCreating) {
    await windowCreating.catch(() => undefined)
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.show()
        mainWindow.focus()
      } catch {
        // ignore
      }
    }
    return
  }
  const restoreState = savedUiState
  savedUiState = null
  windowCreating = createMainWindow({ restoreState, bounds: savedWindowBounds }).finally(() => {
    windowCreating = null
  })
  await windowCreating
}

function bridgeStatusText() {
  if (bridgeHandle) return `桥接运行中 · 端口 ${bridgeHandle.port}`
  if (bridgeError) return "桥接未启动"
  return "桥接启动中…"
}

function updateTrayMenu() {
  if (!tray) return
  try {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开 Mira", click: () => { void showMainWindow() } },
        { label: bridgeStatusText(), enabled: false },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            isQuitting = true
            app.quit()
          },
        },
      ]),
    )
  } catch (error) {
    logger?.warn("tray menu update failed", { error: error instanceof Error ? error.message : String(error) })
  }
}

function createTray() {
  if (tray) return
  try {
    const iconPath = path.join(HERE, "..", "assets", "tray.png")
    if (!fs.existsSync(iconPath)) {
      logger?.warn("tray icon missing")
      return
    }
    tray = new Tray(iconPath)
    tray.setToolTip(`Mira${runtimeVersion ? ` v${runtimeVersion}` : ""}`)
    tray.on("click", () => { void showMainWindow() })
    tray.on("double-click", () => { void showMainWindow() })
    updateTrayMenu()
  } catch (error) {
    tray = null
    logger?.warn("tray creation failed", { error: error instanceof Error ? error.message : String(error) })
  }
}

function loginItemOptions() {
  const args = app.isPackaged ? [] : [app.getAppPath()]
  return { path: process.execPath, args }
}

function getAutoStartEnabled() {
  try {
    const info = app.getLoginItemSettings(loginItemOptions())
    return Boolean(info.openAtLogin)
  } catch {
    return false
  }
}

function setAutoStartEnabled(enabled) {
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: Boolean(enabled) })
  return getAutoStartEnabled()
}

function runtimeState() {
  return {
    version: runtimeVersion,
    packaged: app.isPackaged,
    trayAvailable: Boolean(tray),
    windowVisible: Boolean(mainWindow && mainWindow.isVisible()),
    autoStart: getAutoStartEnabled(),
    bridgeRunning: Boolean(bridgeHandle),
    bridgePort: bridgeHandle?.port ?? null,
    crashRecoveryDetected: Boolean(crashRecoveryInfo.detected),
  }
}

async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    if (bridgeHandle) await bridgeHandle.close()
  } catch (error) {
    logger?.warn("bridge close failed", { error: error instanceof Error ? error.message : String(error) })
  }
  try {
    if (database) await database.close()
  } catch (error) {
    logger?.warn("database close failed", { error: error instanceof Error ? error.message : String(error) })
  }
  try {
    speechService?.close()
  } catch (error) {
    logger?.warn("speech close failed", { error: error instanceof Error ? error.message : String(error) })
  }
  removeSessionMarker()
  try {
    if (tray) {
      tray.destroy()
      tray = null
    }
  } catch {
    // ignore tray destroy failure
  }
  logger?.info("app stopped")
}

const EXTENSION_ACTIVE_MS = 90_000

function createEmptyBridgeActivity() {
  return { lastSeenAt: null, lastVersion: null, lastRoute: null, lastAuthFailureAt: null }
}

function recordBridgeEvent(event) {
  if (!event || typeof event !== "object") return
  if (event.type === "heartbeat" || event.type === "request") {
    bridgeActivity.lastSeenAt = event.at
    bridgeActivity.lastRoute = event.route || null
    if (event.type === "heartbeat" && event.version) bridgeActivity.lastVersion = event.version
    return
  }
  if (event.type === "auth_failed") {
    bridgeActivity.lastAuthFailureAt = event.at
  }
}

function pairingActivitySnapshot() {
  const lastSeenMs = bridgeActivity.lastSeenAt ? Date.parse(bridgeActivity.lastSeenAt) : NaN
  return {
    ...bridgeActivity,
    active: Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs <= EXTENSION_ACTIVE_MS,
  }
}

function notifyHistoryChanged(reason) {
  if (historyNotifyTimer) return
  historyNotifyTimer = setTimeout(() => {
    historyNotifyTimer = null
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("history:changed", { at: Date.now(), reason })
    }
  }, 120)
}

async function probeBridgeHealth(url) {
  if (!url) return false
  try {
    const response = await fetch(`${url}/v1/health`, { signal: AbortSignal.timeout(1500) })
    if (!response.ok) return false
    const body = await response.json()
    return body?.ok === true && body?.name === "english-vocab-bridge"
  } catch {
    return false
  }
}

function backupProxyOverride(oldOverride) {
  try {
    fs.mkdirSync(paths.backupsDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const backupPath = path.join(paths.backupsDir, `system-proxy-override-${stamp}.json`)
    fs.writeFileSync(
      backupPath,
      JSON.stringify(
        {
          registryKey: "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
          valueName: "ProxyOverride",
          proxyOverride: oldOverride,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    )
    return backupPath
  } catch (error) {
    logger?.warn("proxy override backup failed", { error: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

function opError(error, fallbackMessage = "操作失败，请稍后重试。") {
  if (error && typeof error === "object") {
    const record = error
    if (typeof record.code === "string" && typeof record.message === "string" && record.name !== "Error") {
      return { ok: false, code: record.code, message: record.message }
    }
    if (typeof record.code === "string" && typeof record.message === "string") {
      return { ok: false, code: record.code, message: record.message }
    }
  }
  return { ok: false, code: "UNEXPECTED", message: error instanceof Error ? error.message : fallbackMessage }
}

async function reconcileProviderKeys() {
  return reconcileProviderKeysImpl ? reconcileProviderKeysImpl() : 0
}

async function dictionaryReport() {
  return core.dictionaryRegistry.buildDictionaryReport({
    database,
    activeDictionaryPath,
    dictionaryAvailable: Boolean(bridgeHandle?.dictionaryAvailable),
    bridgePort: bridgeHandle?.port ?? null,
    defaultPath: core.paths.resolveDictionaryPath(),
    logger,
  })
}

function resolveExtensionDir() {
  const candidates = [
    path.join(app.getAppPath(), "extension"),
    path.join(core.paths.REPO_ROOT, "extension"),
    path.join(core.paths.REPO_ROOT, "packages", "extension"),
  ]
  return candidates.find((dir) => fs.existsSync(path.join(dir, "manifest.json"))) || candidates[0]
}

async function onboardingInfoSnapshot(options = {}) {
  const state = await core.onboarding.readOnboardingState(database)
  if (!state) return null
  let classification = onboardingBoot?.classification ?? (state.status === "completed" ? "completed" : "in-progress")
  if (state.status === "completed" && (classification === "new-install" || classification === "in-progress")) {
    classification = "completed"
  }
  const replay = options.replay === true && state.status === "completed"
  const mode = state.status === "in_progress" ? "auto" : replay ? "replay" : "none"
  return {
    state,
    classification,
    mode,
    shouldShow: state.status === "in_progress",
    replay,
  }
}

async function onboardingSummary() {
  const modelsState = await database.read((db) => core.providers.getModelSettingsState(db))
  const report = await dictionaryReport()
  const profile = await database.read((db) => core.repository.readProfile(db))
  const providers = modelsState.providers
  const defaultSelection = modelsState.defaultModel
  const defaultProvider = defaultSelection
    ? providers.find((provider) => provider.id === defaultSelection.providerId) || null
    : null
  let defaultKeyOk = false
  let keyNeedsAttention = false
  if (defaultProvider?.hasKey) {
    try {
      const key = await secretStore.get(defaultProvider.id)
      defaultKeyOk = Boolean(key && key.trim())
      if (!defaultKeyOk) keyNeedsAttention = true
    } catch {
      keyNeedsAttention = true
    }
  }
  for (const provider of providers) {
    if (keyNeedsAttention) break
    if (!provider.enabled || !provider.hasKey) continue
    try {
      const key = await secretStore.get(provider.id)
      if (!key || !key.trim()) keyNeedsAttention = true
    } catch {
      keyNeedsAttention = true
    }
  }
  const configured = Boolean(defaultSelection && modelsState.defaultModelValid && defaultKeyOk)
  const connected = configured && defaultProvider?.lastTestStatus === "success"
  const readyBuiltins = (report.dictionaries || []).filter((card) => card.status === "ready")
  const readyAdded = (report.added || []).filter((card) => card.status === "ready")
  const entries =
    readyBuiltins.reduce(
      (sum, card) => sum + Number(card.id === "collocations" ? card.pairs || 0 : card.entries || 0),
      0,
    ) + readyAdded.reduce((sum, card) => sum + Number(card.entries || 0), 0)
  const activity = pairingActivitySnapshot()
  const seenMs = activity.lastSeenAt ? Date.parse(activity.lastSeenAt) : NaN
  const failMs = activity.lastAuthFailureAt ? Date.parse(activity.lastAuthFailureAt) : NaN
  const rejected = Number.isFinite(failMs) && (!Number.isFinite(seenMs) || failMs >= seenMs)
  return {
    ai: {
      configured,
      connected,
      providerId: defaultProvider?.id ?? null,
      providerName: defaultProvider?.name ?? null,
      modelId: defaultSelection?.modelId ?? null,
      label: configured && defaultProvider && defaultSelection ? `${defaultProvider.name} · ${defaultSelection.modelId}` : null,
      keyNeedsAttention,
    },
    dictionary: {
      available: Boolean(report.available),
      addedCount: readyAdded.length,
      added: readyAdded.map((card) => ({ id: card.id, name: card.name, entries: Number(card.entries || 0) })),
      builtinCount: readyBuiltins.length,
      entries,
      primaryName: report.primaryName ?? null,
    },
    goal: { set: Boolean(profile.goal && profile.goal.trim()), updatedAt: profile.updatedAt || null },
    extension: {
      active: Boolean(activity.active) && !rejected,
      rejected,
      lastSeenAt: activity.lastSeenAt ?? null,
      lastVersion: activity.lastVersion ?? null,
    },
    checkedAt: new Date().toISOString(),
  }
}

async function restartBridgeForDictionary(nextPath, reason) {
  try {
    if (bridgeHandle) await bridgeHandle.close()
  } catch {
    // old handle may already be closed
  }
  bridgeHandle = null
  bridgeError = null
  activeDictionaryPath = nextPath
  try {
    bridgeHandle = await core.bridgeRuntime.startAppBridge({
      database,
      dictionaryPath: activeDictionaryPath,
      logger,
      onChange: (changeReason) => notifyHistoryChanged(changeReason),
      onBridgeEvent: recordBridgeEvent,
      generate: (prompt) =>
        core.aiRuntime.generateWithDefaultModel(
          { database, secretStore, sessionId: providerSessionId, logger },
          prompt,
        ),
    })
    bridgeTokenCache = bridgeHandle.token
    bridgeError = null
    logger.info("bridge restarted", { reason, dictionaryAvailable: bridgeHandle.dictionaryAvailable, port: bridgeHandle.port })
    updateTrayMenu()
  } catch (error) {
    bridgeError = error instanceof Error ? error.message : String(error)
    logger.error("bridge restart failed", { reason, error: bridgeError })
    updateTrayMenu()
  }
  return { running: Boolean(bridgeHandle), port: bridgeHandle?.port ?? null, dictionaryAvailable: bridgeHandle?.dictionaryAvailable ?? false, error: bridgeError }
}

async function createMainWindow(options = {}) {
  const bounds = validWindowBounds(options.bounds)
  pendingUiState = sanitizeUiState(options.restoreState) || null
  const windowOptions = {
    width: bounds?.width || 1360,
    height: bounds?.height || 880,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    title: "Mira",
    icon: path.join(HERE, "..", "assets", "icon.png"),
    backgroundColor: "#f4f0e5",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  }
  if (bounds?.x !== undefined && bounds?.y !== undefined) {
    windowOptions.x = bounds.x
    windowOptions.y = bounds.y
  }
  const win = new BrowserWindow(windowOptions)
  mainWindow = win

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  win.webContents.on("will-navigate", (event) => event.preventDefault())
  win.once("ready-to-show", () => {
    if (mainWindow !== win || win.isDestroyed()) return
    win.show()
    win.focus()
  })
  win.on("close", (event) => {
    if (!isQuitting && tray) {
      event.preventDefault()
      void hideToTray()
    }
  })
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null
  })

  await win.loadFile(path.join(HERE, "renderer", "index.html"))
}

function registerIpc() {
  const {
    APP_VERSION,
    backupLocalDatabase,
    detectLegacy,
    getEventById,
    queryHistory,
    importLegacyIntoLocal,
    resolveLegacyDataPath,
    getSetting,
    setSetting,
  } = core
  const { getGoal, saveGoal } = core.goal
  const providers = core.providers

  ipcMain.on("window:state", (_event, rawState) => {
    stateWaiter?.(rawState)
  })

  ipcMain.handle("app:bootstrap", async () => {
    let onboarding = null
    try {
      onboarding = await onboardingInfoSnapshot()
    } catch (error) {
      logger?.warn("onboarding bootstrap snapshot failed", { error: error instanceof Error ? error.message : String(error) })
    }
    return {
      version: APP_VERSION,
      electron: process.versions.electron,
      node: process.versions.node,
      dataDir: paths.dataDir,
      dbPath: paths.dbPath,
      dictionaryPath: activeDictionaryPath,
      portConflict: bridgePortConflict,
      secretStorageAvailable: secretStore.isAvailable(),
      crashRecovery: crashRecoveryInfo,
      autoStart: getAutoStartEnabled(),
      trayAvailable: Boolean(tray),
      packaged: app.isPackaged,
      uiState: takePendingUiState(),
      bridge: {
        running: Boolean(bridgeHandle),
        port: bridgeHandle?.port ?? null,
        url: bridgeHandle?.url ?? null,
        dictionaryAvailable: bridgeHandle?.dictionaryAvailable ?? false,
        error: bridgeError,
      },
      onboarding,
    }
  })

  ipcMain.handle("app:runtime-state", async () => ({ ok: true, ...runtimeState() }))
  ipcMain.handle("app:ack-crash-recovery", async () => {
    crashRecoveryInfo = { ...crashRecoveryInfo, detected: false }
    return { ok: true }
  })
  ipcMain.handle("app:get-auto-start", async () => ({ ok: true, enabled: getAutoStartEnabled() }))
  ipcMain.handle("app:set-auto-start", async (_event, enabled) => {
    if (typeof enabled !== "boolean") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const next = setAutoStartEnabled(enabled)
      logger.info("auto start changed", { enabled: next })
      return { ok: true, enabled: next }
    } catch (error) {
      logger.warn("auto start change failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "AUTO_START_FAILED", message: "设置开机自动启动失败。" }
    }
  })
  ipcMain.handle("app:quit", async () => {
    isQuitting = true
    setImmediate(() => app.quit())
    return { ok: true }
  })
  ipcMain.handle("app:reload-window", async () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload()
    return { ok: true }
  })

  ipcMain.handle("app:open-data-folder", async () => {
    const error = await shell.openPath(paths.dataDir)
    return error ? { ok: false, message: error } : { ok: true }
  })

  ipcMain.handle("app:open-external", async (_event, rawUrl) => {
    if (typeof rawUrl !== "string") return { ok: false, message: "链接无效。" }
    try {
      const url = new URL(rawUrl)
      if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, message: "只允许打开 http/https 链接。" }
      await shell.openExternal(url.toString())
      return { ok: true }
    } catch {
      return { ok: false, message: "链接无效。" }
    }
  })

  ipcMain.handle("app:copy-text", async (_event, text) => {
    if (typeof text !== "string" || text.length > 20000) return { ok: false, message: "文本过长或无效。" }
    clipboard.writeText(text)
    return { ok: true }
  })

  ipcMain.handle("history:snapshot", async (_event, rawOptions) => {
    const options = rawOptions && typeof rawOptions === "object" ? rawOptions : {}
    const query = typeof options.query === "string" ? options.query.slice(0, 200) : ""
    const type =
      options.type === "word" || options.type === "phrase" || options.type === "sentence" ? options.type : null
    return database.read((db) => queryHistory(db, { query, type }))
  })

  ipcMain.handle("history:get", async (_event, id) => {
    if (typeof id !== "string" || !id || id.length > 200) return null
    return database.read((db) => getEventById(db, id) ?? null)
  })

  ipcMain.handle("legacy:detect", async () => detectLegacy(resolveLegacyDataPath()))

  ipcMain.handle("legacy:import", async () => {
    if (legacyImportInFlight) return { ok: false, code: "IMPORT_IN_PROGRESS", message: "正在导入，请稍候。" }
    legacyImportInFlight = true
    try {
      const sourcePath = resolveLegacyDataPath()
      logger?.info("legacy import requested")
      return await importLegacyIntoLocal(database, {
        sourcePath,
        backupsDir: paths.backupsDir,
        logger,
      })
    } catch (error) {
      logger?.error("legacy import crashed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "IMPORT_FAILED", message: "导入失败，请查看日志。" }
    } finally {
      legacyImportInFlight = false
    }
  })

  ipcMain.handle("pairing:status", async () => {
    if (!bridgeHandle) {
      return {
        running: false,
        healthy: false,
        url: null,
        port: null,
        tokenAvailable: false,
        dictionaryAvailable: false,
        error: bridgeError,
        portConflict: bridgePortConflict,
        activity: pairingActivitySnapshot(),
      }
    }
    const healthy = await probeBridgeHealth(bridgeHandle.url)
    return {
      running: true,
      healthy,
      url: bridgeHandle.url,
      port: bridgeHandle.port,
      tokenAvailable: Boolean(bridgeHandle.token),
      dictionaryAvailable: bridgeHandle.dictionaryAvailable,
      error: null,
      portConflict: bridgePortConflict,
      activity: pairingActivitySnapshot(),
    }
  })

  ipcMain.handle("pairing:reveal-token", async () => bridgeHandle?.token ?? "")

  ipcMain.handle("pairing:copy-token", async () => {
    if (!bridgeHandle?.token) return { ok: false, message: "桥接尚未启动。" }
    clipboard.writeText(bridgeHandle.token)
    return { ok: true }
  })

  ipcMain.handle("pairing:rotate-token", async () => {
    if (pairingRotateInFlight) return { ok: false, code: "IN_PROGRESS", message: "正在重新生成，请稍候。" }
    if (!bridgeHandle) return { ok: false, code: "BRIDGE_NOT_RUNNING", message: "桥接尚未启动，无法重新生成 Token。" }
    pairingRotateInFlight = true
    try {
      const token = await core.bridgeRuntime.rotateBridgeToken(database)
      bridgeTokenCache = token
      const bridge = await restartBridgeForDictionary(activeDictionaryPath, "token-rotate")
      if (!bridge.running) {
        logger.error("bridge restart failed after token rotation", { error: bridge.error })
        return { ok: false, code: "BRIDGE_RESTART_FAILED", message: "Token 已更新，但桥接重启失败，请重启软件。" }
      }
      bridgeActivity = createEmptyBridgeActivity()
      logger.info("bridge token rotated", { port: bridge.port, dictionaryAvailable: bridge.dictionaryAvailable })
      return { ok: true, bridge: { port: bridge.port, dictionaryAvailable: bridge.dictionaryAvailable } }
    } catch (error) {
      logger.error("bridge token rotation failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "UNEXPECTED", message: "重新生成 Token 失败，请查看日志。" }
    } finally {
      pairingRotateInFlight = false
    }
  })

  ipcMain.handle("proxy:status", async () => {
    try {
      return { ok: true, status: systemProxy.getStatus() }
    } catch (error) {
      logger?.warn("system proxy status failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, status: null, message: "读取 Windows 系统代理设置失败；如使用代理，请手动把 127.0.0.1 和 localhost 加入直连名单。" }
    }
  })

  ipcMain.handle("proxy:ensure-loopback-bypass", async () => {
    if (proxyEnsureInFlight) {
      return { ok: false, changed: false, addedTokens: [], message: "正在处理，请稍候。" }
    }
    proxyEnsureInFlight = true
    try {
      const result = systemProxy.ensureLoopbackBypass()
      logger?.info("system proxy loopback bypass", {
        ok: result.ok,
        changed: result.changed,
        addedTokens: result.addedTokens,
        state: result.status?.state,
        hasBackup: Boolean(result.backupPath),
      })
      return result
    } catch (error) {
      logger?.error("system proxy loopback bypass failed", { error: error instanceof Error ? error.message : String(error) })
      let fallbackStatus = null
      try {
        fallbackStatus = systemProxy.getStatus()
      } catch {
        fallbackStatus = null
      }
      return {
        ok: false,
        changed: false,
        addedTokens: [],
        status: fallbackStatus,
        message: "修改系统代理设置失败，请手动把 127.0.0.1 与 localhost 加入代理直连列表。",
      }
    } finally {
      proxyEnsureInFlight = false
    }
  })

  ipcMain.handle("data:backup", async () => {
    try {
      const result = await backupLocalDatabase(paths.dbPath, paths.backupsDir)
      logger?.info("database backup", { ok: result.ok, bytes: result.bytes })
      return result
    } catch (error) {
      logger?.error("database backup failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, message: "备份失败，请查看日志。" }
    }
  })

  ipcMain.handle("data:list-backups", async () => {
    try {
      return { ok: true, backups: core.backup.listDatabaseBackups(paths.backupsDir) }
    } catch (error) {
      logger?.warn("list backups failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, message: "读取备份列表失败。" }
    }
  })

  ipcMain.handle("data:restore-backup", async (_event, rawName) => {
    if (dataRestoreInFlight) return { ok: false, code: "IN_PROGRESS", message: "正在恢复备份，请稍候。" }
    if (!core.backup.isValidBackupName(rawName)) {
      return { ok: false, code: "INVALID_NAME", message: "备份文件名无效。" }
    }
    const backupPath = path.join(paths.backupsDir, rawName)
    if (!fs.existsSync(backupPath)) return { ok: false, code: "NOT_FOUND", message: "备份文件不存在。" }
    const validation = core.backup.validateBackupDatabase(backupPath)
    if (!validation.ok) return { ok: false, code: "INVALID_BACKUP", message: validation.error || "备份文件无效。" }
    dataRestoreInFlight = true
    let safetyBackupPath = null
    let databaseClosed = false
    try {
      logger.info("database restore step", { step: "safety-backup" })
      const safety = await core.backupLocalDatabase(paths.dbPath, paths.backupsDir)
      if (safety?.ok && safety.path) safetyBackupPath = safety.path
      logger.info("database restore step", { step: "close-bridge" })
      try {
        if (bridgeHandle) await bridgeHandle.close()
      } catch {
        // old bridge may already be closed
      }
      bridgeHandle = null
      logger.info("database restore step", { step: "close-db" })
      await database.close()
      databaseClosed = true
      logger.info("database restore step", { step: "replace-file" })
      let replaced = core.backup.replaceDatabaseFile(paths.dbPath, backupPath)
      if (!replaced.ok) {
        if (safetyBackupPath) replaced = core.backup.replaceDatabaseFile(paths.dbPath, safetyBackupPath)
        throw new Error(replaced.error || "恢复数据库失败。")
      }
      logger.info("database restore step", { step: "reopen-db" })
      database = new core.LocalDatabase(paths.dbPath)
      databaseClosed = false
      logger.info("database restore step", { step: "restart-bridge" })
      const bridge = await restartBridgeForDictionary(activeDictionaryPath, "data-restore")
      try {
        const reconciled = await reconcileProviderKeys()
        if (reconciled > 0) logger.info("provider keys reconciled after restore", { changed: reconciled })
      } catch (error) {
        logger.warn("provider key reconciliation failed after restore", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
      updateTrayMenu()
      logger.info("database restored", {
        backup: rawName,
        safety: safetyBackupPath ? path.basename(safetyBackupPath) : null,
        dictionaryAvailable: bridge.dictionaryAvailable,
      })
      return {
        ok: true,
        restoredFrom: rawName,
        safetyBackup: safetyBackupPath ? path.basename(safetyBackupPath) : null,
      }
    } catch (error) {
      logger.error("database restore failed", { error: error instanceof Error ? error.message : String(error) })
      if (databaseClosed) {
        try {
          database = new core.LocalDatabase(paths.dbPath)
        } catch {
          // leave error to caller; backup file remains on disk
        }
        try {
          await restartBridgeForDictionary(activeDictionaryPath, "data-restore-failed")
        } catch {
          // ignore secondary bridge failure
        }
      }
      return { ok: false, code: "RESTORE_FAILED", message: "恢复备份失败，当前数据未丢失。" }
    } finally {
      dataRestoreInFlight = false
    }
  })

  // ---------------- Goal ----------------

  ipcMain.handle("goal:get", async () => database.read((db) => getGoal(db)))

  ipcMain.handle("goal:save", async (_event, goal) => {
    try {
      const profile = await database.write((db) => saveGoal(db, goal))
      logger.info("goal saved", { length: profile.goal.length })
      return { ok: true, ...profile }
    } catch (error) {
      return opError(error, "保存学习目标失败。")
    }
  })

  // ---------------- Speech ----------------

  async function ensureSpeechService() {
    if (speechService) return speechService
    if (!speechStarting) {
      speechStarting = loadCore("speech.ts")
        .then((speechModule) => {
          if (!speechService) speechService = new speechModule.SpeechService({ logger })
          return speechService
        })
        .finally(() => {
          speechStarting = null
        })
    }
    return speechStarting
  }

  ipcMain.handle("speech:warm", async () => {
    try {
      const service = await ensureSpeechService()
      service?.warm()
      return { ok: true }
    } catch (error) {
      logger?.warn("speech warm failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, message: "Audio unavailable." }
    }
  })

  ipcMain.handle("speech:speak", async (_event, text) => {
    if (typeof text !== "string") return { ok: false, code: "INVALID_TEXT", message: "Audio unavailable." }
    try {
      const service = await ensureSpeechService()
      if (!service) return { ok: false, code: "UNAVAILABLE", message: "Audio unavailable." }
      return await service.speak(text)
    } catch (error) {
      logger?.warn("speech speak failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "SPEECH_UNAVAILABLE", message: "Audio unavailable." }
    }
  })

  // ---------------- Learning ----------------

  const buildLearningDictionary = async () =>
    core.dictionaryRegistry.createDictionaryLibrary(database, activeDictionaryPath, logger)

  // ---------------- History management (A1) ----------------

  ipcMain.handle("history:delete", async (_event, rawKeys) => {
    if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
      return { ok: false, code: "INVALID_INPUT", message: "请选择要删除的记录。" }
    }
    try {
      const result = await database.write((db) => core.repository.deleteHistoryEntries(db, rawKeys))
      logger.info("history entries deleted", { entries: result.deletedEntries, events: result.deletedEvents })
      return { ok: true, ...result }
    } catch (error) {
      logger.warn("history delete failed", { error: error instanceof Error ? error.message : String(error) })
      return opError(error, "删除历史记录失败。")
    }
  })

  ipcMain.handle("history:make-cards", async (_event, rawKeys) => {
    if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
      return { ok: false, code: "INVALID_INPUT", message: "请选择要制作卡片的单词或词组。" }
    }
    try {
      const dictionary = await buildLearningDictionary()
      const result = await core.learning.createManualCards(database, dictionary, rawKeys)
      logger.info("manual cards created", {
        created: result.created.length,
        existing: result.existing.length,
        needsTranslation: result.needsTranslation.length,
        skipped: result.skipped.length,
      })
      return { ok: true, ...result }
    } catch (error) {
      logger.warn("manual card creation failed", { error: error instanceof Error ? error.message : String(error) })
      return opError(error, "制作单词卡片失败。")
    }
  })

  ipcMain.handle("learning:state", async () => {
    try {
      return { ok: true, state: await core.learning.getLearningState(database) }
    } catch (error) {
      logger.error("learning state failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "LEARNING_ERROR", message: "Could not load Learning. Try again." }
    }
  })

  ipcMain.handle("learning:generate", async () => {
    if (learningGenerateInFlight) {
      return { ok: false, code: "IN_PROGRESS", message: "Building today's cards…" }
    }
    learningGenerateInFlight = true
    try {
      const dictionary = await buildLearningDictionary()
      const result = await core.learning.generateDailyCards(database, dictionary, (prompt) =>
        core.aiRuntime.generateWithDefaultModel(
          { database, secretStore, sessionId: providerSessionId, logger },
          prompt,
        ),
      )
      logger.info("learning deck ready", {
        added: result.added,
        alreadyGenerated: result.alreadyGenerated,
        totalCards: result.state.cards.length,
      })
      return { ok: true, state: result.state, added: result.added, alreadyGenerated: result.alreadyGenerated }
    } catch (error) {
      const payload = core.learning.learningErrorPayload(error)
      logger.warn("learning generation failed", { code: payload.code })
      return payload
    } finally {
      learningGenerateInFlight = false
    }
  })

  ipcMain.handle("learning:review", async (_event, input) => {
    try {
      const state = await core.learning.recordLearningReview(database, input && typeof input === "object" ? input : {})
      logger.info("learning review", {
        cardId: typeof input?.cardId === "string" ? input.cardId : null,
        skill: input?.skill,
        mode: input?.mode,
        rating: input?.rating,
        correct: input?.correct,
      })
      return { ok: true, state }
    } catch (error) {
      const payload = core.learning.learningErrorPayload(error)
      logger.warn("learning review failed", { code: payload.code })
      return payload
    }
  })

  ipcMain.handle("learning:too-easy", async (_event, cardId) => {
    try {
      const state = await core.learning.markCardTooEasy(database, cardId)
      logger.info("learning card marked too easy", { cardId: typeof cardId === "string" ? cardId : null })
      return { ok: true, state }
    } catch (error) {
      const payload = core.learning.learningErrorPayload(error)
      logger.warn("learning too-easy failed", { code: payload.code })
      return payload
    }
  })

  ipcMain.handle("learning:mark-mastered", async (_event, id) => {
    try {
      const state = await core.learning.markMistakeMastered(database, id)
      logger.info("learning mistake mastered", { id: typeof id === "string" ? id : null })
      return { ok: true, state }
    } catch (error) {
      const payload = core.learning.learningErrorPayload(error)
      logger.warn("learning mark mastered failed", { code: payload.code })
      return payload
    }
  })

  ipcMain.handle("learning:clear-mistakes", async () => {
    try {
      const state = await core.learning.clearLearningMistakes(database)
      logger.info("learning mistakes cleared")
      return { ok: true, state }
    } catch (error) {
      const payload = core.learning.learningErrorPayload(error)
      logger.warn("learning clear mistakes failed", { code: payload.code })
      return payload
    }
  })

  // ---------------- Dictionary ----------------

  ipcMain.handle("dictionary:get", async () => dictionaryReport())

  ipcMain.handle("dictionary:recheck", async () => dictionaryReport())

  ipcMain.handle("dictionary:set-primary", async (_event, id) => {
    if (typeof id !== "string" || !id.trim()) {
      return { ok: false, code: "INVALID_DICTIONARY", message: "词典 ID 无效。" }
    }
    try {
      const result = await core.dictionaryRegistry.setDictionaryPrimary(database, id, {
        activeDictionaryPath,
        backupsDir: paths.backupsDir,
        defaultPath: core.paths.resolveDictionaryPath(),
        logger,
      })
      const bridge = await restartBridgeForDictionary(activeDictionaryPath, "dictionary-primary")
      logger.info("dictionary primary changed", { id: result.primaryId, backup: path.basename(result.backupFile) })
      return { ok: true, primaryId: result.primaryId, report: await dictionaryReport(), bridge }
    } catch (error) {
      const payload = opError(error, "设置主词典失败。")
      logger.warn("dictionary primary change failed", { code: payload.code })
      return payload
    }
  })

  ipcMain.handle("dictionary:delete", async (_event, id) => {
    if (typeof id !== "string" || !id.trim()) {
      return { ok: false, code: "INVALID_DICTIONARY", message: "词典 ID 无效。" }
    }
    try {
      const result = await core.dictionaryRegistry.deleteDictionary(database, id, {
        activeDictionaryPath,
        dictDir: path.join(paths.dataDir, "dictionaries"),
        backupsDir: paths.backupsDir,
        defaultPath: core.paths.resolveDictionaryPath(),
        logger,
      })
      const bridge = await restartBridgeForDictionary(activeDictionaryPath, "dictionary-delete")
      logger.info("dictionary deleted via ui", {
        id: result.deletedId,
        kind: result.kind,
        removedFile: result.removedFile,
        fallbackPrimaryId: result.fallbackPrimaryId,
        backup: path.basename(result.backupFile),
      })
      return { ok: true, ...result, report: await dictionaryReport(), bridge }
    } catch (error) {
      const payload = opError(error, "删除词典失败。")
      logger.warn("dictionary delete failed", { code: payload.code })
      return payload
    }
  })

  ipcMain.handle("dictionary:open-folder", async () => {
    const dir = activeDictionaryPath ? path.dirname(activeDictionaryPath) : paths.dataDir
    const error = await shell.openPath(dir)
    return error ? { ok: false, message: error } : { ok: true }
  })

  ipcMain.handle("dictionary:choose-path", async () => {
    if (!mainWindow) return { ok: false, canceled: true, message: "窗口不可用。" }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择词典 SQLite 数据库",
      properties: ["openFile"],
      filters: [{ name: "SQLite 数据库", extensions: ["sqlite", "db"] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
    const candidate = path.resolve(picked.filePaths[0])
    const report = core.dictionaryInfo.inspectDictionary(candidate)
    if (!report.ok) {
      return {
        ok: false,
        code: "INVALID_DICTIONARY",
        message: `所选文件不是有效的词典数据库：${report.error || "无法读取"}`,
      }
    }
    await database.write((db) => setSetting(db, "dictionaryPath", candidate))
    const bridge = await restartBridgeForDictionary(candidate, "dictionary-path")
    logger.info("dictionary path changed", { isCustom: true, dictionaryAvailable: bridge.dictionaryAvailable })
    return { ok: true, report: await dictionaryReport(), bridge }
  })

  ipcMain.handle("dictionary:reset-default-path", async () => {
    const defaultPath = core.paths.resolveDictionaryPath()
    await database.write((db) => core.repository.deleteSetting(db, "dictionaryPath"))
    const bridge = await restartBridgeForDictionary(defaultPath, "dictionary-default")
    logger.info("dictionary path reset", { dictionaryAvailable: bridge.dictionaryAvailable })
    return { ok: true, report: await dictionaryReport(), bridge }
  })

  ipcMain.handle("dictionary:pick-files", async () => {
    if (!mainWindow) return { ok: false, canceled: true, message: "窗口不可用。" }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择词典文件",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "词典文件", extensions: ["mdx", "sqlite", "sqlite3", "db"] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
    return { ok: true, paths: picked.filePaths.map((item) => path.resolve(item)) }
  })

  ipcMain.handle("dictionary:pick-folder", async () => {
    if (!mainWindow) return { ok: false, canceled: true, message: "窗口不可用。" }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: "选择词典文件夹",
      properties: ["openDirectory"],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { ok: false, canceled: true }
    const folder = path.resolve(picked.filePaths[0])
    const files = core.dictionaryLibrary.scanDictionaryFolder(folder)
    return { ok: true, folder, paths: files }
  })

  ipcMain.handle("dictionary:add-files", async (_event, rawPaths) => {
    if (dictionaryImportInFlight) {
      return { ok: false, code: "IMPORT_IN_PROGRESS", message: "正在添加词典，请稍候。" }
    }
    if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
      return { ok: false, code: "INVALID_INPUT", message: "请选择词典文件。" }
    }
    const inputPaths = rawPaths
      .filter((item) => typeof item === "string" && item.trim().length > 0)
      .slice(0, 100)
      .map((item) => path.resolve(item))
    if (inputPaths.length === 0) return { ok: false, code: "INVALID_INPUT", message: "请选择词典文件。" }
    dictionaryImportInFlight = true
    try {
      const destDir = path.join(paths.dataDir, "dictionaries")
      const added = []
      const skipped = []
      const failed = []
      for (const sourcePath of inputPaths) {
        const file = path.basename(sourcePath)
        let result
        try {
          result = await core.dictionaryLibrary.importDictionaryFile(database, {
            sourcePath,
            dataDir: paths.dataDir,
            destDir,
            logger,
          })
        } catch (error) {
          result = { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (result.ok && result.info) {
          const entry = { name: result.info.name, entries: result.info.entries, file }
          if (result.skipped) {
            skipped.push(entry)
            logger.info("dictionary add skipped", { id: result.info.id })
          } else {
            added.push(entry)
            logger.info("dictionary added", { id: result.info.id, entries: result.info.entries, source: result.info.source })
          }
        } else {
          failed.push({ file, message: result.error || "添加失败" })
          logger.warn("dictionary add failed", { file, error: result.error || "unknown" })
        }
      }
      let bridge = null
      if (added.length > 0) {
        bridge = await restartBridgeForDictionary(activeDictionaryPath, "dictionary-added")
      }
      return {
        ok: failed.length === 0,
        added,
        skipped,
        failed,
        report: await dictionaryReport(),
        bridge,
        message: failed.length === 0 ? "词典已添加。" : failed.length === inputPaths.length ? "词典添加失败。" : "部分词典未能添加。",
      }
    } finally {
      dictionaryImportInFlight = false
    }
  })

  // ---------------- Model settings ----------------

  ipcMain.handle("models:state", async () => {
    const state = await database.read((db) => providers.getModelSettingsState(db))
    for (const provider of state.providers) {
      if (!provider.hasKey) {
        provider.keyState = "none"
        continue
      }
      try {
        const key = await secretStore.get(provider.id)
        provider.keyState = key ? "saved" : "none"
      } catch {
        provider.keyState = "unreadable"
        provider.lastTestStatus = null
        provider.lastTestError = null
        provider.lastTestAt = null
      }
    }
    return state
  })

  ipcMain.handle("providers:create-preset", async (_event, presetKey) => {
    if (typeof presetKey !== "string") return { ok: false, code: "INVALID_PRESET", message: "未知的预置供应商。" }
    try {
      const result = await database.write((db) => providers.createPresetProvider(db, presetKey))
      logger.info("provider preset opened", { presetKey, created: result.created })
      return { ok: true, providerId: result.provider.id, created: result.created }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:create-custom", async () => {
    try {
      const provider = await database.write((db) => providers.createCustomProvider(db))
      logger.info("custom provider created", { providerId: provider.id })
      return { ok: true, providerId: provider.id }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:update", async (_event, id, patch) => {
    if (typeof id !== "string" || !patch || typeof patch !== "object") {
      return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    }
    const allowed = {}
    for (const key of ["name", "baseUrl", "apiFormat", "authStyle", "enabled"]) {
      if (key in patch) allowed[key] = patch[key]
    }
    try {
      const provider = await database.write((db) => providers.updateProvider(db, id, allowed))
      return { ok: true, provider }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:delete", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const existing = await database.read((db) => providers.getProviderRow(db, id))
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "供应商不存在。" }
      if (existing.kind !== "custom") {
        return { ok: false, code: "PRESET_NOT_DELETABLE", message: "预置供应商不能删除，只能停用或重置。" }
      }
      try {
        await secretStore.delete(id)
      } catch (error) {
        logger.warn("provider key delete warning", { providerId: id, error: error instanceof Error ? error.message : String(error) })
      }
      await database.write((db) => providers.deleteProvider(db, id))
      logger.info("custom provider deleted", { providerId: id })
      return { ok: true }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:reset", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const provider = await database.write((db) => providers.resetPresetProvider(db, id))
      logger.info("preset provider reset", { providerId: id, presetKey: provider.presetKey })
      return { ok: true, provider }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:save-key", async (_event, id, key) => {
    if (typeof id !== "string" || typeof key !== "string") {
      return { ok: false, code: "INVALID_INPUT", message: "API Key 无效。" }
    }
    try {
      const existing = await database.read((db) => providers.getProviderRow(db, id))
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "供应商不存在。" }
      await secretStore.set(id, key)
      await database.write((db) => providers.setProviderHasKey(db, id, true))
      logger.info("provider key saved", { providerId: id })
      return { ok: true, hasKey: true }
    } catch (error) {
      return opError(error, "保存 API Key 失败。")
    }
  })

  ipcMain.handle("providers:clear-key", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const existing = await database.read((db) => providers.getProviderRow(db, id))
      if (!existing) return { ok: false, code: "NOT_FOUND", message: "供应商不存在。" }
      await secretStore.delete(id)
      await database.write((db) => providers.setProviderHasKey(db, id, false))
      logger.info("provider key cleared", { providerId: id })
      return { ok: true, hasKey: false }
    } catch (error) {
      return opError(error, "清除 API Key 失败。")
    }
  })

  ipcMain.handle("providers:reveal-key", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const key = await secretStore.get(id)
      return { ok: true, key: key ?? "" }
    } catch (error) {
      if (error && typeof error === "object" && error.code === "DECRYPT_FAILED") {
        return { ok: false, code: "KEY_UNREADABLE", message: "已保存的 API Key 无法解密，请点击“清除 Key”后重新填写。" }
      }
      return opError(error, "读取 API Key 失败。")
    }
  })

  ipcMain.handle("providers:copy-config", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const provider = await database.read((db) => providers.getProviderRow(db, id))
      if (!provider) return { ok: false, code: "NOT_FOUND", message: "供应商不存在。" }
      clipboard.writeText(JSON.stringify(providers.providerConfigForCopy(provider), null, 2))
      return { ok: true }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("providers:test-connection", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      const provider = await database.read((db) => providers.getProviderRow(db, id))
      if (!provider) return { ok: false, code: "NOT_FOUND", message: "供应商不存在。" }
      const apiKey = await secretStore.get(id)
      const testedAt = new Date().toISOString()
      if (!apiKey) {
        const message = core.aiAdapter.errorMessageForCode("MISSING_KEY")
        await database.write((db) =>
          providers.setProviderTestResult(db, id, { status: "error", at: testedAt, error: `MISSING_KEY: ${message}` }),
        )
        return { ok: false, code: "MISSING_KEY", message, testedAt }
      }
      const model = provider.models.find((entry) => entry.enabled)?.modelId
      const extraHeaders =
        provider.presetKey === "opencode-go" ? { "x-opencode-session": `el-${providerSessionId}` } : undefined
      const result = await core.aiAdapter.testProviderConnection({
        baseUrl: provider.baseUrl,
        apiFormat: provider.apiFormat,
        authStyle: provider.authStyle,
        apiKey,
        model,
        extraHeaders,
        timeoutMs: 60_000,
      })
      const errorText = result.ok
        ? null
        : `${result.error?.code || "ERROR"}: ${(result.error?.message || "连接失败").split(apiKey).join("[REDACTED]")}`
      await database.write((db) =>
        providers.setProviderTestResult(db, id, {
          status: result.ok ? "success" : "error",
          at: testedAt,
          error: errorText,
        }),
      )
      logger.info("provider test connection", {
        providerId: id,
        ok: result.ok,
        code: result.error?.code,
        status: result.error?.status,
        ms: result.ms,
        attempts: result.attempts,
      })
      return {
        ok: result.ok,
        ms: result.ms,
        endpoint: result.endpoint,
        model: result.model,
        sample: result.sample,
        modelCount: result.modelCount,
        attempts: result.attempts,
        code: result.error?.code,
        message: result.error?.message,
        testedAt,
      }
    } catch (error) {
      if (error && typeof error === "object" && error.code === "DECRYPT_FAILED") {
        return { ok: false, code: "KEY_UNREADABLE", message: "已保存的 API Key 无法解密，请点击“清除 Key”后重新填写。" }
      }
      return opError(error, "测试连接失败。")
    }
  })

  ipcMain.handle("models:add", async (_event, providerId, input) => {
    if (typeof providerId !== "string" || !input || typeof input !== "object") {
      return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    }
    try {
      const model = await database.write((db) =>
        providers.addProviderModel(db, providerId, {
          modelId: String(input.modelId ?? ""),
          tags: input.tags,
          enabled: input.enabled,
          displayName: input.displayName,
        }),
      )
      return { ok: true, model }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("models:update", async (_event, id, patch) => {
    if (typeof id !== "string" || !patch || typeof patch !== "object") {
      return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    }
    try {
      const model = await database.write((db) =>
        providers.updateProviderModel(db, id, {
          modelId: patch.modelId !== undefined ? String(patch.modelId) : undefined,
          tags: patch.tags,
          enabled: patch.enabled,
          displayName: patch.displayName,
        }),
      )
      return { ok: true, model }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("models:delete", async (_event, id) => {
    if (typeof id !== "string") return { ok: false, code: "INVALID_INPUT", message: "参数无效。" }
    try {
      await database.write((db) => providers.deleteProviderModel(db, id))
      return { ok: true }
    } catch (error) {
      return opError(error)
    }
  })

  ipcMain.handle("settings:default-model", async (_event, selection) => {
    try {
      const state = await database.write((db) => {
        if (!selection || !selection.providerId || !selection.modelId) return providers.clearDefaultModel(db)
        return providers.setDefaultModel(db, String(selection.providerId), String(selection.modelId))
      })
      logger.info("default model updated", {
        valid: state.defaultModelValid,
        providerId: state.defaultModel?.providerId ?? null,
      })
      return { ok: true, state }
    } catch (error) {
      return opError(error, "设置默认模型失败。")
    }
  })

  // ---------------- Onboarding ----------------

  ipcMain.handle("onboarding:get-state", async (_event, rawOptions) => {
    const replay = Boolean(rawOptions && typeof rawOptions === "object" && rawOptions.replay === true)
    try {
      const snapshot = await onboardingInfoSnapshot({ replay })
      if (!snapshot) return { ok: false, code: "NO_STATE", message: "无法读取首次向导状态。" }
      const summary = await onboardingSummary()
      return { ok: true, ...snapshot, summary }
    } catch (error) {
      logger.warn("onboarding get-state failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "STATE_READ_FAILED", message: "读取首次向导状态失败。" }
    }
  })

  ipcMain.handle("onboarding:update", async (_event, patch) => {
    try {
      const result = await core.onboarding.updateOnboardingState(database, patch)
      if (result.ok && result.state) {
        logger.info("onboarding updated", {
          status: result.state.status,
          step: result.state.step,
          skippedAi: result.state.skipped.ai,
          skippedDictionary: result.state.skipped.dictionary,
          hasProvider: Boolean(result.state.providerId),
          unchanged: Boolean(result.unchanged),
        })
      } else {
        logger.warn("onboarding update rejected", { code: result.code || "UNKNOWN" })
      }
      return result
    } catch (error) {
      logger.warn("onboarding update failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "UPDATE_FAILED", message: "保存向导进度失败。" }
    }
  })

  ipcMain.handle("onboarding:complete", async () => {
    const reason = "wizard"
    try {
      const result = await core.onboarding.completeOnboarding(database, reason)
      logger.info("onboarding completed", {
        ok: Boolean(result.ok),
        reason,
        alreadyCompleted: Boolean(result.alreadyCompleted),
      })
      return result
    } catch (error) {
      logger.warn("onboarding complete failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "COMPLETE_FAILED", message: "保存向导完成状态失败，请重试。" }
    }
  })

  ipcMain.handle("onboarding:trial", async (_event, input) => {
    const mode = input && typeof input === "object" && typeof input.mode === "string" ? input.mode : ""
    try {
      const dictionary = await buildLearningDictionary()
      const result = await core.onboarding.runOnboardingTrial(
        {
          database,
          dictionary,
          generate: (prompt) =>
            core.aiRuntime.generateWithDefaultModel(
              { database, secretStore, sessionId: providerSessionId, logger },
              prompt,
            ),
          logger,
        },
        input && typeof input === "object" ? input : {},
      )
      logger.info("onboarding trial", {
        ok: result.ok,
        mode,
        source: result.ok ? result.source : null,
        code: result.ok ? null : result.code,
        ms: result.ms,
      })
      return result
    } catch (error) {
      logger.warn("onboarding trial failed", { mode, error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "TRIAL_FAILED", message: "试用失败，请稍后重试。" }
    }
  })

  ipcMain.handle("onboarding:detect-browsers", async () => {
    try {
      const detected = core.browserDetect.detectBrowsers()
      return { ...detected, extensionDir: resolveExtensionDir() }
    } catch (error) {
      logger.warn("browser detection failed", { error: error instanceof Error ? error.message : String(error) })
      return {
        ok: false,
        code: "DETECT_FAILED",
        message: "检测浏览器失败。",
        browsers: [],
        defaultBrowser: null,
        extensionDir: resolveExtensionDir(),
      }
    }
  })

  ipcMain.handle("onboarding:open-extension-folder", async () => {
    const dir = resolveExtensionDir()
    if (!dir || !fs.existsSync(dir)) {
      return { ok: false, code: "EXTENSION_MISSING", path: dir || "", message: "未找到随软件附带的扩展文件夹。" }
    }
    try {
      const error = await shell.openPath(dir)
      return error
        ? { ok: false, code: "OPEN_FAILED", path: dir, message: "打开扩展文件夹失败，请手动打开下面的路径。" }
        : { ok: true, path: dir }
    } catch (error) {
      logger.warn("open extension folder failed", { error: error instanceof Error ? error.message : String(error) })
      return { ok: false, code: "OPEN_FAILED", path: dir, message: "打开扩展文件夹失败，请手动打开下面的路径。" }
    }
  })

  ipcMain.handle("onboarding:open-extensions-page", async (_event, rawBrowserId) => {
    const id = rawBrowserId === "edge" || rawBrowserId === "chrome" ? rawBrowserId : null
    try {
      const detected = core.browserDetect.detectBrowsers()
      const target = id
        ? detected.browsers.find((browser) => browser.id === id) || null
        : detected.browsers.find((browser) => browser.isDefault) || detected.browsers[0] || null
      if (!target) {
        return {
          ok: false,
          code: "BROWSER_NOT_FOUND",
          copied: false,
          message: "未检测到该浏览器，请手动打开浏览器并在地址栏输入 edge://extensions 或 chrome://extensions。",
          extensionsUrl: id ? core.browserDetect.extensionsUrlFor(id) : "",
        }
      }
      try {
        clipboard.writeText(target.extensionsUrl)
      } catch (error) {
        logger.warn("copy extensions url failed", {
          browserId: target.id,
          error: error instanceof Error ? error.message : String(error),
        })
        return {
          ok: false,
          code: "CLIPBOARD_FAILED",
          copied: false,
          browserId: target.id,
          name: target.name,
          extensionsUrl: target.extensionsUrl,
          message: `复制扩展页地址失败，请手动在 ${target.name} 地址栏输入 ${target.extensionsUrl}。`,
        }
      }
      // Chromium/Edge reject internal edge:// and chrome:// URLs passed on the command line
      // (they just open a New Tab page). Launch the browser normally, copy the internal address,
      // and tell the user to paste it into the address bar with Ctrl+L / Ctrl+V / Enter.
      const launched = await new Promise((resolve) => {
        let finished = false
        const finish = (ok) => {
          if (finished) return
          finished = true
          resolve(ok)
        }
        let child
        try {
          child = spawn(target.path, [], { detached: true, stdio: "ignore" })
        } catch {
          finish(false)
          return
        }
        child.once("error", () => finish(false))
        child.once("spawn", () => {
          try {
            child.unref()
          } catch {
            // ignore
          }
          finish(true)
        })
        const timer = setTimeout(() => finish(true), 1500)
        if (typeof timer.unref === "function") timer.unref()
      })
      if (!launched) {
        logger.warn("open browser failed", { browserId: target.id })
        return {
          ok: false,
          code: "OPEN_FAILED",
          copied: true,
          browserId: target.id,
          name: target.name,
          extensionsUrl: target.extensionsUrl,
          message: `已复制 ${target.extensionsUrl}，但未能打开 ${target.name}；请手动打开浏览器并在地址栏粘贴地址。`,
        }
      }
      const message = `已复制 ${target.extensionsUrl} 并打开 ${target.name}：在地址栏按 Ctrl+L，再按 Ctrl+V 粘贴并回车。`
      logger.info("extensions guide opened browser", { browserId: target.id, copied: true })
      return {
        ok: true,
        browserId: target.id,
        name: target.name,
        extensionsUrl: target.extensionsUrl,
        copied: true,
        path: target.path,
        message,
      }
    } catch (error) {
      logger.warn("open extensions page failed", { error: error instanceof Error ? error.message : String(error) })
      return {
        ok: false,
        code: "OPEN_FAILED",
        copied: false,
        message: "打开浏览器失败，请手动打开浏览器并在地址栏输入 edge://extensions 或 chrome://extensions。",
      }
    }
  })
}

async function boot() {
  const modules = await Promise.all([
    loadCore("paths.ts"),
    loadCore("db.ts"),
    loadCore("logger.ts"),
    loadCore("repository.ts"),
    loadCore("legacy-import.ts"),
    loadCore("bridge-runtime.ts"),
    loadCore("backup.ts"),
    loadCore("goal.ts"),
    loadCore("dictionary-info.ts"),
    loadCore("dictionary-library.ts"),
    loadCore("dictionary-registry.ts"),
    loadCore("providers.ts"),
    loadCore("ai-adapter.ts"),
    loadCore("secrets.ts"),
    loadCore("key-migration.ts"),
    loadCore("port-check.ts"),
    loadCore("ai-runtime.ts"),
    loadCore("system-proxy.ts"),
    loadCore("learning.ts"),
    loadCore("onboarding.ts"),
    loadCore("browser-detect.ts"),
  ])
  const [
    pathsModule,
    dbModule,
    loggerModule,
    repositoryModule,
    legacyModule,
    bridgeModule,
    backupModule,
    goalModule,
    dictionaryInfoModule,
    dictionaryLibraryModule,
    dictionaryRegistryModule,
    providersModule,
    aiAdapterModule,
    secretsModule,
    keyMigrationModule,
    portCheckModule,
    aiRuntimeModule,
    systemProxyModule,
    learningModule,
    onboardingModule,
    browserDetectModule,
  ] = modules

  paths = pathsModule.ensureAppPaths()
  logger = loggerModule.createLogger(paths.logsDir, {
    secrets: () => [process.env.OPENCODE_API_KEY, bridgeTokenCache],
  })
  runtimeVersion = pathsModule.APP_VERSION
  logger.info("app starting", {
    version: runtimeVersion,
    electron: process.versions.electron,
    node: process.versions.node,
    packaged: app.isPackaged,
  })
  const previousCrash = readCrashMarker()
  crashRecoveryInfo = {
    detected: previousCrash.detected,
    previousStartedAt: previousCrash.previousStartedAt,
    latestBackup: null,
  }
  if (crashRecoveryInfo.detected) {
    try {
      const backups = backupModule.listDatabaseBackups(paths.backupsDir)
      crashRecoveryInfo.latestBackup = backups[0]?.name ?? null
    } catch {
      crashRecoveryInfo.latestBackup = null
    }
    logger.warn("previous session ended unexpectedly", {
      previousStartedAt: crashRecoveryInfo.previousStartedAt,
      latestBackup: crashRecoveryInfo.latestBackup,
    })
  }
  sessionMarkerPath = path.join(paths.dataDir, "running.lock")
  writeSessionMarker()

  // Record whether the local database already existed before this boot so upgraded installs are
  // never interrupted by the first-run wizard.
  const dbExistedBeforeBoot = fs.existsSync(paths.dbPath)
  database = new dbModule.LocalDatabase(paths.dbPath)
  const secretFile = path.join(paths.dataDir, "secrets", "ai-keys.json")
  const secretCrypto = {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString("base64"),
    decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted, "base64")),
  }
  secretStore = new secretsModule.EncryptedSecretStore(secretFile, secretCrypto)
  if (!secretStore.isAvailable()) logger.warn("OS secure storage is not available; API keys cannot be saved")
  if (stableProfile.error) logger.warn("stable user data profile fallback", { error: stableProfile.error })
  reconcileProviderKeysImpl = async () => {
    if (!secretStore.isAvailable()) return 0
    const rows = await database.read(
      (db) =>
        db.prepare("SELECT id, has_key FROM ai_providers").all(),
    )
    let changed = 0
    for (const row of rows) {
      const id = String(row.id)
      let usable = false
      try {
        if (await secretStore.has(id)) {
          const key = await secretStore.get(id)
          usable = Boolean(key && key.trim())
        }
      } catch {
        usable = false
      }
      const current = Number(row.has_key) === 1
      if (usable !== current) {
        await database.write((db) => providersModule.setProviderHasKey(db, id, usable))
        changed += 1
      }
    }
    return changed
  }
  if (secretStore.isAvailable()) {
    try {
      const migration = keyMigrationModule.migrateSecretFile({
        filePath: secretFile,
        crypto: { encrypt: secretCrypto.encrypt, decrypt: secretCrypto.decrypt },
        legacyProfileDirs: stableProfile.legacyProfileDirs.filter((dir) => dir !== stableProfile.canonical),
        backupsDir: paths.backupsDir,
        logger,
      })
      if (migration.changed) {
        logger.info("secret keys migrated", {
          migrated: migration.migrated.length,
          unreadable: migration.unreadable.length,
          backup: Boolean(migration.backupPath),
        })
      }
    } catch (error) {
      logger.warn("secret migration failed", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  try {
    const reconciled = await reconcileProviderKeysImpl()
    if (reconciled > 0) logger.info("provider key status reconciled", { changed: reconciled })
  } catch (error) {
    logger.warn("provider key reconciliation failed", { error: error instanceof Error ? error.message : String(error) })
  }

  // Classify this boot for first-run onboarding. Only consult the legacy OpenCode data when no
  // valid onboarding state exists yet (avoids reading a large legacy DB on every later boot).
  try {
    const existingOnboarding = await onboardingModule.readOnboardingState(database)
    let legacyAvailable = false
    if (!existingOnboarding) {
      try {
        legacyAvailable = Boolean(legacyModule.detectLegacy(pathsModule.resolveLegacyDataPath()).available)
      } catch {
        legacyAvailable = false
      }
    }
    onboardingBoot = await onboardingModule.classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot,
      legacyAvailable,
      logger,
    })
    logger.info("onboarding classified", {
      classification: onboardingBoot.classification,
      status: onboardingBoot.state.status,
      step: onboardingBoot.state.step,
      mode: onboardingBoot.mode,
      repaired: Boolean(onboardingBoot.repaired),
    })
  } catch (error) {
    onboardingBoot = null
    logger.error("onboarding classification failed", { error: error instanceof Error ? error.message : String(error) })
  }

  // Speech helper is started lazily on first use (or when Learning opens) and exits when idle.
  speechService = null

  systemProxy = new systemProxyModule.SystemProxyService(new systemProxyModule.WindowsProxyBackend(), {
    backup: backupProxyOverride,
  })
  try {
    const proxyStatus = systemProxy.getStatus()
    logger.info("system proxy checked", {
      state: proxyStatus.state,
      proxyEnabled: proxyStatus.proxyEnabled,
      needsLoopbackBypass: proxyStatus.needsLoopbackBypass,
      pacConfigured: proxyStatus.pacConfigured,
      supported: proxyStatus.supported,
    })
  } catch (error) {
    logger.warn("system proxy check failed", { error: error instanceof Error ? error.message : String(error) })
  }

  const storedDictionaryPath = await database.read((db) => repositoryModule.getSetting(db, "dictionaryPath"))
  activeDictionaryPath =
    typeof storedDictionaryPath === "string" && storedDictionaryPath.trim()
      ? storedDictionaryPath.trim()
      : pathsModule.resolveDictionaryPath()

  const storedPort = await database.read((db) => repositoryModule.getSetting(db, "bridgePort"))
  const preferredPort =
    typeof storedPort === "number" && Number.isFinite(storedPort) ? Math.trunc(storedPort) : DEFAULT_BRIDGE_PORT
  try {
    const probe = await portCheckModule.probePort(preferredPort)
    if (probe.occupied) {
      bridgePortConflict = probe
      logger.warn("bridge preferred port occupied", { port: probe.port, legacyBridge: probe.legacyBridge })
    }
  } catch (error) {
    logger.warn("bridge port probe failed", { error: error instanceof Error ? error.message : String(error) })
  }

  try {
    bridgeHandle = await bridgeModule.startAppBridge({
      database,
      dictionaryPath: activeDictionaryPath,
      logger,
      onChange: (reason) => notifyHistoryChanged(reason),
      onBridgeEvent: recordBridgeEvent,
      generate: (prompt) =>
        aiRuntimeModule.generateWithDefaultModel(
          { database, secretStore, sessionId: providerSessionId, logger },
          prompt,
        ),
    })
    bridgeTokenCache = bridgeHandle.token
    bridgeError = null
    if (bridgeHandle.port !== preferredPort && !bridgePortConflict) {
      bridgePortConflict = { port: preferredPort, occupied: true, legacyBridge: false }
    }
  } catch (error) {
    bridgeError = error instanceof Error ? error.message : String(error)
    logger.error("bridge failed to start", { error: bridgeError })
  }

  core = {
    APP_VERSION: pathsModule.APP_VERSION,
    paths: pathsModule,
    repository: repositoryModule,
    getSetting: repositoryModule.getSetting,
    setSetting: repositoryModule.setSetting,
    backup: backupModule,
    backupLocalDatabase: backupModule.backupLocalDatabase,
    LocalDatabase: dbModule.LocalDatabase,
    detectLegacy: legacyModule.detectLegacy,
    getEventById: repositoryModule.getEventById,
    queryHistory: repositoryModule.queryHistory,
    importLegacyIntoLocal: legacyModule.importLegacyIntoLocal,
    resolveLegacyDataPath: pathsModule.resolveLegacyDataPath,
    goal: goalModule,
    dictionaryInfo: dictionaryInfoModule,
    dictionaryLibrary: dictionaryLibraryModule,
    dictionaryRegistry: dictionaryRegistryModule,
    providers: providersModule,
    aiAdapter: aiAdapterModule,
    aiRuntime: aiRuntimeModule,
    bridgeRuntime: bridgeModule,
    learning: learningModule,
    onboarding: onboardingModule,
    browserDetect: browserDetectModule,
  }

  registerIpc()
  Menu.setApplicationMenu(null)
  createTray()
  await createMainWindow()
  updateTrayMenu()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    void showMainWindow()
  })
  app.on("activate", () => {
    void showMainWindow()
  })

  app.whenReady().then(boot).catch((error) => {
    try {
      logger?.error("app boot failed", { error: error instanceof Error ? error.message : String(error) })
      fs.appendFileSync(
        path.join(HERE, "..", "boot-error.log"),
        `${new Date().toISOString()} ${error instanceof Error ? error.stack : String(error)}\n`,
        "utf8",
      )
    } catch {
      // ignore
    }
    app.quit()
  })

  app.on("window-all-closed", () => {
    if (isQuitting || !tray) app.quit()
  })

  app.on("before-quit", (event) => {
    isQuitting = true
    if (shutdownComplete) return
    event.preventDefault()
    shutdown()
      .catch(() => undefined)
      .finally(() => {
        shutdownComplete = true
        app.quit()
      })
  })

  process.on("uncaughtException", (error) => {
    logger?.error("uncaught exception", { error: error instanceof Error ? error.message : String(error) })
  })
  process.on("unhandledRejection", (reason) => {
    logger?.error("unhandled rejection", { error: reason instanceof Error ? reason.message : String(reason) })
  })
}
