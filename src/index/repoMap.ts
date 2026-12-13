import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import type { RepoMap, RepoModule } from '../schema/types.js';
import { moduleOf, type SourceFile } from './walk.js';
import { importsOfFile, resolveAny, parseGoModule, javaPackageIndex, type Lang } from './lang.js';

const SIDE_MODULE = /^(test|tests|__tests__|testdata|e2e|benchmarks?|playground|examples?|fixtures?|demos?|vendor|third[_-]?party|mocks?)$/i;

const LAYER_OF: Record<string, RepoModule['layer']> = {
  root: 'other', tools: 'core', src: 'core', lib: 'base', runtime: 'core', schema: 'core',
  eval: 'app', docs: 'docs', art: 'asset', assets: 'asset', examples: 'asset',
  demos: 'asset', showcase: 'asset', templates: 'asset',
};

/** 从 package.json scripts 与常见命名推断入口文件 */
function detectEntries(root: string, files: SourceFile[]): Map<string, string[]> {
  const entries = new Map<string, string[]>();
  const add = (mod: string, path: string) => {
    const list = entries.get(mod) ?? [];
    if (!list.includes(path)) list.push(path);
    entries.set(mod, list);
  };

  const pkgPath = join(root, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> };
      for (const cmd of Object.values(pkg.scripts ?? {})) {
        const m = /node\s+([\w./-]+\.(?:mjs|js|cjs|ts))/.exec(cmd);
        if (m && existsSync(join(root, m[1]))) add(moduleOf(m[1]), m[1]);
      }
    } catch {
      /* package.json 非法则跳过 */
    }
  }
  const PRIORITY = ['cli', 'main', 'server', 'mcp-server', 'index'];
  const SAMPLE_DIR = /(^|\/)(template|templates|example|examples|demo|demos|playground|fixture|fixtures|test|tests|__tests__|e2e)([-_/]|$)/;
  for (const f of files) {
    if (f.kind !== 'code') continue;
    if (SAMPLE_DIR.test(f.path)) continue;
    // Go 的入口也叫 main（main.go），Python 常见 manage.py / __main__.py，统一按文件名认
    const base = (f.path.split('/').pop() ?? '').replace(/\.[^./]+$/, '');
    if (PRIORITY.includes(base)) add(moduleOf(f.path), f.path);
  }
  // 同一模块多个候选时：先看文件名优先级，再看路径深浅，避免选中 playground 里的示例 index
  for (const [mod, list] of entries) {
    list.sort((a, b) => {
      const pa = PRIORITY.indexOf((a.split('/').pop() ?? '').replace(/\.(mjs|ts|js)$/, ''));
      const pb = PRIORITY.indexOf((b.split('/').pop() ?? '').replace(/\.(mjs|ts|js)$/, ''));
      if (pa !== pb) return pa - pb;
      return a.split('/').length - b.split('/').length;
    });
    entries.set(mod, list);
  }
  return entries;
}

