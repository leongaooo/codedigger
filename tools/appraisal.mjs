// 陌生仓库评估报告：给「要不要接这个库」这件事出一份能拿去开的文档。
//
// 和判定卡的分工：
//   卡页回答「我怎么读这个库」——给写代码的人看。
//   报告回答「我该不该把它接进来」——给做决定的人看（外包报价、技术尽调、选型）。
// 同一份 data.json，换一套叙事。
//
// 用法：node tools/appraisal.mjs <data.json> <outDir> <owner/name> [<owner/name> ...]

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [dataPath, outDir, ...targets] = process.argv.slice(2);
if (!dataPath || !outDir || !targets.length) {
  console.error('用法：node tools/appraisal.mjs <data.json> <outDir> <owner/name> ...');
  process.exit(1);
}

const SAMPLE = process.argv.includes('--sample');
const data = JSON.parse(readFileSync(dataPath, 'utf8'));
const byRepo = new Map(data.repos.map((r) => [r.repo, r]));
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const n = (x) => Number(x).toLocaleString('en-US');
const hours = (m) => {
  if (!Number.isFinite(m)) return '—';
  if (m < 5) return '不到 5 分钟';
  if (m < 60) return `约 ${Math.round(m)} 分钟`;
  const h = m / 60;
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} 小时`;
};

// 结论只由三条可核实的量决定，不掺主观：维护是否还活着、体量能不能吃下、依赖面是否收得住。
function verdict(r) {
  const push = r.ext?.pushedDays;
  const stars = r.ext?.stars ?? 0;
  const files = r.files ?? 0;
  const lines = r.lines ?? 0;

  const alive = push == null ? 'unknown' : push <= 30 ? 'hot' : push <= 180 ? 'warm' : push <= 365 ? 'quiet' : push <= 730 ? 'low' : 'dead';
  const size = files > 8000 || lines > 300000 ? 'huge' : files > 2500 || lines > 120000 ? 'big' : 'normal';
  // 「不动」有两种：小到写完了，和没人管。用体量把二者分开，不能都叫停维。
  const finished = alive !== 'hot' && alive !== 'warm' && lines < 3000 && stars >= 1000;

  const reasons = [];
  let level = 'conditional';

  if (alive === 'dead' && !finished) {
    level = 'no';
    reasons.push(`最近 ${push} 天没有推送，且体量 ${n(lines)} 行——这不像是「写完了」，更像是没人维护`);
  } else if (alive === 'hot' || alive === 'warm') {
    if (size === 'huge') {
      level = 'conditional';
      reasons.push(`维护活跃，但体量 ${n(files)} 文件 / ${n(lines)} 行，通读成本极高，只能按目录切块接手`);
    } else if (size === 'big') {
      level = 'conditional';
      reasons.push(`维护活跃，体量 ${n(files)} 文件，能接，但要先按目录划边界再动手`);
    } else {
      level = 'yes';
      reasons.push(`维护活跃（${push} 天前有推送）、体量可控（${n(files)} 文件 ${n(lines)} 行），可以直接接`);
    }
  } else if (finished) {
    level = 'yes';
    reasons.push(`${n(lines)} 行的库、${n(stars)} star、${push} 天没动——这个体量已经写完了，不动是正常的，不是停维`);
  } else if (alive === 'low') {
    level = 'conditional';
    reasons.push(`最近 ${push} 天没有推送，接手前要确认：是稳定期，还是没人管了`);
  } else if (alive === 'quiet') {
    level = 'conditional';
    reasons.push(`最近 ${push} 天没有推送，属于低活跃，改动大概率要自己扛`);
  } else {
    reasons.push('缺少推送时间，按体量与使用广度初判，需人工确认维护状态');
  }

  if (stars < 100 && level !== 'no') {
    reasons.push(`只有 ${n(stars)} star，出问题时搜不到现成答案`);
    if (level === 'yes') level = 'conditional';
  }
  if (size === 'huge') reasons.push(`体量 ${n(files)} 文件 / ${n(lines)} 行，通读成本极高`);

  return {
    level,
    label: level === 'yes' ? '可以接' : level === 'conditional' ? '有条件接' : '不建议接',
    alive,
    size,
    finished,
    reasons,
  };
}

const levelColor = { yes: '#3ddc97', conditional: '#e6b450', no: '#e8654f' };

function page(r, idx, total) {
  const [owner, name] = r.repo.split('/');
  const v = verdict(r);
  const scope = r.judgments?.[0];
  const entry = r.judgments?.[1];
  const cost = r.judgments?.[2];
  const life = r.judgments?.[3];
  const risk = r.judgments?.[4];
  const route = r.route ?? {};

  const picks = [];
  if (entry) picks.push(entry);
  if (risk && risk.evidence !== entry?.evidence) picks.push(risk);
  else if (cost) picks.push(cost);
  const readList = picks
    .filter(Boolean)
    .map(
      (j, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td class="path">${esc(j.evidence)}</td>
      <td>${esc(j.claim)}${j.detail ? `<span class="sub">${esc(j.detail)}</span>` : ''}</td>
    </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(r.repo)} 仓库评估 · 码探</title>
<meta name="robots" content="index,follow">
<style>
:root{--ink:#12151a;--muted:#5b636e;--line:#dfe3e8;--soft:#f2f4f7;--green:#0e8a5f;--amber:#9a6b00;--red:#b23a24}
*{box-sizing:border-box}
body{margin:0;background:#e9ecf0;color:var(--ink);
  font:15px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
.page{width:210mm;min-height:297mm;margin:24px auto;background:#fff;padding:18mm 16mm;
  box-shadow:0 2px 24px rgba(0,0,0,.08);position:relative}
.cover{background:#12151a;color:#fff;display:flex;flex-direction:column;justify-content:space-between}
.cover .kicker{font-size:12px;letter-spacing:.18em;color:#8b939f;text-transform:uppercase}
.cover h1{font-size:40px;line-height:1.2;margin:18px 0 10px;letter-spacing:-.02em}
.cover .repo{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;color:#9aa3af}
.cover .verdict{margin-top:28px;display:inline-flex;align-items:baseline;gap:14px;padding:14px 20px;
  border:1px solid rgba(255,255,255,.18);border-radius:10px;background:rgba(255,255,255,.04)}
.cover .verdict b{font-size:26px}
.cover .verdict span{font-size:12.5px;color:#9aa3af}
.cover .foot{font-size:12px;color:#6f7885;display:flex;justify-content:space-between;margin-top:auto}
.toc{list-style:none;margin:44px 0 0;padding:0;max-width:520px}
.toc li{display:flex;gap:16px;align-items:baseline;padding:11px 0;border-top:1px solid rgba(255,255,255,.1);
  font-size:14.5px;color:#c7cdd6}
.toc li:last-child{border-bottom:1px solid rgba(255,255,255,.1)}
.toc i{font-style:normal;font-family:ui-monospace,monospace;font-size:11.5px;color:#6f7885;letter-spacing:.08em}
.cover-lead{max-width:520px;color:#b6bdc7;font-size:14.5px;line-height:1.75;margin:26px 0 0}
.cover-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:rgba(255,255,255,.14);
  border:1px solid rgba(255,255,255,.14);border-radius:10px;overflow:hidden;margin-top:34px}
.cover-stats div{background:#12151a;padding:18px 16px}
.cover-stats b{display:block;font-size:30px;letter-spacing:-.02em;line-height:1.1}
.cover-stats span{font-size:11.5px;color:#8b939f}
h2{font-size:13px;letter-spacing:.14em;color:var(--muted);text-transform:uppercase;
  margin:30px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--line);font-weight:600}
h2:first-of-type{margin-top:0}
p{margin:0 0 12px}
.lead{font-size:17px;line-height:1.65}
ul{margin:0 0 12px;padding-left:20px}
li{margin:5px 0}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;vertical-align:top;padding:10px 10px 10px 0;border-bottom:1px solid var(--soft)}
th{font-size:11.5px;letter-spacing:.08em;color:var(--muted);text-transform:uppercase;font-weight:600}
td.num{width:24px;color:var(--muted);font-family:ui-monospace,monospace}
td.path{width:38%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
.sub{display:block;color:var(--muted);font-size:12.5px;margin-top:3px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);
  border:1px solid var(--line);border-radius:8px;overflow:hidden;margin:0 0 14px}
.grid div{background:#fff;padding:14px 12px}
.grid b{display:block;font-size:21px;letter-spacing:-.01em}
.grid span{font-size:11.5px;color:var(--muted)}
.callout{border-left:3px solid var(--green);background:var(--soft);padding:14px 16px;border-radius:0 8px 8px 0;margin:0 0 14px}
.callout.warn{border-left-color:#d99a1f}
.callout.bad{border-left-color:#c8503a}
.foot{font-size:11.5px;color:var(--muted);margin-top:22px;padding-top:12px;border-top:1px solid var(--line)}
.tag{display:inline-block;font-size:11.5px;padding:2px 8px;border-radius:999px;
  border:1px solid var(--line);color:var(--muted);margin-right:6px}
@media print{
  body{background:#fff}
  .page{margin:0;box-shadow:none;width:auto;min-height:auto;padding:0}
  .cover{background:#12151a!important;-webkit-print-color-adjust:exact;print-color-adjust:exact;padding:18mm 16mm}
  @page{size:A4;margin:16mm}
}
</style>
</head>
<body>

<section class="page cover">
  <div>
    <div class="kicker">仓库评估报告 · Repository Appraisal</div>
    <h1>${esc(name)}<br>该不该接</h1>
    <div class="repo">${esc(owner)}/${esc(name)} · ${esc(r.url)}</div>
    <p class="cover-lead">这份报告只回答一件事：把它接进来会不会出问题。结论由三个能核实的量推出——维护是否还活着、体量能不能吃下、外部有没人用。每条都能回到具体文件。</p>
    <div class="cover-stats">
      <div><b>${n(r.files)}</b><span>文件</span></div>
      <div><b>${n(r.lines)}</b><span>行代码</span></div>
      <div><b>${n(r.ext?.stars ?? 0)}</b><span>star · ${r.ext?.pushedDays ?? '—'} 天前有推送</span></div>
    </div>
    <div class="verdict">
      <b style="color:${levelColor[v.level]}">${v.label}</b>
      <span>依据：维护活跃度、体量、外部使用广度</span>
    </div>
    <ol class="toc">
      <li><i>01</i>一句话结论与体量结构</li>
      <li><i>02</i>先读清单：只要读这三处</li>
      <li><i>03</i>工时预算与维护状态</li>
      <li><i>04</i>风险面与接手边界</li>
    </ol>
  </div>
  <div class="foot">
    <span>评估日期 ${esc(data.generatedAt)}</span>
    <span>码探 CodeDigger · 规则 v${esc(data.rulesVersion)}</span>
  </div>
</section>

<section class="page">
  <h2>一句话结论</h2>
  <p class="lead">${esc(v.reasons[0])}${v.reasons.length > 1 ? esc(`；${v.reasons.slice(1).join('；')}`) : ''}。</p>
  <p style="color:var(--muted);font-size:13.5px">这份结论由三项可核实的量推出：最近一次推送距今 ${r.ext?.pushedDays ?? '—'} 天、${n(r.files)} 个文件 ${n(r.lines)} 行、${n(r.ext?.stars ?? 0)} star。下面是每一条的出处。</p>

  <h2>体量与结构</h2>
  <div class="grid">
    <div><b>${n(r.files)}</b><span>文件</span></div>
    <div><b>${n(r.lines)}</b><span>行代码（不含测试与文档）</span></div>
    <div><b>${n(r.modules)}</b><span>模块</span></div>
    <div><b>${esc(route.keyLines ? n(route.keyLines) : '—')}</b><span>关键文件行数</span></div>
  </div>
  <p>${esc(scope?.claim ?? '')}${scope?.detail ? `。${esc(scope.detail)}` : ''}。</p>
  <p>形态判定为 <span class="tag">${esc(r.shape)}</span>修订版本 <span class="tag">${esc(r.revision)}</span></p>

  <h2>先读清单</h2>
  <p>接手这个库，只要读完这三个位置，就能做判断。顺序不能颠倒。</p>
  <table>
    <thead><tr><th></th><th>位置</th><th>为什么</th></tr></thead>
    <tbody>${readList}</tbody>
  </table>

  <div class="foot">
    <span>${esc(owner)}/${esc(name)} · 第 ${idx + 1} / ${total} 份</span>
    <span>码探 CodeDigger</span>
  </div>
</section>

<section class="page">
  <h2>读它要多少工时</h2>
  <div class="grid">
    <div><b>${hours(route.coreMinutes)}</b><span>读通主线（骨架 → 主线）</span></div>
    <div><b>${hours(route.allMinutes ?? r.lines / 40)}</b><span>全仓读完</span></div>
    <div><b>${n(route.coreLines ?? r.lines)}</b><span>主线行数</span></div>
    <div><b>${esc(route.keyPath ? route.keyPath.split('/').pop() : '—')}</b><span>主线入口</span></div>
  </div>
  <p style="color:var(--muted);font-size:13px">时间按每分钟 40 行精读估算，行数是数出来的，分钟数是估的。真实接手时，先按「主线」读一遍就能上手改，不必全仓读完。</p>

  <h2>维护状态</h2>
  <p>最近一次推送在 ${r.ext?.pushedDays ?? '—'} 天前，最新版本 ${esc(r.ext?.version ?? '未取到')}${r.ext?.publishedDays != null ? `（${n(r.ext.publishedDays)} 天前发布）` : ''}，${n(r.ext?.stars ?? 0)} star。${
    v.alive === 'hot' ? '按提交频率看仍在活跃维护。' : v.alive === 'warm' ? '近期有维护动作。' : v.finished ? '这个体量已经写完了，长期不动属于稳定，不是停维。' : '长期没有动作，接手前要确认维护是否还在。'
  }</p>
  <div class="grid">
    <div><b>${esc(r.ext?.version ?? '—')}</b><span>最新版本</span></div>
    <div><b>${r.ext?.publishedDays != null ? n(r.ext.publishedDays) : '—'}</b><span>距上次发版（天）</span></div>
    <div><b>${r.ext?.pushedDays != null ? n(r.ext.pushedDays) : '—'}</b><span>距上次推送（天）</span></div>
    <div><b>${n(r.ext?.stars ?? 0)}</b><span>star</span></div>
  </div>

  <h2>风险</h2>
  <div class="callout ${v.level === 'no' ? 'bad' : v.level === 'conditional' ? 'warn' : ''}">
    <p style="margin:0">${esc(risk?.claim ?? '')}${risk?.detail ? `。${esc(risk.detail)}` : ''}。</p>
  </div>
  <p>${esc(cost?.claim ?? '')}${cost?.detail ? `。${esc(cost.detail)}` : ''}。</p>

  <h2>这份报告怎么来的</h2>
  <p>所有数字来自仓库当前代码的静态分析，不看文档转述：文件与行数是数出来的，主体目录按「产品代码在哪」判定并剔掉测试、示例、构建脚本，引用关系按真实 import 统计。每一条都能回到具体文件——报告里出现的路径，都可以在仓库里打开核对。</p>
  <p>这份是初判，交付前按你的具体场景复核一遍：是接手维护、做二次开发，还是只做技术选型对比，三种场景该看的重点不同。</p>

  <div class="foot">
    <span>码探 CodeDigger · codedigger.leongao.me · 规则 v${esc(data.rulesVersion)}${SAMPLE ? ' · 公开样张' : ''}</span>
    <span>${esc(data.generatedAt)}</span>
  </div>
</section>

</body>
</html>`;
}

if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const made = [];
for (const [i, t] of targets.entries()) {
  const r = byRepo.get(t);
  if (!r) {
    console.error(`跳过 ${t}：data.json 里没有`);
    continue;
  }
  const slug = t.replace('/', '-');
  const file = join(outDir, `${slug}.html`);
  writeFileSync(file, page(r, i, targets.length));
  const v = verdict(r);
  made.push(`${t}\t${v.label}\t${file}`);
}
console.log(made.join('\n'));
console.log(`\n${made.length} 份 → ${outDir}`);
