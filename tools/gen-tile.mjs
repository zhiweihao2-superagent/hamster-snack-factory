/**
 * Use the local Codex CLI's built-in image_gen to draw one match-3 snack sprite.
 *
 *   node tools/gen-tile.mjs <type> <variant>
 *   node tools/gen-tile.mjs batch            # 3 types, variant 0
 *
 * The result is written next to the run: image.png, plus a cleaned <type>-<variant>.png
 * (bbox crop -> 128px nearest -> 16 colours) ready to be copied into art/tessera/picks.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const codexJs = 'C:\\Users\\lenovo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'

const SUBJECT = {
  peanut: 'one peanut in its shell, two-lobed pod, warm brown body with amber highlight',
  cookie: 'one round cookie, coral brown, with three dark chocolate-chip holes',
  seed: 'one sunflower seed, teal green, slanted oval, with a light stripe',
}

const VARIANTS = [
  'Plain: flat fill, no extra texture.',
  'Decorated: two or three tiny darker speckles on the body.',
  'Decorated: a small lighter highlight patch on the upper-left of the body.',
]

function promptFor(type, variant) {
  return [
    'A single game icon: ', SUBJECT[type], '.',
    ' style: retro pixel art, chunky readable silhouette, thick dark-purple outline (#241d2e), flat solid colours, no gradient, no shading ramp, no anti-aliasing.',
    ' IMPORTANT: only the snack itself — no plate, no square background, no tile, no frame, no text, no shadow.',
    ' The icon is centred and fills about 80% of the canvas, and the background is fully transparent.',
    ' It must still read as ', type, ' when scaled down to 40 pixels.',
    ' ', VARIANTS[variant] || '',
  ].join('')
}

function run(type, variant) {
  return new Promise((resolvePromise) => {
    const workDir = join(root, 'uploads', 'gen', `${type}-${variant}-${Date.now()}`)
    mkdirSync(workDir, { recursive: true })
    const codexPrompt =
      '$imagegen Generate exactly one image with the built-in image_gen tool, then copy the generated file into the current directory as image.png. ' +
      'Do not write or run scripts to inspect or change the image, do not create any other files, and do not ask questions.\n' +
      `Image: ${promptFor(type, variant)}\n` +
      'Format: Square 1024x1024 PNG with a genuinely transparent background (real alpha channel; no white, black or checkerboard backdrop).'

    const args = ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-C', workDir,
      '-c', 'approval_policy="never"', codexPrompt]

    console.log('[gen] start', type, variant)
    const child = spawn(process.execPath, [codexJs, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (b) => { out += b.toString('utf8') })
    child.stderr.on('data', (b) => { out += b.toString('utf8') })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 15 * 60 * 1000)

    child.on('close', (code) => {
      clearTimeout(timer)
      writeFileSync(join(workDir, 'log.txt'), out, 'utf8')
      const img = join(workDir, 'image.png')
      const ok = code === 0 && existsSync(img)
      console.log('[gen]', type, variant, ok ? 'ok ' + readFileSync(img).length + 'B' : 'FAILED code=' + code)
      if (!ok) console.log(out.slice(-800))
      resolvePromise({ type, variant, workDir, ok })
    })
  })
}

const arg = process.argv[2]
const jobs = []
if (arg === 'batch') {
  for (const t of ['peanut', 'cookie', 'seed']) jobs.push(run(t, 0))
} else {
  jobs.push(run(arg, Number(process.argv[3] || 0)))
}
await Promise.all(jobs)
console.log('[gen] done')
