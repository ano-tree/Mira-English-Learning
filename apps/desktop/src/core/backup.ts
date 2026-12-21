import fs from "node:fs"
import path from "node:path"
import { backup, DatabaseSync } from "node:sqlite"

export interface BackupResult {
  ok: boolean
  path?: string
  bytes?: number
  message?: string
}

export interface BackupListEntry {
  name: string
  sizeBytes: number
  modifiedAt: string
}

export async function backupLocalDatabase(
  dbPath: string,
  backupsDir: string,
  now: () => Date = () => new Date(),
): Promise<BackupResult> {
  if (!fs.existsSync(dbPath)) return { ok: false, message: "数据库文件不存在。" }
  fs.mkdirSync(backupsDir, { recursive: true })
  const stamp = now().toISOString().replace(/[:.]/g, "-")
  const target = path.join(backupsDir, `english-learning-${stamp}.db`)
  const source = new DatabaseSync(dbPath, { readOnly: true })
  try {
    await backup(source, target)
  } finally {
    try {
      source.close()
    } catch {
      // ignore
    }
  }
  const cleanupWal = target + "-wal"
  const cleanupShm = target + "-shm"
  if (fs.existsSync(cleanupWal) && fs.statSync(cleanupWal).size === 0) fs.rmSync(cleanupWal, { force: true })
  if (fs.existsSync(cleanupShm)) fs.rmSync(cleanupShm, { force: true })
  return { ok: true, path: target, bytes: fs.statSync(target).size }
}

const BACKUP_NAME_RE = /^english-learning-[A-Za-z0-9._-]+\.db$/

export function isValidBackupName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 160 && BACKUP_NAME_RE.test(name)
}

export function listDatabaseBackups(backupsDir: string): BackupListEntry[] {
  if (!backupsDir || !fs.existsSync(backupsDir)) return []
  let names: string[] = []
  try {
    names = fs.readdirSync(backupsDir).filter((name) => isValidBackupName(name))
  } catch {
    return []
  }
  const entries: BackupListEntry[] = []
  for (const name of names) {
    try {
      const stat = fs.statSync(path.join(backupsDir, name))
      if (!stat.isFile()) continue
      entries.push({
        name,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      })
    } catch {
      // ignore unreadable file
    }
  }
  entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
  return entries
}

export function validateBackupDatabase(filePath: string): { ok: boolean; error?: string } {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: "备份文件不存在。" }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(filePath, { readOnly: true })
    const integrity = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined
    const result = String(integrity?.integrity_check ?? "")
    if (result !== "ok") return { ok: false, error: "备份文件已损坏。" }
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name),
    )
    for (const required of ["events", "profile", "settings"]) {
      if (!tables.has(required)) return { ok: false, error: "这不是 Mira 的数据库备份。" }
    }
    return { ok: true }
  } catch {
    return { ok: false, error: "备份文件无法读取或不是有效的 SQLite 数据库。" }
  } finally {
    try {
      db?.close()
    } catch {
      // ignore
    }
  }
}

/**
 * Replaces the live database file with a validated backup copy. The caller must close the
 * live database (and bridge) before calling this; -wal/-shm files are removed so the restored
 * database starts cleanly.
 */
export function replaceDatabaseFile(dbPath: string, backupPath: string): { ok: boolean; error?: string } {
  const validation = validateBackupDatabase(backupPath)
  if (!validation.ok) return validation
  const dir = path.dirname(dbPath)
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.restore-${process.pid}-${Date.now()}.db`)
  try {
    fs.copyFileSync(backupPath, temp)
    const tempValidation = validateBackupDatabase(temp)
    if (!tempValidation.ok) return tempValidation
    for (const suffix of ["-wal", "-shm"]) {
      try {
        fs.rmSync(dbPath + suffix, { force: true })
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(dbPath)) fs.rmSync(dbPath, { force: true })
    fs.renameSync(temp, dbPath)
    return { ok: true }
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true })
    } catch {
      // ignore
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
