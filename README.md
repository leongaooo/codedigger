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
| 模型接入 | ⚠️ | 默认确定性抽取桩；OpenAI 兼容适配器待接 |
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

## 状态

M0/M1 已完成（骨架、索引、repo map）；M2 检索与闸门打磨中；M3 评估集已建立并在迭代。详见 `docs/architecture.md`。
