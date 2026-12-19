import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { PROVIDER_PRESETS, findProviderPreset, type ApiFormat, type AuthStyle, type ProviderPreset } from "./ai-presets.ts"
import { deleteSetting, getSetting, setSetting } from "./repository.ts"

export class ProviderError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "ProviderError"
    this.code = code
  }
}

export interface AiModelRecord {
  id: string
  providerId: string
  modelId: string
  displayName: string | null
  tags: string[]
  enabled: boolean
  sortOrder: number
}

export interface AiProviderRecord {
  id: string
  name: string
  kind: "preset" | "custom"
  presetKey: string | null
  enabled: boolean
  baseUrl: string
  apiFormat: ApiFormat
  authStyle: AuthStyle
  sortOrder: number
  hasKey: boolean
  lastTestStatus: "success" | "error" | null
  lastTestAt: string | null
  lastTestError: string | null
  createdAt: string
  updatedAt: string
  models: AiModelRecord[]
}

export interface DefaultModelSelection {
  providerId: string
  modelId: string
}

export interface ModelSettingsState {
  presets: ProviderPreset[]
  providers: AiProviderRecord[]
  defaultModel: DefaultModelSelection | null
  defaultModelValid: boolean
  defaultModelLabel: string | null
}

export interface TestResultInput {
  status: "success" | "error"
  at: string
  error?: string | null
}

interface ProviderRow {
  id: string
  name: string
  kind: string
  preset_key: string | null
  enabled: number
  base_url: string
  api_format: string
  auth_style: string
  sort_order: number
  has_key: number
  last_test_status: string | null
  last_test_at: string | null
  last_test_error: string | null
  created_at: string
  updated_at: string
}

interface ModelRow {
  id: string
  provider_id: string
  model_id: string
  display_name: string | null
  tags_json: string
  enabled: number
  sort_order: number
}

function nowIso(now: () => Date): string {
  return now().toISOString()
}

export function sanitizeTags(input: unknown): string[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,，]/)
      : []
  const out: string[] = []
  for (const item of raw) {
    const text = String(item ?? "").trim()
    if (!text) continue
    const clipped = text.slice(0, 24)
    if (!out.includes(clipped)) out.push(clipped)
    if (out.length >= 8) break
  }
  return out
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : []
  } catch {
    return []
  }
}

function validateBaseUrl(value: unknown): string {
  const raw = String(value ?? "").trim()
  if (!raw) return ""
  if (raw.length > 500) throw new ProviderError("INVALID_BASE_URL", "Base URL 过长。")
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ProviderError("INVALID_BASE_URL", "Base URL 无效，必须以 http:// 或 https:// 开头。")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProviderError("INVALID_BASE_URL", "Base URL 必须以 http:// 或 https:// 开头。")
  }
  return raw
}

function validateName(value: unknown): string {
  const name = String(value ?? "").trim()
  if (!name) throw new ProviderError("INVALID_NAME", "供应商名称不能为空。")
  if (name.length > 80) throw new ProviderError("INVALID_NAME", "供应商名称不能超过 80 个字符。")
  return name
}

function validateFormat(value: unknown): ApiFormat {
  if (value === "openai" || value === "anthropic") return value
  throw new ProviderError("INVALID_FORMAT", "不支持的 API 格式。")
}

function validateAuthStyle(value: unknown): AuthStyle {
  if (value === "bearer" || value === "x-api-key" || value === "both") return value
  throw new ProviderError("INVALID_AUTH_STYLE", "不支持的鉴权方式。")
}

function rowToModel(row: ModelRow): AiModelRecord {
  return {
    id: row.id,
    providerId: row.provider_id,
    modelId: row.model_id,
    displayName: row.display_name ?? null,
    tags: parseTags(row.tags_json),
    enabled: Number(row.enabled) === 1,
    sortOrder: Number(row.sort_order),
  }
}

function listModelsForProvider(db: DatabaseSync, providerId: string): AiModelRecord[] {
  const rows = db
    .prepare("SELECT * FROM ai_models WHERE provider_id = ? ORDER BY sort_order ASC, created_at ASC")
    .all(providerId) as unknown as ModelRow[]
  return rows.map(rowToModel)
}

