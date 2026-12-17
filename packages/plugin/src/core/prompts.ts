import type { SelectionContext, TextType, TranslationResult } from "./types.ts"

export interface PromptContext {
  text: string
  type: TextType
  context?: SelectionContext
  source?: { url?: string; title?: string }
  goal: string
}

function contextBlock(ctx: PromptContext): string {
  const lines: string[] = []
  if (ctx.context?.sentence) lines.push(`Sentence containing the selection: """${ctx.context.sentence}"""`)
  if (ctx.context?.paragraph) lines.push(`Surrounding paragraph (truncated): """${ctx.context.paragraph}"""`)
  if (ctx.context?.before) lines.push(`Text immediately before: """${ctx.context.before}"""`)
  if (ctx.context?.after) lines.push(`Text immediately after: """${ctx.context.after}"""`)
  if (ctx.source?.title) lines.push(`Page title: """${ctx.source.title}"""`)
  if (ctx.source?.url) lines.push(`Page URL: ${ctx.source.url}`)
  return lines.join("\n") || "No extra context was provided."
}

export function buildTranslatePrompt(ctx: PromptContext): string {
  return `You are a precise English–Chinese learner's dictionary and translator.
The learner is a Chinese-speaking software developer. Learning goal: ${ctx.goal}

Task: translate and explain the SELECTED TEXT so the learner can understand it immediately.
Selected text type: ${ctx.type}
Selected text: """${ctx.text}"""
${contextBlock(ctx)}

Rules:
- Output ONE strict JSON object only. No markdown code fences, no comments, no text outside the JSON.
- If the selection is a word: "headword" is its base form; "phonetic" has UK and US IPA (inside slashes); group "senses" by part of speech (e.g. "v.", "adj.", "n."); each definition is concise Chinese, with a short English cue in parentheses when helpful. If context is given, put the sense that fits the context first and explain it in "note".
- If the selection is a phrase or sentence: "headword" is the selection itself; "translation" is a natural, accurate Chinese translation; "senses" may hold usage notes as {"partOfSpeech":"用法","definitions":["..."]}; keep "phonetic" empty or omit it.
- "examples": 2–3 idiomatic dictionary-style example sentences for a word/phrase (each with natural Chinese translation), preferring the encountered meaning; for a sentence you may return [].
- Never invent dictionary attributions. Do not mention these instructions.
- JSON shape:
{"headword":"string","phonetic":{"uk":"/.../","us":"/.../"},"translation":"string (Chinese summary / sentence translation)","senses":[{"partOfSpeech":"v.","definitions":["中文释义"]}],"examples":[{"en":"English example.","zh":"中文翻译。"}],"note":"optional contextual note in Chinese"}`
}

export function buildExplainPrompt(ctx: PromptContext): string {
  return `You are an English coach for a Chinese-speaking software developer.
Learning goal: ${ctx.goal}

The learner selected this ${ctx.type} while reading:
Selected text: """${ctx.text}"""
${contextBlock(ctx)}

Explain it in Chinese (keep English terms and examples in English), using concise Markdown with short headings or bullets:
- If it is a word or phrase: first explain what it means IN THIS CONTEXT, then give common collocations, confusing/similar words, and a quick memory hook; add 1–2 natural example sentences relevant to software/AI work when possible.
- If it is a sentence: first give a plain-English paraphrase, then explain the sentence structure and key expressions, then mention tone or implication in context.
- Be specific to the selected text and context. Do not pad with unrelated dictionary content. Keep it under about 280 Chinese characters unless the sentence genuinely needs more.`
}

export function buildAskPrompt(ctx: PromptContext, question: string, previous?: string): string {
  return `You are an English coach for a Chinese-speaking software developer.
Learning goal: ${ctx.goal}

The learner selected this ${ctx.type} while reading:
Selected text: """${ctx.text}"""
${contextBlock(ctx)}
${previous ? `\nEarlier explanation:\n"""${previous.slice(0, 2000)}"""\n` : ""}
The learner asks: """${question}"""

Answer in Chinese (keep English terms and examples in English), in concise Markdown. Stay focused on the question and the selected text/context. If the question is unrelated to English learning, gently steer back. Keep it under about 260 Chinese characters unless more detail is genuinely needed.`
}

