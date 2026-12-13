/**
 * 阅读路线：把「值不值得读」推到「要花多少时间、先读哪一层、读到哪算够」。
 *
 * 判定卡回答了"要不要读"，但没回答"读多久"。于是大部分"值得读"都停在收藏夹里。
 * 这一层只做一件事：给出一个可执行的投入预算，并且把"够用线"画出来——
 * 不是"全仓 4.4 万行"，而是"读完这 3,000 行你就能回答它怎么工作"。
 *
 * 行数是数出来的（code），时间是估的（infer），两者必须分开写。
 */
import type { JudgeFacts } from './facts.js';

/**
 * 精读速度：40 行/分钟，一行不漏地看，不是扫。
 * 这个数字是估的，卡片上必须写清依据，读者才能自己折算（他若 80 行/分钟，时间就减半）。
 */
export const LINES_PER_MIN = 40;

export interface RouteStep {
  /** 骨架 / 主线 / 边界 */
  label: string;
  /** 读什么：文件路径或模块目录 */
  path: string;
  lines: number;
  minutes: number;
  /** 这一步解决什么问题，读完能回答什么 */
  note: string;
  basis: 'code' | 'infer';
}

export interface ReadRoute {
  steps: RouteStep[];
  /** 前两步的合计行数：回答"它怎么工作"的最小投入 */
  coreLines: number;
  coreMinutes: number;
  /** 全仓读完的估算 */
  allMinutes: number;
  /** 够用线的一句话结论 */
  enough: string;
}

/** 少于 3 分钟不显示 3 分钟以下：读一个文件还有上下文切换成本 */
export function fmtMinutes(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return '不到 1 分钟';
  if (m < 60) {
    const r = Math.max(3, Math.round(m / 5) * 5);
    return `约 ${r} 分钟`;
  }
  const h = m / 60;
  const shown = h >= 10 ? Math.round(h) : Math.round(h * 10) / 10;
  return `约 ${String(shown).replace(/\.0$/, '')} 小时`;
}

const minutes = (lines: number) => lines / LINES_PER_MIN;

function inDir(path: string, dir: string): boolean {
  // 主体在仓库根（'.'）时只认根目录里的文件。lodash 的根目录主线一度把 fp/ 下两份
  // 文件（_baseConvert、_mapping）算进"仓库根目录这一层"，因为它们路径里没有 '/'…
  // 其实有，是没有把 dir='.' 当成"只看第一层"。
  if (dir === '.' || dir === '') return !path.includes('/');
  const d = dir.replace(/\/+$/, '');
  return path === d || path.startsWith(`${d}/`);
}

/** 模块路径统一成 `a/b/` 形式，避免 `a/b//` 这种内部拼接痕迹漏到页面上 */
function dirLabel(dir: string): string {
  if (dir === '.' || dir === '') return '仓库根目录';
  return `${dir.replace(/\/+$/, '')}/`;
}

/**
 * 单层投入上限：4,000 行（约 1 小时 40 分）。
 * 超过它的模块（vite 的 packages/vite 有 4.9 万行）说"这一层全读完"是没有意义的数字，
 * 读者只会关掉页面。截断必须写在明面上，不能悄悄改数字。
 */
const MAIN_CAP = 4000;