function rowToProvider(db: DatabaseSync, row: ProviderRow): AiProviderRecord {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === "preset" ? "preset" : "custom",
    presetKey: row.preset_key ?? null,
    enabled: Number(row.enabled) === 1,
    baseUrl: row.base_url,
    apiFormat: row.api_format === "anthropic" ? "anthropic" : "openai",
    authStyle: row.auth_style === "x-api-key" || row.auth_style === "both" ? row.auth_style : "bearer",
    sortOrder: Number(row.sort_order),
    hasKey: Number(row.has_key) === 1,
    lastTestStatus:
      row.last_test_status === "success" || row.last_test_status === "error" ? row.last_test_status : null,
    lastTestAt: row.last_test_at ?? null,
    lastTestError: row.last_test_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    models: listModelsForProvider(db, row.id),
  }
}

export function getProviderRow(db: DatabaseSync, id: string): AiProviderRecord | undefined {
  const row = db.prepare("SELECT * FROM ai_providers WHERE id = ? LIMIT 1").get(id) as unknown as ProviderRow | undefined
  return row ? rowToProvider(db, row) : undefined
}

export function listProviders(db: DatabaseSync): AiProviderRecord[] {
  const rows = db
    .prepare("SELECT * FROM ai_providers ORDER BY CASE kind WHEN 'preset' THEN 0 ELSE 1 END, sort_order ASC, created_at ASC")
    .all() as unknown as ProviderRow[]
  return rows.map((row) => rowToProvider(db, row))
}

function nextCustomName(db: DatabaseSync): string {
  const rows = db.prepare("SELECT name FROM ai_providers WHERE kind = 'custom'").all() as Array<{ name: string }>
  const names = new Set(rows.map((row) => row.name))
  if (!names.has("新供应商")) return "新供应商"
  let max = 1
  for (const name of names) {
    const match = name.match(/^新供应商(?:\s+(\d+))?$/)
    if (match) {
      const n = match[1] ? Number(match[1]) : 1
      if (Number.isFinite(n) && n > max) max = n
    }
  }
  return `新供应商 ${max + 1}`
}

function insertModels(
  db: DatabaseSync,
  providerId: string,
  models: Array<{ modelId: string; tags: string[]; enabled?: boolean }>,
  timestamp: string,
): void {
  const insert = db.prepare(
    "INSERT INTO ai_models (id, provider_id, model_id, display_name, tags_json, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)",
  )
  models.forEach((model, index) => {
    insert.run(
      randomUUID(),
      providerId,
      model.modelId,
      JSON.stringify(sanitizeTags(model.tags)),
      model.enabled === false ? 0 : 1,
      index,
      timestamp,
      timestamp,
    )
  })
}

export function createCustomProvider(db: DatabaseSync, now: () => Date = () => new Date()): AiProviderRecord {
  const id = randomUUID()
  const timestamp = nowIso(now)
  const name = nextCustomName(db)
  const maxRow = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM ai_providers").get() as {
    max_order: number
  }
  const sortOrder = Number(maxRow.max_order) + 10
  db.prepare(
    "INSERT INTO ai_providers (id, name, kind, preset_key, enabled, base_url, api_format, auth_style, sort_order, has_key, last_test_status, last_test_at, last_test_error, created_at, updated_at) VALUES (?, ?, 'custom', NULL, 1, '', 'openai', 'bearer', ?, 0, NULL, NULL, NULL, ?, ?)",
  ).run(id, name, sortOrder, timestamp, timestamp)
  return getProviderRow(db, id) as AiProviderRecord
}

function resetTestColumns(db: DatabaseSync, providerId: string, timestamp: string): void {
  db.prepare(
    "UPDATE ai_providers SET last_test_status = NULL, last_test_at = NULL, last_test_error = NULL, updated_at = ? WHERE id = ?",
  ).run(timestamp, providerId)
}

