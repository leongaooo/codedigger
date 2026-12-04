# ai-graph 仓库结构报告

版本 `d1db156` · 索引于 2026-12-04T12:25:34.215Z
规模：201 文件 / 51804 行 / 1221 代码块

## 模块清单

| 模块 | 层 | 文件 | 行数 | 入口 | 职责 |
|---|---|---|---|---|---|
| eval | app | 68 | 29277 | eval/run-eval.mjs | 30 个 fixture 测三件事： |
| tools | core | 42 | 9306 | tools/pipeline.mjs | Builds a small set of “human” SVG symbols from @opeepsfun/open-peeps and writes them into: |
| demos | asset | 19 | 4489 | — | 四个 demo 共用同一套 MCP 工具，不允许为单个 demo 写专用工具。 |
| assets | asset | 32 | 3624 | — | Motif = a reusable SVG <symbol> (people / objects / backgrounds) referenced via <use>. |
| art | asset | 4 | 1893 | — | art 模块 |
| root | other | 11 | 1331 | — | 仓库根目录零散文件 |
| docs | docs | 8 | 980 | — | 已落地（本次开发）： |
| showcase | asset | 7 | 463 | — | showcase 模块 |
| examples | asset | 8 | 259 | — | examples 模块 |
| schema | core | 1 | 157 | — | schema 模块 |
| templates | asset | 1 | 25 | — | templates 模块 |

## 模块依赖

- demos → tools（imports，证据：demos/incident-state/verify-downgrade.mjs → tools/runtime/validate.mjs）
- eval → tools（imports，证据：eval/run-eval.mjs → tools/runtime/validate.mjs）
