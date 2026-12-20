import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { LocalDatabase } from "../src/core/db.ts"
import { startAppBridge, rotateBridgeToken, ensureBridgeToken, type AppBridgeHandle } from "../src/core/bridge-runtime.ts"
import { getSetting } from "../src/core/repository.ts"

function tempDir(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  })
  return dir
}

test("M5 bridge heartbeat records activity, rejects bad token/origin, and rows do not expose token", async (t) => {
  const tmp = tempDir(t, "el-m5-heartbeat-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  const events: Array<Record<string, unknown>> = []
  const dictionaryPath = path.join(tmp, "missing-dictionary.sqlite")
  let bridge: AppBridgeHandle | undefined
  t.after(async () => {
    if (bridge) await bridge.close().catch(() => undefined)
    await database.close()
  })

  bridge = await startAppBridge({
    database,
    dictionaryPath,
    port: 0,
    onBridgeEvent: (event) => events.push(event),
  })
  const token = bridge.token
  const auth = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Origin: "chrome-extension://abcdefghijklmnop",
  }

  // Health remains unauthenticated.
  const health = await fetch(`${bridge.url}/v1/health`)
  assert.equal(health.status, 200)

  const heartbeat = await fetch(`${bridge.url}/v1/heartbeat`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ version: "0.22.0" }),
  })
  assert.equal(heartbeat.status, 200)
  const heartbeatBody = (await heartbeat.json()) as { ok: boolean; serverTime: string }
  assert.equal(heartbeatBody.ok, true)
  assert.ok(Number.isFinite(Date.parse(heartbeatBody.serverTime)))
  assert.equal(events.at(-1)?.type, "heartbeat")
  assert.equal(events.at(-1)?.version, "0.22.0")
  assert.equal(events.at(-1)?.route, "/v1/heartbeat")
  assert.equal(JSON.stringify(events).includes(token), false)

  const status = await fetch(`${bridge.url}/v1/status`, { headers: { Authorization: `Bearer ${token}` } })
  assert.equal(status.status, 200)
  assert.equal(events.at(-1)?.type, "request")
  assert.equal(events.at(-1)?.route, "/v1/status")

  const wrongMethod = await fetch(`${bridge.url}/v1/heartbeat`, { headers: auth })
  assert.equal(wrongMethod.status, 405)
  assert.equal(events.at(-1)?.type, "request")

  const beforeBadOrigin = events.length
  const badOrigin = await fetch(`${bridge.url}/v1/heartbeat`, {
    method: "POST",
    headers: { ...auth, Origin: "https://evil.example" },
    body: JSON.stringify({ version: "0.22.0" }),
  })
  assert.equal(badOrigin.status, 403)
  assert.equal(events.length, beforeBadOrigin, "origin rejection must not be recorded as extension auth failure")

  const wrongToken = await fetch(`${bridge.url}/v1/heartbeat`, {
    method: "POST",
    headers: { ...auth, Authorization: "Bearer not-the-token" },
    body: JSON.stringify({ version: "0.22.0" }),
  })
  assert.equal(wrongToken.status, 401)
  assert.equal(events.at(-1)?.type, "auth_failed")
  assert.equal(events.at(-1)?.route, "/v1/heartbeat")
  assert.equal(JSON.stringify(events).includes("not-the-token"), false)
})

test("M5 rotating token persists a fresh token, invalidates the old bridge and keeps security rules", async (t) => {
  const tmp = tempDir(t, "el-m5-rotate-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  const dictionaryPath = path.join(tmp, "missing-dictionary.sqlite")
  let bridge: AppBridgeHandle | undefined
  t.after(async () => {
    if (bridge) await bridge.close().catch(() => undefined)
    await database.close()
  })

  bridge = await startAppBridge({ database, dictionaryPath, port: 0 })
  const oldToken = bridge.token
  assert.equal(oldToken, await ensureBridgeToken(database))
  assert.equal(oldToken.length, 32)

  const status = await fetch(`${bridge.url}/v1/status`, { headers: { Authorization: `Bearer ${oldToken}` } })
  assert.equal(status.status, 200)
  await bridge.close()

  const newToken = await rotateBridgeToken(database)
  assert.equal(newToken.length, 32)
  assert.notEqual(newToken, oldToken)
  assert.equal(await database.read((db) => getSetting<string>(db, "bridgeToken")), newToken)
  assert.equal(await ensureBridgeToken(database), newToken)

  bridge = await startAppBridge({ database, dictionaryPath, port: 0 })
  assert.equal(bridge.token, newToken)
  assert.equal(bridge.port > 0, true)

  const oldRejected = await fetch(`${bridge.url}/v1/status`, { headers: { Authorization: `Bearer ${oldToken}` } })
  assert.equal(oldRejected.status, 401)

  const newAccepted = await fetch(`${bridge.url}/v1/heartbeat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${newToken}`, "Content-Type": "application/json", Origin: "edge-extension://abcdefghijklmnop" },
    body: JSON.stringify({ version: "0.22.0" }),
  })
  assert.equal(newAccepted.status, 200)

  const badOrigin = await fetch(`${bridge.url}/v1/status`, {
    headers: { Authorization: `Bearer ${newToken}`, Origin: "https://example.com" },
  })
  assert.equal(badOrigin.status, 403)
})