export function updateProvider(
  db: DatabaseSync,
  id: string,
  patch: { name?: string; baseUrl?: string; apiFormat?: string; authStyle?: string; enabled?: boolean },
  now: () => Date = () => new Date(),
): AiProviderRecord {
  const row = db.prepare("SELECT * FROM ai_providers WHERE id = ? LIMIT 1").get(id) as unknown as ProviderRow | undefined
  if (!row) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  const timestamp = nowIso(now)
  const next = {
    name: patch.name !== undefined ? validateName(patch.name) : row.name,
    baseUrl: patch.baseUrl !== undefined ? validateBaseUrl(patch.baseUrl) : row.base_url,
    apiFormat: patch.apiFormat !== undefined ? validateFormat(patch.apiFormat) : row.api_format,
    authStyle: patch.authStyle !== undefined ? validateAuthStyle(patch.authStyle) : row.auth_style,
    enabled: patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled,
  }
  const connectionChanged = next.baseUrl !== row.base_url || next.apiFormat !== row.api_format || next.authStyle !== row.auth_style
  db.prepare(
    "UPDATE ai_providers SET name = ?, base_url = ?, api_format = ?, auth_style = ?, enabled = ?, updated_at = ? WHERE id = ?",
  ).run(next.name, next.baseUrl, next.apiFormat, next.authStyle, next.enabled, timestamp, id)
  if (connectionChanged) resetTestColumns(db, id, timestamp)
  return getProviderRow(db, id) as AiProviderRecord
}

export function deleteProvider(db: DatabaseSync, id: string): boolean {
  const row = db.prepare("SELECT kind FROM ai_providers WHERE id = ? LIMIT 1").get(id) as { kind: string } | undefined
  if (!row) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  if (row.kind !== "custom") throw new ProviderError("PRESET_NOT_DELETABLE", "预置供应商不能删除，只能停用或重置。")
  db.prepare("DELETE FROM ai_providers WHERE id = ?").run(id)
  if (getSetting<string>(db, "defaultProviderId") === id) {
    deleteSetting(db, "defaultProviderId")
    deleteSetting(db, "defaultModelId")
  }
  return true
}

export function resetPresetProvider(
  db: DatabaseSync,
  id: string,
  now: () => Date = () => new Date(),
): AiProviderRecord {
  const row = db.prepare("SELECT * FROM ai_providers WHERE id = ? LIMIT 1").get(id) as unknown as ProviderRow | undefined
  if (!row) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  if (row.kind !== "preset" || !row.preset_key) throw new ProviderError("NOT_PRESET", "只有预置供应商可以重置为模板。")
  const preset = findProviderPreset(row.preset_key)
  if (!preset) throw new ProviderError("INVALID_PRESET", "找不到对应的预置模板。")
  const timestamp = nowIso(now)
  db.prepare(
    "UPDATE ai_providers SET name = ?, base_url = ?, api_format = ?, auth_style = ?, last_test_status = NULL, last_test_at = NULL, last_test_error = NULL, updated_at = ? WHERE id = ?",
  ).run(preset.name, preset.baseUrl, preset.apiFormat, preset.authStyle, timestamp, id)
  db.prepare("DELETE FROM ai_models WHERE provider_id = ?").run(id)
  insertModels(db, id, preset.suggestedModels, timestamp)
  return getProviderRow(db, id) as AiProviderRecord
}

export function setProviderHasKey(
  db: DatabaseSync,
  id: string,
  hasKey: boolean,
  now: () => Date = () => new Date(),
): AiProviderRecord {
  const row = db.prepare("SELECT id FROM ai_providers WHERE id = ? LIMIT 1").get(id)
  if (!row) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  const timestamp = nowIso(now)
  db.prepare(
    "UPDATE ai_providers SET has_key = ?, last_test_status = NULL, last_test_at = NULL, last_test_error = NULL, updated_at = ? WHERE id = ?",
  ).run(hasKey ? 1 : 0, timestamp, id)
  return getProviderRow(db, id) as AiProviderRecord
}

export function setProviderTestResult(
  db: DatabaseSync,
  id: string,
  result: TestResultInput,
  now: () => Date = () => new Date(),
): AiProviderRecord {
  const row = db.prepare("SELECT id FROM ai_providers WHERE id = ? LIMIT 1").get(id)
  if (!row) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  const timestamp = nowIso(now)
  db.prepare(
    "UPDATE ai_providers SET last_test_status = ?, last_test_at = ?, last_test_error = ?, updated_at = ? WHERE id = ?",
  ).run(result.status, result.at, result.error ? String(result.error).slice(0, 500) : null, timestamp, id)
  return getProviderRow(db, id) as AiProviderRecord
}

