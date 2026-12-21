import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { LocalDatabase } from "../src/core/db.ts"
import {
  backupLocalDatabase,
  isValidBackupName,
  listDatabaseBackups,
  replaceDatabaseFile,
  validateBackupDatabase,
} from "../src/core/backup.ts"
import { getHistorySnapshot, replaceEvents } from "../src/core/repository.ts"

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

function event(id: string, text: string) {
  return {
    id,
    text,
    normalized: text.toLowerCase(),
    type: "word",
    action: "translate",
    result: {
      kind: "translation",
      text,
      type: "word",
      headword: text,
      translation: "preview",
      senses: [{ partOfSpeech: "n.", definitions: ["preview"] }],
      examples: [],
      provider: "ai",
      createdAt: "2026-12-20T08:00:00.000Z",
    },
    createdAt: "2026-12-20T08:00:00.000Z",
  } as never
}

test("M7 backup list/validation and database restore replace the live file safely", async (t) => {
  const tmp = tempDir(t, "el-m7-backup-")
  const dataDir = path.join(tmp, "data")
  const backupsDir = path.join(dataDir, "backups")
  fs.mkdirSync(dataDir, { recursive: true })
  const dbPath = path.join(dataDir, "english-learning.sqlite")
  const database = new LocalDatabase(dbPath)
  await database.write((db) => replaceEvents(db, [event("e1", "evolve"), event("e2", "bound")]))
  assert.equal((await database.read((db) => getHistorySnapshot(db))).entries, 2)

  const backup = await backupLocalDatabase(dbPath, backupsDir)
  assert.equal(backup.ok, true)
  assert.ok(backup.path)
  const name = path.basename(backup.path!)
  assert.equal(isValidBackupName(name), true)
  assert.equal(isValidBackupName("../evil.db"), false)
  assert.equal(isValidBackupName("other.db"), false)

  const listed = listDatabaseBackups(backupsDir)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].name, name)
  assert.ok(listed[0].sizeBytes > 0)
  assert.equal(validateBackupDatabase(backup.path!).ok, true)

  const badFile = path.join(tmp, "bad.db")
  fs.writeFileSync(badFile, "not a sqlite database", "utf8")
  assert.equal(validateBackupDatabase(badFile).ok, false)
  assert.equal(validateBackupDatabase(path.join(tmp, "missing.db")).ok, false)

  // Mutate live DB, then restore the backup file after closing the live connection.
  await database.write((db) => replaceEvents(db, [event("e3", "guideline")]))
  assert.equal((await database.read((db) => getHistorySnapshot(db))).entries, 1)
  await database.close()
  const replaced = replaceDatabaseFile(dbPath, backup.path!)
  assert.equal(replaced.ok, true)
  const reopened = new LocalDatabase(dbPath)
  t.after(() => reopened.close())
  const restored = await reopened.read((db) => getHistorySnapshot(db))
  assert.equal(restored.entries, 2)
  assert.deepEqual(restored.items.map((item) => item.text).sort(), ["bound", "evolve"])
})

test("M7 backup restore rejects invalid files without replacing the current database", async (t) => {
  const tmp = tempDir(t, "el-m7-backup-invalid-")
  const dbPath = path.join(tmp, "english-learning.sqlite")
  const database = new LocalDatabase(dbPath)
  await database.write((db) => replaceEvents(db, [event("e1", "evolve")]))
  await database.close()
  const bad = path.join(tmp, "bad.db")
  fs.writeFileSync(bad, "garbage", "utf8")
  const result = replaceDatabaseFile(dbPath, bad)
  assert.equal(result.ok, false)
  const reopened = new LocalDatabase(dbPath)
  t.after(() => reopened.close())
  assert.equal((await reopened.read((db) => getHistorySnapshot(db))).entries, 1)
})
