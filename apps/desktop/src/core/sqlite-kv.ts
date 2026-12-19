import type { KV } from "../../../../packages/plugin/src/core/store.ts"
import type { HistoryEvent, Profile } from "../../../../packages/plugin/src/core/types.ts"
import type { LocalDatabase } from "./db.ts"
import {
  deleteSetting,
  getSetting,
  readEvents,
  readProfile,
  replaceEvents,
  setSetting,
  writeProfile,
} from "./repository.ts"

/**
 * Bridges the existing VocabStore KV contract onto the new local SQLite tables.
 * Existing core logic can keep working unchanged while data lives in normalized tables.
 */
export class SqliteKV implements KV {
  private readonly database: LocalDatabase

  constructor(database: LocalDatabase) {
    this.database = database
  }

  async get(key: string): Promise<unknown> {
    return this.database.read((db) => {
      if (key === "history/events") return readEvents(db)
      if (key === "profile") return readProfile(db)
      if (key === "settings") {
        const token = getSetting<string>(db, "bridgeToken")
        return typeof token === "string" ? { bridgeToken: token } : {}
      }
      return getSetting(db, key.startsWith("kv:") ? key : `kv:${key}`)
    })
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.database.write((db) => {
      if (key === "history/events") {
        if (Array.isArray(value)) {
          replaceEvents(db, value as HistoryEvent[])
        } else {
          setSetting(db, `kv:corrupt:${Date.now()}`, value)
        }
        return
      }
      if (key === "profile") {
        const profile = (value && typeof value === "object" ? value : {}) as Partial<Profile>
        writeProfile(db, typeof profile.goal === "string" ? profile.goal : "", typeof profile.updatedAt === "string" ? profile.updatedAt : "")
        return
      }
      if (key === "settings") {
        if (value && typeof value === "object") {
          for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
            if (entryValue === undefined || entryValue === null) deleteSetting(db, entryKey)
            else setSetting(db, entryKey, entryValue)
          }
        } else {
          setSetting(db, `kv:${key}`, value)
        }
        return
      }
      setSetting(db, key.startsWith("kv:") ? key : `kv:${key}`, value)
    })
  }

  async remove(key: string): Promise<void> {
    await this.database.write((db) => {
      if (key === "settings") return
      deleteSetting(db, key.startsWith("kv:") ? key : `kv:${key}`)
    })
  }
}
