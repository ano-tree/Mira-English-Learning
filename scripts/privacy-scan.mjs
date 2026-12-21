// Privacy / packaging hygiene scan for public tracked files.
// Usage: node scripts/privacy-scan.mjs
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const tracked = [
  ...new Set(
    execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: REPO, encoding: "utf8" })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  ),
]

const FORBIDDEN_PATH_PATTERNS = [
  /^AGENTS\.md$/i,
  /^plan\.md$/i,
  /^docs\/local\//i,
  /^prototypes\//i,
  /^data\//i,
  /^apps\/desktop\/spike\//i,
  /^secrets\//i,
  /^dist\//i,
  /(^|\/)\.env(\.|$)/i,
  /\.(sqlite|sqlite3|db|zip|exe)$/i,
]
const LOCAL_PATH_PATTERNS = [
  /D:\\English plugin/i,
  /D:\\EnglishLearning/i,
  /C:\\Users\\Lenovo/i,
  new RegExp("EnglishLearning" + "Data", "i"),
]
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/,
  /\b[a-f0-9]{32}\b/i,
]
const BINARY_EXT = /\.(png|ico|jpg|jpeg|gif|woff2?|ttf|otf|pdf|zip|exe|dll|pak|bin|dat|node|sfx)$/i
const isTestFile = (rel) => /(^|\/)(test|tests)\//i.test(rel) || /\.test\.[cm]?[jt]sx?$/i.test(rel)

const issues = []
for (const rel of tracked) {
  for (const pattern of FORBIDDEN_PATH_PATTERNS) {
    if (pattern.test(rel)) issues.push(`${rel}: forbidden tracked path (${pattern})`)
  }
  if (BINARY_EXT.test(rel)) continue
  let text = ""
  try {
    text = fs.readFileSync(path.join(REPO, rel), "utf8")
  } catch {
    continue
  }
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const pattern of LOCAL_PATH_PATTERNS) {
      if (pattern.test(line)) issues.push(`${rel}:${i + 1}: local path or personal data (${pattern})`)
    }
    if (!isTestFile(rel)) {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.test(line)) issues.push(`${rel}:${i + 1}: possible secret/token (${pattern})`)
      }
    }
  }
}

if (issues.length > 0) {
  console.error(`Privacy scan failed: ${issues.length} issue(s)`)
  for (const issue of issues.slice(0, 50)) console.error(`- ${issue}`)
  process.exit(1)
}
console.log(`Privacy scan passed: ${tracked.length} tracked files, 0 issues.`)
