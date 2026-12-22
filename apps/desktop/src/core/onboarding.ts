import type { DatabaseSync } from "node:sqlite"

import { buildExplainPrompt, buildTranslatePrompt, cleanAiText, parseTranslation } from "../../../../packages/core/src/prompts.ts"
import { DEFAULT_GOAL } from "../../../../packages/core/src/constants.ts"
import { classifyText, cleanText, isValidSelection } from "../../../../packages/core/src/text.ts"
import type { DictionaryHit, DictionaryLookup } from "../../../../packages/core/src/dictionary.ts"
import type { ExplainResult, TranslationResult } from "../../../../packages/core/src/types.ts"
import type { LocalDatabase } from "./db.ts"
import type { Logger } from "./logger.ts"
import { getSetting, readProfile, setSetting } from "./repository.ts"

export const ONBOARDING_SETTING_KEY = "onboardingState"
export const ONBOARDING_VERSION = 1
export const ONBOARDING_STEPS = ["welcome", "ai", "dictionary", "trial", "done"] as const
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number]
export type OnboardingStatus = "in_progress" | "completed"

export interface OnboardingSkipped {
  ai: boolean
  dictionary: boolean
}

export interface OnboardingState {
  version: 1
  status: OnboardingStatus
  step: OnboardingStep
  skipped: OnboardingSkipped
  providerId: string | null
  startedAt: string
  updatedAt: string
  completedAt: string | null
  completedReason: string | null
}

export type OnboardingClassification =
  | "new-install"
  | "in-progress"
  | "completed"
  | "upgrade-existing"
  | "existing-data"
  | "legacy-source"
  | "repaired"

export interface OnboardingBootResult {
  state: OnboardingState
  classification: OnboardingClassification
  mode: "auto" | "none"
  shouldShow: boolean
  repaired?: boolean
  repairReason?: string
}

export interface OnboardingDataSignals {
  events: number
  goal: boolean
  providers: number
  learningCards: number
  learningDecks: number
  addedDictionaries: number
  customDictionaryPath: boolean
}

export interface OnboardingStateRead {
  exists: boolean
  valid: boolean
  state: OnboardingState | null
  reason?: string
}

class OnboardingParseError extends Error {
  readonly reason: string

  constructor(reason: string, message: string) {
    super(message)
    this.name = "OnboardingParseError"
    this.reason = reason
  }
}

const MAX_STATE_BYTES = 4096
const MAX_PROVIDER_ID = 120
const MAX_TIMESTAMP = 40
const MAX_REASON = 60

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function isOnboardingStep(value: unknown): value is OnboardingStep {
  return typeof value === "string" && (ONBOARDING_STEPS as readonly string[]).includes(value)
}

function cleanTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback
  const text = value.trim()
  if (!text || text.length > MAX_TIMESTAMP) return fallback
  return Number.isFinite(Date.parse(text)) ? text : fallback
}

function cleanReason(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!text) return null
  return /^[a-z0-9-]{1,60}$/.test(text) ? text : null
}

function cleanProviderId(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!text || text.length > MAX_PROVIDER_ID) return null
  return text
}

function serializeState(state: OnboardingState): string {
  // Whitelist-only construction guards against accidental secret/result fields.
  return JSON.stringify({
    version: state.version,
    status: state.status,
    step: state.step,
    skipped: { ai: Boolean(state.skipped.ai), dictionary: Boolean(state.skipped.dictionary) },
    providerId: state.providerId,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    completedAt: state.completedAt,
    completedReason: state.completedReason,
  })
}

/**
 * Parses and normalizes a stored onboarding state. Unknown keys (including any mistakenly
 * injected API keys, bridge tokens, or result text) are dropped by the whitelist above.
 */
