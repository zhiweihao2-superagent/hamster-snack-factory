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
await page.waitForTimeout(400)
await page.evaluate(() => {
  const sh = window.__shop()
  sh.level = 3
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'hex', tier: 3, mod: '', talents: [], skills: [{ id: 'huoqiu', lv: 1 }] },
    { line: 'blade', tier: 3, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1, 2]
  window.__shopNext()
  const r = window.__rpg()
  if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
})
await page.waitForTimeout(5200)
await page.evaluate(() => {
  const r = window.__rpg()
  const us = (r.units || []).filter(Boolean)
  if (us[0]) { us[0].shield = us[0].shieldMax * 0.85; us[0].skillEng = 40 }
  if (us[1]) { us[1].shield = us[1].shieldMax * 0.4; us[1].skillEng = 92 }
  r.feed = { armor: 0, energy: 1, parts: -1 }
  r.cancelFor = -1
})
await page.waitForTimeout(500)
await page.screenshot({ path: resolve(dir, 'tools', '_s4_bars.png') })
console.log('errs', errs.slice(0, 3))
await browser.close()
