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
await page.waitForTimeout(1000)
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
await page.evaluate(() => {
  const sh = window.__shop()
  sh.level = 5
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'blade', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'hex', tier: 3, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1, 2]
  window.__shopNext()
  const r = window.__rpg()
  if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
})
await page.waitForTimeout(5500)
const snap = await page.evaluate(() => {
  const r = window.__rpg()
  return {
    foes: (r.enemies || []).map((e) => ({ n: e.name, atk: e.atk, hp: Math.round(e.hp), charge: Math.round(e.charge || 0), wind: Math.round(e.windup || 0) })),
    allies: (r.units || []).filter(Boolean).map((u) => ({ n: u.name, hp: Math.round(u.hp), max: u.hpMax, shield: Math.round(u.shield || 0), shMax: u.shieldMax })),
    log: (r.log || []).slice(-5),
  }
})
console.log(JSON.stringify(snap))
await page.waitForTimeout(6000)
const snap2 = await page.evaluate(() => {
  const r = window.__rpg()
  return {
    allies: (r.units || []).filter(Boolean).map((u) => ({ n: u.name, hp: Math.round(u.hp), shield: Math.round(u.shield || 0) })),
    log: (r.log || []).slice(-4),
  }
})
console.log('after6s', JSON.stringify(snap2))
console.log('errs', errs.slice(0, 3))
await browser.close()
