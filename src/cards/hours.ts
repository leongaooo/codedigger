/**
 * 「这个周末读哪个」：把 24 张卡的投入预算按时间排成一条刻度。
 *
 * 判定卡和体检表都在回答"这个仓库怎么样"，这一页只回答一个问题：
 * 我现在有多少时间，能读完哪些。横条长度就是分钟数，不是行数——
 * 行数对读者没有直接意义，时间才有。
 */
import { esc, BASE_CSS, ogMeta } from './page.js';
import { fmtMinutes } from '../judge/route.js';

export interface HoursItem {
  owner: string;
  name: string;
  /** 全仓纯代码行 */
  lines: number;
  coreLines: number;
  coreMinutes: number;
  /** 骨架文件与它的行数，用来判断"从哪切进去" */
  keyPath: string;
  keyLines: number;
}

interface Bucket {
  id: string;
  title: string;
  hint: string;
  max: number;
}

/** 分档按"你手上的时间"来，不按分钟平均切 */
const BUCKETS: Bucket[] = [
  { id: 'coffee', title: '一杯咖啡', hint: '半小时以内，先确认它是不是你要的那类东西', max: 30 },
  { id: 'afternoon', title: '一个下午', hint: '1 到 3 小时，能读完骨架与主线，够回答"它怎么工作"', max: 180 },
  { id: 'weekend', title: '一个周末', hint: '3 到 8 小时，需要分两次，中间要停下来写点东西', max: 480 },
  { id: 'project', title: '一个项目周期', hint: '8 小时以上，读它等于接手它，别用零碎时间', max: Infinity },
];

const HOURS_CSS = `
.hours .barlinks{display:flex;gap:16px;flex-wrap:wrap}
.hours .barlinks a{color:var(--muted);text-decoration:none;font-size:13px}
.hours .barlinks a:hover{color:var(--green)}
.hours .lede{color:var(--muted);margin:0 0 26px;max-width:60ch;font-size:14.5px}
.hours h1{font-size:clamp(28px,5.2vw,42px);line-height:1.22;letter-spacing:-.02em;margin:0 0 14px;font-weight:700}
.hours h1 em{font-style:normal;color:var(--green)}
.bkt{margin:0 0 34px}
.bkt-h{display:flex;align-items:baseline;gap:10px;margin:0 0 4px;flex-wrap:wrap}
.bkt-h b{font-size:16px;letter-spacing:-.01em}
.bkt-h span{font-family:var(--mono);font-size:11px;color:var(--faint)}
.bkt-hint{color:var(--faint);font-size:12.5px;margin:0 0 12px;line-height:1.6}
.item{
  display:grid;grid-template-columns:1fr auto;gap:2px 14px;align-items:baseline;
  padding:11px 0;border-top:1px solid var(--soft);text-decoration:none;color:inherit;
}
.item:hover{background:rgba(255,255,255,.02)}
.item .nm{font-size:14px;font-weight:600;letter-spacing:-.01em}
.item .nm i{font-style:normal;color:var(--faint);font-weight:400}
.item .key{grid-column:1;font-family:var(--mono);font-size:11px;color:var(--faint);word-break:break-all}
.item .mins{grid-column:2;grid-row:1;font-family:var(--mono);font-size:13px;color:var(--green);white-space:nowrap}
.item .pct{grid-column:2;grid-row:2;font-family:var(--mono);font-size:10.5px;color:var(--faint);text-align:right;white-space:nowrap}
.item .bar{grid-column:1/-1;display:block;padding:0;box-sizing:content-box;height:4px;border-radius:99px;background:var(--soft);overflow:hidden;margin-top:8px}
.item .bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#3ddc97,#6fd3ff)}
.item .bar.b2 i{background:linear-gradient(90deg,#6fd3ff,#8f9bff)}
.item .bar.b3 i{background:linear-gradient(90deg,#c9a0ff,#ff9bc7)}
.item .bar.b4 i{background:linear-gradient(90deg,#ff9b7a,#ffd37a)}
.sum{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 30px}
.sum div{flex:1 1 140px;background:rgba(255,255,255,.03);border:1px solid var(--soft);border-radius:12px;padding:12px 14px}
.sum b{display:block;font-family:var(--mono);font-size:20px;color:var(--green);letter-spacing:-.02em}
.sum span{font-size:11.5px;color:var(--faint)}
`;

