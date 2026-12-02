/* ---------- 0. 工程清单：关卡、工具都从 game.json 的 rules 来 ---------- */
var GAME = (typeof window !== 'undefined' && window.GAME) || {};
var RULES = GAME.rules || {};

if (RULES.levels && RULES.levels.length){
  LEVELS.length = 0;
  for (var _li = 0; _li < RULES.levels.length; _li++){
    var _src = RULES.levels[_li] || {};
    LEVELS.push({
      name: String(_src.name || ('第 ' + (_li + 1) + ' 关')),
      steps: Math.max(1, +_src.steps || 6),
      target: Math.max(3, +_src.target || 40),
      want: (_src.want === undefined || _src.want === null) ? undefined : +_src.want,
      need: +_src.need || 0,
      hint: _src.hint || '',
      tip: _src.tip || ''
    });
  }
}

/* ---------- 1. 存档：最高关卡、最大单次进度、通关次数、音效开关 ---------- */
var SAVE_KEY = 'hamsterSnackFactory.save.v2';
var SAVE = { best: 1, bestGain: 0, plays: 0, wins: 0, mute: false };

/* ---------- 像素字体（12px 点阵，构建时以 base64 注入 window.PIXEL_FONT） ----------
   目的：整个 UI 的文字也变成像素风。字体是「缝合像素字体 Fusion Pixel 12px」的 zh_hans 子集，
   只保留游戏里真正用到的 1199 个字符（约 36 KB woff2），许可证 SIL OFL 1.1（见 tools/_font/x/OFL.txt）。 */
var PIXEL_FAMILY = 'px12';
var PIXEL_FONT_OK = false;

function loadPixelFont(done){
  try {
    /* 微信小游戏：用 wx.loadFont 加载包内独立 TTF 文件（加双引号防止字体名含空格/数字导致 ctx.font 解析失效退回宋体） */
    if (typeof wx !== 'undefined' && wx && typeof wx.loadFont === 'function' && window.PIXEL_FONT_PATH){
      var wxFam = wx.loadFont(window.PIXEL_FONT_PATH);
      if (wxFam){
        PIXEL_FAMILY = '"' + String(wxFam).replace(/"/g, '') + '"';
        PIXEL_FONT_OK = true;
        if (done) done(true);
        return;
      }
    }
    if (typeof window === 'undefined' || !window.PIXEL_FONT || typeof FontFace === 'undefined'){
      if (done) done(false);
      return;
    }
    var face = new FontFace(PIXEL_FAMILY, 'url(' + window.PIXEL_FONT + ')');
    face.load().then(function(f){
      try { document.fonts.add(f); } catch (e) {}
      PIXEL_FONT_OK = true;
      if (done) done(true);
    }).catch(function(){ if (done) done(false); });
  } catch (e) { if (done) done(false); }
}
loadPixelFont();

/* 文字统一走像素字体：字号取整（配合 2× DPR，笔画正好落在整数设备像素上） */
var _txtBase = txt;
txt = function(str, x, y, size, color, align, bold){
  if (!PIXEL_FONT_OK){
    _txtBase(str, x, y, size, color, align, bold);
    return;
  }
  var px = Math.max(7, Math.round(size));
  ctx.font = (bold ? '700 ' : '400 ') + px + 'px ' + PIXEL_FAMILY
    + ',-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(str, Math.round(x), Math.round(y));
};

function loadSave(){
  try {
    var raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    var obj = JSON.parse(raw);
    if (obj && typeof obj === 'object'){
      if (obj.best) SAVE.best = Math.max(1, +obj.best || 1);
      if (obj.bestGain) SAVE.bestGain = Math.max(0, +obj.bestGain || 0);
      if (obj.plays) SAVE.plays = Math.max(0, +obj.plays || 0);
      if (obj.wins) SAVE.wins = Math.max(0, +obj.wins || 0);
      SAVE.mute = !!obj.mute;
    }
  } catch (e) { /* 隐私模式 / 微信未登录：只是不存，不影响玩 */ }
}

function saveNow(){
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(SAVE)); } catch (e) {}
}

