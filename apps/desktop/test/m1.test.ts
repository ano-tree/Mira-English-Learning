import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { backup as sqliteBackup, DatabaseSync } from "node:sqlite"

import { APP_VERSION, ensureAppPaths, resolveDataDir, resolveDictionaryPath, resolveAppPaths } from "../src/core/paths.ts"
import { LocalDatabase, SCHEMA_VERSION } from "../src/core/db.ts"
import { createLogger } from "../src/core/logger.ts"
import {
  countEvents,
  getEventById,
  getHistorySnapshot,
  getSetting,
  readEvents,
  readProfile,
  setSetting,
  copyTextForEvent,
} from "../src/core/repository.ts"
import { SqliteKV } from "../src/core/sqlite-kv.ts"
import { VocabStore } from "../../../packages/plugin/src/core/store.ts"
import {
  detectLegacy,
  importLegacyIntoLocal,
  legacyPluginPrefix,
  readLegacyData,
} from "../src/core/legacy-import.ts"
import { startAppBridge, ensureBridgeToken } from "../src/core/bridge-runtime.ts"
import { backupLocalDatabase } from "../src/core/backup.ts"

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

function event(overrides: Record<string, unknown> = {}) {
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
      translation: "进化；演变",
      senses: [{ partOfSpeech: "v.", definitions: ["（使）逐渐形成，逐步发展，逐渐演变"] }],
      examples: [{ en: "Species evolve over time.", zh: "物种随着时间进化。" }],
      provider: "dictionary",
      source: "oald",
      createdAt: "2026-12-18T01:00:00.000Z",
    },
    context: { sentence: "Languages evolve over time." },
    source: { title: "Demo page", url: "https://example.com/demo" },
    createdAt: "2026-12-18T01:00:00.000Z",
    ...overrides,
  }
}

function legacyEvents() {
  return [
    event({ id: "e1", createdAt: "2026-12-18T01:00:00.000Z" }),
    event({
      id: "e2",
      text: "Evolve",
      createdAt: "2026-12-18T03:00:00.000Z",
      result: {
        kind: "translation",
        text: "Evolve",
        type: "word",
        headword: "evolve",
        translation: "逐步发展",
        senses: [{ partOfSpeech: "v.", definitions: ["逐步发展"] }],
        examples: [],
        provider: "ai",
        createdAt: "2026-12-18T03:00:00.000Z",
      },
    }),
    event({
      id: "e3",
      text: "carry out",
      normalized: "carry out",
      type: "phrase",
      createdAt: "2026-12-18T02:00:00.000Z",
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
        createdAt: "2026-12-18T02:00:00.000Z",
      },
    }),
    event({
      id: "e4",
      text: "The prisoner is bound to face his execution.",
      normalized: "the prisoner is bound to face his execution.",
      type: "sentence",
      action: "explain",
      createdAt: "2026-12-18T04:00:00.000Z",
      context: { sentence: "The prisoner is bound to face his execution." },
      source: { title: "Reading notes" },
      result: {
        kind: "explain",
        text: "The prisoner is bound to face his execution.",
        markdown: "### 句子意思\n\n直白改写：**The prisoner will certainly be executed.**",
        provider: "ai",
        createdAt: "2026-12-18T04:00:00.000Z",
      },
    }),
  ]
}

function createLegacyDb(filePath: string): void {
  const db = new DatabaseSync(filePath)
  db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  const prefix = legacyPluginPrefix()
  const put = (suffix: string, value: unknown) => {
    db.prepare("INSERT INTO kv (key, value) VALUES (?, ?)").run(prefix + suffix, JSON.stringify(value))
  }
  put("history/events", legacyEvents())
  put("profile", { goal: "测试目标：流畅阅读英文技术资料", updatedAt: "2026-12-18T00:00:00.000Z" })
  put("settings", { bridgeToken: "a".repeat(32), bridgePort: 37821 })
  db.prepare("INSERT INTO kv (key, value) VALUES (?, ?)").run("plugin:other:history/events", JSON.stringify([]))
  db.close()
}

