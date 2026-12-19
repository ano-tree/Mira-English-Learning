import path from "node:path"
import { ensureAppPaths, resolveLegacyOpenCodeDbPath } from "../src/core/paths.ts"
import { LocalDatabase } from "../src/core/db.ts"
import { createLogger } from "../src/core/logger.ts"
import { importLegacyIntoLocal } from "../src/core/legacy-import.ts"

function argValue(args, name) {
  const index = args.indexOf(name)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined
}

const args = process.argv.slice(2)
const env = { ...process.env }
const dataDirOverride = argValue(args, "--data-dir")
const sourceOverride = argValue(args, "--source")
if (dataDirOverride) env.ENGLISH_LEARNING_DATA_DIR = dataDirOverride
if (sourceOverride) env.ENGLISH_LEARNING_LEGACY_DB = sourceOverride

const paths = ensureAppPaths(env)
const sourcePath = resolveLegacyOpenCodeDbPath(env)
const logger = createLogger(paths.logsDir, { secrets: () => [env.OPENCODE_API_KEY] })
const database = new LocalDatabase(paths.dbPath)

try {
  const summary = await importLegacyIntoLocal(database, {
    sourcePath,
    backupsDir: paths.backupsDir,
    force: args.includes("--force"),
    logger,
  })
  console.log(JSON.stringify({ dataDir: paths.dataDir, dbPath: paths.dbPath, ...summary }, null, 2))
  if (!summary.ok) process.exitCode = 1
} finally {
  await database.close()
}
