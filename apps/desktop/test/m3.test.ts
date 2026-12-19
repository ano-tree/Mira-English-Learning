import { strict as assert } from "node:assert"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"

import { LocalDatabase } from "../src/core/db.ts"
import { EncryptedSecretStore, SecretStoreError } from "../src/core/secrets.ts"
import { createAiAdapter, testProviderConnection, buildEndpoint, AiAdapterError } from "../src/core/ai-adapter.ts"
import { PROVIDER_PRESETS, findProviderPreset } from "../src/core/ai-presets.ts"
import { getGoal, saveGoal, GoalError, MAX_GOAL_LENGTH } from "../src/core/goal.ts"
import { inspectDictionary } from "../src/core/dictionary-info.ts"
import { probePort } from "../src/core/port-check.ts"
import {
  ProviderError,
  addProviderModel,
  clearDefaultModel,
  createCustomProvider,
  createPresetProvider,
  deleteProvider,
  deleteProviderModel,
  getModelSettingsState,
  getProviderRow,
  listProviders,
  providerConfigForCopy,
  resetPresetProvider,
  setDefaultModel,
  setProviderHasKey,
  setProviderTestResult,
  updateProvider,
  updateProviderModel,
} from "../src/core/providers.ts"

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

function fakeCrypto(available = true) {
  return {
    isAvailable: () => available,
    encrypt: (plain: string) => Buffer.from(Array.from(plain).reverse().join(""), "utf8").toString("base64"),
    decrypt: (encrypted: string) =>
      Array.from(Buffer.from(encrypted, "base64").toString("utf8")).reverse().join(""),
  }
}

test("M3 encrypted secret store keeps keys out of plaintext files and handles unavailable storage", async (t) => {
  const tmp = tempDir(t, "el-m3-secrets-")
  const file = path.join(tmp, "secrets", "ai-keys.json")
  const store = new EncryptedSecretStore(file, fakeCrypto(true))
  assert.equal(store.isAvailable(), true)
  await store.set("provider-1", "  sk-very-secret-key-123456  ")
  assert.equal(await store.has("provider-1"), true)
  assert.equal(await store.get("provider-1"), "sk-very-secret-key-123456")
  const raw = fs.readFileSync(file, "utf8")
  assert.equal(raw.includes("sk-very-secret-key-123456"), false)
  assert.ok(raw.includes("provider-1"))
  await store.delete("provider-1")
  assert.equal(await store.has("provider-1"), false)
  assert.equal(await store.get("provider-1"), undefined)
  await assert.rejects(
    () => store.set("provider-2", "   "),
    (error: unknown) => error instanceof SecretStoreError && error.code === "INVALID_KEY",
  )
  await assert.rejects(
    () => store.set("", "x"),
    (error: unknown) => error instanceof SecretStoreError && error.code === "INVALID_PROVIDER",
  )

  const unavailable = new EncryptedSecretStore(path.join(tmp, "other.json"), fakeCrypto(false))
  await assert.rejects(
    () => unavailable.set("p", "secret"),
    (error: unknown) => error instanceof SecretStoreError && error.code === "SECURE_STORAGE_UNAVAILABLE",
  )
  fs.writeFileSync(file, "{broken", "utf8")
  await assert.rejects(() => store.get("provider-1"), (error: unknown) => error instanceof SecretStoreError && error.code === "SECRETS_CORRUPT")
})

test("M3 goal reads existing value, validates and persists without overwriting until saved", async (t) => {
  const tmp = tempDir(t, "el-m3-goal-")
  const dbPath = path.join(tmp, "app.sqlite")
  let database = new LocalDatabase(dbPath)
  await database.write((db) => saveGoal(db, "  能读懂英文技术文档。  ", () => new Date("2026-12-19T10:00:00.000Z")))
  const saved = await database.read((db) => getGoal(db))
  assert.equal(saved.goal, "能读懂英文技术文档。")
  assert.equal(saved.updatedAt, "2026-12-19T10:00:00.000Z")
  // Read alone does not change the stored goal.
  assert.equal((await database.read((db) => getGoal(db))).goal, saved.goal)

  await assert.rejects(
    () => database.write((db) => saveGoal(db, "   ")),
    (error: unknown) => error instanceof GoalError && error.code === "INVALID_GOAL",
  )
  await assert.rejects(
    () => database.write((db) => saveGoal(db, "x".repeat(MAX_GOAL_LENGTH + 1))),
    (error: unknown) => error instanceof GoalError && error.code === "GOAL_TOO_LONG",
  )
  await database.close()
  database = new LocalDatabase(dbPath)
  t.after(() => database.close())
  const reloaded = await database.read((db) => getGoal(db))
  assert.equal(reloaded.goal, "能读懂英文技术文档。")
  assert.equal(reloaded.updatedAt, "2026-12-19T10:00:00.000Z")
})

