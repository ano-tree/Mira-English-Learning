import { DEFAULT_GOAL, VERSION } from "./constants.ts"
import type { DictionaryHit, DictionaryLookup } from "./dictionary.ts"
import {
  buildAskPrompt,
  buildExplainPrompt,
  buildTranslatePrompt,
  cleanAiText,
  parseTranslation,
  type PromptContext,
} from "./prompts.ts"
import { VocabStore, type KV } from "./store.ts"
import {
  classifyText,
  cleanContext,
  cleanSource,
  cleanText,
  isValidSelection,
  normalizeText,
} from "./text.ts"
import type {
  ActionInput,
  ActionResult,
  AskEvent,
  AskInput,
  AskResult,
  ExplainEvent,
  ExplainResult,
  HistoryEvent,
  HistoryItem,
  Profile,
  TextType,
  TranslateEvent,
  TranslationResult,
} from "./types.ts"

export type ChangeListener = (reason: string) => void
export type GenerateText = (prompt: string) => Promise<string>

export class ServiceError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = "ServiceError"
    this.code = code
    this.status = status
  }
}

export interface ServiceDeps {
  kv: KV
  generate: GenerateText
  dictionary?: DictionaryLookup
  now?: () => Date
  newId?: () => string
}

const TYPES: TextType[] = ["word", "phrase", "sentence"]

function validType(value: unknown): TextType | undefined {
  return typeof value === "string" && (TYPES as string[]).includes(value) ? (value as TextType) : undefined
}

export class VocabService {
  readonly store: VocabStore
  private readonly generate: GenerateText
  private readonly dictionary?: DictionaryLookup
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly listeners = new Set<ChangeListener>()

