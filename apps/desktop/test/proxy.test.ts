import { strict as assert } from "node:assert"
import { test } from "node:test"

import {
  LOOPBACK_BYPASS_RULE,
  SystemProxyService,
  analyzeProxySnapshot,
  ensureLoopbackTokens,
  parseProxyPreferenceOutput,
  type ProxySnapshot,
  type SystemProxyBackend,
} from "../src/core/system-proxy.ts"

function snapshot(overrides: Partial<ProxySnapshot> = {}): ProxySnapshot {
  return {
    supported: true,
    proxyEnable: true,
    proxyServer: "127.0.0.1:7897",
    proxyOverride: "",
    autoConfigUrl: "",
    envProxy: false,
    ...overrides,
  }
}

function fakeBackend(initial: ProxySnapshot, behavior: { failWrite?: boolean; ignoreWrite?: boolean } = {}) {
  let current = { ...initial }
  const calls = { writes: [] as string[], refreshes: 0, backups: [] as string[] }
  const backend: SystemProxyBackend = {
    readSnapshot: () => ({ ...current }),
    writeOverride: (value: string) => {
      if (behavior.failWrite) throw new Error("registry write denied")
      calls.writes.push(value)
      if (!behavior.ignoreWrite) current = { ...current, proxyOverride: value }
    },
    refresh: () => {
      calls.refreshes += 1
    },
  }
  const service = new SystemProxyService(backend, {
    backup: (oldOverride: string) => {
      calls.backups.push(oldOverride)
      return "backups/system-proxy-override-test.json"
    },
  })
  return { service, calls, current: () => current }
}

test("proxy: parses Windows Internet Settings output and treats stale ProxyServer as off", () => {
  const output = [
    "",
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
    "    ProxyEnable    REG_DWORD    0x1",
    "    ProxyServer    REG_SZ    127.0.0.1:7897",
    "    ProxyOverride    REG_SZ    localhost;127.*;192.168.*;<local>",
    "",
  ].join("\r\n")
  const parsed = parseProxyPreferenceOutput(output, false)
  assert.equal(parsed.supported, true)
  assert.equal(parsed.proxyEnable, true)
  assert.equal(parsed.proxyServer, "127.0.0.1:7897")
  assert.equal(parsed.proxyOverride, "localhost;127.*;192.168.*;<local>")
  assert.equal(parsed.autoConfigUrl, "")
  assert.equal(analyzeProxySnapshot(parsed).state, "bypassed")

  const stale = parseProxyPreferenceOutput(
    ["    ProxyEnable    REG_DWORD    0x0", "    ProxyServer    REG_SZ    127.0.0.1:7897", "    ProxyOverride    REG_SZ    "].join("\r\n"),
  )
  const staleStatus = analyzeProxySnapshot(stale)
  assert.equal(staleStatus.state, "off")
  assert.equal(staleStatus.proxyEnabled, false)
  assert.equal(staleStatus.proxyServer, null)
  assert.equal(staleStatus.needsLoopbackBypass, false)
})

test("proxy: classifies unsupported, off, missing, PAC and bypassed states", () => {
  assert.equal(analyzeProxySnapshot(snapshot({ supported: false })).state, "unsupported")

  const off = analyzeProxySnapshot(snapshot({ proxyEnable: false }))
  assert.equal(off.state, "off")
  assert.equal(off.proxyEnabled, false)

  const missingBoth = analyzeProxySnapshot(snapshot({ proxyOverride: "192.168.*;<local>" }))
  assert.equal(missingBoth.state, "missing")
  assert.equal(missingBoth.needsLoopbackBypass, true)
  assert.deepEqual(missingBoth.missingTokens, ["localhost", "127.0.0.1"])
  assert.equal(missingBoth.loopbackRule, LOOPBACK_BYPASS_RULE)

  const missingLocalhost = analyzeProxySnapshot(snapshot({ proxyOverride: "127.*;192.168.*" }))
  assert.deepEqual(missingLocalhost.missingTokens, ["localhost"])

  const missingIpv4 = analyzeProxySnapshot(snapshot({ proxyOverride: "localhost;192.168.*" }))
  assert.deepEqual(missingIpv4.missingTokens, ["127.0.0.1"])

  const onlyLocalTag = analyzeProxySnapshot(snapshot({ proxyOverride: "<local>" }))
  assert.equal(onlyLocalTag.hasLoopbackBypass, false)
  assert.deepEqual(onlyLocalTag.missingTokens, ["localhost", "127.0.0.1"])

  const pac = analyzeProxySnapshot(snapshot({ proxyEnable: false, autoConfigUrl: "http://127.0.0.1:7897/pac" }))
  assert.equal(pac.state, "pac")
  assert.equal(pac.proxyEnabled, true)
  assert.equal(pac.pacConfigured, true)
  assert.equal(pac.needsLoopbackBypass, false)

  const bypassed = analyzeProxySnapshot(snapshot({ proxyOverride: "localhost;127.0.0.1;192.168.*" }))
  assert.equal(bypassed.state, "bypassed")
  assert.equal(bypassed.needsLoopbackBypass, false)
})

