// 星图：78 个仓库按「接手成本 × 维护活跃度」铺在一张图上。
//
// 为什么做这个：排行榜只有一维（谁最难读），判定卡只有单体（它怎么样）。
// 真正决定"该不该碰"的是两维交叉——难读但还在动（值得忍）、好读但两年没推（可能没人管）。
//
// 零依赖，数据内联，断网可看；交互只用 SVG + 原生事件。
//
// 用法：node tools/star-map.mjs web/cards/data.json web/cards/map.html

import { readFileSync, writeFileSync } from 'node:fs';

const [dataPath, outPath] = process.argv.slice(2);
if (!dataPath || !outPath) {
  console.error('用法：node tools/star-map.mjs <data.json> <out.html>');
  process.exit(1);
}

const data = JSON.parse(readFileSync(dataPath, 'utf8'));

const DISPLAY = {
  'vuejs/core': 'vue',
  'reduxjs/redux-toolkit': 'Redux Toolkit',
  'TanStack/query': 'TanStack Query',
  'TanStack/table': 'TanStack Table',
  'date-fns/date-fns': 'date-fns',
  'sveltejs/kit': 'SvelteKit',
  'tailwindlabs/headlessui': 'headlessui',
  'remix-run/react-router': 'react-router',
  'graphql/graphql-js': 'graphql-js',
  'socketio/socket.io': 'socket.io',
  'spring-projects/spring-petclinic': 'spring-petclinic',
};

const SHAPE_CN = {
  library: '库',
  cli: '命令行',
  monorepo: '多包仓库',
  'script-collection': '脚本集合',
  app: '应用',
};

// 分类颜色：同一层的可替换项用同一色系，减小认色负担
const CAT = {
  framework: { label: '框架 / 运行时', color: '#3ddc97' },
  build: { label: '构建 / 打包', color: '#6fd3ff' },
  http: { label: 'HTTP / 服务端', color: '#b28dff' },
  state: { label: '状态 / 数据', color: '#f5b453' },
  tool: { label: '工具链 / 格式化', color: '#ff7a8a' },
  db: { label: '数据库 / ORM', color: '#4fe0c1' },
  time: { label: '日期 / 时序', color: '#ffd166' },
  test: { label: '测试 / 网络层', color: '#8ab4ff' },
  other: { label: '其它', color: '#93a6ad' },
};

function catOf(repo) {
  const [o, n] = repo.toLowerCase().split('/');
  if (/^(facebook\/react|vuejs\/core|solidjs\/solid|sveltejs\/svelte|preactjs\/preact|nuxt\/nuxt|withastro\/astro|honojs\/hono|expressjs\/express|fastify\/fastify|nestjs\/nest|denoland\/fresh|sveltejs\/kit|remix-run\/react-router|vuejs\/router)$/.test(`${o}/${n}`)) return 'framework';
  if (/^(vitejs\/vite|rollup\/rollup|evanw\/esbuild|tailwindlabs\/tailwindcss|unocss\/unocss|postcss\/postcss|biomejs\/biome|eslint\/eslint|prettier\/prettier|pnpm\/pnpm|preactjs\/preact)$/.test(`${o}/${n}`)) return 'build';
  if (/^(axios\/axios|sindresorhus\/got|sindresorhus\/ky|nodejs\/undici|unjs\/ofetch|unjs\/h3|unjs\/nitro|trpc\/trpc|tiangolo\/fastapi|gin-gonic\/gin|graphql\/graphql-js|socketio\/socket.io)$/.test(`${o}/${n}`)) return 'http';
  if (/^(pmndrs\/zustand|pmndrs\/jotai|pmndrs\/valtio|reduxjs\/redux-toolkit|mobxjs\/mobx|vuejs\/pinia|TanStack\/query|vercel\/swr|TanStack\/table|immerjs\/immer|statelyai\/xstate|ReactiveX\/rxjs)$/i.test(`${o}/${n}`)) return 'state';
  if (/^(moment\/moment|iamkun\/dayjs|date-fns\/date-fns)$/.test(`${o}/${n}`)) return 'time';
  if (/^(prisma\/prisma|drizzle-team\/drizzle-orm|colinhacks\/zod)$/.test(`${o}/${n}`)) return 'db';
  if (/^(vitest-dev\/vitest|mswjs\/msw|pinojs\/pino)$/.test(`${o}/${n}`)) return 'test';
  if (/^(spf13\/cobra|BurntSushi\/ripgrep|tj\/commander\.js|leongaooo\/codedigger|leongaooo\/ai-graph|lukeed\/clsx|sindresorhus\/slugify|sindresorhus\/p-map|sindresorhus\/is|ai\/nanoid|chalk\/chalk|lodash\/lodash|vueuse\/vueuse|three\.js|mrdoob\/three\.js|shadcn-ui\/ui|tailwindlabs\/headlessui|alpinejs\/alpine|jquery\/jquery|spring-projects\/spring-petclinic|denoland\/std)$/.test(`${o}/${n}`)) return 'tool';
  return 'other';
}

