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

const MAX_BYTES = 240 * 1024;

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

export function walkRepo(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  const visit = (dir: string) => {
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
        visit(abs);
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
        text,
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
  const visit = (dir: string) => {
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
  if (parts.length > 2 && MONO_CONTAINERS.has(parts[0])) return `${parts[0]}/${parts[1]}`;
  return parts.length > 1 ? parts[0] : 'root';
}