loadSave();

/* ---------- 2. 音乐 & 音效：WebAudio / 微信 WebAudio 实时芯片合成，零额外包体 ---------- */
var AC = null, AC_DEAD = false, SFX_GAIN = 0.11, BGM_GAIN = 0.042;
var AUDIO_UNLOCKED = false, APP_HIDDEN = false;

function audioCtx(){
  if (AC || AC_DEAD) return AC;
  try {
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor && typeof wx !== 'undefined' && wx && typeof wx.createWebAudioContext === 'function'){
      AC = wx.createWebAudioContext();
      return AC;
    }
    if (!Ctor){ AC_DEAD = true; return null; }
    AC = new Ctor();
  } catch (e) { AC_DEAD = true; AC = null; }
  return AC;
}

function unlockAudio(){
  AUDIO_UNLOCKED = true;
  var c = audioCtx();
  if (!c) return;
  try { if (c.state === 'suspended' && c.resume) c.resume(); } catch (e) {}
  bgmEnsureTimer();
}

function toggleAudioMute(){
  SAVE.mute = !SAVE.mute;
  saveNow();
  if (SAVE.mute){
    bgmStop();
  } else {
    unlockAudio();
    sfx('tap');
  }
  return SAVE.mute;
}

/* 像素小喇叭图标按钮（通用绘制：封面/商店/战斗都能直接用） */
function drawMuteBtn(x, y, size){
  var muted = !!SAVE.mute;
  ctx.save();
  rr(x, y, size, size, 8);
  ctx.fillStyle = muted ? 'rgba(42,32,56,.88)' : 'rgba(56,44,82,.92)';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = muted ? 'rgba(180,166,204,.38)' : 'rgba(255,214,102,.65)';
  ctx.stroke();
  /* 像素小喇叭轮廓 */
  var cx = Math.round(x + size * 0.38), cy = Math.round(y + size * 0.50);
  ctx.fillStyle = muted ? '#8f84a8' : '#ffd98a';
  ctx.fillRect(cx - 5, cy - 3, 4, 6);
  ctx.beginPath();
  ctx.moveTo(cx - 1, cy - 3);
  ctx.lineTo(cx + 4, cy - 7);
  ctx.lineTo(cx + 4, cy + 7);
  ctx.lineTo(cx - 1, cy + 3);
  ctx.closePath();
  ctx.fill();
  if (muted){
    ctx.strokeStyle = '#ff7b6b';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx + 6, cy - 4); ctx.lineTo(cx + 11, cy + 4);
    ctx.moveTo(cx + 11, cy - 4); ctx.lineTo(cx + 6, cy + 4);
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#ffd98a';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(cx + 5, cy, 4, -0.7, 0.7); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx + 5, cy, 7.5, -0.65, 0.65); ctx.stroke();
  }
  ctx.restore();
}

/* 3 首原声像素芯片 BGM（封面/商店欢快烘焙风 · 普通战斗轻快闯关风 · Boss 燃系压迫风） */
var NOTE_HZ = {
  0: 0,
  C3: 130.81, D3: 146.83, Eb3: 155.56, E3: 164.81, F3: 174.61, G3: 196.00, Ab3: 207.65, A3: 220.00, Bb3: 233.08, B3: 246.94,
  C4: 261.63, D4: 293.66, Eb4: 311.13, E4: 329.63, F4: 349.23, Fs4: 369.99, G4: 392.00, Ab4: 415.30, A4: 440.00, Bb4: 466.16, B4: 493.88,
  C5: 523.25, D5: 587.33, Eb5: 622.25, E5: 659.25, F5: 698.46, Fs5: 739.99, G5: 783.99, A5: 880.00, Bb5: 932.33, B5: 987.77,
  C6: 1046.50, D6: 1174.66
};

