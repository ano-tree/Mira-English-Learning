import { randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"

import type { DictionaryHit, DictionaryLookup } from "../../../../packages/plugin/src/core/dictionary.ts"
import { normalizeLookupKey } from "../../../../packages/plugin/src/core/dictionary.ts"
import type { Example, HistoryEvent, Sense } from "../../../../packages/plugin/src/core/types.ts"
import type { LocalDatabase } from "./db.ts"
import { getHistorySnapshot, getSetting, readEvents, readProfile, setSetting } from "./repository.ts"

export type LearningRating = "again" | "hard" | "good" | "easy"
export type LearningSkill = "recognition" | "spelling"
export type LearningMode = "cards" | "practice"
export type LearningCardType = "word" | "phrase"

export const LEARNING_LIMITS = {
  newPerDay: 10,
  dailyCap: 100,
  practiceChoiceCap: 50,
  practiceSpellingCap: 50,
  phraseCap: 2,
  targetRetention: 0.9,
} as const

export const NO_HISTORY_MESSAGE =
  "No cards today — too busy for English lately? Look up a few words while reading, then come back."

export const FSRS_WEIGHTS = [
  0.4072, 1.1829, 3.1262, 15.4722, 7.2102, 0.5316, 1.0651, 0.0234, 1.616, 0.1544, 1.0824, 1.9813, 0.0953,
  0.2975, 2.2042, 0.2407, 2.9466, 0.5034, 0.6567,
] as const

const RATING_VALUE: Record<LearningRating, number> = { again: 1, hard: 2, good: 3, easy: 4 }
const DAY_MS = 86_400_000

export class LearningError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "LearningError"
    this.code = code
  }
}

export interface LearningSkillState {
  skill: LearningSkill
  state: string
  stability: number
  difficulty: number
  reps: number
  lapses: number
  dueAt: string
  lastReviewAt: string | null
  lastRating: string | null
  wrongWeight: number
  updatedAt: string
}

export interface LearningCard {
  id: string
  day: string
  word: string
  normalized: string
  type: LearningCardType
  ipaUk: string
  ipaUs: string
  source: string
  sourceLabel: string
  senses: Sense[]
  examples: Example[]
  origin: string
  createdAt: string
  skills: Partial<Record<LearningSkill, LearningSkillState>>
}

export interface LearningMistake {
  id: string
  cardId: string | null
  wordId: string
  word: string
  kind: "Choice" | "Spelling"
  yourAnswer: string
  correctAnswer: string
  createdAt: string
  updatedAt: string
  weight: number
}

export interface LearningPracticePlan {
  poolCardIds: string[]
  choiceCardIds: string[]
  spellingCardIds: string[]
}

export interface LearningState {
  today: string
  now: string
  cards: LearningCard[]
  mistakes: LearningMistake[]
  deckGeneratedToday: boolean
  historyWordCount: number
  reviewedToday: number
  practicePlan: LearningPracticePlan
  limits: typeof LEARNING_LIMITS
}

export interface LearningCandidate {
  text: string
  word: string
  normalized: string
  type: LearningCardType
  count: number
  lastAction: string
  hit: DictionaryHit
}

interface CardRow {
  id: string
  day: string
  word: string
  normalized: string
  type: string
  ipa_uk: string | null
  ipa_us: string | null
  source: string | null
  source_label: string | null
  senses_json: string
  examples_json: string
  origin: string
  created_at: string
}

interface SkillRow {
  card_id: string
  skill: string
  state: string
  stability: number | bigint
  difficulty: number | bigint
  reps: number | bigint
  lapses: number | bigint
  due_at: string
  last_review_at: string | null
  last_rating: string | null
  wrong_weight: number | bigint
  updated_at: string
}

interface MistakeRow {
  id: string
  card_id: string | null
  word_id: string
  word: string
  kind: string
  your_answer: string
  correct_answer: string
  created_at: string
  updated_at: string
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function localDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function startOfLocalDayIso(date: Date): string {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).toISOString()
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function parseSenses(raw: string): Sense[] {
  const value = parseJson<unknown>(raw, [])
  if (!Array.isArray(value)) return []
  const senses: Sense[] = []
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const sense = item as Record<string, unknown>
    const definitions = Array.isArray(sense.definitions)
      ? sense.definitions.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      : []
    if (definitions.length === 0) continue
    senses.push({ partOfSpeech: typeof sense.partOfSpeech === "string" ? sense.partOfSpeech : "释义", definitions })
  }
  return senses
}

function parseExamples(raw: string): Example[] {
  const value = parseJson<unknown>(raw, [])
  if (!Array.isArray(value)) return []
  const examples: Example[] = []
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const example = item as Record<string, unknown>
    if (typeof example.en !== "string" || !example.en.trim()) continue
    examples.push({ en: example.en.trim(), zh: typeof example.zh === "string" ? example.zh.trim() : "" })
  }
  return examples
}

// ---------- FSRS-4.5-style scheduler (default parameters, target retention 90%) ----------

function initialStability(rating: number): number {
  return Math.max(0.1, FSRS_WEIGHTS[rating - 1] ?? FSRS_WEIGHTS[0])
}

function initialDifficulty(rating: number): number {
  return clamp(FSRS_WEIGHTS[4] - (rating - 3) * FSRS_WEIGHTS[5], 1, 10)
}

function retrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0
  return Math.pow(1 + (19 / 81) * (Math.max(0, elapsedDays) / stability), -0.5)
}

