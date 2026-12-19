import { strict as assert } from "node:assert"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"

import { APP_VERSION, resolveDictionaryPath } from "../src/core/paths.ts"
import { LocalDatabase } from "../src/core/db.ts"
import { generateWithDefaultModel } from "../src/core/ai-runtime.ts"
import { startAppBridge } from "../src/core/bridge-runtime.ts"
import { saveGoal } from "../src/core/goal.ts"
import {
  addProviderModel,
  clearDefaultModel,
  createCustomProvider,
  getModelSettingsState,
  setDefaultModel,
  setProviderHasKey,
  updateProvider,
} from "../src/core/providers.ts"
import { getHistorySnapshot } from "../src/core/repository.ts"
import type { SecretStore } from "../src/core/secrets.ts"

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

class MemorySecretStore implements SecretStore {
  private readonly map = new Map<string, string>()
  isAvailable(): boolean {
    return true
  }
  async set(providerId: string, key: string): Promise<void> {
    this.map.set(providerId, key)
  }
  async get(providerId: string): Promise<string | undefined> {
    return this.map.get(providerId)
  }
  async delete(providerId: string): Promise<void> {
    this.map.delete(providerId)
  }
  async has(providerId: string): Promise<boolean> {
    return this.map.has(providerId)
  }
}

function createDictionaryFixture(filePath: string): void {
  const db = new DatabaseSync(filePath)
  db.exec(`
    CREATE TABLE entries (
      source TEXT NOT NULL, normalized TEXT NOT NULL, headword TEXT NOT NULL,
      phonetic_uk TEXT, phonetic_us TEXT, senses_json TEXT NOT NULL, examples_json TEXT NOT NULL,
      PRIMARY KEY (source, normalized)
    );
    CREATE TABLE aliases (
      source TEXT NOT NULL, normalized TEXT NOT NULL, target TEXT NOT NULL,
      PRIMARY KEY (source, normalized)
    );
  `)
  db.prepare("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "oald",
    "evolve",
    "evolve",
    "/iˈvɒlv/",
    "/iˈvɑːlv/",
    JSON.stringify([{ partOfSpeech: "v.", definitions: ["进化；逐渐发展"] }]),
    JSON.stringify([{ en: "Species evolve over time.", zh: "物种随着时间进化。" }]),
  )
  db.close()
}