var BGM_TRACKS = {
  /* 轻松暖心烘焙工厂风（C 大调，118 BPM） */
  shop: {
    stepMs: 254,
    lead: ['E5',0,'G5','A5','G5',0,'E5','C5', 'D5',0,'E5','G5','E5',0,0,0,
           'A5',0,'G5','E5','F5',0,'E5','D5', 'E5','G5','C6','G5','E5',0,'D5',0],
    bass: ['C3',0,'G3',0,'C3',0,'G3',0, 'F3',0,'C4',0,'G3',0,'D3',0,
           'A3',0,'E3',0,'F3',0,'C3',0, 'G3',0,'B3',0,'C3',0,'G3',0],
    leadType: 'triangle', bassType: 'sine', hat: false
  },
  /* 轻快三消战斗风（G 大调，138 BPM） */
  battle: {
    stepMs: 217,
    lead: ['G5','B5','D6',0,'B5','A5','G5',0, 'E5','G5','A5','B5','A5',0,'G5',0,
           'G5','B5','D6','B5','C6',0,'A5','Fs5', 'G5','A5','B5','D6','G5',0,0,0],
    bass: ['G3','G3','D3','G3','E3','E3','B3','E3', 'C3','C3','G3','C3','D3','D3','A3','D3',
           'G3','G3','D3','G3','C3','C3','D3','D3', 'E3','G3','D3','A3','G3',0,'D3',0],
    leadType: 'square', bassType: 'triangle', hat: true
  },
  /* Boss 燃系紧迫风（D 小调，152 BPM） */
  boss: {
    stepMs: 197,
    lead: ['D5',0,'F5','A5','Bb5','A5','G5','F5', 'E5',0,'G5','A5','G5','F5','E5','D5',
           'D5','F5','A5','D6','C6','Bb5','A5','G5', 'A5',0,'Bb5','A5','F5','E5','D5',0],
    bass: ['D3','D3','A3','D3','Bb3','Bb3','F3','Bb3', 'C3','C3','G3','C3','A3','A3','E3','A3',
           'D3','D3','A3','D3','G3','G3','D3','G3', 'A3','A3','E3','A3','D3','A3','D3',0],
    leadType: 'sawtooth', bassType: 'triangle', hat: true
  }
};

var BGM = { track: '', step: 0, timer: null };

function bgmDesiredTrack(){
  if (SAVE.mute || APP_HIDDEN || !AUDIO_UNLOCKED) return '';
  if (typeof S === 'undefined' || !S) return 'shop';
  if (S.phase === 'win' || S.phase === 'lose') return '';
  if (S.phase === 'play'){
    if (typeof R !== 'undefined' && R && Array.isArray(R.enemies)){
      for (var i = 0; i < R.enemies.length; i++){
        if (R.enemies[i] && R.enemies[i].alive && R.enemies[i].boss) return 'boss';
      }
    }
    return 'battle';
  }
  return 'shop';
}

function bgmPlayNote(freq, durSec, type, gainVal){
  if (!freq || SAVE.mute || APP_HIDDEN) return;
  var c = audioCtx();
  if (!c || c.state === 'suspended') return;
  try {
    var t0 = c.currentTime || 0;
    var osc = c.createOscillator();
    var env = c.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(gainVal, t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + Math.max(0.04, durSec));
    osc.connect(env);
    env.connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + durSec + 0.03);
  } catch (e) {}
}

function bgmTick(){
  var want = bgmDesiredTrack();
  if (!want){
    bgmStop();
    return;
  }
  if (want !== BGM.track){
    BGM.track = want;
    BGM.step = 0;
  }
  var tr = BGM_TRACKS[BGM.track];
  if (!tr) return;
  var idx = BGM.step % tr.lead.length;
  var dur = (tr.stepMs / 1000) * 0.85;
  var lNote = tr.lead[idx];
  var bNote = tr.bass[idx];
  if (lNote && NOTE_HZ[lNote]){
    bgmPlayNote(NOTE_HZ[lNote], dur, tr.leadType, tr.leadType === 'sawtooth' ? BGM_GAIN * 0.55 : (tr.leadType === 'square' ? BGM_GAIN * 0.62 : BGM_GAIN));
  }
  if (bNote && NOTE_HZ[bNote]){
    bgmPlayNote(NOTE_HZ[bNote], dur * 0.92, tr.bassType, BGM_GAIN * 0.95);
  }
  if (tr.hat && (idx % 2 === 1)){
    noise(26, 0.012, 6500);
  }
  BGM.step = (BGM.step + 1) % tr.lead.length;
  BGM.timer = setTimeout(bgmTick, tr.stepMs);
}

