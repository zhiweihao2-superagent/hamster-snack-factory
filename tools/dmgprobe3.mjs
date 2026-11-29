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
  sh.level = 3
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'blade', tier: 3, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1]
  window.__shopNext()
})
await page.waitForTimeout(7000)
const a = await page.evaluate(() => {
  const r = window.__rpg()
  const st = window.__gameState()
  return {
    phase: st.phase,
    intro: r.intro ? { dur: r.intro.dur, left: Math.round(r.intro.t0 + r.intro.dur - performance.now()) } : null,
    hitstop: r.hitstopUntil ? Math.round(r.hitstopUntil - performance.now()) : 0,
    tut: r.tut ? { swap: !!r.tutSwap, res: r.tutRes } : null,
    foes: (r.enemies || []).map((e) => ({ n: e.name, range: e.range, t: Math.round(e.timerMs || 0), cm: e.chargeMs, wind: Math.round(e.windup || 0), x: Math.round(e.x || 0) })),
    allies: (r.units || []).filter(Boolean).map((u) => ({ n: u.name, hp: Math.round(u.hp), sh: Math.round(u.shield || 0), x: Math.round(u.x || 0) })),
  }
})
console.log(JSON.stringify(a))
await browser.close()