export function addProviderModel(
  db: DatabaseSync,
  providerId: string,
  input: { modelId: string; tags?: string[] | string; enabled?: boolean; displayName?: string | null },
  now: () => Date = () => new Date(),
): AiModelRecord {
  const provider = db.prepare("SELECT id FROM ai_providers WHERE id = ? LIMIT 1").get(providerId)
  if (!provider) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  const modelId = String(input.modelId ?? "").trim()
  if (!modelId) throw new ProviderError("INVALID_MODEL", "模型 ID 不能为空。")
  if (modelId.length > 200) throw new ProviderError("INVALID_MODEL", "模型 ID 过长。")
  const duplicate = db
    .prepare("SELECT id FROM ai_models WHERE provider_id = ? AND model_id = ? LIMIT 1")
    .get(providerId, modelId)
  if (duplicate) throw new ProviderError("MODEL_EXISTS", "该模型已存在。")
  const maxRow = db
    .prepare("SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM ai_models WHERE provider_id = ?")
    .get(providerId) as { max_order: number }
  const id = randomUUID()
  const timestamp = nowIso(now)
  db.prepare(
    "INSERT INTO ai_models (id, provider_id, model_id, display_name, tags_json, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    providerId,
    modelId,
    input.displayName ? String(input.displayName).trim().slice(0, 120) : null,
    JSON.stringify(sanitizeTags(input.tags)),
    input.enabled === false ? 0 : 1,
    Number(maxRow.max_order) + 1,
    timestamp,
    timestamp,
  )
  resetTestColumns(db, providerId, timestamp)
  const row = db.prepare("SELECT * FROM ai_models WHERE id = ? LIMIT 1").get(id) as unknown as ModelRow
  return rowToModel(row)
}

export function updateProviderModel(
  db: DatabaseSync,
  id: string,
  patch: { modelId?: string; tags?: string[] | string; enabled?: boolean; displayName?: string | null },
  now: () => Date = () => new Date(),
): AiModelRecord {
  const row = db.prepare("SELECT * FROM ai_models WHERE id = ? LIMIT 1").get(id) as unknown as ModelRow | undefined
  if (!row) throw new ProviderError("NOT_FOUND", "模型不存在。")
  const nextModelId = patch.modelId !== undefined ? String(patch.modelId).trim() : row.model_id
  if (!nextModelId) throw new ProviderError("INVALID_MODEL", "模型 ID 不能为空。")
  if (nextModelId.length > 200) throw new ProviderError("INVALID_MODEL", "模型 ID 过长。")
  if (nextModelId !== row.model_id) {
    const duplicate = db
      .prepare("SELECT id FROM ai_models WHERE provider_id = ? AND model_id = ? AND id != ? LIMIT 1")
      .get(row.provider_id, nextModelId, id)
    if (duplicate) throw new ProviderError("MODEL_EXISTS", "该模型已存在。")
  }
  const nextTags = patch.tags !== undefined ? sanitizeTags(patch.tags) : parseTags(row.tags_json)
  const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled
  const nextDisplay = patch.displayName !== undefined ? (patch.displayName ? String(patch.displayName).slice(0, 120) : null) : row.display_name
  const timestamp = nowIso(now)
  db.prepare(
    "UPDATE ai_models SET model_id = ?, display_name = ?, tags_json = ?, enabled = ?, updated_at = ? WHERE id = ?",
  ).run(nextModelId, nextDisplay, JSON.stringify(nextTags), nextEnabled, timestamp, id)
  resetTestColumns(db, row.provider_id, timestamp)
  if (getSetting<string>(db, "defaultModelId") === row.model_id && getSetting<string>(db, "defaultProviderId") === row.provider_id) {
    if (nextModelId !== row.model_id || nextEnabled !== 1) {
      deleteSetting(db, "defaultProviderId")
      deleteSetting(db, "defaultModelId")
    }
  }
  const updated = db.prepare("SELECT * FROM ai_models WHERE id = ? LIMIT 1").get(id) as unknown as ModelRow
  return rowToModel(updated)
}

export function deleteProviderModel(db: DatabaseSync, id: string, now: () => Date = () => new Date()): boolean {
  const row = db.prepare("SELECT * FROM ai_models WHERE id = ? LIMIT 1").get(id) as unknown as ModelRow | undefined
  if (!row) throw new ProviderError("NOT_FOUND", "模型不存在。")
  const timestamp = nowIso(now)
  db.prepare("DELETE FROM ai_models WHERE id = ?").run(id)
  resetTestColumns(db, row.provider_id, timestamp)
  if (getSetting<string>(db, "defaultModelId") === row.model_id && getSetting<string>(db, "defaultProviderId") === row.provider_id) {
    deleteSetting(db, "defaultProviderId")
    deleteSetting(db, "defaultModelId")
  }
  return true
}