function nextDifficulty(difficulty: number, rating: number): number {
  const delta = difficulty - FSRS_WEIGHTS[6] * (rating - 3)
  return clamp(FSRS_WEIGHTS[7] * initialDifficulty(4) + (1 - FSRS_WEIGHTS[7]) * delta, 1, 10)
}

function recallStability(difficulty: number, stability: number, r: number, rating: number): number {
  const hardPenalty = rating === 2 ? FSRS_WEIGHTS[15] : 1
  const easyBonus = rating === 4 ? FSRS_WEIGHTS[16] : 1
  return (
    stability *
    (1 +
      Math.exp(FSRS_WEIGHTS[8]) *
        (11 - difficulty) *
        Math.pow(stability, -FSRS_WEIGHTS[9]) *
        (Math.exp((1 - r) * FSRS_WEIGHTS[10]) - 1) *
        hardPenalty *
        easyBonus)
  )
}

function forgetStability(difficulty: number, stability: number, r: number): number {
  return (
    FSRS_WEIGHTS[11] *
    Math.pow(Math.max(1, difficulty), -FSRS_WEIGHTS[12]) *
    (Math.pow(stability + 1, FSRS_WEIGHTS[13]) - 1) *
    Math.exp((1 - r) * FSRS_WEIGHTS[14])
  )
}

export function createNewSkill(skill: LearningSkill, now: Date): LearningSkillState {
  const iso = now.toISOString()
  return {
    skill,
    state: "new",
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    dueAt: iso,
    lastReviewAt: null,
    lastRating: null,
    wrongWeight: 0,
    updatedAt: iso,
  }
}

export function scheduleSkillReview(current: LearningSkillState, rating: LearningRating, now: Date): LearningSkillState {
  const value = RATING_VALUE[rating]
  const nowIso = now.toISOString()
  const firstReview = current.reps === 0 || current.stability <= 0

  if (firstReview) {
    const stability = initialStability(value)
    const difficulty = initialDifficulty(value)
    let dueMs = now.getTime() + stability * DAY_MS
    if (rating === "again") dueMs = now.getTime() + 10 * 60_000
    else if (rating === "hard") dueMs = now.getTime() + DAY_MS
    return {
      ...current,
      state: rating === "again" ? "relearning" : "review",
      stability,
      difficulty,
      reps: current.reps + 1,
      lapses: current.lapses + (rating === "again" ? 1 : 0),
      dueAt: new Date(dueMs).toISOString(),
      lastReviewAt: nowIso,
      lastRating: rating,
      updatedAt: nowIso,
    }
  }

  const last = current.lastReviewAt ? Date.parse(current.lastReviewAt) : now.getTime()
  const elapsedDays = Math.max(0, (now.getTime() - last) / DAY_MS)
  const r = retrievability(elapsedDays, current.stability)
  const oldDifficulty = current.difficulty > 0 ? current.difficulty : initialDifficulty(value)
  const difficulty = nextDifficulty(oldDifficulty, value)
  let stability = recallStability(difficulty, current.stability, r, value)
  let dueMs: number
  if (rating === "again") {
    stability = forgetStability(oldDifficulty, current.stability, r)
    dueMs = now.getTime() + 10 * 60_000
  } else {
    let days = stability
    if (current.wrongWeight > 0) {
      days = Math.max(0.5, days / (1 + 0.35 * Math.min(current.wrongWeight, 4)))
    }
    dueMs = now.getTime() + days * DAY_MS
  }
  stability = clamp(stability, 0.1, 3650)
  return {
    ...current,
    state: rating === "again" ? "relearning" : "review",
    stability,
    difficulty,
    reps: current.reps + 1,
    lapses: current.lapses + (rating === "again" ? 1 : 0),
    dueAt: new Date(dueMs).toISOString(),
    lastReviewAt: nowIso,
    lastRating: rating,
    updatedAt: nowIso,
  }
}

// ---------- DB row mapping ----------

function rowToSkill(row: SkillRow): LearningSkillState {
  return {
    skill: row.skill === "spelling" ? "spelling" : "recognition",
    state: row.state,
    stability: Number(row.stability ?? 0),
    difficulty: Number(row.difficulty ?? 0),
    reps: Number(row.reps ?? 0),
    lapses: Number(row.lapses ?? 0),
    dueAt: row.due_at,
    lastReviewAt: row.last_review_at,
    lastRating: row.last_rating,
    wrongWeight: Number(row.wrong_weight ?? 0),
    updatedAt: row.updated_at,
  }
}

function readCardsFromDb(db: DatabaseSync): LearningCard[] {
  const cardRows = db.prepare("SELECT * FROM learning_cards ORDER BY created_at ASC, rowid ASC").all() as unknown as CardRow[]
  const skillRows = db.prepare("SELECT * FROM learning_skills").all() as unknown as SkillRow[]
  const byCard = new Map<string, Partial<Record<LearningSkill, LearningSkillState>>>()
  for (const row of skillRows) {
    const skill = row.skill === "spelling" ? "spelling" : "recognition"
    const bucket = byCard.get(row.card_id) || {}
    bucket[skill] = rowToSkill(row)
    byCard.set(row.card_id, bucket)
  }
  return cardRows.map((row) => ({
    id: row.id,
    day: row.day,
    word: row.word,
    normalized: row.normalized,
    type: row.type === "phrase" ? "phrase" : "word",
    ipaUk: row.ipa_uk || "",
    ipaUs: row.ipa_us || "",
    source: row.source || "",
    sourceLabel: row.source_label || "",
    senses: parseSenses(row.senses_json),
    examples: parseExamples(row.examples_json),
    origin: row.origin || "ai",
    createdAt: row.created_at,
    skills: byCard.get(row.id) || {},
  }))
}

