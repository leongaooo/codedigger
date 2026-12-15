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