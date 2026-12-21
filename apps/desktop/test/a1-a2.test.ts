import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"

import type { DictionaryHit, DictionaryLookup } from "../../../../packages/core/src/dictionary.ts"
import type { HistoryEvent } from "../../../../packages/core/src/types.ts"
import { LocalDatabase } from "../src/core/db.ts"
import {
  DictionaryLibrary,
  importDictionaryFile,
  listAddedDictionaries,
} from "../src/core/dictionary-library.ts"
import {
  buildDictionaryReport,
  createDictionaryLibrary,
  deleteDictionary,
  readDictionaryConfig,
  setDictionaryPrimary,
} from "../src/core/dictionary-registry.ts"
import { createManualCards, generateDailyCards, getLearningState } from "../src/core/learning.ts"
import { deleteHistoryEntries, getHistorySnapshot, readEvents, replaceEvents } from "../src/core/repository.ts"
import { startAppBridge } from "../src/core/bridge-runtime.ts"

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

function event(
  id: string,
  text: string,
  type: "word" | "phrase" | "sentence",
  action = "translate",
  overrides: {
    context?: { sentence?: string }
    result?: Record<string, unknown>
    createdAt?: string
  } = {},
): HistoryEvent {
  const baseResult = {
    kind: action === "explain" ? "explain" : action === "ask" ? "ask" : "translation",
    text,
    type,
    headword: text,
    translation: "preview",
    markdown: action === "explain" ? "explain preview" : undefined,
    question: action === "ask" ? "why?" : undefined,
    senses: [{ partOfSpeech: "n.", definitions: ["preview"] }],
    examples: [],
    provider: "ai",
    createdAt: "2026-12-20T08:00:00.000Z",
  }
  return {
    id,
    text,
    normalized: text.toLowerCase(),
    type,
    action,
    ...(overrides.context ? { context: overrides.context } : {}),
    result: { ...baseResult, ...(overrides.result || {}) },
    createdAt: overrides.createdAt || "2026-12-20T08:00:00.000Z",
  } as unknown as HistoryEvent
}

function fakeHistoryDictionary(): DictionaryLookup {
  const make = (word: string, pos: string, def: string, example: string): DictionaryHit => ({
    source: "oald",
    headword: word,
    phonetic: { uk: `/${word}/`, us: `/${word}/` },
    senses: [{ partOfSpeech: pos, definitions: [def] }],
    examples: [{ en: example, zh: "例句译文" }],
    match: "exact",
  })
  return {
    lookup(text: string): DictionaryHit | undefined {
      const key = text.toLowerCase().trim()
      if (key === "evolve") return make("evolve", "v.", "逐渐发展；进化", "Languages evolve over time.")
      if (key === "guideline") return make("guideline", "n.", "指导方针；准则", "Follow the guidelines.")
      if (key === "bound") return make("bound", "adj.", "一定会；受约束的", "You are bound to succeed.")
      if (key === "look after") return make("look after", "phr.", "照顾", "She looks after her sister.")
      if (key === "serendipity") return make("serendipity", "n.", "意外发现珍奇事物的能力", "Pure serendipity.")
      return undefined
    },
  }
}