const PRACTICE_POOL_SETTING_KEY = "learningPracticePool"

interface PracticePoolCache {
  day: string
  reviewCardIds: string[]
}

function isSkillActive(skill: LearningSkillState | undefined): skill is LearningSkillState {
  return Boolean(skill && skill.state !== "mastered")
}

function skillIsDue(skill: LearningSkillState, nowMs: number): boolean {
  if (skill.state === "new") return true
  const due = Date.parse(skill.dueAt)
  return Number.isNaN(due) ? true : due <= nowMs
}

/**
 * Builds the daily Practice plan:
 * - pool: today's new cards + old cards cached as due/mistaken when the day's pool was first computed
 * - every pool card gets a choice question (Recognition) and, when it has an active spelling skill,
 *   a spelling question (Spelling)
 * - order within each phase: highest wrong weight first, then earliest due, then creation order
 * - fixed phase order: all choice questions, then all spelling questions
 * - caps: 50 choice + 50 spelling (= 100 base questions per day)
 */
export function buildPracticePlan(
  cards: LearningCard[],
  reviewCardIds: string[],
  day: string,
  nowMs: number,
): LearningPracticePlan {
  const reviewSet = new Set(Array.isArray(reviewCardIds) ? reviewCardIds : [])
  const pool = cards
    .filter((card) => card.day === day || reviewSet.has(card.id))
    .filter((card) => isSkillActive(card.skills?.recognition) || isSkillActive(card.skills?.spelling))
    .map((card) => {
      const active = [card.skills?.recognition, card.skills?.spelling].filter(isSkillActive)
      const weight = Math.max(0, ...active.map((skill) => Number(skill.wrongWeight || 0)))
      const dueTimes = active.map((skill) => {
        if (skill.state === "new") return 0
        const due = Date.parse(skill.dueAt)
        return Number.isNaN(due) ? 0 : due
      })
      return { card, weight, dueMs: Math.min(...dueTimes) }
    })
    .sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight
      if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs
      const created = String(a.card.createdAt || "").localeCompare(String(b.card.createdAt || ""))
      if (created) return created
      return String(a.card.id).localeCompare(String(b.card.id))
    })
  const poolCards = pool.map((item) => item.card)
  return {
    poolCardIds: poolCards.map((card) => card.id),
    choiceCardIds: poolCards
      .filter((card) => isSkillActive(card.skills?.recognition))
      .slice(0, LEARNING_LIMITS.practiceChoiceCap)
      .map((card) => card.id),
    spellingCardIds: poolCards
      .filter((card) => isSkillActive(card.skills?.spelling))
      .slice(0, LEARNING_LIMITS.practiceSpellingCap)
      .map((card) => card.id),
  }
}

function selectReviewPoolCardIds(cards: LearningCard[], day: string, nowMs: number): string[] {
  return cards
    .filter((card) => {
      if (card.day === day) return false
      const active = [card.skills?.recognition, card.skills?.spelling].filter(isSkillActive)
      if (active.length === 0) return false
      return active.some((skill) => skillIsDue(skill, nowMs) || Number(skill.wrongWeight || 0) > 0)
    })
    .map((card) => card.id)
}

/**
 * Pins "today's review words" the first time Learning is opened each day, so rating a review
 * card in Cards (which moves its Recognition due date) cannot remove it from today's Practice pool.
 */
async function ensurePracticePool(database: LocalDatabase, day: string, current: Date): Promise<void> {
  const cached = await database.read((db) => getSetting<PracticePoolCache>(db, PRACTICE_POOL_SETTING_KEY))
  if (cached && cached.day === day && Array.isArray(cached.reviewCardIds)) return
  await database.write((db) => {
    const existing = getSetting<PracticePoolCache>(db, PRACTICE_POOL_SETTING_KEY)
    if (existing && existing.day === day && Array.isArray(existing.reviewCardIds)) return
    const cards = readCardsFromDb(db)
    const reviewCardIds = selectReviewPoolCardIds(cards, day, current.getTime())
    setSetting(db, PRACTICE_POOL_SETTING_KEY, { day, reviewCardIds }, current.toISOString())
  })
}

export async function getLearningState(database: LocalDatabase, now: () => Date = () => new Date()): Promise<LearningState> {
  const current = now()
  const day = localDay(current)
  await ensurePracticePool(database, day, current)
  return database.read((db) => {
    const cards = readCardsFromDb(db)
    const cardMap = new Map(cards.map((card) => [card.id, card]))
    const mistakeRows = db
      .prepare(
        "SELECT id, card_id, word_id, word, kind, your_answer, correct_answer, created_at, updated_at FROM learning_mistakes ORDER BY updated_at DESC, rowid DESC",
      )
      .all() as unknown as MistakeRow[]
    const mistakes: LearningMistake[] = mistakeRows.map((row) => {
      const kind: "Choice" | "Spelling" = row.kind === "Spelling" ? "Spelling" : "Choice"
      const card = row.card_id ? cardMap.get(row.card_id) : undefined
      const skill = kind === "Choice" ? "recognition" : "spelling"
      return {
        id: row.id,
        cardId: row.card_id,
        wordId: row.word_id,
        word: row.word,
        kind,
        yourAnswer: row.your_answer,
        correctAnswer: row.correct_answer,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        weight: card?.skills[skill]?.wrongWeight ?? 0,
      }
    })
    const deck = db.prepare("SELECT id FROM learning_decks WHERE day = ? LIMIT 1").get(day)
    const snapshot = getHistorySnapshot(db)
    const historyWordCount = snapshot.items.filter((item) => item.type === "word" || item.type === "phrase").length
    const reviewedRow = db
      .prepare("SELECT COUNT(*) AS count FROM learning_review_logs WHERE created_at >= ?")
      .get(startOfLocalDayIso(current)) as { count: number | bigint }
    const poolCache = getSetting<PracticePoolCache>(db, PRACTICE_POOL_SETTING_KEY)
    const reviewCardIds = poolCache && poolCache.day === day && Array.isArray(poolCache.reviewCardIds) ? poolCache.reviewCardIds : []
    const practicePlan = buildPracticePlan(cards, reviewCardIds, day, current.getTime())
    return {
      today: day,
      now: current.toISOString(),
      cards,
      mistakes,
      deckGeneratedToday: Boolean(deck),
      historyWordCount,
      reviewedToday: Number(reviewedRow?.count ?? 0),
      practicePlan,
      limits: LEARNING_LIMITS,
    }
  })
}

