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
  blast: { name: '引信鼠', hp: 60,  charge: 4, atk: 12, blast: 1, cls: 'blade', tier: 2, range: 'melee' },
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
    mod: { hpMul: 1.25, atkMul: 1.12, cold: true, note: '冰淇淋冷柜：敌人裹着脆冰更耐打' },
    waves: [
      [{ type: 'crate' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'crate' }, { type: 'crate' }, { type: 'thief' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  { name: '甜筒保卫战', chapter: '冰淇淋冷柜', onField: 4, tools: [1,1,1], enemyTier: 3,
    brief: '冷柜激战：引信与胶水双压',
    mod: { hpMul: 1.32, atkMul: 1.20, cold: true, note: '引信与胶水齐上阵' },
    waves: [
      [{ type: 'blast' }, { type: 'glue' }, { type: 'crate' }, { type: 'shell' }],
      [{ type: 'thief' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'crate' }, { type: 'blast' }, { type: 'blast' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }]
    ] },
  { name: '雪糕大巡检', chapter: '冰淇淋冷柜', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '冷柜首领：双质检机镇守',
    mod: { hpMul: 1.40, atkMul: 1.25, cold: true, note: '双质检机高压验收' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第4章 · 草莓奶油工坊（10~12关） */
  { name: '奶油裱花台', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '草莓工坊：高频鼠潮来袭',
    mod: { hpMul: 1.48, atkMul: 1.30, chargeMul: 0.86, hq: true, note: '敌方出手大幅加快' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'glue' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }]
    ] },
  { name: '甜甜圈夜班', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 3,
    brief: '停电夜班：大招停用，靠合击破局',
    mod: { hpMul: 1.54, atkMul: 1.34, noUlt: true, hq: true, note: '大招停用，多打连消合击！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'shell' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'thief' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '草莓大蛋糕', chapter: '草莓奶油工坊', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '章节 Boss：满编质检机军团',
    mod: { hpMul: 1.65, atkMul: 1.42, hq: true, note: '守卫巨型草莓蛋糕！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'blast' }]
    ] },
  /* 第5章 · 焦糖布丁厨房（13~15关） */
  { name: '焦糖传送带', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '甜点传送带每6.2秒右移1格 · 敌攻加快',
    mod: { gimmick: 'conveyor', conveyorMs: 6200, chargeMul: 0.85, hpMul: 1.72, atkMul: 1.48, note: '焦糖传送带：底行每6.2秒右移1格！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }]
    ] },
  { name: '华夫饼特供', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '消除红饼干狂涨技力护盾 · 引信高频来袭',
    mod: { gimmick: 'gold_cookie', hpMul: 1.80, atkMul: 1.54, note: '焦糖金饼干：消饼干额外+18技力与1.5倍护盾！' },
    waves: [
      [{ type: 'blast' }, { type: 'crate' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '布丁总主厨', chapter: '焦糖布丁厨房', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '厨房首领：双质检机配引信重兵镇守',
    mod: { hpMul: 1.90, atkMul: 1.60, hq: true, note: '焦糖甜锅沸腾，优先集火拆弹！' },
    waves: [
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'thief' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第6章 · 抹茶甜品茶室（16~18关） */
  { name: '马卡龙茶会', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '茶室鼠海来袭 · 击杀溅射邻敌并爆金币',
    mod: { gimmick: 'swarm', hpMul: 1.35, atkMul: 1.58, note: '茶室鼠海：敌群密集，击杀溅射邻敌！' },
    waves: [
      [{ type: 'crate' }, { type: 'crate' }, { type: 'shell' }, { type: 'thief' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'crate' }, { type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }]
    ] },
  { name: '抹茶奶油卷', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 4,
    brief: '胶水与抛壳联防 · 敌方出手大幅加快',
    mod: { hpMul: 1.98, atkMul: 1.64, chargeMul: 0.84, cold: true, note: '抹茶霜雾：敌方厚甲且出手加快！' },
    waves: [
      [{ type: 'glue' }, { type: 'shell' }, { type: 'crate' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'glue' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'blast' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'glue' }, { type: 'blast' }]
    ] },
  { name: '茶室大管家', chapter: '抹茶甜品茶室', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '每7.5秒锁定聚光列双倍产出 · 决战管家',
    mod: { gimmick: 'spotlight', spotlightMs: 7500, hpMul: 2.10, atkMul: 1.70, note: '茶室聚光灯：追着亮光列消除产出×2！' },
    waves: [
      [{ type: 'crate' }, { type: 'glue' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'glue' }, { type: 'blast' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  /* 第7章 · 蓝莓星光糖果屋（19~21关） */
  { name: '星光棒棒糖', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '星光每7秒锁定1列双倍产出 · 高速敌潮',
    mod: { gimmick: 'spotlight', spotlightMs: 7000, chargeMul: 0.84, hpMul: 2.22, atkMul: 1.76, note: '糖果星光列：亮光列产出翻倍！' },
    waves: [
      [{ type: 'shell' }, { type: 'blast' }, { type: 'crate' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }],
      [{ type: 'shell' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }]
    ] },
  { name: '棉花糖夜空', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '大招停用 · 合击伤害×1.35且QTE+1.5秒',
    mod: { gimmick: 'blackout', noUlt: true, hpMul: 2.34, atkMul: 1.82, hq: true, note: '星光夜幕：大招停用，靠合击破防！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }, { type: 'shell' }]
    ] },
  { name: '糖果罐之王', chapter: '蓝莓星光糖果屋', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '糖果首领：星光质检军团高频压制',
    mod: { hpMul: 2.48, atkMul: 1.88, chargeMul: 0.82, hq: true, note: '糖果屋高频攻势，善用集火与合击！' },
    waves: [
      [{ type: 'shell' }, { type: 'blast' }, { type: 'glue' }, { type: 'crate' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'glue' }]
    ] },
  /* 第8章 · 蜂蜜芝士城堡（22~24关） */
  { name: '蜂蜜城门', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '蜂蜜传送带每5.8秒右移1格 · 精锐拦截',
    mod: { gimmick: 'conveyor', conveyorMs: 5800, hpMul: 2.62, atkMul: 1.94, note: '蜂蜜传送带急加速，稳住阵线！' },
    waves: [
      [{ type: 'crate' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'crate' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }]
    ] },
  { name: '芝士皇家卫队', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '黄金饼干充能狂飙 · 敌方高速双引信压境',
    mod: { gimmick: 'gold_cookie', chargeMul: 0.80, hpMul: 2.78, atkMul: 2.02, hq: true, note: '黄金饼干狂涨技力，速杀双引信！' },
    waves: [
      [{ type: 'blast' }, { type: 'blast' }, { type: 'shell' }, { type: 'glue' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'shell' }, { type: 'blast' }, { type: 'thief' }],
      [{ type: 'boss' }, { type: 'boss' }, { type: 'blast' }, { type: 'blast' }, { type: 'glue' }]
    ] },
  { name: '芝士城堡总验收', chapter: '蜂蜜芝士城堡', onField: 5, tools: [1,1,1], enemyTier: 5,
    brief: '最终决战：三质检机皇家卫队镇守城堡',
    mod: { hpMul: 2.95, atkMul: 2.12, hq: true, note: '蜂蜜芝士城堡终极之战，全厂总动员！' },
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
    mod: { gimmick: 'conveyor', conveyorMs: 7000, chargeMul: 0.84, hpMul: 0.95, atkMul: 1, note: '急速传送带：底行零食每 7 秒右移 1 格！' } },
  { chapter: '饼干烘焙坊', name: '金饼干特供', brief: '消除饼干额外+18技力与1.5倍护盾',
    mod: { gimmick: 'gold_cookie', hpMul: 1.0, atkMul: 1.0, note: '金饼干特供：红饼干泛金光，消除狂涨技力与护盾！' } },
  { chapter: '坚果打包屋', name: '鼠海狂潮', brief: '敌血0.65× · 击杀溅射邻敌并爆+2金币',
    mod: { gimmick: 'swarm', hpMul: 0.65, atkMul: 0.90, note: '鼠海狂潮：敌群脆皮，击杀引发溅射并爆金币！' } },
  { chapter: '坚果打包屋', name: '礼盒聚光灯', brief: '每8秒锁定1列聚光 · 该列消除产出×2',
    mod: { gimmick: 'spotlight', spotlightMs: 8000, hpMul: 1.22, atkMul: 1.12, note: '礼盒聚光灯：追着亮光列消除，产出翻倍！' } },
  { chapter: '坚果打包屋', name: '断电夜班', brief: '大招停用 · 合击伤害×1.35且QTE+1.5秒',
    mod: { gimmick: 'blackout', noUlt: true, hpMul: 1.0, atkMul: 1.22, note: '断电夜班：大招停用，备用电大幅强化合击！' } }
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

/* 天赋追赶（P4c）：按全队最多天赋条数给敌人一个连续倍率 ——
   0 条时敌人弱一点（0.85），1 条持平，2 条 ×1.15，3 条 ×1.32。不整阶跳，避免超调。 */
function talentCatchUpScale(){
  var cfg = (RULES.rpg && RULES.rpg.catchUp) || {};
  var table = cfg.talentScale;
  if (!table) return 1;
  var maxTal = 0;
  for (var i = 0; i < R.units.length; i++){
    var u = R.units[i];
    if (!u || !u.alive || !u.talents) continue;
    if (u.talents.length > maxTal) maxTal = u.talents.length;
  }
  var v = table[String(Math.min(4, maxTal))];
  return (typeof v === 'number' && v > 0) ? v : 1;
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
      desc: '消除 4 颗' + wName + ' → 全队回血+技力+15金币',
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
        desc: '10秒内击杀爆 +35 金币 + 全队厚盾！',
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
    if (typeof SHOP !== 'undefined' && SHOP){ SHOP.coins = (SHOP.coins | 0) + 15; if (typeof shopSave === 'function') shopSave(); }
    R.comboBanner = { text: '加急单达成!', sub: '全队回血+40技 · 金币 +15', color: '#ffd466', t0: now, dur: 1200 };
    pushLog('加急单达成！全队回复并获得 15 金币');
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
    if (typeof SHOP !== 'undefined' && SHOP){ SHOP.coins = (SHOP.coins | 0) + 35; if (typeof shopSave === 'function') shopSave(); }
    R.comboBanner = { text: '击杀金鼠快递!', sub: '赏金 +35 金币 · 全队 +22 护盾', color: '#ffe680', t0: now, dur: 1300 };
    pushLog('击杀金鼠快递！获得 35 金币与全队护盾');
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
    title: '引信鼠 · 集火拆弹',
    line1: '点击上方【引信鼠】锁定全队集火',
    line2: '倒计时归零前击杀拆弹，再点可取消'
  },
  elite: {
    col: '#ffd166',
    title: '精英怪 · 全队集火',
    line1: '点击上方【精英怪】锁定全队集火',
    line2: '优先点杀高威胁目标，再点可取消'
  },
  boss: {
    col: '#ff5d6c',
    title: 'BOSS · 锁定集火',
    line1: '点击上方【BOSS】锁定全队集火',
    line2: '可随时点其他敌人切换，再点可取消'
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
  var dmg = Math.round(f.hpMax * 0.42);
  var cx = unitX(f), cy = unitY(f);
  for (var u = 0; u < R.units.length; u++){
    var a = R.units[u];
    if (!a || !a.alive) continue;
    var d = Math.sqrt(Math.pow(unitX(a) - cx, 2) + Math.pow(unitY(a) - cy, 2));
    if (d > 155) continue;
    applyUnitDamage(a, d < 95 ? dmg : Math.round(dmg * 0.55), false, 'phys');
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

/* 引信鼠：入场即点亮头顶 8.0 秒倒计时，时间一到没打死就原地自爆 */
function blastTick(now, dtMs){
  var stepMs = (typeof dtMs === 'number' && dtMs > 0) ? dtMs : 16;
  for (var i = 0; i < R.enemies.length; i++){
    var f = R.enemies[i];
    if (!f || !f.alive || f.type !== 'blast') continue;
    if (f.fuseLeftMs === undefined){
      f.fuseTotal = 8000;
      f.fuseLeftMs = 8000;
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
  skillTick(dtMs, performance.now());
  if (S.phase !== 'play') return;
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

/* 接管渲染帧：dt 由时间戳差算，避免切后台回来一次性补一堆伤害 */
var _rpgFrame = frame;
var _rpgLastTs = 0;
frame = function(ts){
  var now = (ts === undefined || ts === null) ? performance.now() : ts;
  var scale = CFG.timeScale || 1;
  /* 合击手势划轨期间进入 25% 子弹时间慢动作，给玩家从容划轨的仪式感 */
  if (S.phase === 'play' && R.comboQte && now < R.comboQte.t0 + R.comboQte.dur){
    scale *= 0.25;
  }
  var dt = _rpgLastTs ? Math.min(120, now - _rpgLastTs) : 16;
  _rpgLastTs = now;
  _rpgFrame(ts);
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
  { type: 'col', name: '定向喂鼠', from: '列位直连', col: '#ffd166',
    desc: '消哪一列，就喂正上方那只仓鼠！',
    hint: '空位消除会自动分给全队' },
  { type: 0, name: '技能充能', from: '花生', col: '#ffd98a',
    desc: '消花生充能技能，攒满自动放大招！',
    hint: '棋盘亮起的就是花生' },
  { type: 1, name: '个人护盾', from: '饼干', col: '#9fc6ff',
    desc: '消饼干套护盾抗伤，溢出分给队友。',
    hint: '棋盘亮起的就是饼干' },
  { type: 2, name: '攻击加成', from: '瓜子', col: '#79c98a',
    desc: '消瓜子攻击 +25%，爆发输出！',
    hint: '棋盘亮起的就是瓜子' },
  { type: 'combo', name: '职业合击', from: '2连消', col: '#ffbe55',
    desc: '触发连消后，按轨道一笔划出合击！',
    hint: '不同职业搭配触发专属合击' }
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
  var y = L.boardY + 18, h = 138;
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
  txt('⚡ 全厂爆产就绪！', x + w / 2, y + 32, titleFs, '#ffd466', 'center', true);
  txt('三消累计充能满 100% 即可释放全屏大招', x + w / 2, y + 64, bodyFs, '#f5f0ff', 'center', false);
  txt('对全场敌人造成高额穿透重击，关键时刻翻盘！', x + w / 2, y + 88, bodyFs, '#f5f0ff', 'center', false);
  txt('点击「爆产」按钮立即释放（点别处跳过）', x + w / 2, y + 120, hintFs, '#ffe49e', 'center', true);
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
  var total = Math.max(1000, fuseTotal || 8000);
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
      R.paused = false; R.comboQte = null; R.focusTut = null;
      if (typeof SHOP !== 'undefined' && SHOP){
        SHOP.advance = false; SHOP.fromTitle = false; SHOP.page = 'map'; SHOP.event = null;
      }
      if (typeof MAP !== 'undefined' && MAP){
        MAP.selLv = S.level || 1; MAP.walk = null; MAP.walkFromLv = 0; MAP.walkToLv = 0; MAP.autoScroll = true;
      }
      S.phase = 'shop';
      sfx('tap');
    } },
    { label: '返回首页', bg: '#2c2440', bd: 'rgba(180,170,206,.42)', col: '#cfc6e6', fn: function(){ R.paused = false; S.phase = 'title'; sfx('tap'); } }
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
    SHOP.level = Math.max(1, level) - 1;
    window.__shopNext();                                // startNextLevel()：+1 后 startLevel(真关卡)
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

