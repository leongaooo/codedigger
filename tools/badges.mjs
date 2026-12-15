// 生成 README 徽章：web/badges/<slug>.json（给 shields.io endpoint 用）+ web/badges/index.html（挑徽章页）
// 用法：node tools/badges.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/cards/data.json'), 'utf8'));
const OUT = path.join(ROOT, 'web/badges');
const SITE = 'https://codedigger.leongao.me';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const slugOf = (r) => path.basename(r.card || '', '.html') || r.repo.replace('/', '-');

const COLORS = {
  brightgreen: '#4c1',
  green: '#97ca00',
  yellowgreen: '#a4a61d',
  yellow: '#dfb317',
  orange: '#fe7d37',
  red: '#e05d44',
  blue: '#007ec6',
};
function colorOf(m) {
  if (m < 30) return 'brightgreen';
  if (m < 60) return 'green';
  if (m < 120) return 'yellowgreen';
  if (m < 240) return 'yellow';
  if (m < 480) return 'orange';
  return 'red';
}

// 真实静态 SVG，不依赖 shields.io（避免境内访问不稳，也避免第三方把关）
function textWidth(s) {
  let w = 0;
  for (const ch of s) w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 11 : 6.3;
  return Math.ceil(w);
}
function badgeSvg(label, message, colorKey) {
  const fill = COLORS[colorKey] || COLORS.blue;
  const pad = 10;
  const lw = textWidth(label) + pad;
  const mw = textWidth(message) + pad;
  const w = lw + mw;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(label)}: ${esc(message)}">
  <title>${esc(label)}: ${esc(message)}</title>
  <linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
  <clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${lw}" height="20" fill="#555"/>
    <rect x="${lw}" width="${mw}" height="20" fill="${fill}"/>
    <rect width="${w}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,'DejaVu Sans','PingFang SC',sans-serif" font-size="11">
    <text x="${lw / 2}" y="14" fill="#010101" fill-opacity=".3">${esc(label)}</text>
    <text x="${lw / 2}" y="13">${esc(label)}</text>
    <text x="${lw + mw / 2}" y="14" fill="#010101" fill-opacity=".3">${esc(message)}</text>
    <text x="${lw + mw / 2}" y="13">${esc(message)}</text>
  </g>
</svg>
`;
}
function minutesText(m) {
  if (!Number.isFinite(m)) return '未知';
  if (m < 1) return '<1 分钟';
  if (m < 60) return `${Math.round(m)} 分钟`;
  const h = m / 60;
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} 小时`;
}
function linesText(n) {
  if (!Number.isFinite(n)) return '未知';
  if (n < 1000) return `${n} 行`;
  return `${(n / 1000).toFixed(1)}k 行`;
}

const rows = [];
for (const r of data.repos) {
  const slug = slugOf(r);
  const mins = r.route && r.route.coreMinutes;
  const lines = r.route && r.route.coreLines;
  const cost = { schemaVersion: 1, label: '接手成本', message: minutesText(mins), color: colorOf(mins) };
  const size = { schemaVersion: 1, label: '核心代码', message: linesText(lines), color: 'blue' };
  fs.writeFileSync(path.join(OUT, `${slug}.json`), JSON.stringify(cost));
  fs.writeFileSync(path.join(OUT, `${slug}-lines.json`), JSON.stringify(size));
  fs.writeFileSync(path.join(OUT, `${slug}.svg`), badgeSvg('接手成本', minutesText(mins), colorOf(mins)));
  fs.writeFileSync(path.join(OUT, `${slug}-lines.svg`), badgeSvg('核心代码', linesText(lines), 'blue'));
  rows.push({ repo: r.repo, slug, mins, lines, card: r.card });
}

