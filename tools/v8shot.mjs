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
  const sh = window.__shop(); sh.level = 3; sh.coins = 900;
  const mk = (line, sk) => ({ line, tier: 3, mod: '', talents: [], skills: sk });
  sh.rats = [mk('tank', []), mk('blade', [{id:'qiexiao',lv:1}]), mk('hex', [{id:'huoqiu',lv:1}]), mk('care', []), mk('shot', [])];
  sh.squad = [0,1,2,3,4];
  window.__shopNext();
  const r = window.__rpg(); if (r.tut) { r.tutSwap = true; r.tutUlt = true; r.tutRes = 3; }
})()`)
await page.waitForTimeout(5600)
// 直接给几只鼠灌资源，验证三种条与徽章
await page.evaluate(`(() => {
  const r = window.__rpg();
  const us = r.units.filter(Boolean);
  us[0].shield = us[0].shieldMax * 0.8; us[0].skillEng = 70;
  us[1].rage = us[1].rageMax * 0.9; us[1].skillEng = 100;
  us[2].shield = us[2].shieldMax * 0.4; us[2].skillEng = 30;
  r.feed = { energy: 2, armor: 0, parts: -1 };
})()`)
await page.waitForTimeout(600)
await page.screenshot({ path: resolve(dir, 'tools', '_v8_bars.png') })
console.log('errs', errs.slice(0,3))
await browser.close()
