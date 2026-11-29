import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForFunction('typeof window.__rpgSim === "function"')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const out = await page.evaluate(`(() => {
  const r = window.__rpgSim(1);
  const R = window.__rpg();
  const st = window.__gameState();
  return {
    sim: r, phase: st.phase,
    dmg: R.dmgDealt, kills: R.kills,
    units: (R.units||[]).filter(Boolean).map(u => ({n:u.name, hp:Math.round(u.hp), alive:u.alive, ready:u.ready, charge:Math.round(u.charge), need:u.need, rage:Math.round(u.rage), eng:Math.round(u.skillEng)})),
    enemies: (R.enemies||[]).map(e => ({n:e.name, hp:Math.round(e.hp), alive:e.alive})),
    wave: R.wave
  };
})()`)
console.log(JSON.stringify(out, null, 1).slice(0, 1400))
await browser.close()
