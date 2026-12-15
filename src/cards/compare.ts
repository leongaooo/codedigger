/**
 * 对读页：把两份判定卡并排放，回答一个真实问题——"这两个，先读哪个？"
 *
 * 为什么不做"谁更好"的裁决：好不好取决于你要什么。判定器只负责把
 * 同一套口径下的数字和判断摆齐，剩下的判断权交回读者。
 * 这一页唯一敢断言的东西是"口径一致"——两份卡来自同一条流水线、同一个规则版本。
 */
import type { RepoBrief } from '../judge/brief.js';
import { esc, BASE_CSS, ogMeta } from './page.js';
import { fmtMinutes } from '../judge/route.js';

const SHAPE_CN: Record<string, string> = {
  library: '可安装的库',
  cli: '命令行工具',
  monorepo: '多包仓库',
  'script-collection': '脚本集合',
  app: '应用',
  unsupported: '暂时读不了',
};

/** 仓库名有时就是个占位（vuejs/core），对读标题写成"preact 和 core"读者认不出是谁 */
const NAME_ALIAS = new Map<string, string>([
  ['vuejs/core', 'Vue'],
  ['preactjs/preact', 'Preact'],
  ['socketio/socket.io', 'Socket.IO'],
  ['jquery/jquery', 'jQuery'],
  ['alpinejs/alpine', 'Alpine'],
  ['chalk/chalk', 'Chalk'],
  ['postcss/postcss', 'PostCSS'],
]);

export function readableName(s: { owner: string; name: string }): string {
  const alias = NAME_ALIAS.get(`${s.owner}/${s.name}`.toLowerCase());
  if (alias) return alias;
  return /^(core|src|main|repo|app|lib)$/i.test(s.name) ? s.owner : s.name;
}

export interface CompareSide {
  owner: string;
  name: string;
  shape: string;
  revision: string;
  brief: RepoBrief;
  size: { files: number; lines: number; modules: number };
  /** 读完前两步的投入；读不了或未算路线时为 null */
  route?: { coreLines: number; coreMinutes: number; keyPath: string; keyLines: number } | null;
  /**
   * 外部元数据（npm 最新版本、star、最近推送）。
   * 开放数据里带上它，别人做统计时不用再打一次 GitHub——限流是真实成本。
   */
  ext?: {
    version: string | null;
    publishedDays: number | null;
    stars: number | null;
    pushedDays: number | null;
  } | null;
}

