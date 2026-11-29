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
await page.waitForFunction('typeof window.__rpgSim === "function"')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const out = await page.evaluate(`(() => {
  const res = {};
  window.__rawNewRun(12345);
  res.phase = S.phase;
  res.units = (R.units || []).length;
  res.alive = (R.units || []).filter(u => u && u.alive).length;
  res.enemies = (R.enemies || []).length;
  res.wave = R.wave;
  res.stepsMax = S.stepsMax;
  res.board = (S.board || []).length;
  try { const mv = bestMove(S.board); res.mv = !!mv; } catch(e) { res.mvErr = String(e).slice(0,120); }
  return res;
})()`)
console.log(JSON.stringify(out))
console.log('pageerrs', errs.slice(0,3))
await browser.close()
