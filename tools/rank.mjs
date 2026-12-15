// 榜单页：把 78 张判定卡的数据重新组织成「接手代价」的排名。
//
// 不新增任何采集——同一份 data.json，换一个读者会问的问题：
// 不是「这个库怎么读」，而是「我手上这点时间，该先碰哪个」。
//
// 用法：node tools/rank.mjs <data.json> <outDir>

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [dataPath, outDir] = process.argv.slice(2);
if (!dataPath || !outDir) {
  console.error('用法：node tools/rank.mjs <data.json> <outDir>');
  process.exit(1);
}

const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const n = (x) => Number(x).toLocaleString('en-US');

function dur(m) {
  if (!Number.isFinite(m)) return '—';
  if (m < 5) return '不到 5 分钟';
  if (m < 60) return `${Math.round(m)} 分钟`;
  const h = m / 60;
  if (h < 10) return `${h.toFixed(1)} 小时`;
  if (h < 100) return `${Math.round(h)} 小时`;
  return `${Math.round(h / 8)} 个工作日`;
}
function pushWord(d) {
  if (d == null) return '未知';
  if (d === 0) return '今天';
  if (d < 30) return `${d} 天前`;
  if (d < 365) return `${Math.round(d / 30)} 个月前`;
  return `${(d / 365).toFixed(1)} 年前`;
}
const name = (r) => r.repo.split('/')[1];
const owner = (r) => r.repo.split('/')[0];
const slug = (r) => r.repo.replace('/', '-');

const repos = data.repos.filter((r) => r.route && Number.isFinite(r.route.coreMinutes));

// 榜单口径：全部可核实的量，不掺主观评分
const lightest = repos.slice().sort((a, b) => a.route.coreMinutes - b.route.coreMinutes);
const heaviest = repos.slice().sort((a, b) => (b.lines ?? 0) - (a.lines ?? 0));
const dormant = repos
  .filter((r) => (r.ext?.pushedDays ?? 0) >= 30 && (r.lines ?? 0) < 10000)
  .sort((a, b) => (b.ext?.pushedDays ?? 0) - (a.ext?.pushedDays ?? 0));
const leverage = repos
  .filter((r) => (r.ext?.stars ?? 0) > 0 && (r.lines ?? 0) > 0)
  .map((r) => ({ ...r, ratio: (r.ext.stars ?? 0) / Math.max(1, r.lines) }))
  .sort((a, b) => b.ratio - a.ratio);

const maxLines = Math.max(...repos.map((r) => r.lines ?? 0));

function row(r, i, opts = {}) {
  const lines = r.lines ?? 0;
  // 线性刻度会被百万行的仓库压平，看不出差别；对数刻度能同时容纳 76 行和 100 万行
  const pct = Math.max(2, (Math.log10(lines + 10) / Math.log10(maxLines + 10)) * 100);
  const mins = r.route.coreMinutes;
  return `<tr>
  <td class="idx">${i + 1}</td>
  <td class="repo"><a href="../cards/${slug(r)}.html" title="${esc(r.repo)}"><b>${esc(name(r))}</b><span class="own">${esc(owner(r))}</span></a></td>
  <td class="num">${n(r.ext?.stars ?? 0)}</td>
  <td class="lines" title="${n(lines)} 行"><span class="bar"><i style="width:${pct.toFixed(1)}%"></i></span><span class="lv">${n(lines)}</span></td>
  <td class="num ${mins <= 60 ? 'good' : mins > 300 ? 'bad' : ''}">${opts.showCore === false ? dur(mins) : dur(mins)}</td>
  <td class="num muted">${pushWord(r.ext?.pushedDays)}</td>
</tr>`;
}

function table(list, opts = {}) {
  const rows = list.map((r, i) => row(r, i, opts)).join('');
  return `<table>
<thead><tr><th class="idx">#</th><th>仓库</th><th class="num">star</th><th>总行数</th><th class="num">读完要多久</th><th class="num">上次推送</th></tr></thead>
<tbody>${rows}</tbody></table>`;
}

