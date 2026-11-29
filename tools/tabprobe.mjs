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
  sh.coins = 900
  sh.level = 3
  sh.rats = [
    { line: 'tank', tier: 3, mod: '', talents: [], skills: [] },
    { line: 'hex', tier: 3, mod: '', talents: [], skills: [{ id: 'huoqiu', lv: 1 }] },
  ]
  sh.squad = [0]
  window.__openShop(true)
  sh.page = 'rat'
  sh.detail = 0
  sh.detailTab = 0
})
await page.waitForTimeout(500)
const before = await page.evaluate(() => ({ page: window.__shop().page, tab: window.__shop().detailTab }))
// 页签坐标：pad=16, tw=(390-32-18)/4=85, tabY≈182, tabH=40 → 技能是第 2 个
await page.mouse.click(16 + 85 + 6 + 42, 182 + 20)
await page.waitForTimeout(500)
const after = await page.evaluate(() => ({ page: window.__shop().page, tab: window.__shop().detailTab }))
console.log('before', JSON.stringify(before), '→ after', JSON.stringify(after))
console.log('errs', errs.slice(0, 3))
await page.screenshot({ path: resolve(dir, 'tools', '_tabclick.png') })
await browser.close()
