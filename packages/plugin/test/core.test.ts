import { strict as assert } from "node:assert"
import { test } from "node:test"
import { DEFAULT_GOAL, STORAGE_KEYS } from "../src/core/constants.ts"
import { parseTranslation } from "../src/core/prompts.ts"
import { ServiceError, VocabService } from "../src/core/service.ts"
import type { KV } from "../src/core/store.ts"
import { classifyText, cleanContext, cleanSource, isValidSelection, normalizeText } from "../src/core/text.ts"

class MemoryKV implements KV {
  data = new Map<string, string>()
  delayMs = 0
  async get(key: string): Promise<unknown> {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs))
    const raw = this.data.get(key)
    return raw === undefined ? undefined : JSON.parse(raw)
  }
  async set(key: string, value: unknown): Promise<void> {
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs))
    this.data.set(key, JSON.stringify(value))
  }
}

const TRANSLATION_JSON = JSON.stringify({
  headword: "bound",
  phonetic: { uk: "baʊnd", us: "/baʊnd/" },
  translation: "一定的；有义务的",
  senses: [
    { partOfSpeech: "adj.", definitions: ["bound to do sth 一定会做某事", "有义务的"] },
    { partOfSpeech: "v.", definitions: ["bind 的过去式和过去分词"] },
  ],
  examples: [{ en: "The prisoner is bound to face his execution.", zh: "那名囚犯必将面临处决。" }],
  note: "在所选句子中 bound to 表示“必定会”。",
})

function makeService(generate: (prompt: string) => Promise<string> = async () => TRANSLATION_JSON, kv = new MemoryKV()) {
  let id = 0
  let tick = 0
  const service = new VocabService({
    kv,
    generate,
    now: () => new Date(Date.UTC(2026, 11, 17, 8, 0, tick++)),
    newId: () => `event-${++id}`,
  })
  return { service, kv }
}

test("selection validation and classification", () => {
  assert.equal(isValidSelection("bound"), true)
  assert.equal(isValidSelection("learning modes"), true)
  assert.equal(isValidSelection("The prisoner is bound to face his execution."), true)
  assert.equal(isValidSelection("   "), false)
  assert.equal(isValidSelection("绑定"), false)
  assert.equal(isValidSelection("bound 绑定"), false)
  assert.equal(isValidSelection("12345"), false)
  assert.equal(isValidSelection("a".repeat(601)), false)

  assert.equal(classifyText("bound"), "word")
  assert.equal(classifyText("learning modes"), "phrase")
  assert.equal(classifyText("give up"), "phrase")
  assert.equal(classifyText("The prisoner is bound to face his execution."), "sentence")
  assert.equal(normalizeText("  “Bound,”  "), "bound")
})

test("context and source are cleaned and truncated", () => {
  const context = cleanContext({ sentence: "  a   b  ", paragraph: "x".repeat(2000), bogus: "ignored" })
  assert.deepEqual(Object.keys(context ?? {}).sort(), ["paragraph", "sentence"])
  assert.equal(context?.sentence, "a b")
  assert.equal(context?.paragraph?.length, 1200)
  assert.deepEqual(cleanSource({ title: " Page ", url: "https://example.com/a", app: "chrome" }), {
    title: "Page",
    url: "https://example.com/a",
    app: "chrome",
  })
  assert.equal(cleanSource("nope"), undefined)
})

test("parseTranslation handles fenced JSON, plain JSON and prose fallback", () => {
  const createdAt = "2026-12-17T08:00:00.000Z"
  const fenced = parseTranslation("```json\n" + TRANSLATION_JSON + "\n```", { text: "bound", type: "word", createdAt })
  assert.equal(fenced.headword, "bound")
  assert.deepEqual(fenced.phonetic, { uk: "/baʊnd/", us: "/baʊnd/" })
  assert.equal(fenced.senses.length, 2)
  assert.equal(fenced.examples[0].zh, "那名囚犯必将面临处决。")
  assert.equal(fenced.note, "在所选句子中 bound to 表示“必定会”。")

  const prose = parseTranslation("一定的；有义务的", { text: "bound", type: "word", createdAt })
  assert.equal(prose.translation, "一定的；有义务的")
  assert.equal(prose.senses.length, 0)
  assert.equal(prose.headword, "bound")
})

