#!/usr/bin/env node
/**
 * 卡库审计：不是"断言数字对不对"，而是"这张卡该不该这么写"。
 *
 * check-route.mjs 保证 路径存在、行数一致、分钟数自洽——它能拦住笔误，
 * 拦不住"把 benchmark 当骨架"这种判断错误。本脚本用一组可疑特征扫全库，
 * 输出需要人工看一眼的卡，按严重度排序。
 *
 * 用法：node tools/audit-cards.mjs <cards-cache-dir> [--json]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('用法: node tools/audit-cards.mjs <cards-cache-dir>');
  process.exit(2);
}

// 这份名单必须和 src/judge/facts.ts 的 isSiteDir 对齐，否则审计会用另一套口径量同一张卡，
// 把「按规则本来就该排除的目录」报成高危。v56 那次「spring-petclinic 54 个文件 0 行源码」
// 就是两边名单不一样撞出来的：判定侧只在浅层排 samples，审计侧一律排。
function nonCode(repo, p) {
  if (/(^|\/)(test|tests|__tests__|__mocks__|e2e|spec|specs|testdata)\//i.test(p)) return true;
  if (/(^|\/)(perf|perf-tests?|perf-testing|bench|benches|benchmarks?)\//i.test(p)) return true;
  if (/(^|\/)[\w.-]*tests?\//i.test(p)) return true;
  if (/(^|\/)(www|website|web-?site|site|landing|landing-?page|homepage|blog|docs?|playground)\//i.test(p)) return true;
  if (/(^|\/)apps\/[^/]+\.(dev|com|io|org|cn|net)\//i.test(p)) return true;
  if (/(^|\/)(deps|vendor|vendored|third[-_]?party|external|extern)\//i.test(p)) return true;
  // 数据/示例只在浅层才算素材：spring-petclinic 的 Java 包就叫 samples/petclinic
  const segIdx = p.split('/').findIndex((seg) => /^(datasets?|fixtures?|__fixtures__|mocks?|samples?|examples?|demos?)$/i.test(seg));
  if (segIdx >= 0 && segIdx <= 2) return true;
  // 仓库有 src|lib|source 时，bin/ 里的打包脚本不是主体（clsx 的 bin/index.js 72 行 vs src/index.js 44 行）
  if (/(^|\/)bin\//i.test(p) && hasLibDir(repo)) return true;
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
}
const libDirCache = new Map();
function hasLibDir(repo) {
  if (!libDirCache.has(repo)) {
    const root = join(process.env.REPOS_DIR || '', repo);
    let hit = false;
    try {
      hit = ['src', 'lib', 'source'].some((d) => existsSync(join(root, d)));
    } catch { /* 没有仓库目录时不排除，宁多报不漏报 */ }
    libDirCache.set(repo, hit);
  }
  return libDirCache.get(repo);
}
const NON_CODE = { test: (repo, p) => nonCode(repo, p) };
const DATA_FILE = /\.(json|md|markdown|yml|yaml|txt|lock|svg|css|d\.ts|snap)$/i;

const findings = [];

function flag(repo, level, code, msg) {
  findings.push({ repo, level, code, msg });
}

// .ext.json 是外部元数据缓存（GitHub/npm），不是卡，别当第 136 张卡审
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.ext.json'));
for (const f of files) {
  let cache;
  try {
    cache = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  } catch {
    flag(f, 'high', 'unreadable', '缓存文件无法解析');
    continue;
  }
  const card = cache.card;
  if (!card) continue;
  const repo = card.repoId || f;
  const route = card.route;
  if (!route) {
    flag(repo, 'high', 'no-route', '卡上没有 route（读完要多久）');
    continue;
  }

  // 1. 骨架不该是测试/示例/文档/性能目录里的东西
  const sk = route.skeleton;
  if (sk && sk.path) {
    if (nonCode(repo, sk.path)) {
      flag(repo, 'high', 'skeleton-in-noncode', `骨架落在非实现目录：${sk.path}（${sk.lines} 行）`);
    }
    if (DATA_FILE.test(sk.path)) {
      flag(repo, 'high', 'skeleton-data-file', `骨架是数据/声明文件：${sk.path}`);
    }
    if ((sk.lines ?? 0) > 800) {
      flag(repo, 'mid', 'skeleton-too-big', `骨架 ${sk.lines} 行，超过 800 行就不像"先读这一份"了`);
    }
  }

  // 2. 主体模块里混进测试/性能目录
  const core = (card.sections || []).find((s) => s.key === 'core');
  for (const line of core?.lines || []) {
    const ev = line.evidence || '';
    if (nonCode(repo, ev)) {
      flag(repo, 'high', 'core-includes-noncode', `核心段点了非实现目录：${ev}`);
    }
  }

  // 3. 主线里塞了测试文件（v29 那类错误的通用检测）
  for (const step of route.steps || []) {
    for (const p of step.files || []) {
      const path = typeof p === 'string' ? p : p.path;
      if (path && nonCode(repo, path)) {
        flag(repo, 'high', 'mainline-test-file', `主线第 ${step.no} 步含非实现文件：${path}`);
      }
    }
  }

  // 4. 数字自洽的边界情况
  const enough = route.enough;
  if (enough && typeof enough.ratio === 'number') {
    if (enough.ratio > 0.95) flag(repo, 'low', 'enough-too-high', `够用线占 ${(enough.ratio * 100).toFixed(0)}%，几乎等于全仓`);
    if (enough.ratio < 0.2) flag(repo, 'low', 'enough-too-low', `够用线只占 ${(enough.ratio * 100).toFixed(0)}%，可能有层没算进去`);
  }
  if (route.minutes === 0 && (route.lines ?? 0) > 0) {
    flag(repo, 'high', 'zero-minutes', `${route.lines} 行却算出 0 分钟`);
  }
}

const rank = { high: 0, mid: 1, low: 2 };
findings.sort((a, b) => rank[a.level] - rank[b.level] || a.repo.localeCompare(b.repo));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(findings, null, 2));
} else {
  const counts = { high: 0, mid: 0, low: 0 };
  for (const x of findings) counts[x.level]++;
  console.log(`审计 ${files.length} 张卡：${counts.high} 高 · ${counts.mid} 中 · ${counts.low} 低`);
  for (const x of findings) console.log(`${x.level === 'high' ? '✗' : x.level === 'mid' ? '!' : '·'} ${x.repo}  [${x.code}]  ${x.msg}`);
}
process.exit(findings.some((x) => x.level === 'high') ? 1 : 0);