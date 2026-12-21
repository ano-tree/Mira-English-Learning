import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const REPO_ROOT = path.resolve(HERE, "../../../..")
export const APP_VERSION = "1.00.0"

export interface AppPaths {
  dataDir: string
  dbPath: string
  logsDir: string
  backupsDir: string
}

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MIRA_DATA_DIR?.trim() || env.ENGLISH_LEARNING_DATA_DIR?.trim()
  if (override) return path.resolve(override)
  const appData = env.APPDATA?.trim() || path.join(os.homedir(), "AppData", "Roaming")
  return path.join(appData, "Mira")
}

export function resolveAppPaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
  const dataDir = resolveDataDir(env)
  return {
    dataDir,
    dbPath: path.join(dataDir, "english-learning.sqlite"),
    logsDir: path.join(dataDir, "logs"),
    backupsDir: path.join(dataDir, "backups"),
  }
}

export function ensureAppPaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
  const paths = resolveAppPaths(env)
  for (const dir of [paths.dataDir, paths.logsDir, paths.backupsDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return paths
}

export function resolveDictionaryPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MIRA_DICTIONARY_PATH?.trim() || env.ENGLISH_LEARNING_DICTIONARY_PATH?.trim()
  if (override) return path.resolve(override)
  return path.join(REPO_ROOT, "data", "dictionaries", "dictionary.sqlite")
}

export function resolveLegacyOpenCodeDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MIRA_LEGACY_DB?.trim() || env.ENGLISH_LEARNING_LEGACY_DB?.trim()
  if (override) return path.resolve(override)
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db")
}
