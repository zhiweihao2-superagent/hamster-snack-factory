import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errs = []
page.on('pageerror', (e) => errs.push(String(e.message ?? e)))
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForTimeout(900)
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
await page.evaluate(() => {
  const sh = window.__shop()
  sh.level = 6
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'blade', tier: 3, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1]
  window.__shopNext()
  const r = window.__rpg()
  if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
})
await page.waitForTimeout(11000)
// 抓一帧"双方同时受击"
await page.evaluate(() => {
  const r = window.__rpg()
  const now = performance.now()
  ;(r.units || []).filter(Boolean).forEach((u) => { u.flash = now + 200; u.knockAt = now + 130; u.knockDir = -1 })
  ;(r.enemies || []).filter((e) => e.alive).forEach((e) => { e.flash = now + 200; e.knockAt = now + 130; e.knockDir = 1 })
})
await page.waitForTimeout(40)
await page.screenshot({ path: resolve(dir, 'tools', '_knock.png') })
console.log('errs', errs.slice(0, 3))
await browser.close()
