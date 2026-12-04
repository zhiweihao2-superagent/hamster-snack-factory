(function(){
'use strict';

/* ============================================================
   仓鼠零食工厂 · 第一版
   规则按《仓鼠零食工厂_游戏策划与开发说明.md》实现，美术为方块占位。
   逻辑与渲染分离：所有规则在 tick 之前同步算完，渲染只读状态。
   ============================================================ */

var N = 5;                       // 棋盘 5×5
var canvas = document.getElementById('game');
var ctx = canvas.getContext('2d');
var DPR = 1, W = 390, H = 844, L = {};

/* ---------- 微信小游戏安全区：状态栏 + 右上角胶囊 ---------- */
var SAFE_TOP = 0, SAFE_BOT = 0;
(function(){
  try {
    if (typeof wx === 'undefined' || !wx) return;
    var sa = window.__wxSafeArea;
    if (sa && sa.topHudY) SAFE_TOP = Math.round(sa.topHudY);
    if (sa && sa.bottom && window.innerHeight) SAFE_BOT = Math.max(0, Math.round(window.innerHeight - sa.bottom));
  } catch (e) {}
})();

/* ---------- 零食：三种，颜色与轮廓都不同 ---------- */
var TYPES = [
  { name:'花生', base:'#e8ac50', dark:'#a9762c', glyph:'peanut' },
  { name:'饼干', base:'#d96d55', dark:'#a34834', glyph:'cookie' },
  { name:'瓜子', base:'#6da373', dark:'#447049', glyph:'seed'   }
];

/* ---------- 礼盒图案（先手工做三张） ---------- */
var PATTERNS = [
  { name:'笑脸', rows:[
    '...........',
    '..#######..',
    '.#########.',
    '###.###.###',
    '###########',
    '###########',
    '###.....###',
    '.####.####.',
    '..#######..',
    '...#####...',
    '...........'
  ]},
  { name:'爱心', rows:[
    '...........',
    '..##...##..',
    '.#########.',
    '###########',
    '###########',
    '.#########.',
    '..#######..',
    '...#####...',
    '....###....',
    '.....#.....',
    '...........'
  ]},
  { name:'快递箱', rows:[
    '...........',
    '..#######..',
    '.#########.',
    '###########',
    '###########',
    '#####.#####',
    '#####.#####',
    '#####.#####',
    '#####.#####',
    '###########',
    '...........'
  ]}
];

/* ---------- 五关（原型数值，未校准） ---------- */
var LEVELS = [
  { name:'工厂开张',   steps:5, target:40, hint:'swap',
    tip:'滑动相邻的两颗零食，三个排成一线就能消除。' },
  { name:'第一笔订单', steps:6, target:74, hint:'cascade',
    tip:'先消下面的，上面的零食掉下来还会继续消 —— 掉落连击不花步数。' },
  { name:'零食试吃会', steps:6, target:82,
    tip:'' },
  { name:'挑食订单',   steps:7, target:118, want:0, need:6, hint:'order',
    tip:'这关的订单要花生：只算真正消掉的花生，强化追加的通用进度不算。' },
  { name:'零食节',     steps:7, target:132,
    tip:'' }
];

/* ---------- 礼盒里开出来的工具：主动技能，点一下再用一次，直接改棋盘 ---------- */
/* needsCell：要先点盘上一格（打包机、大礼盒）；false 就是点一下立刻生效（仓鼠） */
var TOOLS = [
  { name:'打包机',   mark:'机', needsCell:true,
    desc:'点它，再点盘上一格：那一整行和一整列都打掉',
    tip:'点一格，整行整列一起打包出库' },
  { name:'打包仓鼠', mark:'鼠', needsCell:false,
    desc:'点它：仓鼠啃掉最多那种零食的 10 格',
    tip:'仓鼠上手，最多那种零食啃掉 10 格' },
  { name:'大礼盒',   mark:'礼', needsCell:true,
    desc:'点它，再点盘上一格：那一片 5×5 全炸开',
    tip:'点一格，周围 5×5 全炸' }
];

/* 每关通关后礼盒里开三样，挑一样带走（不是被动加成，是能点出来用的工具） */
var PACKS = [
  { tool:0, n:1, name:'打包机 ×1',   desc:'点它再点一格，整行整列一起打掉' },
  { tool:1, n:2, name:'打包仓鼠 ×2', desc:'点一下，最多那种零食啃掉 10 格' },
  { tool:2, n:1, name:'大礼盒 ×1',   desc:'点它再点一格，周围 5×5 全炸开' }
];

/* ---------- 随机数：统一注入，可复现 ---------- */
function mulberry32(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------- 状态 ---------- */
var S = {
  seed:0, rng:null,
  level:1, board:[], steps:0, stepsMax:0,
  prog:0, target:1, wantT:-1, need:0, have:0,
  upgrades:[], trig:{}, swapCount:0,
  tools:[0,0,0], arm:-1, rewardInfo:null,
  pattern:0, filledIdx:[],
  phase:'title', busy:false,
  maxGain:0, lastGain:0, cascadeMax:0,
  reshuffles:0,
  hintOpen:false, hintText:'',
  cand:[], picked:[],
  shakeUntil:0, punchUntil:0, gainFlashUntil:0,
  // 动画层：逻辑一步算完，动画把这一步摊到几帧里演出来
  anim:null, instant:false,
  pops:[], fallMap:null, parts:[],
  combo:0, comboTxt:0, tmpGain:0, popTxt:null,
  animFreeze:false,
  progShown:0,
  trace:[]
};

function rndInt(n){ return Math.floor(S.rng() * n); }
function own(id){ return S.upgrades.indexOf(id) >= 0; }   // 老接口留着，现在没人调
function cfg(){ return LEVELS[S.level - 1]; }

/* ============================================================
   棋盘逻辑
   ============================================================ */
function findRuns(b){
  var runs = [], r, c, t, e, i, len, cells;
  for (r = 0; r < N; r++){
    c = 0;
    while (c < N){
      t = b[r][c];
      if (t === null){ c++; continue; }
      e = c;
      while (e + 1 < N && b[r][e + 1] === t) e++;
      len = e - c + 1;
      if (len >= 3){
        cells = [];
        for (i = c; i <= e; i++) cells.push(r + ',' + i);
        runs.push({ dir:'h', t:t, len:len, cells:cells });
      }
      c = e + 1;
    }
  }
  for (c = 0; c < N; c++){
    r = 0;
    while (r < N){
      t = b[r][c];
      if (t === null){ r++; continue; }
      e = r;
      while (e + 1 < N && b[e + 1][c] === t) e++;
      len = e - r + 1;
      if (len >= 3){
        cells = [];
        for (i = r; i <= e; i++) cells.push(i + ',' + c);
        runs.push({ dir:'v', t:t, len:len, cells:cells });
      }
      r = e + 1;
    }
  }
  return runs;
}

function swapCells(b, a, c){
  var t = b[a[0]][a[1]];
  b[a[0]][a[1]] = b[c[0]][c[1]];
  b[c[0]][c[1]] = t;
}

function validMoves(b){
  var out = [], r, c;
  for (r = 0; r < N; r++){
    for (c = 0; c < N; c++){
      if (b[r][c] === null) continue;
      if (c + 1 < N && b[r][c+1] !== null){
        swapCells(b, [r,c], [r,c+1]);
        if (findRuns(b).length) out.push([[r,c],[r,c+1]]);
        swapCells(b, [r,c], [r,c+1]);
      }
      if (r + 1 < N && b[r+1][c] !== null){
        swapCells(b, [r,c], [r+1,c]);
        if (findRuns(b).length) out.push([[r,c],[r+1,c]]);
        swapCells(b, [r,c], [r+1,c]);
      }
    }
  }
  return out;
}

// 生成无现成匹配、且至少有一个合法交换的棋盘
function genBoard(){
  var b, guard = 0, r, c, tries, t, ok;
  do {
    b = [];
    for (r = 0; r < N; r++){
      b.push([]);
      for (c = 0; c < N; c++){
        tries = 0;
        do {
          t = rndInt(3); ok = true;
          if (c >= 2 && b[r][c-1] === t && b[r][c-2] === t) ok = false;
          if (r >= 2 && b[r-1][c] === t && b[r-2][c] === t) ok = false;
          tries++;
        } while (!ok && tries < 40);
        b[r][c] = t;
      }
    }
    guard++;
  } while (findRuns(b).length > 0 && guard < 60);
  if (!validMoves(b).length) return genBoard();
  return b;
}

function clearCells(cells){
  var i, k;
  for (i = 0; i < cells.length; i++){
    k = cells[i].split(',');
    S.board[+k[0]][+k[1]] = null;
  }
}

// 掉落 + 顶部补新
function dropRefill(){
  var c, r, col, i;
  for (c = 0; c < N; c++){
    col = [];
    for (r = N - 1; r >= 0; r--) if (S.board[r][c] !== null) col.push(S.board[r][c]);
    r = N - 1;
    for (i = 0; i < col.length; i++){ S.board[r][c] = col[i]; r--; }
    while (r >= 0){ S.board[r][c] = rndInt(3); r--; }   // 补进来的只会是三种零食，不会是炸弹
  }
}

/* 在盘上埋 n 颗炸弹（老机制已删，保留这个空壳会被误当成还在用） */

/* 把一批格子真正消掉：算分、清盘、掉落、录一段动画。
   cells 用 'r,c' 字符串；label 是这一步的来源（消除 / 打包机 / 仓鼠 / 大礼盒）。 */
function commitClear(cells, round, log, rec, label){
  var before = snapshot(), haveBefore = S.have;
  var i, k, r, c, t;
  var perType = [0,0,0];
  for (i = 0; i < cells.length; i++){
    k = cells[i].split(',');
    t = S.board[+k[0]][+k[1]];
    if (t !== null && t < 3) perType[t]++;
  }
  var gain = cells.length;
  log.push({ label: (label || '消除') + ' ' + cells.length, v: cells.length });
  if (S.wantT >= 0) S.have += perType[S.wantT];

  clearCells(cells);
  dropRefill();

  if (rec){
    var dead = {}, q;
    for (q = 0; q < cells.length; q++) dead[cells[q]] = 1;
    var fall = {}, cc, rr, surv, kk, nNew;
    for (cc = 0; cc < N; cc++){
      surv = [];
      for (rr = 0; rr < N; rr++)
        if (before[rr][cc] !== null && !dead[rr + ',' + cc]) surv.push(rr);
      nNew = N - surv.length;
      // 掉落与 dropRefill 同序：存活块自下而上占满底部，新块从盘顶上方落进来
      for (rr = 0; rr < N; rr++)
        fall[rr + ',' + cc] = (rr < nNew) ? (rr - nNew) : surv[rr - nNew];
    }
    rec.push({
      cells: cells.map(function(s){ var p = s.split(','); return [ +p[0], +p[1] ]; }),
      dead: dead, before: before, after: snapshot(), fall: fall,
      gain: gain, round: round, haveGain: S.have - haveBefore
    });
  }
  return gain;
}

/* 一轮自然三连消除 */
function resolveRound(round, log, rec){
  var runs = findRuns(S.board);
  if (!runs.length) return -1;
  var seen = {}, cells = [], i, j, k;
  for (i = 0; i < runs.length; i++){
    for (j = 0; j < runs[i].cells.length; j++){
      k = runs[i].cells[j];
      if (!seen[k]){ seen[k] = 1; cells.push(k); }
    }
  }
  return commitClear(cells, round, log, rec, '消除');
}

function snapshot(){
  var out = [], r;
  for (r = 0; r < N; r++) out.push(S.board[r].slice());
  return out;
}

// 消除到棋盘稳定，返回总进度；log 记录每笔来源，rec 记录每一轮用于播放动画
// after：已经用掉的回合数（技能先清了一轮就传 1，连击编号接着往下排）
function resolveAll(log, rec, after){
  var round = after || 0, total = 0, g;
  S.cascadeMax = 0;
  while (true){
    g = resolveRound(round + 1, log, rec);
    if (g < 0) break;
    round++;
    total += g;
  }
  if (round > S.cascadeMax) S.cascadeMax = round;
  return total;
}

/* ============================================================
   礼盒工具：主动技能，点一下用一次
   ============================================================ */
/* 算这颗技能要清哪些格。返回 'r,c' 的数组，越界/空格自动跳过。 */
function toolCells(id, cell){
  var out = [], seen = {}, r, c, k;
  function put(rr, cc){
    if (rr < 0 || rr >= N || cc < 0 || cc >= N) return;
    if (S.board[rr][cc] === null) return;
    var kk = rr + ',' + cc;
    if (seen[kk]) return;
    seen[kk] = 1; out.push(kk);
  }
  if (id === 0){
    // 打包机：整行 + 整列（十字）
    for (c = 0; c < N; c++) put(cell[0], c);
    for (r = 0; r < N; r++) put(r, cell[1]);
  } else if (id === 1){
    // 打包仓鼠：盘上最多的那种零食，从最大的一堆开始啃，一共啃 10 格。
    // 整盘同色全清太离谱（实测一次 +140，第一关直接通关），封顶 10 格才有得取舍。
    var cnt = [0,0,0], best = 0, br, bc, kk, q;
    for (br = 0; br < N; br++) for (bc = 0; bc < N; bc++){
      kk = S.board[br][bc];
      if (kk !== null && kk < 3) cnt[kk]++;
    }
    for (k = 1; k < 3; k++) if (cnt[k] > cnt[best]) best = k;
    var mark = {}, groups = [];
    for (br = 0; br < N; br++) for (bc = 0; bc < N; bc++){
      if (S.board[br][bc] !== best || mark[br + ',' + bc]) continue;
      var group = [], st = [[br, bc]];
      mark[br + ',' + bc] = 1;
      while (st.length){
        var g2 = st.pop(); group.push(g2);
        var nb = [[g2[0]-1,g2[1]],[g2[0]+1,g2[1]],[g2[0],g2[1]-1],[g2[0],g2[1]+1]];
        for (q = 0; q < 4; q++){
          var nr = nb[q][0], nc = nb[q][1];
          if (nr < 0 || nr >= N || nc < 0 || nc >= N) continue;
          if (S.board[nr][nc] !== best) continue;
          if (mark[nr + ',' + nc]) continue;
          mark[nr + ',' + nc] = 1;
          st.push([nr, nc]);
        }
      }
      groups.push(group);
    }
    groups.sort(function(a, b){ return b.length - a.length; });
    var LIMIT = 10, tookN = 0;
    for (k = 0; k < groups.length && tookN < LIMIT; k++){
      for (q = 0; q < groups[k].length && tookN < LIMIT; q++){
        put(groups[k][q][0], groups[k][q][1]);
        tookN++;
      }
    }
  } else {
    // 大礼盒：以这一格为中心 5×5
    for (r = cell[0] - 2; r <= cell[0] + 2; r++)
      for (c = cell[1] - 2; c <= cell[1] + 2; c++) put(r, c);
  }
  return out;
}

/* 点技能：不需要选格子的立刻生效；需要选格子的先把按钮点亮，等玩家点盘面。
   返回 'used' | 'armed' | 'off'。技能不花步数，但库存只有一次。 */
function useTool(id, cell){
  if (S.phase !== 'play' || S.anim) return 'off';
  if (!S.tools[id]){ S.shakeUntil = performance.now() + 160; return 'off'; }
  if (TOOLS[id].needsCell && !cell){
    S.arm = (S.arm === id ? -1 : id);
    return 'armed';
  }
  var cells = toolCells(id, cell);
  if (!cells.length){ S.shakeUntil = performance.now() + 160; return 'off'; }
  S.tools[id]--;
  S.arm = -1;
  S.sel = null;

  var pre = snapshot(), log = [], rounds = [];
  var g1 = commitClear(cells, 1, log, rounds, TOOLS[id].name);
  var gain = g1 + resolveAll(log, rounds, 1);

  S.prog += gain;
  S.lastGain = gain;
  S.gains = log;
  if (gain > S.maxGain) S.maxGain = gain;
  S.gainFlashUntil = performance.now() + 700;

  if (S.instant){ S.progShown = S.prog; afterResolve(); return 'used'; }
  S.anim = {
    phase:'pop', t:0, idx:0, steps:0,
    a:null, b:null, pre:pre, rounds:rounds,
    swapMs:0, popMs:190, fallMs:210
  };
  spawnPops(rounds[0]);
  S.progShown = S.prog - gain;
  S.combo = 0;
  return 'used';
}

/* 无合法交换时重排：不扣步，重排后不得有现成匹配 */
function reshuffle(){
  var pool = [], r, c, guard = 0, i, j, tmp;
  for (r = 0; r < N; r++) for (c = 0; c < N; c++) pool.push(S.board[r][c]);
  do {
    for (i = pool.length - 1; i > 0; i--){
      j = rndInt(i + 1); tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    i = 0;
    for (r = 0; r < N; r++) for (c = 0; c < N; c++) S.board[r][c] = pool[i++];
    guard++;
  } while ((findRuns(S.board).length > 0 || !validMoves(S.board).length) && guard < 200);
  if (findRuns(S.board).length > 0 || !validMoves(S.board).length){
    S.board = genBoard();
  }
  S.reshuffles++;
}

/* ============================================================
   一局流程
   ============================================================ */
function startLevel(lv){
  var d = LEVELS[lv - 1];
  S.level = lv;
  S.steps = d.steps; S.stepsMax = d.steps;
  S.prog = 0; S.target = d.target;
  S.wantT = (d.want === undefined ? -1 : d.want);
  S.need = d.need || 0; S.have = 0;
  S.board = genBoard();
  S.phase = 'play';
  S.arm = -1;
  S.maxGain = 0; S.lastGain = 0; S.cascadeMax = 0; S.reshuffles = 0;
  S.sel = null;
  S.hintText = d.tip || '';
  S.hintOpen = !!d.tip;
  S.gains = [];
  // 换关要把动画层归零，否则上一关的碎屑/连击会漏到新棋盘上
  S.anim = null; S.parts = []; S.pops = []; S.combo = 0; S.comboTxt = 0;
  S.progShown = 0; S.tmpGain = 0; S.popTxt = null;
}

function newRun(seed){
  S.seed = seed | 0;
  S.rng = mulberry32(S.seed);
  S.tools = [0,0,0]; S.arm = -1; S.rewardInfo = null;
  S.pattern = rndInt(PATTERNS.length);
  S.filledIdx = [];
  S.picked = [];
  S.trace = [];
  startLevel(1);
}

function chunkOf(level){
  var total = PATTERN_CELLS().length;
  var per = Math.ceil(total / 5);
  var start = (level - 1) * per;
  return { start: start, end: Math.min(total, start + per), per: per, total: total };
}

var _pcache = null;
function PATTERN_CELLS(){
  if (_pcache && _pcache.idx === S.pattern) return _pcache.cells;
  var p = PATTERNS[S.pattern], cells = [], r, c;
  for (r = 0; r < p.rows.length; r++)
    for (c = 0; c < p.rows[r].length; c++)
      if (p.rows[r][c] === '#') cells.push([r, c]);
  _pcache = { idx: S.pattern, cells: cells };
  return cells;
}

function fillChunkThisLevel(){
  var ch = chunkOf(S.level), i;
  for (i = ch.start; i < ch.end; i++) S.filledIdx.push(i);
}

/* 过关后礼盒开出来的三选一：不是被动加成，是能点出来用的工具 */
function rollCandidates(){
  var i, out = [];
  for (i = 0; i < PACKS.length; i++) out.push(i);
  return out;
}

function chooseUpgrade(id){
  var pk = PACKS[id];
  if (!pk) return;
  S.tools[pk.tool] += pk.n;
  S.arm = -1;
  S.picked.push(id);
  startLevel(S.level + 1);
}

function finishLevel(){
  fillChunkThisLevel();
  S.trace.push({ lv:S.level, steps:S.steps, prog:S.prog, target:S.target, cascade:S.cascadeMax, resh:S.reshuffles });
  S.maxGainOfRun = Math.max(S.maxGainOfRun || 0, S.maxGain);
  if (S.level >= LEVELS.length){ S.phase = 'win'; return; }
  S.cand = rollCandidates();
  S.phase = 'pick';
}

function afterResolve(){
  var d = cfg();
  if (S.prog >= S.target && (S.wantT < 0 || S.have >= S.need)){ finishLevel(); return; }
  if (S.steps <= 0){ S.phase = 'lose'; return; }
  if (!validMoves(S.board).length) reshuffle();
}

/* 玩家交换：无效回弹不扣步，有效扣一步并完整结算。
   结算一次性算完（逻辑不变），但把过程录成 rounds，交给动画层慢慢演：
   交换 → 这一轮炸掉 → 掉下来 → 下一轮连击。 */
function trySwap(a, b){
  if (S.phase !== 'play') return false;
  if (S.anim) return false;
  if (!a || !b) return false;
  var dr = Math.abs(a[0] - b[0]), dc = Math.abs(a[1] - b[1]);
  if (dr + dc !== 1) return false;

  var pre = snapshot();
  swapCells(S.board, a, b);
  if (findRuns(S.board).length === 0){
    swapCells(S.board, a, b);
    S.shakeUntil = performance.now() + 160;
    S.sel = null;
    return false;
  }

  S.steps--;
  S.swapCount++;
  S.sel = null;

  var log = [], rounds = [];
  var gain = resolveAll(log, rounds);

  S.prog += gain;
  S.lastGain = gain;
  S.gains = log;
  if (gain > S.maxGain) S.maxGain = gain;
  S.gainFlashUntil = performance.now() + 700;

  if (S.instant || !rounds.length){ afterResolve(); return true; }

  S.anim = {
    phase:'swap', t:0, idx:0, steps:0,
    a:a, b:b, pre:pre, rounds:rounds,
    swapMs:110, popMs:170, fallMs:210
  };
  S.progShown = S.prog - gain;         // 进度条从旧值往上爬
  S.combo = 0;
  return true;
}

/* 动画推进：每帧按 dt 走时间轴 */
function stepAnim(dt){
  var a = S.anim;
  if (!a) return;
  a.t += dt;

  if (a.phase === 'swap'){
    if (a.t >= a.swapMs){ a.phase = 'pop'; a.t = 0; a.idx = 0; spawnPops(a.rounds[0]); }
    return;
  }
  if (a.phase === 'pop'){
    if (a.t >= a.popMs){ a.phase = 'fall'; a.t = 0; }
    return;
  }
  if (a.phase === 'fall'){
    if (a.t >= a.fallMs){
      a.idx++;
      if (a.idx < a.rounds.length){
        a.phase = 'pop'; a.t = 0;
        spawnPops(a.rounds[a.idx]);
      } else {
        S.anim = null;
        S.progShown = S.prog;
        afterResolve();
      }
    }
  }
}

/* 炸开的碎屑：只做视觉，不参与规则。
   颜色跟被消掉的方块走，别一律琥珀色——否则三种零食炸开看着一模一样。 */
function spawnPops(rec){
  if (!rec) return;
  var cs = L.cs, i, k, r, c;
  S.combo = rec.round;
  if (rec.round >= 2) S.comboTxt = performance.now() + 620;
  // 连到第三下时有一下轻微的顶动，隔着屏幕能感觉到「这一下更重」
  if (rec.round >= 3) S.punchUntil = performance.now() + 110;
  var isNew = rec.round >= 2 || !S.popTxt;
  for (i = 0; i < rec.cells.length; i++){
    r = rec.cells[i][0]; c = rec.cells[i][1];
    var cx = L.boardX + c * cs + cs / 2;
    var cy = L.boardY + r * cs + cs / 2;
    var tt = rec.before && rec.before[r] ? rec.before[r][c] : null;
    var col = (tt !== null && tt !== undefined && TYPES[tt]) ? TYPES[tt].base : C.amber;
    for (k = 0; k < 4; k++){
      S.parts.push({
        x:cx, y:cy,
        // 速度按「每毫秒」算：整块碎屑在 400ms 里飞出去大约一格，看着才像被弹开；
        // 早先按每帧写，一帧就飞出屏外，等于从来没画出来过
        vx:(Math.random() - 0.5) * 0.0016 * cs,
        vy:-(0.0005 + Math.random() * 0.0013) * cs,
        g:0.0000017 * cs,
        s:cs * (0.07 + Math.random() * 0.09),
        life:0, max:420 + Math.random() * 180,
        col:col
      });
    }
  }
  if (S.parts.length > 300) S.parts.splice(0, S.parts.length - 300);
  // 每一轮在消除处飘一个「+N」，玩家能看见这一下到底加了多少
  var rs = 0, cs2 = 0, n = 0;
  for (i = 0; i < rec.cells.length; i++){
    rs += rec.cells[i][0]; cs2 += rec.cells[i][1]; n++;
  }
  if (n){
    S.popTxt = {
      text: (rec.round >= 2 ? '连击 ×' + rec.round + '  +' : '+') + rec.gain,
      x: L.boardX + (cs2 / n + 0.5) * cs,
      y: L.boardY + (rs / n + 0.2) * cs,
      t0: performance.now(), max: 620, big: rec.round >= 2
    };
  }
}

/* 动画期间要画的棋盘视图：位置、缩放、透明度都从动画状态推出来 */
function animView(){
  var a = S.anim;
  if (!a) return null;
  var cs = L.cs;
  var out = { board:null, dx:{}, dy:{}, sc:{}, al:{}, glow:{} };
  var p, k, i;

  if (a.phase === 'swap'){
    out.board = a.pre;
    p = easeOut(Math.min(1, a.t / a.swapMs));
    var A = a.a, B = a.b;
    var ax = (B[1] - A[1]) * cs * p, ay = (B[0] - A[0]) * cs * p;
    out.dx[A[0] + ',' + A[1]] = ax;  out.dy[A[0] + ',' + A[1]] = ay;
    out.dx[B[0] + ',' + B[1]] = -ax; out.dy[B[0] + ',' + B[1]] = -ay;
    return out;
  }

  var rec = a.rounds[a.idx];
  if (!rec) return null;

  if (a.phase === 'pop'){
    out.board = rec.before;
    out.flash = {}; out.ring = {};
    p = Math.min(1, a.t / a.popMs);
    /* 「被捏爆」三件事同时发生，缩放到零不算其中一件：
       1) 0~15% 快速鼓到 1.12 倍（再多就压到隔壁格，一格一格的棋盘会糊成一片）
       2) 15%~55% 缩回 1.0 并淡出，格子自己让位
       3) 0~70% 从格子边缘往外荡一圈琥珀环，碎屑同时飞出去 */
    var grow = p < 0.15
      ? 1 + 0.12 * easeOut(p / 0.15)
      : 1.12 - 0.12 * easeOut((p - 0.15) / 0.4);
    for (k in rec.dead){
      out.sc[k] = Math.max(1, grow);
      out.al[k] = p < 0.15 ? 1 : Math.max(0, 1 - (p - 0.15) / 0.4);
      out.flash[k] = p < 0.14 ? (p / 0.14) * 0.5 : Math.max(0, 0.5 * (1 - (p - 0.14) / 0.26));
      out.ring[k] = p < 0.7 ? p / 0.7 : -1;
    }
    return out;
  }

  // fall：落到位时带一点点回弹，看着像「砸」下来而不是滑下来
  out.board = rec.after;
  p = Math.min(1, a.t / a.fallMs);
  var ep = easeOut(p);
  var over = p < 0.82 ? 0 : Math.sin((p - 0.82) / 0.18 * Math.PI) * 0.06;
  for (k in rec.fall){
    var from = rec.fall[k];
    var r = +k.split(',')[0];
    out.dy[k] = (from - r) * cs * ((1 - ep) - over);
  }
  return out;
}

function easeOut(t){ return 1 - (1 - t) * (1 - t); }


/* ============================================================
   布局
   ============================================================ */
function layout(){
  W = canvas.clientWidth || 390;
  H = (canvas.clientHeight || 844) - SAFE_TOP - SAFE_BOT;
  var pad = Math.round(W * 0.045);
  var headerH = Math.max(36, Math.round(H * 0.048));
  var bottomH = 14;
  var cs = Math.floor(Math.min((W - pad * 2) / N, (H * 0.46) / N));
  var boardW = cs * N;
  var boardY, giftY, giftH;

  var colBarH = 44;
  for (var guard = 0; guard < 12; guard++){
    boardY = H - bottomH - boardW - Math.round(H * 0.02);
    giftY = headerH + Math.round(H * 0.01);
    giftH = boardY - colBarH - 10 - giftY;
    if (giftH >= 96 || cs <= 26) break;
    cs--; boardW = cs * N;
  }

  L = {
    pad: pad, headerH: headerH, bottomH: bottomH,
    cs: cs, boardW: boardW,
    boardX: Math.round((W - boardW) / 2), boardY: boardY,
    colBarY: boardY - colBarH - 4, colBarH: colBarH,
    giftY: giftY, giftH: Math.max(60, giftH)
  };
}

function resize(){
  DPR = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(canvas.clientWidth * DPR);
  canvas.height = Math.round(canvas.clientHeight * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  layout();
}

/* ============================================================
   绘制
   ============================================================ */
var C = {
  bg:'#241d2e', panel:'#332b45', panel2:'#2c2540', line:'#4a4160',
  ink:'#f4ecdc', muted:'#a79cb8', amber:'#e8ac50', good:'#69a69c', bad:'#d96d55'
};

var HIT = {};

function rr(x, y, w, h, r){
  var rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function txt(s, x, y, size, color, align, bold){
  ctx.font = (bold ? '700 ' : '500 ') + size + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(s, x, y);
}

function drawTile(x, y, size, t, dim){
  var ty = TYPES[t];
  if (!ty) return;
  var rad = Math.max(5, Math.round(size * 0.16));
  var bevel = Math.max(3, Math.round(size * 0.065));
  /* 底部暗厚边：做出实体方块按压感 */
  rr(x, y, size, size, rad);
  ctx.fillStyle = dim ? '#1e182a' : ty.dark;
  ctx.fill();
  /* 主体表面（略上移 bevel） */
  rr(x, y, size, size - bevel, rad);
  ctx.fillStyle = dim ? '#2a2338' : ty.base;
  ctx.fill();
  /* 顶部高光细边 */
  if (!dim){
    ctx.save();
    rr(x + 1, y + 1, size - 2, size - bevel - 2, Math.max(3, rad - 1));
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,.24)';
    ctx.fillRect(x, y, size, 3);
    ctx.restore();
  }
  rr(x, y, size, size, rad);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = dim ? '#38304d' : 'rgba(28,20,38,.55)';
  ctx.stroke();

  var cx = x + size / 2, cy = y + (size - bevel) / 2, s = size;
  /* 棋子贴图（Codex 生成的零食图 → 96px 四色调色板）：有图就画图，没图退回矢量形状 */
  var TILE_ART_KEYS = ['tile-peanut-0', 'tile-cookie-0', 'tile-seed-0'];
  var tileImg = null;
  if (typeof artFromMap === "function"){
    tileImg = artFromMap(unitArtMap(), [TILE_ART_KEYS[t] || TILE_ART_KEYS[0]]);
  }
  if (tileImg){
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (dim) ctx.globalAlpha = 0.5;
    var side = Math.round(size * 0.80);
    ctx.drawImage(tileImg, Math.round(cx - side / 2), Math.round(cy - side / 2), side, side);
    ctx.restore();
    return;
  }
  ctx.fillStyle = ty.dark;
  if (ty.glyph === 'peanut'){
    ctx.beginPath(); ctx.arc(cx - s * 0.11, cy, s * 0.135, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + s * 0.11, cy, s * 0.135, 0, Math.PI * 2); ctx.fill();
  } else if (ty.glyph === 'cookie'){
    var d2 = s * 0.1, o2 = s * 0.175;
    ctx.beginPath();
    ctx.arc(cx, cy - o2 * 0.85, d2, 0, Math.PI * 2);
    ctx.arc(cx - o2, cy + o2 * 0.7, d2, 0, Math.PI * 2);
    ctx.arc(cx + o2, cy + o2 * 0.7, d2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.ellipse(cx, cy, s * 0.13, s * 0.24, 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawHamster(x, y, size, snack, bob){
  var s = size;
  ctx.save();
  ctx.translate(x, y + bob);
  // 耳朵
  ctx.fillStyle = '#c98f5e';
  ctx.beginPath(); ctx.arc(s * 0.26, s * 0.22, s * 0.15, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.74, s * 0.22, s * 0.15, 0, Math.PI * 2); ctx.fill();
  // 身体
  rr(0, s * 0.14, s, s * 0.82, s * 0.34);
  ctx.fillStyle = '#e5b982'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = '#a9762c'; ctx.stroke();
  // 脸颊
  ctx.fillStyle = '#f4dcc0';
  ctx.beginPath(); ctx.arc(s * 0.5, s * 0.66, s * 0.3, 0, Math.PI * 2); ctx.fill();
  // 眼睛
  ctx.fillStyle = '#2a2338';
  ctx.beginPath(); ctx.arc(s * 0.34, s * 0.52, s * 0.075, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.66, s * 0.52, s * 0.075, 0, Math.PI * 2); ctx.fill();
  // 抱着的零食
  if (snack !== null && snack !== undefined && snack >= 0){
    rr(s * 0.34, s * 0.72, s * 0.32, s * 0.32, s * 0.08);
    ctx.fillStyle = TYPES[snack].base; ctx.fill();
    ctx.strokeStyle = TYPES[snack].dark; ctx.stroke();
  }
  ctx.restore();
}

function drawHeader(){
  var p = L.pad, y = Math.round(L.headerH * 0.42);
  txt('第 ' + S.level + '/' + LEVELS.length + ' 关 · ' + cfg().name, p, y, Math.round(W * 0.043), C.ink, 'left', true);

  // 步数与重开
  var bs = Math.round(W * 0.034);
  txt('步数 ' + S.steps + '/' + S.stepsMax, W - p, y, bs, S.steps <= 1 ? C.bad : C.muted, 'right', true);

  // 进度条 + 右侧读数（读数放条外，条内不再压字，否则空条上的深色字看不见）
  var bh = Math.max(12, Math.round(H * 0.017));
  var by = y + Math.round(H * 0.018);
  var fs = Math.max(10, Math.round(W * 0.031));
  // 动画期间读数追着条爬，消除的进度是一点一点加上去的
  var shown = S.anim ? S.progShown : S.prog;
  shown = Math.max(0, Math.round(shown));
  var lbl = '进度 ' + Math.min(shown, S.target) + '/' + S.target;
  if (S.wantT >= 0) lbl += ' · ' + TYPES[S.wantT].name + ' ' + S.have + '/' + S.need;
  ctx.font = '700 ' + fs + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  var lw = ctx.measureText(lbl).width;
  var bw = Math.max(60, W - p * 2 - lw - 10);

  rr(p, by, bw, bh, bh / 2); ctx.fillStyle = C.panel2; ctx.fill();
  var ratio = Math.min(1, shown / Math.max(1, S.target));
  if (ratio > 0){
    rr(p, by, Math.max(bh, bw * ratio), bh, bh / 2);
    ctx.fillStyle = C.amber; ctx.fill();
  }
  txt(lbl, W - p, by + bh - Math.round(bh * 0.2), fs, shown >= S.target ? C.amber : C.muted, 'right', true);
}

function drawGiftPanel(){
  var x = L.pad, y = L.giftY, w = W - L.pad * 2, h = L.giftH;
  rr(x, y, w, h, 12);
  ctx.fillStyle = C.panel; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.stroke();

  var pat = PATTERNS[S.pattern];
  var rows = pat.rows.length, cols = pat.rows[0].length;

  var tSize = Math.max(10, Math.round(W * 0.033));
  var tY = y + Math.round(tSize * 1.7) + 2;
  txt('礼盒 · ' + pat.name, x + 12, tY, tSize, C.muted, 'left', true);
  txt('第 ' + Math.min(5, Math.max(1, S.level)) + '/5 份', x + w - 12, tY, tSize, C.muted, 'right', true);

  if (S.phase === 'play' && S.hintOpen) return;

  var hamsterH = Math.round(Math.min(h * 0.2, W * 0.13));
  var top = tY + Math.round(tSize * 0.9);
  var availH = h - (top - y) - hamsterH - Math.round(h * 0.07);
  var cell = Math.max(4, Math.min(15, Math.floor(Math.min((w - 28) / cols, availH / rows))));
  var gx = x + Math.round((w - cell * cols) / 2);
  var gy = top + Math.round((availH - cell * rows) / 2);

  var cells = PATTERN_CELLS();
  var ch = chunkOf(S.level);
  var ratio = Math.min(1, S.prog / Math.max(1, S.target));
  var shownIdx = {};
  var i;
  // 填图顺序只由「已完成的份数 + 本关进度」决定，从下往上；
  // 之前还叠了 S.filledIdx（按行优先的原始下标），两套顺序打架，填充会跑到顶上
  var order = [];
  for (i = 0; i < cells.length; i++) order.push(i);
  order.sort(function(a, b){
    var ra = cells[a][0], rb = cells[b][0];
    if (ra !== rb) return rb - ra;
    return cells[a][1] - cells[b][1];
  });
  var liveEnd = ch.start + Math.round((ch.end - ch.start) * ratio);
  for (i = 0; i < liveEnd && i < order.length; i++) shownIdx[order[i]] = 1;

  // 空位：补成深一档的整块剪影，看得出礼盒轮廓，也知道还能填多少
  for (var rr2 = 0; rr2 < rows; rr2++){
    for (var cc2 = 0; cc2 < cols; cc2++){
      if (pat.rows[rr2][cc2] !== '#') continue;
      // 剪影整块画，不留缝 —— 留缝会变成一张格子纸，看不出礼盒的形状
      ctx.fillStyle = 'rgba(255,255,255,.07)';
      ctx.fillRect(gx + cc2 * cell, gy + rr2 * cell, cell, cell);
    }
  }

  for (i = 0; i < cells.length; i++){
    if (!shownIdx[i]) continue;
    var rc = cells[i];
    // 整块同色，不留缝 —— 留缝会把图案拆成一把碎方块，看不出是花还是脸
    ctx.fillStyle = C.amber;
    ctx.fillRect(gx + rc[1] * cell, gy + rc[0] * cell, cell, cell);
  }

  // 搬运区
  var hy = y + h - hamsterH - Math.round(h * 0.03);
  var hs = Math.min(hamsterH * 1.1, W * 0.15);
  var now = performance.now();
  var live = now < S.gainFlashUntil;
  var snack = -1;
  if (live && S.gains && S.gains.length) snack = ((now / 120) | 0) % 3;
  var count = 3;
  var totalW = count * hs + (count - 1) * hs * 0.28;
  var hx = x + (w - totalW) / 2;
  for (i = 0; i < count; i++){
    var bob = live ? Math.round(Math.sin(now / 90 + i * 1.1) * hs * 0.16) : 0;
    drawHamster(hx + i * hs * 1.28, hy, hs, live && i === ((now / 260 | 0) % count) ? snack : -1, bob);
  }

  if (now < S.gainFlashUntil && S.lastGain > 0){
    // 放网格右上方空白处，别和「第 N/5 份」抢同一行
    txt('+' + S.lastGain, x + w - 14, top + Math.round(tSize * 2.2), Math.round(W * 0.058), C.amber, 'right', true);
  }
}

function drawBoard(){
  var cs = L.cs, bx = L.boardX, by = L.boardY;
  var now = performance.now();
  var shake = now < S.shakeUntil ? Math.sin(now / 14) * 3
            : (now < S.punchUntil ? Math.sin(now / 11) * 1.6 : 0);
  var view = animView();

  rr(bx - 6, by - 6, L.boardW + 12, L.boardW + 12, 14);
  ctx.fillStyle = C.panel; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.stroke();

  var grid = view ? view.board : S.board;
  // 新块从盘顶上方落进来，必须裁在盘内，否则会飘到上面的礼盒面板上
  ctx.save();
  ctx.beginPath();
  ctx.rect(bx, by, L.boardW, L.boardW);
  ctx.clip();
  for (var r = 0; r < N; r++){
    for (var c = 0; c < N; c++){
      var x = bx + c * cs + shake, y = by + r * cs;
      var pad = Math.max(2, Math.round(cs * 0.055));
      var t = grid[r] ? grid[r][c] : null;
      rr(x + pad * 0.5, y + pad * 0.5, cs - pad, cs - pad, cs * 0.16);
      ctx.fillStyle = C.panel2; ctx.fill();

      var key = r + ',' + c;
      if (t !== null && t !== undefined){
        var ox = view && view.dx[key] || 0;
        var oy = view && view.dy[key] || 0;
        var sc = view && view.sc[key] !== undefined ? view.sc[key] : 1;
        var al = view && view.al[key] !== undefined ? view.al[key] : 1;
        var fl = view && view.flash && view.flash[key] ? view.flash[key] : 0;
        var rg = view && view.ring && view.ring[key] !== undefined ? view.ring[key] : -1;
        var size = (cs - pad * 2) * sc;
        var off = ((cs - pad * 2) - size) / 2;

        if (size > 0.5){
          ctx.save();
          ctx.globalAlpha = al;
          drawTile(x + pad + off + ox, y + pad + off + oy, size, t);
          // 白光：炸开瞬间整块提亮，比单纯缩放更像「被打掉」；
          // 只提一点点，太亮会把三块零食糊成一片白，反而看不清消了什么
          if (fl > 0){
            ctx.globalAlpha = fl * 0.6;
            rr(x + pad + off + ox, y + pad + off + oy, size, size, size * 0.26);
            ctx.fillStyle = '#fff6e2';
            ctx.fill();
          }
          ctx.restore();
        }

        // 外扩环：从块的外沿往外荡一圈（画在块之后，否则被放大的块整个盖住，根本看不见）
        if (rg > 0.02 && rg < 1){
          var rr2 = (cs - pad * 2) * (1 + rg * 0.5);
          ctx.save();
          ctx.globalAlpha = (1 - rg) * 0.85;
          ctx.lineWidth = Math.max(2, cs * 0.06);
          ctx.strokeStyle = C.amber;
          rr(x + cs / 2 - rr2 / 2, y + cs / 2 - rr2 / 2, rr2, rr2, rr2 * 0.24);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (!view && S.sel && S.sel[0] === r && S.sel[1] === c){
        rr(x + 2, y + 2, cs - 4, cs - 4, cs * 0.2);
        ctx.lineWidth = 2; ctx.strokeStyle = C.ink; ctx.stroke();
      }
    }
  }
  ctx.restore();

  drawParts();

  // 消除读数：飘在被消掉的那片格子上方，玩家一眼看到「这一下加了多少」；
  // 连击那一轮字号更大、带一行「连击 ×N」
  if (S.popTxt){
    var pt = S.popTxt;
    var pa = (now - pt.t0) / pt.max;
    if (S.animFreeze) { if (pa > 0.34) pa = 0.34; }   // 定格截图时不淡出
    if (pa >= 1){ S.popTxt = null; }
    else {
      var fsz = Math.round(cs * (pt.big ? 0.5 : 0.4) * (pa < 0.2 ? 0.7 + 1.5 * pa : 1));
      // 只飘大半格，并且钉死在盘内：消最上面那行时，原来的 1.05 格会飘到礼盒和仓鼠身上
      var rise = easeOut(pa) * cs * 0.7;
      var ty = pt.y - rise;
      var tTop = L.boardY + fsz * 0.85;
      var tBot = L.boardY + 5 * cs - fsz * 0.25;
      if (ty < tTop) ty = tTop;
      if (ty > tBot) ty = tBot;
      ctx.save();
      ctx.globalAlpha = pa > 0.62 ? Math.max(0, 1 - (pa - 0.62) / 0.38) : 1;
      ctx.textAlign = 'center';
      ctx.font = '900 ' + fsz + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      ctx.lineWidth = Math.max(3, fsz * 0.22);
      ctx.strokeStyle = 'rgba(28,22,38,.92)';
      ctx.strokeText(pt.text, pt.x, ty);
      ctx.fillStyle = pt.big ? C.amber : '#fff0cf';
      ctx.fillText(pt.text, pt.x, ty);
      ctx.restore();
    }
  }
}

/* 碎屑：重力 + 淡出，纯视觉 */
function drawParts(){
  if (!S.parts.length) return;
  var now = performance.now(), i = 0, p;
  while (i < S.parts.length){
    p = S.parts[i];
    if (p.t0 === undefined) p.t0 = now;
    var age = now - p.t0;
    if (age > p.max){ S.parts.splice(i, 1); continue; }
    var k = age / p.max;
    var x = p.x + p.vx * age;
    var y = p.y + p.vy * age + (p.g || 0) * age * age;
    ctx.globalAlpha = Math.max(0, 1 - k);
    ctx.fillStyle = p.col;
    ctx.fillRect(x - p.s / 2, y - p.s / 2, p.s, p.s);
    i++;
  }
  ctx.globalAlpha = 1;
}

function drawBottom(){
  /* 底部三道具已精简移除，重开按钮移至顶栏右上角 */
}

/* 工具图标：全是代码画，跟零食方块一个语言 */
function drawToolMark(cx, cy, s, id, on){
  var col = on ? C.ink : '#6a6480';
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineWidth = Math.max(1.5, s * 0.1);
  ctx.strokeStyle = col;
  if (id === 0){
    // 打包机：方箱 + 上下两道压条
    ctx.strokeRect(-s * 0.34, -s * 0.3, s * 0.68, s * 0.6);
    ctx.beginPath();
    ctx.moveTo(-s * 0.42, -s * 0.12); ctx.lineTo(s * 0.42, -s * 0.12);
    ctx.moveTo(-s * 0.42, s * 0.16);  ctx.lineTo(s * 0.42, s * 0.16);
    ctx.stroke();
  } else if (id === 1){
    // 仓鼠：两只耳朵 + 一张脸
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(-s * 0.26, -s * 0.26, s * 0.15, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc( s * 0.26, -s * 0.26, s * 0.15, 0, Math.PI * 2); ctx.fill();
    rr(-s * 0.34, -s * 0.12, s * 0.68, s * 0.54, s * 0.24); ctx.stroke();
    ctx.beginPath(); ctx.arc(-s * 0.12, s * 0.14, s * 0.05, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc( s * 0.12, s * 0.14, s * 0.05, 0, Math.PI * 2); ctx.fill();
  } else {
    // 大礼盒：盒身 + 中间的缎带 + 顶上蝴蝶结
    ctx.strokeRect(-s * 0.34, -s * 0.16, s * 0.68, s * 0.54);
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.16); ctx.lineTo(0, s * 0.38);
    ctx.moveTo(-s * 0.34, s * 0.06); ctx.lineTo(s * 0.34, s * 0.06);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-s * 0.14, -s * 0.26, s * 0.14, 0, Math.PI * 2);
    ctx.arc( s * 0.14, -s * 0.26, s * 0.14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function cardBox(h){
  var w = Math.min(W - L.pad * 2, 340);
  var x = (W - w) / 2, y = (H - h) / 2;
  ctx.fillStyle = 'rgba(20,16,28,.74)';
  ctx.fillRect(0, 0, W, H);
  rr(x, y, w, h, 16);
  ctx.fillStyle = C.panel; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.stroke();
  return [x, y, w, h];
}

/* 说明文字排版：先压字号塞成一行；压不下去就按标点对半断成两行，
   绝不让最后一行只剩一个句号（320 档出现过「。」独占一行） */
function fitHintLines(text, maxW, base){
  var sz, one;
  for (sz = base; sz >= 11; sz--){
    one = wrap(text, maxW, sz);
    if (one.length === 1) return { size: sz, lines: one };
  }
  var mid = text.length / 2, idx = -1, bestD = 1e9, i, d;
  for (i = 0; i < text.length - 1; i++){
    if ('，。；、！？'.indexOf(text.charAt(i)) < 0) continue;
    d = Math.abs(i + 1 - mid);
    if (d < bestD){ bestD = d; idx = i + 1; }
  }
  if (idx < 0) idx = Math.round(mid);
  var two = [text.slice(0, idx), text.slice(idx)];
  for (sz = base; sz >= 11; sz--){
    if (wrap(two[0], maxW, sz).length === 1 && wrap(two[1], maxW, sz).length === 1)
      return { size: sz, lines: two };
  }
  return { size: 11, lines: two };
}

function drawHint(){
  var padIn = 24;
  var w = w0();
  var base = Math.max(13, Math.round(W * 0.04));
  var fit = fitHintLines(S.hintText, w - padIn * 2, base);
  var size = fit.size, lines = fit.lines;
  var lh = Math.round(size * 1.8);
  var btnH = Math.round(Math.min(44, W * 0.115));
  var h = 30 + 26 + lines.length * lh + 18 + btnH + 22;

  var box = cardBox(h);
  var x = box[0], y = box[1];

  txt('第 ' + S.level + ' 关 · ' + cfg().name, W / 2, y + 30, Math.max(11, Math.round(W * 0.034)), C.muted, 'center', true);
  for (var i = 0; i < lines.length; i++)
    txt(lines[i], W / 2, y + 30 + 26 + i * lh, size, C.ink, 'center', true);

  var bw = Math.round(w * 0.52);
  var bx = W / 2 - bw / 2, byy = y + h - btnH - 22;
  rr(bx, byy, bw, btnH, btnH / 2);
  ctx.fillStyle = C.amber; ctx.fill();
  txt('知道了', bx + bw / 2, byy + btnH * 0.66, Math.max(12, Math.round(W * 0.038)), '#241d2e', 'center', true);
  HIT.ok = [bx, byy, bw, btnH];
}

function wrap(str, maxW, size){
  ctx.font = '700 ' + size + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
  var out = [], cur = '', i, ch, test;
  for (i = 0; i < str.length; i++){
    ch = str.charAt(i);
    test = cur + ch;
    if (ctx.measureText(test).width > maxW && cur.length){
      out.push(cur); cur = ch;
    } else cur = test;
  }
  if (cur.length) out.push(cur);
  return out;
}

function drawPick(){
  var h = Math.round(Math.min(H * 0.56, 400));
  var box = cardBox(h);
  var x = box[0], y = box[1], w = box[2];
  txt('第 ' + S.level + ' 关完成', W / 2, y + 30, Math.round(W * 0.042), C.muted, 'center', true);
  txt('礼盒里挑一样带走', W / 2, y + 56, Math.round(W * 0.038), C.ink, 'center', true);

  var ch = Math.round((h - 96) / 3) - 6;
  var cw = w - 32;
  for (var i = 0; i < S.cand.length; i++){
    var pk = PACKS[S.cand[i]];
    var cy = y + 70 + i * (ch + 8);
    rr(x + 16, cy, cw, ch, 10);
    ctx.fillStyle = C.panel2; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.stroke();
    drawToolMark(x + 44, cy + ch * 0.44, Math.min(ch * 0.62, 34), pk.tool, true);
    txt(pk.name, x + 72, cy + ch * 0.42, Math.round(W * 0.04), C.ink, 'left', true);
    txt(pk.desc, x + 72, cy + ch * 0.74, Math.max(10, Math.round(W * 0.03)), C.muted, 'left');
    txt('带走', x + 16 + cw - 16, cy + ch * 0.55, Math.round(W * 0.034), C.amber, 'right', true);
    HIT['pick' + i] = [x + 16, cy, cw, ch];
  }
}

function drawEnd(){
  var win = S.phase === 'win';
  var padIn = 22;
  var titleSize = Math.round(W * 0.052);
  var subSize = Math.round(W * 0.036);
  var rowSize = Math.max(11, Math.round(W * 0.034));
  var lh = Math.round(rowSize * 1.9);

  var rows = [
    ['总进度', Math.min(S.prog, S.target) + ' / ' + S.target],
    ['剩余步数', String(S.steps)],
    ['最大单次滑动', '+' + S.maxGain],
    ['本关重排', S.reshuffles + ' 次']
  ];
  if (S.wantT >= 0) rows.splice(1, 0, [TYPES[S.wantT].name, S.have + ' / ' + S.need]);

  var names = [];
  for (var ni = 0; ni < TOOLS.length; ni++)
    if (S.tools[ni]) names.push(TOOLS[ni].name + ' ×' + S.tools[ni]);
  var nameLines = wrap(names.length ? names.join('、') : '没用出去', w0() - padIn * 2, Math.max(11, Math.round(W * 0.032)));

  var pat = PATTERNS[S.pattern];
  var prow = pat.rows.length, pcol = pat.rows[0].length;
  var cell = win ? Math.max(6, Math.min(14, Math.floor((w0() - padIn * 2) / pcol))) : 0;
  var giftH = win ? cell * prow : 0;

  var btnH = Math.round(Math.min(44, W * 0.115));
  // 逐段推 y，再据此定卡高 —— 之前用估的公式，礼盒底部会压到按钮
  var yTitle = 40, ySub = yTitle + 30;
  var yRows = ySub + Math.round(lh * 0.9) + 4;
  var yNames = yRows + rows.length * lh + 4;
  var yNameFirst = yNames + 20;
  var yGift = yNameFirst + Math.max(0, nameLines.length - 1) * 20 + 12;
  var h = yGift + giftH + 20 + btnH + 24;
  h = Math.min(h, Math.round(H * 0.9));

  var box = cardBox(h);
  var x = box[0], y = box[1], w = box[2];

  txt(win ? '本局通关' : '订单没完成', W / 2, y + yTitle, titleSize, win ? C.amber : C.bad, 'center', true);
  txt('第 ' + S.level + ' 关 · ' + cfg().name, W / 2, y + ySub, subSize, C.muted, 'center', true);

  for (var i = 0; i < rows.length; i++){
    txt(rows[i][0], x + padIn, y + yRows + i * lh, rowSize, C.muted, 'left');
    txt(rows[i][1], x + w - padIn, y + yRows + i * lh, rowSize, C.ink, 'right', true);
  }

  txt('本局剩下的工具', x + padIn, y + yNames, Math.max(11, Math.round(W * 0.032)), C.muted, 'left');
  for (i = 0; i < nameLines.length; i++)
    txt(nameLines[i], x + padIn, y + yNameFirst + i * 20, Math.max(11, Math.round(W * 0.032)), C.ink, 'left');

  if (win){
    var gx = Math.round(W / 2 - cell * pcol / 2), gy = y + yGift;
    for (var r2 = 0; r2 < prow; r2++){
      for (var c2 = 0; c2 < pcol; c2++){
        if (pat.rows[r2][c2] !== '#') continue;
        ctx.fillStyle = C.amber;
        ctx.fillRect(gx + c2 * cell, gy + r2 * cell, cell, cell);
      }
    }
  }

  var bw = Math.round(w * 0.52), bh = btnH;
  var bx = W / 2 - bw / 2, byy = y + h - bh - 22;
  rr(bx, byy, bw, bh, bh / 2);
  ctx.fillStyle = win ? C.amber : C.panel;
  ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.amber; ctx.stroke();
  txt(win ? '再玩一局' : '重打这一关', bx + bw / 2, byy + bh * 0.66,
      Math.max(12, Math.round(W * 0.038)), win ? '#241d2e' : C.amber, 'center', true);
  HIT.again = [bx, byy, bw, bh];
}

function w0(){ return Math.min(W - L.pad * 2, 340); }

function drawTitle(){
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  /* 标题插画（title-art）：宽度铺满 + 底部柔和渐隐进背景，去掉左右硬黑边 */
  var tArt = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["title-art"]) : null;
  if (tArt){
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    var ty2 = 0;
    var drawH = Math.round(H * 0.66);
    var imgW = tArt.naturalWidth || tArt.width || 1;
    var imgH = tArt.naturalHeight || tArt.height || 1;
    var srcRatio = imgW / imgH;
    var dstRatio = W / Math.max(1, drawH);
    var sx = 0, sy = 0, sw = imgW, sh = imgH;
    if (srcRatio > dstRatio){
      sw = Math.round(imgH * dstRatio);
      sx = Math.round((imgW - sw) * 0.5);
    } else {
      sh = Math.round(imgW / dstRatio);
      sy = Math.round((imgH - sh) * 0.78);
    }
    ctx.drawImage(tArt, sx, sy, sw, sh, 0, ty2, W, drawH);
    /* 顶部与底部柔和渐隐，融入背景 */
    var tg = ctx.createLinearGradient(0, ty2, 0, ty2 + 44);
    tg.addColorStop(0, 'rgba(20,16,30,.58)');
    tg.addColorStop(1, 'rgba(20,16,30,0)');
    ctx.fillStyle = tg;
    ctx.fillRect(0, ty2, W, 44);
    var bgFade = ctx.createLinearGradient(0, ty2 + drawH - 80, 0, ty2 + drawH + 2);
    bgFade.addColorStop(0, 'rgba(20,16,30,0)');
    bgFade.addColorStop(1, '#1a1524');
    ctx.fillStyle = bgFade;
    ctx.fillRect(0, ty2 + drawH - 80, W, 82);
    ctx.restore();
  }

  /* 招牌风像素主标题：使用点阵像素字体 px12（整数倍 48px 锐利对齐）+ 暖金渐变 + 硬朗深棕像素描边 */
  var cy = Math.round(H * 0.278);
  var titleFs = (W >= 360) ? 48 : 36;
  var fam = (typeof PIXEL_FONT_OK !== 'undefined' && PIXEL_FONT_OK && typeof PIXEL_FAMILY !== 'undefined')
    ? (PIXEL_FAMILY + ',-apple-system,"PingFang SC","Microsoft YaHei",sans-serif')
    : '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';

  /* 标题上方像素小签（留足呼吸间距） */
  var topTagW = 158, topTagH = 22, topTagY = cy - titleFs - 32;
  var topTagX = Math.round((W - topTagW) / 2);
  rr(topTagX, topTagY, topTagW, topTagH, 5);
  ctx.fillStyle = 'rgba(22,15,36,.84)'; ctx.fill();
  ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,212,102,.55)'; ctx.stroke();
  /* 左右像素星点装饰 */
  ctx.fillStyle = '#ffd466';
  ctx.fillRect(topTagX + 7, topTagY + 9, 3, 3);
  ctx.fillRect(topTagX + topTagW - 10, topTagY + 9, 3, 3);
  txt('像素三消 · 策略养成', W / 2, topTagY + 14.5, 10.5, '#ffe394', 'center', true);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.font = '700 ' + titleFs + 'px ' + fam;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  /* 像素台阶立体阴影 */
  ctx.fillStyle = '#180c09';
  ctx.fillText('仓鼠零食工厂', Math.round(W / 2), cy + 5);
  ctx.fillText('仓鼠零食工厂', Math.round(W / 2) + 3, cy + 5);
  /* 深棕像素描边 */
  ctx.lineWidth = 7;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#2e150e';
  ctx.strokeText('仓鼠零食工厂', Math.round(W / 2), cy);
  /* 暖金渐变主体 */
  var lg = ctx.createLinearGradient(0, cy - titleFs * 0.88, 0, cy + 4);
  lg.addColorStop(0, '#fffad9');
  lg.addColorStop(0.50, '#ffd052');
  lg.addColorStop(1, '#dd7a24');
  ctx.fillStyle = lg;
  ctx.fillText('仓鼠零食工厂', Math.round(W / 2), cy);
  ctx.restore();

  /* 副标题：下移留出舒展间距，半透明深紫底托压住背景货架 */
  var subY = cy + 44;
  var subFs = 12;
  var subW = Math.min(W - L.pad * 2, 264), subH = 26;
  var subX = Math.round((W - subW) / 2);
  rr(subX, subY - 18, subW, subH, 6);
  ctx.fillStyle = 'rgba(18,12,30,.86)'; ctx.fill();
  ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(255,212,102,.42)'; ctx.stroke();
  txt('三消供能 · 连消合击 · 仓鼠养成', W / 2, subY, subFs, '#f5ecff', 'center', true);

  if (!tArt){
    var hs = Math.round(W * 0.16);
    for (var i = 0; i < 3; i++)
      drawHamster(W / 2 - hs * 1.9 + i * hs * 1.4, cy + Math.round(W * 0.16), hs, i % 3, 0);
  }
  HIT.start = null;
}

function draw(){
  HIT = {};
  if (S.phase === 'title'){ drawTitle(); return; }

  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawHeader();
  drawGiftPanel();
  if (typeof drawColHamsterBar === 'function') drawColHamsterBar();
  drawBoard();
  drawBottom();

  if (S.phase === 'play' && S.hintOpen) drawHint();
  if (S.phase === 'pick') drawPick();
  if (S.phase === 'win' || S.phase === 'lose') drawEnd();
}

/* ============================================================
   交互
   ============================================================ */
function hitCell(px, py){
  var cs = L.cs;
  var c = Math.floor((px - L.boardX) / cs);
  var r = Math.floor((py - L.boardY) / cs);
  if (r < 0 || r >= N || c < 0 || c >= N) return null;
  return [r, c];
}

function inRect(p, rect){
  return rect && p[0] >= rect[0] && p[0] <= rect[0] + rect[2] && p[1] >= rect[1] && p[1] <= rect[1] + rect[3];
}

var drag = null;

function onDown(e){
  var rect = canvas.getBoundingClientRect();
  var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
  drag = { start: pt, cell: hitCell(pt[0], pt[1]), done: false };

  /* 胜负结算按钮与重开按钮：即使棋盘消除动画还没播完也立刻响应，绝不卡点击 */
  if ((S.phase === 'win' || S.phase === 'lose') && inRect(pt, HIT.again)){
    S.anim = null; S.sel = null;
    if (S.phase === 'win') newRun((Date.now() ^ 0x5f3a) & 0x7fffffff);
    else startLevel(S.level);
    drag = null;
    return;
  }
  if (inRect(pt, HIT.restart)){
    S.anim = null; S.sel = null;
    newRun((Date.now() ^ 0x1f) & 0x7fffffff);
    drag = null;
    return;
  }

  // 动画期间不接棋盘操作，否则连点会把还没演完的那一步顶掉
  if (S.anim){ drag = null; return; }
  // 开局特色倒计时期间锁定棋盘，不许提前消除
  if (S.phase === 'play' && typeof R !== 'undefined' && R.intro && performance.now() < R.intro.t0 + R.intro.dur){
    drag = null;
    return;
  }
  if (S.phase === 'play' && S.hintOpen){
    if (inRect(pt, HIT.ok)){ S.hintOpen = false; drag = null; }
    return;
  }
  if (S.phase === 'title'){ if (HIT.start && inRect(pt, HIT.start)) newRun(Date.now() & 0x7fffffff); drag = null; return; }
  if (S.phase === 'pick'){
    for (var i = 0; i < S.cand.length; i++){
      if (inRect(pt, HIT['pick' + i])){ chooseUpgrade(S.cand[i]); drag = null; return; }
    }
    return;
  }

  // 底部三个工具：点一下用一次。需要选格子的按下后进入「待点」状态，再点盘面。
  if (S.phase === 'play'){
    for (var ti = 0; ti < TOOLS.length; ti++){
      if (inRect(pt, HIT['tool' + ti])){
        if (S.tools[ti] > 0 && TOOLS[ti].needsCell){ useTool(ti, null); drag = null; return; }
        if (S.tools[ti] > 0){ useTool(ti, null); drag = null; return; }
        S.shakeUntil = performance.now() + 160;   // 没有库存：晃一下，别静默
        drag = null; return;
      }
    }
    // 待点状态：这一下点盘面就是给工具指位置
    if (S.arm >= 0 && drag.cell){
      useTool(S.arm, drag.cell);
      drag = null;
      return;
    }
  }

  // 点选两下也能换：先点的留在 S.sel，第二下要是相邻就直接交换。
  // 之前这里无条件 S.sel = 当前格，第一下就被自己覆盖，点两下永远换不动。
  if (S.phase === 'play' && drag.cell){
    var prev = S.sel;
    if (prev && (Math.abs(prev[0] - drag.cell[0]) + Math.abs(prev[1] - drag.cell[1]) === 1)){
      trySwap(prev, drag.cell);
      S.sel = null;
      drag = null;
      return;
    }
    S.sel = drag.cell;
  }
}

function onMove(e){
  if (!drag || drag.done || S.phase !== 'play' || S.hintOpen) return;
  if (typeof R !== 'undefined' && R.intro && performance.now() < R.intro.t0 + R.intro.dur) return;
  var rect = canvas.getBoundingClientRect();
  var px = e.clientX - rect.left, py = e.clientY - rect.top - SAFE_TOP;
  var dx = px - drag.start[0], dy = py - drag.start[1];
  var th = L.cs * 0.42;
  if (Math.abs(dx) < th && Math.abs(dy) < th) return;

  var a = drag.cell;
  if (!a) return;
  var b = Math.abs(dx) > Math.abs(dy)
    ? [a[0], a[1] + (dx > 0 ? 1 : -1)]
    : [a[0] + (dy > 0 ? 1 : -1), a[1]];
  if (b[0] < 0 || b[0] >= N || b[1] < 0 || b[1] >= N) return;

  drag.done = true;
  trySwap(a, b);
}

function onUp(e){
  if (!drag) return;
  if (S.anim){ drag = null; return; }
  if (typeof R !== 'undefined' && R.intro && performance.now() < R.intro.t0 + R.intro.dur){ drag = null; return; }
  var rect = canvas.getBoundingClientRect();
  var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
  if (!drag.done && S.phase === 'play' && !S.hintOpen){
    var cell = hitCell(pt[0], pt[1]);
    if (cell && drag.cell && (cell[0] !== drag.cell[0] || cell[1] !== drag.cell[1])){
      var d = Math.abs(cell[0] - drag.cell[0]) + Math.abs(cell[1] - drag.cell[1]);
      if (d === 1) trySwap(drag.cell, cell);
      else S.sel = cell;
    }
  }
  drag = null;
}

canvas.addEventListener('pointerdown', onDown);
canvas.addEventListener('pointermove', onMove);
canvas.addEventListener('pointerup', onUp);
canvas.addEventListener('pointercancel', function(){ drag = null; });
window.addEventListener('resize', resize);

/* ============================================================
   主循环
   ============================================================ */
function frame(ts){
  if (ts === undefined || ts === null) ts = performance.now();
  var dt = _lastTs ? Math.min(60, ts - _lastTs) : 16;
  _lastTs = ts;
  // 进度条在动画期间追着真值爬，别一帧跳满
  if (S.anim){
    var target = S.prog;
    S.progShown += (target - S.progShown) * Math.min(1, dt / 90);
    if (Math.abs(target - S.progShown) < 0.6) S.progShown = target;
    if (!S.animFreeze) stepAnim(dt);
  } else if (S.progShown !== S.prog){
    S.progShown = S.prog;
  }
  draw();
  requestAnimationFrame(frame);
}
var _lastTs = 0;

resize();
S.phase = 'title';
S.board = [];
for (var _i = 0; _i < N; _i++) S.board.push([0,0,0,0,0]);
requestAnimationFrame(frame);

/* ============================================================
   测试接口
   ============================================================ */
function bestMove(b){
  var moves = validMoves(b), best = null, bestScore = -1, i, runs, seen, k;
  for (i = 0; i < moves.length; i++){
    swapCells(b, moves[i][0], moves[i][1]);
    runs = findRuns(b);
    seen = {};
    for (var j = 0; j < runs.length; j++)
      for (k = 0; k < runs[j].cells.length; k++) seen[runs[j].cells[k]] = 1;
    var score = Object.keys(seen).length;
    swapCells(b, moves[i][0], moves[i][1]);
    if (score > bestScore){ bestScore = score; best = moves[i]; }
  }
  return best;
}

window.__gameState = function(){
  return {
    phase: S.phase, level: S.level, steps: S.steps, prog: S.prog,
    target: S.target, have: S.have, need: S.need,
    want: S.wantT, upgrades: S.upgrades.slice(), pattern: S.pattern,
    board: S.board.map(function(row){ return row.slice(); }),
    seed: S.seed, cascadeMax: S.cascadeMax, reshuffles: S.reshuffles
  };
};

window.__newRun = newRun;
window.__trySwap = trySwap;
window.__chooseUpgrade = chooseUpgrade;
/* 给截图/回归用的钩子：只改状态，不改规则 */
window.__startLevel = startLevel;
window.__dismissHint = function(){ if (S.phase === 'play') S.hintOpen = false; };
window.__debug = function(obj){ for (var k in obj) S[k] = obj[k]; };
window.__bestMove = function(){ return bestMove(S.board); };
window.__pickFirst = function(){ return S.cand ? S.cand[0] : -1; };
window.__useTool = function(id, cell){ return useTool(id, cell || null); };
window.__geom = function(){ return { cs: L.cs, bx: L.boardX, by: L.boardY }; };
/* 动画自检：返回当前动画阶段与碎屑/连击状态 */
window.__animState = function(){
  return {
    phase: S.anim ? S.anim.phase : null,
    idx: S.anim ? S.anim.idx : -1,
    rounds: S.anim ? S.anim.rounds.length : 0,
    parts: S.parts.length,
    combo: S.combo,
    progShown: Math.round(S.progShown),
    prog: S.prog
  };
};
/* 渲染层自检：把这一帧真正用来画的视图吐出来，排查错位 */
window.__viewDump = function(){
  var v = animView();
  return {
    phase: S.anim ? S.anim.phase : null,
    idx: S.anim ? S.anim.idx : -1,
    board: v ? v.board : S.board.map(function(r){ return r.slice(); }),
    dy: v ? v.dy : {}, sc: v ? v.sc : {},
    rounds: S.anim ? S.anim.rounds.map(function(r){ return { n:r.cells.length, gain:r.gain }; }) : []
  };
};

/* 截图自检：把动画钉在某一阶段的某一时刻，拍准这一帧。
   __freezeAnim('pop', 0.12) —— 只给截图脚本用，不参与规则 */
window.__freezeAnim = function(phase, frac){
  var a = S.anim;
  if (!a) return null;
  S.animFreeze = true;
  a.idx = 0;
  a.phase = phase;
  a.t = (phase === 'swap' ? a.swapMs : phase === 'pop' ? a.popMs : a.fallMs) * (frac || 0);
  if (phase === 'pop') spawnPops(a.rounds[0]);
  return { phase: a.phase, t: a.t, idx: a.idx };
};
window.__unfreezeAnim = function(){ S.animFreeze = false; return !!S.anim; };

/* 动画自检（截图/回归用）：不开画面，同步把动画一点点推完，
   记录每一段的阶段、连击数、飘字内容。用来证明「连击」这一段真的会播。 */
window.__animSelfTest = function(board, move){
  var wasInstant = S.instant;
  S.instant = false;
  if (board){ S.board = board.map(function(r){ return r.slice(); }); S.phase = 'play'; if (!S.steps) S.steps = 9; }
  S.sel = null; S.prog = 0; S.anim = null; S.parts = []; S.popTxt = null; S.combo = 0;
  if (!move) move = bestMove(S.board);
  var ok = move ? trySwap(move[0], move[1]) : false;
  var seen = [], guard = 0;
  while (S.anim && guard++ < 2000){
    seen.push({ ph: S.anim.phase, idx: S.anim.idx, combo: S.combo,
                txt: S.popTxt ? S.popTxt.text : null, parts: S.parts.length });
    S.anim.t += 24;              // 每步 24ms，够把 swapMs/popMs/fallMs 走穿
    stepAnim(24);
  }
  var out = {
    started: ok, steps: seen.length, phases: [], combos: [], texts: [],
    maxParts: 0, ended: !!S.anim === false, prog: S.prog
  };
  for (var i = 0; i < seen.length; i++){
    var s = seen[i];
    var key = s.ph + '/' + s.idx;
    if (out.phases.indexOf(key) < 0) out.phases.push(key);
    if (out.combos.indexOf(s.combo) < 0) out.combos.push(s.combo);
    if (s.txt && out.texts.indexOf(s.txt) < 0) out.texts.push(s.txt);
    if (s.parts > out.maxParts) out.maxParts = s.parts;
  }
  S.instant = wasInstant;
  return out;
};
/* 当前飘字（回归读取用） */
window.__popInfo = function(){
  return S.popTxt ? { text: S.popTxt.text, big: !!S.popTxt.big } : null;
};

/* 截图用：装上一批工具，真放一次，把动画停在「清得最多的那一轮」的 pop 上并钉住。
   cell 不传就自己挑：打包机/大礼盒取盘面中心，仓鼠不需要格子。
   注意：为了让这一手不被过关判定打断，临时把 target 抬高；定格后把顶部读数恢复成
   关卡真值，否则截图上会出现「步数 399/5、进度 166/99999」这种一眼假的数字。 */
window.__toolStage = function(toolId, frac, cell){
  window.__unfreezeAnim();
  if (S.phase !== 'play'){ newRun(Date.now() & 0x7fffffff); S.hintOpen = false; }
  var realTarget = S.target, realSteps = S.steps, realProg = S.prog;
  S.tools = [0,0,0]; S.tools[toolId] = 1;
  S.target = 99999; S.steps = 400;
  S.anim = null; S.parts = []; S.popTxt = null; S.combo = 0;
  var at = cell || [2, 2];
  // 空格子换一个，否则 toolCells 会把它跳掉
  if (S.board[at[0]][at[1]] === null) at = [2, 3];
  var res = useTool(toolId, TOOLS[toolId].needsCell ? at : null);
  if (res !== 'used') return { ok:false, why:'tool ' + res };
  if (!S.anim) return { ok:false, why:'no anim' };
  var bestI = 0, bestN = -1, i;
  for (i = 0; i < S.anim.rounds.length; i++){
    if (S.anim.rounds[i].cells.length > bestN){ bestN = S.anim.rounds[i].cells.length; bestI = i; }
  }
  var guard = 0;
  while (S.anim && guard++ < 4000){
    if (S.anim.phase === 'pop' && S.anim.idx === bestI) break;
    S.anim.t = 1e6; stepAnim(16);
  }
  if (!S.anim) return { ok:false, why:'anim ended' };
  S.animFreeze = true;
  S.anim.t = S.anim.popMs * (frac === undefined ? 0.24 : frac);
  if (S.popTxt) S.popTxt.t0 = performance.now();
  var acc = 0, rr;
  for (rr = 0; rr <= bestI && rr < S.anim.rounds.length; rr++) acc += (S.anim.rounds[rr].gain || 0);
  var shownProg = Math.min(realTarget, realProg + acc);
  S.target = realTarget;
  S.steps = Math.max(0, realSteps - 1);
  S.prog = shownProg; S.progShown = shownProg;
  return { ok:true, idx: bestI, cells: bestN, rounds: S.anim.rounds.length,
           txt: S.popTxt ? S.popTxt.text : null,
           want: shownProg + '/' + realTarget, steps: S.steps + '/' + S.stepsMax,
           log: S.gains.map(function(g){ return g.label; }).join(' | ') };
};

/* 当前这一轮要清掉几格（截图挑帧用） */
window.__animRoundSize = function(){
  if (!S.anim) return 0;
  var rec = S.anim.rounds[S.anim.idx];
  return rec ? rec.cells.length : 0;
};

/* 工具自检（回归用）：给每个工具放一次，返回清掉几格、花没花步数、动画几轮。
   目标调成 9999，免得中途过关换关。 */
window.__toolProbe = function(moves, seed){
  var wasInst = S.instant;
  var out = { perTool: [], stepsSpent: 0, errors: [] };
  newRun(seed || 20261120);
  S.instant = true;
  S.target = 9999; S.steps = 400;
  for (var id = 0; id < TOOLS.length; id++){
    var pre = S.prog, preSteps = S.steps;
    S.tools = [0,0,0]; S.tools[id] = 1;
    var before = S.steps;
    var r = useTool(id, TOOLS[id].needsCell ? [2, 3] : null);
    out.perTool.push({
      name: TOOLS[id].name, res: r, gain: S.prog - pre,
      stepsUsed: before - S.steps, rounds: S.gains.length,
      log: S.gains.map(function(g){ return g.label; }).join(' | ')
    });
  }
  // 连放 20 手普通交换，确认工具用完以后规则照旧
  S.steps = 400;
  for (var i = 0; i < (moves || 20) && S.phase === 'play'; i++){
    var mv = bestMove(S.board);
    if (!mv) break;
    trySwap(mv[0], mv[1]);
  }
  S.instant = wasInst;
  return out;
};

/* 连击抽样（回归用）：连下 n 手，返回有多少手演到了第二回合以上，   以及一个实例的相位/飘字，用来证明「连击」那一段确实会播。 */
window.__animScan = function(n){
  n = n || 60;
  var played = 0, multi = [], maxIdx = 0, i, k, hi, p2, r;
  for (i = 0; i < n; i++){
    if (S.phase !== 'play'){ newRun(20261120 + i * 97); S.hintOpen = false; }
    S.steps = Math.max(S.steps, 2);
    r = window.__animSelfTest(null, null);
    if (!r.started) continue;
    played++;
    hi = 0;
    for (k = 0; k < r.phases.length; k++){
      p2 = r.phases[k].split('/');
      if (+p2[1] > hi) hi = +p2[1];
    }
    if (hi > maxIdx) maxIdx = hi;
    if (hi >= 1) multi.push({ hand: i, idx: hi, phases: r.phases, texts: r.texts, combos: r.combos });
  }
  return { played: played, multiRound: multi.length, maxIdx: maxIdx, sample: multi[0] || null };
};

/* 截图用：真下一手，把动画推进到第 wantIdx 回合的 pop 阶段并钉住（配合 __freezeAnim 出图）。
   返回是否到达；不到就原样收尾。 */
window.__animStage = function(wantIdx, frac){
  window.__unfreezeAnim();
  if (S.phase !== 'play'){ newRun(Date.now() & 0x7fffffff); S.hintOpen = false; }
  var mv = bestMove(S.board);
  if (!mv) return { ok:false, why:'no move' };
  S.anim = null; S.parts = []; S.popTxt = null; S.combo = 0;
  if (!trySwap(mv[0], mv[1])) return { ok:false, why:'swap refused' };
  if (!S.anim) return { ok:false, why:'no anim (single round instant?)' };
  var guard = 0, reached = false;
  while (S.anim && guard++ < 3000){
    if (S.anim.phase === 'pop' && S.anim.idx === wantIdx){ reached = true; break; }
    S.anim.t = 1e6; stepAnim(16);
  }
  if (!reached) return { ok:false, why:'rounds=' + (S.anim ? S.anim.rounds.length : 0) };
  S.animFreeze = true;
  S.anim.t = S.anim.popMs * (frac === undefined ? 0.12 : frac);
  if (S.popTxt) S.popTxt.t0 = performance.now();   // 定格这一帧时飘字也从起点开始，截图才对准
  S.progShown = S.prog;
  return { ok:true, idx: S.anim.idx, rounds: S.anim.rounds.length, combo: S.combo,
           txt: S.popTxt ? S.popTxt.text : null, parts: S.parts.length };
};

/* 批量回归：跑 games 局，返回通过率与可疑项（只筛异常，不证趣味） */
window.__testRun = function(games, seed0, useTools){
  games = games || 12;
  seed0 = (seed0 === undefined ? 20261120 : seed0) | 0;
  if (useTools === undefined) useTools = true;   // 工具不花步数，真人一定会点，回归也得点
  var wasInstant = S.instant;
  S.instant = true;                 // 回归只验规则，不等动画
  var out = {
    games: games, wins: 0, stuck: 0, errors: [],
    levelReach: [0,0,0,0,0],
    stepsLeft: {}, cascades: [], reshuffleTotal: 0,
    picks: {}, toolsUsed: 0
  };
  for (var gi = 0; gi < games; gi++){
    try {
      newRun(seed0 + gi * 7919);
      var usedLv = {}, pickTurn = 0, guard = 0;
      while (S.phase === 'play' || S.phase === 'pick'){
        if (++guard > 800){ out.stuck++; break; }
        if (S.phase === 'pick'){
          // 三张卡轮流选，才测得出每样工具的实际强度（以前永远取第一张）
          var pk = PACKS[(gi + pickTurn++) % PACKS.length];
          out.picks[pk.name] = (out.picks[pk.name] || 0) + 1;
          chooseUpgrade(pk.tool);
          continue;
        }
        // 每关开局先把手上的工具用完（不用白不用，且不花步数）
        var lkey = S.trace.length;
        if (useTools && !usedLv[lkey]){
          usedLv[lkey] = 1;
          for (var ti = 0; ti < TOOLS.length && S.phase === 'play'; ti++){
            var want = 0;
            while (S.tools[ti] > 0 && S.phase === 'play' && want++ < 6){
              useTool(ti, TOOLS[ti].needsCell ? [2, 2] : null);
              out.toolsUsed++;
            }
          }
          if (S.phase !== 'play') continue;
        }
        var mv = bestMove(S.board);
        if (!mv){ out.stuck++; break; }
        trySwap(mv[0], mv[1]);
      }
      if (S.phase === 'win') out.wins++;
      for (var t = 0; t < S.trace.length; t++){
        var tr = S.trace[t];
        out.levelReach[tr.lv - 1]++;
        out.stepsLeft[tr.lv] = (out.stepsLeft[tr.lv] || 0) + tr.steps;
        out.cascades.push(tr.cascade);
        out.reshuffleTotal += tr.resh;
      }
    } catch (err){
      out.errors.push(String(err && err.message || err));
    }
  }
  var avg = function(arr){ if (!arr.length) return 0; var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return Math.round(s / arr.length * 10) / 10; };
  out.maxCascade = Math.max.apply(null, out.cascades.concat([0]));
  out.avgCascade = avg(out.cascades);
  for (var k in out.stepsLeft) out.stepsLeft[k] = Math.round(out.stepsLeft[k] / Math.max(1, out.levelReach[+k - 1]) * 10) / 10;
  out.winRate = Math.round(out.wins / Math.max(1, games) * 100);
  S.instant = wasInstant;
  return out;
};


/* ===== adapter.js ===== */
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
  /* 与游戏内（地图/商店顶栏）统一使用圆形喇叭图标按钮 */
  var sz = 30;
  var x = W - L.pad - sz, y = 14;
  if (typeof drawMuteBtn === 'function'){
    drawMuteBtn(x, y, sz);
  }
  HIT.mute = [x, y, sz, sz];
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

/* ---------- 7. 输入补充：音频解锁，键盘快捷（封面静音点击统一交给 shopHit 处理，避免双触发抵消） ---------- */
canvas.addEventListener('pointerdown', function(){
  try { unlockAudio(); } catch (err) {}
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

/* ===== rpg.js ===== */
/* ============================================================
   RPG 战斗层（M2：三资源 → 我方仓鼠小队 / 敌方鼠群）
   ------------------------------------------------------------
   设计依据：docs/GDD-v4-shop-routing.md
   · 护甲 = 全队共享护盾（不分配给具体单位）
   · 零件 / 能量 = 私有槽（断点轮转）+ 余量进公共池
   · 步数即时间轴：走一步 = 敌人充能 +1
   · 美术全部代码矢量图，尺寸集中在 SZ 里，改一处全动
   ============================================================ */

/* ---------- 1. 尺寸规范（逻辑像素，竖屏 390×844 基准） ----------
   按"最挤的情况"定：我方 3 + 敌方 3 = 6 张卡同时在场。
   舞台可用宽 = W - 2*pad - 12 ≈ 344 → 6*48 + 5*6 = 318，留 26 余量。 */
var SZ = {
  card: 48,        // 单位卡宽（5v5 两排制：一排 5 张 = 264px，竖屏放得下）
  cardH: 66,       // 单位卡高：两排制要同时塞下敌排+我排+战况，压到 66
  art: 40,         // 卡内矢量角色边长
  gap: 6,          // 卡片间距
  hpBar: 4,        // 卡内血条高
  slotBar: 3,      // 卡内充能条高（我方私有槽 / 敌方出手倒计时）
  name: 8,         // 卡下名字字号
  queue: 20,       // 排队小卡边长
  queueGap: 4,
  stripH: 7,       // 底部资源条高
  ult: 44,         // 大招按钮直径
  title: 11,       // 舞台标题字号
  float: 11,       // 伤害飘字字号（13 太大，会盖住相邻精灵）
  log: 9           // 战斗日志字号
};

/* ---------- 2. 配置：game.json 的 rules.rpg 覆盖默认值 ---------- */
var RPGR = RULES.rpg || {};

var CFG = {
  hp: 100, armorMax: 60, partsMax: 30, energyMax: 100,
  // 每格产出（花生→能量 / 饼干→护甲 / 瓜子→零件）
  yieldPer: { energy: 4, armor: 3, parts: 1 },
  cascade: [1, 1.5, 2, 3],
  turret: { cost: 10, dmg: 6 },       // 公共炮台：余量零件自动开火
  ult: { cost: 100, dmg: 25 },        // 大招：消耗全部能量，全体伤害
  slots: 5,                            // 上场位（rules.rpg.slots；M6-3 起 5 个）
  squad: ['tin', 'cannon'],
  realtime: true,                      // 敌方按真实时间出手（不再是"走一步充一格"）
  tankRedirect: 0.2,                   // 承伤单位吸引走的伤害比例
  tankReduce: 0.3                      // 承伤单位自身减伤
};
(function(){
  for (var k in RPGR){ if (RPGR[k] !== undefined && CFG[k] !== undefined) CFG[k] = RPGR[k]; }
})();

var CFG_YIELD = CFG.yieldPer || { energy: 4, armor: 2, parts: 1 };

/* ---------- 3. 仓鼠品种（职责全程不漂移：一行一条线） ----------
   自动战斗：每个单位有自己的出手间隔 atkMs 与基础伤害 baseDmg。
   资源不再是"能不能动"的门票，而是"强化弹"——私有槽满了，下一次出手就用 act 的强化值。 */
var ROSTER = {
  worker:   { name: '工鼠',     line: 'none', eats: null,     hp: 60,  eff: 1.1, atkMs: 2200, baseDmg: 4, range: 'melee', act: { kind: 'hit', dmg: 8 } },
  tin:      { name: '铁皮鼠',   line: 'wrench', eats: null,   hp: 90,  tank: 1, atkMs: 0, baseDmg: 0 },
  hydra:    { name: '液压鼠',   line: 'wrench', eats: null,   hp: 120, tank: 1, thorns: 4, atkMs: 0, baseDmg: 0 },
  cannon:   { name: '炮筒鼠',   line: 'driver', eats: 'parts',  hp: 55, need: 6, atkMs: 2600, baseDmg: 4, act: { kind: 'hit', dmg: 12 } },
  sniper:   { name: '瓜子狙击鼠', line: 'driver', eats: 'parts', hp: 55, need: 9, atkMs: 3200, baseDmg: 5, act: { kind: 'hit', dmg: 14, pierce: true } },
  spring:   { name: '速滑鼠',   line: 'spring', eats: 'energy', hp: 50, need: 25, atkMs: 2400, baseDmg: 5, act: { kind: 'hit', dmg: 15 } },
  boom:     { name: '爆产鼠',   line: 'spring', eats: 'energy', hp: 50, need: 30, atkMs: 3000, baseDmg: 6, act: { kind: 'aoe', dmg: 20 } },
  medic:    { name: '扳钳鼠',   line: 'medic',  eats: 'energy', hp: 45, need: 30, atkMs: 5000, baseDmg: 4, act: { kind: 'heal', dmg: 12 } },
  nurse:    { name: '医护鼠',   line: 'medic',  eats: 'energy', hp: 55, need: 35, atkMs: 5000, baseDmg: 4, act: { kind: 'heal', dmg: 10, armor: 8 } },
  collect:  { name: '收集鼠',   line: 'sack',   eats: null,   hp: 40, cascade: 0.5, atkMs: 0, baseDmg: 0 },
  store:    { name: '仓库鼠',   line: 'sack',   eats: null,   hp: 40, cascade: 0.5, cap: 10, atkMs: 0, baseDmg: 0 }
};
/* M6-2：五职业 × 四阶形态表（tier 1 = 白板鼠 worker；2–4 如下）
   数值口径见 docs/GDD-v6-squad5.md §8：同一线上每阶血 ×1.35、伤害 ×1.45 左右，
   靠 tools/levelsim.mjs / __rpgSimAt 再调。 */
(function(){
  var add = {
    /* 肉盾：血厚、慢、带减伤（tank 标记让 hurtTeam 把单体伤害吸过去） */
    'tank-2':  { name: '铁皮鼠', cls: 'tank', hp: 150, tank: 1, atkMs: 2800, baseDmg: 6,  act: { kind: 'hit', dmg: 8 } },
    'tank-3':  { name: '铆甲鼠', cls: 'tank', hp: 205, tank: 1, thorns: 4, atkMs: 2700, baseDmg: 8,  act: { kind: 'hit', dmg: 11 } },
    'tank-4':  { name: '堡垒鼠', cls: 'tank', hp: 275, tank: 1, thorns: 7, atkMs: 2600, baseDmg: 11, act: { kind: 'hit', dmg: 15 } },
    /* 近战：突进贴身、单体高伤，吃零件 */
    'blade-2': { name: '扳钳鼠', cls: 'blade', eats: 'parts',  need: 5, hp: 120, atkMs: 1600, baseDmg: 8,  act: { kind: 'hit', dmg: 18 } },
    'blade-3': { name: '尖牙鼠', cls: 'blade', eats: 'parts',  need: 7, hp: 160, atkMs: 1500, baseDmg: 11, act: { kind: 'hit', dmg: 26 } },
    'blade-4': { name: '破城鼠', cls: 'blade', eats: 'parts',  need: 9, hp: 210, atkMs: 1400, baseDmg: 15, act: { kind: 'hit', dmg: 36, pierce: true } },
    /* 远程：站后排、抛射，吃零件 */
    'shot-2':  { name: '炮筒鼠', cls: 'shot',  eats: 'parts',  need: 6,  hp: 95,  atkMs: 2400, baseDmg: 7,  act: { kind: 'hit', dmg: 15 } },
    'shot-3':  { name: '连发鼠', cls: 'shot',  eats: 'parts',  need: 8,  hp: 130, atkMs: 2200, baseDmg: 10, act: { kind: 'hit', dmg: 22 } },
    'shot-4':  { name: '狙炮鼠', cls: 'shot',  eats: 'parts',  need: 10, hp: 170, atkMs: 2100, baseDmg: 13, act: { kind: 'hit', dmg: 30, pierce: true } },
    /* 魔法：中距、蓄力范围伤害，吃能量 */
    'hex-2':   { name: '火种鼠', cls: 'hex',   eats: 'energy', need: 25, hp: 90,  atkMs: 3200, baseDmg: 9,  act: { kind: 'aoe', dmg: 20 } },
    'hex-3':   { name: '咒炉鼠', cls: 'hex',   eats: 'energy', need: 28, hp: 120, atkMs: 3100, baseDmg: 12, act: { kind: 'aoe', dmg: 29 } },
    'hex-4':   { name: '熔炉鼠', cls: 'hex',   eats: 'energy', need: 30, hp: 160, atkMs: 3000, baseDmg: 16, act: { kind: 'aoe', dmg: 40 } },
    /* 增益：治疗/补盾，站后排，吃能量 */
    'care-2':  { name: '医务鼠', cls: 'care',  eats: 'energy', need: 30, hp: 110, atkMs: 3000, baseDmg: 3, act: { kind: 'heal', dmg: 12 } },
    'care-3':  { name: '药剂鼠', cls: 'care',  eats: 'energy', need: 32, hp: 145, atkMs: 2900, baseDmg: 4, act: { kind: 'heal', dmg: 18, armor: 6 } },
    'care-4':  { name: '大医师鼠', cls: 'care', eats: 'energy', need: 35, hp: 185, atkMs: 2800, baseDmg: 5, act: { kind: 'heal', dmg: 26, armor: 10 } }
  };
  for (var k in add){
    var d = add[k];
    ROSTER[k] = {
      name: d.name, line: d.cls, cls: d.cls, tier: parseInt(k.split('-')[1], 10),
      eats: d.eats || null, need: d.need || 0,
      hp: d.hp, tank: d.tank || 0, thorns: d.thorns || 0,
      atkMs: d.atkMs || 0, baseDmg: d.baseDmg || 0, act: d.act || null
    };
  }
})();

(function(){
  var src = RPGR.roster || {};
  for (var k in src){
    ROSTER[k] = ROSTER[k] || {};
    for (var f in src[k]) ROSTER[k][f] = src[k][f];
  }
})();

/* rules.classes：职业数值覆盖（舞台编辑器里改的"职业数值"写在这里，不用动代码）
   形如 { "tank-2": { hp: 150, atkMs: 2800, baseDmg: 6, need: 0, dmg: 8 } } */
(function(){
  var ov = (RULES && RULES.classes) ? RULES.classes : null;
  if (!ov) return;
  for (var key in ov){
    var r = ROSTER[key], o = ov[key];
    if (!r || !o) continue;
    if (typeof o.hp === 'number') r.hp = o.hp;
    if (typeof o.atkMs === 'number') r.atkMs = o.atkMs;
    if (typeof o.baseDmg === 'number') r.baseDmg = o.baseDmg;
    if (typeof o.need === 'number') r.need = o.need;
    if (typeof o.dmg === 'number' && r.act) r.act.dmg = o.dmg;
  }
})();

/* ---------- 4. 敌方（尖牙帮） ---------- */
/* 基础血量：玩家侧现在有"5 鼠 + 倍率 + 天赋"三重增幅，所以基数抬到这里的量级，
   关卡表里的 hpMul 就能回到 1.x（P4）。改这里 = 改全游戏敌人血量基准。 */
var FOES = {
  crate: { name: '纸箱鼠', hp: 62,  charge: 3, atk: 19,  box: 1, cls: 'tank',  tier: 2, range: 'melee' },
  shell: { name: '抛壳鼠', hp: 74,  charge: 3, atk: 24, pierce: 1, cls: 'blade', tier: 2, range: 'melee' },
  thief: { name: '拾荒鼠', hp: 80,  charge: 4, atk: 0, cls: 'shot',  tier: 2, range: 'far' },
  boss:  { name: '质检机', hp: 280, charge: 4, atk: 44, boss: 1, cls: 'hex', tier: 2, range: 'mid' },
  glue:  { name: '喷胶鼠', hp: 92,  charge: 4, atk: 11, cls: 'care',  tier: 2, range: 'far' },
  blast: { name: '引信鼠', hp: 46,  charge: 4, atk: 12, blast: 1, cls: 'blade', tier: 2, range: 'melee' },
};
(function(){
  var src = RPGR.foes || {};
  for (var k in src){
    FOES[k] = FOES[k] || {};
    for (var f in src[k]) FOES[k][f] = src[k][f];
  }
  /* 方案 B 难度提升：移除了底部道具与波间三选一，并整体上调敌方血量与攻击 */
  for (var ek in FOES){
    if (FOES[ek].hp) FOES[ek].hp = Math.round(FOES[ek].hp * 1.32);
    if (FOES[ek].atk) FOES[ek].atk = Math.round(FOES[ek].atk * 1.28);
  }
})();

/* ---------- 5. 关卡表：每关可以有自己的一套波次与修饰符 ----------
   rules.rpg.levels 是数组；关卡号超出长度后进入无尽：按轮次整体放大，并循环使用关卡表。 */
var WAVES_DEFAULT = [
  [{ type: 'crate' }],
  [{ type: 'crate' }, { type: 'shell' }],
  [{ type: 'crate' }, { type: 'crate' }, { type: 'shell' }]
];
var CHAPTER = RPGR.chapter || { name: '工厂开张', steps: 14, waves: WAVES_DEFAULT, tools: [1, 2, 1], onField: 2 };

var EXTRA_LEVELS = [
  /* 第3章 · 冰淇淋冷柜（7~9关） */
  { name: '冷柜开盖', chapter: '冰淇淋冷柜', onField: 4, tools: [1,1,1], enemyTier: 2,
    brief: '冰淇淋冷柜：敌方护甲更厚',
    mod: { hpMul: 1.48, atkMul: 1.24, cold: true, note: '冰淇淋冷柜：敌人裹着脆冰更耐打' },
    waves: [
      [{ type: 'crate' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'crate' }, { type: 'crate' }, { type: 'thief' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  { name: '甜筒保卫战', chapter: '冰淇淋冷柜', onField: 4, tools: [1,1,1], enemyTier: 2,
    brief: '冷柜激战：引信与胶水双压',
    mod: { hpMul: 1.62, atkMul: 1.30, cold: true, note: '引信与胶水齐上阵' },
    waves: [
      [{ type: 'crate' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'thief' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'crate' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }]
    ] },
  { name: '雪糕大巡检', chapter: '冰淇淋冷柜', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '冷柜首领：双质检机镇守',
    mod: { hpMul: 0.92, atkMul: 1.10, cold: true, note: '双质检机高压验收' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第4章 · 草莓奶油工坊（10~12关） */
  { name: '奶油裱花台', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '草莓工坊：高频鼠潮来袭',
    mod: { hpMul: 1.28, atkMul: 1.32, chargeMul: 0.88, hq: true, note: '敌方出手大幅加快' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'glue' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }]
    ] },
  { name: '甜甜圈夜班', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '停电夜班：大招停用，靠合击破局',
    mod: { hpMul: 1.30, atkMul: 1.26, noUlt: true, hq: true, note: '大招停用，多打连消合击！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'shell' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'thief' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '草莓大蛋糕', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '章节 Boss：满编质检机军团',
    mod: { hpMul: 1.38, atkMul: 1.46, hq: true, note: '守卫巨型草莓蛋糕！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'blast' }]
    ] },
  /* 第5章 · 焦糖布丁厨房（13~15关） */
  { name: '焦糖传送带', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '甜点传送带每6.2秒右移1格 · 敌攻加快',
    mod: { gimmick: 'conveyor', conveyorMs: 6200, chargeMul: 0.88, hpMul: 1.36, atkMul: 1.44, note: '焦糖传送带：底行每6.2秒右移1格！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }]
    ] },
  { name: '华夫饼特供', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '消除红饼干狂涨技力护盾 · 引信高频来袭',
    mod: { gimmick: 'gold_cookie', hpMul: 1.44, atkMul: 1.56, note: '焦糖金饼干：消饼干额外+18技力与1.5倍护盾！' },
    waves: [
      [{ type: 'blast' }, { type: 'crate' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '布丁总主厨', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '厨房首领：双质检机配引信重兵镇守',
    mod: { hpMul: 1.52, atkMul: 1.70, hq: true, note: '焦糖甜锅沸腾，优先集火拆弹！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'thief' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第6章 · 抹茶甜品茶室（16~18关） */
  { name: '马卡龙茶会', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '茶室鼠海来袭 · 击杀溅射邻敌并爆金币',
    mod: { gimmick: 'swarm', hpMul: 1.95, atkMul: 1.82, note: '茶室鼠海：敌群密集，击杀溅射邻敌！' },
    waves: [
      [{ type: 'crate' }, { type: 'crate' }, { type: 'shell' }, { type: 'thief' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }]
    ] },
  { name: '抹茶奶油卷', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '胶水与抛壳联防 · 敌方出手大幅加快',
    mod: { hpMul: 1.92, atkMul: 1.94, chargeMul: 0.86, cold: true, note: '抹茶霜雾：敌方厚甲且出手加快！' },
    waves: [
      [{ type: 'glue' }, { type: 'shell' }, { type: 'crate' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'glue' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'blast' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'blast' }]
    ] },
  { name: '茶室大管家', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '每7.5秒锁定聚光列双倍产出 · 决战管家',
    mod: { gimmick: 'spotlight', spotlightMs: 7500, hpMul: 2.04, atkMul: 2.08, note: '茶室聚光灯：追着亮光列消除产出×2！' },
    waves: [
      [{ type: 'crate' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'blast' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第7章 · 蓝莓星光糖果屋（19~21关） */
  { name: '星光棒棒糖', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '星光每7秒锁定1列双倍产出 · 高速敌潮',
    mod: { gimmick: 'spotlight', spotlightMs: 7000, chargeMul: 0.86, hpMul: 2.46, atkMul: 2.20, note: '糖果星光列：亮光列产出翻倍！' },
    waves: [
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '棉花糖夜空', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '大招停用 · 合击伤害×1.35且QTE+1.5秒',
    mod: { gimmick: 'blackout', noUlt: true, hpMul: 1.42, atkMul: 1.24, hq: true, note: '星光夜幕：大招停用，靠合击破防！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  { name: '糖果罐之王', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '糖果首领：星光质检军团高频压制',
    mod: { hpMul: 2.20, atkMul: 2.34, chargeMul: 0.88, hq: true, note: '糖果屋高频攻势，善用集火与合击！' },
    waves: [
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }]
    ] },
  /* 第8章 · 蜂蜜芝士城堡（22~24关） */
  { name: '蜂蜜城门', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '蜂蜜传送带每5.8秒右移1格 · 精锐拦截',
    mod: { gimmick: 'conveyor', conveyorMs: 5800, hpMul: 2.75, atkMul: 2.48, note: '蜂蜜传送带急加速，稳住阵线！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }]
    ] },
  { name: '芝士皇家卫队', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '黄金饼干充能狂飙 · 敌方高速双引信压境',
    mod: { gimmick: 'gold_cookie', chargeMul: 0.82, hpMul: 3.00, atkMul: 2.62, hq: true, note: '黄金饼干狂涨技力，速杀双引信！' },
    waves: [
      [{ type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }]
    ] },
  { name: '芝士城堡总验收', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '最终决战：三质检机皇家卫队镇守城堡',
    mod: { hpMul: 3.10, atkMul: 2.78, hq: true, note: '蜂蜜芝士城堡终极之战，全厂总动员！' },
    waves: [
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }]
    ] }
];
var LEVELS_TABLE = ((RPGR.levels && RPGR.levels.length) ? RPGR.levels.slice() : [CHAPTER]).concat(EXTRA_LEVELS);
/* 强化第 1–6 关的「一关一特色」机制，让每关在棋盘/战场上都有一眼可见的差异 */
var LV16_OVERRIDES = [
  { chapter: '饼干烘焙坊', name: '工厂开张', brief: '新手热身 · 列直连与连消合击' },
  { chapter: '饼干烘焙坊', name: '急速传送带', brief: '底行每7秒右移1格 · 双方攻速加快',
    mod: { gimmick: 'conveyor', conveyorMs: 7000, chargeMul: 0.86, hpMul: 1.05, atkMul: 1.0, note: '急速传送带：底行零食每 7 秒右移 1 格！' } },
  { chapter: '饼干烘焙坊', name: '金饼干特供', brief: '消除饼干额外+18技力与1.5倍护盾',
    mod: { gimmick: 'gold_cookie', hpMul: 0.62, atkMul: 0.96, note: '金饼干特供：红饼干泛金光，消除狂涨技力与护盾！' } },
  { chapter: '坚果打包屋', name: '鼠海狂潮', brief: '敌血0.65× · 击杀溅射邻敌并爆+2金币',
    mod: { gimmick: 'swarm', hpMul: 0.65, atkMul: 0.92, note: '鼠海狂潮：敌群脆皮，击杀引发溅射并爆金币！' } },
  { chapter: '坚果打包屋', name: '礼盒聚光灯', brief: '每8秒锁定1列聚光 · 该列消除产出×2',
    mod: { gimmick: 'spotlight', spotlightMs: 8000, hpMul: 0.92, atkMul: 1.06, note: '礼盒聚光灯：追着亮光列消除，产出翻倍！' } },
  { chapter: '坚果打包屋', name: '断电夜班', brief: '大招停用 · 合击伤害×1.35且QTE+1.5秒',
    mod: { gimmick: 'blackout', noUlt: true, hpMul: 1.12, atkMul: 1.15, note: '断电夜班：大招停用，备用电大幅强化合击！' } }
];
for (var lvi = 0; lvi < LV16_OVERRIDES.length && lvi < LEVELS_TABLE.length; lvi++){
  var ov = LV16_OVERRIDES[lvi];
  LEVELS_TABLE[lvi] = Object.assign({}, LEVELS_TABLE[lvi], {
    chapter: ov.chapter, name: ov.name, brief: ov.brief,
    mod: ov.mod ? Object.assign({}, ov.mod) : LEVELS_TABLE[lvi].mod
  });
}
/* 同步回 RULES.rpg.levels，让商店的「下一关预告」直接读到全部 12 关 */
if (RULES && RULES.rpg) RULES.rpg.levels = LEVELS_TABLE;
var ROUND_SCALE = RPGR.roundScale || 1.15;   // 12 关通关后进入无尽夜班，每轮整体强度 ×1.15
var ENDLESS_AFFIXES = [
  { name: '狂热订单', brief: '无尽词条：双方攻速加快', chargeMul: 0.85 },
  { name: '低温加班', brief: '无尽词条：冷库高压厚甲', hpMul: 1.18, cold: true },
  { name: '高压鼠潮', brief: '无尽词条：敌方攻强更高', atkMul: 1.15, hq: true },
  { name: '紧急停电', brief: '无尽词条：大招停用，靠合击', noUlt: true, hq: true }
];

/* 当前关的配置：名字 / 波次 / 同屏上限 / 修饰符 / 工具次数 */
function levelCfgFor(level){
  var lv = Math.max(1, level || 1);
  var idx = (lv - 1) % LEVELS_TABLE.length;
  var base = LEVELS_TABLE[idx] || CHAPTER;
  var round = Math.floor((lv - 1) / LEVELS_TABLE.length);
  var scale = Math.pow(ROUND_SCALE, round);
  var mod = base.mod || {};
  var affix = round > 0 ? ENDLESS_AFFIXES[(lv - 1) % ENDLESS_AFFIXES.length] : null;
  function mul(a, b){ return (a === undefined ? 1 : a) * b; }
  return {
    name: affix ? ('无尽夜班 · ' + affix.name) : (base.name || '工厂开张'),
    chapter: round > 0 ? '无尽夜班' : (base.chapter || (lv <= 3 ? '烘焙车间' : '物流仓库')),
    level: lv,
    waves: base.waves || WAVES_DEFAULT,
    onField: round > 0 ? 5 : (base.onField || 2),
    enemyTier: Math.min(4, (base.enemyTier || 1) + round),
    tip: base.tip || '',
    brief: affix ? affix.brief : (base.brief || ''),
    tut: round === 0 && !!base.tut,
    slots: round > 0 ? (CFG.slots || 5) : (base.slots || (CFG.slots || 5)),
    tools: base.tools || [1, 1, 1],
    round: round,
    mod: {
      hpMul: mul(mod.hpMul, scale * ((affix && affix.hpMul) || 1)),
      atkMul: mul(mod.atkMul, scale * ((affix && affix.atkMul) || 1)),
      chargeMul: (mod.chargeMul === undefined ? 1 : mod.chargeMul) * ((affix && affix.chargeMul) || 1),
      armorMaxDelta: mod.armorMaxDelta || 0,
      yieldMul: mod.yieldMul || {},
      noUlt: !!(mod.noUlt || (affix && affix.noUlt)),
      gimmick: mod.gimmick || null,
      conveyorMs: mod.conveyorMs || 7000,
      spotlightMs: mod.spotlightMs || 8000,
      cold: !!(mod.cold || (affix && affix.cold)),
      hq: !!(mod.hq || (affix && affix.hq)),
      stealBonus: mod.stealBonus || 0,
      note: (affix && affix.brief) || mod.note || ''
    }
  };
}

/* 把配置写进 CHAPTER（其余代码都读它）与 R.mod（战斗内生效的修饰符） */
function applyLevelCfg(level){
  var cfg = levelCfgFor(level);
  CHAPTER.name = cfg.name;
  CHAPTER.chapter = cfg.chapter;
  CHAPTER.waves = cfg.waves;
  CHAPTER.onField = cfg.onField;
  CHAPTER.enemyTier = cfg.enemyTier;
  CHAPTER.tip = cfg.tip;
  CHAPTER.brief = cfg.brief;
  CHAPTER.tut = !!cfg.tut;
  CHAPTER.slots = cfg.slots;
  CHAPTER.tools = cfg.tools;
  R.cfg = cfg;
  R.mod = cfg.mod;
  return cfg;
}

/* ---------- 6. 战斗状态 ---------- */
var R = {
  hp: 100, hpMax: 100,
  armor: 0, armorMax: 60,
  parts: 0, partsMax: 30,
  energy: 0, energyMax: 100,
  units: [], enemies: [], queue: [],
  shots: [], fx: [],
  hitstopUntil: 0, shakeUntil: 0, shakeMag: 0,
  wave: 0, waveTotal: 0,
  dmgDealt: 0, kills: 0,
  floats: [], ultFlash: 0, banner: null,
  pending: { energy: 0, armor: 0, parts: 0 },
  cursor: { parts: 0, energy: 0 },
  stepThisTurn: false,
  log: []
};

function clamp(v, a, b){ return v < a ? a : (v > b ? b : v); }

/* 打击感：音效 + 顿帧 + 震屏。纯表现层，不改任何数值。 */
function juice(kind, power){
  var now = performance.now();
  if (kind === 'hit' || kind === 'hitBig'){
    R.hitstopUntil = Math.max(R.hitstopUntil || 0, now + (kind === 'hitBig' ? 70 : 40));
    R.shakeUntil = now + 150;
    R.shakeMag = Math.max(R.shakeMag || 0, kind === 'hitBig' ? 4 : 2);
  }
  sfx(kind);
}

/* 震屏偏移：按剩余时间衰减，取正弦抖动 */
function shakeOffset(now){
  if (!R.shakeUntil || now > R.shakeUntil) return { x: 0, y: 0 };
  var left = (R.shakeUntil - now) / 150;
  var m = (R.shakeMag || 2) * left;
  return { x: Math.sin(now / 22) * m, y: Math.cos(now / 31) * m * 0.7 };
}

function pushLog(text){ R.log.push(text); if (R.log.length > 40) R.log.shift(); }

/* 技能飘字：图标 + 名字（图标由 drawStage 渲染，这里是数据） */
function skillFloat(id, name, x, y, col){
  R.floats.push({ text: name, icon: id, x: x, y: y, t0: performance.now(),
                  max: 820, col: col || '#ffd166', big: false, kind: 'skill' });
  if (R.floats.length > 24) R.floats.shift();
}

function floatText(text, x, y, col, big, kind){
  R.floats.push({ text: text, x: x, y: y, t0: performance.now(), max: 760, col: col || C.ink, big: !!big, kind: kind || '' });
  if (R.floats.length > 24) R.floats.shift();
}

/* 伤害飘字：按类型分色 + 同一目标短时间内的多次伤害合并成一个数
   —— 5v5 打起来一堆数字会糊成一片，合并后只看得到"这一下打了多少"。 */
var FLOAT_COLOR = { hit: '#ff9d8a', crit: '#ffd166', pierce: '#c7b6ff' , mag: '#8fb8ff', magBig: '#b7d3ff' };
function damageFloat(n, x, y, kind, big){
  var now = performance.now();
  var col = FLOAT_COLOR[kind] || FLOAT_COLOR.hit;
  for (var i = R.floats.length - 1; i >= Math.max(0, R.floats.length - 5); i--){
    var f = R.floats[i];
    if (f.kind !== kind) continue;
    if (Math.abs(f.x - x) > 26 || Math.abs(f.y - y) > 16) continue;
    if (now - f.t0 > 220) continue;
    var m = /(\d+)/.exec(f.text);
    if (!m || f.text.charAt(0) !== '-') continue;
    var total = parseInt(m[1], 10) + n;
    f.text = '-' + total;
    f.t0 = now;
    if (big) f.big = true;
    return;
  }
  floatText('-' + n, x, y, col, big, kind);
}

/* ---------- 5.6 位置化舞台（M6-1 第一步 → M6-3 两排制） ----------
   · 每个单位有自己的前压量 dx：近战/肉盾顶向对面（两排制里是"竖着顶"），远程留在后排
   · 出手拆成"抬手 → 释放"；远程在释放时发射投射物，命中才结算伤害
   · 走位只做一次（进场时），所以不改变长期 DPS 节奏
   数值口径：一轮 = atkMs（抬手时间从下一轮里扣回来），出手频率与改造前一致。 */
var STAGE = {
  gapMelee: 10,     // 近战往对面顶的像素（竖着顶，不占横向空间，不会盖住邻卡）
  gapMid: 5,        // 中距离单位顶一半
  speed: 170,       // 走位速度 px/s
  windupMs: 240,    // 抬手时长
  shotMs: 300       // 投射物飞行时长
};

/* 远程出手：先飞 300ms 再结算，伤害数值与原来一致（只是晚到） */
function spawnShot(actor, target, dmg, pierce, hostile){
  var toFoe = !hostile;
  R.shots.push({
    x0: stageXOf(actor, hostile) + (hostile ? -16 : 16),
    y0: stageYOf(actor, hostile) - 8,
    x1: stageXOf(target, toFoe),
    y1: stageYOf(target, toFoe),
    t0: performance.now(), dur: STAGE.shotMs,
    dmg: dmg, pierce: !!pierce, target: target, hostile: !!hostile
  });
}

function updateShots(dtMs){
  var now = performance.now();
  for (var i = R.shots.length - 1; i >= 0; i--){
    var s = R.shots[i];
    if (now - s.t0 < s.dur) continue;
    R.shots.splice(i, 1);
    R.fx.push({ x: s.x1, y: s.y1, t0: now, dur: 220 });
    if (R.fx.length > 16) R.fx.shift();
    var tgt = s.target;
    if (!tgt) continue;
    if (s.hostile){
      /* 法术型敌人（质检机/粘胶/自爆）走魔法，其余物理 */
  function foeMagicKind(type){ return (type === 'boss' || type === 'glue' || type === 'blast') ? 'mag' : 'phys'; }
  s.kind = s.kind || foeMagicKind(o && o.type);
  if (o && o.type === 'glue'){
    tgt.slowAtkPct = 0.15;
    tgt.slowAtkUntil = performance.now() + 3000;
  }
  if (tgt.alive) applyUnitDamage(tgt, s.dmg, s.pierce, s.kind || 'phys');
  if (typeof thiefSteal === 'function') thiefSteal(o);
    } else if (tgt.alive){
      hurtFoe(tgt, s.dmg, s.pierce);
    }
  }
  for (var j = R.fx.length - 1; j >= 0; j--){
    if (now - R.fx[j].t0 > R.fx[j].dur) R.fx.splice(j, 1);
  }
}

/* 抬手结束：远程发弹，其余照旧直接结算 */
function releaseUnit(u){
  if (!u || !u.alive) return;
  var wasEmpowered = u.empowered;
  if (wasEmpowered){ u.empowered = false; u.charge = 0; }
  var act = u.act || null;
  if (u.range === 'far' && act && act.kind === 'hit'){
    var foe = weakestEnemy();
    if (!foe){ u.timerMs = STAGE.windupMs; return; }
    var dmg = wasEmpowered ? act.dmg : (u.baseDmg || 0);
    if (dmg > 0) dmg = Math.round(dmg * colAtkFactor(u));
    if (dmg > 0){
      spawnShot(u, foe, dmg, !!act.pierce, false);
      if (wasEmpowered) floatText('强化', stageXOf(u, false), stageYOf(u, false) - 14, C.amber);
      sfx(wasEmpowered ? 'combo' : 'pop', { round: 1 });
    }
    u.animStrike = performance.now();
    u.actFlash = u.animStrike + 220;
    u.timerMs = STAGE.windupMs;
    return;
  }
  unitStrike(u, wasEmpowered);
  u.timerMs = STAGE.windupMs;
}


/* ---------- 7. 组队 ---------- */
function makeUnit(id, slot){
  var def = ROSTER[id] || ROSTER.worker;
  var hpBonus = 0, need = def.need || 0;
  /* 射程按职业定：肉盾/近战贴身，魔法中距，远程/增益后排（不再靠 atkMs 猜） */
  var range = def.range || (def.cls === 'tank' || def.cls === 'blade' ? 'melee'
                          : def.cls === 'hex' ? 'mid'
                          : (def.cls === 'shot' || def.cls === 'care') ? 'far'
                          : (def.atkMs ? 'far' : 'melee'));
  return {
    id: id, name: def.name, line: def.line || 'none',
    eats: def.eats || null, need: need,
    hp: def.hp + hpBonus, hpMax: def.hp + hpBonus,
    charge: 0, ready: false, alive: true, slot: slot,
    /* 花生充的技能能量：满 100 → 额外放一次技能（冷却保底仍在） */
    skillEng: 0,
    /* 个人护盾（第 1 步只做数据与显示） */
    shield: 0,
    shieldMax: Math.max(8, Math.round((def.hp + hpBonus) * ((def.cls === "tank") ? 0.55 : (def.cls === "hex" || def.cls === "care") ? 0.30 : 0.45))),
    act: def.act || null, tank: !!def.tank, thorns: def.thorns || 0,
    atkMs: def.atkMs || 0, baseDmg: def.baseDmg || 0,
    timerMs: 0, empowered: false,
    /* 位置化战斗：dx = 相对站位卡中心的横移；range 决定走多远、要不要发弹。
       近战/肉盾一建出来就站在贴身位（只是站位，不走位动画）。 */
    dx: range === 'melee' ? STAGE.gapMelee : 0, windup: 0, range: range,
    /* x / y 由 ensurePos() 在入场时按地面矩形算（2D 站位，不再只有一条地面线） */
    /* 职业与阶：决定手里那把武器（WEAPON_NAME / drawWeapon） */
    cls: def.cls || def.line || 'none', tier: def.tier || 1,
    cascade: def.cascade || 0, cap: def.cap || 0,
    flash: 0, actFlash: 0
  };
}

function buildSquad(){
  var squad = CFG.squad || ['worker'];
  R.units = [];
  for (var i = 0; i < squad.length && i < CFG.slots; i++) R.units.push(makeUnit(squad[i], i));
  // 补满空槽（视觉上画虚线框）
  while (R.units.length < CFG.slots) R.units.push(null);
  for (var j = 0; j < R.units.length; j++) if (R.units[j]) R.units[j].slot = j;
}

/* 被动单位（收集鼠/仓库鼠）改上限与连击 */
function applyPassives(){
  var capBonus = 0, cascadeBonus = 0;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive) continue;
    if (u.cap) capBonus += u.cap;
    if (u.cascade) cascadeBonus += u.cascade;
  }
  R.capBonus = capBonus;
  R.cascadeBonus = cascadeBonus;
  var delta = (R.mod && R.mod.armorMaxDelta) || 0;
  R.armorMax = Math.max(10, CFG.armorMax + capBonus + delta + (R.buffArmorMax || 0));
  R.partsMax = CFG.partsMax + capBonus;
  R.energyMax = CFG.energyMax + capBonus;
}

/* ---------- 8. 开局 / 重开 / 波次 ---------- */
function rpgResetBattle(){
  R.hpMax = 0; R.hp = 0;   // 核心血池已取消：胜负只看全队是否阵亡
  R.armor = 0; R.parts = 0; R.energy = 0;
  R.enemies = []; R.queue = []; R.wave = 0;
  R.shots = []; R.fx = [];
  R.comboQte = null; R.comboScene = null; R.comboBanner = null; R.comboCdUntil = 0;
  R.battleEvt = null; R.battleEvtDone = false;
  R.hitstopUntil = 0; R.shakeUntil = 0; R.shakeMag = 0;
  R.dmgDealt = 0; R.kills = 0; R.floats = []; R.pending = { energy: 0, armor: 0, parts: 0 };
  R.pendingCol = [
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 }
  ];
  R.colFlash = [null, null, null, null, null];
  R.stars = []; R.starBursts = [];
  R.dragCol = -1; R.frenzyUntil = 0; R.frenzyLv = 0; R.comboBanner = null;
  R.cursor = { parts: 0, energy: 0 };
  R.ultFlash = 0; R.banner = null; R.log = [];
  R.outOfStock = false; R.graceUntil = 0;
  // 波间补给只在本关有效：开新关时清空
  R.buffArmorMax = 0; R.buffDmgMul = 1; R.buffAtkMul = (R.mod && R.mod.gimmick === 'conveyor') ? 1.20 : 1; R.pick = null;
  R.conveyorT0 = performance.now(); R.conveyorFlash = 0;
  R.spotCol = 2; R.spotT0 = performance.now();
  /* 列直连模式取代旧拖动绑定 */
  R.feed = { energy: -1, armor: -1, parts: -1 };

  buildSquad();
  applyPassives();
  /* 第 1 步：开局给每只鼠半管个人护盾（公共盾仍在，等于多一层底） */
  for (var ri = 0; ri < R.units.length; ri++){
    var ru = R.units[ri];
    if (ru && ru.shieldMax) ru.shield = Math.round(ru.shieldMax * 0.5);
  }
  R.waveTotal = (CHAPTER.waves || []).length || 1;
  spawnWave(0);
}

/* ---------- 5.7 敌方四阶进化（M6-4） ----------
   尖牙帮也走"白板 → 二级 → 三级 → 四级"，每阶换名换装备（废料），数值按阶乘。
   名字、乘数都走表：想改强度只动 game.json 的 foeTier / foeScale，不改逻辑。 */
var FOE_NAMES = {
  crate: ['纸箱鼠', '铁箱鼠', '保险柜鼠', '金库鼠'],
  shell: ['抛壳鼠', '铰钳鼠', '断牙鼠', '血牙鼠'],
  thief: ['拾荒鼠', '弹弓鼠', '痰盂炮手', '废料迫击炮'],
  boss:  ['质检机', '电检机', '高压检测塔', '报废熔炉'],
  glue:  ['喷胶鼠', '补丁鼠', '焊接鼠', '焊炉母鼠']
};

/* 阶数乘数（tier 1..4 → 下标 0..3），可在 game.json 的 rules.rpg.foeTier 覆盖 */
var FOE_TIER = (RPGR.foeTier && RPGR.foeTier.length === 4) ? RPGR.foeTier : [
  { hp: 1.0, atk: 1.0, charge: 1.00 },   /* T1 */
  { hp: 2.0, atk: 1.15, charge: 0.97 },  /* T2 */
  { hp: 3.4, atk: 1.40, charge: 0.94 },  /* T3 */
  { hp: 5.4, atk: 1.70, charge: 0.90 }   /* T4 */
];
/* 全局微调：调难度先动这里，不动阶表 */
var FOE_SCALE = RPGR.foeScale || { hp: 1, atk: 1 };

function foeTierOf(tier){
  return FOE_TIER[Math.max(0, Math.min(3, (tier || 1) - 1))];
}
function foeNameOf(type, tier){
  var list = FOE_NAMES[type];
  if (!list) return (FOES[type] && FOES[type].name) || type;
  return list[Math.max(0, Math.min(3, (tier || 1) - 1))];
}

/* 本关敌人应该是什么阶：关卡表 enemyTier + 动态追赶（我方阵容领先太多就升一档，只升不降） */
function enemyTierForLevel(){
  var base = CHAPTER.enemyTier || 1;
  if (R.cfg && R.cfg.round > 0) base = Math.max(base, 4);
  var cfg = (RULES.rpg || {}).catchUp || {};
  if (cfg.enable !== false){
    var gap = cfg.gap === undefined ? 3 : cfg.gap;
    var maxAllyTier = 1;
    for (var i = 0; i < R.units.length; i++){
      var u = R.units[i];
      if (u && u.alive && (u.tier || 1) > maxAllyTier) maxAllyTier = u.tier || 1;
    }
    if (maxAllyTier - base >= gap) base = Math.min(4, base + 1);
    /* 天赋追赶：队里出现"三天赋"的鼠，敌人整体升一阶（只在开关打开时） */
    if (cfg.talentTier !== false){
      var maxTalentCount = 0;
      for (var ti = 0; ti < R.units.length; ti++){
        var tu = R.units[ti];
        if (tu && tu.alive && tu.talents && tu.talents.length > maxTalentCount) maxTalentCount = tu.talents.length;
      }
      if (maxTalentCount >= 3) base = Math.min(4, base + 1);
    }
  }
  return Math.max(1, Math.min(4, base));
}

/* 取消按天赋反向抬升敌人倍率：保证养成/组装仓鼠始终正向变强，后期关卡靠固定平滑曲线检验战力 */
function talentCatchUpScale(){
  return 1;
}

function foeMake(type, tier, elite){
  var def = FOES[type] || FOES.crate;
  var t = Math.max(1, Math.min(4, tier || enemyTierForLevel()));
  var tm = foeTierOf(t);
  var chargeMs = def.chargeMs || ((def.charge || 3) * 1500);
  var mod = R.mod || {};
  var tScale = talentCatchUpScale();
  var hpMul = (mod.hpMul || 1) * tm.hp * (FOE_SCALE.hp || 1) * tScale;
  /* 精英：血 ×1.6、攻 ×1.25、赏金 ×2（给高天赋玩家的目标） */
  if (elite){
    hpMul *= 1.6;
    atkMul *= 1.25;
  }
  var atkMul = (mod.atkMul || 1) * tm.atk * (FOE_SCALE.atk || 1) * (1 + (tScale - 1) * 0.6);
  var chargeMul = (mod.chargeMul || 1) * tm.charge;
  return {
    type: type, elite: elite ? 1 : 0, name: foeNameOf(type, t), baseName: def.name,
    hp: Math.round(def.hp * hpMul), hpMax: Math.round(def.hp * hpMul),
    charge: 0, chargeMax: def.charge || 3, atk: Math.round((def.atk || 8) * atkMul * 10) / 10,
    chargeMs: Math.round(chargeMs * chargeMul), timerMs: 0,
    skillAt: 0,
    skills: rollFoeSkills(),   /* 和我们共用技能表，随机 0–3 个 */
    talents: rollFoeTalents(),   /* 天赋同样共用同一张表 */
    superRat: 0,
    pierce: !!def.pierce, box: def.box || 0, boss: !!def.boss,
    steal: (def.steal || 0) + (mod.stealBonus || 0),
    range: def.range || 'melee',
    cls: def.cls || 'tank', tier: t,
    dx: 0, windup: 0,
    flash: 0, alive: true, slot: 0
  };
}

/* 生成后统一标记超级老鼠（3 个技能） */
function markSuperFoes(){
  for (var i = 0; i < R.enemies.length; i++) markSuperRat(R.enemies[i]);
  for (var j = 0; j < R.queue.length; j++) markSuperRat(R.queue[j]);
}

function spawnWave(idx){
  R.wave = idx;
  R.mult = R.multLocked ? Math.max(1, R.multLocked) : 1;   /* 波间锁过就沿用，否则重来 */
  R.multLocked = 0;
  var list = (CHAPTER.waves || [])[idx] || [];
  var onField = CHAPTER.onField || 2;
  R.enemies = [];
  R.queue = [];
  /* 每波最多一个精英；第 1 关第 1 波不刷，先让新手熟悉 */
  var eliteCfg = (RULES.rpg && RULES.rpg.eliteChance);
  var eliteP = (typeof eliteCfg === 'number') ? eliteCfg : 0.12;
  var eliteWave = !(S.level <= 1 && idx === 0) && Math.random() < eliteP;
  var eliteTaken = false;

  R.bossCells = {};
  var bossName = '';
  for (var i = 0; i < list.length; i++){
    var wantElite = eliteWave && !eliteTaken && i === list.length - 1;
    if (wantElite) eliteTaken = true;
    var foe = foeMake(list[i].type, undefined, wantElite);
    markSuperRat(foe);
    if (foe && foe.boss) bossName = foe.name || 'Boss';
    if (wantElite && foe){
      foe.elite = 1;
      pushLog('精英 ' + foe.name + ' 登场');
      R.banner = { text: '精英 ' + foe.name + ' 登场', t0: performance.now(), holdMs: 2000 };
      sfx('elite');
    }
    if (R.enemies.length < onField) R.enemies.push(foe);
    else R.queue.push(foe);
  }
  for (var j = 0; j < R.enemies.length; j++){
    R.enemies[j].slot = j;
    ensurePos(R.enemies[j], j, true, R.enemies.length);
  }
  warmUnitArt(R.enemies, true);
  warmUnitArt(R.queue, true);
  if (bossName){
    R.banner = { text: '⚠ BOSS 来袭 · ' + bossName, t0: performance.now(), holdMs: 2200, boss: true };
    juice('hitBig');
    sfx('bossWarn');
    pushLog('⚠ BOSS ' + bossName + ' 进场！');
  } else {
    R.banner = { text: '第 ' + (idx + 1) + ' / ' + R.waveTotal + ' 波', t0: performance.now() };
    pushLog('第 ' + (idx + 1) + ' 波进场');
  }
  /* 第 2 关起，在第 2 或第 3 波随机触发一次局内突发事件 */
  if (S.level >= 2 && !R.battleEvtDone && (idx === 1 || idx === 2) && Math.random() < (idx === 1 ? 0.55 : 0.90)){
    triggerBattleSuddenEvent(performance.now());
  }
}

/* ---------- 局内突发随机事件（烤箱暴走 / 加急订单 / 补给空投 / 金鼠快递） ---------- */
function triggerBattleSuddenEvent(now){
  if (R.battleEvt || R.battleEvtDone) return;
  R.battleEvtDone = true;
  var pool = ['oven', 'rush_order', 'airdrop', 'golden_rat'];
  var kind = pool[Math.floor(Math.random() * pool.length)];

  if (kind === 'oven'){
    R.battleEvt = {
      kind: 'oven', title: '突发 · 烤箱暴走', desc: '8.5秒内全盘零食产出 ×1.6！',
      col: '#ff944d', t0: now, dur: 8500, cur: 0, target: 0
    };
    pushLog('突发事件：烤箱暴走！全盘零食产出 ×1.6');
  } else if (kind === 'rush_order'){
    var want = Math.floor(Math.random() * 3); /* 0=花生 1=饼干 2=瓜子 */
    var wName = ['花生', '饼干', '瓜子'][want];
    R.battleEvt = {
      kind: 'rush_order', want: want, title: '突发 · 紧急加急单',
      desc: '消除 4 颗' + wName + ' → 全队回血+技力+8金币',
      col: '#ffd466', t0: now, dur: 9500, cur: 0, target: 4
    };
    pushLog('突发事件：紧急加急单（需 4 颗' + wName + '）');
  } else if (kind === 'airdrop'){
    R.battleEvt = {
      kind: 'airdrop', title: '突发 · 补给空投箱',
      desc: '打出 2 连消或消 6 颗零食拆箱 → 全队厚盾+爆产',
      col: '#7de0ff', t0: now, dur: 9500, cur: 0, target: 6
    };
    pushLog('突发事件：补给空投箱降落！连消即可拆箱');
  } else {
    /* 金色快递鼠乱入（血薄不伤人，10秒内击杀爆金币与全队护盾） */
    var gf = foeMake('thief', Math.max(1, (CHAPTER.enemyTier || 1)), false);
    if (gf){
      gf.name = '金鼠快递';
      gf.hpMax = Math.max(24, Math.round(gf.hpMax * 0.65));
      gf.hp = gf.hpMax;
      gf.atk = 0;
      gf.goldRat = true;
      gf.slot = R.enemies.length;
      R.enemies.push(gf);
      ensurePos(gf, gf.slot, true, R.enemies.length);
      R.battleEvt = {
        kind: 'golden_rat', title: '突发 · 金鼠快递乱入',
        desc: '10秒内击杀爆 +18 金币 + 全队厚盾！',
        col: '#ffe680', t0: now, dur: 10000, cur: 0, target: 1, foe: gf
      };
      pushLog('突发事件：金鼠快递乱入！速杀领赏金');
    }
  }
  sfx('pick');
}

function completeBattleEvent(){
  var ev = R.battleEvt;
  if (!ev) return;
  R.battleEvt = null;
  var now = performance.now();
  var allies = aliveUnits();
  if (ev.kind === 'rush_order'){
    for (var i = 0; i < allies.length; i++){
      var u = allies[i];
      u.hp = Math.min(u.hpMax, u.hp + Math.max(12, Math.round(u.hpMax * 0.22)));
      skillEngGive(u, 40);
      spawnFx('blessing', stageXOf(u, false), stageYOf(u, false), { delay: i * 40, scale: 0.72 });
    }
    if (typeof SHOP !== 'undefined' && SHOP){ SHOP.coins = (SHOP.coins | 0) + 8; if (typeof shopSave === 'function') shopSave(); }
    R.comboBanner = { text: '加急单达成!', sub: '全队回血+40技 · 额外 +8 金币', color: '#ffd466', t0: now, dur: 1200 };
    pushLog('加急单达成！全队回复并额外获得 8 金币');
  } else if (ev.kind === 'airdrop'){
    for (var j = 0; j < allies.length; j++){
      shieldGive(allies[j], 26);
      spawnFx('shield', stageXOf(allies[j], false), stageYOf(allies[j], false), { delay: j * 40, scale: 0.72 });
    }
    R.energy = clamp((R.energy || 0) + Math.round((R.energyMax || 130) * 0.45), 0, R.energyMax || 130);
    R.comboBanner = { text: '空投拆箱成功!', sub: '全队 +26 厚盾 · 爆产 +45%', color: '#7de0ff', t0: now, dur: 1200 };
    pushLog('空投补给拆箱！全队获得厚盾与爆产充能');
  } else if (ev.kind === 'golden_rat'){
    for (var k = 0; k < allies.length; k++){
      shieldGive(allies[k], 22);
      spawnFx('blessing', stageXOf(allies[k], false), stageYOf(allies[k], false), { delay: k * 40, scale: 0.72 });
    }
    if (typeof SHOP !== 'undefined' && SHOP){ SHOP.coins = (SHOP.coins | 0) + 18; if (typeof shopSave === 'function') shopSave(); }
    R.comboBanner = { text: '击杀金鼠快递!', sub: '额外赏金 +18 金币 · 全队 +22 护盾', color: '#ffe680', t0: now, dur: 1300 };
    pushLog('击杀金鼠快递！额外获得 18 金币与全队护盾');
  }
  juice('crit'); sfx('combo', { round: 2 });
}

/* ---------- 9. 资源产出：包装 commitClear 采集每格类型与列号 ---------- */
function ensurePendingCol(){
  if (!R.pendingCol || R.pendingCol.length < 5){
    R.pendingCol = [
      { energy: 0, armor: 0, parts: 0 },
      { energy: 0, armor: 0, parts: 0 },
      { energy: 0, armor: 0, parts: 0 },
      { energy: 0, armor: 0, parts: 0 },
      { energy: 0, armor: 0, parts: 0 }
    ];
  }
  return R.pendingCol;
}

function colTargetUnit(col){
  var units = R.units || [];
  if (units[col] && units[col].alive) return units[col];
  var best = null, bestD = 99;
  for (var i = 0; i < units.length; i++){
    var u = units[i];
    if (!u || !u.alive) continue;
    var d = Math.abs((u.slot !== undefined ? u.slot : i) - col);
    if (d < bestD){ bestD = d; best = u; }
  }
  return best;
}

function colAtkFactor(u){
  if (!u || !u.colAtkUntil) return 1;
  return (performance.now() < u.colAtkUntil) ? (u.colAtkMul || 1.25) : 1;
}

function activePreviewCol(){
  if (S.phase !== 'play') return -1;
  if (R.dragCol !== undefined && R.dragCol >= 0 && R.dragCol < N) return R.dragCol;
  if (S.sel && S.sel.length >= 2) return S.sel[1];
  return -1;
}

function activePreviewUnit(){
  var c = activePreviewCol();
  return c >= 0 ? colTargetUnit(c) : null;
}

/* 合击系统：按参与仓鼠数量（1~5 只）区分名称、作用单位范围、附加效果与专属特效
/* 判定仓鼠所属职业（tank/blade/shot/hex/care） */
function comboClsOf(u){
  if (!u) return 'blade';
  var c = u.cls || u.line || '';
  if (c === 'tank' || c === 'blade' || c === 'shot' || c === 'hex' || c === 'care') return c;
  if (u.tank) return 'tank';
  if (u.act && u.act.kind === 'heal') return 'care';
  if (u.act && u.act.kind === 'aoe') return 'hex';
  return u.range === 'melee' ? 'blade' : 'shot';
}

var COMBO_SEEN_KEY = 'hamsterSnackFactory.comboSeen.v1';
var COMBO_SEEN_MAP = null;
function loadComboSeen(){
  if (COMBO_SEEN_MAP) return COMBO_SEEN_MAP;
  COMBO_SEEN_MAP = {};
  try {
    var raw = localStorage.getItem(COMBO_SEEN_KEY);
    if (raw){
      var obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') COMBO_SEEN_MAP = obj;
    }
  } catch (e) {}
  return COMBO_SEEN_MAP;
}
function isComboSeen(recipe){
  return !!loadComboSeen()[recipe];
}
function markComboSeen(recipe){
  if (!recipe) return;
  var m = loadComboSeen();
  if (m[recipe]) return;
  m[recipe] = 1;
  try { localStorage.setItem(COMBO_SEEN_KEY, JSON.stringify(m)); } catch (e) {}
}

/* 精英怪 / BOSS / 引信鼠首次登场时的集火教学（按类型分别持久记录一次） */
var FOCUS_TUT_KEY = 'hamsterSnackFactory.focusTutSeen.v1';
var _focusTutSeenCache = null;
function loadFocusTutSeen(){
  if (_focusTutSeenCache) return _focusTutSeenCache;
  var map = {};
  try {
    var raw = localStorage.getItem(FOCUS_TUT_KEY);
    if (raw) map = JSON.parse(raw) || {};
  } catch (e) {}
  _focusTutSeenCache = map;
  return map;
}
function isFocusTutSeen(kind){
  if (!kind) return true;
  return !!loadFocusTutSeen()[kind];
}
function markFocusTutSeen(kind){
  if (!kind) return;
  var m = loadFocusTutSeen();
  if (m[kind]) return;
  m[kind] = 1;
  try { localStorage.setItem(FOCUS_TUT_KEY, JSON.stringify(m)); } catch (e) {}
}
var FOCUS_TUT_COPY = {
  blast: {
    col: '#ff7a45',
    title: '点【引信鼠】集火拆弹',
    line1: '倒计时归零前击杀拆弹',
    line2: '点它锁定，再点取消'
  },
  elite: {
    col: '#ffd166',
    title: '点【精英怪】全队集火',
    line1: '优先点杀高威胁目标',
    line2: '点它锁定，再点取消'
  },
  boss: {
    col: '#ff5d6c',
    title: '点【BOSS】全队集火',
    line1: '集中火力快速击破',
    line2: '可随时点其他敌人切换'
  }
};
function checkFocusTutorial(now){
  if (R.focusTut) return true;
  if (S.phase !== 'play' || R.paused || R.intro) return false;
  if (R.tut && (!R.tutSwap || (R.tutRes < TUT_RES.length && !R.tutUlt))) return false;
  if (R.comboQte && now < R.comboQte.t0 + R.comboQte.dur) return false;
  var foes = aliveEnemies();
  if (!foes.length) return false;
  var picks = [
    { kind: 'boss',  match: function(f){ return !!f.boss; } },
    { kind: 'blast', match: function(f){ return f.type === 'blast'; } },
    { kind: 'elite', match: function(f){ return !!f.elite && !f.boss; } }
  ];
  for (var p = 0; p < picks.length; p++){
    var pk = picks[p];
    if (isFocusTutSeen(pk.kind)) continue;
    for (var i = 0; i < foes.length; i++){
      if (pk.match(foes[i])){
        R.focusTut = { kind: pk.kind, foe: foes[i], t0: now };
        return true;
      }
    }
  }
  return false;
}

/* 11 套职业合击对应的手势轨道（归一化舞台坐标 [0..1, 0..1]，单笔连划即可触发） */
var COMBO_GESTURES = {
  cross:         { title: '近战合击 · 十字裂空斩', hint: '划出「×」交叉斩',     col: '#ffbe55', dur: 3200, pts: [[0.20,0.28],[0.80,0.78],[0.80,0.28],[0.20,0.78]] },
  shield_snipe:  { title: '盾射合击 · 盾墙狙击',   hint: '向右划出贯穿直线 →', col: '#7de0ff', dur: 3000, pts: [[0.16,0.56],[0.50,0.56],[0.86,0.56]] },
  lava_slam:     { title: '盾法合击 · 熔岩震地',   hint: '向下重划砸地 ↓',     col: '#ff8a4c', dur: 3000, pts: [[0.52,0.24],[0.52,0.54],[0.52,0.82]] },
  barrage_slash: { title: '刃射合击 · 弹幕追击斩', hint: '划出「Z」字疾风斩',   col: '#6ef2d6', dur: 3400, pts: [[0.22,0.30],[0.80,0.30],[0.24,0.76],[0.82,0.76]] },
  flame_vortex:  { title: '刃法合击 · 炎刃龙卷',   hint: '画圈卷起炎刃龙卷 ○', col: '#ff7043', dur: 3400, pts: [[0.52,0.26],[0.76,0.54],[0.52,0.80],[0.28,0.54],[0.52,0.26]] },
  star_barrage:  { title: '射法合击 · 星火陨弹',   hint: '划出「V」字召唤陨弹', col: '#c48aff', dur: 3100, pts: [[0.20,0.30],[0.52,0.80],[0.84,0.30]] },
  holy_burst:    { title: '圣光合击 · 圣光加护',   hint: '划出「∧」圣光拱弧',  col: '#74f2a8', dur: 3100, pts: [[0.20,0.78],[0.52,0.26],[0.84,0.78]] },
  tri_holy:      { title: '铁三角合击 · 圣盾三角阵', hint: '划出「△」三角法阵', col: '#ffd466', dur: 3400, pts: [[0.52,0.24],[0.80,0.76],[0.24,0.76],[0.52,0.24]] },
  meteor:        { title: '输出团合击 · 乱舞火雨阵', hint: '向右下斜划火流星 ↘', col: '#ffae5c', dur: 3000, pts: [[0.18,0.26],[0.52,0.54],[0.86,0.80]] },
  allout:        { title: '满编合击 · 全军总攻',   hint: '划出冲锋箭矢 →',     col: '#ffd466', dur: 3200, pts: [[0.16,0.56],[0.50,0.30],[0.86,0.56]] },
  star5:         { title: '五职齐聚 · 五色五芒星', hint: '连划「☆」五芒星阵',  col: '#ffe680', dur: 4000, pts: [[0.52,0.22],[0.74,0.78],[0.22,0.44],[0.82,0.44],[0.30,0.78],[0.52,0.22]] }
};

/* 单次移动触发连消（Cascade >= 2）合击：
   - 单鼠无法合击（需至少 2 只存活仓鼠参与）
   - 严格统计本次移动所有连消命中的列对应的存活仓鼠职业，按职业组合触发对应手势轨道与合击演出
   - 若单次移动触发 4 连消及以上，直接号召全队存活仓鼠共同参战（轻松触发五鼠合击） */
function triggerBigClearCombo(cascadeRounds, colScores, totalCells){
  if ((cascadeRounds | 0) < 2) return;
  var foes = aliveEnemies();
  if (!foes.length) return;
  var aliveAll = aliveUnits();
  if (aliveAll.length < 2) return; /* 单鼠无法合击 */
  var now = performance.now();
  /* 冷却保护：防止连续弹合击手忙脚乱；但 4 连消及以上超高连击可无视冷却直接引爆爽感 */
  if (cascadeRounds < 4 && R.comboCdUntil && now < R.comboCdUntil) return;
  R.comboBeams = R.comboBeams || [];

  var strikers = [];
  var leadUnit = null;
  var bestColScore = -1;
  var seen = {};
  for (var c0 = 0; c0 < 5; c0++){
    var sc0 = (colScores && colScores[c0]) ? colScores[c0] : 0;
    if (sc0 <= 0) continue;
    var uCol = colTargetUnit(c0);
    if (uCol && uCol.alive){
      if (sc0 > bestColScore){ bestColScore = sc0; leadUnit = uCol; }
      if (!seen[uCol.slot]){
        seen[uCol.slot] = true;
        strikers.push(uCol);
      }
    }
  }
  /* 4 连消及以上超强连锁：全队存活仓鼠共同响应参战 */
  if (cascadeRounds >= 4){
    strikers = aliveAll.slice(0, 5);
  }
  var n = Math.min(5, strikers.length);
  if (n < 2) return; /* 参与仓鼠不足 2 只，不触发合击 */
  /* 普通 2 连消需至少消 7 格或 3 只仓鼠参与才触发，避免最普通的 3+3 小连消频繁打断 */
  if (cascadeRounds === 2 && (totalCells | 0) > 0 && (totalCells | 0) < 7 && n < 3) return;

  /* 汇总参与仓鼠的总攻击基数（连消段数越高威力越强） */
  var cascadeBonus = 1 + Math.min(0.60, Math.max(0, cascadeRounds - 2) * 0.15);
  var teamPower = 0;
  var hpSum = 0, hpMaxSum = 0;
  var clsMap = { tank: [], blade: [], shot: [], hex: [], care: [] };
  for (var si = 0; si < strikers.length; si++){
    var su = strikers[si];
    var baseP = (su.act && su.act.dmg) ? su.act.dmg : (su.baseDmg || 8);
    teamPower += Math.round(baseP * colAtkFactor(su) * cascadeBonus);
    hpSum += su.hp || 0;
    hpMaxSum += su.hpMax || 1;
    clsMap[comboClsOf(su)].push(su);
  }
  var avgHpPct = hpMaxSum > 0 ? (hpSum / hpMaxSum) : 1;

  /* 挑选羁绊类型与出镜主角 */
  var recipe = '';
  var castUnits = strikers.slice();

  var has5Cls = clsMap.tank.length && clsMap.blade.length && clsMap.shot.length && clsMap.hex.length && clsMap.care.length;
  var dpsList = clsMap.blade.concat(clsMap.shot, clsMap.hex);

  if (n >= 5 && has5Cls){
    recipe = 'star5';
    castUnits = [clsMap.tank[0], clsMap.blade[0], clsMap.shot[0], clsMap.hex[0], clsMap.care[0]];
  } else if (n >= 5){
    recipe = 'allout';
    castUnits = strikers.slice(0, 5);
  } else if (n >= 3 && clsMap.tank.length && clsMap.care.length && dpsList.length){
    recipe = 'tri_holy';
    castUnits = [clsMap.tank[0], dpsList[0], clsMap.care[0]];
  } else if (n >= 3 && dpsList.length >= 3 && avgHpPct >= 0.55){
    recipe = 'meteor';
    castUnits = dpsList.slice(0, 4);
  } else if (n >= 3 && clsMap.tank.length && clsMap.hex.length && (clsMap.blade.length || clsMap.shot.length)){
    /* 盾+刃+法 / 盾+射+法 等 3 职攻防法组合：触发熔岩震地/火雨三鼠合击 */
    recipe = clsMap.blade.length ? 'lava_slam' : 'meteor';
    castUnits = [clsMap.tank[0], clsMap.hex[0], clsMap.blade[0] || clsMap.shot[0]];
  } else {
    var uA = (leadUnit && strikers.indexOf(leadUnit) >= 0) ? leadUnit : strikers[0];
    var uB = null;
    if (avgHpPct < 0.65 && clsMap.care.length){
      if (comboClsOf(uA) !== 'care') uB = clsMap.care[0];
    }
    if (!uB){
      for (var pi = 0; pi < strikers.length; pi++){
        if (strikers[pi] !== uA && comboClsOf(strikers[pi]) !== comboClsOf(uA)){ uB = strikers[pi]; break; }
      }
    }
    if (!uB){
      for (var pj = 0; pj < strikers.length; pj++){
        if (strikers[pj] !== uA){ uB = strikers[pj]; break; }
      }
    }
    castUnits = [uA, uB];
    var cA = comboClsOf(uA), cB = comboClsOf(uB);
    var pairHas = function(x, y){ return (cA === x && cB === y) || (cA === y && cB === x); };
    var isMelee = function(x){ return x === 'tank' || x === 'blade'; };

    if (cA === 'care' || cB === 'care'){
      recipe = 'holy_burst';
      castUnits = cA === 'care' ? [uA, uB] : [uB, uA];
    } else if (isMelee(cA) && isMelee(cB)){
      recipe = 'cross';
    } else if (pairHas('tank', 'shot')){
      recipe = 'shield_snipe';
      castUnits = cA === 'tank' ? [uA, uB] : [uB, uA];
    } else if (pairHas('tank', 'hex')){
      recipe = 'lava_slam';
      castUnits = cA === 'tank' ? [uA, uB] : [uB, uA];
    } else if (pairHas('blade', 'shot')){
      recipe = 'barrage_slash';
      castUnits = cA === 'blade' ? [uA, uB] : [uB, uA];
    } else if (pairHas('blade', 'hex')){
      recipe = 'flame_vortex';
      castUnits = cA === 'blade' ? [uA, uB] : [uB, uA];
    } else if (pairHas('shot', 'hex')){
      recipe = 'star_barrage';
      castUnits = cA === 'shot' ? [uA, uB] : [uB, uA];
    } else if (cA === 'hex' && cB === 'hex'){
      recipe = 'meteor';
    } else {
      recipe = 'barrage_slash';
    }
  }

  /* 若当前已有手势在划，且新合击人数不高于当前，则保留当前手势不打断玩家 */
  if (R.comboQte && now < R.comboQte.t0 + R.comboQte.dur && R.comboQte.n >= n) return;

  var gDef = COMBO_GESTURES[recipe] || COMBO_GESTURES.cross;
  var firstGuide = !isComboSeen(recipe);
  R.comboQte = {
    recipe: recipe,
    n: n,
    castUnits: castUnits,
    teamPower: teamPower,
    title: gDef.title,
    hint: gDef.hint,
    col: gDef.col,
    pts: gDef.pts,
    t0: now,
    dur: gDef.dur + 400 + ((R.mod && R.mod.gimmick === 'blackout') ? 1500 : 0) + (firstGuide ? 1500 : 0),
    step: 0,
    drawing: false,
    trail: [],
    firstGuide: firstGuide
  };
  sfx('tap');
  pushLog('合击就绪！限时划出「' + gDef.hint + '」触发 ' + gDef.title);
}

/* 玩家在限时内划完对应轨道后，真正执行合击演出与实战伤害 */
function executeComboRecipe(qte){
  if (!qte) return;
  markComboSeen(qte.recipe);
  var foes = aliveEnemies();
  if (!foes.length) return;
  var aliveAll = aliveUnits();
  if (aliveAll.length < 2) return;
  var now = performance.now();
  /* 成功打出合击后留出 6.5s 节奏缓冲，同时提升单次合击威力 ×1.20 保证爽感 */
  R.comboCdUntil = now + 6500;
  tryInterruptBossWeak(now);
  var recipe = qte.recipe;
  var castUnits = (qte.castUnits || []).filter(function(u){ return u && u.alive; });
  if (castUnits.length < 2) castUnits = aliveAll.slice(0, Math.min(5, qte.n || 2));
  for (var si = 0; si < castUnits.length; si++) castUnits[si].animStrike = now;
  var teamPower = Math.round((qte.teamPower || 24) * 1.20);
  if (R.mod && R.mod.gimmick === 'blackout') teamPower = Math.round(teamPower * 1.35);
  var sortedFoes = foes.slice().sort(function(a, b){ return a.hp - b.hp; });

  if (recipe === 'cross'){
    var tgtsC = sortedFoes.slice(0, 2);
    var dmgC = Math.max(12, Math.round(teamPower * 0.78));
    R.comboScene = { kind: 'cross', t0: now, dur: 580, units: castUnits.slice(0, 2) };
    for (var ic = 0; ic < castUnits.length; ic++){
      shieldGive(castUnits[ic], 14);
      spawnFx('shield', stageXOf(castUnits[ic], false), stageYOf(castUnits[ic], false), { delay: 170 + ic * 50, scale: 0.66 });
    }
    for (var jc = 0; jc < tgtsC.length; jc++){
      var ftC = tgtsC[jc];
      spawnFx('slash', stageXOf(ftC, true), stageYOf(ftC, true) - 8, { delay: 150 + jc * 60, scale: 0.74 });
      spawnFx('crit', stageXOf(ftC, true), stageYOf(ftC, true) - 12, { delay: 210 + jc * 60, scale: 0.56 });
      hurtFoe(ftC, dmgC, true, castUnits[0], 'phys');
    }
    R.comboBanner = { text: '十字裂空斩', sub: '破甲 · +14盾', color: '#ffbe55', t0: now, dur: 1080 };
    juice('crit'); sfx('combo', { round: 2 });
    pushLog('近战合击·十字裂空斩！破甲重创 ' + tgtsC.length + ' 敌');

  } else if (recipe === 'shield_snipe'){
    var dmgSS = Math.max(12, Math.round(teamPower * 0.72));
    R.comboScene = { kind: 'shield_snipe', t0: now, dur: 620, units: castUnits.slice(0, 2) };
    for (var is = 0; is < aliveAll.length; is++){
      shieldGive(aliveAll[is], 16);
      spawnFx('shield', stageXOf(aliveAll[is], false), stageYOf(aliveAll[is], false), { delay: 110 + is * 35, scale: 0.64 });
    }
    for (var js = 0; js < sortedFoes.length; js++){
      var ftS = sortedFoes[js];
      spawnFx('crit', stageXOf(ftS, true), stageYOf(ftS, true) - 8, { delay: 220 + js * 45, scale: 0.62 });
      hurtFoe(ftS, dmgSS, true, castUnits[1] || castUnits[0], 'phys');
    }
    R.comboBanner = { text: '盾墙狙击', sub: '全队+16盾 · 贯穿', color: '#7de0ff', t0: now, dur: 1100 };
    juice('crit'); sfx('combo', { round: 2 });
    pushLog('盾射合击·盾墙狙击！全队加盾并穿透狙杀');

  } else if (recipe === 'lava_slam'){
    var dmgLS = Math.max(13, Math.round(teamPower * 0.66));
    R.comboScene = { kind: 'lava_slam', t0: now, dur: 640, units: castUnits.slice(0, 2) };
    for (var jl = 0; jl < sortedFoes.length; jl++){
      var ftL = sortedFoes[jl];
      ftL.slowPct = Math.max(ftL.slowPct || 0, 0.28);
      ftL.slowUntil = Math.max(ftL.slowUntil || 0, now + 2000);
      ftL.x = clamp(ftL.x + 14, floorRect().left + 12, floorRect().right - 12);
      if (typeof applySkillBurn === 'function') applySkillBurn(ftL, 5, 3200, now);
      spawnFx('slam', stageXOf(ftL, true), stageYOf(ftL, true) + 4, { delay: 200 + jl * 50, scale: 0.54 });
      spawnFx('boom', stageXOf(ftL, true), stageYOf(ftL, true) - 8, { delay: 250 + jl * 50, scale: 0.62 });
      hurtFoe(ftL, dmgLS, false, castUnits[0], 'mag');
    }
    R.comboBanner = { text: '熔岩震地', sub: '灼烧 · 震退减速', color: '#ff8a4c', t0: now, dur: 1100 };
    juice('hitBig'); sfx('combo', { round: 2 });
    pushLog('盾法合击·熔岩震地！全屏灼烧震退');

  } else if (recipe === 'barrage_slash'){
    var tgtsB = sortedFoes.slice(0, 3);
    var dmgB = Math.max(12, Math.round(teamPower * 0.74));
    R.comboScene = { kind: 'barrage_slash', t0: now, dur: 600, units: castUnits.slice(0, 2) };
    for (var jb = 0; jb < tgtsB.length; jb++){
      var ftB = tgtsB[jb];
      spawnFx('slash', stageXOf(ftB, true), stageYOf(ftB, true) - 8, { delay: 140 + jb * 65, scale: 0.70 });
      spawnFx('crit', stageXOf(ftB, true), stageYOf(ftB, true) - 14, { delay: 220 + jb * 65, scale: 0.56 });
      hurtFoe(ftB, dmgB, false, castUnits[0], 'phys');
    }
    R.comboBanner = { text: '弹幕追击斩', sub: '弹雨 · 疾风连斩', color: '#6ef2d6', t0: now, dur: 1080 };
    juice('crit'); sfx('combo', { round: 2 });
    pushLog('刃射合击·弹幕追击斩！疾风连斩 ' + tgtsB.length + ' 敌');

  } else if (recipe === 'flame_vortex'){
    var dmgFV = Math.max(13, Math.round(teamPower * 0.68));
    R.comboScene = { kind: 'flame_vortex', t0: now, dur: 640, units: castUnits.slice(0, 2) };
    for (var af = 0; af < aliveAll.length; af++){
      aliveAll[af].colAtkMul = Math.max(aliveAll[af].colAtkMul || 1, 1.30);
      aliveAll[af].colAtkUntil = Math.max(aliveAll[af].colAtkUntil || 0, now + 4000);
    }
    for (var jf = 0; jf < sortedFoes.length; jf++){
      var ftF = sortedFoes[jf];
      if (typeof applySkillBurn === 'function') applySkillBurn(ftF, 4, 3000, now);
      spawnFx('cleave', stageXOf(ftF, true), stageYOf(ftF, true) - 6, { delay: 150 + jf * 55, scale: 0.68 });
      hurtFoe(ftF, dmgFV, false, castUnits[0], 'mag');
    }
    R.comboBanner = { text: '炎刃龙卷', sub: '灼烧 · 全队攻+30%', color: '#ff7043', t0: now, dur: 1100 };
    juice('crit'); sfx('combo', { round: 2 });
    pushLog('刃法合击·炎刃龙卷！烈焰横扫全队攻+30%');

  } else if (recipe === 'star_barrage'){
    var dmgSB = Math.max(13, Math.round(teamPower * 0.70));
    R.comboScene = { kind: 'star_barrage', t0: now, dur: 660, units: castUnits.slice(0, 2) };
    for (var jsb = 0; jsb < sortedFoes.length; jsb++){
      var ftSB = sortedFoes[jsb];
      spawnFx('boom', stageXOf(ftSB, true), stageYOf(ftSB, true) - 8, { delay: 180 + jsb * 55, scale: 0.64 });
      spawnFx('zap', stageXOf(ftSB, true), stageYOf(ftSB, true) - 10, { delay: 230 + jsb * 55, scale: 0.58 });
      hurtFoe(ftSB, dmgSB, false, castUnits[1] || castUnits[0], 'mag');
    }
    R.comboBanner = { text: '星火陨弹', sub: '全屏星弹轰炸', color: '#c48aff', t0: now, dur: 1100 };
    juice('crit'); sfx('combo', { round: 2 });
    pushLog('射法合击·星火陨弹！裂隙流星弹轰炸全场');

  } else if (recipe === 'holy_burst'){
    var dmgHB = Math.max(10, Math.round(teamPower * 0.58));
    R.comboScene = { kind: 'holy_burst', t0: now, dur: 640, units: castUnits.slice(0, 2) };
    for (var ah = 0; ah < aliveAll.length; ah++){
      var auh = aliveAll[ah];
      var healH = Math.max(10, Math.round(auh.hpMax * 0.16));
      auh.hp = Math.min(auh.hpMax, auh.hp + healH);
      shieldGive(auh, 12);
      spawnFx('blessing', stageXOf(auh, false), stageYOf(auh, false), { delay: 100 + ah * 40, scale: 0.66 });
    }
    for (var jh = 0; jh < sortedFoes.length; jh++){
      var ftH = sortedFoes[jh];
      spawnFx('crit', stageXOf(ftH, true), stageYOf(ftH, true) - 8, { delay: 200 + jh * 50, scale: 0.56 });
      hurtFoe(ftH, dmgHB, true, castUnits[1] || castUnits[0], 'mag');
    }
    R.comboBanner = { text: '圣光加护', sub: '回血+12盾 · 净化', color: '#74f2a8', t0: now, dur: 1120 };
    juice('hitBig'); sfx('combo', { round: 2 });
    pushLog('圣光合击·圣光加护！全队回复并净化敌阵');

  } else if (recipe === 'tri_holy'){
    var dmgTH = Math.max(13, Math.round(teamPower * 0.62));
    R.comboScene = { kind: 'tri_holy', t0: now, dur: 660, units: castUnits.slice(0, 3) };
    for (var at = 0; at < aliveAll.length; at++){
      var aut = aliveAll[at];
      aut.hp = Math.min(aut.hpMax, aut.hp + Math.max(8, Math.round(aut.hpMax * 0.12)));
      shieldGive(aut, 15);
      skillEngGive(aut, 18);
      spawnFx('blessing', stageXOf(aut, false), stageYOf(aut, false), { delay: 90 + at * 35, scale: 0.62 });
    }
    for (var jt = 0; jt < sortedFoes.length; jt++){
      var ftT = sortedFoes[jt];
      spawnFx('zap', stageXOf(ftT, true), stageYOf(ftT, true) - 8, { delay: 160 + jt * 55, scale: 0.66 });
      hurtFoe(ftT, dmgTH, false, castUnits[1] || castUnits[0], 'mag');
    }
    R.comboBanner = { text: '圣盾三角阵', sub: '回血 +15盾 +18技', color: '#ffd466', t0: now, dur: 1150 };
    juice('crit'); sfx('combo', { round: 3 });
    pushLog('铁三角合击·圣盾三角阵！攻防奶全能爆发');

  } else if (recipe === 'meteor'){
    var dmgM = Math.max(14, Math.round(teamPower * 0.62));
    R.comboScene = { kind: 'meteor', t0: now, dur: 680, units: castUnits.slice(0, 4) };
    for (var am = 0; am < aliveAll.length; am++){
      aliveAll[am].colAtkMul = Math.max(aliveAll[am].colAtkMul || 1, 1.25);
      aliveAll[am].colAtkUntil = Math.max(aliveAll[am].colAtkUntil || 0, now + 4000);
    }
    for (var jm = 0; jm < sortedFoes.length; jm++){
      var ftM = sortedFoes[jm];
      ftM.slowPct = Math.max(ftM.slowPct || 0, 0.28);
      ftM.slowUntil = Math.max(ftM.slowUntil || 0, now + 2200);
      ftM.x = clamp(ftM.x + 12, floorRect().left + 12, floorRect().right - 12);
      spawnFx('slam', stageXOf(ftM, true), stageYOf(ftM, true) + 4, { delay: 140 + jm * 60, scale: 0.50 });
      spawnFx('boom', stageXOf(ftM, true), stageYOf(ftM, true) - 8, { delay: 200 + jm * 60, scale: 0.64 });
      hurtFoe(ftM, dmgM, false, castUnits[0], 'phys');
    }
    R.ultAnim = { t0: now, dur: 480, col: '#ff944d', soft: true };
    R.comboBanner = { text: '乱舞火雨阵', sub: '流星清场 · 攻+25%', color: '#ffae5c', t0: now, dur: 1150 };
    juice('crit'); sfx('combo', { round: 3 });
    pushLog('输出团合击·乱舞火雨阵！天降流星轰炸全场');

  } else if (recipe === 'allout'){
    var dmgA = Math.max(16, Math.round(teamPower * 0.65));
    R.comboScene = { kind: 'allout', t0: now, dur: 760, units: castUnits.slice(0, 5) };
    for (var aa = 0; aa < aliveAll.length; aa++){
      shieldGive(aliveAll[aa], 14);
      aliveAll[aa].colAtkMul = Math.max(aliveAll[aa].colAtkMul || 1, 1.25);
      aliveAll[aa].colAtkUntil = Math.max(aliveAll[aa].colAtkUntil || 0, now + 4200);
    }
    for (var ja = 0; ja < sortedFoes.length; ja++){
      var ftA = sortedFoes[ja];
      spawnFx('cleave', stageXOf(ftA, true), stageYOf(ftA, true) - 8, { delay: 140 + ja * 55, scale: 0.70 });
      spawnFx('boom', stageXOf(ftA, true), stageYOf(ftA, true) - 6, { delay: 210 + ja * 55, scale: 0.68 });
      hurtFoe(ftA, dmgA, false, castUnits[0], 'phys');
    }
    R.ultAnim = { t0: now, dur: 600, col: '#ffbe55', soft: true };
    R.frenzyUntil = Math.max(R.frenzyUntil || 0, now + 4000);
    R.comboBanner = { text: '全军总攻', sub: '五鼠齐射 · 全队狂热', color: '#ffd466', t0: now, dur: 1200 };
    juice('crit'); sfx('combo', { round: 3 });
    pushLog('满编合击·全军总攻！五鼠齐射全队狂热');

  } else {
    var dmg5 = Math.max(20, Math.round(teamPower * 0.74));
    R.comboScene = { kind: 'star5', t0: now, dur: 840, units: castUnits.slice(0, 5) };
    for (var a5 = 0; a5 < aliveAll.length; a5++){
      var au5 = aliveAll[a5];
      var heal5 = Math.max(10, Math.round(au5.hpMax * 0.18));
      au5.hp = Math.min(au5.hpMax, au5.hp + heal5);
      shieldGive(au5, 22);
      skillEngGive(au5, 20);
      spawnFx('blessing', stageXOf(au5, false), stageYOf(au5, false), { delay: 110 + a5 * 35, scale: 0.68 });
    }
    for (var j5 = 0; j5 < sortedFoes.length; j5++){
      var ft5 = sortedFoes[j5];
      var fx5 = stageXOf(ft5, true), fy5 = stageYOf(ft5, true);
      spawnFx('cleave', fx5, fy5 - 8, { delay: 140 + j5 * 60, scale: 0.74 });
      spawnFx('boom', fx5, fy5 - 6, { delay: 210 + j5 * 60, scale: 0.76 });
      spawnFx('zap', fx5, fy5 - 10, { delay: 260 + j5 * 60, scale: 0.68 });
      hurtFoe(ft5, dmg5, true, castUnits[0], 'phys');
    }
    R.ultAnim = { t0: now, dur: 720, col: '#ffd466', soft: false };
    R.frenzyUntil = Math.max(R.frenzyUntil || 0, now + 4800);
    R.comboBanner = { text: '五色五芒星', sub: '全屏破甲 · 回血满盾', color: '#ffe680', t0: now, dur: 1280 };
    juice('crit'); sfx('combo', { round: 3 });
    pushLog('五职齐聚·五色五芒星！终极奥义全屏毁灭');
  }
}

var _rpgCommitClear = commitClear;
commitClear = function(cells, round, log, rec, label){
  var i, k, r0, c0, t;
  var cnt = { energy: 0, armor: 0, parts: 0 };
  var colCnt = [
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 },
    { energy: 0, armor: 0, parts: 0 }
  ];
  var starCells = [];
  for (i = 0; i < cells.length; i++){
    k = cells[i].split(',');
    r0 = +k[0]; c0 = +k[1];
    t = S.board[r0][c0];
    var cc = (c0 >= 0 && c0 < 5) ? colCnt[c0] : null;
    if (t === 0){ cnt.energy++; if (cc) cc.energy++; starCells.push([r0, c0, 0]); }
    else if (t === 1){ cnt.armor++; if (cc) cc.armor++; starCells.push([r0, c0, 1]); }
    else if (t === 2){ cnt.parts++; if (cc) cc.parts++; starCells.push([r0, c0, 2]); }
  }
  var gain = _rpgCommitClear.apply(null, arguments);
  var inTool = R.inTool !== null && R.inTool !== undefined;
  if (gain > 0 && !inTool && (cnt.energy + cnt.armor + cnt.parts) > 0){
    var r = Math.max(1, round || 1);
    var mult = ((CFG.cascade[r - 1] !== undefined ? CFG.cascade[r - 1] : CFG.cascade[CFG.cascade.length - 1])
             + (R.cascadeBonus || 0)) * multYield();
    var nowEvt = performance.now();
    if (R.battleEvt && nowEvt < R.battleEvt.t0 + R.battleEvt.dur){
      if (R.battleEvt.kind === 'oven'){
        mult *= 1.6;
      } else if (R.battleEvt.kind === 'rush_order'){
        var addWant = R.battleEvt.want === 0 ? cnt.energy : (R.battleEvt.want === 1 ? cnt.armor : cnt.parts);
        if (addWant > 0){
          R.battleEvt.cur += addWant;
          if (R.battleEvt.cur >= R.battleEvt.target) completeBattleEvent();
        }
      } else if (R.battleEvt.kind === 'airdrop'){
        R.battleEvt.cur += (cnt.energy + cnt.armor + cnt.parts);
        if (r >= 2 || R.battleEvt.cur >= R.battleEvt.target) completeBattleEvent();
      }
    }
    /* 第 5 关「质检聚光灯」：聚光列消除产出翻倍 */
    if (R.mod && R.mod.gimmick === 'spotlight' && typeof R.spotCol === 'number'){
      var sc = colCnt[R.spotCol];
      if (sc && (sc.energy + sc.armor + sc.parts) > 0){
        cnt.energy += sc.energy; cnt.armor += sc.armor; cnt.parts += sc.parts;
        sc.energy *= 2; sc.armor *= 2; sc.parts *= 2;
        if (L && L.cs) floatText('聚光 ×2!', L.boardX + (R.spotCol + 0.5) * L.cs, L.boardY + 12, '#7de0ff', true);
      }
    }
    addYield(cnt, mult, colCnt);
    /* 第 3 关「金饼干特供」：消除红色饼干额外为对应列仓鼠注入技力与厚盾 */
    if (R.mod && R.mod.gimmick === 'gold_cookie' && cnt.armor > 0){
      for (var gc = 0; gc < 5; gc++){
        var gck = colCnt[gc] ? colCnt[gc].armor : 0;
        if (gck <= 0) continue;
        var gu = colTargetUnit(gc);
        var gTargets = gu ? [gu] : aliveUnits();
        if (!gTargets.length) continue;
        var gEng = Math.max(10, Math.round((18 * gck / 3) / gTargets.length));
        var gShd = Math.max(4, Math.round((6 * gck) / gTargets.length));
        for (var gi = 0; gi < gTargets.length; gi++){
          skillEngGive(gTargets[gi], gEng);
          shieldGive(gTargets[gi], gShd);
        }
      }
      if (L) floatText('金饼干 +技盾!', W * 0.5, L.boardY - 8, '#ffd466', false);
    }
    /* 章节关底 Boss 特色格结算：纸箱格（命中/邻格震碎反伤+3金）、冰冻格（破冰全队+12盾+10技） */
    if (R.bossCells && cells && cells.length){
      var dirsB = [[0,0],[1,0],[-1,0],[0,1],[0,-1]];
      for (var ciB = 0; ciB < cells.length; ciB++){
        var crB = cells[ciB][0], ccB = cells[ciB][1];
        var kSelf = crB + ',' + ccB;
        if (R.bossCells[kSelf] === 'ice'){
          delete R.bossCells[kSelf];
          var alI = aliveUnits();
          for (var aiI = 0; aiI < alI.length; aiI++) shieldGive(alI[aiI], 12);
          var cuI = colTargetUnit(ccB) || alI[0];
          if (cuI) skillEngGive(cuI, 10);
          if (L) floatText('破冰! 全队+12盾', L.boardX + (ccB + 0.5) * L.cs, L.boardY + (crB + 0.3) * L.cs, '#9cf0ff', true);
        }
        for (var diB = 0; diB < dirsB.length; diB++){
          var nrB = crB + dirsB[diB][0], ncB = ccB + dirsB[diB][1];
          var kAdj = nrB + ',' + ncB;
          if (R.bossCells[kAdj] === 'crate'){
            delete R.bossCells[kAdj];
            var bTgt = null;
            for (var fiB = 0; fiB < (R.enemies || []).length; fiB++){
              if (R.enemies[fiB] && R.enemies[fiB].alive && R.enemies[fiB].boss){ bTgt = R.enemies[fiB]; break; }
            }
            if (!bTgt) bTgt = (R.enemies || []).find(function(e){ return e && e.alive; });
            if (bTgt) hitEnemy(bTgt, 28, true);
            if (typeof addCoins === 'function') addCoins(3);
            if (L) floatText('破箱反伤 -28! +3金', L.boardX + (ncB + 0.5) * L.cs, L.boardY + (nrB + 0.3) * L.cs, '#ffd466', true);
          }
        }
      }
    }
    if (typeof spawnStarGuides === 'function' && starCells.length) spawnStarGuides(starCells);
    /* 累计本次移动的连消段数与各列消除量，在 trySwap 结束时统一判定合击 */
    if (R.moveCombo){
      R.moveCombo.rounds = Math.max(R.moveCombo.rounds, r);
      R.moveCombo.cells += cells.length;
      for (var mc = 0; mc < 5; mc++){
        var mcc = colCnt[mc];
        R.moveCombo.colScores[mc] += (mcc.energy + mcc.armor + mcc.parts);
      }
    }
    /* 连消（Cascade >= 2）触发狂热加速（全队攻速 +45%） */
    if (r >= 2){
      var nowF = performance.now();
      var durF = Math.min(5500, 3600 + (r - 2) * 800);
      var wasFrenzy = R.frenzyUntil && nowF < R.frenzyUntil;
      R.frenzyUntil = Math.max(R.frenzyUntil || 0, nowF + durF);
      R.frenzyLv = Math.max(R.frenzyLv || 0, r);
      if (!wasFrenzy){
        floatText('狂热加速! 攻速+45%', W * 0.5, L.giftY + 72, '#ffd466', false);
        pushLog(r + '连消！触发全队狂热加速');
      }
    }
    multBump(r);
  }
  return gain;
};

function addYield(cnt, mult, colCnt){
  var ym = (R.mod && R.mod.yieldMul) || {};
  var ye = ym.energy === undefined ? 1 : ym.energy;
  var ya = ym.armor === undefined ? 1 : ym.armor;
  var yp = ym.parts === undefined ? 1 : ym.parts;
  R.pending.energy += cnt.energy * CFG_YIELD.energy * mult * ye;
  R.pending.armor  += cnt.armor  * CFG_YIELD.armor  * mult * ya;
  R.pending.parts  += cnt.parts  * CFG_YIELD.parts  * mult * yp;
  if (colCnt){
    var pc = ensurePendingCol();
    for (var c = 0; c < 5; c++){
      var cc = colCnt[c];
      if (!cc) continue;
      pc[c].energy += cc.energy * CFG_YIELD.energy * mult * ye;
      pc[c].armor  += cc.armor  * CFG_YIELD.armor  * mult * ya;
      pc[c].parts  += cc.parts  * CFG_YIELD.parts  * mult * yp;
    }
  }
  R.cellsThisTurn = (R.cellsThisTurn || 0) + cnt.energy + cnt.armor + cnt.parts;
  R.lastYield = { energy: cnt.energy, armor: cnt.armor, parts: cnt.parts, mult: mult };
}

/* ---------- 10. 分配：护甲进公共盾；零件/能量按"线权重 + 进度"灌私有槽 ----------
   5 人版：原来是"2 人轮转"，人一多就会有人永远轮不到。
   现在每步按 (已充能比例 / 线权重) 升序排，先灌进度最低的；
   权重照 GDD §7：肉盾 1.0 / 近战 0.8 / 远程 1.0 / 魔法 1.2 / 增益 1.0。 */
var EAT_WEIGHT = { tank: 1.0, blade: 0.8, shot: 1.0, hex: 1.2, care: 1.0 };
function eatersOf(res){
  var out = [];
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (u && u.alive && u.eats === res) out.push(u);
  }
  out.sort(function(a, b){
    var wa = EAT_WEIGHT[a.cls] || 1, wb = EAT_WEIGHT[b.cls] || 1;
    var ra = (a.charge || 0) / Math.max(1, a.need || 1) / wa;
    var rb = (b.charge || 0) / Math.max(1, b.need || 1) / wb;
    if (ra !== rb) return ra - rb;
    return (a.slot || 0) - (b.slot || 0);
  });
  return out;
}

/* 饼干 → 个人护盾：绑定了某只就全给它，否则全队平均分 */
function shieldGive(u, amount){
  if (!u || !u.alive) return 0;
  var room = Math.max(0, (u.shieldMax || 0) - (u.shield || 0));
  if (room <= 0.01) return 0;
  var put = Math.min(room, amount);
  u.shield = (u.shield || 0) + put;
  return put;
}
function distributeArmor(amount){
  if (amount <= 0) return;
  var left = amount;
  if (R.feed && R.feed.armor >= 0){
    var bu = R.units[R.feed.armor];
    if (bu && bu.alive) left -= shieldGive(bu, left);
  }
  for (var pass = 0; pass < 4 && left > 0.01; pass++){
    var list = [];
    for (var i = 0; i < R.units.length; i++){
      var u = R.units[i];
      if (u && u.alive && (u.shield || 0) < (u.shieldMax || 0) - 0.01) list.push(u);
    }
    if (!list.length) break;
    var share = left / list.length, moved = 0;
    for (var k = 0; k < list.length && left > 0.01; k++){
      var give = Math.min(share, left);
      var put2 = shieldGive(list[k], give);
      left -= put2; moved += put2;
    }
    if (moved <= 0.001) break;
  }
}

/* 花生 → 技能能量：绑定了某只就全给它，否则全队平均 */
function skillEngGive(u, amount){
  if (!u || !u.alive) return 0;
  var room = Math.max(0, 100 - (u.skillEng || 0));
  if (room <= 0.01) return 0;
  var put = Math.min(room, amount);
  u.skillEng = (u.skillEng || 0) + put;
  return put;
}
function distributeSkillEnergy(amount){
  if (amount <= 0) return;
  var left = amount;
  if (R.feed && R.feed.energy >= 0){
    var bu = R.units[R.feed.energy];
    if (bu && bu.alive) left -= skillEngGive(bu, left);
  }
  for (var pass = 0; pass < 3 && left > 0.01; pass++){
    var list = [];
    for (var i = 0; i < R.units.length; i++){
      var u = R.units[i];
      if (u && u.alive && (u.skillEng || 0) < 99.99 && unitSkills(u).length) list.push(u);
    }
    if (!list.length) break;
    var share = left / list.length, moved = 0;
    for (var k = 0; k < list.length && left > 0.01; k++){
      var give = Math.min(share, left);
      var put2 = skillEngGive(list[k], give);
      left -= put2; moved += put2;
    }
    if (moved <= 0.001) break;
  }
}

function distributeResource(res, amount){
  if (amount <= 0) return;
  /* 绑定优先：这一色绑了某只鼠，就先把它灌满 */
  if (R.feed && R.feed[res] >= 0){
    var bu = R.units[R.feed[res]];
    if (bu && bu.alive && bu.need > 0){
      var room = Math.max(0, bu.need - bu.charge);
      if (room > 0.01){
        var give0 = Math.min(room, amount);
        bu.charge += give0;
        amount -= give0;
        if (bu.charge >= bu.need - 0.001){ bu.charge = bu.need; bu.ready = true; }
      }
    }
    if (amount <= 0.01) return;
  }
  var eaters = eatersOf(res);
  var bank = res === 'parts' ? 'parts' : 'energy';
  if (!eaters.length){
    R[bank] = clamp(R[bank] + amount, 0, res === 'parts' ? R.partsMax : R.energyMax);
    return;
  }
  /* 按优先级依次灌满，剩下的进公共池 */
  for (var i = 0; i < eaters.length && amount > 0.01; i++){
    var u = eaters[i];
    var need = u.need - u.charge;
    if (need <= 0) continue;
    var give = Math.min(need, amount);
    u.charge += give;
    amount -= give;
    if (u.charge >= u.need - 0.001){ u.charge = u.need; u.ready = true; }
  }
  R.cursor[res] = (R.cursor[res] || 0) + 1;
  if (amount > 0.01) R[bank] = clamp(R[bank] + amount, 0, res === 'parts' ? R.partsMax : R.energyMax);
}

/* ---------- 11. 我方行动 ---------- */
function aliveEnemies(){
  var out = [];
  for (var i = 0; i < R.enemies.length; i++) if (R.enemies[i].alive) out.push(R.enemies[i]);
  return out;
}

function focusedEnemy(){
  if (!R.focusFoe || !R.focusFoe.alive || !R.enemies || R.enemies.indexOf(R.focusFoe) < 0){
    R.focusFoe = null;
    return null;
  }
  return R.focusFoe;
}

function weakestEnemy(){
  var ff = focusedEnemy();
  if (ff) return ff;
  var list = aliveEnemies(), best = null;
  for (var i = 0; i < list.length; i++) if (!best || list[i].hp < best.hp) best = list[i];
  return best;
}

/* ---------- 倍率滚雪球（B） ----------
   · 每打出一段连锁就涨：+0.10 × 连锁层数（上限 ×4）
   · 敌人打穿护甲、真的掉血 → 衰减 25%（不清零，避免一崩到底）
   · 每波开始归 1（波间可以花钱锁一半带进下一波）
   倍率作用于伤害 100%，作用于资源产出只有 50%（免得棋盘被喂爆）。 */
var MULT_CAP = 3.2;
var MULT_DECAY = 0.75;
var MULT_PER_CHAIN = 0.08;
var MULT_RES_RATIO = 0.5;

function multNow(){ return (R.mult === undefined || R.mult === null) ? 1 : R.mult; }

function multBump(chainLevel){
  var before = multNow();
  var add = MULT_PER_CHAIN * Math.max(1, chainLevel || 1);
  R.mult = Math.min(MULT_CAP, before + add);
  if (R.mult > before) R.multPop = performance.now() + 260;
  return R.mult;
}

function multBreak(){
  var before = multNow();
  if (before <= 1) return;
  R.mult = Math.max(1, before * MULT_DECAY);
  R.multHurt = performance.now() + 420;
  if (before - R.mult > 0.15) floatText('倍率 −', W / 2, floorRect().top + 52, C.bad);
}

function multYield(){ return 1 + (multNow() - 1) * MULT_RES_RATIO; }

/* ---------- 天赋（P0） ----------
   一只仓鼠最多 3 条天赋，每条 1–3 级；数值全部来自 game.json 的 rules.talents。
   设计约束：不参与乘区叠加（减伤加法、穿甲按比例无视护甲）。 */
var TALENT_DEF = (RULES && RULES.talents) ? RULES.talents : {};

function talentOf(u, id){
  if (!u || !u.talents) return 0;
  for (var i = 0; i < u.talents.length; i++){
    if (u.talents[i] && u.talents[i].id === id) return u.talents[i].lv || 1;
  }
  return 0;
}

/* 取某条天赋在当前等级的数值对象 */
function talentData(u, id){
  var lv = talentOf(u, id);
  if (!lv) return null;
  var def = TALENT_DEF[id];
  if (!def || !def.levels) return null;
  return def.levels[Math.min(def.levels.length, lv) - 1];
}

/* 该单位自己对某类效果的取值（供 combat 各点调用） */
function talentSum(u, id, field){
  var d = talentData(u, id);
  return (d && typeof d[field] === 'number') ? d[field] : 0;
}

/* ---------- 属性层（S1）：物攻 / 法强 / 物抗 / 魔抗 ----------
   物理：先扣护甲（我方）或先破箱（敌方），再按物抗减伤
   魔法：绕过护甲与箱子，按魔抗减伤 */
function statCfg(line){
  var t = (RULES && RULES.ratStats) || {};
  return t[line] || t.none || { magMul: 0.8, resP: 0, resM: 0 };
}

/* 我方单位：法强 = 基础伤害 × 职业法强倍率 */
function unitMag(u){
  if (!u) return 0;
  var line = (u.line || (u.rat && u.rat.line) || 'none');
  return Math.max(1, Math.round((u.baseDmg || 0) * statCfg(line).magMul));
}

/* 我方抗性（物理 / 魔法） */
function unitRes(u, kind){
  var cfg = statCfg((u && u.line) || 'none');
  return kind === 'mag' ? (cfg.resM || 0) : (cfg.resP || 0);
}

/* 敌方抗性 */
function foeRes(foe, kind){
  var tbl = (RULES && RULES.foeRes) || {};
  var r = tbl[(foe && foe.type) || 'crate'] || {};
  var base = kind === 'mag' ? (r.resM || 0) : (r.resP || 0);
  if (foe && foe.resPDelta && kind !== 'mag') base += foe.resPDelta;
  return Math.max(-0.5, Math.min(0.9, base));
}

function hurtFoe(foe, dmg, pierce, attacker, kind){
  if (!foe || !foe.alive) return;
  kind = kind || 'phys';
  /* 穿甲：按比例无视护甲；Ⅱ级起附带暴击 */
  if (attacker){
    var pi = talentSum(attacker, 'shot', 'pierce');
    if (pi > 0) pierce = pierce || (Math.random() < pi);
    var cr = talentSum(attacker, 'shot', 'crit')
           + ((attacker.critUntil && performance.now() < attacker.critUntil) ? (attacker.critPct || 0) : 0);
    if (cr > 0 && Math.random() < cr){
      dmg = dmg * 1.6;
      floatText('暴击!', stageXOf(foe, true), stageYOf(foe, true) - 16, C.amber, true);
    }
  }
  var left = Math.round(dmg * (R.buffDmgMul || 1) * multNow());
  var foeDr = talentSum(foe, 'tank', 'dr');
  if (foeDr > 0) left = Math.round(left * (1 - Math.min(0.6, foeDr)));
  /* 受击反馈：闪白 + 后坐（下面扣血后统一触发） */   // 波间补给 + 倍率（B）
  if (foe.box > 0 && !pierce && kind !== 'mag'){   // 纸箱：只挡物理；魔法直接穿过
    foe.box--;
    /* 破箱即「急躁」：出手间隔 −13% */
    foe.chargeMs = Math.round(foe.chargeMs * 0.87);
    foe.rage = 1;
    floatText('破箱', stageXOf(foe, true), stageYOf(foe, true), C.amber);
    juice('break');
    return;
  }
  /* 抗性减伤 */
  left = Math.max(1, Math.round(left * (1 - foeRes(foe, kind))));
  foe.hp -= left;
  R.dmgDealt += left;
  R.kindSeen = kind;
  applyEmber(attacker, foe, performance.now());
  foe.flash = performance.now() + 180;
  nudgeUnit(foe, 1);
  damageFloat(Math.round(left), stageXOf(foe, true), stageYOf(foe, true),
              kind === 'mag' ? 'mag' : (left >= 20 ? 'crit' : (pierce ? 'pierce' : 'hit')), left >= 10);
  juice(left >= 20 ? 'crit' : (left >= 10 ? 'hitBig' : 'hit'));
  if (foe.hp <= 0){
    foe.alive = false;
    R.kills++;
    pushLog(foe.name + ' 被击退');
    if (foe.goldRat && R.battleEvt && R.battleEvt.kind === 'golden_rat'){
      completeBattleEvent();
    }
    /* 第 4 关「鼠海狂潮」：击杀爆 +2 金币并对相邻敌鼠溅射 25% 血量伤害 */
    if (R.mod && R.mod.gimmick === 'swarm'){
      if (typeof addCoins === 'function'){
        addCoins(2);
        floatText('+2金', stageXOf(foe, true), stageYOf(foe, true) - 18, '#ffd466', false);
      }
      if (!R._inSwarmSplash){
        R._inSwarmSplash = true;
        try {
          var splashDmg = Math.max(4, Math.round((foe.hpMax || 20) * 0.25));
          var others = aliveEnemies().filter(function(o){ return o !== foe && o.alive; }).slice(0, 2);
          for (var si2 = 0; si2 < others.length; si2++){
            var ot = others[si2];
            spawnFx('fire_hit', stageXOf(ot, true), stageYOf(ot, true) - 6, { scale: 0.52 });
            floatText('溅射', stageXOf(ot, true), stageYOf(ot, true) - 16, '#ff944d', false);
            hurtFoe(ot, splashDmg, true, attacker, 'phys');
          }
        } finally {
          R._inSwarmSplash = false;
        }
      }
    }
    if (foe.type === 'blast' && !foe._blasted){
      foe.fuseLeftMs = 0;
      foe.fuseAt = 0;
      floatText('拆除引信!', stageXOf(foe, true), stageYOf(foe, true) - 22, '#7be098', true);
    }
    /* 稀有掉落（C）：boss 必掉，其它 10% */
    var dropChance = foe.boss ? 1 : 0.10;
    if (Math.random() < dropChance && typeof addCoins === 'function'){
      var gain = (foe.boss ? 40 : 25) * (foe.elite ? 2 : 1);
      addCoins(gain);
      floatText('掉落 +' + gain, stageXOf(foe, true), stageYOf(foe, true) - 12, C.amber, true);
      sfx('pick');
    }
    /* 嗜血：击杀回血（溢出转护盾，避免浪费） */
    if (attacker){
      var leech = talentSum(attacker, 'blade', 'heal');
      if (leech > 0 && attacker.alive){
        var healed2 = Math.min(attacker.hpMax - attacker.hp, leech);
        if (healed2 > 0){
          attacker.hp += healed2;
          floatText('+' + Math.round(healed2), stageXOf(attacker, false), stageYOf(attacker, false), '#8ee0a8');
        }
        var spill2 = leech - healed2;
        if (spill2 > 0) R.armor = clamp(R.armor + spill2, 0, R.armorMax);
      }
    }
    sfx('down');
    promoteFromQueue();
  }
}

function promoteFromQueue(){
  if (!R.queue.length) return;
  for (var i = 0; i < R.enemies.length; i++){
    if (!R.enemies[i].alive){
      var next = R.queue.shift();
      next.slot = i;
      R.enemies[i] = next;
      pushLog(next.name + ' 补位进场');
      return;
    }
  }
  if (R.enemies.length < (CHAPTER.onField || 2)){
    var extra = R.queue.shift();
    extra.slot = R.enemies.length;
    R.enemies.push(extra);
  }
}

function weakestAlly(){
  var best = null;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (u && u.alive && (!best || u.hp < best.hp)) best = u;
  }
  return best;
}

/* 一次出手：有强化弹（资源灌满过）就用 act 的强化值，否则用 baseDmg 的基础值。
   也就是说"没资源也能打，只是打得弱"——消除是加强，不是开关。 */
function unitStrike(u, empowered){
  if (!u || !u.alive) return;
  var now = performance.now();
  u.actFlash = now + 22
  u.animStrike = now;
  var act = u.act || null;
  var dmg = empowered && act ? act.dmg : (u.baseDmg || 0);
  if (dmg > 0 && (!act || act.kind !== 'heal')) dmg = Math.round(dmg * colAtkFactor(u));
  if (dmg <= 0) return;
  if (act && act.kind === 'heal'){
    var ally = weakestAlly();
    if (ally){
      var before = ally.hp;
      var overflowRate = talentSum(u, 'care', 'overflow');
      ally.hp = Math.min(ally.hpMax, ally.hp + dmg);
      var healed = ally.hp - before;
      if (healed > 0) floatText('+' + Math.round(healed), stageXOf(ally, false), stageYOf(ally, false), '#8ee0a8');
      /* 复苏：治疗溢出按比例转护盾 */
      if (overflowRate > 0){
        var spill = (dmg - healed) * overflowRate;
        if (spill > 0.5){
          R.armor = clamp(R.armor + spill, 0, R.armorMax);
          floatText('盾 +' + Math.round(spill), stageXOf(ally, false), stageYOf(ally, false) - 12, '#9fc6ff');
        }
      }
    }
    if (empowered && act.armor) R.armor = clamp(R.armor + act.armor, 0, R.armorMax);
  } else if (act && act.kind === 'aoe' && empowered){
    var list = aliveEnemies();
    var aoeKind = (u && u.line === 'hex') ? 'mag' : 'phys';
    var aoeDmg = (aoeKind === 'mag') ? Math.round(unitMag(u) * (dmg / Math.max(1, u.baseDmg || 1))) : dmg;
    for (var i = 0; i < list.length; i++) hurtFoe(list[i], aoeDmg, false, u, aoeKind);
  } else {
    var foe = weakestEnemy();
    /* 魔法系（hex）用强化弹时按魔法结算，伤害走"法强"换算；其余按物理 */
    var atkKind = (u && u.line === 'hex' && empowered) ? 'mag' : 'phys';
    var finalDmg = dmg;
    if (atkKind === 'mag'){
      finalDmg = Math.round(unitMag(u) * (dmg / Math.max(1, u.baseDmg || 1)));
    }
    if (foe){
      if (typeof rangeBandOf === 'function' && rangeBandOf(u) === 'melee'){
        var mx = Math.round((stageXOf(u, false) + stageXOf(foe, true)) * 0.5);
        var my = Math.round((stageYOf(u, false) + stageYOf(foe, true)) * 0.5);
        spawnFx('hit', mx, my, { scale: empowered ? 0.56 : 0.44, flip: false });
      }
      hurtFoe(foe, finalDmg, !!(act && act.pierce), u, atkKind);
    }
  }
  if (empowered) floatText('强化', stageXOf(u, false), stageYOf(u, false) - 14, C.amber);
  /* 治疗走专用音，攻击还是走消除/连击音（打得响就等于打中了） */
  if (act && act.kind === 'heal') sfx('heal');
  else sfx(empowered ? 'combo' : 'pop', { round: 1 });
}

/* 兼容旧调用点：按资源"行动"改成"点燃强化弹" */
function unitAct(u){
  if (!u || !u.alive) return;
  u.empowered = true;
}

/* 我方自动战斗：每个单位按自己的 atkMs 出手，与玩家消不消无关 */
/* ---------- 技能（S4：物理系先落地） ----------
   每只鼠的技能各自冷却；到点从"就绪列表"里挑一个（伤害优先、等级高优先）。
   一次只放一个；技能与普攻是两套独立计时。 */
function skillTable(){
  return (RULES.skills && RULES.skills.list) || {};
}
function skillsEnabled(){
  return !!(RULES.skills && RULES.skills.enable);
}
function unitSkills(u){
  if (!u) return [];
  if (!u.skills){
    var src = (u.rat && u.rat.skills) || [];
    u.skills = src.map(function(t){ return { id: t.id, lv: t.lv || 1, readyAt: 0 }; });
  }
  return u.skills;
}
function skillCfg(id){ return skillTable()[id] || null; }
function skillLvVal(arr, lv){ return arr ? (arr[Math.min(arr.length, Math.max(1, lv)) - 1] || arr[0]) : 0; }

/* 物理技能的目标挑选 */
/* 增益技能的目标：先自己，再按血量从低到高（范围随等级 1 / 2 / 5） */
function pickBuffTargets(u, n){
  var list = [];
  for (var i = 0; i < R.units.length; i++){
    var a = R.units[i];
    if (a && a.alive) list.push(a);
  }
  list.sort(function(a, b){
    if (a === u) return -1;
    if (b === u) return 1;
    return (a.hp / Math.max(1, a.hpMax)) - (b.hp / Math.max(1, b.hpMax));
  });
  return list.slice(0, Math.max(1, n));
}

/* 放增益技能 */
function castBuffSkill(u, sk, def, lv){
  var n = skillLvVal(def.targets, lv);
  var pct = skillLvVal(def.mul, lv);
  var now = performance.now();
  var targets = pickBuffTargets(u, n);
  if (!targets.length) return false;

  /* 特效：按增益类型给每个受增益队友播放专属 pixelfx（治疗/圣盾/疾风/祝福） */
  var buffFx = sk.id === 'tangfen' ? 'heal'
             : sk.id === 'huangyou' ? 'shield'
             : sk.id === 'jiaban' ? 'haste'
             : sk.id === 'xingyun' ? 'blessing' : 'heal';
  var buffScale = buffFx === 'blessing' ? 0.72 : (buffFx === 'haste' ? 0.78 : 0.85);
  for (var fi = 0; fi < targets.length; fi++){
    spawnFx(buffFx, stageXOf(targets[fi], false), stageYOf(targets[fi], false), {
      delay: fi * 60, scale: buffScale
    });
  }

  for (var i = 0; i < targets.length; i++){
    var t = targets[i];
    if (sk.id === 'huangyou'){
      /* 黄油护甲：直接为目标仓鼠叠加个体护盾 + 4 秒减伤 */
      var addSh = Math.max(12, Math.round((t.hpMax || 100) * pct * 1.4));
      shieldGive(t, addSh);
      t.armorUntil = now + 4000;
      t.armorPct = pct;
    } else if (sk.id === 'jiaban'){
      t.asUntil = now + 5000;
      t.asPct = pct;
    } else if (sk.id === 'xingyun'){
      t.critUntil = now + 5000;
      t.critPct = pct;
    } else if (sk.id === 'tangfen'){
      var heal = Math.round(t.hpMax * pct);
      var before = t.hp;
      t.hp = Math.min(t.hpMax, t.hp + heal);
      if (t.hp > before){
        floatText('+' + Math.round(t.hp - before), stageXOf(t, false), stageYOf(t, false), '#8ee0a8');
      }
      t.ember = null;
    }
  }

  skillFloat(sk.id, (def.name || sk.id) + '!', stageXOf(u, false), stageYOf(u, false) - 18, '#79c98a');
  var cx = stageXOf(u, false), cy = stageYOf(u, false);
  R.skillFx = R.skillFx || [];
  R.skillFx.push({ t0: now, x: cx, y: cy, dur: 420, col: '#79c98a' });
  sfx('heal');
  return true;
}

function pickSkillTargets(u, sk, n){
  var foes = aliveEnemies();
  if (!foes.length) return [];
  var me = { x: unitX(u), y: unitY(u) };
  var scored = foes.map(function(f){
    var dx = unitX(f) - me.x, dy = unitY(f) - me.y;
    return { f: f, d: Math.sqrt(dx * dx + dy * dy), dy: Math.abs(dy), hp: f.hp };
  });
  if (sk === 'duantou'){
    scored.sort(function(a, b){ return a.hp - b.hp; });        /* 打血最少的 */
  } else if (sk === 'chuanjia'){
    scored.sort(function(a, b){ return a.dy - b.dy || a.d - b.d; }); /* 一条线：纵向最接近 */
  } else {
    scored.sort(function(a, b){ return a.d - b.d; });          /* 最近的 */
  }
  var want = Math.max(1, n);
  var ff = focusedEnemy();
  if (ff){
    var out = [ff];
    for (var fi = 0; fi < scored.length && out.length < want; fi++){
      if (scored[fi].f !== ff) out.push(scored[fi].f);
    }
    return out;
  }
  return scored.slice(0, want).map(function(o){ return o.f; });
}

/* 放技能 */
/* ---------- pixelfx 特效播放（atlas 由构建注入到 window.FX_ART / FX_META） ---------- */
var FX_IMG = {};
function fxMeta(id){ return (window.FX_META || {})[id] || null; }
function fxAtlas(id){
  var m = fxMeta(id);
  if (!m) return null;
  var e = FX_IMG[id];
  if (!e){
    var src = (window.FX_ART || {})[id];
    if (!src) return null;
    e = new Image(); e.__ready = false;
    e.onload = function(){ e.__ready = true; };
    e.src = src;
    FX_IMG[id] = e;
  }
  return (e.__ready || (e.complete && (e.naturalWidth > 0 || e.width > 0))) ? e : null;
}
/* 启动时预加载全部战斗与合击特效图集（避免微信真机首次触发 580ms 合击时异步加载来不及显示） */
function preloadAllFx(){
  var map = window.FX_ART || {};
  for (var k in map){
    if (Object.prototype.hasOwnProperty.call(map, k)) fxAtlas(k);
  }
}
preloadAllFx();
/* 播放一个特效：x,y 是枢轴落点；给了 to 就做"从施法者飞到目标"的位移 */
function spawnFx(id, x, y, opt){
  if (!window.FX_ART || !window.FX_ART[id]) return;
  R.fx = R.fx || [];
  var o = opt || {};
  R.fx.push({ id: id, x: x, y: y, t0: performance.now() + (o.delay || 0),
              toX: o.toX, toY: o.toY, moveMs: o.moveMs || 0, flip: !!o.flip, scale: o.scale || 1 });
  if (R.fx.length > 20) R.fx.shift();
}
window.__spawnFx = spawnFx;   /* 调试钩子 */
function drawFeedOverlay(){
  /* 已改为"5列直连5只仓鼠"，不再需要跨屏拖动指示层 */
}

function drawFxLayer(now){
  if (!R.fx || !R.fx.length) return;
  for (var i = R.fx.length - 1; i >= 0; i--){
    var f = R.fx[i];
    var m = fxMeta(f.id);
    if (!m){ R.fx.splice(i, 1); continue; }
    var age = now - f.t0;
    if (age < 0) continue;
    var durMs = m.frames / m.fps * 1000;
    var lifeMs = Math.max(durMs, f.moveMs || 0);
    if (age > lifeMs){ R.fx.splice(i, 1); continue; }
    var img = fxAtlas(f.id);
    if (!img) continue;
    var fi = Math.floor(age / 1000 * m.fps);
    if (fi >= m.frames) fi = m.frames - 1;
    var px = f.x, py = f.y;
    if (f.toX !== undefined && f.moveMs){
      var k = Math.min(1, age / f.moveMs);
      px = f.x + (f.toX - f.x) * k;
      py = f.y + (f.toY - f.y) * k;
    }
    var fw = m.frameSize[0], fh = m.frameSize[1];
    var sx = (fi % m.cols) * fw, sy = Math.floor(fi / m.cols) * fh;
    var sc = f.scale || 1;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    if (f.flip){
      ctx.translate(px, py); ctx.scale(-1, 1);
      ctx.drawImage(img, sx, sy, fw, fh, -m.pivot[0] * sc, -m.pivot[1] * sc, fw * sc, fh * sc);
    } else {
      ctx.drawImage(img, sx, sy, fw, fh, px - m.pivot[0] * sc, py - m.pivot[1] * sc, fw * sc, fh * sc);
    }
    ctx.restore();
  }
}

function castSkill(u, sk){
  var def = skillCfg(sk.id);
  if (!def) return false;
  var lv0 = Math.max(1, Math.min(3, sk.lv || 1));
  if (def.kind === 'buff') return castBuffSkill(u, sk, def, lv0);
  var lv = Math.max(1, Math.min(3, sk.lv || 1));
  var mul = skillLvVal(def.mul, lv);
  var tgtN = skillLvVal(def.targets, lv);
  var targets = pickSkillTargets(u, sk.id, tgtN);
  if (!targets.length) return false;

  var kind = def.kind || 'phys';
  /* 物理走物攻，魔法走法强（魔法职业法强高，物理职业放魔法就很弱） */
  var power = kind === 'mag' ? unitMag(u) : (u.baseDmg || 1);
  var base = Math.round(power * mul);
  var pierce = (sk.id === 'chuanjia');
  var now2 = performance.now();
  tryInterruptBossWeak(now2);
  var jumpMul = 1;
  for (var i = 0; i < targets.length; i++){
    var foe = targets[i];
    var dmg = Math.round(base * jumpMul);
    if (sk.id === 'duantou' && foe.hp / Math.max(1, foe.hpMax) < 0.30) dmg = Math.round(dmg * 1.5);
    hurtFoe(foe, dmg, pierce, u, kind);

    /* 魔法附加效果 */
    if (sk.id === 'huoqiu'){
      applySkillBurn(foe, 2 + (lv - 1), 3000, now2);            /* 灼烧 2/3/4 每秒 */
    } else if (sk.id === 'bingshuang'){
      foe.slowPct = 0.05 + (lv - 1) * 0.035;                     /* −5% / −8.5% / −12% */
      foe.slowUntil = now2 + 3000;
    } else if (sk.id === 'shandian'){
      jumpMul *= 0.85;                                           /* 每跳 −15% */
    }
    /* 冲击钻：击退 8px */
    if (sk.id === 'chongya'){
      var dir = unitX(foe) >= unitX(u) ? 1 : -1;
      foe.x = clamp(foe.x + dir * 8, floorRect().left + 12, floorRect().right - 12);
    }
  }

  /* 表现：技能名 + 一圈冲击环 */
  /* ---- 特效演出：起手 → 飞行 → 命中（pixelfx 原图默认朝右，目标在左侧时才 flip） ---- */
  var tgt0 = targets[0];
  var cxs = stageXOf(u, false), cys = stageYOf(u, false);
  var txs = tgt0 ? stageXOf(tgt0, true) : cxs + 90;
  var tys = tgt0 ? stageYOf(tgt0, true) : cys;
  var flipX = txs < cxs;
  if (sk.id === "chuanjia"){
    spawnFx("arrow", cxs + 8, cys - 24, { toX: txs, toY: tys - 20, moveMs: 240, flip: flipX, scale: 0.88 });
    spawnFx("crit", txs, tys - 14, { delay: 230, scale: 0.56 });
  } else if (sk.id === "huoqiu"){
    spawnFx("charge", cxs, cys - 22, { scale: 0.65 });
    spawnFx("fireball", cxs + 12, cys - 22, { delay: 170, toX: txs, toY: tys - 18, moveMs: 280, flip: flipX, scale: 0.85 });
    spawnFx("boom", txs, tys - 10, { delay: 430, scale: 0.62 });
  } else if (sk.id === "shandian"){
    spawnFx("chain", cxs + 10, cys - 18, { flip: flipX, scale: 0.78 });
    for (var zi = 0; zi < targets.length; zi++){
      spawnFx("zap", stageXOf(targets[zi], true), stageYOf(targets[zi], true) - 8, { delay: 60 + zi * 90, scale: 0.68 });
    }
  } else if (sk.id === "bingshuang"){
    spawnFx("charge", cxs, cys - 22, { scale: 0.62 });
    for (var bi2 = 0; bi2 < targets.length; bi2++){
      spawnFx("frost", stageXOf(targets[bi2], true), stageYOf(targets[bi2], true), { delay: 180 + bi2 * 70, scale: 0.68 });
    }
  } else if (sk.id === "chongya"){
    spawnFx("slam", txs, tys + 6, { scale: 0.50 });
  } else if (sk.id === "qiexiao"){
    spawnFx("slash", txs, tys - 8, { flip: flipX, scale: 0.72 });
  } else if (sk.id === "duantou"){
    spawnFx("cleave", txs, tys - 6, { flip: flipX, scale: 0.70 });
    spawnFx("crit", txs, tys - 14, { delay: 140, scale: 0.58 });
  } else {
    spawnFx("crit", txs, tys - 12, { scale: 0.55 });
  }

  var name = def.name || sk.id;
  skillFloat(sk.id, name, stageXOf(u, false), stageYOf(u, false) - 12, def.kind === 'mag' ? '#8fb8ff' : '#ffd166');
  var cx = stageXOf(u, false), cy = stageYOf(u, false);
  R.skillFx = R.skillFx || [];
  R.skillFx.push({ t0: performance.now(), x: cx, y: cy, dur: 320, col: def.kind === 'mag' ? '#8fb8ff' : '#ffd166' });
  juice('crit');
  return true;
}

/* 满能量（100%）释放技能：支持玩家主动点头像卡时机，也支持 2.8s 自动保底 */
function triggerUnitBurstSkill(u, isManual){
  if (!u || !u.alive || (u.skillEng || 0) < 99.99) return false;
  var now = performance.now();
  var casted = false;
  if (skillsEnabled()){
    var blist = unitSkills(u);
    for (var bk = 0; bk < blist.length; bk++){
      if (!skillCfg(blist[bk].id)) continue;
      if (castSkill(u, blist[bk])){ casted = true; break; }
    }
  }
  /* 兜底：无主动技能的仓鼠（如初期/白板）也能点放「满能爆发」强化出手 + 个人护盾 */
  if (!casted){
    if (!aliveEnemies().length) return false;
    var foe0 = weakestEnemy();
    unitStrike(u, true);
    shieldGive(u, 12);
    spawnFx('shield', stageXOf(u, false), stageYOf(u, false), { scale: 0.78 });
    if (foe0) spawnFx('crit', stageXOf(foe0, true), stageYOf(foe0, true) - 12, { scale: 0.60 });
    floatText('满能爆发!', stageXOf(u, false), stageYOf(u, false) - 18, '#ffd466', false);
    juice('crit');
    casted = true;
  }
  if (casted){
    u.skillEng = 0;
    u.skillReadyAt = 0;
    if (isManual){
      sfx('combo', { round: 2 });
      floatText('卡点放技!', stageXOf(u, false), stageYOf(u, false) - 34, '#fff099', false);
      if (R.colFlash && u.slot >= 0 && u.slot < 5){
        R.colFlash[u.slot] = { color: '#ffd466', tag: '⚡放技!', t0: now };
      }
      pushLog((u.name || '仓鼠') + ' 主动释放满能技能！');
    }
  }
  return casted;
}

/* 每帧推进技能冷却 */
function skillTick(dtMs, now){
  /* 花生能量满 100% → 有敌方在场时立刻自动释放技能（波间无怪时自动攒住，下波进场瞬间秒放） */
  var hasFoes = aliveEnemies().length > 0;
  for (var bi = 0; bi < R.units.length; bi++){
    var bu = R.units[bi];
    if (!bu || !bu.alive || (bu.skillEng || 0) < 99.99){
      if (bu) bu.skillReadyAt = 0;
      continue;
    }
    if (!hasFoes) continue;
    triggerUnitBurstSkill(bu, false);
  }
  if (!skillsEnabled()) return;
  var cdMul = (RULES.skills && typeof RULES.skills.cdMul === 'number') ? RULES.skills.cdMul : 1;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive) continue;
    var list = unitSkills(u);
    for (var k = 0; k < list.length; k++){
      var sk = list[k];
      var def = skillCfg(sk.id);
      if (!def) continue;
      if (sk.readyAt === 0 || sk.readyAt === undefined) sk.readyAt = now + 900;   /* 开场稍等 */
      if (now < sk.readyAt) continue;
      if (castSkill(u, sk)){
        var cd = skillLvVal(def.cd, Math.max(1, Math.min(3, sk.lv || 1))) * cdMul;
        sk.readyAt = now + cd;
        break;                                  /* 一次只放一个 */
      }
    }
  }
}

function unitTick(dtMs){
  var nowTick = performance.now();
  /* 关卡机制计时器：第 2 关「急速传送带」底行右移 / 第 5 关「质检聚光灯」切换亮列 */
  if (R.mod && R.mod.gimmick && S.phase === 'play' && !R.intro && !R.tut){
    if (R.mod.gimmick === 'conveyor'){
      var cMs = R.mod.conveyorMs || 7000;
      if (!R.conveyorT0) R.conveyorT0 = nowTick;
      if (nowTick - R.conveyorT0 >= cMs && !R.comboQte && !R.comboScene && !S.anim && S.board && S.board[N - 1]){
        R.conveyorT0 = nowTick;
        R.conveyorFlash = nowTick + 460;
        var bRow = S.board[N - 1];
        bRow.unshift(bRow.pop());
        sfx('tap');
        if (L && L.cs) floatText('传送带移位 ▶', L.boardX + L.boardW * 0.5, L.boardY + (N - 0.45) * L.cs, '#ffd466', false);
        if (typeof resolveAll === 'function'){
          var autoRec = [];
          var autoGain = resolveAll([], autoRec, 0);
          if (autoGain > 0){
            if (L && L.cs) floatText('传送带白嫖连消!', L.boardX + L.boardW * 0.5, L.boardY + (N - 1.1) * L.cs, '#ffe88a', true);
            sfx('pick');
          }
        }
      }
    } else if (R.mod.gimmick === 'spotlight'){
      var sMs = R.mod.spotlightMs || 8000;
      if (!R.spotT0) R.spotT0 = nowTick;
      if (nowTick - R.spotT0 >= sMs){
        R.spotT0 = nowTick;
        var prevS = typeof R.spotCol === 'number' ? R.spotCol : 2;
        var nextS = (prevS + 1 + Math.floor(Math.random() * (N - 1))) % N;
        R.spotCol = nextS;
        sfx('tap');
      }
    }
  }
  var frenzyMul = (R.frenzyUntil && nowTick < R.frenzyUntil) ? 1.45 : 1;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive || !u.atkMs) continue;
    ensurePos(u, i, false);
    /* 抬手/冷却的算法不变，但近战必须先走到够得着；够不着时时间照样走，
       只是不进入抬手 —— 走位由 walkTick 负责，所以不会白等太久。 */
    var asMul = (u.asUntil && nowTick < u.asUntil) ? (1 - (u.asPct || 0)) : 1;
    if (u.slowAtkUntil && nowTick < u.slowAtkUntil) asMul *= (1 + (u.slowAtkPct || 0));
    var budget = dtMs * (R.buffAtkMul || 1) * frenzyMul / Math.max(0.4, asMul);
    var guard = 0;
    while (budget > 0 && u.alive && guard++ < 6){
      if (u.windup > 0){
        if (budget < u.windup){ u.windup -= budget; break; }
        budget -= u.windup; u.windup = 0;
        releaseUnit(u);
        continue;
      }
      var rest = u.atkMs - u.timerMs;
      if (budget < rest){ u.timerMs += budget; budget = 0; break; }
      budget -= rest; u.timerMs = 0;
      if (!reachable(u, false)){ u.timerMs = Math.min(u.atkMs - 1, u.timerMs); break; }
      u.windup = STAGE.windupMs;
    }
    if (S.phase !== 'play') return;
  }
}

/* 公共炮台：余量零件自动开火 */
function turretTick(){
  var guard = 0;
  while (R.parts >= CFG.turret.cost && guard++ < 6){
    R.parts -= CFG.turret.cost;
    var foe = weakestEnemy();
    if (!foe) break;
    hurtFoe(foe, CFG.turret.dmg, false);
  }
}

/* ---------- 12. 敌方行动 ----------
   伤害只落在仓鼠身上：没有核心血池。全队阵亡就是输。 */
function hurtTeam(dmg, pierce){
  var alive = aliveUnits();
  if (!alive.length){ loseTeam(); return; }
  /* 敌人打"血最少"的那只（和 targetOf 保持一致）：这样个人护盾/绑定才有意义 */
  var target = weakestAlly() || alive[0];
  /* 肉盾把一部分伤害拉到自己身上 */
  var tank = null;
  for (var i = 0; i < alive.length; i++){ if (alive[i].tank){ tank = alive[i]; break; } }
  var rest = dmg;
  if (tank && tank !== target){
    var pull = Math.round(dmg * (CFG.tankRedirect || 0) * (1 - (CFG.tankReduce || 0)));
    if (pull > 0){ applyUnitDamage(tank, pull, pierce); rest = dmg - pull; }
  }
  if (target && target.alive && rest > 0) applyUnitDamage(target, rest, pierce);
  if (!aliveUnits().length) loseTeam();
}


function aliveUnits(){
  var out = [];
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (u && u.alive) out.push(u);
  }
  return out;
}

function loseTeam(){
  if (S.phase !== 'play') return;
  S.phase = 'lose';
  S.anim = null; S.sel = null; R.dragCol = -1;
  pushLog('全队阵亡，工厂失守');
  sfx('lose');
}

/* 受击后坐：往后退一点点再弹回来（配合闪白，打击感立起来） */
function nudgeUnit(o, dir){
  if (!o) return;
  o.knockAt = performance.now() + 130;
  o.knockDir = dir >= 0 ? 1 : -1;
}

function applyUnitDamage(u, dmg, pierce, kind){
  kind = kind || 'phys';
  var left = dmg;
  /* 硬化：直接减伤（加法，不进乘区） */
  var harden = talentSum(u, 'tank', 'dr');
  if (harden > 0) left = left * (1 - Math.min(0.6, harden));
  /* 抗性：物理走物抗、魔法走魔抗 */
  var res = unitRes(u, kind);
  if (res > 0) left = left * (1 - Math.min(0.6, res));
  var pierceAmt = (typeof pierce === 'number') ? pierce : (pierce ? 1 : 0);
  /* 先扣这只鼠自己的护盾 */
  if (pierceAmt < 1 && kind !== 'mag' && u.shield > 0){
    var pAbsorb = Math.min(u.shield, left * (1 - pierceAmt));
    u.shield -= pAbsorb;
    left -= pAbsorb;
    if (pAbsorb > 0){
      floatText('盾 -' + Math.round(pAbsorb), stageXOf(u, false), stageYOf(u, false) - 10, '#9fc6ff');
    }
  }
  if (left <= 0) return;
  /* 公共盾已下线：个人护盾在上面扣过了 */
  if (left <= 0) return;
  u.hp -= left;
  multBreak();                        /* 真掉血才衰减：护盾吃掉不算 */
  u.flash = performance.now() + 220;
  nudgeUnit(u, -1);
  if (left >= 10) R.hitstopUntil = Math.max(R.hitstopUntil || 0, performance.now() + 40);
  damageFloat(Math.round(left), stageXOf(u, false), stageYOf(u, false),
              left >= 12 ? 'crit' : 'hit', left >= 10);
  juice(left >= 12 ? 'hitBig' : 'hit');
  if (u.hp <= 0){
    u.hp = 0; u.alive = false; u.ready = false;
    pushLog(u.name + ' 累趴下场');
    floatText('累趴', stageXOf(u, false), stageYOf(u, false) - 14, C.bad);
    sfx('down');
  }
}

/* ---------- 敌方技能：和我们共用同一张技能表，随机组合 ----------
   组合规则（越稀越强）：
     0 个技能   —— 30%
     1 个技能   —— 45%
     2 个技能   —— 20%
     3 个技能   —— 5%（"超级老鼠"，技能等级也偏 Ⅱ/Ⅲ）
   单个技能的等级：普通 Ⅰ/Ⅱ 居多，超级老鼠会滚出 Ⅲ 级 */
var FOE_SKILL_FX = {
  chongya: 'slam', qiexiao: 'slash', chuanjia: 'lance', duantou: 'cleave',
  huoqiu: 'fireball', bingshuang: 'frost', shandian: 'zap',
  huangyou: 'shield', jiaban: 'haste', xingyun: 'blessing', tangfen: 'heal'
};
/* 敌方天赋：同样从我们那张 TALENT_DEF 里随机抽，0–3 条 */
function rollFoeTalents(){
  var ids = Object.keys(TALENT_DEF || {});
  if (!ids.length) return [];
  var r = Math.random();
  var n = r < 0.35 ? 0 : (r < 0.78 ? 1 : (r < 0.95 ? 2 : 3));
  var res = [], pool = ids.slice();
  for (var i = 0; i < n && pool.length; i++){
    var k = Math.floor(Math.random() * pool.length);
    var id = pool.splice(k, 1)[0];
    var lvRoll = Math.random();
    res.push({ id: id, lv: lvRoll < 0.6 ? 1 : (lvRoll < 0.9 ? 2 : 3) });
  }
  return res;
}

function rollFoeSkills(superBias){
  var table = skillTable();
  var ids = Object.keys(table || {});
  if (!ids.length) return [];
  var r = Math.random();
  var n = r < 0.30 ? 0 : (r < 0.75 ? 1 : (r < 0.95 ? 2 : 3));
  var outSk = [];
  var pool = ids.slice();
  for (var i = 0; i < n && pool.length; i++){
    var k = Math.floor(Math.random() * pool.length);
    var id = pool.splice(k, 1)[0];
    var lvRoll = Math.random();
    var lv = lvRoll < 0.55 ? 1 : (lvRoll < 0.88 ? 2 : 3);
    if (n >= 2 && superBias !== false && lv < 2) lv = 2;   /* 多技能的敌人等级更高 */
    outSk.push({ id: id, lv: lv, readyAt: 0 });
  }
  return outSk;
}

/* 3 个技能 = 超级老鼠：名字后面挂个 ★，血攻也小幅补强 */
function markSuperRat(foe){
  if (!foe || !foe.skills) return;
  foe.superRat = foe.skills.length >= 3 ? 1 : 0;
  if (foe.superRat){
    foe.name = (foe.name || '') + ' ★';
    foe.hp = Math.round(foe.hp * 1.15); foe.hpMax = Math.round(foe.hpMax * 1.15);
  }
}

function foeAct(foe){
  foe.charge = 0;
  foe.timerMs = 0;
  foe.actFlash = performance.now() + 260;
  foe.animStrike = performance.now();   /* 出手帧 */
  var now = performance.now();
  /* 优先放技能：每个技能各自冷却（和我们共用技能表） */
  var list = foe.skills || [];
  for (var i = 0; i < list.length; i++){
    var sk = list[i];
    var def = skillTable()[sk.id];
    if (!def) continue;
    if (!sk.readyAt) sk.readyAt = now + 6000 + Math.random() * 4000;
    if (now < sk.readyAt) continue;
    var lv = Math.max(1, Math.min(3, sk.lv || 1));
    var cd = (def.cd && def.cd[lv - 1]) ? def.cd[lv - 1] : 8000;
    sk.readyAt = now + cd;
    foeCastSkill(foe, sk, def, lv, now);
    sfx('invalid');
    return;
  }
  /* 普攻：远程先发一颗子弹/法术，打到了再结算 */
  shootFoeAttack(foe, now);
  /* 穿甲天赋：加穿透，按暴击率打出 1.6 倍 */
  var fPierce = foe.pierce ? 1 : Math.min(1, talentSum(foe, 'shot', 'pierce'));
  var fDmg = foe.atk;
  var fCrit = talentSum(foe, 'shot', 'crit');
  if (fCrit > 0 && Math.random() < fCrit){
    fDmg = Math.round(fDmg * 1.6);
    floatText('暴击!', stageXOf(foe, true), stageYOf(foe, true) - 16, '#ffd166', true);
  }
  if (foe.atk > 0){
    if (typeof rangeBandOf === 'function' && rangeBandOf(foe) === 'melee'){
      var wk0 = weakestAlly();
      if (wk0){
        var fmx = Math.round((stageXOf(foe, true) + stageXOf(wk0, false)) * 0.5);
        var fmy = Math.round((stageYOf(foe, true) + stageYOf(wk0, false)) * 0.5);
        spawnFx('hit', fmx, fmy, { scale: 0.42, flip: true });
      }
    }
    hurtTeam(fDmg, fPierce);
  }
  /* 嗜血天赋：打完回血 */
  var fHeal = talentSum(foe, 'blade', 'heal');
  if (fHeal > 0 && foe.hp < foe.hpMax){
    foe.hp = Math.min(foe.hpMax, foe.hp + fHeal);
    floatText('+' + fHeal, stageXOf(foe, true), stageYOf(foe, true) - 10, '#79c98a');
  }
  /* 余烬天赋：给我们挂灼烧 */
  var fBurn = talentSum(foe, 'hex', 'burn');
  if (fBurn > 0){
    var bt = weakestAlly();
    if (bt){ bt.burnDps = Math.max(bt.burnDps || 0, fBurn); bt.burnUntil = now + 3000; }
  }
  if (foe.steal > 0) stealCells(foe.steal, foe);
  sfx(foe.atk > 0 ? 'invalid' : 'reshuffle');
}

/* 远程敌人的普攻表现：从它身上飞一颗东西过去（伤害仍是即时结算，飞行只是演出） */
function shootFoeAttack(foe, now){
  if (!foe || (foe.range !== 'far' && foe.range !== 'mid')) return;
  var t = weakestAlly();
  if (!t) return;
  var mag = (foe.cls === "hex" || foe.cls === "care");
  var fx = mag ? (Math.random() < 0.5 ? 'fireball' : 'frost') : 'arrow';
  spawnFx(fx, stageXOf(foe, true), stageYOf(foe, true) - 10, {
    toX: stageXOf(t, false), toY: stageYOf(t, false), moveMs: 260, flip: true
  });
}

/* 敌人放技能：伤害/目标数/控制都按我们那张技能表算，特效按 id 映射 */
function foeCastSkill(foe, sk, def, lv, now){
  var fx = stageXOf(foe, true), fy = stageYOf(foe, true);
  floatText(def.name || sk.id, fx, fy - 22, "#ff8a5c", true);
  var mag = (def.kind === "mag");
  /* 增益类：给自己人回血 / 加护盾感（用同一张表，不另外设计） */
  if (def.kind === "buff"){
    var healed = 0;
    for (var i = 0; i < R.enemies.length; i++){
      var f = R.enemies[i];
      if (!f || !f.alive) continue;
      f.hp = Math.min(f.hpMax, f.hp + Math.round(f.hpMax * 0.12));
      healed++;
    }
    spawnFx("heal", fx, fy + 6, {});
    if (healed) pushLog(foe.name + " 用了 " + (def.name || sk.id) + "，敌人回血");
    return;
  }
  var mul = (def.mul && def.mul[lv - 1]) ? def.mul[lv - 1] : 1;
  var n = (def.targets && def.targets[lv - 1]) ? def.targets[lv - 1] : 1;
  var dmg = Math.max(1, Math.round((foe.atk || 6) * mul * 0.9));
  var tgt = [];
  var pool = aliveUnits().slice();
  while (tgt.length < n && pool.length){
    var k = Math.floor(Math.random() * pool.length);
    tgt.push(pool.splice(k, 1)[0]);
  }
  var fkey = FOE_SKILL_FX[sk.id] || (mag ? "frost" : "hit");
  for (var j = 0; j < tgt.length; j++){
    var t = tgt[j];
    if (!t || !t.alive) continue;
    spawnFx(fkey, stageXOf(t, false), stageYOf(t, false) - 6, { flip: false });
    applyUnitDamage(t, dmg, mag ? 0 : (def.kind === "phys" ? 0.35 : 0), mag ? "mag" : "phys");
    if (sk.id === "bingshuang"){ t.slowAtkUntil = now + 3000; t.slowAtkPct = 0.25; }
  }
  if (mag) R.hitstopUntil = Math.max(R.hitstopUntil || 0, now + 30);
  pushLog(foe.name + " 施放 " + (def.name || sk.id));
}

/* 拾荒鼠：把盘上几格换成别的零食 —— 直接打乱你的颜色计划，不造成伤害 */
function stealCells(n, foe){
  if (S.anim) return;
  var cells = [];
  for (var r = 0; r < N; r++){
    for (var c = 0; c < N; c++){
      if (S.board[r][c] !== null) cells.push([r, c]);
    }
  }
  if (!cells.length) return;
  var took = 0;
  for (var i = 0; i < n && cells.length; i++){
    var pick = Math.floor(Math.random() * cells.length);
    var cell = cells.splice(pick, 1)[0];
    var old = S.board[cell[0]][cell[1]];
    var t = Math.floor(Math.random() * 3);
    if (t === old) t = (t + 1) % 3;
    S.board[cell[0]][cell[1]] = t;
    took++;
  }
  if (took > 0){
    floatText('偷走 ' + took + ' 格', stageXOf(foe, true), stageYOf(foe, true) - 16, '#ffb26b', true);
    pushLog(foe ? foe.name + ' 改写了 ' + took + ' 格' : '盘面被改写');
    sfx('reshuffle');
    // 改写后可能出现现成的三连，交给下一手结算，不在这里触发连锁
  }
}

/* 步数制（旧）：走一步 +1 充能。CFG.realtime 打开时不走这条。 */
function enemyTick(){
  for (var i = 0; i < R.enemies.length; i++){
    var foe = R.enemies[i];
    if (!foe.alive) continue;
    foe.charge++;
    if (foe.charge >= foe.chargeMax){ foeAct(foe); }
  }
}

/* 实时制：敌方按毫秒充能，与玩家消不消无关 —— 你磨蹭，它就多打。
   只在"关卡进行中"走表；结算、切后台、标题页都停表。 */
/* 走位：双方都真的往对面挪。近战/肉盾贴上去，中距离压一半，远程守原位。
   走位只影响"够不够得着"，不额外吃出手时间；够不着时出手会先攒着（见 unitTick）。 */
/* 我方里"血量比例最低"的那只：敌人优先集火它（这样给盾才有意义） */
function weakestAlly(){
  var best = null, bestR = 2;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive) continue;
    var r = (u.hp || 0) / Math.max(1, u.hpMax || 1);
    if (r < bestR){ bestR = r; best = u; }
  }
  return best;
}
function targetOf(o, isFoe){
  var list = isFoe ? R.units : R.enemies;
  if (!isFoe){
    var ff = focusedEnemy();
    if (ff) return ff;
  }
  /* 敌人：先找血最少的我方；够不到（太远）就退回最近目标 */
  if (isFoe){
    var weak = weakestAlly();
    if (weak) return weak;
  }
  var best = null, bestD = 1e9;
  for (var i = 0; i < list.length; i++){
    var t = list[i];
    if (!t || !t.alive) continue;
    var d = Math.abs(unitX(t) - unitX(o));
    if (d < bestD){ bestD = d; best = t; }
  }
  return best;
}

/* 单位之间不要叠在一起：最小间距 = 精灵尺寸 × rules.minSep（默认 0.72，即最多重叠 28%）。
   做 3 轮松弛，每轮只推一半缺口，避免抖动；推完再夹回地板与守卫带。 */
function separateUnits(f){
  var groups = [];
  var allies = [], foes = [];
  for (var i0 = 0; i0 < R.units.length; i0++){ if (R.units[i0] && R.units[i0].alive) allies.push(R.units[i0]); }
  for (var j0 = 0; j0 < R.enemies.length; j0++){ if (R.enemies[j0] && R.enemies[j0].alive) foes.push(R.enemies[j0]); }
  groups.push(allies);
  groups.push(foes);

  var factor = (RULES && typeof RULES.minSep === 'number') ? RULES.minSep : 0.82;
  var baseSep = STAGE2.sprite * Math.max(0.5, Math.min(0.95, factor));
  var floorH = Math.max(40, f.bottom - f.top - 10);
  var guard = Math.round(STAGE2.sprite * 0.45);
  var minX = f.left + guard, maxX = f.right - guard;

  var nowSep = performance.now();
  function isAttacking(u){
    return !!(u && ((u.windup && u.windup > 0) || (u.animStrike && nowSep - u.animStrike < 200)));
  }

  var i, j;
  for (var gi = 0; gi < groups.length; gi++){
  var all = groups[gi];
  if (all.length < 2) continue;
  /* 防止同侧人数多时最小间距大于地面高度，导致与边界反复互推抖动 */
  var minSep = Math.min(baseSep, Math.max(26, floorH / Math.max(1.4, all.length * 0.65)));
  for (var iter = 0; iter < 2; iter++){
    var moved = false;
    for (i = 0; i < all.length; i++){
      for (j = i + 1; j < all.length; j++){
        var a = all[i], b = all[j];
        var dx = (b.x - a.x), dy = (b.y - a.y);
        var d = Math.sqrt(dx * dx + dy * dy);
        /* 留出 4px 死区滞回，避免与 walkTick 贴近目标时每帧来回震荡 */
        if (d >= minSep - 4) continue;
        if (d < 0.001){
          dx = ((a.slot || i) < (b.slot || j)) ? -0.4 : 0.4;
          dy = ((a.slot || i) < (b.slot || j)) ? -1 : 1;
          d = Math.sqrt(dx * dx + dy * dy) || 1;
        }
        var push = Math.min(3.5, (minSep - d) * 0.18);
        var ux = dx / d, uy = dy / d;
        var aLock = isAttacking(a), bLock = isAttacking(b);
        if (!aLock){
          a.x = clamp(a.x - ux * push, minX, maxX);
          a.y = clamp(a.y - uy * push, f.top + 6, f.bottom - 4);
        }
        if (!bLock){
          b.x = clamp(b.x + ux * push, minX, maxX);
          b.y = clamp(b.y + uy * push, f.top + 6, f.bottom - 4);
        }
        if (!aLock || !bLock) moved = true;
      }
    }
    if (!moved) break;
  }
  }
}

/* ---------- 走位（规整版） ----------
   目标：两队各自保持横排阵型推进，不交叉、不绕后、不挤成一团。
   规则：
   1) 每只鼠有自己的车道：槽位 0/1 第 1 排，2/3 第 2 排，4/5 第 3 排；
   2) 车道 y 取阵型表里的固定值，不再追着敌人上下跑；
   3) 横向只朝"自己该到的 x"移动：近战贴到敌人前沿前一个身位，远程留在本方半场；
   4) 同一车道内不许超车：x 不能越过同车道排在自己前面的那只；
   5) 双方只在本方半场 + 中线缓冲区活动，不会绕到对方背后。
   把 rules.orderedMove 置为 false 可退回旧的"追最近敌人"逻辑。 */
function laneRowOf(o){
  var slot = (o && typeof o.slot === "number") ? o.slot : 0;
  return Math.floor(slot / 2);
}
function laneYOf(o, isFoe, f){
  var row = laneRowOf(o);
  var rows = [0.40, 0.66, 0.92];
  var frac = rows[Math.min(rows.length - 1, row)];
  return clamp(f.top + (f.bottom - f.top) * frac, f.top + 8, f.bottom - 2);
}
function frontXOf(isFoe){
  var best = null;
  var list = isFoe ? R.units : R.enemies;
  for (var i = 0; i < list.length; i++){
    var u = list[i];
    if (!u || !u.alive) continue;
    var x = unitX(u);
    if (best === null) best = x;
    else best = isFoe ? Math.max(best, x) : Math.min(best, x);
  }
  return best;
}

/* 谁站得更靠前：肉盾扛线排第一，其次近战，其它顺延 */
function frontRank(o){
  if (!o) return 9;
  if (o.tank) return 0;
  if (o.cls === "tank") return 0;
  if (o.cls === "blade") return 1;
  if (o.range === "far") return 4;
  return 2;
}

function rangeBandOf(o){
  if (!o) return 'melee';
  if (o.range === 'far' || o.cls === 'shot' || o.cls === 'care' || o.type === 'thief' || o.type === 'glue') return 'far';
  if (o.range === 'mid' || o.cls === 'hex' || o.type === 'boss') return 'mid';
  return 'melee';
}

function bandYOf(o, isFoe, f){
  var list = isFoe ? R.enemies : R.units;
  var myBand = rangeBandOf(o);
  var peers = [];
  for (var i = 0; i < list.length; i++){
    var u = list[i];
    if (u && u.alive && rangeBandOf(u) === myBand) peers.push(u);
  }
  var idx = peers.indexOf(o);
  if (idx < 0) idx = 0;
  var n = Math.max(1, peers.length);
  var h = Math.max(1, f.bottom - f.top - 12);
  var frac;
  if (n === 1) frac = 0.50;
  else if (n === 2) frac = idx === 0 ? 0.24 : 0.78;
  else frac = 0.10 + (idx / (n - 1)) * 0.82;
  return clamp(f.top + 6 + h * frac, f.top + 6, f.bottom - 4);
}

function walkTick(dtMs){
  var step = STAGE.speed * dtMs / 1000;
  var f = floorRect();
  var guard = Math.round(STAGE2.sprite * 0.42);
  var minX = f.left + guard, maxX = f.right - guard;
  var midX = (f.left + f.right) / 2;
  var halfW = Math.max(70, (f.right - f.left) * 0.5);
  var snapBefore = [];
  var nowMove = performance.now();

  function meleePeerIndex(o, isFoe){
    var list = isFoe ? R.enemies : R.units;
    var k = 0;
    for (var m = 0; m < list.length; m++){
      var u = list[m];
      if (!u || !u.alive || rangeBandOf(u) !== 'melee') continue;
      if (u === o) return k;
      k++;
    }
    return 0;
  }

  function hasAliveMelee(list){
    if (!list) return false;
    for (var hm = 0; hm < list.length; hm++){
      var hu = list[hm];
      if (hu && hu.alive && rangeBandOf(hu) === 'melee') return true;
    }
    return false;
  }

  var allyFrontAlive = hasAliveMelee(R.units);
  var foeFrontAlive = hasAliveMelee(R.enemies);
  var ff = focusedEnemy();

  function move(o, isFoe, idx, total){
    if (!o || !o.alive) return;
    ensurePos(o, idx, isFoe, total);
    ensurePosClamped(o, f);
    /* 蓄力抬手与出手瞬间稳住脚步，禁止位移抖动 */
    if ((o.windup && o.windup > 0) || (o.animStrike && nowMove - o.animStrike < 200)){
      return;
    }

    /* 清晰三排阵型：
       - 前排（肉盾/近战）：中线两侧交锋；若对方近战/肉盾全灭（或玩家指定了集火目标），近战直接压上近身攻击
       - 中排（法术/BOSS）：退居半场中段，不和近战挤一起
       - 后排（远程/辅助/拾荒/喷胶）：稳守己方底线，清晰拉开纵深 */
    var band = rangeBandOf(o);
    var targetX;
    var targetY = bandYOf(o, isFoe, f);
    if (band === 'far'){
      targetX = isFoe ? (f.right - Math.max(30, guard + 4))
                      : (f.left + Math.max(30, guard + 4));
    } else if (band === 'mid'){
      targetX = isFoe ? (midX + Math.round(halfW * 0.52))
                      : (midX - Math.round(halfW * 0.52));
    } else {
      var isTank = !!(o.tank || o.cls === 'tank' || o.type === 'crate');
      var mIdx = meleePeerIndex(o, isFoe);
      var frontOffset = (isTank ? 18 : 26) + (mIdx % 2) * 14;
      if (isFoe && !allyFrontAlive){
        /* 我方近战/肉盾全灭：敌方近战老鼠压上前，纵向保持 bandYOf 分散，避免多只挤成一团与 separateUnits 互推抖动 */
        var victim = targetOf(o, true);
        if (victim){
          targetX = clamp(unitX(victim) + 32 + (mIdx % 2) * 14, minX + 20, maxX);
        } else {
          targetX = midX + frontOffset;
        }
      } else if (!isFoe && (ff || !foeFrontAlive)){
        /* 我方近战：有玩家集火目标或敌方前排全灭时，压上去近身集火 */
        var engage = ff || targetOf(o, false);
        if (engage){
          targetX = clamp(unitX(engage) - 32 - (mIdx % 2) * 14, minX, maxX - 20);
        } else {
          targetX = midX - frontOffset;
        }
      } else {
        targetX = isFoe ? (midX + frontOffset) : (midX - frontOffset);
      }
    }

    var dx = targetX - o.x;
    var dy = targetY - o.y;
    /* 扩大到位死区至 5px，避免与分离力来回拉扯震荡 */
    var movedX = Math.abs(dx) > 5 ? clamp(dx, -step, step) : 0;
    var movedY = Math.abs(dy) > 5 ? clamp(dy, -step * 0.65, step * 0.65) : 0;
    snapBefore.push({ o: o, x: o.x, y: o.y, want: Math.abs(movedX) + Math.abs(movedY) });
    o.x = clamp(o.x + movedX, minX, maxX);
    o.y = clamp(o.y + movedY, f.top + 6, f.bottom - 4);
  }

  for (var i = 0; i < R.units.length; i++) move(R.units[i], false, i, CFG.slots || 5);
  for (var j = 0; j < R.enemies.length; j++) move(R.enemies[j], true, j, R.enemies.length);
  separateUnits(f);

  /* 只按「主动走位且分离后仍有明显净位移」判定是否在走动，彻底消除原地抖动触发跳帧 */
  for (var si = 0; si < snapBefore.length; si++){
    var sb = snapBefore[si];
    if (sb.want > 1.2 && (Math.abs(sb.o.x - sb.x) + Math.abs(sb.o.y - sb.y) > 1.2)){
      sb.o.movedAt = nowMove;
    }
  }
}

/* ---------- 余烬：给目标挂灼烧，由 talentTick 每秒结算 ---------- */
function applyEmber(attacker, foe, now){
  if (!attacker || !foe || !foe.alive) return;
  var per = talentSum(attacker, 'hex', 'burn');
  if (per <= 0) return;
  var maxStack = talentSum(attacker, 'hex', 'stack') || 1;
  var amp = talentSum(attacker, 'hex', 'amp');
  foe.ember = foe.ember || { per: 0, until: 0, next: 0, amp: 0, stacks: 0 };
  foe.ember.stacks = Math.min(maxStack, (foe.ember.stacks || 0) + 1);
  foe.ember.per = per;
  foe.ember.amp = amp;
  foe.ember.until = now + 3000;
  if (!foe.ember.next) foe.ember.next = now + 1000;
}

/* 技能点燃：写入同一套 ember 计时（和余烬天赋共用结算） */
function applySkillBurn(foe, per, ms, now){
  if (!foe || !foe.alive) return;
  foe.ember = foe.ember || { per: 0, until: 0, next: 0, amp: 0, stacks: 1 };
  foe.ember.per = Math.max(foe.ember.per || 0, per);
  foe.ember.until = Math.max(foe.ember.until || 0, now + ms);
  foe.ember.stacks = Math.max(1, foe.ember.stacks || 1);
  if (!foe.ember.next) foe.ember.next = now + 1000;
}

/* 拾荒鼠：命中偷钱（记在 foe.stolen），到场 15 秒撤离带走赃款 */
function thiefTick(now){
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || f.type !== 'thief') continue;
    if (!f.fleeAt) f.fleeAt = now + 15000;
    if (now >= f.fleeAt){
      f.alive = false;
      f.hp = 0;
      pushLog('拾荒鼠撤离，带走 ' + (f.stolen || 0) + ' 金币');
      floatText('撤离 −' + (f.stolen || 0), stageXOf(f, true), stageYOf(f, true), '#d96d55', true);
      checkBattleEnd();
    }
  }
}

/* 命中偷钱（调用点在 foeAct 之后统一处理） */
function thiefSteal(foe){
  if (!foe || foe.type !== 'thief' || !foe.alive) return;
  var cap = (RULES.enemy && RULES.enemy.thief && RULES.enemy.thief.stealCap) || 25;
  if ((foe.stolen || 0) >= cap) return;
  var n = 2 + Math.floor(Math.random() * 4);          /* 2–5 */
  n = Math.min(n, cap - (foe.stolen || 0));
  if (typeof addCoins === 'function') addCoins(-n);
  foe.stolen = (foe.stolen || 0) + n;
  spawnFx('chain', stageXOf(foe, true), stageYOf(foe, true) - 16, { flip: true });
  floatText('−' + n + '金币', stageXOf(foe, true), stageYOf(foe, true) - 10, '#ffd166', true);
}

function bossDropCells(kind, count){
  R.bossCells = R.bossCells || {};
  var active = 0;
  for (var k0 in R.bossCells) if (R.bossCells[k0]) active++;
  var limit = Math.max(0, 3 - active);
  var need = Math.min(count, limit);
  if (need <= 0) return 0;
  var cand = [];
  for (var r = 0; r < N; r++){
    for (var c = 0; c < N; c++){
      var key = r + ',' + c;
      if (!R.bossCells[key]) cand.push(key);
    }
  }
  var dropped = 0;
  for (var i = 0; i < need && cand.length; i++){
    var pick = Math.floor(Math.random() * cand.length);
    R.bossCells[cand.splice(pick, 1)[0]] = kind;
    dropped++;
  }
  return dropped;
}

/* 质检机：血量 ≤50% 进入"超载" + 章节关底 Boss 招牌交互机制（第3/6/9/12关） */
function bossOverload(){
  var lv = (typeof S !== 'undefined' && S && S.level) || 1;
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || f.type !== 'boss' || f.overload) continue;
    if (f.hp / Math.max(1, f.hpMax) <= 0.5){
      f.overload = 1;
      f.chargeMs = Math.round(f.chargeMs * 0.77);
      f.resPDelta = -0.10;
      if (lv === 3){
        bossDropCells('crate', 2);
        pushLog('包装主管丢出 2 个纸箱！消除震碎反伤 Boss');
        R.banner = { text: '包装主管丢出纸箱！消除震碎反伤！', t0: performance.now(), holdMs: 2100, boss: true };
      } else if (lv === 6){
        bossDropCells('ice', 2);
        pushLog('冷链督察冻结 2 格零食！消除破冰全队加盾');
        R.banner = { text: '冷链督察冻结零食！破冰全队+12盾！', t0: performance.now(), holdMs: 2100, boss: true };
      } else {
        pushLog('质检机 超载！');
        R.banner = { text: '质检机 超载！', t0: performance.now(), holdMs: 1600 };
      }
      sfx('elite');
    }
  }
}

/* 第 6 关冷链督察定时冰冻 + 第 9/12 关质检总机弱点蓄力（放技/合击打断晕眩） */
function bossMechTick(now){
  var lv = (typeof S !== 'undefined' && S && S.level) || 1;
  if (lv !== 6 && !(lv >= 9 && lv % 3 === 0)) return;
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || !f.boss) continue;
    if (f.stunUntil && now < f.stunUntil) continue;
    if (lv === 6){
      if (!f.iceAt) f.iceAt = now + 9000;
      if (now >= f.iceAt){
        f.iceAt = now + 11000;
        if (bossDropCells('ice', 2) > 0){
          pushLog('冷链督察冻结零食！消除破冰全队加盾');
          if (L) floatText('冷链冻结!', stageXOf(f, true), stageYOf(f, true) - 24, '#8ee8ff', true);
        }
      }
    } else if (lv >= 9 && lv % 3 === 0){
      if (f.weakUntil){
        if (now >= f.weakUntil){
          f.weakUntil = 0;
          f.weakAt = now + 10000;
          /* 蓄力未被及时打断：释放全场冲击波 */
          var al = aliveUnits();
          for (var ai = 0; ai < al.length; ai++){
            damageUnit(al[ai], 14, true);
          }
          if (L) floatText('总机震荡波!', stageXOf(f, true), stageYOf(f, true) - 22, '#ff7a59', true);
          sfx('hit');
        }
      } else {
        if (!f.weakAt) f.weakAt = now + 7500;
        if (now >= f.weakAt){
          f.weakUntil = now + 3500;
          pushLog('Boss 露出弱点！3.5秒内放技能或合击即可打断并晕眩');
          R.banner = { text: 'Boss 弱点蓄力！放技能/合击打断！', t0: now, holdMs: 2000, boss: true };
          sfx('elite');
        }
      }
    }
  }
}

function tryInterruptBossWeak(now){
  var broke = false;
  for (var i = 0; i < (R.enemies || []).length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || !f.boss || !(f.weakUntil && now < f.weakUntil)) continue;
    f.weakUntil = 0;
    f.weakAt = now + 10500;
    f.stunUntil = now + 2500;
    f.windup = 0;
    hitEnemy(f, 45, true);
    if (L) floatText('打断破防! -45 晕眩!', stageXOf(f, true), stageYOf(f, true) - 28, '#ffd466', true);
    pushLog('成功打断 Boss 蓄力！造成 45 破防伤害并晕眩 2.5 秒');
    sfx('elite');
    broke = true;
  }
  return broke;
}

/* 喷胶鼠：命中让我方出手变慢 15%（3 秒）；每 12 秒给血最少的同伴回 10% */
function glueTick(now){
  for (var i = 0; i < R.enemies.length; i++){
    var g = R.enemies[i];
    if (!g || !g.alive || g.type !== 'glue') continue;
    if (!g.healAt) g.healAt = now + 12000;
    if (now < g.healAt) continue;
    g.healAt = now + 12000;
    var best = null;
    for (var j = 0; j < R.enemies.length; j++){
      var f = R.enemies[j];
      if (!f || !f.alive) continue;
      if (!best || f.hp / Math.max(1, f.hpMax) < best.hp / Math.max(1, best.hpMax)) best = f;
    }
    if (best){
      var heal = Math.round(best.hpMax * 0.10);
      best.hp = Math.min(best.hpMax, best.hp + heal);
      floatText('+' + heal, stageXOf(best, true), stageYOf(best, true), '#8ee0a8');
    }
  }
}

/* 引信鼠自爆结算（头顶倒计时归零未击杀则触发范围大爆炸） */
function detonateBlastFoe(f, now, onDeath){
  if (!f || f._blasted) return;
  f._blasted = true;
  f.fuseAt = 0;
  f.fuseLeftMs = 0;
  f.alive = false;
  f.hp = 0;
  var dmg = Math.round(f.hpMax * 0.24);
  var cx = unitX(f), cy = unitY(f);
  for (var u = 0; u < R.units.length; u++){
    var a = R.units[u];
    if (!a || !a.alive) continue;
    var d = Math.sqrt(Math.pow(unitX(a) - cx, 2) + Math.pow(unitY(a) - cy, 2));
    if (d > 92) continue;
    applyUnitDamage(a, d < 64 ? dmg : Math.round(dmg * 0.50), false, 'phys');
  }
  R.blastFx = R.blastFx || [];
  R.blastFx.push({ t0: now, x: cx, y: cy });
  spawnFx('boom', cx, cy - 8, { scale: 1.05 });
  floatText('引信自爆!', cx, cy - 28, '#ff7648', true);
  pushLog('引信鼠倒计时结束，发生自爆！');
  sfx('ult');
  juice('crit');
  promoteFromQueue();
  checkBattleEnd();
}

/* 引信鼠：入场即点亮头顶 11.0 秒倒计时，时间一到没打死就原地自爆（只波及近身前排） */
function blastTick(now, dtMs){
  var stepMs = (typeof dtMs === 'number' && dtMs > 0) ? dtMs : 16;
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || f.type !== 'blast') continue;
    if (f.fuseLeftMs === undefined){
      f.fuseTotal = 11000;
      f.fuseLeftMs = 11000;
      f._fuseWarned = false;
    }
    f.fuseLeftMs = Math.max(0, f.fuseLeftMs - stepMs);
    if (f.fuseLeftMs <= 2500 && !f._fuseWarned){
      f._fuseWarned = true;
      pushLog('引信鼠即将引爆，快集火击杀！');
      R.banner = { text: '引信鼠即将自爆！', t0: now, holdMs: 1100 };
      sfx('elite');
    }
    if (f.fuseLeftMs <= 0){
      detonateBlastFoe(f, now, false);
    }
  }
}

function talentTick(now){
  /* 敌方「余烬」挂在我方身上的灼烧 */
  for (var bi = 0; bi < R.units.length; bi++){
    var bu = R.units[bi];
    if (!bu || !bu.alive || !bu.burnDps) continue;
    if (now > (bu.burnUntil || 0)){ bu.burnDps = 0; continue; }
    if (!bu.burnNext) bu.burnNext = now + 1000;
    while (now >= bu.burnNext && now <= bu.burnUntil){
      applyUnitDamage(bu, Math.max(1, Math.round(bu.burnDps)), 1);
      bu.burnNext += 1000;
      if (!bu.alive) break;
    }
  }
  /* 敌方「复苏」：按秒回血 */
  for (var ci = 0; ci < R.enemies.length; ci++){
    var cu = R.enemies[ci];
    if (!cu || !cu.alive) continue;
    var healPct = talentSum(cu, 'care', 'overflow');
    if (!healPct) continue;
    if (!cu.careNext) cu.careNext = now + 3000;
    if (now >= cu.careNext){
      cu.careNext = now + 3000;
      var hv = Math.max(1, Math.round(cu.hpMax * healPct * 0.06));
      if (cu.hp < cu.hpMax){
        cu.hp = Math.min(cu.hpMax, cu.hp + hv);
        floatText('+' + hv, stageXOf(cu, true), stageYOf(cu, true) - 10, '#79c98a');
      }
    }
  }
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || !f.ember) continue;
    if (now > f.ember.until){ f.ember = null; continue; }
    while (now >= f.ember.next && now <= f.ember.until){
      var dmg = f.ember.per * Math.max(1, f.ember.stacks);
      f.hp -= dmg;
      R.dmgDealt += dmg;
      floatText('−' + Math.round(dmg), stageXOf(f, true), stageYOf(f, true) + 6, '#ff9d8a');
      f.ember.next += 1000;
      if (f.hp <= 0) break;
    }
    if (f.hp <= 0 && f.alive){
      f.alive = false;
      f.hp = 0;
      sfx('down');
      checkBattleEnd();
    }
  }
}

function realtimeTick(dtMs){
  if (R.paused) return;
  if (S.phase !== 'play') return;
  skillTick(dtMs, performance.now());
  try { if (typeof document !== 'undefined' && document.hidden) return; } catch (e) {}
  /* 开场暂停：教学关等玩家第一次成功三消；讲资源时也停住，等玩家点完说明页 */
  if (R.tut && (!R.tutSwap || (R.tutRes < TUT_RES.length && !R.tutUlt))){ updateShots(dtMs); return; }
  if (R.intro){
    if (performance.now() < R.intro.t0 + R.intro.dur){ updateShots(dtMs); return; }
    R.intro = null;
  }
  if (R.focusTut){
    if (!R.focusTut.foe || !R.focusTut.foe.alive || R.enemies.indexOf(R.focusTut.foe) < 0){
      R.focusTut = null;
    } else {
      updateShots(dtMs);
      return;
    }
  }
  if (checkFocusTutorial(performance.now())){
    updateShots(dtMs);
    return;
  }
  if (R.ultTut){
    if (ultBlocked() || R.energy < CFG.ult.cost){
      R.ultTut = null;
    } else {
      updateShots(dtMs);
      return;
    }
  }
  if (checkUltTutorial(performance.now())){
    updateShots(dtMs);
    return;
  }
  /* 顿帧：重击的那 40–70ms 全场停一下，打击感全在这一下里 */
  if (R.hitstopUntil && performance.now() < R.hitstopUntil){
    updateShots(dtMs);
    return;
  }
  walkTick(dtMs);
  talentTick(performance.now());
  thiefTick(performance.now());
  bossOverload();
  bossMechTick(performance.now());
  glueTick(performance.now());
  blastTick(performance.now(), dtMs);
  /* 我方被胶住的减速在这里过期 */
  if (CFG.realtime){
    var _nowStun = performance.now();
    for (var i = 0; i < R.enemies.length; i++){
      var foe = R.enemies[i];
      if (!foe || !foe.alive) continue;
      if (foe.stunUntil && _nowStun < foe.stunUntil) continue;
      if (foe.windup > 0){
        /* 抬手可以被肉盾盾击打断（后续接），现在先把阶段留出来 */
        foe.windup -= dtMs;
        if (foe.windup > 0) continue;
        foe.windup = 0;
        foeAct(foe);
        foe.timerMs = STAGE.windupMs;
        if (S.phase !== 'play') return;
        continue;
      }
      /* 够不着就先攒着，够到了才抬手 */
      /* 充能到点就打：走位只影响演出，不该让伤害被吞掉 */
      /* 冰霜减速：出手计时变慢（只刷新不叠加） */
      var slowMul = (foe.slowUntil && performance.now() < foe.slowUntil) ? (1 - (foe.slowPct || 0)) : 1;
      foe.timerMs += dtMs * Math.max(0.5, slowMul);
      if (foe.timerMs >= foe.chargeMs && foe.alive){
        foe.timerMs = 0;
        foe.windup = STAGE.windupMs;
      }
    }
  }
  updateShots(dtMs);
  // 我方也按秒自动出手（双方自动战斗）。没有步数限制，也就不需要回充。
  unitTick(dtMs);
  checkBattleEnd();
}

/* 够不够得着：远程永远够，其余看距离 */
function reachable(o, isFoe){
  var t = targetOf(o, isFoe);
  if (!t) return false;
  if (o.range === 'far') return true;
  var need = STAGE2.reach * (o.range === 'mid' ? 1.7 : 1.4);
  var dx = unitX(t) - unitX(o), dy = unitY(t) - unitY(o);
  return Math.sqrt(dx * dx + dy * dy) <= need;
}

/* 接管渲染帧：统一用 Date.now() 毫秒差算 dt，彻底规避 PC 微信 rAF 微秒时间戳导致的倍速问题 */
var _rpgFrame = frame;
var _rpgLastTs = 0;
frame = function(ts){
  var nowMs = Date.now();
  var now = performance.now();
  var scale = CFG.timeScale || 1;
  /* 合击手势划轨期间进入 25% 子弹时间慢动作，给玩家从容划轨的仪式感 */
  if (S.phase === 'play' && R.comboQte && now < R.comboQte.t0 + R.comboQte.dur){
    scale *= 0.25;
  }
  var dt = _rpgLastTs ? Math.max(0, Math.min(50, nowMs - _rpgLastTs)) : 16;
  _rpgLastTs = nowMs;
  _rpgFrame(nowMs);
  // 时间缩放只给批量模拟用：dt 乘 scale，clamp 同倍放宽，避免高倍速下一帧被截断
  realtimeTick(Math.min(120 * Math.max(1, scale), dt * scale));
};

/* ---------- 13. 一步结束：产出 → 分配 → 行动 → 敌方 ---------- */
function rpgTurn(wasStep){
  if (S.phase !== 'play') return;
  var dmgBefore = R.dmgDealt;
  R.dbg = {
    cells: R.cellsThisTurn || 0,
    pending: { energy: Math.round(R.pending.energy), armor: Math.round(R.pending.armor), parts: Math.round(R.pending.parts) },
    eaters: { parts: eatersOf('parts').length, energy: eatersOf('energy').length },
    units: R.units.map(function(u){ return u ? (u.id + '|' + u.eats + '|' + u.need + '|' + u.alive) : 'null'; })
  };
  R.cellsThisTurn = 0;
  // ① 资源结算：5列直连5只仓鼠（护甲仍有每步软顶，溢出自动分给队友不浪费）
  var p = R.pending;
  var pc = ensurePendingCol();
  var nowTurn = performance.now();
  if (!R.colFlash || R.colFlash.length < 5) R.colFlash = [null, null, null, null, null];

  var colSumA = 0, colSumE = 0, colSumP = 0;
  for (var ci0 = 0; ci0 < 5; ci0++){
    colSumA += pc[ci0].armor;
    colSumE += pc[ci0].energy;
    colSumP += pc[ci0].parts;
  }

  if (colSumA + colSumE + colSumP > 0){
    var armorCap = CFG.armorStepCap || 999;
    var armorScale = (colSumA > armorCap) ? (armorCap / colSumA) : 1;
    var totalArmorApplied = 0;
    var aliveAll = aliveUnits();
    for (var col = 0; col < 5; col++){
      var cp = pc[col];
      if (!cp || (cp.armor <= 0 && cp.energy <= 0 && cp.parts <= 0)) continue;
      var directU = (R.units && R.units[col] && R.units[col].alive) ? R.units[col] : null;
      var tags = [];
      var flashCol = '#ffd166';

      /* 饼干 → 护盾（有对应鼠优先喂它，空位/退场列则平均分给场上全部存活仓鼠） */
      if (cp.armor > 0){
        var aAmt = cp.armor * armorScale;
        totalArmorApplied += aAmt;
        if (directU){
          var aLeft = aAmt - shieldGive(directU, aAmt);
          if (aLeft > 0.01) distributeArmor(aLeft);
          tags.push('+盾');
        } else {
          distributeArmor(aAmt);
          tags.push('均盾');
        }
        flashCol = '#9fc6ff';
      }

      /* 花生 → 技能能量 + 能量充能（空位/退场列平均分给全队） */
      if (cp.energy > 0){
        if (directU){
          var eLeft = cp.energy - skillEngGive(directU, cp.energy);
          if (eLeft > 0.01) distributeSkillEnergy(eLeft);
          var ecLeft = cp.energy;
          if (directU.eats === 'energy' && directU.need > 0){
            var eRoom = Math.max(0, directU.need - directU.charge);
            if (eRoom > 0.01){
              var ePut = Math.min(eRoom, ecLeft);
              directU.charge += ePut;
              ecLeft -= ePut;
              if (directU.charge >= directU.need - 0.001){ directU.charge = directU.need; directU.ready = true; }
            }
          }
          if (ecLeft > 0.01) distributeResource('energy', ecLeft);
          tags.push('+技');
        } else {
          /* 空列平均分给场上所有存活仓鼠（不局限于带技能的，让初期双鼠也能均匀涨能量） */
          if (aliveAll.length){
            var eShare = cp.energy / aliveAll.length;
            var eSpill = 0;
            for (var ei = 0; ei < aliveAll.length; ei++){
              eSpill += (eShare - skillEngGive(aliveAll[ei], eShare));
            }
            if (eSpill > 0.01) distributeSkillEnergy(eSpill);
          }
          distributeResource('energy', cp.energy);
          tags.push('均技');
        }
        flashCol = '#ffd166';
      }

      /* 瓜子 → 攻击加成 + 零件充能（空位/退场列全队均享攻↑） */
      if (cp.parts > 0){
        if (directU){
          directU.colAtkMul = 1.25;
          directU.colAtkUntil = nowTurn + 4500;
          var pLeft = cp.parts;
          if (directU.eats === 'parts' && directU.need > 0){
            var pRoom = Math.max(0, directU.need - directU.charge);
            if (pRoom > 0.01){
              var pPut = Math.min(pRoom, pLeft);
              directU.charge += pPut;
              pLeft -= pPut;
              if (directU.charge >= directU.need - 0.001){ directU.charge = directU.need; directU.ready = true; }
            }
          }
          if (pLeft > 0.01) distributeResource('parts', pLeft);
          tags.push('+攻');
        } else {
          for (var ai = 0; ai < aliveAll.length; ai++){
            aliveAll[ai].colAtkMul = Math.max(aliveAll[ai].colAtkMul || 1, 1.25);
            aliveAll[ai].colAtkUntil = Math.max(aliveAll[ai].colAtkUntil || 0, nowTurn + 3500);
          }
          distributeResource('parts', cp.parts);
          tags.push('均攻');
        }
        flashCol = '#79c98a';
      }

      R.colFlash[col] = {
        color: flashCol,
        tag: tags.join(' '),
        t0: nowTurn,
        spill: !directU
      };
    }
    if (totalArmorApplied > 0){
      floatText('盾 +' + Math.round(totalArmorApplied), stageXOf(null, false), L.giftY + L.giftH - 46, '#9fc6ff');
    }
  } else {
    /* 非棋盘列来源的兜底（例如道具直接写入 R.pending） */
    if (p.armor > 0){
      var armorGain = Math.min(p.armor, CFG.armorStepCap || 999);
      distributeArmor(armorGain);
      floatText('盾 +' + Math.round(armorGain), stageXOf(null, false), L.giftY + L.giftH - 46, '#9fc6ff');
    }
    distributeResource('parts', p.parts);
    distributeResource('energy', p.energy);
    distributeSkillEnergy(p.energy);
  }
  R.pending = { energy: 0, armor: 0, parts: 0 };
  for (var ci1 = 0; ci1 < 5; ci1++){
    pc[ci1].energy = 0; pc[ci1].armor = 0; pc[ci1].parts = 0;
  }

  /* 记录这一拍谁吃到了资源 → 头顶飘一个 ▲（让"平均分配"看得见） */
  R.fedNow = R.fedNow || [];
  R.fedNow.length = 0;
  for (var fi = 0; fi < R.units.length; fi++){
    var fu = R.units[fi];
    if (!fu) continue;
    var prev = fu.__prevCharge || 0;
    if (fu.charge > prev + 0.01){ fu.lastFedAt = performance.now(); R.fedNow.push(fi); }
    fu.__prevCharge = fu.charge;
  }

  // ② 我方行动（槽位顺序，每步每单位最多 1 次）
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive || !u.ready) continue;
    u.charge -= u.need;
    if (u.charge < 0) u.charge = 0;
    u.ready = false;
    unitAct(u);
  }
  // ③ 公共炮台
  turretTick();

  // ④ 敌方充能：实时制由 frame 的秒表驱动；只在关掉 realtime 时才按步数推进
  if (wasStep && !CFG.realtime) enemyTick();

  // ⑤ 胜负
  checkBattleEnd();
}

/* ---------- 押注：波间可以押一笔金币赌"本波全员无伤" ----------
   押 N → 成功返 2N（净赚 N），任何一只掉血就没收。 */
function betSnapshot(){
  var hp = [];
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    hp.push(u && u.alive ? u.hp : -1);
  }
  return hp;
}

function settleBet(){
  var b = R.bet;
  if (!b || !b.amount) return;
  R.bet = null;
  var hurt = false;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i], h0 = b.hp[i];
    if (u && u.alive && typeof h0 === 'number' && h0 >= 0){
      if (u.hp < h0 - 0.01) hurt = true;
    } else if (typeof h0 === 'number' && h0 >= 0 && (!u || !u.alive)){
      hurt = true;                       /* 押注期间有人倒下 */
    }
  }
  var y = floorRect().top + 34;
  if (hurt){
    pushLog('押注失手：' + b.amount + ' 金币没收');
    floatText('押注失手 −' + b.amount, W / 2, y, C.bad, true);
    sfx('invalid');
  } else {
    if (typeof addCoins === 'function') addCoins(b.amount * 2);
    pushLog('押注成功：+' + b.amount + ' 金币');
    floatText('押注成功 +' + b.amount, W / 2, y, C.amber, true);
    sfx('pick');
  }
}

function checkBattleEnd(){
  // 唯一的失败条件：我方仓鼠全部阵亡
  if (!aliveUnits().length){ loseTeam(); return; }
  var foes = aliveEnemies().length + R.queue.length;
  if (foes === 0){
    if (typeof settleBet === 'function') settleBet();
    if (R.wave + 1 < R.waveTotal){
      if (shouldPick()) openPick();          // 波间三选一：按 pickEveryN 的间隔给
      else spawnWave(R.wave + 1);            // 不给卡就直接进下一波
    } else if (S.phase === 'play'){
      S.phase = 'win';
      S.anim = null; S.sel = null; R.dragCol = -1;
      if (R.eventCoin && typeof addCoins === 'function'){
        addCoins(R.eventCoin);
        pushLog('事件奖励：+' + R.eventCoin + ' 金币');
      }
      pushLog('本厂守住了');
      sfx('win');
    }
    return;
  }
  // 没有步数限制：不存在"用尽"这个状态
}

/* 波间三选一已移除：局内专注三消喂鼠与爆产大招，养成回归局外补给站 */
function shouldPick(){
  return false;
}

/* ---------- 13.5 波间三选一（临时增益，只在本关有效） ---------- */
var BUFF_DECK = [
  { id: 'armorCap', name: '加固车间', desc: '本关护甲上限 +20', apply: function(){ R.buffArmorMax = (R.buffArmorMax || 0) + 20; refreshCaps(); } },
  { id: 'armorFill', name: '整箱饼干', desc: '护甲立刻补满', apply: function(){ R.armor = R.armorMax; } },
  { id: 'dmgUp', name: '磨快牙口', desc: '本关我方伤害 +25%', apply: function(){ R.buffDmgMul = (R.buffDmgMul || 1) * 1.25; } },
  { id: 'atkSpeed', name: '上足发条', desc: '本关我方出手快 15%', apply: function(){ R.buffAtkMul = (R.buffAtkMul || 1) * 1.15; } },
  { id: 'energy', name: '备用电瓶', desc: '能量 +50', apply: function(){ R.energy = clamp(R.energy + 50, 0, R.energyMax); } },
  { id: 'parts', name: '零件补给', desc: '零件补满', apply: function(){ R.parts = R.partsMax; } },
  { id: 'repair', name: '紧急修理', desc: '全队恢复 25 点生命', apply: function(){
      for (var i = 0; i < R.units.length; i++){
        var u = R.units[i];
        if (u && u.alive) u.hp = Math.min(u.hpMax, u.hp + 25);
      }
    } }
];

function refreshCaps(){
  var capBonus = R.capBonus || 0;
  R.armorMax = CFG.armorMax + capBonus + (R.buffArmorMax || 0);
}

function openPick(){
  var pool = BUFF_DECK.slice();
  R.pick = [];
  for (var i = 0; i < 3 && pool.length; i++){
    R.pick.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  }
  /* 押注卡：押一笔金币赌本波无伤（金币不够就不出现） */
  var coins = (typeof SHOP !== 'undefined' && SHOP && typeof SHOP.coins === 'number') ? SHOP.coins : 0;
  if (coins >= 20 && !R.bet){
    var stake = Math.round(Math.max(10, Math.min(60, coins * 0.2)));
    (function(amt){
      R.pick.push({
        id: 'bet', name: '押注 ' + amt,
        desc: '押 ' + amt + ' 金币：本波全员无伤返 ' + (amt * 2) + '，掉血没收',
        apply: function(){
          if (typeof addCoins === 'function') addCoins(-amt);
          R.bet = { amount: amt, hp: betSnapshot() };
        }
      });
    })(stake);
  }

  S.phase = 'pick';
  sfx('pick');
}

function chooseBuff(idx){
  if (S.phase !== 'pick') return;
  var b = R.pick && R.pick[idx];
  if (!b) return;
  try { b.apply(); } catch (e) {}
  pushLog('补给：' + b.name);
  R.pick = null;
  S.phase = 'play';
  spawnWave(R.wave + 1);
  sfx('tool');
}

/* 覆盖原版的三选一绘制（它用的是 PACKS，已经不用了） */
drawPick = function(){
  var now = performance.now();
  ctx.fillStyle = 'rgba(16,12,24,.72)';
  ctx.fillRect(0, 0, W, H);
  txt('波间补给 · 三选一', W / 2, Math.round(H * 0.2), Math.round(W * 0.05), C.amber, 'center', true);
  txt('只在本关有效', W / 2, Math.round(H * 0.2) + 22, Math.max(10, Math.round(W * 0.03)), C.muted, 'center');

  var pad = L.pad, cw = W - pad * 2, ch = Math.round(H * 0.1), gap = Math.round(H * 0.014);
  var y0 = Math.round(H * 0.27);
  for (var i = 0; i < (R.pick || []).length; i++){
    var b = R.pick[i];
    var y = y0 + i * (ch + gap);
    rr(pad, y, cw, ch, 12);
    ctx.fillStyle = C.panel; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,172,80,.45)'; ctx.stroke();
    /* 图标（有 pixel 图标就画，没有就留白让文字自己撑） */
    var ic = iconImg('buff-' + b.id);
    var tx = pad + 14;
    if (ic){
      var isz = Math.round(ch * 0.62);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(ic, pad + 10, y + (ch - isz) / 2, isz, isz);
      ctx.restore();
      tx = pad + 14 + isz + 8;
    }
    txt(b.name, tx, y + Math.round(ch * 0.38), Math.round(W * 0.04), C.ink, 'left', true);
    txt(b.desc, tx, y + Math.round(ch * 0.7), Math.max(9, Math.round(W * 0.027)), C.muted, 'left');
    txt('选它', pad + cw - 14, y + Math.round(ch * 0.55), Math.max(11, Math.round(W * 0.034)), C.amber, 'right', true);
    HIT['pick' + i] = [pad, y, cw, ch];
  }
  txt('也可以按 1 / 2 / 3', W / 2, y0 + 3 * (ch + gap) + 18,
      Math.max(10, Math.round(W * 0.03)), C.muted, 'center');
};

/* 资源说明三页：点屏幕任意处翻页，翻完自动开打 */
/* ---- 三色拖动绑定 ---- */
var SNACK_RES = { 0: "energy", 1: "armor", 2: "parts" };
var FEED_DRAG = null;
var FEED_PT = null;
function allyAtPoint(px, py){
  var best = null, bestD = 1e9;
  for (var i = 0; i < (R.units || []).length; i++){
    var u = R.units[i];
    if (!u || !u.alive) continue;
    var dx2 = unitX(u) - px, dy2 = (unitY(u) - 26) - py;
    var d = dx2 * dx2 + dy2 * dy2;
    if (d < 46 * 46 && d < bestD){ bestD = d; best = u; }
  }
  return best;
}
function bindSnackTo(res, u){
  if (!R.feed) R.feed = { energy: -1, armor: -1, parts: -1 };
  for (var k in R.feed){ if (R.feed[k] === u.slot) R.feed[k] = -1; }
  R.feed[res] = u.slot;
  R.cancelFor = -1;
  var nm = { energy: "花生", armor: "饼干", parts: "瓜子" }[res] || res;
  floatText(nm + ' → ' + (u.name || '仓鼠'), unitX(u), unitY(u) - 54, '#ffd166', false);
  sfx('pick');
}
function clearBindings(slot){
  if (!R.feed) return 0;
  var n = 0;
  for (var k2 in R.feed){ if (R.feed[k2] === slot){ R.feed[k2] = -1; n++; } }
  if (n) sfx("tap");
  return n;
}
/* 合击手势轨道坐标映射（舞台内部安全绘制区） */
function comboQteScreenPt(pt){
  var ux = L.pad, uy = L.giftY, uw = W - L.pad * 2, uh = L.giftH;
  var gx = ux + 8, gy = uy + 52, gw = uw - 16, gh = Math.max(80, uh - 84);
  return [gx + pt[0] * gw, gy + pt[1] * gh];
}
function comboQteAdvance(qte, px, py){
  if (!qte || !qte.pts) return false;
  var hitR = 36;
  while (qte.step < qte.pts.length){
    var wp = comboQteScreenPt(qte.pts[qte.step]);
    var dx = px - wp[0], dy = py - wp[1];
    if (dx * dx + dy * dy <= hitR * hitR){
      qte.step++;
      sfx('tap');
    } else {
      break;
    }
  }
  if (qte.step >= qte.pts.length){
    var done = qte;
    R.comboQte = null;
    executeComboRecipe(done);
    return true;
  }
  return false;
}

/* 限时合击手势划轨交互（舞台区域内拦截拖动，棋盘区域仍可正常三消） */
canvas.addEventListener('pointerdown', function(e){
  try {
    if (S.phase !== 'play' || !L || !R.comboQte) return;
    var now = performance.now();
    if (now >= R.comboQte.t0 + R.comboQte.dur){ R.comboQte = null; return; }
    var rect = canvas.getBoundingClientRect();
    var px = e.clientX - rect.left, py = e.clientY - rect.top - SAFE_TOP;
    var ux = L.pad, uy = L.giftY, uw = W - L.pad * 2, uh = L.giftH;
    if (px >= ux - 6 && px <= ux + uw + 6 && py >= uy - 6 && py <= uy + uh + 10){
      R.comboQte.drawing = true;
      R.comboQte.step = 0;
      R.comboQte.trail = [[px, py]];
      comboQteAdvance(R.comboQte, px, py);
      if (e.preventDefault) e.preventDefault();
      e.stopImmediatePropagation();
    }
  } catch (err) {}
}, true);
canvas.addEventListener('pointermove', function(e){
  try {
    if (S.phase !== 'play' || !L || !R.comboQte || !R.comboQte.drawing) return;
    var now = performance.now();
    if (now >= R.comboQte.t0 + R.comboQte.dur){ R.comboQte = null; return; }
    var rect = canvas.getBoundingClientRect();
    var px = e.clientX - rect.left, py = e.clientY - rect.top - SAFE_TOP;
    R.comboQte.trail.push([px, py]);
    if (R.comboQte.trail.length > 48) R.comboQte.trail.shift();
    comboQteAdvance(R.comboQte, px, py);
    if (e.preventDefault) e.preventDefault();
    e.stopImmediatePropagation();
  } catch (err) {}
}, true);
function endComboQteStroke(){
  if (R.comboQte && R.comboQte.drawing){
    R.comboQte.drawing = false;
    R.comboQte.step = 0;
    R.comboQte.trail = [];
  }
}
canvas.addEventListener('pointerup', endComboQteStroke, true);
canvas.addEventListener('pointercancel', endComboQteStroke, true);

/* 棋盘拖动/按住列实时预览高亮（技能已改为满能自动释放，绝不拦截三消交换） */
canvas.addEventListener('pointerdown', function(e){
  try {
    if (S.phase !== 'play' || !L) return;
    if (R.focusTut) return;
    if (R.tut && R.tutSwap && !R.tutUlt) return;
    var rect = canvas.getBoundingClientRect();
    var px = e.clientX - rect.left, py = e.clientY - rect.top - SAFE_TOP;
    var cell = (typeof hitCell === 'function') ? hitCell(px, py) : null;
    R.dragCol = cell ? cell[1] : -1;
  } catch (err) {}
}, true);
canvas.addEventListener('pointermove', function(e){
  try {
    if (S.phase !== 'play' || R.dragCol < 0) return;
    var rect = canvas.getBoundingClientRect();
    var px = e.clientX - rect.left, py = e.clientY - rect.top - SAFE_TOP;
    var cell = (typeof hitCell === 'function') ? hitCell(px, py) : null;
    if (cell) R.dragCol = cell[1];
  } catch (err) {}
}, true);
canvas.addEventListener('pointerup', function(){ R.dragCol = -1; }, true);
canvas.addEventListener('pointercancel', function(){ R.dragCol = -1; }, true);

canvas.addEventListener('pointerdown', function(e){
  if (!(R.tut && R.tutSwap && !R.tutUlt)) return;
  try {
    R.tutRes = (R.tutRes | 0) + 1;
    if (R.tutRes >= TUT_RES.length){ R.tutRes = TUT_RES.length; R.tutUlt = true; }
    sfx('tap');
    if (e.preventDefault) e.preventDefault();
    e.stopImmediatePropagation();
  } catch (err) {}
}, true);

/* 首次集火教学交互：点击目标敌人直接锁定集火并关闭教学，点其它区域关闭教学 */
canvas.addEventListener('pointerdown', function(e){
  if (S.phase !== 'play' || !L || R.paused || !R.focusTut) return;
  try {
    var ft = R.focusTut;
    var now = performance.now();
    var rect = canvas.getBoundingClientRect();
    var px = (e.clientX - rect.left) * (W / Math.max(1, rect.width));
    var py = (e.clientY - rect.top) * (H / Math.max(1, rect.height)) - SAFE_TOP;
    var hitFoe = null, bestD = 1e9;
    var foes = aliveEnemies();
    for (var i = 0; i < foes.length; i++){
      var fo = foes[i];
      var fx = unitX(fo);
      var fy = unitY(fo) - Math.round(STAGE2.sprite * 0.42);
      var dx = px - fx, dy = py - fy;
      var rx = (fo === ft.foe) ? 46 : 36;
      var ry = (fo === ft.foe) ? 52 : 42;
      if (Math.abs(dx) <= rx && Math.abs(dy) <= ry){
        var d2 = dx * dx + dy * dy;
        if (d2 < bestD){ bestD = d2; hitFoe = fo; }
      }
    }
    if (hitFoe){
      R.focusFoe = hitFoe;
      R.focusAt = now;
      floatText('全队集火!', unitX(hitFoe), unitY(hitFoe) - 34, '#ff6b57', true);
      pushLog('全队集火：' + hitFoe.name);
      sfx('pick');
      markFocusTutSeen(ft.kind);
      R.focusTut = null;
    } else if (now - ft.t0 >= 250){
      markFocusTutSeen(ft.kind);
      R.focusTut = null;
      sfx('tap');
    }
    if (e.preventDefault) e.preventDefault();
    e.stopImmediatePropagation();
  } catch (err) {}
}, true);

/* 首次「爆产」大招教学：爆产能首次满 100% 时高亮引导，点击「爆产」立即释放并永久记录 */
var ULT_TUT_KEY = 'hamsterSnackFactory.ultTutSeen.v1';
var _ultTutSeenCache = null;
function isUltTutSeen(){
  if (_ultTutSeenCache !== null) return _ultTutSeenCache;
  try { _ultTutSeenCache = !!localStorage.getItem(ULT_TUT_KEY); } catch (e) { _ultTutSeenCache = false; }
  return _ultTutSeenCache;
}
function markUltTutSeen(){
  _ultTutSeenCache = true;
  try { localStorage.setItem(ULT_TUT_KEY, '1'); } catch (e) {}
}
function checkUltTutorial(now){
  if (R.ultTut) return true;
  if (isUltTutSeen()) return false;
  if (S.phase !== 'play' || R.paused || R.focusTut || R.comboQte || R.comboScene || R.intro) return false;
  if (ultBlocked() || !CFG || !CFG.ult || R.energy < CFG.ult.cost || !HIT.ult) return false;
  if (!aliveEnemies().length) return false;
  R.ultTut = { t0: now };
  return true;
}

canvas.addEventListener('pointerdown', function(e){
  if (S.phase !== 'play' || !L || R.paused || !R.ultTut) return;
  try {
    var ut = R.ultTut;
    var now = performance.now();
    var rect = canvas.getBoundingClientRect();
    var px = (e.clientX - rect.left) * (W / Math.max(1, rect.width));
    var py = (e.clientY - rect.top) * (H / Math.max(1, rect.height)) - SAFE_TOP;
    var hitUlt = false;
    if (HIT.ult){
      var ucx = HIT.ult[0] + HIT.ult[2] / 2, ucy = HIT.ult[1] + HIT.ult[3] / 2;
      var ur = Math.max(HIT.ult[2], HIT.ult[3]) * 0.78;
      if ((px - ucx) * (px - ucx) + (py - ucy) * (py - ucy) <= ur * ur) hitUlt = true;
    }
    if (hitUlt){
      markUltTutSeen();
      R.ultTut = null;
      if (typeof useUlt === 'function') useUlt();
    } else if (now - ut.t0 >= 280){
      markUltTutSeen();
      R.ultTut = null;
      sfx('tap');
    }
    if (e.preventDefault) e.preventDefault();
    e.stopImmediatePropagation();
  } catch (err) {}
}, true);

/* 点击舞台上的敌方老鼠：选中/取消全队集火目标（不拦截下方三消棋盘与暂停按钮） */
canvas.addEventListener('pointerdown', function(e){
  try {
    if (S.phase !== 'play' || !L || R.paused) return;
    if (R.comboQte && performance.now() < R.comboQte.t0 + R.comboQte.dur) return;
    if (R.tut && R.tutSwap && !R.tutUlt) return;
    var rect = canvas.getBoundingClientRect();
    var px = (e.clientX - rect.left) * (W / Math.max(1, rect.width));
    var py = (e.clientY - rect.top) * (H / Math.max(1, rect.height)) - SAFE_TOP;
    var f = floorRect();
    if (py < f.top - 52 || py > f.bottom + 18) return;
    var best = null, bestD = 1e9;
    var foes = aliveEnemies();
    for (var i = 0; i < foes.length; i++){
      var fo = foes[i];
      var fx = unitX(fo);
      var fy = unitY(fo) - Math.round(STAGE2.sprite * 0.42);
      var dx = px - fx, dy = py - fy;
      if (Math.abs(dx) <= 36 && Math.abs(dy) <= 42){
        var d2 = dx * dx + dy * dy;
        if (d2 < bestD){ bestD = d2; best = fo; }
      }
    }
    if (!best) return;
    if (R.focusFoe === best){
      R.focusFoe = null;
      floatText('取消集火', unitX(best), unitY(best) - 34, '#c6bcd8', false);
      sfx('tap');
    } else {
      R.focusFoe = best;
      R.focusAt = performance.now();
      floatText('全队集火!', unitX(best), unitY(best) - 34, '#ff6b57', true);
      pushLog('全队集火：' + best.name);
      sfx('pick');
    }
    if (e.preventDefault) e.preventDefault();
    e.stopImmediatePropagation();
  } catch (err) {}
}, true);

canvas.addEventListener('pointerdown', function(e){
  if (S.phase !== 'pick') return;
  try {
    var rect = canvas.getBoundingClientRect();
    var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
    for (var i = 0; i < 3; i++){
      if (HIT['pick' + i] && inRect(pt, HIT['pick' + i])){
        chooseBuff(i);
        if (e.preventDefault) e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
    }
  } catch (err) {}
}, true);

window.addEventListener('keydown', function(e){
  if (e.key === 'g' || e.key === 'G'){ R.showGrid = !R.showGrid; }
  if (S.phase !== 'pick') return;
  var k = '123'.indexOf(e.key);
  if (k >= 0) chooseBuff(k);
}, false);

/* ---------- 14. 接管三个原流程函数 ---------- */
var _rpgAfterResolve = afterResolve;
afterResolve = function(){
  if (S.phase !== 'play') return;
  if (S.anim) return;
  rpgTurn(R.stepThisTurn);
  R.stepThisTurn = false;
};

var _rpgTrySwap = trySwap;
trySwap = function(a, b){
  // 没有步数限制：只要小队还在，就能一直消
  var before = S.swapCount || 0;
  R.stepThisTurn = false;
  R.moveCombo = { rounds: 0, cells: 0, colScores: [0, 0, 0, 0, 0] };
  var ok = _rpgTrySwap.apply(null, arguments);
  var mc = R.moveCombo;
  R.moveCombo = null;
  if (ok && (S.swapCount || 0) > before) R.stepThisTurn = true;   // 有效交换（含连锁的那一手）
  if (ok && mc && mc.rounds >= 2){
    triggerBigClearCombo(mc.rounds, mc.colScores, mc.cells);
  }
  if (R.tut && ok && !R.tutSwap) R.tutSwap = true;                 // 教学关：第一次成功消除就开打
  return ok;
};

/* 工具在 RPG 里是"技能"：清格不再刷资源，改成直接结算伤害/能量（v4 §7）。
   否则 4 次工具的清盘量会变成几十点能量，两步就把整关清掉，步数形同虚设。 */
var _rpgUseTool = useTool;
useTool = function(id, cell){
  R.inTool = id;
  var res;
  try { res = _rpgUseTool.apply(null, arguments); }
  finally { R.inTool = null; }
  if (res === 'used'){
    if (id === 0){
      var foe = weakestEnemy();
      if (foe) hurtFoe(foe, 10, false);
      pushLog('液压冲压：单体 10');
    } else if (id === 1){
      R.energy = clamp(R.energy + 40, 0, R.energyMax);
      pushLog('仓鼠加餐：能量 +40');
    } else if (id === 2){
      var list = aliveEnemies();
      for (var i = 0; i < list.length; i++) hurtFoe(list[i], 15, false);
      pushLog('开箱爆裂：全场 15');
    }
    checkBattleEnd();
  }
  return res;
};

/* 原 startLevel 里是 var d = LEVELS[lv - 1] 取模板；LEVELS 只有 5 条，
   第 6 关起 d 是 undefined，d.steps 直接抛错（连过五关就崩）。
   RPG 层要跑无尽关卡，所以把"模板关卡号"夹回表内，建完场再把真关卡号写回 S.level。 */
function rpgTemplateLevel(lv){
  var n = LEVELS.length || 1;
  return ((Math.max(1, lv) - 1) % n) + 1;
}
/* 兜底：任何还在按 S.level 直取 LEVELS 的地方都不再越界 */
var _rpgCfg = cfg;
cfg = function(){
  return _rpgCfg.apply(null, arguments) || LEVELS[rpgTemplateLevel(S.level) - 1] || LEVELS[0];
};

/* ---------- 关卡随机事件（C） ----------
   每关 40% 概率抽一个，都是"有代价的甜头"，只改 mod、不改流程。 */
var EVENT_DECK = [
  { id: 'fault', name: '机器故障', desc: '产出 ×1.5，敌人出手快 20%',
    mod: { yieldMul: { energy: 1.5, armor: 1.5, parts: 1.5 }, chargeMul: 0.8 } },
  { id: 'overtime', name: '加班赶工', desc: '我方伤害 +20%，护甲上限 −15',
    mod: { dmgBonus: 0.2, armorMaxDelta: -15 } },
  { id: 'inspect', name: '突击质检', desc: '敌人血 +15%，通关多给 40 金币',
    mod: { hpMul: 1.15 }, coin: 40 }
];

function rollEvent(){
  if (R.eventRolled) return;
  R.eventRolled = true;
  /* 第一关先上教学，不加变数；越往后越爱出 */
  if (CHAPTER.tut || (S.level || 1) <= 1) return;
  var chance = (S.level >= 4) ? 0.45 : 0.28;
  if (Math.random() > chance) return;
  var e = EVENT_DECK[Math.floor(Math.random() * EVENT_DECK.length)];
  R.event = e;
  R.mod = Object.assign({}, R.mod || {});   /* 事件只改副本，别污染 game.json 的关卡表 */
  for (var k in e.mod){
    var v = e.mod[k];
    var isMul = (k === 'hpMul' || k === 'atkMul' || k === 'chargeMul');
    if (isMul && typeof v === 'number' && typeof R.mod[k] === 'number'){
      R.mod[k] = +(R.mod[k] * v).toFixed(3);      /* 倍率叠乘，不覆盖 */
    } else {
      R.mod[k] = v;
    }
  }
  if (e.coin) R.eventCoin = e.coin;
  if (e.mod.dmgBonus) R.buffDmgMul = (R.buffDmgMul || 1) * (1 + e.mod.dmgBonus);
  pushLog('随机事件：' + e.name + '（' + e.desc + '）');
  R.banner = { text: e.name + '·' + e.desc, t0: performance.now(), holdMs: 3200 };
}

var _rpgStartLevel = startLevel;
startLevel = function(lv){
  var real = Math.max(1, Math.round(Number(lv) || SHOP.level || S.level || 1));
  applyLevelCfg(real);   // 先按关卡把配置写好，再建战场
  var res = _rpgStartLevel.call(null, rpgTemplateLevel(real));
  S.level = real;        // 真关卡号：顶栏 / 商店 / 战斗都按它走
  // 没有步数限制：stepsMax = 0 表示不限（原 LEVELS 只保留关卡名）
  S.stepsMax = 0;
  S.steps = 0;
  S.tools = (CHAPTER.tools || [1, 1, 1]).slice();
  S.arm = -1;
  rpgResetBattle();
  R.overclockBonus = 0;
  if (typeof SHOP !== 'undefined' && SHOP && SHOP.nextBuff){
    var nb = SHOP.nextBuff;
    SHOP.nextBuff = null;
    if (typeof shopSave === 'function') shopSave();
    if (nb === 'fullShield'){
      for (var nbi = 0; nbi < R.units.length; nbi++){
        var nbu = R.units[nbi];
        if (nbu && nbu.alive && nbu.shieldMax) nbu.shield = nbu.shieldMax;
      }
      pushLog('奇遇祝福生效：全队开局满护盾！');
    } else if (nb === 'overclock'){
      R.buffAtkMul = (R.buffAtkMul || 1) * 1.30;
      if (R.mod) R.mod.atkMul = (R.mod.atkMul || 1) * 1.20;
      R.overclockBonus = 40;
      pushLog('流水线超频：我方攻速+30%，敌攻+20%，过关+40金币！');
    }
  }
  S.phase = 'play';
  S.hintOpen = false;
  if (R.mod && R.mod.note) pushLog(R.mod.note);
  R.eventRolled = false;
  R.event = null;
  R.eventCoin = 0;
  rollEvent();
  /* 开场：教学关先停住等玩家第一次三消；其它关 5 秒倒计时，期间把本关特色浮在上方 */
  R.intro = null;
  R.paused = false;
  R.tutSwap = false;
  R.tutUlt = false;
  R.tutMove = null;
  R.tutT0 = 0;
  R.tutRes = 0;                       /* 资源说明当前是第几页（0..2，翻完置 tutUlt） */
  R.tut = !!CHAPTER.tut;              /* 教学关：先停住，等玩家滑一次 */
  R.focusTut = null;
  if (!R.tut && CHAPTER.brief){
    R.intro = { t0: performance.now(), dur: 5000 };
  }
  return res;
};

/* ---------- 15. 舞台：左右对峙的走位制（M6-5，去掉卡片） ----------
   我方在左、敌方在右，都站在同一条地面线上，靠 x 坐标真的走过去贴身。
   没有卡片框：只有角色本体 + 头顶血条 + 脚下的名字。以后接美术就是替换
   drawUnitSprite() 里画的那张图，位置/血条/名字都不用改。
   竖屏 390 宽：一排最多 5 只，站位间距 42px，两侧在中间地带交火。 */
/* 角色显示尺寸：贴图是 16×16，这里给整数倍放大。
   rules.unitSize 控制（32 = 16×2 经典像素比例，默认；48 = ×3；64 = ×4 偏大）。 */
var UNIT_SIZE = (function(){
  var v = Number((RULES && RULES.unitSize) || 32);
  if (!isFinite(v) || v < 16) v = 32;
  return Math.round(Math.max(16, Math.min(96, v)));
})();

var STAGE2 = {
  sprite: UNIT_SIZE,                    // 角色基准尺寸（贴图按这个尺寸 NEAREST 绘制）
  pitch: Math.round(UNIT_SIZE * ((RULES && typeof RULES.stagePitch === 'number') ? RULES.stagePitch : 0.82)),
  reach: Math.round(UNIT_SIZE * ((RULES && typeof RULES.stageReach === 'number') ? RULES.stageReach : 1.1)),
  groundPad: 150,                       // 地面线距舞台底部的距离（下面留给战况/资源条）
  jitter: Math.round(UNIT_SIZE * 0.28)  // 前后错开的深度差：奇偶站位分成前后两列
};

/* ---------- 舞台地面：角色在这个矩形里自由走（x / y 两个轴） ---------- */
function floorRect(){
  var pad = 12;
  var safeTop = L.giftY + 122;
  var safeBottom = L.giftY + L.giftH - 54;
  var box = {
    left: L.pad + pad,
    right: W - L.pad - pad,
    top: safeTop,
    bottom: Math.max(safeTop + 48, safeBottom)
  };
  /* rules.floor：编辑器里拖出来的地面范围（相对舞台的 0–1 比例），但始终受安全区保护不压顶栏/底条 */
  var cf = (RULES && RULES.floor) ? RULES.floor : null;
  if (cf){
    var fw = W - L.pad * 2, fh = L.giftH;
    if (typeof cf.top === 'number') box.top = Math.max(safeTop, L.giftY + Math.round(fh * cf.top));
    if (typeof cf.bottom === 'number') box.bottom = Math.min(safeBottom, L.giftY + Math.round(fh * cf.bottom));
    if (typeof cf.left === 'number') box.left = L.pad + Math.round(fw * cf.left);
    if (typeof cf.right === 'number') box.right = L.pad + Math.round(fw * cf.right);
  }
  if (box.bottom < box.top + 48) box.bottom = box.top + 48;
  return box;
}
function floorYRange(){
  var f = floorRect();
  return { top: f.top, bottom: f.bottom, h: Math.max(1, f.bottom - f.top) };
}
/* 远近缩放：靠下的（近处）大一点，靠上的（远处）小一点 */
/* 角色统一大小（不做近大远小）：只保留一个常量钩子，需要时再改 */
var UNIT_SCALE = 1;
function depthScale(y){ return UNIT_SCALE; }
/* 开场站位：优先读 game.json 的 rules.formation（0–1 归一化坐标，可直接手改）；
   没配就退回"左半/右半 + 两列多行"的老公式。 */
function formationAt(side, idx){
  var list = (RULES && RULES.formation) ? RULES.formation[side] : null;
  if (!list || !list.length) return null;
  var p = list[idx % list.length];
  return (p && p.length >= 2) ? p : null;
}
function homePos(idx, isFoe, total, o){
  var f = floorRect(), r = floorYRange();
  var midX = (f.left + f.right) / 2;
  var halfW = Math.max(70, (f.right - f.left) * 0.5);
  var guard = Math.round(STAGE2.sprite * 0.42);
  /* 按职业射程直接落在对应排（前排近战 / 中排法术 / 后排远程），避免开场远程站前排 */
  if (o && typeof rangeBandOf === 'function'){
    var band = rangeBandOf(o);
    var bx;
    if (band === 'far'){
      bx = isFoe ? (f.right - Math.max(30, guard + 4)) : (f.left + Math.max(30, guard + 4));
    } else if (band === 'mid'){
      bx = isFoe ? (midX + Math.round(halfW * 0.52)) : (midX - Math.round(halfW * 0.52));
    } else {
      var isTank = !!(o.tank || o.cls === 'tank' || o.type === 'crate');
      var off = isTank ? 22 : 32;
      bx = isFoe ? (midX + off) : (midX - off);
    }
    var by = (typeof bandYOf === 'function') ? bandYOf(o, isFoe, f) : (r.top + r.h * 0.5);
    return { x: bx, y: by };
  }
  total = Math.max(1, total || (CFG.slots || 5));
  var col = idx % 2, row = Math.floor(idx / 2);
  var rows = Math.max(1, Math.ceil(total / 2));
  var k = rows > 1 ? row / (rows - 1) : 0.5;
  var y = r.top + r.h * (0.18 + 0.66 * k);
  var x = isFoe ? (f.right - 34 - col * 44) : (f.left + 34 + col * 44);
  return { x: x, y: y };
}
/* 初始站位夹在"守卫带"内，避免第一帧就贴边 */
function ensurePosClamped(o, f){
  if (!o) return;
  var guard = Math.round(STAGE2.sprite * 0.42);
  o.x = clamp(o.x, f.left + guard, f.right - guard);
  o.y = clamp(o.y, f.top + 6, f.bottom - 4);
}

function ensurePos(o, idx, isFoe, total){
  if (!o) return;
  if (typeof o.x !== 'number' || typeof o.y !== 'number'){
    var p = homePos(idx, isFoe, total, o);
    o.x = p.x; o.y = p.y;
  }
}
function unitX(o){ return (o && typeof o.x === 'number') ? o.x : W / 2; }
function unitY(o){ return (o && typeof o.y === 'number') ? o.y : floorYRange().bottom; }

/* 兼容旧调用（浮字 / 弹道锚点都走这两个） */
function stageXOf(u, isFoe){ return u ? unitX(u) : W / 2; }
function stageYOf(u, isFoe){ return u ? unitY(u) - STAGE2.sprite * 0.45 : floorYRange().bottom; }
/* 伤害飘字的锚点：单位卡中心 / 敌方卡中心 */

/* ---------- 车间地板背景：有纵深的 2D 地面，角色在上面自由走 ----------
   纯绘制，不参与任何判定。远处暗、近处亮，地砖线从消失点发散，
   两侧摆机箱和管道当布景，让 x/y 两轴移动有空间感。 */
/* 舞台背景图：构建时由 studio 注入成 window.GAME.assets.stage_bg（data URL） */
var BG_IMG = null;
/* 八章专属可爱零食工厂 16-bit 像素画舞台（stage-bg-1 ~ stage-bg-8，与大地图楼层 1:1 共用） */
var CHAPTER_STAGE_BG = [1, 2, 3, 4, 5, 6, 7, 8];
function currentChapterIdx(){
  var lv = Math.max(1, (R && R.cfg && R.cfg.level) || (S && S.level) || 1);
  return Math.floor((lv - 1) / 3) % CHAPTER_STAGE_BG.length;
}
function stageBgImg(){
  if (typeof artFromMap === "function"){
    var bgId = CHAPTER_STAGE_BG[currentChapterIdx()] || 1;
    var img = artFromMap(unitArtMap(), ['stage-bg-' + bgId]);
    if (!img) img = artFromMap(unitArtMap(), ['stage-bg']);
    if (img) return img;
  }
  var src = (typeof window !== 'undefined' && window.GAME && window.GAME.assets)
    ? window.GAME.assets.stage_bg : null;
  if (src){
    if (!BG_IMG){
      BG_IMG = new Image();
      BG_IMG.__ready = false;
      BG_IMG.onload = function(){ BG_IMG.__ready = true; };
      BG_IMG.src = src;
    }
    if (BG_IMG.__ready) return BG_IMG;
  }
  return null;
}

/* 站位标尺：按 G 键（或 __grid(true)）打开，画 0.1 归一化网格 + 当前 formation 的落点 */
function drawFormationGrid(){
  var f = floorRect(), r = floorYRange();
  var i, t, gx, gy2;
  ctx.save();
  ctx.strokeStyle = 'rgba(120,220,255,.28)';
  ctx.lineWidth = 1;
  ctx.font = Math.max(7, Math.round(W * 0.019)) + 'px sans-serif';
  ctx.fillStyle = 'rgba(120,220,255,.75)';
  for (i = 0; i <= 10; i++){
    t = i / 10;
    gx = f.left + (f.right - f.left) * t;
    gy2 = r.top + r.h * t;
    ctx.beginPath(); ctx.moveTo(gx, r.top); ctx.lineTo(gx, r.bottom); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(f.left, gy2); ctx.lineTo(f.right, gy2); ctx.stroke();
    ctx.fillText(t.toFixed(1), gx + 1, r.bottom - 2);
    ctx.fillText(t.toFixed(1), f.left + 1, gy2 - 1);
  }
  function dot(side, isFoe){
    var list = (RULES && RULES.formation && RULES.formation[side]) || [];
    for (var k = 0; k < list.length; k++){
      var px = f.left + (f.right - f.left) * list[k][0];
      var py = r.top + r.h * list[k][1];
      ctx.strokeStyle = isFoe ? 'rgba(255,120,120,.9)' : 'rgba(120,255,170,.9)';
      ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = isFoe ? 'rgba(255,120,120,.9)' : 'rgba(120,255,170,.9)';
      ctx.fillText(side + k, px + 6, py + 3);
    }
  }
  dot('ally', false); dot('foe', true);
  ctx.restore();
}

/* 八章主题可爱零食工厂战斗舞台（与大地图 B1~B8 1:1 视觉对齐，纯程序像素画缓存，0 KB 新增图片）：
   0 B1 饼干烘焙坊 · 1 B2 坚果打包屋 · 2 B3 冰淇淋冷柜 · 3 B4 草莓奶油工坊
   4 B5 焦糖布丁厨房 · 5 B6 抹茶甜品茶室 · 6 B7 蓝莓星光糖果屋 · 7 B8 蜂蜜芝士城堡 */
var STAGE_FLOOR_PAL = [
  { wall: '#42281d', wall2: '#543324', trim: '#df9246', top: '#4a2f22', bot: '#281913', grid: 'rgba(255,218,150,.11)', atmos: 'bakery' },
  { wall: '#322844', wall2: '#3f3354', trim: '#a38bd4', top: '#3c3152', bot: '#201a2e', grid: 'rgba(230,214,255,.10)', atmos: 'pack' },
  { wall: '#1c354c', wall2: '#254561', trim: '#70c5f0', top: '#244561', bot: '#132738', grid: 'rgba(184,236,255,.12)', atmos: 'icecream' },
  { wall: '#421e36', wall2: '#542746', trim: '#f082ac', top: '#4a243e', bot: '#261221', grid: 'rgba(255,194,217,.12)', atmos: 'berry' },
  { wall: '#452414', wall2: '#59301a', trim: '#eb9642', top: '#4d2a16', bot: '#29150b', grid: 'rgba(255,210,122,.12)', atmos: 'pudding' },
  { wall: '#1b3b2a', wall2: '#244d37', trim: '#6fd193', top: '#234a35', bot: '#12291d', grid: 'rgba(176,255,204,.11)', atmos: 'matcha' },
  { wall: '#1c244a', wall2: '#263161', trim: '#7aa8ff', top: '#242e5c', bot: '#121833', grid: 'rgba(180,218,255,.12)', atmos: 'candy' },
  { wall: '#3d2c12', wall2: '#523b18', trim: '#f2c144', top: '#473416', bot: '#261b0b', grid: 'rgba(255,230,130,.13)', atmos: 'cheese' }
];
var STAGE_BG_CACHE = {};

function makeOffscreenCanvas(w, h){
  var c = (typeof wx !== 'undefined' && wx && typeof wx.createCanvas === 'function')
    ? wx.createCanvas() : document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function getChapterStageCanvas(chIdx, boxW, boxH){
  var w = Math.max(64, Math.round(boxW));
  var h = Math.max(64, Math.round(boxH));
  var key = chIdx + '_' + w + '_' + h;
  if (STAGE_BG_CACHE[key]) return STAGE_BG_CACHE[key];
  var c = makeOffscreenCanvas(w, h);
  var g = c.getContext('2d');
  var pal = STAGE_FLOOR_PAL[chIdx] || STAGE_FLOOR_PAL[0];
  var wallH = Math.round(h * 0.48);
  var topPad = 24; /* 留给顶部章节标题条 */

  function sn(v){ return Math.floor(v / 2) * 2; }
  function pr(x, y, rw, rh, col){ g.fillStyle = col; g.fillRect(sn(x), sn(y), Math.max(2, sn(rw)), Math.max(2, sn(rh))); }
  function pb(x, y, rw, rh, fill, border, hi){
    pr(x, y, rw, rh, border || '#181020');
    pr(x + 2, y + 2, rw - 4, rh - 4, fill);
    if (hi) pr(x + 2, y + 2, rw - 4, 2, hi);
  }

  /* 1. 墙面底色渐变 */
  var wg = g.createLinearGradient(0, 0, 0, wallH);
  wg.addColorStop(0, pal.wall);
  wg.addColorStop(1, pal.wall2);
  g.fillStyle = wg;
  g.fillRect(0, 0, w, wallH);

  /* 2. 各章专属可爱零食工厂布景（与地图楼层 1:1 对齐） */
  if (chIdx === 0){
    /* B1 饼干烘焙坊：暖砖墙 + 彩色三角彩旗 + 中央仓鼠耳曲奇烤炉 + 两侧曲奇饼干叠叠乐 */
    for (var by = topPad; by < wallH - 6; by += 12){
      var bo = (((by - topPad) / 12) % 2 === 0) ? 0 : 12;
      for (var bx = 4 + bo; bx < w - 16; bx += 24){
        pr(bx, by, 22, 10, '#2c1711');
        pr(bx + 2, by + 2, 18, 6, ((bx + by) % 36 === 0) ? '#6e3d2b' : '#593122');
      }
    }
    var fCols = ['#ff8fa3', '#ffd166', '#8ef5b4', '#8cd4ff'];
    pr(4, topPad + 2, w - 8, 2, '#1a1020');
    for (var fi = 0; fi < Math.floor((w - 16) / 18); fi++){
      var flx = 10 + fi * 18, fc = fCols[fi % 4];
      pr(flx, topPad + 4, 10, 4, fc); pr(flx + 2, topPad + 8, 6, 4, fc); pr(flx + 4, topPad + 12, 2, 2, fc);
    }
    /* 中央仓鼠耳曲奇烤炉 */
    var ovW = 62, ovH = Math.min(46, wallH - topPad - 18);
    var ovX = sn(w / 2 - ovW / 2), ovY = wallH - ovH - 4;
    pb(ovX + 6, ovY - 10, 14, 12, '#c77c44', '#1a101c', '#f0b67a');
    pr(ovX + 10, ovY - 6, 6, 6, '#ff9ebb');
    pb(ovX + ovW - 20, ovY - 10, 14, 12, '#c77c44', '#1a101c', '#f0b67a');
    pr(ovX + ovW - 16, ovY - 6, 6, 6, '#ff9ebb');
    pb(ovX, ovY, ovW, ovH, '#7a452d', '#1a101c', '#f0b478');
    pr(ovX + 14, ovY + 12, 34, ovH - 18, '#1a0c0a');
    pr(ovX + 18, ovY + 18, 26, ovH - 24, '#f2782e');
    pr(ovX + 22, ovY + 22, 18, Math.max(6, ovH - 28), '#ffe878');
    /* 左右曲奇饼干堆 */
    var ckX = [22, w - 58];
    for (var c0 = 0; c0 < 2; c0++){
      var cx0 = ckX[c0], cy0 = wallH - 22;
      pb(cx0, cy0, 34, 16, '#d9984c', '#1a101c', '#ffd58a');
      pr(cx0 + 6, cy0 + 6, 4, 4, '#4a2614'); pr(cx0 + 20, cy0 + 8, 4, 4, '#4a2614');
      pb(cx0 + 6, cy0 - 12, 22, 12, '#e6a85c', '#1a101c', '#ffe4a8');
      pr(cx0 + 14, cy0 - 8, 4, 4, '#4a2614');
    }
  } else if (chIdx === 1){
    /* B2 坚果打包屋：柔紫木板墙 + 顶部小串灯线 + 木质零食架（蝴蝶结大礼盒 + 花生麻袋） */
    for (var wx = 12; wx < w - 6; wx += 22){
      pr(wx, topPad, 2, wallH - topPad, 'rgba(18,12,32,0.34)');
      pr(wx + 2, topPad, 2, wallH - topPad, 'rgba(180,160,230,0.09)');
    }
    pr(6, topPad + 4, w - 12, 2, '#1d152e');
    for (var si = 0; si < 3; si++){
      var rw = Math.min(76, Math.floor((w - 36) / 3));
      var rx = sn(12 + si * ((w - 24 - rw) / 2));
      var rh = Math.min(54, wallH - topPad - 14), ry = wallH - rh - 4;
      pr(rx, ry, 4, rh, '#241710'); pr(rx + rw - 4, ry, 4, rh, '#241710');
      pr(rx + 2, ry, 2, rh, '#a87042'); pr(rx + rw - 4, ry, 2, rh, '#a87042');
      pr(rx, ry + Math.round(rh * 0.5), rw, 4, '#241710');
      pr(rx + 2, ry + Math.round(rh * 0.5), rw - 4, 2, '#d49a62');
      /* 蝴蝶结礼盒 */
      var gCol = si === 1 ? '#ff8fb1' : '#7ac7f0';
      pb(rx + 6, ry + 6, 24, 20, gCol, '#1a1226', null);
      pr(rx + 16, ry + 6, 4, 20, '#ffe169'); pr(rx + 6, ry + 14, 24, 4, '#ffe169');
      pr(rx + 12, ry + 2, 4, 4, '#ffe169'); pr(rx + 20, ry + 2, 4, 4, '#ffe169');
      /* 花生麻袋 */
      pb(rx + rw - 28, ry + 8, 22, 18, '#e6ba7a', '#1a1226', '#fff0c7');
      pr(rx + rw - 22, ry + 4, 10, 4, '#c78c44');
      pr(rx + rw - 22, ry + 14, 8, 6, '#b86e2e');
      /* 下层爪印零食箱 */
      pb(rx + 8, ry + Math.round(rh * 0.5) + 6, 26, 18, '#d49650', '#1a1226', '#f7ca88');
      pr(rx + 18, ry + Math.round(rh * 0.5) + 12, 6, 4, '#ff9ebb');
      pb(rx + rw - 28, ry + Math.round(rh * 0.5) + 8, 20, 16, '#6ec497', '#1a1226', '#a8f0c8');
    }
  } else if (chIdx === 2){
    /* B3 冰淇淋冷柜：薄荷冰蓝条纹墙 + 顶部奶油雪檐 + 双球冰淇淋甜筒 + 中央彩虹雪糕柜 */
    for (var px3 = 8; px3 < w - 8; px3 += 20){
      g.fillStyle = 'rgba(130,215,255,0.11)';
      g.fillRect(px3, topPad, 10, wallH - topPad);
    }
    pr(0, topPad, w, 8, '#e8f8ff');
    for (var sc = 4; sc < w - 10; sc += 18){
      pr(sc, topPad + 8, 12, 6, '#d4f1ff');
      pr(sc + 2, topPad + 14, 8, 4, '#a8e2ff');
    }
    var icX = [28, w - 56];
    for (var ii = 0; ii < 2; ii++){
      var ix = icX[ii], iy = wallH - 52;
      pr(ix + 4, iy + 24, 18, 6, '#e0a254'); pr(ix + 6, iy + 30, 14, 6, '#cc8a3d');
      pr(ix + 8, iy + 36, 10, 6, '#b5742c'); pr(ix + 10, iy + 42, 6, 6, '#995e1f');
      pb(ix + 2, iy + 12, 22, 14, '#9ef0d0', '#142333', '#d9fff0');
      pb(ix + 4, iy, 18, 14, '#ff9ebb', '#142333', '#ffd9e6');
      pr(ix + 11, iy - 4, 4, 4, '#ff4d6d');
    }
    var cabX = sn(w / 2) - 42, cabY = wallH - 46;
    pb(cabX, cabY, 84, 42, '#2c597a', '#142333', '#94ddff');
    pr(cabX + 6, cabY + 8, 72, 22, '#bfefff');
    var pCols = ['#ff8fa3', '#ffe07d', '#8ef5b4', '#b8a6ff', '#ffad70'];
    for (var pi = 0; pi < 5; pi++){
      pr(cabX + 12 + pi * 12, cabY + 12, 8, 12, pCols[pi]);
      pr(cabX + 15 + pi * 12, cabY + 24, 2, 4, '#d49a62');
    }
  } else if (chIdx === 3){
    /* B4 草莓奶油工坊：粉白竖条纹墙 + 顶部奶油裱花 + 中央双层草莓大蛋糕 + 左右粉色甜甜圈 */
    for (var qx = 8; qx < w - 8; qx += 20){
      g.fillStyle = 'rgba(255,175,205,0.12)';
      g.fillRect(qx, topPad, 10, wallH - topPad);
    }
    pr(0, topPad, w, 6, '#fff0f5');
    for (var cr = 4; cr < w - 10; cr += 16) pr(cr, topPad + 6, 10, 6, '#ffc2d9');
    var ckX4 = sn(w / 2);
    pb(ckX4 - 36, wallH - 30, 72, 26, '#ffe8f0', '#241020', '#ffffff');
    pr(ckX4 - 34, wallH - 18, 68, 6, '#ff7aa2');
    pb(ckX4 - 24, wallH - 48, 48, 20, '#fff2f7', '#241020', '#ffffff');
    pr(ckX4 - 22, wallH - 40, 44, 4, '#ff9ebb');
    for (var sb = -1; sb <= 1; sb++){
      pr(ckX4 + sb * 12 - 4, wallH - 58, 8, 10, '#ff476f');
      pr(ckX4 + sb * 12 - 2, wallH - 60, 4, 2, '#6fd193');
    }
    var dnX = [42, w - 42];
    for (var di = 0; di < 2; di++){
      var dx = dnX[di], dy = wallH - 36;
      pb(dx - 16, dy - 16, 32, 32, '#e6a863', '#241020', null);
      pr(dx - 14, dy - 14, 28, 18, '#ff8fb8');
      pr(dx - 5, dy - 5, 10, 10, pal.wall2);
      pr(dx - 10, dy - 10, 4, 2, '#ffe07d'); pr(dx + 4, dy - 8, 4, 2, '#9ef0d0');
    }
  } else if (chIdx === 4){
    /* B5 焦糖布丁厨房：华夫饼格纹墙 + 顶部滴落焦糖淋酱 + 中央Q弹巨型焦糖布丁 + 左右蜂蜜华夫饼堆 */
    for (var wx5 = 12; wx5 < w - 10; wx5 += 24) pr(wx5, topPad, 2, wallH - topPad, 'rgba(26,12,6,0.34)');
    for (var wy5 = topPad + 16; wy5 < wallH - 4; wy5 += 18) pr(4, wy5, w - 8, 2, 'rgba(26,12,6,0.30)');
    pr(0, topPad, w, 8, '#c76822'); pr(0, topPad, w, 2, '#ffc470');
    for (var dr = 8; dr < w - 12; dr += 22){
      var drH = 6 + ((dr * 3) % 8);
      pr(dr, topPad + 8, 8, drH, '#b55919');
      pr(dr + 2, topPad + 8, 2, Math.max(2, drH - 2), '#ffbe66');
    }
    var pdX = sn(w / 2), pdY = wallH - 6;
    pr(pdX - 38, pdY - 4, 76, 6, '#fff4e0');
    pb(pdX - 28, pdY - 36, 56, 32, '#ffd666', '#211008', '#fff0a8');
    pr(pdX - 26, pdY - 38, 52, 10, '#8c3d12');
    pr(pdX - 20, pdY - 28, 8, 6, '#8c3d12'); pr(pdX + 10, pdY - 28, 8, 8, '#8c3d12');
    pr(pdX - 4, pdY - 44, 8, 6, '#ff4d6d');
    var wfX = [22, w - 58];
    for (var wi = 0; wi < 2; wi++){
      var fx = wfX[wi], fy = wallH - 28;
      pb(fx, fy, 36, 24, '#d98c38', '#211008', '#ffd280');
      pr(fx + 6, fy + 6, 8, 4, '#995818'); pr(fx + 20, fy + 6, 8, 4, '#995818');
      pr(fx + 6, fy + 14, 8, 4, '#995818'); pr(fx + 20, fy + 14, 8, 4, '#995818');
    }
  } else if (chIdx === 5){
    /* B6 抹茶甜品茶室：日式木格窗 + 垂坠嫩叶小白花 + 中央抹茶瑞士卷 + 左右三色马卡龙塔 */
    for (var gx = 24; gx < w - 16; gx += 44){
      pr(gx, topPad, 4, wallH - topPad, '#102419');
      pr(gx + 2, topPad, 2, wallH - topPad, '#4e8a64');
    }
    pr(6, topPad + 28, w - 12, 4, '#3e7352');
    for (var vf = 12; vf < w - 16; vf += 26){
      pr(vf, topPad + 2, 10, 6, '#56c284');
      pr(vf + 4, topPad + 8, 6, 6, '#8ef5b4');
      pr(vf + 6, topPad + 4, 4, 4, '#fff7d6');
    }
    var mrX = sn(w / 2), mrY = wallH - 32;
    pb(mrX - 32, mrY, 64, 28, '#48a868', '#102419', '#8ef5b4');
    pb(mrX - 12, mrY + 4, 24, 20, '#fff7e6', '#102419', null);
    pr(mrX - 4, mrY + 10, 8, 6, '#48a868');
    var mcX = [24, w - 58], mcCols = ['#ff9ebb', '#ffe07d', '#7ee8a8'];
    for (var mi = 0; mi < 2; mi++){
      for (var mk = 0; mk < 3; mk++){
        var mw = 32 - mk * 4, mx0 = mcX[mi] + mk * 2, my0 = wallH - 16 - mk * 12;
        pb(mx0, my0, mw, 10, mcCols[mk], '#102419', null);
        pr(mx0 + 2, my0 + 4, mw - 4, 2, '#fff8eb');
      }
    }
  } else if (chIdx === 6){
    /* B7 蓝莓星光糖果屋：星空墙 + 棉花糖云 + 左右巨型彩色棒棒糖 + 中央玻璃星星糖果罐 */
    for (var st = 0; st < 14; st++){
      pr(14 + ((st * 37) % Math.max(20, w - 28)), topPad + 6 + ((st * 19) % Math.max(16, wallH - topPad - 18)),
        2, 2, st % 2 === 0 ? '#ffe88a' : '#a8d8ff');
    }
    for (var cl = 0; cl < 3; cl++){
      var clx = sn(w * (0.20 + cl * 0.30)) - 22;
      pr(clx + 6, topPad + 2, 32, 10, '#eef6ff');
      pr(clx, topPad + 6, 44, 8, '#d6eaff');
    }
    var lpX = [42, w - 42];
    for (var li7 = 0; li7 < 2; li7++){
      var lpx = lpX[li7], lpy = wallH - 36;
      pr(lpx - 2, lpy + 12, 4, 22, '#fff4e6');
      pb(lpx - 16, lpy - 16, 32, 32, li7 === 0 ? '#ff8fb8' : '#7ae8ff', '#141833', null);
      pr(lpx - 12, lpy - 12, 24, 4, '#fff7d6');
      pr(lpx - 8, lpy - 4, 16, 4, '#ffe07d');
      pr(lpx - 4, lpy + 4, 8, 4, '#fff7d6');
    }
    var jarX = sn(w / 2) - 26, jarY = wallH - 46;
    pr(jarX + 8, jarY - 6, 36, 8, '#ffd166');
    pb(jarX, jarY, 52, 42, '#283d73', '#a8d8ff', '#ffffff');
    var cCols = ['#ff8fa3', '#ffe07d', '#8ef5b4', '#9ce0ff', '#d4a6ff'];
    for (var cd = 0; cd < 8; cd++){
      pr(jarX + 8 + (cd % 4) * 10, jarY + 16 + Math.floor(cd / 4) * 10, 6, 6, cCols[cd % 5]);
    }
  } else {
    /* B8 蜂蜜芝士城堡：暖金蜂巢墙 + 顶部滴落蜂蜜 + 中央仓鼠皇冠芝士拱门 + 左右大孔芝士山 */
    for (var hx = 14; hx < w - 16; hx += 28){
      for (var hy = topPad + 12; hy < wallH - 16; hy += 18){
        pb(hx + (((hy / 18) % 2) * 12), hy, 14, 12, '#4a3515', '#7d5b22', null);
      }
    }
    pr(0, topPad, w, 8, '#f2b830');
    for (var hd = 10; hd < w - 12; hd += 20){
      var hdH = 6 + ((hd * 5) % 8);
      pr(hd, topPad + 8, 8, hdH, '#e8a825');
      pr(hd + 2, topPad + 8, 2, Math.max(2, hdH - 2), '#fff099');
    }
    var vCx = sn(w / 2), vH = Math.min(48, wallH - topPad - 18), vY = wallH - vH - 4;
    pr(vCx - 12, vY - 10, 24, 10, '#ffd84d');
    pr(vCx - 12, vY - 14, 4, 4, '#fff4a8'); pr(vCx - 2, vY - 16, 4, 6, '#fff4a8'); pr(vCx + 8, vY - 14, 4, 4, '#fff4a8');
    pb(vCx - 30, vY, 60, vH, '#f2c144', '#1f1508', '#fff2a6');
    pr(vCx - 14, vY + 12, 28, vH - 14, '#24180a');
    pr(vCx - 24, vY + 8, 6, 6, '#c78c1c'); pr(vCx + 18, vY + 18, 6, 6, '#c78c1c');
    var chX = [18, w - 58];
    for (var si8 = 0; si8 < 2; si8++){
      var sx = chX[si8], sy = wallH - 18;
      pb(sx, sy, 40, 14, '#f2c144', '#1c1308', '#fff2a6');
      pr(sx + 8, sy + 4, 6, 4, '#c4891a'); pr(sx + 24, sy + 6, 6, 4, '#c4891a');
      pb(sx + 6, sy - 12, 28, 12, '#ffd866', '#1c1308', '#fff7c2');
      pr(sx + 16, sy - 8, 6, 4, '#cc9220');
    }
  }

  /* 3. 墙脚厚像素甜品踢脚线 + 战斗地板渐变 */
  pr(0, wallH - 4, w, 4, '#140c1c');
  pr(0, wallH, w, 4, pal.trim);
  pr(0, wallH, w, 2, 'rgba(255,248,230,0.45)');
  var flg = g.createLinearGradient(0, wallH + 4, 0, h);
  flg.addColorStop(0, pal.top);
  flg.addColorStop(1, pal.bot);
  g.fillStyle = flg;
  g.fillRect(0, wallH + 4, w, h - wallH - 4);

  STAGE_BG_CACHE[key] = c;
  return c;
}

function drawFloorBg(now, bx, by, bw, bh){
  var f = floorRect();
  var chIdx = currentChapterIdx();
  var pal = STAGE_FLOOR_PAL[chIdx] || STAGE_FLOOR_PAL[0];
  var boxW = Math.max(64, Math.round(bw - 2));
  var boxH = Math.max(64, Math.round(bh - 2));
  var img = stageBgImg();
  var wallH = Math.round(boxH * 0.48);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (img && img.width > 0 && img.height > 0){
    /* 用 16-bit 可爱像素画舞台图按 cover 方式铺满，顶部略对齐，保证后墙萌系甜品主景与中下方宽敞战场完整呈现 */
    ctx.beginPath();
    ctx.rect(bx + 1, by + 1, boxW, boxH);
    ctx.clip();
    var iw = img.width, ih = img.height;
    var scale = Math.max(boxW / iw, boxH / ih);
    var dw = Math.round(iw * scale), dh = Math.round(ih * scale);
    var dx = Math.round(bx + 1 + (boxW - dw) / 2);
    var dy = Math.round(by + 1 + Math.min(0, (boxH - dh) * 0.18));
    ctx.drawImage(img, dx, dy, dw, dh);
    /* 轻度压暗层：让明亮甜品舞台上的仓鼠、敌人血条与飘字同样清晰利落 */
    var dimA = (chIdx === 2) ? 0.24 : (chIdx === 7 || chIdx === 4 ? 0.18 : 0.14);
    ctx.fillStyle = 'rgba(16,12,26,' + dimA + ')';
    ctx.fillRect(bx + 1, by + 1, boxW, boxH);
  } else {
    var stageC = getChapterStageCanvas(chIdx, boxW, boxH);
    ctx.drawImage(stageC, bx + 1, by + 1, boxW, boxH);
  }

  /* 章节专属可爱动态点缀 */
  if (pal.atmos === 'bakery' || pal.atmos === 'pudding'){
    ctx.fillStyle = pal.atmos === 'pudding' ? 'rgba(255,214,102,0.58)' : 'rgba(255,224,135,0.50)';
    for (var bf = 0; bf < 9; bf++){
      var bfx = bx + 16 + ((bf * 57 + Math.floor(Math.sin(now * 0.002 + bf) * 10)) % Math.max(20, boxW - 32));
      var bfy = by + boxH - 14 - ((bf * 37 + Math.floor(now * 0.020)) % Math.max(20, boxH - 36));
      ctx.fillRect(Math.floor(bfx / 2) * 2, Math.floor(bfy / 2) * 2, 2, 2);
    }
  } else if (pal.atmos === 'pack'){
    /* 顶部彩色小串灯柔和眨眼 */
    var bCols = ['#ffe07d', '#ff9ebb', '#9ef0c0', '#9cd8ff'];
    for (var bi = 0; bi < Math.floor((boxW - 20) / 22); bi++){
      var blink = ((Math.floor(now / 360) + bi) % 3) !== 0;
      ctx.fillStyle = blink ? bCols[bi % 4] : '#403857';
      ctx.fillRect(bx + 14 + bi * 22, by + 30, 6, 6);
    }
  } else if (pal.atmos === 'icecream'){
    ctx.fillStyle = 'rgba(235,250,255,0.68)';
    for (var sf = 0; sf < 12; sf++){
      var sfx = bx + 10 + ((sf * 43 + Math.floor(now * 0.014)) % Math.max(20, boxW - 20));
      var sfy = by + 26 + ((sf * 31 + Math.floor(now * 0.022)) % Math.max(20, boxH - 34));
      ctx.fillRect(Math.floor(sfx / 2) * 2, Math.floor(sfy / 2) * 2, 2, 2);
    }
  } else if (pal.atmos === 'berry'){
    for (var ht = 0; ht < 8; ht++){
      var htx = bx + 18 + ((ht * 53 + Math.floor(Math.sin(now * 0.002 + ht) * 8)) % Math.max(20, boxW - 36));
      var hty = by + boxH - 16 - ((ht * 29 + Math.floor(now * 0.016)) % Math.max(20, boxH - 40));
      ctx.fillStyle = (ht % 2 === 0) ? 'rgba(255,168,204,0.72)' : 'rgba(255,240,248,0.65)';
      ctx.fillRect(Math.floor(htx / 2) * 2, Math.floor(hty / 2) * 2, 2, 2);
    }
  } else if (pal.atmos === 'matcha'){
    for (var gf = 0; gf < 10; gf++){
      var gfx = bx + 14 + ((gf * 49 + Math.floor(Math.sin(now * 0.0018 + gf) * 14)) % Math.max(20, boxW - 28));
      var gfy = by + 26 + ((gf * 29 + Math.floor(now * 0.014)) % Math.max(20, boxH - 36));
      ctx.fillStyle = (gf % 2 === 0) ? 'rgba(255,214,230,0.68)' : 'rgba(150,255,190,0.62)';
      ctx.fillRect(Math.floor(gfx / 2) * 2, Math.floor(gfy / 2) * 2, 2, 2);
    }
  } else if (pal.atmos === 'candy'){
    for (var cf = 0; cf < 10; cf++){
      if (((Math.floor(now / 260) + cf) % 3) === 0) continue;
      var cfx = bx + 14 + ((cf * 53) % Math.max(20, boxW - 28));
      var cfy = by + 28 + ((cf * 23) % Math.max(20, wallH - 30));
      ctx.fillStyle = (cf % 2 === 0) ? '#ffe88a' : '#9ee4ff';
      ctx.fillRect(Math.floor(cfx / 2) * 2, Math.floor(cfy / 2) * 2, 2, 2);
    }
  } else if (pal.atmos === 'cheese'){
    ctx.fillStyle = 'rgba(255,236,140,0.68)';
    for (var vf = 0; vf < 10; vf++){
      if (((Math.floor(now / 240) + vf) % 3) === 0) continue;
      var vfx = bx + 16 + ((vf * 61) % Math.max(20, boxW - 32));
      var vfy = by + 28 + ((vf * 37) % Math.max(20, boxH - 36));
      ctx.fillRect(Math.floor(vfx / 2) * 2, Math.floor(vfy / 2) * 2, 2, 2);
    }
  }
  ctx.restore();

  /* 仅在底图未加载时画兜底透视格线（16-bit 像素画舞台自带手绘木板/棋盘/榻榻米地砖） */
  if (!(img && img.width > 0)){
    ctx.save();
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    var vx = (f.left + f.right) / 2, vy = by + 1 + wallH + 4;
    for (var i = -5; i <= 5; i++){
      var ex = vx + i * ((f.right - f.left) / 9);
      ctx.beginPath(); ctx.moveTo(vx, vy); ctx.lineTo(ex, f.bottom); ctx.stroke();
    }
    for (var k = 1; k <= 4; k++){
      var t = k / 4, yy2 = vy + (f.bottom - vy) * t * t;
      ctx.beginPath(); ctx.moveTo(f.left, yy2); ctx.lineTo(f.right, yy2); ctx.stroke();
    }
    ctx.restore();
  }

  /* 轻暗角：聚焦中间战场 */
  var vg = ctx.createRadialGradient((bx + bx + bw) / 2, by + bh * 0.54, bh * 0.34,
                                    (bx + bx + bw) / 2, by + bh * 0.54, bh * 0.98);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(8,6,14,.28)');
  ctx.fillStyle = vg;
  ctx.fillRect(bx + 1, by + 1, bw - 2, bh - 2);
}

function drawFloorBgFallback(now){
  var f = floorRect(), r = floorYRange();
  var horizon = f.top + Math.round(r.h * 0.10);

  var g = ctx.createLinearGradient(0, horizon, 0, f.bottom);
  g.addColorStop(0, '#191426');
  g.addColorStop(0.55, '#221c31');
  g.addColorStop(1, '#2c2440');
  ctx.fillStyle = g;
  ctx.fillRect(f.left, horizon, f.right - f.left, f.bottom - horizon);

  ctx.fillStyle = 'rgba(232,172,80,.12)';
  ctx.fillRect(f.left, horizon - 2, f.right - f.left, 2);

  var vx = (f.left + f.right) / 2, vy = horizon;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,.05)';
  ctx.lineWidth = 1;
  for (var i = -5; i <= 5; i++){
    var bx = vx + i * ((f.right - f.left) / 9);
    ctx.beginPath(); ctx.moveTo(vx, vy); ctx.lineTo(bx, f.bottom); ctx.stroke();
  }
  for (var k = 1; k <= 5; k++){
    var t = k / 5;
    var yy = vy + (f.bottom - vy) * t * t;
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.05 - 0.005 * k).toFixed(3) + ')';
    ctx.beginPath(); ctx.moveTo(f.left, yy); ctx.lineTo(f.right, yy); ctx.stroke();
  }
  ctx.restore();

  function box(bx, by, bw, bh, col){
    rr(bx, by, bw, bh, 2);
    ctx.fillStyle = col; ctx.fill();
  }
  box(f.left + 2, horizon + 6, 16, 22, 'rgba(18,14,28,.85)');
  box(f.left + 20, horizon + 14, 10, 14, 'rgba(24,19,36,.8)');
  box(f.right - 18, horizon + 4, 16, 26, 'rgba(18,14,28,.85)');
  box(f.right - 26, horizon + 18, 8, 12, 'rgba(24,19,36,.8)');
  ctx.strokeStyle = 'rgba(70,60,92,.7)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(f.left + 6, horizon - 6); ctx.lineTo(f.left + 6, horizon + 8);
  ctx.moveTo(f.right - 8, horizon - 6); ctx.lineTo(f.right - 8, horizon + 10);
  ctx.stroke();
  var pulse = 0.5 + 0.5 * Math.sin(now / 900);
  ctx.fillStyle = 'rgba(232,172,80,' + (0.35 + 0.35 * pulse) + ')';
  ctx.beginPath(); ctx.arc(f.left + 10, horizon + 6, 1.8, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(f.right - 10, horizon + 6, 1.8, 0, Math.PI * 2); ctx.fill();

  var vg = ctx.createRadialGradient((f.left + f.right) / 2, (horizon + f.bottom) / 2, r.h * 0.25,
                                    (f.left + f.right) / 2, (horizon + f.bottom) / 2, r.h * 1.15);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(8,6,14,.55)');
  ctx.fillStyle = vg;
  ctx.fillRect(f.left, horizon, f.right - f.left, f.bottom - horizon);
}

/* 倍率徽章：×2.4 连 3 —— 涨的时候亮一下，掉的时候变红抖一下 */
function drawMultBadge(x, y, w){
  var now = performance.now();
  var m = multNow();
  var hot = (R.multPop || 0) > now;
  var hurt = (R.multHurt || 0) > now;
  var col = m >= 3 ? '#ffd166' : (m >= 1.8 ? '#e8ac50' : '#d5cde6');
  if (hurt) col = '#ff8a75';
  var fs = Math.max(10, Math.round(W * 0.03));
  var label = '×' + m.toFixed(1);
  var bw = Math.round(fs * 3.8), bh = Math.round(fs * 1.75);
  var bx = x + w - bw - 4, by = y;
  rr(bx, by, bw, bh, bh / 2);
  ctx.fillStyle = hurt ? 'rgba(95,28,24,.82)' : (hot ? 'rgba(72,50,18,.84)' : 'rgba(14,10,22,.76)');
  ctx.fill();
  ctx.lineWidth = hot || hurt ? 2 : 1;
  ctx.strokeStyle = col;
  ctx.stroke();
  ctx.save();
  if (hurt) ctx.translate(Math.sin(now / 40) * 1.5, 0);
  txt(label, bx + bw * 0.36, by + bh * 0.68, fs, col, 'center', true);
  txt('连', bx + bw * 0.78, by + bh * 0.68, Math.round(fs * 0.74), '#b9aecb', 'center');
  ctx.restore();
}

function drawStage(){
  var x = L.pad, y = L.giftY, w = W - L.pad * 2, h = L.giftH;
  var now = performance.now();
  /* 震屏：整块舞台一起抖，越重抖得越厉害（纯绘制偏移，不影响命中与点击） */
  var shk = shakeOffset(now);
  ctx.save();
  if (shk.x || shk.y) ctx.translate(shk.x, shk.y);

  rr(x, y, w, h, 12);
  ctx.fillStyle = C.panel; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.line; ctx.stroke();

  /* ---------- 地面：一块有纵深的"车间地板"，角色在这个矩形里两轴自由走 ---------- */
  drawFloorBg(now, x, y, w, h);
  if (R.showGrid) drawFormationGrid();

  /* 舞台顶栏（画在背景图之上，不再被 drawFloorBg 盖住）：左=章节，右=波次 + 双方数量 */
  var hdrH = Math.round(SZ.title) + 12;
  ctx.save();
  rr(x + 1, y + 1, w - 2, hdrH, 11);
  ctx.fillStyle = 'rgba(14,10,22,.68)';
  ctx.fill();
  ctx.restore();
  txt(CHAPTER.name, x + 10, y + SZ.title + 4, SZ.title, '#e9e2f5', 'left', true);
  var allyCount = 0, foeCount = 0;
  for (var ai = 0; ai < R.units.length; ai++) if (R.units[ai]) allyCount++;
  for (var fi = 0; fi < R.enemies.length; fi++) if (R.enemies[fi]) foeCount++;
  txt('第 ' + (R.wave + 1) + '/' + R.waveTotal + ' 波 · 我 ' + allyCount + ' / 敌 ' + foeCount,
      x + w - 10, y + SZ.title + 4, SZ.title, '#d5cde6', 'right', true);

  /* 我方空位的脚印：没有卡片，就用地面上的虚线脚印提示"这儿能站人" */
  for (var e = 0; e < (CFG.slots || 5); e++){
    if (R.units[e]) continue;
    var hp2 = homePos(e, false, CFG.slots || 5);
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(130,120,155,.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(hp2.x, hp2.y, 12 * depthScale(hp2.y), 4 * depthScale(hp2.y), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /* 所有角色按 y 排序后一起画：靠后的（y 小）先画，靠前的压上去 */
  var list = [];
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u) continue;
    ensurePos(u, i, false, CFG.slots || 5);
    list.push({ o: u, foe: false });
  }
  for (var j = 0; j < R.enemies.length; j++){
    var foe = R.enemies[j];
    if (!foe) continue;
    ensurePos(foe, j, true, R.enemies.length);
    list.push({ o: foe, foe: true });
  }
  list.sort(function(a, b){ return unitY(a.o) - unitY(b.o); });
  for (var k = 0; k < list.length; k++){
    /* 释放合击动画期间仅隐藏参与本次合击的仓鼠（纯视觉隐藏，受击逻辑照常），未参与合击的队友保持可见 */
    if (!list[k].foe && R.comboScene && R.comboScene.units && R.comboScene.units.indexOf(list[k].o) >= 0) continue;
    drawUnitSprite(list[k].o, list[k].foe, now);
  }

  drawShots(now);
  drawBlastFx(now);
  drawFeedOverlay();
  drawFxLayer(now);

  /* 排队条：舞台右下横排 */
  drawQueueRow(x + w - SZ.ult - 20, y + h - 18);

  /* 底部：已移除旧版冗余的「护甲 / 零件」公共条（零食已直连喂给每只个体仓鼠），仅保留右下角「爆产」大招按钮 */
  drawUltButton(x + w - SZ.ult - 10, y + h - SZ.ult - 8, now);

  /* 战况 / 横幅合一栏：紧贴舞台顶栏下方；有波次/Boss/自爆横幅时直接原地亮金/红金播报，绝不挡仓鼠 */
  var logTop = y + hdrH + 4;
  var bannerShown = false;
  if (R.banner){
    var hold = R.banner.holdMs || 1200;
    var bAge = now - R.banner.t0;
    if (bAge > hold){
      R.banner = null;
    } else {
      var bp = bAge / hold;
      var bAlpha = bp < 0.75 ? 1 : Math.max(0, (1 - (bp - 0.75) / 0.25));
      var bPillW = Math.max(120, (w - 16) - 76);
      var bPillH = 20;
      var isBossB = !!R.banner.boss;
      ctx.save();
      ctx.globalAlpha = bAlpha;
      rr(x + 8, logTop, bPillW, bPillH, 10);
      ctx.fillStyle = isBossB ? 'rgba(92,18,24,0.95)' : 'rgba(48,34,14,0.92)'; ctx.fill();
      ctx.lineWidth = isBossB ? 1.6 : 1.2; ctx.strokeStyle = isBossB ? '#ff6b6b' : '#ffd466'; ctx.stroke();
      var bText = String(R.banner.text || '').replace(/·/g, ' · ');
      var bFs = Math.max(9, SZ.log);
      ctx.font = '700 ' + bFs + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      var bMaxW = bPillW - 18;
      if (ctx.measureText(bText).width > bMaxW){
        while (bText.length > 4 && ctx.measureText(bText + '…').width > bMaxW) bText = bText.slice(0, -1);
        bText += '…';
      }
      txt(bText, x + 8 + bPillW / 2, logTop + 14, bFs, '#ffe694', 'center', true);
      ctx.restore();
      bannerShown = true;
    }
  }
  if (!bannerShown){
    drawBattleLog(x + 8, logTop + 20, w - 16, 1);
  }
  drawMultBadge(x + 8, logTop + 1, w - 16);

  /* 飘字 */
  for (var f = R.floats.length - 1; f >= 0; f--){
    var ft = R.floats[f];
    var age = now - ft.t0;
    if (age > ft.max){ R.floats.splice(f, 1); continue; }
    var p = age / ft.max;
    ctx.save();
    ctx.globalAlpha = 1 - p * p;
    var fy = ft.y - 18 * p;
    if (ft.icon && ft.kind === 'skill'){
      var simg = (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), ['skill-' + ft.icon]) : null;
      if (simg){
        var isz2 = 16;
        ctx.drawImage(simg, Math.round(ft.x - isz2 / 2), Math.round(fy - isz2 - 2), isz2, isz2);
        fy += 9;
      }
    }
    txt(ft.text, ft.x, ft.y - 18 * p, ft.big ? SZ.float - 1 : Math.max(8, SZ.float - 3), ft.col, 'center', true);
    ctx.restore();
  }
  ctx.restore();
}

/* 车间背景：一条传送带 + 中间加工中心 + 右侧鼠帮管道口。
   纯装饰，不参与任何判定，作用是把舞台中段的空白填出"厂"的味道。 */
function drawFactoryBackdrop(x, y, w, h, beltY, now){
  /* 传送带 */
  ctx.fillStyle = 'rgba(255,255,255,.045)';
  ctx.fillRect(x + 8, beltY - 5, w - 16, 10);
  var n = Math.floor((w - 20) / 24);
  for (var i = 0; i < n; i++){
    ctx.fillStyle = 'rgba(255,255,255,.08)';
    ctx.fillRect(x + 12 + i * 24, beltY - 3, 11, 6);
  }

  /* 中间加工中心：齿轮 + 双向流动箭头 */
  var cx = W / 2, cy = beltY + Math.round(h * 0.11);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((now / 3400) % (Math.PI * 2));
  ctx.strokeStyle = 'rgba(255,255,255,.09)';
  ctx.lineWidth = 3;
  for (var t = 0; t < 8; t++){
    var a = t * Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 11, Math.sin(a) * 11);
    ctx.lineTo(Math.cos(a) * 17, Math.sin(a) * 17);
    ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(0, 0, 9, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();

  /* 左侧：我方出货口（三条短线） */
  ctx.strokeStyle = 'rgba(159,198,255,.22)';
  ctx.lineWidth = 2;
  for (var s = 0; s < 3; s++){
    var sx = x + 14 + s * 7, sy = cy - 8 + s * 7;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + 10, sy); ctx.stroke();
  }
  /* 右侧：鼠帮管道口（一段管子 + 三个齿） */
  var px = x + w - 22;
  ctx.fillStyle = 'rgba(217,109,85,.16)';
  rr(px - 6, cy - 13, 24, 26, 6); ctx.fill();
  ctx.strokeStyle = 'rgba(217,109,85,.45)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(px, cy - 9); ctx.lineTo(px + 12, cy - 9); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(px, cy); ctx.lineTo(px + 12, cy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(px, cy + 9); ctx.lineTo(px + 12, cy + 9); ctx.stroke();
}

/* 接管原礼盒面板：draw() 里调的是 drawGiftPanel，这里直接换绑 */
drawGiftPanel = drawStage;

/* ---------- 5列直连仓鼠头像条（紧贴棋盘上方，一一对应 0..4 列） ---------- */
var COL_CLS_TAG = { tank: '盾', blade: '战', shot: '射', hex: '法', care: '辅' };
function drawColHamsterBar(){
  if (S.phase !== 'play' && S.phase !== 'pick' && S.phase !== 'win' && S.phase !== 'lose') return;
  if (!L || L.colBarY === undefined || !L.colBarH) return;
  var now = performance.now();
  var units = R.units || [];
  var flashes = R.colFlash || [];
  var cs = L.cs;
  var baseCy = L.colBarY;
  var ch = L.colBarH - 3;
  var prevCol = activePreviewCol();
  /* 检查当前是否有合击（QTE 待划轨或演出中），高亮对应参与列仓鼠 */
  var comboSlots = null, comboCol = '#ffe066';
  var activeComboUnits = (R.comboQte && R.comboQte.castUnits) ? R.comboQte.castUnits
                       : (R.comboScene && R.comboScene.units ? R.comboScene.units : null);
  if (activeComboUnits && activeComboUnits.length){
    comboSlots = {};
    comboCol = (R.comboQte && R.comboQte.col) ? R.comboQte.col : '#ffe066';
    for (var ci = 0; ci < activeComboUnits.length; ci++){
      if (activeComboUnits[ci] && activeComboUnits[ci].slot !== undefined){
        comboSlots[activeComboUnits[ci].slot] = true;
      }
    }
  }

  for (var c = 0; c < N; c++){
    var cx = L.boardX + c * cs + 2;
    var cw = cs - 4;
    var u = units[c] || null;
    var alive = !!(u && u.alive);
    var fl = flashes[c];
    var flAge = fl ? (now - fl.t0) : 9999;
    var flOn = fl && flAge >= 0 && flAge < 750;
    var flFade = flOn ? (1 - flAge / 750) : 0;
    var atkBoosted = alive && colAtkFactor(u) > 1;
    var hpPct0 = alive ? clamp((u.hp || 0) / Math.max(1, u.hpMax || 1), 0, 1) : 1;
    var enVal = alive ? (u.skillEng || 0) : 0;
    var skillReady = alive && enVal >= 99.99;
    var skillNear = alive && enVal >= 75 && !skillReady;
    var lowHp = alive && hpPct0 < 0.38;
    var isPreview = (prevCol === c);
    var inCombo = !!(alive && comboSlots && comboSlots[c]);

    /* 满能量或参与合击时整张头像卡微微向上跳动 */
    var bounceY = (inCombo || skillReady) ? Math.round(Math.abs(Math.sin(now / 135 + c * 0.7)) * (inCombo ? 4.5 : 3.5)) : 0;
    var cy = baseCy - bounceY;
    var pulse = 0.55 + 0.45 * Math.sin(now / 160 + c * 0.8);

    ctx.save();
    if (comboSlots && !inCombo && alive) ctx.globalAlpha = 0.52;
    /* 卡片底板（像素斜切风） */
    rr(cx, cy, cw, ch, 6);
    ctx.fillStyle = alive ? (inCombo ? '#42301e' : (skillReady ? '#3a2e1e' : (lowHp ? '#391f2a' : '#2b223d'))) : '#211a30';
    ctx.fill();

    /* 状态呼吸底色：合击参与 > 满技金光 > 残血红警 > 拖动预览 > 消除闪光 */
    if (inCombo){
      ctx.save();
      ctx.globalAlpha = 0.24 + 0.20 * pulse;
      rr(cx + 1, cy + 1, cw - 2, ch - 2, 5);
      ctx.fillStyle = comboCol;
      ctx.fill();
      ctx.restore();
    } else if (skillReady){
      ctx.save();
      ctx.globalAlpha = 0.16 + 0.14 * pulse;
      rr(cx + 1, cy + 1, cw - 2, ch - 2, 5);
      ctx.fillStyle = '#ffd466';
      ctx.fill();
      ctx.restore();
    } else if (lowHp){
      ctx.save();
      ctx.globalAlpha = 0.14 + 0.16 * pulse;
      rr(cx + 1, cy + 1, cw - 2, ch - 2, 5);
      ctx.fillStyle = '#f05c50';
      ctx.fill();
      ctx.restore();
    } else if (isPreview){
      ctx.save();
      ctx.globalAlpha = 0.16;
      rr(cx + 1, cy + 1, cw - 2, ch - 2, 5);
      ctx.fillStyle = '#fff0c2';
      ctx.fill();
      ctx.restore();
    }
    if (flOn){
      ctx.save();
      ctx.globalAlpha = 0.24 * flFade;
      rr(cx + 1, cy + 1, cw - 2, ch - 2, 5);
      ctx.fillStyle = fl.color || '#ffd166';
      ctx.fill();
      ctx.restore();
    }

    /* 顶部 1px 高光线 */
    ctx.fillStyle = alive ? 'rgba(255,255,255,0.13)' : 'rgba(255,255,255,0.04)';
    ctx.fillRect(cx + 4, cy + 1, cw - 8, 1);

    /* 边框优先级：合击参与 > 满技金框 > 拖动预览亮框 > 残血红警 > 消除亮色 > 攻↑绿框 > 将满微金 > 常态 */
    var borderCol = inCombo ? comboCol
                  : (skillReady ? '#ffe066'
                  : (isPreview ? '#fff2b2'
                  : (lowHp ? '#f05c50'
                  : (flOn ? (fl.color || '#ffd166')
                  : (atkBoosted ? '#79c98a'
                  : (skillNear ? '#c9a64d' : (alive ? '#554973' : '#3a3150')))))));
    var borderW = inCombo ? (2.2 + 0.6 * pulse)
                : (skillReady ? (1.8 + 0.6 * pulse)
                : (isPreview ? 2.0
                : (lowHp ? (1.5 + 0.5 * pulse)
                : (flOn ? 1.8 : (atkBoosted || skillNear ? 1.4 : 1)))));
    rr(cx, cy, cw, ch, 6);
    ctx.lineWidth = borderW;
    ctx.strokeStyle = borderCol;
    ctx.stroke();
    if (inCombo){
      var hbw = 26, hbh = 12, hbx = cx + cw - hbw - 2, hby = cy - 5;
      rr(hbx, hby, hbw, hbh, 6);
      ctx.fillStyle = comboCol; ctx.fill();
      txt('合击', hbx + hbw / 2, hby + 9, 7.5, '#1e1628', 'center', true);
    }

    /* 底部指向本列的小三角，一眼看懂"这一列喂给上面这只鼠" */
    var tx = Math.round(cx + cw * 0.5);
    var ty = cy + ch;
    ctx.beginPath();
    ctx.moveTo(tx - 4, ty - 1);
    ctx.lineTo(tx + 4, ty - 1);
    ctx.lineTo(tx, ty + 4);
    ctx.closePath();
    ctx.fillStyle = borderCol;
    ctx.fill();

    if (u){
      var sp = Math.min(30, ch - 6);
      var sx = cx + 3;
      var sy = cy + Math.round((ch - sp) / 2);
      var art = (typeof unitArtImg === 'function') ? unitArtImg(unitArtKey(u), false, u, now) : null;
      ctx.save();
      if (!alive) ctx.globalAlpha = 0.32;
      ctx.imageSmoothingEnabled = false;
      if (art && art.complete && art.naturalWidth > 0){
        ctx.drawImage(art, sx, sy, sp, sp);
      } else {
        /* 无图兜底：圆形仓鼠色块 */
        ctx.fillStyle = '#e8ac50';
        ctx.beginPath();
        ctx.arc(sx + sp / 2, sy + sp / 2, sp * 0.38, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      var bx = sx + sp + 4;
      var bw = Math.max(14, cw - sp - 9);
      if (alive){
        /* 右上状态标：满技⚡点放 > 残血急盾 > 瓜子攻↑ > 职业简称 */
        if (skillReady){
          txt('满能', bx + bw / 2, cy + 12, 9, '#fff099', 'center', true);
        } else if (lowHp){
          txt('急盾', bx + bw / 2, cy + 12, 9, '#ff867c', 'center', true);
        } else if (atkBoosted){
          txt('攻↑', bx + bw / 2, cy + 12, 9, '#8ee09c', 'center', true);
        } else {
          var clsTag = COL_CLS_TAG[u.cls] || '工';
          txt(clsTag, bx + bw / 2, cy + 12, 9, skillNear ? '#f0d27a' : '#bfb5d4', 'center', true);
        }

        /* 三条微状态条：HP(绿) / 护盾(蓝) / 技能能量(金) */
        var hpPct = hpPct0;
        var shPct = clamp((u.shield || 0) / Math.max(1, u.shieldMax || 1), 0, 1);
        var enPct = clamp(enVal / 100, 0, 1);
        var barH = 4;
        var y1 = cy + 16, y2 = cy + 23, y3 = cy + 30;

        /* HP */
        ctx.fillStyle = '#171222'; ctx.fillRect(bx, y1, bw, barH);
        if (hpPct > 0){
          ctx.fillStyle = hpPct < 0.38 ? '#f05c50' : '#69c882';
          ctx.fillRect(bx, y1, Math.max(2, Math.round(bw * hpPct)), barH);
        }
        /* Shield */
        ctx.fillStyle = '#171222'; ctx.fillRect(bx, y2, bw, barH);
        if (shPct > 0){
          ctx.fillStyle = '#7ec0ff';
          ctx.fillRect(bx, y2, Math.max(2, Math.round(bw * shPct)), barH);
        }
        /* Skill Energy */
        ctx.fillStyle = '#171222'; ctx.fillRect(bx, y3, bw, barH);
        if (enPct > 0){
          ctx.fillStyle = enPct >= 0.99 ? '#fff4a8' : '#ffd166';
          ctx.fillRect(bx, y3, Math.max(2, Math.round(bw * enPct)), barH);
        }
      } else {
        txt('退场', bx + bw / 2, cy + Math.round(ch * 0.58), 9, '#8b80a0', 'center', false);
      }
    } else {
      var capNow = (typeof fieldCap === 'function') ? fieldCap() : 5;
      if (c >= capNow){
        var uLv = c === 2 ? 2 : (c === 3 ? 4 : 6);
        txt(uLv + '关解锁', cx + cw / 2, cy + Math.round(ch * 0.58), 8.5, '#685e82', 'center', false);
      } else {
        txt('空位', cx + cw / 2, cy + Math.round(ch * 0.58), 9, '#7a7094', 'center', false);
      }
    }

    /* 消除飘字标签（+盾 / +技 / +攻） */
    if (flOn && fl.tag){
      ctx.save();
      ctx.globalAlpha = Math.min(1, flFade * 1.4);
      var py = cy - 4 - Math.round((1 - flFade) * 14);
      var tw = Math.max(28, fl.tag.length * 10 + 10);
      rr(tx - tw / 2, py - 12, tw, 15, 7);
      ctx.fillStyle = 'rgba(20,15,30,0.92)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = fl.color || '#ffd166'; ctx.stroke();
      txt(fl.tag, tx, py - 1, 9, fl.color || '#ffd166', 'center', true);
      ctx.restore();
    }

    ctx.restore();
  }
}

function dashBox(x, y, w, h, r){
  ctx.save();
  if (ctx.setLineDash) ctx.setLineDash([4, 4]);
  rr(x, y, w, h, r);
  ctx.lineWidth = 1; ctx.strokeStyle = '#4a4160'; ctx.stroke();
  ctx.restore();
}

function drawBattleLog(x, bottomY, w, rows){
  rows = rows || 3;
  if (rows === 1){
    var pillH = 20;
    var pillY = bottomY - pillH;
    var pillW = Math.max(120, w - 76);   /* 给右侧倍率徽章留位 */
    rr(x, pillY, pillW, pillH, 10);
    ctx.fillStyle = 'rgba(14,10,22,.68)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.10)'; ctx.stroke();
    var line1 = R.log[R.log.length - 1] || '消掉零食，把力气送进车间';
    if (line1.length > 18) line1 = line1.slice(0, 17) + '…';
    txt('战况', x + 7, pillY + 14, SZ.log, '#ffd98a', 'left', true);
    txt('· ' + line1, x + 34, pillY + 14, SZ.log, '#d8d0e8', 'left');
    return;
  }
  var lineH = 12;
  var boxH = rows * lineH + 18;
  var boxY = bottomY - boxH;
  rr(x, boxY, w, boxH, 8);
  ctx.fillStyle = 'rgba(14,10,22,.64)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.stroke();
  txt('战况', x + 8, boxY + 12, SZ.log, '#ffd98a', 'left', true);
  var start = Math.max(0, R.log.length - rows);
  for (var i = 0; i < rows; i++){
    var line = R.log[start + i];
    if (!line && i === 0) line = '消掉零食，把力气送进车间';
    if (!line) continue;
    txt('· ' + line, x + 8, boxY + 12 + (i + 1) * lineH, SZ.log, '#d5cde6', 'left');
  }
}

/* 增援：横排在舞台右下，不再和敌方卡抢右边缘的竖排位置 */
function drawQueueRow(rightX, bottomY){
  if (!R.queue.length) return;
  var n = Math.min(4, R.queue.length);
  var w = n * (SZ.queue + 2) - 2;
  txt('增援 ' + R.queue.length, rightX, bottomY - SZ.queue - 3, SZ.log, '#c99', 'right');
  for (var i = 0; i < n; i++){
    var qx = rightX - w + i * (SZ.queue + 2);
    rr(qx, bottomY - SZ.queue, SZ.queue, SZ.queue, 5);
    ctx.fillStyle = 'rgba(217,109,85,.12)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(217,109,85,.35)'; ctx.stroke();
    drawFoeArt(qx + 2, bottomY - SZ.queue + 2, SZ.queue - 4, R.queue[i]);
  }
}

/* 工厂仪表风格的资源条：金属边框 + 分段刻槽 + 大号数值 + 小图标 */
function drawStrip(x, y, w, label, val, max, col){
  var v = Math.max(0, Math.round(val));
  var h = SZ.stripH;
  var ratio = clamp(val / Math.max(1, max), 0, 1);

  /* 外框（深槽） */
  rr(x - 1, y - 1, w + 2, h + 2, (h + 2) / 2);
  ctx.fillStyle = 'rgba(12,9,18,.88)'; ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(232,172,80,.4)';
  ctx.stroke();

  /* 底色 */
  rr(x, y, w, h, h / 2);
  ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fill();

  /* 填充 */
  if (ratio > 0){
    ctx.save();
    rr(x, y, w, h, h / 2);
    ctx.clip();
    ctx.fillStyle = col;
    ctx.fillRect(x, y, Math.max(h, w * ratio), h);
    /* 顶部高光 */
    ctx.fillStyle = 'rgba(255,255,255,.26)';
    ctx.fillRect(x, y, Math.max(h, w * ratio), Math.max(1, Math.round(h * 0.35)));
    ctx.restore();
  }

  /* 刻槽：每 1/8 一道 */
  ctx.strokeStyle = 'rgba(12,9,18,.55)';
  ctx.lineWidth = 1;
  for (var i = 1; i < 8; i++){
    var gx = Math.round(x + w * i / 8);
    ctx.beginPath();
    ctx.moveTo(gx + 0.5, y + 1);
    ctx.lineTo(gx + 0.5, y + h - 1);
    ctx.stroke();
  }

  /* 数值 + 标签：放在条上方（半透明深底防背景穿帮） */
  var fs = Math.max(9, Math.round(SZ.log));
  txt(v + '/' + max, x + w - 1, y - 3, fs, 'rgba(238,232,248,.96)', 'right', true);
  ctx.fillStyle = col;
  ctx.fillRect(x + 1, y - fs - 2, 4, 4);
  txt(label, x + 8, y - 3, fs, '#cfc6e2', 'left', true);
}

/* 步数用尽只是"不能再消"，不再有横幅、也不参与胜负（只在战况里记一行）。 */

function drawUltButton(x, y, now){
  var blocked = ultBlocked();
  var ready = !blocked && R.energy >= CFG.ult.cost;
  var r = SZ.ult / 2;
  var cx = x + r, cy = y + r;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = blocked ? 'rgba(217,109,85,.12)' : (ready ? 'rgba(232,172,80,.22)' : C.panel2);
  ctx.fill();
  ctx.lineWidth = ready ? 3 : 1;
  ctx.strokeStyle = blocked ? 'rgba(217,109,85,.8)' : (ready ? C.amber : C.line);
  ctx.stroke();
  if (!blocked){
    /* 环形进度 */
    var ratio = clamp(R.energy / CFG.ult.cost, 0, 1);
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
    ctx.lineWidth = 3;
    ctx.strokeStyle = ready ? '#ffe1a3' : '#6d6188';
    ctx.stroke();
    txt(ready ? '爆产' : Math.round(ratio * 100) + '%', cx, cy + 4, ready ? 11 : 10,
        ready ? C.amber : C.muted, 'center', true);
  } else {
    /* 停电关：按钮直接变成"停电"，点了给原因，不让玩家以为是 bug */
    txt('停电', cx, cy - 2, 10, '#e89a8a', 'center', true);
    txt('大招停用', cx, cy + 9, 7, 'rgba(232,154,138,.8)', 'center');
    ctx.strokeStyle = 'rgba(217,109,85,.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - 4, cy - 12); ctx.lineTo(cx + 4, cy - 16); ctx.stroke();
  }
  HIT.ult = [x, y, SZ.ult, SZ.ult];
}

/* 大招为什么不能放：'noUlt' | 'energy' | 'ready' */
function ultWhy(){
  if (ultBlocked()) return 'noUlt';
  if (R.energy < CFG.ult.cost) return 'energy';
  return 'ready';
}
function ultBlocked(){ return !!(R.mod && R.mod.noUlt); }
/* 点了不能放的时候给出原因（尤其停电关，别再让玩家以为是 bug） */
function explainUlt(){
  if (ultBlocked()){
    floatText('本关停电：大招停用', W / 2, L.giftY + L.giftH * 0.3, C.bad, true);
    if (!R.ultHinted){
      R.ultHinted = true;
      pushLog('停电：本关大招停用，靠护甲和资源撑过去');
    }
    sfx('invalid');
    return true;
  }
  if (R.energy < CFG.ult.cost) return false;
  return false;
}

/* ---------- 开场提示层：教学看真实可消的位置；其它关 5 秒倒计时浮一行特色 ---------- */
function cellRect(rc){
  return {
    x: L.boardX + rc[1] * L.cs,
    y: L.boardY + rc[0] * L.cs,
    s: L.cs
  };
}

/* 教学用：随机挑一个"现在真能消"的交换（比给最优解更像"随便示范一下"） */
function pickTutorialMove(){
  var moves = [];
  try { moves = validMoves(S.board) || []; } catch (e) { moves = []; }
  if (!moves.length) return null;
  return moves[Math.floor(Math.random() * moves.length)];
}

function drawTutorialMoveHint(now){
  if (!R.tutMove) R.tutMove = pickTutorialMove();
  var mv = R.tutMove;
  if (!mv) return;
  var a = cellRect(mv[0]), b = cellRect(mv[1]);
  var ax = a.x + a.s / 2, ay = a.y + a.s / 2;
  var bx = b.x + b.s / 2, by = b.y + b.s / 2;
  var pulse = 0.55 + 0.35 * Math.sin(now / 260);

  /* 两颗要交换的格子：虚线圈 + 呼吸 */
  var cells = [a, b];
  for (var i = 0; i < cells.length; i++){
    var c = cells[i];
    ctx.save();
    ctx.strokeStyle = 'rgba(232,172,80,' + pulse + ')';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    rr(c.x + 3, c.y + 3, c.s - 6, c.s - 6, 12);
    ctx.stroke();
    ctx.restore();
  }

  /* 从 A 指向 B 的箭头（带一个滑动的小光点） */
  ctx.save();
  ctx.strokeStyle = 'rgba(255,225,163,' + (0.6 + 0.3 * Math.sin(now / 200)) + ')';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  var ang = Math.atan2(by - ay, bx - ax);
  var hx = bx - Math.cos(ang) * 10, hy = by - Math.sin(ang) * 10;
  ctx.beginPath();
  ctx.moveTo(hx, hy);
  ctx.lineTo(hx - Math.cos(ang - 0.5) * 10, hy - Math.sin(ang - 0.5) * 10);
  ctx.lineTo(hx - Math.cos(ang + 0.5) * 10, hy - Math.sin(ang + 0.5) * 10);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,225,163,.95)';
  ctx.fill();
  /* 滑动的小光点 */
  var t = (now % 900) / 900;
  ctx.fillStyle = 'rgba(255,255,255,.9)';
  ctx.beginPath();
  ctx.arc(ax + (bx - ax) * t, ay + (by - ay) * t, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  /* 同时点亮这步交换对应列上方的仓鼠头像框，让玩家第一步就感受到"列对应仓鼠" */
  if (L.colBarY !== undefined && L.colBarH){
    var colsSeen = {};
    for (var mi = 0; mi < 2; mi++){
      var mc = mv[mi][1];
      if (colsSeen[mc]) continue;
      colsSeen[mc] = true;
      var hcx = L.boardX + mc * L.cs + 2;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,217,138,' + pulse + ')';
      ctx.lineWidth = 2;
      rr(hcx - 1, L.colBarY - 1, L.cs - 2, L.colBarH - 1, 7);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* 合击手势或合击演出期间自动隐藏教学条，避免遮挡画面 */
  if (!R.comboQte && !R.comboScene){
    var ty = floorRect().top + 36;
    rr(L.pad, ty - 20, W - L.pad * 2, 30, 15);
    ctx.fillStyle = 'rgba(20,16,28,.90)'; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,214,102,.75)'; ctx.stroke();
    txt('滑动三消，喂给上方仓鼠', W / 2, ty, Math.max(14, Math.round(W * 0.038)), '#fff5d6', 'center', true);
  }
}

/* 三消成功后：先讲"列位直连喂鼠"，再分三页讲三种零食，一页一条，点屏幕翻页；
   每一页都会把对应区域（头像条/零食）点亮，让玩家一眼看懂规则。 */
function wrapLines(text, maxChars){
  var out = [], s = String(text);
  while (s.length > maxChars){
    var cut = s.lastIndexOf(' ', maxChars);
    if (cut < maxChars * 0.6) cut = maxChars;
    out.push(s.slice(0, cut));
    s = s.slice(cut).replace(/^\s+/, '');
  }
  if (s.length) out.push(s);
  return out;
}

var TUT_RES = [
  { type: 'col', name: '一图上手', from: '核心玩法', col: '#ffd166',
    desc: '消哪列喂正上方 · 花生充能 / 饼干加盾 / 瓜子加攻',
    hint: '2连消可划出合击，点「开打」立刻开战！' }
];

function tutResIndex(){ return clamp(R.tutRes | 0, 0, TUT_RES.length - 1); }

function drawTutorialResourcePage(now){
  var page = tutResIndex();
  var cur = TUT_RES[page];
  var titleFs = Math.max(17, Math.round(W * 0.046));
  var bodyFs  = Math.max(14, Math.round(W * 0.037));
  var hintFs  = Math.max(12, Math.round(W * 0.032));

  /* 棋盘压暗，只把本页重点（列通道 或 对应零食）点亮 */
  ctx.save();
  ctx.fillStyle = 'rgba(12,9,18,.54)';
  ctx.fillRect(L.boardX, L.boardY, L.boardW, L.boardW);

  if (cur.type === 'col'){
    /* 第 1 页：点亮整个 5 列仓鼠头像条 + 第 1 列光道与向上箭头，直观展示"列 → 仓鼠" */
    var demoCol = 0;
    for (var ui0 = 0; ui0 < (R.units || []).length; ui0++){
      if (R.units[ui0] && R.units[ui0].alive){ demoCol = ui0; break; }
    }
    var laneX = L.boardX + demoCol * L.cs;
    var pulse0 = 0.55 + 0.35 * Math.sin(now / 220);

    /* 高亮示范列光带 */
    ctx.fillStyle = 'rgba(255,209,102,' + (0.14 + 0.08 * pulse0) + ')';
    rr(laneX + 2, L.boardY + 2, L.cs - 4, L.boardW - 4, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,209,102,' + (0.65 + 0.3 * pulse0) + ')';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    rr(laneX + 2, L.boardY + 2, L.cs - 4, L.boardW - 4, 10);
    ctx.stroke();
    ctx.setLineDash([]);

    /* 向上流动的引导箭头（从棋盘指向头像条） */
    var axc = laneX + L.cs * 0.5;
    var flow = (now % 900) / 900;
    for (var ai = 0; ai < 3; ai++){
      var phase = (flow + ai / 3) % 1;
      var ay0 = L.boardY + L.boardW - 18 - phase * (L.boardW - 36);
      var aAlpha = Math.sin(phase * Math.PI);
      ctx.save();
      ctx.globalAlpha = 0.85 * aAlpha;
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.moveTo(axc, ay0 - 8);
      ctx.lineTo(axc - 8, ay0 + 4);
      ctx.lineTo(axc + 8, ay0 + 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    /* 点亮上方 5 列头像条外框 */
    if (L.colBarY !== undefined && L.colBarH){
      ctx.strokeStyle = 'rgba(255,209,102,' + (0.7 + 0.28 * pulse0) + ')';
      ctx.lineWidth = 2.4;
      rr(L.boardX - 2, L.colBarY - 3, L.boardW + 4, L.colBarH + 3, 9);
      ctx.stroke();
    }
  } else if (cur.type === 'combo'){
    /* 第 5 页：点亮场上存活仓鼠头像并连起金色合击光弧 */
    var pulseC = 0.55 + 0.45 * Math.sin(now / 210);
    if (L.colBarY !== undefined && L.colBarH){
      var aliveCols = [];
      for (var ui1 = 0; ui1 < (R.units || []).length; ui1++){
        if (R.units[ui1] && R.units[ui1].alive){
          aliveCols.push(ui1);
          var cx1 = L.boardX + ui1 * L.cs;
          ctx.strokeStyle = 'rgba(255,190,85,' + (0.65 + 0.35 * pulseC) + ')';
          ctx.lineWidth = 2.6;
          rr(cx1 + 1, L.colBarY - 1, L.cs - 2, L.colBarH, 8);
          ctx.stroke();
        }
      }
      if (aliveCols.length >= 2){
        var xA = L.boardX + aliveCols[0] * L.cs + L.cs * 0.5;
        var xB = L.boardX + aliveCols[aliveCols.length - 1] * L.cs + L.cs * 0.5;
        var yMid = L.colBarY - 6;
        ctx.strokeStyle = 'rgba(255,214,102,' + (0.65 + 0.35 * pulseC) + ')';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(xA, yMid);
        ctx.quadraticCurveTo((xA + xB) * 0.5, yMid - 18, xB, yMid);
        ctx.stroke();
      }
    }
  } else {
    for (var r = 0; r < N; r++){
      for (var c = 0; c < N; c++){
        if (S.board[r][c] !== cur.type) continue;
        var cx = L.boardX + c * L.cs, cy = L.boardY + r * L.cs;
        var pulse = 0.45 + 0.35 * Math.sin(now / 240 + (r + c) * 0.6);
        ctx.strokeStyle = cur.col || 'rgba(255,255,255,.85)';
        ctx.lineWidth = 2.2;
        rr(cx + 3, cy + 3, L.cs - 6, L.cs - 6, 12);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,' + (pulse * 0.16) + ')';
        ctx.fill();
      }
    }
  }
  ctx.restore();

  /* 舞台上半部：大字简洁教学卡 */
  var x = L.pad + 6, w = W - (L.pad + 6) * 2;
  var y = L.giftY + 22, h = 124;
  rr(x - 4, y - 8, w + 8, h + 16, 12);
  ctx.fillStyle = 'rgba(16,12,24,.94)'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = cur.col; ctx.stroke();

  /* 左侧色块 + 大标题 */
  ctx.fillStyle = cur.col;
  rr(x + 8, y + 6, 6, 26, 3); ctx.fill();
  txt(cur.from + ' → ' + cur.name, x + 22, y + 25, titleFs, cur.col, 'left', true);
  txt((page + 1) + ' / ' + TUT_RES.length, x + w - 12, y + 24, hintFs, C.muted, 'right', true);

  /* 正文大字按宽度折行（最多 2 行，精简清晰） */
  var maxChars = Math.max(12, Math.floor((w - 28) / (bodyFs * 1.05)));
  var lines = wrapLines(cur.desc, maxChars);
  for (var i = 0; i < lines.length && i < 2; i++){
    txt(lines[i], x + 14, y + 58 + i * (bodyFs + 8), bodyFs, '#fff8ec', 'left', true);
  }
  txt('· ' + cur.hint, x + 14, y + 62 + Math.min(2, lines.length) * (bodyFs + 8) + 2, hintFs, '#cfc4e0', 'left');

  /* 底部按钮：翻页 / 开始 */
  var btnH = Math.round(Math.min(48, H * 0.056));
  var by = L.boardY + L.boardW + Math.round(H * 0.014);
  if (by + btnH > H - 10) by = H - btnH - 10;
  rr(L.pad, by, W - L.pad * 2, btnH, btnH / 2);
  ctx.fillStyle = C.amber; ctx.fill();
  txt(page < TUT_RES.length - 1 ? '下一步 ▶' : '开打 ▶', W / 2, by + btnH * 0.63,
      Math.max(16, Math.round(W * 0.044)), '#241d2e', 'center', true);
}

/* 经典像素风白色食指指向手套（食指尖精准落在 (x, y)） */
var PIXEL_HAND_ROWS = [
  '...OO........',
  '..OHWO.......',
  '..OHWO.......',
  '..OHWO.......',
  '..OHWOOO.....',
  '..OHWOWWOO...',
  '..OHWOWWOWOO.',
  'OOOWWWWWWWWO.',
  'OHWWWWWWWWWO.',
  '.OWWWWWWWSSO.',
  '..OWWWWWSSO..',
  '...OYYYYYYO..',
  '...OOOOOOOO..'
];
function drawPixelHand(x, y, u){
  var s = u || 2;
  var ox = Math.round(x - 3.5 * s);
  var oy = Math.round(y);
  for (var hr = 0; hr < PIXEL_HAND_ROWS.length; hr++){
    var rowStr = PIXEL_HAND_ROWS[hr];
    for (var hc = 0; hc < rowStr.length; hc++){
      var ch = rowStr[hc];
      if (ch === '.') continue;
      ctx.fillStyle = ch === 'O' ? '#24150e'
                    : ch === 'H' ? '#ffffff'
                    : ch === 'W' ? '#fff4e0'
                    : ch === 'S' ? '#dec9a4'
                    : '#ffd166';
      ctx.fillRect(ox + hc * s, oy + hr * s, s, s);
    }
  }
}

function drawFocusTutorial(now){
  var ft = R.focusTut;
  if (!ft || !ft.foe || !ft.foe.alive || !L) return;
  var info = FOCUS_TUT_COPY[ft.kind] || FOCUS_TUT_COPY.elite;
  var foe = ft.foe;
  var fx = unitX(foe);
  var fy = unitY(foe) - Math.round(STAGE2.sprite * 0.44);
  var pulse = 0.5 + 0.5 * Math.sin(now / 180);

  ctx.save();
  /* 压暗下方棋盘区域，让舞台上的目标敌人一目了然 */
  if (L.boardW){
    ctx.fillStyle = 'rgba(10,7,16,.64)';
    rr(L.boardX - 4, L.boardY - 4, L.boardW + 8, L.boardW + 8, 12);
    ctx.fill();
  }

  /* 目标敌人四周的脉冲准星框 + 靶环 */
  var rBox = Math.round(STAGE2.sprite * 0.64) + Math.round(pulse * 3);
  ctx.strokeStyle = info.col;
  ctx.lineWidth = 2.4;
  ctx.globalAlpha = 0.72 + 0.28 * pulse;
  ctx.beginPath();
  ctx.arc(fx, fy, rBox + 4, 0, Math.PI * 2);
  ctx.stroke();

  var cr = 9;
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#fff3d6';
  ctx.beginPath();
  ctx.moveTo(fx - rBox, fy - rBox + cr); ctx.lineTo(fx - rBox, fy - rBox); ctx.lineTo(fx - rBox + cr, fy - rBox);
  ctx.moveTo(fx + rBox - cr, fy - rBox); ctx.lineTo(fx + rBox, fy - rBox); ctx.lineTo(fx + rBox, fy - rBox + cr);
  ctx.moveTo(fx - rBox, fy + rBox - cr); ctx.lineTo(fx - rBox, fy + rBox); ctx.lineTo(fx - rBox + cr, fy + rBox);
  ctx.moveTo(fx + rBox - cr, fy + rBox); ctx.lineTo(fx + rBox, fy + rBox); ctx.lineTo(fx + rBox, fy + rBox - cr);
  ctx.stroke();
  ctx.globalAlpha = 1;

  /* 2px 像素小手点击动画（食指尖指向目标敌人） */
  var tapCycle = ((now - ft.t0) % 950) / 950;
  var tapDown = tapCycle < 0.35 ? (tapCycle / 0.35)
              : tapCycle < 0.65 ? (1 - (tapCycle - 0.35) / 0.30) : 0;
  var hx = Math.round(fx + 6);
  var hy = Math.round(fy + 10);
  if (tapDown > 0.15){
    ctx.save();
    ctx.globalAlpha = 0.75 * (1 - tapDown * 0.6);
    ctx.strokeStyle = '#fff5cc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hx, hy, 6 + tapDown * 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  drawPixelHand(hx, hy + Math.round((1 - tapDown) * 7), 2);

  /* 棋盘上半部大字说明卡（不遮挡舞台上的敌人） */
  var x = L.pad + 6, w = W - (L.pad + 6) * 2;
  var y = L.boardY + 18, h = 152;
  var titleFs = Math.max(17, Math.round(W * 0.045));
  var bodyFs  = Math.max(14, Math.round(W * 0.037));
  var hintFs  = Math.max(12, Math.round(W * 0.032));

  /* 虚线引导箭头：从说明卡顶部指向目标敌人 */
  var ax = clamp(fx, x + 28, x + w - 28);
  ctx.save();
  ctx.strokeStyle = info.col;
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(ax, y - 4);
  ctx.lineTo(fx, fy + rBox + 8);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  rr(x - 4, y - 4, w + 8, h + 8, 12);
  ctx.fillStyle = 'rgba(16,12,24,.95)'; ctx.fill();
  ctx.lineWidth = 2.2; ctx.strokeStyle = info.col; ctx.stroke();

  /* 左侧色块 + 标题 + 徽章 */
  ctx.fillStyle = info.col;
  rr(x + 8, y + 10, 6, 26, 3); ctx.fill();
  txt(info.title, x + 22, y + 29, titleFs, info.col, 'left', true);

  rr(x + w - 68, y + 11, 58, 22, 6);
  ctx.fillStyle = 'rgba(255,255,255,.10)'; ctx.fill();
  txt('集火教学', x + w - 39, y + 26, 11, '#ffe9b8', 'center', true);

  /* 正文两行大字 */
  txt(info.line1, x + 14, y + 64, bodyFs, '#fff8ec', 'left', true);
  txt(info.line2, x + 14, y + 92, bodyFs, '#e9ddf5', 'left', true);

  /* 底部操作提示条 */
  rr(x + 12, y + 110, w - 24, 30, 8);
  ctx.fillStyle = 'rgba(255,209,102,.16)'; ctx.fill();
  ctx.lineWidth = 1.2; ctx.strokeStyle = info.col; ctx.stroke();
  txt('点上方目标立即集火 · 点此跳过 ▶', x + w / 2, y + 130, hintFs, '#ffd98a', 'center', true);

  ctx.restore();
}

function drawIntroOverlay(){
  var now = performance.now();
  var fs = Math.max(11, Math.round(W * 0.031));

  /* 其它关：开打前 5 秒倒计时 —— 本关特色做成**居中大卡**，倒计时结束就淡出消失 */
  if (R.intro){
    var left = Math.max(0, R.intro.dur - (now - R.intro.t0));
    var secs = Math.ceil(left / 1000);
    var p2 = 1 - left / Math.max(1, R.intro.dur);        /* 0 → 1 */
    /* 透明度：入场 300ms 淡入，退场最后 500ms 淡出 */
    var alpha = 1;
    if (p2 < 0.08) alpha = p2 / 0.08;
    else if (left < 500) alpha = Math.max(0, left / 500);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    /* 倒计时期间轻压暗棋盘，明确提示倒计时结束后才可消除 */
    if (L && L.boardW){
      ctx.fillStyle = 'rgba(12,9,18,.42)';
      rr(L.boardX - 4, L.boardY - 4, L.boardW + 8, L.boardW + 8, 14);
      ctx.fill();
    }
    var bw2 = W - L.pad * 2 - 24, bh2 = 116;
    var bx2 = L.pad + 12, by2 = L.giftY + Math.round(L.giftH * 0.32);
    rr(bx2, by2, bw2, bh2, 16);
    ctx.fillStyle = 'rgba(18,14,26,.92)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(232,172,80,.75)'; ctx.stroke();
    /* 标题 */
    txt('本 关 特 色', bx2 + bw2 / 2, by2 + 30, Math.round(W * 0.042), C.amber, 'center', true);
    /* 简述：最多两行 */
    var brief2 = CHAPTER.brief || '';
    var fs2 = Math.max(10, Math.round(W * 0.028));
    if (brief2.length <= 12){
      txt(brief2, bx2 + bw2 / 2, by2 + 62, fs2, C.ink, 'center');
    } else {
      txt(brief2.slice(0, 12), bx2 + bw2 / 2, by2 + 58, fs2, C.ink, 'center');
      txt(brief2.slice(12, 26), bx2 + bw2 / 2, by2 + 58 + fs2 + 4, fs2, C.ink, 'center');
    }
    /* 倒计时：底部一颗大数字 */
    txt(String(secs) + 's', bx2 + bw2 / 2, by2 + bh2 - 12, Math.round(W * 0.036),
        secs <= 1 ? '#ff8a5c' : '#ffd98a', 'center', true);
    ctx.restore();
  }

  /* 教学关：第一步指位置，第二步讲资源；战斗中首次遇精英/BOSS/引信鼠时讲集火；首次满爆产时讲爆产大招 */
  if (R.tut && !R.tutSwap) drawTutorialMoveHint(now);
  else if (R.tut && !R.tutUlt) drawTutorialResourcePage(now);
  else if (R.focusTut) drawFocusTutorial(now);
  else if (R.ultTut) drawUltTutorial(now);
}

function drawUltTutorial(now){
  var ut = R.ultTut;
  if (!ut || !HIT.ult || !L) return;
  var ucx = HIT.ult[0] + HIT.ult[2] / 2;
  var ucy = HIT.ult[1] + HIT.ult[3] / 2;
  var ur = Math.max(HIT.ult[2], HIT.ult[3]) / 2;
  var pulse = 0.5 + 0.5 * Math.sin(now / 170);

  ctx.save();
  /* 轻压暗下方棋盘区域，突出右下角发光「爆产」按钮 */
  if (L.boardW){
    ctx.fillStyle = 'rgba(10,7,16,.64)';
    rr(L.boardX - 4, L.boardY - 4, L.boardW + 8, L.boardW + 8, 12);
    ctx.fill();
  }

  /* 爆产按钮外围金色脉冲光环 */
  ctx.strokeStyle = '#ffd466';
  ctx.lineWidth = 3;
  ctx.globalAlpha = 0.72 + 0.28 * pulse;
  ctx.beginPath();
  ctx.arc(ucx, ucy, ur + 6 + Math.round(pulse * 4), 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;

  /* 2px 像素小手点击动画指向爆产按钮 */
  var tapCycle = ((now - ut.t0) % 920) / 920;
  var tapDown = tapCycle < 0.35 ? (tapCycle / 0.35)
              : tapCycle < 0.65 ? (1 - (tapCycle - 0.35) / 0.30) : 0;
  var hx = Math.round(ucx - 4);
  var hy = Math.round(ucy + 6);
  if (tapDown > 0.15){
    ctx.save();
    ctx.globalAlpha = 0.75 * (1 - tapDown * 0.6);
    ctx.strokeStyle = '#fff5cc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ucx, ucy, ur + 4 + tapDown * 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  drawPixelHand(hx, hy + Math.round((1 - tapDown) * 7), 2);

  /* 棋盘上半部说明卡 + 金色虚线箭头指向爆产按钮 */
  var x = L.pad + 6, w = W - (L.pad + 6) * 2;
  var y = L.boardY + 18, h = 112;
  var ax = clamp(ucx, x + 28, x + w - 28);
  ctx.save();
  ctx.strokeStyle = '#ffd466';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(ax, y - 4);
  ctx.lineTo(ucx, ucy + ur + 10);
  ctx.stroke();
  ctx.restore();

  rr(x, y, w, h, 12);
  ctx.fillStyle = 'rgba(22,16,36,0.96)'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#ffd466'; ctx.stroke();

  var titleFs = Math.max(16, Math.round(W * 0.043));
  var bodyFs  = Math.max(13, Math.round(W * 0.035));
  var hintFs  = Math.max(11.5, Math.round(W * 0.031));
  txt('⚡ 爆产已满！', x + w / 2, y + 32, titleFs, '#ffd466', 'center', true);
  txt('点击右下角「爆产」，释放全屏重击！', x + w / 2, y + 64, bodyFs, '#f5f0ff', 'center', false);
  txt('点「爆产」立刻放（点别处跳过）', x + w / 2, y + 94, hintFs, '#ffe49e', 'center', true);
  ctx.restore();
}

/* ---------- 消除星光指引：从消除格子出发，经列头像条飞向战场上的对应仓鼠 ---------- */
var STAR_PALETTE = [
  { main: '#ffd466', glow: 'rgba(255,212,102,', core: '#fffbe6' }, /* 0 花生：金 */
  { main: '#ff7a66', glow: 'rgba(255,122,102,', core: '#ffece8' }, /* 1 饼干：红 */
  { main: '#7fe295', glow: 'rgba(127,226,149,', core: '#ecfff0' }  /* 2 瓜子：绿 */
];

function spawnStarGuides(starCells){
  if (!L || !L.cs || !starCells || !starCells.length) return;
  if (!R.stars) R.stars = [];
  var now = performance.now();
  var alive = aliveUnits();
  if (!alive.length) return;
  var rrIdx = 0;
  for (var i = 0; i < starCells.length; i++){
    var sc = starCells[i];
    var r0 = sc[0], c0 = sc[1], t = sc[2];
    var directU = (R.units && R.units[c0] && R.units[c0].alive) ? R.units[c0] : null;
    /* 有对应仓鼠→直飞该仓鼠；空位/退场列→轮流扇形飞向场上全部存活仓鼠，视觉上体现均分 */
    var targets = directU ? [directU] : (starCells.length >= alive.length ? [alive[(rrIdx++) % alive.length]] : alive);
    var sx = L.boardX + (c0 + 0.5) * L.cs;
    var sy = L.boardY + (r0 + 0.5) * L.cs;
    var colMidX = L.boardX + (c0 + 0.5) * L.cs;
    var colMidY = (L.colBarY !== undefined) ? (L.colBarY + L.colBarH * 0.45) : (L.boardY - 22);
    for (var ti = 0; ti < targets.length; ti++){
      var u = targets[ti];
      var side = (((i + ti) % 2) ? 1 : -1) * (10 + ((i + ti) % 3) * 7);
      R.stars.push({
        t0: now + i * 26 + ti * 32,
        dur: 480 + ((i + ti) % 3) * 45,
        sx: sx, sy: sy,
        cx: colMidX + side, cy: colMidY,
        unit: u,
        fallbackX: unitX(u),
        fallbackY: unitY(u) - 22,
        type: t,
        spin: ((i + ti) * 0.9)
      });
      if (R.stars.length > 36) R.stars.shift();
    }
  }
}

function drawFourPointStar(x, y, r, rot, fill){
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = fill;
  ctx.beginPath();
  var inner = r * 0.34;
  for (var k = 0; k < 8; k++){
    var ang = k * Math.PI / 4;
    var rad = (k % 2 === 0) ? r : inner;
    var px = Math.cos(ang) * rad, py = Math.sin(ang) * rad;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function bezierPt(p0, p1, p2, t){
  var u = 1 - t;
  return u * u * p0 + 2 * u * t * p1 + t * t * p2;
}

function drawStarGuides(now){
  var stars = R.stars;
  var bursts = R.starBursts;
  if ((!stars || !stars.length) && (!bursts || !bursts.length)) return;

  if (stars && stars.length){
    for (var i = stars.length - 1; i >= 0; i--){
      var st = stars[i];
      var age = now - st.t0;
      if (age < 0) continue;
      var u = st.unit;
      var tx = (u && u.alive) ? unitX(u) : st.fallbackX;
      var ty = (u && u.alive) ? (unitY(u) - 22) : st.fallbackY;
      st.fallbackX = tx; st.fallbackY = ty;

      var p = age / st.dur;
      var pal = STAR_PALETTE[st.type] || STAR_PALETTE[0];
      if (p >= 1){
        /* 抵达仓鼠：绽放一圈小星光 */
        if (!R.starBursts) R.starBursts = [];
        R.starBursts.push({ x: tx, y: ty, t0: now, dur: 260, type: st.type });
        if (R.starBursts.length > 18) R.starBursts.shift();
        stars.splice(i, 1);
        continue;
      }

      /* 缓出加速：起手轻快、落点精准 */
      var te = p < 0.5 ? (2 * p * p) : (1 - Math.pow(-2 * p + 2, 2) / 2);
      var hx = bezierPt(st.sx, st.cx, tx, te);
      var hy = bezierPt(st.sy, st.cy, ty, te);

      ctx.save();
      /* 柔光拖尾丝带（6 节渐隐光粒 + 细连线） */
      ctx.beginPath();
      var started = false;
      for (var k = 6; k >= 0; k--){
        var tk = Math.max(0, te - k * 0.042);
        var px = bezierPt(st.sx, st.cx, tx, tk);
        var py = bezierPt(st.sy, st.cy, ty, tk);
        if (!started){ ctx.moveTo(px, py); started = true; }
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = pal.glow + '0.42)';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.stroke();

      for (var j = 5; j >= 1; j--){
        var tj = Math.max(0, te - j * 0.048);
        var dx = bezierPt(st.sx, st.cx, tx, tj);
        var dy = bezierPt(st.sy, st.cy, ty, tj);
        var fade = (1 - j / 6) * 0.85;
        ctx.fillStyle = pal.glow + fade.toFixed(2) + ')';
        ctx.beginPath();
        ctx.arc(dx, dy, Math.max(1.2, 3.4 - j * 0.42), 0, Math.PI * 2);
        ctx.fill();
      }

      /* 头部星光光晕 + 四角星本体 */
      ctx.fillStyle = pal.glow + '0.32)';
      ctx.beginPath();
      ctx.arc(hx, hy, 8.5, 0, Math.PI * 2);
      ctx.fill();

      drawFourPointStar(hx, hy, 7.2, st.spin + p * 3.8, pal.main);
      drawFourPointStar(hx, hy, 3.8, st.spin + p * 3.8 + 0.4, pal.core);
      ctx.restore();
    }
  }

  /* 抵达仓鼠时的星光绽放 */
  if (bursts && bursts.length){
    for (var b = bursts.length - 1; b >= 0; b--){
      var bu = bursts[b];
      var bAge = now - bu.t0;
      if (bAge >= bu.dur){ bursts.splice(b, 1); continue; }
      var bp = bAge / bu.dur;
      var bFade = 1 - bp;
      var bPal = STAR_PALETTE[bu.type] || STAR_PALETTE[0];
      ctx.save();
      ctx.strokeStyle = bPal.glow + (0.65 * bFade).toFixed(2) + ')';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(bu.x, bu.y, 6 + bp * 16, 0, Math.PI * 2);
      ctx.stroke();

      for (var s = 0; s < 5; s++){
        var ang = s * (Math.PI * 2 / 5) + bp * 0.8;
        var dist = 5 + bp * 18;
        var sx2 = bu.x + Math.cos(ang) * dist;
        var sy2 = bu.y + Math.sin(ang) * dist;
        ctx.globalAlpha = bFade;
        drawFourPointStar(sx2, sy2, 4.2 * (1 - bp * 0.4), ang, s % 2 ? bPal.core : bPal.main);
      }
      ctx.restore();
    }
  }
}

/* ---------- 棋盘 ↔ 战场状态映射层：残血红警列 / 满技金光列 / 拖动预览列 ---------- */
function drawBoardLinkOverlay(now){
  if (!L || !L.cs || !R.units) return;
  var prevCol = activePreviewCol();
  for (var c = 0; c < N; c++){
    var u = R.units[c];
    var alive = !!(u && u.alive);
    var lx = L.boardX + c * L.cs + 1;
    var ly = L.boardY + 1;
    var lw = L.cs - 2;
    var lh = L.boardW - 2;
    var pulse = 0.5 + 0.5 * Math.sin(now / 190 + c * 0.9);

    /* 拖动/选中预览列：柔和金白框 + 与头像条相连的微光 */
    if (prevCol === c){
      ctx.save();
      ctx.strokeStyle = 'rgba(255,240,178,0.75)';
      ctx.lineWidth = 2;
      rr(lx, ly, lw, lh, 10);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (!alive) continue;

    var hpPct = (u.hp || 0) / Math.max(1, u.hpMax || 1);
    var enVal = u.skillEng || 0;

    if (hpPct < 0.38){
      /* 残血危急列：红色呼吸边框提示"快在这一列消饼干给盾救命" */
      ctx.save();
      ctx.strokeStyle = 'rgba(240,92,80,' + (0.35 + 0.42 * pulse).toFixed(2) + ')';
      ctx.lineWidth = 2.2;
      rr(lx, ly, lw, lh, 10);
      ctx.stroke();
      ctx.restore();
    } else if (enVal >= 75){
      /* 技能将满/已满列：金色微光提示 */
      ctx.save();
      ctx.strokeStyle = 'rgba(255,212,102,' + ((enVal >= 99.99 ? 0.48 : 0.24) + 0.25 * pulse).toFixed(2) + ')';
      ctx.lineWidth = enVal >= 99.99 ? 2.0 : 1.4;
      rr(lx, ly, lw, lh, 10);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* ---------- 1–6 关特色棋盘视觉提示（传送带 / 金饼干 / 聚光列） ---------- */
  var gim = R.mod && R.mod.gimmick;
  if (gim === 'conveyor'){
    var ry = L.boardY + (N - 1) * L.cs;
    var cMs = (R.mod && R.mod.conveyorMs) || 7000;
    var cLeft = Math.max(0, cMs - (now - (R.conveyorT0 || now)));
    var cPct = clamp(1 - cLeft / Math.max(1, cMs), 0, 1);
    var flashOn = R.conveyorFlash && now < R.conveyorFlash;
    ctx.save();
    rr(L.boardX + 1, ry + 1, L.boardW - 2, L.cs - 2, 10);
    ctx.fillStyle = flashOn ? 'rgba(255,212,102,0.22)' : 'rgba(255,180,68,0.08)';
    ctx.fill();
    ctx.strokeStyle = flashOn ? '#ffe88a' : 'rgba(255,196,92,0.78)';
    ctx.lineWidth = flashOn ? 2.4 : 1.6;
    ctx.stroke();
    /* 滚动像素箭头 */
    var shiftX = (now / 45) % 28;
    ctx.fillStyle = 'rgba(255,224,130,0.68)';
    for (var ax = L.boardX + 8 + shiftX; ax < L.boardX + L.boardW - 12; ax += 28){
      txt('▸', ax, ry + L.cs - 5, 10, 'rgba(255,224,130,0.85)', 'center', true);
    }
    /* 底边进度条 */
    ctx.fillStyle = 'rgba(255,212,102,0.85)';
    ctx.fillRect(L.boardX + 6, ry + L.cs - 3, Math.max(2, Math.round((L.boardW - 12) * cPct)), 2.5);
    ctx.restore();
  } else if (gim === 'gold_cookie' && S.board){
    var gPulse = 0.5 + 0.5 * Math.sin(now / 170);
    ctx.save();
    for (var gr = 0; gr < N; gr++){
      for (var gc = 0; gc < N; gc++){
        if (S.board[gr][gc] !== 1) continue;
        var gx = L.boardX + gc * L.cs + 4;
        var gy = L.boardY + gr * L.cs + 4;
        var gs = L.cs - 8;
        rr(gx, gy, gs, gs, 9);
        ctx.strokeStyle = 'rgba(255,220,104,' + (0.55 + 0.35 * gPulse).toFixed(2) + ')';
        ctx.lineWidth = 2;
        ctx.stroke();
        /* 像素闪光星点 */
        ctx.fillStyle = '#fff5be';
        ctx.fillRect(gx + gs - 9, gy + 4, 4, 4);
        ctx.fillRect(gx + gs - 11, gy + 6, 8, 1.5);
      }
    }
    ctx.restore();
  } else if (gim === 'spotlight' && typeof R.spotCol === 'number'){
    var spX = L.boardX + R.spotCol * L.cs + 2;
    var spY = L.boardY + 2;
    var spW = L.cs - 4;
    var spH = L.boardW - 4;
    var spPulse = 0.5 + 0.5 * Math.sin(now / 160);
    ctx.save();
    var spG = ctx.createLinearGradient(spX, spY, spX, spY + spH);
    spG.addColorStop(0, 'rgba(125,224,255,0.22)');
    spG.addColorStop(0.5, 'rgba(255,220,112,0.10)');
    spG.addColorStop(1, 'rgba(125,224,255,0.20)');
    rr(spX, spY, spW, spH, 10);
    ctx.fillStyle = spG;
    ctx.fill();
    ctx.strokeStyle = 'rgba(125,224,255,' + (0.65 + 0.30 * spPulse).toFixed(2) + ')';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    /* 顶部 ×2 像素标签 */
    var bW = 28, bH = 14, bX = spX + Math.round((spW - bW) / 2), bY = spY - 6;
    rr(bX, bY, bW, bH, 4);
    ctx.fillStyle = '#1b263b'; ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = '#7de0ff'; ctx.stroke();
    txt('×2', bX + bW / 2, bY + 10.5, 9, '#a8ecff', 'center', true);
    ctx.restore();
  }

  /* ---------- 章节关底 Boss 招牌机制视觉（纸箱格 / 冰冻格 / 弱点打断） ---------- */
  if (R.bossCells){
    var bPulse = 0.55 + 0.45 * Math.sin(now / 150);
    ctx.save();
    for (var bk in R.bossCells){
      var kind = R.bossCells[bk];
      if (!kind) continue;
      var parts = bk.split(',');
      var br = parseInt(parts[0], 10), bc = parseInt(parts[1], 10);
      if (isNaN(br) || isNaN(bc) || br < 0 || br >= N || bc < 0 || bc >= N) continue;
      var bx = L.boardX + bc * L.cs + 3;
      var by = L.boardY + br * L.cs + 3;
      var bs = L.cs - 6;
      if (kind === 'crate'){
        rr(bx, by, bs, bs, 7);
        ctx.fillStyle = 'rgba(180,126,64,0.42)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,204,112,' + (0.65 + 0.3 * bPulse).toFixed(2) + ')';
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(110,68,28,0.78)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(bx + 6, by + 6); ctx.lineTo(bx + bs - 6, by + bs - 6);
        ctx.moveTo(bx + bs - 6, by + 6); ctx.lineTo(bx + 6, by + bs - 6);
        ctx.stroke();
        rr(bx + bs - 20, by + 3, 17, 13, 4);
        ctx.fillStyle = '#4a2c12'; ctx.fill();
        txt('箱', bx + bs - 11.5, by + 12.5, 8.5, '#ffe299', 'center', true);
      } else if (kind === 'ice'){
        rr(bx, by, bs, bs, 7);
        ctx.fillStyle = 'rgba(110,210,255,0.34)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(170,240,255,' + (0.65 + 0.35 * bPulse).toFixed(2) + ')';
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.fillStyle = 'rgba(235,252,255,0.85)';
        ctx.fillRect(bx + 5, by + 5, 6, 2); ctx.fillRect(bx + 5, by + 5, 2, 6);
        rr(bx + bs - 20, by + 3, 17, 13, 4);
        ctx.fillStyle = '#153a54'; ctx.fill();
        txt('冰', bx + bs - 11.5, by + 12.5, 8.5, '#c6f4ff', 'center', true);
      }
    }
    ctx.restore();
  }

  /* 第 9/12 关 Boss 弱点蓄力 / 晕眩头顶提示 */
  for (var bi = 0; bi < (R.enemies || []).length; bi++){
    var bf = R.enemies[bi];
    if (!bf || !bf.alive || !bf.boss) continue;
    var fx = stageXOf(bf, true), fy = stageYOf(bf, true) - 42;
    if (bf.weakUntil && now < bf.weakUntil){
      var wPct = clamp((bf.weakUntil - now) / 3500, 0, 1);
      var wp = 0.55 + 0.45 * Math.sin(now / 110);
      ctx.save();
      rr(fx - 46, fy - 14, 92, 22, 6);
      ctx.fillStyle = 'rgba(54,18,24,0.92)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,112,92,' + (0.65 + 0.35 * wp).toFixed(2) + ')';
      ctx.lineWidth = 1.8; ctx.stroke();
      txt('弱点·放技打断!', fx, fy - 1, 8.5, '#ffe082', 'center', true);
      ctx.fillStyle = '#ff6b57';
      ctx.fillRect(fx - 40, fy + 4, Math.max(2, Math.round(80 * wPct)), 2.5);
      ctx.restore();
    } else if (bf.stunUntil && now < bf.stunUntil){
      ctx.save();
      rr(fx - 26, fy - 10, 52, 16, 6);
      ctx.fillStyle = 'rgba(42,32,74,0.92)'; ctx.fill();
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 1.4; ctx.stroke();
      txt('晕眩中!', fx, fy + 1.5, 8.5, '#ffe699', 'center', true);
      ctx.restore();
    }
  }
}

/* ---------- 职业羁绊合击演出（纯 art/fx/ 手绘像素帧动画多层编排 + 英雄残影 + 像素火星） ---------- */
function drawComboScene(now){
  var cs = R.comboScene;
  if (!cs || !L) return;
  var age = now - cs.t0;
  if (age >= cs.dur){ R.comboScene = null; return; }
  var p = age / cs.dur;
  var fade = p > 0.76 ? Math.max(0, (1 - p) / 0.24) : 1;
  var ux = L.pad, uy = L.giftY, uw = W - L.pad * 2, uh = L.giftH;
  var cx = ux + uw * 0.56, cy = uy + uh * 0.56;
  var us = cs.units || [];

  /* 播放仓库 art/fx/ 手绘像素图集帧（支持旋转/镜像/缩放/叠加混合） */
  var fx = function(id, px, py, frac, sc, rot, flipX, alpha, blend){
    var m = fxMeta(id), img = fxAtlas(id);
    if (!m || !img) return;
    var f = clamp(frac, 0, 0.999);
    var fi = Math.floor(f * m.frames);
    var fw = m.frameSize[0], fh = m.frameSize[1];
    var sx = (fi % m.cols) * fw, sy = Math.floor(fi / m.cols) * fh;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    var isWx = !!(window.GAME && window.GAME.isWeChatMiniGame);
    if (blend && !(isWx && blend === 'lighter')) ctx.globalCompositeOperation = blend;
    ctx.globalAlpha = (alpha !== undefined ? alpha : 1) * fade;
    ctx.translate(Math.round(px), Math.round(py));
    if (rot) ctx.rotate(rot);
    if (flipX) ctx.scale(-1, 1);
    ctx.drawImage(img, sx, sy, fw, fh, -m.pivot[0] * sc, -m.pivot[1] * sc, fw * sc, fh * sc);
    ctx.restore();
  };
  /* 绘制像素仓鼠本体（可带冲刺残影） */
  var spr = function(u, px, py, sz, alpha, flipX){
    if (!u || typeof unitArtImg !== 'function') return;
    var art = unitArtImg(unitArtKey(u), false, u, now);
    if (!art || !(art.naturalWidth > 0 || art.width > 0)) return;
    /* 保持与场上正常体型一致（不缩小） */
    var drawSz = Math.max(sz || 0, Math.round((typeof STAGE2 !== 'undefined' && STAGE2.sprite) ? STAGE2.sprite : 64));
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = alpha * fade;
    ctx.translate(Math.round(px), Math.round(py));
    if (flipX) ctx.scale(-1, 1);
    ctx.drawImage(art, -drawSz / 2, -drawSz / 2, drawSz, drawSz);
    ctx.restore();
  };
  /* 飞散像素火星粒子（2~3px 细腻碎星，衬托手绘特效） */
  var sparks = function(mx, my, count, spread, col1, col2, seed){
    ctx.save();
    for (var i = 0; i < count; i++){
      var a = (i / count) * Math.PI * 2 + seed * 1.7 + (i % 3) * 0.25;
      var spd = 0.45 + ((i * 37) % 10) / 14;
      var dist = spread * Math.pow(p, 0.72) * spd;
      var sx = Math.round((mx + Math.cos(a) * dist) / 2) * 2;
      var sy = Math.round((my + Math.sin(a) * dist * 0.72 - p * 16) / 2) * 2;
      var sz = (i % 3 === 0) ? 4 : 2;
      ctx.globalAlpha = Math.max(0, (1 - p * 0.85)) * fade;
      ctx.fillStyle = (i % 2 === 0) ? col1 : col2;
      ctx.fillRect(sx, sy, sz, sz);
    }
    ctx.restore();
  };
  /* 动漫风暗幕 + 细微水平速度线 */
  var cutInBg = function(rgba, lineCol){
    ctx.fillStyle = rgba;
    ctx.fillRect(ux, uy, uw, uh);
    if (lineCol){
      ctx.save();
      ctx.globalAlpha = 0.22 * fade;
      ctx.fillStyle = lineCol;
      for (var li = 0; li < 7; li++){
        var ly = uy + 58 + li * 36 + ((li * 13) % 9);
        var lw = 48 + ((li * 29) % 70);
        var lx = ux + ((now * 0.55 + li * 83) % (uw + lw)) - lw;
        ctx.fillRect(Math.round(lx), Math.round(ly), lw, 2);
      }
      ctx.restore();
    }
  };

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath();
  rr(ux, uy, uw, uh, 12);
  ctx.clip();

  if (cs.kind === 'cross'){
    /* 1. 近战+近战 · 十字裂空斩：双鼠对角冲锋残影 + 两道巨型手绘 cleave/slash 弧光交叉斩爆 */
    cutInBg('rgba(16,10,24,' + (0.36 * fade).toFixed(2) + ')', '#ffd466');
    var dash = clamp(p * 1.85, 0, 1);
    var ease = 1 - Math.pow(1 - dash, 3);
    var ax0 = ux + 32, ay0 = uy + 74, ax1 = ux + uw - 38, ay1 = uy + uh - 68;
    var bx0 = ux + uw - 32, by0 = uy + 74, bx1 = ux + 38, by1 = uy + uh - 68;
    var curAx = ax0 + (ax1 - ax0) * ease, curAy = ay0 + (ay1 - ay0) * ease;
    var curBx = bx0 + (bx1 - bx0) * ease, curBy = by0 + (by1 - by0) * ease;
    var mx = (ax0 + ax1) / 2, my = (ay0 + ay1) / 2;

    /* 冲刺残影（每只 3 层递减透明度） */
    for (var g = 3; g >= 1; g--){
      var ge = Math.max(0, ease - g * 0.13);
      spr(us[0], ax0 + (ax1 - ax0) * ge, ay0 + (ay1 - ay0) * ge, 50, 0.22 * (4 - g), false);
      spr(us[1] || us[0], bx0 + (bx1 - bx0) * ge, by0 + (by1 - by0) * ge, 50, 0.22 * (4 - g), true);
    }
    /* 两道巨型手绘像素重斩弧光交叉成「×」（放慢播放速率让最亮刀光峰值完整停留在画面中） */
    fx('cleave', mx, my + 24, clamp(p * 0.82, 0, 1), 1.85, 0.45, false, 1, 'lighter');
    fx('cleave', mx, my + 24, clamp(p * 0.82, 0, 1), 1.85, -0.45, true, 1, 'lighter');
    fx('slash', mx - 14, my + 16, clamp(p * 0.95, 0, 1), 1.65, 0.42, false, 1, 'lighter');
    fx('slash', mx + 14, my + 16, clamp(p * 0.95, 0, 1), 1.65, -0.42, true, 1, 'lighter');
    fx('crit', mx, my + 20, clamp((p - 0.08) * 1.05, 0, 1), 1.45, 0, false, 1, 'lighter');
    fx('zap', mx, my + 18, clamp((p - 0.06) * 1.1, 0, 1), 1.25, 0, false, 0.9, 'lighter');
    sparks(mx, my, 22, 105, '#ffe680', '#ff8a4c', 1);
    spr(us[0], curAx, curAy, 54, 1, false);
    spr(us[1] || us[0], curBx, curBy, 54, 1, true);

  } else if (cs.kind === 'shield_snipe'){
    /* 2. 盾+射 · 盾墙狙击：巨型手绘圣盾 + 蓄能法环 + 多重光矛/雷链穿透增幅轰击 */
    cutInBg('rgba(10,16,32,' + (0.36 * fade).toFixed(2) + ')', '#7de0ff');
    var wx = ux + uw * 0.42, wy = uy + uh * 0.56;
    var bp = clamp((p - 0.10) / 0.42, 0, 1);
    var be = 1 - Math.pow(1 - bp, 2);

    fx('charge', ux + uw * 0.20, wy + 22, (p * 1.8) % 1, 1.1, 0, false, 0.9, 'lighter');
    fx('shield', wx + 8, wy + 28, clamp(p * 1.1, 0, 1), 2.0, 0, false, 1, 'lighter');
    spr(us[0], wx + 4, wy + 2, 52, 1, false);
    spr(us[1] || us[0], ux + uw * 0.16, wy + 2, 50, 1, false);

    if (bp > 0){
      var lx0 = ux + uw * 0.24, lx1 = ux + uw - 18;
      var curX = lx0 + (lx1 - lx0) * be;
      fx('chain', wx + 10, wy + 24, clamp((p - 0.10) * 1.25, 0, 1), 1.25, 0, false, 0.95, 'lighter');
      fx('lance', curX, wy, (p * 2.4) % 1, 1.55, 0, false, 1, 'lighter');
      fx('lance', curX - 42, wy - 8, (p * 2.4 + 0.3) % 1, 1.15, 0, false, 0.85, 'lighter');
      fx('lance', curX - 42, wy + 8, (p * 2.4 + 0.6) % 1, 1.15, 0, false, 0.85, 'lighter');
      fx('crit', wx + 28, wy + 18, clamp((p - 0.14) * 1.4, 0, 1), 1.15, 0, false, 1, 'lighter');
      if (bp > 0.55) fx('boom', lx1 - 24, wy + 14, clamp((bp - 0.55) / 0.45, 0, 1), 1.05, 0, false, 0.95, 'lighter');
      sparks(wx + 28, wy, 14, 72, '#7de0ff', '#fff6b8', 2);
    }

  } else if (cs.kind === 'lava_slam'){
    /* 3. 盾+法 · 熔岩震地：火球裹身坠击 + 巨型手绘 ground-slam 震地 + 三连火焰爆裂 */
    cutInBg('rgba(28,10,8,' + (0.38 * fade).toFixed(2) + ')', '#ff8a4c');
    var dropP = clamp(p / 0.28, 0, 1);
    var impP = clamp((p - 0.24) / 0.76, 0, 1);
    var lx = ux + uw * 0.58, ly0 = uy + 34, ly1 = uy + uh * 0.62;
    var curY = ly0 + (ly1 - ly0) * (dropP * dropP);

    spr(us[1] || us[0], ux + uw * 0.18, uy + uh * 0.60, 48, 0.95, false);
    fx('charge', ux + uw * 0.18, uy + uh * 0.60 + 22, (p * 2) % 1, 1.0, 0, false, 0.85, 'lighter');
    if (dropP < 1){
      fx('fireball', lx, curY, (p * 3) % 1, 1.45, Math.PI / 2, false, 1, 'lighter');
    }
    spr(us[0], lx, curY, 54, 1, false);

    if (impP > 0){
      fx('slam', lx, ly1 + 36, impP, 1.45, 0, false, 1);
      fx('boom', lx, ly1 + 6, clamp(impP * 1.25, 0, 1), 1.35, 0, false, 0.96, 'lighter');
      fx('boom', lx - 56, ly1 + 14, clamp((impP - 0.08) * 1.3, 0, 1), 0.95, 0, false, 0.9, 'lighter');
      fx('boom', lx + 56, ly1 + 14, clamp((impP - 0.12) * 1.3, 0, 1), 0.95, 0, false, 0.9, 'lighter');
      fx('fireball', lx - 24 - impP * 75, ly1 - impP * 38, (p * 3) % 1, 0.85, -2.5, false, 0.9, 'lighter');
      fx('fireball', lx + 24 + impP * 75, ly1 - impP * 38, (p * 3 + 0.4) % 1, 0.85, -0.6, false, 0.9, 'lighter');
      sparks(lx, ly1, 22, 105, '#ff6a2b', '#ffe680', 3);
    }

  } else if (cs.kind === 'barrage_slash'){
    /* 4. 刃+射 · 弹幕追击斩：7道手绘箭矢/光矛弹雨 + 三连错位手绘 slash/cleave 疾风瞬斩 */
    cutInBg('rgba(10,18,28,' + (0.34 * fade).toFixed(2) + ')', '#6ef2d6');
    var ox = ux + uw * 0.16, oy = uy + uh * 0.58;
    spr(us[1] || us[0], ox, oy, 48, 1, false);
    fx('haste', ox + 12, oy + 12, (p * 2.2) % 1, 1.0, 0, false, 0.85, 'lighter');

    for (var bi = 0; bi < 6; bi++){
      var angB = -0.32 + bi * 0.13;
      var bp2 = clamp((p - bi * 0.04) / 0.48, 0, 1);
      if (bp2 <= 0) continue;
      var dB = 28 + bp2 * (uw * 0.68);
      fx(bi % 2 === 0 ? 'arrow' : 'lance', ox + Math.cos(angB) * dB, oy + Math.sin(angB) * dB, (p * 3) % 1, bi % 2 === 0 ? 1.15 : 0.82, angB, false, 0.95, 'lighter');
    }

    var hits = [
      [ux + uw * 0.54, uy + uh * 0.42, 0.08, false, 0.2],
      [ux + uw * 0.74, uy + uh * 0.58, 0.22, true, -0.25],
      [ux + uw * 0.64, uy + uh * 0.70, 0.36, false, 0.15]
    ];
    var bxCur = hits[0][0], byCur = hits[0][1];
    for (var hi = 0; hi < hits.length; hi++){
      var hp = clamp((p - hits[hi][2]) / 0.46, 0, 1);
      if (hp <= 0) continue;
      bxCur = hits[hi][0]; byCur = hits[hi][1];
      fx('slash', bxCur, byCur + 14, hp, 1.35, hits[hi][4], hits[hi][3], 1, 'lighter');
      fx('crit', bxCur, byCur + 10, clamp(hp * 1.2, 0, 1), 0.95, 0, false, 0.92, 'lighter');
      spr(us[0], bxCur - (hits[hi][3] ? -24 : 24), byCur, 46, 0.32, hits[hi][3]);
    }
    spr(us[0], bxCur, byCur, 52, 1, false);
    sparks(ux + uw * 0.66, uy + uh * 0.56, 16, 86, '#6ef2d6', '#ffffff', 4);

  } else if (cs.kind === 'flame_vortex'){
    /* 5. 刃+法 · 炎刃龙卷：巨型 haste 飓风 + 4 颗环绕 fireball + cleave 烈焰斩波横扫 */
    cutInBg('rgba(28,10,12,' + (0.36 * fade).toFixed(2) + ')', '#ff7043');
    var swP = clamp(p / 0.76, 0, 1);
    var vx = ux + uw * (0.24 + swP * 0.62), vy = uy + uh * 0.56;
    spr(us[1] || us[0], ux + uw * 0.16, uy + uh * 0.62, 48, 0.95, false);
    fx('charge', ux + uw * 0.16, uy + uh * 0.62 + 22, (p * 2) % 1, 0.95, 0, false, 0.85, 'lighter');

    fx('haste', vx, vy + 24, (p * 2.8) % 1, 1.95, 0, false, 0.95, 'lighter');
    fx('cleave', vx, vy + 22, (p * 2.0) % 1, 1.35, 0, (Math.floor(now / 90) % 2) === 1, 0.92, 'lighter');
    for (var fi2 = 0; fi2 < 4; fi2++){
      var fa = p * 9 + fi2 * (Math.PI / 2);
      var fx2 = vx + Math.cos(fa) * 44, fy2 = vy + Math.sin(fa) * 28;
      fx('fireball', fx2, fy2, (p * 3 + fi2 * 0.25) % 1, 0.95, fa + Math.PI / 2, false, 0.95, 'lighter');
    }
    if (p > 0.35) fx('boom', vx, vy + 10, clamp((p - 0.35) / 0.55, 0, 1), 1.1, 0, false, 0.85, 'lighter');
    spr(us[0], vx, vy + Math.sin(now / 35) * 6, 54, 1, (Math.floor(now / 65) % 2) === 1);
    sparks(vx, vy, 20, 88, '#ff7043', '#ffd466', 5);

  } else if (cs.kind === 'star_barrage'){
    /* 6. 射+法 · 星火陨弹：天空巨型 charge+frost 星门 + 5 枚冰火陨弹轰击 boom/zap */
    cutInBg('rgba(18,10,34,' + (0.38 * fade).toFixed(2) + ')', '#c48aff');
    var rx = ux + uw * 0.58, ry = uy + 72;
    fx('charge', rx, ry + 26, (p * 2.0) % 1, 1.85, 0, false, 0.95, 'lighter');
    fx('frost', rx, ry + 34, clamp(p * 1.1, 0, 1), 1.35, 0, false, 0.85, 'lighter');

    for (var sm = 0; sm < 5; sm++){
      var mp2 = clamp((p - 0.06 - sm * 0.07) / 0.46, 0, 1);
      if (mp2 <= 0) continue;
      var sx3 = rx - 76 + sm * 38, sy3 = ry;
      var ex3 = sx3 + 28, ey3 = uy + uh * (0.54 + (sm % 2) * 0.18);
      var mx3 = sx3 + (ex3 - sx3) * mp2, my3 = sy3 + (ey3 - sy3) * mp2;
      var angM = Math.atan2(ey3 - sy3, ex3 - sx3);
      fx(sm % 2 === 0 ? 'lance' : 'fireball', mx3, my3, (p * 3) % 1, 1.05, angM, false, 1, 'lighter');
      if (mp2 > 0.72){
        var bp3 = (mp2 - 0.72) / 0.28;
        fx(sm % 2 === 0 ? 'zap' : 'boom', ex3, ey3 + 12, bp3, 0.95, 0, false, 0.95, 'lighter');
      }
    }
    spr(us[0], ux + uw * 0.16, uy + uh * 0.64, 46, 0.96, false);
    spr(us[1] || us[0], ux + uw * 0.28, uy + uh * 0.58, 46, 0.96, false);
    sparks(rx, uy + uh * 0.56, 18, 96, '#c48aff', '#ffe680', 6);

  } else if (cs.kind === 'holy_burst'){
    /* 7. 任意+奶 · 圣光加护：巨型 blessing 圣光柱 + heal/shield 圣佑 + frost/crit 净化冲击 */
    cutInBg('rgba(10,24,22,' + (0.34 * fade).toFixed(2) + ')', '#74f2a8');
    var hx = ux + uw * 0.36, hy = uy + uh * 0.58;
    fx('blessing', hx, hy + 42, clamp(p * 1.15, 0, 1), 2.15, 0, false, 1, 'lighter');
    fx('heal', ux + uw * 0.18, hy + 28, clamp(p * 1.2, 0, 1), 1.55, 0, false, 0.95, 'lighter');
    fx('shield', hx, hy + 24, clamp(p * 1.1, 0, 1), 1.5, 0, false, 0.85, 'lighter');

    var waveP = clamp((p - 0.14) / 0.62, 0, 1);
    if (waveP > 0){
      var wx2 = hx + 30 + waveP * (uw * 0.44);
      fx('frost', wx2, hy + 30, waveP, 1.35, 0, false, 0.9, 'lighter');
      fx('crit', wx2 + 12, hy + 16, waveP, 1.15, 0, false, 0.95, 'lighter');
    }
    spr(us[0], ux + uw * 0.18, hy + 4, 48, 1, false);
    spr(us[1] || us[0], hx + 4, hy, 52, 1, false);
    sparks(hx + 24, hy, 20, 92, '#74f2a8', '#fffbe8', 7);

  } else if (cs.kind === 'tri_holy' || cs.kind === 'tri'){
    /* 8. 3只铁三角 · 圣盾三角阵：三鼠环绕 + shield/blessing/charge 复合圣阵 + chain 雷链汇聚 crit 爆裂 */
    cutInBg('rgba(14,14,28,' + (0.36 * fade).toFixed(2) + ')', '#ffd466');
    var rot = p * 1.25;
    var rad = Math.min(uw, uh) * (0.20 + 0.11 * Math.min(1, p * 2.2));
    var tFx = ['shield', 'zap', 'blessing'];
    fx('charge', cx, cy + 28, (p * 1.8) % 1, 1.85, 0, false, 0.9, 'lighter');
    fx('frost', cx, cy + 34, clamp(p * 1.1, 0, 1), 1.25, 0, false, 0.78, 'lighter');
    for (var k = 0; k < 3; k++){
      var ang = rot + k * (Math.PI * 2 / 3) - Math.PI / 2;
      var pxk = cx + Math.cos(ang) * rad, pyk = cy + Math.sin(ang) * rad * 0.68;
      fx('chain', pxk, pyk + 12, clamp(p * 1.2, 0, 1), 0.68, Math.atan2(cy - pyk, cx - pxk), false, 0.88, 'lighter');
      fx(tFx[k], pxk, pyk + 18, p, 1.05, 0, false, 0.95, 'lighter');
      if (us[k]) spr(us[k], pxk, pyk, 42, 1, false);
    }
    fx('crit', cx, cy + 20, clamp((p - 0.12) * 1.2, 0, 1), 1.35, 0, false, 1, 'lighter');
    sparks(cx, cy, 20, 96, '#ffd466', '#6be69e', 8);

  } else if (cs.kind === 'meteor'){
    /* 9. 3~4只纯输出 · 乱舞火雨阵：4颗巨型斜掠 fireball 流星 + 尾焰 + 四连 boom/slam 轰炸 */
    cutInBg('rgba(24,10,10,' + (0.36 * fade).toFixed(2) + ')', '#ff9d42');
    for (var m = 0; m < 4; m++){
      var mp = clamp((p - m * 0.08) / 0.56, 0, 1);
      if (mp <= 0) continue;
      var sx = ux + uw * (0.20 + m * 0.17), sy = uy + 24;
      var tx2 = sx + 86, ty2 = uy + uh * (0.52 + (m % 2) * 0.18);
      var mx2 = sx + (tx2 - sx) * mp, my2 = sy + (ty2 - sy) * mp;
      var angF = Math.atan2(ty2 - sy, tx2 - sx);
      /* 两段错位火球叠加出厚重拖尾 */
      fx('fireball', mx2 - Math.cos(angF) * 28, my2 - Math.sin(angF) * 28, (p * 3 + m * 0.2) % 1, 0.95, angF, false, 0.65, 'lighter');
      fx('fireball', mx2, my2, (p * 3 + m * 0.2) % 1, 1.35, angF, false, 1, 'lighter');
      if (mp > 0.65){
        var bp4 = (mp - 0.65) / 0.35;
        fx('boom', tx2, ty2 + 12, bp4, 1.2, 0, false, 0.98, 'lighter');
        if (m % 2 === 0) fx('slam', tx2, ty2 + 24, bp4, 0.82, 0, false, 0.85);
      }
    }
    sparks(cx, cy + 12, 22, 110, '#ff7b3b', '#ffe680', 9);

  } else if (cs.kind === 'allout'){
    /* 10. 5只满编 · 全军总攻：五鼠冲锋残影 + haste 疾风 + 全套职业手绘特效齐射轰炸 */
    cutInBg('rgba(18,12,28,' + (0.36 * fade).toFixed(2) + ')', '#ffd466');
    var chP = clamp(p / 0.68, 0, 1);
    var chE = 1 - Math.pow(1 - chP, 3);
    var fxSet = ['shield', 'cleave', 'lance', 'fireball', 'blessing'];
    for (var ai = 0; ai < 5; ai++){
      var au = us[ai] || us[0];
      var ay = uy + uh * (0.30 + ai * 0.125);
      var axStart = ux + 26 + (ai % 2) * 18;
      var axCur = axStart + (uw * 0.56) * chE;
      fx('haste', axCur - 22, ay + 10, (p * 2.6 + ai * 0.15) % 1, 1.05, 0, false, 0.88, 'lighter');
      spr(au, axCur - 18, ay, 42, 0.28, false);
      spr(au, axCur, ay, 44, 1, false);
      fx(fxSet[ai], axCur + 34, ay + 12, (p * 1.8 + ai * 0.12) % 1, 1.05, 0, false, 0.95, 'lighter');
    }
    if (p > 0.28){
      var ep = clamp((p - 0.28) / 0.65, 0, 1);
      fx('boom', ux + uw * 0.78, cy + 8, ep, 1.35, 0, false, 0.95, 'lighter');
      fx('crit', ux + uw * 0.74, cy + 12, ep, 1.25, 0, false, 0.95, 'lighter');
    }
    sparks(ux + uw * 0.74, cy, 22, 100, '#ffd466', '#ff8a4c', 10);

  } else if (cs.kind === 'star5'){
    /* 11. 五职齐聚 · 五色五芒星·终极奥义：多层神圣魔法阵 + 五道雷链星环 + 五鼠环绕 + 超新星大爆裂 */
    cutInBg('rgba(16,10,30,' + (0.42 * fade).toFixed(2) + ')', '#ffe680');
    var rot5 = p * 1.05;
    var rad5 = Math.min(uw, uh) * (0.20 + 0.16 * Math.min(1, p * 2.0));
    var fx5 = ['shield', 'cleave', 'lance', 'fireball', 'blessing'];

    /* 中心巨型复合手绘魔法曼陀罗 */
    fx('charge', cx, cy + 36, (p * 1.8) % 1, 2.25, 0, false, 0.95, 'lighter');
    fx('frost', cx, cy + 44, clamp(p * 1.15, 0, 1), 1.65, rot5 * 0.4, false, 0.9, 'lighter');
    fx('blessing', cx, cy + 46, clamp(p * 1.1, 0, 1), 1.9, 0, false, 0.85, 'lighter');

    for (var s = 0; s < 5; s++){
      var a5 = rot5 + s * (Math.PI * 2 / 5) - Math.PI / 2;
      var vx5 = cx + Math.cos(a5) * rad5, vy5 = cy + Math.sin(a5) * rad5 * 0.74;
      fx('chain', vx5, vy5 + 10, clamp(p * 1.25, 0, 1), 0.72, Math.atan2(cy - vy5, cx - vx5), false, 0.88, 'lighter');
      fx(fx5[s], vx5, vy5 + 16, (p * 1.5 + s * 0.12) % 1, 0.92, 0, false, 0.92, 'lighter');
      if (us[s]) spr(us[s], vx5, vy5, 42, 1, false);
    }
    fx('zap', cx, cy + 20, clamp(p * 1.25, 0, 1), 1.45, 0, false, 1, 'lighter');
    fx('crit', cx, cy + 22, clamp((p - 0.12) * 1.25, 0, 1), 1.55, 0, false, 1, 'lighter');
    if (p > 0.30) fx('boom', cx, cy + 16, clamp((p - 0.30) / 0.62, 0, 1), 1.4, 0, false, 0.95, 'lighter');
    sparks(cx, cy, 28, 120, '#ffe680', '#c48aff', 11);
  }
  /* 舞台底部参战仓鼠头像切入条，一眼看清本次合击由哪几只仓鼠联合释放 */
  drawComboCastStrip(us, ux, uy, uw, uh, (COMBO_GESTURES[cs.kind] && COMBO_GESTURES[cs.kind].col) || '#ffe066', fade, now, '×');
  ctx.restore();
}

/* ---------- 参战仓鼠头像切入条（合击 QTE 与合击演出共用，直观标出本次由哪些仓鼠联合出招） ---------- */
function drawComboCastStrip(units, ux, uy, uw, uh, col, alpha, now, sep){
  if (!units || !units.length) return;
  var clsLabel = { tank: '盾', blade: '刃', shot: '射', hex: '法', care: '奶' };
  var clsCol   = { tank: '#ffd466', blade: '#ff8a66', shot: '#7de0ff', hex: '#c48aff', care: '#74f2a8' };
  var cnt = Math.min(5, units.length);
  var compact = cnt >= 4;
  var pillW = compact ? 54 : (cnt === 3 ? 86 : 108);
  var pillH = 26;
  var gap = compact ? 10 : 14;
  var totalW = cnt * pillW + (cnt - 1) * gap;
  var bx = ux + Math.round((uw - totalW) / 2);
  var by = uy + uh - pillH - 12; /* 紧贴舞台底部边缘，不遮挡中场 */

  ctx.save();
  ctx.globalAlpha = alpha;
  /* 柔和底托条 */
  rr(bx - 8, by - 4, totalW + 16, pillH + 8, 12);
  ctx.fillStyle = 'rgba(16,12,28,0.84)';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = col || '#ffe066';
  ctx.stroke();

  for (var i = 0; i < cnt; i++){
    var u = units[i];
    if (!u) continue;
    var px = bx + i * (pillW + gap);
    var cKey = comboClsOf(u);
    var cTag = clsLabel[cKey] || '战';
    var cClr = clsCol[cKey] || '#ffd466';

    rr(px, by, pillW, pillH, 8);
    ctx.fillStyle = 'rgba(42,32,62,0.92)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = cClr;
    ctx.stroke();

    /* 像素头像 */
    var art = (typeof unitArtImg === 'function') ? unitArtImg(unitArtKey(u), false, u, now) : null;
    if (art && art.complete && art.naturalWidth > 0){
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(art, px + 3, by + 2, 22, 22);
      ctx.restore();
    }
    if (compact){
      /* 4~5 只时紧凑显示：头像 + 职业角标 */
      rr(px + 28, by + 6, 20, 14, 5);
      ctx.fillStyle = cClr; ctx.fill();
      txt(cTag, px + 38, by + 16, 8.5, '#1e1628', 'center', true);
    } else {
      /* 2~3 只时显示：头像 + 仓鼠名 + 职业角标 */
      var nm = (u.name || '仓鼠').slice(0, 3);
      txt(nm, px + 28, by + 16, 9, '#fff6df', 'left', true);
      rr(px + pillW - 19, by + 6, 15, 14, 5);
      ctx.fillStyle = cClr; ctx.fill();
      txt(cTag, px + pillW - 11.5, by + 16, 8, '#1e1628', 'center', true);
    }

    /* 头像之间的连接符（+ 或 ×） */
    if (i < cnt - 1){
      txt(sep || '+', px + pillW + gap / 2, by + 17, 11, col || '#ffe066', 'center', true);
    }
  }
  ctx.restore();
}

/* ---------- 限时合击手势轨道指引（玩家划出相同轨道触发合击，超时消失） ---------- */
function drawComboQte(now){
  var q = R.comboQte;
  if (!q || !L) return;
  if (S.phase !== 'play' || !aliveEnemies().length || aliveUnits().length < 2){
    R.comboQte = null;
    return;
  }
  var ux = L.pad, uy = L.giftY, uw = W - L.pad * 2, uh = L.giftH;
  var leftMs = q.t0 + q.dur - now;
  if (leftMs <= 0){
    R.comboQte = null;
    R.comboCdUntil = now + 4500;
    floatText('合击超时', ux + uw * 0.5, uy + uh * 0.48, '#cfc2b4', false);
    return;
  }
  var frac = clamp(leftMs / q.dur, 0, 1);
  var pts = [];
  for (var i = 0; i < q.pts.length; i++) pts.push(comboQteScreenPt(q.pts[i]));

  ctx.save();
  ctx.beginPath();
  rr(ux, uy, uw, uh, 12);
  ctx.clip();

  /* 半透明暗底 + 脉冲外框，突出手势轨道 */
  ctx.fillStyle = 'rgba(10, 8, 22, 0.44)';
  ctx.fillRect(ux, uy, uw, uh);
  var urgent = leftMs < 900;
  var pulse = 0.5 + 0.5 * Math.sin(now / (urgent ? 85 : 160));
  ctx.strokeStyle = urgent ? ('rgba(255,96,96,' + (0.65 + 0.35 * pulse).toFixed(2) + ')') : q.col;
  ctx.lineWidth = 2.6;
  rr(ux + 1.5, uy + 1.5, uw - 3, uh - 3, 11);
  ctx.stroke();

  /* 舞台上参与合击的仓鼠脚底聚光环，一眼看见台上谁在待命 */
  var qUs = q.castUnits || [];
  for (var qi = 0; qi < qUs.length; qi++){
    var qu = qUs[qi];
    if (!qu || !qu.alive) continue;
    var qx = stageXOf(qu, false), qy = stageYOf(qu, false) + 14;
    ctx.save();
    ctx.strokeStyle = q.col;
    ctx.lineWidth = 2.2;
    ctx.globalAlpha = 0.55 + 0.40 * pulse;
    ctx.beginPath();
    ctx.ellipse(qx, qy, 18 + 3 * pulse, 7 + 1.5 * pulse, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /* 底部参战仓鼠头像条 */
  drawComboCastStrip(qUs, ux, uy, uw, uh, q.col, 0.96, now, '+');

  /* 顶部合击提示条 + 倒计时进度条 */
  var barX = ux + 10, barY = uy + 8, barW = uw - 20, barH = 38;
  rr(barX, barY, barW, barH, 9);
  ctx.fillStyle = 'rgba(18,14,32,0.88)';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = urgent ? '#ff6b6b' : q.col;
  ctx.stroke();

  txt(q.title + ' · ' + q.hint, barX + 10, barY + 15.5, 10.5, '#fff6df', 'left', true);
  txt((leftMs / 1000).toFixed(1) + 's', barX + barW - 10, barY + 15.5, 10.5, urgent ? '#ff7b7b' : q.col, 'right', true);

  /* 倒计时条 */
  var tX = barX + 10, tY = barY + 24, tW = barW - 20, tH = 6;
  rr(tX, tY, tW, tH, 3);
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fill();
  if (frac > 0.01){
    rr(tX, tY, Math.max(6, tW * frac), tH, 3);
    ctx.fillStyle = urgent ? '#ff6464' : q.col;
    ctx.fill();
  }

  /* 虚线引导轨道 */
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([7, 7]);
  ctx.lineDashOffset = -(now * 0.045);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  for (var p0 = 0; p0 < pts.length; p0++){
    if (p0 === 0) ctx.moveTo(pts[p0][0], pts[p0][1]);
    else ctx.lineTo(pts[p0][0], pts[p0][1]);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  /* 已划通的实线高亮段 */
  if (q.step >= 2){
    ctx.strokeStyle = q.col;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    for (var p1 = 0; p1 < Math.min(q.step, pts.length); p1++){
      if (p1 === 0) ctx.moveTo(pts[p1][0], pts[p1][1]);
      else ctx.lineTo(pts[p1][0], pts[p1][1]);
    }
    ctx.stroke();
  }
  ctx.restore();

  /* 沿整条轨道循环滑动的引导光点，直观展示滑动方向 */
  if (pts.length >= 2){
    var segs = pts.length - 1;
    var cyc = ((now - q.t0) % 1200) / 1200;
    var fIdx = cyc * segs;
    var sIdx = Math.min(segs - 1, Math.floor(fIdx));
    var sFrac = fIdx - sIdx;
    var gx = pts[sIdx][0] + (pts[sIdx + 1][0] - pts[sIdx][0]) * sFrac;
    var gy = pts[sIdx][1] + (pts[sIdx + 1][1] - pts[sIdx][1]) * sFrac;
    ctx.save();
    ctx.fillStyle = q.col;
    ctx.globalAlpha = 0.35;
    ctx.beginPath(); ctx.arc(gx, gy, 11, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(gx, gy, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /* 各个路径节点（倒序绘制，确保起点 1 始终盖在闭合终点之上；已点亮=金白实心，下一目标=脉动光圈） */
  for (var ni = pts.length - 1; ni >= 0; ni--){
    var nx = pts[ni][0], ny = pts[ni][1];
    var doneN = ni < q.step;
    var isNext = ni === q.step;
    /* 若起点已完成且闭合终点尚未到达，不重复绘制已完成的起点压住终点 */
    if (doneN && ni === 0 && pts.length > 2 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) continue;
    ctx.save();
    if (isNext){
      ctx.strokeStyle = q.col;
      ctx.lineWidth = 2.4;
      ctx.globalAlpha = 0.55 + 0.45 * pulse;
      ctx.beginPath(); ctx.arc(nx, ny, 14 + 4 * pulse, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = doneN ? q.col : (isNext ? '#fffbe8' : 'rgba(24,20,38,0.86)');
    ctx.beginPath(); ctx.arc(nx, ny, doneN ? 8 : (isNext ? 10 : 8), 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = doneN ? '#ffffff' : q.col;
    ctx.lineWidth = 2;
    ctx.stroke();
    if (!doneN){
      txt(String(ni + 1), nx, ny + 3.5, 9, isNext ? '#241a10' : '#fff6df', 'center', true);
    }
    ctx.restore();
  }

  /* 玩家实时手指划出的发光轨迹 */
  if (q.trail && q.trail.length >= 2){
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = q.col;
    ctx.lineWidth = 9;
    ctx.globalAlpha = 0.72;
    ctx.beginPath();
    ctx.moveTo(q.trail[0][0], q.trail[0][1]);
    for (var ti = 1; ti < q.trail.length; ti++) ctx.lineTo(q.trail[ti][0], q.trail[ti][1]);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.5;
    ctx.globalAlpha = 0.96;
    ctx.stroke();
    ctx.restore();
  }

  /* 首次触发该种合击时：像素小手沿完整轨迹示范滑动（玩家按下手势时自动让位，松手未完成则重新示范） */
  if (q.firstGuide && !q.drawing && pts.length >= 2){
    var segLens = [];
    var totalLen = 0;
    for (var sl = 0; sl < pts.length - 1; sl++){
      var ddx = pts[sl + 1][0] - pts[sl][0];
      var ddy = pts[sl + 1][1] - pts[sl][1];
      var dLen = Math.max(1, Math.sqrt(ddx * ddx + ddy * ddy));
      segLens.push(dLen);
      totalLen += dLen;
    }
    var period = Math.max(1250, Math.min(2000, Math.round(totalLen * 3.8 + 450)));
    var cycH = ((now - q.t0) % period) / period;
    var pressT = 0, moveT = 0, handAlpha = 1;
    if (cycH < 0.14){
      pressT = cycH / 0.14;
      moveT = 0;
      handAlpha = 0.55 + 0.45 * pressT;
    } else if (cycH < 0.86){
      pressT = 1;
      moveT = (cycH - 0.14) / 0.72;
      handAlpha = 1;
    } else {
      pressT = Math.max(0, 1 - (cycH - 0.86) / 0.14);
      moveT = 1;
      handAlpha = pressT;
    }
    /* 按真实弧长采样当前小手位置 (hx, hy) 与示范尾迹 */
    var targetDist = moveT * totalLen;
    var acc = 0, hx = pts[0][0], hy = pts[0][1];
    var guideTrail = [[pts[0][0], pts[0][1]]];
    for (var si2 = 0; si2 < segLens.length; si2++){
      if (acc + segLens[si2] >= targetDist){
        var lf = (targetDist - acc) / segLens[si2];
        hx = pts[si2][0] + (pts[si2 + 1][0] - pts[si2][0]) * lf;
        hy = pts[si2][1] + (pts[si2 + 1][1] - pts[si2][1]) * lf;
        guideTrail.push([hx, hy]);
        break;
      }
      acc += segLens[si2];
      guideTrail.push([pts[si2 + 1][0], pts[si2 + 1][1]]);
    }

    ctx.save();
    /* 小手划过的半透明金色光带 */
    if (guideTrail.length >= 2 && moveT > 0.01){
      ctx.globalAlpha = 0.48 * handAlpha;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = q.col || '#ffd466';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(guideTrail[0][0], guideTrail[0][1]);
      for (var gi2 = 1; gi2 < guideTrail.length; gi2++) ctx.lineTo(guideTrail[gi2][0], guideTrail[gi2][1]);
      ctx.stroke();
    }

    /* 指尖按压波纹 */
    ctx.globalAlpha = (0.45 + 0.35 * pressT) * handAlpha;
    ctx.strokeStyle = '#fff5cc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(hx, hy, 7 + (1 - pressT) * 9, 0, Math.PI * 2);
    ctx.stroke();

    /* 2px 像素风指向小手（食指尖精准落在 (hx, hy)） */
    var px0 = Math.round(hx), py0 = Math.round(hy + (1 - pressT) * 4);
    ctx.globalAlpha = handAlpha;
    drawPixelHand(px0, py0, 2);
    ctx.restore();
  }

  ctx.restore();
}

/* ---------- 章节/关卡氛围光效 + 常驻关卡特色徽章 + 局内突发事件 HUD ---------- */
function drawBattleEventHud(now){
  if (!L) return;
  var sx = L.pad, sy = L.giftY, sw = W - L.pad * 2, sh = L.giftH;
  var gim = R.mod && R.mod.gimmick;

  /* 关卡/章节氛围微染色：低温冷库 / 总部流水线 / 鼠海狂潮 / 断电夜班 */
  if (R.mod && (R.mod.cold || R.mod.hq || gim === 'swarm' || gim === 'blackout')){
    ctx.save();
    rr(sx, sy, sw, sh, 12);
    ctx.clip();
    if (R.mod.cold){
      var cg = ctx.createLinearGradient(sx, sy, sx, sy + sh);
      cg.addColorStop(0, 'rgba(110,196,255,0.13)');
      cg.addColorStop(0.45, 'rgba(110,196,255,0.03)');
      cg.addColorStop(1, 'rgba(130,214,255,0.11)');
      ctx.fillStyle = cg;
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = 'rgba(138,220,255,0.42)';
      ctx.lineWidth = 2;
      rr(sx + 1, sy + 1, sw - 2, sh - 2, 12);
      ctx.stroke();
    } else if (R.mod.hq){
      var hg = ctx.createLinearGradient(sx, sy, sx, sy + sh);
      hg.addColorStop(0, 'rgba(255,186,88,0.11)');
      hg.addColorStop(0.5, 'rgba(255,140,70,0.02)');
      hg.addColorStop(1, 'rgba(255,176,82,0.10)');
      ctx.fillStyle = hg;
      ctx.fillRect(sx, sy, sw, sh);
      ctx.strokeStyle = 'rgba(255,196,102,0.36)';
      ctx.lineWidth = 2;
      rr(sx + 1, sy + 1, sw - 2, sh - 2, 12);
      ctx.stroke();
    } else if (gim === 'swarm'){
      var swP = 0.5 + 0.5 * Math.sin(now / 260);
      ctx.strokeStyle = 'rgba(255,112,84,' + (0.28 + 0.22 * swP).toFixed(2) + ')';
      ctx.lineWidth = 2.2;
      rr(sx + 1, sy + 1, sw - 2, sh - 2, 12);
      ctx.stroke();
    } else if (gim === 'blackout'){
      ctx.fillStyle = 'rgba(14,12,34,0.28)';
      ctx.fillRect(sx, sy, sw, sh);
      var bkP = 0.5 + 0.5 * Math.sin(now / 220);
      ctx.strokeStyle = 'rgba(155,134,255,' + (0.30 + 0.25 * bkP).toFixed(2) + ')';
      ctx.lineWidth = 2;
      rr(sx + 1, sy + 1, sw - 2, sh - 2, 12);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* 关卡机制已在地图选关栏、整备预告、开局入场卡及棋盘视觉中完整呈现，不再在舞台左下角重复堆叠胶囊 */

  var ev = R.battleEvt;
  if (!ev) return;
  var leftMs = (ev.t0 + ev.dur) - now;
  if (leftMs <= 0){
    if (ev.kind === 'golden_rat' && ev.foe && ev.foe.alive){
      ev.foe.alive = false;
      floatText('金鼠溜走了!', stageXOf(ev.foe, true), stageYOf(ev.foe, true) - 10, '#ffe680', false);
      pushLog('金鼠快递溜走了');
      if (typeof promoteFromQueue === 'function') promoteFromQueue();
    } else if (ev.kind === 'oven'){
      pushLog('烤箱暴走结束');
    }
    R.battleEvt = null;
    return;
  }

  /* 金鼠快递场上金色光环 */
  if (ev.kind === 'golden_rat' && ev.foe && ev.foe.alive){
    var gx = stageXOf(ev.foe, true), gy = stageYOf(ev.foe, true);
    var gp = 0.5 + 0.5 * Math.sin(now / 120);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,230,112,' + (0.55 + 0.4 * gp).toFixed(2) + ')';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(gx, gy, 18 + gp * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,236,128,' + (0.14 + 0.12 * gp).toFixed(2) + ')';
    ctx.beginPath();
    ctx.arc(gx, gy, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /* 合击手势/演出期间暂隐事件条，避免遮挡手势轨道 */
  if (R.comboQte || R.comboScene) return;

  var pct = clamp(leftMs / Math.max(1, ev.dur), 0, 1);
  var bw = Math.min(258, sw - 20), bh = 34;
  var bx = sx + Math.round((sw - bw) / 2);
  var by = sy + 54;
  var accent = ev.col || '#ffd466';

  ctx.save();
  rr(bx, by, bw, bh, 6);
  ctx.fillStyle = 'rgba(34,25,50,0.92)';
  ctx.fill();
  ctx.save();
  rr(bx + 1, by + 1, bw - 2, bh - 2, 5);
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(bx, by, bw, 2);
  ctx.fillStyle = 'rgba(8,5,16,0.42)';
  ctx.fillRect(bx, by + bh - 3, bw, 3);
  ctx.restore();
  rr(bx, by, bw, bh, 6);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = accent;
  ctx.stroke();

  var progTxt = '';
  if (ev.target > 0 && ev.kind !== 'golden_rat'){
    progTxt = ' ' + Math.min(ev.cur, ev.target) + '/' + ev.target;
  }
  txt(ev.title + progTxt, bx + 9, by + 13.5, 9.5, accent, 'left', true);
  txt((leftMs / 1000).toFixed(1) + 's', bx + bw - 9, by + 13.5, 9, '#fff2c4', 'right', true);
  txt(ev.desc, bx + 9, by + 24.5, 8.2, '#e4dcf2', 'left', false);

  /* 底部像素倒计时条 */
  var barX = bx + 8, barY = by + bh - 5, barW = bw - 16, barH = 2.5;
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(barX, barY, barW, barH);
  ctx.fillStyle = accent;
  ctx.fillRect(barX, barY, Math.max(2, Math.round(barW * pct)), barH);
  ctx.restore();
}

/* ---------- 狂热加速舞台光环 + 4消/5消合击横幅 ---------- */
function drawFrenzyAndComboHud(now){
  drawBattleEventHud(now);
  drawComboScene(now);
  drawComboQte(now);
  /* 狂热加速（Cascade >= 2）：舞台金边呼吸 + 右上「狂热 ×1.45」徽章 */
  if (R.frenzyUntil && now < R.frenzyUntil && L){
    var leftMs = R.frenzyUntil - now;
    var fPulse = 0.5 + 0.5 * Math.sin(now / 140);
    var sx = L.pad, sy = L.giftY, sw = W - L.pad * 2, sh = L.giftH;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,212,102,' + (0.45 + 0.35 * fPulse).toFixed(2) + ')';
    ctx.lineWidth = 2.5;
    rr(sx + 1, sy + 1, sw - 2, sh - 2, 12);
    ctx.stroke();

    var secStr = (leftMs / 1000).toFixed(1) + 's';
    var badgeW = 92, badgeH = 20;
    var bx = sx + sw - badgeW - 8, by = sy + 50;
    rr(bx, by, badgeW, badgeH, 10);
    ctx.fillStyle = 'rgba(46,32,12,0.88)'; ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = '#ffd466'; ctx.stroke();
    txt('狂热 ×1.45 ' + secStr, bx + badgeW / 2, by + 13.5, 9.5, '#ffe88a', 'center', true);
    ctx.restore();
  }

  /* 全厂爆产 / 全队合击 舞台光浪与冲击环 */
  if (R.ultAnim && L){
    var ua = R.ultAnim;
    var uAge = now - ua.t0;
    if (uAge >= ua.dur){
      R.ultAnim = null;
    } else {
      var up = uAge / ua.dur;
      var uFade = 1 - up;
      var ux = L.pad, uy = L.giftY, uw = W - L.pad * 2, uh = L.giftH;
      ctx.save();
      ctx.beginPath();
      rr(ux, uy, uw, uh, 12);
      ctx.clip();
      /* 全屏金闪 + 从左向右扫过的爆产光带 */
      ctx.fillStyle = 'rgba(255,212,102,' + ((ua.soft ? 0.14 : 0.24) * uFade).toFixed(2) + ')';
      ctx.fillRect(ux, uy, uw, uh);
      var sweepX = ux - 40 + (uw + 80) * up;
      var sg = ctx.createLinearGradient(sweepX - 45, 0, sweepX + 45, 0);
      sg.addColorStop(0, 'rgba(255,236,150,0)');
      sg.addColorStop(0.5, 'rgba(255,244,186,' + ((ua.soft ? 0.42 : 0.65) * uFade).toFixed(2) + ')');
      sg.addColorStop(1, 'rgba(255,236,150,0)');
      ctx.fillStyle = sg;
      ctx.fillRect(sweepX - 45, uy, 90, uh);
      /* 中心扩散冲击环 */
      var rcx = ux + uw * 0.52, rcy = uy + uh * 0.56;
      ctx.strokeStyle = 'rgba(255,224,112,' + (0.75 * uFade).toFixed(2) + ')';
      ctx.lineWidth = 3 * uFade + 1;
      ctx.beginPath();
      ctx.arc(rcx, rcy, 16 + up * uw * 0.58, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* 全队合击 / 协同合击 / 爆产 金色连携光束 */
  if (R.comboBeams && R.comboBeams.length){
    for (var bi = R.comboBeams.length - 1; bi >= 0; bi--){
      var bm = R.comboBeams[bi];
      var bAge = now - bm.t0;
      if (bAge < 0) continue;
      if (bAge >= bm.dur){ R.comboBeams.splice(bi, 1); continue; }
      var bp = bAge / bm.dur;
      var bFade = 1 - bp;
      var headT = Math.min(1, bp * 1.45);
      var tailT = Math.max(0, bp * 1.2 - 0.35);
      var x1 = bm.sx + (bm.tx - bm.sx) * tailT;
      var y1 = bm.sy + (bm.ty - bm.sy) * tailT;
      var x2 = bm.sx + (bm.tx - bm.sx) * headT;
      var y2 = bm.sy + (bm.ty - bm.sy) * headT;
      ctx.save();
      ctx.globalAlpha = Math.min(1, bFade * 1.3);
      ctx.lineCap = 'round';
      ctx.strokeStyle = bm.col || '#ffd466';
      ctx.lineWidth = bm.wide ? 7 : 5;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.strokeStyle = '#fffbe6';
      ctx.lineWidth = bm.wide ? 3 : 2;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      if (typeof drawFourPointStar === 'function'){
        drawFourPointStar(x2, y2, bm.wide ? 8 : 6, bp * 5, '#fffbe6');
      }
      ctx.restore();
    }
  }

  /* 4消协同合击 / 5消全队合击 顶部轻量横幅（不挡仓鼠） */
  if (R.comboBanner){
    var cb = R.comboBanner;
    var age = now - cb.t0;
    if (age >= cb.dur){ R.comboBanner = null; return; }
    var p = age / cb.dur;
    var alpha = p < 0.14 ? (p / 0.14) : (p > 0.72 ? Math.max(0, (1 - p) / 0.28) : 1);
    var slideY = p < 0.14 ? (1 - p / 0.14) * 6 : 0;
    var cx = W / 2, cy = L.giftY + 60 - slideY;
    ctx.save();
    ctx.globalAlpha = alpha;
    var lineTxt = cb.sub ? (cb.text + ' · ' + cb.sub) : cb.text;
    var maxW = W - L.pad * 2 - 16;
    var fs = 10;
    var fam = (typeof PIXEL_FONT_FAMILY !== 'undefined' && PIXEL_FONT_FAMILY) ? PIXEL_FONT_FAMILY : '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.font = '700 ' + fs + 'px ' + fam;
    var tw = ctx.measureText(lineTxt).width;
    while (tw + 24 > maxW && fs > 8){
      fs -= 0.5;
      ctx.font = '700 ' + fs + 'px ' + fam;
      tw = ctx.measureText(lineTxt).width;
    }
    var bw = Math.min(maxW, Math.max(150, Math.round(tw + 26)));
    var bh = 24;
    rr(cx - bw / 2, cy - bh / 2, bw, bh, 12);
    ctx.fillStyle = 'rgba(28,19,38,0.92)'; ctx.fill();
    ctx.lineWidth = 1.6; ctx.strokeStyle = cb.color || '#ffd466'; ctx.stroke();
    txt(lineTxt, cx, cy + Math.round(fs * 0.38), fs, cb.color || '#ffd466', 'center', true);
    ctx.restore();
  }
}

var _rpgDrawOverlay = draw;
draw = function(){
  _rpgDrawOverlay();
  if (S.phase === 'play'){
    var nowO = performance.now();
    var hasSafe = (typeof SAFE_TOP !== 'undefined' && SAFE_TOP) || (typeof SAFE_BOT !== 'undefined' && SAFE_BOT);
    if (hasSafe){ ctx.save(); ctx.translate(0, SAFE_TOP || 0); }
    drawBoardLinkOverlay(nowO);
    drawFrenzyAndComboHud(nowO);
    drawStarGuides(nowO);
    drawIntroOverlay();
    if (R.paused && typeof drawPauseModal === 'function') drawPauseModal();
    if (hasSafe) ctx.restore();
  }
};

/* 抬手蓄力轻后撤 → 出手瞬间单次顺滑前探（消除原先蓄力+出手双波峰来回抽搐） */
function lungeDX(o, isFoe){
  if (!o) return 0;
  var dir = isFoe ? -1 : 1;
  var isMelee = (typeof rangeBandOf === 'function') ? (rangeBandOf(o) === 'melee') : (o.range !== 'far');
  if (o.animStrike){
    var sa = performance.now() - o.animStrike;
    if (sa >= 0 && sa < 180){
      var t = sa / 180;
      var amp = isMelee ? 11 : 4;
      return Math.sin((1 - t) * Math.PI) * amp * dir;
    }
  }
  if (o.windup > 0){
    var wp = clamp(1 - o.windup / Math.max(1, STAGE.windupMs), 0, 1);
    return -Math.sin(wp * Math.PI * 0.5) * (isMelee ? 3.5 : 1.5) * dir;
  }
  return 0;
}

/* ---------- 像素贴图（Tessera 出的 16×16，注入成 64×64 data URL） ----------
   有贴图就画贴图（NEAREST），没有就退回下面那套代码绘制的像素化渲染。
   注意：UNIT_ART 是构建时追加在文件末尾的，本层加载时它还不在 —— 必须"用的时候再读"，
   不能在加载时缓存成局部变量（否则永远是空表，画面全退回矢量）。 */
var ART_IMG = {};
var ART_DIAG = { draws: 0, misses: 0 };

function unitArtMap(){
  if (typeof window === 'undefined') return {};
  if (!window.UNIT_ART) window.UNIT_ART = {};
  return window.UNIT_ART;
}

function unitArtKey(o){
  var line = (o.cls && o.cls !== 'none') ? o.cls : 'none';
  return line + '-' + (o.tier || 1);
}

/* 敌方专用贴图键：foe-<type>-<tier>（Tessera 单独出的敌方造型）
   没有的话退回"我方同款 + 换色"（<cls>-<tier>-foe）。 */
function foeArtKeys(o){
  var out = [];
  if (o && o.type){
    out.push('foe-' + o.type + '-' + (o.tier || 1));
    if (o.type === 'blast') out.push('foe-shell-' + (o.tier || 1));   /* 新原型暂无专属美术 */
  }
  out.push(unitArtKey(o) + '-foe');
  out.push(unitArtKey(o));
  return out;
}

/* 按优先级取第一张"存在的"贴图：一旦命中就认它，不再往下退。
   否则贴图还在解码的那几帧会掉到下一档 —— 敌人会短暂变成"我方同款"。 */
var _artRedrawTimer = 0;
function _scheduleArtRedraw(){
  if (_artRedrawTimer || typeof setTimeout !== 'function') return;
  _artRedrawTimer = setTimeout(function(){
    _artRedrawTimer = 0;
    try {
      if (typeof S !== 'undefined' && S.phase === 'shop' && typeof drawShop === 'function') drawShop();
      else if (typeof S !== 'undefined' && S.phase === 'map' && typeof drawFactoryMap === 'function') drawFactoryMap();
    } catch (e) {}
  }, 16);
}

function artFromMap(map, keys){
  var k = null;
  for (var i = 0; i < keys.length; i++){
    if (map[keys[i]]){ k = keys[i]; break; }
  }
  if (!k) return null;
  var img = ART_IMG[k];
  if (!img){
    img = new Image();
    img.__ready = false;
    img.onload = function(){ img.__ready = true; _scheduleArtRedraw(); };
    img.onerror = function(){ img.__ready = false; };
    img.src = map[k];
    ART_IMG[k] = img;
  }
  return img.__ready ? img : null;
}

/* 启动预热：把技能 / 天赋 / 转职证 / 职业等小图标提前解码，首次打开商店/仓鼠盒/战斗就能立刻显示图标 */
function warmCommonIcons(){
  var map = unitArtMap();
  var prefixes = ['skill-', 'talent-', 'cert-', 'class-', 'gear-', 'mod-'];
  for (var k in map){
    if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
    for (var p = 0; p < prefixes.length; p++){
      if (k.indexOf(prefixes[p]) === 0){ artFromMap(map, [k]); break; }
    }
  }
}
if (typeof setTimeout === 'function'){ setTimeout(warmCommonIcons, 0); }

/* 预热：进场就把这批敌人 / 我方贴图开始解码，第一帧就不会回退成别的造型 */
function warmUnitArt(list, isFoe){
  if (!list) return;
  for (var i = 0; i < list.length; i++){
    var u = list[i];
    if (u) unitArtImg(unitArtKey(u), isFoe, u);
  }
}

/* 图标（buff-/gear-/mod-/snack-/tool- 前缀）走同一张注入表 */
/* 底部工具条的图标：有像素图标就画图标，没有就退回原来的代码绘制 */
var _drawToolMark = drawToolMark;
drawToolMark = function(cx, cy, s, i, on){
  var id = ['tool-pack', 'tool-hamster', 'tool-gift'][i];
  var ic = iconImg(id);
  if (ic){
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = on ? 1 : 0.32;
    ctx.drawImage(ic, Math.round(cx - s / 2), Math.round(cy - s / 2), s, s);
    ctx.restore();
    return;
  }
  return _drawToolMark.apply(null, arguments);
};
function iconImg(id){
  if (!id) return null;
  return artFromMap(unitArtMap(), [id]);
}
/* ---------- 多帧动画（新美术包） ----------
   待机 idle1/idle2 每 400ms 交替；出手前 200ms 进 windup；出手后 140ms 显示 strike；
   在本帧里位移过就用 hop（跳跃）。找不到帧就退回静态贴图。 */
/* 敌方也用同一套 5 帧：待机交替、蓄力、出手、移动 */
function foeFrameName(o, now){
  if (!o) return null;
  if (o.animStrike && now - o.animStrike < 160) return 'strike';
  if (o.windup && o.windup > 0) return 'windup';
  if (o.movedAt && now - o.movedAt < 200){
    return (Math.floor(now / 150) % 2 === 0) ? 'hop' : 'idle1';
  }
  return (Math.floor(now / 400) % 2 === 0) ? 'idle1' : 'idle2';
}

function unitFrameName(u, isFoe, now){
  if (isFoe || !u) return null;
  if (u.animStrike && now - u.animStrike < 140) return 'strike';
  var nextAt = 0;
  if (u.atkMs && u.timerMs !== undefined) nextAt = u.atkMs - (u.timerMs || 0);
  else if (u.need && u.atkMs) nextAt = Math.max(0, u.atkMs - (u.timerMs || 0));
  if (u.atkMs && nextAt > 0 && nextAt < 200) return 'windup';
  if (u.movedAt && now - u.movedAt < 200){
    /* 移动：接触帧(idle1) 与 空中帧(hop) 交替，形成"跳着走"的节奏 */
    return (Math.floor(now / 150) % 2 === 0) ? 'hop' : 'idle1';
  }
  return (Math.floor(now / 400) % 2 === 0) ? 'idle1' : 'idle2';
}

function unitFrameImg(key, frame){
  try {
    var map = window.UNIT_FRAMES;
    if (!map || !map[key] || !frame || !map[key][frame]) return null;
    var id = key + '|' + frame;
    var img = ART_IMG[id];
    if (!img){
      img = new Image();
      img.__ready = false;
      img.onload = function(){ img.__ready = true; };
      img.src = map[key][frame];
      ART_IMG[id] = img;
    }
    return img.__ready ? img : null;
  } catch (e) { return null; }
}

function unitArtImg(key, isFoe, o, now){
  var t = now || performance.now();
  if (!isFoe){
    var fr = unitFrameName(o, isFoe, t);
    var img = fr ? unitFrameImg(key, fr) : null;
    if (img) return img;
  }
  if (isFoe){
    var fk = 'foe-' + ((o && o.type) || key.split('-')[0]) + '-' + ((o && o.tier) || 1);
    var fr2 = foeFrameName(o, t);
    var fim = fr2 ? unitFrameImg(fk, fr2) : null;
    if (fim) return fim;
    /* 新原型（blast）暂无美术：借同类 */
    if (o && o.type === 'blast'){
      var fim2 = fr2 ? unitFrameImg('foe-shell-' + (o.tier || 1), fr2) : null;
      if (fim2) return fim2;
    }
  }
  var map = unitArtMap();
  return artFromMap(map, isFoe ? foeArtKeys(o || { cls: key.split('-')[0], tier: 1 }) : [key]);
}

/* 跳跃离地量：移动中按 150ms 一拍做抛物线，最高 3px；不移动就是 0 */
function hopLift(o, now){
  if (!o || !o.movedAt || now - o.movedAt > 200) return 0;
  /* 和帧选择同一节拍：hop（空中）抬 3px，idle1（触地）回 0 —— 这样"飘"的感觉消失 */
  return (Math.floor(now / 150) % 2 === 0) ? 3 : 0;
}

/* 把精灵画成纯白剪影再叠上去：受击闪光的通用做法（不画光斑，整只闪） */
var TINT_CV = null, TINT_CTX = null, TINT_KEY = "";
function tintSprite(img, x, gy, s, alpha){
  try {
    var key = img.src ? (img.src.length + ":" + s) : ("n" + s);
    if (!TINT_CV){ TINT_CV = document.createElement("canvas"); TINT_CTX = TINT_CV.getContext("2d"); }
    if (TINT_CV.width !== s || TINT_CV.height !== s){ TINT_CV.width = s; TINT_CV.height = s; TINT_KEY = ""; }
    if (TINT_KEY !== key){
      TINT_CTX.clearRect(0, 0, s, s);
      TINT_CTX.imageSmoothingEnabled = false;
      TINT_CTX.drawImage(img, 0, 0, s, s);
      TINT_CTX.globalCompositeOperation = "source-in";
      TINT_CTX.fillStyle = "#ffffff";
      TINT_CTX.fillRect(0, 0, s, s);
      TINT_CTX.globalCompositeOperation = "source-over";
      TINT_KEY = key;
    }
    ctx.save();
    ctx.globalAlpha = Math.min(0.72, alpha * 0.72);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(TINT_CV, Math.round(x - s / 2), Math.round(gy - s), s, s);
    ctx.restore();
  } catch (e) {}
}

function drawArtImage(img, x, gy, s, dead){
  ctx.save();
  if (dead) ctx.globalAlpha = 0.32;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(x - s / 2), Math.round(gy - s), s, s);
  ctx.restore();
}

/* 纸箱鼠的"纸箱"：贴图是同一套仓鼠，箱子用几笔代码叠上去，保住原来那个梗 */
function drawCrateTag(x, gy, s){
  var w = 22, h = 15;
  var bx = Math.round(x - w / 2), by = Math.round(gy - s * 0.95);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#c99a5b'; ctx.fillRect(bx, by, w, h);
  ctx.fillStyle = '#a9762c'; ctx.fillRect(bx, by, w, 3);
  ctx.fillStyle = '#e6cf9e'; ctx.fillRect(bx + w / 2 - 2, by, 4, h);
  ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(bx, by + h - 2, w, 2);
  ctx.restore();
}

/* ---------- 像素化渲染（真像素，零许可风险） ----------
   做法：把角色本体按 1/scale 的分辨率画进离屏画布，再用 NEAREST 放大回原尺寸。
   64 / 2 = 32 逻辑像素；血条与文字仍走矢量，保持清晰。
   scale 由 game.json 的 rules.artPixelScale 控制（1 = 关闭，回到矢量）。 */
var PIXEL = { canvas: null, ctx: null };

function pixelCtx(){
  if (!PIXEL.ctx){
    var c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    PIXEL.canvas = c;
    PIXEL.ctx = c.getContext('2d');
  }
  return PIXEL.ctx;
}

function drawSpriteArtDirect(o, isFoe, now, x, gy, s, dead){
  ctx.save();
  if (dead) ctx.globalAlpha = 0.32;

  /* 影子 */
  ctx.globalAlpha *= 0.32;
  ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(x, gy + 1, s * 0.3, s * 0.1, 0, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = dead ? 0.32 : 1;

  /* 本体（敌我用同一套画法，靠朝向镜像区分） */
  if (isFoe){
    ctx.save();
    ctx.translate(x, gy - s * 0.86);
    ctx.scale(-1, 1);
    drawFoeArt(0, 0, s, o);
    ctx.restore();
  } else {
    drawHamsterArt(x - s / 2, gy - s * 0.86, s, o);
  }

  /* 手里的武器：抬手时前送、释放后回摆（swing -0.6 → 0.8） */
  var swing = o.windup > 0 ? (-0.6 + (1 - o.windup / STAGE.windupMs) * 1.4) : 0;
  drawWeapon(o.cls || o.line, o.tier || 1,
             x + (isFoe ? -1 : 1) * s * 0.32, gy - s * 0.46,
             s, isFoe ? -1 : 1, swing, isFoe);

  /* 受伤闪一下 */
  if (now < (o.flash || 0)){
    ctx.save();
    ctx.globalAlpha = 0.4;
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(x, gy - s * 0.45, s * 0.34, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawSpriteArt(o, isFoe, now, x, gy, s, dead){
  var scale = (RULES.artPixelScale === undefined) ? 2 : Number(RULES.artPixelScale);
  if (!scale || scale <= 1 || typeof document === 'undefined'){
    drawSpriteArtDirect(o, isFoe, now, x, gy, s, dead);
    return;
  }
  /* 抓一块能装下"人 + 挥出去的武器"的区域 */
  var rw = s * 2, rh = s * 1.7;
  var rx = x - rw / 2, ry = gy - s * 1.2;
  var cw = Math.max(8, Math.round(rw / scale)), chh = Math.max(8, Math.round(rh / scale));

  var pc = pixelCtx();
  if (PIXEL.canvas.width !== cw || PIXEL.canvas.height !== chh){
    PIXEL.canvas.width = cw; PIXEL.canvas.height = chh;
  }
  pc.setTransform(1, 0, 0, 1, 0, 0);
  pc.clearRect(0, 0, cw, chh);
  /* 把世界坐标缩进离屏画布：世界 (rx,ry) → 画布 (0,0)，缩比 1/scale */
  pc.setTransform(1 / scale, 0, 0, 1 / scale, -rx / scale, -ry / scale);

  var real = ctx;
  ctx = pc;
  try { drawSpriteArtDirect(o, isFoe, now, x, gy, s, dead); }
  finally { ctx = real; }

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(PIXEL.canvas, rx, ry, rw, rh);
  ctx.restore();
}

/* ---------- 一个角色的全部画法（以后接美术只需要换这里的两笔） ----------
   没有卡片：本体 + 影子 + 头顶血条 + 脚下出手条 + 名字。
   位置来自 o.x（真的在走），前后深度来自 o.yo。 */
/* 天赋徽章：名字上方一排小片，最多 3 枚，写"硬化 Ⅱ"这种两字 + 罗马数字 */
var TALENT_SHORT = { tank: '硬', blade: '血', shot: '穿', hex: '烬', care: '苏' };
var TALENT_SIDE = { tank: '硬', blade: '嗜', shot: '穿', hex: '烬', care: '苏' };
function talentLabel(id){
  var def = TALENT_DEF[id];
  return def ? def.name : id;
}
/* 精英标记：脚下金环 + 头顶一颗小三角冠 */
/* 引信鼠头顶醒目倒计时标牌 + 临爆前脚下红色警报圈 */
function drawBlastFuse(x, y, s, fuseLeftMs, fuseTotal, now){
  var left = Math.max(0, fuseLeftMs || 0);
  var total = Math.max(1000, fuseTotal || 11000);
  var urgent = left <= 3000;
  var secTxt = '爆 ' + (left / 1000).toFixed(1) + 's';
  ctx.save();
  /* 临近引爆（≤3.5s）脚下出现闪烁红圈 */
  if (left <= 3500){
    var k = 1 - left / 3500;
    var flash = 0.45 + 0.55 * Math.sin(now / (urgent ? 55 : 110));
    ctx.fillStyle = 'rgba(255,70,48,' + (0.12 + 0.16 * flash).toFixed(2) + ')';
    ctx.beginPath();
    ctx.ellipse(x, y + 2, s * (0.48 + k * 0.22), s * (0.17 + k * 0.08), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,110,72,' + flash.toFixed(2) + ')';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  /* 头顶倒计时像素标牌（位于血条上方，一眼看清还剩几秒爆炸） */
  var bw = 46, bh = 15;
  var bx = Math.round(x - bw / 2);
  var by = Math.max((STAGE2.top || 0) + 2, Math.round(y - s * 0.86 - 24));
  if (urgent){
    bx += Math.round(Math.sin(now / 35) * 1.5);
  }
  ctx.fillStyle = '#140c18';
  ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
  ctx.fillStyle = urgent ? ((Math.floor(now / 120) % 2 === 0) ? '#c92a2a' : '#6b1616') : '#3b1e16';
  ctx.fillRect(bx, by, bw, bh);
  ctx.strokeStyle = urgent ? '#ffe066' : '#ff9248';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
  /* 底部迷你倒计时进度条 */
  var pct = Math.max(0, Math.min(1, left / total));
  ctx.fillStyle = urgent ? '#ffe066' : '#ff8a48';
  ctx.fillRect(bx + 1, by + bh - 2, Math.round((bw - 2) * pct), 2);
  txt(secTxt, bx + bw / 2, by + 10.5, 8.5, urgent ? '#fff5cc' : '#ffd8a8', 'center', true);
  ctx.restore();
}

/* 引信鼠爆炸：5 帧序列（点火→爆闪→火球→冲击环→余烟），共 500ms */
function drawBlastFx(now){
  if (!R.blastFx || !R.blastFx.length) return;
  var keep = [];
  for (var i = 0; i < R.blastFx.length; i++){
    var f = R.blastFx[i];
    var age = now - f.t0;
    if (age > 520) continue;
    keep.push(f);
    var idx = Math.min(5, Math.max(1, Math.floor(age / 104) + 1));
    var img = unitFrameImg('fx-blast-' + idx, 'idle1') ||
              (typeof artFromMap === 'function' ? artFromMap(unitArtMap(), ['fx-blast-' + idx]) : null);
    if (img){
      var s2 = 96;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = Math.max(0, 1 - age / 520);
      ctx.drawImage(img, Math.round(f.x - s2 / 2), Math.round(f.y - s2 / 2), s2, s2);
      ctx.restore();
    } else {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,150,90,' + Math.max(0, 0.8 - age / 600) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(f.x, f.y, 12 + age / 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }
  R.blastFx = keep;
}

/* Boss / 精英脚底光环（画在精灵下方，增强压迫感与辨识度） */
function drawFoeAura(o, x, y, s, now){
  if (!o || !o.alive) return;
  ctx.save();
  var pulse = 0.55 + 0.45 * Math.sin(now / (o.boss ? 190 : 240));
  if (o.boss){
    ctx.fillStyle = 'rgba(220,48,48,' + (0.18 + 0.14 * pulse).toFixed(2) + ')';
    ctx.beginPath();
    ctx.ellipse(x, y + 2, s * 0.48, s * 0.16, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,88,72,' + (0.62 + 0.34 * pulse).toFixed(2) + ')';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,209,102,' + (0.55 + 0.35 * pulse).toFixed(2) + ')';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, s * 0.36, s * 0.11, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (o.elite){
    ctx.fillStyle = 'rgba(255,209,102,' + (0.14 + 0.12 * pulse).toFixed(2) + ')';
    ctx.beginPath();
    ctx.ellipse(x, y + 2, s * 0.45, s * 0.15, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,209,102,' + (0.68 + 0.28 * pulse).toFixed(2) + ')';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,244,194,' + (0.45 + 0.35 * pulse).toFixed(2) + ')';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(x, y + 2, s * 0.33, s * 0.10, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/* Boss / 精英头顶像素角标（画在血条上方） */
function drawFoeRankTag(o, x, by, now){
  if (!o || !o.alive || (!o.boss && !o.elite)) return;
  ctx.save();
  var isBoss = !!o.boss;
  var label = isBoss ? (o.elite ? '精英BOSS' : 'BOSS') : '精英';
  var tw = isBoss ? (o.elite ? 48 : 34) : 26;
  var th = 12;
  var tx = Math.round(x - tw / 2);
  var ty = Math.round(by - th - 3);
  rr(tx, ty, tw, th, 3);
  ctx.fillStyle = isBoss ? 'rgba(92,16,24,.94)' : 'rgba(66,44,12,.92)';
  ctx.fill();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = isBoss ? '#ff7866' : '#ffd166';
  ctx.stroke();
  txt(label, x, ty + 9, 8, isBoss ? '#ffd98a' : '#ffe89c', 'center', true);
  ctx.restore();
}

function drawEliteMark(x, y, s, now){
  /* 兼容保留，主视觉已由 drawFoeAura + drawFoeRankTag 绘制 */
}

/* 增益图标：护甲蓝 / 攻速琥珀 / 暴击绿，画在血条下方 */
function drawBuffIcons(u, x, y, now){
  if (!u) return;
  var marks = [];
  if (u.armorUntil && now < u.armorUntil) marks.push('#9fc6ff');
  if (u.asUntil && now < u.asUntil) marks.push('#e8ac50');
  if (u.critUntil && now < u.critUntil) marks.push('#79c98a');
  if (!marks.length) return;
  var w = 4, gap = 2;
  var total = marks.length * w + (marks.length - 1) * gap;
  var sx = Math.round(x - total / 2), sy = Math.round(y + 6);
  for (var i = 0; i < marks.length; i++){
    ctx.fillStyle = marks[i];
    ctx.fillRect(sx + i * (w + gap), sy, w, 3);
  }
}








/* 天赋标识（TFT 风）：血条正上方一枚小徽章「◆N」，N = 天赋等级和（有 Ⅲ 级则变金） */
/* 敌方天赋徽章：同样的"◆N"，但用冷色，和自家区分 */
function drawFoeTalentBadges(u, x, y){
  if (!u || !u.talents || !u.talents.length) return;
  var sum = 0, hot = false;
  for (var i = 0; i < u.talents.length; i++){
    sum += (u.talents[i].lv || 1);
    if ((u.talents[i].lv || 1) >= 3) hot = true;
  }
  var w = 20, h = 12;
  var bx3 = Math.round(x - w / 2), by3 = Math.round(y - h);
  rr(bx3, by3, w, h, 3);
  ctx.fillStyle = "rgba(12,10,18,.85)"; ctx.fill();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = hot ? "rgba(255,138,92,.95)" : "rgba(143,184,255,.6)";
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  var dx2 = bx3 + 5, dy2 = by3 + h / 2;
  ctx.moveTo(dx2, dy2 - 3.2); ctx.lineTo(dx2 + 3.2, dy2);
  ctx.lineTo(dx2, dy2 + 3.2); ctx.lineTo(dx2 - 3.2, dy2);
  ctx.closePath();
  ctx.fillStyle = hot ? "#ff8a5c" : "#8fb8ff";
  ctx.fill();
  ctx.restore();
  txt(String(sum), bx3 + 13, by3 + 8.6, 8, hot ? "#ff8a5c" : "#8fb8ff", "center", true);
}

function drawTalentBadges(u, x, y){
  if (!u || !u.talents || !u.talents.length) return;
  var sum = 0, hot = false;
  for (var i = 0; i < u.talents.length; i++){
    sum += (u.talents[i].lv || 1);
    if ((u.talents[i].lv || 1) >= 3) hot = true;
  }
  var w = 20, h = 12;
  var bx3 = Math.round(x - w / 2), by3 = Math.round(y - h);
  rr(bx3, by3, w, h, 3);
  ctx.fillStyle = "rgba(12,10,18,.88)";
  ctx.fill();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = hot ? "rgba(255,209,102,.95)" : "rgba(232,172,80,.65)";
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  var dx2 = bx3 + 5, dy2 = by3 + h / 2;
  ctx.moveTo(dx2, dy2 - 3.2); ctx.lineTo(dx2 + 3.2, dy2);
  ctx.lineTo(dx2, dy2 + 3.2); ctx.lineTo(dx2 - 3.2, dy2);
  ctx.closePath();
  ctx.fillStyle = hot ? "#ffd166" : "#ffd98a";
  ctx.fill();
  ctx.restore();
  txt(String(sum), bx3 + 13, by3 + 8.6, 8, hot ? "#ffd166" : "#ffd98a", "center", true);
}

/* 零食身份：形状为主、颜色为辅（换棋盘美术只改这里） */
function snackColor(type){
  var ty = (typeof TYPES !== "undefined" && TYPES[type]) || null;
  return ty ? ty.base : ["#e8ac50", "#d96d55", "#69a69c"][type] || "#e8ac50";
}
function drawSnackGlyph(cx, cy, size, type){
  ctx.save();
  ctx.fillStyle = snackColor(type);
  if (type === 0){
    ctx.beginPath(); ctx.arc(cx - size * 0.22, cy, size * 0.30, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + size * 0.22, cy, size * 0.30, 0, Math.PI * 2); ctx.fill();
  } else if (type === 1){
    ctx.beginPath(); ctx.arc(cx, cy, size * 0.46, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,.55)";
    var r2 = size * 0.11;
    ctx.beginPath(); ctx.arc(cx, cy - size * 0.22, r2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx - size * 0.22, cy + size * 0.16, r2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + size * 0.22, cy + size * 0.16, r2, 0, Math.PI * 2); ctx.fill();
  } else {
    ctx.beginPath(); ctx.ellipse(cx, cy, size * 0.30, size * 0.52, 0.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function drawUnitSprite(o, isFoe, now){
  var gy = unitY(o);                       /* 脚底就在地面上的 (x, y) */
  var rankScale = isFoe ? (o.boss ? (o.elite ? 1.42 : 1.36) : (o.elite ? 1.16 : 1)) : 1;
  var s = STAGE2.sprite * depthScale(gy) * rankScale;  /* 越靠下（越近）越大；Boss/精英体型放大 */
  var knockDX = 0;
  if (o.knockAt && now < o.knockAt){
    var kp = (o.knockAt - now) / 130;           /* 1 → 0 */
    knockDX = (o.knockDir || 1) * 4 * kp;
  }
  var x = unitX(o) + lungeDX(o, isFoe) + knockDX;
  var dead = !o.alive;

  /* 敌方 Boss / 精英脚底光环（先画在地面，被角色踩在脚下） */
  if (isFoe && !dead && (o.boss || o.elite)){
    drawFoeAura(o, x, gy, s, now);
  }

  /* 狂热加速脚底金环 / 拖动预览目标脚底光环 */
  if (!isFoe && !dead){
    var isPrevU = (typeof activePreviewUnit === 'function') && activePreviewUnit() === o;
    var isFrenzy = R.frenzyUntil && now < R.frenzyUntil;
    if (isFrenzy){
      ctx.save();
      var fp = 0.5 + 0.5 * Math.sin(now / 120);
      ctx.strokeStyle = 'rgba(255,212,102,' + (0.45 + 0.35 * fp).toFixed(2) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(x, gy + 2, s * 0.38, s * 0.13, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    if (isPrevU){
      ctx.save();
      var pp = 0.55 + 0.45 * Math.sin(now / 150);
      ctx.fillStyle = 'rgba(255,240,178,' + (0.20 + 0.14 * pp).toFixed(2) + ')';
      ctx.beginPath();
      ctx.ellipse(x, gy + 2, s * 0.44, s * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,244,194,0.92)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }

  /* 本体：优先用 Tessera 出的像素贴图（64×64，NEAREST）；
     没贴图（或还没加载完）就退回代码绘制的像素化矢量 —— 两条路视觉上都还是像素风。 */
  var lift = hopLift(o, now);
  var gyDraw = gy - lift;
  var artKey = unitArtKey(o);
  var art = unitArtImg(artKey, isFoe, o, now);
  if (art) ART_DIAG.draws++; else ART_DIAG.misses++;
  if (art){
    var hasFrames = !!(window.UNIT_FRAMES && window.UNIT_FRAMES[artKey]);
    if (!hasFrames && isFoe && window.UNIT_FRAMES){
      var fks = foeArtKeys(o);
      for (var fki = 0; fki < fks.length; fki++){
        if (window.UNIT_FRAMES[fks[fki]]){ hasFrames = true; break; }
      }
    }
    if (!hasFrames && !dead){
      /* 无多帧动画的单位（如工鼠 none-1）：补全待机呼吸 + 蓄力后仰 + 出手猛撞扑击与像素拳风 */
      var dirA = isFoe ? -1 : 1;
      var sxA = 1, syA = 1, rotA = 0, pushY = 0;
      var saA = o.animStrike ? (now - o.animStrike) : -1;
      if (saA >= 0 && saA < 200){
        var sp = Math.sin((1 - saA / 200) * Math.PI);
        sxA = 1 + 0.16 * sp; syA = 1 - 0.12 * sp;
        rotA = 0.28 * dirA * sp;
        pushY = -3 * sp;
      } else if (o.windup > 0){
        var wp = 1 - o.windup / STAGE.windupMs;
        sxA = 1 + 0.08 * wp; syA = 1 - 0.10 * wp;
        rotA = -0.20 * dirA * wp;
      } else {
        var br = Math.sin(now / 260 + (o.slot || 0) * 1.3);
        sxA = 1 - 0.03 * br; syA = 1 + 0.04 * br;
      }
      ctx.save();
      ctx.translate(Math.round(x), Math.round(gyDraw + pushY));
      ctx.rotate(rotA);
      ctx.scale(sxA, syA);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(art, Math.round(-s / 2), Math.round(-s), s, s);
      ctx.restore();
      if (saA >= 0 && saA < 150){
        var aFx = 1 - saA / 150;
        ctx.save();
        ctx.globalAlpha = aFx * 0.9;
        ctx.strokeStyle = '#ffe89e';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(x + dirA * s * 0.34, gyDraw - s * 0.48, s * 0.24, dirA > 0 ? -0.9 : Math.PI - 0.9, dirA > 0 ? 0.9 : Math.PI + 0.9);
        ctx.stroke();
        ctx.restore();
      }
    } else {
      drawArtImage(art, x, gyDraw, s, dead);
    }
  } else {
    drawSpriteArt(o, isFoe, now, x, gyDraw, s, dead);
  }
  /* 纸箱鼠还没被破箱时，头上顶个纸箱（贴图统一后靠这几笔保住识别度） */
  /* 纸箱鼠的 64px 贴图已经自带纸箱：只有退回矢量绘制时才补，避免头顶叠两个箱 */
  if (isFoe && o.type === 'crate' && o.box > 0 && !dead && !art) drawCrateTag(x, gy, s);

  /* 受击闪白：整只剪影变白（敌我通用，0.12 秒） */
  if (art && !dead){
    var fm = (o.flash && now < o.flash) ? Math.max(0, (o.flash - now) / 240) : 0;
    if (fm > 0.01) tintSprite(art, x, gyDraw, s, fm);
  }
  /* 头顶：血条 + 出手/充能条（保持矢量清晰，不做像素化） */
  var bw = isFoe && o.boss ? Math.max(46, Math.round(s * 0.78)) : Math.max(24, Math.round(s * 0.72));
  var bh = isFoe && o.boss ? 6 : (isFoe && o.elite ? 5 : 4);
  var bx = x - bw / 2, by = Math.max((STAGE2.top || 0) + 16, gy - s * 0.86 - 4);
  bar(bx, by, bw, bh, o.hp / Math.max(1, o.hpMax),
      isFoe ? (o.boss ? '#ff4d4d' : (o.elite ? '#ff9f43' : '#d96d55')) : '#79c98a',
      'rgba(0,0,0,.68)');
  if (isFoe && (o.boss || o.elite) && !dead){
    ctx.save();
    ctx.strokeStyle = o.boss ? 'rgba(255,209,102,.85)' : 'rgba(255,214,102,.65)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(bx) - 0.5, Math.round(by) - 0.5, bw + 1, bh + 1);
    ctx.restore();
    drawFoeRankTag(o, x, by, now);
  }
  /* 盾条：画在生命条正上方（蓝，只有 >0 才画） */
  if (!isFoe && (o.shield || 0) > 0.01){
    bar(bx, by - 7, bw, 3, (o.shield || 0) / Math.max(1, o.shieldMax || 1), '#9fc6ff', 'rgba(0,0,0,.65)');
  }
  /* 技能能量条（紫）：满 = 额外放一次技能 */
  if (!isFoe && (o.skillEng || 0) > 0.5){
    bar(bx, by + 6, bw, 3, (o.skillEng || 0) / 100, '#c7b6ff', 'rgba(0,0,0,.6)');
  }
  /* 出手/充能条已移除：强化就绪用头顶 ⚡ 表示 */

  /* 敌人正在集火它：头顶一个红色 ▸ */
  if (!isFoe && R.units){
    var wk = weakestAlly();
    if (wk && wk === o){
      txt('▸', Math.max(14, x - bw / 2 - 8), by - 6, 12, '#e8402c', 'center', true);
    }
  }

  /* 刚吃到资源：头顶飘 ▲（平均分配时看得出谁在被喂） */
  if (!isFoe && o.lastFedAt && performance.now() - o.lastFedAt < 380){
    txt('▲', x + bw / 2 + 7, by - 6, 10, '#ffd98a', 'center', true);
  }

  /* 强化就绪：脚下一圈光 */
  if (!isFoe && o.empowered){
    txt('⚡', x, by - 18, 12, '#ffd166', 'center', true);
    ctx.save();
    ctx.strokeStyle = 'rgba(232,172,80,.75)';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.ellipse(x, gy + 1, s * 0.32, s * 0.1, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  /* 脚下：三色绑定徽章（形状为主） */
  if (!isFoe && R.feed){
    var feedTypes = ["armor", "parts", "energy"];
    var tMap = { armor: 1, parts: 2, energy: 0 };
    var bset = [];
    for (var fi = 0; fi < feedTypes.length; fi++){
      if (R.feed[feedTypes[fi]] === o.slot) bset.push(feedTypes[fi]);
    }
    if (bset.length){
      var bx0 = Math.round(x - (bset.length * 10) / 2);
      for (var bi2 = 0; bi2 < bset.length; bi2++){
        drawSnackGlyph(bx0 + bi2 * 10 + 5, Math.round(gy + 5), 9, tMap[bset[bi2]]);
      }
    }
  }
  if (isFoe){ if (o.talents && o.talents.length) drawFoeTalentBadges(o, x, by - ((o.boss || o.elite) ? 18 : 6)); }
  else drawTalentBadges(o, x, by - 18);
  drawBuffIcons(o, x, gy + 10, now);
  if (isFoe && !dead && o.type === 'blast' && o.fuseLeftMs > 0) drawBlastFuse(x, gy, s, o.fuseLeftMs, o.fuseTotal, now);
  if (isFoe && !dead && focusedEnemy() === o){
    var pulse = 0.5 + 0.5 * Math.sin(now / 150);
    var rx = Math.round(x), rgy = Math.round(gy);
    var halfW = Math.round(s * 0.42), boxH = Math.round(s * 0.84);
    var topY = rgy - boxH;
    var brk = 6;
    ctx.save();
    /* 脚下红色脉冲像素目标圈 */
    ctx.strokeStyle = pulse > 0.5 ? '#ff4d4d' : '#ffd166';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(rx, rgy + 1, Math.round(s * 0.36), Math.round(s * 0.12), 0, 0, Math.PI * 2);
    ctx.stroke();
    /* 像素四角瞄准框 */
    var x0 = rx - halfW, x1 = rx + halfW, y0 = topY, y1 = rgy;
    ctx.fillStyle = pulse > 0.5 ? '#ff4d4d' : '#ffb84d';
    ctx.fillRect(x0, y0, brk, 2); ctx.fillRect(x0, y0, 2, brk);
    ctx.fillRect(x1 - brk, y0, brk, 2); ctx.fillRect(x1 - 2, y0, 2, brk);
    ctx.fillRect(x0, y1 - 2, brk, 2); ctx.fillRect(x0, y1 - brk, 2, brk);
    ctx.fillRect(x1 - brk, y1 - 2, brk, 2); ctx.fillRect(x1 - 2, y1 - brk, 2, brk);
    /* 头顶「◎ 集火」像素标牌（避开引信鼠倒计时条） */
    var tagW = 36, tagH = 13;
    var tagY = Math.round(by - (o.type === 'blast' && o.fuseLeftMs > 0 ? 34 : 18));
    var tagX = Math.round(rx - tagW / 2);
    ctx.fillStyle = '#3b0e14';
    ctx.fillRect(tagX, tagY, tagW, tagH);
    ctx.strokeStyle = pulse > 0.5 ? '#ff5757' : '#ffd166';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(tagX + 0.5, tagY + 0.5, tagW - 1, tagH - 1);
    txt('集火', rx, tagY + 9.5, 8.5, '#ffe680', 'center', true);
    ctx.restore();
  }

  /* 名字：只在"需要辨认"的时候才占地方 —— 32px 精灵挤在一起时，标签比角色还宽。
     做法：名字只写名字（职业已经由配色和武器区分），并按站位交错高度，
     同时把字号压小、底色压薄；退场时仍然显示"退场"。 */
  if (STAGE2.sprite >= 48 && !dead) return;   /* 大精灵（64px）时省掉名字，避免和邻居压字 */
  var label = dead ? '退场' : o.name;
  var stagger = ((o.slot || 0) % 2) ? 9 : 0;
  var lx = x;
  var ly = isFoe ? (by - 8 - stagger) : (gy + 11 + stagger);
  var lw = Math.min(84, label.length * 6.4 + 8);
  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.fillStyle = 'rgba(20,16,28,.85)';
  rr(lx - lw / 2, ly - 7, lw, 9.5, 5);
  ctx.fill();
  ctx.restore();
  txt(label, lx, ly, 8,
      dead ? '#6a6480' : (isFoe ? '#e8a7a7' : '#c6bcd8'), 'center', true);
}

/* 投射物 + 命中环：远程单位真的"打了出去" */
function drawShots(now){
  for (var i = 0; i < R.shots.length; i++){
    var s = R.shots[i];
    var p = clamp((now - s.t0) / Math.max(1, s.dur), 0, 1);
    var x = s.x0 + (s.x1 - s.x0) * p;
    var y = s.y0 + (s.y1 - s.y0) * p - Math.sin(p * Math.PI) * 10;   // 抛物线
    ctx.save();
    /* 拖尾 */
    ctx.strokeStyle = s.hostile ? 'rgba(217,109,85,.45)' : 'rgba(232,172,80,.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - (s.x1 - s.x0) * 0.05, y + 2 + Math.sin(p * Math.PI) * 10 * 0.05);
    ctx.lineTo(x, y);
    ctx.stroke();
    /* 弹体 */
    ctx.fillStyle = s.hostile ? '#d96d55' : '#f0c06a';
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    ctx.beginPath(); ctx.arc(x - 1, y - 1, 1.1, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  for (var j = 0; j < R.fx.length; j++){
    var f = R.fx[j];
    var q = clamp((now - f.t0) / f.dur, 0, 1);
    ctx.save();
    ctx.globalAlpha = 1 - q;
    ctx.strokeStyle = '#f0c06a';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(f.x, f.y, 3 + q * 12, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
}

function drawUnitCard(x, y, u, isFoe, now){
  var hurt = now < u.flash;
  var act = now < u.actFlash;
  rr(x, y, SZ.card, SZ.cardH, 10);
  ctx.fillStyle = hurt ? 'rgba(217,109,85,.22)' : C.panel2;
  ctx.fill();
  ctx.lineWidth = act ? 2 : 1;
  ctx.strokeStyle = act ? C.amber : (hurt ? C.bad : C.line);
  ctx.stroke();

  drawHamsterArt(x + (SZ.card - SZ.art) / 2, y + 6, SZ.art, u);

  /* 卡内底部三条：血条 / 资源强化条 / 出手进度条 */
  var baseY = y + SZ.cardH - 4;
  if (u.eats){
    bar(x + 4, baseY - SZ.slotBar, SZ.card - 8, SZ.slotBar,
        u.charge / Math.max(1, u.need), u.empowered ? C.amber : (u.eats === 'parts' ? '#c7b6ff' : '#ffd98a'), '#2a2338');
    baseY -= SZ.slotBar + 1;
  }
  if (u.atkMs){
    bar(x + 4, baseY - 2, SZ.card - 8, 2, u.timerMs / u.atkMs, 'rgba(255,255,255,.35)', '#2a2338');
    baseY -= 3;
  }
  bar(x + 4, baseY - SZ.hpBar, SZ.card - 8, SZ.hpBar, u.hp / u.hpMax, '#79c98a', '#2a2338');

  txt(u.name, x + SZ.card / 2, y + SZ.cardH + 10, SZ.name, u.alive ? C.muted : '#6a6480', 'center', true);
  if (u.alive){
    var label = u.empowered ? '强化就绪'
      : (u.atkMs ? (Math.max(0, (u.atkMs - u.timerMs) / 1000)).toFixed(1) + 's' : '');
    if (label){
      txt(label, x + SZ.card / 2, y + SZ.cardH + 19, SZ.name,
          u.empowered ? C.amber : '#8f86a6', 'center', true);
    }
  }
  if (!u.alive){
    ctx.fillStyle = 'rgba(20,16,28,.55)';
    rr(x, y, SZ.card, SZ.cardH, 10); ctx.fill();
    txt('累趴', x + SZ.card / 2, y + SZ.cardH / 2 + 3, 9, C.bad, 'center', true);
  }
}

function drawFoeCard(x, y, foe, now){
  var hurt = now < foe.flash;
  var act = now < foe.actFlash;
  rr(x, y, SZ.card, SZ.cardH, 10);
  ctx.fillStyle = hurt ? 'rgba(217,109,85,.22)' : (foe.boss ? 'rgba(217,109,85,.1)' : C.panel2);
  ctx.fill();
  ctx.lineWidth = act ? 2 : 1;
  ctx.strokeStyle = act ? C.bad : (hurt ? C.bad : C.line);
  ctx.stroke();
  drawFoeArt(x + (SZ.card - SZ.art) / 2, y + 6, SZ.art, foe);

  /* 出手倒计时：实时制按毫秒走，条越满越危险 */
  var baseY = y + SZ.cardH - 4;
  var ratio = CFG.realtime
    ? (foe.timerMs / Math.max(1, foe.chargeMs))
    : (foe.charge / Math.max(1, foe.chargeMax));
  var soon = ratio > 0.72;
  bar(x + 4, baseY - SZ.slotBar, SZ.card - 8, SZ.slotBar, ratio,
      soon ? '#ff8a5c' : C.amber, '#2a2338');
  baseY -= SZ.slotBar + 1;
  bar(x + 4, baseY - SZ.hpBar, SZ.card - 8, SZ.hpBar, foe.hp / foe.hpMax, '#d96d55', '#2a2338');

  txt(foe.name, x + SZ.card / 2, y + SZ.cardH + 10, SZ.name, C.muted, 'center', true);
  var cd = CFG.realtime
    ? (Math.max(0, foe.chargeMs - foe.timerMs) / 1000).toFixed(1) + 's'
    : (foe.chargeMax - foe.charge) + '步';
  txt(foe.alive ? cd : '已击退', x + SZ.card / 2, y + SZ.cardH + 19,
      SZ.name, foe.alive ? (soon ? '#ff8a5c' : '#c99') : '#6a6480', 'center');
  if (!foe.alive){
    ctx.fillStyle = 'rgba(20,16,28,.6)';
    rr(x, y, SZ.card, SZ.cardH, 10); ctx.fill();
  }
}

function bar(x, y, w, h, ratio, col, back){
  rr(x, y, w, h, h / 2);
  ctx.fillStyle = back || '#2a2338'; ctx.fill();
  var r = clamp(ratio, 0, 1);
  if (r > 0.02){
    rr(x, y, Math.max(h, w * r), h, h / 2);
    ctx.fillStyle = col; ctx.fill();
  }
}

/* ---------- 17.5 五职业 × 四阶：形态表 + 手里的武器（M6-2） ----------
   白板鼠（tier 1）→ 二级 → 三级 → 四级，每条线 3 次转职、每次换一把武器。
   数值一律走表：这里只声明"这个形态长什么样、有什么手感"，
   具体血量/伤害/间隔都在 ROSTER 里（见文件后段），方便用 __rpgSimAt 调。 */
var CLASS_LINES = ['tank', 'blade', 'shot', 'hex', 'care'];

var CLASS_NAME = {
  none: '白板', tank: '肉盾', blade: '近战', shot: '远程', hex: '魔法', care: '增益'
};

/* 每阶武器名（用于卡面/战报文案，也方便以后接美术按名字找图） */
var WEAPON_NAME = {
  tank:  ['木锅盖', '铁盾 + 短棍', '塔盾 + 钉锤', '铆钉巨盾 + 战锤'],
  blade: ['拳头', '小刀', '斧头', '华丽大宝剑'],
  shot:  ['弹弓', '短弩', '连发弩', '加农炮'],
  hex:   ['火柴', '火把', '电弧线圈', '熔炉核心法杖'],
  care:  ['药膏罐', '针筒', '喷雾罐', '医疗法阵旗']
};

/* 手里那把武器：全部代码矢量，接美术时替换成贴图即可。
   x,y = 手部锚点；s = 角色尺寸；dir = 1 朝右（我方）/ -1 朝左（敌方）。
   swing ∈ [-1,1]：抬手时为负、释放后为正，用来做挥砍/后坐。 */
function drawWeapon(line, tier, x, y, s, dir, swing, isFoe){
  var L = CLASS_LINES.indexOf(line) >= 0 ? line : null;
  if (!L || tier < 2) return;
  var k = s / 54;                       /* 按角色尺寸缩放 */
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(dir, 1);
  ctx.rotate((swing || 0) * 0.5);
  var steel = isFoe ? '#8e8794' : '#c8cfdb';
  var dark  = isFoe ? '#4e4650' : '#6a6f7d';
  var warm  = isFoe ? '#a85a4a' : '#e8ac50';

  if (L === 'blade'){
    if (tier === 2){                    /* 小刀 */
      ctx.strokeStyle = steel; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(15 * k, -2 * k); ctx.stroke();
    } else if (tier === 3){             /* 斧头 */
      ctx.strokeStyle = dark; ctx.lineWidth = 3.4 * k;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(13 * k, -3 * k); ctx.stroke();
      ctx.fillStyle = steel;
      ctx.beginPath();
      ctx.moveTo(10 * k, -12 * k); ctx.lineTo(20 * k, -6 * k);
      ctx.lineTo(20 * k, 4 * k); ctx.lineTo(10 * k, 8 * k); ctx.closePath(); ctx.fill();
    } else {                            /* 华丽大宝剑 */
      ctx.strokeStyle = dark; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(6 * k, -2 * k); ctx.stroke();
      ctx.fillStyle = steel;
      ctx.beginPath();
      ctx.moveTo(6 * k, -3 * k); ctx.lineTo(30 * k, -1 * k);
      ctx.lineTo(36 * k, 1.5 * k); ctx.lineTo(30 * k, 4 * k); ctx.lineTo(6 * k, 5 * k);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = warm; ctx.lineWidth = 1.6 * k;
      ctx.beginPath(); ctx.moveTo(6 * k, -7 * k); ctx.lineTo(6 * k, 9 * k); ctx.stroke();
      if (isFoe) { ctx.fillStyle = 'rgba(255,60,70,.5)'; }
      else { ctx.fillStyle = 'rgba(232,172,80,.45)'; }
      ctx.beginPath(); ctx.arc(33 * k, 1.5 * k, 2.4 * k, 0, Math.PI * 2); ctx.fill();
    }
  } else if (L === 'tank'){
    var w = (tier === 2 ? 11 : tier === 3 ? 14 : 17) * k;
    var h = (tier === 2 ? 15 : tier === 3 ? 19 : 23) * k;
    ctx.fillStyle = steel;
    ctx.beginPath();
    ctx.moveTo(-2 * k, -h / 2); ctx.lineTo(w, -h / 2 + 2 * k);
    ctx.lineTo(w, h / 2 - 2 * k); ctx.lineTo(-2 * k, h / 2); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 1.6 * k; ctx.stroke();
    if (tier >= 3){                      /* 钉锤 */
      ctx.fillStyle = dark;
      ctx.fillRect(-6 * k, -2 * k, 8 * k, 3 * k);
      ctx.beginPath(); ctx.arc(-8 * k, -0.5 * k, 3.4 * k, 0, Math.PI * 2); ctx.fill();
    }
    if (tier === 4){                     /* 铆钉 */
      ctx.fillStyle = warm;
      for (var i = 0; i < 3; i++){
        ctx.beginPath(); ctx.arc(w * 0.35 + i * 3.4 * k, -h * 0.3 + i * 4 * k, 1.3 * k, 0, Math.PI * 2); ctx.fill();
      }
    }
  } else if (L === 'shot'){
    if (tier === 2){                     /* 短弩 */
      ctx.strokeStyle = dark; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(14 * k, -2 * k); ctx.stroke();
      ctx.strokeStyle = steel; ctx.lineWidth = 2 * k;
      ctx.beginPath(); ctx.arc(11 * k, -2 * k, 7 * k, -1.1, 1.1); ctx.stroke();
    } else if (tier === 3){              /* 连发弩 */
      ctx.strokeStyle = dark; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(16 * k, -2 * k); ctx.stroke();
      ctx.strokeStyle = steel; ctx.lineWidth = 2 * k;
      ctx.beginPath(); ctx.arc(12 * k, -2 * k, 8 * k, -1.0, 1.0); ctx.stroke();
      ctx.beginPath(); ctx.arc(12 * k, -2 * k, 5 * k, -1.0, 1.0); ctx.stroke();
    } else {                             /* 加农炮 */
      ctx.fillStyle = dark;
      ctx.fillRect(0, -5 * k, 22 * k, 9 * k);
      ctx.fillStyle = steel;
      ctx.beginPath(); ctx.arc(22 * k, -0.5 * k, 5 * k, -Math.PI / 2, Math.PI / 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,180,90,.55)';
      ctx.beginPath(); ctx.arc(25 * k, -0.5 * k, 3 * k, 0, Math.PI * 2); ctx.fill();
    }
  } else if (L === 'hex'){
    ctx.strokeStyle = dark; ctx.lineWidth = 2.6 * k;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(16 * k, -6 * k); ctx.stroke();
    var core = isFoe ? '#ff5468' : '#ffd27a';
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(18 * k, -7 * k, (tier === 2 ? 2.4 : tier === 3 ? 3.4 : 5) * k, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,210,122,.45)';
    ctx.lineWidth = 1.2 * k;
    if (tier >= 3){
      ctx.beginPath(); ctx.arc(18 * k, -7 * k, 7 * k, -0.8, 0.8); ctx.stroke();
    }
    if (tier === 4){
      ctx.beginPath(); ctx.arc(18 * k, -7 * k, 10 * k, 0, Math.PI * 2); ctx.stroke();
    }
  } else if (L === 'care'){
    if (tier === 2){                     /* 针筒 */
      ctx.fillStyle = steel;
      ctx.fillRect(0, -2 * k, 14 * k, 4 * k);
      ctx.strokeStyle = dark; ctx.lineWidth = 1.6 * k;
      ctx.beginPath(); ctx.moveTo(14 * k, 0); ctx.lineTo(19 * k, 0); ctx.stroke();
    } else if (tier === 3){              /* 喷雾罐 */
      ctx.fillStyle = steel;
      rr(0, -5 * k, 10 * k, 10 * k, 2 * k); ctx.fill();
      ctx.fillStyle = warm;
      ctx.beginPath(); ctx.arc(14 * k, -6 * k, 2.2 * k, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(17 * k, -9 * k, 1.6 * k, 0, Math.PI * 2); ctx.fill();
    } else {                             /* 医疗法阵旗 */
      ctx.strokeStyle = dark; ctx.lineWidth = 2.2 * k;
      ctx.beginPath(); ctx.moveTo(0, 4 * k); ctx.lineTo(0, -18 * k); ctx.stroke();
      ctx.fillStyle = isFoe ? '#a85a4a' : '#79c98a';
      rr(0, -18 * k, 14 * k, 9 * k, 1.6 * k); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.fillRect(6 * k, -16.5 * k, 2 * k, 6 * k);
      ctx.fillRect(4 * k, -14.5 * k, 6 * k, 2 * k);
    }
  }
  ctx.restore();
}

/* ---------- 16. 矢量角色（占位美术，尺寸由 SZ.art 控制） ---------- */
function drawHamsterArt(x, y, s, u){
  ctx.save();
  ctx.translate(x, y);
  /* 耳朵 */
  ctx.fillStyle = '#c98f5e';
  ctx.beginPath(); ctx.arc(s * 0.24, s * 0.2, s * 0.13, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.76, s * 0.2, s * 0.13, 0, Math.PI * 2); ctx.fill();
  /* 身体 */
  rr(0, s * 0.14, s, s * 0.8, s * 0.32);
  ctx.fillStyle = u.line === 'wrench' ? '#cfd4de' : '#e5b982';
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = u.line === 'wrench' ? '#7c8494' : '#a9762c';
  ctx.stroke();
  /* 脸颊 */
  ctx.fillStyle = '#f4dcc0';
  ctx.beginPath(); ctx.arc(s * 0.5, s * 0.64, s * 0.28, 0, Math.PI * 2); ctx.fill();
  /* 眼睛 */
  ctx.fillStyle = '#2a2338';
  ctx.beginPath(); ctx.arc(s * 0.35, s * 0.5, s * 0.07, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.65, s * 0.5, s * 0.07, 0, Math.PI * 2); ctx.fill();

  /* 职业标识：只用 2~3 笔，缩到 42px 还认得出 */
  if (u.line === 'wrench'){
    ctx.strokeStyle = '#7c8494'; ctx.lineWidth = s * 0.09;
    ctx.beginPath(); ctx.moveTo(s * 0.2, s * 0.9); ctx.lineTo(s * 0.8, s * 0.9); ctx.stroke();
    ctx.fillStyle = '#8e97a8';
    for (var i = 0; i < 3; i++){
      ctx.beginPath(); ctx.arc(s * (0.28 + i * 0.22), s * 0.9, s * 0.045, 0, Math.PI * 2); ctx.fill();
    }
  } else if (u.line === 'driver'){
    ctx.fillStyle = '#8e97a8';
    rr(s * 0.62, s * 0.42, s * 0.44, s * 0.16, s * 0.06); ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.beginPath(); ctx.arc(s * 0.32, s * 0.62, s * 0.09, 0, Math.PI * 2); ctx.fill();
  } else if (u.line === 'spring'){
    ctx.strokeStyle = '#ffd98a'; ctx.lineWidth = s * 0.06;
    ctx.beginPath();
    for (var k = 0; k <= 6; k++){
      var px = s * (0.24 + k * 0.09), py = s * (0.86 + ((k % 2) ? -0.05 : 0.05));
      if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
  } else if (u.line === 'medic'){
    ctx.fillStyle = '#e37b6d';
    ctx.fillRect(s * 0.46, s * 0.6, s * 0.08, s * 0.24);
    ctx.fillRect(s * 0.38, s * 0.68, s * 0.24, s * 0.08);
  } else if (u.line === 'sack'){
    ctx.fillStyle = '#a48b6a';
    rr(s * 0.66, s * 0.62, s * 0.3, s * 0.28, s * 0.08); ctx.fill();
  }
  ctx.restore();
}

function drawFoeArt(x, y, s, foe){
  ctx.save();
  ctx.translate(x, y);
  var body = '#9aa0ad';
  ctx.fillStyle = body;
  rr(s * 0.08, s * 0.3, s * 0.84, s * 0.66, s * 0.3); ctx.fill();
  ctx.lineWidth = 1.4; ctx.strokeStyle = '#5c6270'; ctx.stroke();
  /* 耳朵 */
  ctx.fillStyle = '#8b91a0';
  ctx.beginPath(); ctx.arc(s * 0.26, s * 0.3, s * 0.12, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.74, s * 0.3, s * 0.12, 0, Math.PI * 2); ctx.fill();
  /* 眼睛（尖牙帮统一：红豆眼） */
  ctx.fillStyle = '#ff6f61';
  ctx.beginPath(); ctx.arc(s * 0.35, s * 0.58, s * 0.075, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(s * 0.65, s * 0.58, s * 0.075, 0, Math.PI * 2); ctx.fill();
  /* 尖牙 */
  ctx.fillStyle = '#fff4e2';
  ctx.beginPath();
  ctx.moveTo(s * 0.44, s * 0.78); ctx.lineTo(s * 0.5, s * 0.88); ctx.lineTo(s * 0.56, s * 0.78);
  ctx.closePath(); ctx.fill();

  if (foe.type === 'crate'){
    /* 纸箱头盔 */
    ctx.fillStyle = '#c19a63';
    rr(s * 0.14, s * 0.04, s * 0.72, s * 0.36, s * 0.05); ctx.fill();
    ctx.strokeStyle = '#8d6b3c'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(s * 0.5, s * 0.06); ctx.lineTo(s * 0.5, s * 0.38); ctx.stroke();
    if (foe.box > 0){ ctx.fillStyle = 'rgba(193,154,99,.55)'; rr(s * 0.1, s * 0.02, s * 0.8, s * 0.4, s * 0.06); ctx.fill(); }
  } else if (foe.type === 'shell'){
    /* 背上的果壳堆 */
    ctx.fillStyle = '#b98b5e';
    for (var i = 0; i < 3; i++){
      ctx.beginPath();
      ctx.ellipse(s * (0.3 + i * 0.2), s * 0.26, s * 0.1, s * 0.07, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (foe.boss){
    /* 机械臂：方头 + 液压杆 */
    ctx.fillStyle = '#8e97a8';
    rr(s * 0.2, s * 0.06, s * 0.6, s * 0.3, s * 0.08); ctx.fill();
    ctx.strokeStyle = '#5c6270'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.strokeStyle = '#ffd98a'; ctx.lineWidth = s * 0.08;
    ctx.beginPath(); ctx.moveTo(s * 0.86, s * 0.5); ctx.lineTo(s * 0.98, s * 0.78); ctx.stroke();
  }
  ctx.restore();
}

/* ---------- 17. 顶栏接管：精简单行标题栏 + 右上角暂停按钮（防误触重开） ---------- */
drawHeader = function(){
  var p = L.pad, y = Math.round(L.headerH * 0.66);
  var lvN = S.level || 1;
  var totalMain = LEVELS_TABLE.length || 24;
  var code = lvN <= totalMain ? (Math.ceil(lvN / 3) + '-' + (((lvN - 1) % 3) + 1)) : ('无尽' + (lvN - totalMain));
  txt(code + ' · ' + CHAPTER.name, p, y, Math.round(W * 0.041), C.ink, 'left', true);

  /* 右上角单一「暂停」按钮（重开/声音/回首页统一收进暂停菜单） */
  var rw = 46, rh = 24;
  var rx = W - p - rw, ry = Math.round((L.headerH - rh) / 2) + 2;
  rr(rx, ry, rw, rh, 10);
  ctx.fillStyle = 'rgba(42,34,62,.92)'; ctx.fill();
  ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(232,172,80,.62)'; ctx.stroke();
  /* 像素双竖线 ⏸ + 「暂停」 */
  ctx.fillStyle = '#ffd98a';
  ctx.fillRect(rx + 8, ry + 7, 2.5, 10);
  ctx.fillRect(rx + 12.5, ry + 7, 2.5, 10);
  txt('暂停', rx + 31, ry + 15.5, 9.5, '#f2e8ff', 'center', true);
  HIT.pause = [rx, ry, rw, rh];
  HIT.restart = null;
  HIT.mute = null;

  txt('消除 ' + (S.swapCount || 0) + ' 次', rx - 10, y, Math.round(W * 0.030), C.muted, 'right', true);
};

/* ---------- 17.5 战斗暂停弹窗（继续 / 声音开关 / 重开本关 / 返回地图 / 返回首页） ---------- */
var PAUSE_HITS = [];
function drawPauseModal(){
  PAUSE_HITS = [];
  ctx.save();
  ctx.fillStyle = 'rgba(8,5,16,0.74)';
  ctx.fillRect(0, 0, W, H);

  var mw = Math.min(272, W - 44), mh = 326;
  var mx = Math.round((W - mw) / 2), my = Math.round((H - mh) / 2);
  rr(mx, my, mw, mh, 14);
  ctx.fillStyle = '#221a34'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#ffd166'; ctx.stroke();
  ctx.fillStyle = 'rgba(255,214,102,0.28)';
  ctx.fillRect(mx + 6, my + 2, mw - 12, 2);

  txt('战斗已暂停', mx + mw / 2, my + 34, 16, '#ffe6a8', 'center', true);
  txt('第 ' + S.level + ' 关 · ' + CHAPTER.name + ' · 第 ' + Math.min(R.waveTotal, (R.wave | 0) + 1) + '/' + R.waveTotal + ' 波',
      mx + mw / 2, my + 54, 10, '#bfb5d6', 'center');

  var bw = mw - 40, bh = 40, bx = mx + 20, gap = 10, y0 = my + 72;
  var mutedNow = (typeof SAVE !== 'undefined' && SAVE && SAVE.mute);
  var items = [
    { label: '继续战斗', bg: C.amber, bd: '#ffe4a8', col: '#24150e', fn: function(){ R.paused = false; sfx('tap'); } },
    { label: mutedNow ? '声音：已关闭（点击开启）' : '声音：已开启（点击静音）', bg: '#34284e', bd: 'rgba(199,182,255,.55)', col: '#eee6ff', fn: function(){ if (typeof toggleAudioMute === 'function') toggleAudioMute(); } },
    { label: '重开本关', bg: '#442430', bd: 'rgba(255,146,126,.55)', col: '#ffd2c9', fn: function(){ R.paused = false; sfx('tap'); startLevel(S.level); } },
    { label: '返回地图', bg: '#22344d', bd: 'rgba(125,212,255,.58)', col: '#d9f2ff', fn: function(){
      R.paused = false; R.comboQte = null; R.comboScene = null; R.focusTut = null; R.ultTut = null;
      R.shots = []; R.comboBeams = []; R.ultAnim = null; R.blastFx = [];
      if (typeof SHOP !== 'undefined' && SHOP){
        SHOP.advance = false; SHOP.fromTitle = false; SHOP.page = 'map'; SHOP.event = null;
      }
      if (typeof MAP !== 'undefined' && MAP){
        MAP.selLv = S.level || 1; MAP.walk = null; MAP.walkFromLv = 0; MAP.walkToLv = 0; MAP.autoScroll = true;
      }
      S.phase = 'shop';
      sfx('tap');
    } },
    { label: '返回首页', bg: '#2c2440', bd: 'rgba(180,170,206,.42)', col: '#cfc6e6', fn: function(){
      R.paused = false; R.comboQte = null; R.comboScene = null; R.focusTut = null; R.ultTut = null;
      R.shots = []; R.comboBeams = []; R.ultAnim = null; R.blastFx = [];
      S.phase = 'title'; sfx('tap');
    } }
  ];
  for (var i = 0; i < items.length; i++){
    var it = items[i];
    var by = y0 + i * (bh + gap);
    rr(bx, by, bw, bh, 10);
    ctx.fillStyle = it.bg; ctx.fill();
    ctx.lineWidth = 1.4; ctx.strokeStyle = it.bd; ctx.stroke();
    txt(it.label, bx + bw / 2, by + 25, 12.5, it.col, 'center', true);
    PAUSE_HITS.push({ x: bx, y: by, w: bw, h: bh, fn: it.fn });
  }
  ctx.restore();
}

/* ---------- 18. 结算卡片：换成 RPG 数据 ---------- */
drawEnd = function(){
  var win = S.phase === 'win';
  var padIn = 22;
  var wCard = w0();
  var titleSize = Math.round(W * 0.052);
  var rowSize = Math.max(11, Math.round(W * 0.034));
  var lh = Math.round(rowSize * 1.85);

  var rows = [
    ['波次', Math.min(R.waveTotal, R.wave + (win ? 1 : 0)) + ' / ' + R.waveTotal],
    ['击退鼠群', R.kills + ' 只'],
    ['累计伤害', Math.round(R.dmgDealt)],
    ['存活仓鼠', aliveUnits().length + ' / ' + R.units.filter(Boolean).length]
  ];
  var btnH = Math.round(Math.min(44, W * 0.115));
  var yTitle = 40, ySub = yTitle + 30;
  var yRows = ySub + 26;
  var h = yRows + rows.length * lh + 16 + btnH + 22;
  h = Math.min(h, Math.round(H * 0.9));

  var box = cardBox(h);
  var x = box[0], y = box[1], w = box[2];

  txt(win ? '守住了' : '全队阵亡', W / 2, y + yTitle, titleSize, win ? C.amber : C.bad, 'center', true);
  txt(CHAPTER.name + ' · 第 ' + S.level + ' 关', W / 2, y + ySub, Math.round(W * 0.036), C.muted, 'center', true);

  for (var i = 0; i < rows.length; i++){
    txt(rows[i][0], x + padIn, y + yRows + i * lh, rowSize, C.muted, 'left');
    txt(String(rows[i][1]), x + w - padIn, y + yRows + i * lh, rowSize, C.ink, 'right', true);
  }

  var bw = Math.round(w * 0.52), bh = btnH;
  var bx = W / 2 - bw / 2, byy = y + h - bh - 22;
  rr(bx, byy, bw, bh, bh / 2);
  ctx.fillStyle = win ? C.amber : C.panel;
  ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = C.amber; ctx.stroke();
  txt(win ? '再开一厂' : '重新开工', bx + bw / 2, byy + bh * 0.66,
      Math.max(12, Math.round(W * 0.038)), win ? '#241d2e' : C.amber, 'center', true);
  HIT.again = [bx, byy, bw, bh];
};

/* ---------- 19. 大招：能量满点按钮 ---------- */
function useUlt(){
  if (S.phase !== 'play' || S.anim) return false;
  if (R.mod && R.mod.noUlt) return false;       // 某些关卡停电：大招停用
  if (R.energy < CFG.ult.cost) return false;
  R.energy = 0;
  var now = performance.now();
  var list = aliveEnemies();
  var allies = aliveUnits();
  /* 5 人版：伤害随上阵人数走，别让"少上人"变成更划算的选择 */
  var dmg = 14 + 4 * allies.length;

  /* 爆产大招动画：全屏金色光浪 + 全队蓄力齐射光束 + 敌方连锁爆裂 */
  R.ultAnim = { t0: now, dur: 760, col: '#ffd466', soft: false };
  R.comboBeams = R.comboBeams || [];
  for (var ai = 0; ai < allies.length; ai++){
    var au = allies[ai];
    au.animStrike = now;
    spawnFx('charge', stageXOf(au, false), stageYOf(au, false) - 14, { delay: ai * 30, scale: 0.62 });
    if (list.length){
      var tgt = list[ai % list.length];
      R.comboBeams.push({
        t0: now + 60 + ai * 40, dur: 340,
        sx: stageXOf(au, false) + 12, sy: stageYOf(au, false) - 10,
        tx: stageXOf(tgt, true), ty: stageYOf(tgt, true) - 10,
        col: '#ffd466', wide: true
      });
    }
  }
  for (var i = 0; i < list.length; i++){
    var ex = stageXOf(list[i], true), ey = stageYOf(list[i], true);
    spawnFx('boom', ex, ey - 10, { delay: 110 + i * 75, scale: 0.78 });
    spawnFx('crit', ex, ey - 16, { delay: 150 + i * 75, scale: 0.62 });
    spawnFx('zap', ex, ey - 8, { delay: 190 + i * 75, scale: 0.62 });
    hurtFoe(list[i], dmg, true);
  }
  if (R.tut) R.tutUlt = true;
  R.ultFlash = now + 520;
  R.comboBanner = { text: '全厂爆产!', sub: '全屏穿透重击 ' + dmg, color: '#ffd466', t0: now, dur: 1100 };
  juice('crit');
  sfx('ult');
  checkBattleEnd();
  return true;
}

canvas.addEventListener('pointerdown', function(e){
  try {
    if (typeof unlockAudio === 'function') unlockAudio();
    var rect = canvas.getBoundingClientRect();
    var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
    if (S.phase === 'play' && R.paused){
      for (var pi = 0; pi < PAUSE_HITS.length; pi++){
        var ph = PAUSE_HITS[pi];
        if (pt[0] >= ph.x && pt[0] <= ph.x + ph.w && pt[1] >= ph.y && pt[1] <= ph.y + ph.h){
          ph.fn();
          e.preventDefault(); e.stopImmediatePropagation();
          return;
        }
      }
      e.preventDefault(); e.stopImmediatePropagation();
      return;
    }
    if (S.phase === 'play' && HIT.pause && inRect(pt, HIT.pause)){
      R.paused = true;
      sfx('tap');
      e.preventDefault(); e.stopImmediatePropagation();
      return;
    }
    if (HIT.ult && inRect(pt, HIT.ult)){
      var blockedNow = explainUlt();          /* 停电关：先说清原因 */
      if (blockedNow || useUlt()){ e.preventDefault(); e.stopImmediatePropagation(); }
    }
  } catch (err) {}
}, true);

window.addEventListener('keydown', function(e){
  if (e.key === 'q' || e.key === 'Q') useUlt();
}, false);

/* ---------- 20. 自动化接口补字段 ---------- */
var _rpgGameState = window.__gameState;
window.__gameState = function(){
  var st = _rpgGameState ? _rpgGameState() : {};
  st.score = Math.round(R.dmgDealt);
  st.hearts = S.swapCount || 0;   // 无限步：把"已消次数"作为读数报给试玩报告
  st.rpg = {
    alive: aliveUnits().length,
    total: R.units.filter(Boolean).length,
    armor: Math.round(R.armor), armorMax: R.armorMax,
    parts: Math.round(R.parts), partsMax: R.partsMax,
    energy: Math.round(R.energy), energyMax: R.energyMax,
    wave: R.wave + 1, waveTotal: R.waveTotal,
    kills: R.kills,
    realtime: !!CFG.realtime,
    outOfStock: !!R.outOfStock,
    units: R.units.map(function(u){
      return u ? { id: u.id, name: u.name, hp: Math.round(u.hp), hpMax: u.hpMax,
        eats: u.eats, charge: Math.round(u.charge), need: u.need, alive: u.alive,
        atkMs: u.atkMs, timerMs: Math.round(u.timerMs), empowered: !!u.empowered } : null;
    }),
    enemies: R.enemies.filter(function(f){ return f; }).map(function(f){
      return { type: f.type, name: f.name, hp: Math.round(f.hp), hpMax: f.hpMax, charge: f.charge, alive: f.alive };
    }),
    queue: R.queue.length
  };
  return st;
};

/* 自动试玩：波间补给先选，能量满了放大招，其余交给原调度（开局 / 最优交换） */
var _rpgAutoplay = window.__autoplay;
window.__autoplay = function(st){
  /* 教学关：自动试玩替玩家把说明页点完，别卡住 */
  if (R.tut && R.tutSwap && !R.tutUlt){
    R.tutRes = (R.tutRes | 0) + 1;
    if (R.tutRes >= TUT_RES.length){ R.tutRes = TUT_RES.length; R.tutUlt = true; }
    return 'tut';
  }
  if (R.focusTut){
    if (R.focusTut.foe && R.focusTut.foe.alive) R.focusFoe = R.focusTut.foe;
    markFocusTutSeen(R.focusTut.kind);
    R.focusTut = null;
    return 'focusTut';
  }
  if (S.phase === 'pick'){ chooseBuff(0); return 'pick'; }
  if (S.phase === 'play' && !S.anim && R.energy >= CFG.ult.cost){ useUlt(); return 'ult'; }
  return _rpgAutoplay ? _rpgAutoplay(st) : 'wait';
};

/* 调试口 */
window.__rpg = function(){ return R; };
window.__testBattleEvt = function(lv, kind){
  if (lv) startLevel(lv);
  R.intro = null; R.battleEvtDone = false; R.battleEvt = null;
  var pool = ['oven', 'rush_order', 'airdrop', 'golden_rat'];
  var idx = pool.indexOf(kind);
  var origRand = Math.random;
  if (idx >= 0) Math.random = function(){ return (idx + 0.1) / pool.length; };
  triggerBattleSuddenEvent(performance.now());
  Math.random = origRand;
  return { level: S.level, chapter: CHAPTER.chapter, name: CHAPTER.name, cold: !!(R.mod && R.mod.cold), hq: !!(R.mod && R.mod.hq), evt: R.battleEvt ? R.battleEvt.title : null, levelsCount: LEVELS_TABLE.length };
};
window.__rpgUlt = useUlt;

/* 配平模拟器：instant 模式下按"会用工具 + 满能量就放大招 + 最优交换"跑 N 局。
   原工程的 __testRun 不认识大招，用它配平会把伤害低估一半。 */
window.__rpgSim = function(games, seed0){
  games = games || 10;
  seed0 = seed0 === undefined ? 20261120 : seed0;
  var wasInstant = S.instant;
  S.instant = true;
  var wins = 0, stepsLeft = [], dmgDealt = [], stuckN = 0, perWave = [];
  for (var g = 0; g < games; g++){
    S.phase = 'title';               // 绕开商店守卫：模拟器要的是"重开一局"
    newRun((seed0 + g * 7919) | 0);
    var guard = 0;
    while ((S.phase === 'play' || S.phase === 'pick') && guard++ < 500){
      if (S.phase === 'pick'){ chooseBuff(0); continue; }   // 模拟器固定选第一张
      if (R.energy >= CFG.ult.cost){ useUlt(); continue; }
      var usedTool = false;
      for (var t = 0; t < TOOLS.length; t++){
        if (S.tools[t] > 0){
          useTool(t, TOOLS[t].needsCell ? [2, 2] : null);
          usedTool = true;
          break;
        }
      }
      if (usedTool) continue;
      var mv = bestMove(S.board);
      if (!mv){ stuckN++; break; }
      unitTick(1200);   // 一步按 1.2 秒算，让自动战斗的输出也计入
      trySwap(mv[0], mv[1]);
    }
    if (S.phase === 'win'){ wins++; stepsLeft.push(S.swapCount || 0); dmgDealt.push(Math.round(R.dmgDealt)); }
    perWave.push(R.wave + 1);
  }
  S.instant = wasInstant;
  var avg = function(a){ if (!a.length) return 0; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return Math.round(s / a.length * 10) / 10; };
  return {
    games: games, winRate: Math.round(wins / Math.max(1, games) * 100),
    avgStepsLeft: avg(stepsLeft), avgDmg: avg(dmgDealt), stuck: stuckN,
    wavesReached: perWave
  };
};
/* 舞台自检口：走位 / 抬手 / 弹道到底有没有在跑 */
window.__stage = function(){
  var pick = function(o){
    return { name: o.name, x: Math.round(unitX(o)), y: Math.round(unitY(o)),
             scale: Math.round(depthScale(unitY(o)) * 100) / 100,
             range: o.range || '',
             windup: Math.round(o.windup || 0), hp: Math.round(o.hp), alive: !!o.alive };
  };
  return {
    floor: floorRect(), box: { y: L.giftY, h: L.giftH },
    sprite: STAGE2.sprite,
    units: R.units.map(function(u){ return u ? pick(u) : null; }),
    foes: R.enemies.filter(function(f){ return !!f; }).map(pick),
    shots: R.shots.length, fx: R.fx.length,
    reach: STAGE2.reach, windupMs: STAGE.windupMs
  };
};
/* 五职业 × 四阶自检口：把 20 个形态连数值一起吐出来 */
window.__ultWhy = function(){ return ultWhy(); };
window.__swapAt = function(a, b){ return trySwap(a, b); };   /* 走完整的包装链（含教学/记账） */
/* ---------- 精灵导出（给美术用的像素底稿） ----------
   __spritePNG(line, tier, px)：把某个形态光栅化到 px×px 的透明画布，返回 dataURL。
   __spriteSheetPNG(px)：16 个形态拼成一张总览图。
   导出器 tools/export-sprites.mjs 会调用这两个口，把 PNG 落到 assets/units/。 */
var SPRITE_FORMS = (function(){
  var out = [{ line: 'none', tier: 1 }];
  for (var i = 0; i < 5; i++){
    for (var t = 2; t <= 4; t++) out.push({ line: CLASS_LINES[i], tier: t });
  }
  return out;
})();

function renderSpriteTo(canvas, line, tier, px, isFoe){
  var g = canvas.getContext('2d');
  g.clearRect(0, 0, px, px);
  g.imageSmoothingEnabled = false;
  var real = ctx;
  ctx = g;
  try {
    var id = (line === 'none') ? 'worker' : (line + '-' + tier);
    var def = ROSTER[id] || ROSTER.worker;
    var fake = { name: def.name, line: def.line || line, cls: def.cls || line, tier: tier || 1 };
    var body = px * 0.78;
    drawHamsterArt(px * 0.05, px * 0.10, body, fake);
    drawWeapon(line, tier || 1, px * 0.66, px * 0.62, body * 0.72, 1, 0, !!isFoe);
  } finally {
    ctx = real;
  }
}

/* 真·像素化：把画布按 grid 网格重新落色 + alpha 二值化（半透明边缘一律砍掉）。
   这是"矢量画"和"像素画"的区别所在：像素画必须有网格和限色。 */
var SPRITE_PALETTE = [
  [42, 35, 56], [26, 21, 36], [60, 50, 80], [96, 78, 116], [140, 120, 160], [176, 160, 196],
  [229, 185, 130], [201, 143, 94], [244, 220, 192], [255, 255, 255],
  [200, 207, 219], [138, 146, 160], [106, 111, 125], [78, 70, 80],
  /* 描边色：矢量原稿的棕描边与铁灰描边，少了它们像素化后轮廓会偏红 */
  [169, 118, 44], [124, 132, 148], [142, 151, 168],
  [232, 172, 80], [255, 217, 138], [255, 209, 102],
  [122, 201, 138], [159, 198, 255], [199, 182, 255],
  [217, 109, 85], [255, 157, 138], [179, 64, 47], [142, 135, 148]
];

function pixelateCanvas(g, size){
  var img;
  try { img = g.getImageData(0, 0, size, size); } catch (e) { return; }
  var d = img.data;
  for (var i = 0; i < d.length; i += 4){
    if (d[i + 3] < 128){ d[i] = d[i + 1] = d[i + 2] = 0; d[i + 3] = 0; continue; }
    d[i + 3] = 255;
    var r = d[i], gg = d[i + 1], b = d[i + 2], best = 0, bd = Infinity;
    for (var p = 0; p < SPRITE_PALETTE.length; p++){
      var pr = SPRITE_PALETTE[p][0], pg = SPRITE_PALETTE[p][1], pb = SPRITE_PALETTE[p][2];
      var dist = (r - pr) * (r - pr) + (gg - pg) * (gg - pg) + (b - pb) * (b - pb);
      if (dist < bd){ bd = dist; best = p; }
    }
    d[i] = SPRITE_PALETTE[best][0];
    d[i + 1] = SPRITE_PALETTE[best][1];
    d[i + 2] = SPRITE_PALETTE[best][2];
  }
  g.putImageData(img, 0, 0);
}

/* 先按 grid（比如 27）画，落色成像素；再 NEAREST 放大到 out 尺寸 */
function makePixelSprite(line, tier, grid, out, isFoe){
  grid = Math.max(8, Math.round(grid));
  out = Math.max(grid, Math.round(out || grid));
  var small = document.createElement('canvas');
  small.width = grid; small.height = grid;
  renderSpriteTo(small, line, tier, grid, isFoe);
  pixelateCanvas(small.getContext('2d'), grid);
  if (out === grid) return small;
  var big = document.createElement('canvas');
  big.width = out; big.height = out;
  var bg = big.getContext('2d');
  bg.imageSmoothingEnabled = false;
  bg.drawImage(small, 0, 0, out, out);
  return big;
}

window.__spritePNG = function(line, tier, grid, out, isFoe){
  return makePixelSprite(line, tier, grid || 27, out || (grid || 27) * 4, isFoe).toDataURL('image/png');
};

window.__spriteSheetPNG = function(grid, cols, out){
  grid = Math.max(8, Math.round(grid || 27));
  out = Math.max(grid, Math.round(out || grid * 4));
  cols = cols || 4;
  var rows = Math.ceil(SPRITE_FORMS.length / cols);
  var pad = Math.round(out * 0.16);
  var W2 = cols * (out + pad) + pad, H2 = rows * (out + pad) + pad;
  var sheet = document.createElement('canvas');
  sheet.width = W2; sheet.height = H2;
  var sg = sheet.getContext('2d');
  sg.imageSmoothingEnabled = false;
  sg.fillStyle = '#241d2e'; sg.fillRect(0, 0, W2, H2);
  for (var i = 0; i < SPRITE_FORMS.length; i++){
    var f = SPRITE_FORMS[i];
    var cell = makePixelSprite(f.line, f.tier, grid, out, false);
    var cx = pad + (i % cols) * (out + pad);
    var cy = pad + Math.floor(i / cols) * (out + pad);
    sg.drawImage(cell, cx, cy, out, out);
  }
  return { png: sheet.toDataURL('image/png'), w: W2, h: H2, forms: SPRITE_FORMS.slice() };
};

/* 开发口：手动打开"波间补给三选一"，方便截图标看效果 */
window.__bet = function(){
  return {
    bet: R.bet ? { amount: R.bet.amount, hp: R.bet.hp } : null,
    coins: (typeof SHOP !== 'undefined' && SHOP && typeof SHOP.coins === 'number') ? SHOP.coins : null
  };
};
window.__forceClearWave = function(){
  for (var i = 0; i < R.enemies.length; i++){ if (R.enemies[i]) { R.enemies[i].alive = false; R.enemies[i].hp = 0; } }
  R.queue = [];
  checkBattleEnd();
  return window.__bet();
};

/* 调试口：用指定伤害类型打第一只活敌，返回前后血量与箱子状态（S1 验证用） */
/* 敌人特色自检：逐个跑一遍，返回是否生效（确定性，不依赖随机战斗） */
window.__enemySelfTest = function(){
  var out = {};
  var now = performance.now();

  /* ① 破箱怒气：箱子打掉后 chargeMs 应该变小 */
  var crate = foeMake('crate', 2);
  crate.box = 1;
  var c0 = crate.chargeMs;
  hurtFoe(crate, 5, false, null, 'phys');
  out.rage = { before: c0, after: crate.chargeMs, ok: crate.chargeMs < c0 && !!crate.rage };

  /* ② 半穿甲：护甲只吸收 50% */
  var savedArmor = R.armor;
  R.armor = 100;
  var dummy = R.units.filter(Boolean)[0] || { hp: 100, hpMax: 100, alive: true, x: 100, y: 200 };
  applyUnitDamage(dummy, 20, 0.5, 'phys');
  out.pierce = { armorLeft: Math.round(R.armor), expectAbout: 90 };
  R.armor = savedArmor;

  /* ③ 拾荒偷钱 */
  var thief = foeMake('thief', 2);
  var savedCoins = (typeof SHOP !== 'undefined' && SHOP) ? SHOP.coins : 0;
  if (typeof SHOP !== 'undefined' && SHOP) SHOP.coins = savedCoins + 100;
  var coins0 = (typeof SHOP !== 'undefined' && SHOP) ? SHOP.coins : 0;
  thiefSteal(thief);
  var coins1 = (typeof SHOP !== 'undefined' && SHOP) ? SHOP.coins : 0;
  out.steal = { before: coins0 - 100, after: coins1, stolen: thief.stolen || 0, ok: coins1 < coins0 };
  if (typeof SHOP !== 'undefined' && SHOP) SHOP.coins = savedCoins;

  /* ④ 撤离 */
  thief.fleeAt = now - 1;
  R.enemies.push(thief);
  thiefTick(now);
  out.flee = { alive: thief.alive, ok: thief.alive === false };

  /* ⑤ boss 超载 */
  var boss = foeMake('boss', 2);
  boss.hp = Math.round(boss.hpMax * 0.4);
  R.enemies.push(boss);
  var b0 = boss.chargeMs;
  bossOverload();
  out.overload = { chargeBefore: b0, chargeAfter: boss.chargeMs, resPDelta: boss.resPDelta,
                   ok: !!boss.overload && boss.chargeMs < b0 };

  /* ⑥ 胶水治疗 */
  var glue = foeMake('glue', 2);
  var hurtF = foeMake('crate', 2);
  hurtF.hp = Math.round(hurtF.hpMax * 0.5);
  var savedFoes = R.enemies;
  R.enemies = [glue, hurtF];                 /* 干净的列表，确保治疗落在 hurtF 身上 */
  glue.healAt = now - 1;
  var h0 = hurtF.hp;
  glueTick(now);
  out.glueHeal = { before: Math.round(h0), after: Math.round(hurtF.hp), heal: Math.round(hurtF.hpMax * 0.1), ok: hurtF.hp > h0 };
  R.enemies = savedFoes;

  /* 清理测试用的敌人 */
  R.enemies = R.enemies.filter(function(f){ return f !== thief && f !== boss; });
  return out;
};

window.__foeMake = function(type, tier, elite){ return foeMake(type, tier, elite); };
/* 调试口：当前每个单位用的动画帧 + 离地量（验证"跳着走"） */
window.__animInfo = function(){
  var now = performance.now();
  var out = [];
  var push = function(list, isFoe){
    for (var i = 0; i < list.length; i++){
      var u = list[i];
      if (!u || !u.alive) continue;
      out.push({
        who: (u.name || ('#' + i)) + (isFoe ? '(敌)' : ''),
        slot: u.slot,
        x: Math.round(unitX(u)), y: Math.round(unitY(u)),
        frame: isFoe ? foeFrameName(u, now) : unitFrameName(u, isFoe, now),
        lift: hopLift(u, now),
        moving: !!(u.movedAt && now - u.movedAt < 200)
      });
    }
  };
  push(R.units, false);
  push(R.enemies, true);
  return out;
};

window.__hitTest = function(kind, dmg){
  var foe = R.enemies.filter(function(f){ return f && f.alive; })[0];
  if (!foe) return { err: 'no foe' };
  var before = { hp: Math.round(foe.hp), box: foe.box | 0 };
  hurtFoe(foe, dmg || 10, false, R.units.filter(Boolean)[0], kind || 'phys');
  return { kind: kind || 'phys', before: before, after: { hp: Math.round(foe.hp), box: foe.box | 0 },
           type: foe.type, resP: foeRes(foe, 'phys'), resM: foeRes(foe, 'mag') };
};

window.__foeArt = function(){
  var map = unitArtMap();
  return R.enemies.filter(Boolean).map(function(f){
    var keys = foeArtKeys(f);
    return { name: f.name, type: f.type, cls: f.cls, tier: f.tier, keys: keys,
             hit: keys.filter(function(k){ return !!map[k]; }) };
  });
};
window.__openPick = function(){
  openPick();
  return S.phase;
};

window.__grid = function(v){
  R.showGrid = (v === undefined) ? !R.showGrid : !!v;
  return R.showGrid;
};

window.__artDiag = function(){
  var map = unitArtMap();
  var keys = Object.keys(map);
  var loaded = keys.filter(function(k){ return ART_IMG[k] && ART_IMG[k].__ready; });
  return { keys: keys.length, loaded: loaded.length, draws: ART_DIAG.draws, misses: ART_DIAG.misses, sample: loaded.slice(0, 4) };
};
window.__forms = function(){
  var out = [{ id: 'worker', name: '工鼠', cls: 'none', tier: 1, hp: ROSTER.worker.hp,
               atkMs: ROSTER.worker.atkMs, base: ROSTER.worker.baseDmg, act: ROSTER.worker.act }];
  for (var i = 0; i < CLASS_LINES.length; i++){
    var line = CLASS_LINES[i];
    for (var t = 2; t <= 4; t++){
      var def = ROSTER[line + '-' + t];
      if (!def) continue;
      out.push({
        id: line + '-' + t, name: def.name, cls: def.cls, tier: def.tier,
        hp: def.hp, atkMs: def.atkMs, base: def.baseDmg, act: def.act,
        eats: def.eats, need: def.need, weapon: (WEAPON_NAME[line] || [])[t - 1],
        range: def.atkMs ? (def.cls === 'blade' || def.cls === 'tank' ? 'melee' : (def.cls === 'hex' ? 'mid' : 'far')) : 'melee'
      });
    }
  }
  return out;
};
window.__rpgHit = function(dmg, pierce){ hurtTeam(dmg, !!pierce); return { alive: aliveUnits().length, armor: R.armor }; };
/* 逐关配平：和 __rpgSim 同口径（instant、最优交换、满能量放大招、会用工具），
   但先把关卡跳到 level 再开打，用来验证 rules.rpg.levels 里每一关的难度。
   __rpgSimAt(4, 10) → 第 4 关跑 10 局。 */
window.__rpgSimAt = function(level, games, seed0){
  games = games || 8;
  seed0 = seed0 === undefined ? 20261120 : seed0;
  var wasInstant = S.instant;
  S.instant = true;
  var wins = 0, dmgDealt = [], perWave = [], stuckN = 0;
  for (var g = 0; g < games; g++){
    S.phase = 'title';                                  // 绕开商店守卫
    S.seed = (seed0 + g * 7919) | 0;                    // 每关同一批种子，才可比
    S.rng = mulberry32(S.seed);
    SHOP.best = Math.max(SHOP.best || 1, Math.max(1, level));
    SHOP.level = Math.max(1, level) - 1;
    window.__shopNext(Math.max(1, level));              // startNextLevel(level)：直接进指定关卡
    var guard = 0;
    while ((S.phase === 'play' || S.phase === 'pick') && guard++ < 600){
      if (S.phase === 'pick'){ chooseBuff(0); continue; }
      if (!(R.mod && R.mod.noUlt) && R.energy >= CFG.ult.cost){ useUlt(); continue; }
      var usedTool = false;
      for (var t = 0; t < TOOLS.length; t++){
        if (S.tools[t] > 0){
          useTool(t, TOOLS[t].needsCell ? [2, 2] : null);
          usedTool = true;
          break;
        }
      }
      if (usedTool) continue;
      var mv = bestMove(S.board);
      if (!mv){ stuckN++; break; }
      unitTick(1200);
      trySwap(mv[0], mv[1]);
    }
    if (S.phase === 'win'){ wins++; dmgDealt.push(Math.round(R.dmgDealt)); }
    perWave.push(R.wave + 1);
  }
  S.instant = wasInstant;
  var avg = function(a){ if (!a.length) return 0; var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return Math.round(s / a.length * 10) / 10; };
  return {
    level: level, games: games, winRate: Math.round(wins / Math.max(1, games) * 100),
    avgDmg: avg(dmgDealt), avgWave: avg(perWave), stuck: stuckN,
    cfg: R.cfg ? { name: R.cfg.name, round: R.cfg.round, waves: (R.cfg.waves || []).length } : null,
    wavesReached: perWave
  };
};

/* 批量模拟用：把战斗时钟整体加速（动画不加速，所以玩家侧偏保守） */
window.__setTimeScale = function(v){ CFG.timeScale = Math.max(0.1, Number(v) || 1); return CFG.timeScale; };
/* 波间三选一：测试口 */
window.__pick = function(i){ chooseBuff(i); return R.pick ? R.pick.map(function(b){ return b.name; }) : []; };
/* 强行指定三张卡（测试用）：__pickForce(['armorCap','dmgUp']) */
window.__pickForce = function(ids){
  R.pick = [];
  for (var i = 0; i < ids.length; i++){
    for (var j = 0; j < BUFF_DECK.length; j++){
      if (BUFF_DECK[j].id === ids[i]) R.pick.push(BUFF_DECK[j]);
    }
  }
  S.phase = 'pick';
  return R.pick.map(function(b){ return b.id; });
};


/* ===== shop.js ===== */
/* ============================================================
   M3 · 商店 / 工种证 / 配件 / 编队 / 金币（接在 RPG 战斗层之后）
   ------------------------------------------------------------
   设计依据：docs/GDD-v4-shop-routing.md
   · 每过一关进店，3 个货架 + 刷新
   · 买到的工种证装到"当前选中的仓鼠"身上 → 转职
   · 配件（改装件）每只鼠一个位置，覆盖旧的
   · 编队：从拥有的仓鼠里选 1~2 只上场
   · 敌人每关递增（hp +18%、atk +10%），靠商店跟上
   ============================================================ */

/* ---------- 1. 品种映射：线 + 等级 → ROSTER 里的 id ---------- */
var VARIANT = {
  'none-1': 'worker',
  /* 新五线（M6-2）：白板 → 二级 → 三级 → 四级 */
  'tank-2': 'tank-2', 'tank-3': 'tank-3', 'tank-4': 'tank-4',
  'blade-2': 'blade-2', 'blade-3': 'blade-3', 'blade-4': 'blade-4',
  'shot-2': 'shot-2', 'shot-3': 'shot-3', 'shot-4': 'shot-4',
  'hex-2': 'hex-2', 'hex-3': 'hex-3', 'hex-4': 'hex-4',
  'care-2': 'care-2', 'care-3': 'care-3', 'care-4': 'care-4',
  /* 老版 id 保留：读老存档时还能解析 */
  'wrench-2': 'tin', 'wrench-3': 'hydra',
  'driver-2': 'cannon', 'driver-3': 'sniper',
  'spring-2': 'spring', 'spring-3': 'boom',
  'medic-2': 'medic', 'medic-3': 'nurse',
  'sack-2': 'collect', 'sack-3': 'store'
};

var LINE_NAME = {
  tank: '肉盾', blade: '近战', shot: '远程', hex: '魔法', care: '增益',
  wrench: '钳工', driver: '装配', spring: '调试', medic: '医务', sack: '仓管'
};

/* 老存档的线 id → 新五线（0.9.5 之前存的鼠） */
var LINE_MIGRATE = { wrench: 'tank', driver: 'shot', spring: 'blade', medic: 'care', sack: 'hex' };

/* 转职证的阶与解锁关卡：T2 第 1 关、T3 第 3 关、T4 第 6 关 */
var TIER_UNLOCK = { 2: 1, 3: 3, 4: 6 };
var TIER_PRICE = { 2: 40, 3: 75, 4: 120 };
var TIER_LABEL = { 1: '工鼠', 2: '二级', 3: '三级', 4: '四级' };
function maxTierFor(lvl){ return lvl >= 6 ? 4 : (lvl >= 3 ? 3 : 2); }

/* ---------- 2. 配件 ---------- */
var MODS = {
  goggles: { name: '护目镜', price: 22, desc: '该鼠伤害 +15%', dmgMul: 1.15 },
  oilcan: { name: '油壶', price: 26, desc: '该鼠出手间隔 −10%', atkMul: 0.9 },
  backpack: { name: '小背包', price: 28, desc: '该鼠强化需耗 −2', needMinus: 2 },
  irontooth: { name: '铁牙套', price: 30, desc: '该鼠基础伤害 +2', basePlus: 2 },
  padspring: { name: '垫片', price: 24, desc: '该鼠受伤 −15%', defMul: 0.85 }
};

/* ---------- 3. 商店存档（v2：5 个上阵位 + 大厅位用 -1 表示） ---------- */
/* ---------- 碎片（P1）：分解仓鼠 / 道具池产出；兑换按池定价 ---------- */
var SHARD_KEY = 'hamsterSnackFactory.shard.v1';
function shardLoad(){
  try {
    var raw = localStorage.getItem(SHARD_KEY);
    if (raw){
      var o = JSON.parse(raw);
      SHOP.shard = Math.max(0, o.shard | 0);
      SHOP.gachaPity = (o.gachaPity | 0) || 0;
    }
  } catch (e) {}
  if (typeof SHOP.shard !== 'number') SHOP.shard = 0;
  if (typeof SHOP.gachaPity !== 'number') SHOP.gachaPity = 0;
  if (typeof SHOP.tier2Pity !== 'number') SHOP.tier2Pity = 0;
}
function shardSave(){
  try {
    localStorage.setItem(SHARD_KEY, JSON.stringify({ shard: SHOP.shard | 0, gachaPity: SHOP.gachaPity | 0 }));
  } catch (e) {}
}
function addShard(n){
  SHOP.shard = Math.max(0, Math.round((SHOP.shard || 0) + n));
  shardSave();
  return SHOP.shard;
}
/* 分解价目：2×槽数 + 1×(总等级−槽数)，上限 12 */
function shardValueOf(rat){
  var list = (rat && rat.talents) ? rat.talents : [];
  var slots = list.length;
  if (!slots) return 1;                       /* 白板鼠也给 1，别让玩家觉得白抽 */
  var sum = 0;
  for (var i = 0; i < list.length; i++) sum += (list[i].lv || 1);
  var cfg = (RULES && RULES.shard) || {};
  var base = (cfg.decompBase || 2) * slots + (cfg.decompPerLevel || 1) * (sum - slots);
  return Math.min(cfg.cap || 12, Math.max(1, base));
}
/* ---------- 仓鼠池（P2）与组装（P3）的核心逻辑 ---------- */
var RAT_LINES = ['tank', 'blade', 'shot', 'hex', 'care'];

function gachaCfg(){
  var cfg = (RULES && RULES.gacha) || {};
  var ratBase = cfg.rat || {};
  var itemBase = cfg.item || {};
  return {
    rat: Object.assign({}, ratBase, { cost: 180, tenCost: 1620, pityDouble: ratBase.pityDouble || 20, shardCost: ratBase.shardCost || 12 }),
    item: Object.assign({}, itemBase, { cost: 60, tenCost: 540, pityGear: itemBase.pityGear || 10, shardCost: itemBase.shardCost || 5 })
  };
}

/* 槽位：5% 三天赋 / 13% 双天赋 / 82% 单天赋（合起来 P3=5%、P2=18%） */
function rollTalentSlots(){
  var r = Math.random();
  if (r < 0.05) return 3;
  if (r < 0.18) return 2;
  return 1;
}
/* 等级：62% Ⅰ / 30% Ⅱ / 8% Ⅲ */
function rollTalentGrade(){
  var r = Math.random();
  if (r < 0.62) return 1;
  if (r < 0.92) return 2;
  return 3;
}

/* 生成一只新仓鼠（职业随机，天赋按规则掷） */
/* ---------- 技能（S2：只携带与展示，战斗生效在 S4–S6） ---------- */
function skillDefs(){ return (RULES.skills && RULES.skills.list) || {}; }
function skillList(){ return Object.keys(skillDefs()); }
function skillName(id){ var d = skillDefs()[id]; return d ? d.name : id; }
function skillKindLabel(kind){ return kind === 'mag' ? '魔法' : (kind === 'buff' ? '增益' : '物理'); }

/* 数量：30% 0 个 / 42% 1 个 / 22% 2 个 / 6% 3 个 */
function rollSkillCount(){
  var c = (RULES.gacha && RULES.gacha.rat && RULES.gacha.rat.slots) || { p0: 0.30, p1: 0.42, p2: 0.22, p3: 0.06 };
  var r = Math.random();
  if (r < c.p0) return 0;
  if (r < c.p0 + c.p1) return 1;
  if (r < c.p0 + c.p1 + c.p2) return 2;
  return 3;
}
function rollSkills(n){
  var pool = skillList();
  var out = [];
  for (var i = 0; i < n && pool.length; i++){
    var k = Math.floor(Math.random() * pool.length);
    var id = pool.splice(k, 1)[0];
    out.push({ id: id, lv: rollTalentGrade() });
  }
  return out;
}

function rollRat(){
  var cfg = (RULES.gacha && RULES.gacha.rat) || {};
  var p2 = typeof cfg.tier2 === 'number' ? cfg.tier2 : 0.08;
  var p3 = typeof cfg.tier3 === 'number' ? cfg.tier3 : 0.005;
  var pityMax = cfg.tier2Pity || 10;

  /* 三档：三级 0.5% / 二级 8% / 其余白板 */
  var r = Math.random();
  var tier = 1;
  if (r < p3) tier = 3;
  else if (r < p3 + p2) tier = 2;

  /* 保底：累计 10 抽没出 ≥二级 → 这一抽强制二级 */
  SHOP.tier2Pity = (SHOP.tier2Pity | 0) + 1;
  var forced = SHOP.tier2Pity >= pityMax && tier === 1;
  if (forced) tier = 2;
  if (tier >= 2) SHOP.tier2Pity = 0;

  var line = RAT_LINES[Math.floor(Math.random() * RAT_LINES.length)];

  /* 天赋：二级/三级必带职业天赋；其余按老规则随机携带 */
  var talents = [];
  if (tier >= 2){
    talents.push({ id: line, lv: rollTalentGrade() });
    /* 二级/三级再抽 0–2 条跨线天赋（跟白板同表，只是先占掉一条职业天赋） */
    var extra = rollTalentSlots() - 1;
    var pool = RAT_LINES.filter(function(l){ return l !== line; });
    for (var i = 0; i < extra && pool.length; i++){
      var k = Math.floor(Math.random() * pool.length);
      talents.push({ id: pool.splice(k, 1)[0], lv: rollTalentGrade() });
    }
  } else {
    var n = rollTalentSlots();
    var pool0 = RAT_LINES.slice();
    for (var j = 0; j < n && pool0.length; j++){
      var k0 = Math.floor(Math.random() * pool0.length);
      talents.push({ id: pool0.splice(k0, 1)[0], lv: rollTalentGrade() });
    }
    line = 'none';
  }

  /* 技能：三档同一张表 */
  var skills = rollSkills(rollSkillCount());

  return { line: line, tier: tier, mod: '', talents: talents, skills: skills, tierRoll: tier };
}


/* 抽一次仓鼠（花 60 金币或外部已经扣碎片） */
function ratGachaRoll(){
  var cost = gachaCfg().rat.cost;
  if (SHOP.coins < cost){ sfx('invalid'); return null; }
  SHOP.coins -= cost;
  return ratGachaApply();
}

/* 不扣钱、直接出结果（十连 / 碎片兑换都走这里） */
function ratGachaApply(forceTier2){
  var rat = rollRat();
  if (forceTier2 && rat.tier < 2){
    rat.tier = 2;
    rat.line = RAT_LINES[Math.floor(Math.random() * RAT_LINES.length)];
    if (!rat.talents.some(function(t){ return t.id === rat.line; })){
      rat.talents.unshift({ id: rat.line, lv: rollTalentGrade() });
    }
  }
  var full = (SHOP.rats.length >= rosterCap()) && (boxList().length >= boxCap());
  var result = { rat: rat, shard: 0, full: full };
  if (full){
    /* 队伍满了：直接折碎片，别让玩家白抽 */
    result.shard = shardValueOf(rat);
    addShard(result.shard);
  } else {
    /* 抽到的一律先进仓鼠盒：由玩家决定搬哪只进栏（栏满以前是自动进栏，容易把栏塞满） */
    var bi = boxAdd(rat);
    if (bi >= 0){
      result.boxed = true;
      result.boxIndex = bi;
    } else {
      result.shard = shardValueOf(rat);
      addShard(result.shard);
    }
  }
  /* Ⅲ 级：记下来给播报用 */
  for (var ti = 0; ti < rat.talents.length; ti++){
    if ((rat.talents[ti].lv || 1) >= 3){
      result.t3 = (TALENT_DEF[rat.talents[ti].id] ? TALENT_DEF[rat.talents[ti].id].name : rat.talents[ti].id);
      result.t0 = performance.now();
      break;
    }
  }
  GACHA_LAST.push(result);
  rebuildUnitsIfShop();
  shopSave();
  sfx('pick');
  return result;
}

var GACHA_LAST = [];

/* 十连：一次扣钱，连续出 10 只 */
function ratGachaTen(){
  var cfg = gachaCfg().rat;
  var cost = cfg.tenCost || (cfg.cost * 9);
  if (SHOP.coins < cost){ sfx('invalid'); return []; }
  SHOP.coins -= cost;
  GACHA_LAST = [];
  var sawTier2 = false;
  for (var i = 0; i < 10; i++){
    var last = (i === 9);
    var res = ratGachaApply(last && !sawTier2);
    if (res && res.rat && res.rat.tier >= 2) sawTier2 = true;
  }
  return GACHA_LAST.slice();
}

/* ---------- 组装：主鼠槽1 固定，其余按概率继承（支持仓鼠栏 + 仓鼠盒） ---------- */
function fuseResolve(ref){
  if (ref === null || ref === undefined || ref === -1) return null;
  if (typeof ref === 'number'){
    if (ref < 0 || !SHOP.rats || !SHOP.rats[ref]) return null;
    return { src: 'rats', idx: ref, rat: SHOP.rats[ref] };
  }
  if (ref.src === 'box'){
    var b = SHOP.box || [];
    if (ref.idx < 0 || !b[ref.idx]) return null;
    return { src: 'box', idx: ref.idx, rat: b[ref.idx] };
  }
  if (ref.src === 'rats'){
    if (ref.idx < 0 || !SHOP.rats || !SHOP.rats[ref.idx]) return null;
    return { src: 'rats', idx: ref.idx, rat: SHOP.rats[ref.idx] };
  }
  return null;
}

function fuseSameRef(a, b){
  var ra = fuseResolve(a), rb = fuseResolve(b);
  return !!(ra && rb && ra.src === rb.src && ra.idx === rb.idx);
}

/* 组装留存概率等级（不向玩家暴露量化百分比，仅显示直观概率等级） */
function fuseProbTier(p){
  if (p >= 0.99) return { label: '必留', col: '#ffd98a', bg: 'rgba(255,217,138,.22)' };
  if (p >= 0.75) return { label: '极高', col: '#7be8a8', bg: 'rgba(123,232,168,.20)' };
  if (p >= 0.60) return { label: '较高', col: '#8fd4ff', bg: 'rgba(143,212,255,.20)' };
  if (p >= 0.42) return { label: '中等', col: '#c7b6ff', bg: 'rgba(199,182,255,.20)' };
  return { label: '较低', col: '#ff9e80', bg: 'rgba(255,158,128,.20)' };
}

function fusePreview(mainRef, subRef){
  var ma = fuseResolve(mainRef), sb = fuseResolve(subRef);
  if (!ma || !sb || (ma.src === sb.src && ma.idx === sb.idx)) return null;
  var a = ma.rat, b = sb.rat;
  var fc = (RULES.fuse) || {};
  var keepMain = fc.keepMain || 0.70;
  var keepSub = fc.keepSub || 0.55;
  var eatSkill = (typeof fc.eatSkill === 'number') ? fc.eatSkill : 0.08;
  var eatTalent = (typeof fc.eatTalent === 'number') ? fc.eatTalent : 0.025;

  /* 槽1 职业天赋：固定必留，副鼠同名则取较高等级 */
  var s1 = (a.talents && a.talents[0]) ? a.talents[0] : null;
  var s1lv = s1 ? (s1.lv || 1) : 1;
  var s1id = s1 ? s1.id : a.line;
  for (var si = 0; si < (b.talents || []).length; si++){
    if (b.talents[si].id === s1id) s1lv = Math.max(s1lv, b.talents[si].lv || 1);
  }
  var slot1 = { id: s1id, lv: s1lv, who: '主', chance: 1, tier: fuseProbTier(1) };

  /* 额外天赋列表（保留原 extras 给 fuseRats 执行逐条判定） */
  var extras = [];
  var pushExtra = function(list, who, chance){
    for (var i = 0; i < (list || []).length; i++){
      var t = list[i];
      if (who === '主' && i === 0) continue;
      extras.push({ id: t.id, lv: t.lv || 1, who: who, chance: chance });
    }
  };
  pushExtra(a.talents, '主', keepMain);
  pushExtra(b.talents, '副', keepSub);

  /* 汇总展示用的「输出技能」与「天赋技能」留存概率等级（同名合并计算双保险概率） */
  var skillMap = {}, skillRows = [];
  var addSk = function(list, who, baseKeep){
    var eff = (1 - eatSkill) * baseKeep;
    for (var i = 0; i < (list || []).length; i++){
      var s = list[i];
      if (!s || !s.id) continue;
      var cur = skillMap[s.id];
      if (!cur){
        cur = { id: s.id, lv: s.lv || 1, who: who, prob: eff };
        skillMap[s.id] = cur;
        skillRows.push(cur);
      } else {
        cur.lv = Math.max(cur.lv, s.lv || 1);
        cur.who = (cur.who === who) ? who : '双';
        cur.prob = 1 - (1 - cur.prob) * (1 - eff);
      }
    }
  };
  addSk(a.skills, '主', keepMain);
  addSk(b.skills, '副', keepSub);
  for (var skI = 0; skI < skillRows.length; skI++) skillRows[skI].tier = fuseProbTier(skillRows[skI].prob);

  var talMap = {}, talentRows = [slot1];
  talMap[slot1.id] = slot1;
  var addTal = function(list, who, baseKeep){
    var eff = (1 - eatTalent) * baseKeep;
    for (var i = 0; i < (list || []).length; i++){
      var t = list[i];
      if (!t || !t.id) continue;
      if (who === '主' && i === 0) continue;
      var cur = talMap[t.id];
      if (!cur){
        cur = { id: t.id, lv: t.lv || 1, who: who, prob: eff };
        talMap[t.id] = cur;
        talentRows.push(cur);
      } else if (cur !== slot1){
        cur.lv = Math.max(cur.lv, t.lv || 1);
        cur.who = (cur.who === who) ? who : '双';
        cur.prob = 1 - (1 - cur.prob) * (1 - eff);
      }
    }
  };
  addTal(a.talents, '主', keepMain);
  addTal(b.talents, '副', keepSub);
  for (var tlI = 1; tlI < talentRows.length; tlI++) talentRows[tlI].tier = fuseProbTier(talentRows[tlI].prob);

  return {
    main: a, sub: b, slot1: slot1, extras: extras,
    skillRows: skillRows, talentRows: talentRows,
    skillsMain: (a.skills || []).slice(),
    skillsSub: (b.skills || []).slice(),
    keepMain: keepMain, keepSub: keepSub,
    eatSkill: eatSkill, eatTalent: eatTalent,
    cost: fc.cost || 30, refund: fc.refundIfNone || 3
  };
}

/* ---------- 天赋洗练（P5）：花碎片重掷某一槽的等级，可升可降 ---------- */
var REROLL_COST = 6;
var REROLL_ARM = '';        /* 两段确认：第一次点只是"上膛" */

function rerollTalent(ratIdx, slotIdx){
  var rat = SHOP.rats[ratIdx];
  if (!rat || !rat.talents || !rat.talents[slotIdx]) return null;
  if ((SHOP.shard | 0) < REROLL_COST){ sfx('invalid'); return null; }
  addShard(-REROLL_COST);
  var t = rat.talents[slotIdx];
  var from = t.lv || 1;
  var to = rollTalentGrade();
  t.lv = to;
  rebuildUnitsIfShop();
  shopSave();
  sfx(to > from ? 'pick' : 'invalid');
  return { from: from, to: to, id: t.id };
}

function fuseRats(mainIdx, subIdx){
  var pv = fusePreview(mainIdx, subIdx);
  if (!pv) return null;
  if (SHOP.coins < pv.cost){ sfx('invalid'); return null; }
  SHOP.coins -= pv.cost;

  var kept = [{ id: pv.slot1.id, lv: pv.slot1.lv }];   /* 槽1 职业天赋：免疫 */
  var lostSkills = [], lostTalents = [];

  /* 1) 技能：先判"被吃"（8%），再判继承（主 70% / 副 55%），同名合并升级 */
  function mergeSkill(t){
    for (var i = 0; i < kept.length; i++){
      if (kept[i].id === t.id){ kept[i].lv = Math.max(kept[i].lv, t.lv || 1); return; }
    }
    kept.push({ id: t.id, lv: t.lv || 1, isSkill: true });
  }
  var skAll = [];
  for (var i = 0; i < pv.skillsMain.length; i++) skAll.push({ t: pv.skillsMain[i], keep: pv.keepMain, who: '主' });
  for (var j = 0; j < pv.skillsSub.length; j++) skAll.push({ t: pv.skillsSub[j], keep: pv.keepSub, who: '副' });
  for (var k = 0; k < skAll.length; k++){
    var e = skAll[k];
    if (Math.random() < pv.eatSkill){ lostSkills.push(e.t); continue; }
    if (Math.random() < (e.keep || 0.6)) mergeSkill(e.t);
  }

  /* 2) 额外天赋：先判"被吃"（2.5%），再判继承（70%） */
  for (var m = 0; m < pv.extras.length; m++){
    var x = pv.extras[m];
    if (Math.random() < pv.eatTalent){ lostTalents.push(x); continue; }
    if (Math.random() < (x.chance || 0.6)){
      var merged = false;
      for (var n = 0; n < kept.length; n++){
        if (kept[n].id === x.id){ kept[n].lv = Math.max(kept[n].lv, x.lv || 1); merged = true; break; }
      }
      if (!merged) kept.push({ id: x.id, lv: x.lv || 1 });
    }
  }

  /* 3) 分开技能/天赋，各自按上限整理（技能不限、天赋最多 3 个槽） */
  var tal = [], sk = [];
  for (var q = 0; q < kept.length; q++) (kept[q].isSkill ? sk : tal).push(kept[q]);
  tal = tal.slice(0, 3);

  var ma = fuseResolve(mainIdx), sb = fuseResolve(subIdx);
  if (!ma || !sb) return null;
  var main = ma.rat;
  var fused = {
    line: main.line, tier: main.tier, mod: '',
    talents: tal.map(function(t){ return { id: t.id, lv: t.lv }; }),
    skills: sk.map(function(t){ return { id: t.id, lv: t.lv }; })
  };
  if (ma.src === 'box'){
    SHOP.box[ma.idx] = fused;
  } else {
    SHOP.rats[ma.idx] = fused;
  }
  if (sb.src === 'box'){
    SHOP.box.splice(sb.idx, 1);
  } else {
    SHOP.rats.splice(sb.idx, 1);
    SHOP.squad = SHOP.squad.map(function(v){
      if (v === sb.idx) return -1;
      return v > sb.idx ? v - 1 : v;
    });
  }
  if (ma.src === 'rats'){
    var nextMain = (sb.src === 'rats' && sb.idx < ma.idx) ? (ma.idx - 1) : ma.idx;
    SHOP.sel = Math.max(0, Math.min(nextMain, SHOP.rats.length - 1));
  } else {
    SHOP.sel = Math.max(0, Math.min(SHOP.sel, SHOP.rats.length - 1));
  }

  var refunded = 0;
  var gotExtra = Math.max(0, tal.length - 1) + sk.length;
  if (!gotExtra){ refunded = pv.refund; addShard(refunded); }

  /* 精确计算本次组装「已保留」与「已丢失（未继承/超槽/被吃）」的天赋与主动技能 */
  var keptTalIds = {};
  for (var ktI = 0; ktI < fused.talents.length; ktI++) keptTalIds[fused.talents[ktI].id] = true;
  var keptSkIds = {};
  for (var ksI = 0; ksI < fused.skills.length; ksI++) keptSkIds[fused.skills[ksI].id] = true;

  var missedTalents = [], seenMissT = {};
  var inTal = [pv.slot1].concat(pv.extras || []);
  for (var itI = 0; itI < inTal.length; itI++){
    var tx = inTal[itI];
    if (!tx || !tx.id || keptTalIds[tx.id] || seenMissT[tx.id]) continue;
    seenMissT[tx.id] = true;
    missedTalents.push({ id: tx.id, lv: tx.lv || 1 });
  }
  var missedSkills = [], seenMissS = {};
  var inSk = (pv.skillsMain || []).concat(pv.skillsSub || []);
  for (var isI = 0; isI < inSk.length; isI++){
    var sx = inSk[isI];
    if (!sx || !sx.id || keptSkIds[sx.id] || seenMissS[sx.id]) continue;
    seenMissS[sx.id] = true;
    missedSkills.push({ id: sx.id, lv: sx.lv || 1 });
  }

  rebuildUnitsIfShop();
  shopSave();
  sfx('pick');
  return { fused: fused, gotExtra: gotExtra, refunded: refunded, kept: kept,
           keptTalents: fused.talents.slice(), keptSkills: fused.skills.slice(),
           missedTalents: missedTalents, missedSkills: missedSkills,
           lostSkills: lostSkills, lostTalents: lostTalents };
}

/* 新抽到的鼠：在补给站里挂一个 NEW 角标，进过详情就清掉 */
function markFresh(idx){
  SHOP.fresh = SHOP.fresh || {};
  SHOP.fresh[idx] = performance.now();
}
function isFresh(idx){
  return !!(SHOP.fresh && SHOP.fresh[idx]);
}
function clearFresh(idx){
  if (SHOP.fresh) delete SHOP.fresh[idx];
}

function decompRat(idx){
  var rat = SHOP.rats[idx];
  if (!rat) return 0;
  if (SHOP.squad.indexOf(idx) >= 0) return -1;     /* 场上的不能拆 */
  if (SHOP.rats.length <= 1) return -1;            /* 至少留一只 */
  var gain = shardValueOf(rat);
  SHOP.rats.splice(idx, 1);
  SHOP.squad = SHOP.squad.map(function(v){ return v === idx ? -1 : (v > idx ? v - 1 : v); });
  SHOP.sel = Math.max(0, Math.min(SHOP.sel, SHOP.rats.length - 1));
  addShard(gain);
  rebuildUnitsIfShop();
  shopSave();
  sfx('pick');
  return gain;
}

var SHOP_KEY = 'hamsterSnackFactory.shop.v2';
var SHOP_KEY_V1 = 'hamsterSnackFactory.shop.v1';
var SQUAD_SLOTS = function(){ return Math.max(1, CFG.slots || 5); };

var DAILY_COIN_CAP = 600;
function todayKey(){
  var d = new Date();
  var m = d.getMonth() + 1, day = d.getDate();
  return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

var SHOP = {
  coins: 0,
  level: 1,
  best: 1,
  rats: [
    { line: 'tank', tier: 2, mod: '' },
    { line: 'shot', tier: 2, mod: '' }
  ],
  squad: [0, 1, -1, -1, -1],
  sel: 0,
  codex: false,
  offers: [],
  refreshLeft: 2, refreshUsed: 0, winRefreshProg: 0, dailyFirstRestockDate: '',
  earned: 0,
  dailyDate: todayKey(),
  dailyCoins: 0,
  lastResult: null,
  _settled: false,
  tutDone: { step1: false, step2: false, step3: false, combo: false, gacha: false },
  unlockMsg: null
};

function syncDailyCoins(){
  var tk = todayKey();
  if (SHOP.dailyDate !== tk){
    SHOP.dailyDate = tk;
    SHOP.dailyCoins = 0;
  }
  SHOP.dailyCoins = Math.max(0, SHOP.dailyCoins | 0);
  return SHOP.dailyCoins;
}

/* 编队工具：-1 = 空位；同一条线最多 compose.maxSameLine 只 */
function squadSlots(){ return SQUAD_SLOTS(); }
function squadOnCount(){
  var n = 0;
  for (var i = 0; i < SHOP.squad.length; i++) if (SHOP.squad[i] >= 0 && SHOP.rats[SHOP.squad[i]]) n++;
  return n;
}
function squadLineCount(line){
  var n = 0;
  for (var i = 0; i < SHOP.squad.length; i++){
    var r = SHOP.rats[SHOP.squad[i]];
    if (r && (r.line || 'none') === line) n++;
  }
  return n;
}
/* 队伍上限（仓鼠存栏数）：默认 12，抽卡满员才折碎片 */
/* ---------- 仓鼠盒：仓鼠栏（可上场，12）满了就往盒子里放 ---------- */
function boxCap(){
  var v = (RULES && RULES.boxCap);
  return (typeof v === 'number' && v > 0) ? Math.round(v) : 60;
}
function boxList(){
  if (!SHOP.box) SHOP.box = [];
  return SHOP.box;
}
function boxAdd(rat){
  var box = boxList();
  if (box.length >= boxCap()) return -1;
  box.push(rat);
  shopSave();
  return box.length - 1;
}
/* 取出到仓鼠栏；栏满则返回 false */
function boxTake(idx){
  var box = boxList();
  var rat = box[idx];
  if (!rat) return false;
  if (SHOP.rats.length >= rosterCap()) return false;
  box.splice(idx, 1);
  SHOP.rats.push(rat);
  SHOP.sel = SHOP.rats.length - 1;
  markFresh(SHOP.sel);
  rebuildUnitsIfShop();
  shopSave();
  sfx('pick');
  return true;
}
function boxDecomp(idx){
  var box = boxList();
  var rat = box[idx];
  if (!rat) return 0;
  var gain = shardValueOf(rat);
  box.splice(idx, 1);
  addShard(gain);
  shopSave();
  sfx('pick');
  return gain;
}

function rosterCap(){
  var v = (RULES && RULES.rosterCap);
  return (typeof v === 'number' && v >= 6) ? Math.round(v) : 12;
}

/* 同线最多几只上场：白板（none）没有职业线，所以不占这条限制 */
function maxSameLine(line){
  if (line === 'none') return fieldCap();
  var c = (RULES.rpg || {}).compose || {};
  return Math.max(1, c.maxSameLine || 2);
}
function squadIndexOf(idx){
  for (var i = 0; i < SHOP.squad.length; i++) if (SHOP.squad[i] === idx) return i;
  return -1;
}
function squadFirstEmpty(){
  squadNormalize();
  var cap = Math.min(SHOP.squad.length, typeof fieldCap === 'function' ? fieldCap() : SHOP.squad.length);
  for (var i = 0; i < cap; i++) if (!(SHOP.squad[i] >= 0)) return i;
  return -1;
}
function squadNormalize(){
  var slots = squadSlots(), out = [];
  for (var i = 0; i < slots; i++){
    var v = SHOP.squad[i];
    out.push((typeof v === 'number' && v >= 0 && v < SHOP.rats.length) ? v : -1);
  }
  SHOP.squad = out;
}

/* v2 → v3：配件下线（每个折 2 碎片），天赋槽1 补齐 */
function migrateRats(rats){
  var gained = 0;
  var cfg = (RULES && RULES.shard) || {};
  var per = cfg.legacyMod || 2;
  for (var i = 0; i < (rats || []).length; i++){
    var r = rats[i];
    if (!r) continue;
    if (r.mod){
      gained += per;
      r.mod = '';
    }
    if (typeof ensureTalentSlot1 === 'function') ensureTalentSlot1(r);
  }
  if (gained) addShard(gained);
  return gained;
}

/* ---------- 可转职闪烁提醒状态：进过该鼠详情页（无论用不用）即清除闪烁 ---------- */
function ratUsableGearSig(rat){
  if (!rat) return '';
  var g = SHOP.gears || {};
  var curT = rat.tier || 1, curL = rat.line || 'none';
  var hits = [];
  for (var k in g){
    var n = g[k] | 0;
    if (n <= 0) continue;
    var p = k.split('-'), gl = p[0], gt = parseInt(p[1], 10);
    if (gt !== curT + 1) continue;
    if (curL !== 'none' && curL !== gl) continue;
    hits.push(k + ':' + n);
  }
  hits.sort();
  return hits.join(',');
}
function ratHasUnseenGear(idx){
  var r = SHOP.rats && SHOP.rats[idx];
  var sig = ratUsableGearSig(r);
  if (!sig) return false;
  return !SHOP.seenGearSig || SHOP.seenGearSig[idx] !== sig;
}
function markRatGearSeen(idx){
  var r = SHOP.rats && SHOP.rats[idx];
  if (!r) return;
  SHOP.seenGearSig = SHOP.seenGearSig || {};
  SHOP.seenGearSig[idx] = ratUsableGearSig(r);
  shopSave();
}

function shopSave(){
  try {
    syncDailyCoins();
    localStorage.setItem(SHOP_KEY, JSON.stringify({
      version: 3,
      coins: SHOP.coins, level: SHOP.level, best: SHOP.best,
      dailyDate: SHOP.dailyDate, dailyCoins: SHOP.dailyCoins | 0,
      rats: SHOP.rats, squad: SHOP.squad, box: SHOP.box || [], gears: SHOP.gears || {}, books: SHOP.books || {},
      offers: SHOP.offers || [], refreshLeft: SHOP.refreshLeft | 0, refreshUsed: SHOP.refreshUsed | 0, winRefreshProg: SHOP.winRefreshProg | 0,
      dailyFirstRestockDate: SHOP.dailyFirstRestockDate || '',
      shard: SHOP.shard | 0, gachaPity: SHOP.gachaPity | 0, tier2Pity: SHOP.tier2Pity | 0,
      nextBuff: SHOP.nextBuff || null,
      seenGearSig: SHOP.seenGearSig || {},
      tutDone: SHOP.tutDone || { step1: false, step2: false, step3: false, combo: false, gacha: false }
    }));
  } catch (e) {}
}

/* 微信小游戏切后台 / 网页切出时自动落盘存档，防系统回收丢进度 */
try {
  if (typeof wx !== 'undefined' && wx && typeof wx.onHide === 'function'){
    wx.onHide(function(){ shopSave(); });
  }
  if (typeof window !== 'undefined' && window.addEventListener){
    window.addEventListener('pagehide', function(){ shopSave(); });
  }
} catch (e) {}

function sanitizeSavedRat(r){
  var line = r && r.line;
  if (LINE_MIGRATE[line]) line = LINE_MIGRATE[line];   /* 老五线 → 新五线 */
  var out = {
    line: line || 'none',
    tier: Math.min(4, Math.max(1, (r && r.tier) || 1)),
    mod: (r && r.mod) || ''
  };
  if (r && Array.isArray(r.talents)){
    out.talents = r.talents.filter(function(t){ return t && t.id; })
      .map(function(t){ return { id: t.id, lv: Math.min(3, Math.max(1, (t.lv | 0) || 1)) }; });
  }
  if (r && Array.isArray(r.skills)){
    out.skills = r.skills.filter(function(s){ return s && s.id; })
      .map(function(s){ return { id: s.id, lv: Math.min(3, Math.max(1, (s.lv | 0) || 1)) }; });
  }
  return out;
}

function shopLoad(){
  try {
    var raw = localStorage.getItem(SHOP_KEY);
    if (!raw) raw = localStorage.getItem(SHOP_KEY_V1);   // v1 → v2 迁移（squad 只有 2 位、没有 version）
    if (!raw) return;
    var o = JSON.parse(raw);
    if (!o || typeof o !== 'object') return;
    if (typeof o.coins === 'number') SHOP.coins = Math.max(0, o.coins);
    if (typeof o.level === 'number') SHOP.level = Math.max(1, o.level);
    if (typeof o.best === 'number') SHOP.best = Math.max(1, o.best);
    if (typeof o.dailyDate === 'string' && o.dailyDate) SHOP.dailyDate = o.dailyDate;
    if (typeof o.dailyCoins === 'number') SHOP.dailyCoins = Math.max(0, o.dailyCoins | 0);
    if (Array.isArray(o.rats) && o.rats.length){
      SHOP.rats = o.rats.map(sanitizeSavedRat);
    }
    if (Array.isArray(o.box)){
      SHOP.box = o.box.filter(Boolean).map(sanitizeSavedRat);
    }
    if (o.gears && typeof o.gears === 'object'){
      SHOP.gears = o.gears;
    }
    if (o.books && typeof o.books === 'object'){
      SHOP.books = o.books;
    }
    if (Array.isArray(o.offers) && o.offers.length){
      SHOP.offers = o.offers;
    }
    if (typeof o.refreshLeft === 'number') SHOP.refreshLeft = Math.max(0, Math.min(2, o.refreshLeft | 0));
    if (typeof o.refreshUsed === 'number') SHOP.refreshUsed = Math.max(0, o.refreshUsed | 0);
    if (typeof o.winRefreshProg === 'number') SHOP.winRefreshProg = Math.max(0, o.winRefreshProg | 0);
    if (typeof o.dailyFirstRestockDate === 'string') SHOP.dailyFirstRestockDate = o.dailyFirstRestockDate;
    if (typeof o.tier2Pity === 'number') SHOP.tier2Pity = Math.max(0, o.tier2Pity | 0);
    if (typeof o.nextBuff === 'string' && o.nextBuff) SHOP.nextBuff = o.nextBuff;
    if (o.seenGearSig && typeof o.seenGearSig === 'object') SHOP.seenGearSig = o.seenGearSig;
    if (o.tutDone && typeof o.tutDone === 'object'){
      SHOP.tutDone = { step1: !!o.tutDone.step1, step2: !!o.tutDone.step2, step3: !!o.tutDone.step3, combo: !!o.tutDone.combo, gacha: !!o.tutDone.gacha };
    }
    if (Array.isArray(o.squad)) SHOP.squad = o.squad.slice();
    squadNormalize();
    if (!squadOnCount()){ SHOP.squad[0] = 0; }
    if (SHOP.sel >= SHOP.rats.length) SHOP.sel = 0;
  } catch (e) {}
  SHOP.box = Array.isArray(SHOP.box) ? SHOP.box : [];
  SHOP.gears = (SHOP.gears && typeof SHOP.gears === 'object') ? SHOP.gears : {};
  shardLoad();
  if (SHOP.rats && SHOP.rats.length) migrateRats(SHOP.rats);
  if (SHOP.box && SHOP.box.length) migrateRats(SHOP.box);
}

shopLoad();

function ratId(rat){ return VARIANT[(rat.line || 'none') + '-' + (rat.tier || 1)] || 'worker'; }

function ratLabel(rat){
  var id = ratId(rat);
  return (ROSTER[id] && ROSTER[id].name) || '工鼠';
}

function ratLineLabel(rat){
  if (!rat) return '';
  var tier = rat.tier || 1;
  if (!rat.line || rat.line === 'none') return '工鼠 · 1阶';
  return (LINE_NAME[rat.line] || rat.line) + ' · ' + (TIER_LABEL[tier] || '');
}

/* ---------- 4. 用编队生成我方单位（覆盖 RPG 层的 buildSquad） ---------- */
var _shopBuildSquad = buildSquad;
buildSquad = function(){
  R.units = [];
  var slots = CFG.slots || 5;
  var cap = fieldCap();
  /* 循序渐进解锁上场位：1关2只 → 2~3关3只 → 4~5关4只 → 6关起5只满编 */
  for (var s = 0; s < slots; s++){
    if (s >= cap){ R.units.push(null); continue; }
    var idx = SHOP.squad[s];
    var rat = (typeof idx === 'number' && idx >= 0) ? SHOP.rats[idx] : null;
    if (!rat){ R.units.push(null); continue; }
    var u = makeUnit(ratId(rat), s);
    u.ratIndex = idx;
    ensureTalentSlot1(rat);
    u.talents = (rat.talents || []).slice();
    u.skills = (rat.skills || []).map(function(t){ return { id: t.id, lv: t.lv || 1, readyAt: 0 }; });
    u.rat = rat;
    applyMod(u, rat.mod);
    R.units.push(u);
  }
  for (var j = 0; j < R.units.length; j++) if (R.units[j]) R.units[j].slot = j;
};

/* 循序渐进上场上限（按历史最高解锁关卡永久生效，重刷低关不会回退）：
   第1关 2 只 → 解锁第2关起 3 只 → 解锁第4关起 4 只 → 解锁第6关起 5 只 */
function fieldCap(){
  var maxS = CFG.slots || 5;
  var curLv = (SHOP && SHOP.level) || 1;
  var bestLv = (SHOP && SHOP.best) || 1;
  var lv = Math.max(bestLv, curLv);
  if (typeof S !== 'undefined' && S && S.phase === 'shop'){
    var isPrepCur = !!SHOP.fromTitle || SHOP.advance === false;
    if (!isPrepCur) lv = Math.max(lv, curLv + 1);
  }
  var cap = lv <= 1 ? 2 : (lv <= 3 ? 3 : (lv <= 6 ? 4 : maxS));
  return Math.min(maxS, cap);
}

/* 配件在"造单位"的时候一次性烤进数值，避免战斗中反复换算 */
function applyMod(u, modId){
  /* P1：配件不再出售，但老存档里残留的 mod 仍然按原规则生效（避免读档后手感突变） */
  var m = MODS[modId];
  if (!u || !m) return;
  u.modId = modId;
  if (m.dmgMul){
    u.baseDmg = Math.round(u.baseDmg * m.dmgMul);
    if (u.act && u.act.dmg){
      u.act = { kind: u.act.kind, dmg: Math.round(u.act.dmg * m.dmgMul), pierce: u.act.pierce, armor: u.act.armor };
    }
  }
  if (m.atkMul) u.atkMs = Math.max(400, Math.round(u.atkMs * m.atkMul));
  if (m.needMinus && u.need) u.need = Math.max(2, u.need - m.needMinus);
  if (m.basePlus) u.baseDmg = (u.baseDmg || 0) + m.basePlus;
  if (m.defMul) u.defMul = m.defMul;
}

var _shopApplyUnitDamage = applyUnitDamage;
applyUnitDamage = function(u, dmg, pierce, kind){
  if (u && u.defMul) dmg = Math.max(1, Math.round(dmg * u.defMul));
  return _shopApplyUnitDamage(u, dmg, pierce, kind);
};

/* ---------- 5. 关卡递增：改为读关卡表（applyLevelCfg）的修饰符，别再按关数硬乘 ----------
   原来这里按 (1 + 0.18 × 关数) 放大，会和关卡表里的 hpMul 叠加两次；现在数值全部由
   levelCfgFor() 统一给出，这个包装只保留占位，方便以后加"某些关卡特殊敌人"的逻辑。 */


/* ---------- 6. 货架：三个固定类目（转职 / 属性 / 招募） ---------- */
var SHOP_SECTIONS = [
  { key: 'gear', label: '转职（工种证）' },
  { key: 'rat', label: '招募（工鼠）' }
];

/* 解锁池：证按关卡开放，别让第 1 关就刷到仓管专精证 */
function unlockedLines(lvl){
  /* 五条线全开：职业本身没有门槛，门槛放在"阶"上（见 maxTierFor）。
     留这个函数是为了以后做"章节解锁某条线"。 */
  return ['tank', 'blade', 'shot', 'hex', 'care'];
}
function allowTier3(lvl){ return lvl >= TIER_UNLOCK[3]; }

function rollOffers(){
  var lvl = SHOP.level || 1;
  var lines = unlockedLines(lvl);
  var maxTier = maxTierFor(lvl);
  var cand = [];
  for (var i = 0; i < lines.length; i++){
    for (var t = 2; t <= maxTier; t++){
      cand.push({ kind: 'gear', line: lines[i], tier: t, price: TIER_PRICE[t] });
    }
  }

  /* 保底：优先给"选中鼠现在就能用的下一阶证"，但别刷成固定一张
     —— 60% 出同线下一阶，40% 出别的可用证（换线也是合法养成路线）。
     四阶之后"下一阶"就是 +1，不会一次跳两级。 */
  var rat = SHOP.rats[SHOP.sel] || SHOP.rats[0] || null;
  var myTier = rat ? (rat.tier || 1) : 1;
  var nextTier = Math.min(4, myTier + 1);
  var sameLineNext = cand.filter(function(c){
    return rat && c.tier === nextTier && rat.line === c.line;
  });
  var sameTierAny = cand.filter(function(c){
    return !rat || rat.line !== c.line || (rat.tier || 1) !== c.tier - 1;
  });
  var pool;
  if (sameLineNext.length && Math.random() < 0.6) pool = sameLineNext;
  else if (sameTierAny.length) pool = sameTierAny;
  else pool = cand;
  var g = pool[Math.floor(Math.random() * pool.length)];

  /* 五件：两张证（一张推荐、一张随机）+ 小碎片包 + 技能书 + 仓鼠 */
  var g2 = cand[Math.floor(Math.random() * cand.length)] || g;
  var isTut1 = (SHOP.level === 1 && SHOP.advance !== false && SHOP.tutDone && !SHOP.tutDone.step1);
  var isTut2 = (SHOP.level === 2 && SHOP.advance !== false && SHOP.tutDone && !SHOP.tutDone.step2);
  SHOP.offers = [
    { kind: 'gear', line: g.line, tier: g.tier, price: g.price, sold: false },
    { kind: 'gear', line: g2.line, tier: g2.tier, price: g2.price, sold: false },
    { kind: 'shard', amount: 2, price: 10, sold: false },
    (function(){
      var pr = (RULES && RULES.skillBooks) || {};
      var lines = Object.keys(pr);
      var ln = lines[Math.floor(Math.random() * lines.length)] || 'blade';
      /* 第2课新手引导：确保技能书匹配当前选中的仓鼠职业且价格亲民 */
      if (isTut2 && rat && rat.line && pr[rat.line] && pr[rat.line].length){
        ln = rat.line;
      }
      var pool = pr[ln] || ['chongya'];
      var sid = pool[Math.floor(Math.random() * pool.length)];
      var bp = isTut2 ? 20 : ((RULES.bookPrice | 0) || 45);
      return { kind: 'book', line: ln, skill: sid, price: bp, sold: false };
    })(),
    { kind: 'rat', price: isTut1 ? 20 : 35, sold: false }
  ];
}

function offerTitle(o){
  if (o.kind === 'gear') return (LINE_NAME[o.line] || '') + (TIER_LABEL[o.tier] || '') + '转职证';
  if (o.kind === 'shard') return '碎片包 ×' + (o.amount || 2);
  if (o.kind === 'book') return '《' + skillName(o.skill) + '》技能书';
  return '新工鼠';
}

function offerDesc(o){
  if (o.kind === 'gear'){
    var id = VARIANT[o.line + '-' + o.tier];
    var nm = (ROSTER[id] && ROSTER[id].name) || '';
    if (o.tier >= 3) return '升到四级前必须逐阶转（' + nm + '）';
    return '转职为 ' + nm;
  }
  if (o.kind === 'shard') return '分解仓鼠或购买得到的碎片，攒着能换抽卡';
  if (o.kind === 'book') return (LINE_NAME[o.line] || '') + '专属 · 只能给本职业学';
  return '基础工鼠，可再用转职证转职';
}

/* ---------- 7. 结算与进店（关卡递增 + BOSS 赏金 + 每日上限 + 完整结算界面） ---------- */
function levelRewardPreview(lv){
  lv = Math.max(1, lv | 0);
  var isBoss = (lv % 3 === 0);
  var base = 16;
  var lvBonus = (lv - 1) * 4;
  var bossBonus = isBoss ? (20 + Math.floor((lv - 1) / 3) * 8) : 0;
  var squadCnt = Math.max(1, (typeof squadOnCount === 'function' ? squadOnCount() : 2));
  var minWin = base + lvBonus + bossBonus + 5;
  var maxWin = base + lvBonus + bossBonus + squadCnt * 5 + 8;
  return { isBoss: isBoss, base: base, lvBonus: lvBonus, bossBonus: bossBonus, minWin: minWin, maxWin: maxWin };
}

function applyDailyCoinCap(rawCoins){
  syncDailyCoins();
  rawCoins = Math.max(0, rawCoins | 0);
  var left = Math.max(0, DAILY_COIN_CAP - SHOP.dailyCoins);
  var actual = Math.min(rawCoins, left);
  var capped = Math.max(0, rawCoins - actual);
  SHOP.dailyCoins += actual;
  SHOP.earned = actual;
  SHOP.coins += actual;
  return { raw: rawCoins, actual: actual, capped: capped, dailyCoins: SHOP.dailyCoins, dailyCap: DAILY_COIN_CAP };
}

function settleBattleResult(win){
  if (SHOP._settled && SHOP.lastResult) return SHOP.lastResult;
  SHOP._settled = true;
  var lv = Math.max(1, (SHOP.level || (typeof S !== 'undefined' && S.level) || 1) | 0);
  var prev = levelRewardPreview(lv);
  var lvTable = (RULES && RULES.rpg && RULES.rpg.levels) || [];
  var cfg = lvTable[(lv - 1) % Math.max(1, lvTable.length)] || {};
  var stageName = cfg.name || (typeof CHAPTER !== 'undefined' && CHAPTER && CHAPTER.name) || ('第' + lv + '关');
  var code = (typeof stageCodeOf === 'function') ? stageCodeOf(lv) : ('第' + lv + '关');
  var aliveCnt = (typeof aliveUnits === 'function') ? aliveUnits().length : 0;
  var totalUnits = (typeof R !== 'undefined' && R && Array.isArray(R.units)) ? R.units.filter(Boolean).length : Math.max(1, aliveCnt);
  var waveTotal = (typeof R !== 'undefined' && R && R.waveTotal) ? R.waveTotal : 1;
  var waveDone = Math.min(waveTotal, ((typeof R !== 'undefined' && R ? (R.wave | 0) : 0) + (win ? 1 : 0)));
  var kills = (typeof R !== 'undefined' && R) ? (R.kills | 0) : 0;
  var dmgDealt = (typeof R !== 'undefined' && R) ? Math.round(R.dmgDealt || 0) : 0;

  var items = [];
  var raw = 0;
  var unlockMsg = null;

  if (win){
    var ocBonus = (typeof R !== 'undefined' && R && R.overclockBonus) ? (R.overclockBonus | 0) : 0;
    if (typeof R !== 'undefined' && R) R.overclockBonus = 0;
    var survBonus = aliveCnt * 5;
    var armorBonus = (typeof R !== 'undefined' && R && R.armorMax > 0 && R.armor >= R.armorMax * 0.8) ? 8 : 0;
    items.push({ label: '基础通关奖励', val: prev.base });
    if (prev.lvBonus > 0) items.push({ label: '关卡难度加成 (第' + lv + '关)', val: prev.lvBonus });
    if (prev.bossBonus > 0) items.push({ label: 'BOSS 额外赏金', val: prev.bossBonus, gold: true });
    if (survBonus > 0) items.push({ label: '存活仓鼠 (' + aliveCnt + '只×5)', val: survBonus });
    if (armorBonus > 0) items.push({ label: '高护甲评价 (≥80%)', val: armorBonus });
    if (ocBonus > 0) items.push({ label: '超频 / 押注加成', val: ocBonus, gold: true });
    for (var i = 0; i < items.length; i++) raw += items[i].val;
    if (lv === 1 && (SHOP.best || 1) <= 1){
      unlockMsg = '上场仓鼠已增加到 3 只！';
      SHOP.pendingSlotUnlock = { cap: 3, prevCap: 2 };
    } else if (lv === 3 && (SHOP.best || 1) <= 3){
      unlockMsg = '上场仓鼠已增加到 4 只！';
      SHOP.pendingSlotUnlock = { cap: 4, prevCap: 3 };
    } else if (lv === 6 && (SHOP.best || 1) <= 6){
      unlockMsg = '上场仓鼠已增加到 5 只（满编）！';
      SHOP.pendingSlotUnlock = { cap: 5, prevCap: 4 };
    }
    SHOP.best = Math.max(SHOP.best || 1, lv + 1);
  } else {
    var baseLose = 6;
    var lvLose = Math.min(24, (lv - 1) * 2);
    var killLose = kills * 2;
    var waveLose = Math.max(1, waveDone) * 3;
    items.push({ label: '战败保底补贴', val: baseLose });
    if (lvLose > 0) items.push({ label: '关卡难度补贴', val: lvLose });
    if (killLose > 0) items.push({ label: '击退敌鼠 (' + kills + '只×2)', val: killLose });
    if (waveLose > 0) items.push({ label: '坚持波次 (' + Math.max(1, waveDone) + '波×3)', val: waveLose });
    for (var j = 0; j < items.length; j++) raw += items[j].val;
  }

  var cap = applyDailyCoinCap(raw);
  SHOP.lastResult = {
    win: !!win,
    level: lv,
    stageCode: code,
    stageName: stageName,
    isBoss: prev.isBoss,
    waveDone: waveDone,
    waveTotal: waveTotal,
    kills: kills,
    dmgDealt: dmgDealt,
    alive: aliveCnt,
    totalUnits: totalUnits,
    items: items,
    rawCoins: cap.raw,
    earnedCoins: cap.actual,
    cappedCoins: cap.capped,
    dailyCoins: cap.dailyCoins,
    dailyCap: cap.dailyCap,
    unlockMsg: unlockMsg
  };
  shopSave();
  return SHOP.lastResult;
}

var _shopCheckEnd = checkBattleEnd;
checkBattleEnd = function(){
  var was = S.phase;
  _shopCheckEnd.apply(null, arguments);
  if (S.phase === 'win' && was !== 'win') onLevelWin();
};

if (typeof loseTeam === 'function'){
  var _shopLoseTeam = loseTeam;
  loseTeam = function(){
    var was = S.phase;
    _shopLoseTeam.apply(null, arguments);
    if (S.phase === 'lose' && was !== 'lose') onLevelLose();
  };
}

function onLevelWin(){
  return settleBattleResult(true);
}

/* 失败也进补给站，而且给保底收入——否则卡关 = 没钱 = 永远打不过的死循环 */
function onLevelLose(){
  return settleBattleResult(false);
}

/* ---------- 7b. 战后结算界面（覆盖原版极简 drawEnd，每关必展示详细战绩与金币明细） ---------- */
drawEnd = function(){
  var win = S.phase === 'win';
  var res = SHOP.lastResult;
  if (!res || res.win !== win){
    res = settleBattleResult(win);
  }
  syncDailyCoins();

  ctx.save();
  ctx.fillStyle = 'rgba(10,7,20,0.78)';
  ctx.fillRect(0, 0, W, H);

  var w = Math.min(344, W - 26);
  var items = res.items || [];
  var rowH = 19;
  var headH = 60;
  var statsH = 44;
  var listH = items.length * rowH + 42; /* 明细 + 合计行 */
  var capH = 34;
  var unlockH = res.unlockMsg ? 28 : 0;
  var btnH = 42;
  var h = headH + 10 + statsH + 10 + listH + 10 + capH + (unlockH ? unlockH + 8 : 0) + 14 + btnH + 18;
  h = Math.min(h, Math.round(H * 0.92));

  var x = Math.round((W - w) / 2);
  var y = Math.round((H - h) / 2);
  var accent = win ? '#ffd166' : '#f27979';

  /* 结算主卡片 */
  rr(x, y, w, h, 14);
  ctx.fillStyle = '#1b1429';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = win ? 'rgba(255,209,102,0.85)' : 'rgba(242,121,121,0.78)';
  ctx.stroke();

  /* 顶部横幅背景 */
  rr(x + 2, y + 2, w - 4, headH - 2, 12);
  ctx.fillStyle = win ? 'rgba(255,209,102,0.14)' : 'rgba(242,121,121,0.14)';
  ctx.fill();

  txt(win ? '★ 关卡通过！' : '防线失守', W / 2, y + 28, Math.round(Math.min(22, W * 0.056)), accent, 'center', true);
  var subStr = res.stageCode + ' · ' + res.stageName;
  txt(subStr, W / 2 - (res.isBoss ? 22 : 0), y + 48, 11.5, '#dcd3f0', 'center', true);
  if (res.isBoss){
    var btx = Math.round(W / 2 + Math.min(w * 0.34, subStr.length * 5.2 + 8));
    rr(btx, y + 36, 40, 16, 4);
    ctx.fillStyle = '#d94854';
    ctx.fill();
    txt('BOSS', btx + 20, y + 47.5, 9, '#fff5e0', 'center', true);
  }

  /* 4 格紧凑战绩条 */
  var sy = y + headH + 10;
  var padIn = 14;
  var iw = w - padIn * 2;
  var stats = [
    ['波次', res.waveDone + '/' + res.waveTotal],
    ['击退', res.kills + '只'],
    ['伤害', String(res.dmgDealt)],
    ['存活', res.alive + '/' + res.totalUnits]
  ];
  var cw = Math.floor((iw - 12) / 4);
  for (var si = 0; si < 4; si++){
    var cx = x + padIn + si * (cw + 4);
    rr(cx, sy, cw, statsH, 7);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.stroke();
    txt(stats[si][0], cx + cw / 2, sy + 16, 9, '#9f94ba', 'center');
    txt(stats[si][1], cx + cw / 2, sy + 34, 11.5, '#f5effd', 'center', true);
  }

  /* 金币结算明细面板 */
  var ly = sy + statsH + 10;
  rr(x + padIn, ly, iw, listH, 9);
  ctx.fillStyle = 'rgba(12,8,22,0.72)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(232,172,80,0.28)';
  ctx.stroke();

  var ry = ly + 18;
  for (var ri = 0; ri < items.length; ri++){
    var it = items[ri];
    txt(it.label, x + padIn + 10, ry, 10.5, it.gold ? '#ffd98a' : '#cfc5e8', 'left', !!it.gold);
    txt('+' + it.val, x + padIn + iw - 10, ry, 11, it.gold ? '#ffd166' : '#f2e8ff', 'right', true);
    ry += rowH;
  }

  /* 分隔线 + 合计入账 */
  var divY = ly + items.length * rowH + 6;
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(x + padIn + 10, divY, iw - 20, 1);

  var totY = divY + 23;
  txt(win ? '本关入账' : '保底入账', x + padIn + 10, totY, 12, '#fff3d6', 'left', true);
  var earnStr = '+' + res.earnedCoins + ' 金币';
  txt(earnStr, x + padIn + iw - 10, totY, 14, res.earnedCoins > 0 ? '#ffd166' : '#f29979', 'right', true);
  if (res.cappedCoins > 0){
    txt('已达今日上限（溢出 -' + res.cappedCoins + '）', x + padIn + iw - 10, totY + 12, 8.5, '#f29979', 'right');
  }

  /* 今日关卡金币上限进度条 */
  var cy = ly + listH + 10;
  var curDaily = SHOP.dailyCoins | 0;
  var dailyCap = res.dailyCap || DAILY_COIN_CAP;
  var pct = Math.max(0, Math.min(1, curDaily / Math.max(1, dailyCap)));
  var isFull = curDaily >= dailyCap;

  rr(x + padIn, cy, iw, capH, 7);
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fill();
  txt('今日关卡金币  ' + curDaily + ' / ' + dailyCap, x + padIn + 10, cy + 14, 9.5, isFull ? '#f29979' : '#d6cceb', 'left', true);
  txt(isFull ? '今日已满 · 明日重置' : ('还可获 ' + (dailyCap - curDaily)), x + padIn + iw - 10, cy + 14, 9, isFull ? '#f29979' : '#8be0a8', 'right', true);

  var barX = x + padIn + 10, barY = cy + 21, barW = iw - 20, barH = 6;
  rr(barX, barY, barW, barH, 3);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fill();
  if (pct > 0){
    rr(barX, barY, Math.max(6, Math.round(barW * pct)), barH, 3);
    ctx.fillStyle = isFull ? '#e87d5b' : '#ffd166';
    ctx.fill();
  }

  /* 里程碑解锁提示 */
  if (res.unlockMsg){
    var uy = cy + capH + 8;
    rr(x + padIn, uy, iw, unlockH, 7);
    ctx.fillStyle = 'rgba(139,224,168,0.16)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(139,224,168,0.65)';
    ctx.stroke();
    txt('★ ' + res.unlockMsg, W / 2, uy + 18, 10.5, '#a8f0c2', 'center', true);
  }

  /* 底部主按钮（复用 HIT.again，无缝衔接地图与走路动画） */
  var bw = Math.round(w * 0.68), bh = btnH;
  var bx = Math.round(W / 2 - bw / 2), byy = y + h - bh - 16;
  rr(bx, byy, bw, bh, 10);
  ctx.fillStyle = win ? '#ffd166' : '#32264a';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = win ? '#fff2b8' : '#e8ac50';
  ctx.stroke();
  txt(win ? '领取并返回地图 ▶' : '返回地图整备 ▶', bx + bw / 2, byy + bh * 0.63,
      13, win ? '#241d2e' : '#ffd98a', 'center', true);
  HIT.again = [bx, byy, bw, bh];

  ctx.restore();
};

/* ---------- 战前「工厂奇遇」二选一事件（每过 2 关触发一次，像素风弹窗） ---------- */
var FACTORY_EVENTS = [
  {
    id: 'stray_rat', tag: '奇遇 · 车间通道', title: '流浪仓鼠求助', accent: '#8be0a8',
    lines: ['一只沾满面粉的流浪仓鼠蹲在传送带旁，', '手里攥着半张皱巴巴的转职申请表。'],
    optA: {
      label: '花 20 金币收编', sub: '随机招募 1 只仓鼠加入队伍/仓鼠盒',
      cost: 20,
      run: function(){
        SHOP.coins -= 20;
        var rat = rollRat();
        var toBox = SHOP.rats.length >= rosterCap();
        if (toBox) boxAdd(rat);
        else { SHOP.rats.push(rat); SHOP.sel = SHOP.rats.length - 1; markFresh(SHOP.sel); }
        var nm = (CLASS_NAME[rat.line] || '工鼠') + ' · ' + rat.tier + '阶';
        shopSave();
        return '收编了「' + nm + '」，已放入' + (toBox ? '仓鼠盒！' : '仓鼠栏！');
      }
    },
    optB: {
      label: '送它一袋瓜子', sub: '免费 · 获得 +6 碎片',
      cost: 0,
      run: function(){
        addShard(6);
        shopSave();
        return '它感激地留下 6 枚碎片，挥手跑远了。';
      }
    }
  },
  {
    id: 'overclock', tag: '奇遇 · 配电室', title: '流水线超频', accent: '#ff944d',
    lines: ['老旧的电压表指针微微颤动，', '拉下红闸就能让整条产线进入超频状态。'],
    optA: {
      label: '拉闸超频', sub: '下关我方攻速+30% · 敌攻+20% · 过关+40金',
      cost: 0,
      run: function(){
        SHOP.nextBuff = 'overclock';
        shopSave();
        return '产线已超频！下一关过关额外奖励 +40 金币。';
      }
    },
    optB: {
      label: '稳健巡检', sub: '安全保底 · 立即获得 +10 金币',
      cost: 0,
      run: function(){
        SHOP.coins += 10;
        shopSave();
        return '检修省下一笔电费，额外入账 +10 金币！';
      }
    }
  },
  {
    id: 'inspector', tag: '奇遇 · 质检口', title: '神秘质检员', accent: '#7de0ff',
    lines: ['戴着金丝眼镜的质检鼠拿起你的饼干盒，', '似乎对仓鼠工厂的新工艺很感兴趣。'],
    optA: {
      label: '请它品尝新饼干', sub: '获得祝福 · 下关全队开局满护盾',
      cost: 0,
      run: function(){
        SHOP.nextBuff = 'fullShield';
        shopSave();
        return '质检员赞不绝口！下关全队开局获得满护盾。';
      }
    },
    optB: {
      label: '收下它的补给箱', sub: '立即获得 +12 金币 + 3 碎片',
      cost: 0,
      run: function(){
        SHOP.coins += 12;
        addShard(3);
        shopSave();
        return '打开补给箱：额外收获 +12 金币与 +3 碎片！';
      }
    }
  },
  {
    id: 'black_market', tag: '奇遇 · 工厂后巷', title: '黑市转职摊', accent: '#c7b6ff',
    lines: ['后巷的神秘仓鼠摆出一张旧工作台，', '神秘兮兮地掀开盖着蓝布的转职证盒。'],
    optA: {
      label: '花 15 金币淘转职证', sub: '随机 1 张二级转职证 + 4 碎片',
      cost: 15,
      run: function(){
        SHOP.coins -= 15;
        var ln = CLASS_LINES[Math.floor(Math.random() * CLASS_LINES.length)] || 'tank';
        gearAdd(ln, 2, 1);
        addShard(4);
        shopSave();
        return '淘到好货！获得「' + (CLASS_NAME[ln] || ln) + ' · 二级转职证」+ 4 碎片。';
      }
    },
    optB: {
      label: '礼貌路过', sub: '免费 · 顺手捡到 +8 金币',
      cost: 0,
      run: function(){
        SHOP.coins += 8;
        shopSave();
        return '顺手在路边捡到 8 枚亮晶晶的金币！';
      }
    }
  }
];

function triggerFactoryEvent(forceIdx){
  var idx = (typeof forceIdx === 'number' && forceIdx >= 0)
    ? (forceIdx % FACTORY_EVENTS.length)
    : Math.floor(Math.random() * FACTORY_EVENTS.length);
  var def = FACTORY_EVENTS[idx];
  SHOP.event = { def: def, result: null };
}
window.__openFactoryEvent = function(idx){
  if (S.phase !== 'shop') openShop(true);
  triggerFactoryEvent(typeof idx === 'number' ? idx : 0);
  return SHOP.event && SHOP.event.def ? SHOP.event.def.title : null;
};

var MAP = { selLv: 1, atRoom: '', walkFromLv: 0, walkToLv: 0, walk: null, dust: [], scrollY: 0, maxScroll: 0, autoScroll: true, drag: null };

function stageCodeOf(lv){
  lv = Math.max(1, lv | 0);
  var totalLv = (typeof MAP_CHAPTERS !== 'undefined' && MAP_CHAPTERS.length) ? (MAP_CHAPTERS.length * 3) : 24;
  if (lv <= totalLv) return Math.ceil(lv / 3) + '-' + (((lv - 1) % 3) + 1);
  return '无尽' + (lv - totalLv);
}

function mapUnlockedLv(){
  var adv = (SHOP.advance !== false && !SHOP.fromTitle) ? ((SHOP.level || 1) + 1) : (SHOP.level || 1);
  return Math.max(1, SHOP.best || 1, adv);
}

function startMapLevel(lv){
  lv = Math.max(1, Math.min(mapUnlockedLv(), lv | 0));
  SHOP.fromTitle = false;
  SHOP.unlockMsg = null;
  SHOP.level = lv;
  SHOP.advance = false;
  SHOP.page = '';
  MAP.selLv = lv;
  MAP.atRoom = '';
  MAP.walk = null;
  MAP.walkFromLv = 0;
  MAP.walkToLv = 0;
  shopSave();
  if (typeof S.rng !== 'function'){ S.seed = Date.now() & 0x7fffffff; S.rng = mulberry32(S.seed); }
  startLevel(lv);
}

function openShop(afterWin){
  if (S.phase === 'shop') return;      // 幂等：事件顺序兜底，别重复摇货架
  window.__counters.openShop++;
  var prevLv = SHOP.level || 1;
  var prevBestBefore = SHOP.best || 1;
  SHOP.advance = afterWin !== false;   // true = 赢了，开工进下一关；false = 输了，重打本关
  if (SHOP.advance) onLevelWin(); else onLevelLose();
  S.phase = 'shop';
  SHOP.sel = Math.min(SHOP.sel, SHOP.rats.length - 1);
  /* 商店进货规则：
     - 首次通关新关卡（推图成功）：当日仅限 1 次自动进货刷新，并补满 2 次手动刷新
     - 重刷老关卡胜利：累计赢 2 场才进货刷新 1 次（防刷第 1 关白嫖货架）
     - 战败：不刷新货架、不重置刷新次数（防故意送死刷商店） */
  var shouldRestock = false;
  if (SHOP.advance){
    var isFirstClear = (prevLv >= prevBestBefore);
    if (isFirstClear){
      var todayStr = todayKey();
      if (SHOP.dailyFirstRestockDate !== todayStr){
        SHOP.dailyFirstRestockDate = todayStr;
        shouldRestock = true;
        SHOP.winRefreshProg = 0;
      }
    } else {
      SHOP.winRefreshProg = (SHOP.winRefreshProg | 0) + 1;
      if (SHOP.winRefreshProg >= 2){
        SHOP.winRefreshProg = 0;
        shouldRestock = true;
      }
    }
  }
  if (!SHOP.offers || !SHOP.offers.length) shouldRestock = true;
  if (shouldRestock){
    SHOP.refreshLeft = 2;
    SHOP.refreshUsed = 0;
    rollOffers();
  }
  /* 里程碑通关首次解锁新上场位：弹出醒目祝贺弹窗，明确告知可上场仓鼠数量增加到几只 */
  SHOP.unlockMsg = null;
  SHOP.slotUnlockModal = null;
  if (SHOP.advance){
    var nextLv = prevLv + 1;
    var prevBest = SHOP.best || 1;
    SHOP.best = Math.max(prevBest, nextLv);
    var pend = SHOP.pendingSlotUnlock;
    SHOP.pendingSlotUnlock = null;
    if (pend && pend.cap){
      SHOP.slotUnlockModal = pend;
      SHOP.unlockMsg = '上场仓鼠已增加到 ' + pend.cap + ' 只！';
    } else if (prevBest < 2 && nextLv >= 2){
      SHOP.unlockMsg = '上场仓鼠已增加到 3 只！';
      SHOP.slotUnlockModal = { cap: 3, prevCap: 2 };
    } else if (prevBest < 4 && nextLv >= 4){
      SHOP.unlockMsg = '上场仓鼠已增加到 4 只！';
      SHOP.slotUnlockModal = { cap: 4, prevCap: 3 };
    } else if (prevBest < 7 && nextLv >= 7){
      SHOP.unlockMsg = '上场仓鼠已增加到 5 只（满编）！';
      SHOP.slotUnlockModal = { cap: 5, prevCap: 4 };
    }
    /* 过关后进入地图页，播放小仓鼠从刚通关节点走到下一关节点的动画 */
    SHOP.page = 'map';
    MAP.selLv = nextLv;
    MAP.atRoom = '';
    MAP.walkFromLv = prevLv;
    MAP.walkToLv = nextLv;
    MAP.walk = null;
    MAP.dust = [];
  } else {
    SHOP.page = 'map';
    MAP.selLv = prevLv;
    MAP.atRoom = '';
    MAP.walkFromLv = 0;
    MAP.walkToLv = 0;
    MAP.walk = null;
    MAP.dust = [];
  }
  /* 每过 2 关触发一次战前「工厂奇遇」二选一弹窗 */
  if (SHOP.advance && prevLv >= 2 && prevLv % 2 === 0){
    triggerFactoryEvent();
  } else {
    SHOP.event = null;
  }
  shopSave();
}

function startNextLevel(lvOpt){
  var target = (typeof lvOpt === 'number' && lvOpt >= 1) ? lvOpt : (MAP.selLv || mapUnlockedLv());
  startMapLevel(target);
}

/* 结算卡上的按钮：赢了先进商店。
   注意：同一节点上的监听按"注册顺序"跑，原版 onDown 会先一步把局面重开，
   所以真正的守卫放在 newRun 里（下面），事件顺序不再是依赖项。 */
var _shopNewRun = newRun;
window.__counters = { openShop: 0, startLevel: 0, newRun: 0, log: [] };
newRun = function(){
  window.__counters.newRun++;
  window.__counters.log.push('newRun@' + S.phase);
  if (S.phase === 'win' || S.phase === 'shop'){ openShop(true); return; }
  return _shopNewRun.apply(null, arguments);
};
window.__rawNewRun = function(){ return _shopNewRun.apply(null, arguments); };

/* ---------- 8. 商店界面 ---------- */
var HITS = [];

function shopHit(x, y, w, h, fn){
  HITS.push({ x: x, y: y, w: w, h: h, fn: fn });
}

function hitShop(pt){
  for (var i = HITS.length - 1; i >= 0; i--){
    var r = HITS[i];
    if (pt[0] >= r.x && pt[0] <= r.x + r.w && pt[1] >= r.y && pt[1] <= r.y + r.h){
      try {
        r.fn();
      } catch (e) {
        try { console.warn("shop tap failed:", e && e.message); } catch (e2) {}
        shopRecover("tap");
      }
      return true;
    }
  }
  return false;
}

var _shopDraw = draw;
/* 一层兜底：某一页画崩了就把状态拉回「队伍页」，绝不让整个渲染循环死掉 */
function shopRecover(where){
  if (window.__shopErr && window.__shopErr.where === where && performance.now() - window.__shopErr.t < 800) return;
  window.__shopErr = { where: where, t: performance.now() };
  try {
    SHOP.page = '';
    SHOP.codex = false;
    SHOP.codexPage = 0;
    SHOP.detail = -1;
    SHOP.detailTab = 0;
    SHOP.decompArm = null;
    SHOP.rats = SHOP.rats || [];
    SHOP.sel = Math.max(0, Math.min(SHOP.sel | 0, SHOP.rats.length - 1));
    if (typeof SHOP.mainTab === "undefined") SHOP.mainTab = "team";
  } catch (e) {}
  try { console.warn("shop page recovered from:", where); } catch (e) {}
}
/* ---------- 战前「工厂奇遇」像素风二选一弹窗 ---------- */
function drawFactoryEvent(){
  var ev = SHOP.event;
  if (!ev || !ev.def) return;
  var def = ev.def;
  var accent = def.accent || '#ffd466';

  /* 弹窗接管点击，防止误触底下的商店按钮 */
  HITS = [];

  ctx.save();
  ctx.fillStyle = 'rgba(12,8,22,0.74)';
  ctx.fillRect(0, 0, W, H);

  var mw = Math.min(338, W - 26);
  var mh = ev.result ? 238 : 304;
  var mx = Math.round((W - mw) / 2);
  var my = Math.round((H - mh) / 2) - 10;

  pxPanel(mx, my, mw, mh, '#241c35', accent, 1.8);

  /* 顶部像素风标签条 + 右侧当前金币 */
  var tagW = 108, tagH = 20;
  rr(mx + 14, my + 14, tagW, tagH, 5);
  ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = accent; ctx.stroke();
  txt(def.tag, mx + 14 + tagW / 2, my + 27.5, 9.5, accent, 'center', true);
  txt('金币 ' + SHOP.coins, mx + mw - 14, my + 27.5, 10, '#ffd466', 'right', true);

  /* 像素小图标 + 奇遇标题 */
  var iconBox = 44, ix = mx + 14, iy = my + 44;
  pxPanel(ix, iy, iconBox, iconBox, 'rgba(18,13,30,0.88)', 'rgba(199,182,255,0.38)', 1);
  var headImg = (typeof ratArt64 === 'function')
    ? ratArt64({ line: def.id === 'inspector' ? 'care' : (def.id === 'overclock' ? 'hex' : (def.id === 'black_market' ? 'shot' : 'none')), tier: def.id === 'stray_rat' ? 1 : 2 })
    : null;
  if (headImg){
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(headImg, ix + 4, iy + 4, iconBox - 8, iconBox - 8);
    ctx.restore();
  }
  txt(def.title, ix + iconBox + 12, iy + 18, 15, '#fff6e0', 'left', true);
  txt('工厂随机奇遇 · 请做出选择', ix + iconBox + 12, iy + 36, 9.5, '#b5acc9', 'left', false);

  /* 剧情描述底框 */
  var sy = my + 98, sh = 54;
  pxPanel(mx + 14, sy, mw - 28, sh, 'rgba(18,13,30,0.72)', 'rgba(255,255,255,0.10)', 1);
  for (var li = 0; li < def.lines.length; li++){
    txt(def.lines[li], mx + 24, sy + 22 + li * 18, 10.5, '#e8e0f5', 'left', false);
  }

  if (!ev.result){
    var opts = [def.optA, def.optB];
    var btnY0 = sy + sh + 14;
    var btnH = 58, btnGap = 10;
    for (var oi = 0; oi < opts.length; oi++){
      var op = opts[oi];
      var by = btnY0 + oi * (btnH + btnGap);
      var cost = op.cost || 0;
      var ok = SHOP.coins >= cost;
      var isPrimary = oi === 0;
      if (ok){
        pxBtn(mx + 14, by, mw - 28, btnH,
              isPrimary ? C.amber : '#392d52',
              isPrimary ? '#9c5f18' : '#1b1429',
              isPrimary ? '#ffe1a3' : 'rgba(199,182,255,0.55)', true);
      } else {
        pxBtn(mx + 14, by, mw - 28, btnH, '#2a2238', '#1a1426', '#453b59', false);
      }
      var titleCol = !ok ? '#7d7396' : (isPrimary ? '#24150e' : '#f2ecff');
      var subCol = !ok ? '#655c7a' : (isPrimary ? '#4a2b14' : '#c7b6ff');
      txt((oi === 0 ? 'A. ' : 'B. ') + op.label + (!ok ? '（金币不足）' : ''),
          mx + 26, by + 23, 12, titleCol, 'left', true);
      txt(op.sub, mx + 26, by + 41, 9.5, subCol, 'left', false);

      (function(opt, canAfford){
        shopHit(mx + 14, by, mw - 28, btnH, function(){
          if (!canAfford){ sfx('invalid'); return; }
          ev.result = opt.run();
          sfx('pick');
        });
      })(op, ok);
    }
  } else {
    /* 已做选择：展示结果与确认按钮 */
    var ry = sy + sh + 12, rh = 34;
    rr(mx + 14, ry, mw - 28, rh, 6);
    ctx.fillStyle = 'rgba(255,212,102,0.14)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = '#ffd466'; ctx.stroke();
    txt(ev.result, mx + mw / 2, ry + 21, 10.5, '#ffe89a', 'center', true);

    var cy = ry + rh + 12, ch = 36;
    pxBtn(mx + 44, cy, mw - 88, ch, C.amber, '#9c5f18', '#ffe1a3', true);
    txt('收下继续 ▶', mx + mw / 2, cy + 22, 12, '#24150e', 'center', true);
    shopHit(mx + 44, cy, mw - 88, ch, function(){
      SHOP.event = null;
      sfx('tap');
    });
  }

  ctx.restore();
}

/* ---------- 第一章循序渐进新手引导（4步分散到第1~3关通关后的准备页） ---------- */
function markTutDone(key){
  if (!SHOP.tutDone) SHOP.tutDone = { step1: false, step2: false, step3: false, combo: false, gacha: false };
  if (SHOP.tutDone[key]) return;
  SHOP.tutDone[key] = true;
  shopSave();
}

function hasAnyItemInBag(){
  if (typeof gearCountAll === 'function' && gearCountAll() > 0) return true;
  var bks = SHOP.books || {};
  for (var k in bks) if ((bks[k] | 0) > 0) return true;
  return false;
}

/* 第2课强化指引：找出真正能用背包里转职证/技能书的仓鼠（倒序优先选刚买的新工鼠） */
function step2TargetRatIdx(){
  var rats = SHOP.rats || [];
  var g = gearList();
  var b = SHOP.books || {};
  var sbRules = (RULES && RULES.skillBooks) || {};
  for (var i = rats.length - 1; i >= 0; i--){
    var r = rats[i];
    if (!r) continue;
    var curT = r.tier || 1, curL = r.line || 'none';
    for (var k in g){
      if ((g[k] | 0) <= 0) continue;
      var kp = k.split('-'), gl = kp[0], gt = parseInt(kp[1], 10);
      if (gt === curT + 1 && (curL === 'none' || curL === gl)) return i;
    }
  }
  for (var j = rats.length - 1; j >= 0; j--){
    var r2 = rats[j];
    if (!r2 || !r2.line || r2.line === 'none') continue;
    var pool = sbRules[r2.line] || [];
    var known = r2.skills || [];
    for (var p = 0; p < pool.length; p++){
      var sid = pool[p];
      if ((b[sid] | 0) <= 0) continue;
      var hasIt = false;
      for (var kk = 0; kk < known.length; kk++) if (known[kk].id === sid) hasIt = true;
      if (!hasIt) return j;
    }
  }
  return SHOP.sel || 0;
}

function activeShopTut(){
  if (S.phase !== 'shop' || SHOP.codex || SHOP.event || SHOP.comboGuide) return null;
  if (!SHOP.tutDone) SHOP.tutDone = { step1: false, step2: false, step3: false, combo: false, gacha: false };
  var isPrepCur = !!SHOP.fromTitle || SHOP.advance === false;
  var nextLv = isPrepCur ? (SHOP.level || 1) : ((SHOP.level || 1) + 1);
  if (nextLv === 2 && !SHOP.tutDone.step1){
    if (SHOP.rats.length < 3){
      return {
        key: 'step1',
        title: '指引 · 招募新仓鼠',
        msg: '去「商店」买或抽1只新鼠！',
        pulse: 'shop'
      };
    }
    return {
      key: 'step1',
      title: '指引 · 派第3只上场',
      msg: '切回「队伍」，点新仓鼠派它出战！',
      pulse: 'team'
    };
  }
  if (nextLv === 2 && SHOP.tutDone.step1 && !SHOP.tutDone.combo){
    return {
      key: 'combo',
      title: '指引 · 职业合击',
      msg: '点下方「可触发合击」查看搭配！',
      pulse: 'combo'
    };
  }
  if (nextLv === 3 && !SHOP.tutDone.step2){
    if (!hasAnyItemInBag()){
      return {
        key: 'step2',
        title: '指引 · 买强化道具',
        msg: '去「商店」买转职证或技能书！',
        pulse: 'shop'
      };
    }
    return {
      key: 'step2',
      title: '指引 · 装备道具',
      msg: '点「详情」把刚买的道具给仓鼠用！',
      pulse: 'detail'
    };
  }
  if (((nextLv === 3 && SHOP.tutDone.step2) || (nextLv === 4 && SHOP.tutDone.step3)) && !SHOP.tutDone.gacha){
    if (SHOP.page !== 'gacha'){
      return {
        key: 'gacha',
        title: '指引 · 抽卡入口',
        msg: '「商店 → 去抽奖」可抽仓鼠与道具！',
        pulse: 'shop'
      };
    }
    if (GACHA_TAB !== 'item'){
      return {
        key: 'gacha',
        title: '指引 · 仓鼠池',
        msg: '这里抽高阶仓鼠 · 点「道具池」看看！',
        pulse: 'gachaItem'
      };
    }
    return {
      key: 'gacha',
      title: '指引 · 道具池',
      msg: '这里抽转职证/碎片，按需抽即可！',
      pulse: '',
      doneBtn: true
    };
  }
  if (nextLv === 4 && !SHOP.tutDone.step3){
    return {
      key: 'step3',
      title: '指引 · 组装合体',
      msg: '去「组装」把2只鼠合体继承技能！',
      pulse: 'fuse'
    };
  }
  return null;
}

var TUT_TARGET = null;
function setTutTarget(x, y, w, h, label){
  if (!TUT_TARGET) TUT_TARGET = { x: x, y: y, w: w, h: h, label: label || '点这里' };
}

function drawTutPulse(x, y, w, h){
  var pulse = 0.55 + 0.45 * Math.sin(performance.now() * 0.009);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,214,102,' + pulse.toFixed(2) + ')';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(Math.round(x) - 2, Math.round(y) - 2, Math.round(w) + 4, Math.round(h) + 4);
  ctx.restore();
}

function drawTutSpotlight(tg){
  if (!tg) return;
  var t = performance.now();
  var pulse = 0.65 + 0.35 * Math.sin(t * 0.009);
  var bob = Math.round(Math.sin(t * 0.0095) * 4);
  var pad0 = 4;
  var rx = Math.max(0, Math.round(tg.x) - pad0);
  var ry = Math.max(0, Math.round(tg.y) - pad0);
  var rw = Math.min(W - rx, Math.round(tg.w) + pad0 * 2);
  var rh = Math.min(H - ry, Math.round(tg.h) + pad0 * 2);

  ctx.save();
  /* 四边半透明压暗，让目标按钮以 100% 亮度跳出来（不拦截点击，随时可点跳过） */
  ctx.fillStyle = 'rgba(8,5,16,0.46)';
  ctx.fillRect(0, 0, W, ry);
  ctx.fillRect(0, ry + rh, W, Math.max(0, H - (ry + rh)));
  ctx.fillRect(0, ry, rx, rh);
  ctx.fillRect(rx + rw, ry, Math.max(0, W - (rx + rw)), rh);

  /* 外层呼吸金光 + 内层清晰像素金框 */
  ctx.strokeStyle = 'rgba(255,214,102,' + (pulse * 0.55).toFixed(2) + ')';
  ctx.lineWidth = 5;
  ctx.strokeRect(rx - 2, ry - 2, rw + 4, rh + 4);
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 2;
  ctx.strokeRect(rx, ry, rw, rh);

  /* 四角白色像素高光角标 */
  var cl = 8;
  ctx.fillStyle = '#fff5cc';
  ctx.fillRect(rx - 2, ry - 2, cl, 2); ctx.fillRect(rx - 2, ry - 2, 2, cl);
  ctx.fillRect(rx + rw - cl + 2, ry - 2, cl, 2); ctx.fillRect(rx + rw, ry - 2, 2, cl);
  ctx.fillRect(rx - 2, ry + rh, cl, 2); ctx.fillRect(rx - 2, ry + rh - cl + 2, 2, cl);
  ctx.fillRect(rx + rw - cl + 2, ry + rh, cl, 2); ctx.fillRect(rx + rw, ry + rh - cl + 2, 2, cl);

  /* 弹跳金色指引气泡（空间不够时自动翻到目标下方） */
  var label = tg.label || '点这里';
  var pillH = 24;
  var pillW = Math.max(76, Math.min(148, label.length * 12 + 24));
  var putBelow = ry < 78;
  var cx = Math.max(L.pad + pillW / 2, Math.min(W - L.pad - pillW / 2, rx + rw / 2));
  var px = Math.round(cx - pillW / 2);
  var py = putBelow ? (ry + rh + 10 + bob) : (ry - pillH - 10 + bob);
  var ax = Math.max(px + 10, Math.min(px + pillW - 10, Math.round(rx + rw / 2)));

  /* 气泡投影 + 金色像素胶囊 */
  ctx.fillStyle = 'rgba(12,7,22,0.85)';
  ctx.fillRect(px + 2, py + 3, pillW, pillH);
  pxPanel(px, py, pillW, pillH, '#ffd166', '#331b12', 2);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(px + 3, py + 2, pillW - 6, 2);

  /* 指向目标的小三角 */
  ctx.fillStyle = '#ffd166';
  ctx.beginPath();
  if (putBelow){
    ctx.moveTo(ax, py - 7); ctx.lineTo(ax - 6, py + 1); ctx.lineTo(ax + 6, py + 1);
  } else {
    ctx.moveTo(ax, py + pillH + 7); ctx.lineTo(ax - 6, py + pillH - 1); ctx.lineTo(ax + 6, py + pillH - 1);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#331b12'; ctx.lineWidth = 1.5; ctx.stroke();

  txt(label, px + pillW / 2, py + 16, 10.5, '#24150e', 'center', true);
  ctx.restore();
}

function drawShopTutBar(){
  if (SHOP.codex || SHOP.event) return;
  if (typeof FUSE !== 'undefined' && (FUSE.anim || FUSE.confirm)) return;
  if (typeof GACHA !== 'undefined' && GACHA && GACHA.reveal) return;
  if (typeof revealActive === 'function' && revealActive()) return;
  if (SHOP.page === 'map' && typeof MAP !== 'undefined' && MAP && (MAP.walk || (MAP.walkFromLv && MAP.walkToLv))) return;
  if (SHOP.slotUnlockModal){
    var su = SHOP.slotUnlockModal;
    HITS = [];
    ctx.save();
    ctx.fillStyle = 'rgba(10,7,18,0.78)';
    ctx.fillRect(0, 0, W, H);
    var mw = Math.min(316, W - 32), mh = 218;
    var mx = Math.round((W - mw) / 2), my = Math.round((H - mh) / 2);
    pxPanel(mx, my, mw, mh, '#1f1732', '#ffd166', 2);
    ctx.fillStyle = 'rgba(255,212,102,0.18)';
    ctx.fillRect(mx + 4, my + 4, mw - 8, 36);
    txt('★ 解锁新上场位！ ★', W / 2, my + 27, 15, '#ffe28a', 'center', true);

    /* 大号醒目数字对比：例如 2 只 → 3 只 */
    var badgeW = mw - 36, badgeH = 44, badgeX = mx + 18, badgeY = my + 52;
    pxPanel(badgeX, badgeY, badgeW, badgeH, 'rgba(32,78,50,0.88)', '#7be098', 1.5);
    txt('上场仓鼠增加到  ' + su.cap + ' 只', W / 2, badgeY + 28, 15, '#c8ffd8', 'center', true);

    txt('可同时出战 ' + su.prevCap + ' 只 → ' + su.cap + ' 只（永久生效）', W / 2, my + 120, 11.5, '#f2ecff', 'center', false);
    txt('快去休息室编入更多仓鼠，触发更强合击！', W / 2, my + 140, 10.5, '#cfc4e6', 'center', false);

    var btnY = my + mh - 50, btnH2 = 36, btnGap = 10;
    var btnW1 = Math.floor((mw - 36 - btnGap) * 0.56);
    var btnW2 = mw - 36 - btnGap - btnW1;
    var btnX1 = mx + 18, btnX2 = btnX1 + btnW1 + btnGap;
    pxPanel(btnX1, btnY, btnW1, btnH2, '#e8ac50', '#fff0b3', 1.5);
    txt('去编队上阵', btnX1 + btnW1 / 2, btnY + 23, 12.5, '#2b1508', 'center', true);
    pxPanel(btnX2, btnY, btnW2, btnH2, '#34274f', 'rgba(216,204,255,0.45)', 1.2);
    txt('知道了', btnX2 + btnW2 / 2, btnY + 23, 12, '#eee6ff', 'center', true);
    ctx.restore();
    shopHit(btnX1, btnY, btnW1, btnH2, function(){
      SHOP.slotUnlockModal = null;
      SHOP.unlockMsg = null;
      SHOP.page = '';
      SHOP.mainTab = 'team';
      sfx('pick');
    });
    shopHit(btnX2, btnY, btnW2, btnH2, function(){
      SHOP.slotUnlockModal = null;
      SHOP.unlockMsg = null;
      sfx('tap');
    });
    return;
  }
  var tut = activeShopTut();
  var unlock = SHOP.unlockMsg;
  if (!tut && !unlock) return;

  /* 先画聚光灯+弹跳箭头，再把底部教学条画在最上层 */
  if (tut && TUT_TARGET) drawTutSpotlight(TUT_TARGET);

  var pad = L.pad;
  var bw = W - pad * 2;
  var btnH = Math.round(Math.min(48, H * 0.058));
  var by = H - btnH - Math.round(H * 0.030);
  /* 放在底部合击条上方，绝不遮挡底部出战/确认按钮 */
  var barH = tut ? 50 : 34;
  var barY = SHOP.page === 'gacha'
    ? (H - barH - 22)
    : (SHOP.page === 'map'
      ? (H - barH - 96)
      : ((SHOP.page === '' || !SHOP.page) && SHOP.mainTab !== 'shop'
        ? (by - 36 - barH - (tut && tut.key === 'combo' ? 42 : 6))
        : (H - barH - 96)));

  ctx.save();
  pxPanel(pad, barY, bw, barH, 'rgba(28,20,46,.96)', '#ffd166', 1.8);
  /* 顶部像素金色装饰细线 */
  ctx.fillStyle = 'rgba(255,214,102,.32)';
  ctx.fillRect(pad + 3, barY + 2, bw - 6, 2);

  if (tut){
    txt(tut.title, pad + 10, barY + 18, 10.5, '#ffd98a', 'left', true);
    /* 右上角「跳过」或「完成」按钮 */
    var skW = 42, skH = 20, skX = pad + bw - skW - 8, skY = barY + 6;
    if (unlock){
      var uW = 62, uX = skX - uW - 6;
      pxPanel(uX, barY + 7, uW, 17, 'rgba(42,96,62,.92)', '#7be098', 1);
      txt('+1 上场位', uX + uW / 2, barY + 18.5, 8.5, '#b8ffd0', 'center', true);
    }
    txt(tut.msg, pad + 10, barY + 37, 9.5, '#eee6ff', 'left', false);
    pxPanel(skX, skY, skW, skH,
      tut.doneBtn ? 'rgba(46,96,64,.95)' : 'rgba(52,40,78,.92)',
      tut.doneBtn ? '#7be098' : 'rgba(199,182,255,.45)', 1);
    txt(tut.doneBtn ? '完成' : '跳过', skX + skW / 2, skY + 13.5, 9,
      tut.doneBtn ? '#eafff0' : '#d8ccff', 'center', true);
    (function(k, isDone){
      shopHit(skX, skY, skW, skH, function(){
        markTutDone(k);
        SHOP.unlockMsg = null;
        if (isDone) toast('已了解商店抽卡：仓鼠池抽新工鼠，道具池抽转职证！');
        sfx('tap');
      });
    })(tut.key, !!tut.doneBtn);
  } else if (unlock){
    txt(unlock, pad + 12, barY + 21, 10.5, '#b8ffd0', 'left', true);
    var okW = 50, okH = 22, okX = pad + bw - okW - 8, okY = barY + 6;
    pxPanel(okX, okY, okW, okH, 'rgba(46,96,64,.92)', '#7be098', 1);
    txt('知道了', okX + okW / 2, okY + 14.5, 9, '#eafff0', 'center', true);
    shopHit(okX, okY, okW, okH, function(){ SHOP.unlockMsg = null; sfx('tap'); });
  }
  ctx.restore();
}

/* ---------- 职业合击与触发说明弹窗（随时点击「可触发合击」打开） ---------- */
var COMBO_GUIDE_ROWS = [
  { name: '盾墙狙击', req: '盾 + 射', eff: '全队加盾 · 破甲激光', check: function(c){ return c.tank && c.shot; } },
  { name: '十字裂空斩', req: '盾/刃 ≥2', eff: '双鼠加盾 · 交叉重斩', check: function(c){ return (c.tank + c.blade) >= 2; } },
  { name: '熔岩震地', req: '盾 + 法', eff: '全屏灼烧 · 震退减速', check: function(c){ return c.tank && c.hex; } },
  { name: '弹幕追击斩', req: '刃 + 射', eff: '弹雨压制 · 疾风连斩', check: function(c){ return c.blade && c.shot; } },
  { name: '炎刃龙卷', req: '刃 + 法', eff: '烈焰横扫 · 全队加攻', check: function(c){ return c.blade && c.hex; } },
  { name: '星火陨弹', req: '射 + 法', eff: '星火弹幕 · 轰炸全屏', check: function(c){ return c.shot && c.hex; } },
  { name: '圣光加护', req: '奶 + 任意', eff: '全队回血 · 加盾净化', check: function(c, n){ return c.care && n >= 2; } },
  { name: '圣盾三角阵', req: '盾+奶+输出', eff: '回血加盾 · 技能充能', check: function(c){ return c.tank && c.care && (c.blade + c.shot + c.hex) > 0; } },
  { name: '乱舞火雨阵', req: '3输出', eff: '流星火雨 · 全队加攻', check: function(c){ return (c.blade + c.shot + c.hex) >= 3; } },
  { name: '五芒星/总攻', req: '5人满编', eff: '五鼠齐射 · 全队狂热', check: function(c, n){ return n >= 5; } }
];

function drawComboGuideModal(){
  HITS = [];
  ctx.save();
  ctx.fillStyle = 'rgba(10,7,18,0.82)';
  ctx.fillRect(0, 0, W, H);

  var pad = L.pad;
  var mw = W - pad * 2;
  var mh = Math.min(H - 64, 578);
  var mx = pad, my = Math.round((H - mh) / 2);
  pxPanel(mx, my, mw, mh, '#211933', '#ffd166', 2);

  /* 顶部标题 */
  txt('合击速查表', mx + mw / 2, my + 26, 14, '#ffe5a3', 'center', true);

  /* 1. 怎么触发合击（2行精简摘要） */
  var bx = mx + 12, bw = mw - 24, by0 = my + 38, bh0 = 54;
  pxPanel(bx, by0, bw, bh0, 'rgba(38,29,60,.94)', 'rgba(255,212,102,.52)', 1);
  txt('触发方式：2连消命中 ≥2 只仓鼠，划出轨道即放！', bx + 10, by0 + 21, 9.5, '#f5f0ff', 'left', true);
  txt('提示：4连消直出全队合击 · 亮金 = 当前阵容可用', bx + 10, by0 + 41, 8.8, '#9ce8b2', 'left', false);

  /* 2. 统计当前上场职业，实时点亮已激活合击 */
  var onCls = { tank: 0, blade: 0, shot: 0, hex: 0, care: 0 };
  var onTotal = 0;
  for (var qi = 0; qi < (SHOP.squad || []).length; qi++){
    var rIdx = SHOP.squad[qi];
    var ur = (typeof rIdx === 'number' && rIdx >= 0) ? SHOP.rats[rIdx] : null;
    if (!ur) continue;
    onTotal++;
    if (onCls[ur.line] !== undefined) onCls[ur.line]++;
  }

  var ly0 = by0 + bh0 + 18;
  txt('二、职业搭配决定合击效果', bx, ly0, 10, '#ffd166', 'left', true);
  txt('亮金 = 当前阵容可触发', bx + bw, ly0, 8.5, '#9ce8b2', 'right', false);

  var rowY = ly0 + 10;
  var rowH = Math.floor((mh - (rowY - my) - 62) / COMBO_GUIDE_ROWS.length);
  rowH = Math.max(32, Math.min(40, rowH));
  for (var i = 0; i < COMBO_GUIDE_ROWS.length; i++){
    var row = COMBO_GUIDE_ROWS[i];
    var ry = rowY + i * rowH;
    var active = !!row.check(onCls, onTotal);
    rr(bx, ry, bw, rowH - 4, 6);
    ctx.fillStyle = active ? 'rgba(66,50,28,.92)' : 'rgba(28,22,42,.84)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = active ? 'rgba(255,212,102,.72)' : 'rgba(255,255,255,.10)';
    ctx.stroke();

    txt(row.name, bx + 8, ry + 13.5, 9.5, active ? '#ffe299' : '#c6bddb', 'left', true);
    /* 职业需求小标签 */
    txt(row.req, bx + bw - (active ? 44 : 8), ry + 13.5, 8.5, active ? '#9ce8b2' : '#958aad', 'right', true);
    if (active){
      rr(bx + bw - 38, ry + 3.5, 32, 13, 6);
      ctx.fillStyle = 'rgba(121,201,138,.28)'; ctx.fill();
      txt('可用', bx + bw - 22, ry + 12.5, 7.5, '#a8f5be', 'center', true);
    }
    txt(row.eff, bx + 8, ry + rowH - 9, 8.3, active ? '#ede5ff' : '#8b80a0', 'left', false);
  }

  /* 底部关闭按钮 */
  var cW = Math.min(180, mw - 40), cH = 38;
  var cX = mx + Math.round((mw - cW) / 2), cY = my + mh - cH - 12;
  pxBtn(cX, cY, cW, cH, C.amber, '#9c5f18', '#ffe3a8', true);
  txt('我知道了', cX + cW / 2, cY + 23, 11.5, '#24150e', 'center', true);
  shopHit(cX, cY, cW, cH, function(){ SHOP.comboGuide = false; sfx('tap'); });
  /* 点遮罩外部也可关闭 */
  shopHit(0, 0, W, my, function(){ SHOP.comboGuide = false; sfx('tap'); });
  shopHit(0, my + mh, W, H - (my + mh), function(){ SHOP.comboGuide = false; sfx('tap'); });
  ctx.restore();
}

/* ---------- 7.4 纵深剖面「仓鼠零食工厂」大地图（8 大可爱零食主题楼层 + 与战斗舞台 1:1 对齐） ---------- */
var MAP_CHAPTERS = [
  { id: 1, floor: 'B1', name: '饼干烘焙坊', wall: '#42281d', wall2: '#543324', trim: '#df9246', floorCol: '#63412d', accent: '#ffd873' },
  { id: 2, floor: 'B2', name: '坚果打包屋', wall: '#322844', wall2: '#3f3354', trim: '#a38bd4', floorCol: '#4f4266', accent: '#ffe199' },
  { id: 3, floor: 'B3', name: '冰淇淋冷柜', wall: '#1c354c', wall2: '#254561', trim: '#70c5f0', floorCol: '#2e5575', accent: '#b8ecff' },
  { id: 4, floor: 'B4', name: '草莓奶油工坊', wall: '#421e36', wall2: '#542746', trim: '#f082ac', floorCol: '#5e2e4f', accent: '#ffc2d9' },
  { id: 5, floor: 'B5', name: '焦糖布丁厨房', wall: '#452414', wall2: '#59301a', trim: '#eb9642', floorCol: '#66381e', accent: '#ffd37a' },
  { id: 6, floor: 'B6', name: '抹茶甜品茶室', wall: '#1b3b2a', wall2: '#244d37', trim: '#6fd193', floorCol: '#2c5c42', accent: '#b8ffd0' },
  { id: 7, floor: 'B7', name: '蓝莓星光糖果屋', wall: '#1c244a', wall2: '#263161', trim: '#7aa8ff', floorCol: '#2d3b70', accent: '#c4e0ff' },
  { id: 8, floor: 'B8', name: '蜂蜜芝士城堡', wall: '#3d2c12', wall2: '#523b18', trim: '#f2c144', floorCol: '#61481d', accent: '#ffea8a' }
];

function mapStartWalkPath(pts, durMs, onDone){
  if (!pts || pts.length < 2){ if (onDone) onDone(); return; }
  var segs = [], totalLen = 0;
  for (var i = 0; i < pts.length - 1; i++){
    var dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y;
    var len = Math.max(1, Math.hypot(dx, dy));
    segs.push({ x0: pts[i].x, y0: pts[i].y, x1: pts[i + 1].x, y1: pts[i + 1].y, len: len, isStair: !!pts[i + 1].stair });
    totalLen += len;
  }
  MAP.walk = {
    segs: segs, totalLen: totalLen,
    t0: performance.now(), dur: durMs || Math.max(360, Math.min(1350, Math.round(totalLen * 4.2))),
    lastStepAt: 0, onDone: onDone || null
  };
  MAP.dust = [];
}

function mapSampleWalk(wObj, now){
  var prog = Math.min(1, (now - wObj.t0) / Math.max(1, wObj.dur));
  var dist = prog * wObj.totalLen;
  var acc = 0;
  for (var i = 0; i < wObj.segs.length; i++){
    var sg = wObj.segs[i];
    if (dist <= acc + sg.len || i === wObj.segs.length - 1){
      var local = Math.max(0, Math.min(1, (dist - acc) / sg.len));
      return {
        x: sg.x0 + (sg.x1 - sg.x0) * local,
        y: sg.y0 + (sg.y1 - sg.y0) * local,
        dx: sg.x1 - sg.x0,
        isStair: sg.isStair,
        prog: prog
      };
    }
    acc += sg.len;
  }
  var last = wObj.segs[wObj.segs.length - 1];
  return { x: last.x1, y: last.y1, dx: 0, isStair: false, prog: 1 };
}

/* ---------- 像素网格原语（2px 像素块对齐，零抗锯齿矢量平滑） ---------- */
function mpSnap(v){ return Math.round(v); }
function mpRect(x, y, w, h, col){
  if (col) ctx.fillStyle = col;
  ctx.fillRect(mpSnap(x), mpSnap(y), Math.max(2, mpSnap(w)), Math.max(2, mpSnap(h)));
}
/* 像素斜角切角边框（替代光滑圆角 rr，带暗外框+亮高光+暗阴影） */
function mpBox(x, y, w, h, fill, bd, hi){
  var sx = mpSnap(x), sy = mpSnap(y), sw = Math.max(8, mpSnap(w)), sh = Math.max(8, mpSnap(h));
  ctx.fillStyle = '#120c1c';
  ctx.fillRect(sx + 2, sy, sw - 4, sh);
  ctx.fillRect(sx, sy + 2, sw, sh - 4);
  ctx.fillStyle = bd || '#6f648f';
  ctx.fillRect(sx + 2, sy + 2, sw - 4, sh - 4);
  ctx.fillStyle = fill || '#1c152b';
  ctx.fillRect(sx + 4, sy + 4, Math.max(2, sw - 8), Math.max(2, sh - 8));
  if (hi){
    ctx.fillStyle = hi;
    ctx.fillRect(sx + 4, sy + 2, Math.max(2, sw - 8), 2);
  }
}
/* 像素阶梯椭圆平台（2px 逐行扫描，带立体底座与暗色外描边） */
function mpOvalPad(cx, cy, rx, ry, fill, hi, rim, out){
  var scx = mpSnap(cx), scy = mpSnap(cy);
  var srx = Math.max(4, mpSnap(rx)), sry = Math.max(4, mpSnap(ry));
  for (var dy = -sry; dy <= sry; dy += 2){
    var ratio = dy / (sry + 1);
    var dx = mpSnap(srx * Math.sqrt(Math.max(0, 1 - ratio * ratio)));
    ctx.fillStyle = out || '#120c1c';
    ctx.fillRect(scx - dx - 2, scy + dy + 2, (dx + 2) * 2, 4);
  }
  if (rim){
    for (var dy2 = 0; dy2 <= sry; dy2 += 2){
      var r2 = dy2 / (sry + 1);
      var dx2 = mpSnap(srx * Math.sqrt(Math.max(0, 1 - r2 * r2)));
      ctx.fillStyle = rim;
      ctx.fillRect(scx - dx2, scy + dy2 + 2, dx2 * 2, 2);
    }
  }
  for (var dy3 = -sry; dy3 <= sry; dy3 += 2){
    var r3 = dy3 / (sry + 1);
    var dx3 = mpSnap(srx * Math.sqrt(Math.max(0, 1 - r3 * r3)));
    ctx.fillStyle = fill;
    ctx.fillRect(scx - dx3, scy + dy3, dx3 * 2, 2);
  }
  if (hi){
    ctx.fillStyle = hi;
    ctx.fillRect(scx - mpSnap(srx * 0.55), scy - mpSnap(sry * 0.5), Math.max(4, mpSnap(srx * 0.6)), 2);
  }
}
/* Bresenham 2px 阶梯像素线（扶手/斜梁零抗锯齿） */
function mpLine(x0, y0, x1, y1, col){
  var ax = mpSnap(x0), ay = mpSnap(y0), bx = mpSnap(x1), by = mpSnap(y1);
  var dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
  var sx = ax < bx ? 2 : -2, sy = ay < by ? 2 : -2;
  var err = dx - dy;
  ctx.fillStyle = col;
  for (var guard = 0; guard < 240; guard++){
    ctx.fillRect(ax, ay, 2, 2);
    if (ax === bx && ay === by) break;
    var e2 = err * 2;
    if (e2 > -dy){ err -= dy; ax += sx; }
    if (e2 < dx){ err += dx; ay += sy; }
  }
}
/* 像素木箱（暗框 + 木板高光 + 封箱贴） */
function mpCrate(x, y, w, h, mainCol, hiCol, shCol, labelCol){
  var sx = mpSnap(x), sy = mpSnap(y), sw = Math.max(10, mpSnap(w)), sh = Math.max(10, mpSnap(h));
  ctx.fillStyle = '#140e1f'; ctx.fillRect(sx, sy, sw, sh);
  ctx.fillStyle = shCol; ctx.fillRect(sx + 2, sy + 2, sw - 4, sh - 4);
  ctx.fillStyle = mainCol; ctx.fillRect(sx + 2, sy + 2, sw - 6, sh - 6);
  ctx.fillStyle = hiCol;
  ctx.fillRect(sx + 2, sy + 2, sw - 6, 2);
  ctx.fillRect(sx + 2, sy + 2, 2, sh - 6);
  ctx.fillStyle = '#140e1f';
  ctx.fillRect(sx + 2, sy + mpSnap(sh / 2), sw - 4, 2);
  if (labelCol){
    ctx.fillStyle = labelCol;
    ctx.fillRect(sx + mpSnap(sw / 2) - 4, sy + 4, 8, 4);
  }
}
/* 像素齿轮（2px 块离散光栅化，无光滑圆弧） */
function mpGear(cx, cy, r, ang, col, hiCol, outCol){
  var scx = mpSnap(cx), scy = mpSnap(cy);
  var stepAng = Math.floor(ang / (Math.PI / 8)) * (Math.PI / 8);
  for (var gy = -r - 4; gy <= r + 4; gy += 2){
    for (var gx = -r - 4; gx <= r + 4; gx += 2){
      var d = Math.hypot(gx, gy);
      var a = Math.atan2(gy, gx) - stepAng;
      var tooth = Math.cos(a * 8) > 0.35;
      var outer = tooth ? (r + 3) : (r - 1);
      var inRing = (d <= outer && d >= r - 7) || (d <= 6);
      if (!inRing) continue;
      var isEdge = (d > outer - 2) || (d < r - 5 && d > 6);
      ctx.fillStyle = isEdge ? outCol : ((gy < 0 && gx < 2) ? hiCol : col);
      ctx.fillRect(scx + gx, scy + gy, 2, 2);
    }
  }
}

/* 绘制每个车间独一无二的可爱 16-bit 像素画背景（与战斗舞台 stage-bg-1~8 1:1 视觉对齐） */
function drawWorkshopScenery(ci, x, y, w, h, unlocked, now){
  var ch = MAP_CHAPTERS[ci];
  var sx0 = mpSnap(x), sy0 = mpSnap(y), sw0 = mpSnap(w), sh0 = mpSnap(h);
  var flY = sy0 + sh0 - 30;
  var roomH = Math.max(24, flY - sy0);
  var bgImg = (typeof artFromMap === 'function' && typeof unitArtMap === 'function')
    ? artFromMap(unitArtMap(), ['stage-bg-' + (ci + 1)]) : null;

  ctx.save();
  if (bgImg && bgImg.width > 0 && bgImg.height > 0){
    ctx.save();
    ctx.beginPath();
    ctx.rect(sx0, sy0, sw0, roomH);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    /* 取原图上部 74%（突出萌系后墙与甜品主景），按 cover 等比铺满本层房间 */
    var srcH = Math.round(bgImg.height * 0.76);
    var sc = Math.max(sw0 / bgImg.width, roomH / srcH);
    var dw = Math.round(bgImg.width * sc), dh = Math.round(srcH * sc);
    var dx = Math.round(sx0 + (sw0 - dw) / 2);
    var dy = Math.round(sy0 + Math.min(0, (roomH - dh) * 0.20));
    ctx.drawImage(bgImg, 0, 0, bgImg.width, srcH, dx, dy, dw, dh);
    /* 未解锁压暗，已解锁轻压一层柔雾让关卡圆点与仓鼠小人更突出 */
    ctx.fillStyle = unlocked ? (ci === 2 ? 'rgba(14,12,26,0.28)' : 'rgba(14,10,24,0.20)') : 'rgba(14,11,24,0.72)';
    ctx.fillRect(sx0, sy0, sw0, roomH);
    /* 顶部轻投影 */
    ctx.fillStyle = 'rgba(10,6,18,0.34)';
    ctx.fillRect(sx0, sy0, sw0, 6);
    /* 轻盈章节动态像素微粒 */
    if (unlocked){
      var pCol = (ci === 2) ? '#e6f9ff' : (ci === 3 ? '#ffc2d9' : (ci === 5 ? '#c4ffd8' : (ci === 6 ? '#ffe88a' : '#fff0b3')));
      ctx.fillStyle = pCol;
      for (var pi0 = 0; pi0 < 6; pi0++){
        var ppx = mpSnap(sx0 + 18 + ((pi0 * 53 + Math.floor(Math.sin(now * 0.002 + pi0) * 10)) % Math.max(20, sw0 - 36)));
        var ppy = mpSnap(sy0 + 18 + ((pi0 * 29 + Math.floor(now * (ci === 2 || ci === 5 ? 0.014 : -0.014) + 9999)) % Math.max(18, roomH - 28)));
        ctx.fillRect(ppx, ppy, 2, 2);
      }
    }
    ctx.restore();
    /* 车间地面厚像素楼板（带暗顶线、亮高光边、像素地砖缝） */
    mpRect(sx0, flY - 2, sw0, 2, '#120c1c');
    mpRect(sx0, flY, sw0, 30, unlocked ? ch.floorCol : '#231e33');
    mpRect(sx0, flY, sw0, 4, unlocked ? ch.trim : '#3d3654');
    mpRect(sx0, flY, sw0, 2, unlocked ? '#ffe8b8' : '#554d6e');
    for (var tx0 = sx0 + 24; tx0 < sx0 + sw0; tx0 += 32){
      mpRect(tx0, flY + 4, 2, 26, 'rgba(12,8,20,0.42)');
      mpRect(tx0 + 2, flY + 4, 2, 26, 'rgba(255,255,255,0.06)');
    }
    ctx.restore();
    return;
  }
  ctx.fillStyle = unlocked ? ch.wall : '#1a1626';
  ctx.fillRect(sx0, sy0, sw0, sh0);
  ctx.fillStyle = 'rgba(10,6,18,0.42)';
  ctx.fillRect(sx0, sy0, sw0, 6);
  ctx.fillStyle = 'rgba(10,6,18,0.20)';
  ctx.fillRect(sx0, sy0 + 6, sw0, 4);

  if (ci === 0){
    /* B1 饼干烘焙坊：暖红砖墙 + 彩色三角彩旗 + 仓鼠耳曲奇大烤炉 + 曲奇饼干堆 + 暖光吊灯 */
    for (var by = sy0 + 8; by < sy0 + sh0 - 34; by += 12){
      var off = (((by - sy0) / 12) % 2 === 0) ? 0 : 12;
      for (var bx = sx0 + 4 + off; bx < sx0 + sw0 - 18; bx += 24){
        ctx.fillStyle = unlocked ? '#2c1711' : '#141120';
        ctx.fillRect(bx, by, 22, 10);
        ctx.fillStyle = unlocked ? (((bx + by) % 36 === 0) ? '#6e3d2b' : '#593122') : '#241f33';
        ctx.fillRect(bx + 2, by + 2, 18, 6);
      }
    }
    /* 顶部彩色三角彩旗 */
    var flagCols = ['#ff8fa3', '#ffd166', '#8ef5b4', '#8cd4ff'];
    mpRect(sx0 + 6, sy0 + 10, sw0 - 12, 2, '#1a1020');
    for (var fi0 = 0; fi0 < Math.floor((sw0 - 20) / 18); fi0++){
      var flx = sx0 + 12 + fi0 * 18;
      var fcol = unlocked ? flagCols[fi0 % 4] : '#3a344d';
      mpRect(flx, sy0 + 12, 10, 4, fcol);
      mpRect(flx + 2, sy0 + 16, 6, 4, fcol);
      mpRect(flx + 4, sy0 + 20, 2, 2, fcol);
    }
    /* 中央仓鼠耳曲奇烤炉 */
    var ovW = 58, ovH = 44;
    var ovX = mpSnap(sx0 + sw0 / 2 - ovW / 2), ovY = sy0 + 36;
    /* 两只萌萌的圆仓鼠耳朵 */
    mpBox(ovX + 6, ovY - 12, 14, 14, unlocked ? '#c77c44' : '#322b42', unlocked ? '#f0b67a' : '#4a425e', null);
    mpRect(ovX + 10, ovY - 8, 6, 6, unlocked ? '#ff9ebb' : '#3d344d');
    mpBox(ovX + ovW - 20, ovY - 12, 14, 14, unlocked ? '#c77c44' : '#322b42', unlocked ? '#f0b67a' : '#4a425e', null);
    mpRect(ovX + ovW - 16, ovY - 8, 6, 6, unlocked ? '#ff9ebb' : '#3d344d');
    mpBox(ovX, ovY, ovW, ovH, unlocked ? '#7a452d' : '#282236', unlocked ? '#c97e4a' : '#403854', unlocked ? '#f0b478' : null);
    var fx0 = ovX + 13, fy0 = ovY + 14;
    mpRect(fx0, fy0, 32, 24, '#1a0c0a');
    if (unlocked){
      var fFrame = Math.floor(now / 150) % 3;
      var fh = 12 + (fFrame === 1 ? 4 : (fFrame === 2 ? 2 : 0));
      mpRect(fx0 + 4, fy0 + 22 - fh, 24, fh, '#f2782e');
      mpRect(fx0 + 8, fy0 + 22 - fh - 2, 16, fh, '#ffad42');
      mpRect(fx0 + 12, fy0 + 22 - Math.max(6, fh - 4), 8, Math.max(6, fh - 4), '#fff099');
    }
    /* 左右两堆圆滚滚巧克力豆曲奇 */
    var ckSides = [sx0 + 24, sx0 + sw0 - 54];
    for (var ci0 = 0; ci0 < 2; ci0++){
      var ckx = ckSides[ci0], cky = sy0 + sh0 - 50;
      mpBox(ckx, cky + 4, 28, 14, unlocked ? '#d9984c' : '#332d42', '#1a101c', unlocked ? '#ffd58a' : null);
      mpRect(ckx + 6, cky + 8, 4, 4, unlocked ? '#4a2614' : '#1e1929');
      mpRect(ckx + 16, cky + 10, 4, 4, unlocked ? '#4a2614' : '#1e1929');
      mpBox(ckx + 4, cky - 8, 20, 12, unlocked ? '#e6a85c' : '#3b344d', '#1a101c', unlocked ? '#ffe4a8' : null);
      mpRect(ckx + 10, cky - 4, 4, 4, unlocked ? '#4a2614' : '#1e1929');
    }
  } else if (ci === 1){
    /* B2 坚果打包屋：柔紫奶油木板墙 + 彩色小串灯 + 蝴蝶结大礼盒 & 花生麻袋 & 爪印零食箱 */
    for (var wx = sx0 + 12; wx < sx0 + sw0 - 4; wx += 20){
      ctx.fillStyle = unlocked ? 'rgba(20,14,34,0.32)' : 'rgba(10,8,18,0.28)';
      ctx.fillRect(wx, sy0 + 6, 2, sh0 - 38);
      ctx.fillStyle = unlocked ? 'rgba(180,160,230,0.09)' : 'rgba(80,72,110,0.07)';
      ctx.fillRect(wx + 2, sy0 + 6, 2, sh0 - 38);
    }
    /* 顶部小串灯 */
    mpRect(sx0 + 8, sy0 + 12, sw0 - 16, 2, '#1d152e');
    var bulbCols = ['#ffe07d', '#ff9ebb', '#9ef0c0', '#9cd8ff'];
    for (var bi = 0; bi < Math.floor((sw0 - 24) / 22); bi++){
      var blx = sx0 + 16 + bi * 22;
      var blink = unlocked && (((Math.floor(now / 360) + bi) % 3) !== 0);
      mpRect(blx, sy0 + 14, 6, 6, blink ? bulbCols[bi % 4] : '#403857');
      if (blink) mpRect(blx + 2, sy0 + 14, 2, 2, '#ffffff');
    }
    /* 温馨木质零食架 + 蝴蝶结礼盒 & 花生罐 */
    for (var ri = 0; ri < 3; ri++){
      var rw = 64, rh = 56;
      var rx = mpSnap(sx0 + 14 + ri * ((sw0 - 28 - rw) / 2));
      var ry = sy0 + 30;
      mpRect(rx, ry, 4, rh, '#241710'); mpRect(rx + rw - 4, ry, 4, rh, '#241710');
      mpRect(rx + 2, ry, 2, rh, unlocked ? '#a87042' : '#3a344d');
      mpRect(rx + rw - 4, ry, 2, rh, unlocked ? '#a87042' : '#3a344d');
      mpRect(rx, ry + 26, rw, 4, '#241710');
      mpRect(rx + 2, ry + 26, rw - 4, 2, unlocked ? '#d49a62' : '#4a4361');
      /* 上层：丝带蝴蝶结礼盒 */
      var gCol = unlocked ? (ri === 1 ? '#ff8fb1' : '#7ac7f0') : '#38324a';
      var rCol = unlocked ? '#ffe169' : '#524969';
      mpBox(rx + 8, ry + 6, 22, 20, gCol, '#1a1226', null);
      mpRect(rx + 17, ry + 6, 4, 20, rCol);
      mpRect(rx + 8, ry + 14, 22, 4, rCol);
      mpRect(rx + 13, ry + 2, 4, 4, rCol); mpRect(rx + 21, ry + 2, 4, 4, rCol);
      /* 上层右：圆滚滚花生袋 */
      mpBox(rx + 36, ry + 8, 20, 18, unlocked ? '#e6ba7a' : '#3b354d', '#1a1226', unlocked ? '#fff0c7' : null);
      mpRect(rx + 42, ry + 4, 8, 4, unlocked ? '#c78c44' : '#332d42');
      mpRect(rx + 42, ry + 14, 8, 6, unlocked ? '#b86e2e' : '#2a2438');
      /* 下层：贴着仓鼠爪印的暖色木箱 */
      mpCrate(rx + 8, ry + 34, 24, 20, unlocked ? '#d49650' : '#363047', unlocked ? '#f7ca88' : '#4a435e', unlocked ? '#96622b' : '#241f33', unlocked ? '#ff9ebb' : null);
      mpCrate(rx + 36, ry + 36, 20, 18, unlocked ? '#6ec497' : '#2b383e', unlocked ? '#a8f0c8' : '#3b4c54', unlocked ? '#448564' : '#1e282d', unlocked ? '#ffe699' : null);
    }
  } else if (ci === 2){
    /* B3 冰淇淋冷柜：薄荷冰蓝条纹墙 + 顶部奶油雪檐 + 巨型双球冰淇淋甜筒 + 飘雪 */
    for (var px = sx0 + 8; px < sx0 + sw0 - 8; px += 20){
      ctx.fillStyle = unlocked ? 'rgba(130,215,255,0.10)' : 'rgba(70,95,120,0.08)';
      ctx.fillRect(px, sy0 + 6, 10, sh0 - 38);
    }
    /* 顶部圆润白奶油雪檐 */
    mpRect(sx0 + 2, sy0 + 6, sw0 - 4, 10, unlocked ? '#e8f8ff' : '#3d4c5e');
    for (var sc = sx0 + 6; sc < sx0 + sw0 - 12; sc += 18){
      mpRect(sc, sy0 + 16, 12, 6, unlocked ? '#d4f1ff' : '#344354');
      mpRect(sc + 2, sy0 + 22, 8, 4, unlocked ? '#a8e2ff' : '#2b3847');
    }
    /* 左右两支可爱双球冰淇淋甜筒 + 中央彩虹雪糕柜 */
    var icSides = [sx0 + 28, sx0 + sw0 - 54];
    for (var ii = 0; ii < 2; ii++){
      var icx = icSides[ii], icy = sy0 + 44;
      /* 蛋筒 */
      mpRect(icx + 4, icy + 24, 18, 6, unlocked ? '#e0a254' : '#3d3645');
      mpRect(icx + 6, icy + 30, 14, 6, unlocked ? '#cc8a3d' : '#332d3b');
      mpRect(icx + 8, icy + 36, 10, 6, unlocked ? '#b5742c' : '#292430');
      mpRect(icx + 10, icy + 42, 6, 6, unlocked ? '#995e1f' : '#211d26');
      /* 下球（香草/薄荷） */
      mpBox(icx + 2, icy + 12, 22, 14, unlocked ? '#9ef0d0' : '#34474d', '#142333', unlocked ? '#d9fff0' : null);
      /* 上球（草莓粉）+ 小樱桃 */
      mpBox(icx + 4, icy, 18, 14, unlocked ? '#ff9ebb' : '#423447', '#142333', unlocked ? '#ffd9e6' : null);
      mpRect(icx + 11, icy - 4, 4, 4, unlocked ? '#ff4d6d' : '#523442');
    }
    /* 中央冰品甜柜 */
    var cabX = mpSnap(sx0 + sw0 * 0.50) - 34, cabY = sy0 + 42;
    mpBox(cabX, cabY, 68, 44, unlocked ? '#2c597a' : '#212e3d', unlocked ? '#94ddff' : '#3d5066', unlocked ? '#e6f9ff' : null);
    mpRect(cabX + 6, cabY + 8, 56, 22, unlocked ? '#bfefff' : '#2d3f52');
    var popCols = ['#ff8fa3', '#ffe07d', '#8ef5b4', '#b8a6ff'];
    for (var pi = 0; pi < 4; pi++){
      mpRect(cabX + 12 + pi * 12, cabY + 12, 8, 12, unlocked ? popCols[pi] : '#42556b');
      mpRect(cabX + 15 + pi * 12, cabY + 24, 2, 4, unlocked ? '#d49a62' : '#384657');
    }
    if (unlocked){
      for (var fi = 0; fi < 9; fi++){
        var fx = mpSnap(sx0 + 16 + ((fi * 47 + Math.floor(now * 0.012)) % Math.max(20, sw0 - 32)));
        var fy = mpSnap(sy0 + 30 + ((fi * 29 + Math.floor(now * 0.016)) % Math.max(20, sh0 - 64)));
        ctx.fillStyle = (fi % 2 === 0) ? '#ffffff' : '#a6e4ff';
        ctx.fillRect(fx, fy, 2, 2);
      }
    }
  } else if (ci === 3){
    /* B4 草莓奶油工坊：粉白竖条纹甜品墙 + 奶油裱花边 + 双层草莓大蛋糕 + 粉色甜甜圈 */
    for (var qx = sx0 + 8; qx < sx0 + sw0 - 8; qx += 20){
      ctx.fillStyle = unlocked ? 'rgba(255,175,205,0.11)' : 'rgba(90,70,105,0.08)';
      ctx.fillRect(qx, sy0 + 6, 10, sh0 - 38);
    }
    /* 顶部粉色奶油波浪裱花 */
    mpRect(sx0 + 2, sy0 + 6, sw0 - 4, 8, unlocked ? '#fff0f5' : '#3e324a');
    for (var cr = sx0 + 6; cr < sx0 + sw0 - 12; cr += 16){
      mpRect(cr, sy0 + 14, 10, 6, unlocked ? '#ffc2d9' : '#352a40');
    }
    /* 中央双层草莓奶油大蛋糕 */
    var ckX = mpSnap(sx0 + sw0 * 0.50);
    mpBox(ckX - 32, sy0 + sh0 - 58, 64, 26, unlocked ? '#ffe8f0' : '#342b40', '#241020', unlocked ? '#ffffff' : null);
    mpRect(ckX - 30, sy0 + sh0 - 46, 60, 6, unlocked ? '#ff7aa2' : '#4a3852');
    mpBox(ckX - 22, sy0 + sh0 - 78, 44, 20, unlocked ? '#fff2f7' : '#3b3047', '#241020', unlocked ? '#ffffff' : null);
    mpRect(ckX - 20, sy0 + sh0 - 70, 40, 4, unlocked ? '#ff9ebb' : '#523e5c');
    /* 蛋糕顶三颗大草莓 */
    for (var sb = -1; sb <= 1; sb++){
      var sbx = ckX + sb * 12 - 4;
      mpRect(sbx, sy0 + sh0 - 88, 8, 10, unlocked ? '#ff476f' : '#4d3042');
      mpRect(sbx + 2, sy0 + sh0 - 90, 4, 2, unlocked ? '#6fd193' : '#364a40');
    }
    /* 左右挂着粉色糖霜甜甜圈 */
    var dnSides = [sx0 + 34, sx0 + sw0 - 34];
    for (var di = 0; di < 2; di++){
      var dnx = dnSides[di], dny = sy0 + 52;
      mpBox(dnx - 14, dny - 14, 28, 28, unlocked ? '#e6a863' : '#3b3347', '#241020', null);
      mpRect(dnx - 12, dny - 12, 24, 16, unlocked ? '#ff8fb8' : '#4a3954');
      mpRect(dnx - 4, dny - 4, 8, 8, unlocked ? ch.wall : '#241d33');
      mpRect(dnx - 8, dny - 8, 4, 2, unlocked ? '#ffe07d' : '#594b66');
      mpRect(dnx + 4, dny - 6, 4, 2, unlocked ? '#9ef0d0' : '#594b66');
    }
    if (unlocked){
      for (var ht = 0; ht < 6; ht++){
        var htx = mpSnap(sx0 + 22 + ((ht * 53) % Math.max(20, sw0 - 44)));
        var hty = mpSnap(sy0 + sh0 - 36 - ((ht * 21 + Math.floor(now * 0.014)) % Math.max(20, sh0 - 62)));
        ctx.fillStyle = (ht % 2 === 0) ? '#ffb3ce' : '#fff0f7';
        ctx.fillRect(htx, hty, 2, 2);
      }
    }
  } else if (ci === 4){
    /* B5 焦糖布丁厨房：华夫饼格纹墙 + 顶部滴落焦糖淋酱 + 中央Q弹大焦糖布丁 + 两侧华夫饼堆 */
    for (var wx5 = sx0 + 12; wx5 < sx0 + sw0 - 12; wx5 += 24){
      mpRect(wx5, sy0 + 8, 2, sh0 - 40, 'rgba(26,12,6,0.35)');
    }
    for (var wy5 = sy0 + 24; wy5 < sy0 + sh0 - 36; wy5 += 20){
      mpRect(sx0 + 6, wy5, sw0 - 12, 2, 'rgba(26,12,6,0.32)');
    }
    /* 顶部滴落琥珀焦糖淋酱边 */
    mpRect(sx0 + 2, sy0 + 6, sw0 - 4, 8, unlocked ? '#c76822' : '#3a2b26');
    mpRect(sx0 + 2, sy0 + 6, sw0 - 4, 2, unlocked ? '#ffc470' : '#4f3b34');
    for (var dr = sx0 + 10; dr < sx0 + sw0 - 14; dr += 22){
      var drH = 6 + ((dr * 3) % 8);
      mpRect(dr, sy0 + 14, 8, drH, unlocked ? '#b55919' : '#332522');
      mpRect(dr + 2, sy0 + 14, 2, drH - 2, unlocked ? '#ffbe66' : '#4a3732');
    }
    /* 中央Q弹巨型焦糖布丁 */
    var pdX = mpSnap(sx0 + sw0 * 0.50), pdY = sy0 + sh0 - 34;
    mpRect(pdX - 34, pdY - 4, 68, 6, unlocked ? '#fff4e0' : '#3b3545');
    mpBox(pdX - 26, pdY - 34, 52, 30, unlocked ? '#ffd666' : '#3d3442', '#211008', unlocked ? '#fff0a8' : null);
    /* 顶部焦糖淋帽 + 樱桃 */
    mpRect(pdX - 24, pdY - 36, 48, 10, unlocked ? '#8c3d12' : '#2e242b');
    mpRect(pdX - 18, pdY - 26, 8, 6, unlocked ? '#8c3d12' : '#2e242b');
    mpRect(pdX + 8, pdY - 26, 8, 8, unlocked ? '#8c3d12' : '#2e242b');
    mpRect(pdX - 4, pdY - 42, 8, 6, unlocked ? '#ff4d6d' : '#4a2e38');
    /* 左右蜂蜜华夫饼堆 */
    var wfSides = [sx0 + 20, sx0 + sw0 - 52];
    for (var wi = 0; wi < 2; wi++){
      var wfx = wfSides[wi], wfy = sy0 + sh0 - 54;
      mpBox(wfx, wfy, 32, 22, unlocked ? '#d98c38' : '#362e3d', '#211008', unlocked ? '#ffd280' : null);
      mpRect(wfx + 6, wfy + 6, 6, 4, unlocked ? '#995818' : '#26202b');
      mpRect(wfx + 18, wfy + 6, 6, 4, unlocked ? '#995818' : '#26202b');
      mpRect(wfx + 6, wfy + 14, 6, 4, unlocked ? '#995818' : '#26202b');
      mpRect(wfx + 18, wfy + 14, 6, 4, unlocked ? '#995818' : '#26202b');
    }
    if (unlocked){
      for (var sp = 0; sp < 7; sp++){
        var spx = mpSnap(sx0 + 22 + ((sp * 43 + Math.floor(Math.sin(now * 0.002 + sp) * 8)) % Math.max(20, sw0 - 44)));
        var spy = mpSnap(sy0 + sh0 - 36 - ((sp * 23 + Math.floor(now * 0.018)) % Math.max(20, sh0 - 62)));
        ctx.fillStyle = (sp % 2 === 0) ? '#ffe899' : '#ffad52';
        ctx.fillRect(spx, spy, 2, 2);
      }
    }
  } else if (ci === 5){
    /* B6 抹茶甜品茶室：日式木格窗 + 垂坠嫩叶小花 + 抹茶奶油瑞士卷 + 三色马卡龙塔 */
    for (var gx = sx0 + 26; gx < sx0 + sw0 - 16; gx += 44){
      mpRect(gx, sy0 + 8, 4, sh0 - 38, '#102419');
      mpRect(gx + 2, sy0 + 8, 2, sh0 - 38, unlocked ? '#4e8a64' : '#26382f');
    }
    mpRect(sx0 + 8, sy0 + 36, sw0 - 16, 4, unlocked ? '#3e7352' : '#24332b');
    /* 顶部小绿叶与白花藤蔓 */
    for (var vf = sx0 + 14; vf < sx0 + sw0 - 18; vf += 26){
      mpRect(vf, sy0 + 10, 10, 6, unlocked ? '#56c284' : '#2a4035');
      mpRect(vf + 4, sy0 + 16, 6, 6, unlocked ? '#8ef5b4' : '#354f42');
      mpRect(vf + 6, sy0 + 12, 4, 4, unlocked ? '#fff7d6' : '#4a5c52');
    }
    /* 中央抹茶奶油瑞士卷 */
    var mrX = mpSnap(sx0 + sw0 * 0.50), mrY = sy0 + sh0 - 58;
    mpBox(mrX - 28, mrY, 56, 26, unlocked ? '#48a868' : '#293d33', '#102419', unlocked ? '#8ef5b4' : null);
    mpBox(mrX - 10, mrY + 4, 20, 18, unlocked ? '#fff7e6' : '#3d4a44', '#102419', null);
    mpRect(mrX - 4, mrY + 10, 8, 6, unlocked ? '#48a868' : '#293d33');
    /* 左右三色马卡龙塔 */
    var mcSides = [sx0 + 24, sx0 + sw0 - 54];
    var mcCols = ['#ff9ebb', '#ffe07d', '#7ee8a8'];
    for (var mi = 0; mi < 2; mi++){
      var mcx = mcSides[mi], mcy = sy0 + sh0 - 42;
      for (var mk = 0; mk < 3; mk++){
        var mw = 28 - mk * 4, mx0 = mcx + mk * 2, my0 = mcy - mk * 12;
        mpBox(mx0, my0, mw, 10, unlocked ? mcCols[mk] : '#364540', '#102419', null);
        mpRect(mx0 + 2, my0 + 4, mw - 4, 2, unlocked ? '#fff8eb' : '#4d5c57');
      }
    }
    if (unlocked){
      for (var pl = 0; pl < 8; pl++){
        var plx = mpSnap(sx0 + 16 + ((pl * 51 + Math.floor(Math.sin(now * 0.002 + pl) * 10)) % Math.max(20, sw0 - 32)));
        var ply = mpSnap(sy0 + 28 + ((pl * 27 + Math.floor(now * 0.012)) % Math.max(20, sh0 - 62)));
        ctx.fillStyle = (pl % 2 === 0) ? '#ffd6e6' : '#a8ffc8';
        ctx.fillRect(plx, ply, 2, 2);
      }
    }
  } else if (ci === 6){
    /* B7 蓝莓星光糖果屋：星空甜品墙 + 棉花糖云 + 左右巨型彩色棒棒糖 + 中央星星糖果罐 */
    for (var st = 0; st < 10; st++){
      var stx = mpSnap(sx0 + 14 + ((st * 37) % Math.max(20, sw0 - 28)));
      var sty = mpSnap(sy0 + 14 + ((st * 19) % Math.max(18, sh0 - 60)));
      mpRect(stx, sty, 2, 2, unlocked ? (st % 2 === 0 ? '#ffe88a' : '#a8d8ff') : '#384266');
    }
    /* 顶部棉花糖云朵 */
    for (var cl = 0; cl < 3; cl++){
      var clx = mpSnap(sx0 + sw0 * (0.20 + cl * 0.30)) - 22;
      mpRect(clx + 6, sy0 + 10, 32, 10, unlocked ? '#eef6ff' : '#353e5c');
      mpRect(clx, sy0 + 14, 44, 8, unlocked ? '#d6eaff' : '#2c354f');
    }
    /* 左右巨型彩色螺旋棒棒糖 */
    var lpSides = [sx0 + 36, sx0 + sw0 - 36];
    for (var li7 = 0; li7 < 2; li7++){
      var lpx = lpSides[li7], lpy = sy0 + 52;
      mpRect(lpx - 2, lpy + 12, 4, 30, unlocked ? '#fff4e6' : '#424a66');
      mpBox(lpx - 14, lpy - 14, 28, 28, unlocked ? (li7 === 0 ? '#ff8fb8' : '#7ae8ff') : '#37405e', '#141833', null);
      mpRect(lpx - 10, lpy - 10, 20, 4, unlocked ? '#fff7d6' : '#4d587d');
      mpRect(lpx - 6, lpy - 2, 12, 4, unlocked ? '#ffe07d' : '#4d587d');
      mpRect(lpx - 4, lpy + 4, 8, 4, unlocked ? '#fff7d6' : '#4d587d');
    }
    /* 中央玻璃星星糖果罐 */
    var jarX = mpSnap(sx0 + sw0 * 0.50) - 24, jarY = sy0 + 44;
    mpRect(jarX + 8, jarY - 6, 32, 8, unlocked ? '#ffd166' : '#454d6e');
    mpBox(jarX, jarY, 48, 44, unlocked ? '#283d73' : '#232942', unlocked ? '#a8d8ff' : '#444f73', unlocked ? '#ffffff' : null);
    var cCols = ['#ff8fa3', '#ffe07d', '#8ef5b4', '#9ce0ff', '#d4a6ff'];
    for (var cd = 0; cd < 8; cd++){
      mpRect(jarX + 8 + (cd % 4) * 9, jarY + 18 + Math.floor(cd / 4) * 10, 6, 6, unlocked ? cCols[cd % 5] : '#3c4566');
    }
    if (unlocked){
      for (var sg = 0; sg < 8; sg++){
        if (((Math.floor(now / 260) + sg) % 3) === 0) continue;
        var sgx = mpSnap(sx0 + 18 + ((sg * 53) % Math.max(20, sw0 - 36)));
        var sgy = mpSnap(sy0 + 24 + ((sg * 23) % Math.max(20, sh0 - 58)));
        ctx.fillStyle = (sg % 2 === 0) ? '#ffe88a' : '#9ee4ff';
        ctx.fillRect(sgx, sgy, 2, 2);
      }
    }
  } else {
    /* B8 蜂蜜芝士城堡：暖金蜂巢墙 + 顶部滴落蜂蜜 + 中央仓鼠皇冠芝士拱门 + 两侧大孔芝士山 */
    for (var hx = sx0 + 16; hx < sx0 + sw0 - 16; hx += 28){
      for (var hy = sy0 + 24; hy < sy0 + sh0 - 42; hy += 20){
        mpBox(hx + (((hy / 20) % 2) * 12), hy, 14, 12, unlocked ? '#4a3515' : '#262030', unlocked ? '#7d5b22' : '#362e45', null);
      }
    }
    /* 顶部滴落金黄蜂蜜 */
    mpRect(sx0 + 2, sy0 + 6, sw0 - 4, 8, unlocked ? '#f2b830' : '#423845');
    for (var hd = sx0 + 12; hd < sx0 + sw0 - 14; hd += 20){
      var hdH = 6 + ((hd * 5) % 8);
      mpRect(hd, sy0 + 14, 8, hdH, unlocked ? '#e8a825' : '#382f3b');
      mpRect(hd + 2, sy0 + 14, 2, hdH - 2, unlocked ? '#fff099' : '#4f4454');
    }
    /* 中央仓鼠皇冠芝士拱门 */
    var vCx = mpSnap(sx0 + sw0 * 0.50), vY = sy0 + 38;
    /* 拱门顶小皇冠 */
    mpRect(vCx - 12, vY - 10, 24, 10, unlocked ? '#ffd84d' : '#453c4f');
    mpRect(vCx - 12, vY - 14, 4, 4, unlocked ? '#fff4a8' : '#574c63');
    mpRect(vCx - 2, vY - 16, 4, 6, unlocked ? '#fff4a8' : '#574c63');
    mpRect(vCx + 8, vY - 14, 4, 4, unlocked ? '#fff4a8' : '#574c63');
    mpBox(vCx - 28, vY, 56, sh0 - 68, unlocked ? '#f2c144' : '#383042', '#1f1508', unlocked ? '#fff2a6' : null);
    mpRect(vCx - 14, vY + 14, 28, sh0 - 82, '#24180a');
    mpRect(vCx - 22, vY + 8, 6, 6, unlocked ? '#c78c1c' : '#2b2433');
    mpRect(vCx + 16, vY + 22, 6, 6, unlocked ? '#c78c1c' : '#2b2433');
    /* 左右堆叠大孔芝士块 */
    var chSides = [sx0 + 18, sx0 + sw0 - 54];
    for (var si0 = 0; si0 < 2; si0++){
      var stx = chSides[si0], sty = sy0 + sh0 - 44;
      mpBox(stx, sty, 36, 14, unlocked ? '#f2c144' : '#363042', '#1c1308', unlocked ? '#fff2a6' : null);
      mpRect(stx + 8, sty + 4, 6, 4, unlocked ? '#c4891a' : '#262130');
      mpRect(stx + 22, sty + 6, 4, 4, unlocked ? '#c4891a' : '#262130');
      mpBox(stx + 6, sty - 12, 24, 12, unlocked ? '#ffd866' : '#3d364a', '#1c1308', unlocked ? '#fff7c2' : null);
      mpRect(stx + 14, sty - 8, 6, 4, unlocked ? '#cc9220' : '#2b2536');
    }
    if (unlocked){
      for (var gl0 = 0; gl0 < 8; gl0++){
        if (((Math.floor(now / 260) + gl0) % 2) === 0) continue;
        var glx = mpSnap(sx0 + 18 + ((gl0 * 53) % Math.max(20, sw0 - 36)));
        var gly = mpSnap(sy0 + 26 + ((gl0 * 29) % Math.max(20, sh0 - 62)));
        ctx.fillStyle = '#fff3b0';
        ctx.fillRect(glx, gly, 2, 2);
      }
    }
  }

  /* 车间地面厚像素楼板（带暗顶线、亮高光边、像素地砖缝） */
  var flY = sy0 + sh0 - 30;
  mpRect(sx0, flY - 2, sw0, 2, '#120c1c');
  mpRect(sx0, flY, sw0, 30, unlocked ? ch.floorCol : '#231e33');
  mpRect(sx0, flY, sw0, 4, unlocked ? ch.trim : '#3d3654');
  mpRect(sx0, flY, sw0, 2, unlocked ? '#ffe8b8' : '#554d6e');
  for (var tx = sx0 + 24; tx < sx0 + sw0; tx += 32){
    mpRect(tx, flY + 4, 2, 26, 'rgba(12,8,20,0.42)');
    mpRect(tx + 2, flY + 4, 2, 26, 'rgba(255,255,255,0.06)');
  }
  ctx.restore();
}

/* 绘制与 B0～B8 16-bit 暖木画风完全统一的像素木梯（栗棕柔描边 + 暖橡木双扶手 + 圆木榫头横档 + 墙面柔投影） */
function drawPixelStaircase(xTop, yTop, xBot, yBot, unlocked){
  var outCol = unlocked ? '#472414' : '#251e33';
  var shdCol = unlocked ? '#8c4a20' : '#3c344f';
  var midCol = unlocked ? '#cc7e39' : '#564c6e';
  var hiCol  = unlocked ? '#f7c572' : '#766a91';
  var pegCol = unlocked ? '#ffe8ad' : '#968ab0';

  var halfW = 11;
  var railTopY = Math.round(yTop - 6);
  var railBotY = Math.round(yBot + 2);
  var totalDy = Math.max(16, railBotY - railTopY);
  var dxTotal = xBot - xTop;
  var steps = Math.max(6, Math.round(totalDy / 18));

  function railXAt(y){
    var u = Math.max(0, Math.min(1, (y - yTop) / Math.max(1, yBot - yTop)));
    return Math.round(xTop + dxTotal * u);
  }

  ctx.save();
  /* 1. 轻柔墙面投影（让木梯自然贴在 16-bit 房间墙面上） */
  ctx.fillStyle = 'rgba(20,11,10,0.32)';
  for (var py0 = railTopY; py0 <= railBotY; py0 += 2){
    var rx0 = railXAt(py0);
    ctx.fillRect(rx0 - halfW + 1, py0 + 2, 5, 2);
    ctx.fillRect(rx0 + halfW - 1, py0 + 2, 5, 2);
  }
  for (var si0 = 1; si0 < steps; si0++){
    var ry0 = Math.round(railTopY + (totalDy * si0) / steps);
    var cx0 = railXAt(ry0);
    ctx.fillRect(cx0 - halfW + 2, ry0 + 2, halfW * 2 - 2, 4);
  }

  /* 2. 暖木阶梯横档（先画横档再压双侧立柱，木榫衔接更自然） */
  for (var si = 1; si < steps; si++){
    var ry = Math.round(railTopY + (totalDy * si) / steps);
    var cx = railXAt(ry);
    var lx = cx - halfW + 1;
    var rw = halfW * 2 - 2;
    /* 栗棕暗描边 */
    ctx.fillStyle = outCol;
    ctx.fillRect(lx, ry - 2, rw, 7);
    /* 暖橡木上高光 + 中间木色 + 底阴影 */
    ctx.fillStyle = hiCol;
    ctx.fillRect(lx, ry - 1, rw, 1);
    ctx.fillStyle = midCol;
    ctx.fillRect(lx, ry, rw, 3);
    ctx.fillStyle = shdCol;
    ctx.fillRect(lx, ry + 3, rw, 1);
    /* 轻微木纹小高光点 */
    ctx.fillStyle = hiCol;
    ctx.fillRect(cx - 3 + ((si % 3) - 1) * 3, ry, 3, 1);
  }

  /* 3. 左右暖橡木立柱（1px 栗棕描边 + 高光 + 木色 + 暗面，按 2px 像素阶梯平滑衔接） */
  for (var py = railTopY; py <= railBotY; py += 2){
    var rx = railXAt(py);
    for (var side = -1; side <= 1; side += 2){
      var bx = rx + side * halfW - 2;
      ctx.fillStyle = outCol;
      ctx.fillRect(bx - 1, py, 6, 2);
      ctx.fillStyle = hiCol;
      ctx.fillRect(bx, py, 1, 2);
      ctx.fillStyle = midCol;
      ctx.fillRect(bx + 1, py, 2, 2);
      ctx.fillStyle = shdCol;
      ctx.fillRect(bx + 3, py, 1, 2);
    }
  }

  /* 4. 顶部圆润木柱帽 + 底部收口 + 每个横档两端的圆木榫钉 */
  for (var side2 = -1; side2 <= 1; side2 += 2){
    var topCapX = railXAt(railTopY) + side2 * halfW - 3;
    ctx.fillStyle = outCol;
    ctx.fillRect(topCapX, railTopY - 3, 7, 4);
    ctx.fillStyle = hiCol;
    ctx.fillRect(topCapX + 1, railTopY - 2, 5, 1);
    ctx.fillStyle = midCol;
    ctx.fillRect(topCapX + 1, railTopY - 1, 5, 1);

    var botCapX = railXAt(railBotY) + side2 * halfW - 3;
    ctx.fillStyle = outCol;
    ctx.fillRect(botCapX, railBotY, 7, 2);
  }
  ctx.fillStyle = pegCol;
  for (var si2 = 1; si2 < steps; si2++){
    var ry2 = Math.round(railTopY + (totalDy * si2) / steps);
    var cx2 = railXAt(ry2);
    ctx.fillRect(cx2 - halfW - 1, ry2, 2, 2);
    ctx.fillRect(cx2 + halfW - 1, ry2, 2, 2);
  }
  ctx.restore();
}

/* B0 顶部三连间（休息室 / 组装车间 / 小卖部）的无缝可点功能区与底部紧凑铭牌 */
function drawMapBuilding(x, y, w, h, kind, title, sub, alertText, onTap){
  var sx = mpSnap(x), sy = mpSnap(y), sw = mpSnap(w), sh = mpSnap(h);
  var bdCol = kind === 'team' ? '#8ce0a8' : (kind === 'fuse' ? '#7ec8f5' : '#f2b84b');

  ctx.save();
  /* 底部紧凑深紫像素铭牌条：紧贴地板上方（高于 B0→B1 楼梯起点，绝不被楼梯遮挡） */
  var tagH = 22, tagW = Math.max(54, sw - 12);
  var tagX = Math.round(sx + (sw - tagW) / 2);
  var tagY = sy + sh - tagH - 4;
  rr(tagX, tagY, tagW, tagH, 5);
  ctx.fillStyle = 'rgba(18,13,30,0.88)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = bdCol;
  ctx.stroke();
  txt(title, sx + sw / 2, tagY + 10.5, 9.5, '#fff5e0', 'center', true);
  txt(sub, sx + sw / 2, tagY + 19.5, 7.5, '#d5cbe8', 'center');

  if (alertText){
    var ap = 0.55 + 0.45 * Math.sin(performance.now() * 0.011);
    var aw = 50, ah = 16, ax = mpSnap(sx + (sw - aw) / 2), ay = sy + 4;
    ctx.globalAlpha = 0.80 + 0.20 * ap;
    mpBox(ax, ay, aw, ah, '#ffd166', '#331b12', '#fff7cc');
    txt(alertText, ax + aw / 2, ay + 11, 8, '#24150e', 'center', true);
  }
  ctx.restore();
  shopHit(sx, sy, sw, sh, onTap);
}

function drawMapPage(){
  HITS = [];
  var pad = L.pad;
  var now = performance.now();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();

  var maxLv = mapUnlockedLv();
  if (!MAP.selLv || MAP.selLv < 1) MAP.selLv = maxLv;
  if (MAP.selLv > maxLv) MAP.selLv = maxLv;

  var vpTop = 52;
  var footH = 62, footY = H - footH - 16;
  var vpBot = footY - 8;
  var vpH = Math.max(240, vpBot - vpTop);
  var innerX = pad + 4, innerW = W - (pad + 4) * 2;

  /* 纵深世界坐标（世界 Y=0 在大本营顶） */
  var totalCh = MAP_CHAPTERS.length;
  var totalLv = totalCh * 3;
  var campH = 186;
  var floorH = 156;
  var stairGap = 24;   /* 楼层之间留出楼梯过渡带 */
  var worldH = campH + totalCh * (floorH + stairGap) + 34;
  MAP.maxScroll = Math.max(0, worldH - vpH);

  /* 计算所有关卡在世界坐标里的脚底位置 (wx, wy) + 楼梯两端点 */
  var nodeWPos = {};
  var floorY = [];
  var stairInfo = []; /* stairInfo[ci] = 从第 ci 层下到第 ci+1 层的楼梯 */
  for (var ci = 0; ci < totalCh; ci++){
    var fyTop = campH + stairGap + ci * (floorH + stairGap);
    var walkY = fyTop + floorH - 30;  /* 地面踩踏线 */
    floorY[ci] = { top: fyTop, walkY: walkY };
    var rev = (ci % 2 === 1);
    for (var si = 0; si < 3; si++){
      var lv = ci * 3 + si + 1;
      var frac = rev ? [0.80, 0.50, 0.20][si] : [0.20, 0.50, 0.80][si];
      nodeWPos[lv] = {
        x: Math.round(innerX + innerW * frac),
        y: walkY,
        floor: ci
      };
    }
    if (ci < totalCh - 1){
      var onRight = (ci % 2 === 0);
      var stX = Math.round(innerX + innerW * (onRight ? 0.86 : 0.14));
      var stBotX = Math.round(innerX + innerW * (onRight ? 0.78 : 0.22));
      stairInfo[ci] = {
        topX: stX, topY: walkY,
        botX: stBotX, botY: fyTop + floorH + stairGap + floorH - 30
      };
    }
  }
  /* B0 大本营 → B1 入口楼梯（左侧） */
  var campFloorY = campH - 18;
  var campWalkY = campFloorY - 16;
  var entryStair = {
    topX: Math.round(innerX + innerW * 0.16), topY: campFloorY,
    botX: Math.round(innerX + innerW * 0.20), botY: floorY[0].walkY
  };

  /* 构造跨楼层走路路径（先走到楼梯口 → 沿台阶下/上楼 → 走到目标节点） */
  function buildWalkWaypoints(fromX, fromY, fromFloor, toX, toY, toFloor){
    var pts = [{ x: fromX, y: fromY }];
    var curF = fromFloor;
    while (curF !== toFloor){
      if (curF === -1 && toFloor >= 0){
        pts.push({ x: entryStair.topX, y: entryStair.topY });
        pts.push({ x: entryStair.botX, y: entryStair.botY, stair: true });
        curF = 0;
      } else if (curF >= 0 && toFloor === -1){
        while (curF > 0){
          var stUp = stairInfo[curF - 1];
          pts.push({ x: stUp.botX, y: stUp.botY });
          pts.push({ x: stUp.topX, y: stUp.topY, stair: true });
          curF--;
        }
        pts.push({ x: entryStair.botX, y: entryStair.botY });
        pts.push({ x: entryStair.topX, y: entryStair.topY, stair: true });
        curF = -1;
      } else if (curF < toFloor){
        var stDown = stairInfo[curF];
        pts.push({ x: stDown.topX, y: stDown.topY });
        pts.push({ x: stDown.botX, y: stDown.botY, stair: true });
        curF++;
      } else {
        var stUp2 = stairInfo[curF - 1];
        pts.push({ x: stUp2.botX, y: stUp2.botY });
        pts.push({ x: stUp2.topX, y: stUp2.topY, stair: true });
        curF--;
      }
    }
    pts.push({ x: toX, y: toY });
    return pts;
  }

  /* 首次进入且有刚通关走路任务 → 启动小仓鼠沿走廊/下楼梯走到下一关 */
  if (!MAP.walk && MAP.walkFromLv && MAP.walkToLv && !SHOP.event){
    var pFrom = nodeWPos[Math.min(totalLv, MAP.walkFromLv)] || nodeWPos[1];
    var pTo = nodeWPos[Math.min(totalLv, MAP.walkToLv)] || nodeWPos[totalLv];
    MAP.walkFromLv = 0;
    MAP.walkToLv = 0;
    MAP.autoScroll = true;
    var pts = buildWalkWaypoints(pFrom.x, pFrom.y, pFrom.floor, pTo.x, pTo.y, pTo.floor);
    mapStartWalkPath(pts, pFrom.floor !== pTo.floor ? 1150 : 720, function(){
      sfx('pick');
    });
  }

  /* 计算小仓鼠当前世界坐标 (hxW, hyW)：从 B0 房间出来时停在对应房间门口，否则停在所选关卡 */
  var _bW0 = Math.floor(innerW / 3);
  var roomAnchorPos = {
    team: { x: Math.round(innerX + _bW0 * 0.5), y: campWalkY, floor: -1 },
    fuse: { x: Math.round(innerX + _bW0 * 1.5), y: campWalkY, floor: -1 },
    shop: { x: Math.round(innerX + _bW0 * 2.5), y: campWalkY, floor: -1 }
  };
  var curAnchor = (MAP.atRoom && roomAnchorPos[MAP.atRoom])
    ? roomAnchorPos[MAP.atRoom]
    : (nodeWPos[Math.min(totalLv, MAP.selLv)] || nodeWPos[1]);
  var hxW = curAnchor.x, hyW = curAnchor.y, camY = curAnchor.y, facingLeft = false, walking = false, onStair = false;
  if (MAP.walk){
    var sm = mapSampleWalk(MAP.walk, now);
    hxW = sm.x; hyW = sm.y; camY = sm.y;
    facingLeft = sm.dx < -2;
    walking = true;
    onStair = sm.isStair;
    var hop = Math.abs(Math.sin(sm.prog * Math.PI * (onStair ? 10 : 6))) * (onStair ? 5 : 7);
    hyW -= hop;
    if (now - MAP.walk.lastStepAt > (onStair ? 85 : 120)){
      MAP.walk.lastStepAt = now;
      MAP.dust.push({ x: hxW, y: sm.y, t0: now });
      try { blip(onStair ? (300 + Math.random() * 50) : (380 + Math.random() * 60), 220, 26, 'triangle', 0.026); } catch (e) {}
    }
    if (sm.prog >= 1){
      var doneFn = MAP.walk.onDone;
      MAP.walk = null;
      if (doneFn) doneFn();
    }
  } else {
    hyW -= Math.abs(Math.sin(now * 0.0045)) * 2.5;
  }

  /* 镜头自动跟随小仓鼠：仅跟踪纯净路径坐标 camY（排除跳跃/呼吸抖动），并用与帧率无关的指数阻尼丝滑过渡 */
  var _tutM = activeShopTut();
  var _camDt = MAP.lastCamAt ? Math.min(0.05, Math.max(0.004, (now - MAP.lastCamAt) / 1000)) : 0.016;
  MAP.lastCamAt = now;
  var _camK = 1 - Math.exp(-(MAP.walk ? 7.5 : 9.5) * _camDt);
  if (_tutM && !MAP.walk){
    MAP.scrollY += (0 - MAP.scrollY) * _camK;
  } else if (MAP.autoScroll || MAP.walk){
    var wantScroll = Math.max(0, Math.min(MAP.maxScroll, camY - vpH * 0.54));
    var diffScroll = wantScroll - MAP.scrollY;
    if (Math.abs(diffScroll) < 0.4){
      MAP.scrollY = wantScroll;
      if (!MAP.walk) MAP.autoScroll = false;
    } else {
      MAP.scrollY += diffScroll * _camK;
    }
  }
  MAP.scrollY = Math.max(0, Math.min(MAP.maxScroll, MAP.scrollY));
  var _syFloat = vpTop - MAP.scrollY;
  var syOff = Math.round(_syFloat);
  var _syFrac = _syFloat - syOff;

  /* ================= 裁剪视口：绘制整栋纵深地下工厂地图 ================= */
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, vpTop, W, vpH);
  ctx.clip();
  /* 亚像素平移补偿：保持内部网格严格对齐的同时，消除滚动时的 1px 阶梯抖动 */
  ctx.translate(0, _syFrac);

  /* 工厂左右承重像素混凝土墙体（带铆钉与暗描边） */
  mpRect(pad, syOff, W - pad * 2, worldH, '#120c1c');
  mpRect(pad + 2, syOff + 2, W - pad * 2 - 4, worldH - 4, '#241c36');
  for (var rvY = syOff + 14; rvY < syOff + worldH - 10; rvY += 28){
    mpRect(pad + 2, rvY, 2, 2, '#5e527d');
    mpRect(W - pad - 4, rvY, 2, 2, '#5e527d');
  }

  /* --- B0：顶部「仓鼠大本营」一体化三连间 16-bit 像素横剖面 --- */
  var campY = mpSnap(syOff + 6);
  var campRoomH = Math.max(24, (syOff + campFloorY) - campY);
  var campBgImg = (typeof artFromMap === 'function' && typeof unitArtMap === 'function')
    ? artFromMap(unitArtMap(), ['stage-bg-0']) : null;
  if (campBgImg && campBgImg.width > 0 && campBgImg.height > 0){
    ctx.save();
    ctx.beginPath();
    ctx.rect(innerX, campY, innerW, campRoomH);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    /* 严格按宽度 100% 铺满（左右零裁切），保证 休息室 / 组装车间 / 小卖部 严格 1/3 对齐 */
    var cSc = innerW / campBgImg.width;
    var cDw = innerW;
    var cDh = Math.round(campBgImg.height * cSc);
    var cDx = innerX;
    var cDy = Math.round(campY + Math.min(0, (campRoomH - cDh) * 0.32));
    ctx.drawImage(campBgImg, 0, 0, campBgImg.width, campBgImg.height, cDx, cDy, cDw, cDh);
    /* 极轻顶边投影，不盖灰雾，完整保留明亮温馨的 16-bit 三连间色彩 */
    ctx.fillStyle = 'rgba(10,6,18,0.18)';
    ctx.fillRect(innerX, campY, innerW, 4);
    ctx.restore();
  } else {
    mpRect(innerX, campY, innerW, campH - 8, '#281f3b');
  }
  /* 大厅暖木像素地板（暗顶线 + 亮高光 + 地砖接缝） */
  mpRect(innerX, syOff + campFloorY - 2, innerW, 2, '#120c1c');
  mpRect(innerX, syOff + campFloorY, innerW, 18, '#5a3a24');
  mpRect(innerX, syOff + campFloorY, innerW, 4, '#c2854c');
  mpRect(innerX, syOff + campFloorY, innerW, 2, '#ffe0a8');
  for (var ftx = innerX + 24; ftx < innerX + innerW; ftx += 32){
    mpRect(ftx, syOff + campFloorY + 4, 2, 14, 'rgba(12,8,20,0.42)');
  }
  mpBox(innerX + 6, campY + 2, 172, 18, 'rgba(27,19,41,0.88)', '#e8b36b', '#fff0c4');
  txt('B0 · 仓鼠大本营（点房间进入）', innerX + 92, campY + 14, 8.5, '#fff3d6', 'center', true);
  if (typeof window !== 'undefined' && window.GAME && typeof window.GAME.openGameClub === 'function'){
    var gcW0 = 58, gcH0 = 18, gcX0 = innerX + innerW - gcW0 - 6, gcY0 = campY + 2;
    mpBox(gcX0, gcY0, gcW0, gcH0, 'rgba(54,32,78,0.92)', '#ffd166', '#fff2b8');
    txt('★ 游戏圈', gcX0 + gcW0 / 2, gcY0 + 12.5, 8.5, '#ffe89c', 'center', true);
    if (gcY0 + gcH0 >= vpTop && gcY0 <= vpBot){
      shopHit(gcX0, gcY0, gcW0, gcH0, function(){
        sfx('tap');
        window.GAME.openGameClub();
      });
    }
  }

  /* 三个无缝功能区严格 1:1 对齐三连间（左 1/3 休息室 · 中 1/3 组装车间 · 右 1/3 小卖部） */
  var bW = Math.floor(innerW / 3), bH = campRoomH - 20, bY = campY + 20;
  var bX0 = innerX, bX1 = innerX + bW, bX2 = innerX + bW * 2;

  var anyGearAlert = false;
  if (typeof ratHasUnseenGear === 'function'){
    for (var ri = 0; ri < SHOP.rats.length; ri++){
      if (ratHasUnseenGear(ri)){ anyGearAlert = true; break; }
    }
  }

  /* 只有在视口内才注册建筑点击（避免滚出屏幕误点） */
  var curFloorNow = curAnchor.floor;
  function registerBuilding(bx, by, kind, title, sub, alertTxt, onArrive){
    drawMapBuilding(bx, by, bW, bH, kind, title, sub, alertTxt, function(){
      if (by + bH < vpTop || by > vpBot) return;
      if (MAP.walk) return;
      sfx('tap');
      MAP.autoScroll = true;
      var targetWX = bx + bW / 2, targetWY = campWalkY;
      var enterRoom = function(){ MAP.atRoom = kind; onArrive(); };
      if (curFloorNow === -1 && Math.abs(targetWX - curAnchor.x) < 12){
        enterRoom();
        return;
      }
      var ptsB = buildWalkWaypoints(curAnchor.x, curAnchor.y, curFloorNow, targetWX, targetWY, -1);
      var durB = curFloorNow === -1
        ? Math.max(160, Math.min(480, Math.abs(targetWX - curAnchor.x) * 2.2))
        : Math.min(1450, 420 + (curFloorNow + 1) * 260);
      mapStartWalkPath(ptsB, durB, enterRoom);
    });
  }
  registerBuilding(bX0, bY, 'team', '休息室', '队伍 · 战' + squadOnCount() + '/' + fieldCap(), anyGearAlert ? '可转职!' : '', function(){
    SHOP.page = ''; SHOP.mainTab = 'team';
  });
  registerBuilding(bX1, bY, 'fuse', '组装车间', '合体 / 继承', '', function(){
    SHOP.page = 'fuse'; FUSE.result = null; FUSE.main = -1; FUSE.sub = -1;
  });
  registerBuilding(bX2, bY, 'shop', '小卖部', '货架 / 抽卡', '', function(){
    SHOP.page = ''; SHOP.mainTab = 'shop';
  });

  if (_tutM && !MAP.walk){
    if (_tutM.pulse === 'shop') setTutTarget(bX2, bY, bW, bH, _tutM.key === 'gacha' ? '进小卖部去抽卡' : '点这里进小卖部');
    else if (_tutM.pulse === 'team' || _tutM.pulse === 'detail' || _tutM.pulse === 'combo'){
      setTutTarget(bX0, bY, bW, bH, _tutM.key === 'combo' ? '进休息室看合击' : '点这里进休息室');
    } else if (_tutM.pulse === 'fuse'){
      setTutTarget(bX1, bY, bW, bH, '点这里进组装车间');
    }
  }

  /* --- B1 ~ B8：独立主题车间剖面（纯像素程序化绘制，零新增贴图） --- */
  for (var ci2 = 0; ci2 < totalCh; ci2++){
    var fy = floorY[ci2].top + syOff;
    if (fy + floorH < vpTop - 30 || fy > vpBot + 30) continue;
    var chUnlocked = maxLv >= ci2 * 3 + 1;
    drawWorkshopScenery(ci2, innerX, fy, innerW, floorH, chUnlocked, now);
  }

  /* --- 连接上下楼层的像素楼梯（B0→B1、B1→B2…B7→B8） --- */
  drawPixelStaircase(entryStair.topX, entryStair.topY + syOff, entryStair.botX, entryStair.botY + syOff, true);
  for (var si2 = 0; si2 < totalCh - 1; si2++){
    var st = stairInfo[si2];
    if (st.botY + syOff < vpTop - 40 || st.topY + syOff > vpBot + 40) continue;
    drawPixelStaircase(st.topX, st.topY + syOff, st.botX, st.botY + syOff, maxLv >= (si2 + 1) * 3 + 1);
  }

  /* --- 车间像素铭牌（绘制在楼梯上层且水平居中，绝不被左右楼梯遮挡） --- */
  for (var ciLbl = 0; ciLbl < totalCh; ciLbl++){
    var chL = MAP_CHAPTERS[ciLbl] || MAP_CHAPTERS[0];
    var fyL = floorY[ciLbl].top + syOff;
    if (fyL + floorH < vpTop - 30 || fyL > vpBot + 30) continue;
    var unL = maxLv >= ciLbl * 3 + 1;
    var lblTxt = chL.floor + ' · ' + chL.name + (unL ? '' : '（未解锁）');
    var signW = unL ? 118 : 156, signH = 20;
    var signX = mpSnap(innerX + innerW / 2 - signW / 2);
    var signY = mpSnap(fyL + 4);
    mpBox(signX, signY, signW, signH, '#161024', unL ? chL.accent : '#554d6e', unL ? '#fff3cc' : null);
    txt(lblTxt, signX + signW / 2, signY + 13.5, 9, unL ? chL.accent : '#8b82a6', 'center', true);
  }

  /* --- 同层地板像素虚线 + 24 个纯像素立体站台节点 --- */
  var lvTable = (RULES && RULES.rpg && RULES.rpg.levels) || [];
  var slotUnlockHint = { 2: '3人位', 4: '4人位', 7: '5人位' };
  for (var ci3 = 0; ci3 < totalCh; ci3++){
    var lvA = ci3 * 3 + 1, lvC = ci3 * 3 + 3;
    var pA = nodeWPos[lvA], pC = nodeWPos[lvC];
    var dashY = mpSnap(pA.y + syOff + 6);
    if (dashY < vpTop - 20 || dashY > vpBot + 20) continue;
    var minX = mpSnap(Math.min(pA.x, pC.x)), maxX = mpSnap(Math.max(pA.x, pC.x));
    var dashCol = (maxLv > lvA) ? '#ffd98a' : '#4a4361';
    for (var dxP = minX; dxP < maxX; dxP += 10){
      mpRect(dxP, dashY, 6, 2, dashCol);
    }
  }

  for (var lv2 = 1; lv2 <= totalLv; lv2++){
    var np = nodeWPos[lv2];
    var sx = mpSnap(np.x), sy = mpSnap(np.y + syOff);
    if (sy < vpTop - 50 || sy > vpBot + 50) continue;
    var cfg = lvTable[lv2 - 1] || {};
    var isBoss = (lv2 % 3 === 0);
    var isCleared = lv2 < maxLv;
    var isFrontier = lv2 === maxLv;
    var isLocked = lv2 > maxLv;
    var isSel = lv2 === MAP.selLv;
    var code = stageCodeOf(lv2);
    var nm = String(cfg.name || ('第' + lv2 + '关'));
    if (nm.length > 5) nm = nm.slice(0, 5);

    ctx.save();
    /* 像素发光外环（当前选中或最新可打关卡，2 帧离散闪烁） */
    if (isFrontier || isSel){
      var pulseOn = (Math.floor(now / 260) % 2) === 0;
      mpOvalPad(sx, sy + 4, pulseOn ? 32 : 28, pulseOn ? 10 : 8,
        pulseOn ? 'rgba(255,209,102,0.34)' : 'rgba(255,209,102,0.20)', null, null, 'rgba(255,209,102,0.12)');
    }
    /* 纯像素阶梯金属站台圆盘（3D 立体厚边 + 暗外框 + 左上像素高光） */
    var padFill = isLocked ? '#29223b' : (isSel ? '#ffd166' : (isCleared ? '#4ca86c' : (isBoss ? '#c93b4b' : '#6c5a99')));
    var padHi = isLocked ? '#3e3554' : (isSel ? '#fff7cc' : (isCleared ? '#9ef0b8' : (isBoss ? '#ff8f8f' : '#a896d6')));
    var padRim = isLocked ? '#1b1629' : (isSel ? '#b87d24' : (isCleared ? '#2b6b42' : (isBoss ? '#7a1c28' : '#3f335e')));
    mpOvalPad(sx, sy + 4, 24, 8, padFill, padHi, padRim, '#120c1c');

    /* 站台上方像素 Boss / 里程碑旗帜 */
    if (isBoss){
      mpBox(sx - 20, sy - 44, 40, 16, isLocked ? '#38222a' : '#8a1e2c', isLocked ? '#66404a' : '#ff8c78', isLocked ? null : '#ffd1b3');
      txt('BOSS', sx, sy - 33, 7.5, isLocked ? '#8c6a74' : '#ffe6b3', 'center', true);
    } else if (slotUnlockHint[lv2]){
      mpBox(sx - 20, sy - 44, 40, 16, isCleared ? '#1e4d32' : '#3a2f16', isCleared ? '#7be098' : '#ffd166', isCleared ? '#c7ffd9' : '#fff3b8');
      txt(slotUnlockHint[lv2], sx, sy - 33, 7.5, isCleared ? '#b8ffd0' : '#ffe699', 'center', true);
    }

    /* 地板上的像素站点铭牌 */
    var tagW = 88, tagH = 18;
    mpBox(sx - tagW / 2, sy + 12, tagW, tagH,
      isSel ? '#3b2b12' : '#161024',
      isSel ? '#ffd166' : (isCleared ? '#5ea675' : '#4a4361'),
      isSel ? '#fff3b8' : null);
    var mark = isCleared ? '✓ ' : (isLocked ? '锁 ' : '');
    txt(mark + code + ' ' + nm, sx, sy + 24, 8.2,
        isLocked ? '#6c6482' : (isSel ? '#ffe699' : (isCleared ? '#b8ffd0' : '#e6defa')), 'center', isSel);
    ctx.restore();

    if (!isLocked && sy > vpTop - 20 && sy < vpBot + 20){
      (function(targetLv, tNode){
        shopHit(sx - 44, sy - 38, 88, 66, function(){
          if (MAP.walk) return;
          if (!MAP.atRoom && MAP.selLv === targetLv){ sfx('tap'); return; }
          sfx('tap');
          var fromF = curAnchor.floor;
          MAP.selLv = targetLv;
          MAP.atRoom = '';
          MAP.autoScroll = true;
          var ptsN = buildWalkWaypoints(curAnchor.x, curAnchor.y, fromF, tNode.x, tNode.y, tNode.floor);
          var fDiff = Math.abs(fromF - tNode.floor);
          mapStartWalkPath(ptsN, fDiff > 0 ? Math.min(1450, 480 + fDiff * 300) : 340, null);
        });
      })(lv2, np);
    }
  }

  /* 全通后：最底层 B8 底部无尽夜班像素传送门 */
  if (maxLv > totalLv){
    var exY = mpSnap(floorY[totalCh - 1].top + floorH + 6 + syOff);
    mpBox(innerX + 14, exY, innerW - 28, 24, MAP.selLv > totalLv ? '#5c3816' : '#2a203e', '#ffd166', '#fff0b3');
    txt('★ 地下深层无尽夜班 · 第 ' + maxLv + ' 关（点此挑战）', W / 2, exY + 15.5, 9.5, '#ffd98a', 'center', true);
    if (exY > vpTop && exY < vpBot){
      shopHit(innerX + 14, exY, innerW - 28, 24, function(){ MAP.selLv = maxLv; MAP.atRoom = ''; sfx('tap'); });
    }
  }

  /* --- 像素方块尘土粒子 + 走路/下楼梯的小仓鼠 --- */
  for (var di = MAP.dust.length - 1; di >= 0; di--){
    var d0 = MAP.dust[di];
    var ageD = (now - d0.t0) / 360;
    if (ageD >= 1){ MAP.dust.splice(di, 1); continue; }
    var dSz = ageD < 0.5 ? 4 : 2;
    ctx.save();
    ctx.globalAlpha = (1 - ageD) * 0.8;
    mpRect(d0.x - dSz / 2, d0.y + syOff + 2 - ageD * 6, dSz, dSz, '#ffe8be');
    ctx.restore();
  }

  var leadRat = (SHOP.rats && SHOP.rats[SHOP.squad[0] >= 0 ? SHOP.squad[0] : 0]) || { line: 'none', tier: 1 };
  var hImg = (typeof ratArt64 === 'function') ? ratArt64(leadRat) : null;
  var hsX = mpSnap(hxW), hsY = mpSnap(hyW + syOff);
  ctx.save();
  /* 像素化脚底阴影 */
  mpOvalPad(hsX, hsY + 4, 12, 4, 'rgba(10,6,18,0.55)', null, null, 'rgba(10,6,18,0.25)');
  ctx.translate(hsX, hsY - 14);
  if (facingLeft) ctx.scale(-1, 1);
  if (hImg){
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(hImg, -20, -20, 40, 40);
  } else {
    mpRect(-10, -10, 20, 20, '#f0b86e');
  }
  ctx.restore();

  /* 右侧像素电梯井滚动条指示器 */
  if (MAP.maxScroll > 10){
    var sbH = Math.max(28, mpSnap(vpH * (vpH / worldH)));
    var sbY = mpSnap(vpTop + (vpH - sbH) * (MAP.scrollY / MAP.maxScroll));
    mpRect(W - pad, vpTop + 4, 4, vpH - 8, '#140e1f');
    mpRect(W - pad, sbY, 4, sbH, '#d9a441');
    mpRect(W - pad, sbY, 2, sbH, '#fff0b3');
  }
  ctx.restore(); /* 结束裁剪视口 */

  /* ================= 固定顶栏 ================= */
  ctx.fillStyle = 'rgba(20,15,32,0.95)';
  ctx.fillRect(0, 0, W, vpTop);
  ctx.fillStyle = 'rgba(232,172,80,0.32)';
  ctx.fillRect(0, vpTop - 1, W, 1);

  var hY = 34;
  var curChIdx = Math.min(totalCh - 1, Math.max(0, Math.ceil(Math.min(totalLv, MAP.selLv) / 3) - 1));
  var curCh = MAP_CHAPTERS[curChIdx];
  txt('工厂地图', pad, hY, Math.round(W * 0.044), C.ink, 'left', true);
  txt(curCh.floor + '·' + curCh.name + '  上下滑动看全厂', pad + 82, hY - 1, 9, curCh.accent, 'left', true);

  var ms = 24, mx = W - pad - ms, my = hY - 17;
  if (typeof drawMuteBtn === 'function') drawMuteBtn(mx, my, ms);
  shopHit(mx, my, ms, ms, function(){ if (typeof toggleAudioMute === 'function') toggleAudioMute(); });
  txt('金币 ' + SHOP.coins, mx - 10, hY, Math.round(W * 0.037), '#ffd166', 'right', true);

  /* ================= 固定底栏：选中关卡说明 + 金色「出战 ▶」 ================= */
  ctx.fillStyle = 'rgba(20,15,32,0.96)';
  ctx.fillRect(0, vpBot, W, H - vpBot);
  var campW = W - pad * 2;
  var goW = 114, infoW = campW - goW - 10;
  var selCfg = lvTable[(MAP.selLv - 1) % Math.max(1, lvTable.length)] || {};
  var isReplay = MAP.selLv < maxLv;

  pxPanel(pad, footY, infoW, footH, 'rgba(30,23,46,.95)', 'rgba(232,172,80,.42)', 1.2);
  var rwPrev = levelRewardPreview(MAP.selLv);
  syncDailyCoins();
  txt(stageCodeOf(MAP.selLv) + ' · ' + (selCfg.name || ('第' + MAP.selLv + '关')),
      pad + 10, footY + 21, 11, '#ffd98a', 'left', true);
  txt((rwPrev.isBoss ? 'BOSS +' : '预计 +') + rwPrev.maxWin + '金',
      pad + infoW - 8, footY + 21, 9, rwPrev.isBoss ? '#ff8b8b' : '#ffd166', 'right', true);
  var briefStr = selCfg.brief || (selCfg.mod && selCfg.mod.note) || '击败来袭鼠群，守护零食工厂！';
  if (briefStr.length > 16) briefStr = briefStr.slice(0, 16) + '…';
  txt(briefStr, pad + 10, footY + 39, 9, '#cfc5e8', 'left');
  if (isReplay){
    txt('已通关 · 可重刷', pad + 10, footY + 54, 8, '#8be0a8', 'left', true);
  } else if (SHOP.nextBuff && SHOP.nextBuff.label){
    txt('祝福：' + SHOP.nextBuff.label, pad + 10, footY + 54, 8, '#ffd166', 'left', true);
  }
  var dFull = (SHOP.dailyCoins | 0) >= DAILY_COIN_CAP;
  txt('今日 ' + (SHOP.dailyCoins | 0) + '/' + DAILY_COIN_CAP,
      pad + infoW - 8, footY + 54, 8, dFull ? '#f29979' : '#a89fc4', 'right', true);

  var goX = pad + infoW + 10;
  pxBtn(goX, footY, goW, footH, C.amber, '#9c5f18', '#ffe4a8', true);
  txt(isReplay ? '重刷 ▶' : '出战 ▶', goX + goW / 2, footY + 35, 15, '#24150e', 'center', true);
  shopHit(goX, footY, goW, footH, function(){
    sfx('pick');
    startMapLevel(MAP.selLv);
  });
}

draw = function(){
  if (S.phase !== 'shop'){ _shopDraw(); return; }
  TUT_TARGET = null;
  var where = SHOP.codex ? "codex"
    : (SHOP.page === 'map' ? 'map'
    : (SHOP.page === 'gacha' ? 'gacha'
    : (SHOP.page === 'fuse' ? 'fuse'
    : (SHOP.page === 'rat' ? 'rat'
    : (SHOP.page === 'box' ? 'box' : 'team')))));
  var scene = where === "codex" ? drawCodex
    : (where === 'map' ? drawMapPage
    : (where === 'gacha' ? drawGacha
    : (where === 'fuse' ? drawFuse
    : (where === 'rat' ? drawRatDetail
    : (where === 'box' ? drawBoxPage : drawShop)))));
  try {
    if (SAFE_TOP || SAFE_BOT){
      ctx.save();
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, W, H + SAFE_TOP + SAFE_BOT);
      ctx.translate(0, SAFE_TOP);
      scene();
      if (SHOP.event) drawFactoryEvent();
      else if (SHOP.comboGuide) drawComboGuideModal();
      else drawShopTutBar();
      ctx.restore();
    } else {
      scene();
      if (SHOP.event) drawFactoryEvent();
      else if (SHOP.comboGuide) drawComboGuideModal();
      else drawShopTutBar();
    }
  } catch (e) {
    try { ctx.restore(); } catch (e2) {}
    try { console.warn("shop draw failed:", where, e && e.message); } catch (e2) {}
    shopRecover(where);
    try { drawShop(); } catch (e3) {}
  }
};

/* ---------- 7.5 图鉴：五职业 × 四阶（含手里那把武器） ---------- */
function codexRows(){
  var rows = [];
  for (var i = 0; i < CLASS_LINES.length; i++){
    var line = CLASS_LINES[i];
    var cells = [];
    for (var t = 1; t <= 4; t++){
      var id = t === 1 ? 'worker' : (line + '-' + t);
      var def = ROSTER[id] || {};
      cells.push({
        line: line, tier: t,
        name: t === 1 ? '工鼠' : (def.name || ''),
        weapon: t === 1 ? '拳头' : ((WEAPON_NAME[line] || [])[t - 1] || ''),
        hp: def.hp || 0,
        atk: def.act ? (def.act.kind === 'heal' ? '治疗' + def.act.dmg : def.act.dmg) : (def.baseDmg || 0)
      });
    }
    rows.push({ line: line, label: CLASS_NAME[line], cells: cells });
  }
  return rows;
}
window.__codex = codexRows;

/* ---------- 图鉴 · 天赋页（P0） ---------- */
var TALENT_FIELD_NAME = {
  dr: '减伤', heal: '击杀回血', atk: '攻速', pierce: '穿甲', crit: '暴击',
  burn: '灼烧/秒', stack: '层数', amp: '易伤',
  overflow: '溢出转盾', armor: '盾上限', haste: '攻速'
};

function talentLevelText(def, lv){
  if (!def || !def.levels || !def.levels[lv - 1]) return '—';
  var o = def.levels[lv - 1], parts = [];
  for (var k in o){
    var v = o[k];
    var label = TALENT_FIELD_NAME[k] || k;
    if (k === 'dr' || k === 'pierce' || k === 'crit' || k === 'atk' || k === 'amp' || k === 'haste'){
      parts.push(label + ' +' + Math.round(v * 100) + '%');
    } else {
      parts.push(label + ' ' + v);
    }
  }
  return parts.join(' · ');
}

function drawCodexTalents(pad){
  var top = 64, rowH = 104, gap = 10;
  var lines = ['tank', 'blade', 'shot', 'hex', 'care'];
  for (var i = 0; i < lines.length; i++){
    var id = lines[i];
    var def = (TALENT_DEF || {})[id] || {};
    var y = top + i * (rowH + gap);
    rr(pad, y, W - pad * 2, rowH, 12);
    ctx.fillStyle = 'rgba(34,27,48,.88)'; ctx.fill();
    ctx.strokeStyle = 'rgba(232,172,80,.42)'; ctx.lineWidth = 1; ctx.stroke();

    var hasT = drawTalentIcon(id, pad + 20, y + 20, 20);
    txt((LINE_NAME[id] || id) + ' · ' + (def.name || ''), pad + (hasT ? 36 : 12), y + 24,
        Math.round(W * 0.036), '#ffd98a', 'left', true);
    txt('槽1 必带 · 槽2/3 可跨职业', W - pad - 12, y + 23,
        Math.max(9, Math.round(W * 0.023)), '#a89ec0', 'right');

    /* Ⅰ/Ⅱ/Ⅲ 各一行，完整显示 */
    for (var lv = 1; lv <= 3; lv++){
      var ly = y + 46 + (lv - 1) * 20;
      txt('ⅠⅡⅢ'.charAt(lv - 1), pad + 14, ly, Math.max(10, Math.round(W * 0.026)), '#ffd98a', 'left', true);
      txt(talentLevelText(def, lv), pad + 34, ly,
          Math.max(10, Math.round(W * 0.025)), C.ink, 'left');
    }
  }
  txt('等级概率：Ⅰ 62% · Ⅱ 30% · Ⅲ 8%（Ⅲ 级抽到会全屏播报）',
      pad, top + 5 * (rowH + gap) + 12, Math.max(10, Math.round(W * 0.025)), '#b5acc9', 'left');
}


function drawCodexSkills(pad){
  var ids = Object.keys(skillTable());
  var top = 64, rowH = 50, gap = 7;
  var shown = Math.min(ids.length, 11);
  for (var i = 0; i < shown; i++){
    var id = ids[i];
    var d = skillTable()[id];
    var y = top + i * (rowH + gap);
    rr(pad, y, W - pad * 2, rowH, 10);
    ctx.fillStyle = 'rgba(34,27,48,.86)'; ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = d.kind === 'mag' ? 'rgba(143,184,255,.42)'
      : (d.kind === 'buff' ? 'rgba(121,201,138,.42)' : 'rgba(255,179,122,.42)');
    ctx.stroke();
    var col = d.kind === 'mag' ? '#8fb8ff' : (d.kind === 'buff' ? '#79c98a' : '#ffb37a');
    /* 技能图标（codex2 出的 11 张）+ 名称 */
    var hasIc = drawSkillIcon(id, pad + 23, y + 25, 28);
    var tx = pad + (hasIc ? 44 : 12);
    txt(d.name || id, tx, y + 20, Math.max(11, Math.round(W * 0.029)), col, 'left', true);
    txt(skillKindLabel(d.kind), pad + W - pad * 2 - 10, y + 20,
        Math.max(9, Math.round(W * 0.023)), '#b5acc9', 'right', true);
    var t2 = (d.targets || []).join(' / ');
    var c2 = (d.cd || []).map(function(v){ return Math.round(v / 1000) + 's'; }).join(' / ');
    txt('目标 ' + t2 + ' · 冷却 ' + c2, tx, y + 39,
        Math.max(9, Math.round(W * 0.022)), '#a89ec0', 'left');
    txt(d.desc || '', pad + W - pad * 2 - 10, y + 39,
        Math.max(9, Math.round(W * 0.022)), '#cfc6e2', 'right');
  }
}


function drawCodex(){
  HITS = [];
  var pad = L.pad;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();
  SHOP.codexPage = SHOP.codexPage | 0;
  var pageName = ['图鉴 · 五职业 × 四阶', '图鉴 · 天赋', '图鉴 · 技能'][SHOP.codexPage | 0] || '图鉴';
  txt(pageName, pad, 39,
      Math.round(W * 0.044), C.ink, 'left', true);
  /* 顶栏按钮：统一在 y=16, h=34，和下方内容拉开安全间距 */
  var tbw = 64, tbh = 34;
  var tbx = W - pad - tbw, tby = 16;
  var bbw = 54;
  rr(tbx - bbw - 8, tby, bbw, tbh, 12);
  ctx.fillStyle = 'rgba(42,34,58,.92)'; ctx.fill();
  ctx.strokeStyle = 'rgba(199,182,255,.5)'; ctx.lineWidth = 1; ctx.stroke();
  txt('返回', tbx - bbw - 8 + bbw / 2, tby + 22, Math.max(10, Math.round(W * 0.027)), C.ink, 'center', true);
  shopHit(tbx - bbw - 8, tby, bbw, tbh, function(){
    SHOP.codex = false; SHOP.codexPage = 0;
    if (SHOP.codexFromTitle){ SHOP.codexFromTitle = false; S.phase = 'title'; }
    sfx('tap');
  });
  rr(tbx, tby, tbw, tbh, 12);
  ctx.fillStyle = SHOP.codexPage ? C.amber : 'rgba(232,172,80,.2)'; ctx.fill();
  ctx.strokeStyle = 'rgba(232,172,80,.75)'; ctx.lineWidth = 1; ctx.stroke();
  var nextName = ['天赋', '技能', '形态'][SHOP.codexPage | 0] || '天赋';
  txt(nextName, tbx + tbw / 2, tby + 22,
      Math.max(10, Math.round(W * 0.027)), SHOP.codexPage ? '#241d2e' : '#ffd98a', 'center', true);
  shopHit(tbx, tby, tbw, tbh, function(){
    SHOP.codexPage = ((SHOP.codexPage | 0) + 1) % 3;
    sfx('tap');
  });
  if ((SHOP.codexPage | 0) === 1){
    drawCodexTalents(pad);
    return;
  }
  if ((SHOP.codexPage | 0) === 2){
    drawCodexSkills(pad);
    return;
  }
  /* 收集进度：放在顶栏下方独立一行，绝不压卡片 */
  var owned = {};
  (SHOP.rats || []).forEach(function(r){ owned[(r.line || "none") + "-" + (r.tier || 1)] = 1; });
  (boxList() || []).forEach(function(r){ owned[(r.line || "none") + "-" + (r.tier || 1)] = 1; });
  var ownedN = 0, totalN = 0;
  for (var oi = 0; oi < 5; oi++){ for (var ot = 2; ot <= 4; ot++){ totalN++; if (owned[["tank","blade","shot","hex","care"][oi] + "-" + ot]) ownedN++; } }
  txt('已收集 ' + ownedN + '/' + totalN + ' 形态', W - pad, 66, Math.max(10, Math.round(W * 0.026)), '#ffd98a', 'right', true);
  var rows = codexRows();
  var top = 84, gapX = 6, gapY = 16;
  var cw = Math.round((W - pad * 2 - gapX * 3) / 4), chh = 106;
  for (var r = 0; r < rows.length; r++){
    var y = top + r * (chh + gapY);
    txt(rows[r].label, pad + 2, y - 4, 10, '#ffd98a', 'left', true);
    for (var c = 0; c < rows[r].cells.length; c++){
      var cell = rows[r].cells[c];
      var x = pad + c * (cw + gapX);
      var hasOwned = !!owned[cell.line + '-' + cell.tier];
      rr(x, y, cw, chh, 10);
      ctx.fillStyle = hasOwned ? 'rgba(42,34,58,.9)' : 'rgba(28,22,40,.84)'; ctx.fill();
      ctx.strokeStyle = hasOwned ? 'rgba(232,172,80,.62)' : (c === 0 ? 'rgba(255,255,255,.12)' : 'rgba(232,172,80,.28)');
      ctx.lineWidth = hasOwned ? 1.5 : 1; ctx.stroke();
      /* 优先画 64×64 像素立绘，缺失时退回矢量仓鼠 */
      var pxImg = (typeof ratArt64 === 'function') ? ratArt64({ line: c === 0 ? 'none' : cell.line, tier: cell.tier }) : null;
      if (pxImg){
        ctx.save(); ctx.imageSmoothingEnabled = false;
        var ps = 44;
        ctx.drawImage(pxImg, Math.round(x + (cw - ps) / 2), Math.round(y + 6), ps, ps);
        ctx.restore();
      } else {
        var artS = 28;
        drawHamsterArt(x + cw / 2 - artS * 0.75, y + 10, artS,
                       { line: cell.line, cls: cell.line, tier: cell.tier, name: cell.name });
        drawWeapon(cell.line, cell.tier, x + cw / 2 + 4, y + 34, 32, 1, 0, false);
      }
      txt(cell.name, x + cw / 2, y + 64, 10, C.ink, 'center', true);
      txt(cell.weapon || '—', x + cw / 2, y + 80, 9, '#b5acc9', 'center');
      txt('HP ' + cell.hp + ' · ' + cell.atk, x + cw / 2, y + 96, 9, '#9d93b5', 'center');
      if (hasOwned){
        var bw3 = 28, bh3 = 13, bx3 = x + cw - bw3 - 4, by3 = y + 4;
        rr(bx3, by3, bw3, bh3, 6);
        ctx.fillStyle = 'rgba(121,201,138,.9)'; ctx.fill();
        txt('已有', bx3 + bw3 / 2, by3 + 10, 8, '#12301c', 'center', true);
      }
    }
  }
  /* 底部一行精简提示 */
  var noteY = top + rows.length * (chh + gapY) + 4;
  if (noteY + 26 < H){
    txt('列位直连：消哪一列零食，就优先喂给正上方仓鼠',
        pad, noteY, Math.max(9, Math.round(W * 0.025)), '#a89ec0', 'left');
    txt('战斗里：花生→技能充能 · 饼干→个人护盾 · 瓜子→攻击+25%',
        pad, noteY + 16, Math.max(9, Math.round(W * 0.025)), '#a89ec0', 'left');
  }
}

/* ================= 抽奖页（独立页面） ================= */
var GACHA_TAB = 'rat';                 /* 'rat' | 'item' */
var GACHA_FLASH = { t0: 0, text: '', tier: 0 };

function gachaBackBtn(pad){
  var bw = 58, bh = 34, bx = W - pad - bw, by = 16;
  rr(bx, by, bw, bh, 12);
  ctx.fillStyle = 'rgba(42,34,58,.92)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(199,182,255,.5)'; ctx.stroke();
  txt('返回', bx + bw / 2, by + 22, Math.max(10, Math.round(W * 0.028)), C.ink, 'center', true);
  shopHit(bx, by, bw, bh, function(){
    SHOP.page = "";
    SHOP.codex = false;
    SHOP.decompArm = null;
    SHOP.rats = SHOP.rats || [];
    SHOP.sel = Math.max(0, Math.min(SHOP.sel | 0, SHOP.rats.length - 1));
    if (SHOP.detail >= SHOP.rats.length) SHOP.detail = SHOP.sel;
    sfx('tap');
  });
}

/* 池子展示条：五条线的成年鼠横排，让玩家一眼看到"能抽到什么" */
function drawPoolStrip(pad, y, h){
  var lines = ['tank', 'blade', 'shot', 'hex', 'care'];
  var n = lines.length;
  var cell = Math.floor((W - pad * 2) / n);
  rr(pad, y, W - pad * 2, h, 12);
  ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.stroke();
  for (var i = 0; i < n; i++){
    var cx = pad + cell * i + cell / 2;
    var rat = { line: lines[i], tier: 3, talents: [] };
    drawRatAt(rat, cx, y + h * 0.52, Math.min(44, h * 0.62), 0.95);
    txt(LINE_NAME[lines[i]] || '', cx, y + h - 6,
        Math.max(8, Math.round(W * 0.022)), C.muted, 'center');
  }
}

/* 保底进度条：0 → 满 */
function drawPityBar(x, y, w, cur, max, color){
  var h = 6;
  rr(x, y, w, h, 3);
  ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
  var k = Math.max(0, Math.min(1, cur / Math.max(1, max)));
  if (k > 0){
    rr(x, y, Math.max(4, w * k), h, 3);
    ctx.fillStyle = color || C.amber; ctx.fill();
  }
}

function drawGachaTabs(pad, y){
  var tabs = [['rat', '仓鼠池'], ['item', '道具池']];
  var bw = 92, bh = 40, gap = 8;
  var _tutGT = activeShopTut();
  for (var i = 0; i < tabs.length; i++){
    var x = pad + i * (bw + gap);
    var on = GACHA_TAB === tabs[i][0];
    rr(x, y, bw, bh, 20);
    ctx.strokeStyle = on ? C.amber : 'rgba(199,182,255,.45)';
    ctx.lineWidth = 1;
    ctx.fillStyle = on ? C.amber : 'rgba(255,255,255,.05)';
    ctx.fill();
    ctx.stroke();
    txt(tabs[i][1], x + bw / 2, y + 26, Math.max(11, Math.round(W * 0.031)),
        on ? '#241d2e' : C.ink, 'center', true);
    if (_tutGT && _tutGT.key === 'gacha' && _tutGT.pulse === 'gachaItem' && tabs[i][0] === 'item'){
      setTutTarget(x, y, bw, bh, '点这里看道具池');
    }
    (function(key){
      shopHit(x, y, bw, bh, function(){ GACHA_TAB = key; sfx('tap'); });
    })(tabs[i][0]);
  }
}

/* ================= 仓鼠详情页（梦幻西游式宠物面板） ================= */
function ratStats(rat){
  var id = ratId(rat);
  var r = ROSTER[id] || ROSTER.worker;
  var tal = rat.talents || [];
  return {
    name: r.name || '工鼠',
    line: rat.line || 'none',
    tier: rat.tier || 1,
    hp: r.hp || 0,
    atkMs: r.atkMs || 0,
    baseDmg: r.baseDmg || 0,
    act: r.act ? r.act.dmg : 0,
    actKind: r.act ? r.act.kind : '',
    need: r.need || 0,
    eats: r.eats || '—',
    talents: tal
  };
}

function talentEffectText(id, lv){
  var def = TALENT_DEF[id];
  if (!def || !def.levels) return '';
  var o = def.levels[Math.max(0, Math.min(def.levels.length, lv) - 1)] || {};
  var names = { dr: '减伤', heal: '击杀回血', atk: '攻速', pierce: '穿甲', crit: '暴击',
                burn: '每秒灼烧', stack: '最大层数', amp: '易伤',
                overflow: '溢出转盾', armor: '盾上限', haste: '攻速增益' };
  var parts = [];
  for (var k in o){
    var v = o[k];
    if (k === 'dr' || k === 'pierce' || k === 'crit' || k === 'atk' || k === 'amp' || k === 'haste'){
      parts.push(names[k] + ' +' + Math.round(v * 100) + '%');
    } else {
      parts.push(names[k] + ' ' + v);
    }
  }
  return parts.join(' · ');
}

/* 四维雷达：生命 / 输出 / 续航 / 辅助（都按 0–1 归一，便于横向比较） */
function ratRadarStats(rat){
  var r = ROSTER[ratId(rat)] || {};
  var hp = r.hp || 1;
  var dmg = (r.baseDmg || 0) + ((r.act && r.act.dmg) || 0) * 1.2;
  var tal = rat.talents || [];
  var hasCare = tal.some(function(t){ return t.id === 'care'; });
  var hasHex = tal.some(function(t){ return t.id === 'hex'; });
  var hasBlade = tal.some(function(t){ return t.id === 'blade'; });
  var clamp01 = function(v){ return Math.max(0.08, Math.min(1, v)); };
  return [
    { k: '生命', v: clamp01(hp / 200) },
    { k: '输出', v: clamp01(dmg / 40) },
    { k: '续航', v: clamp01(0.25 + hp / 500 + (hasBlade ? 0.25 : 0)) },
    { k: '辅助', v: clamp01(0.2 + tal.length * 0.22 + (hasCare ? 0.25 : 0) + (hasHex ? 0.12 : 0)) }
  ];
}

function drawRatRadar(cx, cy, R, rat){
  var st = ratRadarStats(rat);
  var n = st.length;
  ctx.save();
  /* 背景网格：三层 */
  for (var ring = 1; ring <= 3; ring++){
    var rr0 = R * ring / 3;
    ctx.beginPath();
    for (var i = 0; i <= n; i++){
      var a = -Math.PI / 2 + (i % n) * (Math.PI * 2 / n);
      var x = cx + Math.cos(a) * rr0, y = cy + Math.sin(a) * rr0;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = ring === 3 ? 'rgba(232,172,80,.35)' : 'rgba(255,255,255,.09)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  for (var j = 0; j < n; j++){
    var ang = -Math.PI / 2 + j * (Math.PI * 2 / n);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
    ctx.strokeStyle = 'rgba(255,255,255,.08)';
    ctx.stroke();
  }
  /* 数据多边形 */
  ctx.beginPath();
  for (var k = 0; k <= n; k++){
    var idx = k % n;
    var a2 = -Math.PI / 2 + idx * (Math.PI * 2 / n);
    var rv = R * st[idx].v;
    var px = cx + Math.cos(a2) * rv, py = cy + Math.sin(a2) * rv;
    if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(232,172,80,.30)';
  ctx.fill();
  ctx.strokeStyle = '#ffd166';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  /* 顶点小方块 + 轴标签 */
  for (var m = 0; m < n; m++){
    var a3 = -Math.PI / 2 + m * (Math.PI * 2 / n);
    var vx = cx + Math.cos(a3) * R * st[m].v, vy = cy + Math.sin(a3) * R * st[m].v;
    ctx.fillStyle = '#ffd166';
    ctx.fillRect(Math.round(vx) - 2, Math.round(vy) - 2, 4, 4);
    var lx = cx + Math.cos(a3) * (R + 12), ly = cy + Math.sin(a3) * (R + 10);
    txt(st[m].k, lx, ly + 4, Math.max(8, Math.round(W * 0.023)), C.muted, 'center');
  }
  ctx.restore();
}

/* 详情页的「可用转职证」：能吃的证列出来，点一下就用在这只鼠身上 */
function drawGearBag(x, y, w, rat, idx){
  var opts = gearOptionsFor(rat);
  var rowH = 28;
  var h = 26 + Math.max(1, opts.length) * rowH + 6;
  rr(x, y, w, h, 12);
  ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.stroke();
  txt('可用转职证', x + 12, y + 18, Math.max(9, Math.round(W * 0.026)), C.amber, 'left', true);
  txt('已有 ' + gearCountAll() + ' 张', x + w - 12, y + 18,
      Math.max(8, Math.round(W * 0.023)), C.muted, 'right');

  if (!opts.length){
    txt(rat.tier >= 4 ? '已经满阶，用不上了' : '没有能用的转职证 —— 商店 / 道具池可获得',
        x + 12, y + 44, Math.max(9, Math.round(W * 0.024)), C.muted, 'left');
    return;
  }
  for (var i = 0; i < opts.length && i < 3; i++){
    var o = opts[i];
    var by = y + 28 + i * rowH;
    var bw = w - 24, bh = 26;
    rr(x + 12, by, bw, bh, 13);
    ctx.fillStyle = 'rgba(232,172,80,.16)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,172,80,.6)'; ctx.stroke();
    /* 证书图标：cert-<阶>（青/银/金/深红），有就画在左边 */
    var certImg = (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), ['cert-' + (o.tier - 1)]) : null;
    if (certImg){
      ctx.save(); ctx.imageSmoothingEnabled = true;
      ctx.drawImage(certImg, x + 16, by + 2, 22, 22);
      ctx.restore();
    }
    txt('使用 ' + (LINE_NAME[o.line] || o.line) + (TIER_LABEL[o.tier] || '') + '证 ×' + o.count,
        x + 44, by + 18, Math.max(10, Math.round(W * 0.027)), '#ffd98a', 'left', true);
    txt('→ ' + (LINE_NAME[o.line] || o.line) + ' · ' + (TIER_LABEL[o.tier] || ''),
        x + w - 22, by + 18, Math.max(9, Math.round(W * 0.024)), C.muted, 'right');
    (function(key){
      shopHit(x + 12, by, bw, bh, function(){
        if (gearUse(idx, key)){
          floatText('转职成功', W / 2, Math.round(H * 0.34), '#ffd98a', true);
        } else { sfx('invalid'); }
      });
    })(o.key);
  }
}

/* 详情页「技能」：名称 + 等级 + 类型 + 目标数 + 冷却（S2 只展示） */
function drawSkillBlock(x, y, w, rat){
  var list = rat.skills || [];
  var rows = Math.min(3, Math.max(1, list.length));
  var h = 26 + rows * 26 + 4;
  rr(x, y, w, h, 12);
  ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.stroke();
  txt('技能', x + 12, y + 18, Math.max(9, Math.round(W * 0.026)), C.amber, 'left', true);
  txt(list.length ? ('共 ' + list.length + ' 个' + (list.length > 3 ? '（显示前 3）' : '')) : '暂无',
      x + w - 12, y + 18, Math.max(8, Math.round(W * 0.023)), C.muted, 'right');

  if (!list.length){
    txt('抽卡有机会携带（含魔法/增益），组装可以继续堆', x + 12, y + 42,
        Math.max(9, Math.round(W * 0.0235)), C.muted, 'left');
    return;
  }
  var roman = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
  for (var i = 0; i < list.length && i < 3; i++){
    var sk = list[i];
    var def = skillDefs()[sk.id] || {};
    var ry = y + 26 + i * 26;
    var kindCol = def.kind === 'mag' ? '#8fb8ff' : (def.kind === 'buff' ? '#79c98a' : '#ffb37a');
    txt((def.name || sk.id) + ' ' + (roman[(sk.lv || 1) - 1] || ''),
        x + 12, ry + 12, Math.max(10, Math.round(W * 0.027)), kindCol, 'left', true);
    var tgt = (def.targets || [1, 1, 1])[(sk.lv || 1) - 1] || 1;
    var cd = Math.round(((def.cd || [0, 0, 0])[(sk.lv || 1) - 1] || 0) / 1000);
    txt(skillKindLabel(def.kind) + ' · ' + tgt + ' 目标 · ' + cd + 's',
        x + w - 12, ry + 12, Math.max(8, Math.round(W * 0.023)), C.muted, 'right');
  }

}

/* ================= 仓鼠详情（页签式，一屏放得下） =================
   原来把天赋 / 技能 / 转职证 / 能力全堆在一屏，手机上会被裁掉且无法下拉。
   现在拆成四个页签，每页只画一块内容，底部操作固定。 */
function drawRatDetail(){
  /* 索引兜底：仓鼠被存盒/分解后可能越界 */
  if (!SHOP.rats || !SHOP.rats[SHOP.detail | 0]){
    SHOP.page = '';
    SHOP.detail = Math.max(0, Math.min(SHOP.sel | 0, (SHOP.rats || []).length - 1));
    drawShop();
    return;
  }
  HITS = [];
  var pad = L.pad;
  var idx = SHOP.detail | 0;
  var rat = SHOP.rats[idx];
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();

  txt("仓鼠详情", pad, 39, Math.round(W * 0.045), C.ink, "left", true);
  gachaBackBtn(pad);

  if (!rat){
    txt("这只仓鼠不在了（可能被分解 / 组装了）", W / 2, H * 0.4,
        Math.max(11, Math.round(W * 0.032)), C.muted, "center");
    return;
  }

  var st = ratStats(rat);
  var onSquad = SHOP.squad.indexOf(idx) >= 0;

  /* ---------- 顶部：立绘 + 概要 ---------- */
  var cardY = 60, cardH = 118;
  rr(pad, cardY, W - pad * 2, cardH, 14);
  ctx.fillStyle = 'rgba(34,27,48,.9)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = "rgba(232,172,80,.42)"; ctx.stroke();

  var headImg = ratArt64(rat);
  var box = 90, ax = pad + 12, ay = cardY + 14;
  rr(ax, ay, box, box, 12);
  ctx.fillStyle = "rgba(255,255,255,.04)"; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255,255,255,.07)"; ctx.stroke();
  if (headImg){
    ctx.save(); ctx.imageSmoothingEnabled = false;
    var drawSide = 64;
    ctx.drawImage(headImg,
      Math.round(ax + (box - drawSide) / 2),
      Math.round(ay + (box - drawSide) / 2), drawSide, drawSide);
    ctx.restore();
  }
  if (rat.line && rat.line !== "none") drawClassGlyph(rat.line, ax + box - 14, ay + box - 14, 22);

  var tx = ax + box + 14;
  txt(st.name, tx, cardY + 30, Math.round(W * 0.045), C.ink, "left", true);
  txt(ratLineLabel(rat) + (onSquad ? " · 上场中" : ""), tx, cardY + 51,
      Math.max(10, Math.round(W * 0.027)), onSquad ? "#79c98a" : '#b5acc9', "left", true);
  var dg = drawGradeBadge(rat, W - pad - 12, cardY + 14, false);
  txt(dg.key + "级·" + dg.name + "  ·  天赋 " + (rat.talents || []).length + "/3  ·  技能 " + (rat.skills || []).length,
      tx, cardY + 72, Math.max(10, Math.round(W * 0.025)), dg.col, "left", true);
  var uTmp = makeUnit(ratId(rat), 0);
  var magVal = (typeof unitMag === "function") ? unitMag(uTmp) : 0;
  txt("生命 " + st.hp + " · 出手 " + (st.atkMs ? (st.atkMs / 1000).toFixed(1) + "s" : "不攻击") +
      " · 法强 " + magVal,
      tx, cardY + 93, Math.max(10, Math.round(W * 0.024)), '#b5acc9', "left");

  /* ---------- 页签 ---------- */
  var tabs = ["天赋", "技能", "转职证", "能力"];
  var tabY = cardY + cardH + 10, tabH = 38;
  var tw = Math.floor((W - pad * 2 - 3 * 6) / 4);
  SHOP.detailTab = Math.max(0, Math.min(3, SHOP.detailTab | 0));
  var _tutDTab = activeShopTut();
  var _wantDTab = -1;
  if (_tutDTab && _tutDTab.key === 'step2' && hasAnyItemInBag()){
    var hasBk = false;
    for (var _bk in (SHOP.books || {})) if ((SHOP.books[_bk] | 0) > 0) hasBk = true;
    _wantDTab = hasBk ? 1 : 2;
  }
  for (var i = 0; i < tabs.length; i++){
    var bx = pad + i * (tw + 6);
    var on = (SHOP.detailTab | 0) === i;
    rr(bx, tabY, tw, tabH, 19);
    ctx.fillStyle = on ? C.amber : 'rgba(34,27,48,.86)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = on ? C.amber : 'rgba(199,182,255,.42)'; ctx.stroke();
    txt(tabs[i], bx + tw / 2, tabY + 24, Math.max(11, Math.round(W * 0.029)),
        on ? "#241d2e" : C.ink, "center", true);
    if (i === _wantDTab && !on){
      setTutTarget(bx, tabY, tw, tabH, i === 1 ? '点进技能页学习' : '点进转职证页使用');
    }
    (function(k){
      shopHit(bx, tabY, tw, tabH, function(){ SHOP.detailTab = k; sfx("tap"); });
    })(i);
  }

  var cy0 = tabY + tabH + 12;

  /* ---------- 页签内容 ---------- */
  if ((SHOP.detailTab | 0) === 0){
    var slotH = 60, sy = cy0;
    for (var t = 0; t < 3; t++){
      var tal = (rat.talents || [])[t];
      var y = sy + t * (slotH + 10);
      rr(pad, y, W - pad * 2, slotH, 12);
      ctx.fillStyle = tal ? "rgba(46,36,52,.9)" : "rgba(28,22,40,.8)"; ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = tal ? "rgba(232,172,80,.52)" : 'rgba(255,255,255,.1)'; ctx.stroke();
      txt("槽" + (t + 1), pad + 10, y + 20, 10, '#a89ec0', "left", true);
      if (!tal){
        txt(t === 0 ? "本职业天赋（转职后觉醒）" : "未开启（抽卡有概率携带）",
            pad + 46, y + 35, Math.max(10, Math.round(W * 0.026)), "#8f86a6", "left");
        continue;
      }
      var def = TALENT_DEF[tal.id] || {};
      var roman = ["Ⅰ", "Ⅱ", "Ⅲ"];
      drawTalentIcon(tal.id, pad + 26, y + 34, 24);
      txt((def.name || tal.id) + " " + (roman[(tal.lv || 1) - 1] || ""),
          pad + 48, y + 24, Math.max(12, Math.round(W * 0.032)), "#ffd98a", "left", true);
      txt(talentEffectText(tal.id, tal.lv || 1), pad + 48, y + 45,
          Math.max(10, Math.round(W * 0.025)), C.ink, "left");
      var rbw = 52, rbh = 26, rbx = W - pad - rbw - 10, rby = y + Math.round((slotH - rbh) / 2);
      var armed = REROLL_ARM === (idx + ":" + t);
      var canR = (SHOP.shard | 0) >= REROLL_COST;
      rr(rbx, rby, rbw, rbh, 13);
      ctx.fillStyle = armed ? "rgba(217,109,85,.65)" : (canR ? "rgba(199,182,255,.22)" : "rgba(36,29,46,.85)"); ctx.fill();
      ctx.strokeStyle = armed ? "#d96d55" : (canR ? "rgba(199,182,255,.78)" : "#3c3352");
      ctx.lineWidth = 1; ctx.stroke();
      txt(armed ? "确认?" : ("洗 " + REROLL_COST), rbx + rbw / 2, rby + 17,
          Math.max(9, Math.round(W * 0.024)), armed ? "#fff" : (canR ? "#e4dcff" : "#7d7396"), "center", true);
      (function(slotIndex){
        shopHit(rbx, rby, rbw, rbh, function(){
          if ((SHOP.shard | 0) < REROLL_COST){ sfx("invalid"); return; }
          var key = idx + ":" + slotIndex;
          if (REROLL_ARM !== key){ REROLL_ARM = key; sfx("tap"); return; }
          REROLL_ARM = "";
          var res = rerollTalent(idx, slotIndex);
          if (res) floatText("洗练 " + ["Ⅰ","Ⅱ","Ⅲ"][res.from - 1] + "→" + ["Ⅰ","Ⅱ","Ⅲ"][res.to - 1],
                              W / 2, Math.round(H * 0.33), res.to > res.from ? "#ffd98a" : "#d96d55", true);
        });
      })(t);
    }
    txt("洗练消耗 " + REROLL_COST + " 碎片 · 概率 Ⅰ 62% / Ⅱ 30% / Ⅲ 8%", pad, sy + 3 * (slotH + 10) + 10,
        Math.max(10, Math.round(W * 0.025)), "#b5acc9", "left");
  } else if ((SHOP.detailTab | 0) === 1){
    /* ---------- 技能：已学会 / 可学习(有书) / 缺书 ---------- */
    var roman2 = ["Ⅰ", "Ⅱ", "Ⅲ"];
    var known = rat.skills || [];
    var pool = (((RULES && RULES.skillBooks) || {})[rat.line] || []);
    var books = SHOP.books || {};
    var knownIds = {};
    for (var kk = 0; kk < known.length; kk++) knownIds[known[kk].id] = 1;
    var learnOk = [], learnNo = [];
    for (var pp = 0; pp < pool.length; pp++){
      var sid0 = pool[pp];
      if (knownIds[sid0]) continue;
      if ((books[sid0] | 0) > 0) learnOk.push(sid0); else learnNo.push(sid0);
    }

    var bookCount = 0;
    for (var bk in books) bookCount += (books[bk] | 0);
    txt("已学 " + known.length + " · 可学 " + learnOk.length + " · 已有技能书 " + bookCount + " 本",
        pad, cy0 + 4, Math.max(10, Math.round(W * 0.025)), '#b5acc9', "left");

    /* 技能页支持上下拖拽/滚轮滚动；且把「可学习技能书」置顶，已有 4+ 技能时也能立刻看到并学第 5 个技能 */
    var listTop = cy0 + 18;
    var listBot = H - 108;
    var listH = Math.max(120, listBot - listTop);
    SHOP._detailVpTop = listTop;
    SHOP._detailVpBot = listBot;

    /* 先计算总内容高度，限制 detailScroll 合法范围 */
    var estH = 0;
    if (rat.line === "none"){
      estH += 46;
    } else if (learnOk.length){
      estH += 24 + learnOk.length * 54 + 6;
    } else {
      estH += 52;
    }
    estH += 24 + (known.length ? known.length * 54 : 28) + 6;
    if (learnNo.length) estH += 24 + learnNo.length * 52;
    estH += 12;
    SHOP.detailMaxScroll = Math.max(0, estH - listH);
    SHOP.detailScroll = Math.max(0, Math.min(SHOP.detailMaxScroll, SHOP.detailScroll || 0));

    var yy1 = listTop + 4 - SHOP.detailScroll;
    function secTitle(label, color, yAt){
      if (yAt < listTop - 24 || yAt > listBot + 24) return;
      txt(label, pad, yAt, Math.max(11, Math.round(W * 0.028)), color, "left", true);
    }
    function skillRow(sid, yAt, tone, rightLabel, rightOn, onTap, sub, descLine){
      var rh = 48;
      if (yAt + rh < listTop - 4 || yAt > listBot + 4) return;
      rr(pad, yAt, W - pad * 2, rh, 10);
      ctx.fillStyle = tone.bg; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = tone.line; ctx.stroke();
      var hasIc = drawSkillIcon(sid, pad + 22, yAt + 24, 24);
      var d0 = skillDefs()[sid] || {};
      var lx0 = pad + (hasIc ? 42 : 12);
      txt((d0.name || sid) + (sub || ""), lx0, yAt + (descLine ? 20 : 29),
          Math.max(11, Math.round(W * 0.028)), tone.text, "left", true);
      if (descLine){
        txt(descLine, lx0, yAt + 38, Math.max(9, Math.round(W * 0.023)), '#b5acc9', "left");
      }
      if (rightLabel){
        var bw0 = 72, bx0 = W - pad - bw0 - 8;
        rr(bx0, yAt + 11, bw0, 26, 13);
        ctx.fillStyle = rightOn ? C.amber : "#241d2e"; ctx.fill();
        if (!rightOn){ ctx.lineWidth = 1; ctx.strokeStyle = "#3c3352"; ctx.stroke(); }
        txt(rightLabel, bx0 + bw0 / 2, yAt + 28, Math.max(10, Math.round(W * 0.025)),
            rightOn ? "#241d2e" : "#8f86a6", "center", true);
        if (rightOn && yAt + 11 >= listTop && yAt + 37 <= listBot){
          var _tutSk = activeShopTut();
          if (_tutSk && _tutSk.key === 'step2') setTutTarget(bx0, yAt + 11, bw0, 26, '点这里学习技能');
        }
        if (onTap && yAt + 37 > listTop && yAt + 11 < listBot){
          var hitY = Math.max(listTop, yAt + 11);
          var hitBot = Math.min(listBot, yAt + 37);
          if (hitBot > hitY) shopHit(bx0, hitY, bw0, hitBot - hitY, onTap);
        }
      }
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, listTop, W, listH);
    ctx.clip();

    /* 1. 置顶：可学习（已有本职业技能书） */
    if (rat.line === "none"){
      if (yy1 + 34 >= listTop && yy1 <= listBot){
        pxPanel(pad, yy1, W - pad * 2, 34, 'rgba(34,27,48,.88)', 'rgba(232,172,80,.35)', 1);
        txt("工鼠尚未转职 —— 先在「转职证」页转职，才能学技能书", pad + 12, yy1 + 21,
            Math.max(10, Math.round(W * 0.024)), "#ffd98a", "left");
      }
      yy1 += 46;
    } else if (learnOk.length){
      secTitle("可学习（已有本职业技能书）", "#ffd98a", yy1 + 14);
      yy1 += 24;
      for (var lo = 0; lo < learnOk.length; lo++){
        var sid1 = learnOk[lo];
        var d1 = skillDefs()[sid1] || {};
        (function(sidX, descX){
          skillRow(sidX, yy1,
            { bg: "rgba(56,42,26,.88)", line: "rgba(232,172,80,.68)", text: "#ffd98a" },
            "学习 ×" + (SHOP.books[sidX] | 0), true, function(){
              if ((SHOP.books[sidX] | 0) <= 0){ sfx("invalid"); return; }
              SHOP.books[sidX]--;
              rat.skills = rat.skills || [];
              rat.skills.push({ id: sidX, lv: 1 });
              pushLog("学会了《" + skillName(sidX) + "》");
              if (SHOP.tutDone && !SHOP.tutDone.step2){
                markTutDone('step2');
                if (typeof floatText === 'function') floatText('完成第2课 · 强化成功！', W / 2, Math.round(H * 0.36), '#ffd166', true);
              }
              rebuildUnitsIfShop(); shopSave(); sfx("pick");
            }, "", descX);
        })(sid1, d1.desc || '');
        yy1 += 54;
      }
      yy1 += 6;
    } else {
      var gy0 = yy1 + 4;
      if (gy0 + 42 >= listTop && gy0 <= listBot){
        pxBtn(pad, gy0, W - pad * 2, 42, 'rgba(72,58,116,.92)', '#332659', 'rgba(199,182,255,.72)', true);
        txt(bookCount > 0 ? ('已有 ' + bookCount + ' 本其它职业技能书 · 去商店逛逛') : '暂无可用技能书 · 去商店购买',
            W / 2, gy0 + 24, Math.max(10, Math.round(W * 0.026)), "#efeaff", "center", true);
        var gHitY = Math.max(listTop, gy0), gHitBot = Math.min(listBot, gy0 + 42);
        if (gHitBot > gHitY) shopHit(pad, gHitY, W - pad * 2, gHitBot - gHitY, function(){ SHOP.page = ''; SHOP.mainTab = 'shop'; sfx('tap'); });
      }
      yy1 = gy0 + 48;
    }

    /* 2. 已学会 */
    secTitle("已学会 " + known.length, C.ink, yy1 + 12);
    yy1 += 24;
    if (!known.length){
      if (yy1 + 20 >= listTop && yy1 <= listBot){
        txt("还没有技能 —— 抽卡有概率携带 / 用技能书学", pad, yy1 + 14,
            Math.max(10, Math.round(W * 0.024)), "#a89ec0", "left");
      }
      yy1 += 28;
    } else {
      for (var k2 = 0; k2 < known.length; k2++){
        var d2 = skillDefs()[known[k2].id] || {};
        var lv2 = Math.min(3, Math.max(1, known[k2].lv || 1));
        var tg = (d2.targets || [1,1,1])[lv2 - 1] || 1;
        var cd2 = Math.round(((d2.cd || [0,0,0])[lv2 - 1] || 0) / 1000);
        var kindCol2 = d2.kind === 'mag' ? '#8fb8ff' : (d2.kind === 'buff' ? '#79c98a' : '#ffb37a');
        var desc2 = (d2.desc || '') + (cd2 ? (' · ' + tg + '体/' + cd2 + 's') : '');
        skillRow(known[k2].id, yy1,
          { bg: "rgba(34,27,48,.88)", line: "rgba(255,255,255,.14)", text: kindCol2 },
          null, false, null, " " + roman2[lv2 - 1], desc2);
        yy1 += 54;
      }
    }
    yy1 += 6;

    /* 3. 未拥有本职业技能书 */
    if (learnNo.length){
      secTitle("未拥有本职业技能书", '#b5acc9', yy1 + 14);
      yy1 += 24;
      for (var ln = 0; ln < learnNo.length; ln++){
        var dNo = skillDefs()[learnNo[ln]] || {};
        skillRow(learnNo[ln], yy1,
          { bg: "rgba(28,22,40,.82)", line: "rgba(255,255,255,.08)", text: "#9d93b5" },
          "缺书", false, null, "", dNo.desc || '');
        yy1 += 52;
      }
    }

    ctx.restore();

    /* 右侧滚动条（内容超出视口时显示，提示玩家可上下滑动） */
    if (SHOP.detailMaxScroll > 0){
      var sbX = W - 6;
      var sbH = Math.max(24, Math.round(listH * (listH / (listH + SHOP.detailMaxScroll))));
      var sbY = Math.round(listTop + (listH - sbH) * (SHOP.detailScroll / SHOP.detailMaxScroll));
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(sbX, listTop, 3, listH);
      ctx.fillStyle = 'rgba(255,217,138,0.65)';
      ctx.fillRect(sbX, sbY, 3, sbH);
    }

  } else if ((SHOP.detailTab | 0) === 2){
    /* ---------- 转职证：分成「能用 / 不能用+原因」 ---------- */
    var g = gearList();
    var usable = [], useless = [];
    var curTier = rat.tier || 1, curLine = rat.line || "none";
    for (var key in g){
      var n0 = g[key] | 0;
      if (n0 <= 0) continue;
      var kp = key.split("-"), gl = kp[0], gt = parseInt(kp[1], 10);
      var okLine = (curLine === "none") ? true : (curLine === gl);
      var okTier = (gt === curTier + 1);
      var item = { key: key, line: gl, tier: gt, count: n0 };
      if (okLine && okTier) usable.push(item);
      else {
        item.why = (curTier >= 4) ? "已满阶" : (!okLine ? "线路不符" : "需 " + (curTier + 1) + " 阶证");
        useless.push(item);
      }
    }
    txt("已有转职证 " + gearCountAll() + " 张 · 这只鼠可用 " + usable.length + " 种",
        pad, cy0 + 4, Math.max(10, Math.round(W * 0.025)), '#b5acc9', "left");
    txt("当前：" + (curLine === "none" ? "工鼠（未转职）" : ((LINE_NAME[curLine] || "工鼠") + " " + (TIER_LABEL[curTier] || ""))),
        W - pad, cy0 + 4, Math.max(10, Math.round(W * 0.025)), "#ffd98a", "right", true);

    var cy1 = cy0 + 30;
    function certRow(it, yAt, canUse){
      rr(pad, yAt, W - pad * 2, 42, 10);
      ctx.fillStyle = canUse ? "rgba(56,42,26,.88)" : "rgba(28,22,40,.82)"; ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = canUse ? "rgba(232,172,80,.7)" : "rgba(255,255,255,.1)"; ctx.stroke();
      var cImg = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["cert-" + (it.tier - 1)]) : null;
      if (cImg){
        ctx.save(); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(cImg, pad + 8, yAt + 7, 28, 28);
        ctx.restore();
      }
      txt((LINE_NAME[it.line] || it.line) + (TIER_LABEL[it.tier] || "") + "转职证 ×" + it.count,
          pad + (cImg ? 44 : 12), yAt + 26, Math.max(11, Math.round(W * 0.027)),
          canUse ? "#ffd98a" : "#9d93b5", "left", true);
      if (canUse){
        var bw1 = 64, bx1 = W - pad - bw1 - 8;
        rr(bx1, yAt + 8, bw1, 26, 13);
        ctx.fillStyle = C.amber; ctx.fill();
        txt("使用", bx1 + bw1 / 2, yAt + 25, Math.max(10, Math.round(W * 0.025)), "#241d2e", "center", true);
        var _tutG = activeShopTut();
        if (_tutG && _tutG.key === 'step2') setTutTarget(bx1, yAt + 8, bw1, 26, '点这里转职');
      } else {
        txt(it.why || "不可用", W - pad - 12, yAt + 26, Math.max(10, Math.round(W * 0.025)), "#a89ec0", "right");
      }
    }

    txt("可用于这只鼠", pad, cy1, Math.max(11, Math.round(W * 0.028)), "#ffd98a", "left", true);
    cy1 += 18;
    if (!usable.length){
      txt(curTier >= 4 ? "已经满阶，用不上了" : "没有能用的转职证 —— 商店 / 道具池可获得",
          pad, cy1 + 14, Math.max(10, Math.round(W * 0.024)), "#a89ec0", "left");
      cy1 += 34;
    } else {
      for (var u0 = 0; u0 < usable.length && cy1 < H - 200; u0++){
        (function(it0){
          certRow(it0, cy1, true);
          shopHit(pad, cy1, W - pad * 2, 42, function(){
            if (gearUse(idx, it0.key)) floatText("转职成功", W / 2, Math.round(H * 0.30), "#ffd98a", true);
            else sfx("invalid");
          });
        })(usable[u0]);
        cy1 += 48;
      }
    }

    if (useless.length && cy1 < H - 170){
      txt("不可用 · " + useless.length, pad, cy1 + 10, Math.max(11, Math.round(W * 0.027)), '#b5acc9', "left", true);
      cy1 += 24;
      for (var v0 = 0; v0 < useless.length && cy1 < H - 190; v0++){
        certRow(useless[v0], cy1, false);
        cy1 += 48;
      }
    }
    txt("提示：工鼠转二级有 30% 概率随机失去 1 个技能", pad, Math.min(cy1 + 14, H - 144),
        Math.max(10, Math.round(W * 0.024)), "#a89ec0", "left");

  } else {
    /* ---------- 能力页：雷达卡 + 详细属性网格（消除下方 300px 大空白） ---------- */
    var radCardH = 216;
    rr(pad, cy0, W - pad * 2, radCardH, 14);
    ctx.fillStyle = 'rgba(34,27,48,.86)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,172,80,.35)'; ctx.stroke();
    drawRatRadar(W / 2, cy0 + Math.round(radCardH / 2), 68, rat);

    var statY = cy0 + radCardH + 12;
    var statH = 128;
    rr(pad, statY, W - pad * 2, statH, 14);
    ctx.fillStyle = 'rgba(34,27,48,.86)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.stroke();
    txt('详细属性', pad + 14, statY + 22, Math.max(11, Math.round(W * 0.028)), '#ffd98a', 'left', true);

    var resP = (typeof unitRes === 'function') ? Math.round(unitRes(uTmp, 'phys') * 100) : 0;
    var resM = (typeof unitRes === 'function') ? Math.round(unitRes(uTmp, 'mag') * 100) : 0;
    var rowsL = [
      ['最大生命', String(st.hp)],
      ['基础物攻', st.atkMs ? String(st.baseDmg) : '—'],
      ['强化伤害', st.act ? String(st.act) : '—']
    ];
    var rowsR = [
      ['出手间隔', st.atkMs ? (st.atkMs / 1000).toFixed(1) + ' s' : '不攻击'],
      ['法术强度', String(magVal)],
      ['物抗 / 魔抗', resP + '% / ' + resM + '%']
    ];
    var mid2 = pad + Math.round((W - pad * 2) * 0.52);
    var sFs = Math.max(10, Math.round(W * 0.026));
    for (var si2 = 0; si2 < 3; si2++){
      var sy2 = statY + 48 + si2 * 26;
      txt(rowsL[si2][0], pad + 14, sy2, sFs, '#a89ec0', 'left');
      txt(rowsL[si2][1], mid2 - 14, sy2, sFs, C.ink, 'right', true);
      txt(rowsR[si2][0], mid2, sy2, sFs, '#a89ec0', 'left');
      txt(rowsR[si2][1], W - pad - 14, sy2, sFs, C.ink, 'right', true);
    }
  }

  /* ---------- 底部操作 ---------- */
  var bh = 44, byy = H - 98;
  var bw = Math.round((W - pad * 2 - 16) / 3);
  function act(i, label, enabled, color, depthCol, borderCol, onTap){
    var bx = pad + i * (bw + 8);
    pxBtn(bx, byy, bw, bh, enabled ? color : "rgba(36,29,46,.88)", depthCol,
          enabled ? (borderCol || color) : "rgba(255,255,255,.14)", enabled);
    txt(label, bx + bw / 2, byy + (enabled ? 26 : 27), Math.max(11, Math.round(W * 0.029)),
        enabled ? "#24150e" : "#8f86a6", "center", true);
    shopHit(bx, byy, bw, bh, onTap);
  }
  var _tutDetUp = activeShopTut();
  if (_tutDetUp && _tutDetUp.key === 'step1' && !onSquad && squadOnCount() < fieldCap()){
    setTutTarget(pad, byy, bw, bh, '点这里上场');
  }
  act(0, onSquad ? "下场" : "上场", true, onSquad ? "rgba(232,172,80,.88)" : C.amber, '#9c5f18', '#331b12', function(){
    if (onSquad){
      var kk = SHOP.squad.indexOf(idx);
      if (kk >= 0) SHOP.squad[kk] = -1;
    } else {
      if (squadOnCount() >= fieldCap()){
        var capNow2 = fieldCap();
        var nextUnlock2 = capNow2 <= 2 ? '第1-2关' : (capNow2 <= 3 ? '第2-1关' : '第3-1关');
        if (typeof floatText === 'function' && capNow2 < squadSlots()){
          floatText('当前上限 ' + capNow2 + ' 只（' + nextUnlock2 + '解锁）', W / 2, Math.round(H * 0.42), '#ffd166', true);
        }
        sfx("invalid"); return;
      }
      if (squadLineCount(rat.line) >= maxSameLine(rat.line)){
        if (typeof floatText === 'function'){
          floatText('同职业最多上阵 ' + maxSameLine(rat.line) + ' 只', W / 2, Math.round(H * 0.42), '#ffd166', true);
        }
        sfx("invalid"); return;
      }
      var slot = squadFirstEmpty();
      if (slot >= 0){
        SHOP.squad[slot] = idx;
        if (squadOnCount() >= 3 && SHOP.tutDone && !SHOP.tutDone.step1){
          markTutDone('step1');
          if (typeof floatText === 'function') floatText('完成第1课 · 成功上场！', W / 2, Math.round(H * 0.36), '#ffd166', true);
        }
      }
    }
    rebuildUnitsIfShop(); shopSave(); sfx("tap");
  });
  act(1, "组装", true, "rgba(199,182,255,.92)", '#5c4b94', '#382a5e', function(){
    SHOP.page = "fuse"; FUSE.main = idx; FUSE.sub = -1; FUSE.result = null; sfx("tap");
  });
  act(2, "分解", !onSquad && SHOP.rats.length > 1, "rgba(217,109,85,.92)", '#8a3424', '#4d1b12', function(){
    if (onSquad || SHOP.rats.length <= 1){ sfx("invalid"); return; }
    var gain = decompRat(idx);
    if (gain > 0){ SHOP.page = ""; floatText("碎片 +" + gain, W / 2, Math.round(H * 0.4), "#c7b6ff", true); }
  });
  txt("双击仓鼠卡也能进这里 · 四个页签看不同信息", W / 2, H - 36,
      Math.max(10, Math.round(W * 0.025)), "#a89ec0", "center");
}

/* 取某只鼠的像素贴图（没有就返回 null） */
/* 职业图标（16×16 头像+武器，Tessera 生成）：用于卡片角标，一眼看出是什么职业 */
/* 职业纹章：纯矢量绘制（盾 / 剑 / 弓 / 法杖 / 药箱），放在头像右边 */
/* 技能图标（32×32 档，按 18px 绘制）：skill-<id> */
function drawSkillIcon(id, cx, cy, size){
  if (!id) return false;
  var img = (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), ['skill-' + id]) : null;
  if (!img) return false;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
  ctx.restore();
  return true;
}

function drawTalentIcon(id, cx, cy, size){
  if (!id) return false;
  var img = (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), ['talent-' + id]) : null;
  if (!img) return false;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
  ctx.restore();
  return true;
}

function drawClassGlyph(line, cx, cy, size){
  if (!line || line === 'none') return false;
  var s2 = size / 16;                       /* 以 16 为设计网格 */
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(s2, s2);
  ctx.lineWidth = 1.4;
  var steel = '#b9c2cf', steelD = '#6f7787', wood = '#96623a', green = '#5cac6c',
      blue = '#5ca8f4', ink = '#2a1d18';
  ctx.lineJoin = 'round';
  if (line === 'tank'){                       /* 盾 */
    ctx.beginPath();
    ctx.moveTo(3, 3); ctx.lineTo(13, 3); ctx.lineTo(13, 9);
    ctx.quadraticCurveTo(13, 13, 8, 15);
    ctx.quadraticCurveTo(3, 13, 3, 9);
    ctx.closePath();
    ctx.fillStyle = steel; ctx.fill();
    ctx.strokeStyle = ink; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(8, 4); ctx.lineTo(8, 13);
    ctx.strokeStyle = steelD; ctx.stroke();
  } else if (line === 'blade'){               /* 剑 */
    ctx.beginPath();
    ctx.moveTo(8, 1); ctx.lineTo(10, 9); ctx.lineTo(8, 11);
    ctx.lineTo(6, 9); ctx.closePath();
    ctx.fillStyle = steel; ctx.fill();
    ctx.strokeStyle = ink; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(5, 11); ctx.lineTo(11, 11);
    ctx.strokeStyle = steelD; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(8, 11); ctx.lineTo(8, 15);
    ctx.strokeStyle = wood; ctx.lineWidth = 2; ctx.stroke();
  } else if (line === 'shot'){                /* 弓 */
    ctx.beginPath();
    ctx.arc(5, 8, 6, -Math.PI * 0.42, Math.PI * 0.42);
    ctx.strokeStyle = wood; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(5, 2); ctx.lineTo(5, 14);
    ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(3, 8); ctx.lineTo(14, 8);
    ctx.strokeStyle = steel; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(14, 8); ctx.lineTo(11, 6); ctx.lineTo(11, 10);
    ctx.closePath();
    ctx.fillStyle = steel; ctx.fill();
  } else if (line === 'hex'){                 /* 法杖 + 蓝晶 */
    ctx.beginPath(); ctx.moveTo(9, 5); ctx.lineTo(9, 15);
    ctx.strokeStyle = wood; ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(9, 4, 3, 0, Math.PI * 2);
    ctx.fillStyle = blue; ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.arc(8, 3, 1, 0, Math.PI * 2);
    ctx.fillStyle = '#d8ecff'; ctx.fill();
  } else {                                    /* 药箱 */
    ctx.beginPath();
    ctx.rect(2, 5, 12, 9);
    ctx.fillStyle = green; ctx.fill();
    ctx.strokeStyle = ink; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(8, 7); ctx.lineTo(8, 12);
    ctx.moveTo(5.5, 9.5); ctx.lineTo(10.5, 9.5);
    ctx.strokeStyle = '#f4f8ff'; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.beginPath();
    ctx.rect(6, 3, 4, 2);
    ctx.fillStyle = '#9ad6a4'; ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.restore();
  return true;
}

function classIconImg(line){
  if (!line || line === 'none') return null;
  return (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), ['class-' + line]) : null;
}
function drawClassIcon(line, cx, cy, size){
  var img = classIconImg(line);
  if (!img) return false;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
  ctx.restore();
  return true;
}

/* 取某只鼠的 64×64 形象：优先 UNIT_FRAMES 的 idle1（新美术），再退回静态贴图 */
function ratArt64(rat){
  if (!rat) return null;
  var key = (rat.line || 'none') + '-' + (rat.tier || 1);
  try {
    if (typeof unitFrameImg === 'function'){
      var f = unitFrameImg(key, 'idle1');
      if (f) return f;
    }
  } catch (e) {}
  return (typeof artFromMap === 'function')
    ? artFromMap(unitArtMap(), [key, 'none-1', 'none-1']) : null;
}

function ratArtImg(rat){
  return ratArt64(rat);
}

/* 在 (cx, cy) 画一只鼠（贴图优先，矢量兜底），size 为边长 */
function drawRatAt(rat, cx, cy, size, alpha){
  var img = ratArtImg(rat);
  ctx.save();
  if (typeof alpha === 'number') ctx.globalAlpha = alpha;
  if (img){
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
  } else if (typeof drawHamsterArt === 'function'){
    drawHamsterArt(cx - size * 0.5, cy - size * 0.42, size * 0.9,
                   { line: rat && rat.line, cls: rat && rat.line, tier: rat && rat.tier });
  }
  ctx.restore();
}

/* 天赋串：硬化Ⅲ 复苏Ⅱ */
function talentText(rat){
  var ts = (rat && rat.talents) || [];
  var roman = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
  return ts.map(function(t){
    return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id) + roman[(t.lv || 1) - 1];
  }).join(' ');
}

function drawGacha(){
  HITS = [];
  var pad = L.pad;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();
  if (revealActive()){ drawGachaReveal(); return; }
  txt('抽奖', pad, 39, Math.round(W * 0.048), C.ink, 'left', true);
  gachaBackBtn(pad);
  txt('金币 ' + SHOP.coins, W - pad, 70, Math.max(11, Math.round(W * 0.029)), C.amber, 'right', true);
  txt('碎片 ' + (SHOP.shard | 0), W - pad, 90, Math.max(11, Math.round(W * 0.029)), '#c7b6ff', 'right', true);

  drawGachaTabs(pad, 58);

  var cfg = gachaCfg();
  var isRat = GACHA_TAB === 'rat';
  var c = isRat ? cfg.rat : cfg.item;
  var pityMax = isRat ? (c.pityDouble || 20) : (c.pityGear || 10);
  var pityLeft = Math.max(0, pityMax - (SHOP.gachaPity | 0));

  /* 概率面板 */
  var py = 104, ph = 256;
  rr(pad, py, W - pad * 2, ph, 14);
  ctx.fillStyle = 'rgba(34,27,48,.9)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,172,80,.42)'; ctx.stroke();

  if (isRat){
    txt('仓鼠池 · 单抽 ' + c.cost + ' · 十连 ' + (c.tenCost || c.cost * 9), pad + 14, py + 23,
        Math.round(W * 0.034), C.ink, 'left', true);
    txt('获取新工鼠途径之二：可抽工鼠/二/三级，自带天赋与主动技', pad + 14, py + 41,
        Math.max(9.5, Math.round(W * 0.024)), '#b8ffd0', 'left');
    txt('工鼠 91.5% · 二级 8% · 三级 0.5%', pad + 14, py + 58,
        Math.max(10, Math.round(W * 0.025)), '#ffd98a', 'left');
    txt('技能 0/1/2/3 = 30/42/22/6% · 等级 Ⅰ62/Ⅱ30/Ⅲ8', pad + 14, py + 75,
        Math.max(9.5, Math.round(W * 0.024)), '#ffd98a', 'left');
    txt('十抽保底一只二级 —— 距保底 ' + pityLeft + ' 抽', pad + 14, py + 92,
        Math.max(9.5, Math.round(W * 0.024)), '#b5acc9', 'left');
    txt('槽1 必为本职业天赋，槽2/3 可跨职业', pad + 14, py + 108,
        Math.max(9.5, Math.round(W * 0.0235)), '#a89ec0', 'left');
  } else {
    txt('道具池 · 单抽 ' + c.cost + ' · 十连 ' + (c.tenCost || c.cost * 9), pad + 14, py + 23,
        Math.round(W * 0.034), C.ink, 'left', true);
    txt('抽转职证、金币与碎片，多余碎片也能在下方免费换抽', pad + 14, py + 41,
        Math.max(9.5, Math.round(W * 0.024)), '#b8ffd0', 'left');
    txt('金币 +30 40% · 碎片 ×1 30%', pad + 14, py + 60,
        Math.max(10, Math.round(W * 0.025)), '#ffd98a', 'left');
    txt('转职证 25%（无鼠可升折 2 碎片）· 大奖 5%', pad + 14, py + 78,
        Math.max(9.5, Math.round(W * 0.024)), '#ffd98a', 'left');
    txt('十连保底：必出 1 张转职证 —— 距保底 ' + pityLeft + ' 抽', pad + 14, py + 96,
        Math.max(9.5, Math.round(W * 0.024)), '#b5acc9', 'left');
  }

  /* 最近结果 */
  var listY = py + 128;
  txt(isRat ? '本次结果' : '上次结果', pad + 14, listY, Math.max(10, Math.round(W * 0.026)), '#b5acc9', 'left', true);
  var hasResult = isRat ? (GACHA_LAST && GACHA_LAST.length > 0) : !!SLOT.last;
  if (!hasResult){
    txt(isRat ? '还没有抽过 —— 点下面「单抽」或「十连」开始' : '还没有摇过 —— 点下面「单抽」试试手气',
        pad + 14, listY + 28, Math.max(10, Math.round(W * 0.025)), '#9d93b5', 'left');
  }
  if (isRat){
    var recent = GACHA_LAST.slice(-10);
    for (var i = 0; i < recent.length; i++){
      var r = recent[i];
      var ly = listY + 26 + Math.floor(i / 5) * 32;
      var lx = pad + 14 + (i % 5) * 62;
      rr(lx, ly - 12, 58, 28, 8);
      ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fill();
      var tal = (r.rat.talents || []).map(function(t){ return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id).slice(0,1) + t.lv; }).join(' ');
      txt((LINE_NAME[r.rat.line] || '').slice(0, 1), lx + 12, ly + 4, 9, C.muted, 'center');
      txt(tal || '—', lx + 34, ly + 4, 8, '#ffd98a', 'center', true);
      if (r.shard) txt('+' + r.shard + '碎', lx + 29, ly + 13, 7, '#c7b6ff', 'center');
    }
  } else if (SLOT.last){
    txt(SLOT.last, pad + 14, listY + 28,
        Math.max(11, Math.round(W * 0.032)), '#ffd98a', 'left', true);
  }

  /* 抽卡按钮 */
  var btnY = py + ph - 54, bw = Math.round((W - pad * 2 - 24) / 2), bh = 44;
  var canOne = SHOP.coins >= (c.cost || 20);
  var canTen = SHOP.coins >= (c.tenCost || (c.cost || 20) * 9);
  function gbtn(x, label, enabled, onTap){
    pxBtn(x, btnY, bw, bh, enabled ? C.amber : '#241d2e', '#9c5f18', enabled ? '#331b12' : '#3c3352', enabled);
    txt(label, x + bw / 2, btnY + (enabled ? 26 : 28), Math.max(11, Math.round(W * 0.035)),
        enabled ? '#24150e' : '#7d7396', 'center', true);
    shopHit(x, btnY, bw, bh, onTap);
  }
  gbtn(pad + 8, '单抽 ' + (c.cost || 20), canOne, function(){
    if (SHOP.coins < (c.cost || 20)){ sfx('invalid'); return; }
    if (isRat){
      var r1 = ratGachaRoll();
      if (r1) startReveal([r1]);
    } else {
      SHOP.coins -= (c.cost || 20);
      var p1 = slotResolve();
      if (SHOP.tutDone && !SHOP.tutDone.gacha) markTutDone('gacha');
      startReveal([{ isItem: true, prize: p1 }]);
    }
    GACHA_FLASH = { t0: performance.now(), text: '', tier: 0 };
  });
  gbtn(pad + 16 + bw, '十连 ' + (c.tenCost || (c.cost || 20) * 9), canTen, function(){
    if (isRat){
      if (SHOP.coins < (c.tenCost || c.cost * 9)){ sfx('invalid'); return; }
      var many = ratGachaTen();
      if (many && many.length) startReveal(many);
    } else {
      if (SHOP.coins < (c.tenCost || c.cost * 9)){ sfx('invalid'); return; }
      SHOP.coins -= (c.tenCost || c.cost * 9);
      var tenList = [];
      for (var i = 0; i < 10; i++){
        var prize = slotResolve();
        tenList.push({ isItem: true, prize: prize });
      }
      if (SHOP.tutDone && !SHOP.tutDone.gacha) markTutDone('gacha');
      startReveal(tenList);
      GACHA_FLASH = { t0: performance.now(), text: "", tier: 0 };
    }
  });


  /* 池子展示 */
  var stripY = py + ph + 10;
  drawPoolStrip(pad, stripY, 80);

  /* 保底进度 */
  var pityCur = pityMax - pityLeft;
  txt(isRat ? '距保底 ' + pityLeft + ' 抽' : '距十连保底 ' + pityLeft + ' 抽',
      pad, stripY + 102, Math.max(10, Math.round(W * 0.026)), '#b5acc9', 'left');
  drawPityBar(pad, stripY + 108, W - pad * 2, pityCur, pityMax,
              isRat ? '#ffd166' : C.amber);

  /* 碎片兑换：真按钮（加大到 44px 更好点） */
  var exY = stripY + 124, exW = Math.round((W - pad * 2 - 10) / 2), exH = 44;
  function shardExchange(x, label, cost, onTap){
    var can = (SHOP.shard | 0) >= cost;
    rr(x, exY, exW, exH, 16);
    ctx.fillStyle = can ? 'rgba(199,182,255,.22)' : 'rgba(36,29,46,.86)'; ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = can ? 'rgba(199,182,255,.78)' : '#3c3352'; ctx.stroke();
    txt(label, x + exW / 2, exY + 18, Math.max(10, Math.round(W * 0.027)),
        can ? '#e4dcff' : '#7d7396', 'center', true);
    txt(cost + ' 碎片', x + exW / 2, exY + 35, Math.max(9, Math.round(W * 0.024)),
        can ? '#b5acc9' : '#5b526e', 'center');
    shopHit(x, exY, exW, exH, onTap);
  }
  shardExchange(pad, '碎片换道具抽', cfg.item.shardCost, function(){
    if ((SHOP.shard | 0) < cfg.item.shardCost){ sfx('invalid'); return; }
    addShard(-cfg.item.shardCost);
    var pEx = slotResolve();
    startReveal([{ isItem: true, prize: pEx }]);
  });
  shardExchange(pad + exW + 10, '碎片换仓鼠抽', cfg.rat.shardCost, function(){
    if ((SHOP.shard | 0) < cfg.rat.shardCost){ sfx('invalid'); return; }
    addShard(-cfg.rat.shardCost);
    var rr2 = ratGachaApply();
    if (rr2) startReveal([rr2]);
  });

  drawLoopTips(pad, exY + exH + 14, W - pad * 2);

  /* Ⅲ 级播报（金色横条 + 分享） */
  var now = performance.now();
  var g3 = null;
  for (var k = GACHA_LAST.length - 1; k >= 0; k--){
    var rr0 = GACHA_LAST[k];
    if (rr0.t3) { g3 = rr0; break; }
  }
  if (g3 && now - (g3.t0 || 0) < 4000){
    var bh2 = 54, by2 = Math.round(H * 0.30);
    rr(pad, by2, W - pad * 2, bh2, 14);
    ctx.fillStyle = 'rgba(232,172,80,.92)'; ctx.fill();
    txt('★NEW★ Ⅲ 级天赋 · ' + g3.t3, W / 2 - 26, by2 + 24, Math.round(W * 0.042), '#241d2e', 'center', true);
    txt('分享', W - pad - 30, by2 + 36, Math.max(10, Math.round(W * 0.03)), '#241d2e', 'center', true);
    shopHit(W - pad - 58, by2 + 16, 48, 24, function(){
      var msg = '我抽到了 Ⅲ 级天赋「' + g3.t3 + '」！';
      try {
        if (typeof wx !== 'undefined' && wx.shareAppMessage) wx.shareAppMessage({ title: msg });
        else if (navigator.clipboard) navigator.clipboard.writeText(msg);
      } catch (e) {}
      sfx('pick');
    });
  }
}

/* ---------- 抽卡揭示动画（纯代码绘制） ----------
   0–420ms 卡背脉动 → 420–720ms 翻牌 → 720–1200ms 结果亮相（Ⅲ 级金色爆光） */
var REVEAL = { t0: 0, results: [], t3: '', pre: 0 };

function revealActive(){ return REVEAL.results.length > 0 && performance.now() - REVEAL.t0 < 2200; }

function startReveal(results){
  if (!results || !results.length) return;
  REVEAL.results = results.slice(0, 10);
  REVEAL.t0 = performance.now();
  REVEAL.pre = 320;                 /* 先播 0.32s 的"机器启动"，再翻牌 */
  REVEAL.t3 = '';
  for (var i = 0; i < REVEAL.results.length; i++){
    if (REVEAL.results[i].t3){ REVEAL.t3 = REVEAL.results[i].t3; break; }
  }
  sfx('gachaFlip');
  if (REVEAL.t3){
    setTimeout(function(){ try { sfx('gachaGold'); } catch (e) {} }, 700);
  } else {
    setTimeout(function(){ try { sfx('pick'); } catch (e) {} }, 620);
  }
}

function itemPrizeMeta(prize){
  var p = String(prize || '金币 +30');
  if (p.indexOf('大奖') >= 0){
    return { tier: 3, key: 'SS', name: '大奖', col: '#ffd466', bg: 'rgba(66,46,20,.94)', border: '#ffd166', glow: 'rgba(255,209,102,.7)', iconId: 'buff-parts', shortLabel: '大奖', sub: '已加入金币与碎片！' };
  }
  if (p.indexOf('证') >= 0){
    var lineKey = 'tank';
    if (p.indexOf('近战') >= 0) lineKey = 'blade';
    else if (p.indexOf('远程') >= 0) lineKey = 'shot';
    else if (p.indexOf('魔法') >= 0) lineKey = 'hex';
    else if (p.indexOf('增益') >= 0) lineKey = 'care';
    return { tier: 2, key: 'S', name: '转职证', col: '#dfa8ff', bg: 'rgba(48,30,68,.94)', border: '#c37eff', glow: 'rgba(195,126,255,.65)', iconId: 'gear-' + lineKey, shortLabel: p.replace('转职证', '证'), sub: '已存入，去仓鼠详情即可转职！' };
  }
  if (p.indexOf('碎片') >= 0){
    return { tier: 1, key: 'A', name: '碎片', col: '#c7b6ff', bg: 'rgba(34,29,56,.92)', border: '#9c8ce6', glow: '', iconId: 'buff-parts', shortLabel: p, sub: '攒碎片可在下方免费换抽卡或洗练天赋' };
  }
  return { tier: 1, key: 'A', name: '金币', col: '#ffd98a', bg: 'rgba(44,34,24,.92)', border: '#e8ac50', glow: '', iconId: 'coin', shortLabel: p, sub: '已直接加入当前金币！' };
}

function drawGachaReveal(){
  var now = performance.now();
  var age0 = now - REVEAL.t0;
  var pre = REVEAL.pre || 0;
  var list = REVEAL.results;
  var isItemPool = !!(list[0] && list[0].isItem);

  /* 启动帧：投币 + 扫描线，给抽卡一个"仪式感" */
  if (age0 < pre){
    var k0 = age0 / Math.max(1, pre);
    ctx.save();
    ctx.fillStyle = 'rgba(10,8,16,.92)';
    ctx.fillRect(0, 0, W, H);
    var cx0 = W / 2, cy0 = H * 0.42;
    ctx.strokeStyle = 'rgba(232,172,80,' + (0.35 + 0.45 * Math.abs(Math.sin(now / 90))) + ')';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx0, cy0, 42, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx0, cy0, 30, now / 220, now / 220 + Math.PI * 1.2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    ctx.fillRect(0, H * 0.42 - 2 + Math.sin(now / 120) * 60, W, 3);
    txt('投币…', W / 2, cy0 + 80, Math.max(11, Math.round(W * 0.032)), '#ffd98a', 'center', true);
    ctx.restore();
    shopHit(0, 0, W, H, function(){ REVEAL.t0 = 0; REVEAL.results = []; sfx('tap'); });
    return;
  }
  var age = age0 - pre;
  ctx.save();
  ctx.fillStyle = 'rgba(10,8,16,.88)';
  ctx.fillRect(0, 0, W, H);
  /* 全屏"点一下关闭"先注册，后面的「去编队」按钮才能压在它上面 */
  shopHit(0, 0, W, H, function(){ REVEAL.results = []; sfx('tap'); });

  var cols = list.length > 5 ? 5 : list.length;
  var rows = Math.ceil(list.length / cols);
  var cell = list.length > 1 ? 58 : 108;
  var gapX = 8, gapY = 12;
  var gridW = cols * cell + (cols - 1) * gapX;
  var gridH = rows * cell + (rows - 1) * gapY;
  var x0 = (W - gridW) / 2, y0 = H * 0.34 - gridH / 2 + 40;

  var topGrade = null;
  for (var i = 0; i < list.length; i++){
    var r = list[i];
    var gr = r.isItem ? itemPrizeMeta(r.prize) : ratGrade(r.rat);
    if (!topGrade || gr.tier > topGrade.tier) topGrade = gr;
    var t = age - 420 - i * 55;                 /* 每张错开翻牌 */
    var cx = x0 + (i % cols) * (cell + gapX) + cell / 2;
    var cy = y0 + Math.floor(i / cols) * (cell + gapY) + cell / 2;

    if (t < 0){
      /* 卡背：高品级（S/SS/SSS）提前泛微光，拉满翻牌期待感 */
      var pulse = 0.9 + 0.1 * Math.sin(now / 180 + i);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(pulse, pulse);
      rr(-cell / 2 + 2, -cell / 2 + 2, cell - 4, cell - 4, 10);
      ctx.fillStyle = gr.tier >= 3 ? 'rgba(255,212,102,.24)' : (gr.tier >= 2 ? 'rgba(195,126,255,.20)' : 'rgba(232,172,80,.14)');
      ctx.fill();
      ctx.lineWidth = gr.tier >= 2 ? 2.2 : 1.8;
      ctx.strokeStyle = gr.tier >= 2 ? gr.border : 'rgba(232,172,80,.55)';
      ctx.stroke();
      txt('?', 0, 6, Math.round(cell * 0.42), gr.tier >= 2 ? gr.col : 'rgba(232,172,80,.75)', 'center', true);
      ctx.restore();
    } else {
      /* 翻牌：横向从 0 展开 */
      var k = Math.min(1, t / 260);
      var sx = Math.abs(Math.cos(k * Math.PI));   /* 0→1→0 的翻页感 */
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(Math.max(0.02, sx), 1);
      if (gr.glow && k >= 1){
        ctx.shadowColor = gr.glow;
        ctx.shadowBlur = gr.tier >= 3 ? 16 : 10;
      }
      rr(-cell / 2 + 2, -cell / 2 + 2, cell - 4, cell - 4, 10);
      ctx.fillStyle = gr.bg; ctx.fill();
      ctx.lineWidth = gr.tier >= 3 ? 2.4 : (gr.tier >= 2 ? 1.8 : 1.2);
      ctx.strokeStyle = gr.border;
      ctx.stroke();
      ctx.restore();

      if (k >= 1){
        if (r.isItem){
          var icS = list.length > 1 ? 26 : 48;
          var icY = cy - (list.length > 1 ? 10 : 12);
          if (gr.iconId === 'coin'){
            ctx.save();
            ctx.fillStyle = '#ffd166';
            ctx.beginPath(); ctx.arc(cx, icY, icS * 0.46, 0, Math.PI * 2); ctx.fill();
            ctx.lineWidth = 2; ctx.strokeStyle = '#9c5f18'; ctx.stroke();
            txt('$', cx, icY + Math.round(icS * 0.16), Math.round(icS * 0.52), '#331b12', 'center', true);
            ctx.restore();
          } else {
            var icImg = (typeof iconImg === 'function') ? iconImg(gr.iconId) : null;
            if (icImg){
              ctx.save(); ctx.imageSmoothingEnabled = false;
              ctx.drawImage(icImg, Math.round(cx - icS / 2), Math.round(icY - icS / 2), icS, icS);
              ctx.restore();
            }
          }
          if (list.length > 1){
            var sLbl = gr.shortLabel.replace(/\s+/g, '');
            if (sLbl.length > 6) sLbl = sLbl.slice(0, 6);
            txt(sLbl, cx, cy + cell * 0.34, 8.5, gr.col, 'center', true);
          } else {
            txt(r.prize || gr.name, cx, cy + cell * 0.42, Math.round(W * 0.036), gr.col, 'center', true);
            txt(gr.sub, cx, cy + cell * 0.58, Math.round(W * 0.027), '#d8ccff', 'center');
          }
        } else {
          drawRatAt(r.rat, cx, cy - (list.length > 1 ? 4 : 8), 64, 1);
          drawGradeBadge(r.rat, cx + cell / 2 - 4, cy - cell / 2 + 4, list.length > 1);
          if (list.length === 1){
            var ratHead = (!r.rat.line || r.rat.line === 'none')
              ? '工鼠'
              : ((LINE_NAME[r.rat.line] || '') + ' · ' + (TIER_LABEL[r.rat.tier || 1] || ''));
            txt(ratHead + ' · ' + gr.key + '级' + gr.name,
                cx, cy + cell * 0.44, Math.round(W * 0.032), gr.col, 'center', true);
            txt(talentText(r.rat), cx, cy + cell * 0.58, Math.round(W * 0.028), '#ffd98a', 'center');
            var skNames = (r.rat.skills || []).map(function(s){
              var sd = skillDefs()[s.id] || {};
              return (sd.name || s.id) + (['Ⅰ', 'Ⅱ', 'Ⅲ'][(s.lv || 1) - 1] || '');
            });
            if (skNames.length){
              txt('主动技：' + skNames.join(' · '), cx, cy + cell * 0.72, Math.round(W * 0.026), '#8fb8ff', 'center', true);
            }
          }
        }
      }
    }
  }

  /* 抽到 S / SS / SSS 或 Ⅲ 级天赋：全屏品级爆光 + 顶部出货欢呼横幅 */
  var showBurst = (topGrade && topGrade.tier >= 2) || REVEAL.t3;
  if (showBurst && age > 650){
    var a = Math.min(1, (age - 650) / 300);
    var bCol = (topGrade && topGrade.tier >= 4) ? '255,118,76'
             : ((topGrade && topGrade.tier >= 3) || REVEAL.t3 ? '255,209,102' : '195,126,255');
    var bTitle = isItemPool
      ? ((topGrade && topGrade.tier >= 3) ? '★ 出金！道具池大奖！' : '★ 出货！获得转职证！')
      : ((topGrade && topGrade.tier >= 4) ? '🔥 出彩！SSS 级神话仓鼠！'
         : ((topGrade && topGrade.tier >= 3) ? '🌟 出金！SS 级传说仓鼠！'
         : (REVEAL.t3 ? ('★NEW★ Ⅲ 级天赋 · ' + REVEAL.t3) : '✨ 出紫！S 级稀有仓鼠！')));
    var bTxtCol = (topGrade && topGrade.tier >= 3) || REVEAL.t3 ? '#ffd466' : '#dfa8ff';
    ctx.save();
    ctx.globalAlpha = a * (0.72 + 0.28 * Math.sin(now / 150));
    var g = ctx.createRadialGradient(W / 2, H * 0.34, 10, W / 2, H * 0.34, W * 0.8);
    g.addColorStop(0, 'rgba(' + bCol + ',.48)');
    g.addColorStop(1, 'rgba(' + bCol + ',0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    txt(bTitle, W / 2, H * 0.16, Math.round(W * 0.044), bTxtCol, 'center', true);
  }

  var fy = H * 0.74;
  if (isItemPool){
    txt('道具已发放！当前 金币 ' + SHOP.coins + ' · 碎片 ' + (SHOP.shard | 0),
        W / 2, fy, Math.max(10, Math.round(W * 0.028)), '#ffd98a', 'center', true);
  } else {
    /* 结果去向：加入队伍 / 满员折碎片 */
    var joined = 0, sharded = 0, boxedN = 0;
    for (var qi = 0; qi < list.length; qi++){
      if (list[qi].shard) sharded += list[qi].shard;
      else if (list[qi].boxed) boxedN++;
      else joined++;
    }
    var msgParts = [];
    if (boxedN) msgParts.push('进仓鼠盒 ' + boxedN + ' 只');
    if (joined) msgParts.push('进仓鼠栏 ' + joined + ' 只');
    if (sharded) msgParts.push('折成 ' + sharded + ' 碎片');
    var msg = msgParts.join(' · ') + '（盒 ' + boxList().length + '/' + boxCap() +
              ' · 栏 ' + SHOP.rats.length + '/' + rosterCap() + '）';
    txt(msg, W / 2, fy, Math.max(10, Math.round(W * 0.028)), joined ? '#79c98a' : '#c7b6ff', 'center', true);

    if (boxedN || joined){
      var gbW = 148, gbH = 34, gbX = W / 2 - gbW / 2, gbY = fy + 14;
      rr(gbX, gbY, gbW, gbH, 17);
      ctx.fillStyle = C.amber; ctx.fill();
      txt('去仓鼠盒挑人 →', W / 2, gbY + 23, Math.max(11, Math.round(W * 0.029)), '#241d2e', 'center', true);
      shopHit(gbX, gbY, gbW, gbH, function(){
        REVEAL.results = [];
        SHOP.page = 'box';
        BOX.sel = -1;
        sfx('tap');
      });
    }
  }

  txt(list.length > 1 ? '十连结果 · 点屏幕继续' : '点屏幕继续', W / 2, H * 0.90,
      Math.max(10, Math.round(W * 0.03)), C.muted, 'center');
  ctx.restore();
}

/* ================= 组装页（独立页面） ================= */
var FUSE = { main: -1, sub: -1, result: null, t0: 0, tab: 'all', page: 0 };

/* 组装二次确认：写清"技能 8%/条、额外天赋 2.5%/条被吃，槽1 免疫" */
function drawFuseConfirm(){
  var c = FUSE.confirm;
  var pv = fusePreview(c.main, c.sub);
  if (!pv){ FUSE.confirm = null; return; }
  var pad = L.pad;
  ctx.save();
  ctx.fillStyle = 'rgba(10,8,16,.88)';
  ctx.fillRect(0, 0, W, H);
  shopHit(0, 0, W, H, function(){ FUSE.confirm = null; sfx('tap'); });

  var bx = pad, by = Math.round(H * 0.22), bw = W - pad * 2, bh = 300;
  rr(bx, by, bw, bh, 14);
  ctx.fillStyle = C.panel; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(232,172,80,.7)'; ctx.stroke();

  txt('确认组装', bx + 16, by + 26, Math.round(W * 0.045), C.ink, 'left', true);
  txt('消耗 ' + pv.cost + ' 金币 · 副鼠消失', bx + 16, by + 48,
      Math.max(9, Math.round(W * 0.025)), C.muted, 'left');

  var lines = [
    '槽1 职业天赋：必留（不受损耗影响）',
    '主动技能：主鼠「较高」留存 · 副鼠「中等」留存 · 双鼠共有「极高」留存',
    '额外天赋：主鼠「较高」留存 · 副鼠「中等」留存（存在极小损耗）',
    '同名技能 / 天赋合并保留较高等级（Ⅲ 封顶）'
  ];
  for (var i = 0; i < lines.length; i++){
    txt('· ' + lines[i], bx + 16, by + 74 + i * 18,
        Math.max(8, Math.round(W * 0.023)), '#b5acc9', 'left');
  }
  var skN = (pv.skillRows || []).length;
  var talN = (pv.talentRows || []).length;
  txt('本次预测：主动技能 ' + skN + ' 项 · 天赋技能 ' + talN + ' 项',
      bx + 16, by + 156, Math.max(9, Math.round(W * 0.025)), '#ffd98a', 'left', true);

  /* 两个按钮 */
  var bw2 = Math.round((bw - 44) / 2), bh2 = 40, by2 = by + bh - 56;
  rr(bx + 16, by2, bw2, bh2, 20);
  ctx.fillStyle = '#241d2e'; ctx.fill();
  ctx.strokeStyle = '#332b45'; ctx.lineWidth = 1; ctx.stroke();
  txt('取消', bx + 16 + bw2 / 2, by2 + 26, Math.max(10, Math.round(W * 0.03)), C.muted, 'center', true);
  shopHit(bx + 16, by2, bw2, bh2, function(){ FUSE.confirm = null; sfx('tap'); });

  rr(bx + 28 + bw2, by2, bw2, bh2, 20);
  ctx.fillStyle = C.amber; ctx.fill();
  txt('确认组装', bx + 28 + bw2 + bw2 / 2, by2 + 26, Math.max(10, Math.round(W * 0.03)), '#241d2e', 'center', true);
  shopHit(bx + 28 + bw2, by2, bw2, bh2, function(){
    var ma0 = fuseResolve(c.main), sb0 = fuseResolve(c.sub);
    var mainRat = ma0 ? ma0.rat : null, subRat = sb0 ? sb0.rat : null;
    FUSE.confirm = null;
    var res = fuseRats(c.main, c.sub);
    if (!res) return;
    if (SHOP.tutDone && !SHOP.tutDone.step3) markTutDone('step3');
    FUSE.result = res;
    FUSE.t0 = performance.now();
    FUSE.anim = { t0: performance.now(), main: mainRat, sub: subRat, res: res.fused,
                  gotExtra: res.gotExtra, refunded: res.refunded,
                  keptTalents: res.keptTalents || (res.fused && res.fused.talents) || [],
                  keptSkills: res.keptSkills || (res.fused && res.fused.skills) || [],
                  missedTalents: res.missedTalents || [],
                  missedSkills: res.missedSkills || [],
                  lostSkills: res.lostSkills, lostTalents: res.lostTalents };
    sfx('fuseClash');
    setTimeout(function(){ try { sfx('fuseWin'); } catch (e) {} }, 700);
    FUSE.main = -1; FUSE.sub = -1;
  });
  ctx.restore();
}

function drawFuseAnim(){
  HITS = [];
  var a = FUSE.anim;
  var age = performance.now() - a.t0;
  var cx = W / 2, cy = H * 0.25;
  ctx.save();
  ctx.fillStyle = 'rgba(10,8,16,.90)';
  ctx.fillRect(0, 0, W, H);

  var k = Math.min(1, age / 520);
  var ease = 1 - Math.pow(1 - k, 3);
  var spread = (1 - ease) * (W * 0.34) + 6;

  if (age < 520){
    drawRatAt(a.main, cx - spread, H * 0.42, 64, 1);
    drawRatAt(a.sub, cx + spread, H * 0.42, 64, 1);
    ctx.strokeStyle = 'rgba(232,172,80,.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - spread - 40, H * 0.42); ctx.lineTo(cx - spread - 8, H * 0.42);
    ctx.moveTo(cx + spread + 40, H * 0.42); ctx.lineTo(cx + spread + 8, H * 0.42);
    ctx.stroke();
    shopHit(0, 0, W, H, function(){ a.t0 = performance.now() - 1200; sfx('tap'); });
    ctx.restore();
    return;
  } else if (age < 700){
    var f = (age - 520) / 180;
    ctx.save();
    ctx.globalAlpha = 1 - f * 0.3;
    var g = ctx.createRadialGradient(cx, H * 0.42, 4, cx, H * 0.42, W * (0.25 + f * 0.5));
    g.addColorStop(0, 'rgba(255,255,255,' + (0.95 - f * 0.5) + ')');
    g.addColorStop(1, 'rgba(232,172,80,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
    shopHit(0, 0, W, H, function(){ a.t0 = performance.now() - 1200; sfx('tap'); });
    ctx.restore();
    return;
  }

  /* ---------- 组装结果结算卡（清晰列出「已保留」与「已丢失」的天赋/技能） ---------- */
  var p = Math.min(1, (age - 700) / 360);
  var pad = L.pad;
  var mw = W - pad * 2;
  var mh = Math.min(H - 96, 512);
  var mx = pad, my = Math.round((H - mh) / 2);
  var gr = ratGrade(a.res);

  pxPanel(mx, my, mw, mh, '#211933', gr.tier >= 2 ? gr.border : '#ffd166', 2);

  /* 顶部：立绘 + 评级 + 标题 */
  var picY = my + 62;
  var scale = 0.72 + 0.28 * p;
  drawRatAt(a.res, cx, picY, 92 * scale, Math.min(1, p * 1.6));
  if (p < 1){
    ctx.save();
    ctx.globalAlpha = 1 - p;
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, picY, 44 + p * 66, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  drawGradeBadge(mx + mw - 44, my + 12, gr, false);
  txt('组装完成！', cx, my + 124, 15, '#ffd166', 'center', true);
  txt(ratLabel(a.res) + ' · ' + ratLineLabel(a.res), cx, my + 144, 10, '#d8ccff', 'center');

  var romanR = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
  function fmtTal(t){ return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id) + (romanR[(t.lv || 1) - 1] || t.lv || ''); }
  function fmtSk(t){ return skillName(t.id) + (romanR[(t.lv || 1) - 1] || t.lv || ''); }

  var bx = mx + 14, bw = mw - 28;
  /* 区块 1：✓ 已保留（天赋在前，主动技能在后） */
  var kY = my + 160, kH = 122;
  pxPanel(bx, kY, bw, kH, 'rgba(30,48,38,.78)', 'rgba(121,201,138,.65)', 1.2);
  txt('✓ 已保留（继承到新仓鼠）', bx + 10, kY + 19, 10.5, '#9ce8b2', 'left', true);

  var kTal = (a.keptTalents || []).map(fmtTal);
  var kSk = (a.keptSkills || []).map(fmtSk);
  txt('天赋技能：', bx + 10, kY + 45, 9.5, '#ffd98a', 'left', true);
  txt(kTal.length ? kTal.join(' · ') : '无', bx + 68, kY + 45, 9.5, kTal.length ? '#fff0c2' : '#8b80a0', 'left', kTal.length > 0);
  txt('主动技能：', bx + 10, kY + 72, 9.5, '#8fd4ff', 'left', true);
  var kSkStr = kSk.length ? kSk.join(' · ') : '无';
  txt(kSkStr.length > 22 ? (kSkStr.slice(0, 22) + '…') : kSkStr, bx + 68, kY + 72, 9.5, kSk.length ? '#d8f0ff' : '#8b80a0', 'left', kSk.length > 0);
  if (a.refunded > 0){
    txt('未继承额外能力 · 保底返还 +' + a.refunded + ' 碎片', bx + 10, kY + 102, 9.5, '#ffd166', 'left', true);
  } else {
    txt('本次共保留 ' + kTal.length + ' 条天赋、' + kSk.length + ' 个主动技能', bx + 10, kY + 102, 9, '#b5e8c6', 'left');
  }

  /* 区块 2：✕ 已丢失（天赋在前，主动技能在后） */
  var lY = kY + kH + 12, lH = 114;
  var mTal = (a.missedTalents || []).map(fmtTal);
  var mSk = (a.missedSkills || []).map(fmtSk);
  var anyLost = mTal.length > 0 || mSk.length > 0;
  pxPanel(bx, lY, bw, lH, anyLost ? 'rgba(54,28,32,.78)' : 'rgba(32,38,48,.74)',
          anyLost ? 'rgba(217,109,85,.68)' : 'rgba(121,201,138,.40)', 1.2);
  txt(anyLost ? '✕ 已丢失（本次未继承）' : '✕ 已丢失', bx + 10, lY + 19, 10.5, anyLost ? '#ff9d8a' : '#9ce8b2', 'left', true);
  if (!anyLost){
    txt('全部天赋与主动技能完美保留，无一丢失！', bx + 10, lY + 56, 10, '#9ce8b2', 'left', true);
  } else {
    txt('天赋技能：', bx + 10, lY + 47, 9.5, '#ffb4a3', 'left', true);
    txt(mTal.length ? mTal.join(' · ') : '无丢失', bx + 68, lY + 47, 9.5, mTal.length ? '#ffd2c8' : '#8b80a0', 'left', mTal.length > 0);
    txt('主动技能：', bx + 10, lY + 75, 9.5, '#ffb4a3', 'left', true);
    var mSkStr = mSk.length ? mSk.join(' · ') : '无丢失';
    txt(mSkStr.length > 22 ? (mSkStr.slice(0, 22) + '…') : mSkStr, bx + 68, lY + 75, 9.5, mSk.length ? '#ffd2c8' : '#8b80a0', 'left', mSk.length > 0);
    txt('提示：双方共有的技能/天赋留存概率极高', bx + 10, lY + 100, 8.5, '#b5acc9', 'left');
  }

  /* 底部确认按钮 */
  var btnW = Math.min(200, bw), btnH = 42;
  var btnX = mx + Math.round((mw - btnW) / 2), btnY = my + mh - btnH - 16;
  pxBtn(btnX, btnY, btnW, btnH, C.amber, '#9c5f18', '#ffe3a8', true);
  txt('收下仓鼠', btnX + btnW / 2, btnY + 25, 12.5, '#24150e', 'center', true);
  shopHit(btnX, btnY, btnW, btnH, function(){ FUSE.anim = null; sfx('tap'); });
  ctx.restore();
}

/* 底部精简提示卡 */
function drawLoopTips(pad, y, w){
  var h = 58;
  rr(pad, y, w, h, 10);
  ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.stroke();
  txt('小贴士：多余仓鼠可「分解」换碎片', pad + 12, y + 23,
      Math.max(9.5, Math.round(W * 0.025)), C.amber, 'left', true);
  txt('碎片可用来洗练天赋等级，或直接换抽！', pad + 12, y + 43,
      Math.max(9, Math.round(W * 0.0235)), '#9b92b3', 'left');
}

/* ================= 仓鼠盒（仓库页） ================= */
var BOX = { page: 0, sel: -1 };

/* ================= 背包（转职证 / 技能书） ================= */
function drawBagPage(){
  HITS = [];
  var pad = L.pad;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();
  txt('背包', pad, 39, Math.round(W * 0.045), C.ink, 'left', true);
  gachaBackBtn(pad);

  var selRat = SHOP.rats[SHOP.sel];
  txt(selRat ? ('当前选中：' + (ratLabel(selRat) || '仓鼠') + ' · ' + ratLineLabel(selRat)) : '先在队伍里选一只仓鼠，再回来用道具',
      pad, 68, Math.max(10, Math.round(W * 0.026)), '#b5acc9', 'left');

  var y = 92;
  /* ---- 转职证 ---- */
  txt('转职证', pad, y, Math.max(12, Math.round(W * 0.03)), '#ffd98a', 'left', true);
  y += 12;
  var g = gearList();
  var keys = [];
  for (var k in g){ if (g[k] > 0) keys.push(k); }
  if (!keys.length){
    txt('没有存证 —— 商店 / 道具池可得', pad, y + 16, Math.max(10, Math.round(W * 0.025)), '#8f86a6', 'left');
    y += 32;
  } else {
    var shownG = Math.min(keys.length, 6);
    for (var gi = 0; gi < shownG; gi++){
      var key = keys[gi], kp = key.split("-");
      var line = kp[0], gt = parseInt(kp[1], 10);
      var rowY = y + gi * 48;
      rr(pad, rowY, W - pad * 2, 42, 10);
      ctx.fillStyle = 'rgba(42,34,48,.88)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(232,172,80,.48)'; ctx.stroke();
      var cImg = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["cert-" + (gt - 1)]) : null;
      if (cImg){
        ctx.save(); ctx.imageSmoothingEnabled = false;
        ctx.drawImage(cImg, pad + 8, rowY + 7, 28, 28);
        ctx.restore();
      }
      txt((LINE_NAME[line] || line) + (TIER_LABEL[gt] || "") + "证 ×" + g[key],
          pad + (cImg ? 44 : 12), rowY + 26, Math.max(11, Math.round(W * 0.027)), C.ink, "left", true);
      var curT = selRat ? (selRat.tier || 1) : 0;
      var curL = selRat ? (selRat.line || "none") : "none";
      var okL = selRat && (curL === "none" || curL === line);
      var okT = selRat && (gt === curT + 1);
      var canUse = !!(okL && okT);
      var whyG = !selRat ? "未选鼠" : (curT >= 4 ? "已满阶" : (!okL ? "线路不符" : ("需" + (curT + 1) + "阶")));
      var bw = 72, bx = W - pad - bw - 8;
      rr(bx, rowY + 8, bw, 26, 13);
      ctx.fillStyle = canUse ? C.amber : "#241d2e"; ctx.fill();
      if (!canUse){ ctx.lineWidth = 1; ctx.strokeStyle = "#3c3352"; ctx.stroke(); }
      txt(canUse ? "用给选中" : whyG, bx + bw / 2, rowY + 25, Math.max(9, Math.round(W * 0.024)),
          canUse ? "#241d2e" : "#9d93b5", "center", true);
      var _tutBg1 = activeShopTut();
      if (_tutBg1 && _tutBg1.key === 'step2' && canUse) setTutTarget(bx, rowY + 8, bw, 26, '点这里使用');
      (function(key2, ok){
        shopHit(bx, rowY + 8, bw, 26, function(){
          if (!ok){ sfx("invalid"); return; }
          if (gearUse(SHOP.sel, key2)){ pushLog("用证成功"); } else { sfx("invalid"); }
        });
      })(key, canUse);
    }
    y += shownG * 48 + 10;
  }

  /* ---- 技能书 ---- */
  txt('技能书', pad, y + 10, Math.max(12, Math.round(W * 0.03)), '#e4dcff', 'left', true);
  y += 22;
  var books = SHOP.books || {};
  var bkeys = [];
  for (var b in books){ if (books[b] > 0) bkeys.push(b); }
  if (!bkeys.length){
    txt('没有技能书 —— 商店可买', pad, y + 16, Math.max(10, Math.round(W * 0.025)), '#8f86a6', 'left');
    y += 32;
  } else {
    var shownB = 0;
    for (var bi = 0; bi < bkeys.length && bi < 6; bi++){
      var sid = bkeys[bi];
      var rowY2 = y + bi * 48;
      if (rowY2 > H - 120) break;
      shownB++;
      rr(pad, rowY2, W - pad * 2, 42, 10);
      ctx.fillStyle = 'rgba(38,31,54,.88)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(199,182,255,.48)'; ctx.stroke();
      var hasIc = drawSkillIcon(sid, pad + 20, rowY2 + 21, 22);
      txt("《" + skillName(sid) + "》 ×" + books[sid], pad + (hasIc ? 40 : 12), rowY2 + 26,
          Math.max(11, Math.round(W * 0.027)), C.ink, "left", true);
      var own = !!(selRat && (selRat.skills || []).some(function(x){ return x.id === sid; }));
      var sameLine = selRat && selRat.line && selRat.line !== "none" &&
        (((RULES && RULES.skillBooks) || {})[selRat.line] || []).indexOf(sid) >= 0;
      var canLearn = !!(selRat && sameLine && !own);
      var bw2 = 72, bx2 = W - pad - bw2 - 8;
      rr(bx2, rowY2 + 8, bw2, 26, 13);
      ctx.fillStyle = canLearn ? C.amber : "#241d2e"; ctx.fill();
      if (!canLearn){ ctx.lineWidth = 1; ctx.strokeStyle = "#3c3352"; ctx.stroke(); }
      txt(own ? "已学会" : (canLearn ? "学习" : "职业不符"), bx2 + bw2 / 2, rowY2 + 25,
          Math.max(9, Math.round(W * 0.024)), canLearn ? "#241d2e" : "#9d93b5", "center", true);
      var _tutBg2 = activeShopTut();
      if (_tutBg2 && _tutBg2.key === 'step2' && canLearn) setTutTarget(bx2, rowY2 + 8, bw2, 26, '点这里学习');
      (function(sid2, ok){
        shopHit(bx2, rowY2 + 8, bw2, 26, function(){
          if (!ok){ sfx("invalid"); return; }
          SHOP.books[sid2]--;
          selRat.skills = selRat.skills || [];
          selRat.skills.push({ id: sid2, lv: 1 });
          pushLog("学会了《" + skillName(sid2) + "》");
          if (SHOP.tutDone && !SHOP.tutDone.step2){
            markTutDone('step2');
            if (typeof floatText === 'function') floatText('完成第2课 · 强化成功！', W / 2, Math.round(H * 0.36), '#ffd166', true);
          }
          rebuildUnitsIfShop(); shopSave(); sfx("pick");
        });
      })(sid, canLearn);
    }
    y += shownB * 48 + 8;
  }

  /* 底部小贴士卡片：收尾页面节奏 */
  var tipY = Math.min(H - 96, Math.max(y + 12, H - 108));
  rr(pad, tipY, W - pad * 2, 62, 12);
  ctx.fillStyle = 'rgba(28,22,40,.84)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.09)'; ctx.stroke();
  txt('获取途径：商店每日货架 / 抽奖道具池', pad + 14, tipY + 25, Math.max(10, Math.round(W * 0.025)), '#ffd98a', 'left', true);
  txt('想给别的仓鼠用？先回「队伍」点选目标仓鼠', pad + 14, tipY + 46, Math.max(10, Math.round(W * 0.024)), '#a89ec0', 'left');
}

function drawBoxPage(){
  HITS = [];
  var pad = L.pad;
  var box = boxList();
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();
  txt('仓鼠盒', pad, 39, Math.round(W * 0.045), C.ink, 'left', true);
  gachaBackBtn(pad);
  txt('盒 ' + box.length + '/' + boxCap() + ' · 仓鼠栏 ' + SHOP.rats.length + '/' + rosterCap() +
      ' · 碎片 ' + (SHOP.shard | 0),
      pad, 66, Math.max(10, Math.round(W * 0.025)), '#b5acc9', 'left');
  if (box.length > 1){
    var sbW = 66, sbH = 20, sbX = W - pad - sbW, sbY = 51;
    pxPanel(sbX, sbY, sbW, sbH, 'rgba(46,36,68,.92)', 'rgba(255,209,102,.55)', 1);
    txt('按品质排 ↓', sbX + sbW / 2, sbY + 13.5, 8.5, '#ffe399', 'center', true);
    shopHit(sbX, sbY, sbW, sbH, function(){
      box.sort(function(a, b){
        var ga = ratGrade(a), gb = ratGrade(b);
        if (gb.pts !== ga.pts) return gb.pts - ga.pts;
        if ((b.tier || 1) !== (a.tier || 1)) return (b.tier || 1) - (a.tier || 1);
        return ((b.skills ? b.skills.length : 0) - (a.skills ? a.skills.length : 0)) ||
               ((b.talents ? b.talents.length : 0) - (a.talents ? a.talents.length : 0));
      });
      BOX.page = 0; BOX.sel = -1;
      if (typeof saveShop === 'function') saveShop();
      sfx('tap');
    });
  }

  if (!box.length){
    txt('盒子里还没有仓鼠', W / 2, H * 0.36,
        Math.max(13, Math.round(W * 0.034)), C.ink, 'center', true);
    txt('抽卡得到的仓鼠会先进这里，再手动搬进「我的队伍」', W / 2, H * 0.36 + 28,
        Math.max(10, Math.round(W * 0.025)), '#b5acc9', 'center');
    var gbW = 180, gbH = 46, gbX = (W - gbW) / 2, gbY = H * 0.36 + 56;
    rr(gbX, gbY, gbW, gbH, 23);
    ctx.fillStyle = C.amber; ctx.fill();
    txt('去抽卡 →', W / 2, gbY + 30, Math.max(11, Math.round(W * 0.031)), '#241d2e', 'center', true);
    shopHit(gbX, gbY, gbW, gbH, function(){ SHOP.page = 'gacha'; sfx('tap'); });
    return;
  }

  /* 3 列 × 3 行，每页 9 只（空槽画虚线框，版面更规整） */
  var COLS = 3, ROWS = 3, PER = COLS * ROWS;
  var gx = 8, gy = 8;
  var cw = Math.round((W - pad * 2 - gx * (COLS - 1)) / COLS);
  var ch = Math.round(cw * 0.88);
  var top = 78;
  var pages = Math.max(1, Math.ceil(box.length / PER));
  BOX.page = Math.min(Math.max(0, BOX.page | 0), pages - 1);
  var start = BOX.page * PER;

  for (var slotI = 0; slotI < PER; slotI++){
    var i = start + slotI;
    var cx = pad + (slotI % COLS) * (cw + gx);
    var cy = top + Math.floor(slotI / COLS) * (ch + gy);
    if (i >= box.length){
      ctx.save();
      ctx.setLineDash([4, 4]);
      rr(cx, cy, cw, ch, 10);
      ctx.fillStyle = 'rgba(255,255,255,.02)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(140,130,168,.24)'; ctx.stroke();
      ctx.restore();
      continue;
    }
    var rat = box[i];
    var sel = BOX.sel === i;
    var gr = ratGrade(rat);
    /* 按品级给卡面着色：SSS 红金 / SS 传说金 / S 稀有紫 / A 精良蓝 / B 普通灰，一眼区分好坏 */
    var cardBg = sel ? 'rgba(68,50,28,.96)'
      : (gr.tier >= 4 ? 'rgba(66,26,28,.94)'
      : (gr.tier === 3 ? 'rgba(58,44,22,.94)'
      : (gr.tier === 2 ? 'rgba(46,28,64,.94)'
      : (gr.tier === 1 ? 'rgba(24,42,60,.92)' : 'rgba(30,25,42,.88)'))));
    var cardBd = sel ? '#fff2b3' : (gr.tier >= 1 ? gr.border : 'rgba(150,142,174,.26)');
    var cardLw = sel ? 2.2 : (gr.tier >= 3 ? 1.8 : (gr.tier >= 1 ? 1.3 : 1));
    pxPanel(cx, cy, cw, ch, cardBg, cardBd, cardLw);

    /* 高品级顶部光带 + 立绘底光 */
    if (gr.tier >= 1){
      ctx.fillStyle = gr.col;
      ctx.fillRect(cx + 3, cy + 2, cw - 6, 2);
    }
    if (gr.glow){
      ctx.save();
      ctx.fillStyle = gr.glow;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(cx + 12, cy + 20, cw - 24, Math.round(ch * 0.42));
      ctx.restore();
    }

    drawRatAt(rat, cx + cw / 2, cy + ch * 0.45, Math.min(46, ch * 0.46), 1);

    /* 右上角醒目品级徽章（SSS / SS / S / A / B） */
    drawGradeBadge(rat, cx + cw - 5, cy + 6, true);

    /* 左上角展示携带的主动技能图标（最多 3 个，避免与右上角品级徽章冲突） */
    var bSk = rat.skills || [];
    if (bSk.length){
      var maxIc = Math.min(3, bSk.length);
      var icSz = 14, icGap = 2;
      var sx0 = cx + 5, sy0 = cy + 6;
      for (var bi2 = 0; bi2 < maxIc; bi2++){
        var sItem = bSk[bi2];
        var sd = skillDefs()[sItem.id] || {};
        var sCol = sd.kind === 'mag' ? '#8fb8ff' : (sd.kind === 'buff' ? '#79c98a' : '#ffb37a');
        var ix = sx0 + bi2 * (icSz + icGap);
        rr(ix, sy0, icSz, icSz, 3);
        ctx.fillStyle = 'rgba(18,14,28,.90)'; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = sCol; ctx.stroke();
        var okIc = drawSkillIcon(sItem.id, ix + icSz / 2, sy0 + icSz / 2, 11);
        if (!okIc){
          txt((sd.name || sItem.id || '?').slice(0, 1), ix + icSz / 2, sy0 + 10.5, 8, sCol, 'center', true);
        }
        if ((sItem.lv || 1) > 1){
          txt(String(sItem.lv), ix + icSz - 1.5, sy0 + icSz - 1, 6.5, '#ffe680', 'right', true);
        }
      }
      if (bSk.length > maxIc){
        txt('+' + (bSk.length - maxIc), sx0 + maxIc * (icSz + icGap) + 1, sy0 + 10.5, 7.5, '#b8d4ff', 'left', true);
      }
    }

    /* 底部第一行：名字（若为高阶仓鼠附带 2阶/3阶 标） */
    var name = ratLabel(rat); if (name.length > 4) name = name.slice(0, 4);
    var tierTag = (rat.tier && rat.tier > 1) ? (' ' + rat.tier + '阶') : '';
    txt(name + tierTag, cx + cw / 2, cy + ch - 21, Math.max(9.5, Math.round(W * 0.025)),
        gr.tier >= 3 ? '#fff3cc' : C.ink, 'center', true);

    /* 底部第二行：直观好坏摘要（多天赋显示 +N，无天赋无技能标灰提示普通） */
    var ts = rat.talents || [];
    if (ts.length){
      var roman = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
      var t0 = ts[0];
      var tStr = (TALENT_DEF[t0.id] ? TALENT_DEF[t0.id].name : t0.id).slice(0, 2) + (roman[(t0.lv || 1) - 1] || '');
      if (ts.length > 1) tStr += ' +' + (ts.length - 1);
      txt(tStr, cx + cw / 2, cy + ch - 7, Math.max(8.5, Math.round(W * 0.022)), '#ffd98a', 'center', ts.length > 1);
    } else if (bSk.length){
      txt('技' + bSk.length + ' · ' + gr.name, cx + cw / 2, cy + ch - 7, Math.max(8.5, Math.round(W * 0.022)), gr.col, 'center');
    } else {
      txt('普通 · 无天赋', cx + cw / 2, cy + ch - 7, Math.max(8.5, Math.round(W * 0.021)), '#7d7396', 'center');
    }
    (function(idx){
      shopHit(cx, cy, cw, ch, function(){ BOX.sel = (BOX.sel === idx) ? -1 : idx; sfx('tap'); });
    })(i);
  }

  /* 翻页 */
  if (pages > 1){
    var pw = 34, phh = 26, pyy = top + ROWS * (ch + gy) + 6;
    function pg(bx, label, dir, on){
      rr(bx, pyy, pw, phh, 6);
      ctx.fillStyle = on ? C.panel2 : '#241d2e'; ctx.fill();
      ctx.strokeStyle = on ? C.line : '#332b45'; ctx.lineWidth = 1; ctx.stroke();
      txt(label, bx + pw / 2, pyy + 17, 12, on ? C.ink : '#7d7396', 'center', true);
      shopHit(bx, pyy, pw, phh, function(){
        if (!on) { sfx('invalid'); return; }
        BOX.page = Math.min(pages - 1, Math.max(0, BOX.page + dir)); BOX.sel = -1; sfx('tap');
      });
    }
    pg(pad, '‹', -1, BOX.page > 0);
    pg(pad + pw + 6, '›', 1, BOX.page < pages - 1);
    txt((BOX.page + 1) + '/' + pages, pad + pw * 2 + 18, pyy + 17,
        Math.max(10, Math.round(W * 0.025)), '#b5acc9', 'left');
  }

  /* 选中操作（展示天赋 + 携带技能，未选中时收成紧凑提示条） */
  var hasSel = BOX.sel >= 0 && !!box[BOX.sel];
  var panelH = hasSel ? 148 : 60;
  var oy = H - panelH - 30;
  pxPanel(pad, oy, W - pad * 2, panelH, 'rgba(30,24,44,.94)',
          hasSel ? 'rgba(232,172,80,.48)' : 'rgba(255,255,255,.12)', 1);
  if (!hasSel){
    txt('↑ 先点上面的仓鼠，再查看技能并「取出 / 分解」', W / 2, oy + 36, Math.max(10, Math.round(W * 0.027)), '#cfc6e2', 'center', true);
    return;
  }
  var cur = box[BOX.sel];
  txt(ratLabel(cur) + ' · ' + ratLineLabel(cur), pad + 14, oy + 24,
      Math.max(11, Math.round(W * 0.029)), C.ink, 'left', true);
  drawGradeBadge(cur, W - pad - 12, oy + 12, false);

  var romanB = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
  var tl = (cur.talents || []).map(function(t){
    return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id) + (romanB[(t.lv || 1) - 1] || '');
  }).join(' · ');
  txt('天赋', pad + 14, oy + 46, Math.max(10, Math.round(W * 0.025)), '#a89ec0', 'left', true);
  txt(tl || '无', pad + 48, oy + 46, Math.max(10, Math.round(W * 0.025)), tl ? '#ffd98a' : '#7d7396', 'left');

  /* 携带技能行：图标 + 技能名 + 等级，超出则显示 +N */
  var skB = cur.skills || [];
  var skY = oy + 68;
  txt('技能', pad + 14, skY, Math.max(10, Math.round(W * 0.025)), '#a89ec0', 'left', true);
  if (!skB.length){
    txt('无', pad + 48, skY, Math.max(10, Math.round(W * 0.025)), '#7d7396', 'left');
  } else {
    var cxB = pad + 48;
    for (var sb = 0; sb < skB.length; sb++){
      var dB = skillDefs()[skB[sb].id] || {};
      var lblB = (dB.name || skB[sb].id) + (romanB[Math.min(3, Math.max(1, skB[sb].lv || 1)) - 1] || '');
      var needB = 18 + lblB.length * 10 + 10;
      if (cxB + needB > W - pad - 24) break;
      var hasIcB = drawSkillIcon(skB[sb].id, cxB + 7, skY - 6, 15);
      var colB = dB.kind === 'mag' ? '#8fb8ff' : (dB.kind === 'buff' ? '#79c98a' : '#ffb37a');
      txt(lblB, cxB + (hasIcB ? 17 : 0), skY, Math.max(10, Math.round(W * 0.025)), colB, 'left', true);
      cxB += needB;
    }
    if (sb < skB.length){
      txt('+' + (skB.length - sb), W - pad - 14, skY, Math.max(10, Math.round(W * 0.025)), '#b5acc9', 'right', true);
    }
  }

  var fits = SHOP.rats.length < rosterCap();
  var bw = Math.round((W - pad * 2 - 36) / 2), bh = 42;
  function act(i, label, enabled, color, depthCol, strokeCol, onTap){
    var bx = pad + 14 + i * (bw + 8);
    pxBtn(bx, oy + 92, bw, bh, enabled ? color : '#241d2e', depthCol, enabled ? strokeCol : '#3c3352', enabled);
    txt(label, bx + bw / 2, oy + 92 + (enabled ? 25 : 27), Math.max(10, Math.round(W * 0.028)),
        enabled ? '#24150e' : '#7d7396', 'center', true);
    shopHit(bx, oy + 92, bw, bh, onTap);
  }
  act(0, fits ? '取出到仓鼠栏' : '仓鼠栏已满', fits, C.amber, '#9c5f18', '#331b12', function(){
    if (!fits){ sfx('invalid'); return; }
    if (boxTake(BOX.sel)) BOX.sel = -1;
  });
  act(1, '分解 ' + shardValueOf(cur) + ' 碎片', true, 'rgba(217,109,85,.92)', '#8a3424', '#4d1b12', function(){
    var gain = boxDecomp(BOX.sel);
    if (gain > 0){ BOX.sel = -1; floatText('碎片 +' + gain, W / 2, oy - 10, '#c7b6ff', true); }
  });
}

function drawFuse(){
  HITS = [];
  var pad = L.pad;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();
  txt('组装', pad, 39, Math.round(W * 0.048), C.ink, 'left', true);
  gachaBackBtn(pad);
  /* 货币放到返回按钮左侧，绝不再和返回按钮重叠 */
  txt('金币 ' + SHOP.coins + ' · 碎片 ' + (SHOP.shard | 0), W - pad - 68, 39,
      Math.max(10, Math.round(W * 0.027)), '#ffd98a', 'right', true);

  var top = 66;
  var maResolved = fuseResolve(FUSE.main);
  var sbResolved = fuseResolve(FUSE.sub);
  if (!maResolved) FUSE.main = -1;
  if (!sbResolved) FUSE.sub = -1;

  /* ①②③ 步骤条：现在该点哪一步，一眼看得见 */
  var stepY = top, stepW = Math.floor((W - pad * 2 - 12) / 3);
  var stepNames = ['①选主鼠', '②选副鼠', '③确认组装'];
  var activeStep = !maResolved ? 0 : (!sbResolved ? 1 : 2);
  for (var si = 0; si < 3; si++){
    var sx = pad + si * (stepW + 6);
    var on = si === activeStep;
    rr(sx, stepY, stepW, 26, 13);
    ctx.fillStyle = on ? 'rgba(232,172,80,.26)' : 'rgba(34,27,48,.86)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = on ? C.amber : 'rgba(255,255,255,.12)'; ctx.stroke();
    txt(stepNames[si], sx + stepW / 2, stepY + 17, Math.max(10, Math.round(W * 0.025)),
        on ? '#ffd98a' : '#a89ec0', 'center', true);
  }
  txt('代价：30 金币 · 副鼠消失 · 主动技能与天赋按概率等级留存',
      pad, stepY + 41, Math.max(9, Math.round(W * 0.023)), '#a89ec0', 'left');

  /* 来源筛选（全部 / 仓鼠栏 / 仓鼠盒）+ 翻页，仓鼠盒里的鼠也能直接当副鼠/主鼠 */
  var ratsArr = SHOP.rats || [];
  var boxArr = SHOP.box || [];
  var tabY = stepY + 49, tabH = 22;
  var curTab = FUSE.tab || 'all';
  var tabs = [
    { id: 'all',  label: '全部 ' + (ratsArr.length + boxArr.length) },
    { id: 'rats', label: '仓鼠栏 ' + ratsArr.length },
    { id: 'box',  label: '仓鼠盒 ' + boxArr.length }
  ];
  var tx0 = pad;
  for (var ti = 0; ti < tabs.length; ti++){
    var tb = tabs[ti];
    var tw0 = ti === 0 ? 58 : 66;
    var actT = curTab === tb.id;
    rr(tx0, tabY, tw0, tabH, 11);
    ctx.fillStyle = actT ? (tb.id === 'box' ? 'rgba(199,182,255,.26)' : 'rgba(232,172,80,.24)') : 'rgba(34,27,48,.82)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = actT ? (tb.id === 'box' ? '#c7b6ff' : C.amber) : 'rgba(255,255,255,.12)';
    ctx.stroke();
    txt(tb.label, tx0 + tw0 / 2, tabY + 15, 9, actT ? C.ink : '#a89ec0', 'center', true);
    (function(tid){
      shopHit(tx0, tabY, tw0, tabH, function(){ FUSE.tab = tid; FUSE.page = 0; sfx('tap'); });
    })(tb.id);
    tx0 += tw0 + 5;
  }

  /* 组装候选列表：按标签合并仓鼠栏与仓鼠盒 */
  var cand = [];
  if (curTab === 'all' || curTab === 'rats'){
    for (var ri = 0; ri < ratsArr.length; ri++){
      if (ratsArr[ri]) cand.push({ src: 'rats', idx: ri, rat: ratsArr[ri] });
    }
  }
  if (curTab === 'all' || curTab === 'box'){
    for (var bi = 0; bi < boxArr.length; bi++){
      if (boxArr[bi]) cand.push({ src: 'box', idx: bi, rat: boxArr[bi] });
    }
  }
  var perPage = 6;
  var totalPages = Math.max(1, Math.ceil(cand.length / perPage));
  if ((FUSE.page | 0) >= totalPages) FUSE.page = totalPages - 1;
  if ((FUSE.page | 0) < 0) FUSE.page = 0;
  var pg = FUSE.page | 0;

  /* 右侧翻页按钮（超过 6 只时显示） */
  if (totalPages > 1){
    var pBtnW = 24, pRx = W - pad;
    rr(pRx - pBtnW, tabY, pBtnW, tabH, 11);
    ctx.fillStyle = pg < totalPages - 1 ? 'rgba(232,172,80,.22)' : 'rgba(34,27,48,.6)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.stroke();
    txt('▶', pRx - pBtnW / 2, tabY + 15, 9, pg < totalPages - 1 ? '#ffd98a' : '#5e5575', 'center', true);
    shopHit(pRx - pBtnW, tabY, pBtnW, tabH, function(){
      if (pg < totalPages - 1){ FUSE.page = pg + 1; sfx('tap'); }
    });

    txt((pg + 1) + '/' + totalPages, pRx - pBtnW - 18, tabY + 15, 9, '#b5acc9', 'center', true);

    var pLx = pRx - pBtnW - 36 - pBtnW;
    rr(pLx, tabY, pBtnW, tabH, 11);
    ctx.fillStyle = pg > 0 ? 'rgba(232,172,80,.22)' : 'rgba(34,27,48,.6)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.stroke();
    txt('◀', pLx + pBtnW / 2, tabY + 15, 9, pg > 0 ? '#ffd98a' : '#5e5575', 'center', true);
    shopHit(pLx, tabY, pBtnW, tabH, function(){
      if (pg > 0){ FUSE.page = pg - 1; sfx('tap'); }
    });
  }

  var romanS = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
  var cw = Math.round((W - pad * 2 - 12) / 3), chh = 78;
  var gridY = tabY + tabH + 6;
  var slice = cand.slice(pg * perPage, pg * perPage + perPage);
  if (!slice.length){
    txt(curTab === 'box' ? '仓鼠盒里暂无仓鼠' : '暂无可组装的仓鼠',
        W / 2, gridY + 64, 11, '#8b80a0', 'center');
  }
  for (var i = 0; i < slice.length; i++){
    var item = slice[i];
    var r = item.rat;
    var ref = { src: item.src, idx: item.idx };
    var cx = pad + (i % 3) * (cw + 6), cy = gridY + Math.floor(i / 3) * (chh + 6);
    var isMain = fuseSameRef(FUSE.main, ref), isSub = fuseSameRef(FUSE.sub, ref);
    var _tutF1 = activeShopTut();
    if (_tutF1 && _tutF1.key === 'step3'){
      if (!maResolved && i === 0) setTutTarget(cx, cy, cw, chh, '先选主仓鼠');
      else if (maResolved && !sbResolved && !isMain) setTutTarget(cx, cy, cw, chh, '再选副仓鼠');
    }
    rr(cx, cy, cw, chh, 10);
    ctx.fillStyle = isMain ? 'rgba(64,48,28,.92)' : (isSub ? 'rgba(34,46,68,.92)' : 'rgba(34,27,48,.88)');
    ctx.fill();
    ctx.lineWidth = isMain || isSub ? 2 : 1;
    ctx.strokeStyle = isMain ? C.amber : (isSub ? '#9fc6ff' : (item.src === 'box' ? 'rgba(199,182,255,.32)' : 'rgba(255,255,255,.14)'));
    ctx.stroke();
    /* 右上角放主/副或来源角标（上 / 盒） */
    if (isMain || isSub){
      var tbw = 20, tbh = 14, tbx = cx + cw - tbw - 6, tby = cy + 6;
      rr(tbx, tby, tbw, tbh, 7);
      ctx.fillStyle = isMain ? C.amber : '#9fc6ff'; ctx.fill();
      txt(isMain ? '主' : '副', tbx + tbw / 2, tby + 11, 9, '#241d2e', 'center', true);
    } else if (item.src === 'box'){
      var bbw = 18, bbh = 13, bbx = cx + cw - bbw - 6, bby = cy + 6;
      rr(bbx, bby, bbw, bbh, 6);
      ctx.fillStyle = 'rgba(199,182,255,.24)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(199,182,255,.78)'; ctx.stroke();
      txt('盒', bbx + bbw / 2, bby + 10, 8, '#dfd3ff', 'center', true);
    } else if (SHOP.squad.indexOf(item.idx) >= 0){
      var obw = 18, obh = 13, obx = cx + cw - obw - 6, oby = cy + 6;
      rr(obx, oby, obw, obh, 6);
      ctx.fillStyle = 'rgba(121,201,138,.28)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(121,201,138,.85)'; ctx.stroke();
      txt('战', obx + obw / 2, oby + 10, 8, '#9ce8b2', 'center', true);
    } else {
      var rbw = 18, rbh = 13, rbx = cx + cw - rbw - 6, rby = cy + 6;
      rr(rbx, rby, rbw, rbh, 6);
      ctx.fillStyle = 'rgba(92,82,120,.38)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(176,166,204,.45)'; ctx.stroke();
      txt('休', rbx + rbw / 2, rby + 10, 8, '#c8bede', 'center', true);
    }
    txt((LINE_NAME[r.line] || '工鼠') + ' T' + (r.tier || 1), cx + 7, cy + 18, Math.max(10, Math.round(W * 0.027)), C.ink, 'left', true);
    /* 第2行：天赋技能 */
    var tal = (r.talents || []).slice(0, 2).map(function(t){ return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id).slice(0, 2) + (romanS[(t.lv || 1) - 1] || t.lv); }).join(' ');
    if ((r.talents || []).length > 2) tal += '+';
    txt('赋 ' + (tal || '无'), cx + 7, cy + 34, 8.5, '#ffd98a', 'left');
    /* 第3行：主动技能图标排（最多 4 个图标，一眼看清） */
    var sks = r.skills || [];
    if (!sks.length){
      txt('技 无', cx + 7, cy + 52, 8.5, '#7d7396', 'left');
    } else {
      var fMax = Math.min(4, sks.length);
      for (var fi = 0; fi < fMax; fi++){
        var fs = sks[fi];
        var fd = skillDefs()[fs.id] || {};
        var fCol = fd.kind === 'mag' ? '#8fb8ff' : (fd.kind === 'buff' ? '#79c98a' : '#ffb37a');
        var fx0 = cx + 7 + fi * 20, fy0 = cy + 40;
        rr(fx0, fy0, 17, 17, 4);
        ctx.fillStyle = 'rgba(20,16,32,.88)'; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = fCol; ctx.stroke();
        var fOk = drawSkillIcon(fs.id, fx0 + 8.5, fy0 + 8.5, 13);
        if (!fOk) txt((fd.name || fs.id || '?').slice(0, 1), fx0 + 8.5, fy0 + 12, 8.5, fCol, 'center', true);
        if ((fs.lv || 1) > 1) txt(String(fs.lv), fx0 + 15.5, fy0 + 15.5, 7, '#ffe680', 'right', true);
      }
      if (sks.length > fMax) txt('+' + (sks.length - fMax), cx + 7 + fMax * 20 + 2, cy + 52, 8, '#b8d4ff', 'left', true);
    }
    /* 第4行：评分 + 技能数 */
    var fg = ratGrade(r);
    txt(fg.key, cx + 7, cy + chh - 5, 8.8, fg.col, 'left', true);
    txt(sks.length + '技/' + ((r.talents || []).length) + '赋', cx + cw - 7, cy + chh - 5, 8, '#a89ec0', 'right');
    (function(pickedRef){
      shopHit(cx, cy, cw, chh, function(){
        if (fuseSameRef(FUSE.main, pickedRef)) { FUSE.main = -1; }
        else if (fuseSameRef(FUSE.sub, pickedRef)) { FUSE.sub = -1; }
        else if (!fuseResolve(FUSE.main)) { FUSE.main = pickedRef; }
        else if (!fuseResolve(FUSE.sub)) { FUSE.sub = pickedRef; }
        else { FUSE.main = pickedRef; FUSE.sub = -1; }
        FUSE.result = null;
        sfx('tap');
      });
    })(ref);
  }

  /* 预览 */
  var pv = (maResolved && sbResolved) ? fusePreview(FUSE.main, FUSE.sub) : null;
  var py = gridY + chh * 2 + 12;
  var pvH = pv ? 344 : 154;
  rr(pad, py, W - pad * 2, pvH, 14);
  ctx.fillStyle = 'rgba(34,27,48,.92)'; ctx.fill();
  ctx.strokeStyle = 'rgba(232,172,80,.38)'; ctx.lineWidth = 1; ctx.stroke();
  txt('组装预览', pad + 14, py + 21, Math.max(11, Math.round(W * 0.03)), '#ffd98a', 'left', true);
  if (pv){
    txt('概率等级：必留 > 极高 > 较高 > 中等', W - pad - 12, py + 21, 8.5, '#a89ec0', 'right');
  }
  /* 槽位视觉：主鼠 + 副鼠 → 结果 */
  var slotY = py + 32, slotS = 50;
  var cx1 = pad + 54, cx2 = cx1 + 100, cx3 = cx2 + 104;
  var mainRat2 = maResolved ? maResolved.rat : null;
  var subRat2 = sbResolved ? sbResolved.rat : null;

  function slot(cx, rat, label, col, big){
    var sw = slotS + (big ? 18 : 12), sh = slotS + (big ? 24 : 20);
    var sy0 = slotY - (big ? 2 : 0);
    rr(cx - sw / 2, sy0, sw, sh, 10);
    ctx.fillStyle = rat ? 'rgba(255,255,255,.06)' : (big ? 'rgba(121,201,138,.05)' : 'rgba(255,255,255,.025)'); ctx.fill();
    ctx.lineWidth = big ? 1.5 : 1;
    ctx.strokeStyle = rat ? col : (big ? 'rgba(121,201,138,.45)' : 'rgba(255,255,255,.14)'); ctx.stroke();
    if (rat) drawRatAt(rat, cx, sy0 + slotS / 2 + 2, 58, 1);
    else txt('?', cx, sy0 + slotS / 2 + 8, 20, 'rgba(255,255,255,.24)', 'center', true);
    txt(label, cx, sy0 + sh - 6, 9, rat ? col : (big ? '#9ce8b2' : '#9d93b5'), 'center', true);
  }
  slot(cx1, mainRat2, '主鼠', C.amber, false);
  slot(cx2, subRat2, '副鼠', '#9fc6ff', false);
  slot(cx3, pv ? { line: mainRat2 ? mainRat2.line : 'none', tier: mainRat2 ? mainRat2.tier : 1, talents: [] } : null, '结果', '#79c98a', true);
  txt('+', (cx1 + cx2) / 2, slotY + 34, 17, '#b5acc9', 'center', true);
  txt('→', (cx2 + cx3) / 2 - 2, slotY + 34, 17, '#ffd98a', 'center', true);

  if (!pv){
    txt('先选主鼠，再选副鼠（可预览主动技能与天赋留存等级）', pad + 14, slotY + slotS + 44,
        Math.max(9.5, Math.round(W * 0.025)), '#b5acc9', 'left');
  } else {
    /* 双栏留存预测：左栏「主动技能」，右栏「天赋技能」，每条带概率等级徽章（不量化） */
    var colGap = 8;
    var colW = Math.floor((W - pad * 2 - 24 - colGap) / 2);
    var colY = py + 114, colH = 152;
    var leftX = pad + 12, rightX = leftX + colW + colGap;

    function drawRetentionBox(bx, title, titleCol, rows, isSkill){
      rr(bx, colY, colW, colH, 10);
      ctx.fillStyle = 'rgba(20,16,32,.72)'; ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.10)'; ctx.stroke();
      txt(title, bx + 8, colY + 16, 9.5, titleCol, 'left', true);
      if (!rows || !rows.length){
        txt(isSkill ? '双方暂无主动技能' : '暂无额外天赋', bx + colW / 2, colY + 72, 9, '#7d7396', 'center');
        return;
      }
      var maxShow = 6;
      for (var ri2 = 0; ri2 < rows.length && ri2 < maxShow; ri2++){
        var row = rows[ri2];
        var ry2 = colY + 32 + ri2 * 19;
        var srcCol = row.who === '双' ? '#7be8a8' : (row.who === '主' ? '#ffd98a' : '#9fc6ff');
        /* 来源小标（主/副/双） */
        rr(bx + 6, ry2 - 9, 14, 13, 4);
        ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
        txt(row.who, bx + 13, ry2 + 1, 8, srcCol, 'center', true);
        /* 技能/天赋名 + 等级 */
        var nm = isSkill ? skillName(row.id) : (TALENT_DEF[row.id] ? TALENT_DEF[row.id].name : row.id);
        if (nm.length > 4) nm = nm.slice(0, 4);
        var lvStr = romanS[(row.lv || 1) - 1] || String(row.lv || 1);
        txt(nm + lvStr, bx + 24, ry2 + 1, 9, C.ink, 'left', ri2 === 0 && !isSkill);
        /* 右侧概率等级胶囊（必留 / 极高 / 较高 / 中等） */
        var tr = row.tier || fuseProbTier(0.5);
        var pw = 28, ph = 14, px2 = bx + colW - pw - 6, py2 = ry2 - 9.5;
        rr(px2, py2, pw, ph, 7);
        ctx.fillStyle = tr.bg; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = tr.col; ctx.stroke();
        txt(tr.label, px2 + pw / 2, ry2 + 1, 8, tr.col, 'center', true);
      }
      if (rows.length > maxShow){
        txt('+' + (rows.length - maxShow) + ' 项', bx + colW - 8, colY + colH - 6, 8, '#9d93b5', 'right');
      }
    }

    drawRetentionBox(leftX,  '天赋技能 · 留存', '#ffd98a', pv.talentRows, false);
    drawRetentionBox(rightX, '主动技能 · 留存', '#8fd4ff', pv.skillRows, true);

    txt('消耗 ' + pv.cost + ' 金币 · 副鼠消失 · 双方共有技能/天赋将合并升级',
        pad + 14, py + 281, Math.max(8.5, Math.round(W * 0.022)), '#a89ec0', 'left');
    var ok = SHOP.coins >= pv.cost;
    var bw2 = W - pad * 2 - 28, bh2 = 42, bx2 = pad + 14, by2 = py + 292;
    rr(bx2, by2, bw2, bh2, 21);
    ctx.fillStyle = ok ? C.amber : '#241d2e'; ctx.fill();
    txt('组装（' + pv.cost + ' 金币）', bx2 + bw2 / 2, by2 + 27,
        Math.max(11, Math.round(W * 0.034)), ok ? '#241d2e' : '#7d7396', 'center', true);
    var _tutF2 = activeShopTut();
    if (_tutF2 && _tutF2.key === 'step3' && ok){
      setTutTarget(bx2, by2, bw2, bh2, '点这里确认组装');
    }
    shopHit(bx2, by2, bw2, bh2, function(){
      FUSE.confirm = { main: FUSE.main, sub: FUSE.sub, t0: performance.now() };
      sfx('tap');
    });
  }

  if (FUSE.confirm){ drawFuseConfirm(); return; }

  if (FUSE.anim){
    drawFuseAnim();
    return;
  }

  /* 精简规则提示 */
  var rlY = py + pvH + 10;
  if (rlY + 56 <= H - 8){
    rr(pad, rlY, W - pad * 2, 54, 12);
    ctx.fillStyle = 'rgba(30,24,44,.86)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.stroke();
    txt('保留主鼠 · 继承副鼠技能与天赋（主鼠槽1必留）', pad + 14, rlY + 23,
        Math.max(9.5, Math.round(W * 0.025)), '#ffd98a', 'left', true);
    txt('最多 3 槽天赋，未继承新能力自动返还 ' + ((RULES.fuse && RULES.fuse.refundIfNone) || 3) + ' 碎片', pad + 14, rlY + 42,
        Math.max(9, Math.round(W * 0.023)), '#b5acc9', 'left');
  }
}

/* 像素风 UI 面板（收紧圆角 + 1px 顶高光 + 2px 底暗厚边，和像素立绘风格统一） */
function pxPanel(x, y, w, h, fill, stroke, lw){
  var rad = 6;
  rr(x, y, w, h, rad);
  ctx.fillStyle = fill || 'rgba(32,25,46,.92)';
  ctx.fill();
  ctx.save();
  rr(x + 1, y + 1, w - 2, h - 2, rad - 1);
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,.07)';
  ctx.fillRect(x, y, w, 2);
  ctx.fillStyle = 'rgba(8,5,16,.38)';
  ctx.fillRect(x, y + h - 3, w, 3);
  ctx.restore();
  rr(x, y, w, h, rad);
  ctx.lineWidth = lw || 1;
  ctx.strokeStyle = stroke || 'rgba(255,255,255,.14)';
  ctx.stroke();
}

/* 像素风实体按键（带 3px 底部厚边与顶部高光，禁用态压平） */
function pxBtn(x, y, w, h, fill, depthCol, stroke, enabled){
  var rad = 7, d = enabled ? 4 : 0;
  if (d > 0){
    rr(x, y, w, h, rad);
    ctx.fillStyle = depthCol || '#9c5f18';
    ctx.fill();
  }
  rr(x, y, w, h - d, rad);
  ctx.fillStyle = fill;
  ctx.fill();
  if (enabled){
    ctx.save();
    rr(x + 1, y + 1, w - 2, h - d - 2, rad - 1);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,.26)';
    ctx.fillRect(x, y, w, 3);
    ctx.restore();
  }
  rr(x, y, w, h, rad);
  ctx.lineWidth = enabled ? 1.2 : 1;
  ctx.strokeStyle = stroke || (enabled ? 'rgba(36,22,14,.65)' : '#3c3352');
  ctx.stroke();
}

/* 绘制单枚与《仓鼠零食工厂》强关联的极简轮廓贴纸（三个房间各自不同色系、不同构图形式与不同主题元素） */
function drawRoomSticker(kind, idx, cx, cy, r, strokeCol, fillCol, altStroke){
  ctx.save();
  ctx.translate(cx, cy);
  var t = idx % 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (kind === 'team'){
    /* 休息室：圆润可爱的仓鼠伙伴轮廓贴纸（仓鼠头 / 跑轮 / 厨师帽 / 瓜子） */
    ctx.rotate(-0.22 + (idx % 2 === 0 ? -0.06 : 0.16));
    ctx.strokeStyle = strokeCol;
    ctx.fillStyle = fillCol;
    ctx.lineWidth = 1.6;
    if (t === 0){
      /* 鼓腮仓鼠头轮廓（圆耳 + 腮帮 + 小胡须） */
      ctx.beginPath(); ctx.arc(-r * 0.54, -r * 0.50, r * 0.26, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(r * 0.54, -r * 0.50, r * 0.26, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(0, r * 0.08, r * 0.72, r * 0.60, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(-r * 0.24, -r * 0.02, 1.4, 0, Math.PI * 2); ctx.arc(r * 0.24, -r * 0.02, 1.4, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.88, r * 0.06); ctx.lineTo(-r * 0.60, r * 0.10);
      ctx.moveTo(r * 0.88, r * 0.06); ctx.lineTo(r * 0.60, r * 0.10);
      ctx.stroke();
    } else if (t === 1){
      /* 仓鼠跑轮轮廓 */
      ctx.beginPath(); ctx.arc(0, -r * 0.08, r * 0.66, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -r * 0.08, r * 0.20, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.74); ctx.lineTo(0, r * 0.58);
      ctx.moveTo(-r * 0.66, -r * 0.08); ctx.lineTo(r * 0.66, -r * 0.08);
      ctx.moveTo(-r * 0.56, r * 0.72); ctx.lineTo(r * 0.56, r * 0.72);
      ctx.stroke();
    } else if (t === 2){
      /* 蓬松小厨师帽轮廓 */
      ctx.beginPath();
      ctx.arc(-r * 0.36, -r * 0.18, r * 0.32, Math.PI * 0.6, Math.PI * 1.9);
      ctx.arc(0, -r * 0.36, r * 0.36, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(r * 0.36, -r * 0.18, r * 0.32, Math.PI * 1.1, Math.PI * 0.4);
      ctx.lineTo(r * 0.44, r * 0.56);
      ctx.lineTo(-r * 0.44, r * 0.56);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-r * 0.44, r * 0.30); ctx.lineTo(r * 0.44, r * 0.30); ctx.stroke();
    } else {
      /* 条纹瓜子轮廓 */
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.78);
      ctx.bezierCurveTo(r * 0.56, -r * 0.22, r * 0.52, r * 0.58, 0, r * 0.74);
      ctx.bezierCurveTo(-r * 0.52, r * 0.58, -r * 0.56, -r * 0.22, 0, -r * 0.78);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.54); ctx.lineTo(0, r * 0.56);
      ctx.moveTo(-r * 0.20, -r * 0.18); ctx.lineTo(-r * 0.14, r * 0.46);
      ctx.moveTo(r * 0.20, -r * 0.18); ctx.lineTo(r * 0.14, r * 0.46);
      ctx.stroke();
    }
  } else if (kind === 'fuse'){
    /* 组装车间：蓝图徽章虚线风轮廓贴纸（双瓣花生 / 纸杯蛋糕 / 升星五角星 / 技能书） */
    ctx.rotate(idx % 2 === 0 ? -0.14 : 0.14);
    ctx.strokeStyle = (t === 2 && altStroke) ? altStroke : strokeCol;
    ctx.fillStyle = fillCol;
    ctx.lineWidth = 1.5;
    /* 外圈轻虚线蓝图圆环（区分于休息室与小卖部的贴纸形式） */
    if (idx % 2 === 0){
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(0, 0, r * 1.02, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
    if (t === 0){
      /* 标志性双瓣花生轮廓 */
      ctx.beginPath();
      ctx.moveTo(-r * 0.30, -r * 0.12);
      ctx.bezierCurveTo(-r * 0.58, -r * 0.54, -r * 0.22, -r * 0.82, 0, -r * 0.78);
      ctx.bezierCurveTo(r * 0.28, -r * 0.82, r * 0.58, -r * 0.50, r * 0.28, -r * 0.08);
      ctx.bezierCurveTo(r * 0.62, r * 0.32, r * 0.34, r * 0.80, 0, r * 0.78);
      ctx.bezierCurveTo(-r * 0.36, r * 0.80, -r * 0.62, r * 0.34, -r * 0.30, -r * 0.12);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.16, -r * 0.40); ctx.lineTo(r * 0.16, -r * 0.40);
      ctx.moveTo(-r * 0.18, r * 0.34); ctx.lineTo(r * 0.18, r * 0.34);
      ctx.stroke();
    } else if (t === 1){
      /* 纸杯蛋糕轮廓（褶皱纸杯 + 波浪奶油 + 顶部樱桃） */
      ctx.beginPath();
      ctx.moveTo(-r * 0.52, r * 0.04); ctx.lineTo(r * 0.52, r * 0.04);
      ctx.lineTo(r * 0.36, r * 0.70); ctx.lineTo(-r * 0.36, r * 0.70);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.arc(-r * 0.28, -r * 0.12, r * 0.28, Math.PI * 0.6, Math.PI * 1.8);
      ctx.arc(0, -r * 0.30, r * 0.30, Math.PI, Math.PI * 2);
      ctx.arc(r * 0.28, -r * 0.12, r * 0.28, Math.PI * 1.2, Math.PI * 0.4);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -r * 0.62, r * 0.14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (t === 2){
      /* 升星五角星 + 闪星点 */
      ctx.beginPath();
      for (var k = 0; k < 10; k++){
        var ang = -Math.PI / 2 + k * Math.PI / 5;
        var rad = (k % 2 === 0) ? r * 0.74 : r * 0.32;
        if (k === 0) ctx.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        else ctx.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
    } else {
      /* 精装技能书轮廓 */
      ctx.beginPath();
      ctx.rect(-r * 0.52, -r * 0.66, r * 1.04, r * 1.32);
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.26, -r * 0.66); ctx.lineTo(-r * 0.26, r * 0.66);
      ctx.moveTo(r * 0.12, -r * 0.18); ctx.lineTo(r * 0.12, r * 0.18);
      ctx.moveTo(-r * 0.06, 0); ctx.lineTo(r * 0.30, 0);
      ctx.stroke();
    }
  } else {
    /* 小卖部：暖粉与蜜金双色交替的甜品手账贴纸（草莓蛋糕块 / 咬一口曲奇 / 仓鼠耳扭蛋 / 蝴蝶结礼盒） */
    ctx.rotate(-0.28 + (idx % 3) * 0.18);
    ctx.strokeStyle = (idx % 2 === 0) ? strokeCol : (altStroke || strokeCol);
    ctx.fillStyle = fillCol;
    ctx.lineWidth = 1.65;
    if (t === 0){
      /* 草莓奶油蛋糕块轮廓 */
      ctx.beginPath();
      ctx.moveTo(-r * 0.66, r * 0.56);
      ctx.lineTo(r * 0.66, r * 0.56);
      ctx.lineTo(r * 0.66, -r * 0.14);
      ctx.lineTo(-r * 0.66, r * 0.08);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.66, r * 0.08);
      ctx.lineTo(r * 0.18, -r * 0.56);
      ctx.lineTo(r * 0.66, -r * 0.14);
      ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-r * 0.66, r * 0.32); ctx.lineTo(r * 0.66, r * 0.24); ctx.stroke();
      ctx.beginPath(); ctx.arc(r * 0.14, -r * 0.54, r * 0.18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (t === 1){
      /* 咬了一口的巧克力豆曲奇轮廓 */
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.68, 0.45, Math.PI * 2 - 0.55);
      ctx.quadraticCurveTo(r * 0.24, -r * 0.08, Math.cos(0.45) * r * 0.68, Math.sin(0.45) * r * 0.68);
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.arc(-r * 0.26, -r * 0.22, 1.7, 0, Math.PI * 2);
      ctx.arc(-r * 0.18, r * 0.28, 1.7, 0, Math.PI * 2);
      ctx.arc(r * 0.18, r * 0.24, 1.7, 0, Math.PI * 2);
      ctx.stroke();
    } else if (t === 2){
      /* 仓鼠耳扭蛋球轮廓 */
      ctx.beginPath(); ctx.arc(-r * 0.42, -r * 0.56, r * 0.18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(r * 0.42, -r * 0.56, r * 0.18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, r * 0.06, r * 0.64, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-r * 0.64, r * 0.06); ctx.lineTo(r * 0.64, r * 0.06); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, r * 0.06, r * 0.16, 0, Math.PI * 2); ctx.stroke();
    } else {
      /* 蝴蝶结零食礼盒轮廓 */
      ctx.beginPath();
      ctx.rect(-r * 0.56, -r * 0.30, r * 1.12, r * 0.92);
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.30); ctx.lineTo(0, r * 0.62);
      ctx.moveTo(-r * 0.56, r * 0.10); ctx.lineTo(r * 0.56, r * 0.10);
      ctx.arc(-r * 0.20, -r * 0.46, r * 0.18, 0, Math.PI * 2);
      ctx.arc(r * 0.20, -r * 0.46, r * 0.18, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/* 房间纯色暗底 + 柔和专属轮廓贴纸暗纹（休息室薄荷绿 / 组装车间靛天蓝 / 小卖部莓粉焦糖，极简清爽不花哨） */
function drawShopBg(forceRoom){
  var roomKind = forceRoom || '';
  if (!roomKind && typeof SHOP === 'object' && SHOP){
    if (SHOP.page === 'fuse') roomKind = 'fuse';
    else if (SHOP.page === 'gacha' || (!SHOP.page && SHOP.mainTab === 'shop')) roomKind = 'shop';
    else if ((!SHOP.page && SHOP.mainTab !== 'shop') || SHOP.page === 'detail' || SHOP.page === 'squad' || SHOP.page === 'box') roomKind = 'team';
  }
  if (roomKind === 'team' || roomKind === 'fuse' || roomKind === 'shop'){
    ctx.save();
    /* 1. 三个房间一眼区分的深色纯色微渐变底色 */
    var bgTop = roomKind === 'team' ? '#142520' : (roomKind === 'fuse' ? '#121d30' : '#291623');
    var bgBot = roomKind === 'team' ? '#0e1a18' : (roomKind === 'fuse' ? '#0d1424' : '#1b1019');
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, bgTop);
    g.addColorStop(1, bgBot);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    /* 2. 三个房间不同色系、不同排布节奏的轮廓贴纸暗纹（游戏专属元素：仓鼠/花生/蛋糕/曲奇/瓜子/扭蛋） */
    var strokeCol = roomKind === 'team' ? 'rgba(130,235,175,0.115)' : (roomKind === 'fuse' ? 'rgba(120,205,255,0.115)' : 'rgba(255,158,194,0.115)');
    var altStroke = roomKind === 'fuse' ? 'rgba(255,214,102,0.115)' : (roomKind === 'shop' ? 'rgba(255,210,102,0.115)' : strokeCol);
    var fillCol   = roomKind === 'team' ? 'rgba(130,235,175,0.032)' : (roomKind === 'fuse' ? 'rgba(120,205,255,0.030)' : 'rgba(255,180,150,0.032)');
    var stepX = roomKind === 'fuse' ? 88 : (roomKind === 'shop' ? 78 : 84);
    var stepY = roomKind === 'fuse' ? 84 : (roomKind === 'shop' ? 74 : 80);
    var row = 0;
    for (var sy = 30; sy < H + 44; sy += stepY){
      var offX = (row % 2 === 0) ? 26 : 26 + stepX * 0.5;
      var col = 0;
      for (var sx = offX; sx < W + 44; sx += stepX){
        var rad = (roomKind === 'shop' && (row + col) % 2 === 1) ? 16 : 14;
        drawRoomSticker(roomKind, row * 3 + col, sx, sy, rad, strokeCol, fillCol, altStroke);
        col++;
      }
      row++;
    }
    ctx.restore();
    return;
  }
  var img = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["shop-bg"]) : null;
  if (!img) return;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  var w = W, h = Math.round(W * (img.height / Math.max(1, img.width)));
  ctx.globalAlpha = 0.34;
  for (var y = 0; y < H; y += h) ctx.drawImage(img, 0, y, w, h);
  ctx.globalAlpha = 1;
  ctx.fillStyle = "rgba(18,14,28,.56)";
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function drawShop(){
  HITS = [];
  var pad = L.pad;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawShopBg();

  /* 顶栏：左标题 · 右金币 + 声音开关（图鉴仅在首页进入，避免误触） */
  var hY = Math.round(H * 0.056);
  if (!SHOP.mainTab) SHOP.mainTab = 'team';
  txt(SHOP.mainTab === 'shop' ? '商店' : '我的队伍', pad, hY, Math.round(W * 0.045), C.ink, 'left', true);

  var ms = 24, mx = W - pad - ms, my = hY - 17;
  if (typeof drawMuteBtn === 'function') drawMuteBtn(mx, my, ms);
  shopHit(mx, my, ms, ms, function(){ if (typeof toggleAudioMute === 'function') toggleAudioMute(); });

  txt('金币 ' + SHOP.coins, mx - 10, hY, Math.round(W * 0.039), '#ffd166', 'right', true);

  /* 顶部 4 枚快捷导航：← 地图 / 队伍 / 组装 / 商店（建筑内随时秒切或回大地图） */
  var barN = 4, barGap = 6, barH2 = 34;
  var barX = pad, barY = hY + 12;
  var barW = Math.floor((W - pad * 2 - barGap * (barN - 1)) / barN);
  var boxN2 = boxList().length;
  var barItems = [
    { label: '← 地图', kind: 'page', page: 'map' },
    { label: '队伍', kind: 'tab', key: 'team' },
    { label: '组装', kind: 'page', page: 'fuse' },
    { label: '商店', kind: 'tab', key: 'shop' }
  ];
  var _tutNav = activeShopTut();
  for (var bi = 0; bi < barItems.length; bi++){
    var it = barItems[bi];
    var bxx = barX + bi * (barW + barGap);
    var active = (it.kind === 'tab' && SHOP.mainTab === it.key);
    if (active){
      pxBtn(bxx, barY, barW, barH2, C.amber, '#9c5f18', '#ffe1a3', true);
    } else {
      pxPanel(bxx, barY, barW, barH2,
        it.page === 'map' ? 'rgba(46,38,68,.94)' : 'rgba(34,27,48,.92)',
        it.page === 'map' ? 'rgba(232,172,80,.48)' : 'rgba(199,182,255,.32)', 1);
    }
    txt(it.label, bxx + barW / 2, barY + (active ? 21 : 22), Math.max(11, Math.round(W * 0.029)),
        active ? '#24150e' : (it.page === 'map' ? '#ffd98a' : '#dfd4ff'), 'center', true);
    var wantPulse = _tutNav && (
      (_tutNav.pulse === 'shop' && it.key === 'shop' && !active) ||
      ((_tutNav.pulse === 'team' || _tutNav.pulse === 'detail') && it.key === 'team' && !active) ||
      (_tutNav.pulse === 'fuse' && it.page === 'fuse')
    );
    if (wantPulse){
      var navTip = it.key === 'shop' ? '点这里进商店'
                 : (it.page === 'fuse' ? '点这里去组装'
                 : (_tutNav.key === 'step1' ? '回队伍派上场' : '回队伍用道具'));
      setTutTarget(bxx, barY, barW, barH2, navTip);
    }
    (function(item){
      shopHit(bxx, barY, barW, barH2, function(){
        if (item.kind === 'tab'){
          if (SHOP.mainTab !== item.key){ SHOP.mainTab = item.key; MAP.atRoom = item.key; sfx('tap'); }
        } else if (item.page === 'fuse'){
          SHOP.page = 'fuse'; MAP.atRoom = 'fuse'; FUSE.result = null; FUSE.main = -1; FUSE.sub = -1; sfx('tap');
        } else if (item.page === 'map'){
          MAP.atRoom = SHOP.mainTab === 'shop' ? 'shop' : 'team';
          SHOP.page = 'map'; MAP.walk = null; MAP.autoScroll = true; sfx('tap');
        }
      });
    })(it);
  }

  /* 商店页整块交给 drawStorePage，队伍页不画货架 */
  if (SHOP.mainTab === 'shop'){ drawStorePage(pad); return; }

  /* 队伍页内轻量资产切换栏：仓鼠栏 / 仓鼠盒 + 右侧上场数（转职证与技能书直接在仓鼠详情页使用） */
  var subY = barY + barH2 + 8, subH = 24;
  var subPills = [
    { label: '仓鼠栏 ' + SHOP.rats.length + '/' + rosterCap(), active: true, hot: false, onClick: null },
    { label: boxN2 ? ('仓鼠盒 ' + boxN2) : '仓鼠盒', active: false, hot: boxN2 > 0, onClick: function(){ SHOP.page = 'box'; sfx('tap'); } }
  ];
  var sx2 = pad;
  for (var sp = 0; sp < subPills.length; sp++){
    var pill = subPills[sp];
    var pw2 = sp === 0 ? 86 : (boxN2 ? 68 : 54);
    rr(sx2, subY, pw2, subH, 12);
    ctx.fillStyle = pill.active ? 'rgba(232,172,80,.22)' : (pill.hot ? 'rgba(84,64,124,.88)' : 'rgba(34,27,48,.82)');
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pill.active ? C.amber : (pill.hot ? 'rgba(199,182,255,.8)' : 'rgba(255,255,255,.14)');
    ctx.stroke();
    txt(pill.label, sx2 + pw2 / 2, subY + 15.5, 9.5,
        pill.active ? '#ffd98a' : (pill.hot ? '#efeaff' : '#a89ec0'), 'center', true);
    if (pill.onClick){
      shopHit(sx2, subY, pw2, subH, pill.onClick);
    }
    sx2 += pw2 + 6;
  }
  var onCount = squadOnCount();
  txt('上场 ' + onCount + '/' + fieldCap(), W - pad, subY + 15.5, 10, '#9ce8b2', 'right', true);

  var cardX = pad, cardW = W - pad * 2;
  var ratsY = subY + subH + 8;
  /* 每页 6 只（3×2） */
  var COLS = 2, PER_PAGE = 6;
  var gx = 8;
  var slotW = Math.round((cardW - gx * (COLS - 1)) / COLS);
  var listBottom = H - 238;
  var avail = Math.max(240, listBottom - ratsY);
  var slotH = Math.floor((avail - 2 * 8) / 3);
  slotH = Math.max(88, Math.min(134, slotH));
  var gy = 8;
  SHOP.ratPage = 0;
  var pageStart = 0;
  for (var s = pageStart; s < SHOP.rats.length && s < pageStart + PER_PAGE; s++){
    var vi = s - pageStart;
    var col = vi % COLS, row = Math.floor(vi / COLS);
    drawRatCard(cardX + col * (slotW + gx), ratsY + row * (slotH + gy), slotW, slotH, s);
  }
  var shown = Math.min(SHOP.rats.length - pageStart, PER_PAGE);
  var rows = Math.max(1, Math.ceil(Math.max(1, shown) / COLS));
  var canRecruit = SHOP.rats.length < rosterCap() && shown < PER_PAGE;
  if (canRecruit){
    var eCol = shown % COLS, eRow = Math.floor(shown / COLS);
    var ex = cardX + eCol * (slotW + gx), ey = ratsY + eRow * (slotH + gy);
    ctx.save();
    ctx.setLineDash([4, 4]);
    rr(ex, ey, slotW, slotH, 6);
    ctx.fillStyle = 'rgba(255,255,255,.03)'; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(130,120,155,.45)'; ctx.stroke();
    ctx.restore();
    txt('+ 招募新仓鼠', ex + slotW / 2, ey + slotH / 2 + 4, Math.max(10, Math.round(W * 0.028)), '#9d93b5', 'center');
  }

  /* 选中鼠的数值面板：紧跟卡片网格下方，按钮与名字零重叠 */
  var statY = ratsY + rows * (slotH + gy) + 6;
  drawRatStats(cardX, statY, cardW);

  /* 当前上阵阵容可触发的职业合击预览条（实时随上阵仓鼠更新） */
  var btnH = Math.round(Math.min(48, H * 0.058));
  var by = H - btnH - Math.round(H * 0.030);
  var synY = by - 36;
  var onCls = { tank: 0, blade: 0, shot: 0, hex: 0, care: 0 };
  var onTotal = 0;
  for (var qi = 0; qi < (SHOP.squad || []).length; qi++){
    var rIdx = SHOP.squad[qi];
    var ur = (typeof rIdx === 'number' && rIdx >= 0) ? SHOP.rats[rIdx] : null;
    if (!ur) continue;
    onTotal++;
    if (onCls[ur.line] !== undefined) onCls[ur.line]++;
  }
  var combos = [];
  if (onTotal >= 5 && onCls.tank && onCls.blade && onCls.shot && onCls.hex && onCls.care) combos.push('五色五芒星');
  else if (onTotal >= 5) combos.push('全军总攻');
  if (onCls.tank && onCls.care && (onCls.blade + onCls.shot + onCls.hex) > 0) combos.push('圣盾三角阵');
  if ((onCls.blade + onCls.shot + onCls.hex) >= 3) combos.push('乱舞火雨阵');
  if ((onCls.tank + onCls.blade) >= 2) combos.push('十字裂空斩');
  if (onCls.tank && onCls.shot) combos.push('盾墙狙击');
  if (onCls.tank && onCls.hex) combos.push('熔岩震地');
  if (onCls.blade && onCls.shot) combos.push('弹幕追击斩');
  if (onCls.blade && onCls.hex) combos.push('炎刃龙卷');
  if (onCls.shot && onCls.hex) combos.push('星火陨弹');
  if (onCls.care && onTotal >= 2) combos.push('圣光加护');

  rr(cardX, synY, cardW, 28, 8);
  ctx.fillStyle = 'rgba(30,24,46,.90)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = combos.length ? 'rgba(255,212,102,.42)' : 'rgba(255,255,255,.14)'; ctx.stroke();
  txt('可触发合击', cardX + 9, synY + 17.5, 9, '#ffd98a', 'left', true);
  /* 轻量「说明」小胶囊，提示可点开查看触发条件与职业搭配 */
  var qx = cardX + 62, qw = 30, qh = 15, qy = synY + 6.5;
  rr(qx, qy, qw, qh, 7);
  ctx.fillStyle = 'rgba(199,182,255,.20)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(199,182,255,.55)'; ctx.stroke();
  txt('说明', qx + qw / 2, qy + 11, 7.8, '#e6dcff', 'center', true);

  var synTxt = combos.length ? combos.slice(0, 3).join(' · ') + (combos.length > 3 ? (' +' + (combos.length - 3)) : '')
                             : '需至少 2 只仓鼠上场才可连消合击';
  txt(synTxt, cardX + cardW - 9, synY + 17.5, 9, combos.length ? '#dfe8ff' : '#8b80a0', 'right', combos.length > 0);
  shopHit(cardX, synY, cardW, 28, function(){
    SHOP.comboGuide = true;
    markTutDone('combo');
    sfx('tap');
  });
  var _tutSyn = activeShopTut();
  if (_tutSyn && _tutSyn.key === 'combo'){
    setTutTarget(cardX, synY, cardW, 28, '点看合击触发与搭配');
  }

  /* 底部左侧：下一关预告卡（关卡名 + 特殊词条 + 奇遇祝福徽章） */
  var isFromTitle = !!SHOP.fromTitle;
  var isRetry = SHOP.advance === false && !isFromTitle;
  var nextLv = (isRetry || isFromTitle) ? (SHOP.level || 1) : ((SHOP.level || 1) + 1);
  var lvList = (RULES.rpg && RULES.rpg.levels) || [];
  var isEndless = nextLv > lvList.length;
  var lvDef = lvList[(nextLv - 1) % Math.max(1, lvList.length)] || {};
  var lvName = isEndless ? '无尽夜班' : (lvDef.name || ('第 ' + nextLv + ' 关'));
  var lvBrief = isEndless ? '高难词条挑战 · 奖励丰厚' : (lvDef.brief || (((lvDef.waves || []).length || 5) + ' 波敌军'));

  var nextW = Math.round(cardW * 0.44);
  var infoW = cardW - nextW - 8;
  rr(cardX, by, infoW, btnH, 10);
  ctx.fillStyle = 'rgba(34,27,48,.92)'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = SHOP.nextBuff ? 'rgba(255,212,102,.65)' : 'rgba(199,182,255,.28)'; ctx.stroke();
  var preTag = isFromTitle ? '准备 · 第' : (isRetry ? '重打 · 第' : '预告 · 第');
  txt(preTag + nextLv + '关 ' + lvName, cardX + 10, by + 18, 9.5, '#ffd98a', 'left', true);
  if (SHOP.nextBuff){
    var bTxt = SHOP.nextBuff === 'overclock' ? '⚡超频+40金' : '🛡开局满盾';
    var bCol = SHOP.nextBuff === 'overclock' ? '#ff944d' : '#7de0ff';
    txt(bTxt, cardX + infoW - 8, by + 35, 8.5, bCol, 'right', true);
    txt(lvBrief.slice(0, 10), cardX + 10, by + 35, 8.5, '#b5acc9', 'left');
  } else {
    txt(lvBrief, cardX + 10, by + 35, 9, '#b5acc9', 'left');
  }

  /* 底部右侧主按钮「出战 / 下一关 / 重打」 */
  var nx = cardX + cardW - nextW;
  pxBtn(nx, by, nextW, btnH, isRetry ? C.panel2 : C.amber, isRetry ? '#1b1426' : '#9c5f18',
        isRetry ? C.amber : '#331b12', true);
  txt(isFromTitle ? '出 战 ▶' : (isRetry ? '重打 ▶' : '下一关 ▶'), nx + nextW / 2, by + (btnH - 4) * 0.66,
      Math.round(W * 0.037), isRetry ? C.amber : '#24150e', 'center', true);
  shopHit(nx, by, nextW, btnH, function(){ sfx('pick'); startNextLevel(); });
}

/* 碎片兑换条：贴在摇奖机上面一行，两个按钮（道具池 / 仓鼠池） */
function drawShardStrip(x, y, w){
  var cfg = (RULES && RULES.gacha) || {};
  var itemCost = (cfg.item && cfg.item.shardCost) || 5;
  var ratCost = (cfg.rat && cfg.rat.shardCost) || 12;
  var bw = Math.round((w - 8) / 2), bh = 26;
  var fs = Math.max(9, Math.round(W * 0.026));

  function btn(bx, label, cost, enabled, onTap){
    rr(bx, y, bw, bh, 6);
    ctx.fillStyle = enabled ? 'rgba(199,182,255,.16)' : '#241d2e';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = enabled ? 'rgba(199,182,255,.7)' : '#332b45';
    ctx.stroke();
    txt(label + ' ' + cost + '碎', bx + bw / 2, y + 17, fs, enabled ? '#c7b6ff' : '#7d7396', 'center', true);
    shopHit(bx, y, bw, bh, onTap);
  }

  var canItem = (SHOP.shard | 0) >= itemCost;
  btn(x, '道具抽', itemCost, canItem, function(){
    if ((SHOP.shard | 0) < itemCost) { sfx('invalid'); return; }
    addShard(-itemCost);
    slotRoll();
  });

  var canRat = (SHOP.shard | 0) >= ratCost && (typeof ratGachaRoll === 'function');
  btn(x + bw + 8, '仓鼠抽', ratCost, canRat, function(){
    if (typeof ratGachaRoll !== 'function') return;
    if ((SHOP.shard | 0) < ratCost) { sfx('invalid'); return; }
    addShard(-ratCost);
    ratGachaRoll();
  });
}

/* 商店页：今日货架 5 件，竖排横条 */
function drawStorePage(pad){
  var cardW = W - pad * 2;
  var rowY = Math.round(H * 0.145);
  var barH = 56, gap = 10;
  txt('今日货架 · 每天刷新', pad, rowY - 10, Math.max(11, Math.round(W * 0.028)), '#b5acc9', 'left', true);
  for (var i = 0; i < SHOP.offers.length; i++){
    drawOfferCard(pad, rowY + i * (barH + gap), cardW, barH, SHOP.offers[i], i);
  }

  var gy = rowY + SHOP.offers.length * (barH + gap) + 16;
  var gh = 54;
  pxBtn(pad, gy, cardW, gh, 'rgba(92,74,142,.95)', '#382a5e', 'rgba(199,182,255,.85)', true);
  txt('去抽奖 · 仓鼠池 / 道具池', W / 2, gy + 23, Math.max(12, Math.round(W * 0.032)),
      '#f4efff', 'center', true);
  txt('抽高阶工鼠（带天赋技能） · 抽转职证/金币/碎片', W / 2, gy + 41, Math.max(9.5, Math.round(W * 0.0235)),
      '#ffd98a', 'center');
  var _tutG = activeShopTut();
  if (_tutG && _tutG.key === 'gacha'){
    setTutTarget(pad, gy, cardW, gh, '点这里去抽卡');
  }
  shopHit(pad, gy, cardW, gh, function(){ SHOP.page = 'gacha'; GACHA_TAB = 'rat'; sfx('tap'); });

  var btnH = 48, bw2 = Math.round((W - pad * 2 - 10) / 2), by = H - 86;
  var refCost = (SHOP.refreshUsed | 0) <= 0 ? 15 : 30;
  var canRef = SHOP.coins >= refCost && SHOP.refreshLeft > 0;
  pxBtn(pad, by, bw2, btnH, canRef ? 'rgba(54,44,78,.95)' : 'rgba(28,22,40,.85)',
        '#221a34', canRef ? 'rgba(199,182,255,.55)' : '#332b45', canRef);
  txt(SHOP.refreshLeft > 0 ? ('刷新 ' + refCost + ' · 剩 ' + SHOP.refreshLeft) : '已刷完 · 推关进货',
      pad + bw2 / 2, by + (canRef ? 28 : 30),
      Math.max(10.5, Math.round(W * 0.028)), canRef ? C.ink : '#7d7396', 'center', true);
  shopHit(pad, by, bw2, btnH, function(){
    if (SHOP.refreshLeft <= 0 || SHOP.coins < refCost){ sfx('invalid'); return; }
    SHOP.coins -= refCost; SHOP.refreshLeft--; SHOP.refreshUsed = (SHOP.refreshUsed | 0) + 1;
    rollOffers(); shopSave(); sfx('tap');
  });

  var bx2 = pad + bw2 + 10;
  var canNext = SHOP.advance !== false;
  pxBtn(bx2, by, bw2, btnH, canNext ? C.amber : C.panel2, '#9c5f18', canNext ? '#331b12' : C.line, canNext);
  txt('下一关 ▶', bx2 + bw2 / 2, by + (canNext ? 28 : 30), Math.max(12, Math.round(W * 0.034)),
      canNext ? '#24150e' : '#7d7396', 'center', true);
  shopHit(bx2, by, bw2, btnH, function(){ if (!canNext) return; sfx('tap'); startNextLevel(); });
}


function drawOfferCard(x, y, w, h, o, idx){
  var affordable = SHOP.coins >= o.price && !o.sold;
  var noUser = (o.kind === 'gear') && (typeof noUserForGear === 'function') && !noUserForGear(o.line, o.tier);
  var rec = false;
  if (o.kind === 'gear' && !o.sold){
    var selRat = SHOP.rats[SHOP.sel];
    if (selRat){
      var curT = selRat.tier || 1;
      if (o.tier === curT + 1 && (curT === 1 || selRat.line === o.line)) rec = true;
    }
  }
  pxPanel(x, y, w, h, o.sold ? "rgba(255,255,255,.03)" : "rgba(34,27,48,.92)",
          o.sold ? "#332b45" : (rec ? "rgba(232,172,80,.95)" : (affordable ? "rgba(232,172,80,.52)" : 'rgba(255,255,255,.12)')),
          rec ? 2 : 1);

  var icId = (o.kind === "gear") ? ("gear-" + o.line)
           : (o.kind === "rat" ? "class-base"
           : (o.kind === "shard" ? "buff-parts" : (o.kind === "mod" ? ("mod-" + o.mod) : null)));
  var ic = null;
  if (o.kind === "book"){
    ic = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["skill-" + o.skill]) : null;
  } else if (icId){
    ic = (typeof iconImg === "function") ? iconImg(icId) : null;
  }
  var icS = 32, icx = x + 12, icy = y + (h - icS) / 2;
  if (ic){
    ctx.save(); ctx.imageSmoothingEnabled = false;
    ctx.drawImage(ic, Math.round(icx), Math.round(icy), icS, icS);
    ctx.restore();
  }

  var nm = (typeof offerTitle === "function") ? offerTitle(o) : (o.name || "");
  var nameFs = Math.max(11, Math.round(W * 0.03));
  var midY = y + h / 2;
  txt(nm.length > 10 ? (nm.slice(0, 10) + "…") : nm, x + icS + 22, midY + 4,
      nameFs, o.sold ? "#7d7396" : C.ink, "left", true);
  if (rec && !o.sold){
    var rw = 34, rh = 18, rx = x + w - 116, ry = midY - 9;
    rr(rx, ry, rw, rh, 5);
    ctx.fillStyle = "rgba(232,172,80,.22)"; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(232,172,80,.75)"; ctx.stroke();
    txt("推荐", rx + rw / 2, midY + 4, 9, "#ffd166", "center", true);
  } else if (noUser && !o.sold){
    var kw = 34, kh = 18, kx = x + w - 116, ky = midY - 9;
    rr(kx, ky, kw, kh, 5);
    ctx.fillStyle = "rgba(156,142,196,.16)"; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(180,168,218,.42)"; ctx.stroke();
    txt("可囤", kx + kw / 2, midY + 4, 9, "#cfc6e6", "center", true);
  }

  txt(o.sold ? "已买" : ("💰 " + o.price), x + w - 14, midY + 5, Math.max(12, Math.round(W * 0.032)),
      o.sold ? "#7d7396" : (affordable ? '#ffd166' : C.bad), "right", true);

  var _tutO = activeShopTut();
  if (_tutO && !o.sold && affordable){
    if (_tutO.key === 'step1' && SHOP.rats.length < 3 && o.kind === 'rat'){
      setTutTarget(x, y, w, h, '点这里买新仓鼠');
    } else if (_tutO.key === 'step2' && !hasAnyItemInBag() && (o.kind === 'book' || o.kind === 'gear')){
      setTutTarget(x, y, w, h, o.kind === 'book' ? '点这里买技能书' : '点这里买转职证');
    }
  }
  if (!o.sold) shopHit(x, y, w, h, function(){ buyOffer(idx); });
}


function drawRatStats(x, y, w){
  var rat = SHOP.rats[SHOP.sel];
  if (!rat) return;
  var u = makeUnit(ratId(rat), 0);
  applyMod(u, rat.mod);

  var h = 140, pad = 12;
  pxPanel(x, y, w, h, 'rgba(28,22,40,.92)', 'rgba(232,172,80,.32)', 1);

  /* ---- 顶行：左侧叠放名字 + 职业阶（绝不撞按钮），右侧三枚操作按钮 ---- */
  var onField = SHOP.squad.indexOf(SHOP.sel) >= 0;
  var btH = 30, btGap = 6, btW = 56;
  var btY = y + 9;
  var btX3 = x + w - pad - btW;              /* 详情 */
  var btX2 = btX3 - btGap - btW;             /* 分解 */
  var btX1 = btX2 - btGap - btW;             /* 存盒 */

  txt(String(u.name || "仓鼠").slice(0, 7), x + pad, y + 21, Math.max(12, Math.round(W * 0.032)),
      C.ink, 'left', true);
  txt(ratLineLabel(rat) + (onField ? ' · 出战中' : ' · 休息中'), x + pad, y + 36,
      Math.max(9, Math.round(W * 0.024)), onField ? '#79c98a' : '#a89ec0', 'left');

  function panelBtn(bx, label, enabled, tone, onTap){
    rr(bx, btY, btW, btH, 6);
    ctx.fillStyle = enabled ? tone.fill : 'rgba(36,29,46,.86)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = enabled ? tone.line : '#3c3352';
    ctx.stroke();
    txt(label, bx + btW / 2, btY + 20, Math.max(10, Math.round(W * 0.025)),
        enabled ? tone.text : '#7d7396', 'center', true);
    shopHit(bx, btY, btW, btH, onTap);
  }

  var canBox = !onField && SHOP.rats.length > 1 && boxList().length < boxCap();
  panelBtn(btX1, '存盒', canBox, { fill: 'rgba(121,201,138,.26)', line: 'rgba(121,201,138,.85)', text: '#b8f0c6' }, function(){
    if (!canBox){ sfx("invalid"); return; }
    var mv = SHOP.rats.splice(SHOP.sel, 1)[0];
    boxList().push(mv);
    SHOP.squad = (SHOP.squad || []).filter(function(ix){ return ix !== SHOP.sel; })
      .map(function(ix){ return ix > SHOP.sel ? ix - 1 : ix; });
    squadNormalize();
    SHOP.sel = Math.min(SHOP.sel, SHOP.rats.length - 1);
    shopSave(); sfx("tap");
  });

  var dShard = (typeof shardValueOf === "function") ? shardValueOf(rat) : 0;
  var armed = SHOP.decompArm === (rat.line + rat.tier + SHOP.sel);
  var canDec = !onField && SHOP.rats.length > 1;
  panelBtn(btX2, armed ? '确认' : ('分解' + dShard), canDec,
    { fill: armed ? 'rgba(217,109,85,.45)' : 'rgba(217,109,85,.24)', line: 'rgba(217,109,85,.85)', text: '#ffb4a3' },
    function(){
      if (!canDec){ sfx("invalid"); return; }
      if (!armed){ SHOP.decompArm = rat.line + rat.tier + SHOP.sel; sfx("tap"); return; }
      SHOP.decompArm = null;
      decompRat(SHOP.sel);
    });

  panelBtn(btX3, '详情', true, { fill: 'rgba(199,182,255,.26)', line: 'rgba(199,182,255,.85)', text: '#efeaff' }, function(){
    SHOP.detail = SHOP.sel; clearFresh(SHOP.sel); markRatGearSeen(SHOP.sel); SHOP.page = "rat"; sfx("tap");
  });
  var _tutDet = activeShopTut();
  if (_tutDet && _tutDet.pulse === 'detail' && SHOP.sel === step2TargetRatIdx()){
    setTutTarget(btX3, btY, btW, btH, '点详情用道具');
  }

  /* ---- 数值两列 ---- */
  var fs = Math.max(10, Math.round(W * 0.026));
  var c1 = u.eats === 'parts' ? '零件' : (u.eats === 'energy' ? '能量' : null);
  var left = [
    ['出手间隔', u.atkMs ? (u.atkMs / 1000).toFixed(1) + ' s' : '不攻击'],
    ['基础伤害', u.atkMs ? String(u.baseDmg) : '—'],
    ['强化伤害', u.act ? String(u.act.dmg) + (u.act.kind === 'heal' ? '（修复）' : '') : '—']
  ];
  var right = [
    ['强化需耗', c1 ? (u.need + ' ' + c1) : '不耗资源'],
    ['生命', String(u.hpMax)],
    ['天赋', (function(){
      var ts = rat.talents || [];
      if (!ts.length) return '无';
      var roman = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
      return ts.map(function(t){ return (TALENT_DEF[t.id] ? TALENT_DEF[t.id].name : t.id) + roman[(t.lv || 1) - 1]; }).join(" ");
    })()]
  ];
  var midX = x + Math.round(w * 0.52);
  for (var i = 0; i < 3; i++){
    var ly = y + 58 + i * 19;
    txt(left[i][0], x + pad, ly, fs, '#a89ec0', 'left');
    txt(left[i][1], midX - 14, ly, fs, C.ink, 'right', true);
    txt(right[i][0], midX, ly, fs, '#a89ec0', 'left');
    txt(right[i][1], x + w - pad, ly, fs, C.ink, 'right', true);
  }

  /* ---- 技能清单 ---- */
  var sk3 = rat.skills || [];
  var sy3 = y + 123;
  txt('技能', x + pad, sy3, Math.max(10, Math.round(W * 0.025)), '#a89ec0', 'left', true);
  if (!sk3.length){
    txt('无（抽卡 / 组装可得）', x + pad + 36, sy3, Math.max(9, Math.round(W * 0.024)), '#8f86a6', 'left');
  } else {
    var cx3 = x + pad + 36;
    var roman3 = ['Ⅰ', 'Ⅱ', 'Ⅲ'];
    for (var k3 = 0; k3 < sk3.length; k3++){
      var d3 = skillDefs()[sk3[k3].id] || {};
      var label3 = (d3.name || sk3[k3].id) + roman3[Math.min(3, Math.max(1, sk3[k3].lv || 1)) - 1];
      var need3 = 18 + label3.length * 10 + 10;
      if (cx3 + need3 > x + w - pad + 4) break;
      var hasIc3 = drawSkillIcon(sk3[k3].id, cx3 + 7, sy3 - 7, 15);
      txt(label3, cx3 + (hasIc3 ? 17 : 0), sy3, Math.max(9, Math.round(W * 0.024)),
          d3.kind === 'mag' ? '#8fb8ff' : (d3.kind === 'buff' ? '#79c98a' : '#ffb37a'), 'left', true);
      cx3 += need3;
    }
    if (k3 < sk3.length){
      txt('+' + (sk3.length - k3), x + w - pad, sy3, Math.max(9, Math.round(W * 0.024)), '#b5acc9', 'right');
    }
  }
}


function ratScore(rat){
  if (!rat) return 0;
  var n = 0;
  var ts = rat.talents || [];
  for (var i = 0; i < ts.length; i++) n += (ts[i].lv || 1);
  var sk = rat.skills || [];
  for (var j = 0; j < sk.length; j++) n += (sk[j].lv || 1);
  return n;
}

/* 按「天赋等级 + 主动技能等级(×2权重)」给仓鼠自动评定品级（B / A / S / SS / SSS） */
function ratGrade(rat){
  if (!rat) return { key: 'B', name: '普通', col: '#a9a1be', bg: 'rgba(169,161,190,0.16)', border: 'rgba(169,161,190,0.42)', glow: null, pts: 0, tier: 0 };
  var pts = 0;
  var ts = rat.talents || [];
  for (var i = 0; i < ts.length; i++) pts += (ts[i].lv || 1);
  var sk = rat.skills || [];
  for (var j = 0; j < sk.length; j++) pts += (sk[j].lv || 1) * 2;
  if (pts >= 11) return { key: 'SSS', name: '神话', col: '#ffe88a', bg: 'rgba(255,96,68,0.34)', border: '#ff7a59', glow: 'rgba(255,118,76,0.58)', pts: pts, tier: 4 };
  if (pts >= 7)  return { key: 'SS',  name: '传说', col: '#ffd466', bg: 'rgba(255,212,102,0.24)', border: '#ffd466', glow: 'rgba(255,212,102,0.52)', pts: pts, tier: 3 };
  if (pts >= 4)  return { key: 'S',   name: '稀有', col: '#d59bff', bg: 'rgba(195,126,255,0.22)', border: '#c988ff', glow: 'rgba(195,126,255,0.42)', pts: pts, tier: 2 };
  if (pts >= 2)  return { key: 'A',   name: '精良', col: '#74d1ff', bg: 'rgba(102,199,255,0.20)', border: '#66c7ff', glow: null, pts: pts, tier: 1 };
  return { key: 'B', name: '普通', col: '#a9a1be', bg: 'rgba(169,161,190,0.14)', border: 'rgba(169,161,190,0.36)', glow: null, pts: pts, tier: 0 };
}

/* 像素风品级徽章（右对齐于 rx，顶边 y） */
function drawGradeBadge(rat, rx, y, compact){
  var g = ratGrade(rat);
  var bw = compact ? (g.key.length >= 3 ? 28 : (g.key.length === 2 ? 22 : 17))
                   : (g.key.length >= 3 ? 34 : (g.key.length === 2 ? 27 : 21));
  var bh = compact ? 13 : 16;
  var bx = rx - bw;
  ctx.save();
  rr(bx, y, bw, bh, 4);
  ctx.fillStyle = g.bg; ctx.fill();
  ctx.lineWidth = g.tier >= 3 ? 1.4 : 1;
  ctx.strokeStyle = g.border; ctx.stroke();
  txt(g.key, bx + bw / 2, y + (compact ? 9.8 : 11.8), compact ? 8 : 9.5, g.col, 'center', true);
  ctx.restore();
  return g;
}

/* 技能类型色点（物理橙 / 魔法蓝 / 增益绿），最多画 4 个 */
function drawSkillDots(rat, x, y){
  var sk = rat && rat.skills ? rat.skills : [];
  if (!sk.length) return;
  var defs = skillDefs();
  for (var i = 0; i < sk.length && i < 4; i++){
    var d = defs[sk[i].id] || {};
    var col = d.kind === 'mag' ? '#8fb8ff' : (d.kind === 'buff' ? '#79c98a' : '#ffb37a');
    ctx.fillStyle = col;
    ctx.fillRect(x + i * 6, y, 4, 4);
  }
}

/* ---------- 仓鼠卡（仓鼠栏） ----------
   统一用"白板鼠头"当图标（不再画各职业立绘），省出的空间显示技能：
   名字 / 职业·阶 / 天赋 / 技能名（最多 2 条 + 更多） */
/* ---------- 仓鼠卡（两列大卡） ----------
   左上：白板鼠头（裁到只剩头）+ 矢量职业纹章；名字与头像**同一条水平线**；
   下面：职业与阶的描述 + **所有携带技能**（每条一行，超出用 +N）。 */
var CLASS_DESC = {
  tank: "扛伤前排",
  blade: "近战爆发",
  shot: "远程输出",
  hex: "法术穿透",
  care: "回血增益",
  none: "未转职"
};
function drawRatCard(x, y, w, h, idx){
  var rat = SHOP.rats[idx];
  if (!rat) return;
  var onSquad = SHOP.squad.indexOf(idx) >= 0;
  var selected = SHOP.sel === idx;
  var gr = ratGrade(rat);
  var _tutC = activeShopTut();
  if (_tutC && _tutC.key === 'step1' && !onSquad && SHOP.rats.length >= 3 && squadOnCount() < fieldCap()){
    setTutTarget(x, y, w, h, selected ? '再点一次上场' : '点选这只新鼠');
  } else if (_tutC && _tutC.pulse === 'detail' && idx === step2TargetRatIdx() && !selected){
    setTutTarget(x, y, w, h, rat.line === 'none' ? '先点选这只工鼠' : '先点选这只仓鼠');
  }
  pxPanel(x, y, w, h,
          selected ? "rgba(56,42,30,.94)" : "rgba(32,25,46,.92)",
          selected ? '#ffd166' : (gr.tier >= 2 ? gr.border : (onSquad ? "rgba(121,201,138,.62)" : 'rgba(255,255,255,.14)')),
          selected ? 2 : (gr.tier >= 3 ? 1.5 : 1));

  /* 64×64 像素立绘（随职业与阶变化）+ 小底框 + 职业纹章 */
  var headS = 38;
  var midY2 = y + 7 + headS / 2;
  rr(x + 7, y + 7, headS, headS, 5);
  ctx.fillStyle = "rgba(16,12,26,.65)"; ctx.fill();
  ctx.lineWidth = gr.tier >= 2 ? 1.3 : 1;
  ctx.strokeStyle = gr.tier >= 2 ? gr.border : "rgba(255,255,255,.08)";
  ctx.stroke();
  var artImg = (typeof ratArt64 === "function") ? ratArt64(rat) : null;
  if (!artImg) artImg = (typeof artFromMap === "function") ? artFromMap(unitArtMap(), ["none-1", "head-base"]) : null;
  if (artImg){
    ctx.save(); ctx.imageSmoothingEnabled = false;
    ctx.drawImage(artImg, Math.round(x + 7), Math.round(y + 7), headS, headS);
    ctx.restore();
  }
  var gs = 16;
  var hasGlyph = drawClassGlyph(rat.line, x + 8 + headS + 10, midY2, gs);

  /* 名字与头像同高 */
  var tx = x + 8 + headS + (hasGlyph ? 22 : 8);
  var nameFs = Math.max(11, Math.round(W * 0.031));
  var name = ratLabel(rat);
  if (name.length > 4) name = name.slice(0, 4);
  txt(name, tx, midY2 + Math.round(nameFs * 0.36), nameFs, C.ink, "left", true);
  drawGradeBadge(rat, x + w - 8, y + 10, false);

  /* 职业 + 阶 + 一句描述 */
  var subFs = Math.max(10, Math.round(W * 0.024));
  txt(ratLineLabel(rat) + " · " + (CLASS_DESC[rat.line || "none"] || ""),
      x + 10, y + headS + 18, Math.max(10, Math.round(W * 0.023)), '#b5acc9', "left");

  /* 天赋行 */
  var ts = rat.talents || [];
  var roman = ["Ⅰ", "Ⅱ", "Ⅲ"];
  var talText = "未觉醒";
  if (ts.length){
    talText = (TALENT_DEF[ts[0].id] ? TALENT_DEF[ts[0].id].name : ts[0].id).slice(0, 2) + roman[(ts[0].lv || 1) - 1];
    if (ts.length > 1) talText += " +" + (ts.length - 1);
  }
  txt("天赋 " + talText, x + 10, y + headS + 34, subFs, "#ffd98a", "left", true);

  /* 所有技能：一条一行 */
  var sk = rat.skills || [];
  var sy = y + headS + 50;
  var lineH = Math.max(15, Math.round(W * 0.038));
  var maxLines = Math.max(1, Math.floor((y + h - 14 - sy) / lineH));
  if (!sk.length){
    txt("技能 无（抽卡/组装可带）", x + 10, sy, Math.max(9, Math.round(W * 0.023)), "#8f86a6", "left");
  } else {
    var romanS = ["Ⅰ", "Ⅱ", "Ⅲ"];
    for (var i = 0; i < sk.length && i < maxLines; i++){
      var d = skillDefs()[sk[i].id] || {};
      var kindCol = d.kind === "mag" ? "#8fb8ff" : (d.kind === "buff" ? "#79c98a" : "#ffb37a");
      var lv = Math.min(3, sk[i].lv || 1);
      var tg = (d.targets || [1,1,1])[lv - 1] || 1;
      var cd = Math.round(((d.cd || [0,0,0])[lv - 1] || 0) / 1000);

      var hasIc = drawSkillIcon(sk[i].id, x + 18, sy + i * lineH - 5, 16);
      txt((d.name || sk[i].id) + romanS[lv - 1], x + (hasIc ? 29 : 10), sy + i * lineH,
          Math.max(9, Math.round(W * 0.024)), kindCol, "left", true);
      txt(tg + "体·" + cd + "s", x + w - 9, sy + i * lineH,
          Math.max(9, Math.round(W * 0.022)), '#b5acc9', "right");
    }
    if (sk.length > maxLines){
      var ovY = sy + maxLines * lineH - 11;
      var ovCount = Math.min(4, sk.length - maxLines);
      for (var oi = 0; oi < ovCount; oi++){
        var oSk = sk[maxLines + oi];
        var od = skillDefs()[oSk.id] || {};
        var oCol = od.kind === "mag" ? "#8fb8ff" : (od.kind === "buff" ? "#79c98a" : "#ffb37a");
        var ox2 = x + 10 + oi * 20;
        rr(ox2, ovY, 16, 16, 4);
        ctx.fillStyle = "rgba(20,16,32,.88)"; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = oCol; ctx.stroke();
        var oOk = drawSkillIcon(oSk.id, ox2 + 8, ovY + 8, 13);
        if (!oOk) txt((od.name || oSk.id || "?").slice(0, 1), ox2 + 8, ovY + 11.5, 8, oCol, "center", true);
        if ((oSk.lv || 1) > 1) txt(String(oSk.lv), ox2 + 14.5, ovY + 14.5, 6.5, "#ffe680", "right", true);
      }
      if (sk.length - maxLines > ovCount){
        txt("+" + (sk.length - maxLines - ovCount), x + 10 + ovCount * 20 + 2, ovY + 11.5, 8, "#a89ec0", "left", true);
      }
    }
  }

  /* 战/休 徽章挪到右下角，避开左下技能标签；NEW 徽章紧挨其左侧 */
  var bw2 = 18, bh2 = 13;
  var bx2 = x + w - bw2 - 6, by2 = y + h - bh2 - 4;
  if (isFresh(idx)){
    var nw = 26, nh = 13;
    rr(bx2 - nw - 4, by2, nw, nh, 6);
    ctx.fillStyle = "rgba(255,209,102,.9)"; ctx.fill();
    txt("NEW", bx2 - nw / 2 - 4, by2 + 9.5, 8, "#241d2e", "center", true);
  }
  rr(bx2, by2, bw2, bh2, 6);
  if (onSquad){
    ctx.fillStyle = "rgba(121,201,138,.92)"; ctx.fill();
    txt("战", bx2 + bw2 / 2, by2 + 9.5, 8, "#12301c", "center", true);
  } else {
    ctx.fillStyle = "rgba(78,68,104,.82)"; ctx.fill();
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(176,166,204,.45)"; ctx.stroke();
    txt("休", bx2 + bw2 / 2, by2 + 9.5, 8, "#d2c9e8", "center", true);
  }
  if (typeof ratHasUnseenGear === 'function' && ratHasUnseenGear(idx)){
    var gp = 0.52 + 0.48 * Math.sin(performance.now() * 0.011);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,214,102,' + (0.45 + 0.5 * gp).toFixed(2) + ')';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
    var pwG = 52, phG = 15, pxG = Math.round(x + (w - pwG) / 2), pyG = Math.round(y - 7);
    ctx.globalAlpha = 0.72 + 0.28 * gp;
    pxPanel(pxG, pyG, pwG, phG, '#ffd166', '#331b12', 1.4);
    txt('可转职!', pxG + pwG / 2, pyG + 10.5, 8.2, '#24150e', 'center', true);
    ctx.restore();
  }

  shopHit(x, y, w, h, function(){
    var tapNow = performance.now();
    if (SHOP.lastTapIdx === idx && tapNow - (SHOP.lastTapAt || 0) < 350){
      SHOP.lastTapIdx = -1; SHOP.lastTapAt = 0;
      SHOP.detail = idx; SHOP.detailScroll = 0; clearFresh(idx); markRatGearSeen(idx);
      SHOP.page = "rat"; sfx("tap");
      return;
    }
    SHOP.lastTapIdx = idx; SHOP.lastTapAt = tapNow;
    if (SHOP.sel !== idx){
      SHOP.sel = idx;
      if (isFresh(idx)) clearFresh(idx);
      sfx("tap");
      shopSave();
      return;
    }
    var at = squadIndexOf(idx);
    if (at >= 0){
      if (squadOnCount() > 1){ SHOP.squad[at] = -1; sfx("tap"); }
      else sfx("invalid");
    } else if (squadOnCount() >= fieldCap()){
      var capNow = fieldCap();
      var nextUnlock = capNow <= 2 ? '第1-2关' : (capNow <= 3 ? '第2-1关' : '第3-1关');
      if (typeof floatText === 'function' && capNow < squadSlots()){
        floatText('当前上限 ' + capNow + ' 只（' + nextUnlock + '解锁）', W / 2, Math.round(H * 0.42), '#ffd166', true);
      }
      sfx("invalid");
    } else if (squadLineCount(rat.line || "none") >= maxSameLine(rat.line || "none")){
      if (typeof floatText === 'function'){
        floatText('同职业最多上阵 ' + maxSameLine(rat.line || "none") + ' 只', W / 2, Math.round(H * 0.42), '#ffd166', true);
      }
      sfx("invalid");
    } else {
      var slot = squadFirstEmpty();
      if (slot >= 0){
        SHOP.squad[slot] = idx; sfx("tap");
        if (squadOnCount() >= 3 && SHOP.tutDone && !SHOP.tutDone.step1){
          markTutDone('step1');
          if (typeof floatText === 'function') floatText('完成第1课 · 成功上场！', W / 2, Math.round(H * 0.36), '#ffd166', true);
        }
      } else sfx("invalid");
    }
    rebuildUnitsIfShop();
    shopSave();
  });
}

function addCoins(n){
  if (n > 0){
    applyDailyCoinCap(Math.round(n));
  } else if (n < 0){
    SHOP.coins = Math.max(0, Math.round(SHOP.coins + n));
  }
  shopSave();
  return SHOP.coins;
}

/* ---------- 天赋（P0）：每只鼠的槽1 跟着职业线走 ----------
   白板鼠（line === 'none'）没有天赋，转职定线之后补上槽1。 */
function talentSlot1(line){
  return (line && line !== 'none') ? [{ id: line, lv: 1 }] : [];
}
function ensureTalentSlot1(rat){
  if (!rat) return;
  rat.talents = rat.talents || [];
  if (rat.line && rat.line !== 'none' && !rat.talents.length) rat.talents.push({ id: rat.line, lv: 1 });
  /* 槽1 必须等于当前职业线 */
  if (rat.line && rat.line !== 'none'){
    if (!rat.talents[0] || rat.talents[0].id !== rat.line) rat.talents.unshift({ id: rat.line, lv: 1 });
    rat.talents = rat.talents.slice(0, 3);
  }
}

/* ---------- 转职证背包：抽到的证先存起来，由玩家决定给谁用 ---------- */
function gearList(){
  if (!SHOP.gears || typeof SHOP.gears !== 'object') SHOP.gears = {};
  return SHOP.gears;
}
function gearAdd(line, tier, n){
  var g = gearList();
  var key = line + '-' + tier;
  g[key] = (g[key] | 0) + (n || 1);
  shopSave();
  return key;
}
function gearCountAll(){
  var g = gearList(), n = 0;
  for (var k in g) n += g[k] | 0;
  return n;
}
/* 某只鼠现在能吃哪些证：白板吃任意线的二级证；已定线只吃同线下一阶 */
function gearOptionsFor(rat){
  var g = gearList();
  var out = [];
  if (!rat) return out;
  var tier = rat.tier || 1;
  var line = rat.line || 'none';
  for (var k in g){
    if (!(g[k] > 0)) continue;
    var parts = k.split('-');
    var gl = parts[0], gt = parseInt(parts[1], 10);
    if (!(gt > 0)) continue;
    var ok = (line === 'none' && tier === 1)
      ? (gt === 2)                       /* 白板：任意线的二级证 */
      : (gl === line && gt === tier + 1); /* 已定线：同线下一阶 */
    if (ok) out.push({ key: k, line: gl, tier: gt, count: g[k] | 0 });
  }
  return out;
}
/* 转职/升阶：拿到职业天赋，同时按概率吃掉一个已携带技能 */
function promoteRat(rat){
  if (!rat) return null;
  var chance = (RULES.promote && typeof RULES.promote.eatSkillChance === 'number')
    ? RULES.promote.eatSkillChance : 0.30;
  var sk = rat.skills || [];
  if (!sk.length) return null;
  if (Math.random() >= chance) return null;
  var k = Math.floor(Math.random() * sk.length);
  var lost = sk.splice(k, 1)[0];
  return lost;
}

/* 用一张证把这只鼠转职/升阶 */
function gearUse(ratIdx, key){
  var rat = SHOP.rats[ratIdx];
  var g = gearList();
  if (!rat || !(g[key] > 0)) return false;
  var parts = key.split('-');
  var gl = parts[0], gt = parseInt(parts[1], 10);
  var tier = rat.tier || 1;
  if (gt !== tier + 1) return false;
  if (rat.line && rat.line !== 'none' && rat.line !== gl) return false;
  rat.line = gl;
  rat.tier = gt;
  ensureTalentSlot1(rat);
  var lostSk = promoteRat(rat);
  if (lostSk && typeof floatText === 'function'){
    floatText('失去 ' + skillName(lostSk.id), W / 2, Math.round(H * 0.30), '#d96d55', true);
  }
  g[key] = (g[key] | 0) - 1;
  if (!g[key]) delete g[key];
  if (SHOP.tutDone && !SHOP.tutDone.step2){
    markTutDone('step2');
    if (typeof floatText === 'function') floatText('完成第2课 · 强化成功！', W / 2, Math.round(H * 0.36), '#ffd166', true);
  }
  rebuildUnitsIfShop();
  shopSave();
  sfx('promote');
  return true;
}

/* 全队是否有人能用这张证（白板吃任意线二级证；已定线只吃同线下一阶） */
function noUserForGear(line, tier){
  for (var i = 0; i < (SHOP.rats || []).length; i++){
    var r = SHOP.rats[i];
    if (!r) continue;
    var t = r.tier || 1, l = r.line || "none";
    if (tier !== t + 1) continue;
    if (l === "none" || l === line) return true;
  }
  return false;
}

function buyOffer(idx){
  var o = SHOP.offers[idx];
  if (!o || o.sold) return;
  if (SHOP.coins < o.price){ sfx('invalid'); return; }
  var rat = SHOP.rats[SHOP.sel];
  if (!rat){ sfx('invalid'); return; }

  if (o.kind === 'gear'){
    /* 买证不自动使用（去仓鼠详情 → 转职证页使用） */
    gearAdd(o.line, o.tier, 1);
    pushLog("买到 " + (LINE_NAME[o.line] || o.line) + (TIER_LABEL[o.tier] || "") + "转职证，去仓鼠详情使用");
  } else if (o.kind === 'book'){
    SHOP.books = SHOP.books || {};
    SHOP.books[o.skill] = (SHOP.books[o.skill] | 0) + 1;
    pushLog("买到《" + (skillName(o.skill)) + "》技能书，去仓鼠详情学习");
  } else if (o.kind === 'shard'){
    addShard(o.amount || 2);
  } else {
    /* 仓鼠栏有空位时直接进队伍（并标 NEW），满员再进仓鼠盒 */
    var newRat = { line: "none", tier: 1, mod: "", talents: [] };
    if (SHOP.rats.length < rosterCap()){
      SHOP.rats.push(newRat);
      markFresh(SHOP.rats.length - 1);
      pushLog("新仓鼠已加入仓鼠栏");
    } else {
      if (boxAdd(newRat) < 0){ sfx("invalid"); return; }
      pushLog("仓鼠栏已满，新仓鼠已放入仓鼠盒");
    }
  }
  SHOP.coins -= o.price;
  o.sold = true;
  rebuildUnitsIfShop();
  shopSave();
  sfx('buy');
}

/* ---------- 摇奖机：花 20 金币摇一次，出货率明示 + 五连保底 ---------- */
var SLOT = { price: 60, rolling: false, t0: 0, count: 0, last: '', flash: 0 };
var SLOT_ODDS = '金币 40% · 碎片×1 30% · 转职证 25%（详情页使用） · 大奖 5% · 十连保底出证';

function slotReady(rat){
  if (!rat) return false;
  var t = rat.tier || 1;
  return t < 4;
}

function slotGiveMod(){
  var rat = SHOP.rats[SHOP.sel];
  var keys = Object.keys(MODS);
  if (!rat) return null;
  var mod = keys[Math.floor(Math.random() * keys.length)];
  rat.mod = mod;
  return MODS[mod].name;
}

function slotGiveGear(){
  /* 抽到的证不自动用掉：放进背包，由玩家在详情页决定给谁 */
  var lines = ['tank', 'blade', 'shot', 'hex', 'care'];
  /* 优先掉"当前队伍真的能吃到"的那一档：有白板就掉二级证，全定线就掉下一阶 */
  var wantTier = 2;
  var allMax = true;
  for (var i = 0; i < SHOP.rats.length; i++){
    var rt = SHOP.rats[i];
    if (!rt) continue;
    if ((rt.tier || 1) < 4) allMax = false;
  }
  var highest = 1;
  for (var j = 0; j < SHOP.rats.length; j++){
    var r2 = SHOP.rats[j];
    if (r2 && (r2.tier || 1) > highest) highest = r2.tier || 1;
  }
  wantTier = Math.min(4, highest + 1);
  if (wantTier < 2) wantTier = 2;
  var line = lines[Math.floor(Math.random() * lines.length)];
  gearAdd(line, wantTier, 1);
  return (LINE_NAME[line] || line) + (TIER_LABEL[wantTier] || '') + '证';
}



function slotRoll(){
  if (SLOT.rolling) return false;
  if (SHOP.coins < SLOT.price){ sfx('invalid'); return false; }
  SHOP.coins -= SLOT.price;
  SLOT.rolling = true;
  SLOT.t0 = performance.now();
  sfx('tap');
  shopSave();
  return true;
}

function slotResolve(){
  SLOT.rolling = false;
  SLOT.count++;
  var r = Math.random();
  var name = '', delta = 0, shards = 0;

  var forceGear = (SLOT.count % ((SLOT.pityGear) || 10) === 0);   /* 十连保底出证 */
  if (forceGear || r < 0.25){
    name = slotGiveGear();
    if (!name){ shards = 2; name = '碎片 +2'; }
  } else if (r < 0.55){
    shards = 1;
    name = '碎片 +1';
  } else if (r < 0.95){
    delta = 30;
    name = '金币 +30';
  } else {
    delta = 90; shards = 3;
    name = '大奖：+90 金币 +3 碎片';
  }

  if (delta) SHOP.coins += delta;
  if (shards && typeof addShard === 'function') addShard(shards);
  SLOT.last = name;
  SLOT.flash = performance.now() + 900;
  rebuildUnitsIfShop();
  shopSave();
  sfx('pick');
  return name;
}

/* 调试口：直接摇一次并返回结果 */
window.__slot = function(){
  var before = SHOP.coins;
  if (!slotRoll()) return { ok: false, coins: SHOP.coins };
  var name = slotResolve();
  return { ok: true, before: before, after: SHOP.coins, prize: name, shard: SHOP.shard | 0 };
};

/* 商店里换完阵容，不重开战斗，但要保证下一关用新阵容 */
function rebuildUnitsIfShop(){
  buildSquad();
  applyPassives();
}

/* ---------- 10. 商店与封面输入（捕获阶段，先于棋盘） ---------- */
canvas.addEventListener('pointerdown', function(e){
  if (S.phase !== 'shop' && S.phase !== 'title') return;
  if (typeof unlockAudio === 'function') unlockAudio();
  try {
    var rect = canvas.getBoundingClientRect();
    var pt = [e.clientX - rect.left, e.clientY - rect.top - SAFE_TOP];
    /* 工厂地图视口内支持上下拖拽滚动：按下先记录，未拖动则抬起触发点击 */
    if (S.phase === 'shop' && SHOP.page === 'map' && !SHOP.event && !SHOP.codex && !SHOP.comboGuide
        && pt[1] >= 52 && pt[1] <= H - 86){
      MAP.drag = { startY: pt[1], startScroll: MAP.scrollY, moved: false, pt: pt };
      if (e.preventDefault) e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    /* 仓鼠详情「技能」页支持上下拖拽滚动 */
    if (S.phase === 'shop' && SHOP.page === 'rat' && (SHOP.detailTab | 0) === 1
        && (SHOP.detailMaxScroll || 0) > 0
        && pt[1] >= (SHOP._detailVpTop || 200) && pt[1] <= (SHOP._detailVpBot || (H - 108))){
      SHOP._detailDrag = { startY: pt[1], startScroll: SHOP.detailScroll || 0, moved: false, pt: pt };
      if (e.preventDefault) e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (hitShop(pt)){
      if (e.preventDefault) e.preventDefault();
      e.stopImmediatePropagation();
    }
  } catch (err) {}
}, true);

canvas.addEventListener('pointermove', function(e){
  if (SHOP._detailDrag && S.phase === 'shop' && SHOP.page === 'rat'){
    try {
      var rectD = canvas.getBoundingClientRect();
      var pyD = e.clientY - rectD.top - SAFE_TOP;
      var dyD = pyD - SHOP._detailDrag.startY;
      if (Math.abs(dyD) > 6) SHOP._detailDrag.moved = true;
      if (SHOP._detailDrag.moved){
        SHOP.detailScroll = Math.max(0, Math.min(SHOP.detailMaxScroll || 0, SHOP._detailDrag.startScroll - dyD));
      }
    } catch (err) {}
    return;
  }
  if (!MAP.drag || S.phase !== 'shop' || SHOP.page !== 'map') return;
  try {
    var rect = canvas.getBoundingClientRect();
    var py = e.clientY - rect.top - SAFE_TOP;
    var dy = py - MAP.drag.startY;
    if (Math.abs(dy) > 6) MAP.drag.moved = true;
    if (MAP.drag.moved){
      MAP.autoScroll = false;
      MAP.scrollY = Math.max(0, Math.min(MAP.maxScroll, MAP.drag.startScroll - dy));
    }
  } catch (err) {}
}, true);

canvas.addEventListener('pointerup', function(e){
  if (SHOP._detailDrag){
    var dd = SHOP._detailDrag;
    SHOP._detailDrag = null;
    if (!dd.moved && S.phase === 'shop' && SHOP.page === 'rat'){
      try { hitShop(dd.pt); } catch (err) {}
    }
    return;
  }
  if (!MAP.drag) return;
  var d = MAP.drag;
  MAP.drag = null;
  if (!d.moved && S.phase === 'shop' && SHOP.page === 'map'){
    try { hitShop(d.pt); } catch (err) {}
  }
}, true);

canvas.addEventListener('wheel', function(e){
  if (S.phase === 'shop' && SHOP.page === 'rat' && (SHOP.detailTab | 0) === 1 && (SHOP.detailMaxScroll || 0) > 0){
    SHOP.detailScroll = Math.max(0, Math.min(SHOP.detailMaxScroll, (SHOP.detailScroll || 0) + (e.deltaY || 0) * 0.6));
    if (e.preventDefault) e.preventDefault();
    return;
  }
  if (S.phase !== 'shop' || SHOP.page !== 'map' || SHOP.event || SHOP.codex) return;
  MAP.autoScroll = false;
  MAP.scrollY = Math.max(0, Math.min(MAP.maxScroll, MAP.scrollY + (e.deltaY || 0) * 0.6));
  if (e.preventDefault) e.preventDefault();
}, { passive: false });

window.addEventListener('keydown', function(e){
  if (S.phase !== 'shop') return;
  if (e.key === 'Enter' || e.key === ' ') startNextLevel();
  if (e.key === 'r' || e.key === 'R'){
    var rc = (SHOP.refreshUsed | 0) <= 0 ? 15 : 30;
    if (SHOP.refreshLeft > 0 && SHOP.coins >= rc){
      SHOP.coins -= rc; SHOP.refreshLeft--; SHOP.refreshUsed = (SHOP.refreshUsed | 0) + 1;
      rollOffers(); shopSave();
    }
  }
}, false);

/* ---------- 11. 开局 / 顶栏关卡号：与商店状态同步 ---------- */
var _shopStartLevel = startLevel;
startLevel = function(lv){
  // 从失败结算卡上点「重新开工」→ 先带去补给站（花掉攒的钱再打）
  if (S.phase === 'lose'){ openShop(false); return; }
  window.__counters.startLevel++;
  SHOP._settled = false;
  SHOP.lastResult = null;
  SHOP.level = Math.max(1, lv || SHOP.level || 1);
  var res = _shopStartLevel.apply(null, arguments);
  shopSave();
  return res;
};

/* 标题页的队伍预览条：5 只小立绘 + 名字 + 阶数，让玩家一眼看到自己养出来的阵容 */
function drawTeamStrip(){
  var n = squadSlots(), w = 56, gap = 6;
  var totalW = n * w + (n - 1) * gap;
  var x0 = Math.round((W - totalW) / 2), y0 = Math.round(H * 0.485);
  txt('我的队伍 ' + squadOnCount() + '/' + n, W / 2, y0 - 8,
      Math.max(10, Math.round(W * 0.029)), C.muted, 'center');
  for (var i = 0; i < n; i++){
    var idx = SHOP.squad[i];
    var rat = (idx >= 0 && SHOP.rats[idx]) ? SHOP.rats[idx] : null;
    var x = x0 + i * (w + gap);
    rr(x, y0, w, 64, 8);
    ctx.fillStyle = rat ? 'rgba(232,172,80,.09)' : 'rgba(255,255,255,.02)';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = rat ? 'rgba(232,172,80,.42)' : 'rgba(90,80,110,.5)';
    ctx.stroke();
    if (!rat){
      txt('空位', x + w / 2, y0 + 36, 9, '#7d7396', 'center', true);
      continue;
    }
    var stripKey = (rat.line || 'none') + '-' + (rat.tier || 1);
    var stripImg = (typeof artFromMap === 'function') ? artFromMap(unitArtMap(), [stripKey]) : null;
    if (stripImg){
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(stripImg, x + 6, y0 + 2, 28, 28);
      ctx.restore();
    } else {
      drawHamsterArt(x + 8, y0 + 6, 26, { line: rat.line, cls: rat.line, tier: rat.tier, name: ratLabel(rat) });
    }
    drawWeapon(rat.line, rat.tier, x + 34, y0 + 26, 24, 1, 0, false);
    txt(ratLabel(rat), x + w / 2, y0 + 50, 8, C.ink, 'center', true);
    txt((TIER_LABEL[rat.tier || 1] || '工鼠') + ((rat.talents && rat.talents[0]) ? '·' + (TALENT_DEF[rat.talents[0].id] ? TALENT_DEF[rat.talents[0].id].name : '') : ''),
        x + w / 2, y0 + 59, 7, C.muted, 'center');
  }
}
/* 标题页显示最高关 */
/* 调试口：抽卡 / 组装 的分布模拟（不写存档、不动金币） */
/* 调试口：抽一只（不写存档、不动金币），用于校验三档分布与技能携带 */
window.__rollRatDebug = function(){
  var savedPity = SHOP.tier2Pity | 0;
  var r = rollRat();
  SHOP.tier2Pity = savedPity;
  return r;
};

/* 调试口：用当前 rats[0]/rats[1] 炼一次（不扣钱、不写存档），返回结算明细 */
window.__fuseDebug = function(){
  var savedCoins = SHOP.coins, savedShard = SHOP.shard | 0, savedRats = SHOP.rats, savedSquad = SHOP.squad.slice();
  SHOP.coins = 1e9; SHOP.shard = 0;
  var res = fuseRats(0, 1);
  if (!res){ SHOP.coins = savedCoins; SHOP.shard = savedShard; SHOP.rats = savedRats; return null; }
  var out = {
    kept: res.kept.map(function(t){ return { id: t.id, lv: t.lv }; }),
    lostSkills: res.lostSkills.map(function(t){ return { id: t.id, lv: t.lv }; }),
    lostTalents: res.lostTalents.map(function(t){ return { id: t.id, lv: t.lv }; }),
    gotExtra: res.gotExtra
  };
  SHOP.coins = savedCoins; SHOP.shard = savedShard; SHOP.rats = savedRats; SHOP.squad = savedSquad;
  return out;
};

window.__gachaSim = function(n){
  n = Math.max(1, Math.min(50000, n | 0));
  var slotHist = { 1: 0, 2: 0, 3: 0 };
  var gradeHist = { 1: 0, 2: 0, 3: 0 };
  var pityHit = 0;
  var savedPity = SHOP.gachaPity | 0;
  SHOP.gachaPity = 0;
  for (var i = 0; i < n; i++){
    var before = SHOP.gachaPity | 0;
    var r = rollRat();
    var n_slots = (r.talents || []).length;
    slotHist[n_slots] = (slotHist[n_slots] || 0) + 1;
    for (var k = 0; k < r.talents.length; k++) gradeHist[r.talents[k].lv]++;
    if (before + 1 >= (gachaCfg().rat.pityDouble || 20)) pityHit++;
  }
  SHOP.gachaPity = savedPity;
  return { n: n, slots: slotHist, grades: gradeHist, pityHit: pityHit };
};

window.__fuseSim = function(n){
  n = Math.max(1, Math.min(20000, n | 0));
  var extraHist = { 0: 0, 1: 0, 2: 0 };
  var slot1Lost = 0;
  var savedRats = SHOP.rats.slice();
  var savedSel = SHOP.sel;
  var savedCoins = SHOP.coins;
  var savedShard = SHOP.shard | 0;
  SHOP.coins = 1e9;
  SHOP.shard = 0;
  for (var i = 0; i < n; i++){
    SHOP.rats = [
      { line: 'tank', tier: 3, mod: '', talents: [{ id: 'tank', lv: 3 }, { id: 'care', lv: 2 }] },
      { line: 'shot', tier: 3, mod: '', talents: [{ id: 'shot', lv: 2 }, { id: 'hex', lv: 3 }] }
    ];
    SHOP.squad = [0, 1, -1, -1, -1];
    SHOP.sel = 0;
    var res = fuseRats(0, 1);
    if (!res) continue;
    var extras = Math.max(0, (res.kept || []).length - 1);
    extraHist[Math.min(2, extras)]++;
    if (!res.kept || !res.kept[0] || res.kept[0].id !== 'tank') slot1Lost++;
  }
  SHOP.rats = savedRats;
  SHOP.sel = savedSel;
  SHOP.coins = savedCoins;
  SHOP.shard = savedShard;
  return { n: n, extras: extraHist, slot1Lost: slot1Lost };
};

window.__openShop = function(win){
  openShop(win !== false);
  return S.phase;
};

/* 标题页背景：拿 assets/stage_bg.png 当画布底色。
   做法是临时把 C.bg 换成一个 CanvasPattern —— 原版 drawTitle 里那一句
   "ctx.fillStyle = C.bg; fillRect(0,0,W,H)" 就会直接铺出工厂地板，game.orig.js 一行不动。 */
var TITLE_BG = { img: null, pat: null, tried: false };

/* 把工厂地板做成"压暗 + 放大"的贴图块，再当画布底色用：
   直接拿原图铺会重复得很明显，也会抢文字的对比度。 */
function titleBgPattern(){
  if (TITLE_BG.pat) return TITLE_BG.pat;
  if (TITLE_BG.tried) return null;
  TITLE_BG.tried = true;
  try {
    var src = (window.GAME && window.GAME.assets && window.GAME.assets.stage_bg) || null;
    if (!src) return null;
    var img = new Image();
    img.onload = function(){
      try {
        var tile = document.createElement('canvas');
        var tw = Math.round(W * 1.6), th = Math.round(tw * (img.height / img.width));
        tile.width = tw; tile.height = th;
        var tctx = tile.getContext('2d');
        tctx.imageSmoothingEnabled = false;
        tctx.drawImage(img, 0, 0, tw, th);
        /* 压暗两次：一层整体，一层从中间往外的暗角 */
        tctx.fillStyle = 'rgba(18,14,26,.80)';
        tctx.fillRect(0, 0, tw, th);
        var g = tctx.createRadialGradient(tw / 2, th / 2, tw * 0.12, tw / 2, th / 2, tw * 0.75);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, 'rgba(0,0,0,.55)');
        tctx.fillStyle = g;
        tctx.fillRect(0, 0, tw, th);
        TITLE_BG.pat = ctx.createPattern(tile, 'repeat');
      } catch (e) {}
    };
    img.src = src;
    TITLE_BG.img = img;
  } catch (e) {}
  return null;
}

function hasSavedRun(){
  return !!(SHOP.level > 1 || SHOP.best > 1 || SHOP.coins > 0 ||
            (SHOP.rats && SHOP.rats.length > 2) ||
            (SHOP.box && SHOP.box.length > 0) ||
            (SHOP.shard | 0) > 0);
}

function enterPrepFromTitle(){
  SHOP.advance = false;
  SHOP.fromTitle = true;
  SHOP.mainTab = 'team';
  SHOP.page = 'map';
  MAP.selLv = mapUnlockedLv();
  MAP.walkFromLv = 0; MAP.walkToLv = 0; MAP.walk = null; MAP.dust = [];
  SHOP.codex = false;
  SHOP.codexFromTitle = false;
  SHOP.event = null;
  SHOP.refreshLeft = SHOP.refreshLeft || 3;
  if (!SHOP.offers || !SHOP.offers.length) rollOffers();
  SHOP.sel = Math.max(0, Math.min(SHOP.sel | 0, (SHOP.rats || []).length - 1));
  S.phase = 'shop';
  sfx('pick');
}

function resetSaveAndStart(){
  try { localStorage.removeItem(SHOP_KEY); localStorage.removeItem(SHOP_KEY_V1); } catch (e) {}
  SHOP.coins = 0; SHOP.level = 1; SHOP.best = 1;
  SHOP.dailyDate = todayKey(); SHOP.dailyCoins = 0; SHOP.lastResult = null; SHOP._settled = false;
  SHOP.shard = 0; SHOP.gachaPity = 0; SHOP.tier2Pity = 0;
  SHOP.rats = [
    { line: 'tank', tier: 2, mod: '', talents: [{ id: 'tank', lv: 1 }], skills: [] },
    { line: 'shot', tier: 2, mod: '', talents: [{ id: 'shot', lv: 1 }], skills: [] }
  ];
  SHOP.squad = [0, 1, -1, -1, -1];
  SHOP.box = []; SHOP.gears = {}; SHOP.books = {};
  SHOP.nextBuff = null; SHOP.event = null; SHOP.unlockMsg = null; SHOP.comboGuide = false;
  SHOP.seenGearSig = {};
  SHOP.tutDone = { step1: false, step2: false, step3: false, combo: false, gacha: false };
  SHOP.fromTitle = false; SHOP.resetConfirm = false;
  SHOP.sel = 0;
  shopSave();
  sfx('pick');
  newRun(Date.now() & 0x7fffffff);
}

function drawTitleResetModal(){
  HITS = [];
  ctx.save();
  ctx.fillStyle = 'rgba(10,7,18,0.78)';
  ctx.fillRect(0, 0, W, H);
  var mw = Math.min(316, W - 36), mh = 188;
  var mx = Math.round((W - mw) / 2), my = Math.round((H - mh) / 2);
  pxPanel(mx, my, mw, mh, '#241c35', '#ff7a59', 1.8);
  txt('重新开档？', mx + mw / 2, my + 34, 15, '#ffe6a8', 'center', true);
  txt('将清空当前关卡、金币与所有仓鼠，', mx + mw / 2, my + 68, 10.5, '#e4dcf2', 'center', false);
  txt('从第 1 关重新开始冒险。', mx + mw / 2, my + 88, 10.5, '#e4dcf2', 'center', false);

  var gap = 12, bw = Math.floor((mw - 32 - gap) / 2), bh = 40;
  var by = my + mh - bh - 16;
  pxBtn(mx + 16, by, bw, bh, '#392d52', '#1b1429', 'rgba(199,182,255,0.55)', true);
  txt('再想想', mx + 16 + bw / 2, by + 23, 12, '#efeaff', 'center', true);
  shopHit(mx + 16, by, bw, bh, function(){ SHOP.resetConfirm = false; sfx('tap'); });

  pxBtn(mx + 16 + bw + gap, by, bw, bh, '#d95b43', '#7d281a', '#ffad96', true);
  txt('确认重开', mx + 16 + bw + gap + bw / 2, by + 23, 12, '#fff5ee', 'center', true);
  shopHit(mx + 16 + bw + gap, by, bw, bh, function(){ resetSaveAndStart(); });
  ctx.restore();
}

var _shopDrawTitle = drawTitle;
drawTitle = function(){
  HITS = [];
  /* 先把工厂地板铺成底色；没有背景图就照旧用纯色 */
  var _bgSave = C.bg;
  var _pat = titleBgPattern();
  if (_pat) C.bg = _pat;
  _shopDrawTitle.apply(null, arguments);
  C.bg = _bgSave;

  /* 轻暗角：只微压四角，不压暗主插画和按钮 */
  try {
    var g = ctx.createRadialGradient(W / 2, H * 0.38, W * 0.36, W / 2, H * 0.38, W * 1.02);
    g.addColorStop(0, 'rgba(16,12,24,0)');
    g.addColorStop(1, 'rgba(16,12,24,.42)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  } catch (e) {}
  /* 有标题插画时，插画里就是五只仓鼠，不再叠一排队伍卡 */
  var hasTitleArt = (typeof artFromMap === "function") && !!artFromMap(unitArtMap(), ["title-art"]);
  if (!hasTitleArt) drawTeamStrip();

  /* 定制像素街机风封面按钮：暖金光晕 + 多层立体厚边 + 像素四角铆钉 + 顶高光 */
  function drawCoverBtn(x, y, w, h, style){
    var d = 5, rad = 8;
    ctx.save();
    if (style === 'primary'){
      var glow = ctx.createRadialGradient(x + w / 2, y + h / 2, 10, x + w / 2, y + h / 2, w * 0.65);
      glow.addColorStop(0, 'rgba(255,204,84,0.28)');
      glow.addColorStop(1, 'rgba(255,204,84,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(x - 24, y - 16, w + 48, h + 32);
    }
    /* 外阴影 */
    rr(x, y + 3, w, h, rad);
    ctx.fillStyle = 'rgba(8,5,14,0.55)'; ctx.fill();
    /* 立体底厚边 */
    rr(x, y, w, h, rad);
    ctx.fillStyle = style === 'primary' ? '#944e12' : (style === 'danger' ? '#2c1824' : '#191329');
    ctx.fill();
    /* 按钮主体渐变 */
    var bg = ctx.createLinearGradient(0, y, 0, y + h - d);
    if (style === 'primary'){
      bg.addColorStop(0, '#ffe685');
      bg.addColorStop(0.55, '#f2ac3a');
      bg.addColorStop(1, '#d87e1d');
    } else if (style === 'danger'){
      bg.addColorStop(0, '#442838');
      bg.addColorStop(1, '#2d1a26');
    } else {
      bg.addColorStop(0, '#463768');
      bg.addColorStop(1, '#2b2144');
    }
    rr(x, y, w, h - d, rad);
    ctx.fillStyle = bg; ctx.fill();
    /* 顶部像素高光条 */
    ctx.save();
    rr(x + 2, y + 1, w - 4, h - d - 2, rad - 1);
    ctx.clip();
    ctx.fillStyle = style === 'primary' ? 'rgba(255,252,226,0.52)' : 'rgba(218,204,255,0.22)';
    ctx.fillRect(x, y + 1, w, 3);
    ctx.restore();
    /* 像素四角小铆钉 */
    var rvCol = style === 'primary' ? 'rgba(92,44,10,0.42)' : 'rgba(214,198,255,0.30)';
    ctx.fillStyle = rvCol;
    ctx.fillRect(x + 7, y + 7, 3, 3);
    ctx.fillRect(x + w - 10, y + 7, 3, 3);
    ctx.fillRect(x + 7, y + h - d - 10, 3, 3);
    ctx.fillRect(x + w - 10, y + h - d - 10, 3, 3);
    /* 外描边 */
    rr(x, y, w, h, rad);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = style === 'primary' ? '#33190c' : (style === 'danger' ? 'rgba(255,146,126,0.48)' : 'rgba(199,182,255,0.52)');
    ctx.stroke();
    ctx.restore();
  }

  function coverBtnTxt(str, x, y, w, h, size, color){
    var d = 5;
    var fam = (typeof PIXEL_FONT_OK !== 'undefined' && PIXEL_FONT_OK && typeof PIXEL_FAMILY !== 'undefined')
      ? (PIXEL_FAMILY + ',-apple-system,"PingFang SC","Microsoft YaHei",sans-serif')
      : '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.save();
    ctx.font = '700 ' + Math.round(size) + 'px ' + fam;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(str, Math.round(x + w / 2), Math.round(y + (h - d) / 2 + 1));
    ctx.restore();
  }

  /* 合规文本专用清晰无衬线字体（避免像素字集缺字导致《健康游戏忠告》或「适龄提示」混排模糊） */
  function sysTxt(str, x, y, size, color, align, bold){
    ctx.save();
    ctx.font = (bold ? '700 ' : '500 ') + size + 'px -apple-system,"PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(str, Math.round(x), Math.round(y));
    ctx.restore();
  }

  var saved = hasSavedRun();
  var bw = Math.min(268, Math.round(W * 0.69));
  var bh = H < 700 ? 48 : 52;
  var bx = Math.round((W - bw) / 2);
  var by = Math.round(H * (H < 700 ? 0.62 : 0.635));

  /* 主按钮：有存档 → 「继续闯关 · 第X关」（先进入备战页）；无存档 → 「开始游戏」（直接进第1关） */
  drawCoverBtn(bx, by, bw, bh, 'primary');
  if (saved){
    coverBtnTxt('继续闯关 · 第 ' + (SHOP.level || 1) + ' 关', bx, by, bw, bh, 16, '#2b1508');
    shopHit(bx, by, bw, bh, function(){ enterPrepFromTitle(); });
  } else {
    coverBtnTxt('开 始 游 戏', bx, by, bw, bh, 18, '#2b1508');
    shopHit(bx, by, bw, bh, function(){ sfx('pick'); newRun(Date.now() & 0x7fffffff); });
  }

  /* 次级功能按钮行（与主按钮等宽齐边） */
  var sy = by + bh + 10, sh = H < 700 ? 38 : 40;
  if (saved){
    var gap = 10, sw = Math.floor((bw - gap) / 2);
    /* 左：仓鼠图鉴 */
    drawCoverBtn(bx, sy, sw, sh, 'secondary');
    coverBtnTxt('仓鼠图鉴', bx, sy, sw, sh, 13, '#f3ecff');
    shopHit(bx, sy, sw, sh, function(){
      SHOP.codex = true; SHOP.codexPage = 0; SHOP.codexFromTitle = true;
      S.phase = 'shop'; sfx('tap');
    });
    /* 右：重新开档（带二次确认） */
    var rx = bx + sw + gap;
    drawCoverBtn(rx, sy, sw, sh, 'danger');
    coverBtnTxt('重新开档', rx, sy, sw, sh, 13, '#ffd2c9');
    shopHit(rx, sy, sw, sh, function(){ SHOP.resetConfirm = true; sfx('tap'); });
  } else {
    /* 无存档时等宽居中「仓鼠图鉴」，与上方主按钮左右齐边 */
    drawCoverBtn(bx, sy, bw, sh, 'secondary');
    coverBtnTxt('仓 鼠 图 鉴', bx, sy, bw, sh, 14, '#f3ecff');
    shopHit(bx, sy, bw, sh, function(){
      SHOP.codex = true; SHOP.codexPage = 0; SHOP.codexFromTitle = true;
      S.phase = 'shop'; sfx('tap');
    });
  }

  /* 第三行：三等分齐边功能栏（游戏圈 / 分享好友 / 玩法说明），与主按钮完全左右对齐 */
  var uy = sy + sh + 10, uh = H < 700 ? 34 : 36, uGap = 8;
  var uw = Math.floor((bw - uGap * 2) / 3);
  var uItems = [
    {
      key: 'club', label: '游戏圈', accent: '#ffd166',
      onClick: function(){
        sfx('tap');
        if (typeof window !== 'undefined' && window.GAME && typeof window.GAME.openGameClub === 'function'){
          window.GAME.openGameClub();
        } else {
          floatText('请在微信小游戏内打开游戏圈', W / 2, Math.round(H * 0.52), '#ffe699', true);
        }
      }
    },
    {
      key: 'share', label: '分享好友', accent: '#7ce6a5',
      onClick: function(){
        sfx('tap');
        if (typeof window !== 'undefined' && window.GAME && typeof window.GAME.shareGame === 'function'){
          window.GAME.shareGame();
        } else {
          floatText('请在微信内点击转发给好友', W / 2, Math.round(H * 0.52), '#9bf0ba', true);
        }
      }
    },
    {
      key: 'help', label: '玩法说明', accent: '#9cc7ff',
      onClick: function(){
        sfx('tap');
        SHOP.helpModal = true;
      }
    }
  ];
  for (var ui = 0; ui < uItems.length; ui++){
    var item = uItems[ui];
    var ux = bx + ui * (uw + uGap);
    var curW = (ui === 2) ? (bx + bw - ux) : uw;
    ctx.save();
    /* 16-bit 精致暗紫卡片底 + 底部立体阴影 + 顶边柔光 */
    rr(ux, uy + 2, curW, uh, 8);
    ctx.fillStyle = 'rgba(10,7,18,0.65)'; ctx.fill();
    rr(ux, uy, curW, uh, 8);
    var ug = ctx.createLinearGradient(0, uy, 0, uy + uh);
    ug.addColorStop(0, '#362952');
    ug.addColorStop(1, '#251c3a');
    ctx.fillStyle = ug; ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(235,224,255,0.22)';
    ctx.stroke();
    /* 左侧精致像素小图标 */
    var ix = ux + 10, iy = uy + Math.round(uh / 2);
    ctx.fillStyle = item.accent;
    if (item.key === 'club'){
      /* 聊天气泡 */
      rr(ix, iy - 6, 12, 9, 2.5); ctx.fill();
      ctx.fillRect(ix + 2, iy + 3, 3, 2);
      ctx.fillStyle = '#251c3a';
      ctx.fillRect(ix + 2.5, iy - 2.5, 2, 2);
      ctx.fillRect(ix + 5.5, iy - 2.5, 2, 2);
      ctx.fillRect(ix + 8.5, iy - 2.5, 2, 2);
    } else if (item.key === 'share'){
      /* 转发箭头 */
      ctx.fillRect(ix + 1, iy + 1, 9, 2);
      ctx.fillRect(ix + 1, iy - 1, 2, 4);
      ctx.fillRect(ix + 8, iy - 1, 2, 4);
      ctx.fillRect(ix + 5, iy - 6, 2, 7);
      ctx.fillRect(ix + 3, iy - 4, 6, 2);
    } else {
      /* 玩法书本 */
      rr(ix + 1, iy - 6, 10, 12, 2); ctx.fill();
      ctx.fillStyle = '#251c3a';
      ctx.fillRect(ix + 3, iy - 3, 6, 1.5);
      ctx.fillRect(ix + 3, iy, 6, 1.5);
      ctx.fillRect(ix + 3, iy + 3, 4, 1.5);
    }
    sysTxt(item.label, ux + Math.round(curW / 2) + 8, uy + Math.round(uh / 2) + 4, 11, '#f3ecff', 'center', true);
    ctx.restore();
    shopHit(ux, uy, curW, uh, item.onClick);
  }

  /* 微信合规：1:1 复刻国家音数协官方《网络游戏适龄提示》8+ 标准标识
   * 白底圆角卡片 + 黑色细边框；内嵌绿色块(#62b935)含白色大号「8+」与下方白色衬线体「CADPA」；
   * 底部白底仅含一行黑色粗体「适龄提示」。 */
  function drawCadpa8Badge(bx0, by0, bw0, bh0){
    var rad = Math.max(4, Math.round(bw0 * 0.11));
    var padX = Math.max(2.5, bw0 * 0.085);
    var padTop = Math.max(2.5, bh0 * 0.065);
    var boxW = bw0 - padX * 2;
    var boxH = bh0 * 0.715;
    var inRad = Math.max(3, Math.round(bw0 * 0.09));
    ctx.save();
    /* 外层纯白圆角卡片 + 黑色细边框 */
    rr(bx0, by0, bw0, bh0, rad);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.lineWidth = Math.max(1.2, bw0 * 0.028);
    ctx.strokeStyle = '#111111'; ctx.stroke();

    /* 内嵌官方标准绿色块（上圆角，下微圆角） */
    var gx = bx0 + padX, gy = by0 + padTop;
    ctx.beginPath();
    ctx.moveTo(gx + inRad, gy);
    ctx.lineTo(gx + boxW - inRad, gy);
    ctx.quadraticCurveTo(gx + boxW, gy, gx + boxW, gy + inRad);
    ctx.lineTo(gx + boxW, gy + boxH - 1.5);
    ctx.quadraticCurveTo(gx + boxW, gy + boxH, gx + boxW - 1.5, gy + boxH);
    ctx.lineTo(gx + 1.5, gy + boxH);
    ctx.quadraticCurveTo(gx, gy + boxH, gx, gy + boxH - 1.5);
    ctx.lineTo(gx, gy + inRad);
    ctx.quadraticCurveTo(gx, gy, gx + inRad, gy);
    ctx.closePath();
    ctx.fillStyle = '#62b935'; ctx.fill();

    /* 绿块内：白色大号「8+」 */
    var cx = bx0 + bw0 / 2;
    sysTxt('8', cx - bw0 * 0.13, gy + boxH * 0.59, bw0 * 0.50, '#ffffff', 'center', true);
    sysTxt('+', cx + bw0 * 0.21, gy + boxH * 0.54, bw0 * 0.34, '#ffffff', 'center', true);

    /* 绿块底部：白色衬线体「CADPA」 */
    ctx.save();
    ctx.font = '700 ' + (bw0 * 0.205).toFixed(2) + 'px Georgia,"Times New Roman",serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('CADPA', Math.round(cx), Math.round(gy + boxH * 0.90));
    ctx.restore();

    /* 底部白底：黑色粗体「适龄提示」 */
    var botTop = gy + boxH;
    var botH = bh0 - padTop - boxH;
    sysTxt('适龄提示', cx, botTop + botH * 0.72, bw0 * 0.20, '#111111', 'center', true);
    ctx.restore();
  }

  /* 左上角保持纯净：只放官方 CADPA 8+ 适龄提示标识（避免旁侧拥挤影响备案美观） */
  var ageX = 14, ageY = 14, ageW = 48, ageH = 61;
  drawCadpa8Badge(ageX, ageY, ageW, ageH);
  shopHit(ageX, ageY, ageW, ageH, function(){
    sfx('tap');
    SHOP.ageModal = true;
  });

  if (HIT.mute){
    shopHit(HIT.mute[0], HIT.mute[1], HIT.mute[2], HIT.mute[3], function(){
      if (typeof toggleAudioMute === 'function') toggleAudioMute();
    });
  }

  /* 底部简洁存档提示（有存档时展示最高关与金币） */
  if (saved){
    txt('最高第 ' + SHOP.best + ' 关  ·  金币 ' + SHOP.coins, W / 2, uy + uh + 18, 11, '#bfb5d6', 'center', true);
  }

  /* 微信提审必备：《健康游戏忠告》（高清无衬线字体 + 暗底衬托，确保标题与全部 32 字清晰完整） */
  var advBoxW = Math.min(356, W - 20), advBoxH = 46;
  var advBoxX = Math.round((W - advBoxW) / 2), advBoxY = H - advBoxH - 8;
  ctx.save();
  rr(advBoxX, advBoxY, advBoxW, advBoxH, 7);
  ctx.fillStyle = 'rgba(12,8,22,0.72)';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(216,204,242,0.16)';
  ctx.stroke();
  var advFs = Math.max(9.5, Math.min(10.5, Math.floor(advBoxW / 32)));
  sysTxt('健康游戏忠告', W / 2, advBoxY + 13.5, advFs, '#ffd98a', 'center', true);
  sysTxt('抵制不良游戏，拒绝盗版游戏。注意自我保护，谨防受骗上当。', W / 2, advBoxY + 27, advFs, 'rgba(240,234,252,0.92)', 'center', false);
  sysTxt('适度游戏益脑，沉迷游戏伤身。合理安排时间，享受健康生活。', W / 2, advBoxY + 40, advFs, 'rgba(240,234,252,0.92)', 'center', false);
  ctx.restore();

  if (window.BUILD_TAG){
    var tagY = HIT.mute ? (HIT.mute[1] + HIT.mute[3] + 14) : 58;
    txt(window.BUILD_TAG, W - 14, tagY, Math.max(8.5, Math.round(W * 0.022)), '#7d7396', 'right');
  }
  if (SHOP.ageModal){
    /* 完整《CADPA 8+ 适龄提示说明》弹窗（点击左上角 8+ 图标弹出，方便备案截图与玩家查阅） */
    HITS = [];
    ctx.save();
    ctx.fillStyle = 'rgba(10,7,18,0.82)';
    ctx.fillRect(0, 0, W, H);
    var mw = Math.min(332, W - 28), mh = 376;
    var mx = Math.round((W - mw) / 2), my = Math.round((H - mh) / 2);
    rr(mx, my, mw, mh, 12);
    ctx.fillStyle = '#1d162c'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#00a650'; ctx.stroke();

    /* 顶部使用官方标准 T/CADPA 1-2021 8+ 徽标 + 标题 */
    drawCadpa8Badge(mx + 16, my + 14, 44, 56);
    sysTxt('适龄提示说明', mx + 72, my + 38, 16, '#ffffff', 'left', true);
    sysTxt('CADPA 网络游戏适龄提示 · 8+', mx + 72, my + 58, 11.5, '#7de0a8', 'left', false);

    ctx.beginPath();
    ctx.moveTo(mx + 16, my + 78);
    ctx.lineTo(mx + mw - 16, my + 78);
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    var lines = [
      '1. 本游戏《仓鼠零食工厂》是一款三消策略守卫类',
      '   休闲单机小游戏，适用于年满 8 周岁及以上的用户，',
      '   建议未成年人在家长监护下使用游戏产品。',
      '2. 本游戏采用卡通像素美术风格，以仓鼠小队守护',
      '   零食工厂为主题，不含暴力、恐怖、低俗及不良',
      '   引导内容。',
      '3. 本游戏为纯单机本地存档玩法，无联网社交、无',
      '   公屏聊天、无任何现金充值与付费抽奖功能，并',
      '   内置每日关卡金币获取上限。',
      '4. 游戏有助于锻炼观察力与策略规划能力，请注意',
      '   合理安排时间，适度游戏，避免沉迷。'
    ];
    var ly = my + 98;
    for (var li = 0; li < lines.length; li++){
      sysTxt(lines[li], mx + 16, ly, 11.5, '#e8e1f5', 'left', false);
      ly += 19.5;
    }

    var cbw = 136, cbh = 38;
    var cbx = Math.round(W / 2 - cbw / 2), cby = my + mh - cbh - 16;
    rr(cbx, cby, cbw, cbh, 9);
    ctx.fillStyle = '#00a650'; ctx.fill();
    sysTxt('我知道了', cbx + cbw / 2, cby + 24, 13.5, '#ffffff', 'center', true);
    ctx.restore();
    shopHit(cbx, cby, cbw, cbh, function(){ SHOP.ageModal = false; sfx('tap'); });
  } else if (SHOP.helpModal){
    /* 首页「玩法说明」简洁指南弹窗 */
    HITS = [];
    ctx.save();
    ctx.fillStyle = 'rgba(10,7,18,0.82)';
    ctx.fillRect(0, 0, W, H);
    var hmw = Math.min(332, W - 28), hmh = 352;
    var hmx = Math.round((W - hmw) / 2), hmy = Math.round((H - hmh) / 2);
    rr(hmx, hmy, hmw, hmh, 12);
    ctx.fillStyle = '#1d162c'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#ffd166'; ctx.stroke();

    sysTxt('玩法说明 · 仓鼠零食工厂', W / 2, hmy + 34, 15.5, '#ffe599', 'center', true);
    ctx.beginPath();
    ctx.moveTo(hmx + 18, hmy + 48);
    ctx.lineTo(hmx + hmw - 18, hmy + 48);
    ctx.strokeStyle = 'rgba(255,209,102,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    var hLines = [
      { t: '1. 列位直连供能', c: '#ffd166', b: true },
      { t: '   滑动相邻零食凑齐三消，消哪一列就优先喂给正上方的仓鼠。', c: '#e8e1f5', b: false },
      { t: '2. 三种零食各显神通', c: '#7ce6a5', b: true },
      { t: '   花生 → 技能充能 ｜ 饼干 → 个人护盾 ｜ 瓜子 → 攻击 +25%', c: '#e8e1f5', b: false },
      { t: '3. 连消合击 & 爆产大招', c: '#9cc7ff', b: true },
      { t: '   连续消除拉高倍率，多只仓鼠满能可触发炫酷合击必杀！', c: '#e8e1f5', b: false },
      { t: '4. 战后养成 · 零氪全收集', c: '#ffb3c6', b: true },
      { t: '   闯关赚金币，在工厂大本营抽卡、转职、组装继承技能。', c: '#e8e1f5', b: false }
    ];
    var hly = hmy + 74;
    for (var hi = 0; hi < hLines.length; hi++){
      sysTxt(hLines[hi].t, hmx + 16, hly, hLines[hi].b ? 12.5 : 11, hLines[hi].c, 'left', hLines[hi].b);
      hly += hLines[hi].b ? 20 : 28;
    }

    var hbw = 136, hbh = 38;
    var hbx = Math.round(W / 2 - hbw / 2), hby = hmy + hmh - hbh - 16;
    rr(hbx, hby, hbw, hbh, 9);
    ctx.fillStyle = '#f2b144'; ctx.fill();
    sysTxt('开始守卫！', hbx + hbw / 2, hby + 24, 13.5, '#2b1508', 'center', true);
    ctx.restore();
    shopHit(hbx, hby, hbw, hbh, function(){ SHOP.helpModal = false; sfx('tap'); });
  } else if (SHOP.resetConfirm){
    drawTitleResetModal();
  }
};

/* 调参/测试口 */
window.__shop = function(){ return SHOP; };
window.__shopOpen = openShop;
window.__shopNext = startNextLevel;
window.__shopBuy = buyOffer;
window.__shopHits = function(){ return { hit: HIT, shop: HITS }; };
window.__rollInfo = function(){
  return { level: SHOP.level, sel: SHOP.sel, lines: unlockedLines(SHOP.level || 1), tier3: allowTier3(SHOP.level || 1) };
};
/* 测试口：直接摇一次货架（不受 phase 幂等限制），返回这次出的证 */
window.__shopRoll = function(){
  rollOffers();
  var o = SHOP.offers[0];
  return { line: o.line, tier: o.tier, mod: SHOP.offers[1].mod, price: o.price };
};

})();