function bgmEnsureTimer(){
  if (BGM.timer || SAVE.mute || APP_HIDDEN || !AUDIO_UNLOCKED) return;
  var want = bgmDesiredTrack();
  if (!want) return;
  BGM.track = want;
  BGM.timer = setTimeout(bgmTick, 80);
}

function bgmStop(){
  if (BGM.timer){ clearTimeout(BGM.timer); BGM.timer = null; }
  BGM.track = '';
}

/* 微信 & 浏览器前后台生命周期：切后台自动静音暂停，回前台自动恢复 */
try {
  if (typeof wx !== 'undefined' && wx){
    if (typeof wx.onHide === 'function') wx.onHide(function(){ APP_HIDDEN = true; bgmStop(); try { if (AC && AC.suspend) AC.suspend(); } catch (e) {} });
    if (typeof wx.onShow === 'function') wx.onShow(function(){ APP_HIDDEN = false; try { if (AC && AC.resume) AC.resume(); } catch (e) {} bgmEnsureTimer(); });
  }
  if (typeof document !== 'undefined' && document.addEventListener){
    document.addEventListener('visibilitychange', function(){
      APP_HIDDEN = !!document.hidden;
      if (APP_HIDDEN){ bgmStop(); try { if (AC && AC.suspend) AC.suspend(); } catch (e) {} }
      else { try { if (AC && AC.resume) AC.resume(); } catch (e) {} bgmEnsureTimer(); }
    });
  }
} catch (e) {}

window.__bgmState = function(){ return { track: BGM.track, step: BGM.step, muted: !!SAVE.mute, unlocked: AUDIO_UNLOCKED, active: !!BGM.timer }; };
window.__toggleMute = toggleAudioMute;

function blip(freq, toFreq, ms, type, gain, delay){
  if (SAVE.mute || APP_HIDDEN) return;
  var c = audioCtx();
  if (!c) return;
  try {
    var t0 = (c.currentTime || 0) + (delay || 0);
    var osc = c.createOscillator();
    var env = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (toFreq && toFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, toFreq), t0 + ms / 1000);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain || SFX_GAIN), t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    osc.connect(env);
    env.connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  } catch (e) {}
}