// ---------- daily generation ----------

export interface CandidateCollection {
  historyWordCount: number
  candidates: LearningCandidate[]
}

function learningSourceLabel(hit: DictionaryHit): string {
  if (hit.source === "oald") return "Oxford Advanced Learner's"
  if (hit.source === "merriam") return "Merriam-Webster's"
  return hit.sourceLabel || "Dictionary"
}

export async function collectLearningCandidates(
  database: LocalDatabase,
  dictionary: DictionaryLookup,
): Promise<CandidateCollection> {
  const { snapshot, existing } = await database.read((db) => ({
    snapshot: getHistorySnapshot(db),
    existing: new Set(
      (db.prepare("SELECT normalized FROM learning_cards").all() as Array<{ normalized: string }>).map((row) =>
        String(row.normalized),
      ),
    ),
  }))
  const wordItems = snapshot.items
    .filter((item) => item.type === "word" || item.type === "phrase")
    .sort((a, b) => b.count - a.count || String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")))
  const candidates: LearningCandidate[] = []
  const seen = new Set<string>()
  for (const item of wordItems) {
    if (candidates.length >= 100) break
    let hit: DictionaryHit | undefined
    try {
      hit = dictionary.lookup(item.text, item.type)
    } catch {
      hit = undefined
    }
    if (!hit) continue
    const word = String(hit.headword || item.text || "").trim()
    if (!word) continue
    const normalized = normalizeLookupKey(word)
    if (!normalized || existing.has(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    const type: LearningCardType = item.type === "phrase" || /\s/.test(word) ? "phrase" : "word"
    candidates.push({
      text: item.text,
      word,
      normalized,
      type,
      count: item.count,
      lastAction: item.lastAction || "translate",
      hit,
    })
  }
  return { historyWordCount: wordItems.length, candidates }
}

export function buildLearningPrompt(candidates: LearningCandidate[], goal: string, day: string): string {
  const list = candidates
    .slice(0, 100)
    .map(
      (item, index) =>
        `${index + 1}. "${item.text}" | ${item.type} | looked up ${item.count} time${item.count === 1 ? "" : "s"} | last ${item.lastAction}`,
    )
    .join("\n")
  return [
    "You are choosing vocabulary flashcards for a Chinese-speaking English learner from their own reading history.",
    `Learner goal: ${goal.trim() || "(not set)"}`,
    `Date: ${day}`,
    "Choose up to 10 entries ONLY from the CANDIDATE LIST below.",
    "Prefer useful words/phrases that fit the goal, are worth reviewing, and cover a helpful mix of difficulty. Do not invent words outside the list.",
    "At most 2 phrases, and keep phrases rare (no more than 20% of selected cards). If fewer than 10 good candidates exist, choose fewer.",
    'Return ONLY strict JSON, no markdown: {"cards":[{"text":"exact candidate text","type":"word"}]}',
    "CANDIDATES:",
    list,
  ].join("\n")
}

export function parseSelectedCandidates(raw: string, candidates: LearningCandidate[]): LearningCandidate[] {
  let text = String(raw ?? "").trim()
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const objectStart = text.indexOf("{")
    const objectEnd = text.lastIndexOf("}")
    const arrayStart = text.indexOf("[")
    const arrayEnd = text.lastIndexOf("]")
    const slice =
      objectStart >= 0 && objectEnd > objectStart
        ? text.slice(objectStart, objectEnd + 1)
        : arrayStart >= 0 && arrayEnd > arrayStart
          ? text.slice(arrayStart, arrayEnd + 1)
          : ""
    try {
      parsed = slice ? JSON.parse(slice) : null
    } catch {
      parsed = null
    }
  }
  let rawCards: unknown = null
  if (Array.isArray(parsed)) rawCards = parsed
  else if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>
    rawCards = Array.isArray(record.cards) ? record.cards : Array.isArray(record.words) ? record.words : null
  }
  if (!Array.isArray(rawCards)) {
    throw new LearningError("INVALID_AI_RESPONSE", "AI returned an invalid card list. Try again.")
  }
  const lookup = new Map<string, LearningCandidate>()
  for (const candidate of candidates) {
    lookup.set(normalizeLookupKey(candidate.text), candidate)
    lookup.set(candidate.normalized, candidate)
    lookup.set(normalizeLookupKey(candidate.word), candidate)
  }
  const selected: LearningCandidate[] = []
  const seen = new Set<string>()
  for (const entry of rawCards) {
    let requested = ""
    if (typeof entry === "string") requested = entry
    else if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>
      requested = typeof record.text === "string" ? record.text : typeof record.word === "string" ? record.word : ""
    }
    const key = normalizeLookupKey(requested)
    const match = key ? lookup.get(key) : undefined
    if (!match || seen.has(match.normalized)) continue
    seen.add(match.normalized)
    selected.push(match)
    if (selected.length >= LEARNING_LIMITS.newPerDay) break
  }
  if (selected.length === 0) {
    throw new LearningError("INVALID_AI_RESPONSE", "AI returned no valid cards from History. Try again.")
  }
  const allowedPhrases = Math.min(
    LEARNING_LIMITS.phraseCap,
    Math.max(1, Math.floor(selected.length * 0.2)),
  )
  let phrases = 0
  const filtered = selected.filter((candidate) => {
    if (candidate.type !== "phrase") return true
    if (phrases >= allowedPhrases) return false
    phrases += 1
    return true
  })
  if (filtered.length === 0) {
    throw new LearningError("INVALID_AI_RESPONSE", "AI returned no usable words. Try again.")
  }
  return filtered
}

