import { strict as assert } from "node:assert"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import type { DictionaryHit, DictionaryLookup } from "../../../packages/plugin/src/core/dictionary.ts"
import type { HistoryEvent } from "../../../packages/plugin/src/core/types.ts"
import { LocalDatabase } from "../src/core/db.ts"
import {
  LearningError,
  NO_HISTORY_MESSAGE,
  buildPracticePlan,
  clearLearningMistakes,
  collectLearningCandidates,
  createNewSkill,
  generateDailyCards,
  getLearningState,
  learningErrorPayload,
  markCardTooEasy,
  markMistakeMastered,
  parseSelectedCandidates,
  recordLearningReview,
  scheduleSkillReview,
} from "../src/core/learning.ts"
import { replaceEvents } from "../src/core/repository.ts"

function tempDir(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  })
  return dir
}

function event(id: string, text: string, type: "word" | "phrase", createdAt = "2026-12-19T10:00:00.000Z"): HistoryEvent {
  return {
    id,
    text,
    normalized: text.toLowerCase(),
    type,
    action: "translate",
    result: {
      kind: "translation",
      text,
      type,
      headword: text,
      translation: "preview",
      senses: [{ partOfSpeech: "n.", definitions: ["preview"] }],
      examples: [],
      provider: "ai",
      createdAt,
    },
    createdAt,
  } as unknown as HistoryEvent
}

function fakeDictionary(): DictionaryLookup {
  return {
    lookup(text: string): DictionaryHit | undefined {
      const key = text.toLowerCase().trim()
      if (key === "evolve") {
        return {
          source: "oald",
          headword: "evolve",
          phonetic: { uk: "/iˈvɒlv/", us: "/iˈvɑːlv/" },
          senses: [{ partOfSpeech: "v.", definitions: ["逐渐发展；进化", "逐渐形成"] }],
          examples: [{ en: "Languages evolve over time.", zh: "语言会随着时间逐渐演变。" }],
          match: "exact",
        }
      }
      if (key === "melancholy") {
        return {
          source: "oald",
          headword: "melancholy",
          phonetic: { uk: "/ˈmelənkəli/", us: "/ˈmelənkɑːli/" },
          senses: [{ partOfSpeech: "n.", definitions: ["忧郁；悲哀"] }],
          examples: [{ en: "A quiet melancholy settled over the room.", zh: "房间里弥漫着一种安静的忧郁。" }],
          match: "exact",
        }
      }
      if (key === "carry out") {
        return {
          source: "oald",
          headword: "carry out",
          phonetic: { uk: "/ˌkæri ˈaʊt/", us: "/ˌkæri ˈaʊt/" },
          senses: [{ partOfSpeech: "phr. v.", definitions: ["实施；执行；完成"] }],
          examples: [{ en: "The team will carry out the plan next week.", zh: "团队将在下周执行这个计划。" }],
          match: "exact",
        }
      }
      if (key === "guideline") {
        return {
          source: "custom:added-1",
          sourceLabel: "Test Dictionary",
          headword: "guideline",
          senses: [{ partOfSpeech: "n.", definitions: ["指导方针；准则"] }],
          examples: [{ en: "Follow the guidelines.", zh: "遵循准则。" }],
          match: "exact",
        }
      }
      if (key === "give up") {
        return {
          source: "merriam",
          headword: "give up",
          senses: [{ partOfSpeech: "phr. v.", definitions: ["放弃；投降"] }],
          examples: [],
          match: "exact",
        }
      }
      if (key === "serendipity") {
        return {
          source: "oald",
          headword: "serendipity",
          senses: [{ partOfSpeech: "n.", definitions: ["意外发现珍奇事物的能力"] }],
          examples: [],
          match: "exact",
        }
      }
      return undefined
    },
  }
}

async function seedHistory(database: LocalDatabase, events: HistoryEvent[]): Promise<void> {
  await database.write((db) => replaceEvents(db, events))
}

