import { strict as assert } from "node:assert"
import { test } from "node:test"
import { DEFAULT_GOAL } from "../src/core/constants.ts"
import plugin from "../src/index.ts"

const TOKEN = "plugin-test-token"
const TRANSLATION_JSON = JSON.stringify({
  headword: "bound",
  phonetic: { uk: "/baʊnd/", us: "/baʊnd/" },
  translation: "一定的；有义务的",
  senses: [{ partOfSpeech: "adj.", definitions: ["bound to do sth 一定会做某事"] }],
  examples: [{ en: "The prisoner is bound to face his execution.", zh: "那名囚犯必将面临处决。" }],
})

test("server plugin wires storage, bridge, RPC and cleanup", async (t) => {
  const storage = new Map<string, unknown>()
  const emitted: Array<{ name: string; data: unknown }> = []
  let registered: { handlers: Record<string, (...args: unknown[]) => Promise<unknown>> } | undefined
  let disposed = false
  const prompts: string[] = []

  const ctx = {
    options: {
      bridgePort: 0,
      bridgeToken: TOKEN,
      // Keep this test deterministic: missing dictionary -> existing AI fallback path.
      dictionaryPath: "C:\\__opencode_english_vocab_no_such_dict__\\dictionary.sqlite",
    },
    location: { directory: "D:\\workspace\\english-vocab" },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
      scan: async () => ({ entries: [] }),
    },
    experimental: {
      generate: {
        text: async ({ prompt }: { prompt: string }) => {
          prompts.push(prompt)
          return { text: TRANSLATION_JSON }
        },
      },
    },
    rpc: {
      register: async (_definition: unknown, handlers: Record<string, (...args: unknown[]) => Promise<unknown>>) => {
        registered = { handlers }
        return {
          events: {
            emit: async (name: string, data: unknown) => {
              emitted.push({ name, data })
            },
          },
          dispose: async () => {
            disposed = true
          },
        }
      },
    },
  }

  const cleanup = await plugin.setup(ctx as never)
  assert.ok(registered, "RPC handlers must be registered")
  assert.ok(typeof cleanup === "function", "setup must return a cleanup function")
  t.after(() => cleanup?.())

  const status = (await registered.handlers.status({})) as { bridgeUrl: string; bridgePort: number; token: string; eventCount: number; goal: string }
  assert.equal(status.token, TOKEN)
  assert.match(status.bridgeUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(status.bridgePort > 0)
  assert.equal(status.goal, DEFAULT_GOAL, "default learning goal should be seeded")
  assert.equal(status.eventCount, 0)
  // generated token is persisted for the GUI / later restarts
  const settings = storage.get("settings") as { bridgeToken?: string }
  assert.equal(settings.bridgeToken, TOKEN)
  const profile = storage.get("profile") as { goal: string }
  assert.equal(profile.goal, DEFAULT_GOAL)

  const health = await fetch(`${status.bridgeUrl}/v1/health`)
  assert.equal(health.status, 200)

  const translate = await fetch(`${status.bridgeUrl}/v1/translate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", Origin: "chrome-extension://abcdefghijklmnop" },
    body: JSON.stringify({ text: "bound", context: { sentence: "The prisoner is bound to face his execution." } }),
  })
  assert.equal(translate.status, 200)
  const body = (await translate.json()) as { result: { headword: string } }
  assert.equal(body.result.headword, "bound")
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].includes("bound to"))
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].name, "historyChanged")

  const list = (await registered.handlers.historyList({ type: "word" })) as { items: Array<{ key: string; count: number; latestEventId: string }>; total: number }
  assert.equal(list.total, 1)
  assert.equal(list.items[0].key, "bound")

  const detail = (await registered.handlers.historyGet({ id: list.items[0].latestEventId })) as { event: { result: { kind: string } } }
  assert.equal(detail.event.result.kind, "translation")

  let notFound = false
  const missing = (await registered.handlers.historyGet(
    { id: "nope" },
    { error: () => { notFound = true; return { _tag: "error" } } },
  )) as unknown
  assert.equal(notFound, true)
  assert.ok(missing)

  const goal = (await registered.handlers.setGoal({ goal: "读懂 AI 论文" })) as { goal: string }
  assert.equal(goal.goal, "读懂 AI 论文")
  assert.equal((await registered.handlers.status({}) as { goal: string }).goal, "读懂 AI 论文")

  await cleanup?.()
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(disposed, true)
  await assert.rejects(() => fetch(`${status.bridgeUrl}/v1/health`))
})