test("M1 paths, database schema and serialized writes", async (t) => {
  const tmp = tempDir(t, "el-m1-db-")
  const paths = ensureAppPaths({ APPDATA: tmp } as NodeJS.ProcessEnv)
  assert.equal(paths.dataDir, path.join(tmp, "EnglishLearning"))
  assert.ok(fs.existsSync(paths.logsDir))
  assert.ok(fs.existsSync(paths.backupsDir))
  assert.equal(
    resolveDataDir({ APPDATA: tmp, ENGLISH_LEARNING_DATA_DIR: path.join(tmp, "custom-data") } as NodeJS.ProcessEnv),
    path.join(tmp, "custom-data"),
  )
  assert.equal(resolveAppPaths({ APPDATA: tmp } as NodeJS.ProcessEnv).dbPath, path.join(tmp, "EnglishLearning", "english-learning.sqlite"))
  assert.ok(APP_VERSION.length > 0)

  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const version = await database.read((db) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)
  assert.equal(Number(version), SCHEMA_VERSION)
  const journalMode = await database.read((db) => (db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode)
  assert.equal(String(journalMode).toLowerCase(), "wal")
  const tables = await database.read((db) =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name),
  )
  for (const name of ["events", "profile", "settings", "ai_providers", "ai_models", "learning_decks", "learning_reviews", "dictionaries"]) {
    assert.ok(tables.includes(name), `missing table ${name}`)
  }

  // Concurrent read-modify-write transactions must not lose increments.
  await database.write((db) => setSetting(db, "counter", 0))
  await Promise.all(
    Array.from({ length: 40 }, () =>
      database.write((db) => {
        const current = getSetting<number>(db, "counter") ?? 0
        setSetting(db, "counter", current + 1)
      }),
    ),
  )
  assert.equal(await database.read((db) => getSetting<number>(db, "counter")), 40)

  // Existing VocabStore (KV contract) on top of SQLite tables.
  const kv = new SqliteKV(database)
  const store = new VocabStore(kv)
  await Promise.all(
    Array.from({ length: 25 }, (_, index) =>
      store.appendEvent(
        event({
          id: `c${index}`,
          text: `word${index}`,
          normalized: `word${index}`,
          createdAt: new Date(Date.UTC(2026, 11, 18, 0, index)).toISOString(),
        }) as never,
      ),
    ),
  )
  const snapshot = await database.read((db) => getHistorySnapshot(db))
  assert.equal(snapshot.totalEvents, 25)
  assert.equal(snapshot.entries, 25)
  assert.equal(await database.read((db) => countEvents(db)), 25)

  await store.setProfile("临时目标")
  assert.equal((await database.read((db) => readProfile(db))).goal, "临时目标")
  await store.setSettings({ bridgeToken: "b".repeat(32) })
  assert.equal(await database.read((db) => getSetting<string>(db, "bridgeToken")), "b".repeat(32))
})

