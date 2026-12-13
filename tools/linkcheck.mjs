#!/usr/bin/env node
// 全站内链巡检：扫 web/ 下所有 html，把相对链接解析成文件路径，检查目标是否存在。
// 为什么需要它：卡库有 71 个页面、对读 17 个、每页十几条链接，靠手点根本点不完；
// 而一条坏链对读者的意义是"这站没维护"，比少一条链接伤害大得多。
//
// 用法：node tools/linkcheck.mjs [webDir]
// 退出码：0 全部可达；1 有坏链（打印清单）。

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname } from 'node:path';

const webDir = resolve(process.argv[2] ?? join(new URL('.', import.meta.url).pathname, '..', 'web'));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (extname(p) === '.html') out.push(p);
  }
  return out;
}

const files = walk(webDir);
const bad = [];
let total = 0;
const seen = new Set();

for (const file of files) {
  const html = readFileSync(file, 'utf8');
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('http') || raw.startsWith('mailto:') || raw.startsWith('#')) continue;
    if (raw.startsWith('data:')) continue;

    // 剥离查询串与锚点：# 之后的 hash 不参与文件判定，?repo= 这类参数只影响行为
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;

    total++;
    const target = clean.startsWith('/')
      ? join(webDir, clean)
      : resolve(dirname(file), clean);
    const key = `${file} -> ${clean}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // 目录要落到 index.html
    let ok = existsSync(target);
    if (ok && statSync(target).isDirectory()) ok = existsSync(join(target, 'index.html'));
    if (!ok) bad.push({ from: file.replace(webDir, ''), to: clean });
  }
}

console.log(`扫 ${files.length} 个 html，检查 ${seen.size} 条内链（引用 ${total} 处）`);
if (!bad.length) {
  console.log('✓ 全部可达');
  process.exit(0);
}
console.error(`✗ ${bad.length} 条坏链：`);
for (const b of bad) console.error(`  ${b.from}  →  ${b.to}`);
process.exit(1);