/**
 * 「65 个仓库的数字」：把卡库当成一份数据集来统计。
 *
 * 单张卡回答"这个仓库怎么样"，对读页回答"这两个先读哪个"，这一页回答
 * "65 个主流仓库放在一起，能看出什么"。数字全部来自同一次判定（同一版规则、
 * 同一天），所以横向比较是成立的。
 *
 * 有一条要诚实：第 3 条只在能算出依赖数的时候给数（库形态），多包形态给的是
 * "该装哪个子包"。所以依赖那一栏只有 21 个样本，页面直接标样本量，不假装 65/65。
 */
import { esc, BASE_CSS, ogMeta } from './page.js';

export interface StatsItem {
  owner: string;
  name: string;
  shape: string;
  lines: number;
  coreLines: number;
  coreMinutes: number;
  /** 第 1 条判断里的主体目录（如 packages/core/），解析失败时为空 */
  mainDir: string;
  /** 第 3 条判断里的运行时依赖数，解析不到时为 null */
  deps: number | null;
}

const SHAPE_CN: Record<string, string> = {
  library: '库',
  cli: '命令行',
  monorepo: '多包',
  'script-collection': '脚本集合',
  app: '应用',
  unsupported: '读不了',
};

interface Bucket {
  label: string;
  hint: string;
  n: number;
}

function bar(b: Bucket, max: number, unit = '个'): string {
  const pct = max ? Math.max(2, Math.round((b.n / max) * 100)) : 0;
  return `
      <div class="brow">
        <span class="bl">${esc(b.label)}</span>
        <span class="btrack"><i style="width:${pct}%"></i></span>
        <span class="bn">${b.n} ${unit}</span>
        <span class="bh">${esc(b.hint)}</span>
      </div>`;
}

const STATS_CSS = `
.dl{display:flex;justify-content:space-between;align-items:center;gap:18px;flex-wrap:wrap;
  border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:26px 0 0;
  background:linear-gradient(140deg,rgba(61,220,151,.07),transparent 65%)}
.dl .dt{font-weight:700;font-size:15.5px;margin-bottom:4px}
.dl .dd{margin:0;font-size:13px;color:var(--muted);max-width:56ch}
.dl .dd b{color:var(--green)}
.dlb{display:inline-block;padding:10px 16px;border-radius:9px;border:1px solid rgba(61,220,151,.5);
  background:rgba(61,220,151,.12);color:#fff;font-size:13.5px;text-decoration:none;white-space:nowrap}
.dlb:hover{background:rgba(61,220,151,.2);text-decoration:none}
.facts{max-width:820px;margin:0 auto;padding:48px 22px 80px}
.facts .back{color:var(--faint);text-decoration:none;font-size:13px}
.facts .back:hover{color:var(--green)}
.facts h1{font-size:clamp(26px,4.8vw,40px);line-height:1.24;letter-spacing:-.02em;margin:22px 0 12px;font-weight:700}
.facts h1 em{font-style:normal;color:var(--green)}
.facts .lede{color:var(--muted);margin:0 0 10px;max-width:62ch;font-size:14.5px;line-height:1.72}
.facts .meta{font-family:var(--mono);font-size:11.5px;color:var(--faint);margin:0 0 30px}
.facts h2{font-size:16px;letter-spacing:-.01em;margin:32px 0 6px;font-weight:600}
.facts .sub{color:var(--faint);font-size:12.5px;margin:0 0 12px;line-height:1.6}
.brow{display:grid;grid-template-columns:96px 1fr 56px;gap:4px 12px;align-items:center;padding:9px 0;border-top:1px solid var(--soft)}
.bl{font-size:13px;color:var(--text)}
.btrack{display:block;height:6px;border-radius:99px;background:var(--soft);overflow:hidden}
.btrack i{display:block;height:100%;background:linear-gradient(90deg,rgba(61,220,151,.55),var(--green));border-radius:99px}
.bn{font-family:var(--mono);font-size:12px;color:var(--green);text-align:right;white-space:nowrap}
.bh{grid-column:1/-1;font-size:11.5px;color:var(--faint);line-height:1.55}
.foot{margin-top:36px;padding-top:18px;border-top:1px solid var(--soft);color:var(--faint);font-size:12px;line-height:1.9}
@media(max-width:560px){
  .facts{padding:32px 16px 64px}
  .brow{grid-template-columns:84px 1fr 52px}
  .bl{font-size:12.5px}
}
`;

