// Live check that the running OpenCode plugin answers Translation from the local dictionary
// (no LLM call). Requires the plugin bridge to be up and the dictionary database imported.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import assert from "node:assert/strict"

const configPath = path.join(os.homedir(), ".config", "opencode", "opencode.json")
const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
const entry = config.plugins.find((item) => typeof item === "object" && String(item.package).includes("packages/plugin"))
assert.ok(entry, "plugin entry missing in ~/.config/opencode/opencode.json")
const token = entry.options.bridgeToken
const bridgeUrl = `http://127.0.0.1:${entry.options.bridgePort || 37821}`

async function translate(text, type) {
  const started = performance.now()
  const response = await fetch(`${bridgeUrl}/v1/translate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text, type, source: { title: "Dictionary check", url: "https://example.com/dictionary-check", app: "verification" } }),
  })
  const elapsed = performance.now() - started
  const body = await response.json()
  assert.equal(response.status, 200, `translate ${text} failed: ${JSON.stringify(body)}`)
  return { elapsed, body }
}

const cases = [
  { text: "evolve", type: "word", source: "oald", headword: "evolve", phone: "UK /iˈvɒlv/ US /iˈvɑːlv/", def: "（使）逐渐形成" },
  { text: "evolving", type: "word", source: "oald", headword: "evolve", alias: true, def: "（使）逐渐形成" },
  { text: "bound", type: "word", source: "oald", headword: "bound", phone: "UK /baʊnd/ US /baʊnd/", def: "一定会" },
  { text: "give up", type: "phrase", source: "oald", headword: "give up", def: "放弃" },
  { text: "carry out", type: "phrase", source: "merriam", headword: "carry out", def: "实施" },
]

const timings = []
const results = []
for (const item of cases) {
  const { elapsed, body } = await translate(item.text, item.type)
  const result = body.result
  timings.push(elapsed)
  assert.equal(body.ok, true)
  assert.equal(result.kind, "translation")
  assert.equal(result.provider, "dictionary", `${item.text} should come from a dictionary, got provider=${result.provider}`)
  assert.equal(result.source, item.source, `${item.text} source`)
  assert.equal(result.headword, item.headword, `${item.text} headword`)
  assert.ok(result.senses.length > 0, `${item.text} should have senses`)
  assert.ok(result.examples.length > 0, `${item.text} should have examples`)
  assert.ok(result.translation.length > 0)
  if (item.def) assert.ok(result.senses.flatMap((s) => s.definitions).join(" ").includes(item.def), `${item.text} definition should include ${item.def}`)
  if (item.phone) {
    const phone = `UK ${result.phonetic?.uk} US ${result.phonetic?.us}`
    assert.equal(phone, item.phone, `${item.text} phonetics`)
  }
  // UI-002: alias / morphology hits map silently to the base form, with no "已按原形 … 查询。" hint.
  assert.equal(result.note, undefined, `${item.text} must not show a base-form hint note`)
  assert.equal(result.examples.length <= 3, true, "card examples capped at 3")
  results.push({
    text: item.text,
    type: result.type,
    source: result.source,
    headword: result.headword,
    ms: Number(elapsed.toFixed(1)),
    pos: result.senses.map((s) => s.partOfSpeech).join(","),
    defs: result.senses.flatMap((s) => s.definitions).slice(0, 2),
    examples: result.examples.length,
  })
}

const sorted = [...timings].sort((a, b) => a - b)
console.log("Dictionary-first Translation through the real OpenCode bridge:")
for (const row of results) console.log(" ", JSON.stringify(row))
console.log(`latency: first=${timings[0].toFixed(1)}ms p50=${sorted[Math.floor(sorted.length / 2)].toFixed(1)}ms max=${sorted.at(-1).toFixed(1)}ms`)
assert.ok(timings.every((ms) => ms < 500), "all dictionary translations should be well under 500ms")
console.log("DICTIONARY CHECK PASSED (no AI latency in the translation path)")