const MEDIAN = (() => {
  const xs = repos.map((r) => r.route.coreMinutes).sort((a, b) => a - b);
  return xs[Math.floor(xs.length / 2)];
})();
const TOTAL_LINES = repos.reduce((a, r) => a + (r.lines ?? 0), 0);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>78 个主流开源仓库，接手代价排名 · 码探 CodeDigger</title>
<meta name="description" content="同一套规则跑完 78 个主流开源仓库，按你实际要付的代价排序：哪个一小时能读完、哪个一个人啃不动、哪个早就写完了、哪个 star 最多但代码最少。">
<meta property="og:type" content="website">
<meta property="og:title" content="78 个主流开源仓库，接手代价排名">
<meta property="og:description" content="哪个一小时能读完、哪个一个人啃不动、哪个早就写完了。数据全部回指源码。">
<meta property="og:url" content="https://codedigger.leongao.me/rank/">
<meta property="og:image" content="https://codedigger.leongao.me/rank/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://codedigger.leongao.me/rank/og.png">
<link rel="canonical" href="https://codedigger.leongao.me/rank/">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%230c1713'/%3E%3Ccircle cx='12' cy='12' r='5' fill='%233ddc97'/%3E%3C/svg%3E">
<style>
:root{--page:#070a0c;--bg:#0e1316;--panel:#161d21;--line:#2b3740;--text:#e7eef1;
  --muted:#93a6ad;--faint:#6b7d84;--green:#3ddc97;--cyan:#6fd3ff;--amber:#f5b453;--red:#ef6f6f}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);min-height:100vh;
  font:16px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;
  background:radial-gradient(900px 520px at 50% -10%,rgba(61,220,151,.12),transparent 62%)}
.wrap{position:relative;z-index:1;max-width:1000px;margin:0 auto;padding:0 22px 90px}
a{color:var(--green);text-decoration:none}
a:hover{text-decoration:underline}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:18px 0 4px;
  font-size:13px;color:var(--faint)}
.top a{color:var(--muted)}
.kicker{margin:44px 0 12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
  font-size:11.5px;letter-spacing:.18em;color:var(--green);text-transform:uppercase}
h1{font-size:40px;line-height:1.22;letter-spacing:-.03em;margin:0 0 16px;font-weight:760}
h1 em{font-style:normal;color:var(--green)}
@media(max-width:600px){h1{font-size:29px}}
.lead{font-size:16.5px;color:var(--muted);margin:0 0 28px;line-height:1.8;max-width:700px}
.lead b{color:var(--text);font-weight:600}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:1px;background:var(--line);
  border:1px solid var(--line);border-radius:14px;overflow:hidden;margin:0 0 10px}
@media(min-width:640px){.stats{grid-template-columns:repeat(4,1fr)}}
.stat{background:var(--panel);padding:16px 18px}
.stat .k{font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--faint);
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.stat .v{font-size:24px;font-weight:750;margin-top:5px;letter-spacing:-.02em}
.stat .s{font-size:12px;color:var(--faint);margin-top:2px}
h2{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);
  font-weight:600;margin:54px 0 6px;padding-bottom:10px;border-bottom:1px solid var(--line)}
h2 + .why{font-size:14.5px;color:var(--muted);margin:12px 0 0;line-height:1.75}
h2 + .why b{color:var(--text);font-weight:600}
table{width:100%;border-collapse:collapse;margin:16px 0 0;font-size:14px}
th{text-align:left;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--faint);
  font-weight:600;padding:0 10px 9px 0;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:11px 10px 11px 0;border-bottom:1px solid #1d262b;vertical-align:middle}
