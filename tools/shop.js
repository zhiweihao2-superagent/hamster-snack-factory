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
