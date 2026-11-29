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
await page.waitForTimeout(12000)
// 强制给双方打一次闪，方便截图
await page.evaluate(() => {
  const r = window.__rpg()
  const now = performance.now()
  ;(r.units || []).filter(Boolean).forEach((u) => { u.flash = now + 200 })
  ;(r.enemies || []).filter((e) => e.alive).forEach((e) => { e.flash = now + 200 })
})
await page.waitForTimeout(60)
await page.screenshot({ path: resolve(dir, 'tools', '_flash.png') })
const pos = await page.evaluate(() => {
  const r = window.__rpg()
  return {
    allies: (r.units || []).filter(Boolean).map((u) => Math.round(u.x)),
    foes: (r.enemies || []).filter((e) => e.alive).map((e) => Math.round(e.x)),
  }
})
console.log('x positions', JSON.stringify(pos))
console.log('errs', errs.slice(0, 3))
await browser.close()
