// 生成 /start/：78 个仓库「先读哪个文件」的聚合页
// 数据源：web/cards/data.json 的 route.keyPath / route.coreMinutes / ext.stars
// 用法：node tools/start-page.mjs
import fs from 'node:fs';

const d = JSON.parse(fs.readFileSync('web/cards/data.json', 'utf8'));
const SITE = 'https://codedigger.leongao.me';
const VERIFIED = '2026-12-15';

const rows = d.repos
  .filter((r) => r.route && r.route.keyPath)
  .map((r) => ({
    repo: r.repo,
    key: r.route.keyPath,
    mins: r.route.coreMinutes,
    lines: r.route.coreLines,
    stars: (r.ext && r.ext.stars) || 0,
    slug: String(r.card).split('/').pop().replace(/\.html$/, ''),
  }))
  .sort((a, b) => a.mins - b.mins);

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (m) => (m < 1 ? '1 分钟内' : m < 60 ? `${Math.round(m)} 分钟` : `${(m / 60).toFixed(1)} 小时`);
const nf = (n) => n.toLocaleString('en-US');

const trs = rows
  .map(
    (r) => `<tr data-k="${esc((r.repo + ' ' + r.key).toLowerCase())}">
  <td class="c-repo"><a href="./../cards/${r.slug}.html">${esc(r.repo)}</a></td>
  <td class="c-path"><code>${esc(r.key)}</code><button class="cp" data-p="${esc(r.key)}" aria-label="复制路径">复制</button></td>
  <td class="c-min" data-l="读通"><b>${fmt(r.mins)}</b><span>${nf(r.lines)} 行</span></td>
  <td class="c-star" data-l="star">${nf(r.stars)}</td>
</tr>`
  )
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>从哪个文件开始读 · 78 个热门仓库的源码入口 · 码探 CodeDigger</title>
<meta name="description" content="78 个热门开源仓库，每个只给一个文件——从这里开始读，就能看懂它怎么工作。附读通要多久、star 数、逐仓判定卡。">
<link rel="canonical" href="${SITE}/start/">
<meta property="og:title" content="78 个仓库，从哪个文件开始读">
<meta property="og:description" content="每个仓库只给一个入口文件，以及读通它要多久。">
<meta property="og:type" content="website">
<meta name="theme-color" content="#070a0c">
<style>
:root{--page:#070a0c;--panel:#0e1417;--line:#243038;--text:#e7eef1;--muted:#93a6ad;--faint:#65777e;--green:#3ddc97}
*{box-sizing:border-box}
html,body{margin:0;background:var(--page);color:var(--text)}
body{font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:var(--green);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:1000px;margin:0 auto;padding:44px 22px 90px}
h1{font-size:28px;line-height:1.3;margin:0 0 12px;letter-spacing:-.01em}
.ok{display:inline-block;margin-left:10px;padding:2px 9px;border:1px solid rgba(61,220,151,.42);
  border-radius:999px;color:var(--green);font-size:11.5px;font-weight:400;vertical-align:5px;
  letter-spacing:.02em;white-space:nowrap}
.lede{color:var(--muted);margin:0 0 8px;font-size:15px}
.lede b{color:var(--text);font-weight:600}
.nav{margin:0 0 26px;font-size:13px;color:var(--faint)}
.nav a{color:var(--muted)}
.nav a:hover{color:var(--green)}
.bar{display:flex;gap:10px;align-items:center;margin:22px 0 14px;flex-wrap:wrap}
input[type=search]{flex:1;min-width:180px;background:var(--panel);border:1px solid var(--line);border-radius:8px;
  color:var(--text);padding:10px 13px;font-size:14px;font-family:inherit;outline:none}
input[type=search]:focus{border-color:var(--green)}
input[type=search]::placeholder{color:var(--faint)}
.count{font:12px/1 ui-monospace,Menlo,monospace;color:var(--faint);white-space:nowrap}
table{width:100%;border-collapse:collapse;font-size:14px}
thead th{text-align:left;font-weight:500;font-size:12px;color:var(--faint);letter-spacing:.06em;
  padding:0 10px 9px;border-bottom:1px solid var(--line);white-space:nowrap}
tbody tr{border-bottom:1px solid #171f23;transition:background .12s}
tbody tr:hover{background:#0b1114}
tbody td{padding:11px 10px;vertical-align:middle}
.c-repo{width:24%;font-weight:500}
.c-repo a{color:var(--text)}
.c-repo a:hover{color:var(--green)}
.c-path code{font:12.5px/1.5 ui-monospace,Menlo,monospace;color:#b9cdd4;overflow-wrap:anywhere}
.cp{margin-left:8px;background:transparent;border:1px solid var(--line);border-radius:5px;color:var(--faint);
  font-size:11px;padding:2px 7px;cursor:pointer;font-family:inherit;vertical-align:1px;transition:.12s}
.cp:hover{border-color:var(--green);color:var(--green)}
.cp.done{border-color:var(--green);color:var(--green)}
.c-min{width:96px;white-space:nowrap;text-align:right}
.c-min b{display:block;color:var(--green);font:13px/1.4 ui-monospace,Menlo,monospace}
.c-min span{display:block;color:var(--faint);font:11px/1.4 ui-monospace,Menlo,monospace}
.c-star{width:86px;text-align:right;color:var(--muted);font:12.5px ui-monospace,Menlo,monospace;white-space:nowrap}
.empty{padding:40px 0;color:var(--faint);text-align:center}
.foot{margin-top:40px;padding-top:22px;border-top:1px solid var(--line);color:var(--faint);font-size:13px;line-height:1.9}
.foot b{color:var(--muted);font-weight:500}
@media(max-width:720px){
  .wrap{padding:30px 16px 70px}
  h1{font-size:22px}
  table,tbody,tr,td{display:block;width:auto}
  thead{display:none}
  tbody{border-top:1px solid #171f23}
  tbody tr{position:relative;padding:12px 0}
  tbody tr:hover{background:transparent}
  tbody td{padding:0;border:0}
  .c-repo{width:auto;font-size:14px;line-height:1.35;padding-right:96px;overflow-wrap:break-word}
  .c-min{position:absolute;right:0;top:11px;width:88px;text-align:right;white-space:normal}
  .c-min b{font-size:12px}
  .c-min span{font-size:10px}
  .c-path{margin-top:4px;line-height:1.45}
  .c-path code{font-size:11.5px;overflow-wrap:break-word}
  .cp{margin-left:6px;padding:1px 6px;font-size:10px}
  .c-star{width:auto;margin-top:2px;text-align:left;font-size:11px;color:var(--faint)}
  .c-star::after{content:" star"}
  .ok{display:block;margin:8px 0 0;width:fit-content;vertical-align:0}
}
</style>
</head>
<body>
<div class="wrap">
  <nav class="nav"><a href="./../">码探</a> / <a href="./../cards/">判定卡</a> / <a href="./../cards/map.html">星图</a> / <a href="./../appraise/">现算</a> / <a href="./../badges/">徽章</a></nav>

  <h1>78 个仓库，从哪个文件开始读<span class="ok">✓ 路径已逐条验证</span></h1>
  <p class="lede">每个仓库只给一个文件。不是最重要的文件，是<b>最先该打开的那个</b>——读完它，你就知道这东西怎么转起来了。</p>
  <p class="lede" style="font-size:13.5px;color:var(--faint)">按读通核心代码的时间升序排。路径可直接复制，粘到 GitHub 的搜索框或 <code>?plain=1</code> 链接里看。</p>

  <div class="bar">
    <input type="search" id="q" placeholder="搜仓库名或路径，比如 zustand、component.ts" autocomplete="off">
    <span class="count" id="c">${rows.length} 个</span>
  </div>

  <table>
    <thead><tr><th>仓库</th><th>先读这个文件</th><th>读通</th><th style="text-align:right">star</th></tr></thead>
    <tbody id="tb">
${trs}
    </tbody>
  </table>
  <div class="empty" id="e" hidden>没有匹配的仓库。换个关键词，或者<a href="./../appraise/">输入任意仓库现算</a>。</div>

  <div class="foot">
    <b>这些入口是怎么选的。</b>按目录体积与引用关系机械选出「骨架」的第一步，不是逐个人工审过。所以它能保证两件事：文件真实存在、是主干上的一环；但不能保证对每个仓库都最优——刚做过结构重写的仓库（比如把某层整体搬到新目录）可能选到旧位置。<b>拿不准就看判定卡</b>，每张卡都写了选择依据和出处路径。<br>
    <b>为什么只给一个文件。</b>一个仓库的入口通常是"定义类型的地方"或"串起所有分支的那个函数"。从这里出发，跳转两三次就能到主干；从 README 出发，你只会得到一个"怎么用"的印象。<br>
    <b>读通要多长时间怎么算的。</b>排除测试、文档、构建产物后的核心行数 ÷ 40 行/分钟，是最低下限，真动手改要乘 1.5–2。口径与 <a href="./../cards/">判定卡</a> 一致。<br>
    <b>数据。</b>${d.count} 张判定卡，卡库规则 v${d.rulesVersion}，采集于 ${String(d.generatedAt).slice(0, 10)}。原始数据 <a href="./../cards/data.json">data.json</a>（CC BY 4.0）。<br>
    <b>这 ${rows.length} 条路径验证过。</b>${VERIFIED} 逐条对仓库 HEAD 发请求，全部返回 200 ——不是拼出来的路径，是仓库里真实存在的文件。脚本在 <a href="https://github.com/leongaooo/codedigger/blob/main/tools/verify-keypaths.py">tools/verify-keypaths.py</a>，可以自己跑。<br>
    <b>要贴到 README 的徽章。</b>78 个仓库的接手成本都有现成 SVG，<a href="./../badges/">在这里拿</a>。
  </div>
</div>
<script>
const q = document.getElementById('q'), tb = document.getElementById('tb'),
      c = document.getElementById('c'), e = document.getElementById('e');
const rows = [...tb.querySelectorAll('tr')];
q.addEventListener('input', () => {
  const kw = q.value.trim().toLowerCase();
  let n = 0;
  for (const r of rows) {
    const hit = !kw || r.dataset.k.includes(kw);
    r.hidden = !hit;
    if (hit) n++;
  }
  c.textContent = n + ' 个';
  e.hidden = n > 0;
});
tb.addEventListener('click', async (ev) => {
  const b = ev.target.closest('.cp');
  if (!b) return;
  const p = b.dataset.p;
  try { await navigator.clipboard.writeText(p); } catch { }
  const old = b.textContent;
  b.textContent = '已复制'; b.classList.add('done');
  setTimeout(() => { b.textContent = old; b.classList.remove('done'); }, 1200);
});
</script>
</body>
</html>
`;

fs.mkdirSync('web/start', { recursive: true });
fs.writeFileSync('web/start/index.html', html);
console.log('rows', rows.length, 'bytes', html.length);