function noise(ms, gain, lowpass){
  if (SAVE.mute || APP_HIDDEN) return;
  var c = audioCtx();
  if (!c || !c.createBuffer) return;
  try {
    var n = Math.max(1, Math.floor((c.sampleRate || 44100) * ms / 1000));
    var buf = c.createBuffer(1, n, c.sampleRate || 44100);
    var data = buf.getChannelData(0);
    for (var i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = c.createBufferSource();
    src.buffer = buf;
    var env = c.createGain();
    env.gain.value = gain || 0.05;
    var filter = null;
    if (c.createBiquadFilter && lowpass){
      filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lowpass;
      src.connect(filter);
      filter.connect(env);
    } else {
      src.connect(env);
    }
    env.connect(c.destination);
    src.start(0);
  } catch (e) {}
}

/* 调试口：逐个音色试一遍，确认合成器不抛错（无头环境听不到声音，只验通路） */
window.__sfxProbe = function(name){
  try { sfx(name); return 'ok'; } catch (e) { return 'ERR ' + e.message; }
};
function sfx(name, opt){
  try { return sfx0(name, opt); } catch (e) { return; }
}
function sfx0(name, opt){
  if (SAVE.mute || APP_HIDDEN) return;
  opt = opt || {};
  if (name === 'tap'){
    blip(660, 480, 65, 'square', 0.048);
  } else if (name === 'swap'){
    blip(520, 760, 75, 'triangle', 0.07);
  } else if (name === 'invalid'){
    blip(220, 160, 110, 'sawtooth', 0.05);
  } else if (name === 'pop'){
    /* 消除：五声音阶逐连击上扬 + 清脆爆裂噪声 */
    var penta = [523, 587, 659, 784, 880, 1047, 1175];
    var step = Math.min(penta.length - 1, Math.max(0, (opt.round || 1) - 1));
    var f0 = penta[step];
    blip(f0, f0 * 1.35, 110, 'triangle', 0.095);
    blip(f0 * 2, f0 * 2.2, 65, 'sine', 0.035, 0.02);
    noise(50, 0.04, 2400);
  } else if (name === 'combo'){
    blip(587, 784, 85, 'triangle', 0.08);
    blip(880, 1175, 120, 'triangle', 0.07, 0.055);
  } else if (name === 'ult'){
    /* 合击/大招：爆发琶音 + 低频冲击 */
    var un = [523, 659, 784, 1047, 1319];
    for (var ui = 0; ui < un.length; ui++) blip(un[ui], un[ui] * 1.05, 130, 'square', 0.065, ui * 0.045);
    blip(160, 70, 220, 'sawtooth', 0.09, 0.14);
    noise(180, 0.065, 3400);
  } else if (name === 'buy' || name === 'coin'){
    /* 金币叮当双响 */
    blip(988, 988, 65, 'square', 0.055);
    blip(1319, 1319, 150, 'triangle', 0.075, 0.06);
  } else if (name === 'promote'){
    /* 转职成功：明亮升阶号角 */
    var pn = [523, 659, 784, 1047, 1319];
    for (var pi = 0; pi < pn.length; pi++) blip(pn[pi], pn[pi], 170, 'triangle', 0.08, pi * 0.07);
    blip(1568, 1568, 320, 'sine', 0.05, 0.34);
  } else if (name === 'bossWarn'){
    /* Boss 登场警报 */
    blip(196, 147, 220, 'sawtooth', 0.095);
    blip(147, 110, 280, 'sawtooth', 0.10, 0.18);
    noise(240, 0.06, 1400);
  } else if (name === 'tool'){
    blip(180, 940, 200, 'sawtooth', 0.08);
    noise(160, 0.06, 3200);
  } else if (name === 'pick'){
    blip(720, 720, 85, 'triangle', 0.07);
    blip(960, 960, 125, 'triangle', 0.065, 0.075);
  } else if (name === 'win'){
    var notes = [523, 659, 784, 1047, 1319];
    for (var i = 0; i < notes.length; i++) blip(notes[i], notes[i], 210, 'triangle', 0.085, i * 0.10);
    blip(1047, 1047, 420, 'sine', 0.05, 0.42);
  } else if (name === 'lose'){
    blip(440, 349, 160, 'triangle', 0.075);
    blip(349, 261, 180, 'triangle', 0.07, 0.14);
    blip(261, 174, 340, 'sine', 0.08, 0.28);
  } else if (name === 'reshuffle'){
    blip(300, 620, 160, 'sine', 0.06);
  } else if (name === 'hit'){
    /* 轻击：短促的"啪" + 一点噪声当冲击 */
    blip(320, 180, 70, 'square', 0.06);
    noise(40, 0.03, 2600);
  } else if (name === 'hitBig'){
    /* 重击：低频下坠 + 更长噪声尾巴 */
    blip(180, 90, 150, 'sawtooth', 0.09);
    noise(90, 0.055, 1800);
  } else if (name === 'crit'){
    /* 暴击/穿甲：金属裂开的两段音 */
    blip(900, 1400, 70, 'triangle', 0.08);
    blip(1400, 500, 140, 'square', 0.06, 0.05);
    noise(70, 0.04, 4200);
  } else if (name === 'break'){
    /* 破箱/破盾：干脆的一声脆裂 */
    blip(700, 260, 120, 'square', 0.07);
    noise(110, 0.05, 3800);
  } else if (name === 'shield'){
    /* 护甲吸收：闷闷的"咚" */
    blip(220, 150, 110, 'sine', 0.05);
  } else if (name === 'heal'){
    /* 治疗：上行三音 */
    blip(660, 660, 90, 'sine', 0.05);
    blip(880, 880, 90, 'sine', 0.045, 0.06);
    blip(1100, 1100, 120, 'sine', 0.04, 0.12);
  } else if (name === 'down'){
    /* 阵亡：下滑 + 噪声 */
    blip(300, 90, 280, 'sawtooth', 0.07);
    noise(200, 0.04, 900);

  } else if (name === 'elite'){
    /* 精英登场：低音冲击 + 金属尾 */
    blip(140, 90, 260, 'sawtooth', 0.10);
    noise(200, 0.07, 1600);
    blip(520, 780, 160, 'triangle', 0.06, 0.10);
  } else if (name === 'gachaFlip'){
    /* 翻牌：短促的"唰" */
    noise(60, 0.035, 5200);
    blip(880, 1200, 60, 'sine', 0.05);
  } else if (name === 'gachaGold'){
    /* Ⅲ 级：上行琶音 + 长尾泛音 */
    var gnotes = [784, 988, 1175, 1568];
    for (var gi = 0; gi < gnotes.length; gi++) blip(gnotes[gi], gnotes[gi], 220, 'triangle', 0.09, gi * 0.075);
    blip(2093, 2093, 420, 'sine', 0.05, 0.28);
  } else if (name === 'fuseClash'){
    /* 撞合：两段下坠 + 噪声 */
    blip(620, 180, 180, 'square', 0.08);
    noise(140, 0.06, 2400);
  } else if (name === 'fuseWin'){
    /* 组装成功：宽厚的大三和弦 */
    var fnotes = [523, 659, 784, 1047];
    for (var fi = 0; fi < fnotes.length; fi++) blip(fnotes[fi], fnotes[fi], 260, 'triangle', 0.07, fi * 0.09);
    blip(1568, 1568, 520, 'sine', 0.04, 0.3);
  }
}

/* ---------- 3. 美术槽：game.json 里有自定义图就用图，没有就沿用代码画的方块 ---------- */
var SLOT_OF_TYPE = ['snack_peanut', 'snack_cookie', 'snack_seed'];
var ART = {};

function loadArt(){
  var assets = GAME.assets || {};
  var slots = GAME.slots || {};
  var ids = ['hamster', 'snack_peanut', 'snack_cookie', 'snack_seed'];
  for (var i = 0; i < ids.length; i++){
    var id = ids[i];
    var meta = slots[id];
    if (!meta || !meta.custom || !assets[id]) continue;
    try {
      var img = new Image();
      img.__ready = false;
      img.onload = function(){ this.__ready = true; };
      img.onerror = function(){ this.__ready = false; };
      img.src = assets[id];
      ART[id] = img;
    } catch (e) { /* 微信旧基础库没有 Image，就留在代码美术 */ }
  }
}

loadArt();

var _drawTile = drawTile;
drawTile = function(x, y, size, t, dim){
  var img = SLOT_OF_TYPE[t] ? ART[SLOT_OF_TYPE[t]] : null;
  if (img && img.__ready && !dim){
    try { ctx.drawImage(img, x, y, size, size); return; } catch (e) {}
  }
  return _drawTile(x, y, size, t, dim);
};

var _drawHamster = drawHamster;
drawHamster = function(x, y, size, snack, bob){
  var img = ART.hamster;
  if (img && img.__ready){
    try { ctx.drawImage(img, x, y + (bob || 0), size, size); return; } catch (e) {}
  }
  return _drawHamster(x, y, size, snack, bob);
};

/* ---------- 4. 音效 / 存档挂点：包一层，规则不动 ---------- */
var _commitClear = commitClear;
commitClear = function(cells, round, log, rec, label){
  var gain = _commitClear.apply(null, arguments);
  if (gain > 0) sfx(round >= 2 ? 'combo' : 'pop', { round: round });
  return gain;
};

var _useTool = useTool;
useTool = function(id, cell){
  var res = _useTool.apply(null, arguments);
  if (res === 'used') sfx('tool');
  else if (res === 'off') sfx('invalid');
  return res;
};

var _reshuffle = reshuffle;
reshuffle = function(){
  var res = _reshuffle.apply(null, arguments);
  sfx('reshuffle');
  return res;
};

var _chooseUpgrade = chooseUpgrade;
chooseUpgrade = function(id){
  sfx('pick');
  return _chooseUpgrade.apply(null, arguments);
};

var _newRun = newRun;
newRun = function(seed){
  loadSave();
  SAVE.plays++;
  saveNow();
  sfx('tap');
  return _newRun.apply(null, arguments);
};

var _afterResolve = afterResolve;
afterResolve = function(){
  var res = _afterResolve.apply(null, arguments);
  if (S.phase === 'lose'){
    SAVE.best = Math.max(SAVE.best, S.level);
    SAVE.bestGain = Math.max(SAVE.bestGain, S.maxGain || 0);
    saveNow();
    sfx('lose');
  }
  return res;
};

var _finishLevel = finishLevel;
finishLevel = function(){
  var res = _finishLevel.apply(null, arguments);
  SAVE.best = Math.max(SAVE.best, Math.min(LEVELS.length, S.level));
  SAVE.bestGain = Math.max(SAVE.bestGain, S.maxGain || 0);
  if (S.phase === 'win'){ SAVE.wins++; sfx('win'); } else { sfx('pick'); }
  saveNow();
  return res;
};

/* ---------- 5. 标题页：存档回显 + 音效开关 ---------- */
function toggleMute(){
  return toggleAudioMute();
}

function drawMuteChip(){
  var w = Math.round(Math.min(92, W * 0.24));
  var h = Math.round(Math.min(32, Math.max(26, W * 0.078)));
  var x = W - L.pad - w, y = Math.round(Math.max(14, H * 0.022));
  rr(x, y, w, h, h / 2);
  ctx.fillStyle = SAVE.mute ? 'rgba(24,19,36,.84)' : 'rgba(34,26,48,.88)'; ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = SAVE.mute ? 'rgba(155,146,180,.5)' : 'rgba(232,172,80,.85)';
  ctx.stroke();
  txt(SAVE.mute ? '声音 关' : '声音 开', x + w / 2, y + h * 0.65,
      Math.max(11, Math.round(W * 0.03)), SAVE.mute ? '#b0a6c6' : '#ffd98a', 'center', true);
  HIT.mute = [x, y, w, h];
}

var _drawTitle = drawTitle;
drawTitle = function(){
  _drawTitle();
  /* 最高关/金币那行改由 shop.js 的标题覆盖层统一出一行，这里不再重复打印 */
  drawMuteChip();
};

/* ---------- 6. 主绘制包一层：微信安全区整体下移 ---------- */
var _draw = draw;
draw = function(){
  if (SAFE_TOP || SAFE_BOT){
    ctx.save();
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H + SAFE_TOP + SAFE_BOT);
    ctx.translate(0, SAFE_TOP);
    _draw();
    ctx.restore();
  } else {
    _draw();
  }
};

