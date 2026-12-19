import electron from "electron"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const { app, BrowserWindow, Menu, clipboard, ipcMain, shell } = electron
const HERE = path.dirname(fileURLToPath(import.meta.url))
const loadCore = (name) => import(pathToFileURL(path.join(HERE, "core", name)).href)

let paths
let logger
let database
let bridgeHandle
let bridgeError = null
let bridgeTokenCache = ""
let mainWindow = null
let legacyImportInFlight = false
let historyNotifyTimer = null
let shutdownComplete = false
let shuttingDown = false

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
  logger?.info("app stopped")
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

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    title: "English Learning",
    backgroundColor: "#f4f0e5",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault())
  mainWindow.once("ready-to-show", () => {
    mainWindow?.show()
    mainWindow?.focus()
  })
  mainWindow.on("closed", () => {
    mainWindow = null
  })

  await mainWindow.loadFile(path.join(HERE, "renderer", "index.html"))
}

function registerIpc(core) {
  const {
    APP_VERSION,
    backupLocalDatabase,
    detectLegacy,
    getEventById,
    queryHistory,
    importLegacyIntoLocal,
    resolveLegacyOpenCodeDbPath,
  } = core

  ipcMain.handle("app:bootstrap", async () => ({
    version: APP_VERSION,
    electron: process.versions.electron,
    node: process.versions.node,
    dataDir: paths.dataDir,
    dbPath: paths.dbPath,
    bridge: {
      running: Boolean(bridgeHandle),
      port: bridgeHandle?.port ?? null,
      url: bridgeHandle?.url ?? null,
      dictionaryAvailable: bridgeHandle?.dictionaryAvailable ?? false,
      error: bridgeError,
    },
  }))

  ipcMain.handle("app:open-data-folder", async () => {
    const error = await shell.openPath(paths.dataDir)
    return error ? { ok: false, message: error } : { ok: true }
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

  ipcMain.handle("legacy:detect", async () => detectLegacy(resolveLegacyOpenCodeDbPath()))

  ipcMain.handle("legacy:import", async () => {
    if (legacyImportInFlight) return { ok: false, code: "IMPORT_IN_PROGRESS", message: "正在导入，请稍候。" }
    legacyImportInFlight = true
    try {
      const sourcePath = resolveLegacyOpenCodeDbPath()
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
    }
  })

  ipcMain.handle("pairing:reveal-token", async () => {
    return bridgeHandle?.token ?? ""
  })

  ipcMain.handle("pairing:copy-token", async () => {
    if (!bridgeHandle?.token) return { ok: false, message: "桥接尚未启动。" }
    clipboard.writeText(bridgeHandle.token)
    return { ok: true }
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
}

async function boot() {
  const [pathsModule, dbModule, loggerModule, repositoryModule, legacyModule, bridgeModule, backupModule] =
    await Promise.all([
      loadCore("paths.ts"),
      loadCore("db.ts"),
      loadCore("logger.ts"),
      loadCore("repository.ts"),
      loadCore("legacy-import.ts"),
      loadCore("bridge-runtime.ts"),
      loadCore("backup.ts"),
    ])

  paths = pathsModule.ensureAppPaths()
  logger = loggerModule.createLogger(paths.logsDir, {
    secrets: () => [process.env.OPENCODE_API_KEY, bridgeTokenCache],
  })
  logger.info("app starting", { version: pathsModule.APP_VERSION, electron: process.versions.electron, node: process.versions.node })

  database = new dbModule.LocalDatabase(paths.dbPath)

  try {
    bridgeHandle = await bridgeModule.startAppBridge({
      database,
      dictionaryPath: pathsModule.resolveDictionaryPath(),
      logger,
      onChange: (reason) => notifyHistoryChanged(reason),
    })
    bridgeTokenCache = bridgeHandle.token
    bridgeError = null
  } catch (error) {
    bridgeError = error instanceof Error ? error.message : String(error)
    logger.error("bridge failed to start", { error: bridgeError })
  }

  registerIpc({
    APP_VERSION: pathsModule.APP_VERSION,
    backupLocalDatabase: backupModule.backupLocalDatabase,
    detectLegacy: legacyModule.detectLegacy,
    getEventById: repositoryModule.getEventById,
    queryHistory: repositoryModule.queryHistory,
    importLegacyIntoLocal: legacyModule.importLegacyIntoLocal,
    resolveLegacyOpenCodeDbPath: pathsModule.resolveLegacyOpenCodeDbPath,
  })

  Menu.setApplicationMenu(null)
  await createMainWindow()
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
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
    app.quit()
  })

  app.on("before-quit", (event) => {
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
