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
  sh.level = 5
  sh.coins = 900
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'blade', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'shot', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'hex', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'care', tier: 3, mod: '', talents: [], skills: [] },
  ]
  sh.squad = [0, 1, 2, 3, 4]
  window.__shopNext()
  const r = window.__rpg()
  if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
})
for (let t = 0; t < 8; t++) {
  await page.waitForTimeout(1500)
  const d = await page.evaluate(() => {
    const r = window.__rpg()
    const A = (r.units || []).filter(Boolean).map((u) => ({ n: u.name, x: Math.round(u.x), y: Math.round(u.y), r: u.range }))
    const F = (r.enemies || []).filter((e) => e.alive).map((e) => ({ n: e.name, x: Math.round(e.x), y: Math.round(e.y), r: e.range }))
    let min = 999
    for (const a of A) for (const f of F) { const dd = Math.hypot(a.x - f.x, a.y - f.y); if (dd < min) min = Math.round(dd) }
    return { A, F, min }
  })
  console.log('t' + (t + 1) * 1.5 + 's minDist=' + d.min, 'allyX=' + d.A.map((a) => a.x).join(','), 'foeX=' + d.F.map((f) => f.x).join(','))
}
await page.screenshot({ path: resolve(dir, 'tools', '_melee_check.png') })
await browser.close()
