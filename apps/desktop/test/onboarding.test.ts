import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { ServiceError } from "../../../packages/core/src/service.ts"
import type { DictionaryLookup } from "../../../packages/core/src/dictionary.ts"
import { defaultBrowserFromProgId, detectBrowsers } from "../src/core/browser-detect.ts"
import { LocalDatabase } from "../src/core/db.ts"
import {
  ONBOARDING_SETTING_KEY,
  applyCompleteOnDb,
  applyOnboardingPatchOnDb,
  classifyAndInitOnboarding,
  completeOnboarding,
  createFreshOnboardingState,
  inspectOnboardingSignals,
  readOnboardingState,
  readOnboardingStateFromDb,
  runOnboardingTrial,
  serializeOnboardingState,
  updateOnboardingState,
  writeOnboardingStateOnDb,
} from "../src/core/onboarding.ts"
import { countEvents, getSetting, readProfile, setSetting } from "../src/core/repository.ts"

function tempDir(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup
    }
  })
  return dir
}

async function freshDb(t: { after: (fn: () => void | Promise<void>) => void }, prefix = "el-ob-"): Promise<{ dir: string; dbPath: string; database: LocalDatabase }> {
  const dir = tempDir(t, prefix)
  const dbPath = path.join(dir, "english-learning.sqlite")
  const database = new LocalDatabase(dbPath)
  t.after(() => database.close())
  return { dir, dbPath, database }
}

function nowFn(iso = "2026-12-22T08:00:00.000Z") {
  return () => new Date(iso)
}