export function renderHoursPage(items: HoursItem[], origin: string, generatedAt: string): string {
  const base = origin.replace(/\/+$/, '');
  if (!items.length) throw new Error('hours: 没有可统计的仓库');
  const sorted = [...items].sort((a, b) => a.coreMinutes - b.coreMinutes);
  const maxMin = Math.max(...sorted.map((i) => i.coreMinutes), 1);
  const under3h = sorted.filter((i) => i.coreMinutes <= 180).length;
  const totalH = sorted.reduce((n, i) => n + i.coreMinutes, 0) / 60;

  const bucketOf = (m: number, min: number): number => {
    const idx = BUCKETS.findIndex((b) => m <= b.max);
    return idx === -1 ? BUCKETS.length - 1 : idx;
  };

  const sections = BUCKETS.map((bkt, bi) => {
    const rows = sorted.filter((it) => bucketOf(it.coreMinutes, 0) === bi);
    if (!rows.length) return '';
    return `
  <section class="bkt">
    <p class="bkt-h"><b>${esc(bkt.title)}</b><span>${rows.length} 个仓库</span></p>
    <p class="bkt-hint">${esc(bkt.hint)}</p>
    ${rows
      .map((it) => {
        const pct = it.lines ? Math.round((it.coreLines / it.lines) * 100) : 0;
        const width = Math.max(6, Math.round(Math.sqrt(it.coreMinutes / maxMin) * 100));
        return `
    <a class="item" href="./${esc(it.owner)}-${esc(it.name)}.html">
      <span class="nm">${esc(it.owner)}<i> / </i>${esc(it.name)}</span>
      <span class="mins">${fmtMinutes(it.coreMinutes)}</span>
      <span class="key">从 ${esc(it.keyPath)}（${it.keyLines} 行）切进去</span>
      <span class="pct">${it.coreLines.toLocaleString('en-US')} 行 · 占全仓 ${pct}%</span>
      <span class="bar b${bi + 1}"><i style="width:${width}%"></i></span>
    </a>`;
      })
      .join('')}
  </section>`;
  }).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>这个周末读哪个？按时间排的 ${items.length} 个开源仓库 · 码探</title>
<meta name="description" content="把 ${items.length} 个开源仓库按「读完要多久」排序：${under3h} 个能在 3 小时内读完主体，读完全部约 ${Math.round(totalH)} 小时。每一格都能点回对应的判定卡。">
${ogMeta(origin, '/cards/hours.html', '这个周末读哪个？', `${items.length} 个开源仓库按读完主体要多久排序：${under3h} 个能在 3 小时内读完。`)}
<style>${BASE_CSS}${HOURS_CSS}</style>
</head>
<body>
<div class="wrap hours">
  <div class="bar">
    <a class="home" href="../"><span class="dot"></span>码探 CodeDigger</a>
    <span class="barlinks"><a href="./">判定卡库</a><a href="./report.html">横向体检</a><a href="./method.html">口径</a></span>
  </div>

  <p class="kicker">按时间排 · ${items.length} 个仓库 · ${esc(generatedAt)}</p>
  <h1>你现在有多少时间，<br><em>就读哪个。</em></h1>
  <p class="lede">每一格的时间是"读完前两步、能回答它怎么工作"的预算，按 40 行/分钟精读折算。横条是投入时间的平方根刻度（不然 10 分钟的仓库只有 2% 宽，直接看不见），百分比是它占全仓的比例——低不一定是优点，那是它外围有一大堆测试和语言包。</p>

  <div class="sum">
    <div><b>${under3h}</b><span>个仓库 3 小时内读完主体</span></div>
    <div><b>${Math.round(totalH)}</b><span>小时读完全部 ${items.length} 个</span></div>
    <div><b>${fmtMinutes(sorted[0].coreMinutes)}</b><span>最快的一个：${esc(sorted[0].name)}</span></div>
  </div>
${sections}

  <div class="cta">
    <a class="btn primary" href="./">看 ${items.length} 张判定卡 →</a>
    <a class="btn" href="./report.html">横向体检</a>
    <a class="btn" href="../writing/">实战记录</a>
  </div>

  <footer>
    <span>码探 CodeDigger · 只读的代码仓库理解工具</span>
    <a href="${esc(base)}/cards/">codedigger.leongao.me</a>
  </footer>
</div>
</body>
</html>`;
}