test("A1: createManualCards prefers local dictionary, falls back to History AI translations for misses and phrases, skips duplicates/untranslated, and History deletion keeps cards", async (t) => {
  const tmp = tempDir(t, "el-a1-manual-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const now = new Date("2026-12-20T09:00:00.000Z")
  const clock = () => now
  const dictionary = fakeHistoryDictionary()
  await database.write((db) =>
    replaceEvents(db, [
      event("e1", "evolve", "word"),
      event("e2", "evolve", "word", "explain"),
      event("e3", "guideline", "word"),
      event("e4", "bound", "word"),
      event("e5", "quixotic", "word", "translate", {
        context: { sentence: "The quixotic plan surprised everyone." },
        result: {
          headword: "quixotic",
          translation: "不切实际的",
          phonetic: { uk: "/kwɪkˈsɒtɪk/", us: "/kwɪkˈsɑːtɪk/" },
          senses: [{ partOfSpeech: "adj.", definitions: ["不切实际的；异想天开的"] }],
          examples: [{ en: "A quixotic idea.", zh: "一个不切实际的想法。" }],
        },
      }),
      event("e6", "carry out", "phrase", "translate", {
        context: { sentence: "They carried out the plan." },
        result: {
          headword: "carry out",
          translation: "执行；实施",
          senses: [],
          examples: [],
        },
      }),
      event("e7", "This is a whole sentence.", "sentence"),
      event("e8", "export-control", "word", "translate", {
        context: { sentence: "New export-control rules took effect." },
        result: {
          headword: "export-control",
          translation: "出口管制",
          senses: [],
          examples: [],
        },
      }),
      event("e9", "look after", "phrase"),
      event("e10", "opaque", "word", "explain"),
    ]),
  )
  // AI deck already contains evolve + guideline.
  const generated = await generateDailyCards(
    database,
    dictionary,
    async () => '{"cards":["evolve","guideline"]}',
    clock,
  )
  assert.equal(generated.state.cards.length, 2)
  const aiEvolveId = generated.state.cards.find((card) => card.word === "evolve")!.id
  assert.equal(generated.state.cards.every((card) => card.origin === "ai"), true)

  const manual = await createManualCards(
    database,
    dictionary,
    [
      "evolve",
      "guideline",
      "bound",
      "quixotic",
      "export-control",
      "carry out",
      "look after",
      "opaque",
      "this is a whole sentence.",
    ],
    clock,
  )
  assert.deepEqual(
    manual.created.map((card) => card.word),
    ["bound", "quixotic", "export-control", "carry out", "look after"],
  )
  assert.deepEqual(manual.existing.map((card) => card.word).sort(), ["evolve", "guideline"])
  assert.deepEqual(manual.needsTranslation, ["opaque"])
  assert.deepEqual(manual.skipped, ["This is a whole sentence."])
  assert.equal(manual.existing.find((card) => card.word === "evolve")?.id, aiEvolveId, "AI card is not overwritten")

  const rows = await database.read((db) =>
    db
      .prepare(
        "SELECT id, word, type, origin, ipa_uk, source_label, senses_json, examples_json FROM learning_cards ORDER BY word",
      )
      .all(),
  ) as Array<Record<string, unknown>>
  assert.equal(rows.length, 7)
  const rowByWord = new Map(rows.map((row) => [String(row.word), row]))
  const boundRow = rowByWord.get("bound")!
  assert.equal(boundRow.origin, "manual")
  assert.equal(boundRow.type, "word")
  assert.equal(boundRow.ipa_uk, "/bound/")
  assert.equal(boundRow.source_label, "Oxford Advanced Learner's")
  assert.match(String(boundRow.senses_json), /一定会/)
  assert.match(String(boundRow.examples_json), /bound to succeed/)
  assert.equal(rowByWord.get("evolve")!.origin, "ai")

  const quixoticRow = rowByWord.get("quixotic")!
  assert.equal(quixoticRow.origin, "manual")
  assert.equal(quixoticRow.type, "word")
  assert.equal(quixoticRow.ipa_uk, "/kwɪkˈsɒtɪk/")
  assert.equal(quixoticRow.source_label, "AI 翻译（History）")
  assert.match(String(quixoticRow.senses_json), /异想天开/)
  assert.match(String(quixoticRow.examples_json), /A quixotic idea/)
  assert.match(String(quixoticRow.examples_json), /quixotic plan surprised/)

  const exportControlRow = rowByWord.get("export-control")!
  assert.equal(exportControlRow.origin, "manual")
  assert.equal(exportControlRow.type, "word")
  assert.equal(exportControlRow.source_label, "AI 翻译（History）")
  assert.match(String(exportControlRow.senses_json), /出口管制/)
  assert.match(String(exportControlRow.examples_json), /export-control rules/)

  const carryOutRow = rowByWord.get("carry out")!
  assert.equal(carryOutRow.origin, "manual")
  assert.equal(carryOutRow.type, "phrase")
  assert.equal(carryOutRow.source_label, "AI 翻译（History）")
  assert.match(String(carryOutRow.senses_json), /执行；实施/)
  assert.match(String(carryOutRow.examples_json), /carried out the plan/)

  const lookAfterRow = rowByWord.get("look after")!
  assert.equal(lookAfterRow.origin, "manual")
  assert.equal(lookAfterRow.type, "phrase")
  assert.equal(lookAfterRow.source_label, "Oxford Advanced Learner's", "dictionary hit wins for phrases too")
  assert.match(String(lookAfterRow.senses_json), /照顾/)

  const skillsFor = async (cardId: unknown) =>
    (await database.read((db) =>
      db.prepare("SELECT skill FROM learning_skills WHERE card_id = ? ORDER BY skill").all(String(cardId)),
    )) as Array<{ skill: string }>
  assert.deepEqual((await skillsFor(boundRow.id)).map((row) => row.skill), ["recognition", "spelling"])
  assert.deepEqual((await skillsFor(quixoticRow.id)).map((row) => row.skill), ["recognition", "spelling"])
  assert.deepEqual((await skillsFor(exportControlRow.id)).map((row) => row.skill), ["recognition"], "hyphenated words skip spelling")
  assert.deepEqual((await skillsFor(carryOutRow.id)).map((row) => row.skill), ["recognition"], "phrases are choice-only")
  assert.deepEqual((await skillsFor(lookAfterRow.id)).map((row) => row.skill), ["recognition"], "phrases are choice-only")

  // Manual cards enter today's Practice plan; spelling only for spellable word cards.
  const state = await getLearningState(database, clock)
  assert.ok(state.practicePlan.choiceCardIds.includes(String(boundRow.id)))
  assert.ok(state.practicePlan.spellingCardIds.includes(String(boundRow.id)))
  assert.ok(state.practicePlan.choiceCardIds.includes(String(exportControlRow.id)))
  assert.ok(!state.practicePlan.spellingCardIds.includes(String(exportControlRow.id)))
  assert.ok(state.practicePlan.choiceCardIds.includes(String(carryOutRow.id)))
  assert.ok(!state.practicePlan.spellingCardIds.includes(String(carryOutRow.id)))
  assert.ok(state.practicePlan.choiceCardIds.includes(String(lookAfterRow.id)))
  assert.ok(!state.practicePlan.spellingCardIds.includes(String(lookAfterRow.id)))

  // Repeat creation does not duplicate or overwrite.
  const repeat = await createManualCards(
    database,
    dictionary,
    ["bound", "evolve", "quixotic", "export-control", "carry out", "look after"],
    clock,
  )
  assert.equal(repeat.created.length, 0)
  assert.deepEqual(repeat.existing.map((card) => card.word).sort(), [
    "bound",
    "carry out",
    "evolve",
    "export-control",
    "look after",
    "quixotic",
  ])

  // Add one more manual card, then delete History entries: cards/snapshots survive History deletion.
  const existingEvents = await database.read((db) => readEvents(db))
  await database.write((db) => replaceEvents(db, [...existingEvents, event("s1", "serendipity", "word")]))
  const extra = await createManualCards(database, dictionary, ["serendipity"], clock)
  assert.equal(extra.created.length, 1)
  const serendipityId = extra.created[0].id

  const deleted = await database.write((db) => deleteHistoryEntries(db, ["evolve", "bound", "missing-key"]))
  assert.equal(deleted.deletedEntries, 2)
  assert.equal(deleted.deletedEvents, 3, "evolve translate+explain and bound translate")
  assert.ok(!deleted.deletedKeys.includes("missing-key"))
  const afterDelete = await database.read((db) => getHistorySnapshot(db))
  assert.ok(!afterDelete.items.some((item) => item.text === "evolve" || item.text === "bound"))
  const cardsAfterDelete = await database.read((db) =>
    db.prepare("SELECT id FROM learning_cards ORDER BY id").all(),
  ) as Array<{ id: string }>
  assert.equal(cardsAfterDelete.length, 8, "History deletion must not delete learning card snapshots")
  assert.ok(cardsAfterDelete.some((row) => row.id === aiEvolveId))
  assert.ok(cardsAfterDelete.some((row) => row.id === serendipityId))
  const emptyDelete = await database.write((db) => deleteHistoryEntries(db, ["not-there"]))
  assert.equal(emptyDelete.deletedEntries, 0)
  assert.equal((await readDictionaryConfig(database)).primaryId, null)
})

test("A2: DictionaryLibrary honors primary selection, disabled built-ins and added dictionary priority", async (t) => {
  const tmp = tempDir(t, "el-a2-library-")
  const builtinPath = path.join(tmp, "builtin.sqlite")
  createFixtureDictionary(
    builtinPath,
    [
      { source: "oald", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["OALD 共享"] }] },
      { source: "merriam", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["MW 共享"] }] },
      { source: "oald", normalized: "only-oald", headword: "only-oald", senses: [{ partOfSpeech: "n.", definitions: ["仅牛津"] }] },
      { source: "merriam", normalized: "only-mw", headword: "only-mw", senses: [{ partOfSpeech: "n.", definitions: ["仅韦氏"] }] },
    ],
    [{ source: "oald", normalized: "alias-oald", target: "only-oald" }],
    true,
  )
  const addedPath = path.join(tmp, "overlay.sqlite")
  createFixtureDictionary(addedPath, [
    { source: "custom", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["CUSTOM 共享"] }] },
    { source: "custom", normalized: "custom-only", headword: "custom-only", senses: [{ partOfSpeech: "n.", definitions: ["仅自定义"] }] },
  ])
  const addedInfo = [
    {
      id: "added-overlay",
      name: "Overlay Dict",
      path: addedPath,
      entries: 2,
      sizeBytes: fs.statSync(addedPath).size,
      source: "sqlite",
      importedAt: "2026-12-20T08:00:00.000Z",
    },
  ]

  const normal = new DictionaryLibrary({ primaryPath: builtinPath, added: addedInfo })
  assert.equal(normal.lookup("shared")?.source, "oald", "default: OALD beats Merriam")
  assert.equal(normal.lookup("only-mw")?.source, "merriam")
  assert.equal(normal.lookup("alias-oald")?.match, "alias")
  assert.equal(normal.lookup("custom-only")?.sourceLabel, "Overlay Dict")

  const merriamFirst = new DictionaryLibrary({ primaryPath: builtinPath, added: addedInfo, primaryId: "merriam" })
  assert.equal(merriamFirst.lookup("shared")?.source, "merriam", "Merriam primary beats OALD direct")
  assert.equal(merriamFirst.lookup("only-oald")?.source, "oald", "fallback still finds OALD when Merriam misses")

  const overlayFirst = new DictionaryLibrary({
    primaryPath: builtinPath,
    added: addedInfo,
    primaryId: "added-overlay",
  })
  const overlayHit = overlayFirst.lookup("shared")
  assert.equal(overlayHit?.sourceLabel, "Overlay Dict")
  assert.equal(overlayHit?.source, "custom:added-overlay")
  assert.match(overlayHit?.senses[0].definitions[0] || "", /CUSTOM/)
  assert.equal(overlayFirst.lookup("only-oald")?.source, "oald", "built-ins remain fallback after added primary")

  const noOald = new DictionaryLibrary({
    primaryPath: builtinPath,
    added: addedInfo,
    primaryId: "merriam",
    disabledBuiltins: ["oald"],
  })
  assert.equal(noOald.lookup("shared")?.source, "merriam")
  assert.equal(noOald.lookup("only-oald"), undefined, "disabled built-in is not queried")

  const onlyRemoved = new DictionaryLibrary({
    primaryPath: builtinPath,
    added: [],
    disabledBuiltins: ["oald", "merriam", "collocations"],
  })
  assert.equal(onlyRemoved.available, false)
  assert.equal(onlyRemoved.lookup("shared"), undefined)
})

