import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { migrateSecretFile } from "../src/core/key-migration.ts"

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

test("key migration keeps readable keys, removes unreadable ones, and backs up the original", (t) => {
  const tmp = tempDir(t, "el-key-migration-")
  const secretFile = path.join(tmp, "secrets", "ai-keys.json")
  const backupsDir = path.join(tmp, "backups")
  fs.mkdirSync(path.dirname(secretFile), { recursive: true })
  fs.writeFileSync(secretFile, JSON.stringify({ good: "cipher-good", bad: "cipher-bad" }), "utf8")
  const result = migrateSecretFile({
    filePath: secretFile,
    crypto: {
      encrypt: (plain) => `enc(${plain})`,
      decrypt: (encrypted) => {
        if (encrypted === "cipher-good") return "value"
        throw new Error("cannot decrypt")
      },
    },
    legacyProfileDirs: [],
    backupsDir,
  })
  assert.equal(result.changed, true)
  assert.deepEqual(result.migrated, [])
  assert.deepEqual(result.unreadable, ["bad"])
  const migrated = JSON.parse(fs.readFileSync(secretFile, "utf8"))
  assert.deepEqual(migrated, { good: "cipher-good" })
  const backups = fs.readdirSync(backupsDir).filter((name) => name.startsWith("ai-keys-backup-"))
  assert.equal(backups.length, 1)
  const backup = JSON.parse(fs.readFileSync(path.join(backupsDir, backups[0]), "utf8"))
  assert.deepEqual(backup, { good: "cipher-good", bad: "cipher-bad" })
})

test("key migration is a no-op when all stored keys are already readable", (t) => {
  const tmp = tempDir(t, "el-key-migration-ok-")
  const secretFile = path.join(tmp, "ai-keys.json")
  fs.writeFileSync(secretFile, JSON.stringify({ p1: "cipher" }), "utf8")
  const result = migrateSecretFile({
    filePath: secretFile,
    crypto: { encrypt: (plain) => plain, decrypt: () => "plain" },
    legacyProfileDirs: [],
  })
  assert.equal(result.changed, false)
  assert.deepEqual(result.migrated, [])
  assert.deepEqual(result.unreadable, [])
})
