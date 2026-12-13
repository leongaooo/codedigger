/**
 * 横向体检页：把一批判定卡里的同类数字放到一起，回答"一批开源仓库长什么样"。
 *
 * 为什么值得单独一页：单张卡回答"这个仓库值不值得读"，一批卡放一起才能回答
 * "开源项目的结构有没有规律"。后一个问题才是我读代码时真正想知道的。
 *
 * 只做汇总，不做评分：所有数字都能回到具体的卡，卡上每条判断都能回到源码。
 */
import type { RepoBrief } from '../judge/brief.js';
import { esc, BASE_CSS, ogMeta } from './page.js';
import { fmtMinutes } from '../judge/route.js';

const SHAPE_CN: Record<string, string> = {
  library: '库',
  cli: '命令行',
  monorepo: '多包',
  'script-collection': '脚本',
  app: '应用',
  unsupported: '读不了',
};

export interface ReportItem {
  owner: string;
  name: string;
  shape: string;
  files: number;
  lines: number;
  modules: number;
  brief: RepoBrief;
  /** 读完前两步的投入（回答"它怎么工作"的最小代价）；读不了的仓库为 null */
  coreLines?: number | null;
  coreMinutes?: number | null;
}

/** 从判定文本里取数字。取不到就返回 null——不在汇总页上补一句估出来的话。 */
function parseFacts(item: ReportItem) {
  const l = item.brief.lines;
  const textOf = (i: number) => `${l[i]?.claim ?? ''} ${l[i]?.detail ?? ''}`;

  const share = /占全仓 (\d+)%/.exec(textOf(0));
  const deps =
    /运行时依赖 (\d+) 个/.exec(textOf(2)) ??
    /会带进 (\d+) 个运行时依赖/.exec(textOf(2)) ??
    /运行时依赖 0 个/.exec(textOf(2));
  const noDeps = /运行时依赖 0 个|会带进 0 个运行时依赖/.test(textOf(2));
  const stars = /([\d,]+) star/.exec(textOf(3));
  // 当天/昨日的推送在 brief 里写成"今天有推送/昨天有推送"，不是"0 天前"
  const pushed =
    /(\d+) 天前有推送/.exec(textOf(3)) ??
    (/今天有推送/.test(textOf(3)) ? ['', '0'] : /昨天有推送/.test(textOf(3)) ? ['', '1'] : null);
  const fanout = /静态引用只有 (\d+) 处|连累 (\d+) 处/.exec(textOf(4));
  const maintenance = /维护模式|已弃用|归档/.test(textOf(3));

  return {
    share: share ? Number(share[1]) : null,
    deps: noDeps ? 0 : deps ? Number(deps[1]) : null,
    stars: stars ? Number(stars[1].replace(/,/g, '')) : null,
    pushed: pushed ? Number(pushed[1]) : null,
    fanout: fanout ? Number(fanout[1] ?? fanout[2]) : null,
    maintenance,
  };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

const REPORT_CSS = `
.rep .kicker{font-family:var(--mono);font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--faint);margin:0 0 10px}
.rep h1{font-size:clamp(26px,4.6vw,38px);line-height:1.26;letter-spacing:-.02em;margin:0 0 14px;font-weight:700}
.rep h1 em{font-style:normal;color:var(--green)}
.rep .lede{color:var(--muted);margin:0 0 28px;max-width:58ch;font-size:14.5px}

.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:0 0 26px}
.tile{border:1px solid var(--line);border-radius:13px;padding:14px 15px;background:linear-gradient(180deg,rgba(255,255,255,.025),transparent)}
.tile b{display:block;font-family:var(--mono);font-size:22px;color:#fff;font-weight:600;line-height:1.25}
.tile span{font-size:11.5px;color:var(--faint);font-family:var(--mono)}

.bars{margin:0 0 28px}
.bars h2,.tbl h2{
  font-family:var(--mono);font-size:11px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--faint);font-weight:500;margin:0 0 12px;
}
.bar{display:grid;grid-template-columns:64px 1fr 34px;gap:10px;align-items:center;margin:8px 0;font-size:12.5px}
.bar i{display:block;height:9px;border-radius:99px;background:linear-gradient(90deg,#3ddc97,#6fd3ff);min-width:4px}
.bar .k{font-family:var(--mono);color:var(--muted);font-size:12px}
.bar .n{font-family:var(--mono);color:var(--faint);text-align:right;font-size:11.5px}

.tbl{overflow-x:auto;margin:0 0 30px}
table{border-collapse:collapse;width:100%;font-size:12.5px;min-width:640px}
th,td{padding:9px 10px;border-bottom:1px solid var(--soft);text-align:left;white-space:nowrap}
th{font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;color:var(--faint);font-weight:500}
td{color:var(--muted);font-variant-numeric:tabular-nums}
td.nm{font-family:var(--mono);color:var(--text)}
td.nm a{color:var(--text)}
tr:hover td{background:rgba(255,255,255,.02)}
.tag{font-family:var(--mono);font-size:10.5px;color:#7ce7c1;border:1px solid rgba(124,231,193,.28);border-radius:5px;padding:1px 6px}
.tag.warn{color:var(--amber);border-color:rgba(245,180,83,.35)}

.find{border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:0 0 14px;background:rgba(255,255,255,.012)}
.find h3{margin:0 0 6px;font-size:15px;font-weight:700}
.find p{margin:0;color:var(--muted);font-size:13.5px;line-height:1.7}
.find b{color:var(--text);font-variant-numeric:tabular-nums}
@media (max-width:560px){
  .tiles{grid-template-columns:repeat(2,1fr)}
  .bar{grid-template-columns:52px 1fr 30px}
}
`;

/** 够用线：读完前两步要多少行、多少分钟、占全仓多少 */
function coreCell(it: ReportItem): string {
  const lines = it.coreLines ?? null;
  const mins = it.coreMinutes ?? null;
  if (lines === null || mins === null || !it.lines) return '—';
  const pct = Math.round((lines / it.lines) * 100);
  return `${fmtMinutes(mins)} · ${pct}%`;
}

export function renderReportPage(items: ReportItem[], origin: string, generatedAt: string): string {
  const base = origin.replace(/\/+$/, '');
  // 一张卡都没算出来时不要生成半张页：宁可留空，也别让访问者看到 undefined
  if (!items.length) throw new Error('report: 没有可统计的仓库');
  const rows = items.map((it) => ({ it, f: parseFacts(it) }));

  const totalLines = items.reduce((a, b) => a + b.lines, 0);
  const totalFiles = items.reduce((a, b) => a + b.files, 0);
  const shares = rows.map((r) => r.f.share).filter((x): x is number => x !== null);
  const depsKnown = rows.map((r) => r.f.deps).filter((x): x is number => x !== null);
  const noDeps = depsKnown.filter((d) => d === 0).length;
  const shareMed = median(shares);

  const byShape = new Map<string, number>();
  for (const it of items) byShape.set(it.shape, (byShape.get(it.shape) ?? 0) + 1);
  const shapeOrder = ['library', 'monorepo', 'app', 'cli', 'script-collection'];
  const maxShape = Math.max(...[...byShape.values()], 1);

  // 结论只从数出来的东西里来，每条都要有数字支撑
  const heaviest = [...rows].sort((a, b) => b.it.lines - a.it.lines)[0];
  const lightest = [...rows].sort((a, b) => a.it.lines - b.it.lines)[0];
  const starTop = [...rows].filter((r) => r.f.stars !== null).sort((a, b) => (b.f.stars ?? 0) - (a.f.stars ?? 0))[0];
  const fanTop = [...rows].filter((r) => r.f.fanout !== null).sort((a, b) => (b.f.fanout ?? 0) - (a.f.fanout ?? 0))[0];
  const stale = rows.filter((r) => r.f.maintenance);
  const concentrated = rows.filter((r) => (r.f.share ?? 0) >= 80).length;

  const tableRows = [...rows]
    .sort((a, b) => b.it.lines - a.it.lines)
    .map(
      ({ it, f }) => `
      <tr>
        <td class="nm"><a href="./${esc(it.owner)}-${esc(it.name)}.html">${esc(it.owner)}/${esc(it.name)}</a></td>
        <td><span class="tag">${esc(SHAPE_CN[it.shape] ?? it.shape)}</span></td>
        <td>${fmt(it.lines)}</td>
        <td>${fmt(it.files)}</td>
        <td>${f.share === null ? '—' : f.share + '%'}</td>
        <td>${coreCell(it)}</td>
        <td>${f.deps === null ? '—' : f.deps}</td>
        <td>${f.stars === null ? '—' : fmt(f.stars)}</td>
        <td>${f.pushed === null ? '—' : f.pushed === 0 ? '今天' : f.pushed + ' 天前'}</td>
        <td>${f.maintenance ? '<span class="tag warn">作者已声明</span>' : ''}</td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${items.length} 个开源仓库的横向体检 · 码探</title>
<meta name="description" content="把 ${items.length} 张判定卡的数字放在一起：类型分布、主体占比、依赖数量、单文件被引用次数。每条都能点回对应判定的卡。">
<link rel="canonical" href="${esc(base)}/cards/report.html">
${ogMeta(base, '/cards/report.html', `${items.length} 个开源仓库的横向体检`, `类型分布、主体占比、依赖数量、单文件被引用次数——单看一张卡看不出的规律。`)}
<style>${BASE_CSS}${REPORT_CSS}</style>
</head>
<body>
<div class="edge"></div>
<div class="wrap rep">
  <div class="bar">
    <a class="home" href="../"><span class="dot"></span>码探 CodeDigger</a>
    <a href="./">全部判定卡</a>
  </div>

  <p class="kicker">横向体检 · ${items.length} 个仓库 · ${esc(generatedAt)}</p>
  <h1>把 ${items.length} 个开源仓库摆在一起，<br><em>骨架长什么样？</em></h1>
  <p class="lede">这一页不评价谁好谁坏。它只把 ${items.length} 张判定卡里已经算出来的数字放在一张表上，看结构上的规律。</p>

  <div class="tiles">
    <div class="tile"><b>${items.length}</b><span>个仓库</span></div>
    <div class="tile"><b>${fmt(totalLines)}</b><span>行代码合计</span></div>
    <div class="tile"><b>${shareMed === null ? '—' : shareMed + '%'}</b><span>主体占比中位</span></div>
    <div class="tile"><b>${noDeps}</b><span>个零运行时依赖</span></div>
  </div>

  <section class="bars">
    <h2>类型分布</h2>
    ${shapeOrder
      .filter((k) => byShape.get(k))
      .map(
        (k) => `<div class="bar"><span class="k">${SHAPE_CN[k]}</span><span><i style="width:${Math.round(((byShape.get(k) ?? 0) / maxShape) * 100)}%"></i></span><span class="n">${byShape.get(k)}</span></div>`,
      )
      .join('')}
  </section>

  <section class="find">
    <h3>最重的不是最强的</h3>
    <p>最大的仓库是 <b>${esc(heaviest.it.name)}</b>（<b>${fmt(heaviest.it.lines)}</b> 行），最小的是 <b>${esc(lightest.it.name)}</b>（<b>${fmt(lightest.it.lines)}</b> 行），相差 <b>${fmt(Math.round(heaviest.it.lines / Math.max(lightest.it.lines, 1)))}</b> 倍。行数只说明阅读成本，不说明质量。</p>
  </section>

  <section class="find">
    <h3>主体往往只占一小块</h3>
    <p>${concentrated} 个仓库的主体模块占到全仓 <b>80% 以上</b>，其余仓库的主体只是全仓的一部分${shareMed === null ? '' : `，中位数是 <b>${shareMed}%</b>`}。要读懂一个仓库，先找到那几十个文件比按目录翻有效得多。</p>
  </section>

  <section class="find">
    <h3>零依赖是一种选择，不是优点</h3>
    <p>${depsKnown.length} 个仓库能算出运行时依赖，其中 <b>${noDeps}</b> 个是 0 依赖。零依赖意味着装下来不会带一串包，但也意味着它自己得把功能写完，行数往往不低。</p>
  </section>

  ${
    fanTop
      ? `<section class="find">
    <h3>改一处会连累很多处</h3>
    <p>被引用最广的单文件出现在 <b>${esc(fanTop.it.name)}</b>：${esc(fanTop.it.brief.lines[4]?.claim ?? '')}。这种文件不是"最大的文件"，而是"最多人依赖的文件"——动它之前先看那 ${fanTop.f.fanout} 处。</p>
  </section>`
      : ''
  }

  ${
    stale.length
      ? `<section class="find">
    <h3>${stale.length} 个仓库的作者自己发了"别用了"</h3>
    <p>${stale.map((r) => `<b>${esc(r.it.name)}</b>`).join('、')} 的 README 里明确写了弃用或维护模式。这句话比 star 数更值得看——它是维护者自己说的。</p>
  </section>`
      : ''
  }

  <section class="tbl">
    <h2>全量表 · 按行数排序</h2>
    <div style="overflow-x:auto">
    <table>
      <thead><tr><th>仓库</th><th>类型</th><th>行</th><th>文件</th><th>主体占比</th><th>读完够用</th><th>运行时依赖</th><th>star</th><th>最近推送</th><th></th></tr></thead>
      <tbody>${tableRows}</tbody>
    </table>
    </div>
  </section>

  <div class="cta">
    <p>每个数字都能点回它所在的那张判定卡，卡上的每条判断都能点回源码。</p>
    <a class="btn" href="./">看 ${items.length} 张判定卡 →</a>
  </div>

  <footer>
    <span>码探 CodeDigger · 只读的代码仓库理解工具</span>
    <a href="../">${esc(base.replace(/^https?:\/\//, ''))}</a>
  </footer>
</div>
</body>
</html>`;
}