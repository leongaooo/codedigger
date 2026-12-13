#!/usr/bin/env node
/**
 * 离线看一张卡的阅读路线：不联网、不耗 GitHub 额度。
 *
 * 改判定规则（facts / route）之后，先把最该看的几个仓库在这里过一遍，
 * 再去跑 24 卡全量——全量要 25 次 API 额度，而且 diff 出来只是几张 HTML。
 *
 *   node --experimental-sqlite tools/route.mjs <repoDir> [repoDir...]
 *
 * repoDir 指 registry 里的产物目录（里面有 repomap.json 和 src/）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectFacts } from '../dist/judge/facts.js';
import { buildRoute, fmtMinutes } from '../dist/judge/route.js';

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.error('用法: node --experimental-sqlite tools/route.mjs <repoDir> [repoDir...]');
  process.exit(1);
}

let bad = 0;
for (const dir of dirs) {
  let facts;
  try {
    const map = JSON.parse(readFileSync(join(dir, 'repomap.json'), 'utf8'));
    facts = collectFacts(join(dir, 'src'), map, null, null);
  } catch (err) {
    console.log(`${dir}: 读不了（${err.message}）`);
    bad++;
    continue;
  }
  const route = buildRoute(facts);
  const name = facts.pkg?.name ?? dir.split('/').pop();
  if (!route) {
    console.log(`${name}: 没有路线（shape=${facts.shape}）`);
    continue;
  }
  console.log(`\n${name}  全仓 ${facts.size.lines.toLocaleString('en-US')} 行 / ${facts.size.files} 文件`);
  for (const [i, s] of route.steps.entries()) {
    const t = s.basis === 'code' ? fmtMinutes(s.minutes) : '按需';
    console.log(`  ${String(i + 1).padStart(2, '0')} ${s.label}  ${s.path}  ${s.lines.toLocaleString('en-US')} 行  ${t}`);
    console.log(`      ${s.note}`);
  }
  console.log(`  够用线  ${route.enough}`);
}
process.exit(bad ? 1 : 0);