test("Learning FSRS scheduler: new-card intervals and adaptive reviews follow Again/Hard/Good/Easy", () => {
  const now = new Date("2026-12-20T09:00:00.000Z")
  const intervals: Record<string, number> = {}
  for (const rating of ["again", "hard", "good", "easy"] as const) {
    const initial = createNewSkill("recognition", now)
    const next = scheduleSkillReview(initial, rating, now)
    intervals[rating] = (Date.parse(next.dueAt) - now.getTime()) / 86_400_000
    assert.equal(next.reps, 1)
    assert.equal(next.lastRating, rating)
    if (rating === "again") {
      assert.equal(next.state, "relearning")
      assert.equal(next.lapses, 1)
      assert.ok(intervals[rating] < 0.02, "Again should return in ~10 minutes")
    } else {
      assert.equal(next.state, "review")
    }
  }
  assert.ok(intervals.hard >= 0.99 && intervals.hard < 1.01)
  assert.ok(intervals.good > intervals.hard * 2)
  assert.ok(intervals.easy > intervals.good * 2)

  const good = scheduleSkillReview(createNewSkill("recognition", now), "good", now)
  const later = new Date(now.getTime() + 4 * 86_400_000)
  const reviewed = scheduleSkillReview(good, "good", later)
  assert.ok(reviewed.stability > good.stability, "recalling after 4 days should grow stability")
  assert.equal(reviewed.reps, 2)
  assert.ok(Date.parse(reviewed.dueAt) > later.getTime() + 4 * 86_400_000)

  const forgotten = scheduleSkillReview(reviewed, "again", new Date(Date.parse(reviewed.dueAt) + 1000))
  assert.equal(forgotten.state, "relearning")
  assert.equal(forgotten.lapses, 1)
  assert.ok((Date.parse(forgotten.dueAt) - Date.parse(forgotten.lastReviewAt!)) / 60000 <= 10.01)
})

test("Learning prompt parsing accepts JSON, filters unknown entries and enforces phrase limit", async (t) => {
  const tmp = tempDir(t, "el-learn-parse-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  await seedHistory(database, [
    event("e1", "evolve", "word"),
    event("e2", "melancholy", "word"),
    event("e3", "carry out", "phrase"),
    event("e4", "guideline", "word"),
    event("e5", "give up", "phrase"),
  ])
  const dictionary = fakeDictionary()
  const collection = await collectLearningCandidates(database, dictionary)
  assert.equal(collection.candidates.length, 5)
  assert.ok(collection.candidates.some((item) => item.word === "guideline" && item.type === "word"))

  const candidates = collection.candidates
  const fenced = '```json\n{"cards":[{"text":"evolve"},{"text":"ghost word"},{"text":"carry out"},{"text":"guideline"}]}\n```'
  const selected = parseSelectedCandidates(fenced, candidates)
  assert.deepEqual(
    selected.map((item) => item.word).sort(),
    ["carry out", "evolve", "guideline"],
  )
  assert.ok(selected.filter((item) => item.type === "phrase").length <= 1, "small selection keeps phrases within 20% cap")

  const prose = 'Here are your cards:\n{"cards":["evolve","melancholy","carry out","guideline","give up"]}\nEnjoy!'
  const parsed = parseSelectedCandidates(prose, candidates)
  assert.equal(parsed.filter((item) => item.type === "phrase").length, 1, "5 selected → only 1 phrase allowed")

  assert.throws(
    () => parseSelectedCandidates('{"cards":["not in list"]}', candidates),
    (error: unknown) => error instanceof LearningError && error.code === "INVALID_AI_RESPONSE",
  )
  assert.throws(
    () => parseSelectedCandidates("plain text", candidates),
    (error: unknown) => error instanceof LearningError && error.code === "INVALID_AI_RESPONSE",
  )
})

