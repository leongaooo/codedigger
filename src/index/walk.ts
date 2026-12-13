import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { langOfExt, type Lang } from './lang.js';

/** 文档与配置：不参与代码图，但模块职责和项目自述要从这里读 */
const DOC_CONFIG: Record<string, 'doc' | 'config'> = {
  '.json': 'config', '.yml': 'config', '.yaml': 'config', '.toml': 'config',
  '.md': 'doc', '.mdx': 'doc',
};

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.cache',
  '.turbo', '.venv', '__pycache__', '.idea', '.vscode', 'out', 'tmp',
  // vendor 是拉下来的依赖源码，testdata 是测试夹具：都不属于"这个仓库自己的代码"
  'vendor', 'testdata', 'third_party', 'third-party',
]);

// 只在仓库一级子目录上生效：这些目录通常是"演示怎么用"，但同名目录出现在深层时往往是真实包名。
// spring-petclinic 的代码就在 src/main/java/org/springframework/samples/petclinic，
// 一刀切 samples 会把整个应用读成 0 行代码、判成"暂时读不了"。
// lodash 的 perf/perf.js 1,979 行、moment 的 min/moment.min.js 都在根级，所以只砍根级。
const IGNORE_TOP = new Set([
  'perf', 'bench', 'benchmark', 'benchmarks',
  'example', 'examples', 'demo', 'demos', 'fixtures', 'samples', 'min',
]);

// lodash.js 单文件 534KB / 17k 行：单文件库的主体就是这个文件，卡在 240KB 上会把整个库判成"只剩几行"。
// 600KB 只影响极少数单文件库，目录级产物（dist/build）上面已经排除。
const MAX_BYTES = 600 * 1024;

export interface SourceFile {
  path: string;        // 相对仓库根，POSIX 分隔
  absPath: string;
  kind: 'code' | 'doc' | 'config';
  /** 代码文件的编程语言：决定 import 怎么解析、符号怎么切块；文档与配置为 null */
  lang: Lang | null;
  ext: string;
  text: string;
  lines: number;
}

/**
 * 走仓库。
 *
 * keepText=false 是给「大仓库」用的：65 个仓库里最大的 2.2 万文件、14 万代码块，
 * 把这些文件的全文同时放在内存里，3GB 的机器直接 OOM——而索引只需要逐文件过一遍，
 * 不需要整仓文本常驻。关掉 keepText 后，每个文件的 text 读完即丢（只留行数），
 * 内存峰值从"全仓源码"降到"单文件 + 元数据"。
 * 代价：调用方若还需要 text（repoMap 算 import、抽 README 摘要），得自己按 absPath 重读。
 */
export function walkRepo(root: string, opts: { keepText?: boolean } = {}): SourceFile[] {
  const keepText = opts.keepText !== false;
  const files: SourceFile[] = [];
  const visit = (dir: string, depth = 0) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const abs = join(dir, name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (IGNORE_DIRS.has(name)) continue;
        if (depth === 0 && IGNORE_TOP.has(name)) continue;
        visit(abs, depth + 1);
        continue;
      }
      // Maven / Gradle 的 wrapper 是构建脚本，带 shebang 但不是项目代码，
      // 不排除的话它会以 296 行成为「全仓最大的代码文件」
      if (/^(mvnw|mvnw\.cmd|gradlew|gradlew\.bat)$/.test(name)) continue;
      const dot = name.lastIndexOf('.');
      const ext = dot < 0 ? '' : name.slice(dot).toLowerCase();
      const lang = langOfExt(ext);
      let kind: 'code' | 'doc' | 'config' | undefined = lang ? 'code' : DOC_CONFIG[ext];
      // 无扩展名的可执行脚本（bin/www、bin/cli）就是很多库的真正启动入口，不能因为没后缀跳过
      const extensionless = dot < 0;
      if (!kind && !extensionless) continue;
      if (st.size > MAX_BYTES) continue;
      let text: string;
      try {
        text = readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      if (!kind) {
        if (!text.startsWith('#!')) continue;
        kind = 'code';
      }
      if (text.includes('\u0000')) continue; // 跳过二进制
      files.push({
        path: relative(root, abs).split(sep).join('/'),
        absPath: abs,
        kind,
        lang,
        ext,
        text: keepText ? text : '',
        lines: text.split('\n').length,
      });
    }
  };
  visit(root);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}