test("A2: registry report/set-primary/delete manage built-in and added dictionaries with backups and fallback", async (t) => {
  const tmp = tempDir(t, "el-a2-registry-")
  const dataDir = path.join(tmp, "data")
  const backupsDir = path.join(dataDir, "backups")
  const dictDir = path.join(dataDir, "dictionaries")
  fs.mkdirSync(dataDir, { recursive: true })
  const builtinPath = path.join(tmp, "builtin.sqlite")
  createFixtureDictionary(
    builtinPath,
    [
      { source: "oald", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["OALD 共享"] }] },
      { source: "merriam", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["MW 共享"] }] },
      { source: "oald", normalized: "onlyoald", headword: "onlyoald", senses: [{ partOfSpeech: "n.", definitions: ["仅牛津"] }] },
      { source: "merriam", normalized: "onlymw", headword: "onlymw", senses: [{ partOfSpeech: "n.", definitions: ["仅韦氏"] }] },
    ],
    [],
    true,
  )
  const addedSource = path.join(tmp, "overlay-source.sqlite")
  createFixtureDictionary(addedSource, [
    { source: "custom", normalized: "shared", headword: "shared", senses: [{ partOfSpeech: "n.", definitions: ["CUSTOM 共享"] }] },
    { source: "custom", normalized: "customonly", headword: "customonly", senses: [{ partOfSpeech: "n.", definitions: ["仅自定义"] }] },
  ])
  const database = new LocalDatabase(path.join(dataDir, "english-learning.sqlite"))
  let bridge: Awaited<ReturnType<typeof startAppBridge>> | undefined
  t.after(async () => {
    if (bridge) await bridge.close().catch(() => undefined)
    await database.close()
  })
  const imported = await importDictionaryFile(database, {
    sourcePath: addedSource,
    dataDir,
    destDir: dictDir,
  })
  assert.equal(imported.ok, true)
  assert.ok(imported.info)
  const addedId = imported.info!.id
  const managedCopy = imported.info!.path
  assert.ok(fs.existsSync(managedCopy))
  assert.notEqual(path.resolve(managedCopy), path.resolve(addedSource))

  const reportOptions = { database, activeDictionaryPath: builtinPath, defaultPath: builtinPath }
  const initial = await buildDictionaryReport(reportOptions)
  assert.deepEqual(initial.dictionaries.map((card) => card.id), ["oald", "merriam", "collocations"])
  assert.equal(initial.dictionaries.every((card) => card.status === "ready"), true)
  assert.equal(initial.added.length, 1)
  assert.equal(initial.added[0].id, addedId)
  assert.equal(initial.primaryId, "oald")
  assert.equal(initial.dictionaries.find((card) => card.id === "oald")?.primary, true)
  assert.equal(initial.totals.entries, 4)
  assert.equal(initial.totals.collocations, 3)
  assert.equal(initial.available, true)

  const mutationOptions = {
    activeDictionaryPath: builtinPath,
    defaultPath: builtinPath,
    backupsDir,
    dictDir,
  }

  // Set Merriam primary -> backup written before mutation.
  const first = await setDictionaryPrimary(database, "merriam", mutationOptions)
  assert.ok(fs.existsSync(first.backupFile))
  assert.equal(path.dirname(first.backupFile), path.join(dataDir, "backups"))
  const firstBackup = JSON.parse(fs.readFileSync(first.backupFile, "utf8"))
  assert.equal(firstBackup.primaryId, null)
  let report = await buildDictionaryReport(reportOptions)
  assert.equal(report.primaryId, "merriam")
  assert.equal(report.dictionaries.find((card) => card.id === "merriam")?.primary, true)
  assert.equal(report.dictionaries.find((card) => card.id === "oald")?.primary, false)
  let library = await createDictionaryLibrary(database, builtinPath)
  assert.equal(library.lookup("shared")?.source, "merriam")

  // Set added dictionary primary -> lookup priority changes; bridge would restart in main.
  const second = await setDictionaryPrimary(database, addedId, mutationOptions)
  assert.notEqual(second.backupFile, first.backupFile)
  assert.equal(JSON.parse(fs.readFileSync(second.backupFile, "utf8")).primaryId, "merriam")
  report = await buildDictionaryReport(reportOptions)
  assert.equal(report.primaryId, addedId)
  assert.equal(report.added[0].primary, true)
  library = await createDictionaryLibrary(database, builtinPath)
  assert.equal(library.lookup("shared")?.sourceLabel, imported.info!.name)
  assert.equal(imported.info!.name, "overlay-source")
  assert.match(library.lookup("shared")?.senses[0].definitions[0] || "", /CUSTOM/)
  assert.equal(library.lookup("onlyoald")?.source, "oald")

  // Delete added primary: managed copy removed, original file kept, fallback primary chosen.
  const deletedAdded = await deleteDictionary(database, addedId, mutationOptions)
  assert.equal(deletedAdded.kind, "added")
  assert.equal(deletedAdded.removedFile, true)
  assert.equal(fs.existsSync(managedCopy), false, "managed copy is deleted")
  assert.equal(fs.existsSync(addedSource), true, "original user file is never touched")
  assert.equal(deletedAdded.fallbackPrimaryId, "oald")
  assert.ok(fs.existsSync(deletedAdded.backupFile))
  report = await buildDictionaryReport(reportOptions)
  assert.equal(report.added.length, 0)
  assert.equal(report.primaryId, "oald")
  assert.equal((await listAddedDictionaries(database)).length, 0)

  // Delete built-in OALD (current primary): hidden from app, original file intact, fallback Merriam.
  const deletedOald = await deleteDictionary(database, "oald", mutationOptions)
  assert.equal(deletedOald.kind, "builtin")
  assert.equal(deletedOald.fallbackPrimaryId, "merriam")
  assert.equal(fs.existsSync(builtinPath), true, "built-in file is never deleted")
  report = await buildDictionaryReport(reportOptions)
  assert.deepEqual(report.dictionaries.map((card) => card.id), ["merriam", "collocations"])
  assert.equal(report.primaryId, "merriam")
  assert.equal(report.disabledBuiltins.includes("oald"), true)
  assert.equal(report.totals.entries, 2)
  assert.equal(report.dictionaries.find((card) => card.id === "merriam")?.primary, true)
  library = await createDictionaryLibrary(database, builtinPath)
  assert.equal(library.lookup("shared")?.source, "merriam")
  assert.equal(library.lookup("onlyoald"), undefined)

  // Delete Merriam (current primary) with only collocations left -> no lookup dictionary -> AI fallback.
  const deletedMerriam = await deleteDictionary(database, "merriam", mutationOptions)
  assert.equal(deletedMerriam.fallbackPrimaryId, null)
  report = await buildDictionaryReport(reportOptions)
  assert.equal(report.primaryId, null)
  assert.equal(report.available, false)
  assert.deepEqual(report.dictionaries.map((card) => card.id), ["collocations"])
  assert.equal((await readDictionaryConfig(database)).primaryId, null)
  library = await createDictionaryLibrary(database, builtinPath)
  assert.equal(library.available, false)
  assert.equal(library.lookup("shared"), undefined)

  // Delete collocations too -> no built-in cards; bridge reports no dictionary and falls back to AI.
  const deletedCollocations = await deleteDictionary(database, "collocations", mutationOptions)
  assert.equal(deletedCollocations.kind, "builtin")
  report = await buildDictionaryReport(reportOptions)
  assert.deepEqual(report.dictionaries, [])
  assert.equal(report.available, false)
  assert.equal(report.totals.entries, 0)
  bridge = await startAppBridge({ database, dictionaryPath: builtinPath, port: 0 })
  assert.equal(bridge.dictionaryAvailable, false)
  const backupFiles = fs.readdirSync(backupsDir).filter((name) => name.startsWith("dictionaries-config-"))
  assert.ok(backupFiles.length >= 5, "backup written before every primary/delete mutation")
  await assert.rejects(
    () => setDictionaryPrimary(database, "oald", mutationOptions),
    (error: unknown) => (error as { code?: string }).code === "NOT_FOUND",
  )
})

