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

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'",
  })
  res.end('<!doctype html><html><head><title>CSP test</title></head><body><main><p id="p">The prisoner is bound to face his execution at dawn, according to the report released on Tuesday.</p></main></body></html>')
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const url = `http://127.0.0.1:${server.address().port}/`
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ev-csp-"))
let context
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: false,
    viewport: { width: 1100, height: 760 },
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--no-first-run"],
  })
  const page = context.pages()[0] || (await context.newPage())
  const consoleMessages = []
  page.on("console", (m) => consoleMessages.push(m.type() + ": " + m.text()))
  await page.goto(url)
  const rect = await page.evaluate(() => {
    const node = document.querySelector("#p").firstChild
    const idx = node.textContent.indexOf("bound")
    const r = document.createRange(); r.setStart(node, idx); r.setEnd(node, idx + 5)
    const b = r.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, y: b.top + b.height / 2 }
  })
  await page.mouse.move(rect.left - 2, rect.y); await page.mouse.down(); await page.mouse.move(rect.left + 2, rect.y, { steps: 3 }); await page.mouse.move(rect.right - 2, rect.y, { steps: 10 }); await page.mouse.up()
  await page.waitForTimeout(300)
  const info = await page.evaluate(() => {
    const host = document.querySelector("#english-vocab-host")
    if (!host) return { host: false }
    const sr = host.shadowRoot
    const float = sr.querySelector(".ev-float")
    const toolbar = sr.querySelector(".ev-toolbar")
    const style = sr.querySelector("style")
    return {
      host: true,
      styleSheetRules: style ? style.sheet ? style.sheet.cssRules.length : -1 : -2,
      floatDisplay: getComputedStyle(float).display,
      floatPosition: getComputedStyle(float).position,
      floatTop: float.getBoundingClientRect().top,
      toolbarRadius: getComputedStyle(toolbar).borderRadius,
      highlightRects: sr.querySelectorAll(".ev-hl-rect").length,
      highlightPos: getComputedStyle(sr.querySelector(".ev-hl-rect")).position,
      highlightBg: getComputedStyle(sr.querySelector(".ev-hl-rect")).backgroundColor,
    }
  })
  console.log("CSP page result:", JSON.stringify(info))
  console.log("page console:", consoleMessages.slice(0, 5))
  assert.equal(info.host, true)
  assert.equal(info.floatDisplay, "flex", "shadow styles must apply under strict CSP")
  assert.equal(info.floatPosition, "fixed")
  assert.notEqual(info.toolbarRadius, "0px")
  assert.ok(info.highlightRects > 0)
  assert.equal(info.highlightPos, "fixed")
  console.log("CSP CHECK PASSED")
} catch (error) {
  console.error("CSP CHECK FAILED:", error.message)
  process.exitCode = 1
} finally {
  if (context) await context.close().catch(() => {})
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(profile, { recursive: true, force: true })
}