/** 当前不索引、但能一眼认出的语言：读不了也要说清"它是什么写的" */
const OTHER_LANG: Record<string, string> = {
  '.go': 'Go', '.py': 'Python', '.rs': 'Rust', '.java': 'Java', '.rb': 'Ruby',
  '.php': 'PHP', '.cs': 'C#', '.kt': 'Kotlin', '.swift': 'Swift', '.c': 'C',
  '.cc': 'C++', '.cpp': 'C++', '.h': 'C/C++', '.hpp': 'C++', '.scala': 'Scala',
  '.ex': 'Elixir', '.exs': 'Elixir', '.dart': 'Dart', '.lua': 'Lua',
  '.vue': 'Vue', '.svelte': 'Svelte', '.sh': 'Shell',
};

/** 只数文件、不读内容：判断"这是个什么仓库"用不到代码，遍历目录就够 */
export function countOtherLangs(root: string): { lang: string; count: number }[] {
  const counts = new Map<string, number>();
  const visit = (dir: string, depth = 0) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const abs = join(dir, name);
      let st;
      try {
        st = statSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!IGNORE_DIRS.has(name)) visit(abs);
        continue;
      }
      const dot = name.lastIndexOf('.');
      if (dot < 0) continue;
      const lang = OTHER_LANG[name.slice(dot).toLowerCase()];
      if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
  };
  visit(root);
  return [...counts.entries()]
    .map(([lang, count]) => ({ lang, count }))
    .sort((a, b) => b.count - a.count);
}

/** 顶层目录即模块；根目录零散文件归入 root */
const MONO_CONTAINERS = new Set(['packages', 'apps', 'crates', 'modules', 'libs', 'services', 'internal', 'plugins']);
// date-fns 的包在 pkgs/，只认 packages/ 会把 77,766 行全算成一个叫 pkgs 的模块。
const MONO_RE = /^(packages?|pkgs?|apps?|crates?|modules?|libs?|services?|internal|plugins?)([-_].*)?$/;
function isMonoContainer(name: string): boolean {
  return MONO_CONTAINERS.has(name) || MONO_RE.test(name);
}

/**
 * 模块名：普通仓取一级目录；monorepo 容器目录（packages/…）再下沉一级。
 *
 * Java 得单独处理：`src/main/java/...` 全是源码目录，按一级目录切会把整个应用
 * 压成一个模块（模块图 0 条边，判定卡就没话说了）。规则是——
 * 有多模块 Maven 布局（xxx/src/main/java）就取那个模块目录；
 * 单模块仓库就下沉到业务包的最后一段（owner / vet / model），那才是人脑里的分区。
 */
export function moduleOf(path: string): string {
  const javaM = /^(?:(.+?)\/)?src\/(?:main|test)\/java\/(.+)\/[^/]+\.java$/.exec(path);
  if (javaM) {
    if (javaM[1]) return javaM[1];
    const segs = javaM[2].split('/');
    return segs[segs.length - 1] || 'root';
  }
  const parts = path.split('/');
  // unocss 的包在 packages-presets/、packages-engine/，只认字面 'packages' 会把
  // 整个 group 当成一个模块，子包行数全成 0，第 3 条判断就没法指名主角。
  if (parts.length > 2 && isMonoContainer(parts[0])) return `${parts[0]}/${parts[1]}`;
  return parts.length > 1 ? parts[0] : 'root';
}