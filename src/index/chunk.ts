import type { SourceFile } from './walk.js';
import { symbolOfLine } from './lang.js';

export interface Chunk {
  startLine: number; // 1-based
  endLine: number;
  symbol: string;
  text: string;
}

const DECLARATION = /^(?:export\s+)?(?:default\s+)?(?:(?:async\s+)?function\s*\*?|(?:abstract\s+)?class|interface|type|enum)\s+([\w$]+)/;
const VARIABLE = /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?:[:=]|$)/;
const ARROW = /^(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:[\w$]+|\(.*\))\s*(?::[^=]+)?=>/;
const METHOD = /^(?:(?:public|private|protected|static|async|get|set|override)\s+)*\*?([\w$]+)\s*\(.*\)\s*(?::[^{}]+)?\s*\{/;
// 老式写法：app.listen = function listen() {}、Application.prototype.use = function () {}
const PROPERTY_FN = /^([\w$]+(?:\.[\w$]+)+)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>)/;
const CONTROL = new Set(['if', 'else', 'for', 'while', 'switch', 'catch', 'with']);
const MAX_CODE_LINES = 48;
const MAX_DOC_LINES = 90;

function codeSymbol(line: string): string | undefined {
  const trimmed = line.trimStart();
  const prop = PROPERTY_FN.exec(trimmed)?.[1];
  // 挂在对象/原型上的函数（app.listen、xxx.prototype.use）本身就是这个块的符号
  if (prop && !prop.startsWith('this.')) return prop;
  const declared = DECLARATION.exec(trimmed)?.[1];
  if (declared) return declared;
  if (line === trimmed) {
    const variable = VARIABLE.exec(line)?.[1];
    if (variable) return variable;
    if (/^export\s+default\b/.test(line)) return 'default';
    if (/^export\s*\{/.test(line)) return 'export-block';
  }
  const arrow = ARROW.exec(trimmed)?.[1];
  if (arrow) return arrow;
  const method = METHOD.exec(trimmed)?.[1];
  return method && !CONTROL.has(method) ? method : undefined;
}

/** 按符号边界切分代码；文档按标题切分；配置整文件一块 */
export function chunkFile(file: SourceFile): Chunk[] {
  const lines = file.text.split('\n');
  if (file.kind === 'config') {
    return [{ startLine: 1, endLine: lines.length, symbol: file.path.split('/').pop() ?? file.path, text: file.text }];
  }

  const boundaries: { index: number; symbol: string }[] = [];
  if (file.kind === 'code') {
    // JS/TS 走原来那套精度更高的规则；其它语言按各自的声明语法取符号，
    // 否则 Go/Python 文件会整体退化成 preamble，检索时只能靠窗口命中
    const multi = file.lang && file.lang !== 'ts' && file.lang !== 'js';
    for (let i = 0; i < lines.length; i++) {
      const symbol = multi ? symbolOfLine(lines[i], file.lang as Exclude<typeof file.lang, null>) : codeSymbol(lines[i]);
      if (symbol) boundaries.push({ index: i, symbol });
    }
  } else {
    for (let i = 0; i < lines.length; i++) {
      const m = /^(#{1,3})\s+(.+)$/.exec(lines[i]);
      if (m) boundaries.push({ index: i, symbol: m[2].trim().slice(0, 60) });
    }
  }

  if (boundaries.length === 0 || boundaries[0].index > 0) {
    boundaries.unshift({ index: 0, symbol: file.kind === 'code' ? 'preamble' : file.path.split('/').pop() ?? file.path });
  }

  const window = file.kind === 'code' ? MAX_CODE_LINES : MAX_DOC_LINES;
  const final: Chunk[] = [];
  for (const [boundaryIndex, { index, symbol }] of boundaries.entries()) {
    const end = boundaries[boundaryIndex + 1]?.index ?? lines.length;
    for (let start = index; start < end; start += window) {
      const stop = Math.min(start + window, end);
      final.push({
        startLine: start + 1,
        endLine: stop,
        symbol,
        text: lines.slice(start, stop).join('\n'),
      });
    }
  }
  return final;
}
