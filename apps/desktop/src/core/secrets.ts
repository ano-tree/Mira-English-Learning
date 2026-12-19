import fs from "node:fs"
import path from "node:path"

export class SecretStoreError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "SecretStoreError"
    this.code = code
  }
}

export interface SecretCrypto {
  isAvailable(): boolean
  encrypt(plain: string): string
  decrypt(encrypted: string): string
}

export interface SecretStore {
  isAvailable(): boolean
  set(providerId: string, key: string): Promise<void>
  get(providerId: string): Promise<string | undefined>
  delete(providerId: string): Promise<void>
  has(providerId: string): Promise<boolean>
}

/**
 * Stores only OS-encrypted blobs on disk. Electron's safeStorage (DPAPI on Windows) is used in the
 * app; tests inject a fake crypto backend. Plaintext API keys never enter SQLite or logs.
 */
export class EncryptedSecretStore implements SecretStore {
  private readonly filePath: string
  private readonly crypto: SecretCrypto

  constructor(filePath: string, crypto: SecretCrypto) {
    this.filePath = filePath
    this.crypto = crypto
  }

  isAvailable(): boolean {
    return this.crypto.isAvailable()
  }

  private readMap(): Record<string, string> {
    if (!fs.existsSync(this.filePath)) return {}
    const raw = fs.readFileSync(this.filePath, "utf8")
    if (!raw.trim()) return {}
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid shape")
      }
      const out: Record<string, string> = {}
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string" && value) out[key] = value
      }
      return out
    } catch {
      throw new SecretStoreError("SECRETS_CORRUPT", "本地密钥文件损坏，无法读取已保存的 API Key。")
    }
  }

  private writeMap(map: Record<string, string>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(map, null, 2), "utf8")
    fs.renameSync(temp, this.filePath)
  }

  async set(providerId: string, key: string): Promise<void> {
    if (!providerId || typeof providerId !== "string") {
      throw new SecretStoreError("INVALID_PROVIDER", "供应商 ID 无效。")
    }
    if (!this.crypto.isAvailable()) {
      throw new SecretStoreError("SECURE_STORAGE_UNAVAILABLE", "系统安全存储不可用，无法保存 API Key。")
    }
    const trimmed = String(key ?? "").trim()
    if (!trimmed) throw new SecretStoreError("INVALID_KEY", "API Key 不能为空。")
    if (trimmed.length > 4096) throw new SecretStoreError("INVALID_KEY", "API Key 过长。")
    const map = this.readMap()
    map[providerId] = this.crypto.encrypt(trimmed)
    this.writeMap(map)
  }

  async get(providerId: string): Promise<string | undefined> {
    const map = this.readMap()
    const encrypted = map[providerId]
    if (!encrypted) return undefined
    try {
      return this.crypto.decrypt(encrypted)
    } catch {
      throw new SecretStoreError("DECRYPT_FAILED", "无法解密已保存的 API Key。")
    }
  }

  async delete(providerId: string): Promise<void> {
    const map = this.readMap()
    if (!(providerId in map)) return
    delete map[providerId]
    this.writeMap(map)
  }

  async has(providerId: string): Promise<boolean> {
    const map = this.readMap()
    return Boolean(map[providerId])
  }
}
