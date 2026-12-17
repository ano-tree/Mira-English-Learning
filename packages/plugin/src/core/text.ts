import type { SelectionContext, SourceInfo, TextType } from "./types.ts"
import { MAX_TEXT_LENGTH } from "./constants.ts"

const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/
const LATIN = /[A-Za-z]/
const WORD_RE = /^[A-Za-z][A-Za-z'’\-]*$/

export function cleanText(value: unknown): string {
  if (typeof value !== "string") return ""
  return value.replace(/\s+/g, " ").trim()
}

export function isValidSelection(value: string): boolean {
  if (!value) return false
  if (value.length > MAX_TEXT_LENGTH) return false
  if (!LATIN.test(value)) return false
  if (CJK.test(value)) return false
  return true
}

export function classifyText(text: string): TextType {
  const value = cleanText(text)
  if (WORD_RE.test(value)) return "word"
  const words = value.split(" ").filter(Boolean)
  if (words.length <= 6 && !/[.!?;:]$/.test(value)) return "phrase"
  return "sentence"
}

export function normalizeText(text: string): string {
  return cleanText(text)
    .toLowerCase()
    .replace(/^[\s"'“”‘’(\[]+/, "")
    .replace(/[\s"'“”‘’)\],.;:!?]+$/, "")
    .replace(/\s+/g, " ")
}

export function truncate(value: unknown, max: number): string | undefined {
  const text = cleanText(value)
  if (!text) return undefined
  return text.length > max ? text.slice(0, max) : text
}

export function cleanContext(input: unknown): SelectionContext | undefined {
  if (!input || typeof input !== "object") return undefined
  const raw = input as Record<string, unknown>
  const out: SelectionContext = {}
  const sentence = truncate(raw.sentence, 500)
  const paragraph = truncate(raw.paragraph, 1200)
  const before = truncate(raw.before, 300)
  const after = truncate(raw.after, 300)
  if (sentence) out.sentence = sentence
  if (paragraph) out.paragraph = paragraph
  if (before) out.before = before
  if (after) out.after = after
  return Object.keys(out).length ? out : undefined
}

export function cleanSource(input: unknown): SourceInfo | undefined {
  if (!input || typeof input !== "object") return undefined
  const raw = input as Record<string, unknown>
  const out: SourceInfo = {}
  const title = truncate(raw.title, 200)
  const url = truncate(raw.url, 500)
  const app = truncate(raw.app, 40)
  if (title) out.title = title
  if (url) out.url = url
  if (app) out.app = app
  return Object.keys(out).length ? out : undefined
}