function createFixtureDictionary(
  filePath: string,
  entries: Array<{ source: string; normalized: string; headword: string; senses: unknown }>,
  aliases: Array<{ source: string; normalized: string; target: string }> = [],
  withCollocations = false,
) {
  const db = new DatabaseSync(filePath)
  try {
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
        entry.source,
        entry.normalized,
        entry.headword,
        "/test/",
        null,
        JSON.stringify(entry.senses),
        JSON.stringify([{ en: `Example for ${entry.headword}.`, zh: "例句。" }]),
      )
    }
    const insertAlias = db.prepare("INSERT INTO aliases VALUES (?, ?, ?)")
    for (const alias of aliases) insertAlias.run(alias.source, alias.normalized, alias.target)
    if (withCollocations) {
      db.exec("CREATE TABLE collocations (id INTEGER PRIMARY KEY, source TEXT, zh_key TEXT, en TEXT);")
      const insertCollocation = db.prepare("INSERT INTO collocations (source, zh_key, en) VALUES (?, ?, ?)")
      insertCollocation.run("oxford-collocations", "做决定", "make a decision")
      insertCollocation.run("oxford-collocations", "做决定", "reach a decision")
      insertCollocation.run("oxford-collocations", "提出建议", "make a suggestion")
    }
  } finally {
    db.close()
  }
}

test("Dictionary report hides unavailable built-in cards when no dictionary file exists", async (t) => {
  const tmp = tempDir(t, "el-dict-missing-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const missingPath = path.join(tmp, "dictionary.sqlite")
  const report = await buildDictionaryReport({
    database,
    activeDictionaryPath: missingPath,
    defaultPath: missingPath,
  })
  assert.equal(report.ok, false)
  assert.equal(report.status, "missing")
  assert.deepEqual(report.dictionaries, [])
  assert.equal(report.available, false)
  assert.equal(report.totals.entries, 0)
  assert.equal(report.primaryId, null)
})
