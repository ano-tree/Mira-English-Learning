import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { LocalDatabase } from "../src/core/db.ts"
import {
  copyTextForEvent,
  getEventById,
  getHistorySnapshot,
  getSetting,
  queryHistory,
  readEvents,
} from "../src/core/repository.ts"
import { SqliteKV } from "../src/core/sqlite-kv.ts"
import { VocabStore } from "../../../packages/plugin/src/core/store.ts"
import type { HistoryEvent } from "../../../packages/plugin/src/core/types.ts"
import { startAppBridge } from "../src/core/bridge-runtime.ts"
import { resolveDictionaryPath } from "../src/core/paths.ts"

function tempDir(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })
  return dir
}

function translationEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "e1",
    text: "evolve",
    normalized: "evolve",
    type: "word",
    action: "translate",
    result: {
      kind: "translation",
      text: "evolve",
      type: "word",
      headword: "evolve",
      translation: "进化",
      phonetic: { uk: "/iˈvɒlv/", us: "/iˈvɑːlv/" },
      senses: [{ partOfSpeech: "v.", definitions: ["进化；逐渐发展"] }],
      examples: [{ en: "Species evolve over time.", zh: "物种随着时间进化。" }],
      provider: "dictionary",
      source: "oald",
      createdAt: "2026-12-18T01:00:00.000Z",
    },
    createdAt: "2026-12-18T01:00:00.000Z",
    ...overrides,
  }
}

function sampleEvents() {
  return [
    translationEvent({
      id: "e1",
      createdAt: "2026-12-18T01:00:00.000Z",
    }),
    translationEvent({
      id: "e2",
      createdAt: "2026-12-18T03:00:00.000Z",
      result: {
        kind: "translation",
        text: "evolve",
        type: "word",
        headword: "evolve",
        translation: "进化；演变",
        senses: [{ partOfSpeech: "v.", definitions: ["逐渐演变"] }],
        examples: [],
        provider: "ai",
        createdAt: "2026-12-18T03:00:00.000Z",
      },
    }),
    translationEvent({
      id: "e3",
      text: "bound",
      normalized: "bound",
      createdAt: "2026-12-18T02:00:00.000Z",
      result: {
        kind: "translation",
        text: "bound",
        type: "word",
        headword: "bound",
        translation: "一定会；受约束",
        senses: [{ partOfSpeech: "adj.", definitions: ["一定会；很可能"] }],
        examples: [],
        provider: "dictionary",
        source: "oald",
        createdAt: "2026-12-18T02:00:00.000Z",
      },
    }),
    translationEvent({
      id: "e4",
      text: "carry out",
      normalized: "carry out",
      type: "phrase",
      createdAt: "2026-12-18T04:00:00.000Z",
      result: {
        kind: "translation",
        text: "carry out",
        type: "phrase",
        headword: "carry out",
        translation: "实施；完成",
        senses: [{ partOfSpeech: "phr. v.", definitions: ["实施；完成"] }],
        examples: [],
        provider: "dictionary",
        source: "merriam",
        createdAt: "2026-12-18T04:00:00.000Z",
      },
    }),
    translationEvent({
      id: "e5",
      text: "give up",
      normalized: "give up",
      type: "phrase",
      createdAt: "2026-12-18T05:00:00.000Z",
      result: {
        kind: "translation",
        text: "give up",
        type: "phrase",
        headword: "give up",
        translation: "放弃",
        senses: [{ partOfSpeech: "phr. v.", definitions: ["放弃；投降"] }],
        examples: [],
        provider: "dictionary",
        source: "oald",
        createdAt: "2026-12-18T05:00:00.000Z",
      },
    }),
    translationEvent({
      id: "e6",
      text: "The prisoner is bound to face his execution.",
      normalized: "the prisoner is bound to face his execution.",
      type: "sentence",
      action: "explain",
      createdAt: "2026-12-18T06:00:00.000Z",
      result: {
        kind: "explain",
        text: "The prisoner is bound to face his execution.",
        markdown: "### 句子意思\n\n直白改写：**The prisoner will certainly be executed.**",
        provider: "ai",
        createdAt: "2026-12-18T06:00:00.000Z",
      },
    }),
  ]
}

