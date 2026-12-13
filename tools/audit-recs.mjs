#!/usr/bin/env node
/**
 * 推荐合理性审计：只回答一件事——「这张卡让人去读的那份文件，值不值得读」。
 *
 * audit-cards 查的是「证据在不在、行数对不对」，它拦不住 v62–v66 这一类错：
 *   - 让人先读 tests.rs（测试夹具）
 *   - 让人先读 generated.rs（1.3 万行生成代码）
 *   - 让人先读 types.ts（246 个 interface 的堆叠）
 *   - 标题说「最重的是 A」，正文说「先读 B」
 *   - 卡上写的版本号是 npm 上别人的同名包
 * 这些错全都「证据齐全、行数一致」，所以必须用另一套口径查：读的是什么、跟别的判断合不合。
 *
 * 用法：node tools/audit-recs.mjs <cards-cache-dir> [--json]
 * 退出码：有 high 就是 1，方便挂进发布前的手工流程。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('用法: node tools/audit-recs.mjs <cards-cache-dir>');
  process.exit(2);
}

/** 这些路径出现在「先读」里就是错的：它们是测试、产物、类型声明、素材 */
const BAD_TARGETS = [
  [/(^|\/)(tests?|__tests__|spec|specs|e2e|testdata)\//i, '测试目录'],
  [/\.(test|spec)\.[cm]?[jt]sx?$/i, '测试文件'],
  [/(^|\/)(tests?|test)\.rs$/i, 'Rust 测试文件'],
  [/_(test|tests)\.rs$/i, 'Rust 测试文件'],
  [/(^|\/)[^/]*generated[^/]*\.[a-z]+$/i, '生成文件'],
  [/(^|\/)\.gen\.[a-z]+$/i, '生成文件'],
  [/(^|\/)(dist|build|builds|coverage|client[-_.]?dist)\//i, '构建产物'],
  [/\.d\.[cm]?ts$/i, '类型声明'],
  [/(^|\/)(website|docs?|www|site|landing|playground)\//i, '官网/文档'],
  [/(^|\/)(fixtures?|datasets?|__fixtures__)\//i, '测试夹具/数据集'],
  [/(^|\/)(bench|benches|benchmarks?)\//i, '基准测试'],
];

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.ext.json'));
const findings = [];
const flag = (repo, level, code, msg) => findings.push({ repo, level, code, msg });

/** 详情里出现这些说法，说明已经解释过「它不在主体里」，中危可以消掉 */
const EXPLAINED_OUTSIDE = /不在主体目录|另一个自成一体的子系统/;

for (const f of files) {
  const raw = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const card = raw.card ?? {};
  const brief = raw.brief ?? {};
  const repo = brief.repoId ?? card.repoId ?? f.replace(/\.json$/, '');
  const lines = Array.isArray(brief.lines) ? brief.lines : [];
  const byKey = Object.fromEntries(lines.map((l) => [l.key, l]));

  const entry = byKey.entry;
  const scope = byKey.scope;

  // 1. 「先读」指向的东西本身就不该读
  if (entry?.evidence) {
    const p = String(entry.evidence);
    for (const [re, why] of BAD_TARGETS) {
      if (re.test(p)) {
        flag(repo, 'high', 'read-first-bad-target', `先读指向${why}：${p}`);
        break;
      }
    }
    // 2. 「先读」太小，撑不起「从它往下读」
    const m = /([\d,]+) 行/.exec(String(entry.detail ?? ''));
    const n = m ? Number(m[1].replace(/,/g, '')) : null;
    // Java / Go / Rust 的单文件天然小（spring 的 controller 208 行就是完整的请求处理）
    const tinyFloor = /\.(java|go|rs)$/.test(p) ? 120 : 300;
    if (n !== null && n < tinyFloor && !/地基|行的地基|入口是/.test(String(entry.claim))) {
      flag(repo, 'mid', 'read-first-tiny', `先读只有 ${n} 行：${p}`);
    }
    // 3. 主体与先读分家，而且没说清
    const mainDir = String(scope?.evidence ?? '').replace(/\/+$/, '');
    // 根目录下的单文件是入口（fastify.js、pino.js），本来就该在主体之外先读；
    // 「地基」这个说法本身就是按引用选的，不按体量，也不需要主体说明。
    const isRootEntry = !p.includes('/');
    // 「入口是 / 命令行工具」这类 entry 是按 bin 字段选的，与主体划分无关
    const isFoundation = /地基|入口是|命令行工具/.test(String(entry.claim ?? ''));
    if (
      !isRootEntry && !isFoundation
      && mainDir && mainDir !== '仓库根目录' && !p.startsWith(mainDir + '/')
      && !EXPLAINED_OUTSIDE.test(String(entry.detail ?? ''))
      && /主体在/.test(String(scope?.claim ?? ''))
    ) {
      flag(repo, 'mid', 'read-first-outside-main', `主体在 ${mainDir}，先读却在 ${p}，正文没解释`);
    }
  }

  // 4. 标题与正文对不上：标题说「最重的是 A」，正文说「先读 B」
  const head = String(brief.headline ?? card.headline ?? '');
  const hm = /最重的是 ([^\s，,]+)/.exec(head);
  if (hm && entry?.evidence && hm[1] !== entry.evidence) {
    flag(repo, 'high', 'headline-vs-entry', `标题最重的是 ${hm[1]}，正文先读 ${entry.evidence}`);
  }

  // 5. 版本声称与外部数据不一致（ext 缓存里有 npm 的真包版本）
  const extPath = f.replace(/\.json$/, '.ext.json');
  if (existsSync(join(dir, extPath))) {
    let ext = null;
    try {
      ext = JSON.parse(readFileSync(join(dir, extPath), 'utf8'));
    } catch {
      ext = null;
    }
    const latest = ext?.data?.publishing?.latest;
    if (latest) {
      // 只认「最新版本 x.y.z」这种明确说法；「发布距今」由另一套时间窗判断，不在这里比
      const vm = /最新版本\s*v?([0-9][\w.\-+]*)/.exec(lines.map((l) => `${l.claim}\n${l.detail}`).join('\n'));
      const norm = (v) => String(v).replace(/^v/i, '');
      if (vm && !norm(vm[1]).startsWith(norm(latest))) {
        flag(repo, 'high', 'version-mismatch', `卡写最新版本 ${vm[1]}，npm 上是 ${latest}`);
      }
    }
  }

  // 6. 同一张卡里出现两个不同的「先读」
  const mentions = new Set();
  for (const l of lines) {
    // 只看 claim：detail 里常常是在转述别的文件（"被引用最多的是…"），把叙述当成推荐会误报
    void l.detail;
    const re = /先读\s+([^\s：，,（(]+)/g;
    let m;
    while ((m = re.exec(String(l.claim ?? '')))) {
      if (!/\.md$/i.test(m[1])) mentions.add(m[1]);
    }
  }
  if (mentions.size > 1) {
    flag(repo, 'mid', 'two-read-first', `同一张卡出现 ${mentions.size} 个「先读」：${[...mentions].join(' / ')}`);
  }
}

const rank = { high: 0, mid: 1, low: 2 };
findings.sort((a, b) => rank[a.level] - rank[b.level] || a.repo.localeCompare(b.repo));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(findings, null, 2));
} else {
  const counts = { high: 0, mid: 0, low: 0 };
  for (const x of findings) counts[x.level]++;
  console.log(`推荐审计 ${files.length} 张卡：${counts.high} 高 · ${counts.mid} 中 · ${counts.low} 低`);
  for (const x of findings) {
    console.log(`${x.level === 'high' ? '✗' : x.level === 'mid' ? '!' : '·'} ${x.repo}  [${x.code}]  ${x.msg}`);
  }
}
process.exit(findings.some((x) => x.level === 'high') ? 1 : 0);