import { readFileSync } from 'node:fs';
/**
 * 语言分派：索引层原先只认 JS/TS，Go/Python/Rust 仓库连一个文件都进不来，
 * 判定卡只能说「读不了」。这里把「扩展名 → 语言 → 解析规则」收成一张表，
 * 让上层不必再写 `if (ext === '.ts')`。
 *
 * 解析只做到"哪个文件引用了哪个文件"这一层：不做类型分析，也不追求语义完整。
 * 模块图要的是边，不是编译器的精度。
 */
import { dirname, join, normalize } from 'node:path';

export type Lang = 'ts' | 'js' | 'go' | 'py' | 'rs' | 'java' | 'other';

/** 收进索引的扩展名。other 表示能读、能统计，但没有专门的 import 解析 */
const EXT_LANG: Record<string, Lang> = {
  '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js',
  '.go': 'go',
  '.py': 'py', '.pyi': 'py',
  '.rs': 'rs',
  '.java': 'java',
  '.kt': 'other', '.rb': 'other', '.php': 'other', '.cs': 'other',
  '.c': 'other', '.h': 'other', '.cc': 'other', '.cpp': 'other', '.hpp': 'other',
  '.swift': 'other', '.scala': 'other', '.dart': 'other', '.lua': 'other',
};

/** 各语言源码后缀：解析 import 时用来补全路径 */
export const CODE_EXTS: Record<Lang, string[]> = {
  ts: ['.ts', '.tsx', '.mts', '.cts', '.d.ts'],
  js: ['.js', '.mjs', '.cjs', '.jsx'],
  go: ['.go'],
  py: ['.py', '.pyi'],
  rs: ['.rs'],
  java: ['.java'],
  other: ['.c', '.h', '.cc', '.cpp', '.kt', '.rb', '.php', '.cs', '.swift', '.scala', '.dart', '.lua'],
};

export function langOfExt(ext: string): Lang | null {
  return EXT_LANG[ext] ?? null;
}

/** 只做「文件 → 它引用了哪些路径」：返回未补全的 spec，由 resolveAny 落地 */
export function importsOfFile(filePath: string, text: string, lang: Lang, goModule: string | null): string[] {
  switch (lang) {
    case 'go':
      return goImports(text, goModule);
    case 'py':
      return pyImports(filePath, text);
    case 'rs':
      return rsImports(filePath, text);
    case 'java':
      return javaImports(text);
    case 'ts':
    case 'js':
      return jsImports(filePath, text);
    default:
      return [];
  }
}

/** JS/TS 只认相对路径：第三方包名解析不到仓库内文件，留着只会制造假边 */
function jsImports(filePath: string, text: string): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(|require\s*\()\s*['"](\.{1,2}\/[^'"]+)['"]/g;
  const baseDir = dirname(filePath);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const resolved = normalize(join(baseDir, m[1])).replace(/\\/g, '/').replace(/^\.\//, '');
    out.push(resolved);
  }
  return out;
}

/**
 * Go 的 import 写的是完整包路径，形如 github.com/gin-gonic/gin/internal/bytesconv。
 * 只有落在本仓库 module 名之下的才是内部引用，标准库和第三方包一律丢弃。
 */
function goImports(text: string, module: string | null): string[] {
  if (!module) return [];
  const specs: string[] = [];
  let inBlock = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (inBlock) {
      if (line.startsWith(')')) {
        inBlock = false;
        continue;
      }
      const m = /^(?:[\w.]+\s+)?"([^"]+)"/.exec(line);
      if (m) specs.push(m[1]);
      continue;
    }
    if (/^import\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    const one = /^import\s+(?:[\w.]+\s+)?"([^"]+)"/.exec(line);
    if (one) specs.push(one[1]);
  }
  return specs
    .filter((s) => s === module || s.startsWith(`${module}/`))
    .map((s) => s.slice(module.length).replace(/^\//, ''));
}

/**
 * Python 的导入分两类：
 * - 相对导入（from .x import y）：基准是当前文件所在包，一个点是一层，两个点往上跳一层
 * - 绝对导入（import pkg.mod / from pkg import mod）：基准是仓库根，也可能是 src/
 */
function pyImports(filePath: string, text: string): string[] {
  const out: string[] = [];
  const here = dirname(filePath);
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const rel = /^from\s+(\.+)([\w.]*)\s+import\s+/.exec(line);
    if (rel) {
      const levels = rel[1].length;
      let base = here;
      for (let i = 1; i < levels; i++) base = dirname(base);
      const rest = rel[2].replace(/\./g, '/');
      const spec = rest ? normalize(join(base, rest)).replace(/\\/g, '/') : base;
      if (spec && spec !== '.') out.push(spec);
      continue;
    }
    const abs = /^from\s+([\w.]+)\s+import\s+/.exec(line);
    if (abs) {
      out.push(abs[1].replace(/\./g, '/'));
      continue;
    }
    const plain = /^import\s+([\w.]+)/.exec(line);
    if (plain) out.push(plain[1].replace(/\./g, '/'));
  }
  return out;
}

