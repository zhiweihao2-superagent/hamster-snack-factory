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

const scenario = async (name, js) => {
  await page.evaluate(`(() => {
    const sh = window.__shop(); sh.coins = 900; sh.level = 3;
    sh.rats = [{line:'blade',tier:3,mod:'',talents:[{id:'blade',lv:2}],skills:[{id:'chongya',lv:2}]},
               {line:'hex',tier:3,mod:'',talents:[],skills:[]}];
    sh.squad = [0]; sh.books = { qiexiao: 1 };
    window.__openShop(true);
  })()`)
  await page.evaluate(js)
  await page.waitForTimeout(500)
  await page.mouse.click(390-16-26, 24)
  await page.waitForTimeout(700)
  const st = await page.evaluate(`(() => { const s = window.__shop(); return { page: s.page, detail: s.detail, sel: s.sel, rats: s.rats.length }; })()`)
  console.log(name, JSON.stringify(st))
}

await scenario('A 学习后返回', `(() => { const s = window.__shop(); s.page='rat'; s.detail=0; s.detailTab=1; s.books.qiexiao=1; s.rats[0].skills.push({id:'qiexiao',lv:1}); })()`)
await scenario('B 存盒后返回', `(() => { const s = window.__shop(); s.page='rat'; s.detail=0; s.detailTab=0; s.rats.splice(0,1); s.detail=0; })()`)
await scenario('C 分解后返回', `(() => { const s = window.__shop(); s.page='rat'; s.detail=0; s.detailTab=0; s.rats.splice(0,1); s.detail=1; })()`)
await scenario('D 组装页返回', `(() => { const s = window.__shop(); s.page='fuse'; })()`)
await scenario('E 图鉴返回', `(() => { const s = window.__shop(); s.page=''; s.codex=true; s.codexPage=1; })()`)
console.log('errs', errs.slice(0,5))
await browser.close()
