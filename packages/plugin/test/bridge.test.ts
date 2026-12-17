import { strict as assert } from "node:assert"
import { test } from "node:test"
import { startBridge, type BridgeHandle } from "../src/core/bridge.ts"
import { VERSION } from "../src/core/constants.ts"
import { VocabService } from "../src/core/service.ts"
import type { KV } from "../src/core/store.ts"

class MemoryKV implements KV {
  data = new Map<string, string>()
  async get(key: string): Promise<unknown> {
    const raw = this.data.get(key)
    return raw === undefined ? undefined : JSON.parse(raw)
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, JSON.stringify(value))
  }
}

const TOKEN = "test-token-123"
const TRANSLATION_JSON = JSON.stringify({
  headword: "bound",
  phonetic: { uk: "/baʊnd/", us: "/baʊnd/" },
  translation: "一定的；有义务的",
  senses: [{ partOfSpeech: "adj.", definitions: ["bound to do sth 一定会做某事"] }],
  examples: [{ en: "The prisoner is bound to face his execution.", zh: "那名囚犯必将面临处决。" }],
})

async function setup(): Promise<{ bridge: BridgeHandle; service: VocabService }> {
  const service = new VocabService({
    kv: new MemoryKV(),
    generate: async (prompt) => (prompt.includes("The learner asks") ? "追问的回答" : TRANSLATION_JSON),
  })
  const bridge = await startBridge({ service, token: TOKEN, port: 0 })
  return { bridge, service }
}

test("bridge auth, health, CORS and origin rules", async (t) => {
  const { bridge } = await setup()
  t.after(() => bridge.close())
  const base = bridge.url

  const health = await fetch(`${base}/v1/health`, { headers: { Origin: "chrome-extension://abcdefghijklmnop" } })
  assert.equal(health.status, 200)
  assert.equal(health.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnop")
  const healthBody = (await health.json()) as Record<string, unknown>
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.name, "english-vocab-bridge")
  assert.equal(healthBody.port, bridge.port)

  const noToken = await fetch(`${base}/v1/status`)
  assert.equal(noToken.status, 401)
  assert.equal(((await noToken.json()) as { error: { code: string } }).error.code, "UNAUTHORIZED")

  const wrongToken = await fetch(`${base}/v1/status`, { headers: { Authorization: "Bearer nope" } })
  assert.equal(wrongToken.status, 401)

  const status = await fetch(`${base}/v1/status`, { headers: { Authorization: `Bearer ${TOKEN}` } })
  assert.equal(status.status, 200)
  assert.equal(((await status.json()) as { version: string }).version, VERSION)

  const evil = await fetch(`${base}/v1/status`, {
    headers: { Authorization: `Bearer ${TOKEN}`, Origin: "https://evil.example" },
  })
  assert.equal(evil.status, 403)
  assert.equal(evil.headers.get("access-control-allow-origin"), null)

  const preflight = await fetch(`${base}/v1/translate`, {
    method: "OPTIONS",
    headers: { Origin: "chrome-extension://abcdefghijklmnop", "Access-Control-Request-Method": "POST" },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get("access-control-allow-origin"), "chrome-extension://abcdefghijklmnop")
  assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /Authorization/)

  const evilPreflight = await fetch(`${base}/v1/translate`, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
  })
  assert.equal(evilPreflight.status, 403)
})

test("bridge translate, history, ask, profile and error paths", async (t) => {
  const { bridge } = await setup()
  t.after(() => bridge.close())
  const base = bridge.url
  const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Origin: "chrome-extension://abcdefghijklmnop" }

  const translated = await fetch(`${base}/v1/translate`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      text: "  bound  ",
      context: { sentence: "The prisoner is bound to face his execution." },
      source: { title: "Demo", url: "https://example.com/demo", app: "chrome" },
    }),
  })
  assert.equal(translated.status, 200)
  const translateBody = (await translated.json()) as { ok: boolean; event: { id: string; text: string }; result: { kind: string; headword: string } }
  assert.equal(translateBody.ok, true)
  assert.equal(translateBody.event.text, "bound")
  assert.equal(translateBody.result.kind, "translation")
  assert.equal(translateBody.result.headword, "bound")

  const history = await fetch(`${base}/v1/history?type=word`, { headers: auth })
  const historyBody = (await history.json()) as { items: Array<{ key: string; count: number; latestEventId: string }>; total: number }
  assert.equal(historyBody.total, 1)
  assert.equal(historyBody.items[0].key, "bound")

  const detail = await fetch(`${base}/v1/history/${encodeURIComponent(translateBody.event.id)}`, { headers: auth })
  assert.equal(detail.status, 200)
  assert.equal(((await detail.json()) as { event: { id: string } }).event.id, translateBody.event.id)

  const missing = await fetch(`${base}/v1/history/does-not-exist`, { headers: auth })
  assert.equal(missing.status, 404)

  const explained = await fetch(`${base}/v1/explain`, { method: "POST", headers: auth, body: JSON.stringify({ text: "bound to" }) })
  assert.equal(explained.status, 200)

  const asked = await fetch(`${base}/v1/ask`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "bound to", question: "怎么用？" }),
  })
  const askBody = (await asked.json()) as { result: { kind: string; question: string } }
  assert.equal(asked.status, 200)
  assert.equal(askBody.result.kind, "ask")
  assert.equal(askBody.result.question, "怎么用？")

  const badJson = await fetch(`${base}/v1/translate`, { method: "POST", headers: auth, body: "{oops" })
  assert.equal(badJson.status, 400)
  assert.equal(((await badJson.json()) as { error: { code: string } }).error.code, "INVALID_JSON")

  const badText = await fetch(`${base}/v1/translate`, { method: "POST", headers: auth, body: JSON.stringify({ text: "中文" }) })
  assert.equal(badText.status, 400)
  assert.equal(((await badText.json()) as { error: { code: string } }).error.code, "INVALID_TEXT")

  const profile = await fetch(`${base}/v1/profile`, { method: "PUT", headers: auth, body: JSON.stringify({ goal: "读懂 AI 论文" }) })
  assert.equal(((await profile.json()) as { profile: { goal: string } }).profile.goal, "读懂 AI 论文")
  const profileGet = await fetch(`${base}/v1/profile`, { headers: auth })
  assert.equal(((await profileGet.json()) as { profile: { goal: string } }).profile.goal, "读懂 AI 论文")

  const unknown = await fetch(`${base}/v1/nope`, { headers: auth })
  assert.equal(unknown.status, 404)
})