test("onboarding classification: fresh install, upgrades and existing user data never mis-trigger", async (t) => {
  const fixedNow = nowFn()
  // Fresh DB -> new install, in_progress/welcome, should show automatically.
  {
    const { database } = await freshDb(t, "el-ob-new-")
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: false,
      legacyAvailable: false,
      now: fixedNow,
    })
    assert.equal(result.classification, "new-install")
    assert.equal(result.mode, "auto")
    assert.equal(result.shouldShow, true)
    assert.equal(result.state.status, "in_progress")
    assert.equal(result.state.step, "welcome")
    assert.deepEqual(result.state.skipped, { ai: false, dictionary: false })
    assert.equal(result.state.version, 1)
    assert.equal(result.state.startedAt, fixedNow().toISOString())
    assert.equal(result.state.completedAt, null)
  }

  // Existing DB without onboarding state -> old user upgrade, completed and silent.
  {
    const { database } = await freshDb(t, "el-ob-upgrade-")
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: true,
      legacyAvailable: false,
      now: fixedNow,
    })
    assert.equal(result.classification, "upgrade-existing")
    assert.equal(result.shouldShow, false)
    assert.equal(result.mode, "none")
    assert.equal(result.state.status, "completed")
    assert.equal(result.state.completedReason, "upgrade-existing")
    assert.equal(result.state.step, "done")
  }

  // Each real user-data signal classifies as existing-data on a new DB.
  const signals: Array<[string, (database: LocalDatabase) => Promise<void>]> = [
    [
      "events",
      (database) =>
        database.write((db) => {
          db.prepare(
            "INSERT INTO events (id, text, normalized, type, action, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run("e1", "evolve", "evolve", "word", "translate", '{"kind":"translation"}', fixedNow().toISOString())
        }),
    ],
    [
      "goal",
      (database) =>
        database.write((db) => {
          db.prepare("UPDATE profile SET goal = ?, updated_at = ? WHERE id = 1").run("Read English docs", fixedNow().toISOString())
        }),
    ],
    [
      "provider",
      (database) =>
        database.write((db) => {
          db.prepare(
            "INSERT INTO ai_providers (id, name, kind, preset_key, enabled, base_url, api_format, auth_style, sort_order, has_key, created_at, updated_at) VALUES (?, ?, 'preset', ?, 1, ?, 'openai', 'bearer', 0, 0, ?, ?)",
          ).run("p1", "DeepSeek", "deepseek", "https://example.test", fixedNow().toISOString(), fixedNow().toISOString())
        }),
    ],
    [
      "learning-card",
      (database) =>
        database.write((db) => {
          db.prepare(
            "INSERT INTO learning_cards (id, day, word, normalized, type, senses_json, examples_json, origin, created_at, updated_at) VALUES (?, ?, ?, ?, 'word', '[]', '[]', 'ai', ?, ?)",
          ).run("c1", "2026-12-22", "evolve", "evolve", fixedNow().toISOString(), fixedNow().toISOString())
        }),
    ],
    [
      "learning-deck",
      (database) =>
        database.write((db) => {
          db.prepare(
            "INSERT INTO learning_decks (id, day, goal_snapshot, cards_json, created_at) VALUES (?, ?, '', '[]', ?)",
          ).run("d1", "2026-12-22", fixedNow().toISOString())
        }),
    ],
    [
      "added-dictionary",
      (database) =>
        database.write((db) => {
          db.prepare(
            "INSERT INTO dictionaries (id, name, role, path, source, entries, size_bytes, status, imported_at, updated_at) VALUES (?, ?, 'added', ?, 'sqlite', 10, 100, 'ready', ?, ?)",
          ).run("added-1", "My Dictionary", path.join(os.tmpdir(), "x.sqlite"), fixedNow().toISOString(), fixedNow().toISOString())
        }),
    ],
    [
      "custom-dictionary-path",
      (database) => database.write((db) => setSetting(db, "dictionaryPath", "C:/custom/dictionary.sqlite")),
    ],
  ]
  for (const [label, seed] of signals) {
    const { database } = await freshDb(t, `el-ob-signal-${label}-`)
    await seed(database)
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: false,
      legacyAvailable: false,
      now: fixedNow,
    })
    assert.equal(result.classification, "existing-data", label)
    assert.equal(result.shouldShow, false, label)
    assert.equal(result.state.status, "completed", label)
    assert.equal(result.state.completedReason, "existing-data", label)
  }

  // System-generated bookkeeping (bridge token, practice pool cache) is not a user data signal.
  {
    const { database } = await freshDb(t, "el-ob-bookkeeping-")
    await database.write((db) => {
      setSetting(db, "bridgeToken", "internal-only-token")
      setSetting(db, "learningPracticePool", { day: "2026-12-22", cards: [] })
    })
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: false,
      legacyAvailable: false,
      now: fixedNow,
    })
    assert.equal(result.classification, "new-install")
    assert.equal(result.shouldShow, true)
  }

  // Legacy OpenCode data available -> completed, legacy import entry remains the flow.
  {
    const { database } = await freshDb(t, "el-ob-legacy-")
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: false,
      legacyAvailable: true,
      now: fixedNow,
    })
    assert.equal(result.classification, "legacy-source")
    assert.equal(result.shouldShow, false)
    assert.equal(result.state.completedReason, "legacy-source")
  }

  // Existing in-progress resumes the saved step; completed never auto-shows.
  {
    const { database } = await freshDb(t, "el-ob-resume-")
    await database.write((db) => {
      writeOnboardingStateOnDb(db, {
        ...createFreshOnboardingState(fixedNow().toISOString()),
        step: "ai",
        skipped: { ai: true, dictionary: false },
        providerId: "provider-1",
        updatedAt: fixedNow().toISOString(),
      })
    })
    const resumed = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: true,
      legacyAvailable: true,
      now: nowFn("2026-12-23T00:00:00.000Z"),
    })
    assert.equal(resumed.classification, "in-progress")
    assert.equal(resumed.shouldShow, true)
    assert.equal(resumed.mode, "auto")
    assert.equal(resumed.state.step, "ai")
    assert.equal(resumed.state.providerId, "provider-1")
    assert.equal(resumed.state.skipped.ai, true)

    const completed = await database.write((db) => applyCompleteOnDb(db, "wizard", "2026-12-23T01:00:00.000Z"))
    assert.equal(completed.ok, true)
    const again = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: true,
      legacyAvailable: true,
      now: nowFn("2026-12-24T00:00:00.000Z"),
    })
    assert.equal(again.classification, "completed")
    assert.equal(again.shouldShow, false)
    assert.equal(again.mode, "none")
    assert.equal(again.state.completedAt, "2026-12-23T01:00:00.000Z")
  }
})

