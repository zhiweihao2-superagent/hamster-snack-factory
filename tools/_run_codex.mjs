// 第二轮 UI 评审：驱动本机 Codex CLI（Node 直起进程，绕开 PowerShell 执行策略 + GBK 代码页）
// 用法: node tools/_run_codex.mjs <spec.json>
// spec = { name, images: [rel path...], prompt: "@path/to/prompt.txt", out: "raw/xx.md" }
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const PROJECT = 'D:\\deepseek\\杂项\\hamster-snack-factory'
const CODEX_JS = process.env.CODEX_JS ||
  'C:\\Users\\lenovo\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'

const specPath = process.argv[2]
if (!specPath) { console.error('need spec.json'); process.exit(2) }
const spec = JSON.parse(readFileSync(specPath, 'utf8'))

const promptPath = resolve(PROJECT, spec.prompt)
const prompt = readFileSync(promptPath, 'utf8')
const outPath = resolve(PROJECT, spec.out)

const args = ['exec', '-C', PROJECT, '--skip-git-repo-check',
  '--dangerously-bypass-approvals-and-sandbox']
for (const img of spec.images) args.push('-i', img)
args.push('-')

mkdirSync(dirname(outPath), { recursive: true })

const t0 = Date.now()
console.log(`[${spec.name}] start, images=${spec.images.length}, prompt=${promptPath}`)

const p = spawn('node', [CODEX_JS, ...args], {
  windowsHide: true,
  env: { ...process.env, PYTHONIOENCODING: 'utf-8', LANG: 'zh_CN.UTF-8' },
  stdio: ['pipe', 'pipe', 'pipe'],
})

let out = ''
let err = ''
p.stdout.setEncoding('utf8')
p.stderr.setEncoding('utf8')
p.stdout.on('data', d => { out += d })
p.stderr.on('data', d => { err += d })

const killer = setTimeout(() => {
  try { p.kill() } catch {}
  err += '\n[TIMEOUT 12min]\n'
}, 12 * 60 * 1000)

p.on('error', e => {
  clearTimeout(killer)
  const msg = `[${spec.name}] SPAWN_ERROR ${e && e.message}\n${e && e.stack || ''}` + `\nstderr:\n${err}`
  writeFileSync(outPath, msg, 'utf8')
  console.error(msg)
  process.exit(3)
})

p.stdin.write(prompt, 'utf8')
p.stdin.end()

p.on('close', code => {
  clearTimeout(killer)
  const secs = ((Date.now() - t0) / 1000).toFixed(0)
  writeFileSync(outPath, out, 'utf8')
  writeFileSync(outPath.replace(/\.md$/, '.stderr.txt'), err, 'utf8')
  console.log(`[${spec.name}] exit=${code} ${secs}s stdout=${out.length}B stderr=${err.length}B -> ${outPath}`)
  if (err.trim()) console.log(`[${spec.name}] stderr head: ` + err.slice(0, 600))
  process.exit(code === 0 ? 0 : 4)
})
