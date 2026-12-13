# 码探 CodeDigger · 协作约束

## 硬约束（不可协商，不要再问）

- **服务器永不升配。** 当前机器 3GB 内存 + 1GB swap，结构上限 `20000 文件 / 80000 代码块`、单仓 2GB。撞线的仓库（webpack 86,430 文件、next.js 2.6GB）不收录，写在 method 页的「工程约束」段。想收更多仓库，只能改索引（代码块流式落盘），不能加内存、不能换机器。任何"要不要升级配置""要不要加内存"的提问都属重复打扰。
- 不接对外商务沟通、报价、客户承诺。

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