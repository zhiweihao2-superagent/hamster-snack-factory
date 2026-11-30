# 美术待办清单（交给其他 agent 生产）

> 生成时间：2026-11-30 · 项目：`hamster-snack-factory`（微信小游戏 / 网页版同源）

## 一、总览

| 分组 | 应有 | 已完成 | 缺 |
|---|---|---|---|
| 我方仓鼠贴图（ally） | 16 | **16** | 0 |
| 敌方老鼠贴图（foe） | 20 | **20** | 0 |
| 图标（icon） | 23 | **23** | 0 |
| **场景（scene）** | 3 | **0** | **3** |
| 技能图标（skill-\*） | 11 | **11** | 0 |
| 转职证（cert-\*） | 4 | **4** | 0 |
| 头像（head-\*） | 13 | **13** | 0 |
| 多帧动画（art/frames） | 12 组 | **12 组** | 0 |
| 战斗特效（art/fx） | 9 张图集 | **9** | 0 |

**结论：只差 3 张场景图**，另外有 4 类"锦上添花"的建议项（见第四节）。

清单源头是 `art/tasks.json`（62 条任务，含英文 prompt 原稿），已完成 59 条。

---

## 二、必须做的 3 张场景图

全部要求：**PNG、透明底（有内容的区域才不透明）、无抗锯齿、限定 16 色、无文字、无水印、不加投影**。
交付同时给 **1× 与 @4x** 两个尺寸，命名严格照下表。

### 1. `stage-bg` —— 战斗舞台背景

| 项 | 值 |
|---|---|
| 尺寸 | **165×84**（@4x = 660×336） |
| 目标路径 | `art/tessera/picks/stage-bg@4x.png` |
| 用途 | 战斗区地面（棋盘上方那块），会被压暗叠在单位下面 |
| prompt | `top down pixel art factory floor, metal plates with rivets, conveyor belt on the left with crates, pipe on the right, dim warm lamp light, empty center area, no characters, no text` |
| 注意 | **中间必须留空**（单位会站在那里）；左右两侧高对比、中间低对比；不要画人物 |

### 2. `title-art` —— 标题插画

| 项 | 值 |
|---|---|
| 尺寸 | **195×260**（@4x = 780×1040） |
| 目标路径 | `art/tessera/picks/title-art@4x.png` |
| 用途 | 标题页主视觉（竖构图，居中显示） |
| prompt | `pixel art illustration, five hamsters in a snack factory line, one with shield one with sword one with cannon one with torch one with medkit, warm amber lighting, dark purple background, no text` |
| 注意 | 五个角色**分别对应**肉盾/近战/远程/魔法/辅助；不要标题文字（文字由代码画） |

### 3. `shop-bg` —— 商店/背包底纹

| 项 | 值 |
|---|---|
| 尺寸 | **195×130**（@4x = 780×520） |
| 目标路径 | `art/tessera/picks/shop-bg@4x.png` |
| 用途 | 商店、背包、抽奖页的背景底纹（低对比，不能抢文字） |
| prompt | `pixel art factory shelf wallpaper, crates and gears, very dark, low contrast, seamless, no text, no characters` |
| 注意 | **必须能平铺（seamless）**；整体亮度压到 15% 以下；不能有密集高光 |

---

### 4. `tile-*` —— 三消棋盘棋子（**这条是被漏掉的**）

| 项 | 值 |
|---|---|
| 数量 | 3 种 × 3 变体 = **9 张** |
| id | `tile-peanut-0..2` / `tile-cookie-0..2` / `tile-seed-0..2` |
| 尺寸 | **64×64**（@4x = 256×256） |
| 目标路径 | `art/tessera/picks/tile-<peanut\|cookie\|seed>-<0\|1\|2>@4x.png` |
| prompt | `64x64 pixel art game tile, single snack filling the whole square, rounded square 12% corner, thick dark outline, flat colors, no gradient, no text, centered, transparent outside the rounded square, chunky readable shape` |
| 要求 | **整格贴图**（自带底色+形状）；三种零食各 3 个花纹变体但**必须同一画风**；缩到 40px 仍能一眼分辨形状 |