const CMP_CSS = `
.cmp .bar{margin-bottom:26px}
.kicker{
  font-family:var(--mono);font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;
  color:var(--faint);margin:0 0 10px;
}
.cmp h1{
  font-size:clamp(28px,5.2vw,42px);line-height:1.22;letter-spacing:-.02em;
  margin:0 0 14px;font-weight:700;
}
.cmp h1 em{font-style:normal;color:var(--green)}
.lede{color:var(--muted);margin:0 0 30px;max-width:56ch;font-size:14.5px}

/* 体量尺：两条等宽轨道，长度就是行数比例。看一眼就知道差多少 */
.ruler{
  border:1px solid var(--line);border-radius:14px;background:rgba(255,255,255,.014);
  padding:16px 18px;margin-bottom:26px;
}
.ruler h2{
  font-family:var(--mono);font-size:11px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--faint);font-weight:500;margin:0 0 12px;
}
.rrow{display:grid;grid-template-columns:104px minmax(70px,1fr) auto;gap:12px;align-items:center;margin:9px 0}
.rrow .who{font-family:var(--mono);font-size:12.5px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rrow .track{height:8px;border-radius:99px;background:var(--soft);overflow:hidden;position:relative}
.rrow .fill{display:block;height:100%;border-radius:99px;transition:width .6s cubic-bezier(.2,.8,.2,1)}
.rrow.a .fill{background:linear-gradient(90deg,#3ddc97,#6fd3ff)}
.rrow.b .fill{background:linear-gradient(90deg,#f5b453,#3ddc97);opacity:.75}
.rrow .num{font-family:var(--mono);font-size:11.5px;color:var(--faint);text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:230px}

/* 两侧事实卡 */
.duo{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:30px}
.side{
  border:1px solid var(--line);border-radius:14px;padding:16px 16px 14px;
  background:linear-gradient(180deg,rgba(255,255,255,.022),transparent 60%);
}
.side .nm{font-family:var(--mono);font-size:13px;color:var(--text);word-break:break-all}
.side .nm b{color:#fff}
.side .shp{font-size:11.5px;color:var(--faint);margin:3px 0 12px;font-family:var(--mono)}
.side dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;margin:0;font-size:12.5px}
.side dt{color:var(--faint);font-family:var(--mono);font-size:11.5px}
.side dd{margin:0;color:var(--muted);text-align:right;font-variant-numeric:tabular-nums}
.side .first{
  margin:12px 0 0;padding-top:11px;border-top:1px solid var(--soft);
  font-size:13px;color:var(--text);line-height:1.6;
}
.side .first span{display:block;font-family:var(--mono);font-size:10.5px;color:var(--faint);letter-spacing:.1em;margin-bottom:4px}

/* 五条判断并排：同一个序号，两个答案 */
.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:0 0 12px}
.pair .cell{
  border:1px solid var(--soft);border-radius:12px;padding:13px 14px;background:rgba(255,255,255,.012);
}
.pair .idx{
  font-family:var(--mono);font-size:10.5px;color:var(--faint);letter-spacing:.1em;
  display:flex;gap:8px;align-items:center;margin-bottom:7px;
}
.pair .idx b{color:var(--green);font-weight:600}
.pair .claim{font-size:13.5px;line-height:1.6;margin:0 0 7px;color:var(--text);font-weight:600}
.pair .ev{
  font-family:var(--mono);font-size:11px;color:var(--faint);
  background:var(--panel);border:1px solid var(--soft);border-radius:5px;padding:2px 7px;
  display:inline-block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.pair .empty{color:var(--faint);font-size:12.5px;font-style:italic}

.note{
  border-left:2px solid var(--line);padding:2px 0 2px 14px;margin:26px 0;
  color:var(--muted);font-size:13.5px;max-width:60ch;
}
.duo-cta{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 30px}
.duo-cta a{
  flex:1 1 220px;border:1px solid var(--line);border-radius:12px;padding:13px 16px;
  font-size:13.5px;color:var(--text);text-decoration:none;background:var(--panel);
  transition:border-color .2s,transform .2s,color .2s;
}
.duo-cta a:hover{border-color:rgba(61,220,151,.5);color:#fff;transform:translateY(-1px);text-decoration:none}
.duo-cta a span{display:block;font-family:var(--mono);font-size:10.5px;color:var(--faint);margin-top:3px}

@media (max-width:560px){
  .duo,.pair{grid-template-columns:1fr}
  .rrow{grid-template-columns:84px 1fr;row-gap:2px}
  .rrow .num{grid-column:1/-1;text-align:left}
}
`;

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/** 读完前两步的投入：两侧口径一致，才谈得上"先读哪个" */
function coreLabel(side: CompareSide): string {
  if (!side.route) return '—';
  const pct = side.size.lines ? Math.round((side.route.coreLines / side.size.lines) * 100) : 0;
  return `${fmtMinutes(side.route.coreMinutes)} · ${fmt(side.route.coreLines)} 行 · 占 ${pct}%`;
}

/** 主体路径：取第一句判断的出处，目录（不带扩展名）时用它，文件时退回它的目录 */
function mainPath(side: CompareSide): string {
  const ev = side.brief.lines[0]?.evidence ?? '';
  if (!ev) return '—';
  if (/\.[a-z0-9]{1,8}$/i.test(ev)) {
    const i = ev.lastIndexOf('/');
    return i > 0 ? `${ev.slice(0, i)}/` : ev;
  }
  return ev;
}

function sideCard(side: CompareSide): string {
  return `
      <div class="side">
        <div class="nm"><b>${esc(side.owner)}</b>/${esc(side.name)}</div>
        <div class="shp">${esc(SHAPE_CN[side.shape] ?? side.shape)} · 修订 ${esc(side.revision || '未知')}</div>
        <dl>
          <dt>文件</dt><dd>${fmt(side.size.files)}</dd>
          <dt>行代码</dt><dd>${fmt(side.size.lines)}</dd>
          <dt>模块</dt><dd>${fmt(side.size.modules)}</dd>
          <dt>主体</dt><dd style="font-family:var(--mono);font-size:11.5px">${esc(mainPath(side))}</dd>
          <dt>读完够用</dt><dd>${coreLabel(side)}</dd>
        </dl>
        <p class="first"><span>第 1 条判断</span>${esc(side.brief.lines[0]?.claim ?? side.brief.headline)}</p>
      </div>`;
}

/** 两侧的最大够用线行数，用来把两条横条放在同一个刻度上 */
function coreRow(side: CompareSide, coreMax: number): string {
  const r = side.route;
  if (!r) {
    return `
    <div class="rrow">
      <span class="who">${esc(readableName(side))}</span>
      <span class="track"><i class="fill" style="width:6%"></i></span>
      <span class="num">读不了：没有可读源码</span>
    </div>`;
  }
  return `
    <div class="rrow">
      <span class="who">${esc(readableName(side))}</span>
      <span class="track"><i class="fill" style="width:${Math.max(6, Math.round((r.coreLines / coreMax) * 100))}%"></i></span>
      <span class="num">${fmtMinutes(r.coreMinutes)} · ${fmt(r.coreLines)} 行</span>
    </div>`;
}

