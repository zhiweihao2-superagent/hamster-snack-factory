/**
 * 一键构建微信小游戏包（wx-minigame/）：
 *   与网页版 100% 共用同一份源码（game.orig.js + tools/adapter.js + tools/rpg.js + tools/shop.js），
 *   但把所有图片/特效/像素字体拆为独立静态文件放进 wx-minigame/assets/，
 *   让主包体远低于微信 4 MB 上限，且启动加载更快。
 *
 * 用法：node tools/build-wx.mjs
 */
import { mkdir, readdir, readFile, writeFile, copyFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const wxRoot = join(root, 'wx-minigame');
const wxAssets = join(wxRoot, 'assets');
const wxJs = join(wxRoot, 'js');

const read = (p) => readFile(join(root, p), 'utf8');

await mkdir(wxJs, { recursive: true });
await rm(wxAssets, { recursive: true, force: true });
await mkdir(join(wxAssets, 'picks'), { recursive: true });
await mkdir(join(wxAssets, 'frames'), { recursive: true });
await mkdir(join(wxAssets, 'fx'), { recursive: true });
await mkdir(join(wxAssets, 'fonts'), { recursive: true });

/* 1. 复制角色/物品贴图（art/tessera/picks/*@4x.png） */
const unitArtMap = {};
const picksDir = join(root, 'art', 'tessera', 'picks');
if (existsSync(picksDir)) {
  const files = (await readdir(picksDir)).filter((f) => f.endsWith('@4x.png')).sort();
  for (const f of files) {
    const key = f.replace(/@4x\.png$/, '');
    const destName = key + '.png';
    await copyFile(join(picksDir, f), join(wxAssets, 'picks', destName));
    unitArtMap[key] = 'assets/picks/' + destName;
  }
}

/* 2. 复制多帧动画（art/frames/<key>/<frame>.png） */
const unitFramesMap = {};
const framesRoot = join(root, 'art', 'frames');
if (existsSync(framesRoot)) {
  const dirs = (await readdir(framesRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirs) {
    const files = (await readdir(join(framesRoot, d.name))).filter((f) => f.endsWith('.png')).sort();
    if (!files.length) continue;
    await mkdir(join(wxAssets, 'frames', d.name), { recursive: true });
    unitFramesMap[d.name] = {};
    for (const f of files) {
      await copyFile(join(framesRoot, d.name, f), join(wxAssets, 'frames', d.name, f));
      unitFramesMap[d.name][f.replace(/\.png$/, '')] = 'assets/frames/' + d.name + '/' + f;
    }
  }
}

/* 3. 复制战斗/合击特效贴图（统一使用原生 PNG，避免微信 iOS/部分安卓真机无法解码本地 .webp 导致合击特效隐身） */
const fxArtMap = {};
const fxMetaMap = {};
const fxRoot = join(root, 'art', 'fx');
if (existsSync(fxRoot)) {
  const dirs = (await readdir(fxRoot, { withFileTypes: true })).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  for (const d of dirs) {
    const ppng = join(fxRoot, d.name, d.name + '_p.png');
    const png = join(fxRoot, d.name, d.name + '.png');
    const webp = join(fxRoot, d.name, d.name + '.webp');
    const jsonPath = join(fxRoot, d.name, d.name + '.json');
    if (!existsSync(jsonPath)) continue;
    const srcImg = existsSync(ppng) ? ppng : (existsSync(png) ? png : (existsSync(webp) ? webp : ''));
    if (!srcImg) continue;
    const ext = srcImg.endsWith('.webp') ? '.webp' : '.png';
    await copyFile(srcImg, join(wxAssets, 'fx', d.name + ext));
    fxArtMap[d.name] = 'assets/fx/' + d.name + ext;
    fxMetaMap[d.name] = JSON.parse(await readFile(jsonPath, 'utf8'));
  }
}

/* 4. 复制像素字体（TTF 供 wx.loadFont 原生加载） */
let pixelFontPath = '';
const ttfSrc = join(root, 'tools', '_font', 'pixel.ttf');
if (existsSync(ttfSrc)) {
  await copyFile(ttfSrc, join(wxAssets, 'fonts', 'pixel.ttf'));
  pixelFontPath = 'assets/fonts/pixel.ttf';
}

/* 5. 同步 game.json → wx-minigame/js/game-assets.js（顺手把 stage_bg base64 拆成独立 PNG） */
let gameJson = JSON.parse(await read('game.json'));
const distHtml = existsSync(join(root, 'dist', 'index.html')) ? await read('dist/index.html') : '';
if (!gameJson.assets) gameJson.assets = {};
const stageBgMatch = distHtml.match(/"stage_bg":"data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
if (stageBgMatch) {
  await writeFile(join(wxAssets, 'stage_bg.png'), Buffer.from(stageBgMatch[1], 'base64'));
  gameJson.assets.stage_bg = 'assets/stage_bg.png';
} else if (typeof gameJson.assets.stage_bg === 'string' && gameJson.assets.stage_bg.startsWith('data:image/png;base64,')) {
  await writeFile(join(wxAssets, 'stage_bg.png'), Buffer.from(gameJson.assets.stage_bg.split(',')[1], 'base64'));
  gameJson.assets.stage_bg = 'assets/stage_bg.png';
}
const gameAssetsJs = `/* 自动生成：由 tools/build-wx.mjs 从 game.json 同步 */\n`
  + `var _root = (typeof GameGlobal !== 'undefined') ? GameGlobal : ((typeof window !== 'undefined') ? window : globalThis);\n`
  + `var _win = _root.window || _root;\n`
  + `_win.GAME = Object.assign(_win.GAME || {}, ${JSON.stringify(gameJson)});\n`
  + `_root.GAME = _win.GAME;\n`;
await writeFile(join(wxJs, 'game-assets.js'), gameAssetsJs, 'utf8');

/* 6. 生成静态资源路径清单 wx-minigame/js/asset-manifest.js */
let buildTag = 'v0.38.0';
try {
  const cl = await read('CHANGELOG.md');
  const m = cl.match(/^##\s*(\d+\.\d+\.\d+)/m);
  if (m) buildTag = 'v' + m[1];
} catch (e) {}

const manifestJs = `/* 自动生成：微信小游戏静态资源路径清单（拆分自 base64，压减主包体积） */\n`
  + `var _r = (typeof GameGlobal !== 'undefined') ? GameGlobal : ((typeof window !== 'undefined') ? window : globalThis);\n`
  + `var _w = _r.window || _r;\n`
  + `_w.BUILD_TAG = ${JSON.stringify(buildTag)};\n`
  + `_w.PIXEL_FONT_PATH = ${JSON.stringify(pixelFontPath)};\n`
  + `_w.UNIT_ART = ${JSON.stringify(unitArtMap, null, 2)};\n`
  + `_w.UNIT_FRAMES = ${JSON.stringify(unitFramesMap, null, 2)};\n`
  + `_w.FX_ART = ${JSON.stringify(fxArtMap, null, 2)};\n`
  + `_w.FX_META = ${JSON.stringify(fxMetaMap, null, 2)};\n`;
await writeFile(join(wxJs, 'asset-manifest.js'), manifestJs, 'utf8');

/* 7. 合成无 base64 的纯净版 core-game.js（与网页版逻辑完全一致） */
const body = await read('game.orig.js');
const adapter = await read('tools/adapter.js');
const rpg = await read('tools/rpg.js');
const shop = await read('tools/shop.js');
const closing = body.lastIndexOf('})();');
if (closing < 0) throw new Error('game.orig.js 缺少 IIFE 结尾');

const coreGame = body.slice(0, closing)
  + '\n/* ===== adapter.js ===== */\n' + adapter
  + '\n/* ===== rpg.js ===== */\n' + rpg
  + '\n/* ===== shop.js ===== */\n' + shop
  + '\n})();\n';
await writeFile(join(wxJs, 'core-game.js'), coreGame, 'utf8');

/* 8. 统计整个 wx-minigame 目录包体大小 */
async function dirSize(dir) {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else total += (await stat(p)).size;
  }
  return total;
}
const totalBytes = await dirSize(wxRoot);
const coreBytes = Buffer.byteLength(coreGame);
const assetsBytes = await dirSize(wxAssets);
console.log(`wx-minigame 构建完成：`);
console.log(`  core-game.js : ${(coreBytes / 1024).toFixed(1)} KB（纯逻辑，零 base64）`);
console.log(`  assets/      : ${(assetsBytes / 1024).toFixed(1)} KB（${Object.keys(unitArtMap).length} 贴图 + ${Object.keys(unitFramesMap).length} 帧动画 + ${Object.keys(fxArtMap).length} 特效 + TTF 字体）`);
console.log(`  整包总大小    : ${(totalBytes / 1024 / 1024).toFixed(2)} MB / 4.00 MB 主包上限`);
