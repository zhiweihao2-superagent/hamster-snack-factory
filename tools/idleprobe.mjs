import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForTimeout(900)
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
await page.evaluate(() => {
  const sh = window.__shop()
  sh.level = 6
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 2, mod: '', talents: [], skills: [] },
    { line: 'blade', tier: 2, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1]
  window.__shopNext()
  const r = window.__rpg()
  if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
})
const snap = async (tag) => {
  const d = await page.evaluate(() => {
    const r = window.__rpg()
    return {
      phase: window.__gameState().phase,
      allies: (r.units || []).filter(Boolean).map((u) => ({ n: u.name, hp: Math.round(u.hp), sh: Math.round(u.shield || 0), alive: u.alive })),
      foes: (r.enemies || []).filter((e) => e.alive).length,
      log: (r.log || []).slice(-3),
    }
  })
  console.log(tag, JSON.stringify(d))
}
await page.waitForTimeout(9000)
await snap('t+9s ')
await page.waitForTimeout(9000)
await snap('t+18s')
await page.waitForTimeout(9000)
await snap('t+27s')
await browser.close()