test("proxy: appends missing loopback entries without dropping existing rules", () => {
  assert.deepEqual(ensureLoopbackTokens(""), { value: "localhost;127.0.0.1", addedTokens: ["localhost", "127.0.0.1"] })
  assert.deepEqual(ensureLoopbackTokens("192.168.*;10.*;"), {
    value: "192.168.*;10.*;localhost;127.0.0.1",
    addedTokens: ["localhost", "127.0.0.1"],
  })
  assert.deepEqual(ensureLoopbackTokens("localhost;127.*;192.168.*"), {
    value: "localhost;127.*;192.168.*",
    addedTokens: [],
  })
  assert.deepEqual(ensureLoopbackTokens("127.0.0.1;192.168.*"), {
    value: "127.0.0.1;192.168.*;localhost",
    addedTokens: ["localhost"],
  })
  assert.deepEqual(ensureLoopbackTokens("<local>"), {
    value: "<local>;localhost;127.0.0.1",
    addedTokens: ["localhost", "127.0.0.1"],
  })
})

test("proxy: service backs up before writing, verifies after refresh, and is idempotent", () => {
  const { service, calls } = fakeBackend(snapshot({ proxyOverride: "192.168.*;<local>" }))
  const before = service.getStatus()
  assert.equal(before.state, "missing")

  const first = service.ensureLoopbackBypass()
  assert.equal(first.ok, true)
  assert.equal(first.changed, true)
  assert.deepEqual(first.addedTokens, ["localhost", "127.0.0.1"])
  assert.equal(first.backupPath, "backups/system-proxy-override-test.json")
  assert.equal(first.status.state, "bypassed")
  assert.deepEqual(calls.backups, ["192.168.*;<local>"])
  assert.deepEqual(calls.writes, ["192.168.*;<local>;localhost;127.0.0.1"])
  assert.equal(calls.refreshes, 1)
  assert.match(first.message, /已将 localhost \/ 127\.0\.0\.1 加入系统代理直连白名单/)

  const second = service.ensureLoopbackBypass()
  assert.equal(second.ok, true)
  assert.equal(second.changed, false)
  assert.deepEqual(second.addedTokens, [])
  assert.equal(second.status.state, "bypassed")
  assert.equal(calls.backups.length, 1)
  assert.equal(calls.writes.length, 1)
  assert.equal(calls.refreshes, 1)
  assert.match(second.message, /无需修改/)
})

test("proxy: service reports failures without pretending the bypass was written", () => {
  const denied = fakeBackend(snapshot({ proxyOverride: "192.168.*" }), { failWrite: true })
  const deniedResult = denied.service.ensureLoopbackBypass()
  assert.equal(deniedResult.ok, false)
  assert.equal(deniedResult.changed, false)
  assert.deepEqual(deniedResult.addedTokens, [])
  assert.equal(deniedResult.status.state, "missing")
  assert.equal(denied.calls.refreshes, 0)
  assert.match(deniedResult.message, /手动把 127\.0\.0\.1 与 localhost 加入/)

  const ignored = fakeBackend(snapshot({ proxyOverride: "192.168.*" }), { ignoreWrite: true })
  const ignoredResult = ignored.service.ensureLoopbackBypass()
  assert.equal(ignoredResult.ok, false)
  assert.equal(ignoredResult.changed, true)
  assert.deepEqual(ignoredResult.addedTokens, [])
  assert.equal(ignoredResult.status.state, "missing")
  assert.match(ignoredResult.message, /仍缺少 localhost \/ 127\.0\.0\.1/)

  const unsupportedBackend: SystemProxyBackend = {
    readSnapshot: () => snapshot({ supported: false }),
    writeOverride: () => {
      throw new Error("must not write")
    },
    refresh: () => {
      throw new Error("must not refresh")
    },
  }
  const unsupported = new SystemProxyService(unsupportedBackend).ensureLoopbackBypass()
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.status.state, "unsupported")
  assert.match(unsupported.message, /手动把 127\.0\.0\.1 与 localhost 加入/)
})
