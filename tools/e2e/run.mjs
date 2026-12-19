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

const TOKEN = "test-token-123"
// Not 37821: the real OpenCode plugin may be running there on the dev machine. The extension probes
// its configured bridgeUrl first, so a distinct port keeps this mock test isolated from real history.
const BRIDGE_PORT = 37835

// ---------------------------------------------------------------------------
// Mock OpenCode bridge (same HTTP contract as packages/plugin/src/core/bridge.ts)
// ---------------------------------------------------------------------------
function startMockBridge() {
  const state = { token: TOKEN, requests: [], delayMs: 380, nextId: 0 }
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin
    const cors = origin ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS" } : {}
    const json = (status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), ...cors })
      res.end(body)
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors)
      res.end()
      return
    }
    const url = new URL(req.url, "http://127.0.0.1")
    if (url.pathname === "/v1/health") {
      json(200, { ok: true, name: "english-vocab-bridge", version: "0.1.0-mock", port: BRIDGE_PORT })
      return
    }
    if (!url.pathname.startsWith("/v1/")) {
      json(404, { error: { code: "NOT_FOUND", message: "no route" } })
      return
    }
    if (req.headers.authorization !== `Bearer ${state.token}`) {
      json(401, { error: { code: "UNAUTHORIZED", message: "Invalid or missing bridge token." } })
      return
    }
    if (url.pathname === "/v1/heartbeat") {
      state.heartbeats = (state.heartbeats || 0) + 1
      json(200, { ok: true, serverTime: new Date().toISOString() })
      return
    }
    if (url.pathname === "/v1/status") {
      json(200, { ok: true, version: "0.1.0-mock", eventCount: state.requests.filter((r) => r.path !== "/v1/status").length, goal: "能流畅阅读英文资料，并把英语用到自己的日常学习或工作中。", bridgeUrl: `http://127.0.0.1:${BRIDGE_PORT}` })
      return
    }
    if (req.method === "POST") {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      let body = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
      } catch {
        json(400, { error: { code: "INVALID_JSON", message: "bad json" } })
        return
      }
      state.requests.push({ path: url.pathname, body })
      const createdAt = new Date().toISOString()
      const id = `mock-${++state.nextId}`
      const text = String(body.text || "")
      const isWord = !/\s/.test(text)
      let result
      if (url.pathname === "/v1/translate") {
        await new Promise((resolve) => setTimeout(resolve, state.delayMs))
        if (isWord) {
          const lower = text.toLowerCase().replace(/[^a-z'-]/g, "")
          if (lower === "sponsors" || lower === "sponsor") {
            result = {
              kind: "translation", text, type: "word", headword: "sponsor",
              phonetic: { uk: "/ˈspɒnsə(r)/", us: "/ˈspɑːnsər/" },
              translation: "v. 赞助；主办 n. 赞助商",
              senses: [
                { partOfSpeech: "v.", definitions: ["赞助；资助", "主办；发起"] },
                { partOfSpeech: "n.", definitions: ["赞助商；赞助者"] },
              ],
              examples: [{ en: "Local companies sponsor the community events.", zh: "当地企业赞助社区活动。" }],
              // Simulates a v0.11.0-era record: the UI (UI-002) must suppress this base-form hint.
              note: "已按原形 sponsor 查询。",
              provider: "dictionary", source: "oald", createdAt,
            }
          } else if (lower === "bound") {
            result = {
              kind: "translation", text, type: "word", headword: "bound",
              phonetic: { uk: "/baʊnd/", us: "/baʊnd/" },
              translation: "adj. 一定的；有义务的；v. 束缚；跳跃着前行",
              senses: [
                { partOfSpeech: "adj.", definitions: ["bound to do sth 一定会做某事；有义务做某事", "开往……的；驶往……的"] },
                { partOfSpeech: "v.", definitions: ["bind 的过去式和过去分词", "跳跃着前行；形成……的边界"] },
              ],
              examples: [
                { en: "The prisoner is bound to face his execution.", zh: "那名囚犯必将面临处决。" },
                { en: "The release is bound to be delayed by the failing tests.", zh: "失败的测试必然会导致发布延期。" },
              ],
              note: "在所选句子中，bound to 表示“必定会……”，是非常地道的书面表达。",
              provider: "ai", createdAt,
            }
          } else {
            result = {
              kind: "translation", text, type: "word", headword: lower,
              phonetic: { uk: "/ˌeksɪˈkjuːʃn/", us: "/ˌeksɪˈkjuːʃn/" },
              translation: "n. 处决；执行",
              senses: [{ partOfSpeech: "n.", definitions: ["处决；死刑", "（计划、法律等的）执行，实施"] }],
              examples: [{ en: `The ${lower} of the plan took two weeks.`, zh: "该计划的执行花了两周时间。" }],
              provider: "ai", createdAt,
            }
          }
        } else if (text.toLowerCase().includes("learning modes")) {
          result = {
            kind: "translation", text, type: "phrase", headword: "learning modes",
            phonetic: { uk: "/ˈlɜːnɪŋ məʊdz/", us: "/ˈlɜːrnɪŋ moʊdz/" },
            translation: "学习模式",
            senses: [{ partOfSpeech: "用法", definitions: ["指学习平台或工具提供的不同学习方式，如 Chat、Quiz、Research。"] }],
            examples: [{ en: "The platform supports several learning modes for different goals.", zh: "该平台支持多种学习模式，以适应不同目标。" }],
            provider: "ai", createdAt,
          }
        } else {
          result = {
            kind: "translation", text, type: "sentence", headword: text,
            translation: "那名囚犯必将面临处决。",
            senses: [],
            examples: [],
            note: "bound to 表示“必定会……”，语气比 must 更客观，常用于描述必然发生的结果。",
            provider: "ai", createdAt,
          }
        }
      } else if (url.pathname === "/v1/explain") {
        await new Promise((resolve) => setTimeout(resolve, state.delayMs))
        result = {
          kind: "explain", text, provider: "ai", createdAt,
          markdown: "### 句子意思\n\n直白改写：**The prisoner will certainly be executed.**\n\n### 结构拆解\n\n- `be bound to do sth`：一定会做某事；注定会做某事\n- `face his execution`：面临处决（`face` 在这里是“面对、面临”）\n\n### 语境与语气\n\n`bound to` 比 `must` 更客观，强调结果不可避免；常见于新闻、评论和开发文档中（如 `the build is bound to fail`）。",
        }
      } else if (url.pathname === "/v1/ask") {
        await new Promise((resolve) => setTimeout(resolve, state.delayMs))
        result = {
          kind: "ask", text, question: body.question, provider: "ai", createdAt,
          markdown: `**${body.question}**\n\n这里用 \`be bound to do\`，其中 \`to\` 是不定式符号，后面接动词原形。\n\n- 肯定：The build is bound to fail.\n- 否定：It isn't bound to happen.\n\n它比 \`must\` 更客观，常用于表达“势必、必然会”。`,
        }
      } else {
        json(404, { error: { code: "NOT_FOUND", message: "no route" } })
        return
      }
      json(200, { ok: true, event: { id, text, type: result.type || "sentence", action: url.pathname.slice(4), result, createdAt }, result })
      return
    }
    json(404, { error: { code: "NOT_FOUND", message: "no route" } })
  })
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(BRIDGE_PORT, "127.0.0.1", () => {
      resolve({
        state,
        close: () =>
          new Promise((done) => {
            server.close(() => done())
            server.closeAllConnections?.()
          }),
      })
    })
  })
}