export function getModelSettingsState(db: DatabaseSync): ModelSettingsState {
  const providers = listProviders(db)
  const providerId = getSetting<string>(db, "defaultProviderId")
  const modelId = getSetting<string>(db, "defaultModelId")
  const defaultModel = typeof providerId === "string" && typeof modelId === "string" ? { providerId, modelId } : null
  let defaultModelValid = false
  let defaultModelLabel: string | null = null
  if (defaultModel) {
    const provider = providers.find((entry) => entry.id === defaultModel.providerId)
    const model = provider?.models.find((entry) => entry.modelId === defaultModel.modelId)
    if (provider && provider.enabled && model && model.enabled) {
      defaultModelValid = true
      defaultModelLabel = `${provider.name} · ${model.modelId}`
    }
  }
  return { presets: PROVIDER_PRESETS, providers, defaultModel, defaultModelValid, defaultModelLabel }
}

export function setDefaultModel(
  db: DatabaseSync,
  providerId: string,
  modelId: string,
): ModelSettingsState {
  if (typeof providerId !== "string" || typeof modelId !== "string" || !providerId || !modelId) {
    throw new ProviderError("INVALID_DEFAULT", "请选择默认供应商与模型。")
  }
  const provider = getProviderRow(db, providerId)
  if (!provider) throw new ProviderError("NOT_FOUND", "供应商不存在。")
  if (!provider.enabled) throw new ProviderError("PROVIDER_DISABLED", "请先启用该供应商。")
  const model = provider.models.find((entry) => entry.modelId === modelId)
  if (!model) throw new ProviderError("MODEL_NOT_FOUND", "该供应商下没有这个模型。")
  if (!model.enabled) throw new ProviderError("MODEL_DISABLED", "请先启用该模型。")
  setSetting(db, "defaultProviderId", providerId)
  setSetting(db, "defaultModelId", modelId)
  return getModelSettingsState(db)
}

export function clearDefaultModel(db: DatabaseSync): ModelSettingsState {
  deleteSetting(db, "defaultProviderId")
  deleteSetting(db, "defaultModelId")
  return getModelSettingsState(db)
}

export function providerConfigForCopy(provider: AiProviderRecord): Record<string, unknown> {
  return {
    name: provider.name,
    kind: provider.kind,
    presetKey: provider.presetKey,
    baseUrl: provider.baseUrl,
    apiFormat: provider.apiFormat,
    authStyle: provider.authStyle,
    models: provider.models.map((model) => ({ modelId: model.modelId, tags: model.tags, enabled: model.enabled })),
  }
}

// Kept intentionally below the validation helpers so the preset import is a single insert+models transaction.
export function createPresetProvider(
  db: DatabaseSync,
  presetKey: string,
  now: () => Date = () => new Date(),
): { provider: AiProviderRecord; created: boolean } {
  const preset = findProviderPreset(presetKey)
  if (!preset) throw new ProviderError("INVALID_PRESET", "未知的预置供应商。")
  const existing = db
    .prepare("SELECT id FROM ai_providers WHERE kind = 'preset' AND preset_key = ? LIMIT 1")
    .get(preset.key) as { id: string } | undefined
  if (existing) {
    const provider = getProviderRow(db, existing.id)
    if (provider) return { provider, created: false }
  }
  const id = randomUUID()
  const timestamp = nowIso(now)
  const sortOrder = Math.max(0, PROVIDER_PRESETS.findIndex((item) => item.key === preset.key)) * 10
  db.prepare(
    "INSERT INTO ai_providers (id, name, kind, preset_key, enabled, base_url, api_format, auth_style, sort_order, has_key, last_test_status, last_test_at, last_test_error, created_at, updated_at) VALUES (?, ?, 'preset', ?, 1, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)",
  ).run(id, preset.name, preset.key, preset.baseUrl, preset.apiFormat, preset.authStyle, sortOrder, timestamp, timestamp)
  insertModels(db, id, preset.suggestedModels, timestamp)
  return { provider: getProviderRow(db, id) as AiProviderRecord, created: true }
}
