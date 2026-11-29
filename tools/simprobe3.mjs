import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errs = []
page.on('pageerror', e => errs.push(String(e.message ?? e)))
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForFunction('typeof window.__rpg === "function"')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const out = await page.evaluate(`(() => {
  window.__rawNewRun(12345);
  const st = window.__gameState ? window.__gameState() : {};
  const r = window.__rpg();
  return {
    phase: st.phase, hearts: st.hearts,
    units: (r.units||[]).length, alive: (r.units||[]).filter(u=>u&&u.alive).length,
    enemies: (r.enemies||[]).length, wave: r.wave,
    feed: r.feed, armor: r.armor
  };
})()`)
console.log(JSON.stringify(out))
console.log('pageerrs', errs.slice(0,3))
await browser.close()