rows.sort((a, b) => (a.mins ?? 1e9) - (b.mins ?? 1e9));

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const tableRows = rows
  .map((r) => {
    const badge = `${SITE}/badges/${r.slug}.json`;
    const md = `![接手成本](${SITE}/badges/${r.slug}.svg)`;
    const enc = encodeURIComponent(badge);
    return `<tr>
      <td class="repo"><a href="${SITE}/cards/${esc(r.slug)}.html" target="_blank" rel="noopener">${esc(r.repo)}</a></td>
      <td class="badge"><img src="./${r.slug}.svg" alt="接手成本 ${esc(minutesText(r.mins))}" height="20" loading="lazy"></td>
      <td class="num ${r.mins < 60 ? 'fast' : r.mins > 240 ? 'slow' : ''}" data-mins="${r.mins}">${minutesText(r.mins)}</td>
      <td class="num">${linesText(r.lines)}</td>
      <td class="act">
        <button class="cp" data-markup="${esc(md)}"><span class="lbl">复制 Markdown</span><span class="lbl-m">复制</span></button>
      </td>
    </tr>`;
  })
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>给仓库贴一枚「接手成本」徽章 · 码探</title>
<meta name="description" content="77 个主流开源仓库的接手成本，做成可以直接贴进 README 的 shields.io 徽章。">
<link rel="canonical" href="${SITE}/badges/">
<style>
:root{--bg:#0a0c0d;--fg:#e8eef0;--dim:#8fa1a8;--line:#1e2629;--acc:#37d3a6;--warn:#f0a35e}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 -apple-system,"PingFang SC","Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:900px;margin:0 auto;padding:44px 20px 90px}
h1{font-size:27px;line-height:1.3;margin:0 0 14px;letter-spacing:-.4px}
h2{font-size:17px;margin:42px 0 12px;color:#fff}
p{color:#c8d4d8;margin:0 0 14px}
.lede{color:var(--dim);font-size:15px}
pre{background:#101618;border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow-x:auto;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;color:#b9e8d8}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.hint{font-size:13.5px;color:var(--dim)}
table{width:100%;border-collapse:collapse;margin-top:8px;font-size:14px}
th{text-align:left;font-weight:500;color:var(--dim);font-size:12.5px;letter-spacing:.3px;padding:0 8px 8px;border-bottom:1px solid var(--line)}
td{padding:9px 8px;border-bottom:1px solid #141a1c;vertical-align:middle}
td.repo a{color:#dbe7ea;text-decoration:none;border-bottom:1px solid #2a3538}
td.repo a:hover{color:var(--acc);border-color:var(--acc)}
td.num{white-space:nowrap;font-variant-numeric:tabular-nums;color:#a9b8bd;width:96px}
td.num.fast{color:var(--acc)}
td.num.slow{color:var(--warn)}
td.act{width:132px;text-align:right}
td.badge{width:118px}
td.badge img{display:block;height:20px}
button.cp{background:#131b1d;color:#cfdde0;border:1px solid #263134;border-radius:8px;padding:6px 11px;font-size:12.5px;cursor:pointer;transition:.15s}
button.cp:hover{border-color:var(--acc);color:var(--acc)}
button.cp.done{border-color:var(--acc);color:var(--acc)}
.lbl-m{display:none}
.foot{margin-top:34px;color:#5f7078;font-size:12.5px;line-height:1.7}
a{color:var(--acc)}
@media(max-width:560px){
  .wrap{padding:30px 14px 70px}
  h1{font-size:22px}
  th:nth-child(3),td:nth-child(3),th:nth-child(4),td:nth-child(4){display:none}
  td.act{width:64px}
  .lbl{display:none}
  .lbl-m{display:inline}
  button.cp{padding:6px 9px;font-size:12px}
  td.badge{width:112px}
  td.repo a{font-size:12.5px;word-break:break-all}
  td{padding:8px 5px}
  th{padding:0 5px 8px;font-size:11.5px}
}
</style>
</head>
<body>
<div class="wrap">
  <h1>给仓库贴一枚「接手成本」徽章</h1>
  <p class="lede">78 个主流开源仓库，按「读通核心代码要多久」量过一遍。徽章是纯静态 SVG，不经过第三方、不需要 token、不占你的构建时间。</p>

  <h2>怎么用</h2>
  <p>在 README 里加一行：</p>
  <pre>![接手成本](${SITE}/badges/vitejs-vite.svg)</pre>
  <p class="hint">把 <code>vitejs-vite</code> 换成下表里任意一个。渲染出来是「接手成本 | 4.6 小时」。</p>
  <p>想做 HTML 版：</p>
  <pre>&lt;img src="${SITE}/badges/vitejs-vite.svg" alt="接手成本"&gt;</pre>

  <h2>全部 78 个</h2>
  <p class="hint">按接手成本从低到高。点仓库名看判定卡，右边一键复制 Markdown。</p>
  <table>
    <thead><tr><th>仓库</th><th>预览</th><th>接手成本</th><th>核心代码</th><th></th></tr></thead>
    <tbody>
${tableRows}
    </tbody>
  </table>

  <p class="foot">
    口径：核心代码行数 ÷ 40 行/分钟，排除测试、文档、构建产物。读不懂时按 1.5–2 倍估。<br>
    这不是质量评分，只是「要花多少时间」。数据可自由引用（CC BY 4.0），署个名就行。<br>
    想看两维分布？<a href="${SITE}/cards/map.html">接手成本星图</a> · 想现算任意仓库？<a href="${SITE}/appraise/">免费体检</a>
  </p>
</div>
<script>
document.querySelectorAll('button.cp').forEach(function (b) {
  b.addEventListener('click', function () {
    var t = b.getAttribute('data-markup') || '';
    var done = function () { var o = b.textContent; b.textContent = '已复制'; b.classList.add('done'); setTimeout(function () { b.textContent = o; b.classList.remove('done'); }, 1400); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t).then(done, function () { fallback(t, done); }); }
    else { fallback(t, done); }
  });
});
function fallback(t, cb) {
  var ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); cb(); } catch (e) {} document.body.removeChild(ta);
}
</script>
</body>
</html>`;

fs.writeFileSync(path.join(OUT, 'index.html'), html);

// 同时导出一份面向 shields 的清单，便于外部核对
fs.writeFileSync(
  path.join(OUT, 'index.json'),
  JSON.stringify(
    {
      generator: 'tools/badges.mjs',
      generatedAt: new Date().toISOString(),
      origin: SITE,
      license: 'CC BY 4.0',
      usage: `${SITE}/badges/<slug>.json`,
      count: rows.length,
      badges: rows.map((r) => ({ repo: r.repo, slug: r.slug, json: `${SITE}/badges/${r.slug}.json`, card: r.card })),
    },
    null,
    2
  )
);

console.log(`badges: ${rows.length} repos, ${rows.length * 2} json files`);
