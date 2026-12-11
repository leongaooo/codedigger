import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** 纳入索引的扩展名 → 语言/类型 */
const LANG: Record<string, 'code' | 'doc' | 'config'> = {
  '.ts': 'code', '.tsx': 'code', '.js': 'code', '.mjs': 'code', '.cjs': 'code',
  '.json': 'config', '.yml': 'config', '.yaml': 'config', '.toml': 'config',
  '.md': 'doc', '.mdx': 'doc',
};

const IGNORE_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.cache',
  '.turbo', '.venv', '__pycache__', '.idea', '.vscode', 'out', 'tmp',
]);

const MAX_BYTES = 240 * 1024;

export interface SourceFile {
  path: string;        // 相对仓库根，POSIX 分隔
  absPath: string;
  kind: 'code' | 'doc' | 'config';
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
      const dot = name.lastIndexOf('.');
      const ext = dot < 0 ? '' : name.slice(dot).toLowerCase();
      let kind = LANG[ext];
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

/** 模块名：普通仓取一级目录；monorepo 容器目录（packages/…）再下沉一级 */
export function moduleOf(path: string): string {
  const parts = path.split('/');
  if (parts.length > 2 && MONO_CONTAINERS.has(parts[0])) return `${parts[0]}/${parts[1]}`;
  return parts.length > 1 ? parts[0] : 'root';
}