  constructor(deps: ServiceDeps) {
    this.store = new VocabStore(deps.kv)
    this.generate = deps.generate
    this.dictionary = deps.dictionary
    this.now = deps.now ?? (() => new Date())
    this.newId = deps.newId ?? (() => crypto.randomUUID())
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(reason: string): void {
    for (const listener of this.listeners) {
      try {
        listener(reason)
      } catch {
        // Listener failures must not fail a successful translation.
      }
    }
  }

  async ensureProfile(): Promise<Profile> {
    const current = await this.store.getProfile()
    if (current.goal) return current
    return this.store.setProfile(DEFAULT_GOAL)
  }

  async getProfile(): Promise<Profile> {
    return this.store.getProfile()
  }

  async setGoal(goal: unknown): Promise<Profile> {
    const cleaned = cleanText(goal)
    if (!cleaned) throw new ServiceError("INVALID_GOAL", "Learning goal cannot be empty.")
    if (cleaned.length > 1000) throw new ServiceError("INVALID_GOAL", "Learning goal is too long (max 1000).")
    return this.store.setProfile(cleaned)
  }

  private async goal(): Promise<string> {
    const profile = await this.store.getProfile()
    return profile.goal || DEFAULT_GOAL
  }

  private normalizeInput(input: ActionInput): { text: string; type: TextType; prompt: PromptContext } {
    const text = cleanText(input?.text)
    if (!isValidSelection(text)) {
      throw new ServiceError("INVALID_TEXT", "Select English text between 1 and 600 characters.")
    }
    const type = validType(input.type) ?? classifyText(text)
    const context = cleanContext(input.context)
    const source = cleanSource(input.source)
    const promptContext: PromptContext = { text, type, goal: "" }
    if (context) promptContext.context = context
    if (source) promptContext.source = { url: source.url, title: source.title }
    return { text, type, prompt: promptContext }
  }

  private async askModel(prompt: string): Promise<string> {
    let raw: string
    try {
      raw = await this.generate(prompt)
    } catch (error) {
      if (error instanceof ServiceError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new ServiceError("AI_UNAVAILABLE", `AI request failed: ${detail}`, 502)
    }
    if (typeof raw !== "string" || !raw.trim()) {
      throw new ServiceError("AI_EMPTY", "The AI returned an empty response. Please try again.", 502)
    }
    return raw
  }

  private dictionaryResult(hit: DictionaryHit, text: string, type: TextType, createdAt: string): TranslationResult {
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
    // UI-002: alias / morphology hits silently return the base-form entry; no "已按原形 … 查询。" hint.
    return result
  }

  async translate(input: ActionInput): Promise<{ event: TranslateEvent; result: TranslationResult }> {
    const { text, type, prompt } = this.normalizeInput(input)
    const createdAt = this.now().toISOString()

    // Dictionary-first hot path: local SQLite lookup, no LLM call. Sentences are never in a
    // dictionary, and dictionary errors fall through to the existing AI path.
    if (this.dictionary && (type === "word" || type === "phrase")) {
      let hit: DictionaryHit | undefined
      try {
        hit = this.dictionary.lookup(text, type)
      } catch {
        hit = undefined
      }
      if (hit) {
        const result = this.dictionaryResult(hit, text, type, createdAt)
        const event: TranslateEvent = {
          id: this.newId(),
          text,
          normalized: normalizeText(text),
          type,
          action: "translate",
          result,
          createdAt,
        }
        const context = cleanContext(input.context)
        const source = cleanSource(input.source)
        if (context) event.context = context
        if (source) event.source = source
        await this.store.appendEvent(event)
        this.emit("translate")
        return { event, result }
      }
    }

    prompt.goal = await this.goal()
    const raw = await this.askModel(buildTranslatePrompt(prompt))
    const result = parseTranslation(raw, { text, type, createdAt })
    const event: TranslateEvent = {
      id: this.newId(),
      text,
      normalized: normalizeText(text),
      type,
      action: "translate",
      result,
      createdAt,
    }
    const context = cleanContext(input.context)
    const source = cleanSource(input.source)
    if (context) event.context = context
    if (source) event.source = source
    await this.store.appendEvent(event)
    this.emit("translate")
    return { event, result }
  }

  async explain(input: ActionInput): Promise<{ event: ExplainEvent; result: ExplainResult }> {
    const { text, type, prompt } = this.normalizeInput(input)
    prompt.goal = await this.goal()
    const raw = await this.askModel(buildExplainPrompt(prompt))
    const createdAt = this.now().toISOString()
    const markdown = cleanAiText(raw)
    const result: ExplainResult = { kind: "explain", text, markdown, provider: "ai", createdAt }
    const event: ExplainEvent = {
      id: this.newId(),
      text,
      normalized: normalizeText(text),
      type,
      action: "explain",
      result,
      createdAt,
    }
    const context = cleanContext(input.context)
    const source = cleanSource(input.source)
    if (context) event.context = context
    if (source) event.source = source
    await this.store.appendEvent(event)
    this.emit("explain")
    return { event, result }
  }

  async ask(input: AskInput): Promise<{ event: AskEvent; result: AskResult }> {
    const { text, type, prompt } = this.normalizeInput(input)
    const question = cleanText(input?.question)
    if (!question) throw new ServiceError("INVALID_QUESTION", "Type a question first.")
    if (question.length > 500) throw new ServiceError("INVALID_QUESTION", "Question is too long (max 500).")
    prompt.goal = await this.goal()
    const raw = await this.askModel(buildAskPrompt(prompt, question, cleanText(input.previous).slice(0, 2000)))
    const createdAt = this.now().toISOString()
    const markdown = cleanAiText(raw)
    const result: AskResult = { kind: "ask", text, question, markdown, provider: "ai", createdAt }
    const event: AskEvent = {
      id: this.newId(),
      text,
      normalized: normalizeText(text),
      type,
      action: "ask",
      result,
      createdAt,
    }
    const context = cleanContext(input.context)
    const source = cleanSource(input.source)
    if (context) event.context = context
    if (source) event.source = source
    await this.store.appendEvent(event)
    this.emit("ask")
    return { event, result }
  }

  async historyList(params: { query?: string; type?: string; limit?: number } = {}): Promise<{ items: HistoryItem[]; total: number }> {
    const type = validType(params.type)
    const result = await this.store.listAggregated(params.query, type)
    const limit = typeof params.limit === "number" && params.limit > 0 ? Math.min(Math.floor(params.limit), 500) : 200
    return { items: result.items.slice(0, limit), total: result.total }
  }

  async historyGet(id: unknown): Promise<HistoryEvent | undefined> {
    if (typeof id !== "string" || !id.trim()) throw new ServiceError("INVALID_ID", "History id is required.")
    return this.store.getEvent(id.trim())
  }

  async status(): Promise<{ version: string; eventCount: number; goal: string }> {
    const [count, profile] = await Promise.all([this.store.count(), this.store.getProfile()])
    return { version: VERSION, eventCount: count, goal: profile.goal || DEFAULT_GOAL }
  }
}

export type { ActionResult, HistoryEvent }
