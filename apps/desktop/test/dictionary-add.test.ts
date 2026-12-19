import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import { LocalDatabase } from "../src/core/db.ts"
import { startAppBridge, type AppBridgeHandle } from "../src/core/bridge-runtime.ts"
import {
  DictionaryLibrary,
  displayNameFromFile,
  importDictionaryFile,
  inspectDictionarySqlite,
  listAddedDictionaries,
  scanDictionaryFolder,
} from "../src/core/dictionary-library.ts"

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

function createDictionarySqlite(filePath: string, entries: Array<{ source?: string; normalized: string; headword: string; senses: unknown }>, aliases: Array<{ source?: string; normalized: string; target: string }> = []) {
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
  const insertEntry = db.prepare("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?, ?)")
  for (const entry of entries) {
    insertEntry.run(
      entry.source || "custom",
      entry.normalized,
      entry.headword,
      "/ˌserənˈdɪpəti/",
      null,
      JSON.stringify(entry.senses),
      JSON.stringify([{ en: "Finding the cafe was pure serendipity.", zh: "发现这家咖啡馆纯属意外之喜。" }]),
    )
  }
  const insertAlias = db.prepare("INSERT INTO aliases VALUES (?, ?, ?)")
  for (const alias of aliases) insertAlias.run(alias.source || "custom", alias.normalized, alias.target)
  db.close()
}

test("dictionary import accepts SQLite dictionaries, copies them into the library and skips duplicates", async (t) => {
  const tmp = tempDir(t, "el-dict-add-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const sourcePath = path.join(tmp, "我的新词典.SQLite")
  createDictionarySqlite(
    sourcePath,
    [{ normalized: "serendipity", headword: "serendipity", senses: [{ partOfSpeech: "n.", definitions: ["意外发现珍奇事物的能力"] }] }],
    [{ normalized: "serendipitous", target: "serendipity" }],
  )
  const inspection = inspectDictionarySqlite(sourcePath)
  assert.equal(inspection.ok, true)
  assert.equal(inspection.entries, 1)
  assert.equal(inspection.aliases, 1)
  assert.equal(displayNameFromFile(sourcePath), "我的新词典")

  const destDir = path.join(tmp, "library")
  const imported = await importDictionaryFile(database, {
    sourcePath,
    dataDir: tmp,
    destDir,
  })
  assert.equal(imported.ok, true)
  assert.equal(imported.skipped, undefined)
  assert.ok(imported.info)
  assert.equal(imported.info?.name, "我的新词典")
  assert.equal(imported.info?.entries, 1)
  assert.equal(imported.info?.source, "sqlite")
  assert.ok(fs.existsSync(imported.info!.path))
  assert.equal(fs.statSync(imported.info!.path).isFile(), true)
  assert.notEqual(path.resolve(imported.info!.path), path.resolve(sourcePath))

  // A copy is stored, so removing the original file does not break the library.
  fs.rmSync(sourcePath)
  const added = await listAddedDictionaries(database)
  assert.equal(added.length, 1)
  assert.equal(added[0].path, imported.info?.path)

  // Re-importing the same path is a no-op while the stored file exists.
  const again = await importDictionaryFile(database, { sourcePath, dataDir: tmp, destDir })
  assert.equal(again.ok, false, "missing source file should not import")

  const sourcePath2 = path.join(tmp, "我的新词典.SQLite")
  createDictionarySqlite(sourcePath2, [{ normalized: "serendipity", headword: "serendipity", senses: [{ partOfSpeech: "n.", definitions: ["x"] }] }])
  const duplicate = await importDictionaryFile(database, { sourcePath: sourcePath2, dataDir: tmp, destDir })
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.skipped, true)
  assert.equal((await listAddedDictionaries(database)).length, 1)
})