/** 一句话：谁的投入更小；两边都读不了时明说 */
export function coreVerdict(a: CompareSide, b: CompareSide): string {
  if (!a.route || !b.route) return '有一侧给不出阅读路线，这一项不比较。';
  const ma = a.route.coreMinutes;
  const mb = b.route.coreMinutes;
  if (Math.abs(ma - mb) < 5) {
    return `两边的投入几乎一样（${fmtMinutes(ma)} / ${fmtMinutes(mb)}）：读哪个看你要解决的问题，不看时间。`;
  }
  const [less, more, sl, sm] = ma < mb ? [a, b, ma, mb] : [b, a, mb, ma];
  const ratio = Math.round((sm / Math.max(sl, 1)) * 10) / 10;
  return `${esc(readableName(less))} 更省时间：${fmtMinutes(sl)} 就能回答"它怎么工作"，${esc(readableName(more))} 要 ${fmtMinutes(sm)}，约 ${ratio} 倍。时间只是成本的一半，另一半是它能不能解决你的问题。`;
}

export function renderComparePage(
  a: CompareSide,
  b: CompareSide,
  origin: string,
  generatedAt: string,
): string {
  const base = origin.replace(/\/+$/, '');
  const slugA = `${a.owner}-${a.name}`;
  const slugB = `${b.owner}-${b.name}`;
  const selfUrl = `${base}/cards/compare/${slugA}-vs-${slugB}.html`;
  const title = `${readableName(a)} 和 ${readableName(b)}，先读哪个？— 码探对读`;
  const maxLines = Math.max(a.size.lines, b.size.lines, 1);
  const coreMax = Math.max(a.route?.coreLines ?? 0, b.route?.coreLines ?? 0, 1);
  const widthOf = (n: number) => `${Math.max(6, Math.round((n / maxLines) * 100))}%`;

  const showA = `${a.owner}/${a.name}`;
  const showB = `${b.owner}/${b.name}`;

  // 两侧各取前五条判断，按序号对齐；某侧不足时留空位而不是补话
  const depth = Math.max(a.brief.lines.length, b.brief.lines.length, 5);
  const rows: string[] = [];
  for (let i = 0; i < Math.min(depth, 5); i++) {
    const la = a.brief.lines[i];
    const lb = b.brief.lines[i];
    const cell = (side: CompareSide, line: typeof la, show: string) => `
      <div class="cell">
        <div class="idx"><b>${String(i + 1).padStart(2, '0')}</b>${esc(show)}</div>
        ${line ? `<p class="claim">${esc(line.claim)}</p>${line.evidence ? `<span class="ev">${esc(line.evidence)}</span>` : ''}` : '<p class="empty">这一条它给不出来</p>'}
      </div>`;
    rows.push(`      <div class="pair">${cell(a, la, showA)}${cell(b, lb, showB)}</div>`);
  }

  // 只说自己算得出的东西：口径一致（同一个规则版本、同一条流水线）
  const sameShape = a.shape === b.shape;

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    datePublished: generatedAt,
    author: { '@type': 'Organization', name: '码探 CodeDigger' },
    about: [showA, showB],
  };

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(`${showA} 与 ${showB} 的判定卡并排对照：文件数、行数、主体路径与五条判断，口径一致。`)}">
<link rel="canonical" href="${esc(selfUrl)}">
${ogMeta(base, `/cards/compare/${slugA}-vs-${slugB}.html`, title, `${showA} 与 ${showB} 并排对照：文件数、行数、主体路径与五条判断，口径一致。`)}
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>
<style>${BASE_CSS}${CMP_CSS}</style>
</head>
<body>
<div class="edge"></div>
<div class="wrap cmp">

  <div class="bar">
    <a class="home" href="../../"><span class="dot"></span>码探 CodeDigger</a>
    <a href="../">全部判定卡</a>
  </div>

  <p class="kicker">对读 · 两份卡，一套口径</p>
  <h1>${esc(readableName(a))} 和 ${esc(readableName(b))}，<br><em>先读哪个？</em></h1>
  <p class="lede">这一页不给排名。它只是把两份判定卡摆在一起：数字同口径、判断同顺序，读哪个由你的目的决定。</p>

  <section class="ruler">
    <h2>体量 · 行代码</h2>
    <div class="rrow a">
      <span class="who">${esc(readableName(a))}</span>
      <span class="track"><i class="fill" style="width:${widthOf(a.size.lines)}"></i></span>
      <span class="num">${fmt(a.size.lines)} 行 · ${fmt(a.size.files)} 文件</span>
    </div>
    <div class="rrow b">
      <span class="who">${esc(readableName(b))}</span>
      <span class="track"><i class="fill" style="width:${widthOf(b.size.lines)}"></i></span>
      <span class="num">${fmt(b.size.lines)} 行 · ${fmt(b.size.files)} 文件</span>
    </div>
  </section>

  <section class="ruler">
    <h2>投入 · 读完要多久</h2>
    ${coreRow(a, coreMax)}
    ${coreRow(b, coreMax)}
    <p class="note" style="margin:10px 0 0">${coreVerdict(a, b)}</p>
  </section>

  <section class="duo">${sideCard(a)}${sideCard(b)}</section>

  <div class="sectitle">五条判断 · 同一个问题，两个答案</div>
  ${rows.join('\n')}

  <p class="note">${sameShape ? `两边都是${esc(SHAPE_CN[a.shape] ?? a.shape)}，判定器用的是同一套规则、同一个规则版本，所以这些数字可以直接比较。` : `两边类型不同（${esc(SHAPE_CN[a.shape] ?? a.shape)} / ${esc(SHAPE_CN[b.shape] ?? b.shape)}），数字可比，但"值不值得读"的答案不在一把尺子上。`}</p>

  <div class="duo-cta">
    <a href="../${esc(slugA)}.html">看 ${esc(readableName(a))} 的完整判定卡 <span>${esc(showA)} · 五条判断 + 可展开原文</span></a>
    <a href="../${esc(slugB)}.html">看 ${esc(readableName(b))} 的完整判定卡 <span>${esc(showB)} · 五条判断 + 可展开原文</span></a>
  </div>

  <footer>
    <span>码探 CodeDigger · 只读的代码仓库理解工具</span>
    <a href="../">全部判定卡</a>
  </footer>
