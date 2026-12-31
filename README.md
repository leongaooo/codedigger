<p align="center"><img src="https://codedigger.leongao.me/brand/codedigger-256.png" width="80" height="80" alt="码探 CodeDigger：会心跳的体检报告卡"></p>

# 码探 CodeDigger

![接手成本](https://codedigger.leongao.me/badges/leongaooo-codedigger.svg)

**丢一个 GitHub 仓库进去，先出五条判断（每条都能点回源码行），再回答你的具体问题；找不到就说找不到。**

[在线 Demo](https://codedigger.leongao.me/) · [判定卡](#先判断值不值得读) · [卡库](https://codedigger.leongao.me/cards/) · [排行榜](https://codedigger.leongao.me/rank/) · [星图](https://codedigger.leongao.me/cards/map.html) · [徽章](https://codedigger.leongao.me/badges/) · [先读哪个文件](https://codedigger.leongao.me/start/) · [拒绝采样计算器](https://codedigger.leongao.me/bias/) · [免费体检](https://codedigger.leongao.me/appraise/) · [实战记录](https://codedigger.leongao.me/writing/) · [评估 14/14](#评估) · [架构说明](docs/architecture.md)

![首屏](docs/screenshots/home.jpg)

---

## 它解决什么问题

读一个陌生仓库，最耗时的不是读代码，而是"这段逻辑在哪""它是怎么跑起来的""这几块谁依赖谁"。通用聊天模型能给你一段像样的解释，但你没法确认它说的是不是这个仓库里真的发生的事。

CodeDigger 把这件事反过来做：**先定位，再措辞**。

- 检索层在本地索引里找到候选代码块（SQLite + FTS5，符号级切分）
- 生成层只负责把找到的东西讲成人话，**不允许自己编文件名和行号**
- 校验层回到真实文件逐行核对，对不上的结论降级或丢弃

所以每条结论都能点开看到那段代码。

## 先判断值不值得读

打开一个仓库，不用想问题。它先出一张判定卡：五条判断，每条下面挂着它读过的文件和行号。

| 判断 | 回答什么 |
|---|---|
| 它到底解决什么问题 | 自述说的是什么、对外暴露哪些入口、哪些宣称无法从代码证实 |
| 核心在哪，从哪读起 | 主体目录、入口文件、被引用最多的是谁（以及它算不算骨架） |
| 引入要付什么代价 | 运行时依赖几个、有没有安装期脚本、运行环境要求、是不是可引入的库 |
| 它明年还活着吗 | 最近推送、许可证、有没有 git 历史能算提交频率 |
| 别人怎么看它 | star / fork / watch / 未关闭 issue、创建于哪年、近期 star 走势 |

判定分三类来源，卡片上分别标：**代码事实**（索引里数出来的）、**仓库自述**（README 里写的原文）、**推断**（模型判断，可能与事实不符）。第三类会明说「未验证」「无法从代码证实」，而不是混进前两类里凑数。

拿不到的东西直接写「这里我不知道」，比如仓库没有 git 历史，就不给提交频率和贡献者集中度。

![判定卡](docs/screenshots/card.png)

卡片可以「存成图片」（1080×1350，直接发群或贴进文档）和「复制 Markdown」。判断完还有具体问题，接着走下面的问答链路。

已经判过的仓库都留在**[判定卡库](https://codedigger.leongao.me/cards/)**里：express、vite、gin、cobra、ripgrep、spring-petclinic、lodash、moment、zod、jquery、chalk、postcss、preact、alpine、socket.io、nanoid、dayjs、zustand、immer、ofetch、redux-toolkit、TanStack Query、jotai、h3、trpc、pinia、svelte、hono、unocss、nuxt、esbuild、react-router、sveltekit、vitest、nitro、mobx、fresh、rxjs、date-fns、pino、undici、graphql-js、valtio、drizzle-orm、fastapi、axios、vueuse、tailwindcss、xstate、ky、clsx、denoland/std、prisma、pnpm、biome、eslint、prettier、msw、react、astro、swr、tailwindcss/ui（shadcn）、three.js、nest、TanStack/table 等 78 个（其中 35 组是成对读的，规则版本 v94），一页一个仓库，纯静态、不跑 JS、断网也能读，可按仓库类型筛选、按名字搜。关键判断下面能直接展开**它判定时读到的前 30 行源码**，出处路径本身就是一条**指向 GitHub 对应行的链接**——主张「能回指源码」，就把原文和能点开的地址放在旁边。这些页面同时是产品的公开证据，说错了可以当面对。

卡库之上还有两页：

- **[对读](https://codedigger.leongao.me/cards/compare/expressjs-express-vs-fastify-fastify.html)**：两份卡并排，同一序号的判断左右对照，回答「这两个，先读哪个」。
- **[横向体检](https://codedigger.leongao.me/cards/report.html)**：78 张卡的数字放一张表上，类型分布、主体占比、依赖数量、谁被引用最多。
- **[接手代价排行榜](https://codedigger.leongao.me/rank/)**：同样这 78 个仓库，换一个问题排——「我手上这点时间，先碰哪个」。四张榜：一小时能读完的（28 个）、一个人啃不动的（biome 100 万行）、很久没动但体量很小（完成 ≠ 停维）、star 最多代码最少（star ÷ 行数）。
- **[方法](https://codedigger.leongao.me/cards/method.html)**：五条判断各自读什么、按什么口径算、规则版本从 v13 一路改到 v94 的演进，以及它不可能知道什么。
- **[接手成本星图](https://codedigger.leongao.me/cards/map.html)**：77 个仓库铺在一张图上，横轴是多久没推送，纵轴是读通核心要多久。四个角分别是首选（好读还在动）、省心（好读但久未动）、硬骨头（难读但在维护）、雷区（难读还停更）。点任一点进判定卡；可按类别过滤。数据内联，断网可看。
- **[先读哪个文件](https://codedigger.leongao.me/start/)**：78 个仓库，每个只给一个入口文件（vite→`packages/vite/src/node/utils.ts`，vue→`packages/runtime-core/src/component.ts`，lodash→`lib/common/util.js`），附读通要多久、star 数、一键复制路径、按名或路径即时过滤。回答的是"打开仓库第一下点哪"——这个问题比"读不读"更常被问到。
- **[拒绝采样计算器](https://codedigger.leongao.me/bias/)**：把 nanoid 里那个 `1.6` 摊开。拖字母表长度，看 256 个随机字节里有几个必须扔掉；拖目标长度和系数 k，看「一次调用就够」的概率怎么阶梯式上升。同时列出浏览器版（`%` 取模）和 Node 版（`& mask`）两条路径的接受率和取字节数——同一个 `1.6`，两边算的是两笔账。全部在你浏览器里算，零依赖，无接口。
- **[README 徽章](https://codedigger.leongao.me/badges/)**：78 个仓库的接手成本做成纯静态 SVG，一行 Markdown 贴进自己的 README：`![接手成本](https://codedigger.leongao.me/badges/vitejs-vite.svg)`。不经第三方、不要 token、不占构建时间。同目录另有 `.json`，给想走 shields.io 的人用。
- **[免费体检](https://codedigger.leongao.me/appraise/)**：任意公开仓库，输 `owner/name`，2 次 GitHub API 调用出结论。不 clone、不排队、不上传，全在浏览器里算。只算体量、结构、维护、测试四项——算不出来的不往上写。结论可以一键**存成图片**（canvas 手绘，1000px 宽竖版），文字不经过模型，所以不会写错。
- **[两个库对比](https://codedigger.leongao.me/appraise/?repo=lukeed%2Fclsx&vs=honojs%2Fhono)**：选型时最常问的一句话是「这俩先读哪个」。把两个候选填进去，七行数据并排、标出哪边更优，再给一句结论——先读小的那个，但不是因为省时间，是因为读进去之前你还不知道它值不值。结果可分享（`?repo=A&vs=B`），重复评估走本地缓存，不重复消耗接口额度。
- **[正式报告](https://codedigger.leongao.me/appraisal/)**：三页 A4，带先读清单和工时预算，用来报价、做尽调、拿去开会。

**两个仓库比一比**（clsx vs hono，真实接口、真实数字）：

![两个仓库对比](docs/demo-compare.gif)

判定器也认**仓库自己的表态**：README 里写明「已弃用 / 进入维护模式」时，这条会顶掉 star 数排在健康度第一句（moment、got 都命中过）。版本级弃用（"Got v11 is no longer maintained"）不算，那句说的是某个大版本，不是这个仓库。

## 写作记录

这个项目的过程写成了二十一篇问题，都在讲具体坏了什么、怎么修，不是方法论：

| 文章 | 讲什么 |
|---|---|
| [我让 AI 扮演一个陌生用户，然后我的产品崩了](https://juejin.cn/post/7717885604922621971) | 用陌生视角测自己的产品，四分钟里被问倒四次 |
| [线上 500，我在服务器上抓了 32 秒包，发现请求根本没进来](https://juejin.cn/post/7718018167830888482) | nginx 日志干净、应用无错，包在抵达网卡前就丢了 |
| [让机器读 9 个开源仓库，它判错了 6 次，每次都错得很有道理](https://juejin.cn/post/7718204599928176674) | 九张判定卡逐条核对，六条是错的，以及每条错在哪 |
| [它没报错，只是少读了一半文件](https://juejin.cn/post/7718217221273108522) | 卡库扩到 18 个仓库，判定器又错 3 次，这次错在喂给它的文件集里 |
| [判定器第一次读懂了仓库自己写的「遗书」](https://juejin.cn/post/7718217221273337898) | 一次限流被缓存钉在 16 张卡上；补上「读 README 自述」之后，差点被 got 的 v11 误报骗到 |
| [判定器把自己的主体吃了](https://juejin.cn/post/7718219697041457188) | 地基规则把整仓主体抢走，同页两条判断互相打脸；顺手撞出 bundle 当源码的第二处错 |
| [我给判定卡加了「读完要多久」，它先算出 21 小时](https://juejin.cn/post/7718271479657922623) | 卡只回答"值不值得读"，人还是不动手；三轮修正把"整模块 21 小时"压到"3.7 小时"，中间被缓存喂了一次旧结果 |
| [我为一个不存在的缺陷写了规则，跑完发现删掉的是真信号](https://juejin.cn/post/7718271479658086463) | 断言 lodash 96% 是"产物被当源码"，写完规则发现那 1.7 万行就是手写源码；v24→v28 三处修正，一次把配置文件算进了实现 |
| [我给判定卡做了「读完要多久」，然后忘了把它接上去](https://juejin.cn/post/7718303554892513321) | 功能算对了、组件写对了，但侧栏那张卡从来没调它：同一张卡三条出口，只验了自己知道路径的两条 |
| [它说 p-map 要读 35 分钟，其中 551 行是类型测试](https://juejin.cn/post/7718219697041850404) | 断言脚本第一次跑 27 项失败，25 项是断言自己错；剩下查明 p-map 主线把 tsd 类型测试与性能脚本当实现，v29 排掉后 35 分钟变 20 分钟 |
| [新加的第 5 个仓库，第一张卡就选了 benchmark 当骨架](https://juejin.cn/post/7718217221274107946) | 卡库 25→30 个仓库；抽检发现 immer 的骨架被选成 `perf-testing/immutability-benchmarks.mjs`（1,432 行），v30 把 perf/bench 目录纳入测试排除，投入 1.2 小时 → 45 分钟 |
| [抽检一张卡，改出五个版本，第五次是修第四次](https://juejin.cn/post/7718229355784978451) | 一次抽检牵出 v30→v34：模块层性能目录、多级模块名、根目录地基、主线去重、单包仓库回归；新增 `tools/audit-cards.mjs`，30 张卡 0 高危 |
| [29 张卡都写「无法核实」，那就换一条路去拿](https://juejin.cn/post/7718336931616407571) | 第 4 条判断接发布节奏（npm/Go/crates/PyPI），29/31 拿到「最新版本 X，N 天前」 |
| [扩到 36 个仓库，第一件事是有两张卡把人带去了官网](https://juejin.cn/post/7718342971971633193) | 卡库 31→36；v43–v45 把站点目录从主体候选、模块入度、文件池三层排除，trpc 主体从 `www/` 回到 `packages/server/` |
| [七个多月被我说成了「一年多」](https://juejin.cn/post/7718342971971747881) | 卡库 36→42；v46 把「一年多没发版」拆成五档，288 天不再被说成一整年；v47 让 monorepo 认 `packages-presets`，unocss 回到 66.14.0；顺带发现改了 dist 忘重启，验证一直在验旧代码 |
| [第 4 条判断只在 npm 的世界里成立](https://juejin.cn/post/7718342971971878953) | 卡库 42→50（8 个新仓库全 ready）；v48 接 JSR——fresh 是 Deno 项目没有 `package.json`，`deno.json` 的 name 就是包名，JSR 的 `meta.json` 直接给 latest 与 createdAt |
| [我做了 50 张卡，但没给你一张排名表](https://juejin.cn/post/7718229355785224211) | 对读扩到 6 组（加 zustand vs mobx、hono vs express）；为什么不做总排行：五条判断不是五个分数，跨类数字可比结论不可比 |
| [我最怕的不是判断错，是每张卡都在说同一句话](https://juejin.cn/post/7718303554893152297) | v49：重复度统计发现「多包仓库，按子包取用」出现在 27/50 张卡（54%）；修三轮才把第 3 条改成由 private / 发布包数 / 最大发布包三个事实拼出，模板句降到 0 |
| [「暂不支持」是我写过最省事的一句话](https://juejin.cn/post/7718303554893185065) | 卡库 50→52：把结构上限从 8000 文件 / 30,000 块抬到 20,000 / 80,000，收进 rollup 与 solid；v50 修「先读最大的文件」与「它 0 引用」两张判断自相矛盾 |
| [我把 50 个 Java 文件判成了 0 行源码](https://juejin.cn/post/7718229355785338899) | 排除规则加了 `samples?` 想排掉数据集，结果把 `org/springframework/samples/petclinic` 下 50 个 .java 全判成示例（0 行源码、缺 route）；同一轮 64MB 的 npm 文档把第 4 条逼成「活跃度无法核实」，v53–v59 两处都修 |
| [我以为 3GB 装不下，其实是闸门设低了](https://juejin.cn/post/7718429092378378282) | 三条 failed 我先认定是内存不够，翻 registry 的 error 才发现是 `maxChunks: 80000`；索引改流式落盘后峰值 304MB→152MB（+1.8s IO），80 秒三仓全 ready，卡数 65→68；顺带修 v62 三类误报（测试文件、生成文件、查到别人同名包） |
| [我按 390 宽截了三次图，看到的全是假象](https://juejin.cn/post/7718342971972124713) | 卡库 65 个仓库上线后第一次做真机验证：`--window-size=390` 截的三张图全是假裁切（headless 按 500 布局再裁成 390）；换 CDP 设备模拟才露出三处真溢出（首页 23px、目录页 292px、方法页 443px），顺带定下「溢出只看 scrollWidth」这条口径 |

索引页：<https://codedigger.leongao.me/writing/>

## 三条设计约束

**1. 出处必须是真的**

模型不产出路径与行号，位置全部来自检索命中，再由 `citation.ts` 回读文件、比对内容与行号区间。校验不过的结论不会出现在卡片里。

**2. 答不出就说答不出**

三类情况会明确拒答，而不是硬凑一段：

| 情况 | 表现 |
|---|---|
| 中文实词在索引里一个都对不上 | 「仓库内未找到相关内容」 |
| 命中只在 `assets/`、`demos/`、`*.scene.json` 这类示例素材里 | 「无法确认」+ 说明只在素材里出现过 |
| 只有说明性文字、没有实现代码 | 「这块实现可能由依赖包承担，不在此仓库内」 |

下面这张图就是第二类：问「这个仓库支持哪些支付方式」，索引里确实有个 `finance-payment.scene.json` 演示素材，但它不是仓库能力，于是直接说不知道。

![无法确认](docs/screenshots/refuse.jpg)

**3. 推理过程是可见的**

答案上方那条轨迹不是装饰：理解问题 → 检索代码 → 核对出处 → 归纳答案 → 整理结论，每一步按真实时刻推进并显示毫秒数，没走的阶段标「跳过」。这让"它为什么这么答"变成可检查的，而不是只能相信。

![带轨迹的答案卡](docs/screenshots/answer.jpg)

## 在线体验

<https://codedigger.leongao.me/>

不需要注册。模型和索引都跑在自建服务器上，域名经 Vercel 同源反代过去（`.me` 不能备案，所以不直连 80 端口）；备用入口 <https://www.leongao.me/codedigger/>。

已内置 `leongaooo/ai-graph` 作为示例仓，也可以贴任意公开 GitHub 仓库（限仓、7 天过期、每日清理）。

想快速看一遍：进页面点「看一遍演示」，或直接打开 `/?demo=1`，它会自己依次问三个问题。

也可以什么都不问，直接点「给这个仓库出一张判定卡」，十几秒拿到五条判断。

想提问的话：

- 这个仓库大概由哪些模块组成？
- 入口文件在哪、启动流程是什么？
- 测试怎么跑？
- 它会监听哪些端口？
- MCP 工具是怎么注册的？

回答卡片底部可以「分享这个回答」（只读快照，30 天）、「复制为 Markdown」「复制本问链接」。

> Demo 跑在一台 2 核 4G 的小机器上，模型是本地 Qwen2.5-0.5B，高峰期会慢几秒，也会限流。

## 本地跑

需要 Node 22.5+（用到 `node:sqlite`），零运行时依赖。

```bash
git clone https://github.com/leongaooo/codedigger.git
cd codedigger
npm install
npx tsc -p tsconfig.json

# 建索引
node --experimental-sqlite dist/cli/index.js index --repo ~/GitHub/ai-graph

# 看结构报告
node --experimental-sqlite dist/cli/index.js map --format=md

# 提问
node --experimental-sqlite dist/cli/index.js ask "MCP 服务暴露了哪些工具？" --repo ~/GitHub/ai-graph

# 跑评估
node --experimental-sqlite dist/cli/index.js eval --repo ~/GitHub/ai-graph

# 生成仓库结构图的 spec（交给 AI Graph 渲染）
node --experimental-sqlite dist/cli/index.js visual --repo ~/GitHub/ai-graph --out-dir /tmp/vis
```

不接模型也能用：`--model=extractive` 走确定性桩，只报位置不组织措辞，用于回归评估。

接本地模型（llama.cpp，仓库内容不出机器）：

```bash
brew install llama.cpp
mkdir -p models
curl -L -o models/qwen2.5-0.5b-instruct-q4_k_m.gguf \
  https://hf-mirror.com/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf

# 默认读 models/qwen2.5-1.5b-instruct-q4_k_m.gguf，用环境变量指到自己的模型
CODEDIGGER_MODEL_PATH=models/qwen2.5-0.5b-instruct-q4_k_m.gguf sh scripts/serve-model.sh
```

内存够的话换 1.5B（`qwen2.5-1.5b-instruct-q4_k_m`）措辞会好一截，线上 Demo 用的是 0.5B。

Web 界面：

```bash
node --experimental-sqlite dist/cli/index.js serve --repo ~/GitHub/ai-graph --port 4173
# http://127.0.0.1:4173
```

## 架构

```
文件遍历 → 符号级切分 → SQLite + FTS5 索引
                              ↓
提问 → 意图识别 → 检索（bm25 + 结构加权 + 相关性闸门）
                              ↓
                    出处回源校验（回读文件核对行号与内容）
                              ↓
                措辞（本地小模型，可替换）→ AnswerCard
                              ↓
                 SSE 流式推给前端：阶段事件 + 最终卡片
```

几个关键取舍：

- **位置由检索决定，不交给模型**。模型只填 `overview` 与结论措辞，降低幻觉面。
- **相关性闸门**。中文实词全缺、命中只在示例素材、top 分数过低，都直接降级，宁缺不编。
- **零运行时依赖**。只用 Node 22 内置能力（`node:sqlite`、`node:http`、`node:test`），部署就是一个 `node` 进程加一个 llama.cpp。
- **模型可替换**。`ModelAdapter` 接口隔离，换模型不影响检索、校验、评估。

更细的模块划分与线上部署方式见 [docs/architecture.md](docs/architecture.md)。

## 评估

`eval/questions.json` 14 条（10 正例 + 4 负例，负例必须判 miss）：

| 模型 | 通过 | 召回均值 |
|---|---|---|
| 确定性桩（不联网） | 14/14 | 91.7% |
| 本地 Qwen2.5-0.5B（llama.cpp） | 14/14 | 91.7% |

基线是 6/14。0.5B 的措辞明显更薄，但位置与拒答判断稳定——因为这两件事本来就不靠模型。

## 结构图 spec

`visual` 命令把 `RepoMap` 转成 [AI Graph](https://github.com/leongaooo/ai-graph) 的 VisualSpec v0.2，`view.grammar` 用 `layers`。为什么是这一对：CodeDigger 的每条结论必须回到 `path + 行号` 并经 `citation.ts` 校验，AI Graph 的每个 `supported` 项必须回到 `source + locator(textHash) + excerpt`——同一种“不许编造”的约束，中间缺的只是格式转换器。

做法是把 `repomap.json` 自己当证据源：先序列化成稳定文本，再按行定位每个模块条目和每条依赖，算出 `textHash`。所以图上“eval 有 68 个文件”这句话能回指到 `repomap.json` 的具体行，而索引本身没算错什么。

```bash
node --experimental-sqlite dist/cli/index.js visual --repo <路径> --out-dir <目录> [--map-uri sources/repomap.json]
```

写出 `repomap.json` 与 `<id>.visual.json`，不碰数据库。`--map-uri` 用来在 spec 里写相对路径，方便把 spec 和快照一起提交到别的仓库。

门禁、编译、证据查询都在 AI Graph 侧：`node tools/runtime/cli.mjs validate|compile|query`。示例产物见 ai-graph 仓库的 `demos/codebase-layers/`。

### 三周路线（`cards/plan.html`）

71 张卡解决"要不要读"，这一页解决"先读哪个、什么时候算读完"。10 个仓库分三周、每周约 4 小时：

- **第 1 周**（5 个、2,746 行、约 2 小时）：clsx 44 行 → nanoid → ofetch → ky → immer。全部 3,000 行以内，一个下午能读完，作用是校准"读完一个库"的手感。
- **第 2 周**（4 个、11,741 行、约 5 小时）：preact → pinia → h3 → hono。都是"有东西在流动"的库，跟着一次调用走完整条路。
- **第 3 周**（1 个、11,017 行、约 4.6 小时）：vite。只放一个——放两个就是"计划后半段必然拖延"。

每张卡底部还有两件事：**并排读**（这张卡参与的对读组，26 张卡有）与**读完这张，下一步**（按投入排出的前后各两张，只按时间相邻，不编造"相关度"）。

发布前跑四道闸门，前两道查的不是同一件事：`tools/audit-cards.mjs` 查证据在不在（路径、行数、分钟数自洽），`tools/audit-recs.mjs` 查推荐值不值得信（先读的是不是测试/生成文件、主体与先读分家有没有解释、标题与正文是不是同一份文件、卡上的版本与 npm 上的是不是一个包）。后者是 v69 补的——v62–v66 修的十几处错，前者一处都没报出来。

全站内链由 `node tools/linkcheck.mjs` 兜底：它是第 94 个页面时才必须有的闸门——74 个卡页、17 个对读页、每页十几条链接，手点根本点不完，而一条坏链对读者的意思是"这站没维护"。

每步配一个**读完标准**：一句话，必须能指到文件。写不出来就是没读懂。另给"只有 3 小时"的最小版（前 6 个、6,430 行）。zod / tailwindcss / esbuild 明确写在"没选的"里，理由是够用线 13k–16k 行、放进来计划会死；prisma / pnpm / biome 三个大仓另有专段——前两个够用线 5 小时与 7.5 小时，pnpm 虽然只要 1.7 小时但只覆盖"配置怎么读"，都不进三周。

### 分享图与开放数据

- **`web/og.png`**（1200×630）由 `node tools/og.mjs` 渲染：OG 图里的字必须一个不差，所以不用文生图，用 HTML + Chrome 截图，规则版本变了重出即可。全站页面都带 `og:*` 与 `twitter:*`（`ogMeta()` 在 `src/cards/page.ts`）。
- **`web/cards/data.json`**：71 张卡的结构化版本（形态、文件/行数、够用线、主体路径、五条判断的 claim/detail/evidence），生成卡库时顺带写出，`CC BY 4.0`。数字页底部有下载入口。
  - 注意：埋的坑是**中国内地抓取**——`og:image` 指向 `codedigger.leongao.me`（Vercel hkg1），内地直连超时，掘金/微信抓图大概率失败。等有内地可达域名或香港中转再切，别以为是标签写错了。

## 已知限制

- **只读**。不改代码、不提 PR、不生成补丁，这是产品边界也是安全边界。
- **小模型**。0.5B 能组织句子，但写不出漂亮的解释，复杂推理题会答得平。
- **指代型追问较弱**。「其中最大的那个呢」这类问题仍可能跑偏。
- **索引是全量重建**。还没做增量索引，大仓库首次建索引要等。
- **中文提问效果最好**。英文提问能用，但检索词扩展是按中文设计的。
- **运行机器只有 3GB 内存（1GB swap）**——这是硬约束，不升配，也不再讨论。实测已经能装下 prisma 这种 12,941 文件 / 123,642 块的仓库：索引改成"读一个文件、切块、立刻落盘、丢掉正文"之后，峰值内存 304MB → 152MB（本地同一台机器复测，耗时 11.6s → 13.4s），`DEFAULT_LIMITS` 随之抬到 40,000 文件 / 400,000 块。之前把 prisma / pnpm / biome 挡在门外的是 `maxChunks: 80000` 这道闸，不是内存——这一点先前的判断是错的，记录在这里。

## 目录

```
src/
  index/       遍历、符号级切分、repo map
  store/       SQLite + FTS5
  retrieve/    检索、意图识别、相关性闸门
  answer/      编排、出处校验、叙事句
  model/       模型适配层（本地 / 桩）
  server/      HTTP、SSE、多仓、快照
  visual/      RepoMap → VisualSpec（交给 AI Graph 渲染）
  cli/         命令行
web/           前端（无框架，原生 JS + SSE）
eval/          评估集
docs/          架构与截图
```

## License

[MIT](LICENSE)