test("onboarding state repairs damaged JSON and normalizes illegal steps without blocking startup", async (t) => {
  // Damaged state on a truly fresh DB -> repaired into in_progress/welcome.
  {
    const { database } = await freshDb(t, "el-ob-corrupt-fresh-")
    await database.write((db) => {
      db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)").run(
        ONBOARDING_SETTING_KEY,
        "{not valid json",
        "2026-12-22T00:00:00.000Z",
      )
    })
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: false,
      legacyAvailable: false,
      now: nowFn(),
    })
    assert.equal(result.classification, "repaired")
    assert.equal(result.repaired, true)
    assert.equal(result.shouldShow, true)
    assert.equal(result.state.status, "in_progress")
    assert.equal(result.state.step, "welcome")
    assert.equal((await readOnboardingState(database))?.status, "in_progress")
  }

  // Damaged state on an old DB with data -> repaired to completed, no wizard.
  {
    const { database } = await freshDb(t, "el-ob-corrupt-old-")
    await database.write((db) => {
      db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)").run(
        ONBOARDING_SETTING_KEY,
        JSON.stringify({ version: 99, status: "in_progress", step: "ai" }),
        "2026-12-22T00:00:00.000Z",
      )
    })
    const result = await classifyAndInitOnboarding(database, {
      dbExistedBeforeBoot: true,
      legacyAvailable: false,
      now: nowFn(),
    })
    assert.equal(result.classification, "repaired")
    assert.equal(result.shouldShow, false)
    assert.equal(result.state.status, "completed")
    assert.equal(result.state.completedReason, "repaired")
  }

  // Illegal step in a valid in_progress state normalizes to welcome rather than crashing.
  {
    const { database } = await freshDb(t, "el-ob-badstep-")
    await database.write((db) => {
      writeOnboardingStateOnDb(db, { ...createFreshOnboardingState("2026-12-22T00:00:00.000Z"), step: "bogus" as never })
    })
    const state = await readOnboardingState(database)
    assert.equal(state?.status, "in_progress")
    assert.equal(state?.step, "welcome")
  }
})

test("onboarding updates whitelist fields, never store secrets/results, and complete is idempotent", async (t) => {
  const { database } = await freshDb(t, "el-ob-state-")
  const start = await classifyAndInitOnboarding(database, {
    dbExistedBeforeBoot: false,
    legacyAvailable: false,
    now: nowFn(),
  })
  assert.equal(start.state.step, "welcome")

  const secretKey = "sk-test-SECRET-1234567890abcdef"
  const secretToken = "bridge-token-SECRET-1234567890"
  const resultText = "translation result SECRET TEXT"

  await database.write((db) => {
    // A stored state containing injected sensitive fields is parsed with whitelist only.
    const state = {
      ...createFreshOnboardingState("2026-12-22T00:00:00.000Z"),
      step: "ai",
      skipped: { ai: true, dictionary: false },
      providerId: "p-1",
      apiKey: secretKey,
      token: secretToken,
      result: resultText,
      nested: { key: secretKey },
    }
    setSetting(db, ONBOARDING_SETTING_KEY, state)
  })
  const parsed = await readOnboardingState(database)
  assert.equal(parsed?.step, "ai")
  assert.equal(parsed?.providerId, "p-1")
  const parsedText = JSON.stringify(parsed)
  assert.ok(!parsedText.includes(secretKey))
  assert.ok(!parsedText.includes(secretToken))
  assert.ok(!parsedText.includes(resultText))
  assert.deepEqual(Object.keys(parsed!).sort(), [
    "completedAt",
    "completedReason",
    "providerId",
    "skipped",
    "startedAt",
    "status",
    "step",
    "updatedAt",
    "version",
  ])

  // Walk all steps; skipped flags merge and stay boolean.
  for (const step of ["dictionary", "trial", "done"]) {
    const r = await updateOnboardingState(database, {
      step,
      providerId: "p-1",
      skipped: { dictionary: true },
      // Attempted sensitive fields must be ignored.
      key: secretKey,
      token: secretToken,
      result: { markdown: resultText },
      text: "evolve",
    })
    assert.equal(r.ok, true)
    assert.equal(r.state?.step, step)
    assert.equal(r.state?.skipped.ai, true)
    assert.equal(r.state?.skipped.dictionary, true)
  }

  const invalidStep = await updateOnboardingState(database, { step: "unknown-step" })
  assert.equal(invalidStep.ok, false)
  assert.equal(invalidStep.code, "INVALID_STEP")
  assert.equal((await readOnboardingState(database))?.step, "done")

  const invalidProvider = await updateOnboardingState(database, { providerId: 42 })
  assert.equal(invalidProvider.ok, false)
  assert.equal(invalidProvider.code, "INVALID_PROVIDER")

  const done = await completeOnboarding(database, "wizard", nowFn("2026-12-22T09:30:00.000Z"))
  assert.equal(done.ok, true)
  assert.equal(done.state?.status, "completed")
  assert.equal(done.state?.step, "done")
  assert.equal(done.state?.completedReason, "wizard")
  assert.equal(done.state?.completedAt, "2026-12-22T09:30:00.000Z")

  // Further updates/complete attempts do not re-open or alter a completed wizard.
  const blocked = await updateOnboardingState(database, { step: "ai", skipped: { ai: false } })
  assert.equal(blocked.ok, true)
  assert.equal(blocked.unchanged, true)
  assert.equal(blocked.state?.status, "completed")
  assert.equal(blocked.state?.step, "done")
  const again = await completeOnboarding(database, "wizard", nowFn("2026-12-23T09:30:00.000Z"))
  assert.equal(again.alreadyCompleted, true)
  assert.equal(again.state?.completedAt, "2026-12-22T09:30:00.000Z")

  // Stored settings JSON never contains any secret/result values.
  await database.read((db) => {
    const row = db.prepare("SELECT value_json FROM settings WHERE key = ?").get(ONBOARDING_SETTING_KEY) as {
      value_json: string
    }
    assert.ok(!row.value_json.includes(secretKey))
    assert.ok(!row.value_json.includes(secretToken))
    assert.ok(!row.value_json.includes(resultText))
    assert.ok(!row.value_json.includes("apiKey"))
    assert.ok(!row.value_json.includes("token"))
    assert.ok(!row.value_json.includes("result"))
  })

  // Serializer itself only exposes whitelisted keys.
  const serialized = serializeOnboardingState(done.state!)
  assert.ok(!serialized.includes(secretKey))
  assert.ok(!serialized.includes(secretToken))
})