function parseStoredValue(value: unknown, nowIso: string): OnboardingState {
  let raw = value
  for (let depth = 0; depth < 2 && typeof raw === "string"; depth += 1) {
    if (raw.length > MAX_STATE_BYTES) throw new OnboardingParseError("too-large", "向导状态数据过大。")
    try {
      raw = JSON.parse(raw)
    } catch {
      throw new OnboardingParseError("invalid-json", "向导状态 JSON 无法解析。")
    }
  }
  if (!isRecord(raw)) throw new OnboardingParseError("invalid-shape", "向导状态格式无效。")
  if (JSON.stringify(raw).length > MAX_STATE_BYTES) throw new OnboardingParseError("too-large", "向导状态数据过大。")
  if (raw.version !== ONBOARDING_VERSION) {
    throw new OnboardingParseError("unsupported-version", "向导状态版本无法识别。")
  }
  if (raw.status !== "in_progress" && raw.status !== "completed") {
    throw new OnboardingParseError("invalid-status", "向导状态标记无效。")
  }
  const startedFallback = nowIso
  const startedAt = cleanTimestamp(raw.startedAt, startedFallback)
  const updatedAt = cleanTimestamp(raw.updatedAt, startedAt)
  const skippedRaw = isRecord(raw.skipped) ? raw.skipped : {}
  const skipped: OnboardingSkipped = {
    ai: skippedRaw.ai === true,
    dictionary: skippedRaw.dictionary === true,
  }
  const providerId = cleanProviderId(raw.providerId)
  if (raw.status === "completed") {
    const completedAt = cleanTimestamp(raw.completedAt, updatedAt)
    const completedReason = cleanReason(raw.completedReason) ?? "completed"
    return {
      version: ONBOARDING_VERSION,
      status: "completed",
      step: "done",
      skipped,
      providerId,
      startedAt,
      updatedAt,
      completedAt,
      completedReason,
    }
  }
  // Illegal/unknown step in an in-progress state normalizes to the first screen.
  const step: OnboardingStep = isOnboardingStep(raw.step) ? raw.step : "welcome"
  return {
    version: ONBOARDING_VERSION,
    status: "in_progress",
    step,
    skipped,
    providerId,
    startedAt,
    updatedAt,
    completedAt: null,
    completedReason: null,
  }
}

function readRawSetting(db: DatabaseSync): { exists: boolean; rawText?: string; parsed?: unknown; parseError?: boolean } {
  try {
    const row = db.prepare("SELECT value_json FROM settings WHERE key = ?").get(ONBOARDING_SETTING_KEY) as
      | { value_json: string }
      | undefined
    if (!row) return { exists: false }
    const rawText = String(row.value_json ?? "")
    if (rawText.length > MAX_STATE_BYTES + 1024) return { exists: true, rawText, parseError: true }
    try {
      return { exists: true, rawText, parsed: JSON.parse(rawText) }
    } catch {
      return { exists: true, rawText, parseError: true }
    }
  } catch (error) {
    return { exists: true, parseError: true, rawText: error instanceof Error ? error.message : String(error) }
  }
}

export function readOnboardingStateFromDb(db: DatabaseSync, nowIso = new Date().toISOString()): OnboardingStateRead {
  const raw = readRawSetting(db)
  if (!raw.exists) return { exists: false, valid: false, state: null, reason: "missing" }
  if (raw.parseError) return { exists: true, valid: false, state: null, reason: "invalid-json" }
  try {
    const state = parseStoredValue(raw.parsed, nowIso)
    return { exists: true, valid: true, state }
  } catch (error) {
    if (error instanceof OnboardingParseError) {
      return { exists: true, valid: false, state: null, reason: error.reason }
    }
    return { exists: true, valid: false, state: null, reason: "invalid-state" }
  }
}

export async function readOnboardingState(database: LocalDatabase): Promise<OnboardingState | null> {
  return database.read((db) => {
    const read = readOnboardingStateFromDb(db)
    return read.valid ? read.state : null
  })
}

export function writeOnboardingStateOnDb(db: DatabaseSync, state: OnboardingState): void {
  setSetting(db, ONBOARDING_SETTING_KEY, state, state.updatedAt)
}