/** README 里第一段像说明文字的句子；跳过标题、代码块、表格、徽章、链接列表 */
const SHELL_LINE = /^(\$\s*)?(npm|npx|pnpm|yarn|bun|node|deno|git|docker|curl|wget|cd|cp|mv|make|bundle|composer|go|python3?|pip)\b/;
const BADGE = /^\[!\[/;

/** README 里第一段真正的说明文字：跳过徽章、命令、代码、表格、链接列表，按句子截断 */
function firstParagraph(text: string): string | undefined {
  const blocks = text.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    // 整体像代码块 / 表格 / 引用 / HTML
    if (/^```|^~~~|^\||^>|^<|^!\[|^#/.test(lines[0])) continue;
    if (lines.every((line) => /^[-*+]\s/.test(line))) continue;
    if (lines.every((line) => SHELL_LINE.test(line) || /^https?:\/\//.test(line))) continue;
    if (lines.every((line) => /^\[[^\]]+\]\([^)]+\)$/.test(line))) continue;
    // 版本公告不是职责说明：gin 的 README 第一段就是 "We're excited to announce the release of Gin 1.12.0!"
    const announce = /announce|released?|changelog|发布|升级/i;
    const joined = lines
      .filter((line) => !/^[-*+]\s/.test(line) && !BADGE.test(line))
      .join(' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*`_]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (joined.length < 12) continue;
    if (announce.test(joined) && /\d+\.\d+\.\d+/.test(joined)) continue;
    // 以命令或路径开头的段落不是说明句
    if (SHELL_LINE.test(joined) || /^https?:\/\//.test(joined)) continue;
    // 按句号断句；第一句太短（比如「Install.」）就并上第二句
    const sentences = joined.split(/(?<=[。．.！!？?]\s*)/).map((part) => part.trim()).filter(Boolean);
    let out = sentences[0] ?? joined;
    if (out.length < 24 && sentences.length > 1) out = `${out} ${sentences[1]}`;
    out = out
      // 「pronounced /viːt/」这类读音注记对了解职责没有帮助
      .replace(/\s*\([^)]*\/[^)]*\)/g, '')
      .replace(/\s+/g, ' ')
      .replace(/[：:，,；;]$/, '')
      .trim();
    // 太短的多半是「Then follow the prompts!」这种操作提示，不是职责说明
    if (out.length < 30) continue;
    if (out.length <= 90) return out;
    // 截断优先落在空格处，别把单词劈成 "addi…"
    const cut = out.slice(0, 88);
    const space = cut.lastIndexOf(' ');
    return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[，,、\s]+$/, '')}…`;
  }
  return undefined;
}

/** walkRepo 可能不保留全文（大仓库），需要时按 absPath 重读一次即丢 */
function textOf(f: SourceFile): string {
  if (f.text) return f.text;
  if (!f.absPath) return '';
  try {
    return readFileSync(f.absPath, 'utf8');
  } catch {
    return '';
  }
}

function summarize(root: string, mod: string, files: SourceFile[]): string {
  // 用 moduleOf 反查，而不是按 `模块名/` 前缀切：
  // Java 的模块是业务包（owner），路径却是 src/main/java/.../owner/，前缀对不上
  const inMod = files.filter((f) => moduleOf(f.path) === mod);
  const readme = inMod.find((f) => /(^|\/)readme\.(md|markdown)$/i.test(f.path));
  if (readme) {
    const para = firstParagraph(textOf(readme));
    if (para) return para;
  }
  if (mod === 'root') return `仓库根目录 ${inMod.length} 个文件`;
  const javaN = inMod.filter((f) => f.path.endsWith('.java')).length;
  if (javaN > 0 && javaN === inMod.length) return `${javaN} 个 Java 文件`;
  const prefix = `${mod}/`;
  const subdirs = new Map<string, number>();
  for (const f of inMod) {
    const rest = f.path.startsWith(prefix) ? f.path.slice(prefix.length) : f.path;
    if (!rest.includes('/')) continue;
    const seg = rest.split('/')[0];
    subdirs.set(seg, (subdirs.get(seg) ?? 0) + 1);
  }
  const top = [...subdirs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
  return top.length > 0
    ? `${inMod.length} 个文件，主要集中在 ${top.join('、')}`
    : `${inMod.length} 个文件，平铺在模块根目录`;
}

/** go.mod 的 module 名：Go 的包路径要减掉它才能落回仓库目录 */
export function readGoModule(root: string): string | null {
  const p = join(root, 'go.mod');
  if (!existsSync(p)) return null;
  try {
    return parseGoModule(readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/** 提取本文件引用的仓库内路径；语言决定解析方式，文档与配置没有引用 */
export function importsOf(file: SourceFile, goModule: string | null = null): string[] {
  if (!file.lang) return [];
  return importsOfFile(file.path, textOf(file), file.lang, goModule);
}

/** 按语言补全后缀与包入口；lang 缺省按 JS/TS 处理，保持既有调用不变 */
export function resolveToFile(spec: string, allPaths: Set<string>, lang: Lang = 'ts'): string | undefined {
  return resolveAny(spec, allPaths, lang, undefined);
}

export function buildRepoMap(repoId: string, revision: string, root: string, files: SourceFile[]): RepoMap {
  const byModule = new Map<string, SourceFile[]>();
  for (const f of files) {
    const mod = moduleOf(f.path);
    const list = byModule.get(mod) ?? [];
    list.push(f);
    byModule.set(mod, list);
  }
  const entries = detectEntries(root, files);
  const allPaths = new Set(files.map((f) => f.path));
  const goModule = readGoModule(root);
  // Java 的 import 是全类名，得先扫一遍 package 声明才能落到文件
  const javaIdx = javaPackageIndex(files.filter((f) => f.path.endsWith('.java')));
  // Go 引用的是包目录而不是文件，先把「目录 → 首个源码文件」建好，否则这些边全落空
  const dirFirst = new Map<string, string>();
  const looksTest = (p: string) => /_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
  for (const f of files) {
    if (f.kind !== 'code') continue;
    const slash = f.path.lastIndexOf('/');
    const dir = slash > 0 ? f.path.slice(0, slash) : '';
    if (!dir) continue;
    const cur = dirFirst.get(dir);
    if (!cur || (looksTest(cur) && !looksTest(f.path))) dirFirst.set(dir, f.path);
  }

  const modules: RepoModule[] = [...byModule.entries()].map(([name, modFiles]) => ({
    name,
    dir: name === 'root' ? '.' : `${name}/`,
    summary: summarize(root, name, files),
    entryFiles: (entries.get(name) ?? []).slice(0, 3),
    dependsOn: [],
    layer: LAYER_OF[name] ?? 'other',
    fileCount: modFiles.length,
    lineCount: modFiles.reduce((n, f) => n + f.lines, 0),
  }));

  // 依赖边：文件级 import 聚合到模块
  const edgeMap = new Map<string, { from: string; to: string; kind: 'imports' | 'uses'; evidence: string }>();
  for (const f of files) {
    if (f.kind !== 'code') continue;
    const from = moduleOf(f.path);
    for (const spec of importsOf(f, goModule)) {
      const target = f.lang ? resolveAny(spec, allPaths, f.lang, dirFirst, javaIdx) : undefined;
      if (!target) continue;
      const to = moduleOf(target);
      if (to === from) continue;
      const key = `${from}->${to}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, { from, to, kind: 'imports', evidence: `${f.path} → ${target}` });
      }
    }
  }
  const edges = [...edgeMap.values()];
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const e of edges) {
    outgoing.set(e.from, (outgoing.get(e.from) ?? 0) + 1);
    incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  }
  for (const mod of modules) {
    mod.dependsOn = [...new Set(edges.filter((e) => e.from === mod.name).map((e) => e.to))];
  }

  // 层：先看固定命名，再按「有没有入口 / 被依赖程度」推断，避免一片 other
  for (const mod of modules) {
    const fixed = LAYER_OF[mod.name];
    if (fixed) { mod.layer = fixed; continue; }
    // 测试、示例、演练场不是产品模块，别标成应用层
    if (SIDE_MODULE.test(mod.name.split('/').pop() ?? mod.name)) { mod.layer = 'other'; continue; }
    const modFiles = byModule.get(mod.name) ?? [];
    const hasCode = modFiles.some((f) => f.kind === 'code');
    if (!hasCode) {
      mod.layer = modFiles.some((f) => f.kind === 'doc') ? 'docs' : 'asset';
      continue;
    }
    if (mod.entryFiles.length > 0) { mod.layer = 'app'; continue; }
    const inc = incoming.get(mod.name) ?? 0;
    const out = outgoing.get(mod.name) ?? 0;
    mod.layer = inc >= 3 && inc > out ? 'core' : out === 0 ? 'base' : 'app';
  }

  return {
    repoId,
    revision,
    indexedAt: new Date().toISOString(),
    modules: modules.sort((a, b) => b.lineCount - a.lineCount),
    edges,
    stats: {
      files: files.length,
      chunks: 0,
      lines: files.reduce((n, f) => n + f.lines, 0),
    },
  };
}

export function repoMapToMarkdown(map: RepoMap): string {
  const lines: string[] = [];
  lines.push(`# ${map.repoId} 仓库结构报告`, '');
  lines.push(`版本 \`${map.revision}\` · 索引于 ${map.indexedAt}`);
  lines.push(`规模：${map.stats.files} 文件 / ${map.stats.lines} 行 / ${map.stats.chunks} 代码块`, '');
  lines.push('## 模块清单', '');
  lines.push('| 模块 | 层 | 文件 | 行数 | 入口 | 职责 |');
  lines.push('|---|---|---|---|---|---|');
  for (const m of map.modules) {
    lines.push(`| ${m.name} | ${m.layer} | ${m.fileCount} | ${m.lineCount} | ${m.entryFiles[0] ?? '—'} | ${m.summary} |`);
  }
  lines.push('', '## 模块依赖', '');
  if (map.edges.length === 0) lines.push('无跨模块依赖。');
  for (const e of map.edges) lines.push(`- ${e.from} → ${e.to}（${e.kind}，证据：${e.evidence}）`);
  lines.push('');
  return lines.join('\n');
}