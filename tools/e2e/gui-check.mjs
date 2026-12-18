import path from "node:path"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { createServer } from "../../packages/plugin/node_modules/vite/dist/node/index.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, "../..")
const shotDir = path.join(repo, "docs", "screenshots")
fs.mkdirSync(shotDir, { recursive: true })

const server = await createServer({
  configFile: path.join(repo, "packages", "plugin", "test", "gui-harness", "vite.config.ts"),
  logLevel: "warn",
})
await server.listen()
const url = server.resolvedUrls?.local?.[0]
assert.ok(url, "vite harness url missing")
console.log("harness:", url)

let browser
let failed = false
const checks = []

try {
  browser = await chromium.launch({ executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true })
  const context = await browser.newContext({ viewport: { width: 380, height: 780 }, colorScheme: "light", permissions: ["clipboard-read", "clipboard-write"] })
  const page = await context.newPage()
  const consoleErrors = []
  page.on("pageerror", (error) => consoleErrors.push(String(error)))
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text())
  })
  await page.goto(url)
  await page.locator(".evp-root").waitFor({ state: "visible", timeout: 10000 })
  await page.locator(".evp-row").first().waitFor({ state: "visible", timeout: 5000 })

  // 1. Initial list, grouping, count
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "6")
  assert.equal(await page.locator(".evp-row").count(), 6)
  const boundRow = page.locator(".evp-row", { hasText: "bound" }).first()
  assert.match(await boundRow.innerText(), /×3/)
  assert.match(await boundRow.innerText(), /ask/)
  const groupLabels = await page.locator(".evp-group-label").allInnerTexts()
  assert.equal(groupLabels[0].toLowerCase(), "today", `first group should be Today, got ${groupLabels.join(" | ")}`)
  assert.ok(groupLabels.some((label) => label.toLowerCase() === "yesterday"), `expected Yesterday group, got ${groupLabels.join(" | ")}`)
  assert.ok(groupLabels.length >= 3, "expected a third date group for older entries")
  const menu = await page.evaluate(() => window.__harness.menu)
  assert.equal(menu.menu, "session.panel")
  assert.equal(menu.title, "Vocabulary")
  assert.equal(menu.icon, "graduation-cap")
  assert.equal(menu.opened, true)
  await page.screenshot({ path: path.join(shotDir, "20-gui-history.png") })
  checks.push("initial list: 6 aggregated rows from 8 events, groups " + groupLabels.join(" / ") + ", menu item registered")

  // 2. Search
  const search = page.locator(".evp-search")
  await search.fill("bound")
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 2, null, { timeout: 4000 })
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "2")
  assert.match(await page.locator(".evp-row").first().innerText(), /bound/)
  assert.match(await page.locator(".evp-row").nth(1).innerText(), /The prisoner is bound/)
  await search.fill("session token")
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 1, null, { timeout: 4000 })
  assert.match(await page.locator(".evp-row").innerText(), /bound/)
  await search.fill("zzzz-no-result")
  await page.locator(".evp-empty").waitFor({ state: "visible", timeout: 4000 })
  assert.match(await page.locator(".evp-empty").innerText(), /No matching entries/)
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "0")
  await search.fill("")
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 6, null, { timeout: 4000 })
  checks.push("search by word and by preview text, empty state")

  // 3. Type filters
  await page.locator(".evp-chip", { hasText: "Words" }).click()
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 4, null, { timeout: 4000 })
  assert.equal(await page.locator(".evp-row", { hasText: "learning modes" }).count(), 0)
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "4")
  await page.locator(".evp-chip", { hasText: "Phrases" }).click()
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 1, null, { timeout: 4000 })
  assert.match(await page.locator(".evp-row").innerText(), /learning modes/)
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "1")
  await page.locator(".evp-chip", { hasText: "Sentences" }).click()
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 1, null, { timeout: 4000 })
  assert.match(await page.locator(".evp-row").innerText(), /The prisoner is bound/)
  await page.locator(".evp-chip", { hasText: "All" }).click()
  await page.waitForFunction(() => document.querySelectorAll(".evp-row").length === 6, null, { timeout: 4000 })
  checks.push("type filters Words=4 / Phrases=1 / Sentences=1, badge counts unique entries")

  // 4. Ask detail + copy
  await page.locator(".evp-row", { hasText: "bound" }).first().click()
  await page.locator(".evp-detail").waitFor({ state: "visible", timeout: 4000 })
  assert.equal((await page.locator(".evp-detail-title").textContent()).trim(), "bound")
  assert.match(await page.locator(".evp-question").innerText(), /请再给一个软件开发场景的例句/)
  assert.match(await page.locator(".evp-md").innerText(), /session token/)
  assert.match(await page.locator(".evp-context").innerText(), /Reading practice — DeepTutor/)
  assert.match(await page.locator(".evp-context").innerText(), /https:\/\/example\.com\/reading/)
  await page.screenshot({ path: path.join(shotDir, "21-gui-detail-ask.png") })
  await page.locator(".evp-detail-actions .evp-btn").click()
  await page.waitForFunction(() => document.querySelector(".evp-detail-actions .evp-btn")?.textContent?.trim() === "Copied", null, { timeout: 2000 })
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.match(copied, /session token in localStorage/)
  checks.push("ask detail renders question, markdown, context, source; Copy result works")

  // 5. Translation detail
  await page.locator(".evp-back").click()
  await page.locator(".evp-row", { hasText: "idempotent" }).click()
  await page.locator(".evp-detail-title").waitFor({ state: "visible", timeout: 4000 })
  assert.equal((await page.locator(".evp-detail-title").textContent()).trim(), "idempotent")
  assert.match(await page.locator(".evp-phonetic").innerText(), /UK/)
  assert.match(await page.locator(".evp-phonetic").innerText(), /ˌaɪdəmˈpəʊtənt/)
  assert.match(await page.locator(".evp-detail-meta").innerText(), /韦氏高阶/)
  assert.equal(await page.locator(".evp-translation").count(), 0, "dictionary detail hides duplicate summary")
  assert.equal(await page.locator(".evp-sense").count(), 1)
  assert.equal(await page.locator(".evp-sense-list li").first().innerText(), "（计算机）幂等的：同一操作执行一次或多次，效果相同")
  const senseListStyle = await page.locator(".evp-sense-list").first().evaluate((el) => {
    const style = getComputedStyle(el)
    return { listStyleType: style.listStyleType, paddingLeft: style.paddingLeft }
  })
  assert.equal(senseListStyle.listStyleType, "none", "UI-001: no bullet marker before senses")
  assert.equal(senseListStyle.paddingLeft, "0px", "UI-001: no leftover marker indentation")
  assert.equal(await page.locator(".evp-example").count(), 1)
  assert.equal(await page.locator(".evp-note").count(), 0, "UI-002: legacy base-form hint must be hidden in history details")
  await page.screenshot({ path: path.join(shotDir, "22-gui-detail-translation.png") })
  checks.push("dictionary detail: source pill, no duplicate summary, no sense bullets, legacy base-form hint hidden")

  // 6. Explain detail
  await page.locator(".evp-back").click()
  await page.locator(".evp-row", { hasText: "The prisoner is bound" }).click()
  await page.locator(".evp-detail .evp-md").waitFor({ state: "visible", timeout: 4000 })
  assert.ok((await page.locator(".evp-detail .evp-md h4").count()) >= 2)
  assert.match(await page.locator(".evp-detail .evp-md").innerText(), /直白改写/)
  const mdStyle = await page.locator(".evp-detail .evp-md .evp-code").first().evaluate((el) => getComputedStyle(el).fontFamily)
  assert.match(mdStyle, /mono/i)
  await page.locator(".evp-back").click()
  checks.push("explain detail renders markdown headings, bold and code")

  // 7. Connection info + pairing token
  await page.locator('button[aria-label="Connection info"]').click()
  await page.locator(".evp-connect").waitFor({ state: "visible", timeout: 3000 })
  const connectText = await page.locator(".evp-connect").innerText()
  assert.match(connectText, /http:\/\/127\.0\.0\.1:37821/)
  assert.match(connectText, /••••/)
  assert.doesNotMatch(connectText, /ev_demo_token/)
  await page.screenshot({ path: path.join(shotDir, "23-gui-connect.png") })
  const connectCopyButtons = page.locator(".evp-connect .evp-mini-btn", { hasText: "Copy" })
  await connectCopyButtons.last().click()
  await page.waitForFunction(() => [...document.querySelectorAll(".evp-connect .evp-mini-btn")].some((b) => b.textContent.trim() === "Copied"), null, { timeout: 2000 })
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "ev_demo_token_0123456789abcdef")
  await page.locator(".evp-connect .evp-mini-btn", { hasText: "Show" }).click()
  assert.match(await page.locator(".evp-connect").innerText(), /ev_demo_token_0123456789abcdef/)
  await page.locator(".evp-connect .evp-mini-btn", { hasText: "Hide" }).click()
  assert.doesNotMatch(await page.locator(".evp-connect").innerText(), /ev_demo_token_0123456789abcdef/)
  await page.locator('button[aria-label="Connection info"]').click()
  checks.push("connection info reveals/copies token, URL correct, hidden by default")

  // 8. Live RPC event updates the list
  const beforeStatus = await page.evaluate(() => window.__harness.statusCalls())
  await page.evaluate(() => {
    window.__harness.addMockEvent({
      id: "ev-serendipity",
      text: "serendipity",
      normalized: "serendipity",
      type: "word",
      action: "translate",
      createdAt: new Date().toISOString(),
      result: { kind: "translation", text: "serendipity", type: "word", headword: "serendipity", translation: "n. 意外发现珍奇事物的运气；机缘巧合", senses: [], examples: [], provider: "ai", createdAt: new Date().toISOString() },
    })
  })
  await page.locator(".evp-row", { hasText: "serendipity" }).waitFor({ state: "visible", timeout: 4000 })
  assert.equal((await page.locator(".evp-count").textContent()).trim(), "7")
  const afterStatus = await page.evaluate(() => window.__harness.statusCalls())
  assert.ok(afterStatus > beforeStatus, "historyChanged should refresh status too")
  checks.push("historyChanged RPC event triggers live refresh (new row + count)")

  // 9. Dark mode
  const darkContext = await browser.newContext({ viewport: { width: 380, height: 780 }, colorScheme: "dark" })
  const dark = await darkContext.newPage()
  await dark.goto(url)
  await dark.locator(".evp-row").first().waitFor({ state: "visible", timeout: 5000 })
  const darkColors = await dark.evaluate(() => ({
    frame: getComputedStyle(document.querySelector("#frame")).backgroundColor,
    word: getComputedStyle(document.querySelector(".evp-word")).color,
  }))
  assert.equal(darkColors.frame, "rgb(20, 25, 34)")
  assert.notEqual(darkColors.word, "rgb(15, 23, 42)")
  await dark.screenshot({ path: path.join(shotDir, "24-gui-dark.png") })
  await darkContext.close()
  checks.push("dark color scheme uses inherited light text on dark frame")

  assert.deepEqual(consoleErrors, [], "no console/page errors expected")
  console.log("GUI CHECKS PASSED")
  for (const line of checks) console.log("  ✓", line)
} catch (error) {
  failed = true
  console.error("GUI CHECK FAILED:", error && error.stack ? error.stack : error)
  try {
    const pages = browser ? browser.contexts()[0]?.pages() : []
    if (pages && pages[0]) await pages[0].screenshot({ path: path.join(shotDir, "98-gui-failure.png") })
  } catch {}
} finally {
  if (browser) await browser.close().catch(() => {})
  await server.close().catch(() => {})
  process.exitCode = failed ? 1 : 0
}
