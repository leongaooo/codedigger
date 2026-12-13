#!/usr/bin/env node
/**
 * 阅读路线的回归断言：离线扫全部仓库，验证 route 的内部一致性与路径真实性。
 *
 * 为什么需要它：路线的核心数字（骨架多少行、主线多少行、要读多久）全是算出来的，
 * 算错了页面照样渲染、照样好看。前几轮真实撞出的错误——路径归一化写错（`k.slice(4)`）、
 * `inDir('.')` 恒真、把 `*.config.ts` 当实现——共同点是：行数对不上真实文件，
 * 但没有任何断言能发现。
 *
 * 这个脚本不联网、不耗 GitHub 额度，只读已抓下来的产物：
 *
 *   node --experimental-sqlite tools/check-route.mjs <dataDir>[/repos]
 *
 * 断言（任一不过即 exit 1）：
 *   1. 骨架如果是文件，必须在 src 里真实存在，且行数与文件实际行数一致
 *   2. 步骤行数 > 0，分钟数 = 行数 / LINES_PER_MIN（误差 ≤ 1 分钟）
 *   3. 骨架行数 ≤ 主线行数；主线行数 ≤ 全仓行数
 *   4. coreLines = 前两步之和（不足两步就取有几步算几步）
 *   5. enough 文案非空
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { collectFacts } from '../dist/judge/facts.js';
import { buildRoute, fmtMinutes, LINES_PER_MIN } from '../dist/judge/route.js';

const root = process.argv[2] ?? 'out/repos';
if (!existsSync(root)) {
  console.error(`找不到目录：${root}`);
  process.exit(1);
}

const dirs = readdirSync(root)
  .map((n) => join(root, n))
  .filter((p) => statSync(p).isDirectory() && existsSync(join(p, 'repomap.json')));

if (!dirs.length) {
  console.error(`${root} 下没有带 repomap.json 的仓库`);
  process.exit(1);
}

let failures = 0;
let checked = 0;
const fail = (name, msg) => {
  failures++;
  console.log(`  ✗ ${name}：${msg}`);
};

for (const dir of dirs) {
  const short = dir.split('/').pop();
  let facts;
  try {
    const map = JSON.parse(readFileSync(join(dir, 'repomap.json'), 'utf8'));
    facts = collectFacts(join(dir, 'src'), map, null, null);
  } catch (err) {
    fail(short, `产物读不了（${err.message}）`);
    continue;
  }
  const route = buildRoute(facts);
  if (!route) {
    console.log(`· ${short}  没有路线（shape=${facts.shape}），跳过`);
    continue;
  }
  checked++;
  const name = `${short}${facts.pkg?.name ? `(${facts.pkg.name})` : ''}`;

  const steps = route.steps;
  if (!steps.length) fail(name, '路线没有任何步骤');
  if (steps.length > 3) fail(name, `步骤数 ${steps.length} > 3`);

  for (const s of steps) {
    if (!(s.lines > 0)) fail(name, `${s.label} 行数 ${s.lines} 不为正`);
    if (s.basis === 'code') {
      const expect = s.lines / LINES_PER_MIN;
      if (!Number.isFinite(s.minutes)) fail(name, `${s.label} 分钟数不是数字`);
      else if (Math.abs(expect - s.minutes) > 1) {
        fail(name, `${s.label} 分钟数 ${s.minutes} 与 ${s.lines} 行 ÷ ${LINES_PER_MIN} = ${expect.toFixed(1)} 差太多`);
      }
    } else if (s.minutes !== 0) {
      // 边界层是"按需"，不给分钟数。给了数字就会变成一句吓人的假预算。
      fail(name, `${s.label} 是 infer 层，分钟数应为 0，实际 ${s.minutes}`);
    }
  }

  // 骨架是文件时：路径必须真实存在，行数必须与文件一致（这能抓到路径拼接 bug）
  const skeleton = steps.find((s) => s.label === '骨架');
  if (skeleton && !skeleton.path.endsWith('/')) {
    const abs = join(dir, 'src', skeleton.path);
    if (!existsSync(abs)) {
      fail(name, `骨架路径不存在：${skeleton.path}`);
    } else {
      const actual = readFileSync(abs, 'utf8').split('\n').length;
      // 允许差 1（末行有无换行）
      if (Math.abs(actual - skeleton.lines) > 1) {
        fail(name, `骨架行数 ${skeleton.lines} 与文件实际 ${actual} 行不一致（${skeleton.path}）`);
      }
    }
  }

  const lineOf = (label) => steps.find((s) => s.label === label)?.lines;
  const skel = lineOf('骨架');
  const main = lineOf('主线');
  // 骨架比主线大不一定是错：commander 的 index.js 本身就是主体（2,804 行），
  // 而 lib/ 里最重的三份加起来只有 1,262 行。只提示，不判失败。
  if (skel != null && main != null && skel > main) {
    console.log(`  ! ${name}：骨架 ${skel} 行 > 主线 ${main} 行（检查是否骨架取到了整仓主体）`);
  }
  if (main != null && main > facts.size.lines) fail(name, `主线 ${main} 行 > 全仓 ${facts.size.lines} 行`);

  // 「边界」不是要读的台阶，route.ts 算核心投入时本来就把这一步排除。
  // 这里若照 steps 顺序取前两个，遇到「骨架 + 边界」的短路线（clsx）就永远对不上。
  const core = steps.filter((s) => s.label !== '边界');
  const firstTwo = core.slice(0, 2).reduce((a, s) => a + s.lines, 0);
  const expectCore = core.length > 2 ? firstTwo : core.reduce((a, s) => a + s.lines, 0);
  if (route.coreLines !== expectCore) {
    fail(name, `coreLines ${route.coreLines} ≠ 逐步相加 ${expectCore}`);
  }
  if (!route.enough || !route.enough.trim()) fail(name, 'enough 文案为空');

  console.log(
    `· ${name}  ${steps.map((s) => `${s.label} ${s.lines}(${s.basis === 'code' ? fmtMinutes(s.minutes) : '按需'})`).join(' → ')}  够用 ${route.coreLines} 行 ${fmtMinutes(route.coreMinutes)}`,
  );
}

console.log(`\n检查 ${checked} 个仓库，失败 ${failures} 项`);
process.exit(failures ? 1 : 0);