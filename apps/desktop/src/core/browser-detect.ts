import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export type BrowserId = "edge" | "chrome"

export interface DetectedBrowser {
  id: BrowserId
  name: string
  path: string
  installed: boolean
  isDefault: boolean
  extensionsUrl: string
}

export interface BrowserDetectResult {
  ok: true
  defaultBrowser: BrowserId | null
  browsers: DetectedBrowser[]
  checkedAt: string
}

export interface BrowserDetectDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  exists?: (filePath: string) => boolean
  readDefaultProgId?: () => string
  now?: () => Date
}

const BROWSER_DEFS: Array<{
  id: BrowserId
  name: string
  extensionsUrl: string
  paths: (env: NodeJS.ProcessEnv) => string[]
}> = [
  {
    id: "edge",
    name: "Microsoft Edge",
    extensionsUrl: "edge://extensions",
    paths: (env) => {
      const out: string[] = []
      const pf86 = env["ProgramFiles(x86)"] || env.ProgramFilesX86 || "C:\\Program Files (x86)"
      const pf = env.ProgramFiles || "C:\\Program Files"
      const local = env.LOCALAPPDATA || ""
      out.push(path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"))
      out.push(path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"))
      if (local) out.push(path.join(local, "Microsoft", "Edge", "Application", "msedge.exe"))
      return [...new Set(out.map((item) => path.resolve(item)))]
    },
  },
  {
    id: "chrome",
    name: "Google Chrome",
    extensionsUrl: "chrome://extensions",
    paths: (env) => {
      const out: string[] = []
      const pf86 = env["ProgramFiles(x86)"] || env.ProgramFilesX86 || "C:\\Program Files (x86)"
      const pf = env.ProgramFiles || "C:\\Program Files"
      const local = env.LOCALAPPDATA || ""
      out.push(path.join(pf, "Google", "Chrome", "Application", "chrome.exe"))
      out.push(path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"))
      if (local) out.push(path.join(local, "Google", "Chrome", "Application", "chrome.exe"))
      return [...new Set(out.map((item) => path.resolve(item)))]
    },
  },
]

export function browserName(id: BrowserId): string {
  return BROWSER_DEFS.find((entry) => entry.id === id)?.name ?? id
}

export function extensionsUrlFor(id: BrowserId): string {
  return BROWSER_DEFS.find((entry) => entry.id === id)?.extensionsUrl ?? "chrome://extensions"
}

export function defaultBrowserFromProgId(progId: string): BrowserId | null {
  const value = String(progId ?? "").trim().toLowerCase()
  if (!value) return null
  if (value.includes("msedge")) return "edge"
  if (value.includes("chrome")) return "chrome"
  return null
}

export function readDefaultBrowserProgId(): string {
  if (process.platform !== "win32") return ""
  try {
    const output = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice",
        "/v",
        "ProgId",
      ],
      { encoding: "utf8", windowsHide: true, timeout: 4000, stdio: ["ignore", "pipe", "ignore"] },
    )
    const match = String(output).match(/ProgId\s+REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i)
    return match ? match[1].trim() : ""
  } catch {
    return ""
  }
}

/**
 * Detects installed Edge/Chrome builds from common Windows install directories and marks the
 * Windows default browser first. Never launches, closes, or modifies any browser.
 */
export function detectBrowsers(deps: BrowserDetectDeps = {}): BrowserDetectResult {
  const platform = deps.platform ?? process.platform
  const env = deps.env ?? process.env
  const exists = deps.exists ?? ((filePath: string) => fs.existsSync(filePath))
  const now = deps.now ?? (() => new Date())
  if (platform !== "win32") {
    return { ok: true, defaultBrowser: null, browsers: [], checkedAt: now().toISOString() }
  }
  const progId = deps.readDefaultProgId ? deps.readDefaultProgId() : readDefaultBrowserProgId()
  const defaultCandidate = defaultBrowserFromProgId(progId)
  const browsers: DetectedBrowser[] = []
  for (const def of BROWSER_DEFS) {
    const found = def.paths(env).find((filePath) => {
      try {
        return exists(filePath)
      } catch {
        return false
      }
    })
    if (!found) continue
    browsers.push({
      id: def.id,
      name: def.name,
      path: found,
      installed: true,
      isDefault: def.id === defaultCandidate,
      extensionsUrl: def.extensionsUrl,
    })
  }
  // Default browser first; Edge then Chrome when there is no (or an unknown) default.
  const order: BrowserId[] = ["edge", "chrome"]
  browsers.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
    return order.indexOf(a.id) - order.indexOf(b.id)
  })
  const defaultBrowser = browsers.find((entry) => entry.isDefault)?.id ?? null
  return { ok: true, defaultBrowser, browsers, checkedAt: now().toISOString() }
}