test("translate records an event and repeated text aggregates", async () => {
  const { service } = makeService()
  await service.ensureProfile()
  const first = await service.translate({ text: "bound", context: { sentence: "The prisoner is bound to face his execution." } })
  assert.equal(first.event.action, "translate")
  assert.equal(first.event.normalized, "bound")
  assert.equal(first.result.kind, "translation")
  await service.translate({ text: "Bound" })
  const list = await service.historyList({})
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].count, 2)
  assert.equal(list.items[0].type, "word")
  assert.equal(list.total, 2)

  const detail = await service.historyGet(list.items[0].latestEventId)
  assert.equal(detail?.text, "Bound")
  assert.equal((await service.getProfile()).goal, DEFAULT_GOAL)
})

test("explain and ask record their own events and prompts include context", async () => {
  const prompts: string[] = []
  const { service } = makeService(async (prompt) => {
    prompts.push(prompt)
    if (prompt.includes("The learner asks")) return "## 回答\n\n`bound to` 表示必定会。"
    return "### 句子意思\n\n- 直白改写：囚犯必将面临处决。"
  })
  const sentence = "The prisoner is bound to face his execution."
  const explained = await service.explain({
    text: sentence,
    context: { sentence, paragraph: "A report says: " + sentence },
    source: { title: "News", url: "https://example.com/news" },
  })
  assert.equal(explained.event.action, "explain")
  assert.match(explained.result.markdown, /直白改写/)
  assert.ok(prompts[0].includes(sentence))
  assert.ok(prompts[0].includes("software developer"))
  assert.ok(prompts[0].includes(DEFAULT_GOAL))

  const asked = await service.ask({
    text: sentence,
    type: "sentence",
    context: { sentence },
    question: "bound to 是什么结构？",
    previous: explained.result.markdown,
  })
  assert.equal(asked.event.action, "ask")
  assert.equal(asked.result.question, "bound to 是什么结构？")
  assert.ok(prompts[1].includes("bound to 是什么结构？"))
  assert.ok(prompts[1].includes("直白改写"))

  const list = await service.historyList({ type: "sentence" })
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0].count, 2)
  assert.equal(list.items[0].lastAction, "ask")
})

test("invalid input and AI errors", async () => {
  const { service } = makeService()
  await assert.rejects(() => service.translate({ text: "中文" }), (error: unknown) => {
    return error instanceof ServiceError && error.code === "INVALID_TEXT" && error.status === 400
  })
  await assert.rejects(() => service.translate({ text: "" }), /Select English text/)
  await assert.rejects(() => service.ask({ text: "bound", question: "   " }), /Type a question first/)

  const failing = makeService(async () => {
    throw new Error("provider down")
  }).service
  await assert.rejects(() => failing.translate({ text: "bound" }), (error: unknown) => {
    return error instanceof ServiceError && error.code === "AI_UNAVAILABLE" && error.status === 502
  })
  assert.equal((await failing.historyList({})).items.length, 0)
})

test("concurrent writes do not lose events", async () => {
  const kv = new MemoryKV()
  kv.delayMs = 5
  const { service } = makeService(async () => TRANSLATION_JSON, kv)
  await Promise.all([
    service.translate({ text: "alpha" }),
    service.translate({ text: "beta" }),
    service.translate({ text: "gamma" }),
    service.translate({ text: "alpha" }),
  ])
  const list = await service.historyList({})
  assert.equal(list.total, 4)
  assert.equal(list.items.length, 3)
  assert.equal(list.items.find((item) => item.key === "alpha")?.count, 2)
})

test("corrupt history payload does not crash and is backed up", async () => {
  const kv = new MemoryKV()
  kv.data.set(STORAGE_KEYS.events, JSON.stringify({ broken: true }))
  const { service } = makeService(async () => TRANSLATION_JSON, kv)
  const list = await service.historyList({})
  assert.deepEqual(list, { items: [], total: 0 })
  const backupKeys = [...kv.data.keys()].filter((key) => key.startsWith(STORAGE_KEYS.events + "/corrupt/"))
  assert.equal(backupKeys.length, 1)

  kv.data.set(STORAGE_KEYS.events, "{not json")
  assert.deepEqual(await service.historyList({}), { items: [], total: 0 })
})