test("M1 legacy import backs up, verifies and refuses duplicate import", async (t) => {
  const tmp = tempDir(t, "el-m1-legacy-")
  const legacyPath = path.join(tmp, "opencode.db")
  createLegacyDb(legacyPath)
  const originalBytes = fs.readFileSync(legacyPath)

  const legacy = readLegacyData(legacyPath)
  assert.equal(legacy.found, true)
  assert.equal(legacy.events.length, 4)
  assert.equal(legacy.profile.goal, "测试目标：流畅阅读英文技术资料")
  assert.equal(legacy.settings.bridgeToken, "a".repeat(32))

  const detected = detectLegacy(legacyPath)
  assert.equal(detected.available, true)
  assert.equal(detected.events, 4)
  assert.equal(detected.entries, 3)
  assert.deepEqual(detected.counts, { word: 1, phrase: 1, sentence: 1 })
  assert.equal(detected.goalPresent, true)
  assert.equal(detected.tokenPresent, true)

  const backupsDir = path.join(tmp, "backups")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())

  const summary = await importLegacyIntoLocal(database, { sourcePath: legacyPath, backupsDir })
  assert.equal(summary.ok, true)
  assert.equal(summary.events, 4)
  assert.equal(summary.entries, 3)
  assert.deepEqual(summary.counts, { word: 1, phrase: 1, sentence: 1 })
  assert.deepEqual(summary.actions, { translate: 3, explain: 1 })
  assert.equal(summary.goalPresent, true)
  assert.equal(summary.goalMatches, true)
  assert.equal(summary.tokenPresent, true)
  assert.equal(summary.tokenMatches, true)
  assert.ok(summary.backupPath && fs.existsSync(summary.backupPath))
  assert.equal(fs.readdirSync(backupsDir).filter((name) => name.startsWith("opencode-pre-import-")).length, 1)

  // Original legacy file remains byte-for-byte untouched.
  assert.ok(fs.readFileSync(legacyPath).equals(originalBytes))

  // Backup snapshot is a valid SQLite database with integrity ok.
  const backupDb = new DatabaseSync(summary.backupPath!, { readOnly: true })
  const integrity = backupDb.prepare("PRAGMA integrity_check").get() as { integrity_check: string }
  backupDb.close()
  assert.equal(integrity.integrity_check, "ok")

  const imported = await database.read((db) => ({
    events: readEvents(db),
    profile: readProfile(db),
    token: getSetting<string>(db, "bridgeToken"),
    port: getSetting<number>(db, "bridgePort"),
    snapshot: getHistorySnapshot(db),
  }))
  assert.equal(imported.events.length, 4)
  assert.equal(imported.snapshot.entries, 3)
  assert.equal(imported.profile.goal, legacy.profile.goal)
  assert.equal(imported.profile.updatedAt, legacy.profile.updatedAt)
  assert.equal(imported.token, legacy.settings.bridgeToken)
  assert.equal(imported.port, 37821)

  const again = await importLegacyIntoLocal(database, { sourcePath: legacyPath, backupsDir })
  assert.equal(again.ok, false)
  assert.equal(again.code, "DESTINATION_NOT_EMPTY")
  assert.equal(again.existingEvents, 4)
  assert.equal(await database.read((db) => countEvents(db)), 4)
  assert.equal(fs.readdirSync(backupsDir).filter((name) => name.startsWith("opencode-pre-import-")).length, 1)

  const missing = await importLegacyIntoLocal(database, { sourcePath: path.join(tmp, "missing.db"), backupsDir })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, "LEGACY_NOT_FOUND")

  // Empty legacy DB (no plugin data) should not import anything.
  const emptyLegacy = path.join(tmp, "empty-legacy.db")
  const legacyDb = new DatabaseSync(emptyLegacy)
  legacyDb.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  legacyDb.close()
  const emptyDatabase = new LocalDatabase(path.join(tmp, "empty-app.sqlite"))
  t.after(() => emptyDatabase.close())
  const noData = await importLegacyIntoLocal(emptyDatabase, { sourcePath: emptyLegacy, backupsDir: path.join(tmp, "backups2") })
  assert.equal(noData.ok, false)
  assert.equal(noData.code, "NO_LEGACY_DATA")
  assert.equal(await emptyDatabase.read((db) => countEvents(db)), 0)
})

test("M1 history snapshot and detail match migrated events", async (t) => {
  const tmp = tempDir(t, "el-m1-history-")
  const legacyPath = path.join(tmp, "opencode.db")
  createLegacyDb(legacyPath)
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())

  const emptySnapshot = await database.read((db) => getHistorySnapshot(db))
  assert.deepEqual(emptySnapshot, { items: [], totalEvents: 0, entries: 0, counts: { word: 0, phrase: 0, sentence: 0 } })

  const summary = await importLegacyIntoLocal(database, { sourcePath: legacyPath, backupsDir: path.join(tmp, "backups") })
  assert.equal(summary.ok, true)

  const snapshot = await database.read((db) => getHistorySnapshot(db))
  assert.equal(snapshot.totalEvents, 4)
  assert.equal(snapshot.entries, 3)
  assert.deepEqual(snapshot.counts, { word: 1, phrase: 1, sentence: 1 })
  assert.deepEqual(
    snapshot.items.map((item) => item.key),
    ["the prisoner is bound to face his execution.", "evolve", "carry out"],
  )
  const evolve = snapshot.items.find((item) => item.key === "evolve")!
  assert.equal(evolve.count, 2)
  assert.equal(evolve.latestEventId, "e2")
  assert.equal(evolve.type, "word")

  const latestEvent = await database.read((db) => getEventById(db, evolve.latestEventId))
  assert.equal(latestEvent?.id, "e2")
  assert.equal(latestEvent?.result.kind, "translation")
  assert.match(copyTextForEvent(latestEvent!), /evolve/)
  const explain = await database.read((db) => getEventById(db, "e4"))
  assert.equal(explain?.action, "explain")
  assert.match(copyTextForEvent(explain!), /The prisoner will certainly be executed/)
})