tr:last-child td{border-bottom:0}
tbody tr:hover td{background:#101619}
td.idx{width:32px;color:var(--faint);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
td.repo a{color:var(--text);display:block;line-height:1.35}
td.repo a:hover{text-decoration:none}
td.repo a:hover b{color:var(--green)}
td.repo b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;font-weight:650;transition:color .14s}
td.repo .own{display:block;font-size:11.5px;color:var(--faint);
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
td.num{text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;white-space:nowrap}
td.num.good{color:var(--green)}
td.num.bad{color:var(--amber)}
td.num.muted{color:var(--faint)}
td.lines{width:180px}
td.lines .bar{display:block;height:5px;border-radius:3px;background:#1a2227;overflow:hidden}
td.lines .bar i{display:block;height:100%;background:linear-gradient(90deg,#2f7a5c,var(--green));border-radius:3px}
td.lines .lv{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:var(--muted)}
@media(max-width:600px){td.lines{width:90px}td:nth-child(6){display:none}}
.foot{margin:56px 0 0;padding-top:18px;border-top:1px solid var(--line);font-size:12.5px;color:var(--faint);line-height:1.8}
.cta{display:flex;flex-wrap:wrap;gap:10px;margin:26px 0 0}
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--green);color:#06231a;
  font-weight:700;font-size:14.5px;padding:11px 20px;border-radius:999px;
  box-shadow:0 8px 26px rgba(61,220,151,.2);transition:transform .14s}
.btn:hover{transform:translateY(-1px);text-decoration:none}
.btn.ghost{background:transparent;color:var(--muted);border:1px solid var(--line);box-shadow:none}
.btn.ghost:hover{color:var(--text);border-color:var(--muted);transform:none}
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <span><a href="../">码探 CodeDigger</a> · <a href="../cards/">判定卡</a> · <a href="../cards/map.html">星图</a> · <a href="../appraise/">免费体检</a> · <a href="../cards/compare/">对读</a> · <a href="../appraisal/">正式报告</a></span>
    <span>规则版本 ${data.rulesVersion ?? '—'}</span>
  </div>

  <div class="kicker">Leaderboard · ${repos.length} 个仓库</div>
  <h1>78 个主流仓库，<br><em>接手代价</em>排名。</h1>
  <p class="lead">同一套规则跑完这 78 个仓库之后，真正有用的不是「每个库怎么读」，而是<b>「我手上这点时间，先碰哪个」</b>。下面四张榜，全部由可核实的量算出来：文件数、行数、推送时间。每行都能点进去看依据。</p>

  <div class="stats">
    <div class="stat"><div class="k">收录仓库</div><div class="v">${repos.length}</div><div class="s">全部有判定卡</div></div>
    <div class="stat"><div class="k">代码总量</div><div class="v">${n(Math.round(TOTAL_LINES / 10000))} 万行</div><div class="s">不含测试与文档</div></div>
    <div class="stat"><div class="k">读通一个，中位数</div><div class="v">${dur(MEDIAN)}</div><div class="s">按核心代码精读</div></div>
    <div class="stat"><div class="k">一小时能读完</div><div class="v">${repos.filter((r) => r.route.coreMinutes <= 60).length}</div><div class="s">个仓库</div></div>
  </div>

  <h2>一 · 一小时能读完的</h2>
  <p class="why">按核心代码精读速度排序。<b>排在前面的，是你今天下午就能摸清的库</b>——改 bug、提 PR、做二次封装，从这些开始最不容易半途而废。</p>
  ${table(lightest.slice(0, 12))}

  <h2>二 · 一个人啃不动的</h2>
  <p class="why">总行数最大的十个。<b>不是不能接，是不能一个人接</b>——真要动，得先按目录划边界，或者只碰其中一小块。</p>
  ${table(heaviest.slice(0, 10))}

  <h2>三 · 很久没动，但体量很小</h2>
  <p class="why">这 78 个仓库里，多数每周都有推送，所以这张榜最短——${dormant.length} 个。<b>「不更新」在这里是完成，不是停维</b>：体量都在一万行以内，API 已经稳定，接过来几乎零维护成本。选型时最常被误判的就是这一类。</p>
  ${table(dormant.slice(0, 10))}

  <h2>四 · star 最多，代码最少</h2>
  <p class="why">star 数除以总行数。<b>这个比值高，说明它解决的问题很普遍，而实现很短</b>——读它的性价比最高，也最适合拿来学「怎么用很少的代码解决一个大问题」。</p>
  ${table(leverage.slice(0, 10))}

  <div class="cta">
    <a class="btn" href="../appraise/">查一个你自己的仓库 →</a>
    <a class="btn ghost" href="../cards/">看单仓判定卡</a>
    <a class="btn ghost" href="../appraisal/">要三页正式报告</a>
  </div>

  <div class="foot">
    数据来自 ${esc(data.generatedAt ?? '—')} 的快照，规则版本 ${data.rulesVersion ?? '—'}。判定卡由 <a href="https://github.com/leongaooo/codedigger">码探 CodeDigger</a> 生成：clone 仓库、按语言解析、统计算力与入口。<br>
    想查不在榜上的仓库，用<a href="../appraise/">浏览器端体检</a>——不 clone，2 次 API 调用出结论，但只算体量、结构、维护、测试四项，不读源码。
  </div>
</div>
</body>
</html>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'index.html'), html);
console.log(`写入 ${join(outDir, 'index.html')}`);
console.log(`  最容易接手：${lightest.slice(0, 3).map((r) => r.repo).join(', ')}`);
console.log(`  最重：${heaviest.slice(0, 3).map((r) => `${r.repo}(${n(r.lines)})`).join(', ')}`);
console.log(`  睡着的：${dormant.slice(0, 3).map((r) => r.repo).join(', ')}`);
console.log(`  性价比：${leverage.slice(0, 3).map((r) => `${r.repo}(${r.ratio.toFixed(1)})`).join(', ')}`);