export interface GenerateLearningResult {
  state: LearningState
  added: number
  alreadyGenerated: boolean
}

export async function generateDailyCards(
  database: LocalDatabase,
  dictionary: DictionaryLookup,
  generate: (prompt: string) => Promise<string>,
  now: () => Date = () => new Date(),
): Promise<GenerateLearningResult> {
  const current = now()
  const day = localDay(current)
  const existingDeck = await database.read(
    (db) => db.prepare("SELECT id FROM learning_decks WHERE day = ? LIMIT 1").get(day) as { id?: string } | undefined,
  )
  if (existingDeck) {
    return { state: await getLearningState(database, now), added: 0, alreadyGenerated: true }
  }
  const collection = await collectLearningCandidates(database, dictionary)
  if (collection.historyWordCount === 0) throw new LearningError("NO_HISTORY", NO_HISTORY_MESSAGE)
  if (collection.candidates.length === 0) {
    throw new LearningError("NO_NEW_WORDS", "No new words from History to learn today.")
  }
  const goal = await database.read((db) => readProfile(db).goal || "")
  const prompt = buildLearningPrompt(collection.candidates, goal, day)
  const raw = await generate(prompt)
  const selected = parseSelectedCandidates(raw, collection.candidates)
  const nowIso = current.toISOString()
  const cardsToInsert = selected.map((candidate) => {
    const hit = candidate.hit
    const id = `card-${randomUUID()}`
    const canSpell = candidate.type === "word" && /^[a-zA-Z]+$/.test(candidate.word)
    return {
      id,
      day,
      word: candidate.word,
      normalized: candidate.normalized,
      type: candidate.type,
      ipaUk: hit.phonetic?.uk || "",
      ipaUs: hit.phonetic?.us || "",
      source: String(hit.source || ""),
      sourceLabel: learningSourceLabel(hit),
      senses: hit.senses || [],
      examples: (hit.examples || []).slice(0, 4),
      canSpell,
    }
  })
  const added = await database.write((db) => {
    const raced = db.prepare("SELECT id FROM learning_decks WHERE day = ? LIMIT 1").get(day)
    if (raced) return 0
    const insertCard = db.prepare(
      `INSERT OR IGNORE INTO learning_cards
        (id, day, word, normalized, type, ipa_uk, ipa_us, source, source_label, senses_json, examples_json, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?)`,
    )
    const insertSkill = db.prepare(
      `INSERT INTO learning_skills
        (card_id, skill, state, stability, difficulty, reps, lapses, due_at, last_review_at, last_rating, wrong_weight, updated_at)
       VALUES (?, ?, 'new', 0, 0, 0, 0, ?, NULL, NULL, 0, ?)`,
    )
    let count = 0
    const insertedIds: string[] = []
    for (const card of cardsToInsert) {
      const result = insertCard.run(
        card.id,
        card.day,
        card.word,
        card.normalized,
        card.type,
        card.ipaUk || null,
        card.ipaUs || null,
        card.source || null,
        card.sourceLabel || null,
        JSON.stringify(card.senses),
        JSON.stringify(card.examples),
        nowIso,
        nowIso,
      )
      if (Number(result.changes) === 0) continue
      count += 1
      insertedIds.push(card.id)
      insertSkill.run(card.id, "recognition", nowIso, nowIso)
      if (card.canSpell) insertSkill.run(card.id, "spelling", nowIso, nowIso)
    }
    db.prepare(
      "INSERT INTO learning_decks (id, day, goal_snapshot, provider_id, model_id, cards_json, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)",
    ).run(`deck-${randomUUID()}`, day, goal, JSON.stringify(insertedIds), nowIso)
    return count
  })
  return { state: await getLearningState(database, now), added, alreadyGenerated: false }
}

// ---------- manual cards from History (A1) ----------

export interface ManualCardResult {
  created: Array<{ id: string; word: string }>
  existing: Array<{ id: string; word: string }>
  needsTranslation: string[]
  skipped: string[]
}

function fallbackSenses(raw: unknown, translation: unknown): Sense[] {
  const senses: Sense[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue
      const sense = entry as { partOfSpeech?: unknown; definitions?: unknown }
      const definitions = Array.isArray(sense.definitions)
        ? sense.definitions
            .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
            .map((value) => value.trim())
        : []
      if (definitions.length === 0) continue
      senses.push({
        partOfSpeech: typeof sense.partOfSpeech === "string" ? sense.partOfSpeech.trim() : "",
        definitions,
      })
    }
  }
  if (senses.length === 0 && typeof translation === "string" && translation.trim()) {
    senses.push({ partOfSpeech: "", definitions: [translation.trim()] })
  }
  return senses
}

