/**
 * 判定卡的事实层：只产出可核查的硬数据，不做任何解读。
 * 解读在 judge/index.ts 里由模型完成，且必须受这里的事实约束。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { RepoMap } from '../schema/types.js';
import type { ConsensusFacts } from './consensus.js';
import type { StarGrowth } from './snapshots.js';
import { walkRepo, moduleOf, countOtherLangs } from '../index/walk.js';
import { importsOf, resolveToFile, readGoModule } from '../index/repoMap.js';
import { resolveAny, javaPackageIndex } from '../index/lang.js';

/** 会引入安装期副作用的脚本名 */
const RISKY_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish'];

/** 这些依赖一律视为运行时依赖（即使写在 devDependencies） */
const IGNORED_DEPS = new Set(['typescript', '@types/node']);

export interface PkgFacts {
  name: string | null;
  /** package.json 所在目录，相对仓库根；根目录为 null。前后端分离仓库里它常在 src/ 下 */
  dir: string | null;
  /** bin 字段里真实存在的可执行文件（相对仓库根）。CLI 的真正入口在这里，不在 src/index */
  binPaths: string[];
  version: string | null;
  license: string | null;
  kind: 'library' | 'cli' | 'app' | 'unknown';
  runtimeDeps: string[];
  peerDeps: string[];
  devDepCount: number;
  riskyScripts: string[];
  engines: string | null;
  moduleType: string | null;
  publishedFiles: string[] | null;
  hasTypes: boolean;
  workspaces: boolean;
  hasBuildOutput: boolean;
  /** 包定义来自哪个生态：决定措辞该说 package.json 还是 go.mod，别拿 npm 的口径套 Go */
  ecosystem?: 'npm' | 'go' | 'python' | 'rust' | 'java';
  /** 根包标了 private 就没法 npm i 根包，只能装子包——这是真实会踩的坑 */
  private?: boolean;
  /** workspaces 声明的原始 glob（`pkgs/*`、`packages/*`…）：目录名不叫 packages 时唯一可靠的线索 */
  workspaceGlobs?: string[];
  /** 子包清单（monorepo 才有）：第 3 条判断要指名"哪些子包真的是内容" */
  subPackages?: { dir: string; name: string | null; lines: number; private: boolean }[];
}

export interface HealthFacts {
  /** false 表示 git 历史不完整（浅克隆等），此时任何"活跃度"结论都不成立 */
  available: boolean;
  reason: string | null;
  lastCommitDays: number | null;
  commits90d: number | null;
  commits365d: number | null;
  totalCommits: number | null;
  contributors: number | null;
  topContributor: string | null;
  topContributorShare: number | null;
  lastTag: { name: string; days: number } | null;
  tagCount: number;
  majorVersions: number;
}

export interface CoreModuleFact {
  name: string;
  dir: string;
  layer: string;
  fileCount: number;
  lineCount: number;
  summary: string;
  entryFiles: string[];
  /** 被其它模块引用的次数：核心程度的硬指标 */
  inDegree: number;
}

/**
 * 仓库形态：决定"核心"该怎么定义、判定卡该怎么措辞。
 * 一个脚本集仓库和一个 npm 库，"该抄哪一段"的答案完全不同。
 */
export type RepoShape = 'library' | 'cli' | 'monorepo' | 'script-collection' | 'app' | 'unsupported';

/** 骨架不是"最大的那几个"，而是"按什么顺序读" */
export interface CoreFacts {
  /** 先读：薄但被普遍依赖的数据契约/工具层 */
  foundation: CoreModuleFact[];
  /** 主体：真正承担逻辑的模块 */
  main: CoreModuleFact[];
  /** 入口文件（从哪开始跑） */
  entries: { path: string; module: string }[];
}

/**
 * 文件级关键节点：模块级图对扁平结构（src/ 下十几个文件）是空的，
 * 用户真正要问的"核心实现在哪个文件"必须在这一层回答。
 */
export interface FileFact {
  path: string;
  lines: number;
  /** 被仓库内其它文件引用的次数 */
  inDegree: number;
  /** 它引用了多少个文件 */
  outDegree: number;
}

/** README 自述：只是"它说自己是什么"，必须与代码事实分开引用 */
export interface ReadmeFact {
  path: string;
  title: string | null;
  /** 去掉徽章、图片、HTML 后的正文首段 */
  lead: string;
  /**
   * 仓库自己的表态：README 里明确写"已弃用 / 进入维护模式"。
   * 这比 star 数和推送时间更能决定"敢不敢依赖"，而且是被维护者亲自说出口的。
   */
  standing: { kind: 'deprecated' | 'maintenance'; quote: string } | null;
}

export interface JudgeFacts {
  repoId: string;
  shape: RepoShape;
  shapeEvidence: string[];
  revision: string;
  root: string;
  size: { files: number; chunks: number; lines: number; modules: number };
  core: CoreFacts;
  /** 文件级关键节点：模块图为空时（扁平 src/）唯一能回答"核心在哪"的证据 */
  files: { key: FileFact[]; largest: FileFact[] };
  /**
   * 「先读哪一份」的唯一答案：卡面标题、第 2 条判断都用它。
   * 分开算过一次，结果标题说「最重的是 A」、正文说「先读 B」——两处口径必须同一个来源。
   */
  readFirst: { path: string; lines: number; inDegree: number; inMain: boolean } | null;
  pkg: PkgFacts | null;
  health: HealthFacts | null;
  readme: ReadmeFact | null;
  /** 有 deno.json：Deno / JSR 项目，按模块分包，npm 那套单一入口口径不适用 */
  hasDeno?: boolean;
  /** 外部共识（star/fork/归档状态），拿不到时为 null，不做补偿性推测 */
  consensus: ConsensusFacts | null;
  /** star 增速：需要至少两天的快照，否则为 null */
  starGrowth: StarGrowth | null;
  /** 对外导出名：用户一眼就能看出这个包提供什么能力 */
  exportsTop: string[];
  warnings: string[];
  /** 不索引但认得出的语言统计：读不了也要说清"这是个 Go 仓库"，否则用户不知道自己在看什么 */
  otherLangs?: { lang: string; count: number }[];
}