test("onboarding data signals inspect tables and ignore system keys", async (t) => {
  const { database } = await freshDb(t, "el-ob-signals-")
  const empty = await database.read((db) => inspectOnboardingSignals(db))
  assert.deepEqual(empty, {
    events: 0,
    goal: false,
    providers: 0,
    learningCards: 0,
    learningDecks: 0,
    addedDictionaries: 0,
    customDictionaryPath: false,
  })
  await database.write((db) => {
    setSetting(db, "bridgeToken", "abc")
    setSetting(db, "learningPracticePool", { day: "x" })
  })
  const stillEmpty = await database.read((db) => inspectOnboardingSignals(db))
  assert.deepEqual(stillEmpty, empty)
})

function fakeDictionary(entries: Record<string, unknown>): DictionaryLookup {
  return {
    lookup(text: string) {
      return entries[text.toLowerCase()] as never
    },
  }
}

test("onboarding trial uses dictionary/AI previews without writing History or settings", async (t) => {
  const { database } = await freshDb(t, "el-ob-trial-")
  const dictHit = {
    source: "oald",
    sourceLabel: "牛津高阶",
    headword: "serendipity",
    phonetic: { uk: "/ˌserənˈdɪpəti/", us: "/ˌserənˈdɪpəti/" },
    senses: [{ partOfSpeech: "n.", definitions: ["意外发现珍奇事物的能力"] }],
    examples: [{ en: "Finding the cafe was pure serendipity.", zh: "发现这家咖啡馆纯属意外之喜。" }],
    match: "exact",
  }
  const dictionary = fakeDictionary({ serendipity: dictHit })

  const dictResult = await runOnboardingTrial(
    { database, dictionary, generate: undefined, now: nowFn(), logger: undefined },
    { text: "Serendipity", mode: "translate" },
  )
  assert.equal(dictResult.ok, true)
  if (dictResult.ok) {
    assert.equal(dictResult.mode, "translate")
    assert.equal(dictResult.source, "dictionary")
    assert.equal(dictResult.result.provider, "dictionary")
    assert.equal((dictResult.result as { headword: string }).headword, "serendipity")
    assert.equal((dictResult.result as { sourceLabel?: string }).sourceLabel, "牛津高阶")
  }

  // AI translation fallback (when the dictionary has no hit or no dictionary exists).
  let promptSeen = ""
  const aiRaw = JSON.stringify({
    headword: "ephemeral",
    phonetic: { uk: "/ɪˈfemərəl/", us: "/ɪˈfemərəl/" },
    translation: "短暂的",
    senses: [{ partOfSpeech: "adj.", definitions: ["短暂的；转瞬即逝的"] }],
    examples: [{ en: "Fame is ephemeral.", zh: "名声是短暂的。" }],
  })
  const aiResult = await runOnboardingTrial(
    {
      database,
      dictionary,
      generate: async (prompt) => {
        promptSeen = prompt
        return aiRaw
      },
      now: nowFn(),
    },
    { text: "ephemeral", mode: "translate" },
  )
  assert.equal(aiResult.ok, true)
  if (aiResult.ok) {
    assert.equal(aiResult.source, "ai")
    assert.equal(aiResult.result.provider, "ai")
    assert.equal((aiResult.result as { translation: string }).translation, "短暂的")
  }
  assert.ok(promptSeen.includes("ephemeral"))

  // Explain mode uses AI and returns markdown.
  const explain = await runOnboardingTrial(
    { database, dictionary, generate: async () => "## 用法\n\n- 常用于书面语。", now: nowFn() },
    { text: "ephemeral pleasures", mode: "explain" },
  )
  assert.equal(explain.ok, true)
  if (explain.ok) {
    assert.equal(explain.result.kind, "explain")
    assert.ok((explain.result as { markdown: string }).markdown.includes("用法"))
  }

  // Neither AI nor dictionary hit -> explicit human-readable prompt, never a fake result.
  const none = await runOnboardingTrial(
    { database, dictionary: undefined, generate: undefined, now: nowFn() },
    { text: "ephemeral", mode: "translate" },
  )
  assert.equal(none.ok, false)
  if (!none.ok) {
    assert.equal(none.code, "NEED_AI_OR_DICTIONARY")
    assert.ok(none.message.includes("需要先配置 AI 服务或添加本地词典"))
  }

  const missingExplain = await runOnboardingTrial(
    { database, dictionary, generate: undefined, now: nowFn() },
    { text: "ephemeral", mode: "explain" },
  )
  assert.equal(missingExplain.ok, false)
  if (!missingExplain.ok) assert.equal(missingExplain.code, "NEED_AI_OR_DICTIONARY")

  // Invalid inputs never call the model.
  let called = false
  const counter = async () => {
    called = true
    return aiRaw
  }
  const empty = await runOnboardingTrial({ database, dictionary, generate: counter, now: nowFn() }, { text: "   ", mode: "translate" })
  assert.equal(empty.ok, false)
  if (!empty.ok) assert.equal(empty.code, "INVALID_TEXT")
  const tooLong = await runOnboardingTrial(
    { database, dictionary, generate: counter, now: nowFn() },
    { text: "a".repeat(601), mode: "translate" },
  )
  assert.equal(tooLong.ok, false)
  if (!tooLong.ok) assert.equal(tooLong.code, "INVALID_TEXT")
  const chinese = await runOnboardingTrial(
    { database, dictionary, generate: counter, now: nowFn() },
    { text: "你好", mode: "translate" },
  )
  assert.equal(chinese.ok, false)
  const badMode = await runOnboardingTrial({ database, dictionary, generate: counter, now: nowFn() }, { text: "hello", mode: "ask" })
  assert.equal(badMode.ok, false)
  if (!badMode.ok) assert.equal(badMode.code, "INVALID_MODE")
  assert.equal(called, false)

  // Configuration errors map to the shared guidance; provider errors stay readable.
  const unconfigured = await runOnboardingTrial(
    {
      database,
      dictionary: undefined,
      generate: async () => {
        throw new ServiceError("AI_NOT_CONFIGURED", "尚未设置默认模型，请在 设置 → 模型设置 中选择。", 400)
      },
      now: nowFn(),
    },
    { text: "ephemeral", mode: "translate" },
  )
  assert.equal(unconfigured.ok, false)
  if (!unconfigured.ok) {
    assert.equal(unconfigured.code, "NEED_AI_OR_DICTIONARY")
    assert.ok(unconfigured.message.includes("需要先配置 AI 服务或添加本地词典"))
  }
  const providerError = await runOnboardingTrial(
    {
      database,
      dictionary: undefined,
      generate: async () => {
        throw new ServiceError("AI_AUTH", "AI 请求失败：API Key 无效或已过期（401）。", 502)
      },
      now: nowFn(),
    },
    { text: "ephemeral", mode: "translate" },
  )
  assert.equal(providerError.ok, false)
  if (!providerError.ok) {
    assert.equal(providerError.code, "AI_AUTH")
    assert.ok(providerError.message.includes("API Key 无效"))
  }

  // Database is untouched: no events, no deck, no settings, no cards.
  assert.equal(await database.read((db) => countEvents(db)), 0)
  const counts = await database.read((db) => ({
    settings: Number((db.prepare("SELECT COUNT(*) AS c FROM settings").get() as { c: number }).c),
    decks: Number((db.prepare("SELECT COUNT(*) AS c FROM learning_decks").get() as { c: number }).c),
    cards: Number((db.prepare("SELECT COUNT(*) AS c FROM learning_cards").get() as { c: number }).c),
    profileGoal: readProfile(db).goal,
  }))
  assert.deepEqual(counts, { settings: 0, decks: 0, cards: 0, profileGoal: "" })
})