function fallbackExamples(raw: unknown): Example[] {
  if (!Array.isArray(raw)) return []
  const examples: Example[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const example = entry as { en?: unknown; zh?: unknown }
    const en = typeof example.en === "string" ? example.en.trim() : ""
    if (!en) continue
    examples.push({ en, zh: typeof example.zh === "string" ? example.zh.trim() : "" })
  }
  return examples
}

/**
 * When the local dictionary has no entry for a History word/phrase, reuse the meaning that was
 * already saved in its latest AI translation event plus the saved reading context.
 */
function fallbackFromHistory(
  itemKey: string,
  itemText: string,
  events: HistoryEvent[],
): { word: string; ipaUk: string; ipaUs: string; senses: Sense[]; examples: Example[] } | undefined {
  let chosen:
    | {
        createdAt: string
        word: string
        phonetic: { uk?: unknown; us?: unknown }
        senses: Sense[]
        examples: Example[]
        contextSentence: string
      }
    | undefined
  let latestContext = ""
  let latestContextAt = ""
  for (const event of events) {
    if (event.normalized !== itemKey) continue
    const sentence = event.context?.sentence
    if (typeof sentence === "string" && sentence.trim() && (!latestContextAt || event.createdAt >= latestContextAt)) {
      latestContextAt = event.createdAt
      latestContext = sentence.trim()
    }
    if (event.action !== "translate" || event.result.kind !== "translation") continue
    const result = event.result
    const senses = fallbackSenses(result.senses, result.translation)
    if (senses.length === 0) continue
    if (chosen && event.createdAt < chosen.createdAt) continue
    const word = String(result.headword || itemText || "").trim() || itemText
    const eventSentence = typeof event.context?.sentence === "string" ? event.context.sentence.trim() : ""
    const examples = fallbackExamples(result.examples)
    chosen = {
      createdAt: event.createdAt,
      word,
      phonetic: result.phonetic && typeof result.phonetic === "object" ? result.phonetic : {},
      senses,
      examples,
      contextSentence: eventSentence,
    }
  }
  if (!chosen) return undefined
  const examples = chosen.examples.slice(0, 4)
  const contextSentence = chosen.contextSentence || latestContext
  if (contextSentence && !examples.some((example) => example.en === contextSentence)) {
    examples.push({ en: contextSentence, zh: "" })
  }
  return {
    word: chosen.word,
    ipaUk: typeof chosen.phonetic.uk === "string" ? chosen.phonetic.uk : "",
    ipaUs: typeof chosen.phonetic.us === "string" ? chosen.phonetic.us : "",
    senses: chosen.senses,
    examples: examples.slice(0, 4),
  }
}

/**
 * Creates learning cards from selected History word/phrase entries without calling AI. Cards use
 * real local dictionary snapshots (IPA / senses / examples / source label); when the dictionary
 * misses, the latest AI translation already saved in History is used as the snapshot. Cards are
 * tagged origin=manual and never overwrite or duplicate an existing card for the same normalized
 * word/phrase.
 */
