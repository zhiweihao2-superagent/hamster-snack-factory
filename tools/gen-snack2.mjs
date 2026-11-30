/**
 * Generate match-3 snacks with our exact game palette (so they sit on the board colours).
 *
 *   node tools/gen-snack2.mjs <type> [variant]
 *   node tools/gen-snack2.mjs all
 */
import { spawn } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const codexJs = 'C:\\Users\\lenovo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'

const SPEC = {
  peanut: {
    subject: 'a single peanut in its shell, two-lobed pod lying horizontally',
    colors: 'body #e8ac50 (warm amber), darker underside and creases #a9762c (brown), outline #241d2e (dark purple)',
  },
  cookie: {
    subject: 'a single round cookie with exactly three dark chocolate-chip holes in a triangle',
    colors: 'body #d96d55 (coral), darker rim #8f4436 (deep brick), chips #241d2e (dark purple), outline #241d2e',
  },
  seed: {
    subject: 'a single sunflower seed, slanted oval tilted about 30 degrees',
    colors: 'body #69a69c (teal green), center stripe highlight #bae0d6 (pale mint), outline #241d2e (dark purple)',
  },
}

const VARIANTS = [
  'Chunky 16-bit pixel art: bold 2-pixel outline, 2-3 flat tones, hard pixel steps, no anti-aliasing.',
  'Slightly softer pixel art: 1-pixel outline, 3 flat tones, gentle stepped shading, no anti-aliasing.',
  'Very simple flat sticker look: 2-pixel outline, 2 tones only, big clean shapes, no texture.',
]

function promptFor(type, v) {
  const s = SPEC[type]
  return [
    'Match-3 board game icon: ', s.subject, '.',
    ' Colours (use these exactly): ', s.colors, '.',
    ' Style: ', VARIANTS[v] || VARIANTS[0],
    ' Facing the viewer straight-on, centred, filling about 85% of the square.',
    ' No gradient, no glow, no shadow, no reflection, no text, no tile plate, no frame.',
    ' Must stay readable at 40 pixels. Transparent background.',
  ].join('')
}

function run(type, v) {
  return new Promise((done) => {
    const dir = join(root, 'uploads', 'snacks2', `${type}-${v}`)
    mkdirSync(dir, { recursive: true })
    const codexPrompt =
      '$imagegen Generate exactly one image with the built-in image_gen tool, then copy the generated file into the current directory as image.png. ' +
      'Do not write or run scripts to inspect or change the image, do not create any other files, and do not ask questions.\n' +
      `Image: ${promptFor(type, v)}\n` +
      'Format: Square 1024x1024 PNG with a genuinely transparent background (real alpha channel).'
    const args = ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-C', dir,
      '-c', 'approval_policy="never"', codexPrompt]
    console.log('[gen2]', type, v, 'start')
    const child = spawn(process.execPath, [codexJs, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (b) => { out += b.toString('utf8') })
    child.stderr.on('data', (b) => { out += b.toString('utf8') })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 15 * 60 * 1000)
    child.on('close', (code) => {
      clearTimeout(timer)
      writeFileSync(join(dir, 'log.txt'), out, 'utf8')
      const ok = code === 0 && existsSync(join(dir, 'image.png'))
      console.log('[gen2]', type, v, ok ? 'ok' : 'FAILED ' + code)
      if (!ok) console.log(out.slice(-500))
      done()
    })
  })
}

const arg = process.argv[2]
if (arg === 'all') {
  for (const t of ['peanut', 'cookie', 'seed']) {
    await Promise.all(['0', '1', '2'].map((v) => run(t, v)))
  }
} else {
  await run(arg, process.argv[3] || '0')
}
console.log('[gen2] done')