test("onboarding trial keeps initialized onboarding state free of trial text/results", async (t) => {
  const { database } = await freshDb(t, "el-ob-trial-state-")
  const init = await classifyAndInitOnboarding(database, { dbExistedBeforeBoot: false, legacyAvailable: false, now: nowFn() })
  await updateOnboardingState(database, { step: "trial" })
  const before = await database.read((db) => JSON.stringify(getSetting(db, ONBOARDING_SETTING_KEY)))
  const trialText = "unique-trial-text-marker"
  const result = await runOnboardingTrial(
    {
      database,
      dictionary: undefined,
      generate: async () =>
        JSON.stringify({
          headword: trialText,
          translation: "trial-translation-marker",
          senses: [{ partOfSpeech: "n.", definitions: ["preview-definition-marker"] }],
          examples: [],
        }),
      now: nowFn(),
    },
    { text: trialText, mode: "translate" },
  )
  assert.equal(result.ok, true)
  const after = await database.read((db) => JSON.stringify(getSetting(db, ONBOARDING_SETTING_KEY)))
  assert.equal(after, before)
  assert.ok(!after.includes(trialText))
  assert.ok(!after.includes("trial-translation-marker"))
  assert.equal(init.state.step, "welcome")
  assert.equal(await database.read((db) => countEvents(db)), 0)
})

