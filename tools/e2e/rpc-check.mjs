import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import assert from "node:assert/strict"
import { OpenCode } from "../../packages/plugin/node_modules/@opencode/client/dist/promise/index.js"
import { EnglishVocab } from "../../packages/plugin/src/rpc.ts"

const service = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config", "opencode", "service.json"), "utf8"))
const info = await (await fetch("http://127.0.0.1:28894/api/info")).status
void info
const basic = Buffer.from(`opencode:${service.password}`).toString("base64")
const client = OpenCode.make({ baseUrl: "http://127.0.0.1:28894", headers: { Authorization: `Basic ${basic}` } })
const rpc = client.rpc(EnglishVocab)

const status = await rpc.status({})
console.log("RPC status:", JSON.stringify({ version: status.version, bridgeUrl: status.bridgeUrl, bridgePort: status.bridgePort, eventCount: status.eventCount, tokenLength: status.token?.length }))
assert.equal(status.version, "0.11.1")
assert.match(status.bridgeUrl, /^http:\/\/127\.0\.0\.1:37821$/)
assert.ok(status.token.length >= 16)
assert.ok(status.goal.length > 0)

const list = await rpc.historyList({ query: "bound", limit: 20 })
console.log("RPC historyList:", JSON.stringify({ total: list.total, keys: list.items.map((item) => `${item.key} (${item.type}, x${item.count}, last=${item.lastAction})`) }))
assert.ok(list.total >= 4)
assert.equal(list.items[0].key, "bound")
assert.equal(list.items[0].count, list.total)

const words = await rpc.historyList({ type: "word" })
assert.ok(words.items.length >= 1)
assert.ok(words.items.some((item) => item.key === "bound"))
const sentences = await rpc.historyList({ type: "sentence" })
assert.equal(sentences.items.length, 0)
const search = await rpc.historyList({ query: "bound to" })
assert.ok(search.total >= 1)

const detail = await rpc.historyGet({ id: list.items[0].latestEventId })
console.log("RPC historyGet:", JSON.stringify({ id: detail.event.id, action: detail.event.action, hasResult: !!detail.event.result, keys: Object.keys(detail.event.result) }))
assert.equal(detail.event.action, "ask")
assert.ok(detail.event.context?.sentence)

let notFound = false
try {
  await rpc.historyGet({ id: "does-not-exist" })
} catch (error) {
  notFound = true
  console.log("RPC not_found error OK:", error?.message || String(error))
}
assert.equal(notFound, true)

const readonly = process.argv.includes("--readonly")
if (readonly) {
  console.log("RPC CHECK PASSED (readonly: skipped live write/event check)")
  process.exit(0)
}

// Event emission check: trigger an RPC historyChanged through a real translate via the bridge and listen on RPC.
const events = []
const unsubscribe = rpc.events.on("historyChanged", (event) => {
  events.push(event)
})
await new Promise((resolve) => setTimeout(resolve, 300))
const beforeEvent = await rpc.historyList({ query: "idempotent" })
const token = status.token
const response = await fetch("http://127.0.0.1:37821/v1/translate", {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ text: "idempotent", type: "word" }),
})
const body = await response.json()
assert.equal(response.status, 200)
await new Promise((resolve) => setTimeout(resolve, 900))
console.log("RPC historyChanged events:", events.length, events.map((e) => `${e.type}:${e.data?.reason}`).join(","))
unsubscribe()
const after = await rpc.historyList({ query: "idempotent" })
console.log("RPC after live event:", JSON.stringify({ total: after.total, item: after.items[0]?.key, preview: after.items[0]?.preview?.slice(0, 40) }))
assert.equal(after.total, beforeEvent.total + 1)

console.log("RPC CHECK PASSED")
