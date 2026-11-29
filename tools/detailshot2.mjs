import { resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '..')
const { launchBrowser } = await import(pathToFileURL(resolve('D:/deepseek/杂项/dsh-game-studio/src/playtest.ts')).href)
const { browser } = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const logs = []
page.on('pageerror', (e) => logs.push('err:' + String(e.message ?? e)))
page.on('console', (m) => { const t = m.type(); if (t === 'warning' || t === 'error') logs.push(t + ':' + m.text().slice(0, 200)) })
await page.goto(pathToFileURL(resolve(dir, 'dist/index.html')).href)
await page.waitForTimeout(1000)
await page.keyboard.press('Enter')
await page.waitForTimeout(400)
await page.evaluate(() => {
  const sh = window.__shop()
  sh.coins = 1200
  sh.level = 3
  sh.rats = [
    { line: 'blade', tier: 2, mod: '', talents: [{ id: 'blade', lv: 2 }], skills: [{ id: 'chongya', lv: 2 }] },
    { line: 'hex', tier: 3, mod: '', talents: [], skills: [{ id: 'huoqiu', lv: 1 }] },
  ]
  sh.squad = [0]
  sh.gears = { 'blade-3': 2, 'tank-2': 1, 'hex-4': 1 }
  sh.books = { qiexiao: 2, shandian: 1 }
  window.__openShop(true)
  sh.page = 'rat'
  sh.detail = 0
  sh.detailTab = 1
})
await page.waitForTimeout(500)
await page.screenshot({ path: resolve(dir, 'tools', '_detail_skills.png') })
await page.evaluate(() => { window.__shop().detailTab = 2 })
await page.waitForTimeout(500)
await page.screenshot({ path: resolve(dir, 'tools', '_detail_certs.png') })
console.log('logs', JSON.stringify(logs.slice(0, 4)))
await browser.close()
