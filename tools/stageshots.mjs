import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const out = resolve(dir, 'tools', 'shots')
mkdirSync(out, { recursive: true })
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForTimeout(900)
await page.keyboard.press('Enter')
await page.waitForTimeout(300)
for (const lv of [1, 2, 3, 4, 5, 6]) {
  await page.evaluate((level) => {
    const sh = window.__shop()
    sh.level = level
    window.__shopNext()
    const r = window.__rpg()
    if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3 }
  }, lv)
  await page.waitForTimeout(6200)
  await page.screenshot({ path: resolve(out, `stage-lv${lv}.png`), clip: { x: 0, y: 150, width: 390, height: 200 } })
  console.log('captured level', lv)
}
await browser.close()
