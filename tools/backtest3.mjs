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
await page.waitForFunction('typeof window.__shop === "function"')
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
await page.evaluate(`(() => {
  const sh = window.__shop(); sh.coins = 900; sh.level = 3;
  sh.rats = [{line:'tank',tier:4,mod:'',talents:[{id:'tank',lv:2}],skills:[{id:'chongya',lv:2}]},
             {line:'hex',tier:3,mod:'',talents:[],skills:[]}];
  sh.squad = [0];
  window.__openShop(true); sh.page=''; sh.mainTab='team';
})()`)
await page.waitForTimeout(700)
// 真实双击第一张卡
await page.mouse.click(110, 190)
await page.waitForTimeout(120)
await page.mouse.click(110, 190)
await page.waitForTimeout(700)
console.log('page after dblclick:', await page.evaluate(`window.__shop().page`))
await page.screenshot({ path: resolve(dir, 'tools', '_dbl_detail.png') })
// 返回
await page.mouse.click(390-16-26, 24)
await page.waitForTimeout(700)
console.log('page after back:', await page.evaluate(`window.__shop().page`), 'hits:', await page.evaluate(`(window.__dbgHits ? window.__dbgHits() : -1)`))
await page.screenshot({ path: resolve(dir, 'tools', '_dbl_back.png') })
// 再点下一关看看还活不活
await page.mouse.click(280, 792)
await page.waitForTimeout(900)
console.log('after next-level click, phase:', await page.evaluate(`(window.__gameState ? window.__gameState().phase : '?')`))
console.log('errs', errs.slice(0,4))
await browser.close()