test("translate is dictionary-first: local hits never call the AI", async () => {
  const lookups: string[] = []
  let aiCalls = 0
  const dictionary = {
    lookup(text: string) {
      lookups.push(text)
      if (text.toLowerCase() === "evolve") {
        return {
          source: "oald" as const,
          headword: "evolve",
          phonetic: { uk: "/iˈvɒlv/", us: "/iˈvɑːlv/" },
          senses: [
            { partOfSpeech: "v.", definitions: ["（使）逐渐形成，逐步发展", "进化；演变", "第三个义项", "第四个义项"] },
            { partOfSpeech: "n.", definitions: ["不应出现在第一组"] },
          ],
          examples: [
            { en: "Example one.", zh: "例句一。" },
            { en: "Example two.", zh: "例句二。" },
            { en: "Example three.", zh: "例句三。" },
            { en: "Example four.", zh: "例句四。" },
          ],
          match: "exact" as const,
        }
      }
      if (text.toLowerCase() === "give up") {
        return {
          source: "merriam" as const,
          headword: "give up",
          senses: [{ partOfSpeech: "phr. v.", definitions: ["投降；认输；放弃"] }],
          examples: [],
          match: "exact" as const,
        }
      }
      return undefined
    },
  }
  const service = new VocabService({
    kv: new MemoryKV(),
    generate: async () => {
      aiCalls += 1
      return TRANSLATION_JSON
    },
    dictionary,
    now: () => new Date(Date.UTC(2026, 11, 17, 9, 0, 0)),
    newId: () => "dict-event",
  })

  const evolve = await service.translate({
    text: "evolve",
    context: { sentence: "Languages evolve over time." },
    source: { title: "Demo", url: "https://example.com/demo" },
  })
  assert.equal(aiCalls, 0, "dictionary hit must not call the AI")
  assert.equal(evolve.result.provider, "dictionary")
  assert.equal(evolve.result.source, "oald")
  assert.equal(evolve.result.headword, "evolve")
  assert.deepEqual(evolve.result.phonetic, { uk: "/iˈvɒlv/", us: "/iˈvɑːlv/" })
  assert.equal(evolve.result.translation, "（使）逐渐形成，逐步发展；进化；演变；第三个义项")
  assert.equal(evolve.result.senses.length, 2)
  assert.equal(evolve.result.examples.length, 3, "card examples are capped at three")
  assert.equal(evolve.event.context?.sentence, "Languages evolve over time.")
  assert.equal(evolve.event.source?.title, "Demo")

  const phrase = await service.translate({ text: "give up", type: "phrase" })
  assert.equal(aiCalls, 0)
  assert.equal(phrase.result.type, "phrase")
  assert.equal(phrase.result.provider, "dictionary")
  assert.equal(phrase.result.source, "merriam")
  assert.equal(phrase.result.translation, "投降；认输；放弃")

  const history = await service.historyList({})
  assert.equal(history.total, 2)
  assert.equal(history.items.find((item) => item.key === "give up")?.preview, "投降；认输；放弃")
  assert.equal(history.items.find((item) => item.key === "evolve")?.preview, "（使）逐渐形成，逐步发展；进化；演变；第三个义项")

  // Misses and sentences still go through the existing AI path.
  const miss = await service.translate({ text: "idempotent" })
  assert.equal(aiCalls, 1)
  assert.equal(miss.result.provider, "ai")
  assert.ok(miss.result.createdAt)
  const sentence = await service.translate({ text: "The prisoner is bound to face his execution." })
  assert.equal(aiCalls, 2)
  assert.equal(sentence.result.provider, "ai")
  assert.deepEqual(lookups, ["evolve", "give up", "idempotent"], "sentences must skip dictionary lookup")
})

test("dictionary alias hits stay silent (no base-form hint) and dictionary errors fall back to AI", async () => {
  let aiCalls = 0
  const dictionary = {
    lookup(text: string) {
      if (text === "evolving") {
        return {
          source: "oald" as const,
          headword: "evolve",
          senses: [{ partOfSpeech: "v.", definitions: ["（使）逐渐形成"] }],
          examples: [],
          match: "alias" as const,
        }
      }
      if (text === "boom") throw new Error("database is locked")
      return undefined
    },
  }
  const service = new VocabService({
    kv: new MemoryKV(),
    generate: async () => {
      aiCalls += 1
      return TRANSLATION_JSON
    },
    dictionary,
  })
  const alias = await service.translate({ text: "evolving" })
  assert.equal(aiCalls, 0)
  assert.equal(alias.result.provider, "dictionary")
  assert.equal(alias.result.source, "oald")
  assert.equal(alias.result.headword, "evolve")
  assert.equal(alias.result.note, undefined, "UI-002: alias hits must not include a base-form hint")

  const failedDictionary = await service.translate({ text: "boom" })
  assert.equal(aiCalls, 1, "dictionary errors should fall back to AI, not fail the request")
  assert.equal(failedDictionary.result.provider, "ai")
})

test("onChange notifies listeners after a successful record", async () => {
  const { service } = makeService()
  const reasons: string[] = []
  const off = service.onChange((reason) => reasons.push(reason))
  await service.translate({ text: "bound" })
  off()
  await service.translate({ text: "bound" })
  assert.deepEqual(reasons, ["translate"])
})
