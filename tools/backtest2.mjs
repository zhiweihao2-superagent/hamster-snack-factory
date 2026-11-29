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

const setup = `(() => {
  const sh = window.__shop(); sh.coins = 900; sh.level = 3;
  sh.rats = [{line:'tank',tier:4,mod:'',talents:[{id:'tank',lv:2}],skills:[{id:'chongya',lv:2}]},
             {line:'hex',tier:3,mod:'',talents:[],skills:[]}];
  sh.squad = [0];
  window.__openShop(true);
})()`

// 场景 A：详情页停留后返回（正常）
await page.evaluate(setup)
await page.evaluate(`(() => { const s = window.__shop(); s.page='rat'; s.detail=0; s.detailTab=1; })()`)
await page.waitForTimeout(400)
await page.mouse.click(390-16-26, 24)
await page.waitForTimeout(500)
console.log('A ok:', await page.evaluate(`window.__shop().page === ''`), 'errs', errs.length)

// 场景 B：detail 索引越界（例如存盒/分解后没修正）
await page.evaluate(setup)
await page.evaluate(`(() => { const s = window.__shop(); s.page='rat'; s.detail=5; s.detailTab=0; })()`)
await page.waitForTimeout(500)
await page.mouse.click(390-16-26, 24)
await page.waitForTimeout(600)
console.log('B errs:', errs.slice(0,3))

// 场景 C：从仓鼠盒进详情再返回
await page.evaluate(setup)
await page.evaluate(`(() => { const s = window.__shop(); s.page='box'; })()`)
await page.waitForTimeout(400)
await page.evaluate(`(() => { const s = window.__shop(); s.page='rat'; s.detail=0; s.detailTab=2; })()`)
await page.waitForTimeout(400)
await page.mouse.click(390-16-26, 24)
await page.waitForTimeout(600)
console.log('C errs:', errs.slice(0,3), 'page:', await page.evaluate(`window.__shop().page`))

// 场景 D：详情里点"分解"再返回
await page.evaluate(setup)
await page.evaluate(`(() => { const s = window.__shop(); s.page='rat'; s.detail=1; s.detailTab=0; })()`)
await page.waitForTimeout(400)
const before = await page.evaluate(`window.__shop().rats.length`)
await page.evaluate(`(() => { window.__shop().rats.pop(); })()`)
await page.waitForTimeout(300)
await page.mouse.click(390-16-26, 24)
await page.waitForTimeout(600)
console.log('D rats', before, '->', await page.evaluate(`window.__shop().rats.length`), 'errs:', errs.slice(0,3))
await browser.close()
