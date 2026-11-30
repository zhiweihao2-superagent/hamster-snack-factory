/**
 * Generate match-3 snack candidates with the local Codex CLI (built-in image_gen).
 *
 *   node tools/gen-snack.mjs <type> <style>      # one image
 *   node tools/gen-snack.mjs all                 # 3 types x 3 styles
 *
 * Results land in uploads/snacks/<type>-<style>/image.png
 */
import { spawn } from 'node:child_process'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const codexJs = 'C:\\Users\\lenovo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'

const SUBJECT = {
  peanut: 'a single peanut in its shell (two-lobed pod, horizontal)',
  cookie: 'a single round cookie with exactly three dark chocolate-chip holes forming a triangle',
  seed: 'a single sunflower seed (slanted oval, tilted about 30 degrees)',
}

const STYLE = {
  a: 'flat pixel art, exactly 2 tones plus a dark outline, no shading at all, very bold and simple',
  b: 'flat pixel art with 3 tones: body, one darker underside band, one light highlight patch on the top-left',
  c: 'pixel art with a thick 2-pixel dark outline and a crisp 1-pixel inner highlight, high contrast, chunky',
}

const STYLE_HINT = {
  a: 'flat solid shapes, no gradient whatsoever',
  b: 'clean banded shading only — no soft gradient, no blur',
  c: 'bold outline reads at small size, no soft gradient',
}

function promptFor(type, style) {
  return [
    'Game asset icon for a match-3 board: ', SUBJECT[type], '.',
    ' Style: ', STYLE[style], '.',
    ' Retro 16-bit look: chunky readable silhouette, thick dark-purple outline (#241d2e), flat solid colours,',
    ' no gradient, no airbrush, no drop shadow, no reflection, no text, no plate, no tile background, no frame.',
    ' The snack is centred, occupies about 85% of the square, drawn straight-on, and stays recognisable at 40 px.',
    ' Transparent background.', ' ', STYLE_HINT[style], '.',
  ].join('')
}

function run(type, style) {
  return new Promise((done) => {
    const dir = join(root, 'uploads', 'snacks', `${type}-${style}`)
    mkdirSync(dir, { recursive: true })
    const codexPrompt =
      '$imagegen Generate exactly one image with the built-in image_gen tool, then copy the generated file into the current directory as image.png. ' +
      'Do not write or run scripts to inspect or change the image, do not create any other files, and do not ask questions.\n' +
      `Image: ${promptFor(type, style)}\n` +
      'Format: Square 1024x1024 PNG with a genuinely transparent background (real alpha channel).'

    const args = ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-C', dir,
      '-c', 'approval_policy="never"', codexPrompt]

    console.log('[gen]', type, style, 'start')
    const child = spawn(process.execPath, [codexJs, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (b) => { out += b.toString('utf8') })
    child.stderr.on('data', (b) => { out += b.toString('utf8') })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 15 * 60 * 1000)
    child.on('close', (code) => {
      clearTimeout(timer)
      writeFileSync(join(dir, 'log.txt'), out, 'utf8')
      const ok = code === 0 && existsSync(join(dir, 'image.png'))
      console.log('[gen]', type, style, ok ? 'ok' : 'FAILED ' + code)
      if (!ok) console.log(out.slice(-600))
      done()
    })
  })
}

const arg = process.argv[2]
if (arg === 'all') {
  for (const t of ['peanut', 'cookie', 'seed']) {
    await Promise.all(['a', 'b', 'c'].map((s) => run(t, s)))
  }
} else {
  await run(arg, process.argv[3] || 'a')
}
console.log('[gen] done')
