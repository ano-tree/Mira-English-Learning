import { execFileSync } from "node:child_process"

export const INTERNET_SETTINGS_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
export const LOOPBACK_BYPASS_RULE = "127.0.0.1;localhost"

export type SystemProxyState = "unsupported" | "off" | "bypassed" | "missing" | "pac"

export interface ProxySnapshot {
  supported: boolean
  proxyEnable: boolean
  proxyServer: string
  proxyOverride: string
  autoConfigUrl: string
  envProxy: boolean
}

export interface SystemProxyStatus {
  supported: boolean
  state: SystemProxyState
  proxyEnabled: boolean
  proxyServer: string | null
  autoConfigUrl: string | null
  pacConfigured: boolean
  hasLoopbackBypass: boolean
  needsLoopbackBypass: boolean
  missingTokens: string[]
  envProxyConfigured: boolean
  loopbackRule: string
}

export interface SystemProxyBackend {
  readSnapshot(): ProxySnapshot
  writeOverride(value: string): void
  refresh(): void
}

export interface EnsureLoopbackResult {
  ok: boolean
  changed: boolean
  addedTokens: string[]
  backupPath?: string
  status: SystemProxyStatus
  message: string
}

export interface SystemProxyServiceOptions {
  backup?: (oldOverride: string) => string | undefined
}

function overrideTokens(override: string): string[] {
  return String(override ?? "")
    .split(";")
    .map((token) => token.trim())
    .filter(Boolean)
}

function hasLocalhostBypass(tokens: string[]): boolean {
  return tokens.some((token) => token.toLowerCase() === "localhost")
}

function hasIpv4LoopbackBypass(tokens: string[]): boolean {
  return tokens.some((token) => {
    const lower = token.toLowerCase()
    return lower === "127.0.0.1" || lower === "127.*" || lower === "127.0.0.0/8"
  })
}

export function analyzeProxySnapshot(snapshot: ProxySnapshot): SystemProxyStatus {
  const tokens = overrideTokens(snapshot.proxyOverride)
  const localOk = hasLocalhostBypass(tokens)
  const ipv4Ok = hasIpv4LoopbackBypass(tokens)
  const missingTokens: string[] = []
  if (!localOk) missingTokens.push("localhost")
  if (!ipv4Ok) missingTokens.push("127.0.0.1")
  const pacConfigured = Boolean(snapshot.autoConfigUrl)
  const proxyEnabled = Boolean(snapshot.supported && (snapshot.proxyEnable || pacConfigured))
  let state: SystemProxyState
  if (!snapshot.supported) state = "unsupported"
  else if (!proxyEnabled) state = "off"
  else if (pacConfigured) state = "pac"
  else if (missingTokens.length > 0) state = "missing"
  else state = "bypassed"
  return {
    supported: snapshot.supported,
    state,
    proxyEnabled,
    proxyServer: snapshot.proxyEnable && snapshot.proxyServer ? snapshot.proxyServer : null,
    autoConfigUrl: snapshot.autoConfigUrl || null,
    pacConfigured,
    hasLoopbackBypass: localOk && ipv4Ok,
    needsLoopbackBypass: state === "missing",
    missingTokens,
    envProxyConfigured: snapshot.envProxy,
    loopbackRule: LOOPBACK_BYPASS_RULE,
  }
}

export function ensureLoopbackTokens(override: string): { value: string; addedTokens: string[] } {
  const tokens = overrideTokens(override)
  const addedTokens: string[] = []
  if (!hasLocalhostBypass(tokens)) addedTokens.push("localhost")
  if (!hasIpv4LoopbackBypass(tokens)) addedTokens.push("127.0.0.1")
  if (addedTokens.length === 0) return { value: override, addedTokens: [] }
  const base = String(override ?? "").trim().replace(/;+$/, "")
  return {
    value: base ? `${base};${addedTokens.join(";")}` : addedTokens.join(";"),
    addedTokens,
  }
}

function parseRegValue(output: string, name: string): { type: string; value: string } | undefined {
  const pattern = new RegExp(`^\\s*${name}\\s+(REG_[A-Z_]+)(?:\\s+(.*))?$`, "m")
  const match = output.match(pattern)
  if (!match) return undefined
  return { type: match[1], value: (match[2] ?? "").trim() }
}

export function parseProxyPreferenceOutput(output: string, envProxy = false): ProxySnapshot {
  const enableRaw = parseRegValue(output, "ProxyEnable")
  const serverRaw = parseRegValue(output, "ProxyServer")
  const overrideRaw = parseRegValue(output, "ProxyOverride")
  const autoConfigRaw = parseRegValue(output, "AutoConfigURL")
  let proxyEnable = false
  if (enableRaw) {
    const raw = enableRaw.value.trim().toLowerCase()
    proxyEnable = raw.startsWith("0x") ? parseInt(raw, 16) > 0 : raw === "1"
  }
  return {
    supported: true,
    proxyEnable,
    proxyServer: serverRaw?.value ?? "",
    proxyOverride: overrideRaw?.value ?? "",
    autoConfigUrl: autoConfigRaw?.value ?? "",
    envProxy,
  }
}

