import fs from "node:fs"
import path from "node:path"
import { createDecipheriv } from "node:crypto"
import { execFileSync } from "node:child_process"
import type { Logger } from "./logger.ts"

export interface SecretCryptoApi {
  encrypt(plain: string): string
  decrypt(encrypted: string): string
}

export interface SecretMigrationOptions {
  filePath: string
  crypto: SecretCryptoApi
  legacyProfileDirs: string[]
  backupsDir?: string
  logger?: Logger
}

export interface SecretMigrationResult {
  changed: boolean
  migrated: string[]
  unreadable: string[]
  backupPath?: string
}

function readMasterKey(profileDir: string): Buffer | undefined {
  try {
    const localState = path.join(profileDir, "Local State")
    if (!fs.existsSync(localState)) return undefined
    const parsed = JSON.parse(fs.readFileSync(localState, "utf8")) as {
      os_crypt?: { encrypted_key?: unknown }
    }
    const encrypted = parsed?.os_crypt?.encrypted_key
    if (typeof encrypted !== "string" || !encrypted) return undefined
    const raw = Buffer.from(encrypted, "base64")
    if (raw.subarray(0, 5).toString("ascii") !== "DPAPI") return undefined
    const blob = raw.subarray(5).toString("base64")
    const script =
      "Add-Type -AssemblyName System.Security; " +
      "$b=[Convert]::FromBase64String($env:MIRA_DPAPI_BLOB); " +
      "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
      "[Convert]::ToBase64String($p)"
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, MIRA_DPAPI_BLOB: blob },
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    }).trim()
    const key = Buffer.from(out, "base64")
    return key.length === 32 ? key : undefined
  } catch {
    return undefined
  }
}

function decryptLegacyV10(blobBase64: string, key: Buffer): string | undefined {
  try {
    const raw = Buffer.from(blobBase64, "base64")
    if (raw.length < 31 || raw.subarray(0, 3).toString("ascii") !== "v10") return undefined
    const nonce = raw.subarray(3, 15)
    const tag = raw.subarray(raw.length - 16)
    const data = raw.subarray(15, raw.length - 16)
    const decipher = createDecipheriv("aes-256-gcm", key, nonce)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8")
    return plain.trim() ? plain : undefined
  } catch {
    return undefined
  }
}

export function migrateSecretFile(options: SecretMigrationOptions): SecretMigrationResult {
  const result: SecretMigrationResult = { changed: false, migrated: [], unreadable: [] }
  if (!fs.existsSync(options.filePath)) return result
  let map: Record<string, string>
  try {
    const parsed = JSON.parse(fs.readFileSync(options.filePath, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result
    map = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) map[key] = value
    }
  } catch {
    return result
  }
  const masterKeys = new Map<string, Buffer | undefined>()
  for (const providerId of Object.keys(map)) {
    const blob = map[providerId]
    let decrypted = false
    try {
      const existing = options.crypto.decrypt(blob)
      decrypted = typeof existing === "string" && existing.length > 0
    } catch {
      decrypted = false
    }
    if (decrypted) continue
    let recovered: string | undefined
    for (const profileDir of options.legacyProfileDirs) {
      if (!masterKeys.has(profileDir)) masterKeys.set(profileDir, readMasterKey(profileDir))
      const key = masterKeys.get(profileDir)
      if (!key) continue
      recovered = decryptLegacyV10(blob, key)
      if (recovered) break
    }
    if (recovered) {
      try {
        map[providerId] = options.crypto.encrypt(recovered)
        result.migrated.push(providerId)
        result.changed = true
        continue
      } catch {
        // Re-encryption failure falls through to unreadable handling.
      }
    }
    delete map[providerId]
    result.unreadable.push(providerId)
    result.changed = true
  }
  if (!result.changed) return result
  try {
    if (options.backupsDir) {
      fs.mkdirSync(options.backupsDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      const backupPath = path.join(options.backupsDir, `ai-keys-backup-${stamp}.json`)
      fs.copyFileSync(options.filePath, backupPath)
      result.backupPath = backupPath
    }
  } catch (error) {
    options.logger?.warn("secret file backup failed", { error: error instanceof Error ? error.message : String(error) })
  }
  fs.mkdirSync(path.dirname(options.filePath), { recursive: true })
  const temp = `${options.filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(map, null, 2), "utf8")
  fs.renameSync(temp, options.filePath)
  return result
}