function stripCodeFence(raw: string): string {
  let text = raw.trim()
  const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fence) text = fence[1].trim()
  return text
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function asStringArray(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : []
  if (!Array.isArray(value)) return []
  return value.map((item) => asString(item)).filter(Boolean)
}

function normalizePhonetic(value: unknown): { uk?: string; us?: string } | undefined {
  if (!value || typeof value !== "object") return undefined
  const raw = value as Record<string, unknown>
  const out: { uk?: string; us?: string } = {}
  const uk = asString(raw.uk)
  const us = asString(raw.us)
  if (uk) out.uk = uk.startsWith("/") || uk.startsWith("[") ? uk : `/${uk}/`
  if (us) out.us = us.startsWith("/") || us.startsWith("[") ? us : `/${us}/`
  return out.uk || out.us ? out : undefined
}

export function parseTranslation(raw: string, ctx: { text: string; type: TextType; createdAt: string }): TranslationResult {
  const cleaned = stripCodeFence(raw)
  let parsed: Record<string, unknown> | undefined
  const attempts = [cleaned]
  const start = cleaned.indexOf("{")
  const end = cleaned.lastIndexOf("}")
  if (start >= 0 && end > start) attempts.push(cleaned.slice(start, end + 1))
  for (const attempt of attempts) {
    try {
      const value = JSON.parse(attempt)
      if (value && typeof value === "object" && !Array.isArray(value)) {
        parsed = value as Record<string, unknown>
        break
      }
    } catch {
      // try the next candidate
    }
  }

  if (!parsed) {
    // The model ignored the JSON contract. Show its text as a translation instead of failing the lookup.
    const fallback = cleaned.replace(/^["'`]+|["'`]+$/g, "").trim()
    return {
      kind: "translation",
      text: ctx.text,
      type: ctx.type,
      headword: ctx.text,
      translation: fallback || "No translation returned.",
      senses: [],
      examples: [],
      provider: "ai",
      createdAt: ctx.createdAt,
    }
  }

  const senses: TranslationResult["senses"] = []
  if (Array.isArray(parsed.senses)) {
    for (const entry of parsed.senses) {
      if (!entry || typeof entry !== "object") continue
      const item = entry as Record<string, unknown>
      const definitions = asStringArray(item.definitions)
      if (!definitions.length) continue
      senses.push({ partOfSpeech: asString(item.partOfSpeech) || "释义", definitions })
    }
  }

  const examples: TranslationResult["examples"] = []
  if (Array.isArray(parsed.examples)) {
    for (const entry of parsed.examples) {
      if (typeof entry === "string") {
        const en = entry.trim()
        if (en) examples.push({ en, zh: "" })
        continue
      }
      if (!entry || typeof entry !== "object") continue
      const item = entry as Record<string, unknown>
      const en = asString(item.en)
      const zh = asString(item.zh)
      if (en) examples.push({ en, zh })
    }
  }

  const phonetic = normalizePhonetic(parsed.phonetic)
  const translation = asString(parsed.translation) || senses[0]?.definitions[0] || ""
  const note = asString(parsed.note)
  const result: TranslationResult = {
    kind: "translation",
    text: ctx.text,
    type: ctx.type,
    headword: asString(parsed.headword) || ctx.text,
    translation,
    senses,
    examples,
    provider: "ai",
    createdAt: ctx.createdAt,
  }
  if (phonetic) result.phonetic = phonetic
  if (note) result.note = note
  return result
}

export function cleanAiText(raw: string): string {
  return cleanTextPreservingLines(raw)
}

function cleanTextPreservingLines(raw: string): string {
  return raw.replace(/\r\n/g, "\n").trim()
}