/**
 * Rust 的模块路径挂在 crate 根上：crate::a::b 对应 src/a/b.rs 或 src/a/b/mod.rs。
 * super:: 回到上一级，self:: 是当前目录，mod x; 声明同目录下的 x.rs。
 */
function rsImports(filePath: string, text: string): string[] {
  const out: string[] = [];
  const here = dirname(filePath);
  // 多 crate 仓库（ripgrep 就是 crates/core/src/...）里，crate:: 指的是当前文件所属 crate 的根，
  // 固定写 'src' 会让所有 use 都解析不到，引用图直接变成一片 0
  const srcMark = filePath.lastIndexOf('/src/');
  const crateSrc = srcMark >= 0 ? filePath.slice(0, srcMark + 5).replace(/\/$/, '') : 'src';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    const useM = /^(?:pub\s+)?use\s+(crate|super|self)::([\w:]+)/.exec(line);
    if (useM) {
      const segs = useM[2].split('::').filter(Boolean);
      let base = crateSrc;
      if (useM[1] === 'super') base = dirname(here);
      else if (useM[1] === 'self') base = here;
      const spec = normalize(join(base, segs.join('/'))).replace(/\\/g, '/');
      out.push(spec);
      continue;
    }
    const modM = /^(?:pub\s+)?mod\s+(\w+)\s*;/.exec(line);
    if (modM) {
      out.push(normalize(join(here, modM[1])).replace(/\\/g, '/'));
    }
  }
  return out;
}

/** 补全路径：先按原样，再按语言后缀，最后按目录（包 / index / mod） */
export function resolveAny(
  spec: string,
  allPaths: Set<string>,
  lang: Lang,
  dirFirst?: Map<string, string>,
  javaIdx?: Map<string, string>,
): string | undefined {
  const clean = spec.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/$/, '');
  if (!clean) return undefined;

  // Java：全类名直接查索引；`com.foo.*` 取该包下第一个（非测试优先）
  if (lang === 'java' && javaIdx) {
    if (clean.endsWith('.*')) {
      const pkg = clean.slice(0, -2);
      let hit: string | undefined;
      for (const [fqcn, p] of javaIdx) {
        if (fqcn.startsWith(`${pkg}.`) && fqcn.split('.').length === pkg.split('.').length + 1) {
          if (!hit || (/_test|Test\.java$/.test(hit) && !/_test|Test\.java$/.test(p))) hit = p;
        }
      }
      if (hit) return hit;
    } else {
      const hit = javaIdx.get(clean);
      if (hit) return hit;
      // import 带嵌套类（com.foo.Bar.Baz）时退一级
      const cut = clean.slice(0, clean.lastIndexOf('.'));
      if (cut && javaIdx.get(cut)) return javaIdx.get(cut);
    }
  }
  if (allPaths.has(clean)) return clean;
  for (const ext of CODE_EXTS[lang]) {
    if (allPaths.has(`${clean}${ext}`)) return `${clean}${ext}`;
  }
  for (const ext of CODE_EXTS[lang]) {
    if (allPaths.has(`${clean}/index${ext}`)) return `${clean}/index${ext}`;
  }
  const pkgEntry = [`${clean}/mod.rs`, `${clean}/__init__.py`, `${clean}/lib.rs`].find((p) => allPaths.has(p));
  if (pkgEntry) return pkgEntry;
  // Go 的包是目录：引用的是 internal/bytesconv 时，落到该目录下第一个 .go
  if (dirFirst) return dirFirst.get(clean);
  const prefix = `${clean}/`;
  for (const p of allPaths) if (p.startsWith(prefix)) return p;
  return undefined;
}