/* ---------- 7. 输入补充：静音按钮（捕获阶段吞掉），键盘快捷 ---------- */
canvas.addEventListener('pointerdown', function(e){
  try {
    unlockAudio();
    var rect = canvas.getBoundingClientRect();
    var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
    if (S.phase === 'title' && HIT.mute && inRect(pt, HIT.mute)){
      toggleMute();
      if (e.preventDefault) e.preventDefault();
      e.stopImmediatePropagation();
    }
  } catch (err) {}
}, true);

window.addEventListener('keydown', function(e){
  var k = e.key;
  if (k === 'm' || k === 'M'){ toggleMute(); return; }
  if (S.anim) return;
  if (k === 'Enter' || k === ' '){
    if (S.phase === 'title') newRun(Date.now() & 0x7fffffff);
    else if (S.phase === 'win') newRun((Date.now() ^ 0x5f3a) & 0x7fffffff);
    else if (S.phase === 'lose') startLevel(S.level);
    return;
  }
  if (S.phase === 'pick' && S.cand && S.cand.length){
    var idx = '123'.indexOf(k);
    if (idx >= 0 && idx < S.cand.length) chooseUpgrade(S.cand[idx]);
  }
}, false);

/* ---------- 8. 给 dsh-game-studio 的自动化接口 ---------- */
var PHASE_MAP = { title: 'title', shop: 'shop', play: 'playing', pick: 'playing', win: 'won', lose: 'lost' };