function countRows(db: DatabaseSync, table: string, where = ""): number {
  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}${where ? ` ${where}` : ""}`).get() as
      | { count: number | bigint }
      | undefined
    return Number(row?.count ?? 0)
  } catch {
    return 0
  }
}

export function inspectOnboardingSignals(db: DatabaseSync): OnboardingDataSignals {
  let goal = false
  try {
    goal = Boolean(readProfile(db).goal?.trim())
  } catch {
    goal = false
  }
  const storedDictionaryPath = getSetting<unknown>(db, "dictionaryPath")
  return {
    events: countRows(db, "events"),
    goal,
    providers: countRows(db, "ai_providers"),
    learningCards: countRows(db, "learning_cards"),
    learningDecks: countRows(db, "learning_decks"),
    // The settings table/added-dictionary rows are the only signals; logs, bridge tokens and
    // automatic daily caches (practice pool, etc.) are deliberately ignored.
    addedDictionaries: countRows(db, "dictionaries", "WHERE role = 'added'"),
    customDictionaryPath: typeof storedDictionaryPath === "string" && storedDictionaryPath.trim().length > 0,
  }
}

export function hasOnboardingDataSignal(signals: OnboardingDataSignals): boolean {
  return (
    signals.events > 0 ||
    signals.goal ||
    signals.providers > 0 ||
    signals.learningCards > 0 ||
    signals.learningDecks > 0 ||
    signals.addedDictionaries > 0 ||
    signals.customDictionaryPath
  )
}

export function createFreshOnboardingState(nowIso: string): OnboardingState {
  return {
    version: ONBOARDING_VERSION,
    status: "in_progress",
    step: "welcome",
    skipped: { ai: false, dictionary: false },
    providerId: null,
    startedAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
    completedReason: null,
  }
}

export function createCompletedOnboardingState(nowIso: string, reason: string): OnboardingState {
  return {
    version: ONBOARDING_VERSION,
    status: "completed",
    step: "done",
    skipped: { ai: false, dictionary: false },
    providerId: null,
    startedAt: nowIso,
    updatedAt: nowIso,
    completedAt: nowIso,
    completedReason: cleanReason(reason) ?? "completed",
  }
}

export interface ClassifyOnboardingOptions {
  dbExistedBeforeBoot: boolean
  legacyAvailable?: boolean
  now?: () => Date
  logger?: Logger
}

/**
 * Classifies the current installation and initializes onboardingState exactly once when it is
 * missing or damaged. Existing valid states are never overwritten.
 */
export function resolveOnboardingOnDb(db: DatabaseSync, options: ClassifyOnboardingOptions): OnboardingBootResult {
  const nowIso = (options.now ? options.now() : new Date()).toISOString()
  const legacyAvailable = Boolean(options.legacyAvailable)
  const existing = readOnboardingStateFromDb(db, nowIso)
  if (existing.exists && existing.valid && existing.state) {
    if (existing.state.status === "completed") {
      return {
        state: existing.state,
        classification: "completed",
        mode: "none",
        shouldShow: false,
      }
    }
    return {
      state: existing.state,
      classification: "in-progress",
      mode: "auto",
      shouldShow: true,
    }
  }

  const signals = inspectOnboardingSignals(db)
  const hasData = hasOnboardingDataSignal(signals)

  if (existing.exists && !existing.valid) {
    const fresh = !options.dbExistedBeforeBoot && !hasData && !legacyAvailable
    const state = fresh
      ? createFreshOnboardingState(nowIso)
      : createCompletedOnboardingState(nowIso, "repaired")
    writeOnboardingStateOnDb(db, state)
    options.logger?.warn("onboarding state repaired", {
      reason: existing.reason || "invalid",
      fresh,
      completedReason: state.completedReason,
    })
    return {
      state,
      classification: "repaired",
      mode: fresh ? "auto" : "none",
      shouldShow: fresh,
      repaired: true,
      repairReason: existing.reason || "invalid",
    }
  }

  let state: OnboardingState
  let classification: OnboardingClassification
  if (options.dbExistedBeforeBoot) {
    state = createCompletedOnboardingState(nowIso, "upgrade-existing")
    classification = "upgrade-existing"
  } else if (hasData) {
    state = createCompletedOnboardingState(nowIso, "existing-data")
    classification = "existing-data"
  } else if (legacyAvailable) {
    state = createCompletedOnboardingState(nowIso, "legacy-source")
    classification = "legacy-source"
  } else {
    state = createFreshOnboardingState(nowIso)
    classification = "new-install"
  }
  writeOnboardingStateOnDb(db, state)
  const isFresh = state.status === "in_progress"
  return {
    state,
    classification,
    mode: isFresh ? "auto" : "none",
    shouldShow: isFresh,
  }
}

export function classifyAndInitOnboarding(
  database: LocalDatabase,
  options: ClassifyOnboardingOptions,
): Promise<OnboardingBootResult> {
  return database.write((db) => resolveOnboardingOnDb(db, options))
}

export interface UpdateOnboardingResult {
  ok: boolean
  state?: OnboardingState
  unchanged?: boolean
  code?: string
  message?: string
}

export interface UpdateOnboardingPatch {
  step?: unknown
  skipped?: unknown
  providerId?: unknown
}

/** Whitelist-only patch application; never accepts/keys/tokens/results from the UI. */
export function applyOnboardingPatchOnDb(
  db: DatabaseSync,
  rawPatch: unknown,
  nowIso: string,
): UpdateOnboardingResult {
  if (!isRecord(rawPatch)) {
    return { ok: false, code: "INVALID_PATCH", message: "向导进度参数无效。" }
  }
  const current = readOnboardingStateFromDb(db, nowIso)
  if (!current.exists || !current.valid || !current.state) {
    return { ok: false, code: "NO_STATE", message: "向导状态不存在，请重启软件。" }
  }
  if (current.state.status === "completed") {
    return { ok: true, state: current.state, unchanged: true }
  }
  const state: OnboardingState = {
    ...current.state,
    skipped: { ...current.state.skipped },
  }
  if ("step" in rawPatch && rawPatch.step !== undefined) {
    if (!isOnboardingStep(rawPatch.step)) {
      return { ok: false, code: "INVALID_STEP", message: "向导步骤无效。" }
    }
    state.step = rawPatch.step
  }
  if ("skipped" in rawPatch && rawPatch.skipped !== undefined) {
    if (!isRecord(rawPatch.skipped)) {
      return { ok: false, code: "INVALID_SKIPPED", message: "向导跳过标记无效。" }
    }
    if (typeof rawPatch.skipped.ai === "boolean") state.skipped.ai = rawPatch.skipped.ai
    if (typeof rawPatch.skipped.dictionary === "boolean") state.skipped.dictionary = rawPatch.skipped.dictionary
  }
  if ("providerId" in rawPatch && rawPatch.providerId !== undefined) {
    if (rawPatch.providerId === null) {
      state.providerId = null
    } else if (typeof rawPatch.providerId === "string") {
      const id = cleanProviderId(rawPatch.providerId)
      if (!id) return { ok: false, code: "INVALID_PROVIDER", message: "供应商 ID 无效。" }
      state.providerId = id
    } else {
      return { ok: false, code: "INVALID_PROVIDER", message: "供应商 ID 无效。" }
    }
  }
  state.updatedAt = nowIso
  writeOnboardingStateOnDb(db, state)
  return { ok: true, state }
}

export async function updateOnboardingState(
  database: LocalDatabase,
  patch: unknown,
  now: () => Date = () => new Date(),
): Promise<UpdateOnboardingResult> {
  const nowIso = now().toISOString()
  return database.write((db) => applyOnboardingPatchOnDb(db, patch, nowIso))
}

export function applyCompleteOnDb(db: DatabaseSync, rawReason: unknown, nowIso: string): UpdateOnboardingResult & { alreadyCompleted?: boolean } {
  const current = readOnboardingStateFromDb(db, nowIso)
  if (current.exists && current.valid && current.state) {
    if (current.state.status === "completed") {
      return { ok: true, state: current.state, unchanged: true, alreadyCompleted: true }
    }
    const reason = cleanReason(rawReason) ?? "wizard"
    const state: OnboardingState = {
      ...current.state,
      status: "completed",
      step: "done",
      updatedAt: nowIso,
      completedAt: nowIso,
      completedReason: reason,
    }
    writeOnboardingStateOnDb(db, state)
    return { ok: true, state }
  }
  // Missing or damaged state when completion is explicitly requested: never leave the user stuck.
  const reason = cleanReason(rawReason) ?? "wizard"
  const state = createCompletedOnboardingState(nowIso, reason)
  writeOnboardingStateOnDb(db, state)
  return { ok: true, state }
}

export async function completeOnboarding(
  database: LocalDatabase,
  rawReason: unknown = "wizard",
  now: () => Date = () => new Date(),
): Promise<UpdateOnboardingResult & { alreadyCompleted?: boolean }> {
  const nowIso = now().toISOString()
  return database.write((db) => applyCompleteOnDb(db, rawReason, nowIso))
}

export { serializeState as serializeOnboardingState }

export type OnboardingTrialMode = "translate" | "explain"

export interface OnboardingTrialInput {
  text?: unknown
  mode?: unknown
}

export type OnboardingTrialResult =
  | {
      ok: true
      mode: OnboardingTrialMode
      source: "dictionary" | "ai"
      result: TranslationResult | ExplainResult
      ms: number
    }
  | {
      ok: false
      code: string
      message: string
      ms: number
    }

export interface OnboardingTrialDeps {
  database: LocalDatabase
  dictionary?: DictionaryLookup | null
  generate?: ((prompt: string) => Promise<string>) | null
  now?: () => Date
  logger?: Logger
}

function dictionaryPreview(hit: DictionaryHit, text: string, type: TranslationResult["type"], createdAt: string): TranslationResult {
  const summary = (hit.senses[0]?.definitions ?? []).slice(0, 3).join("；")
  const result: TranslationResult = {
    kind: "translation",
    text,
    type,
    headword: hit.headword,
    translation: summary || hit.headword,
    senses: hit.senses,
    examples: hit.examples.slice(0, 3),
    provider: "dictionary",
    source: hit.source,
    createdAt,
  }
  if (hit.sourceLabel) result.sourceLabel = hit.sourceLabel
  if (hit.phonetic) result.phonetic = hit.phonetic
  return result
}

const NEED_AI_OR_DICTIONARY_MESSAGE =
  "需要先配置 AI 服务或添加本地词典；也可以直接完成向导，稍后在设置中配置。"

function trialError(error: unknown, ms: number): OnboardingTrialResult {
  const record = error && typeof error === "object" ? (error as { code?: unknown; message?: unknown }) : {}
  const code = typeof record.code === "string" && record.code ? record.code.slice(0, 60) : "TRIAL_FAILED"
  const rawMessage =
    typeof record.message === "string" && record.message
      ? record.message
      : error instanceof Error
        ? error.message
        : "试用失败，请稍后重试。"
  const configCodes = new Set([
    "AI_NOT_CONFIGURED",
    "AI_KEY_MISSING",
    "AI_KEY_UNAVAILABLE",
    "AI_MISSING_KEY",
    "AI_NO_MODEL",
    "AI_MISSING_MODEL",
    "MISSING_KEY",
    "NO_MODEL",
    "MISSING_MODEL",
  ])
  if (configCodes.has(code)) {
    return { ok: false, code: "NEED_AI_OR_DICTIONARY", message: NEED_AI_OR_DICTIONARY_MESSAGE, ms }
  }
  const message = String(rawMessage || "试用失败，请稍后重试。").slice(0, 300)
  return { ok: false, code, message, ms }
}

/**
 * Read-only in-app trial for the onboarding wizard. It mirrors the production dictionary-first
 * flow but never appends a History event and never writes to the database.
 */
export async function runOnboardingTrial(
  deps: OnboardingTrialDeps,
  input: OnboardingTrialInput,
): Promise<OnboardingTrialResult> {
  const started = Date.now()
  const elapsed = () => Math.max(0, Date.now() - started)
  const modeRaw = input && typeof input === "object" ? input.mode : undefined
  const mode: OnboardingTrialMode | null = modeRaw === "translate" || modeRaw === "explain" ? modeRaw : null
  if (!mode) return { ok: false, code: "INVALID_MODE", message: "请选择翻译或讲解。", ms: elapsed() }

  const rawText = input && typeof input === "object" && typeof input.text === "string" ? input.text : ""
  const text = cleanText(rawText)
  if (!isValidSelection(text)) {
    return { ok: false, code: "INVALID_TEXT", message: "请输入 1–600 个字符的英文单词、短语或句子。", ms: elapsed() }
  }
  const type = classifyText(text)
  const createdAt = (deps.now ? deps.now() : new Date()).toISOString()

  if (mode === "translate" && deps.dictionary && (type === "word" || type === "phrase")) {
    let hit: DictionaryHit | undefined
    try {
      hit = deps.dictionary.lookup(text, type)
    } catch {
      hit = undefined
    }
    if (hit) {
      const result = dictionaryPreview(hit, text, type, createdAt)
      deps.logger?.info("onboarding trial ok", { mode, source: "dictionary", ms: elapsed() })
      return { ok: true, mode, source: "dictionary", result, ms: elapsed() }
    }
  }

  if (!deps.generate) {
    return { ok: false, code: "NEED_AI_OR_DICTIONARY", message: NEED_AI_OR_DICTIONARY_MESSAGE, ms: elapsed() }
  }

  let profileGoal = ""
  try {
    profileGoal = await deps.database.read((db) => readProfile(db).goal || "")
  } catch {
    profileGoal = ""
  }
  const goal = profileGoal.trim() || DEFAULT_GOAL
  const prompt =
    mode === "translate"
      ? buildTranslatePrompt({ text, type, goal })
      : buildExplainPrompt({ text, type, goal })

  let raw: string
  try {
    raw = await deps.generate(prompt)
  } catch (error) {
    return trialError(error, elapsed())
  }
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, code: "AI_EMPTY", message: "AI 返回了空内容，请重试。", ms: elapsed() }
  }
  try {
    if (mode === "translate") {
      const result = parseTranslation(raw, { text, type, createdAt })
      deps.logger?.info("onboarding trial ok", { mode, source: "ai", ms: elapsed() })
      return { ok: true, mode, source: "ai", result, ms: elapsed() }
    }
    const result: ExplainResult = {
      kind: "explain",
      text,
      markdown: cleanAiText(raw),
      provider: "ai",
      createdAt,
    }
    deps.logger?.info("onboarding trial ok", { mode, source: "ai", ms: elapsed() })
    return { ok: true, mode, source: "ai", result, ms: elapsed() }
  } catch (error) {
    return trialError(error, elapsed())
  }
}
