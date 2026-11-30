# 给接手 UI 的 agent 的说明（打包版）

这是一个**分层源码 + 构建产物**的项目。改 UI 的时候请按下面的流程来，不要直接改 `game.js`（它是构建产物，会被覆盖）。

## 1. 目录里有什么

```
game.json            ← 数值/规则（关卡、技能、天赋、经济、棋盘参数）
game.orig.js         ← 主游戏逻辑与基础绘制（棋盘、标题、结算）
tools/adapter.js     ← 存档 / 安全区 / 音效 / 绘制包装层
tools/rpg.js         ← 战斗层（单位、技能、敌人、特效、舞台绘制）
tools/shop.js        ← 菜单层（队伍 / 商店 / 抽奖 / 盒 / 背包 / 图鉴 / 详情）
tools/compose.mjs    ← 把上面几层 + 贴图 base64 合成 game.js
dist/index.html      ← 打包好的可玩单文件（改完源码要重新构建）
art/tessera/picks/   ← 会注入到 game.js 的贴图（@4x.png 命名，构建时自动 base64）
art/fx/              ← 战斗特效图集（pixelfx，webp+json）
art/frames/          ← 单位多帧动画
docs/                ← UI 评审、美术清单、联动方案
```

## 2. 改完必须做的两步

```bash
node tools/compose.mjs      # 分层源码 → game.js（会打印字节数与行数）
```

然后重新构建 `dist/`。构建方式二选一：

- 装了 DSH 的机器：用工具 `game_studio_build`（项目路径 `hamster-snack-factory`）
- 只有 Node 的机器：`node tools/compose.mjs` 之后运行项目自带构建脚本（如果没有，就把 `game.js` 直接引用进一个最小 `index.html`，本项目就是单文件 canvas 游戏）

## 3. 硬性约定（踩过的坑）

| 坑 | 说明 |
|---|---|
| **不要改 `game.js`** | 它是 `compose` 的输出，改了下次构建就没了 |
| **画布是固定坐标** | 所有布局都是手算像素（390×844 设计稿）。改字号要同时看行高，容易出现"字压住框" |
| **字号最小 10px** | 之前 8px 在真机读不出来；但**放大前先确认上下有空间**，否则会压到相邻元素 |
| **触控目标 ≥44px 高** | 顶栏按钮、返回按钮、列表条目按钮都按这个标准 |
| **颜色不能作为唯一识别** | 三消棋子已改成"形状优先"（花生=双荚 / 饼干=圆+三孔 / 瓜子=斜椭圆），换美术也要保持形状可辨 |
| **中文标点** | 界面文案用「」，数字与单位之间留半角空格 |

## 4. 关键入口函数（找 UI 就搜这些）

| 想改 | 去哪 |
|---|---|
| 标题页 | `tools/shop.js` 里 `drawTitle` 的覆盖层 + `game.orig.js` 的 `drawTitle` |
| 战斗 HUD / 血条 / 标记 | `tools/rpg.js` → `drawUnitSprite` |
| 队伍页 / 商店 / 背包 / 图鉴 | `tools/shop.js` → `drawShop` 分发到 `drawStorePage` / `drawBagPage` / `drawCodex*` |
| 详情页四页签 | `tools/shop.js` → `drawRatDetail` |
| 棋盘 | `game.orig.js` → `drawTile` / `drawBoard` |
| 配色常量 | `game.orig.js` 顶部 `C`（颜色）与 `SZ`（尺寸） |

## 5. 自检脚本

```bash
node tools/detcheck.mjs       # 战斗配平：应输出 winRate 100、stuck 0
node tools/rtcheck.mjs 3 3 5  # 实时对局：关卡3、3局、5只鼠
```

改 UI 不该影响这两个数字；如果变了，说明改到了战斗逻辑。

## 6. 风格参考

- 配色：深紫底 `#241d2e` / 面板 `#2a2338` / 琥珀 `#e8ac50` / 紫字 `#c7b6ff` / 灰字 `#8f86a6`
- 圆角：卡片 10–14，按钮胶囊 半高
- 描边：1px 半透明紫
- 已完成的 UI 评审结论见 `docs/UI-REVIEW-2.md`（Top 8 已全部落地）