> **为什么必须重做**：`art/tessera/icons/snack-*-0..5` 那 18 张是 6 个**内容各不相同**的图标
> （有饼干、礼盒、红盒子混在一起），铺到棋盘上完全不像同一套棋子。
> 现在棋盘用的是**代码画的矢量形状**（圆+三孔 / 双圆 / 斜椭圆），风格统一但比较素。

---

## 三、统一规范（照做，别自由发挥）

| 项 | 要求 |
|---|---|
| 画布 | 16 的倍数；单位类 16×16，@4x 即 64×64 |
| 描边 | 深色单像素外描边（`#221a2e` 一档） |
| 调色 | 每张 ≤16 色；暖棕毛发 `#c98a4b` 系、琥珀高光 `#e8ac50`、深紫描边 `#241d2e`；敌人冷灰蓝 `#8b93a8` + 红眼 `#e8402c` |
| 透视 | 我方朝右（side view facing right），敌方朝左（facing LEFT） |
| 对齐 | **脚底贴画布底边**（feet at bottom edge）、水平居中 |
| 禁止 | 渐变、半透明羽化、地面投影、文字、边框、水印、裁切 |
| 命名 | `<id>@4x.png`（4 倍图）+ `<id>.png`（可选 1 倍）；id 见下表 |

---

## 四、建议项（有余力再做，不做也不影响玩）

| # | 资源 | 尺寸 | 价值 | 说明 |
|---|---|---|---|---|
| 1 | **6 张关卡背景变体** `stage-bg-1..6` | 165×84（@4x 660×336） | ★★★ | 现在 6 关共用一张舞台；换成"工厂开张 / 订单加急 / 挑食订单 / 鼠海 / 质检日 / 夜班"六种氛围 |
| 2 | **小游戏图标** `app-icon` | 512×512 PNG | ★★★ | 微信小游戏提交必需；建议"仓鼠 + 零食 + 工厂"三元素极简构图 |
| 3 | **分享图** `share-card` | 800×640（5:4） | ★★ | 微信转发卡片；带游戏名和一句卖点（文字可后加） |
| 4 | **加载插画** `loading` | 300×300 | ★ | 首包加载时的占位图（现在只有进度条） |
| 5 | 图鉴"未收集"剪影 | 由代码生成 | — | **不需要美术**，已用灰度处理实现 |

若做第 1 项，命名用 `stage-bg-<关卡号>`，并在 `game.json` 里按关卡指定（我可以后接）。

---

## 五、交付与接入（给美术/agent 的操作步骤）

1. 文件放到 `art/tessera/picks/`（**只放 @4x**，构建脚本会自动注入成 `window.UNIT_ART`）。
2. 命名严格用第二节的 id，不要加后缀、不要放中文名。
3. 交付前自检：
   ```bash
   node tools/checkart.mjs        # 若有；否则看下面两条
   ```
   - 打开图片确认：透明底、无白边、无半透明像素（alpha 只能是 0 或 255）；
   - 确认尺寸是 @4x 的整数倍关系。
4. 我在收到后执行：
   ```bash
   node tools/compose.mjs        # 注入 game.js
   ```
   然后 `game_studio_build` → 截图验收 → 提交。

**别做的事**：不要改 `game.js`、不要改 `game.json`、不要动 `art/tasks.json`、不要压缩文件（构建时统一处理）。

---

## 六、当前暂不需要美术的地方（避免重复劳动）

- 技能图标（11 个）、转职证（4 阶）、天赋徽章（`◆N`）—— 全部已有；
- 战斗特效（箭头/命中/火球/闪电/冰霜/爆炸/治疗等 9 套）—— 已有 pixelfx 图集；
- 多帧动画（12 组单位）—— 已有；
- 三消零食（花生/饼干/瓜子，各 6 变体）—— 已有。
