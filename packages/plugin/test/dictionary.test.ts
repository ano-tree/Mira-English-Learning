import { strict as assert } from "node:assert"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { Dictionary, morphologyCandidates, normalizeLookupKey } from "../src/core/dictionary.ts"

interface FixtureEntry {
  source: "oald" | "merriam"
  normalized: string
  headword: string
  uk?: string
  us?: string
  senses: Array<{ partOfSpeech: string; definitions: string[] }>
  examples: Array<{ en: string; zh: string }>
}

function makeFixture(entries: FixtureEntry[], aliases: Array<{ source: "oald" | "merriam"; normalized: string; target: string }> = []) {
  const dir = mkdtempSync(join(tmpdir(), "ev-dict-test-"))
  const path = join(dir, "dictionary.sqlite")
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE entries (
      source TEXT NOT NULL, normalized TEXT NOT NULL, headword TEXT NOT NULL,
      phonetic_uk TEXT, phonetic_us TEXT, senses_json TEXT NOT NULL, examples_json TEXT NOT NULL,
      PRIMARY KEY (source, normalized)
    );
    CREATE TABLE aliases (source TEXT NOT NULL, normalized TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (source, normalized));
  `)
  const insertEntry = db.prepare(
    "INSERT INTO entries(source, normalized, headword, phonetic_uk, phonetic_us, senses_json, examples_json) VALUES (?,?,?,?,?,?,?)",
  )
  for (const entry of entries) {
    insertEntry.run(
      entry.source,
      entry.normalized,
      entry.headword,
      entry.uk ?? null,
      entry.us ?? null,
      JSON.stringify(entry.senses),
      JSON.stringify(entry.examples),
    )
  }
  const insertAlias = db.prepare("INSERT INTO aliases(source, normalized, target) VALUES (?,?,?)")
  for (const alias of aliases) insertAlias.run(alias.source, alias.normalized, alias.target)
  db.close()
  const dictionary = new Dictionary(path)
  return { dictionary, path, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function sampleFixture() {
  return makeFixture(
    [
      {
        source: "oald",
        normalized: "evolve",
        headword: "evolve",
        uk: "/iˈvɒlv/",
        us: "/iˈvɑːlv/",
        senses: [{ partOfSpeech: "v.", definitions: ["（使）逐渐形成，逐步发展", "进化；演变"] }],
        examples: [{ en: "The idea evolved from a drawing.", zh: "这个想法源于一幅画。" }],
      },
      {
        source: "merriam",
        normalized: "evolve",
        headword: "evolve",
        us: "/ɪˈvɑːlv/",
        senses: [{ partOfSpeech: "v.", definitions: ["（韦氏）进化；逐渐演变"] }],
        examples: [{ en: "Birds evolved from dinosaurs.", zh: "鸟类由恐龙进化而来。" }],
      },
      {
        source: "merriam",
        normalized: "give up",
        headword: "give up",
        senses: [{ partOfSpeech: "phr. v.", definitions: ["投降；认输；放弃", "停止做（某事）"] }],
        examples: [{ en: "She doesn't give up easily.", zh: "她不轻易认输。" }],
      },
      {
        source: "merriam",
        normalized: "serendipity",
        headword: "serendipity",
        us: "/ˌserənˈdɪpəti/",
        senses: [{ partOfSpeech: "n.", definitions: ["意外发现珍奇事物的运气；机缘巧合"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "use",
        headword: "use",
        uk: "/juːz/",
        us: "/juːz/",
        senses: [{ partOfSpeech: "v.", definitions: ["使用；利用"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "run",
        headword: "run",
        senses: [{ partOfSpeech: "v.", definitions: ["跑；奔跑"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "mode",
        headword: "mode",
        senses: [{ partOfSpeech: "n.", definitions: ["模式；方式"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "box",
        headword: "box",
        senses: [{ partOfSpeech: "n.", definitions: ["盒；箱"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "study",
        headword: "study",
        senses: [{ partOfSpeech: "v.", definitions: ["学习；研究"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "shared",
        headword: "shared (oald)",
        senses: [{ partOfSpeech: "adj.", definitions: ["牛津来源"] }],
        examples: [],
      },
      {
        source: "merriam",
        normalized: "shared",
        headword: "shared (merriam)",
        senses: [{ partOfSpeech: "adj.", definitions: ["韦氏来源"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "broken",
        headword: "broken",
        senses: [],
        examples: [{ en: "Only an example survives parsing.", zh: "只有例句。" }],
      },
    ],
    [
      { source: "oald", normalized: "evolving", target: "evolve" },
      { source: "oald", normalized: "studies", target: "study" },
    ],
  )
}

test("dictionary lookup prefers OALD, resolves aliases, then morphology, then Merriam", () => {
  const fixture = sampleFixture()
  try {
    const { dictionary } = fixture
    const evolve = dictionary.lookup("evolve", "word")
    assert.ok(evolve)
    assert.equal(evolve.source, "oald")
    assert.equal(evolve.headword, "evolve")
    assert.equal(evolve.match, "exact")
    assert.deepEqual(evolve.phonetic, { uk: "/iˈvɒlv/", us: "/iˈvɑːlv/" })
    assert.equal(evolve.senses[0].definitions[0], "（使）逐渐形成，逐步发展")
    assert.equal(evolve.examples[0].en, "The idea evolved from a drawing.")

    const upper = dictionary.lookup("  EVOLVE  ", "word")
    assert.equal(upper?.source, "oald")

    const alias = dictionary.lookup("evolving", "word")
    assert.equal(alias?.source, "oald")
    assert.equal(alias?.headword, "evolve")
    assert.equal(alias?.match, "alias")

    for (const [input, expected] of [
      ["used", "use"],
      ["running", "run"],
      ["modes", "mode"],
      ["boxes", "box"],
      ["studies", "study"],
    ] as const) {
      const hit = dictionary.lookup(input, "word")
      assert.equal(hit?.headword, expected, `${input} should resolve to ${expected}`)
      assert.equal(hit?.match, input === "studies" ? "alias" : "morphology")
    }

    // Only Merriam has it: OALD miss falls through to the second dictionary.
    const serendipity = dictionary.lookup("serendipity", "word")
    assert.equal(serendipity?.source, "merriam")
    assert.equal(serendipity?.phonetic?.us, "/ˌserənˈdɪpəti/")
    assert.equal(serendipity?.phonetic?.uk, undefined)

    // Both sources contain "shared": OALD always wins, regardless of insertion order.
    const shared = dictionary.lookup("shared", "word")
    assert.equal(shared?.source, "oald")
    assert.equal(shared?.headword, "shared (oald)")

    // Phrases stay exact (no morphology) and can come from Merriam.
    const phrase = dictionary.lookup("Give  Up", "phrase")
    assert.equal(phrase?.source, "merriam")
    assert.equal(phrase?.headword, "give up")
    assert.equal(phrase?.match, "exact")
    assert.equal(phrase?.senses[0].partOfSpeech, "phr. v.")

    assert.equal(dictionary.lookup("learning modes", "phrase"), undefined)
    assert.equal(dictionary.lookup("idempotent", "word"), undefined)
    assert.equal(dictionary.lookup("   ", "word"), undefined)

    // A row with no senses but valid examples is still representable; a row with corrupt data isn't.
    const exampleOnly = dictionary.lookup("broken", "word")
    assert.equal(exampleOnly?.senses.length, 0)
    assert.equal(exampleOnly?.examples.length, 1)

    const stats = dictionary.stats()
    assert.equal(stats.entries, 12)
    assert.equal(stats.aliases, 2)
    assert.deepEqual(stats.bySource, { merriam: 4, oald: 8 })
  } finally {
    fixture.dictionary.close()
    fixture.cleanup()
  }
})

test("dictionary handles corrupt JSON, missing files and repeated close", () => {
  const fixture = makeFixture([
    { source: "oald", normalized: "bad", headword: "bad", senses: [{ partOfSpeech: "n.", definitions: ["好"] }], examples: [] },
  ])
  try {
    // Overwrite one row with malformed JSON to make sure lookup degrades to a miss.
    const db = new DatabaseSync(fixture.path)
    db.prepare("UPDATE entries SET senses_json = ?, examples_json = ? WHERE normalized = 'bad'").run("{oops", "[]")
    db.close()
    const dict = new Dictionary(fixture.path)
    assert.equal(dict.lookup("bad", "word"), undefined)
    dict.close()
    dict.close()
    fixture.dictionary.close()
  } finally {
    fixture.cleanup()
  }
  assert.throws(() => new Dictionary(join(tmpdir(), "__no_such_dictionary__.sqlite")), /not found/i)
})

test("a real Merriam article is preferred over an OALD redirect to a less precise root", () => {
  const fixture = makeFixture(
    [
      {
        source: "oald",
        normalized: "latent",
        headword: "latent",
        senses: [{ partOfSpeech: "adj.", definitions: ["潜在的；潜伏的"] }],
        examples: [],
      },
      {
        source: "merriam",
        normalized: "latency",
        headword: "latency",
        senses: [{ partOfSpeech: "n.", definitions: ["潜伏；潜在因素；（计算机）延迟"] }],
        examples: [],
      },
      {
        source: "oald",
        normalized: "carry sth↔out",
        headword: "carry sth↔out",
        senses: [{ partOfSpeech: "phr. v.", definitions: ["实施；执行；完成"] }],
        examples: [],
      },
      {
        source: "merriam",
        normalized: "carry out",
        headword: "carry out",
        senses: [{ partOfSpeech: "phr. v.", definitions: ["实施；完成"] }],
        examples: [],
      },
    ],
    [
      { source: "oald", normalized: "latency", target: "latent" },
      { source: "oald", normalized: "carry out", target: "carry sth↔out" },
    ],
  )
  try {
    const latency = fixture.dictionary.lookup("latency", "word")
    assert.equal(latency?.source, "merriam")
    assert.equal(latency?.headword, "latency")
    assert.equal(latency?.match, "exact")
    assert.equal(latency?.senses[0].definitions[0], "潜伏；潜在因素；（计算机）延迟")

    const carryOut = fixture.dictionary.lookup("carry out", "phrase")
    assert.equal(carryOut?.source, "merriam")
    assert.equal(carryOut?.headword, "carry out")
    assert.equal(carryOut?.senses[0].definitions[0], "实施；完成")
  } finally {
    fixture.dictionary.close()
    fixture.cleanup()
  }
})

test("normalization and morphology helpers", () => {
  assert.equal(normalizeLookupKey("  Give   Up "), "give up")
  assert.equal(morphologyCandidates("studies")[0], "study")
  assert.ok(morphologyCandidates("used").indexOf("use") < morphologyCandidates("used").indexOf("us"))
  assert.ok(morphologyCandidates("running").includes("run"))
  assert.ok(morphologyCandidates("modes").includes("mode"))
  assert.ok(morphologyCandidates("boxes").includes("box"))
})
