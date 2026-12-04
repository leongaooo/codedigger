import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import type { RepoMap, RepoModule } from '../schema/types.js';
import { moduleOf, type SourceFile } from './walk.js';

const LAYER_OF: Record<string, RepoModule['layer']> = {
  tools: 'core', src: 'core', lib: 'base', runtime: 'core', schema: 'core',
  eval: 'app', docs: 'docs', art: 'asset', assets: 'asset', examples: 'asset',
  demos: 'asset', showcase: 'asset', templates: 'asset', root: 'other',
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
  for (const f of files) {
    if (!f.path.endsWith('.mjs') && !f.path.endsWith('.ts') && !f.path.endsWith('.js')) continue;
    const base = f.path.split('/').pop() ?? '';
    if (/^(cli\.mjs|cli\.ts|index\.mjs|index\.ts|main\.mjs|server\.mjs|mcp-server\.mjs)$/.test(base)) {
      add(moduleOf(f.path), f.path);
    }
  }
  return entries;
}

/** 模块摘要：优先取该模块 README 首个非标题段落，其次取模块内首条文档 */
function summarize(root: string, mod: string, files: SourceFile[]): string {
  const readme = files.find((f) => f.path === `${mod}/README.md`) ?? files.find((f) => f.path.toLowerCase() === `${mod.toLowerCase()}/readme.md`);
  const source = readme ?? files.find((f) => f.path.startsWith(`${mod}/`) && f.kind === 'doc');
  if (source) {
    for (const line of source.text.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('```') || t.startsWith('|') || t.startsWith('>')) continue;
      return t.replace(/[*`]/g, '').slice(0, 90);
    }
  }
  if (mod === 'root') return '仓库根目录零散文件';
  return `${mod} 模块`;
}

/** 提取相对 import 并解析到仓库内路径 */
function importsOf(file: SourceFile): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(|require\s*\()\s*['"](\.{1,2}\/[^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(file.text))) {
    const spec = m[1];
    const baseDir = dirname(file.path);
    let resolved = normalize(join(baseDir, spec)).replace(/\\/g, '/');
    resolved = resolved.replace(/^\.\//, '');
    out.push(resolved);
  }
  return out;
}

function resolveToFile(spec: string, allPaths: Set<string>): string | undefined {
  const candidates = [spec, `${spec}.mjs`, `${spec}.js`, `${spec}.ts`, `${spec}.tsx`, `${spec}/index.mjs`, `${spec}/index.js`, `${spec}/index.ts`];
  return candidates.find((c) => allPaths.has(c));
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
    for (const spec of importsOf(f)) {
      const target = resolveToFile(spec, allPaths);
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
  for (const mod of modules) {
    mod.dependsOn = [...new Set(edges.filter((e) => e.from === mod.name).map((e) => e.to))];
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