var _gameState = window.__gameState;
window.__gameState = function(){
  var raw = _gameState ? _gameState() : {};
  raw.phase = PHASE_MAP[S.phase] || 'playing';
  raw.phaseRaw = S.phase;
  raw.score = S.prog;
  raw.hearts = S.steps;
  raw.world = { w: W, h: H };
  raw.fps = 60;
  raw.tools = S.tools.slice();
  raw.arm = S.arm;
  raw.maxGain = S.maxGain;
  raw.best = SAVE.best;
  raw.muted = SAVE.mute;
  raw.safeTop = SAFE_TOP;
  return raw;
};

/* 无人操作时自己打：一次一个动作，等动画演完再下一步 */
window.__autoplay = function(){
  if (S.anim) return 'wait';
  if (S.phase === 'title'){ newRun(Date.now() & 0x7fffffff); return 'start'; }
  if (S.phase === 'win'){ newRun((Date.now() ^ 0x5f3a) & 0x7fffffff); return 'restart'; }
  if (S.phase === 'lose'){ startLevel(S.level); return 'retry'; }
  if (S.phase === 'pick'){
    if (S.cand && S.cand.length){ chooseUpgrade(S.cand[0]); return 'pick'; }
    return 'wait';
  }
  if (S.hintOpen){ S.hintOpen = false; return 'hint'; }
  for (var i = 0; i < TOOLS.length; i++){
    if (S.tools[i] > 0){
      useTool(i, TOOLS[i].needsCell ? [2, 2] : null);
      return 'tool';
    }
  }
  var mv = bestMove(S.board);
  if (!mv){ reshuffle(); return 'shuffle'; }
  trySwap(mv[0], mv[1]);
  return 'swap';
};

/* 侧栏缩略图：把代码画的角色单独渲染出来 */
window.__renderSlots = function(size){
  size = size || 256;
  var out = {};
  var ids = ['hamster', 'snack_peanut', 'snack_cookie', 'snack_seed'];
  for (var i = 0; i < ids.length; i++){
    var id = ids[i];
    try {
      var cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      var g = cv.getContext('2d');
      var keep = ctx;
      ctx = g;
      try {
        if (id === 'hamster'){
          drawHamster(size * 0.06, size * 0.02, size * 0.88, 0, 0);
        } else {
          drawTile(size * 0.08, size * 0.08, size * 0.84, SLOT_OF_TYPE.indexOf(id), false);
        }
      } finally {
        ctx = keep;
      }
      var url = cv.toDataURL('image/png');
      if (typeof url === 'string' && url.indexOf('data:image/png') === 0) out[id] = url;
    } catch (e) { /* 微信部分基础库没有 toDataURL，跳过即可 */ }
  }
  return out;
};

/* 微信转发文案 */
window.__wxSharePayload = function(){
  return { title: '仓鼠零食工厂 · 我已经开到第 ' + SAVE.best + ' 关了' };
};

/* 安全区变了（比如折叠屏/旋转）重新排一次版 */
resize();
