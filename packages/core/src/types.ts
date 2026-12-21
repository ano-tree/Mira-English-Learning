export type TextType = "word" | "phrase" | "sentence"
export type ActionKind = "translate" | "explain" | "ask"

export interface SelectionContext {
  sentence?: string
  paragraph?: string
  before?: string
  after?: string
}

export interface SourceInfo {
  url?: string
  title?: string
  app?: string
}

export interface BaseEvent {
  id: string
  text: string
  normalized: string
  type: TextType
  action: ActionKind
  context?: SelectionContext
  source?: SourceInfo
  createdAt: string
}

export interface Phonetic {
  uk?: string
  us?: string
}

export interface Sense {
  partOfSpeech: string
  definitions: string[]
}

export interface Example {
  en: string
  zh: string
}

export type DictionarySource = "oald" | "merriam" | `custom:${string}`

export interface TranslationResult {
  kind: "translation"
  text: string
  type: TextType
  headword: string
  phonetic?: Phonetic
  translation: string
  senses: Sense[]
  examples: Example[]
  note?: string
  provider: "ai" | "dictionary"
  source?: DictionarySource
  sourceLabel?: string
  createdAt: string
}

export interface ExplainResult {
  kind: "explain"
  text: string
  markdown: string
  provider: "ai"
  createdAt: string
}

export interface AskResult {
  kind: "ask"
  text: string
  question: string
  markdown: string
  provider: "ai"
  createdAt: string
}

export type ActionResult = TranslationResult | ExplainResult | AskResult

export interface TranslateEvent extends BaseEvent {
  action: "translate"
  result: TranslationResult
}
export interface ExplainEvent extends BaseEvent {
  action: "explain"
  result: ExplainResult
}
export interface AskEvent extends BaseEvent {
  action: "ask"
  result: AskResult
}

export type HistoryEvent = TranslateEvent | ExplainEvent | AskEvent

export interface Profile {
  goal: string
  updatedAt: string
}

export interface HistoryItem {
  key: string
  text: string
  type: TextType
  count: number
  lastSeenAt: string
  firstSeenAt: string
  lastAction: ActionKind
  preview: string
  latestEventId: string
}

export interface ActionInput {
  text: string
  type?: TextType
  context?: SelectionContext
  source?: SourceInfo
}

export interface AskInput extends ActionInput {
  question: string
  previous?: string
}