export async function createManualCards(
  database: LocalDatabase,
  dictionary: DictionaryLookup,
  rawKeys: unknown,
  now: () => Date = () => new Date(),
): Promise<ManualCardResult> {
  const keys = [
    ...new Set(
      (Array.isArray(rawKeys) ? rawKeys : [])
        .filter((key): key is string => typeof key === "string" && key.trim().length > 0)
        .map((key) => key.trim())
        .slice(0, 100),
    ),
  ]
  const result: ManualCardResult = { created: [], existing: [], needsTranslation: [], skipped: [] }
  if (keys.length === 0) return result
  const current = now()
  const day = localDay(current)
  const nowIso = current.toISOString()
  const { snapshot, rows, events } = await database.read((db) => ({
    snapshot: getHistorySnapshot(db),
    rows: db.prepare("SELECT id, word, normalized FROM learning_cards").all() as Array<{
      id: string
      word: string
      normalized: string
    }>,
    events: readEvents(db),
  }))
  const itemByKey = new Map(snapshot.items.map((item) => [item.key, item]))
  const existingByNormalized = new Map(
    rows.map((row) => [String(row.normalized), { id: String(row.id), word: String(row.word) }]),
  )
  interface PlannedManualCard {
    id: string
    word: string
    normalized: string
    type: LearningCardType
    ipaUk: string
    ipaUs: string
    source: string
    sourceLabel: string
    senses: Sense[]
    examples: Example[]
    canSpell: boolean
  }
  const planned: PlannedManualCard[] = []
  for (const key of keys) {
    const item = itemByKey.get(key)
    if (!item) {
      result.skipped.push(key)
      continue
    }
    if (item.type !== "word" && item.type !== "phrase") {
      result.skipped.push(item.text)
      continue
    }
    const exactExisting = existingByNormalized.get(item.key)
    if (exactExisting) {
      result.existing.push(exactExisting)
      continue
    }
    let hit: DictionaryHit | undefined
    try {
      hit = dictionary.lookup(item.text, item.type)
    } catch {
      hit = undefined
    }
    const hitUsable = Boolean(hit && Array.isArray(hit.senses) && hit.senses.length > 0)
    let word = ""
    let ipaUk = ""
    let ipaUs = ""
    let source = ""
    let sourceLabel = ""
    let senses: Sense[] = []
    let examples: Example[] = []
    if (hitUsable && hit) {
      word = String(hit.headword || item.text || "").trim()
      ipaUk = hit.phonetic?.uk || ""
      ipaUs = hit.phonetic?.us || ""
      source = String(hit.source || "")
      sourceLabel = learningSourceLabel(hit)
      senses = hit.senses || []
      examples = (hit.examples || []).slice(0, 4)
    } else {
      const fallback = fallbackFromHistory(item.key, item.text, events)
      if (!fallback) {
        result.needsTranslation.push(item.text)
        continue
      }
      word = fallback.word
      ipaUk = fallback.ipaUk
      ipaUs = fallback.ipaUs
      source = "history-ai"
      sourceLabel = "AI 翻译（History）"
      senses = fallback.senses
      examples = fallback.examples
    }
    const normalized = normalizeLookupKey(word)
    if (!word || !normalized) {
      result.needsTranslation.push(item.text)
      continue
    }
    const cardType: LearningCardType = item.type === "phrase" || /\s/.test(word) ? "phrase" : "word"
    const canonicalExisting = existingByNormalized.get(normalized)
    if (canonicalExisting) {
      result.existing.push(canonicalExisting)
      continue
    }
    const card: PlannedManualCard = {
      id: `card-${randomUUID()}`,
      word,
      normalized,
      type: cardType,
      ipaUk,
      ipaUs,
      source,
      sourceLabel,
      senses,
      examples,
      canSpell: cardType === "word" && /^[a-zA-Z]+$/.test(word),
    }
    planned.push(card)
    existingByNormalized.set(normalized, { id: card.id, word: card.word })
    existingByNormalized.set(item.key, { id: card.id, word: card.word })
  }
  if (planned.length > 0) {
    await database.write((db) => {
      const insertCard = db.prepare(
        `INSERT OR IGNORE INTO learning_cards
          (id, day, word, normalized, type, ipa_uk, ipa_us, source, source_label, senses_json, examples_json, origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      )
      const insertSkill = db.prepare(
        `INSERT INTO learning_skills
          (card_id, skill, state, stability, difficulty, reps, lapses, due_at, last_review_at, last_rating, wrong_weight, updated_at)
         VALUES (?, ?, 'new', 0, 0, 0, 0, ?, NULL, NULL, 0, ?)`,
      )
      for (const card of planned) {
        const inserted = insertCard.run(
          card.id,
          day,
          card.word,
          card.normalized,
          card.type,
          card.ipaUk || null,
          card.ipaUs || null,
          card.source || null,
          card.sourceLabel || null,
          JSON.stringify(card.senses),
          JSON.stringify(card.examples),
          nowIso,
          nowIso,
        )
        if (Number(inserted.changes) === 0) {
          const winner = db
            .prepare("SELECT id, word FROM learning_cards WHERE normalized = ? LIMIT 1")
            .get(card.normalized) as { id: string; word: string } | undefined
          if (winner) result.existing.push({ id: String(winner.id), word: String(winner.word) })
          else result.skipped.push(card.word)
          continue
        }
        insertSkill.run(card.id, "recognition", nowIso, nowIso)
        if (card.canSpell) insertSkill.run(card.id, "spelling", nowIso, nowIso)
        result.created.push({ id: card.id, word: card.word })
      }
    })
  }
  return result
}

// ---------- review / mistakes ----------

export interface ReviewInput {
  cardId?: unknown
  skill?: unknown
  rating?: unknown
  mode?: unknown
  correct?: unknown
  questionKind?: unknown
  yourAnswer?: unknown
  correctAnswer?: unknown
  elapsedMs?: unknown
}

export async function recordLearningReview(
  database: LocalDatabase,
  input: ReviewInput,
  now: () => Date = () => new Date(),
): Promise<LearningState> {
  if (!input || typeof input !== "object") throw new LearningError("INVALID_INPUT", "Invalid review.")
  const cardId = typeof input.cardId === "string" ? input.cardId : ""
  const skill: LearningSkill | null = input.skill === "recognition" || input.skill === "spelling" ? input.skill : null
  const mode: LearningMode | null = input.mode === "cards" || input.mode === "practice" ? input.mode : null
  const rawRating: LearningRating | null =
    input.rating === "again" || input.rating === "hard" || input.rating === "good" || input.rating === "easy"
      ? input.rating
      : null
  if (!cardId || !skill || !mode || !rawRating) throw new LearningError("INVALID_INPUT", "Invalid review.")
  const rating: LearningRating = mode === "practice" && input.correct === false ? "again" : rawRating
  const current = now()
  const nowIso = current.toISOString()
  await database.write((db) => {
    const card = db.prepare("SELECT id, word FROM learning_cards WHERE id = ?").get(cardId) as
      | { id: string; word: string }
      | undefined
    if (!card) throw new LearningError("NOT_FOUND", "Card not found.")
    const skillRow = db
      .prepare("SELECT * FROM learning_skills WHERE card_id = ? AND skill = ? LIMIT 1")
      .get(cardId, skill) as unknown as SkillRow | undefined
    if (!skillRow) throw new LearningError("SKILL_NOT_FOUND", "This card has no spelling review.")
    const currentSkill = rowToSkill(skillRow)
    const scheduled = scheduleSkillReview(currentSkill, rating, current)
    let weight = currentSkill.wrongWeight
    if (mode === "practice" && rating === "again") weight = Math.min(6, weight + 1)
    else if (rating !== "again") weight = Math.max(0, Math.round((weight - 0.5) * 100) / 100)
    const nextSkill: LearningSkillState = { ...scheduled, wrongWeight: weight }
    db.prepare(
      `UPDATE learning_skills SET state = ?, stability = ?, difficulty = ?, reps = ?, lapses = ?, due_at = ?,
        last_review_at = ?, last_rating = ?, wrong_weight = ?, updated_at = ? WHERE card_id = ? AND skill = ?`,
    ).run(
      nextSkill.state,
      nextSkill.stability,
      nextSkill.difficulty,
      nextSkill.reps,
      nextSkill.lapses,
      nextSkill.dueAt,
      nextSkill.lastReviewAt,
      nextSkill.lastRating,
      nextSkill.wrongWeight,
      nextSkill.updatedAt,
      cardId,
      skill,
    )
    const elapsed = Number(input.elapsedMs)
    const questionKindRaw = typeof input.questionKind === "string" ? input.questionKind : skill === "spelling" ? "Spelling" : "Choice"
    const questionKind = questionKindRaw === "Spelling" ? "Spelling" : "Choice"
    db.prepare(
      `INSERT INTO learning_review_logs (id, card_id, skill, rating, mode, correct, question_kind, elapsed_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `review-${randomUUID()}`,
      cardId,
      skill,
      rating,
      mode,
      rating === "again" ? 0 : 1,
      questionKind,
      Number.isFinite(elapsed) && elapsed >= 0 ? Math.round(Math.min(elapsed, 600_000)) : null,
      nowIso,
    )
    if (mode === "practice" && rating === "again") {
      const yourAnswer = String(input.yourAnswer ?? "").trim().slice(0, 300) || "(blank)"
      const correctAnswer = String(input.correctAnswer ?? "").trim().slice(0, 300) || card.word
      const mistakeKind: "Choice" | "Spelling" = questionKind
      db.prepare(
        `INSERT INTO learning_mistakes (id, card_id, word_id, word, kind, your_answer, correct_answer, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(word_id, kind) DO UPDATE SET
           card_id = excluded.card_id, word = excluded.word, your_answer = excluded.your_answer,
           correct_answer = excluded.correct_answer, updated_at = excluded.updated_at`,
      ).run(
        `mistake-${randomUUID()}`,
        cardId,
        cardId,
        card.word,
        mistakeKind,
        yourAnswer,
        correctAnswer,
        nowIso,
        nowIso,
      )
    }
  })
  return getLearningState(database, now)
}

export async function markCardTooEasy(
  database: LocalDatabase,
  cardId: unknown,
  now: () => Date = () => new Date(),
): Promise<LearningState> {
  if (typeof cardId !== "string" || !cardId) throw new LearningError("INVALID_INPUT", "Invalid card.")
  const nowIso = now().toISOString()
  await database.write((db) => {
    const card = db.prepare("SELECT id FROM learning_cards WHERE id = ? LIMIT 1").get(cardId)
    if (!card) throw new LearningError("NOT_FOUND", "Card not found.")
    db.prepare(
      "UPDATE learning_skills SET state = 'mastered', wrong_weight = 0, due_at = ?, updated_at = ? WHERE card_id = ?",
    ).run(nowIso, nowIso, cardId)
  })
  return getLearningState(database, now)
}

export async function markMistakeMastered(
  database: LocalDatabase,
  id: unknown,
  now: () => Date = () => new Date(),
): Promise<LearningState> {
  if (typeof id !== "string" || !id) throw new LearningError("INVALID_INPUT", "Invalid mistake.")
  const nowIso = now().toISOString()
  await database.write((db) => {
    const row = db.prepare("SELECT id, card_id, kind FROM learning_mistakes WHERE id = ? LIMIT 1").get(id) as
      | { id: string; card_id: string | null; kind: string }
      | undefined
    if (!row) return
    db.prepare("DELETE FROM learning_mistakes WHERE id = ?").run(id)
    if (row.card_id) {
      const skill = row.kind === "Spelling" ? "spelling" : "recognition"
      db.prepare("UPDATE learning_skills SET wrong_weight = 0, updated_at = ? WHERE card_id = ? AND skill = ?").run(
        nowIso,
        row.card_id,
        skill,
      )
    }
  })
  return getLearningState(database, now)
}

export async function clearLearningMistakes(
  database: LocalDatabase,
  now: () => Date = () => new Date(),
): Promise<LearningState> {
  const nowIso = now().toISOString()
  await database.write((db) => {
    db.prepare("DELETE FROM learning_mistakes").run()
    db.prepare("UPDATE learning_skills SET wrong_weight = 0, updated_at = ? WHERE wrong_weight <> 0").run(nowIso)
  })
  return getLearningState(database, now)
}

// ---------- error mapping for the all-English Learning UI ----------

export function learningErrorPayload(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof LearningError) return { ok: false, code: error.code, message: error.message }
  const record = error && typeof error === "object" ? (error as Record<string, unknown>) : {}
  const code = typeof record.code === "string" ? record.code : "LEARNING_ERROR"
  if (code === "AI_NOT_CONFIGURED" || code === "AI_KEY_MISSING" || code === "AI_KEY_UNAVAILABLE") {
    return {
      ok: false,
      code,
      message: "Configure a default model and API key in Settings → Model settings first.",
    }
  }
  if (code === "AI_TIMEOUT" || code === "AI_NETWORK") {
    return { ok: false, code, message: "AI request failed. Check your network and try again." }
  }
  if (code === "AI_RATE_LIMIT") return { ok: false, code, message: "AI rate limit reached. Try again later." }
  if (code.startsWith("AI_")) return { ok: false, code, message: "AI request failed. Try again." }
  return { ok: false, code, message: "Could not complete that action. Try again." }
}