test("M2 history query supports search, type filters and stable total counts", async (t) => {
  const tmp = tempDir(t, "el-m2-query-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const kv = new SqliteKV(database)
  await kv.set("history/events", sampleEvents())

  const all = await database.read((db) => queryHistory(db))
  assert.equal(all.totalEvents, 6)
  assert.equal(all.totalEntries, 5)
  assert.equal(all.entries, 5)
  assert.deepEqual(all.counts, { word: 2, phrase: 2, sentence: 1 })
  assert.equal(all.query, "")
  assert.equal(all.type, null)
  assert.deepEqual(
    all.items.map((item) => item.key),
    ["the prisoner is bound to face his execution.", "give up", "carry out", "evolve", "bound"],
  )

  const carry = await database.read((db) => queryHistory(db, { query: "  CARRY  " }))
  assert.equal(carry.query, "CARRY")
  assert.equal(carry.entries, 1)
  assert.equal(carry.items[0].key, "carry out")
  assert.equal(carry.items[0].count, 1)
  assert.equal(carry.totalEntries, 5)
  assert.equal(carry.totalEvents, 6)
  assert.deepEqual(carry.counts, { word: 2, phrase: 2, sentence: 1 })

  const chinese = await database.read((db) => queryHistory(db, { query: "演变" }))
  assert.deepEqual(chinese.items.map((item) => item.key), ["evolve"])
  assert.equal(chinese.items[0].count, 2)

  const words = await database.read((db) => queryHistory(db, { type: "word" }))
  assert.equal(words.entries, 2)
  assert.deepEqual(words.items.map((item) => item.key), ["evolve", "bound"])
  assert.equal(words.totalEntries, 5)

  const give = await database.read((db) => queryHistory(db, { type: "phrase", query: "give" }))
  assert.deepEqual(give.items.map((item) => item.key), ["give up"])
  assert.equal(give.entries, 1)

  const sentences = await database.read((db) => queryHistory(db, { type: "sentence" }))
  assert.equal(sentences.entries, 1)
  assert.equal(sentences.items[0].type, "sentence")

  const combined = await database.read((db) => queryHistory(db, { type: "phrase", query: "carry out" }))
  assert.equal(combined.entries, 1)
  assert.equal(combined.items[0].key, "carry out")

  const none = await database.read((db) => queryHistory(db, { query: "不存在的关键词" }))
  assert.deepEqual(none.items, [])
  assert.equal(none.entries, 0)
  assert.equal(none.totalEntries, 5)
  assert.equal(none.totalEvents, 6)

  const bogusType = await database.read((db) => queryHistory(db, { type: "bogus" as never }))
  assert.equal(bogusType.type, null)
  assert.equal(bogusType.entries, 5)
})

test("M2 store regression: aggregation, search, 2000 cap and corrupt payloads", async (t) => {
  const tmp = tempDir(t, "el-m2-store-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const kv = new SqliteKV(database)
  const store = new VocabStore(kv)

  await kv.set("history/events", sampleEvents())
  const aggregated = await store.listAggregated()
  assert.equal(aggregated.total, 6)
  assert.equal(aggregated.items.length, 5)
  const searched = await store.listAggregated("carry", "phrase")
  assert.equal(searched.total, 1)
  assert.equal(searched.items[0].key, "carry out")
  const none = await store.listAggregated("zzzz-no-match")
  assert.equal(none.total, 0)
  assert.equal(none.items.length, 0)

  // Keep the newest 2000 events when appending beyond the cap.
  const baseEvents = Array.from({ length: 1999 }, (_, index) =>
    translationEvent({
      id: `bulk-${index}`,
      text: `word${index}`,
      normalized: `word${index}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    }),
  )
  await kv.set("history/events", baseEvents)
  for (let i = 0; i < 3; i += 1) {
    await store.appendEvent(
      translationEvent({
        id: `new-${i}`,
        text: `new${i}`,
        normalized: `new${i}`,
        createdAt: new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString(),
      }) as unknown as HistoryEvent,
    )
  }
  const capped = await database.read((db) => readEvents(db))
  assert.equal(capped.length, 2000)
  assert.equal(capped[0].id, "bulk-2")
  assert.equal(capped.at(-1).id, "new-2")
  assert.equal(capped.some((event) => event.id === "bulk-0" || event.id === "bulk-1"), false)

  // Corrupt SQLite rows are skipped without breaking the page; bad settings stay undefined.
  await database.write((db) => {
    const insert = db.prepare(
      "INSERT INTO events (id, text, normalized, type, action, result_json, context_json, source_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    insert.run("bad-json", "bad", "bad", "word", "translate", "{not json", null, null, "2026-12-19T00:00:00.000Z")
    insert.run("bad-type", "bad2", "bad2", "other", "translate", '{"kind":"translation"}', null, null, "2026-12-19T00:00:00.000Z")
    insert.run("bad-context", "ok", "ok", "word", "translate", '{"kind":"translation","headword":"ok","translation":"好"}', "{oops", null, "2026-12-19T00:00:00.000Z")
    db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)").run("broken-setting", "{bad", "2026-12-19T00:00:00.000Z")
  })
  const afterCorrupt = await database.read((db) => getHistorySnapshot(db))
  assert.equal(afterCorrupt.totalEvents, 2001)
  assert.equal(afterCorrupt.items.find((item) => item.key === "ok")?.count, 1)
  assert.equal(await database.read((db) => getEventById(db, "bad-json")), undefined)
  assert.equal(await database.read((db) => getEventById(db, "bad-type")), undefined)
  assert.equal((await database.read((db) => getEventById(db, "bad-context")))?.id, "bad-context")
  assert.equal(await database.read((db) => getSetting(db, "broken-setting")), undefined)

  // A non-array events payload is kept aside and never overwrites readable events.
  const before = await database.read((db) => readEvents(db))
  await kv.set("history/events", { damaged: true })
  const afterBadPayload = await database.read((db) => readEvents(db))
  assert.equal(afterBadPayload.length, before.length)
  const corruptCount = await database.read(
    (db) => Number((db.prepare("SELECT COUNT(*) AS count FROM settings WHERE key LIKE 'kv:corrupt:%'").get() as { count: number }).count),
  )
  assert.equal(corruptCount, 1)
})

test("M2 copy result includes senses and examples", () => {
  const event = sampleEvents()[0] as unknown as HistoryEvent
  const text = copyTextForEvent(event)
  assert.match(text, /^evolve\n/)
  assert.match(text, /进化/)
  assert.match(text, /v\. 进化；逐渐发展/)
  assert.match(text, /Species evolve over time\./)
  assert.match(text, /物种随着时间进化。/)
})

test("M2 bridge change notification fires after a dictionary-backed write", async (t) => {
  const tmp = tempDir(t, "el-m2-bridge-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  const reasons: string[] = []
  const handle = await startAppBridge({
    database,
    dictionaryPath: resolveDictionaryPath(),
    port: 0,
    onChange: (reason) => reasons.push(reason),
  })
  let closed = false
  t.after(async () => {
    if (!closed) await handle.close().catch(() => undefined)
    await database.close()
  })

  const headers = {
    Authorization: `Bearer ${handle.token}`,
    "Content-Type": "application/json",
    Origin: "chrome-extension://abcdefghijklmnop",
  }
  for (const [word, text] of [
    ["evolve", "Languages evolve over time."],
    ["serendipity", "A moment of serendipity changed the plan."],
  ] as const) {
    const response = await fetch(`${handle.url}/v1/translate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: word, context: { sentence: text }, source: { title: "M2 realtime test" } }),
    })
    assert.equal(response.status, 200)
  }
  assert.ok(reasons.length >= 2, `expected change notifications, got ${reasons.length}`)
  const snapshot = await database.read((db) => queryHistory(db))
  assert.equal(snapshot.totalEvents, 2)
  assert.ok(snapshot.items.some((item) => item.key === "evolve"))

  await handle.close()
  closed = true
})