function git(root: string, args: string[], timeout = 20000): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function num(s: string | null): number | null {
  if (s === null || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 判断包形态：库 / CLI / 应用仓 */
/**
 * bin 必须指向真实存在的文件才算 CLI 证据：光有字段可能是给打包器占位的。
 * 同时把路径留下来，CLI 的阅读入口要用它，而不是 src/index.ts。
 */
function binPathsOf(pkg: Record<string, unknown>, pkgRoot: string): string[] {
  const raw =
    typeof pkg.bin === 'string'
      ? [pkg.bin]
      : pkg.bin && typeof pkg.bin === 'object'
        ? Object.values(pkg.bin as Record<string, string>)
        : [];
  return raw
    .filter((b): b is string => typeof b === 'string' && existsSync(join(pkgRoot, b)))
    .map((b) => b.replace(/^\.\//, ''));
}

function detectKind(
  pkg: Record<string, unknown>,
  binPaths: string[],
  hasRootIndex: boolean,
): PkgFacts['kind'] {
  const binReal = binPaths.length > 0;
  const hasExportsField = pkg.exports !== undefined;
  const hasEntryField = pkg.main !== undefined || pkg.module !== undefined;
  // 有 bin 又没有 exports（也没有 main）的包，用户是敲命令用的。
  // 但 pino 这种「库 + 附带一个 CLI」的包不能判成命令行工具：它有 main，
  // 99% 的人是 import 它当日志库用，install 完敲 pino 只是附带能力。
  const binOnly = binReal && !hasExportsField && !hasEntryField && !hasRootIndex;
  if (binOnly) return 'cli';
  if (hasExportsField || hasEntryField) return 'library';
  // express 5 的 package.json 里没有 main，靠 Node 的默认入口 index.js 被人 require。
  // 只认字段不认文件，会把 Node 最有名的框架判成"脚本集合"，这是硬伤。
  if (hasRootIndex) return 'library';
  if (binReal) return 'cli';
  if (pkg.private === true) return 'app';
  return 'unknown';
}

/**
 * 找 package.json。前后端分离与 Angular/Next 类仓库常把它放在 src/、app/、client/ 下，
 * 只读根目录会把这类仓库报成"没有 package.json，装法未知"，然后自相矛盾。
 */
const PKG_DIRS = ['', 'src', 'app', 'web', 'frontend', 'client', 'packages'];

function locatePkg(root: string): { file: string; dir: string | null; base: string } | null {
  for (const d of PKG_DIRS) {
    const base = d ? join(root, d) : root;
    const file = join(base, 'package.json');
    if (existsSync(file)) return { file, dir: d || null, base };
  }
  return null;
}


/**
 * monorepo 的子包清单：只列真的带 package.json 的子目录，并把行数从纯代码行聚合里取。
 * 作用是让第 3 条判断能指名"哪些子包是内容、哪些是适配"，而不是所有多包仓库说同一句。
 */

/**
 * workspaces 的原始 glob。date-fns 的包在 pkgs/、drizzle 的包直接平铺在根目录，
 * 只看目录名会以为「这仓库没拆包」，第 3 条就会建议装一个叫 @date-fns/root 的壳。
 */
function readWorkspaceGlobs(root: string, raw: { workspaces?: unknown }): string[] {
  const out: string[] = [];
  const w = raw.workspaces;
  if (Array.isArray(w)) out.push(...w.filter((x): x is string => typeof x === 'string'));
  else if (w && typeof w === 'object' && Array.isArray((w as { packages?: unknown }).packages)) {
    out.push(...((w as { packages: unknown[] }).packages).filter((x): x is string => typeof x === 'string'));
  }
  for (const f of ['pnpm-workspace.yaml', 'pnpm-workspace.yml']) {
    const y = join(root, f);
    if (!existsSync(y)) continue;
    let inPkgs = false;
    for (const line of readFileSync(y, 'utf8').split('\n')) {
      if (/^packages:\s*$/.test(line)) { inPkgs = true; continue; }
      if (!inPkgs) continue;
      const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*$/.exec(line);
      if (m) out.push(m[1].trim());
      else if (/^\S/.test(line)) inPkgs = false;
    }
  }
  return [...new Set(out)];
}

function readSubPackages(
  root: string,
  code: Map<string, { lines: number; files: number }>,
  globs: string[] = [],
): { dir: string; name: string | null; lines: number; private: boolean }[] {
  const groupSet = new Set(
    readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^(packages?|pkgs?|libs?|modules?|apps?|crates?|plugins?)([-_].*)?$/.test(d.name))
      .map((d) => d.name),
  );
  // workspaces glob 里的一级通配（`pkgs/*`、`drizzle-*` 这类）也要能展开
  const flatDirs = new Set<string>();
  for (const g of globs) {
    const g2 = g.replace(/^\.\//, '').replace(/\/+$/, '');
    if (g2.startsWith('!')) continue;
    const m = /^([\w@.-]+)\/\*\*?$/.exec(g2);
    if (m && !m[1].includes('*')) { groupSet.add(m[1]); continue; }
    if (/^[\w@.-]+$/.test(g2)) flatDirs.add(g2);
    const pre = /^([\w@.-]+)\*$/.exec(g2);
    if (pre) {
      try {
        for (const d of readdirSync(root, { withFileTypes: true })) {
          if (d.isDirectory() && d.name.startsWith(pre[1])) flatDirs.add(d.name);
        }
      } catch { /* noop */ }
    }
  }
  const groups = [...groupSet].sort();
  const out: { dir: string; name: string | null; lines: number; private: boolean }[] = [];
  for (const g of groups) {
    let subs: string[] = [];
    try {
      subs = readdirSync(join(root, g), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch {
      continue;
    }
    for (const sub of subs) {
      const dir = `${g}/${sub}`;
      const pj = join(root, dir, 'package.json');
      if (!existsSync(pj)) continue;
      let name: string | null = null;
      let priv = false;
      try {
        const raw = JSON.parse(readFileSync(pj, 'utf8')) as { name?: string; private?: boolean };
        name = typeof raw.name === 'string' ? raw.name : null;
        priv = raw.private === true;
      } catch {
        name = null;
      }
      // code 是按模块聚合的（moduleOf 取前两级目录），key 正好是 packages/<name>；
      // 只按前缀匹配会一个都命中不了，lines 全是 0。
      const lines = code.get(dir)?.lines ?? 0;
      out.push({ dir, name, lines, private: priv });
    }
  }
  // 根目录平铺的子包（drizzle-orm/、drizzle-kit/ 直接挂在根上）
  for (const dir of [...flatDirs].sort()) {
    if (out.some((x) => x.dir === dir)) continue;
    const pj = join(root, dir, 'package.json');
    if (!existsSync(pj)) continue;
    let name: string | null = null;
    let priv = false;
    try {
      const raw = JSON.parse(readFileSync(pj, 'utf8')) as { name?: string; private?: boolean };
      name = typeof raw.name === 'string' ? raw.name : null;
      priv = raw.private === true;
    } catch { /* noop */ }
    out.push({ dir, name, lines: code.get(dir)?.lines ?? 0, private: priv });
  }
  return out.sort((a, b) => b.lines - a.lines);
}

function readNpmPkg(root: string): PkgFacts | null {
  const located = locatePkg(root);
  if (!located) return null;
  const p = located.file;
  const pkgRoot = located.base;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  const deps = Object.keys((raw.dependencies as Record<string, string>) ?? {});
  const peer = Object.keys((raw.peerDependencies as Record<string, string>) ?? {});
  const dev = Object.keys((raw.devDependencies as Record<string, string>) ?? {});
  const scripts = (raw.scripts as Record<string, string>) ?? {};

  const risky = RISKY_SCRIPTS.filter((s) => typeof scripts[s] === 'string').map((s) => `${s}: ${scripts[s]}`);

  // 已提交构建产物：lib/dist/build 目录里存在 .js/.d.ts
  const binPaths = binPathsOf(raw, pkgRoot);

  const hasBuildOutput = ['lib', 'dist', 'build', 'es', 'esm'].some((d) => {
    const abs = join(pkgRoot, d);
    if (!existsSync(abs)) return false;
    try {
      return readdirSync(abs).some((f) => f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.d.ts'));
    } catch {
      return false;
    }
  });

  return {
    name: typeof raw.name === 'string' ? raw.name : null,
    version: typeof raw.version === 'string' ? raw.version : null,
    license: typeof raw.license === 'string' ? raw.license : null,
    dir: located.dir,
    binPaths,
    kind: detectKind(
      raw,
      binPaths,
      ['index.js', 'index.mjs', 'index.cjs'].some((f) => existsSync(join(pkgRoot, f))),
    ),
    runtimeDeps: deps.filter((d) => !IGNORED_DEPS.has(d)),
    peerDeps: peer,
    devDepCount: dev.length,
    riskyScripts: risky,
    engines: raw.engines ? JSON.stringify(raw.engines) : null,
    moduleType: typeof raw.type === 'string' ? raw.type : null,
    // pnpm 的多包仓库不在 package.json 里写 workspaces，只放一个 pnpm-workspace.yaml。
    // 只认字段的话，vite 这种最典型的 monorepo 会被判成"脚本集合"。
    workspaces:
      Boolean(raw.workspaces) ||
      existsSync(join(pkgRoot, 'lerna.json')) ||
      existsSync(join(pkgRoot, 'pnpm-workspace.yaml')) ||
      existsSync(join(pkgRoot, 'pnpm-workspace.yml')),
    workspaceGlobs: readWorkspaceGlobs(root, raw),
    publishedFiles: Array.isArray(raw.files) ? (raw.files as string[]) : null,
    hasTypes: typeof raw.types === 'string' || typeof raw.typings === 'string' || hasBuildOutput,
    hasBuildOutput,
    ecosystem: 'npm',
    private: raw.private === true,
  };
}

/**
 * Go 的包定义是 go.mod：依赖写在 require 里，版本用一个 tag 标，
 * 有没有对外命令看 cmd/ 或 main.go。这里不做模块解析，只把事实读出来。
 */
function readGoPkg(root: string): PkgFacts | null {
  const p = join(root, 'go.mod');
  if (!existsSync(p)) return null;
  let text: string;
  try {
    text = readFileSync(p, 'utf8');
  } catch {
    return null;
  }
  const module = /^module\s+(\S+)/m.exec(text)?.[1] ?? null;
  const goVersion = /^go\s+(\S+)/m.exec(text)?.[1] ?? null;

  // require 块里带 // indirect 的是间接依赖，用户不用自己装，不计入阅读成本
  const deps: string[] = [];
  let inRequire = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (inRequire) {
      if (line.startsWith(')')) {
        inRequire = false;
        continue;
      }
      const m = /^([\w.\-/]+)\s+v[\w.\-+]+/.exec(line);
      if (m && !line.includes('// indirect') && !deps.includes(m[1])) deps.push(m[1]);
      continue;
    }
    if (/^require\s*\($/.test(line)) {
      inRequire = true;
      continue;
    }
    const one = /^require\s+([\w.\-/]+)\s+v/.exec(line);
    if (one && !one[1].includes('indirect') && !deps.includes(one[1])) deps.push(one[1]);
  }

  const binPaths: string[] = [];
  const rootMain = join(root, 'main.go');
  if (existsSync(rootMain)) {
    try {
      if (/^\s*package\s+main/m.test(readFileSync(rootMain, 'utf8'))) binPaths.push('main.go');
    } catch {
      /* 读不到就当没有 */
    }
  }
  const cmdDir = join(root, 'cmd');
  if (existsSync(cmdDir)) {
    try {
      for (const d of readdirSync(cmdDir)) {
        if (existsSync(join(cmdDir, d, 'main.go'))) binPaths.push(`cmd/${d}/main.go`);
      }
    } catch {
      /* 读不到就当没有 */
    }
  }

  return {
    name: module ? (module.split('/').pop() ?? module) : null,
    dir: null,
    binPaths: binPaths.slice(0, 3),
    version: null,
    license: null,
    kind: binPaths.length > 0 ? 'cli' : 'library',
    runtimeDeps: deps,
    peerDeps: [],
    devDepCount: 0,
    riskyScripts: [],
    engines: goVersion ? `go ${goVersion}` : null,
    moduleType: 'go',
    publishedFiles: null,
    hasTypes: false,
    workspaces: false,
    hasBuildOutput: false,
    ecosystem: 'go',
  };
}

/** Python：优先 pyproject.toml，其次 requirements.txt；入口按约定文件名认 */
function readPythonPkg(root: string): PkgFacts | null {
  const pyproject = join(root, 'pyproject.toml');
  const requirements = join(root, 'requirements.txt');
  if (!existsSync(pyproject) && !existsSync(requirements)) return null;

  let name: string | null = null;
  let version: string | null = null;
  let engines: string | null = null;
  const deps: string[] = [];

  if (existsSync(pyproject)) {
    let text = '';
    try {
      text = readFileSync(pyproject, 'utf8');
    } catch {
      /* 读不到就当空 */
    }
    name = /^name\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? null;
    version = /^version\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] ?? null;
    const py = /^requires-python\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
    engines = py ? `python ${py}` : null;
    // dependencies 常写成多行数组，整块取出来再抽引号里的条目
    const block = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text)?.[1] ?? '';
    for (const m of block.matchAll(/["']([^"']+)["']/g)) deps.push(m[1]);
  }

  if (existsSync(requirements)) {
    try {
      for (const raw of readFileSync(requirements, 'utf8').split('\n')) {
        const line = raw.replace(/#.*$/, '').trim();
        if (!line || line.startsWith('-')) continue;
        if (!deps.includes(line)) deps.push(line);
      }
    } catch {
      /* 读不到就当空 */
    }
  }

  const binPaths = ['manage.py', 'main.py', 'cli.py', '__main__.py'].filter((f) => existsSync(join(root, f)));
  return {
    name,
    dir: null,
    binPaths,
    version,
    license: null,
    kind: binPaths.length > 0 ? 'cli' : 'library',
    runtimeDeps: deps.slice(0, 40),
    peerDeps: [],
    devDepCount: 0,
    riskyScripts: [],
    engines,
    moduleType: 'python',
    publishedFiles: null,
    hasTypes: false,
    workspaces: false,
    hasBuildOutput: false,
    ecosystem: 'python',
  };
}

/** Rust：Cargo.toml 里 [package] 给身份，[dependencies] 给成本 */
function readRustPkg(root: string): PkgFacts | null {
  const p = join(root, 'Cargo.toml');
  if (!existsSync(p)) return null;
  let text: string;
  try {
    text = readFileSync(p, 'utf8');
  } catch {
    return null;
  }
  const section = (name: string): string => {
    const re = new RegExp(`^\\[${name}\\]\\s*$([\\s\\S]*?)(?=^\\[|\\Z)`, 'm');
    return re.exec(text)?.[1] ?? '';
  };
  const pkgSec = section('package');
  const deps: string[] = [];
  for (const m of section('dependencies').matchAll(/^([\w.-]+)\s*=/gm)) deps.push(m[1]);
  const binPaths = ['src/main.rs'].filter((f) => existsSync(join(root, f)));
  return {
    name: /^name\s*=\s*["']([^"']+)["']/m.exec(pkgSec)?.[1] ?? null,
    dir: null,
    binPaths,
    version: /^version\s*=\s*["']([^"']+)["']/m.exec(pkgSec)?.[1] ?? null,
    license: /^license\s*=\s*["']([^"']+)["']/m.exec(pkgSec)?.[1] ?? null,
    kind: binPaths.length > 0 ? 'cli' : 'library',
    runtimeDeps: deps,
    peerDeps: [],
    devDepCount: 0,
    riskyScripts: [],
    engines: /^edition\s*=\s*["']([^"']+)["']/m.exec(pkgSec)?.[1] ? `edition ${/^edition\s*=\s*["']([^"']+)["']/m.exec(pkgSec)?.[1]}` : null,
    moduleType: 'rust',
    publishedFiles: null,
    hasTypes: false,
    workspaces: section('workspace') ? true : false,
    hasBuildOutput: false,
    ecosystem: 'rust',
  };
}

/**
 * Maven 的包定义是 pom.xml，Gradle 是 build.gradle(.kts)——两种写法差别大。
 * 只读得到 groupId/artifactId/version 和依赖列表，读不到就不猜。
 */
function readJavaPkg(root: string): PkgFacts | null {
  const pom = join(root, 'pom.xml');
  let text = '';
  if (existsSync(pom)) {
    try {
      text = readFileSync(pom, 'utf8');
    } catch {
      return null;
    }
    // <parent> 里的 artifactId 是父 pom，不是这个项目自己；
    // dependencyManagement 里也只有版本声明。两段都切掉再找标签
    const ownText = text
      .replace(/<parent>[\s\S]*?<\/parent>/g, '')
      .replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '');
    const tag = (name: string): string | null => {
      const re = new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`, 'm');
      return re.exec(ownText)?.[1] ?? null;
    };
    const deps: string[] = [];
    // dependencyManagement 只声明版本，不是实际依赖；不切掉会把 junit/truth 算成运行时依赖
    const realText = text.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '');
    const depBlock = /<dependency>([\s\S]*?)<\/dependency>/g;
    let m: RegExpExecArray | null;
    while ((m = depBlock.exec(realText))) {
      const a = /<artifactId>\s*([^<]+?)\s*<\/artifactId>/.exec(m[1])?.[1];
      const scope = /<scope>\s*([^<]+?)\s*<\/scope>/.exec(m[1])?.[1];
      // ${project.artifactId} 这类占位符是父 pom 变量，读不到真值就不列
      if (a && !a.includes('${') && (!scope || scope === 'compile' || scope === 'runtime')) deps.push(a);
    }
    const artifact = tag('artifactId');
    const packaging = tag('packaging') ?? 'jar';
    // Spring Boot 的启动类 + boot 插件 = 应用，不是库
    const isApp = /spring-boot-maven-plugin/.test(text) || /<packaging>war<\/packaging>/.test(text);
    const mainJava = join(root, 'src/main/java');
    return {
      name: artifact,
      dir: null,
      binPaths: [],
      version: tag('version'),
      license: null,
      kind: isApp ? 'app' : packaging === 'pom' ? 'library' : 'library',
      runtimeDeps: deps,
      peerDeps: [],
      devDepCount: 0,
      riskyScripts: [],
      engines: null,
      moduleType: 'java',
      publishedFiles: existsSync(mainJava) ? null : null,
      hasTypes: true,
      workspaces: /<modules>/.test(text),
      hasBuildOutput: existsSync(join(root, 'target')),
      ecosystem: 'java',
    };
  }

  const gradle = ['build.gradle', 'build.gradle.kts'].map((f) => join(root, f)).find((p) => existsSync(p));
  if (!gradle) return null;
  try {
    text = readFileSync(gradle, 'utf8');
  } catch {
    return null;
  }
  const deps: string[] = [];
  for (const m of text.matchAll(/(?:implementation|api|compile)\s*[\(\s]['"]([\w.-]+:[\w.-]+)/g)) {
    deps.push(m[1].split(':')[1]);
  }
  const isApp = /org\.springframework\.boot|application\s*\{/.test(text);
  return {
    name: /rootProject\.name\s*=\s*['"]([^'"]+)/.exec(text)?.[1] ?? null,
    dir: null,
    binPaths: [],
    version: /version\s*=\s*['"]([^'"]+)/.exec(text)?.[1] ?? null,
    license: null,
    kind: isApp ? 'app' : 'library',
    runtimeDeps: deps,
    peerDeps: [],
    devDepCount: 0,
    riskyScripts: [],
    engines: null,
    moduleType: 'java',
    publishedFiles: null,
    hasTypes: true,
    workspaces: /include\s*[\(:]/.test(text),
    hasBuildOutput: false,
    ecosystem: 'java',
  };
}

/** 包定义可以是 npm、Go、Python、Rust、Maven：先到先得，读不到就如实返回 null */
function readPkg(root: string): PkgFacts | null {
  return readNpmPkg(root) ?? readGoPkg(root) ?? readPythonPkg(root) ?? readRustPkg(root) ?? readJavaPkg(root);
}

/**
 * 形态判定，每条都有可核查证据。
 * 关键一次判定：无 exports/bin、模块之间几乎没有引用边的多脚本仓库，
 * 是"脚本集"而不是"库"——这时让用户去找 API 是误导。
 */
function detectShape(map: RepoMap, pkg: PkgFacts | null): { shape: RepoShape; evidence: string[] } {
  const evidence: string[] = [];
  const codeModules = map.modules.filter((m) => m.layer !== 'docs' && m.layer !== 'asset').length;

  if (pkg) {
    // barba / popmotion / theatre 的根 package.json 没有 main/exports，
    // 只声明了 workspaces。老逻辑读不到这个字段，就会把正经多包仓库
    // 判成"脚本集合"。多包仓库要排在库和 CLI 前面判。
    if (pkg.workspaces) {
      evidence.push(
        pkg.ecosystem === 'java'
          ? 'pom.xml 里有 <modules>，是拆成多个模块发布的仓库'
          : pkg.ecosystem === 'rust'
          ? 'Cargo.toml 声明了 [workspace]，是多 crate 仓库'
          : pkg.ecosystem === 'go'
            ? 'go.mod 里有多个模块，是拆成多个包的仓库'
            : pkg.ecosystem === 'python'
              ? 'pyproject.toml 声明了多包结构'
              : '根 package.json 声明了 workspaces，是拆成多个包发布的仓库',
      );
      return { shape: 'monorepo', evidence };
    }
    if (pkg.kind === 'cli') {
      evidence.push(
        pkg.ecosystem === 'go'
          ? `go.mod 声明的模块里有可执行入口（${(pkg.binPaths[0] ?? 'main.go')}），是命令行工具`
          : pkg.ecosystem === 'python'
            ? `有入口脚本（${(pkg.binPaths[0] ?? 'main.py')}），是命令行或应用`
            : pkg.ecosystem === 'rust'
              ? 'Cargo.toml 声明了 crate，且 src/main.rs 存在，是命令行工具'
              : 'package.json 有 bin 字段、无 exports/main，是命令行工具',
      );
      return { shape: 'cli', evidence };
    }
    if (pkg.kind === 'library') {
      evidence.push(
        pkg.ecosystem === 'go'
          ? 'go.mod 声明了这个模块，没有 main 入口，是能按包引入的库'
          : pkg.ecosystem === 'python'
            ? '有 pyproject.toml / requirements.txt，没有入口脚本，是能按包引入的库'
            : pkg.ecosystem === 'rust'
              ? 'Cargo.toml 声明了 crate，没有 src/main.rs，是能按 crate 引入的库'
              : 'package.json 有 exports/main 字段，是对外发布的库',
      );
      return { shape: 'library', evidence };
    }
  }

  evidence.push(`${map.edges.length} 条跨模块引用边，${codeModules} 个代码模块`);
  // 扁平 src/ 下目录级引用边天然很少（zustand 也是 0 条），
  // 单凭边数会误判。有统一 index 入口就还是单个整体。
  const hasIndexEntry = map.modules.some((m) => /(^|\/)index\.[a-z]+$/i.test(m.dir));
  // 脚本集合的特征是"没有主体，各脚本平铺"。graphql-js 只有一个 src/ 占了八成行数，
  // 它被套上"能抄的是流程，不是 API"完全说不通——主体明确的仓库不可能是脚本集合。
  const totalLines = map.modules.reduce((n, m) => n + m.lineCount, 0);
  const topShare = totalLines ? Math.max(...map.modules.map((m) => m.lineCount)) / totalLines : 0;
  if (map.edges.length <= 5 && codeModules >= 3 && !hasIndexEntry && topShare < 0.6) {
    evidence.push('模块之间几乎不互相引用，是彼此独立的脚本集合而非一个整体');
    return { shape: 'script-collection', evidence };
  }
  if (pkg === null) {
    evidence.push('没有 package.json，按普通应用仓处理');
  }
  return { shape: 'app', evidence };
}

/**
 * 从入口文件里抽 export 名。这不是"读代码懂逻辑"，只是把门牌号抄下来，
 * 但足以回答用户第一个问题：这个包到底给我几样东西、都叫什么。
 * 需要跟进 `export * from './x'` 这种转发，否则像 zustand 这种入口只剩一行转发的仓会抽空。
 */
function readExports(
  root: string,
  entries: { path: string }[],
  allPaths: Set<string>,
  depth = 2,
): string[] {
  const names = new Set<string>();
  const seen = new Set<string>();

  const visit = (rel: string, d: number): void => {
    // 循环 import 会互相转发，必须记住访问过的文件，否则递归不收敛
    if (seen.has(rel)) return;
    seen.add(rel);
    let text: string;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      return;
    }
    // 正则必须每次新建：递归会打断共享对象的 lastIndex
    const reStar = /export\s*\*\s*from\s*['"]([^'"]+)['"]/g;
    const reList = /export\s*\{([^}]+)\}/g;
    const reDecl = /export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = reStar.exec(text))) {
      if (d <= 0) continue;
      const base = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const spec = [base, m[1]].filter(Boolean).join('/').replace(/\/\.\//g, '/');
      const target = resolveToFile(spec, allPaths);
      if (target) visit(target, d - 1);
    }
    while ((m = reList.exec(text))) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name && /^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
      }
    }
    while ((m = reDecl.exec(text))) names.add(m[1]);
  };

  for (const e of entries) {
    if (names.size > 40) break;
    visit(e.path, depth);
  }
  return [...names].slice(0, 12);
}

/**
 * 从 README 里找"我们不再推荐用自己"的句子。
 * 只认同时出现弃用措辞和主体指代的句子，避免把"某个 API 已弃用"当成项目弃用。
 */
function readStanding(
  text: string,
  projectName?: string,
): { kind: 'deprecated' | 'maintenance'; quote: string } | null {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?])/g, '$1');   // markdown 加粗留下的"mode ."要还原成"mode."

  const sentences = flat
    .split(/(?<=[.!?。])\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 20 && x.length <= 400);
  const deprecated = /(no longer (maintained|supported|recommended))|(has been deprecated)|(is deprecated)|(reached (its )?end[- ]of[- ]life)|(end[- ]of[- ]life)|(no longer (be )?maintained)/i;
  const maintenance = /(in maintenance mode)|(legacy (project|package|library))|(maintenance[- ]only)|(only (receiv|accept)s? (bug )?fixes)/i;
  const aboutSelf = /(this|the)\s+(project|package|library|repo(sitory)?|framework|tool)|we (recommend|suggest|no longer)|you should (not|switch|migrate|use)/i;
  // 项目名也算主体指代："Moment.js is a legacy project" 里没有"this project"，
  // 但那句话说的就是它自己。
  const nameRe =
    projectName && projectName.length >= 3
      ? new RegExp(`\\b${projectName.replace(/[^\w.-]/g, '')}\\b`, 'i')
      : null;
  const refersToSelf = (sen: string): boolean => aboutSelf.test(sen) || (nameRe ? nameRe.test(sen) : false);
  // 「Got v11 is no longer maintained」说的是某个大版本，不是这个仓库；
  // 拿它当项目弃用会把 v14 的用户吓跑，这是典型的错话。
  const versionOnly = /\bv\d+(\.\d+)*\b|\bversion \d/i;
  for (const sen of sentences) {
    if (versionOnly.test(sen)) continue;
    if (deprecated.test(sen) && refersToSelf(sen)) return { kind: 'deprecated', quote: sen.slice(0, 200) };
    if (maintenance.test(sen) && refersToSelf(sen)) return { kind: 'maintenance', quote: sen.slice(0, 200) };
  }
  return null;
}

/** 取 README 的标题与首段正文；只做清洗，不做概括 */
function readReadme(root: string, projectName?: string): ReadmeFact | null {
  const names = ['README.md', 'readme.md', 'README.MD', 'Readme.md', 'README.markdown', 'README.rst', 'README'];
  const hit = names.map((n) => join(root, n)).find((p) => existsSync(p));
  if (!hit) return null;
  let text: string;
  try {
    text = readFileSync(hit, 'utf8');
  } catch {
    return null;
  }
  const titleMatch = /^#\s+(.+)$/m.exec(text);
  const body = text
    .split('\n')
    .filter((l) => !/^\s*\[!\[/.test(l))       // 徽章
    .filter((l) => !/^\s*<[^>]+>\s*$/.test(l))   // 纯 HTML 行
    .filter((l) => !/^\s*!\[/.test(l))          // 图片
    .filter((l) => !/^\s*#/.test(l))             // 标题
    .join('\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[=-]{3,}/g, ' ')   // setext 标题的 --- / === 下划线不是正文
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
  // 取「像人话」的一句：README 开头常是徽章、目录、"See the presentation here"、
  // "Note: ..." 这类指路句，把整块当自述等于没读。
  // 段落切不干净（指路句和正文常贴在一起），所以按句子挑，并优先「X is a Y」句式——
  // 那是项目自述最典型的写法。
  const sentences = body
    .replace(/\s*\n\s*/g, ' ')
    .replace(/^>\s*/gm, '')
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const usable = (x: string): boolean =>
    x.length >= 40
    && !/^(see|note|tip|hint|install|usage|table of contents|contents|license|contribut|documentation|docs|for up-to-date|for more)\b/i.test(x)
    && (x.match(/[A-Za-z][A-Za-z'-]{2,}/g) ?? []).length >= 6;
  const selfDesc = sentences.find((x) => usable(x) && /\s(is|are)\s+(a|an|the)\s/i.test(x));
  const lead = selfDesc ?? sentences.find(usable) ?? sentences[0] ?? '';

  return {
    path: hit.slice(root.length + 1),
    title: titleMatch ? titleMatch[1].trim() : null,
    lead: lead.slice(0, 900),
    standing: readStanding(text, projectName ?? basename(root)),
  };
}

export function readHealth(root: string): HealthFacts | null {
  const last = num(git(root, ['log', '-1', '--format=%at']));
  if (last === null) return null;

  const empty = {
    available: false,
    reason: null as string | null,
    lastCommitDays: null,
    commits90d: null,
    commits365d: null,
    totalCommits: null,
    contributors: null,
    topContributor: null,
    topContributorShare: null,
    lastTag: null,
    tagCount: 0,
    majorVersions: 0,
  };

  // 浅克隆 / 无 tag 的历史会直接编造出"1 个贡献者、90 天没动"这种假结论
  if (existsSync(join(root, '.git', 'shallow'))) {
    return { ...empty, reason: '浅克隆（--depth），git 历史不完整，活跃度与贡献者不可评' };
  }
  const total0 = num(git(root, ['rev-list', '--count', 'HEAD']));
  if (total0 !== null && total0 <= 1) {
    return { ...empty, reason: '仓库只有 1 条提交记录，无法评估维护活跃度' };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const days = (ts: number) => Math.max(0, Math.round((nowSec - ts) / 86400));

  const total = num(git(root, ['rev-list', '--count', 'HEAD']));
  const c90 = num(git(root, ['rev-list', '--count', '--since=90 days ago', 'HEAD']));
  const c365 = num(git(root, ['rev-list', '--count', '--since=365 days ago', 'HEAD']));

  // 贡献者统计：shortlog 每行形如 "  123\tName <mail>"
  const shortlog = git(root, ['shortlog', '-sne', 'HEAD']);
  let contributors: number | null = null;
  let topContributor: string | null = null;
  let topContributorShare: number | null = null;
  if (shortlog) {
    const rows = shortlog
      .split('\n')
      .map((l) => /^\s*(\d+)\s+(.+)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ count: Number(m[1]), who: m[2].replace(/\s*<.*$/, '').trim() }));
    if (rows.length > 0) {
      contributors = rows.length;
      const totalRows = rows.reduce((a, r) => a + r.count, 0);
      topContributor = rows[0].who;
      topContributorShare = totalRows > 0 ? Math.round((rows[0].count / totalRows) * 100) : null;
    }
  }

  // 最新 tag 与 major 版本数
  const tagRaw = git(root, ['tag', '--sort=-creatordate']);
  let lastTag: HealthFacts['lastTag'] = null;
  let tagCount = 0;
  let majorVersions = 0;
  if (tagRaw) {
    const tags = tagRaw.split('\n').filter(Boolean);
    tagCount = tags.length;
    if (tags.length > 0) {
      const t = tags[0];
      const ts = num(git(root, ['log', '-1', '--format=%at', t]));
      lastTag = { name: t, days: ts === null ? -1 : days(ts) };
    }
    const majors = new Set<string>();
    for (const t of tags) {
      const m = /^v?(\d+)\./.exec(t);
      if (m) majors.add(m[1]);
    }
    majorVersions = majors.size;
  }

  return {
    available: true,
    reason: null,
    lastCommitDays: days(last),
    commits90d: c90,
    commits365d: c365,
    totalCommits: total,
    contributors,
    topContributor,
    topContributorShare,
    lastTag,
    tagCount,
    majorVersions,
  };
}

/** 明确的测试/产物类模块：行数再多也不是骨架，必须先排除 */
// 构建产物目录：里面的东西是编译出来的，不是人写的主要逻辑。
// GSAP 这类仓库会把 esm/ 和 types/ 一起提交，26589 行全是编译输出——
// 不排掉就会把"编译结果"当成"核心代码"，结论整个错。
const BUILD_OUTPUT_MODULE = /^(dist|build|builds|esm|cjs|umd|iife|bundle|bundles|compiled|generated|output|coverage|types|typings|lib-?esm|lib-?cjs)$/i;
// 官网 / 文档站 / 演示页不是实现。trpc 的主体检出 www/（17,493 行 Next.js 站点），
// jotai 的"被引用最多"指向 website/src/——都会把读者带进文档站而不是库本身。
// 这类目录一律不进"主体"候选，也不参与引用统计。
const NON_CORE_MODULE = /^(eval|evals|test|tests|__tests__|testdata|__performance_tests__|perf|perf-testing|performance|bench|benchmark|benchmarks|fixture|fixtures|example|examples|demo|demos|sample|samples|playground|docs|doc|www|website|web-?site|site|landing|landing-?page|homepage|blog|art|assets?|vendor|third[_-]?party|mocks?|scripts?)$/i;

/**
 * 从 repo map 里挑"骨架"，输出的是阅读顺序而不是排行榜：
 *   1. foundation —— 薄但被多个模块引用，通常是数据契约或工具层，先读它才看得懂别人
 *   2. main —— 排除测试/产物后代码量最大的，真正承担逻辑
 *   3. entries —— 带入口特征的文件，从这跑起来
 * 行数一律用"纯代码行"：模块的 lineCount 含锁文件与文档，
 * pnpm-lock.yaml 五千行会直接冒充最核心的模块。
 */
/** Java/Kotlin 的模块名是包名（owner / vet / model）。直接写「主体在 owner/」会被读成
 *  「仓库所有者的目录」——petclinic 那张卡就这么被读者误解过。
 *  在 src/main/java 下找同名目录，找到就换成真实相对路径。只在 Java/Kotlin 树里找，
 *  避免把某个碰巧同名的 JS 目录换掉。 */
function javaRealDir(root: string, pkgOrModName: string, depth = 0): string | null {
  if (depth > 6) return null;
  for (const base of ['src/main/java', 'src/main/kotlin', 'src/test/java']) {
    const start = join(root, base);
    if (!existsSync(start)) continue;
    const hit = (dir: string, rel: string): string | null => {
      let entries: string[] = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name);
      } catch {
        return null;
      }
      for (const e of entries) {
        const nextRel = `${rel}/${e}`;
        if (e === pkgOrModName) return `${base}${nextRel}`;
        const deeper = hit(join(dir, e), nextRel);
        if (deeper) return deeper;
      }
      return null;
    };
    const found = hit(start, '');
    if (found) return found;
  }
  return null;
}

function pickCore(map: RepoMap, code: Map<string, { lines: number; files: number }>): CoreFacts {
  // 模块名可能是多级的（zod 的 packages/docs、packages/tsc）：只看整名，
  // 正则里的 ^docs$ 永远匹配不到 packages/docs，文档目录就被当成"主体"写进了卡。
  const lastSeg = (name: string) => name.split('/').filter(Boolean).pop() || name;
  // 引用统计也要排除非实现目录：jotai 的卡写着"被引用最多的是 website/src/atoms/index.js"，
  // 那是官网 demo，跟"先读哪份源码"无关。官网 import 库再正常不过，它会污染入度。
  const nonCore = new Set(
    map.modules
      .filter(
        (m) =>
          m.layer === 'docs' ||
          m.layer === 'asset' ||
          NON_CORE_MODULE.test(m.name) ||
          NON_CORE_MODULE.test(lastSeg(m.name)),
      )
      .map((m) => m.name),
  );
  const inDegree = new Map<string, number>();
  for (const e of map.edges) {
    if (e.from === e.to) continue;
    if (nonCore.has(e.from) || nonCore.has(e.to)) continue;
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const pool = map.modules
    .filter((m) => m.layer !== 'docs' && m.layer !== 'asset')
    // 根目录本身（名字是 "."）不是一个模块，排除；但"名字叫 root、dir 是 ."的
    // 模块要留——单包仓库（cobra、p-map）整个实现就在根目录，排掉它主线就没了
    .filter((m) => m.name !== '.' && m.name !== '')
    .filter((m) => !NON_CORE_MODULE.test(m.name) && !NON_CORE_MODULE.test(lastSeg(m.name)))
    .filter((m) => !BUILD_OUTPUT_MODULE.test(m.name) && !BUILD_OUTPUT_MODULE.test(lastSeg(m.name)))
    .map((m) => {
      const c = code.get(m.name) ?? { lines: 0, files: 0 };
      return { mod: m, lines: c.lines, files: c.files };
    })
    .filter((x) => x.lines > 0);

  const asFact = (x: { mod: RepoMap['modules'][number]; lines: number; files: number }): CoreModuleFact => ({
    name: x.mod.name,
    dir: x.mod.dir,
    layer: x.mod.layer,
    fileCount: x.files,
    lineCount: x.lines,
    summary: x.mod.summary,
    entryFiles: x.mod.entryFiles.slice(0, 3),
    inDegree: inDegree.get(x.mod.name) ?? 0,
  });

  // 主体模块不能被"地基"抢走：chalk 的 source/ 只有 3 个文件、712 行，
  // 同时满足"小、被复用"两个地基条件，结果 main 里只剩一个 58 行的根目录配置，
  // 01 条说"主体 58 行占 8%"，02 条又说"先读 source/index.js 全仓最大"——自相矛盾。
  const heaviestName = pool.slice().sort((a, b) => b.lines - a.lines || b.files - a.files)[0]?.mod.name;
  const foundation = pool
    .filter((x) => x.mod.name !== heaviestName)
    // 根目录不能当"地基"：zod 的根目录叫 root，20 行零散脚本同时满足
    // "小、被 2 处引用"，于是卡上出现「先读 .（20 行）」这种话。
    // 但根目录可以是"主体"——单包仓库的全部实现都在那里。
    .filter((x) => x.mod.dir !== '.' && x.mod.name !== 'root')
    .filter((x) => x.lines <= 800 && x.files <= 3 && (inDegree.get(x.mod.name) ?? 0) >= 2)
    .sort((a, b) => (inDegree.get(b.mod.name) ?? 0) - (inDegree.get(a.mod.name) ?? 0) || b.lines - a.lines)
    .slice(0, 3)
    .map(asFact);

  const foundationNames = new Set(foundation.map((m) => m.name));
  // 工具链目录不该抢走"主体"：react 的 compiler/（Rust 编译器 + playground）有 334,730 行，
  // 比 packages/react-dom（122,364）还多，按行数它确实是全仓最大——但一个想读懂 React 的人
  // 该进的是 react-dom，不是编译器。判据不是"名字像工具"，而是"这一层的顶层目录不在产品代码的常见位置"：
  // packages / src / lib / source / crates / apps / internal / cmd / pkgs / server / client 之外的
  // 一级目录（compiler/、scripts/、devtools/、docs-site/……）排在产品代码之后，
  // 但仍留在候选里，卡上还能提到它。单包仓库（dir 不含 '/'）不受影响。
  // 用前缀而非精确匹配：unocss 的包目录叫 packages-engine/、packages-presets/，
  // 精确匹配会把它们全部判成工具链，结果 110 行的根目录成了"主体 0%"。
  const PRODUCT_ROOTS = /^(packages?|pkgs?|src|lib|source|crates?|apps?|internal|cmd|server|client|core)([-_]|$)/i;
  // monorepo 的顶层模块 dir 就是「compiler/」这种一级目录，去掉尾斜杠后不含 '/'，
  // 所以不能靠「dir 里有没有斜杠」判断单包/多包——那样 compiler/ 会被当成单包实现而豁免降权。
  // 真正的判据是「这个池子里有没有更深一层的模块」。
  const multiPkg = pool.some((x) => (x.mod.dir ?? '').replace(/\/+$/, '').includes('/'));
  const isToolingDir = (dir: string) => {
    const bare = (dir ?? '').replace(/\/+$/, '');
    if (!bare || bare === '.') return false;
    if (PRODUCT_ROOTS.test(bare.split('/')[0])) return false;
    return multiPkg;
  };
  const main = pool
    .filter((x) => !foundationNames.has(x.mod.name))
    // 生态工具包同样不该抢主体：react 的 packages/react-devtools-shared（5.2 万行）比
    // react-reconciler 还大，但读 devtools 面板的 UI 学不到 React 怎么渲染。
    // 判据只认名字里的专用词，不猜内容；shared/scheduler 这类真正的内核包不受影响。
    .sort((a, b) => {
      const rank = (m: { name: string; dir: string }) =>
        isToolingDir(m.dir) ? 2 : /(^|[\/-])(devtools?|eslint-plugin|babel-plugin|playground|sandbox|snap|fixtures?|test-utils|__tests__)/i.test(m.name) ? 1 : 0;
      return rank(a.mod) - rank(b.mod) || b.lines - a.lines;
    })
    .slice(0, 3)
    .map(asFact);

  // 入口命名放宽：脚本集仓库的入口常叫 pipeline / build，不叫 index
  const ENTRY_HINT = /(index|main|cli|serve|server|app|entry|pipeline|workflow|generate|build)\.[a-z]+$/i;
  const entries: { path: string; module: string }[] = [];
  const seen = new Set<string>();
  for (const x of pool) {
    for (const p of x.mod.entryFiles) {
      if (seen.has(p) || !ENTRY_HINT.test(p)) continue;
      seen.add(p);
      entries.push({ path: p, module: x.mod.name });
      if (entries.length >= 4) break;
    }
    if (entries.length >= 4) break;
  }

  return { foundation, main, entries };
}

/**
 * 文件级拓扑。模块级图在扁平结构下是空的，必须补这一层。
 * key = 被引用最多的文件（真正的核心实现），largest = 行数最多的文件（作对照）。
 */
/**
 * 生成文件不是人写的实现：biome 的 crates/biome_js_formatter/src/generated.rs 有 1.3 万行，
 * 是构建时按 AST 定义吐出来的。它行数最多、也确实被引用，但读它学不到这个项目怎么想。
 * 判据只看文件名（generated / .gen. / _generated），不猜内容；目录级的 generated/ 由 builtDir 排掉。
 */
function isGeneratedFile(p: string): boolean {
  return (
    /(^|[\/])[^/]*(generated|\.gen\.|_gen\.)[^/]*\.[cm]?[jt]sx?$/i.test(p) ||
    /(^|[\/])[^/]*(generated|\.gen\.|_gen\.)[^/]*\.rs$/i.test(p)
  );
}

function fileTopology(
  root: string,
  // 40 而不是 6：判定卡要用「这一层最重的 3 份」来算阅读投入，
  // 只留 6 条时，大仓库（moment 的 src/lib/units）会被别的目录挤出去，
  // 结果选出的"最重的 3 份"是三个最小的插件，投入被算成 25 分钟。
  limit = 40,
  // 包名：用来认出「根目录下与包同名的单文件」——那是构建产物，
  // 不是源码（lodash.js 17,260 行、moment.js 都在这一档）。
  pkgName: string | null = null,
): {
  key: FileFact[];
  largest: FileFact[];
  code: Map<string, { lines: number; files: number }>;
  allPaths: Set<string>;
  codeCount: number;
} {
  let files;
  try {
    files = walkRepo(root);
  } catch {
    return { key: [], largest: [], code: new Map(), allPaths: new Set<string>(), codeCount: 0 };
  }
  const all = new Set(files.map((f) => f.path));
  const goModule = readGoModule(root);
  const javaIdx = javaPackageIndex(files.filter((f) => f.path.endsWith('.java')));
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
  const inD = new Map<string, number>();
  const outD = new Map<string, number>();
  for (const f of files) {
    if (f.kind !== 'code') continue;
    for (const spec of importsOf(f, goModule)) {
      const t = f.lang ? resolveAny(spec, all, f.lang, dirFirst, javaIdx) : undefined;
      if (!t || t === f.path) continue;
      inD.set(t, (inD.get(t) ?? 0) + 1);
      outD.set(f.path, (outD.get(f.path) ?? 0) + 1);
    }
  }
  const lineOf = new Map(files.map((f) => [f.path, f.lines]));
  const fact = (path: string): FileFact => ({
    path,
    lines: lineOf.get(path) ?? 0,
    inDegree: inD.get(path) ?? 0,
    outDegree: outD.get(path) ?? 0,
  });

  // 测试文件不参与"核心"判断：tests/test-utils.ts 被引用几次也不是地基
  // jest.setup.tsx 这种测试脚手架不在 tests/ 目录里，但每个测试都 import 它，
  // 入度能排到全仓第一。它跟"核心代码"没关系，必须单独排掉。
  const isTestInfra = (p: string) => /(^|\/)(jest|vitest)[.-](setup|config)[^/]*\.[cm]?[jt]sx?$/i.test(p)
    // rule-tester.js 这类「给插件作者写测试用的框架」也是测试基建，不是实现：
    // eslint 的 lib/rule-tester/rule-tester.js 被 293 处引用，一度成了「先读」
    // ——它教你怎么测一条规则，不教你 eslint 怎么解析和报告。
    || /(^|\/)(rule-?tester|test-?utils?|test-?helpers?|testing-library)\//i.test(p)
    // vitest.root.mjs / jest.preset.js 这类不带 .config 的测试配置也叫测试基建：
    // zod 的「关键文件」一度是 vitest.root.mjs（31 行、被 2 处引用），读者会以为那是它的核心
    || /(^|\/)(jest|vitest)(\.[\w-]+)+\.[cm]?[jt]sx?$/i.test(p)
    || /(^|\/)(setupTests?|setup-tests?|test-setup|testSetup|test-?utils?|test-?helpers?|__mocks__)\.[cm]?[jt]sx?$/i.test(p)
    || /(^|\/)[^/]*\.stories\.[cm]?[jt]sx?$/i.test(p);
  // 官网 / 文档站 / 演示页不是实现：jotai 的"被引用最多的文件"一度是
  // website/src/atoms/index.js，trpc 的"主体"一度是 www/（Next.js 站点）。
  // 这里只排明显的站点目录，不动 scripts/、bin/——工具型仓库的实现常常就在那儿。
  const isSiteDir = (p: string) =>
    /(^|\/)(www|website|web-?site|site|landing|landing-?page|homepage|blog|docs?|playground)\//i.test(p)
    // rxjs 的官网叫 apps/rxjs.dev，"主体在 apps/rxjs.dev/，9,942 行"一度就这么出去的。
    // 域名风格的目录一定是站点，不是实现；但别把整个 apps/ 排掉——有些 monorepo 的应用就在那里。
    || /(^|\/)apps\/[^/]+\.(dev|com|io|org|cn|net)\//i.test(p)
    // undici 把 llhttp 的 C 源码 vendored 进 deps/，一度成了"主体在 deps/，17,346 行"。
    // vendored 第三方代码不是这个仓库的实现，读它学不到设计。
    || /(^|\/)(deps|vendor|vendored|third[-_]?party|external|extern)\//i.test(p)
    // drizzle-orm 的 drizzle-seed/src/datasets/lastNames.ts 有 138,654 行，把整个仓库的主体
    // 判成 drizzle-seed。数据集、fixtures 是素材，不是实现。
    // 但这几个词也是正经的包名：spring-petclinic 的 Java 包就叫
    // org/springframework/samples/petclinic/，一律排除会把 50 个 .java 全判成测试，
    // 整个仓库变成"54 个文件里 0 行源码"。所以只在浅层（前三级目录）才排。
    || (/(^|\/)(datasets?|fixtures?|__fixtures__|mocks?|samples?|examples?|demos?)\//i.test(p)
      && p.split('/').findIndex((seg) => /^(datasets?|fixtures?|__fixtures__|mocks?|samples?|examples?|demos?)$/i.test(seg)) <= 2);
  // 顶层 scripts/ 是构建与发布脚本，不是实现——前提是仓库另有产品代码目录。
  // astro 的「被引用最多」一度是 scripts/testing/github-utils.js（260 行），
  // 一个只在打包流程里用的工具，把整张卡的 02 条带偏。
  // 只有当 packages|src|lib|source|crates|apps|internal|cmd 之一存在时才排；
  // 脚本集合形态的仓库（实现就在 scripts/ 里）不受影响。
  const topDirs = new Set(files.map((f) => f.path.split('/')[0]));
  const hasProductRoot = ['packages', 'src', 'lib', 'source', 'crates', 'apps', 'internal', 'cmd'].some((d) =>
    topDirs.has(d),
  );
  const isTest = (p: string) => isTestInfra(p)
    || isSiteDir(p)
    || /(^|\/)(tests?|__tests__|__mocks__|e2e|specs?|testdata)\//.test(p)
    // 双下划线目录是注入/生成物：shadcn/ui 的 apps/v4/registry/__components__/new-york-v4.tsx
    // 把全部组件拼成一份索引，341,773 行的主体里它最大——读它不如读单个组件。
    || /(^|\/)__[a-z0-9_-]+__\//i.test(p)
    // 示例目录是演示怎么用，不是实现本身。shadcn/ui 的主体 apps/v4 里，排掉 scripts
    // 之后最重的六份全是 registry/bases/*/examples/trace-example.tsx（1,535 行）——
    // 同一个示例在 base / radix / aria 三套主题里各存一份，读它学不到组件怎么写。
    || /(^|\/)examples?\//i.test(p)
    || (hasProductRoot && /^scripts?\//i.test(p))
    // 性能测试/基准目录也是测试：immer 的 perf-testing/immutability-benchmarks.mjs
    // 有 1,432 行，一度被当成"全仓最大的一份"选成骨架——读者会先读一堆 benchmark。
    || /(^|\/)(perf|perf-tests?|perf-testing|bench|benches|benchmarks?)\//i.test(p)
    || /(^|\/)[\w.-]*tests?\//i.test(p)
    || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)
    // tsd 的类型测试叫 index.test-d.ts，不是 .test.ts：p-map 的 551 行类型断言
    // 一度被算进"主线要读的实现"，把 30 分钟的投入抬到 35 分钟。
    || /\.(test|spec)-d\.[cm]?ts$/.test(p)
    // 有的库把测试直接放根目录、就叫 test.js（slugify 就是这样），
    // 也有的叫 test-xxx.js（p-map 的 test-pmap-iterable-performance.js）。
    // 不认这两种写法，"最大的文件"就会是测试而不是实现。
    || /(^|\/)(tests?|spec|specs)\.[cm]?[jt]sx?$/i.test(p)
    // end-to-end-tests.js / unit-tests.js / e2e-tests.ts：名字里带连字符的测试文件。
    // esbuild 的标题一度是「最重的是 scripts/end-to-end-tests.js」——它 3,000 多行，
    // 确实最大，但读者从中学不到 esbuild 怎么打包一个模块。
    || /(^|\/)[^/]*[-_.](tests?|specs?)\.[cm]?[jt]sx?$/i.test(p)
    || /(^|\/)test-[^/]*\.[cm]?[jt]sx?$/i.test(p)
    // Go 用 _test.go，Python 用 test_*.py / *_test.py / conftest.py
    || /_test\.go$/.test(p)
    || /(^|\/)(test_[^/]*|conftest)\.py$/.test(p)
    || /_test\.py$/.test(p)
    // Rust 的 tests.rs / *_test.rs / *_tests.rs：pnpm 的「全仓最大一份」一度是指向
    // crates/lockfile/src/next_format/tests.rs（3,000 多行的测试夹具），读者读完什么也学不到
    || /(^|\/)(tests|test)\.rs$/.test(p)
    || /_tests?\.rs$/.test(p);
  const codeOnly = new Set(files.filter((f) => f.kind === 'code').map((f) => f.path));
  // client-dist / client-build 这类"发布用打包目录"也算产物：
  // socket.io 的 client-dist/socket.io.js 有 4,888 行，不排掉它，
  // "先读哪一份"会指向一个 bundle，读者读完什么也学不到。
  const builtDir = /(^|\/)(dist|build|builds|esm|cjs|umd|iife|bundles?|compiled|generated|output|coverage|types|typings|client[-_.]?dist|client[-_.]?build)\//;
  // 根目录下与包同名的单文件（lodash.js / moment.js）是 rollup 打出来的 bundle。
  // 它既不在 dist/ 里，也和源码同名前缀，行数还常是全仓第一——不排掉它，
  // 判定卡会把「读打包产物」当成主体，够用线直接跳到 96%。
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  const pkgBase = pkgName ? norm(pkgName.split('/').pop() as string) : '';
  // 第一次写这条规则时只看「根目录 + 与包同名 + 超过 3,000 行」，跑出来把 lodash 的
  // 主体从 19,244 行削到 1,819 行——因为 lodash.js 是手写源码，不是产物。
  // 真正的判据是「仓库里还有 src/<同名> 的模块化版本」：moment 的根 moment.js（5,688 行）
  // 由 src/moment.js 拼出来，那才是构建产物；lodash 没有 src/lodash.js，根文件就是源码。
  const hasSrcTwin = (base: string) =>
    [...lineOf.keys()].some(
      (k) => k.startsWith('src/') && norm(k.slice(4).replace(/\.[cm]?jsx?$/, '')) === base,
    );
  const rootBundle = (p: string) => {
    if (!pkgBase || p.includes('/')) return false;
    if (!/\.[cm]?jsx?$/.test(p)) return false;
    const base = norm(p.replace(/\.[cm]?jsx?$/, ''));
    if (base !== pkgBase || (lineOf.get(p) ?? 0) <= 3000) return false;
    return hasSrcTwin(base);
  };
  const isBuilt = (p: string) => builtDir.test(p) || rootBundle(p);

  const isGenerated = isGeneratedFile;
  // .d.ts 是类型声明，不是实现。slugify 这种库把类型拆得很细，
  // 不排掉的话"最重的那份"会是一张类型表，读者会以为那是它的核心。
  const isTypeDecl = (p: string) => /\.d\.[cm]?ts$/i.test(p);
  // vite.config.ts / playwright.config.js 是构建配置，不是实现：
  // lodash 的「主线」一度把 playwright.config.js（31 行）当第二重的一份列出来。
  const isBuildConfig = (p: string) => /(^|\/)[\w.-]*\.config\.[cm]?[jt]s$/.test(p);

  // 几十行的 index.* 基本都是 re-export 壳：vuejs/router 的 src/typed-routes/index.ts
  // 只有 6 行，却因为被 48 个文件 import 排到了 router.ts（1,137 行、46 处引用）前面。
  // 读者顺着一个六行的出口读，等于什么也没读到。40 行以上的 index 不受影响。
  const reExportShell = (p: string) => /(^|\/)index\.[cm]?[jt]sx?$/.test(p) && (lineOf.get(p) ?? 0) < 40;
  const keyRanked = [...inD.entries()]
    .filter(([p]) => codeOnly.has(p) && !isTest(p) && !isBuilt(p) && !isTypeDecl(p) && !isBuildConfig(p) && !isGenerated(p) && !reExportShell(p))
    .sort((a, b) => b[1] - a[1] || (lineOf.get(b[0]) ?? 0) - (lineOf.get(a[0]) ?? 0));

  // clsx 的 bin/index.js 有 72 行（它是打包脚本），src/index.js 只有 44 行——
  // 于是「主体在 bin/」这种胡说就出去了。只要仓库里有 src/ lib/ source/，
  // bin/ 就是发版用的壳，不是实现。
  const hasLibDir = files.some((f) => /^(src|lib|source)\//.test(f.path));
  const isBinShell = (p: string) => hasLibDir && /^bin\//.test(p);
  const impl = files.filter(
    (f) => f.kind === 'code' && !isTest(f.path) && !isBuilt(f.path) && !isTypeDecl(f.path) && !isBuildConfig(f.path)
      && !isBinShell(f.path) && !isGeneratedFile(f.path),
  );
  // 纯类型库（只有 .d.ts）排完就空了，那就退回不过滤的那一版，别把主体判成不存在
  const largestPool = impl.length
    ? impl
    : files.filter((f) => f.kind === 'code' && !isTest(f.path) && !isBuilt(f.path) && !isGeneratedFile(f.path));
  // 「全仓最大的一份」常常不是实现，而是类型表：prisma 的「先读」一度指向
  // packages/3-extensions/sql-orm-client/src/types.ts，一万多行的 interface 堆叠，
  // 读完只知道了字段长什么样，不知道这个库怎么跑。drizzle 那边同理。
  // 判据只看内容形态——非空行里大半是 type / interface / enum 的声明与字段行——
  // 不看文件名，因为 types.ts 也可能是真正的中枢（那种文件通常行数不大）。
  // 只检查行数最靠前的十几份，避免为了排序把整仓源码读一遍。
  const looksLikeTypeTable = (p: string): boolean => {
    if (!/\.[cm]?[jt]sx?$/.test(p) || /\.d\.[cm]?ts$/i.test(p)) return false;
    let text = '';
    try {
      text = readFileSync(join(root, p), 'utf8').slice(0, 400_000);
    } catch {
      return false;
    }
    const lines = text.split('\n').filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));
    if (lines.length < 200) return false;
    // 主判据：几乎没有控制流。签名、字段、注释堆起来的文件里，`return` / `if (` / `=>`
    // 这类行极少；真正的实现文件不可能这么干净。prisma 的 types.ts 有 246 个 interface、
    // 3,386 行，但函数体只有零星几个箭头类型。
    // 实测区分度够用：prisma 的 types.ts 控制流行占 0.9%，
    // 同目录的实现文件在 14%–20%（collection-methods 0.142、collection-dispatch 0.199）。
    // 5% 这条线把它们分开，且不看文件名——叫 types.ts 的中枢文件只要有逻辑就不会被排掉。
    let impl = 0;
    for (const l of lines) {
      if (/\b(function|return|if\s*\(|for\s*\(|while\s*\(|switch\s*\(|=>)/.test(l)) impl++;
    }
    return impl / lines.length < 0.05;
  };
  const rankedLargest = largestPool.slice().sort((a, b) => b.lines - a.lines);
  const largestPick: typeof rankedLargest = [];
  let inspectedBig = 0;
  for (const f of rankedLargest) {
    if (largestPick.length >= limit) break;
    if (inspectedBig < 12 && f.lines >= 500) {
      inspectedBig++;
      if (looksLikeTypeTable(f.path)) continue;
    }
    largestPick.push(f);
  }
  const largest = largestPick.map((f) => fact(f.path));

  // 「被引用最多」的候选也得过类型表这一关：swr 的 src/_internal/types.ts（1,215 行、
  // 15 处引用）一度成为先读——那是一个接口堆叠的文件，读完只知道了参数长什么样。
  // 只检查前 12 条且行数 ≥500 的，成本与 largest 那边一致。
  const keyPick: FileFact[] = [];
  let inspectedKey = 0;
  for (const [p] of keyRanked) {
    if (keyPick.length >= limit) break;
    const ln = lineOf.get(p) ?? 0;
    if (inspectedKey < 12 && ln >= 500) {
      inspectedKey++;
      if (looksLikeTypeTable(p)) continue;
    }
    keyPick.push(fact(p));
  }
  const key = keyPick;

  // 每模块的纯代码行数：锁文件、文档、配置都不算
  const code = new Map<string, { lines: number; files: number }>();
  for (const f of files) {
    if (f.kind !== 'code' || isTest(f.path) || isBuilt(f.path) || isBuildConfig(f.path) || isBinShell(f.path)) continue;
    const mod = f.path.includes('/') ? (moduleOf(f.path) as string) : 'root';
    const cur = code.get(mod) ?? { lines: 0, files: 0 };
    code.set(mod, { lines: cur.lines + f.lines, files: cur.files + 1 });
  }

  const codeCount = files.filter((f) => f.kind === 'code' && !isTest(f.path) && !isBuilt(f.path)).length;
  return { key, largest, code, allPaths: all, codeCount };
}

export function collectFacts(
  root: string,
  map: RepoMap,
  consensus: ConsensusFacts | null = null,
  starGrowth: StarGrowth | null = null,
): JudgeFacts {
  const warnings: string[] = [];
  const pkg = readPkg(root);
  const health = readHealth(root);
  if (!pkg) warnings.push('没找到包定义（package.json / go.mod / pyproject.toml / Cargo.toml），依赖与安装成本无法判断');
  if (!health) warnings.push('不是 git 仓库或 git 不可用，健康度无法评估');

  const hasDeno = existsSync(join(root, 'deno.json')) || existsSync(join(root, 'deno.jsonc'));
  const ft = fileTopology(root, 40, pkg?.name ?? null);
  // 项目名要的是仓库名（moment），不是目录名（src）：README 里那句
  // "Moment.js is a legacy project" 靠项目名才认得出主语是它自己。
  const readme = readReadme(root, consensus?.repo?.split('/')[1]);
  // 唯一无法出卡的情况：仓库里没有我们能读的源码。
  // lottie-ios 这种纯 Swift 仓库若照常出卡，会给"0 个代码模块"的废结论。
  if (ft.codeCount === 0) {
    return {
      repoId: map.repoId,
      revision: map.revision,
      shape: 'unsupported',
      shapeEvidence: ['没有识别到 TypeScript / JavaScript 源码'],
      root,
      size: { files: map.stats.files, chunks: map.stats.chunks, lines: 0, modules: map.modules.length },
      core: { foundation: [], main: [], entries: [] },
      exportsTop: [],
      files: { key: [], largest: [] },
      readFirst: null,
      pkg,
      health,
      readme,
      consensus,
      starGrowth,
      otherLangs: countOtherLangs(root),
      warnings: [...warnings, '仓库主体不是 TS/JS，码探暂时读不了'],
    };
  }
  const { shape, evidence: shapeEvidence } = detectShape(map, pkg);
  const core = pickCore(map, ft.code);
  // Java/Kotlin 的主体模块名是包名，补成真实相对路径（只动 main，foundation 与入口不受影响）
  if (pkg?.ecosystem === 'java' || existsSync(join(root, 'src/main/java'))) {
    core.main = core.main.map((m) => {
      // repomap 给的 dir 带尾斜杠（owner/），不先削掉再判断，owner 会被当成"已经带路径"跳过
      const bare = (m.dir ?? '').replace(/\/+$/, '');
      if (!bare || bare.includes('/')) return m;
      const real = javaRealDir(root, bare);
      return real ? { ...m, dir: `${real}/` } : m;
    });
  }
  // 主体目录里最重的一份优先，但得够重（全仓最大的 35%），否则退回全仓最大。
  const readFirst = (() => {
    const mainDir = (core.main[0]?.dir ?? '').replace(/\/+$/, '');
    // 构建脚本、任务脚本不是"第一份该读的实现"：shadcn/ui 全仓最大一度是
    // apps/v4/scripts/build-registry.mts（1,842 行，把 registry 打成 JSON）。
    // 只在还有其他候选时才排，脚本集合形态的仓库不受影响。
    // 只排 scripts/ 与 tasks/（tools/ 里常有真实现，见 brief 的同名注释）
    const aux = /(^|\/)(scripts?|tasks?)\//i;
    const pool = ft.largest.filter((f) => !aux.test(f.path));
    const src = pool.length ? pool : ft.largest;
    const top = src[0];
    if (!top) return null;
    const floor = Math.max(400, Math.round(top.lines * 0.35));
    const cand =
      mainDir && mainDir !== '.'
        ? src.find((f) => f.path.startsWith(mainDir + '/') && f.lines >= floor)
        : undefined;
    const pick = cand ?? top;
    return { path: pick.path, lines: pick.lines, inDegree: pick.inDegree, inMain: !!cand && cand.path !== top.path };
  })();
  if (pkg && pkg.workspaces && (pkg.ecosystem ?? 'npm') === 'npm') {
    const subs = readSubPackages(root, ft.code, pkg.workspaceGlobs);
    if (subs.length >= 2) pkg.subPackages = subs;
  }
  const exportsTop = readExports(root, core.entries, ft.allPaths);

  return {
    repoId: map.repoId,
    revision: map.revision,
    shape,
    shapeEvidence,
    root,
    hasDeno,
    size: {
      files: map.stats.files,
      chunks: map.stats.chunks,
      // 全仓行数也必须用纯代码行，否则 markdown 型仓库的分母会虚高几十倍，
      // 主体占比被稀释成 0%（mcollina/skills 就这么被算没了）。
      lines: [...ft.code.values()].reduce((n, v) => n + v.lines, 0),
      modules: map.modules.length,
    },
    core,
    exportsTop,
    files: { key: ft.key, largest: ft.largest },
    readFirst,
    pkg,
    health,
    readme,
    consensus,
    starGrowth,
    warnings,
  };
}