export class WindowsProxyBackend implements SystemProxyBackend {
  readSnapshot(): ProxySnapshot {
    if (process.platform !== "win32") {
      return { supported: false, proxyEnable: false, proxyServer: "", proxyOverride: "", autoConfigUrl: "", envProxy: false }
    }
    let output = ""
    try {
      output = execFileSync("reg.exe", ["query", INTERNET_SETTINGS_KEY], {
        encoding: "utf8",
        windowsHide: true,
      }) as string
    } catch {
      output = ""
    }
    const envProxy = Boolean(
      process.env.HTTP_PROXY ||
        process.env.HTTPS_PROXY ||
        process.env.ALL_PROXY ||
        process.env.http_proxy ||
        process.env.https_proxy,
    )
    return parseProxyPreferenceOutput(output, envProxy)
  }

  writeOverride(value: string): void {
    if (process.platform !== "win32") throw new Error("系统代理绕过设置只支持 Windows。")
    execFileSync(
      "reg.exe",
      ["add", INTERNET_SETTINGS_KEY, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", value, "/f"],
      { windowsHide: true },
    )
  }

  refresh(): void {
    if (process.platform !== "win32") return
    const script = [
      "Add-Type 'using System; using System.Runtime.InteropServices; public class WinInetRefresh { [DllImport(\"wininet.dll\", SetLastError=true)] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'",
      "[WinInetRefresh]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null",
      "[WinInetRefresh]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null",
    ].join("; ")
    try {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true,
        timeout: 5000,
      })
    } catch {
      // Registry change still applies next time the browser/proxy client refreshes settings.
    }
  }
}

export class SystemProxyService {
  private readonly backend: SystemProxyBackend
  private readonly options: SystemProxyServiceOptions

  constructor(backend: SystemProxyBackend, options: SystemProxyServiceOptions = {}) {
    this.backend = backend
    this.options = options
  }

  getStatus(): SystemProxyStatus {
    return analyzeProxySnapshot(this.backend.readSnapshot())
  }

  ensureLoopbackBypass(): EnsureLoopbackResult {
    const before = this.backend.readSnapshot()
    const beforeStatus = analyzeProxySnapshot(before)
    if (!before.supported) {
      return {
        ok: false,
        changed: false,
        addedTokens: [],
        status: beforeStatus,
        message: "当前系统不支持自动修改代理绕过设置，请手动把 127.0.0.1 与 localhost 加入代理直连列表。",
      }
    }
    const { value, addedTokens } = ensureLoopbackTokens(before.proxyOverride)
    if (addedTokens.length === 0) {
      const message =
        beforeStatus.state === "off"
          ? "当前未检测到系统代理开启；本机直连地址已就绪。"
          : "127.0.0.1 与 localhost 已在代理绕过列表中，无需修改。若扩展仍连不上，请检查代理软件的 TUN/全局模式，并重启浏览器后再试。"
      return {
        ok: true,
        changed: false,
        addedTokens: [],
        status: beforeStatus,
        message,
      }
    }

    let backupPath: string | undefined
    try {
      backupPath = this.options.backup?.(before.proxyOverride)
      this.backend.writeOverride(value)
      this.backend.refresh()
    } catch (error) {
      return {
        ok: false,
        changed: false,
        addedTokens: [],
        backupPath,
        status: beforeStatus,
        message: "修改系统代理设置失败，请手动把 127.0.0.1 与 localhost 加入代理直连列表。",
      }
    }

    let afterSnapshot: ProxySnapshot = { ...before, proxyOverride: value }
    try {
      afterSnapshot = this.backend.readSnapshot()
    } catch {
      // Fall back to the value we just wrote when the follow-up read fails.
    }
    const afterStatus = analyzeProxySnapshot(afterSnapshot)
    const stillMissing = addedTokens.filter((token) => afterStatus.missingTokens.includes(token))
    if (stillMissing.length > 0) {
      return {
        ok: false,
        changed: true,
        addedTokens: [],
        backupPath,
        status: afterStatus,
        message: `已写入直连白名单，但重新读取时仍缺少 ${stillMissing.join(" / ")}；请手动检查 Windows 代理绕过设置。`,
      }
    }
    return {
      ok: true,
      changed: true,
      addedTokens,
      backupPath,
      status: afterStatus,
      message:
        afterStatus.state === "off"
          ? `已将 ${addedTokens.join(" / ")} 加入系统代理直连白名单（当前未检测到系统代理开启，以后开启时也会生效）。`
          : `已将 ${addedTokens.join(" / ")} 加入系统代理直连白名单。若浏览器仍连不上，请重启 Edge 后再试；如果开启过代理软件的 TUN/增强模式，请把 127.0.0.1 设为直连。`,
    }
  }
}