test("browser detection marks installed browsers and prioritizes the Windows default", () => {
  const env = {
    ProgramFiles: "C:\\PF",
    "ProgramFiles(x86)": "C:\\PF86",
    LOCALAPPDATA: "C:\\Local",
  }
  const edgePath = path.resolve("C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe")
  const chromePath = path.resolve("C:\\PF\\Google\\Chrome\\Application\\chrome.exe")

  const onlyEdge = detectBrowsers({
    platform: "win32",
    env,
    exists: (file) => file === edgePath,
    readDefaultProgId: () => "MSEdgeHTM",
    now: nowFn(),
  })
  assert.equal(onlyEdge.ok, true)
  assert.equal(onlyEdge.defaultBrowser, "edge")
  assert.equal(onlyEdge.browsers.length, 1)
  assert.deepEqual(
    { id: onlyEdge.browsers[0].id, isDefault: onlyEdge.browsers[0].isDefault, url: onlyEdge.browsers[0].extensionsUrl },
    { id: "edge", isDefault: true, url: "edge://extensions" },
  )

  const both = detectBrowsers({
    platform: "win32",
    env,
    exists: (file) => file === edgePath || file === chromePath,
    readDefaultProgId: () => "ChromeHTML",
    now: nowFn(),
  })
  assert.equal(both.defaultBrowser, "chrome")
  assert.deepEqual(both.browsers.map((b) => b.id), ["chrome", "edge"])
  assert.equal(both.browsers[0].isDefault, true)
  assert.equal(both.browsers[0].extensionsUrl, "chrome://extensions")
  assert.equal(both.browsers[1].isDefault, false)

  const unknownDefault = detectBrowsers({
    platform: "win32",
    env,
    exists: (file) => file === edgePath || file === chromePath,
    readDefaultProgId: () => "FirefoxURL",
    now: nowFn(),
  })
  assert.equal(unknownDefault.defaultBrowser, null)
  assert.deepEqual(unknownDefault.browsers.map((b) => b.id), ["edge", "chrome"])
  assert.ok(unknownDefault.browsers.every((b) => !b.isDefault))

  const none = detectBrowsers({
    platform: "win32",
    env,
    exists: () => false,
    readDefaultProgId: () => "",
    now: nowFn(),
  })
  assert.deepEqual(none.browsers, [])
  assert.equal(none.defaultBrowser, null)

  const otherPlatform = detectBrowsers({
    platform: "darwin",
    env,
    exists: () => true,
    readDefaultProgId: () => "MSEdgeHTM",
    now: nowFn(),
  })
  assert.deepEqual(otherPlatform.browsers, [])

  assert.equal(defaultBrowserFromProgId("MSEdgeHTM"), "edge")
  assert.equal(defaultBrowserFromProgId("ChromeHTML"), "chrome")
  assert.equal(defaultBrowserFromProgId("IE.HTTP"), null)
  assert.equal(defaultBrowserFromProgId(""), null)
})
