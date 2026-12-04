# 码探 CodeDigger

只读的**代码仓库理解 Agent**。对指定本地仓库提问，检索代码与文档，返回**带文件行号出处、可核对**的结构化结论；检索不到就明确说找不到，不编造出处。

> 首期定位：链路与模型解耦的工程证据项目。检索 / 编排 / 出处校验 / 评估四段自持，模型可替换（本地小模型或外部 API）。

## 能力

| 能力 | 现在 | 说明 |
|---|---|---|
| 仓库索引 | ✅ | 遍历文件、符号级切分、SQLite + FTS5 落库，绑定 git revision |
| 结构报告（repo map） | ✅ | 模块清单、层级、入口、跨模块依赖，输出 JSON + Markdown |
| 检索 | ✅ | FTS5 bm25 + 结构加权 + 相关性闸门（不足则弃答） |
| 出处校验 | ✅ | 确定性回读真实文件核对路径/行号/片段，不信任生成结果 |
| 问答卡片 | ✅ | AnswerCard 结构化输出，结论与出处分列 |
| 诊断建议 | ⚠️ | 仅在存在已校验出处时给出文字方向，不生成补丁 |
| 模型接入 | ✅ | 本机 llama.cpp + Qwen2.5-0.5B，无外部服务 |
| Web / App | ⏳ | 前端原型已完成，接后端排在后续 |

## 快速开始

```bash
npm install
npx tsc -p tsconfig.json

# 建索引（示例语料：ai-graph）
node --experimental-sqlite dist/cli/index.js index --repo ~/GitHub/ai-graph

# 看结构报告
node --experimental-sqlite dist/cli/index.js map
node --experimental-sqlite dist/cli/index.js map --format=md

# 提问
node --experimental-sqlite dist/cli/index.js ask "MCP 服务暴露了哪些工具？" --repo ~/GitHub/ai-graph

# 跑评估
node --experimental-sqlite dist/cli/index.js eval --repo ~/GitHub/ai-graph
```

产物落在 `out/`：`index.db`、`repomap.json`、`repomap.md`、`eval-report.md`。
升级到使用文件路径词元和中文二字词元的版本后，请重新运行 `index`；旧索引没有这些词元。

## 设计约束

1. **只读**：不写回仓库、不提 PR、不生成补丁。
2. **出处确定性**：模型不产出文件路径与行号；位置全部来自检索命中，再由 `citation.ts` 回读真实文件校验，校验不过则该结论降级或丢弃。
3. **负例优先**：检索不到时输出 `miss`，宁可少答不可编造。
4. **零运行时依赖**：只用 Node 22 内置能力（`node:sqlite`、`node:test`）。
5. **模型可替换**：`ModelAdapter` 接口隔离，换模型不改检索、出处、评估。

## 目录

```
src/
  schema/types.ts    产物 schema（AnswerCard / RepoMap / Issue）
  index/             遍历、切分、repo map
  store/db.ts        SQLite + FTS5
  retrieve/search.ts 检索与相关性闸门
  answer/            编排与确定性出处校验
  model/adapter.ts   模型适配层
  cli/index.ts       命令行
eval/questions.json  评估集（含负例）
out/                 产物
```

## 本地模型

模型跑在本机，不经过任何外部服务：llama.cpp 起一个只监听 `127.0.0.1` 的服务，仓库内容不出机器。

```bash
brew install llama.cpp                                  # 一次性
# 模型放 models/（已进 .gitignore，不进仓库）
curl -L -o models/qwen2.5-1.5b-instruct-q4_k_m.gguf \
  https://hf-mirror.com/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf

sh scripts/serve-model.sh                               # 起服务，默认 8080
node --experimental-sqlite dist/cli/index.js ask "<问题>" --repo <仓库>
```

不传 `--model` 时会自动探测本机 8080 是否在跑模型：在跑就用本地模型，没在跑就回退到确定性桩（`--model=extractive` 强制桩）。
模型只负责组织措辞，文件名与行号仍由检索给出，再由 `citation.ts` 回读真实文件校验；小模型答不出时降级为「只报位置、不给结论」，不硬编。

## 评估结果

`eval/questions.json` 14 条（10 正例 + 4 负例，负例必须判 miss）：

| 模型 | 通过 | 召回均值 | 报告 |
|---|---|---|---|
| 确定性桩（不联网） | 14/14 | 91.7% | `out/eval-report-extractive.md` |
| 本地 Qwen2.5-1.5B（默认，llama.cpp） | 14/14 | 91.7% | `out/eval-report-local.md` |
| 本地 Qwen2.5-0.5B（轻量档） | 14/14 | 91.7% | 同上口径，措辞更薄 |

基线为 6/14。1.5B 能稳定给出 2–3 条带出处的结论；0.5B 常只能给位置。换模型只换 `models/` 里的文件，链路不变。

## 本地 Web

```bash
node --experimental-sqlite dist/cli/index.js serve --repo ~/GitHub/ai-graph --port 4173
# 浏览器打开 http://127.0.0.1:4173
```

只监听 `127.0.0.1`，只读。页面：仓库标识 + 提问框 + 结论卡（状态/概述/结论/出处/技术详情）+ 右侧仓库结构；暗色为默认，可切亮色。

## 状态

M0–M4 已完成：索引、repo map、检索闸门、出处校验、评估集、本机模型、Web 界面，并已在服务器上跑通公网访问（nginx 子路径 + systemd 双服务）。详见 `docs/architecture.md`。
