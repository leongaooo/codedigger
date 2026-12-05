# 架构说明

Last updated: 2026-12-04

## 目标

在给定仓库内回答"这段逻辑在哪、怎么运行、谁依赖谁"，并保证每条结论都能被确定性校验的出处支撑；找不到就明确"未匹配"，不编造。

## 数据流

1. `src/index/walk.ts` 遍历工作区（扩展名白名单、忽略依赖与构建目录、跳过二进制）。
2. `src/index/chunk.ts` 按符号边界切块（函数/类/接口/顶层常量；文档按标题；配置整文件），过短合并、过长再切窗。
3. `src/index/repoMap.ts` 生成仓库地图：模块清单与层（core/base/app/docs/asset/other）、入口识别、模块摘要、跨模块依赖边。
4. `src/store/db.ts` 落 SQLite（`node:sqlite`），`chunks` 表 + `chunks_fts`（FTS5，unicode61）。写入 FTS 的是 `indexTerms` 展开后的词（中文按双字切分、英文按 camelCase 拆词）。
5. `src/retrieve/search.ts` 检索排序：
   - 提问先经 `tokenizeQuery` 去疑问词、按中文分词得到查询单元；
   - 每个单元经 `expandTerm` 做**受控中英桥接**（如 评估→eval、断言→assert）；
   - 打分 = 覆盖率 0.52 + 结构位（文件名/符号/路径）0.33 + BM25 0.05 + 双命名核心加成 0.16 + 命令行使用证据 0.2；
   - 别名命中按 0.8 折算，且**同一别名 token 只能被一个查询单元消费**，避免"登录/鉴权都映射到 auth"造成的假命中；
   - 中文提问要求至少 2 个核心词同时命中（`core >= min(2, coreCount)`）；
   - 文档里的相对路径引用作为指向真实文件的间接证据参与计分；
   - 每文件最多 2 条，逐条降权后重排（M MR）。
6. `src/answer/citation.ts` 确定性出处校验：文件必须在索引内、行号合法、片段与磁盘真实行空白归一后互相包含；结论缺证据则降级为 partial/unsupported。
7. `src/answer/assemble.ts` 编排：检索 → 校验 → 模型草稿 → 结论审计 → 仅在诊断类问题且有可执行建议时产出 Issue。

## 模型位置

`src/model/adapter.ts` 定义 `ModelAdapter`，两个实现：`ExtractiveModel`（确定性抽取桩，不联网）和 `LocalModel`（本机 llama.cpp 的 `llama-server`，模型与服务都在本机）。模型与检索、校验链路解耦：换模型不影响出处校验语义，也不改变"位置只来自检索"的约束。

小模型的坏输出在 `assemble.ts` 的 `sanitizeDraft` 里降级：概述照抄问题、结论是占位或复述问题的一律丢弃，降级为"只报位置、不给结论"，不补写。

## 部署形态（公网）

- 进程：`codedigger.service`（systemd，`User=ubuntu`，`MemoryMax=900M`）跑 `serve --data /home/ubuntu/apps/codedigger-data --port 4173`，多仓模式，只监听 `127.0.0.1`。
- 模型：`codedigger-model.service`（systemd）跑 llama.cpp `llama-server`，Qwen2.5-0.5B q4_k_m，`127.0.0.1:8081`，`-c 4096 -np 1 -t 2`，`MemoryMax=1100M`。
- 入口：nginx 站点 `ai-graph`（`:80`）`location /codedigger/` 剥前缀反代到 `127.0.0.1:4173/`；限流分三级（`conf.d/codedigger-ratelimit.conf`）：页面/轮询 120r/m burst 60、`POST /api/repo` 3r/m burst 2、`POST /api/ask` 10r/m burst 3。
- 仓库获取（多源，按实测速度排序）：① `gitcode.com` 国内镜像 git 浅克隆（热门仓库有同步，实测 30MB/s）→ ② `codeload.github.com` tarball → ③ `gh-proxy.com` 代理 tarball → ④ GitHub 直连 git 克隆。任一成功即停。
- 预检走 `api.github.com`（size/private/默认分支，301 跟随，缓存 24h）；预检网络失败不拦人，交给拉取链判断。
- 回收：`codedigger-gc.timer` 每天 04:10 跑 `codedigger-gc.service`（`gc --data ... --ttl-days 7 --max-age-days 30 --global-gb 20`），日志 `<data>/logs/gc.log`。
- 示例仓：`leongaooo/ai-graph` 预置索引并置 `featured=1`，所有人可见可问、不占配额、不可删除。
- 前端资源与接口全部走相对路径，所以能在子路径下工作，不需要给页面加 base href。
- 不开放新端口、不动安全组：4173 与 8081 都只在环回地址上。
- 回滚：`sudo systemctl disable --now codedigger codedigger-model codedigger-gc.timer`；nginx 配置备份 `/root/backup/ai-graph.2026-12-04.bak` 与 `.2026-12-05.bak`。

## 资源边界（服务器实测）

- 服务器到 GitHub 的带宽不稳：正常 60–130KB/s，晚高峰可掉到 15–20KB/s。
- 2026-12-05 晚本人拍板「先别限制」：单仓体积不再做产品级限制，仅留 2GB 兜底防病态仓库；拉取超时 15 分钟，建索引超时 10 分钟。
- 每会话 2 仓 / 512MB，单仓 8000 文件 / 30000 块，全局 20GB；GC 按"7 天未访问 + 30 天硬上限"回收。
- 代价：GitCode 未收录的仓（个人仓、冷门仓）只能走直连兜底，20KB/s 时大仓仍要很久；全局并发 1，期间其它加仓排队。
- 实测：`vitejs/vite`（45MB / 2172 文件）经 GitCode 约 10 秒内建完索引；`expressjs/express` 2 秒；`sindresorhus/got` 0.5 秒。

## 产品口径

只读：不生成补丁、不产生 diff、不开 PR。结论与出处分列展示；建议只给文字方向 + 位置回指，没有已校验出处就不给建议。内部枚举 hit/miss 不外露，对外只有"已匹配/未匹配"。

## 评估

`eval/questions.json` 固定 14 条（10 正例 + 4 负例），负例必须判 miss。基线 6/14 → 当前 14/14，平均召回 91.7%。