test("M1 logger redacts secrets and token-like strings", async (t) => {
  const tmp = tempDir(t, "el-m1-log-")
  const secret = "unit-secret-value-123456"
  const token = "0123456789abcdef0123456789abcdef"
  const logger = createLogger(tmp, { secrets: () => [secret, token] })
  logger.info(`token is ${secret}`, {
    Authorization: `Bearer ${secret}`,
    bridgeToken: token,
    nested: { text: `x ${secret} y`, keep: "visible-note" },
  })
  logger.error("request failed", { apiKey: "sk-test1234567890", password: "pw" })
  const content = fs.readFileSync(path.join(tmp, "app.log"), "utf8")
  assert.equal(content.includes(secret), false)
  assert.equal(content.includes(token), false)
  assert.equal(content.includes("sk-test1234567890"), false)
  assert.equal(content.includes('"password":"pw"'), false)
  assert.match(content, /\[REDACTED\]/)
  assert.match(content, /visible-note/)
})

test("M1 bridge runtime translates with local dictionary and backs up database", async (t) => {
  const tmp = tempDir(t, "el-m1-bridge-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  const dictionaryPath = resolveDictionaryPath()
  assert.ok(fs.existsSync(dictionaryPath), "local dictionary should exist on this machine")

  const handle = await startAppBridge({ database, dictionaryPath, port: 0 })
  let closed = false
  t.after(async () => {
    if (!closed) await handle.close().catch(() => undefined)
    await database.close()
  })
  assert.ok(handle.port > 0)
  assert.equal(handle.dictionaryAvailable, true)
  assert.ok(handle.token.length >= 16)
  assert.equal(await ensureBridgeToken(database), handle.token)

  const health = await fetch(`${handle.url}/v1/health`)
  assert.equal(health.status, 200)
  const healthBody = (await health.json()) as { ok: boolean; name: string; port: number }
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.name, "english-vocab-bridge")
  assert.equal(healthBody.port, handle.port)

  const unauthorized = await fetch(`${handle.url}/v1/status`)
  assert.equal(unauthorized.status, 401)

  const headers = {
    Authorization: `Bearer ${handle.token}`,
    "Content-Type": "application/json",
    Origin: "chrome-extension://abcdefghijklmnop",
  }
  const status = await fetch(`${handle.url}/v1/status`, { headers })
  assert.equal(status.status, 200)
  assert.equal(((await status.json()) as { eventCount: number }).eventCount, 0)

  const translated = await fetch(`${handle.url}/v1/translate`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      text: "evolve",
      context: { sentence: "Languages evolve over time." },
      source: { title: "M1 test", url: "http://127.0.0.1/test" },
    }),
  })
  assert.equal(translated.status, 200)
  const body = (await translated.json()) as {
    ok: boolean
    result: { kind: string; provider: string; source?: string; headword?: string }
  }
  assert.equal(body.ok, true)
  assert.equal(body.result.kind, "translation")
  assert.equal(body.result.provider, "dictionary")
  assert.equal(body.result.source, "oald")
  assert.equal(body.result.headword, "evolve")

  const snapshot = await database.read((db) => getHistorySnapshot(db))
  assert.equal(snapshot.totalEvents, 1)
  assert.equal(snapshot.entries, 1)
  assert.equal(snapshot.items[0].key, "evolve")

  const backup = await backupLocalDatabase(database.filePath, path.join(tmp, "backups"))
  assert.equal(backup.ok, true)
  assert.ok(backup.path && fs.existsSync(backup.path))
  const backupDb = new DatabaseSync(backup.path!, { readOnly: true })
  const backupIntegrity = backupDb.prepare("PRAGMA integrity_check").get() as { integrity_check: string }
  const backupEventCount = backupDb.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }
  backupDb.close()
  assert.equal(backupIntegrity.integrity_check, "ok")
  assert.equal(Number(backupEventCount.count), 1)

  await handle.close()
  closed = true
  await assert.rejects(fetch(`${handle.url}/v1/health`))

  // Keep helper import used so Node type stripping is exercised for sqliteBackup too.
  assert.equal(typeof sqliteBackup, "function")
})