test("M3 dictionary info reports real fixture stats, missing file and corrupt file", (t) => {
  const tmp = tempDir(t, "el-m3-dict-")
  const dbPath = path.join(tmp, "dictionary.sqlite")
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE entries (source TEXT, normalized TEXT, headword TEXT);
    CREATE TABLE aliases (source TEXT, normalized TEXT, target TEXT);
    CREATE TABLE collocations (zh_key TEXT, en TEXT, cn TEXT);
  `)
  const addEntry = db.prepare("INSERT INTO entries VALUES (?, ?, ?)")
  addEntry.run("oald", "evolve", "evolve")
  addEntry.run("oald", "bound", "bound")
  addEntry.run("merriam", "evolve", "evolve")
  const addAlias = db.prepare("INSERT INTO aliases VALUES (?, ?, ?)")
  addAlias.run("oald", "evolves", "evolve")
  addAlias.run("oald", "evolving", "evolve")
  addAlias.run("merriam", "evolved", "evolve")
  const addCollocation = db.prepare("INSERT INTO collocations VALUES (?, ?, ?)")
  addCollocation.run("carry out", "carry out a plan", "实施计划")
  addCollocation.run("carry out", "carry out a test", "进行测试")
  addCollocation.run("give up", "give up hope", "放弃希望")
  db.close()

  const report = inspectDictionary(dbPath)
  assert.equal(report.ok, true)
  assert.equal(report.status, "ready")
  assert.equal(report.totals.entries, 3)
  assert.equal(report.totals.aliases, 3)
  assert.equal(report.totals.collocations, 3)
  assert.equal(report.totals.collocationKeys, 2)
  assert.equal(report.dictionaries.length, 3)
  const oald = report.dictionaries.find((card) => card.id === "oald")
  const merriam = report.dictionaries.find((card) => card.id === "merriam")
  const collocations = report.dictionaries.find((card) => card.id === "collocations")
  assert.equal(oald?.entries, 2)
  assert.equal(oald?.aliases, 2)
  assert.equal(merriam?.entries, 1)
  assert.equal(merriam?.aliases, 1)
  assert.equal(collocations?.pairs, 3)
  assert.equal(collocations?.keys, 2)
  assert.ok(report.sizeBytes > 0)

  const missing = inspectDictionary(path.join(tmp, "missing.sqlite"))
  assert.equal(missing.ok, false)
  assert.equal(missing.status, "missing")
  assert.equal(missing.dictionaries.length, 3)
  assert.ok(missing.dictionaries.every((card) => card.status === "unavailable"))

  const corruptPath = path.join(tmp, "corrupt.sqlite")
  fs.writeFileSync(corruptPath, "not a sqlite file", "utf8")
  const corrupt = inspectDictionary(corruptPath)
  assert.equal(corrupt.ok, false)
  assert.equal(corrupt.status, "error")
  assert.ok(corrupt.error)
})

test("M3 port probe detects free, occupied and legacy bridge ports", async (t) => {
  const freePort = await new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const free = await probePort(freePort)
  assert.equal(free.occupied, false)

  const legacy = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ ok: true, name: "english-vocab-bridge", version: "0.11.1" }))
  })
  await new Promise<void>((resolve) => legacy.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => legacy.close(() => resolve())))
  const legacyPort = (legacy.address() as net.AddressInfo).port
  const probe = await probePort(legacyPort)
  assert.equal(probe.occupied, true)
  assert.equal(probe.legacyBridge, true)
  assert.equal(probe.serviceName, "english-vocab-bridge")
})

test("M3 AI adapter supports both API formats, auth styles and error classification", async (t) => {
  const requests: Array<{ url: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }> = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const raw = Buffer.concat(chunks).toString("utf8")
    const body = raw ? JSON.parse(raw) : {}
    requests.push({ url: req.url || "", headers: req.headers, body })
    const p = req.url || ""
    const send = (status: number, payload: unknown) => {
      const text = JSON.stringify(payload)
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(text)
    }
    if (p.startsWith("/err401/")) return send(401, { error: { message: "bad key sk-test-secret-should-not-leak" } })
    if (p.startsWith("/err403/")) return send(403, { error: { message: "forbidden" } })
    if (p.startsWith("/err429/")) return send(429, { error: { message: "rate limited" } })
    if (p.startsWith("/model404/")) return send(404, { error: { message: "model not found" } })
    if (p.startsWith("/slow/")) await new Promise((r) => setTimeout(r, 500))
    if (p.startsWith("/badjson/")) {
      return send(200, { choices: [{ message: { content: "not json" } }], content: [{ type: "text", text: "not json" }] })
    }
    if (p.startsWith("/badresp/")) {
      res.writeHead(200, { "Content-Type": "text/plain" })
      res.end("oops")
      return
    }
    if (p === "/models/ok/models" || p === "/openai/v1/models" || p.endsWith("/models")) {
      return send(200, { data: [{ id: "model-a" }, { id: "model-b" }] })
    }
    const isAnthropic = p.includes("/anthropic/")
    const prompt = isAnthropic
      ? (body.messages as Array<{ content?: string }> | undefined)?.[0]?.content
      : (body.messages as Array<{ content?: string }> | undefined)?.[0]?.content
    const content = typeof prompt === "string" && prompt.includes("JSON")
      ? '```json\n{"word":"evolve","meaning":"进化"}\n```'
      : "OK"
    if (isAnthropic) {
      return send(200, {
        model: "fake-anthropic",
        content: [{ type: "text", text: content }],
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 2 },
      })
    }
    return send(200, {
      model: "fake-openai",
      choices: [{ message: { role: "assistant", content } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const apiKey = "sk-test-secret-should-not-leak"

  assert.equal(buildEndpoint(base + "/openai/v1/", "openai"), `${base}/openai/v1/chat/completions`)
  assert.equal(buildEndpoint(base + "/anthropic", "anthropic"), `${base}/anthropic/v1/messages`)
  assert.throws(() => buildEndpoint("ftp://example.com", "openai"), (error: unknown) => error instanceof AiAdapterError && error.code === "INVALID_URL")
  assert.throws(() => buildEndpoint("not a url", "openai"), (error: unknown) => error instanceof AiAdapterError && error.code === "INVALID_URL")

  const openai = createAiAdapter({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    apiKey,
    model: "fake-model",
    extraHeaders: { "x-opencode-session": "session-1" },
    timeoutMs: 200,
  })
  const openaiResult = await openai.generateText("Say OK")
  assert.equal(openaiResult.text, "OK")
  const openaiJson = await openai.generateJson("Return JSON")
  assert.deepEqual(openaiJson.data, { word: "evolve", meaning: "进化" })
  const models = await openai.listModels()
  assert.deepEqual(models.models.map((m) => m.id), ["model-a", "model-b"])
  const lastOpenAi = requests.find((r) => r.url === "/openai/v1/chat/completions")
  assert.equal(lastOpenAi?.headers.authorization, `Bearer ${apiKey}`)
  assert.equal(lastOpenAi?.headers["x-opencode-session"], "session-1")
  assert.match(String(lastOpenAi?.headers["user-agent"]), /^EnglishLearning\//)
  assert.equal(lastOpenAi?.headers["x-api-key"], undefined)
  assert.equal((lastOpenAi?.body as { stream?: boolean }).stream, false)

  const anthropicXKey = createAiAdapter({
    baseUrl: `${base}/anthropic`,
    apiFormat: "anthropic",
    authStyle: "x-api-key",
    apiKey,
    model: "fake-model",
    timeoutMs: 200,
  })
  await anthropicXKey.generateText("Say OK")
  const anthReq1 = requests.find((r) => r.url === "/anthropic/v1/messages")
  assert.equal(anthReq1?.headers["x-api-key"], apiKey)
  assert.equal(anthReq1?.headers.authorization, undefined)
  assert.equal(anthReq1?.headers["anthropic-version"], "2023-06-01")
  assert.equal(anthReq1?.headers["x-opencode-session"], undefined)

  const anthropicBearer = createAiAdapter({
    baseUrl: `${base}/anthropic`,
    apiFormat: "anthropic",
    authStyle: "bearer",
    apiKey,
    model: "fake-model",
    timeoutMs: 200,
  })
  const anthJson = await anthropicBearer.generateJson("Return JSON")
  assert.deepEqual(anthJson.data, { word: "evolve", meaning: "进化" })
  const lastAnth = requests.filter((r) => r.url === "/anthropic/v1/messages").at(-1)
  assert.equal(lastAnth?.headers.authorization, `Bearer ${apiKey}`)
  assert.equal(lastAnth?.headers["x-api-key"], undefined)

  const errorCases = [
    ["/err401/openai/v1", "openai", "AUTH"],
    ["/err403/openai/v1", "openai", "FORBIDDEN"],
    ["/err429/openai/v1", "openai", "RATE_LIMIT"],
    ["/model404/openai/v1", "openai", "MODEL_NOT_FOUND"],
    ["/badresp/openai/v1", "openai", "BAD_RESPONSE"],
    ["/slow/openai/v1", "openai", "TIMEOUT"],
  ] as const
  for (const [suffix, format, code] of errorCases) {
    const adapter = createAiAdapter({
      baseUrl: `${base}${suffix}`,
      apiFormat: format,
      apiKey,
      model: "fake-model",
      timeoutMs: 120,
    })
    await assert.rejects(
      () => adapter.generateText("hi"),
      (error: unknown) => error instanceof AiAdapterError && error.code === code && !error.message.includes(apiKey),
    )
  }
  const badJson = createAiAdapter({
    baseUrl: `${base}/badjson/openai/v1`,
    apiFormat: "openai",
    apiKey,
    model: "fake-model",
  })
  await assert.rejects(
    () => badJson.generateJson("JSON"),
    (error: unknown) => error instanceof AiAdapterError && error.code === "BAD_JSON",
  )

  const okTest = await testProviderConnection({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    authStyle: "bearer",
    apiKey,
    model: "fake-model",
  })
  assert.equal(okTest.ok, true)
  assert.equal(okTest.model, "fake-openai")
  const listTest = await testProviderConnection({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    authStyle: "bearer",
    apiKey,
  })
  assert.equal(listTest.ok, true)
  assert.equal(listTest.modelCount, 2)
  const missingKeyTest = await testProviderConnection({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    apiKey: "",
    model: "fake-model",
  })
  assert.equal(missingKeyTest.ok, false)
  assert.equal(missingKeyTest.error?.code, "MISSING_KEY")
  const noModelAnthropic = await testProviderConnection({
    baseUrl: `${base}/anthropic`,
    apiFormat: "anthropic",
    apiKey,
  })
  assert.equal(noModelAnthropic.ok, false)
  assert.equal(noModelAnthropic.error?.code, "NO_MODEL")
  const unauthorized = await testProviderConnection({
    baseUrl: `${base}/err401/openai/v1`,
    apiFormat: "openai",
    apiKey,
    model: "fake-model",
  })
  assert.equal(unauthorized.ok, false)
  assert.equal(unauthorized.error?.code, "AUTH")
  assert.equal(String(unauthorized.error?.message).includes(apiKey), false)
})

test("M3 providers, models and default model CRUD/persistence", async (t) => {
  const tmp = tempDir(t, "el-m3-providers-")
  const dbPath = path.join(tmp, "app.sqlite")
  let database = new LocalDatabase(dbPath)
  t.after(() => database.close())

  assert.equal(PROVIDER_PRESETS.length, 6)
  assert.equal(findProviderPreset("opencode-go")?.apiFormat, "openai")

  const preset1 = await database.write((db) => createPresetProvider(db, "opencode-go", () => new Date("2026-12-19T10:00:00.000Z")))
  assert.equal(preset1.created, true)
  assert.equal(preset1.provider.kind, "preset")
  assert.equal(preset1.provider.hasKey, false)
  assert.equal(preset1.provider.models.length, 4)
  const presetAgain = await database.write((db) => createPresetProvider(db, "opencode-go"))
  assert.equal(presetAgain.created, false)
  assert.equal(presetAgain.provider.id, preset1.provider.id)

  const custom1 = await database.write((db) => createCustomProvider(db))
  assert.equal(custom1.kind, "custom")
  assert.equal(custom1.name, "新供应商")
  assert.equal(custom1.baseUrl, "")
  assert.equal(custom1.apiFormat, "openai")
  const custom2 = await database.write((db) => createCustomProvider(db))
  assert.equal(custom2.name, "新供应商 2")

  const updated = await database.write((db) =>
    updateProvider(db, custom1.id, {
      name: "本地假服务器",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiFormat: "anthropic",
      authStyle: "x-api-key",
      enabled: true,
    }),
  )
  assert.equal(updated.name, "本地假服务器")
  assert.equal(updated.apiFormat, "anthropic")
  assert.equal(updated.authStyle, "x-api-key")
  await assert.rejects(
    () => database.write((db) => updateProvider(db, custom1.id, { baseUrl: "ftp://bad" })),
    (error: unknown) => error instanceof ProviderError && error.code === "INVALID_BASE_URL",
  )
  await assert.rejects(
    () => database.write((db) => updateProvider(db, custom1.id, { name: "   " })),
    (error: unknown) => error instanceof ProviderError && error.code === "INVALID_NAME",
  )

  const model1 = await database.write((db) =>
    addProviderModel(db, custom1.id, { modelId: "model-a", tags: ["1M", "视觉", "1M"] }),
  )
  assert.deepEqual(model1.tags, ["1M", "视觉"])
  await assert.rejects(
    () => database.write((db) => addProviderModel(db, custom1.id, { modelId: "model-a" })),
    (error: unknown) => error instanceof ProviderError && error.code === "MODEL_EXISTS",
  )
  const model2 = await database.write((db) => addProviderModel(db, custom1.id, { modelId: "model-b", tags: "fast, cheap" }))
  assert.deepEqual(model2.tags, ["fast", "cheap"])
  const editedModel = await database.write((db) =>
    updateProviderModel(db, model1.id, { modelId: "model-a2", tags: ["1M"], enabled: true }),
  )
  assert.equal(editedModel.modelId, "model-a2")
  assert.deepEqual(editedModel.tags, ["1M"])

  // Default model persists across reopen.
  const state1 = await database.write((db) => setDefaultModel(db, custom1.id, "model-a2"))
  assert.equal(state1.defaultModelValid, true)
  assert.equal(state1.defaultModelLabel, "本地假服务器 · model-a2")
  assert.equal(state1.providers.filter((provider) => provider.kind === "preset").length, 1)
  assert.equal(state1.providers.filter((provider) => provider.kind === "custom").length, 2)

  // Key marker + test result status.
  const withKey = await database.write((db) => setProviderHasKey(db, custom1.id, true))
  assert.equal(withKey.hasKey, true)
  const tested = await database.write((db) =>
    setProviderTestResult(db, custom1.id, { status: "success", at: "2026-12-19T10:05:00.000Z", error: null }),
  )
  assert.equal(tested.lastTestStatus, "success")
  assert.equal(tested.lastTestAt, "2026-12-19T10:05:00.000Z")
  const failed = await database.write((db) =>
    setProviderTestResult(db, custom1.id, { status: "error", at: "2026-12-19T10:06:00.000Z", error: "AUTH: bad key" }),
  )
  assert.equal(failed.lastTestStatus, "error")
  assert.equal(failed.lastTestError, "AUTH: bad key")
  // Changing connection settings clears the previous test status.
  const resetTest = await database.write((db) => updateProvider(db, custom1.id, { baseUrl: "http://127.0.0.1:9999/v2" }))
  assert.equal(resetTest.lastTestStatus, null)
  assert.equal(resetTest.lastTestAt, null)

  // Disabling provider invalidates the default selection but preserves stored settings.
  await database.write((db) => updateProvider(db, custom1.id, { enabled: false }))
  const disabledDefault = await database.read((db) => getModelSettingsState(db))
  assert.equal(disabledDefault.defaultModelValid, false)
  assert.ok(disabledDefault.defaultModel)
  await assert.rejects(
    () => database.write((db) => setDefaultModel(db, custom1.id, "model-a2")),
    (error: unknown) => error instanceof ProviderError && error.code === "PROVIDER_DISABLED",
  )
  await database.write((db) => updateProvider(db, custom1.id, { enabled: true }))

  // Copy config never contains key material or key status.
  const provider = await database.read((db) => getProviderRow(db, custom1.id))
  const config = providerConfigForCopy(provider!)
  assert.equal(JSON.stringify(config).includes("hasKey"), false)
  assert.equal(JSON.stringify(config).includes("apiKey"), false)
  assert.equal(("apiKey" in config), false)

  // Preset reset restores template values and models, keeps has_key.
  await database.write((db) => updateProvider(db, preset1.provider.id, { name: "改名", baseUrl: "http://example.com", apiFormat: "anthropic" }))
  await database.write((db) => setProviderHasKey(db, preset1.provider.id, true))
  const reset = await database.write((db) => resetPresetProvider(db, preset1.provider.id))
  const template = findProviderPreset("opencode-go")!
  assert.equal(reset.name, template.name)
  assert.equal(reset.baseUrl, template.baseUrl)
  assert.equal(reset.apiFormat, template.apiFormat)
  assert.equal(reset.hasKey, true)
  assert.deepEqual(reset.models.map((model) => model.modelId), template.suggestedModels.map((model) => model.modelId))

  // Deleting model clears default; deleting custom provider works; presets are protected.
  await database.write((db) => deleteProviderModel(db, model1.id))
  const afterModelDelete = await database.read((db) => getModelSettingsState(db))
  assert.equal(afterModelDelete.defaultModel, null)
  await database.write((db) => deleteProvider(db, custom2.id))
  await assert.rejects(
    () => database.write((db) => deleteProvider(db, preset1.provider.id)),
    (error: unknown) => error instanceof ProviderError && error.code === "PRESET_NOT_DELETABLE",
  )
  await database.write((db) => clearDefaultModel(db))
  const list = await database.read((db) => listProviders(db))
  assert.equal(list.some((entry) => entry.id === custom2.id), false)

  // Persistence after close/reopen.
  await database.write((db) => setDefaultModel(db, custom1.id, "model-b"))
  await database.close()
  database = new LocalDatabase(dbPath)
  const reopened = await database.read((db) => getModelSettingsState(db))
  assert.equal(reopened.defaultModelValid, true)
  assert.equal(reopened.defaultModelLabel, "本地假服务器 · model-b")
  assert.equal(reopened.providers.find((entry) => entry.id === custom1.id)?.hasKey, true)
})

test("M3 AI adapter retries network failures once but never retries HTTP errors", async (t) => {
  let count = 0
  let mode: "fail-once" | "always-fail" | "ok" = "fail-once"
  const server = http.createServer((req, res) => {
    count += 1
    if ((req.url || "").includes("/err401/")) {
      res.writeHead(401, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: { message: "bad key" } }))
      return
    }
    if (mode === "always-fail" || (mode === "fail-once" && count === 1)) {
      req.socket.destroy()
      return
    }
    const body = JSON.stringify({ model: "fake-model", choices: [{ message: { content: "OK" } }], usage: { total_tokens: 1 } })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const adapter = createAiAdapter({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    apiKey: "test-key",
    model: "fake-model",
    timeoutMs: 5000,
  })

  // First connection drops before response; second attempt succeeds.
  count = 0
  mode = "fail-once"
  const first = await adapter.generateText("hi")
  assert.equal(first.text, "OK")
  assert.equal(first.attempts, 2)
  assert.equal(count, 2)

  // testProviderConnection also reports that a retry was needed.
  count = 0
  mode = "fail-once"
  const tested = await testProviderConnection({
    baseUrl: `${base}/openai/v1`,
    apiFormat: "openai",
    apiKey: "test-key",
    model: "fake-model",
    timeoutMs: 5000,
  })
  assert.equal(tested.ok, true)
  assert.equal(tested.attempts, 2)
  assert.equal(count, 2)

  // Two consecutive network failures: exactly two attempts, clear retry suffix in message.
  count = 0
  mode = "always-fail"
  await assert.rejects(
    () => adapter.generateText("hi"),
    (error: unknown) =>
      error instanceof AiAdapterError &&
      error.code === "NETWORK" &&
      error.attempts === 2 &&
      error.message.includes("已自动重试 1 次"),
  )
  assert.equal(count, 2)

  // HTTP 401 is a real server answer: no retry at all.
  count = 0
  mode = "ok"
  const authAdapter = createAiAdapter({
    baseUrl: `${base}/err401/openai/v1`,
    apiFormat: "openai",
    apiKey: "test-key",
    model: "fake-model",
    timeoutMs: 5000,
  })
  await assert.rejects(
    () => authAdapter.generateText("hi"),
    (error: unknown) => error instanceof AiAdapterError && error.code === "AUTH",
  )
  assert.equal(count, 1)
})