/**
 * Java 的 import 是 `import com.foo.Bar;`，写的是全类名，跟文件路径没有直接关系。
 * 目录约定（src/main/java/com/foo/Bar.java）多数时候成立，但不是规范的一部分，
 * 所以老老实实扫一遍 package 声明建索引，别靠路径猜。
 */
function javaImports(text: string): string[] {
  const out: string[] = [];
  const re = /^\s*import\s+(?:static\s+)?([\w.]+)(\.\*)?\s*;/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] + (m[2] ? '.*' : ''));
  return out;
}

/** 全类名 → 文件；package 缺省的（默认包）按裸类名索引 */
export function javaPackageIndex(files: { path: string; text: string; absPath?: string }[]): Map<string, string> {
  const idx = new Map<string, string>();
  for (const f of files) {
    if (!f.path.endsWith('.java')) continue;
    // 大仓库走 keepText=false 时 text 为空，这里按绝对路径补读一次
    let text = f.text;
    if (!text && f.absPath) {
      try {
        text = readFileSync(f.absPath, 'utf8');
      } catch {
        text = '';
      }
    }
    const pkgM = /^\s*package\s+([\w.]+)\s*;/m.exec(text);
    const cls = f.path.split('/').pop()?.replace(/\.java$/, '') ?? '';
    if (!cls) continue;
    idx.set(pkgM ? `${pkgM[1]}.${cls}` : cls, f.path);
  }
  return idx;
}

const GO_SYMBOL = /^func\s+(?:\((?:\w+\s+)?\*?(\w+)\)\s+)?(\w+)\s*[\(\[]/;
const GO_TYPE = /^type\s+(\w+)\s+(?:struct|interface)?/;
const PY_SYMBOL = /^(?:async\s+)?def\s+(\w+)\s*\(/;
const PY_CLASS = /^class\s+(\w+)/;
const RS_FN = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/;
const RS_TYPE = /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl|type)\s+(\w+)/;
const JAVA_TYPE = /^(?:public\s+|private\s+|protected\s+|static\s+|final\s+|abstract\s+)*(?:class|interface|enum|record)\s+(\w+)/;
const JAVA_METHOD = /^(?:public|private|protected)\s+[\w<>\[\],\s]+\s+(\w+)\s*\(/;

/** 一行代码声明了什么符号；认不出就返回 undefined，交给上层按固定窗口切块 */
export function symbolOfLine(line: string, lang: Lang): string | undefined {
  const t = line.trim();
  if (!t || t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*')) return undefined;
  switch (lang) {
    case 'go': {
      const fn = GO_SYMBOL.exec(t);
      if (fn) return fn[1] ? `${fn[1]}.${fn[2]}` : fn[2];
      const ty = GO_TYPE.exec(t);
      if (ty) return ty[1];
      return undefined;
    }
    case 'py': {
      const fn = PY_SYMBOL.exec(t);
      if (fn) return fn[1];
      const cls = PY_CLASS.exec(t);
      return cls ? cls[1] : undefined;
    }
    case 'rs': {
      const fn = RS_FN.exec(t);
      if (fn) return fn[1];
      const ty = RS_TYPE.exec(t);
      return ty ? ty[1] : undefined;
    }
    case 'java': {
      const ty = JAVA_TYPE.exec(t);
      if (ty) return ty[1];
      const m = JAVA_METHOD.exec(t);
      return m ? m[1] : undefined;
    }
    default:
      return undefined;
  }
}

/** go.mod 里的 module 名：Go 的 import 只有去掉它才能落回仓库路径 */
export function parseGoModule(text: string): string | null {
  const m = /^module\s+(\S+)/m.exec(text);
  return m ? m[1].trim() : null;
}