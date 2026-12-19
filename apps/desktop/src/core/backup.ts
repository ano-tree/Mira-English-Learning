import fs from "node:fs"
import path from "node:path"
import { backup, DatabaseSync } from "node:sqlite"

export interface BackupResult {
  ok: boolean
  path?: string
  bytes?: number
  message?: string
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