export function renderStatsPage(
  items: StatsItem[],
  origin: string,
  generatedAt: string,
  rulesVersion: number,
): string {
  const n = items.length;
  const pct = (k: number) => `${Math.round((k / Math.max(n, 1)) * 100)}%`;

  // 形态
  const shapeCount = new Map<string, number>();
  for (const it of items) shapeCount.set(it.shape, (shapeCount.get(it.shape) ?? 0) + 1);
  const shapeBuckets: Bucket[] = [...shapeCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => ({ label: SHAPE_CN[k] ?? k, hint: `${pct(v)} 的仓库是这一类`, n: v }));

  // 投入：四档
  // 用阈值切，不用 lo/hi 区间：分钟数是浮点，30.5 这类值会从区间的缝里漏掉
  // （第一版就这么少算了一个仓库，13+19+19+13=64）。
  const tierOf = (m: number) => (m <= 30 ? 0 : m <= 90 ? 1 : m <= 180 ? 2 : 3);
  const tiers = [
    { label: '半小时内', hint: '一杯咖啡能读完，够确认它是不是你要的那类东西' },
    { label: '半小时到 1.5 小时', hint: '一个想法的时间，能读完骨架和主线' },
    { label: '1.5 到 3 小时', hint: '要分两次，中间得停下来写点东西' },
    { label: '3 小时以上', hint: '读它等于接手它，别用零碎时间' },
  ];
  const tierBuckets: Bucket[] = tiers.map((t, i) => ({
    label: t.label,
    hint: t.hint,
    n: items.filter((it) => tierOf(it.coreMinutes) === i).length,
  }));
  const overHalf = items.filter((it) => it.coreMinutes > 90).length;

  // 依赖（只有能算出数的那些）
  const withDeps = items.filter((it) => it.deps !== null);
  const depZero = withDeps.filter((it) => it.deps === 0).length;
  const depBuckets: Bucket[] = [
    { label: '0 个', hint: '装完直接进你的代码，不拖任何东西', n: depZero },
    { label: '1–3 个', hint: '带进一两个同作者的小包，传递依赖很少', n: withDeps.filter((it) => (it.deps ?? 0) >= 1 && (it.deps ?? 0) <= 3).length },
    { label: '4–15 个', hint: '中等，装之前看一眼 lock 文件', n: withDeps.filter((it) => (it.deps ?? 0) >= 4 && (it.deps ?? 0) <= 15).length },
    { label: '15 个以上', hint: '装一个，进来一串', n: withDeps.filter((it) => (it.deps ?? 0) > 15).length },
  ];

  // 主体目录
  const dirCount = new Map<string, number>();
  for (const it of items) {
    if (!it.mainDir) continue;
    const key = it.mainDir.includes('/') ? `${it.mainDir.split('/')[0]}/` : it.mainDir;
    dirCount.set(key, (dirCount.get(key) ?? 0) + 1);
  }
  const dirBuckets: Bucket[] = [...dirCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .map(([k, v]) => ({ label: k, hint: `${v} 个仓库的主体在这里`, n: v }));

  const maxOf = (bs: Bucket[]) => Math.max(...bs.map((b) => b.n), 1);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${n} 个主流仓库的数字 — 码探</title>
<meta name="description" content="${n} 个开源仓库的判定结果放在一起统计：形态分布、读完要多久、装完带进几个依赖、主体在哪个目录。">
<link rel="canonical" href="${origin}/cards/facts.html">
${ogMeta(origin, '/cards/facts.html', `${n} 个主流仓库的数字`, `形态分布、读完要多久、装完带进几个依赖、主体在哪个目录——${n} 个仓库摆在一起才看得出的东西。`)}
<style>${BASE_CSS}${STATS_CSS}</style>
</head>
<body>
<div class="facts">
  <a class="back" href="./">← 卡库</a>
  <h1>${n} 个主流仓库，<em>放在一起</em>是什么样</h1>
  <p class="lede">单张卡回答"这个仓库怎么样"，对读页回答"这两个先读哪个"。这一页换一个角度：把 ${n} 张卡当成一份数据集。所有数字来自同一次判定——同一版规则、同一天、同一套口径，所以横向比较是成立的。</p>
  <p class="meta">生成于 ${esc(generatedAt)} · 规则 v${rulesVersion} · 样本 ${n} 个仓库</p>

  <h2>它们是什么</h2>
  <p class="sub">按「这个仓库是拿来干什么的」分类，不是按语言。</p>
  ${shapeBuckets.map((b) => bar(b, maxOf(shapeBuckets), '个')).join('')}

  <h2>读完要多久</h2>
  <p class="sub">口径是「骨架 + 主线」，读到能回答"它怎么工作"为止，不含边界与测试。${overHalf} 个仓库（${pct(overHalf)}）超过 1.5 小时。</p>
  ${tierBuckets.map((b) => bar(b, maxOf(tierBuckets), '个')).join('')}

  <h2>装完会带进几个依赖</h2>
  <p class="sub">这一栏只有 ${withDeps.length} 个样本：第 3 条判断在「库」形态上才给依赖数，多包形态给的是"该装哪个子包"。${depZero} 个装完是干净的 0 依赖。</p>
  ${depBuckets.map((b) => bar(b, maxOf(depBuckets), '个')).join('')}

  <h2>主体在哪个目录</h2>
  <p class="sub">「主体」指承担主要逻辑的目录——不是文件最多的那个，是改它影响最大的那个。</p>
  ${dirBuckets.map((b) => bar(b, maxOf(dirBuckets), '个')).join('')}

  <div class="dl">
    <div>
      <div class="dt">这份数据可以下载</div>
      <p class="dd">${n} 条，机器可读：形态、文件数、行数、读完够用线、主体路径，以及五条判断的结论与出处。<b>CC BY 4.0</b>——做自己的统计、画自己的图都不用问我，署名就行。</p>
    </div>
    <a class="dlb" href="./data.json" download>下载 data.json</a>
  </div>

  <p class="foot">
    ${dirBuckets[0] ? `<b>${esc(dirBuckets[0].label)}</b> 是最常见的主体位置（${dirBuckets[0].n} 个），意味着大部分主流仓库是多包结构，读之前先确认要读哪个子包。<br>` : ''}
    这些数字不是排行榜：五条判断回答五个不同问题，跨类比较数字可以，比较结论不行。<br>
    <a href="./method.html" style="color:var(--faint)">五条判断怎么算出来的 →</a> ·
    <a href="./report.html" style="color:var(--faint)">横向体检表 →</a> ·
    <a href="./hours.html" style="color:var(--faint)">按你的时间挑 →</a>
  </p>
</div>
</body>
</html>`;
}