const pts = data.repos
  .map((r) => {
    const cm = r.route?.coreMinutes;
    const pd = r.ext?.pushedDays;
    if (!Number.isFinite(cm) || !Number.isFinite(pd)) return null;
    return {
      repo: r.repo,
      name: DISPLAY[r.repo] || r.repo.split('/')[1],
      owner: r.repo.split('/')[0],
      cat: catOf(r.repo),
      minutes: cm,
      coreLines: r.route.coreLines,
      lines: r.lines,
      files: r.files,
      stars: r.ext?.stars ?? 0,
      pushed: pd,
      shape: r.shape,
      slug: r.repo.replace('/', '-'),
    };
  })
  .filter(Boolean);

const maxMin = Math.max(...pts.map((p) => p.minutes));
const maxStars = Math.max(...pts.map((p) => p.stars));
const maxPush = Math.max(...pts.map((p) => p.pushed));

const payload = {
  generatedAt: data.generatedAt,
  rulesVersion: data.rulesVersion,
  maxMin,
  maxStars,
  maxPush,
  cats: CAT,
  points: pts,
};

const HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>接手成本星图 · ${pts.length} 个仓库的「好不好读 × 还动不动」· 码探 CodeDigger</title>
<meta name="description" content="${pts.length} 个热门开源仓库按两维铺开：横轴是多久没推送，纵轴是读通核心代码要多久。四个角分别是雷区、硬骨头、首选、省心但可能没人管。点任一点进判定卡。">
<link rel="canonical" href="https://codedigger.leongao.me/cards/map.html">
<link rel="alternate" type="application/json" href="./map.json" title="星图原始数据">
<meta property="og:title" content="接手成本星图 · ${pts.length} 个仓库">
<meta property="og:description" content="横轴：多久没动。纵轴：读通要多久。四个角，四种该不该碰。">
<meta property="og:image" content="https://codedigger.leongao.me/cards/map-og.png">
<meta property="og:image:width" content="2400">
<meta property="og:image:height" content="1260">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="https://codedigger.leongao.me/cards/map-og.png">
<meta property="og:type" content="article">
<meta name="theme-color" content="#070a0c">
<style>
:root{--page:#070a0c;--panel:#0e1417;--line:#243038;--text:#e7eef1;--muted:#93a6ad;--faint:#65777e;--green:#3ddc97}
*{box-sizing:border-box}
html,body{margin:0;background:var(--page);color:var(--text)}
body{font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:var(--green);text-decoration:none}
.wrap{max-width:1100px;margin:0 auto;padding:0 18px 70px}
.top{display:flex;justify-content:space-between;gap:10px;padding:16px 0 0;font-size:12.5px;color:var(--faint);flex-wrap:wrap}
.top a{color:var(--muted)}
.kicker{margin:36px 0 10px;font-family:ui-monospace,Menlo,monospace;font-size:11px;letter-spacing:.2em;
  color:var(--green);text-transform:uppercase}
h1{font-size:clamp(24px,5vw,40px);line-height:1.2;letter-spacing:-.03em;margin:0 0 12px;font-weight:760}
h1 em{font-style:normal;color:var(--green)}
.lead{color:var(--muted);margin:0 0 18px;max-width:640px;font-size:14.5px}
.lead b{color:var(--text);font-weight:600}
.bar{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 14px}
.chip{font:500 12px/1 ui-monospace,Menlo,monospace;color:var(--muted);border:1px solid var(--line);
  background:#0b1114;border-radius:999px;padding:7px 12px;cursor:pointer;transition:.15s;user-select:none}
.chip:hover{color:var(--text);border-color:#3a4a54}
.chip.on{color:#06231a;background:var(--green);border-color:var(--green);font-weight:700}
.chip i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:1px}
.stage{position:relative;margin:0 -6px;border:1px solid var(--line);border-radius:14px;overflow:hidden;overflow-x:auto;
  background:radial-gradient(120% 90% at 30% 0%,#101b1c 0%,#080d0f 60%,#070a0c 100%)}
svg{display:block;width:100%;height:auto;touch-action:pan-y}
@media(max-width:640px){
  .stage{overflow-x:auto;-webkit-overflow-scrolling:touch}
  svg{min-width:600px}
  .stage::after{content:"← 左右滑动看全图 →";position:sticky;left:0;display:block;width:100%;
    text-align:center;font-size:11px;color:var(--faint);padding:6px 0 8px;background:linear-gradient(#0000,#070a0c)}
}
.tip{position:absolute;pointer-events:none;opacity:0;transform:translate(-50%,-118%);transition:opacity .12s;
  background:#0b1417ee;border:1px solid #2c4a3e;border-radius:10px;padding:9px 12px;font-size:12.5px;
  line-height:1.5;white-space:nowrap;box-shadow:0 12px 34px #000a;z-index:5;backdrop-filter:blur(6px)}
.tip b{color:var(--green);font-family:ui-monospace,Menlo,monospace}
.tip span{color:var(--muted);display:block;font-size:11.5px;font-family:ui-monospace,Menlo,monospace}
.legend{display:flex;flex-wrap:wrap;gap:14px;margin:14px 0 0;font-size:12px;color:var(--faint)}
.legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}
.corner{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em}
.sec{margin:44px 0 0}
.sec h2{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);font-weight:600;
  margin:0 0 12px;padding-bottom:10px;border-bottom:1px solid var(--line)}
.lists{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
@media(max-width:720px){.lists{grid-template-columns:1fr}}
.card{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:#0b1114}
.card h3{margin:0 0 8px;font-size:13.5px;color:var(--text);font-weight:650}
.card h3 span{color:var(--faint);font-weight:400;font-size:12px;margin-left:6px}
.card ul{list-style:none;margin:0;padding:0;font-size:13px}
.card li{display:flex;justify-content:space-between;gap:10px;padding:5px 0;border-bottom:1px solid #161f24}
.card li:last-child{border-bottom:0}
.card li a{color:var(--text);font-family:ui-monospace,Menlo,monospace;font-size:12.5px}
.card li a:hover{color:var(--green)}
.card li em{font-style:normal;color:var(--faint);font-family:ui-monospace,Menlo,monospace;font-size:11.5px;white-space:nowrap}
.foot{margin:40px 0 0;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--faint);line-height:1.75}
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <span><a href="../">码探 CodeDigger</a> · <a href="./">判定卡</a> · <a href="../rank/">排行榜</a> · <a href="./compare/">对读</a> · <a href="./method.html">方法</a></span>
    <span>规则版本 v${data.rulesVersion ?? '—'}</span>
  </div>

  <div class="kicker">接手成本星图 · ${pts.length} 个仓库</div>
  <h1>好不好读，<em>和还动不动</em>。</h1>
  <p class="lead">排行榜只回答“谁最难读”，但决定要不要碰的是两件事叠在一起：<b>读通要多久</b>，和<b>它还动不动</b>。横轴越右越久没推送，纵轴越上越贵。点任一点进判定卡。<span style="color:var(--faint)">分界取 30 分钟 / 半年——半小时读不通核心就算贵，半年没推送就当它不维护了。</span></p>

  <div class="bar" id="bar"></div>

  <div class="stage" id="stage">
    <svg id="map" viewBox="0 0 1000 620" role="img" aria-label="接手成本散点图"></svg>
    <div class="tip" id="tip"></div>
  </div>

  <div class="legend" id="legend"></div>

  <div class="sec">
    <h2>四个角，四种该不该碰</h2>
    <div class="lists">
      <div class="card">
        <h3>左下 · 首选<span id="cll">好读、还在动</span></h3>
        <ul id="ll"></ul>
      </div>
      <div class="card">
        <h3>右下 · 省心但要确认<span id="clr">好读、久未动</span></h3>
        <ul id="lr"></ul>
      </div>
      <div class="card">
        <h3>左上 · 硬骨头<span id="cul">难读、但在维护</span></h3>
        <ul id="ul"></ul>
      </div>
      <div class="card">
        <h3>右上 · 雷区<span id="cur">难读、还停更</span></h3>
        <ul id="ur"></ul>
      </div>
    </div>
  </div>

  <div class="foot">
    数据：${pts.length} 个仓库的公开索引结果，规则版本 v${data.rulesVersion ?? '—'}，生成于 ${String(data.generatedAt || '').slice(0, 10)}。<br>
    纵轴按核心代码行数换算成阅读分钟（每分钟 40 行，不含测试与文档）；横轴是对数刻度，越靠右越久没推送。<br>
    气泡大小等于 star，只作参考——star 多不代表好读。口径与偏差见<a href="./method.html">方法</a>。<br>
    这张图的原始数据另存为 <a href="./map.json">map.json</a>（字段口径写在里面），要做统计或引用直接取，不用爬 HTML。
  </div>
</div>

<script type="application/json" id="payload">${JSON.stringify(payload)}</script>
<script>
(function(){
  var D = JSON.parse(document.getElementById('payload').textContent);
  var W = 1000, H = 620, PAD = {l: 38, r: 26, t: 26, b: 40};
  var iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
  var maxMin = D.maxMin, maxPush = Math.max(D.maxPush, 30);
  var lx = function(d){ return PAD.l + (Math.log10(d + 1) / Math.log10(maxPush + 1)) * iw; };
  var ly = function(m){ return PAD.t + ih - (Math.sqrt(m) / Math.sqrt(maxMin)) * ih; };
  var rOf = function(s){ return 3.2 + Math.sqrt(s / Math.max(D.maxStars,1)) * 12; };

  var svg = document.getElementById('map');
  var NS = 'http://www.w3.org/2000/svg';
  function el(t, a, p){ var e = document.createElementNS(NS, t); for (var k in a) e.setAttribute(k, a[k]); (p||svg).appendChild(e); return e; }

  // 底：象限
  var TH_DAY = 180, TH_MIN = 30;
  var midX = lx(TH_DAY), midY = ly(TH_MIN);
  el('rect', {x: PAD.l, y: PAD.t, width: midX - PAD.l, height: midY - PAD.t, fill: '#12201f', opacity: .55});
  el('rect', {x: midX, y: PAD.t, width: W - PAD.r - midX, height: midY - PAD.t, fill: '#1c1418', opacity: .5});
  el('rect', {x: PAD.l, y: midY, width: midX - PAD.l, height: PAD.t + ih - midY, fill: '#0f1a16', opacity: .5});
  el('rect', {x: midX, y: midY, width: W - PAD.r - midX, height: PAD.t + ih - midY, fill: '#141a1e', opacity: .5});

  // 网格
  [0, 30, 90, 180, 365, 730, 1460, 2920].forEach(function(d){
    if (d > maxPush) return;
    var x = lx(d);
    el('line', {x1: x, y1: PAD.t, x2: x, y2: PAD.t + ih, stroke: '#1b262c', 'stroke-width': 1});
    var t = d === 0 ? '今天' : d < 365 ? d + ' 天' : (d / 365).toFixed(d % 365 ? 1 : 0) + ' 年';
    el('text', {x: x, y: H - 16, fill: '#5b6d74', 'font-size': 10.5, 'text-anchor': 'middle', 'font-family': 'ui-monospace,Menlo,monospace'}).textContent = t;
  });
  [1, 5, 20, 60, 180, 480].forEach(function(m){
    if (m > maxMin) return;
    var y = ly(m);
    el('line', {x1: PAD.l, y1: y, x2: W - PAD.r, y2: y, stroke: '#1b262c', 'stroke-width': 1, 'stroke-dasharray': '2 4'});
    var t = m < 60 ? m + '分' : (m / 60).toFixed(m % 60 ? 1 : 0) + '时';
    el('text', {x: PAD.l - 8, y: y + 3.5, fill: '#5b6d74', 'font-size': 10.5, 'text-anchor': 'end', 'font-family': 'ui-monospace,Menlo,monospace'}).textContent = t;
  });

  // 轴标

  // 象限角标
  function corner(x, y, txt, color, anchor){
    el('text', {x: x, y: y, fill: color, 'font-size': 11, 'font-weight': 700, 'letter-spacing': '.06em',
      'text-anchor': anchor || 'start', class: 'corner', stroke: '#070a0c', 'stroke-width': 4,
      'paint-order': 'stroke', 'stroke-linejoin': 'round', opacity: .95}).textContent = txt;
  }
  corner(PAD.l + 12, PAD.t + 20, '硬骨头 · 难读但在动', '#f5b453');
  corner(W - PAD.r - 12, PAD.t + 20, '雷区 · 难读还停更', '#ff7a8a', 'end');
  corner(PAD.l + 12, PAD.t + ih - 12, '首选 · 好读还在动', '#3ddc97');
  corner(W - PAD.r - 12, PAD.t + ih - 12, '省心 · 好读但久未动', '#6fd3ff', 'end');

  // 分隔线
  el('line', {x1: midX, y1: PAD.t, x2: midX, y2: PAD.t + ih, stroke: '#2c4a3e', 'stroke-width': 1, opacity: .5});
  el('line', {x1: PAD.l, y1: midY, x2: W - PAD.r, y2: midY, stroke: '#2c4a3e', 'stroke-width': 1, opacity: .5});

  // 点
  var g = el('g', {});
  var tip = document.getElementById('tip'), stage = document.getElementById('stage');
  D.points.forEach(function(p, i){
    var x = lx(p.pushed), y = ly(p.minutes), r = rOf(p.stars);
    var c = (D.cats[p.cat] || D.cats.other).color;
    var gg = el('g', {class: 'pt', 'data-cat': p.cat, style: 'cursor:pointer'}, g);
    el('circle', {cx: x, cy: y, r: r + 5, fill: c, opacity: .12}, gg);
    el('circle', {cx: x, cy: y, r: r, fill: c, opacity: .82, stroke: '#07100d', 'stroke-width': 1.2}, gg);
    var hit = el('circle', {cx: x, cy: y, r: Math.max(r, 9), fill: 'transparent'}, gg);
    hit.addEventListener('mouseenter', function(){
      var bw = stage.getBoundingClientRect().width;
      var sx = x / W * bw, sy = y / H * (bw * H / W);
      tip.innerHTML = '<b>' + p.repo + '</b><span>' + p.coreLines.toLocaleString() + ' 行核心 · 读 ' +
        (p.minutes < 60 ? Math.round(p.minutes) + ' 分钟' : (p.minutes/60).toFixed(1) + ' 小时') +
        ' · ' + (p.pushed === 0 ? '今天有推送' : p.pushed + ' 天没推') +
        ' · ' + p.stars.toLocaleString() + ' star</span>';
      tip.style.left = sx + 'px';
      tip.style.top = sy + 'px';
      tip.style.opacity = 1;
    });
    hit.addEventListener('mouseleave', function(){ tip.style.opacity = 0; });
    hit.addEventListener('click', function(){ location.href = p.slug + '.html'; });
  });

  // 筛选
  var cats = {};
  D.points.forEach(function(p){ cats[p.cat] = (cats[p.cat] || 0) + 1; });
  var bar = document.getElementById('bar');
  var all = document.createElement('span');
  all.className = 'chip on'; all.textContent = '全部 ' + D.points.length;
  bar.appendChild(all);
  Object.keys(cats).sort(function(a,b){ return cats[b]-cats[a]; }).forEach(function(k){
    var c = (D.cats[k] || D.cats.other);
    var s = document.createElement('span');
    s.className = 'chip'; s.dataset.cat = k;
    s.innerHTML = '<i style="background:' + c.color + '"></i>' + c.label + ' ' + cats[k];
    bar.appendChild(s);
  });
  bar.addEventListener('click', function(e){
    var t = e.target.closest('.chip'); if (!t) return;
    var on = t.classList.contains('on');
    Array.prototype.forEach.call(bar.querySelectorAll('.chip'), function(x){ x.classList.remove('on'); });
    t.classList.add('on');
    var k = t.dataset.cat;
    Array.prototype.forEach.call(g.querySelectorAll('.pt'), function(n){
      var show = !k || n.dataset.cat === k;
      n.style.opacity = show ? 1 : .12;
      n.style.pointerEvents = show ? 'auto' : 'none';
    });
  });

  // 图例（颜色含义）
  var lg = document.getElementById('legend');
  lg.innerHTML = Object.keys(D.cats).filter(function(k){ return cats[k]; })
    .map(function(k){ return '<span><i style="background:' + D.cats[k].color + '"></i>' + D.cats[k].label + '</span>'; }).join('');

  // 四角榜单：各取前 6
  function fill(id, filter, sortKey, dir){
    var all = D.points.filter(filter);
    var list = all.slice().sort(function(a, b){ return dir * (a[sortKey] - b[sortKey]); }).slice(0, 6);
    var cnt = document.getElementById('c' + id);
    if (cnt) cnt.textContent += ' · ' + all.length + ' 个';
    if (!list.length) { document.getElementById(id).innerHTML = '<li style="color:#65777e">这个角里暂时没有仓库</li>'; return; }
    document.getElementById(id).innerHTML = list.map(function(p){
      return "<li><a href='" + p.slug + ".html'>" + p.name + '</a><em>' +
        (p.minutes < 60 ? Math.round(p.minutes) + ' 分' : (p.minutes/60).toFixed(1) + ' 时') + ' · ' +
        (p.pushed === 0 ? '今天' : p.pushed + ' 天') + '</em></li>';
    }).join('');
  }
  var easy = function(p){ return p.minutes <= TH_MIN; };
  var active = function(p){ return p.pushed <= TH_DAY; };
  fill('ll', function(p){ return easy(p) && active(p); }, 'minutes', 1);
  fill('lr', function(p){ return easy(p) && !active(p); }, 'minutes', 1);
  fill('ul', function(p){ return !easy(p) && active(p); }, 'minutes', 1);
  fill('ur', function(p){ return !easy(p) && !active(p); }, 'minutes', -1);
})();
</script>
</body>
</html>`;

writeFileSync(outPath, HTML, 'utf8');

// 同一份数据另存一份 JSON：别人要做统计、做图、写文章引用，不用再爬 HTML。
const jsonPath = outPath.replace(/\.html$/, '.json');
writeFileSync(
  jsonPath,
  JSON.stringify(
    {
      generator: '码探 CodeDigger · star map',
      rulesVersion: data.rulesVersion,
      generatedAt: data.generatedAt,
      origin: 'https://codedigger.leongao.me/cards/map.html',
      license: data.license ?? 'CC BY 4.0',
      fields: {
        coreMinutes: '读通核心代码的分钟数，按每分钟 40 行精读，不含测试与文档',
        coreLines: '核心代码行数（排除测试、文档、构建产物、vendored）',
        pushedDays: '距最近一次推送的天数（0 = 今天）',
        stars: 'GitHub star 数，抓取时点',
        cat: '人工归的类别，只用于图上着色',
      },
      threshold: { easyMinutes: 30, activeDays: 180 },
      count: pts.length,
      points: pts.map((p) => ({
        repo: p.repo,
        card: `https://codedigger.leongao.me/cards/${p.slug}.html`,
        coreLines: p.coreLines,
        coreMinutes: Math.round(p.minutes * 10) / 10,
        lines: p.lines,
        files: p.files,
        stars: p.stars,
        pushedDays: p.pushed,
        shape: p.shape,
        cat: p.cat,
      })),
    },
    null,
    1,
  ),
  'utf8',
);
console.log(`星图 ${pts.length} 个点 → ${outPath} + ${jsonPath}`);
