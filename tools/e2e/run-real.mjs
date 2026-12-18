import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import assert from "node:assert/strict"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../..")
const extDir = path.join(repo, "packages", "extension")
const shotDir = path.join(repo, "docs", "screenshots")
fs.mkdirSync(shotDir, { recursive: true })

const configPath = path.join(os.homedir(), ".config", "opencode", "opencode.json")
const config = JSON.parse(fs.readFileSync(configPath, "utf8"))
const entry = config.plugins.find((item) => typeof item === "object" && String(item.package).includes("packages/plugin"))
assert.ok(entry, "plugin entry missing in ~/.config/opencode/opencode.json")
const token = entry.options.bridgeToken
const bridgePort = entry.options.bridgePort || 37821
const bridgeUrl = `http://127.0.0.1:${bridgePort}`

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Real AI reading test — DeepTutor</title>
<style>
body{margin:0;font-family:Georgia,serif;color:#1f2937;background:#fbfcfe}main{max-width:760px;margin:0 auto;padding:170px 40px 500px}
h1{font-family:Inter,Arial,sans-serif;font-size:34px;letter-spacing:-.02em;margin:0 0 18px}p{font-size:19px;line-height:1.75;margin:0 0 16px}
.muted{color:#64748b;font-size:15px}
</style></head><body><main>
<h1>DeepTutor features</h1>
<p id="p1">DeepTutor is an agent-native learning workspace that supports several learning modes — Chat, Quiz, Research and Visual learning — tailored to your goals.</p>
<p id="p2">The prisoner is bound to face his execution at dawn, according to the report released on Tuesday.</p>
<p class="muted">Note: slow real model calls can take 10–30 seconds each.</p>
</main></body></html>`

const pageServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
  res.end(HTML)
})
await new Promise((resolve) => pageServer.listen(0, "127.0.0.1", resolve))
const pageUrl = `http://127.0.0.1:${pageServer.address().port}/`

async function dragSelect(page, needle) {
  const rect = await page.evaluate((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const index = node.textContent.indexOf(needle)
      if (index >= 0) {
        const range = document.createRange()
        range.setStart(node, index)
        range.setEnd(node, index + needle.length)
        const r = range.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      }
    }
    return null
  }, needle)
  assert.ok(rect, `text not found: ${needle}`)
  const y = rect.top + rect.height / 2
  await page.mouse.move(rect.left - 2, y)
  await page.mouse.down()
  await page.mouse.move(rect.left + 2, y, { steps: 3 })
  await page.mouse.move(rect.right - 2, y, { steps: 10 })
  await page.mouse.move(rect.right + 2, y, { steps: 2 })
  await page.mouse.up()
  await page.waitForTimeout(180)
  return rect
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ev-real-"))
let context
let failed = false
const started = Date.now()

try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--no-first-run", "--no-default-browser-check"],
  })
  let worker = context.serviceWorkers()[0]
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10000 })
  const extensionId = new URL(worker.url()).host
  await worker.evaluate((cfg) => chrome.storage.local.set({ vocabConfig: cfg }), { bridgeUrl, token })

  // Verify the options page talks to the REAL OpenCode plugin bridge.
  const options = await context.newPage()
  await options.goto(`chrome-extension://${extensionId}/options.html`)
  await options.waitForFunction(() => document.querySelector("#status-pill")?.textContent?.includes("已连接"), null, { timeout: 10000 })
  console.log("real bridge connected:", (await options.locator("#status-text").textContent()).trim())
  await options.close()

  const page = context.pages()[0] || (await context.newPage())
  await page.goto(pageUrl)
  await page.locator("#p2").waitFor()

  // 1) Dictionary-first Translation through the real OpenCode plugin + bridge (no AI call).
  const t0 = Date.now()
  const rect = await dragSelect(page, "bound")
  await page.locator("#english-vocab-host .ev-toolbar").waitFor({ state: "visible" })
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-word").waitFor({ state: "visible", timeout: 5000 })
  const translateMs = Date.now() - t0
  const word = (await page.locator("#english-vocab-host .ev-word").textContent()).trim()
  const phon = (await page.locator("#english-vocab-host .ev-phon").textContent()).trim()
  const senses = await page.locator("#english-vocab-host .ev-sense").count()
  const examples = await page.locator("#english-vocab-host .ev-example").count()
  const savedText = (await page.locator("#english-vocab-host .ev-result .ev-saved").textContent()).trim()
  assert.equal(word.toLowerCase(), "bound")
  assert.ok(translateMs < 3000, `dictionary translation should be fast, took ${translateMs}ms`)
  assert.match(phon, /UK/)
  assert.match(phon, /US/)
  assert.match(phon, /baʊnd/)
  assert.ok(senses >= 2, "expected OALD sense groups (adj. / v. / n.)")
  assert.ok(examples >= 1, "expected at least one example")
  assert.equal(await page.locator("#english-vocab-host .ev-summary").count(), 0, "dictionary word hides duplicate summary")
  assert.match(savedText, /Saved to Vocabulary · 牛津高阶/)
  const box = await page.locator("#english-vocab-host .ev-float").boundingBox()
  assert.ok(box.x >= 8 && box.y >= 8 && box.x + box.width <= 1272 && box.y + box.height <= 792, `card inside viewport: box=${JSON.stringify(box)}`)
  assert.ok(
    box.y + box.height <= rect.top - 1 || box.y >= rect.bottom + 1,
    `card must not cover selection: float bottom=${box.y + box.height}, selection top=${rect.top}, gap=${rect.top - (box.y + box.height)}`,
  )
  console.log(`real dictionary translate OK in ${translateMs}ms:`, word, "|", phon, "| senses", senses, "| examples", examples, "|", savedText)
  await page.screenshot({ path: path.join(shotDir, "10-real-translation.png") })

  // 2) Explain with context using the real model.
  const t1 = Date.now()
  await page.locator('#english-vocab-host button[data-action="explain"]').click()
  await page.locator("#english-vocab-host .ev-md").waitFor({ state: "visible", timeout: 110000 })
  const explain = await page.locator("#english-vocab-host .ev-md").innerText()
  assert.ok(explain.length > 40, "explanation should be substantive")
  assert.ok(/[\u4e00-\u9fff]/.test(explain), "explanation should be in Chinese")
  assert.match(explain.toLowerCase(), /bound|处决|囚犯|execution|prisoner|必/)
  assert.equal(await page.locator("#english-vocab-host .ev-result .ev-saved").count(), 1)
  console.log(`real explain OK in ${((Date.now() - t1) / 1000).toFixed(1)}s:`, explain.replace(/\s+/g, " ").slice(0, 120))
  await page.screenshot({ path: path.join(shotDir, "11-real-explain.png") })

  // 3) Ask AI follow-up using the real model.
  const t2 = Date.now()
  await page.locator('#english-vocab-host button[data-action="ask"]').click()
  const input = page.locator("#english-vocab-host .ev-ask-input")
  await input.fill("请再给一个软件开发场景的例句，并翻译。")
  await input.press("Enter")
  await page.locator("#english-vocab-host .ev-ask-item").first().waitFor({ state: "visible", timeout: 110000 })
  const answer = await page.locator("#english-vocab-host .ev-ask-item").first().innerText()
  assert.ok(/[\u4e00-\u9fff]/.test(answer), "answer should be in Chinese")
  assert.ok(answer.length > 40, "answer should be substantive")
  console.log(`real ask OK in ${((Date.now() - t2) / 1000).toFixed(1)}s:`, answer.replace(/\s+/g, " ").slice(0, 140))
  await page.screenshot({ path: path.join(shotDir, "12-real-ask.png") })

  // 4) Real history now contains the recorded events.
  const headers = { Authorization: `Bearer ${token}` }
  const list = await (await fetch(`${bridgeUrl}/v1/history?query=bound`, { headers })).json()
  assert.ok(list.total >= 3, `expected >= 3 recorded 'bound' events, got ${list.total}`)
  assert.equal(list.items[0].key, "bound")
  assert.equal(list.items[0].lastAction, "ask")
  console.log("real history OK:", JSON.stringify({ total: list.total, boundCount: list.items[0].count, lastAction: list.items[0].lastAction }))
  const status = await (await fetch(`${bridgeUrl}/v1/status`, { headers })).json()
  console.log("bridge status:", JSON.stringify({ version: status.version, eventCount: status.eventCount, goal: status.goal }))

  console.log(`REAL E2E PASSED in ${((Date.now() - started) / 1000).toFixed(1)}s`)
} catch (error) {
  failed = true
  console.error("REAL E2E FAILED:", error && error.stack ? error.stack : error)
  try {
    const pages = context ? context.pages() : []
    if (pages[0]) await pages[0].screenshot({ path: path.join(shotDir, "99-real-failure.png") })
  } catch {}
} finally {
  if (context) await context.close().catch(() => {})
  await new Promise((resolve) => pageServer.close(resolve))
  fs.rmSync(profile, { recursive: true, force: true })
  process.exitCode = failed ? 1 : 0
}