test("dictionary import rejects invalid files and scans only dictionary files", async (t) => {
  const tmp = tempDir(t, "el-dict-invalid-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const invalid = path.join(tmp, "not-a-dictionary.sqlite")
  fs.writeFileSync(invalid, "not sqlite", "utf8")
  const failed = await importDictionaryFile(database, { sourcePath: invalid, dataDir: tmp, destDir: path.join(tmp, "lib") })
  assert.equal(failed.ok, false)
  assert.ok(failed.error)

  const txt = path.join(tmp, "readme.txt")
  fs.writeFileSync(txt, "x", "utf8")
  const unsupported = await importDictionaryFile(database, { sourcePath: txt, dataDir: tmp, destDir: path.join(tmp, "lib") })
  assert.equal(unsupported.ok, false)

  const folder = path.join(tmp, "folder")
  fs.mkdirSync(path.join(folder, "nested"), { recursive: true })
  fs.writeFileSync(path.join(folder, "one.mdx"), "x")
  fs.writeFileSync(path.join(folder, "two.MDX"), "x")
  fs.writeFileSync(path.join(folder, "nested", "three.sqlite"), "x")
  fs.writeFileSync(path.join(folder, "nested", "four.db"), "x")
  fs.writeFileSync(path.join(folder, "ignored.mdd"), "x")
  fs.writeFileSync(path.join(folder, "notes.txt"), "x")
  fs.writeFileSync(path.join(folder, ".hidden.mdx"), "x")
  const found = scanDictionaryFolder(folder).map((item) => path.basename(item)).sort()
  assert.deepEqual(found, ["four.db", "one.mdx", "three.sqlite", "two.MDX"])
})

test("dictionary library looks up added SQLite dictionaries and bridge translate returns sourceLabel", async (t) => {
  const tmp = tempDir(t, "el-dict-lookup-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  let bridge: AppBridgeHandle | undefined
  t.after(async () => {
    if (bridge) await bridge.close().catch(() => undefined)
    await database.close()
  })
  const sourcePath = path.join(tmp, "小词典.sqlite")
  createDictionarySqlite(
    sourcePath,
    [
      {
        source: "custom",
        normalized: "serendipity",
        headword: "serendipity",
        senses: [{ partOfSpeech: "n.", definitions: ["意外发现珍奇事物的能力"] }],
      },
    ],
    [{ source: "custom", normalized: "serendipitous", target: "serendipity" }],
  )
  const imported = await importDictionaryFile(database, {
    sourcePath,
    dataDir: tmp,
    destDir: path.join(tmp, "library"),
  })
  assert.equal(imported.ok, true)

  const added = await listAddedDictionaries(database)
  const library = new DictionaryLibrary({ primaryPath: path.join(tmp, "missing-primary.sqlite"), added })
  assert.equal(library.available, true)
  const exact = library.lookup("serendipity")
  assert.equal(exact?.headword, "serendipity")
  assert.equal(exact?.source, `custom:${added[0].id}`)
  assert.equal(exact?.sourceLabel, "小词典")
  assert.equal(exact?.match, "exact")
  assert.equal(library.lookup("serendipitous")?.match, "alias")
  assert.equal(library.lookup("serendipities")?.match, "morphology")
  assert.equal(library.lookup("serendipitous")?.sourceLabel, "小词典")
  assert.equal(library.lookup("not-in-dictionary"), undefined)

  bridge = await startAppBridge({ database, dictionaryPath: path.join(tmp, "missing-primary.sqlite"), port: 0 })
  assert.equal(bridge.dictionaryAvailable, true)
  const response = await fetch(`${bridge.url}/v1/translate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bridge.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "serendipity", type: "word", context: { sentence: "Finding the cafe was pure serendipity." } }),
  })
  assert.equal(response.status, 200)
  const body = (await response.json()) as {
    ok: boolean
    result: { provider: string; source: string; sourceLabel: string; headword: string; senses: Array<{ definitions: string[] }> }
  }
  assert.equal(body.ok, true)
  assert.equal(body.result.provider, "dictionary")
  assert.equal(body.result.source, `custom:${added[0].id}`)
  assert.equal(body.result.sourceLabel, "小词典")
  assert.equal(body.result.headword, "serendipity")
  assert.match(body.result.senses[0].definitions[0], /意外发现/)
})