// ---------------------------------------------------------------------------
// Test page server
// ---------------------------------------------------------------------------
const TEST_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>DeepTutor — learning modes demo</title>
<style>
  body { margin: 0; font-family: Georgia, "Times New Roman", serif; color: #1f2937; background: #fbfcfe; }
  main { max-width: 760px; margin: 0 auto; padding: 170px 40px 700px; }
  h1 { font-family: Inter, Arial, sans-serif; font-size: 34px; letter-spacing: -0.02em; margin: 0 0 18px; }
  h2 { font-family: Inter, Arial, sans-serif; font-size: 20px; margin: 38px 0 10px; }
  p { font-size: 19px; line-height: 1.75; margin: 0 0 16px; }
  .muted { color: #64748b; font-size: 15px; }
  code { font-family: Consolas, monospace; font-size: 16px; background: #eef2f7; padding: 1px 5px; border-radius: 5px; }
</style></head>
<body><main>
  <h1>DeepTutor features</h1>
  <p id="p1">DeepTutor is an agent-native learning workspace that supports several learning modes — Chat, Quiz, Research and Visual learning — tailored to your goals.</p>
  <h2>Reading practice</h2>
  <p id="p2">The prisoner is bound to face his execution at dawn, according to the report released on Tuesday.</p>
  <p id="p3">A well-tested build pipeline is bound to catch regressions before they reach production.</p>
  <p class="muted" id="p-zh">这段中文不应触发划词卡片，但它旁边的英文 execution 可以。</p>
  <h2>Notes</h2>
  <p id="p4">Researchers use <code>npm run build</code> to bundle the extension before loading it in the browser.</p>
  <p id="p5">Local companies sponsor the community events, and the sponsors support open-source projects.</p>
</main></body></html>`

function startPageServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    res.end(TEST_HTML)
  })
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }))
  })
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function dragSelect(page, needle) {
  const expected = needle.replace(/\s+/g, " ").trim()
  let last = ""
  for (let attempt = 1; attempt <= 4; attempt += 1) {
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
    if (!rect) throw new Error(`text not found: ${needle}`)
    assert.ok(rect.top > 60 && rect.bottom < 740, `target "${needle}" should be comfortably in viewport, got top=${rect.top}`)
    const y = rect.top + rect.height / 2
    await page.mouse.move(rect.left - 3, y)
    await page.waitForTimeout(50)
    await page.mouse.down()
    await page.waitForTimeout(70)
    for (let i = 1; i <= 16; i += 1) {
      await page.mouse.move(rect.left - 3 + ((rect.width + 6) * i) / 16, y)
      await page.waitForTimeout(16)
    }
    await page.waitForTimeout(70)
    await page.mouse.up()
    await page.waitForTimeout(230)
    last = await page.evaluate(() => (window.getSelection()?.toString() || "").replace(/\s+/g, " ").trim())
    if (last === expected) return rect
    await page.mouse.click(18, 770)
    await page.waitForTimeout(120)
  }
  throw new Error(`dragSelect mismatch for "${needle}", got "${last}"`)
}

const toolbar = (page) => page.locator("#english-vocab-host .ev-toolbar")
const floatBox = (page) => page.locator("#english-vocab-host .ev-float")
const resultBox = (page) => page.locator("#english-vocab-host .ev-result")

async function assertGeometry(page, selectionRect, label) {
  const box = await floatBox(page).boundingBox()
  assert.ok(box, `${label}: float should be visible`)
  const vw = await page.evaluate(() => document.documentElement.clientWidth)
  const vh = await page.evaluate(() => document.documentElement.clientHeight)
  assert.ok(box.x >= 7.5 && box.y >= 7.5, `${label}: float should be inside viewport margins, got x=${box.x}, y=${box.y}`)
  assert.ok(box.x + box.width <= vw - 7.5, `${label}: float should not overflow right, got ${box.x + box.width} > ${vw}`)
  assert.ok(box.y + box.height <= vh - 7.5, `${label}: float should not overflow bottom, got ${box.y + box.height} > ${vh}`)
  const overlaps = !(box.y + box.height <= selectionRect.top - 1 || box.y >= selectionRect.bottom + 1)
  assert.equal(overlaps, false, `${label}: float must not cover the selected text (float y=${box.y}..${box.y + box.height}, selection y=${selectionRect.top}..${selectionRect.bottom})`)
  return box
}

async function waitToolbar(page) {
  await toolbar(page).waitFor({ state: "visible", timeout: 4000 })
}

async function configureExtension(worker, config) {
  await worker.evaluate((cfg) => chrome.storage.local.set({ vocabConfig: cfg }), config)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const bridge = await startMockBridge()
const pageServer = await startPageServer()
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ev-edge-"))
const results = []
let context
let failed = false

try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: false,
    viewport: { width: 1280, height: 800 },
    permissions: ["clipboard-read", "clipboard-write"],
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--no-first-run", "--no-default-browser-check"],
  })
  let worker = context.serviceWorkers()[0]
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10000 })
  const extensionId = new URL(worker.url()).host
  console.log("extension id:", extensionId)

  const page = context.pages()[0] || (await context.newPage())
  await page.goto(pageServer.url)
  await page.waitForLoadState("domcontentloaded")

  // --- Options page pairing ---
  await configureExtension(worker, { bridgeUrl: `http://127.0.0.1:${BRIDGE_PORT}`, token: "" })
  const options = await context.newPage()
  await options.goto(`chrome-extension://${extensionId}/options.html`)
  await options.waitForSelector("#test")
  assert.match(await options.locator("#status-pill").textContent(), /未配对/)
  await options.fill("#bridge-url", `http://127.0.0.1:${BRIDGE_PORT}`)
  await options.fill("#token", TOKEN)
  await options.click("#test")
  await options.waitForFunction(() => document.querySelector("#status-pill")?.textContent?.includes("已连接"), null, { timeout: 8000 })
  const optionsStatus = await options.locator("#status-text").textContent()
  assert.match(optionsStatus, /连接成功/)
  await options.screenshot({ path: path.join(shotDir, "00-options.png") })
  await options.close()
  await page.bringToFront()
  console.log("PASS options pairing:", optionsStatus.trim())

  // --- A1/A3/A4: toolbar, hover, highlight, geometry, copy ---
  const rectPhrase = await page.evaluate(() => {
    const r = document.createRange()
    const p = document.querySelector("#p1")
    const node = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("learning modes"))
    const idx = node.textContent.indexOf("learning modes")
    r.setStart(node, idx)
    r.setEnd(node, idx + "learning modes".length)
    const b = r.getBoundingClientRect()
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }
  })
  await dragSelect(page, "learning modes")
  const selectedText = await page.evaluate(() => window.getSelection().toString().replace(/\s+/g, " ").trim())
  assert.equal(selectedText, "learning modes")
  await waitToolbar(page)
  const labels = await toolbar(page).locator("button[data-action]").evaluateAll((nodes) => nodes.map((n) => n.dataset.action))
  assert.deepEqual(labels, ["copy", "translate", "explain", "ask"])
  assert.equal(await page.locator("#english-vocab-host").getAttribute("data-ev-highlight").then((v) => v === "on"), true)
  await assertGeometry(page, rectPhrase, "toolbar")
  const inactiveBg = await page.locator('#english-vocab-host button[data-action="translate"]').evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.locator('#english-vocab-host button[data-action="translate"]').hover()
  await page.waitForTimeout(200)
  const hoverBg = await page.locator('#english-vocab-host button[data-action="translate"]').evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.notEqual(hoverBg, inactiveBg)
  assert.match(hoverBg, /rgba\(59, 130, 246/)
  await page.screenshot({ path: path.join(shotDir, "01-toolbar-hover.png") })
  results.push("A1/A3/A4a toolbar + hover highlight + geometry + selection highlight")

  await page.locator('#english-vocab-host button[data-action="copy"]').click()
  await page.waitForFunction(() => document.querySelector("#english-vocab-host")?.shadowRoot?.querySelector('button[data-action="copy"] .ev-btn-label')?.textContent === "Copied")
  const clip = await page.evaluate(() => navigator.clipboard.readText())
  assert.equal(clip, "learning modes")
  assert.equal(await page.locator("#english-vocab-host").getAttribute("data-ev-highlight").then((v) => v === "on"), true, "selection highlight must survive clicking the card")
  assert.equal(bridge.state.requests.length, 0, "copy must not write history")
  results.push("A4 Copy writes clipboard, shows Copied, keeps card & highlight, no history event")

  // --- A5: Translation phrase card ---
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-loading").waitFor({ state: "visible", timeout: 2000 })
  const loadingShot = await floatBox(page).boundingBox()
  assert.ok(loadingShot)
  await page.locator("#english-vocab-host .ev-lead").waitFor({ state: "visible", timeout: 5000 })
  assert.equal((await page.locator("#english-vocab-host .ev-lead").textContent()).trim(), "学习模式")
  assert.equal(await page.locator("#english-vocab-host .ev-result .ev-saved").count(), 1)
  assert.equal(await page.locator('#english-vocab-host button[data-action="translate"]').evaluate((el) => el.classList.contains("is-active")), true)
  const translateReq = bridge.state.requests.find((r) => r.path === "/v1/translate")
  assert.equal(translateReq.body.text, "learning modes")
  assert.equal(translateReq.body.type, "phrase")
  assert.match(translateReq.body.context.sentence, /DeepTutor is an agent-native learning workspace/)
  assert.match(translateReq.body.source.title, /DeepTutor/)
  assert.match(translateReq.body.source.url, /^http:\/\/127\.0\.0\.1:/)
  await assertGeometry(page, rectPhrase, "phrase result")
  await page.screenshot({ path: path.join(shotDir, "02-translation-phrase.png") })

  // Clicking Translation again must not duplicate history.
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.waitForTimeout(150)
  assert.equal(bridge.state.requests.filter((r) => r.path === "/v1/translate").length, 1)
  results.push("A5 phrase translation card (loading, translation, saved state, context, no duplicate on re-click)")

  // --- Word translation ---
  const rectBound = await page.evaluate(() => {
    const p = document.querySelector("#p2")
    const node = p.firstChild
    const idx = node.textContent.indexOf("bound")
    const r = document.createRange()
    r.setStart(node, idx)
    r.setEnd(node, idx + 5)
    const b = r.getBoundingClientRect()
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }
  })
  await dragSelect(page, "bound")
  await waitToolbar(page)
  assert.deepEqual(await page.evaluate(() => window.getSelection().toString().trim()), "bound")
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-word").waitFor({ state: "visible", timeout: 5000 })
  assert.equal((await page.locator("#english-vocab-host .ev-word").textContent()).trim(), "bound")
  const phon = await page.locator("#english-vocab-host .ev-phon").textContent()
  assert.match(phon, /UK\s*\/baʊnd\//)
  assert.match(phon, /US\s*\/baʊnd\//)
  assert.equal(await page.locator("#english-vocab-host .ev-sense").count(), 2)
  assert.equal(await page.locator("#english-vocab-host .ev-example").count(), 2)
  assert.match(await page.locator("#english-vocab-host .ev-note").textContent(), /bound to/)
  const wordReq = bridge.state.requests.filter((r) => r.path === "/v1/translate")[1]
  assert.equal(wordReq.body.type, "word")
  assert.match(wordReq.body.context.sentence, /The prisoner is bound to face his execution/)
  const wordBox = await assertGeometry(page, rectBound, "word result")
  await page.screenshot({ path: path.join(shotDir, "03-translation-word.png") })
  results.push(`A5 word card rendered at ${Math.round(wordBox.x)},${Math.round(wordBox.y)} ${Math.round(wordBox.width)}x${Math.round(wordBox.height)}`)

  // --- Explain with context ---
  await page.locator('#english-vocab-host button[data-action="explain"]').click()
  await page.locator("#english-vocab-host .ev-loading").waitFor({ state: "visible", timeout: 2000 })
  await page.locator("#english-vocab-host .ev-md h4").first().waitFor({ state: "visible", timeout: 5000 })
  const explainText = await page.locator("#english-vocab-host .ev-md").innerText()
  assert.match(explainText, /句子意思/)
  assert.match(explainText, /be bound to do sth/)
  assert.equal(await page.locator('#english-vocab-host button[data-action="explain"]').evaluate((el) => el.classList.contains("is-active")), true)
  const explainReq = bridge.state.requests.find((r) => r.path === "/v1/explain")
  assert.match(explainReq.body.context.sentence, /The prisoner is bound to face his execution/)
  await assertGeometry(page, rectBound, "explain result")
  await page.screenshot({ path: path.join(shotDir, "04-explain.png") })
  results.push("A7 Explain card renders markdown with context")

  // --- Ask AI ---
  await page.locator('#english-vocab-host button[data-action="ask"]').click()
  const askInput = page.locator("#english-vocab-host .ev-ask-input")
  await askInput.waitFor({ state: "visible", timeout: 2000 })
  await askInput.fill("bound to 是什么结构？")
  await askInput.press("Enter")
  await page.locator("#english-vocab-host .ev-ask-item").first().waitFor({ state: "visible", timeout: 5000 })
  const askText = await page.locator("#english-vocab-host .ev-ask-item").first().innerText()
  assert.match(askText, /bound to 是什么结构/)
  assert.match(askText, /be bound to do/)
  const askReq = bridge.state.requests.find((r) => r.path === "/v1/ask")
  assert.equal(askReq.body.question, "bound to 是什么结构？")
  assert.match(askReq.body.previous, /be bound to do sth/)
  const followUp = page.locator("#english-vocab-host .ev-ask-input")
  await followUp.fill("再给一个开发场景的例句")
  await followUp.press("Enter")
  await page.waitForFunction(() => document.querySelector("#english-vocab-host")?.shadowRoot?.querySelectorAll(".ev-ask-item").length === 2, null, { timeout: 6000 })
  assert.match(await page.locator("#english-vocab-host .ev-ask-item").nth(1).innerText(), /再给一个开发场景的例句/)
  assert.equal(await page.locator("#english-vocab-host").getAttribute("data-ev-highlight").then((v) => v === "on"), true)
  await assertGeometry(page, rectBound, "ask result")
  await page.screenshot({ path: path.join(shotDir, "05-ask.png") })
  results.push("A8 Ask AI answers, records question + previous explanation, supports follow-up")

  // --- Close by clicking outside ---
  await page.mouse.click(20, 760)
  await page.waitForTimeout(120)
  assert.equal(await toolbar(page).isVisible(), false)
  assert.equal(await page.locator("#english-vocab-host").getAttribute("data-ev-highlight").then((v) => v === "on"), false)
  results.push("A3 click outside closes card and clears highlight")

  // --- Chinese selection must not trigger ---
  await dragSelect(page, "划词卡片")
  await page.waitForTimeout(150)
  assert.equal(await toolbar(page).isVisible(), false)
  results.push("A2 Chinese selection ignored")

  // --- Error path + Retry ---
  await configureExtension(worker, { bridgeUrl: `http://127.0.0.1:${BRIDGE_PORT}`, token: "wrong-token" })
  const before = bridge.state.requests.length
  await dragSelect(page, "execution")
  await waitToolbar(page)
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-error").waitFor({ state: "visible", timeout: 5000 })
  const errText = await page.locator("#english-vocab-host .ev-error").innerText()
  assert.match(errText, /Couldn't finish that/)
  assert.match(errText, /token/i)
  assert.equal(bridge.state.requests.length, before, "failed request must not record history")
  await page.screenshot({ path: path.join(shotDir, "06-error.png") })
  await configureExtension(worker, { bridgeUrl: `http://127.0.0.1:${BRIDGE_PORT}`, token: TOKEN })
  await page.locator("#english-vocab-host .ev-error .ev-action.is-primary").click()
  await page.locator("#english-vocab-host .ev-word").waitFor({ state: "visible", timeout: 5000 })
  assert.equal((await page.locator("#english-vocab-host .ev-word").textContent()).trim(), "execution")
  results.push("A6 wrong token shows error card; Retry succeeds after fixing token; failures not recorded")

  // --- Scroll and Esc close ---
  await page.mouse.move(200, 300)
  await page.mouse.wheel(0, 120)
  await page.waitForTimeout(200)
  assert.equal(await toolbar(page).isVisible(), false, "scrolling the page should close the card")
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(150)
  await page.mouse.click(200, 700)
  await dragSelect(page, "execution")
  await waitToolbar(page)
  await page.keyboard.press("Escape")
  await page.waitForTimeout(100)
  assert.equal(await toolbar(page).isVisible(), false, "Esc should close the card")
  results.push("A3 scroll + Esc close card")

  // --- UI-001 / UI-002: silent alias dictionary card, no bullet markers, no base-form hint ---
  await page.mouse.click(200, 740)
  await dragSelect(page, "sponsors")
  await waitToolbar(page)
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-word").waitFor({ state: "visible", timeout: 5000 })
  assert.equal((await page.locator("#english-vocab-host .ev-word").textContent()).trim(), "sponsor")
  assert.equal(await page.locator("#english-vocab-host .ev-note").count(), 0, "UI-002: old base-form hint must not render")
  const defsStyle = await page.locator("#english-vocab-host .ev-defs").first().evaluate((el) => {
    const style = getComputedStyle(el)
    return { listStyleType: style.listStyleType, paddingLeft: style.paddingLeft }
  })
  assert.equal(defsStyle.listStyleType, "none", "UI-001: sense definitions must not show bullet markers")
  assert.equal(defsStyle.paddingLeft, "0px", "UI-001: no leftover marker indentation")
  assert.match(await page.locator("#english-vocab-host .ev-result .ev-saved").textContent(), /Saved to English Learning · 牛津高阶/)
  await page.screenshot({ path: path.join(shotDir, "07-dictionary-alias.png") })
  results.push("UI-001/UI-002: dictionary alias card has no sense bullets and hides the base-form hint")

  // --- Stale content script after extension reload: friendly refresh card, then reload recovers ---
  await worker.evaluate(() => {
    setTimeout(() => chrome.runtime.reload(), 30)
  }).catch(() => undefined)
  await page.waitForTimeout(1600)
  await page.locator('#english-vocab-host button[data-action="explain"]').click()
  await page.locator("#english-vocab-host .ev-error").waitFor({ state: "visible", timeout: 4000 })
  const stale = await page.locator("#english-vocab-host .ev-error").evaluate((el) => ({
    code: el.dataset.code,
    title: el.querySelector(".ev-error-title")?.textContent?.trim(),
    message: el.querySelector(".ev-error-msg")?.textContent?.trim(),
    primary: el.querySelector(".ev-action.is-primary")?.textContent?.trim(),
  }))
  assert.equal(stale.code, "EXTENSION_CONTEXT_INVALIDATED")
  assert.equal(stale.title, "This page needs a refresh")
  assert.match(stale.message, /扩展已更新或重新加载/)
  assert.equal(stale.primary, "Reload page")
  assert.equal(
    await page.locator('#english-vocab-host button[data-action="explain"]').evaluate((el) => el.classList.contains("is-active")),
    true,
    "the action that hit the stale context should stay highlighted",
  )
  await page.waitForTimeout(220) // let the 120ms active-button color transition settle for the screenshot
  await page.screenshot({ path: path.join(shotDir, "08-extension-reloaded.png") })
  await Promise.all([page.waitForLoadState("domcontentloaded", { timeout: 8000 }), page.locator("#english-vocab-host .ev-error .ev-action.is-primary").click()])
  await page.locator("#p2").waitFor({ state: "visible", timeout: 5000 })
  await page.waitForTimeout(700)
  await dragSelect(page, "bound")
  await waitToolbar(page)
  await page.locator('#english-vocab-host button[data-action="translate"]').click()
  await page.locator("#english-vocab-host .ev-word").waitFor({ state: "visible", timeout: 5000 })
  assert.equal((await page.locator("#english-vocab-host .ev-word").textContent()).trim(), "bound")
  results.push("stale content script shows friendly Reload page card; reloading recovers with the new extension build")

  // --- Summary of mock requests ---
  const counts = bridge.state.requests.reduce((acc, r) => ((acc[r.path] = (acc[r.path] || 0) + 1), acc), {})
  console.log("mock requests:", JSON.stringify(counts))
  console.log("ALL UI CHECKS PASSED")
  for (const line of results) console.log("  ✓", line)
} catch (error) {
  failed = true
  console.error("E2E FAILED:", error && error.stack ? error.stack : error)
  try {
    const pages = context ? context.pages() : []
    if (pages[0]) await pages[0].screenshot({ path: path.join(shotDir, "99-failure.png") })
  } catch {}
} finally {
  if (context) await context.close().catch(() => {})
  await bridge.close()
  await new Promise((resolve) => pageServer.server.close(resolve))
  fs.rmSync(profile, { recursive: true, force: true })
  process.exitCode = failed ? 1 : 0
}