</div>
</body>
</html>`;
}
export interface CompareIndexItem {
  slug: string;
  a: string;
  b: string;
  verdict: string;
}

/**
 * 对读目录：12 组并排读的入口。
 * 单张卡回答"它怎么样"，对读页回答"这两个先读哪个"，而这一页回答
 * "我手上这个问题，卡库里是不是已经有人并排比过了"。
 */
export function renderCompareIndex(items: CompareIndexItem[], origin: string, generatedAt: string): string {
  const rows = items
    .map(
      (it) => `
      <a class="crow" href="./${esc(it.slug)}.html">
        <span class="cnm">${esc(it.a)} <i>vs</i> ${esc(it.b)}</span>
        <span class="cv">${it.verdict}</span>
        <span class="cgo">并排读 →</span>
      </a>`,
    )
    .join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>对读目录：${items.length} 组该并排看的仓库 — 码探</title>
<meta name="description" content="码探卡库的对读索引：${items.length} 组仓库并排比较，每组一句话说清谁的投入更小、该先读哪个。">
<link rel="canonical" href="${origin}/cards/compare/">
${ogMeta(origin, '/cards/compare/', `对读目录：${items.length} 组该并排看的仓库`, `${items.length} 组仓库并排比较，每组一句话说清谁的投入更小、该先读哪个。`)}
<style>${BASE_CSS}
.cmp{max-width:820px;margin:0 auto;padding:48px 22px 80px}
.back{color:var(--faint);text-decoration:none;font-size:13px}
.back:hover{color:var(--green)}
h1{font-size:clamp(26px,4.8vw,38px);line-height:1.24;letter-spacing:-.02em;margin:22px 0 12px;font-weight:700}
h1 em{font-style:normal;color:var(--green)}
.lede{color:var(--muted);margin:0 0 30px;max-width:60ch;font-size:14.5px;line-height:1.72}
.crow{display:block;padding:15px 0;border-top:1px solid var(--soft);text-decoration:none;color:inherit}
.crow:hover{background:rgba(255,255,255,.02)}
.cnm{display:block;font-size:15px;font-weight:600;letter-spacing:-.01em;margin-bottom:6px}
.cnm i{font-style:normal;color:var(--faint);font-weight:400;padding:0 3px}
.cv{display:block;font-size:13px;color:var(--muted);line-height:1.7}
.cgo{display:inline-block;margin-top:7px;font-family:var(--mono);font-size:11px;color:var(--green)}
.foot{margin-top:34px;padding-top:18px;border-top:1px solid var(--soft);color:var(--faint);font-size:12px;line-height:1.8}
@media(max-width:560px){.cmp{padding:32px 16px 64px}}
</style>
</head>
<body>
<div class="cmp">
  <a class="back" href="../">← 卡库</a>
  <h1>${items.length} 组该<em>并排看</em>的仓库</h1>
  <p class="lede">单张卡告诉你一个仓库怎么样，这一页告诉你哪两个值得放在一起比。每组都按同一套口径算了「读完够用」的投入，所以下面那句话是可以拿来决定的，不是形容词。</p>
  ${rows}
  <p class="foot">生成于 ${esc(generatedAt)} · <a href="../method.html" style="color:var(--faint)">五条判断怎么算出来的 →</a></p>
</div>
</body>
</html>`;
}