test("Learning daily generation: uses AI once per day, stores cards + skills, no AI for empty History", async (t) => {
  const tmp = tempDir(t, "el-learn-gen-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  let now = new Date("2026-12-20T09:00:00.000Z")
  const clock = () => now
  const dictionary = fakeDictionary()

  // Empty History: never calls AI, returns the agreed English empty message.
  let calls = 0
  await assert.rejects(
    () =>
      generateDailyCards(
        database,
        dictionary,
        async () => {
          calls += 1
          return '{"cards":["evolve"]}'
        },
        clock,
      ),
    (error: unknown) => error instanceof LearningError && error.code === "NO_HISTORY" && error.message === NO_HISTORY_MESSAGE,
  )
  assert.equal(calls, 0)

  await seedHistory(database, [
    event("e1", "evolve", "word"),
    event("e2", "melancholy", "word"),
    event("e3", "carry out", "phrase"),
    event("e4", "guideline", "word"),
  ])
  let promptSeen = ""
  const generated = await generateDailyCards(
    database,
    dictionary,
    async (prompt) => {
      calls += 1
      promptSeen = prompt
      return JSON.stringify({
        cards: [{ text: "evolve" }, { text: "melancholy" }, { text: "carry out" }, { text: "guideline" }],
      })
    },
    clock,
  )
  assert.equal(calls, 1)
  assert.match(promptSeen, /evolve/)
  assert.match(promptSeen, /carry out/)
  assert.equal(generated.added, 4)
  assert.equal(generated.alreadyGenerated, false)
  assert.equal(generated.state.cards.length, 4)
  assert.equal(generated.state.deckGeneratedToday, true)
  assert.equal(generated.state.mistakes.length, 0)
  const evolve = generated.state.cards.find((card) => card.word === "evolve")
  assert.ok(evolve)
  assert.equal(evolve?.sourceLabel, "Oxford Advanced Learner's")
  assert.equal(evolve?.skills.recognition?.state, "new")
  assert.ok(evolve?.skills.spelling, "single-word card has a spelling skill")
  const phrase = generated.state.cards.find((card) => card.word === "carry out")
  assert.ok(phrase)
  assert.equal(phrase?.type, "phrase")
  assert.equal(phrase?.skills.spelling, undefined, "phrase has no spelling skill")
  const custom = generated.state.cards.find((card) => card.word === "guideline")
  assert.equal(custom?.sourceLabel, "Test Dictionary")

  // Same day: no second AI call.
  const again = await generateDailyCards(
    database,
    dictionary,
    async () => {
      calls += 1
      throw new Error("must not call AI twice in one day")
    },
    clock,
  )
  assert.equal(calls, 1)
  assert.equal(again.alreadyGenerated, true)
  assert.equal(again.added, 0)

  // Next day with one new History word: AI returns invalid JSON → no deck/card mutation for that day.
  now = new Date("2026-12-21T09:00:00.000Z")
  await seedHistory(database, [
    event("e1", "evolve", "word"),
    event("e2", "melancholy", "word"),
    event("e3", "carry out", "phrase"),
    event("e4", "guideline", "word"),
    event("e5", "serendipity", "word"),
  ])
  await assert.rejects(
    () => generateDailyCards(database, dictionary, async () => "not json", clock),
    (error: unknown) => error instanceof LearningError && error.code === "INVALID_AI_RESPONSE",
  )
  const stateAfterFail = await getLearningState(database, clock)
  assert.equal(stateAfterFail.deckGeneratedToday, false)
  assert.equal(stateAfterFail.cards.length, 4)
})

test("Learning review records FSRS state/logs, wrong answers add weighted mistakes, mastered/clear remove them", async (t) => {
  const tmp = tempDir(t, "el-learn-review-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  let now = new Date("2026-12-20T09:00:00.000Z")
  const clock = () => now
  await seedHistory(database, [event("e1", "evolve", "word"), event("e2", "carry out", "phrase"), event("e3", "guideline", "word")])
  const generated = await generateDailyCards(
    database,
    fakeDictionary(),
    async () => '{"cards":["evolve","carry out","guideline"]}',
    clock,
  )
  assert.equal(generated.state.cards.length, 3)
  const evolve = generated.state.cards.find((card) => card.word === "evolve")!
  const phrase = generated.state.cards.find((card) => card.word === "carry out")!

  // Wrong Practice choice → mistake row + weight, due short, log counted today.
  const wrong = await recordLearningReview(
    database,
    {
      cardId: evolve.id,
      skill: "recognition",
      rating: "good",
      mode: "practice",
      correct: false,
      questionKind: "Choice",
      yourAnswer: "n. 忧郁；悲哀",
      correctAnswer: "v. 逐渐发展；进化",
    },
    clock,
  )
  assert.equal(wrong.mistakes.length, 1)
  assert.equal(wrong.mistakes[0].word, "evolve")
  assert.equal(wrong.mistakes[0].kind, "Choice")
  assert.equal(wrong.mistakes[0].yourAnswer, "n. 忧郁；悲哀")
  assert.equal(wrong.mistakes[0].correctAnswer, "v. 逐渐发展；进化")
  const recognized = wrong.cards.find((card) => card.id === evolve.id)?.skills.recognition
  assert.equal(recognized?.wrongWeight, 1)
  assert.equal(recognized?.lastRating, "again")
  assert.equal(recognized?.state, "relearning")
  assert.equal(wrong.reviewedToday, 1)

  // Correct Cards review of phrase works; spelling review on phrase is rejected.
  const phraseReview = await recordLearningReview(
    database,
    { cardId: phrase.id, skill: "recognition", rating: "good", mode: "cards" },
    clock,
  )
  assert.equal(phraseReview.cards.find((card) => card.id === phrase.id)?.skills.recognition?.state, "review")
  await assert.rejects(
    () =>
      recordLearningReview(
        database,
        { cardId: phrase.id, skill: "spelling", rating: "good", mode: "practice", correct: true },
        clock,
      ),
    (error: unknown) => error instanceof LearningError && error.code === "SKILL_NOT_FOUND",
  )

  // Correct practice on the wrong card decays weight but keeps the mistake record.
  now = new Date("2026-12-20T09:15:00.000Z")
  const correct = await recordLearningReview(
    database,
    { cardId: evolve.id, skill: "recognition", rating: "good", mode: "practice", correct: true },
    clock,
  )
  assert.equal(correct.mistakes.length, 1)
  assert.equal(correct.cards.find((card) => card.id === evolve.id)?.skills.recognition?.wrongWeight, 0.5)

  // Mark mastered removes one mistake and resets its weight.
  const mastered = await markMistakeMastered(database, wrong.mistakes[0].id, clock)
  assert.equal(mastered.mistakes.length, 0)
  assert.equal(mastered.cards.find((card) => card.id === evolve.id)?.skills.recognition?.wrongWeight, 0)

  // Add two mistakes then Clear all.
  await recordLearningReview(
    database,
    { cardId: evolve.id, skill: "spelling", rating: "again", mode: "practice", correct: false, questionKind: "Spelling", yourAnswer: "evolv", correctAnswer: "evolve" },
    clock,
  )
  const guideline = generated.state.cards.find((card) => card.word === "guideline")!
  await recordLearningReview(
    database,
    { cardId: guideline.id, skill: "recognition", rating: "again", mode: "practice", correct: false, questionKind: "Choice", yourAnswer: "x", correctAnswer: "n. 指导方针；准则" },
    clock,
  )
  const withTwo = await getLearningState(database, clock)
  assert.equal(withTwo.mistakes.length, 2)
  assert.ok(withTwo.mistakes.every((item) => item.weight >= 1))
  const cleared = await clearLearningMistakes(database, clock)
  assert.equal(cleared.mistakes.length, 0)
  assert.ok(cleared.cards.every((card) => Object.values(card.skills).every((skill) => !skill || skill.wrongWeight === 0)))

  // Persisted across reopening; schema at version 2.
  await database.close()
  const reopened = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => reopened.close())
  const version = await reopened.read((db) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)
  assert.equal(Number(version), 2)
  const persisted = await getLearningState(reopened, clock)
  assert.equal(persisted.cards.length, 3)
  assert.equal(persisted.reviewedToday, 5)
})

test("Learning Too easy marks every skill mastered, resets weight and removes it from due cards", async (t) => {
  const tmp = tempDir(t, "el-learn-tooeasy-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  const now = new Date("2026-12-20T09:00:00.000Z")
  const clock = () => now
  await seedHistory(database, [event("e1", "evolve", "word"), event("e2", "carry out", "phrase")])
  const generated = await generateDailyCards(database, fakeDictionary(), async () => '{"cards":["evolve","carry out"]}', clock)
  const evolve = generated.state.cards.find((card) => card.word === "evolve")!
  await recordLearningReview(
    database,
    { cardId: evolve.id, skill: "recognition", rating: "again", mode: "practice", correct: false, questionKind: "Choice", yourAnswer: "x", correctAnswer: "y" },
    clock,
  )
  assert.equal((await getLearningState(database, clock)).mistakes.length, 1)
  const mastered = await markCardTooEasy(database, evolve.id, clock)
  const skill = mastered.cards.find((card) => card.id === evolve.id)!
  assert.equal(skill.skills.recognition?.state, "mastered")
  assert.equal(skill.skills.spelling?.state, "mastered")
  assert.equal(skill.skills.recognition?.wrongWeight, 0)
  assert.equal(skill.skills.spelling?.wrongWeight, 0)
  assert.equal(mastered.mistakes[0].weight, 0, "mistake record stays until Mark mastered/Clear all; only its weight resets")
})

test("Learning Practice plan: every pool word gets choice + spelling, choice phase before spelling, 50+50 caps and priority order", () => {
  const day = "2026-12-20"
  const nowMs = new Date("2026-12-20T09:00:00.000Z").getTime()
  const makeSkill = (skill: "recognition" | "spelling", overrides: Record<string, unknown> = {}) => ({
    skill,
    state: "new",
    stability: 0,
    difficulty: 0,
    reps: 0,
    lapses: 0,
    dueAt: new Date("2026-12-20T09:00:00.000Z").toISOString(),
    lastReviewAt: null,
    lastRating: null,
    wrongWeight: 0,
    updatedAt: new Date("2026-12-20T09:00:00.000Z").toISOString(),
    ...overrides,
  })
  const makeCard = (id: string, type: "word" | "phrase", cardDay: string, overrides: Record<string, unknown> = {}) =>
    ({
      id,
      day: cardDay,
      word: id,
      normalized: id,
      type,
      ipaUk: "",
      ipaUs: "",
      source: "test",
      sourceLabel: "Test",
      senses: [],
      examples: [],
      origin: "test",
      createdAt: `${cardDay}T08:00:00.000Z`,
      skills: {
        recognition: makeSkill("recognition"),
        ...(type === "word" ? { spelling: makeSkill("spelling") } : {}),
      },
      ...overrides,
    }) as unknown as Parameters<typeof buildPracticePlan>[0][number]

  const cards = []
  // 52 words + 2 phrases created today.
  for (let i = 1; i <= 52; i += 1) cards.push(makeCard(`w${i}`, "word", day))
  cards.push(makeCard("today-phrase-1", "phrase", day))
  cards.push(makeCard("today-phrase-2", "phrase", day))
  // 4 old review cards pinned in today's scroll (3 words + 1 phrase).
  cards.push(makeCard("old-word-1", "word", "2026-12-18"))
  cards.push(makeCard("old-word-2", "word", "2026-12-18"))
  cards.push(makeCard("old-word-3", "word", "2026-12-18"))
  cards.push(makeCard("old-phrase", "phrase", "2026-12-18"))
  // Not in today's pool and not created today -> excluded.
  cards.push(makeCard("unrelated-old", "word", "2026-12-17"))
  // Mastered -> excluded even though pinned/today.
  cards.push(
    makeCard("mastered-word", "word", day, {
      skills: {
        recognition: makeSkill("recognition", { state: "mastered" }),
        spelling: makeSkill("spelling", { state: "mastered" }),
      },
    }),
  )
  // Priority weights: old-word-2 highest, then a phrase with high weight, then a word card.
  const find = (id: string) => cards.find((card) => card.id === id)!
  find("old-word-2").skills.recognition = makeSkill("recognition", {
    state: "review",
    wrongWeight: 4,
    dueAt: "2026-12-25T09:00:00.000Z",
  })
  find("today-phrase-1").skills.recognition = makeSkill("recognition", {
    state: "review",
    wrongWeight: 3,
    dueAt: "2026-12-25T09:00:00.000Z",
  })
  find("w3").skills.spelling = makeSkill("spelling", {
    state: "review",
    wrongWeight: 2,
    dueAt: "2026-12-25T09:00:00.000Z",
  })
  find("old-word-1").skills.recognition = makeSkill("recognition", {
    state: "review",
    wrongWeight: 0,
    dueAt: "2026-12-20T06:00:00.000Z",
  })
  find("w5").skills.recognition = makeSkill("recognition", {
    state: "review",
    wrongWeight: 0,
    dueAt: "2026-12-20T07:00:00.000Z",
  })

  const reviewIds = ["old-word-1", "old-word-2", "old-word-3", "old-phrase", "mastered-word"]
  const plan = buildPracticePlan(cards, reviewIds, day, nowMs)
  const expectedPool = 52 + 2 + 4 // today (incl. 2 phrases) + 4 review; mastered and unrelated excluded
  assert.equal(plan.poolCardIds.length, expectedPool)
  assert.ok(!plan.poolCardIds.includes("unrelated-old"))
  assert.ok(!plan.poolCardIds.includes("mastered-word"))
  assert.equal(plan.choiceCardIds.length, 50, "choice phase capped at 50")
  assert.equal(plan.spellingCardIds.length, 50, "spelling phase capped at 50")
  assert.equal(plan.choiceCardIds.length + plan.spellingCardIds.length, 100)
  // Weight order first, phrase can lead choice phase but never spelling phase.
  assert.equal(plan.poolCardIds[0], "old-word-2")
  assert.equal(plan.choiceCardIds[0], "old-word-2")
  assert.ok(plan.choiceCardIds.includes("today-phrase-1"), "high-weight phrase is in choice phase")
  assert.ok(!plan.spellingCardIds.includes("today-phrase-1"), "phrase has no spelling question")
  assert.ok(plan.spellingCardIds.includes("w3"), "word with spelling weight is in spelling phase")
  assert.ok(plan.spellingCardIds.includes("old-word-1"))
  assert.ok(plan.poolCardIds.includes("today-phrase-2"))
  // Lower-priority zero-weight cards beyond the 50 cap are cut from choice; no extra backfill past 50.
  assert.equal(new Set(plan.choiceCardIds).size, 50)
  assert.equal(new Set(plan.spellingCardIds).size, 50)
  // Same plan when pool has <= caps: 2 words + 1 phrase -> 3 choice + 2 spelling.
  const small = buildPracticePlan(
    [
      makeCard("alpha", "word", day),
      makeCard("beta", "word", day),
      makeCard("gamma", "phrase", day),
    ],
    [],
    day,
    nowMs,
  )
  assert.deepEqual(small.choiceCardIds.sort(), ["alpha", "beta", "gamma"])
  assert.deepEqual(small.spellingCardIds.sort(), ["alpha", "beta"])
  assert.equal(small.choiceCardIds.length + small.spellingCardIds.length, 5)
})

test("Learning Practice pool is pinned per day so Cards reviews cannot drop today's review words", async (t) => {
  const tmp = tempDir(t, "el-learn-pool-")
  const database = new LocalDatabase(path.join(tmp, "app.sqlite"))
  t.after(() => database.close())
  let now = new Date("2026-12-20T09:00:00.000Z")
  const clock = () => now
  await seedHistory(database, [
    event("e1", "evolve", "word"),
    event("e2", "guideline", "word"),
    event("e3", "carry out", "phrase"),
  ])
  const generated = await generateDailyCards(
    database,
    fakeDictionary(),
    async () => '{"cards":["evolve","guideline","carry out"]}',
    clock,
  )
  const evolve = generated.state.cards.find((card) => card.word === "evolve")!
  const phrase = generated.state.cards.find((card) => card.word === "carry out")!
  assert.equal(generated.state.limits.dailyCap, 100)
  assert.equal(generated.state.limits.practiceChoiceCap, 50)
  assert.equal(generated.state.limits.practiceSpellingCap, 50)
  assert.equal(generated.state.practicePlan.choiceCardIds.length, 3)
  assert.equal(generated.state.practicePlan.spellingCardIds.length, 2)

  // Cards review of a today's word must not remove its choice/spelling from today's Practice plan.
  await recordLearningReview(database, { cardId: evolve.id, skill: "recognition", rating: "good", mode: "cards" }, clock)
  const afterGood = await getLearningState(database, clock)
  assert.ok(afterGood.practicePlan.choiceCardIds.includes(evolve.id))
  assert.ok(afterGood.practicePlan.spellingCardIds.includes(evolve.id))

  // Next day: due review words are pinned when Learning is first opened; Cards ratings keep them pinned all day.
  now = new Date("2026-12-21T09:00:00.000Z")
  const day2Before = await getLearningState(database, clock)
  assert.ok(day2Before.practicePlan.choiceCardIds.includes(phrase.id), "old phrase due today is in day-2 pool")
  assert.ok(day2Before.practicePlan.choiceCardIds.includes(evolve.id))
  await recordLearningReview(database, { cardId: phrase.id, skill: "recognition", rating: "good", mode: "cards" }, clock)
  const day2After = await getLearningState(database, clock)
  const phraseSkill = day2After.cards.find((card) => card.id === phrase.id)!.skills.recognition!
  assert.equal(phraseSkill.state, "review")
  assert.equal(Number(phraseSkill.reps), 1)
  assert.ok(
    day2After.practicePlan.choiceCardIds.includes(phrase.id),
    "phrase reviewed in Cards today stays in today's pinned Practice pool",
  )

  // Day 3: pool recomputes; phrase is not due and drops out.
  now = new Date("2026-12-22T09:00:00.000Z")
  const day3 = await getLearningState(database, clock)
  assert.ok(!day3.practicePlan.choiceCardIds.includes(phrase.id))
})

test("Learning AI errors map to short English messages for the Learning UI", () => {
  assert.equal(learningErrorPayload(new LearningError("NO_HISTORY", NO_HISTORY_MESSAGE)).message, NO_HISTORY_MESSAGE)
  assert.match(
    learningErrorPayload({ code: "AI_NOT_CONFIGURED", message: "Chinese detail" }).message,
    /Model settings/,
  )
  assert.match(learningErrorPayload({ code: "AI_TIMEOUT", message: "timeout" }).message, /network/)
  assert.match(learningErrorPayload({ code: "AI_RATE_LIMIT", message: "429" }).message, /rate limit/)
  assert.match(learningErrorPayload({ code: "AI_SERVER", message: "500" }).message, /AI request failed/)
  assert.match(learningErrorPayload(new Error("secret details")).message, /Could not complete/)
})
