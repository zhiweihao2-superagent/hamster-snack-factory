import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errs = []
page.on('pageerror', e => errs.push(String(e.message ?? e)))
page.on('console', m => { if (m.type() === 'error') errs.push('c:' + m.text().slice(0,160)) })
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForFunction('typeof window.__rpgSim === "function"')
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
const r = await page.evaluate(`(() => {
  try {
    const one = window.__rpgSim(1);
    return { one: one, err: null };
  } catch (e) { return { one: null, err: String(e && e.stack || e).slice(0, 600) }; }
})()`)
console.log(JSON.stringify(r).slice(0, 900))
console.log('errs', errs.slice(0, 4))
await browser.close()
