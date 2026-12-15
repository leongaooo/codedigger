# 码探 CodeDigger · 协作约束

## 硬约束（不可协商，不要再问）

- **服务器永不升配。** 当前机器 3GB 内存 + 1GB swap，结构上限 `20000 文件 / 80000 代码块`、单仓 2GB。撞线的仓库（webpack 86,430 文件、next.js 2.6GB）不收录，写在 method 页的「工程约束」段。想收更多仓库，只能改索引（代码块流式落盘），不能加内存、不能换机器。任何"要不要升级配置""要不要加内存"的提问都属重复打扰。
- 不接对外商务沟通、报价、客户承诺。

## 现状限制：78 张卡只有产物，没有原料（2026-12-15 发现）

服务器上 `codedigger-data/repos/` 只剩 **32 个** 仓库目录，`registry.db` 的 repos 表只剩 **31 条 ready**（早前是 78）。47 个仓库的源码索引已经不在了，`/tmp` 下的旧快照（c141/c142）与线上 `web/cards/*.html` 是这些卡唯一的载体。

这改变了工作方式，按下面的规则走：

1. **规则改动的验证范围只有 31 个仓库。** 不要再说"全量 78 张重跑"，跑不出来。
2. **只改 `<head>`（title / description / JSON-LD / canonical）时不要重跑判定**，用 `node tools/seo-head.mjs <cardsDir>` 离线改写现有 HTML，数据只读 `data.json`。改写后要过 `linkcheck`，并同步 `next-blog/public/codedigger/`。
3. **规则若必须动，31 张会变成 v95、另外 47 张停在 v94**，版本不一致要显式写在 method 页，不能含糊成"全部按最新规则"。
4. 想恢复原料，只能重新 clone + 索引。3GB 内存下的可行批量见 `src/repo/manage.ts` 的 `DEFAULT_LIMITS`；受 2GB 单仓上限与 20,000 文件上限约束，webpack / next.js 仍进不来。
5. **数据丢失的原因未查明。** `registry.db` 的 mtime 停在 12-05，WAL 里已无记录，`.bak` 两个都是空表。不要臆断成"清理磁盘"，也不要声称已修复。

## 发布链路（2026-12-15 实测）

线上域名 `https://codedigger.leongao.me` **不是**直接读源站，而是 Vercel 部署 `leongaooo/next-blog` 仓库，静态文件来自 `public/codedigger/`。所以：

- 改源站 `154.8.178.202:/home/ubuntu/apps/codedigger/web/` 只影响 IP 直连，不影响域名。
- 域名要更新：`rsync` 源站 web/ → 本地 `next-blog/public/codedigger/` → commit → `git push origin main` → Vercel 自动重建（约 1 分钟）。
- 验证：`curl -s https://codedigger.leongao.me/cards/<slug>.html | grep -o "<title>[^<]*</title>"`，不能只看源站 IP。

## 判定规则改动流程

1. 改 `src/judge/*.ts` 后必须升 `src/judge/version.ts` 的 `RULES_VERSION`，否则缓存（默认 `/tmp/c79c`）会继续返回旧判定。
2. 缓存按 `sha + RULES_VERSION` 命中；只删单个 repo 的 `<hash>.json` 不保证刷新，验证前先确认 `cache v` 与代码一致。
3. 每次改完要跑全量并对比主体变化，不能只看目标仓库：
   ```
   rm -rf /tmp/cNNN && node --experimental-sqlite dist/cli/index.js cards \
     --db ./registry.db --out /tmp/cNNN --cache /tmp/c79c --repos ./repos
   ```
   对比新旧 `主体在 X` 的行，确认没有把一个好答案换成坏答案（例：PRODUCT_ROOTS 用精确匹配时 unocss 的 `packages-engine/` 全被判工具链，主体退化成 110 行的根目录）。
4. 三道闸门全绿才部署：`tools/audit-cards.mjs <cache>`、`tools/audit-recs.mjs <cache>`、`tools/linkcheck.mjs <web>`。
5. 口径变更（卡数、组数）要一次改全：`web/index.html`、`web/cards/{method,facts,filter}.html`、`tools/og.mjs`（重出 og.png）、README、`web/writing/index.html`。

## 主体判定（pickCore）的两条降权

- 顶层目录不在 `packages|src|lib|source|crates|apps|internal|cmd|pkgs|server|client|core` 前缀内的（`compiler/`、`tools/`、`scripts/`）排后；只在多包仓库生效（单包仓库的顶层目录就是实现）。
- 名字里带 `devtools|eslint-plugin|babel-plugin|playground|sandbox|snap|fixtures|test-utils` 的生态包再降一档。

## 页面生成器补充（2026-12-15 加）

对读从 20 组扩到 35 组，另加一张星图。这几个脚本不在出卡主流程里，需要单独跑，重跑顺序是：

```
node tools/compare-extra.mjs            # 35 个对读页 + 目录（复用 dist/cards/compare.js）
node tools/card-compare-links.mjs       # 给卡页补「并排读」入口（幂等，已存在就跳过）
node tools/star-map.mjs web/cards/data.json web/cards/map.html   # 星图 + map.json
node tools/og-pages.mjs                 # rank/appraise/map 三张分享图
node tools/linkcheck.mjs web            # 三道闸门之一
```

- **新增的对读组合不在 CLI 的 `--pairs` 里**，所以哪天真的要重跑 `cards` 出卡，这 15 组页面和卡页入口会被覆盖掉，需要再跑上面两条。改 CLI 默认 `--pairs` 更彻底，但会牵动全量重出，当前原料只剩 31 个仓库，别动。
- `tools/compare-extra.mjs` 直接 import `dist/cards/compare.js`，所以改 `src/cards/compare.ts` 后必须 `npm run build` 再跑，否则页面用的是旧模板。（`tsc` 现在会报 `src/cards/page.ts(339)` 一条 `Object is possibly 'undefined'`，属既有问题，不影响产物生成。）
- 星图阈值固定写在 `TH_DAY = 180 / TH_MIN = 30`，改阈值要同时改页面文案里那句「分界取 30 分钟 / 半年」和 `map.json` 的 `threshold` 字段。
- `map.json` 是给别人引用用的，字段口径写在文件里；改字段记得同步 `fields` 说明。
- 体检页的「存成图片」是 `web/appraise/index.html` 里的 `posterOf()`，纯 canvas 手绘。改它要注意两点：中文避头尾（标点不落行首，见 `NOHEAD`）、画布高度按内容行数算（`layout()` 先量后画）。