export function buildRoute(facts: JudgeFacts): ReadRoute | null {
  // 读不了的仓库给不出路线：编一条出来就是骗人。
  if (facts.shape === 'unsupported') return null;

  const total = facts.size.lines;
  if (!total) return null;

  const steps: RouteStep[] = [];

  // 第一层：骨架。优先地基文件（被多处引用、且不是碎屑），否则最重的一份。
  const key = facts.files.key[0];
  const heavy = facts.files.largest[0];
  if (key && key.inDegree >= 2 && key.lines >= 40) {
    steps.push({
      label: '骨架',
      path: key.path,
      lines: key.lines,
      minutes: minutes(key.lines),
      note: `全仓有 ${key.inDegree} 处引用指向它，先把这份读懂，后面几处才看得懂`,
      basis: 'code',
    });
  } else if (heavy && heavy.lines >= 40) {
    const tiny = facts.size.files <= 3;
    steps.push({
      label: '骨架',
      path: heavy.path,
      lines: heavy.lines,
      minutes: minutes(heavy.lines),
      note: tiny
        ? `全仓就 ${facts.size.files} 个文件，从最重的这份开始就够了`
        : `全仓最重的一份（${heavy.inDegree} 处引用）：这个仓库没有集中的地基文件，只能从它切进去`,
      basis: 'code',
    });
  }

  // 第二层：主线。不按整个模块算——读代码不是把目录里每个文件都读完，
  // 而是先啃这一层最重的几份。模块行数只用来描述规模，投入只算这几份。
  const main = facts.core.main[0];
  if (main && main.lineCount > 0) {
    const overlap = steps[0] && inDir(steps[0].path, main.dir) ? Math.min(steps[0].lines, main.lineCount) : 0;
    const cand = facts.files.largest
      .filter((f) => inDir(f.path, main.dir))
      // 骨架已经算在第一步里了，主线不能再把同一份文件算一遍：
      // zod 的 packages/zod/src/v4/core/schemas.ts 既是骨架，又被列进"最重的 3 份"，
      // 读者会以为要读两遍，投入也被重复计。路径前缀可能不一致，用后缀比对。
      .filter((f) => {
        if (!steps[0]) return true;
        const a = f.path;
        const b = steps[0].path;
        return !(a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`));
      })
      .slice(0, 3);
    const picked = cand.reduce((a, f) => a + f.lines, 0);
    const restOfMain = main.lineCount - overlap;
    // 只留文件名会撞名：zod 有 v4/core/schemas.ts 和 v4/classic/schemas.ts，
    // 卡上写「schemas.ts」读者分不清是哪一个。带上上一级目录。
    const names = cand
      .map((f) => {
        const parts = f.path.split('/');
        const label = parts.length > 1 ? parts.slice(-2).join('/') : parts[0];
        return `${label}（${f.lines}）`;
      })
      .join('、');

    if (picked >= 40) {
      steps.push({
        label: '主线',
        path: dirLabel(main.dir),
        lines: picked,
        minutes: minutes(picked),
        note: `这一层 ${main.fileCount} 个文件、${main.lineCount.toLocaleString('en-US')} 行，先啃最重的 ${cand.length} 份：${names}`,
        basis: 'code',
      });
    } else if (restOfMain >= 40) {
      // 拿不到模块内的文件排行（全仓最大的几份不在这个模块里）时退回模块总量。
      // 这一层可能几千到几万行，超过上限就截断，并把截断写清楚。
      const capped = Math.min(restOfMain, MAIN_CAP);
      steps.push({
        label: '主线',
        path: dirLabel(main.dir),
        lines: capped,
        minutes: minutes(capped),
        note:
          restOfMain > capped
            ? `这一层 ${main.fileCount} 个文件、${restOfMain.toLocaleString('en-US')} 行，全读完不现实：按先啃入口与核心 ${capped.toLocaleString('en-US')} 行估算，剩下的按需取舍`
            : `${main.fileCount} 个文件，是真正干活的那一层`,
        basis: 'code',
      });
    }
  }

  const readCore = steps.reduce((a, s) => a + s.lines, 0);
  if (!steps.length) return null;

  // 第三层：边界。不读也不影响"它怎么工作"，但改它的时候躲不开。
  const rest = Math.max(0, total - readCore);
  if (rest > 0) {
    steps.push({
      label: '边界',
      path: '其余全仓',
      lines: rest,
      // 边界不是"要读的台阶"，给一个 24 小时的数字只会把读者吓走。
      minutes: 0,
      note: '测试、示例、类型与边角工具：不影响你回答"它怎么工作"，等你要改它的时候再看',
      basis: 'infer',
    });
  }

  const coreSteps = steps.filter((s) => s.label !== '边界');
  const coreLines = coreSteps.reduce((a, s) => a + s.lines, 0);
  const coreMinutes = minutes(coreLines);
  const allMinutes = minutes(total);

  // 够用线必须带具体数字，否则又变成一句正确的废话。
  const pct = Math.round((coreLines / total) * 100);
  const enough =
    pct >= 85
      ? `这个仓库没有能整段跳过的部分：前两步 ${coreLines.toLocaleString('en-US')} 行、占全仓 ${pct}%，${fmtMinutes(coreMinutes)}。读不动的不是它，是你的时间——按这个预算决定要不要开始。`
      : coreLines >= total
        ? `全仓 ${total.toLocaleString('en-US')} 行读一遍也就 ${fmtMinutes(allMinutes)}，这个规模可以直接全过。`
        : `读完前两步，${coreLines.toLocaleString('en-US')} 行、占全仓 ${pct}%，${fmtMinutes(coreMinutes)}——就够回答"它怎么工作"。剩下 ${rest.toLocaleString('en-US')} 行不影响这个答案，只在你要改它的时候才需要。`;

  return { steps, coreLines, coreMinutes, allMinutes, enough };
}