test("M4 bridge uses default model for AI translation/explain/ask and reports readable errors", async (t) => {
  const tmp = tempDir(t, "el-m4-")
  const dictionaryPath = fs.existsSync(resolveDictionaryPath())
    ? resolveDictionaryPath()
    : path.join(tmp, "dictionary.sqlite")
  if (!fs.existsSync(resolveDictionaryPath())) createDictionaryFixture(dictionaryPath)

  const aiRequests: Array<{
    path: string
    authorization: string | undefined
    xOpencodeSession: string | undefined
    userAgent: string | undefined
    model: string | undefined
    prompt: string
  }> = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString("utf8")
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    const messages = (body.messages as Array<{ content?: string }> | undefined) || []
    const prompt = String(messages[0]?.content ?? "")
    aiRequests.push({
      path: req.url || "",
      authorization: req.headers.authorization,
      xOpencodeSession: req.headers["x-opencode-session"] as string | undefined,
      userAgent: req.headers["user-agent"] as string | undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      prompt,
    })
    const send = (status: number, payload: unknown) => {
      const text = JSON.stringify(payload)
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(text)
    }
    if (req.headers.authorization !== "Bearer test-key") {
      return send(401, { error: { message: "invalid api key" } })
    }
    let content: string
    if (prompt.includes("strict JSON")) {
      content = JSON.stringify({
        headword: "This is a test sentence for translation.",
        translation: "这是一个用于翻译测试的句子。",
        senses: [{ partOfSpeech: "用法", definitions: ["测试翻译"] }],
        examples: [{ en: "This is a test.", zh: "这是一个测试。" }],
        note: "AI 翻译备注",
      })
    } else if (prompt.includes("The learner asks")) {
      content = "### 追问回答\n\n这是 AI 追问回答。"
    } else {
      content = "### 讲解\n\n- 这是 AI 讲解内容。"
    }
    send(200, {
      model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const aiBase = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/openai/v1`

  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  const secretStore = new MemorySecretStore()
  const setup = await database.write((db) => {
    saveGoal(db, "测试学习目标：流畅阅读英文技术文档")
    const provider = createCustomProvider(db)
    updateProvider(db, provider.id, {
      name: "M4 测试供应商",
      baseUrl: aiBase,
      apiFormat: "openai",
      authStyle: "bearer",
      enabled: true,
    })
    addProviderModel(db, provider.id, { modelId: "test-model", tags: ["test"] })
    setProviderHasKey(db, provider.id, true)
    return { providerId: provider.id }
  })
  await secretStore.set(setup.providerId, "test-key")
  await database.write((db) => setDefaultModel(db, setup.providerId, "test-model"))

  const bridge = await startAppBridge({
    database,
    dictionaryPath,
    port: 0,
    generate: (prompt) =>
      generateWithDefaultModel(
        { database, secretStore, sessionId: "m4-session", timeoutMs: 5000, maxTokens: 512 },
        prompt,
      ),
  })
  let closed = false
  t.after(async () => {
    if (!closed) await bridge.close().catch(() => undefined)
    await database.close()
  })
  const auth = {
    Authorization: `Bearer ${bridge.token}`,
    "Content-Type": "application/json",
    Origin: "chrome-extension://abcdefghijklmnop",
  }

  // Health reports the app version now.
  const health = await (await fetch(`${bridge.url}/v1/health`)).json()
  assert.equal((health as { version: string }).version, APP_VERSION)

  // Dictionary-first translation never calls AI.
  const dictRes = await fetch(`${bridge.url}/v1/translate`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      text: "evolve",
      context: { sentence: "Languages evolve over time." },
      source: { title: "M4 test", url: "https://example.com/m4" },
    }),
  })
  assert.equal(dictRes.status, 200)
  const dictBody = (await dictRes.json()) as { result: { provider: string; source?: string; headword: string } }
  assert.equal(dictBody.result.provider, "dictionary")
  assert.equal(dictBody.result.source, "oald")
  assert.equal(dictBody.result.headword, "evolve")
  assert.equal(aiRequests.length, 0)

  // AI translation fallback for a sentence.
  const sentence = "This is a test sentence for translation."
  const aiTranslateRes = await fetch(`${bridge.url}/v1/translate`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      text: sentence,
      context: { sentence },
      source: { title: "M4 test", url: "https://example.com/m4" },
    }),
  })
  assert.equal(aiTranslateRes.status, 200)
  const aiTranslate = (await aiTranslateRes.json()) as {
    result: { provider: string; translation: string; note?: string; kind: string }
  }
  assert.equal(aiTranslate.result.kind, "translation")
  assert.equal(aiTranslate.result.provider, "ai")
  assert.match(aiTranslate.result.translation, /用于翻译测试/)
  assert.match(aiTranslate.result.note || "", /AI 翻译备注/)
  assert.equal(aiRequests.length, 1)
  assert.equal(aiRequests[0].authorization, "Bearer test-key")
  assert.equal(aiRequests[0].model, "test-model")
  assert.match(aiRequests[0].userAgent || "", /^EnglishLearning\//)
  assert.equal(aiRequests[0].xOpencodeSession, undefined)
  assert.match(aiRequests[0].prompt, /测试学习目标/)

  // Explain through AI.
  const explainRes = await fetch(`${bridge.url}/v1/explain`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "evolve", source: { title: "M4 test" } }),
  })
  assert.equal(explainRes.status, 200)
  const explain = (await explainRes.json()) as { result: { kind: string; markdown: string; provider: string } }
  assert.equal(explain.result.kind, "explain")
  assert.equal(explain.result.provider, "ai")
  assert.match(explain.result.markdown, /AI 讲解内容/)
  assert.equal(aiRequests.length, 2)

  // Ask through AI.
  const askRes = await fetch(`${bridge.url}/v1/ask`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "evolve", question: "这里怎么用？" }),
  })
  assert.equal(askRes.status, 200)
  const ask = (await askRes.json()) as { result: { kind: string; question: string; markdown: string } }
  assert.equal(ask.result.kind, "ask")
  assert.equal(ask.result.question, "这里怎么用？")
  assert.match(ask.result.markdown, /AI 追问回答/)
  assert.equal(aiRequests.length, 3)

  // OpenCode Go preset adds x-opencode-session and User-Agent.
  await database.write((db) => {
    db.prepare("UPDATE ai_providers SET preset_key = ? WHERE id = ?").run("opencode-go", setup.providerId)
  })
  const goAsk = await fetch(`${bridge.url}/v1/ask`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "evolve", question: "再来一次" }),
  })
  assert.equal(goAsk.status, 200)
  const lastGo = aiRequests.at(-1)
  assert.equal(lastGo?.xOpencodeSession, "el-m4-session")
  assert.match(lastGo?.userAgent || "", /^EnglishLearning\//)
  assert.equal(aiRequests.length, 4)

  const historyAfterSuccess = await database.read((db) => getHistorySnapshot(db))
  assert.equal(historyAfterSuccess.totalEvents, 5)
  assert.equal(historyAfterSuccess.items.find((item) => item.key === "evolve")?.count, 4)
  const sentenceItem = historyAfterSuccess.items.find((item) => item.type === "sentence")
  assert.equal(sentenceItem?.count, 1)
  assert.match(sentenceItem?.preview || "", /用于翻译测试/)

  // Missing default model -> readable 400, no new event, no AI call.
  await database.write((db) => clearDefaultModel(db))
  const beforeFail = aiRequests.length
  const noDefault = await fetch(`${bridge.url}/v1/translate`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "zzzunfoundword", type: "word" }),
  })
  assert.equal(noDefault.status, 400)
  const noDefaultBody = (await noDefault.json()) as { error: { code: string; message: string } }
  assert.equal(noDefaultBody.error.code, "AI_NOT_CONFIGURED")
  assert.match(noDefaultBody.error.message, /尚未设置默认模型/)
  assert.equal(aiRequests.length, beforeFail)
  assert.equal((await database.read((db) => getHistorySnapshot(db))).totalEvents, 5)

  // Restore default, delete key -> readable 400, no new event.
  await database.write((db) => setDefaultModel(db, setup.providerId, "test-model"))
  await secretStore.delete(setup.providerId)
  const missingKey = await fetch(`${bridge.url}/v1/explain`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "evolve" }),
  })
  assert.equal(missingKey.status, 400)
  const missingKeyBody = (await missingKey.json()) as { error: { code: string; message: string } }
  assert.equal(missingKeyBody.error.code, "AI_KEY_MISSING")
  assert.match(missingKeyBody.error.message, /API Key/)
  assert.equal((await database.read((db) => getHistorySnapshot(db))).totalEvents, 5)

  // Provider 401 must be a readable AI error with HTTP 502 (never bridge 401), and must not write history.
  await secretStore.set(setup.providerId, "wrong-key")
  const badKey = await fetch(`${bridge.url}/v1/explain`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ text: "evolve" }),
  })
  assert.equal(badKey.status, 502)
  const badKeyBody = (await badKey.json()) as { error: { code: string; message: string } }
  assert.equal(badKeyBody.error.code, "AI_AUTH")
  assert.match(badKeyBody.error.message, /401|API Key/)
  assert.equal(JSON.stringify(badKeyBody).includes("wrong-key"), false)
  assert.equal((await database.read((db) => getHistorySnapshot(db))).totalEvents, 5)
  // The state can still be read cleanly.
  assert.ok((await database.read((db) => getModelSettingsState(db))).defaultModelValid)

  await bridge.close()
  closed = true
})
