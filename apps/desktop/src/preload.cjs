const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("englishLearning", {
  bootstrap: () => ipcRenderer.invoke("app:bootstrap"),
  historySnapshot: (options) => ipcRenderer.invoke("history:snapshot", options),
  historyGet: (id) => ipcRenderer.invoke("history:get", id),
  legacyDetect: () => ipcRenderer.invoke("legacy:detect"),
  legacyImport: () => ipcRenderer.invoke("legacy:import"),
  pairingStatus: () => ipcRenderer.invoke("pairing:status"),
  pairingRevealToken: () => ipcRenderer.invoke("pairing:reveal-token"),
  pairingCopyToken: () => ipcRenderer.invoke("pairing:copy-token"),
  openDataFolder: () => ipcRenderer.invoke("app:open-data-folder"),
  backupDatabase: () => ipcRenderer.invoke("data:backup"),
  copyText: (text) => ipcRenderer.invoke("app:copy-text", text),
  onHistoryChanged: (callback) => {
    if (typeof callback !== "function") return
    ipcRenderer.on("history:changed", (_event, payload) => callback(payload || {}))
  },
})
