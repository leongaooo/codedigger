#!/usr/bin/env node
// 给 /rank/ 和 /appraise/ 各出一张 1200×630 的分享图。
// 和 tools/og.mjs 同一个思路：字必须一个不差，所以用 HTML 渲染再截图，不让模型写字。
//
// 用法：node tools/og-pages.mjs

import puppeteer from 'puppeteer-core';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const webDir = join(new URL('.', import.meta.url).pathname, '..', 'web');

const base = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1200px;height:630px;overflow:hidden}
body{background:#070a0c;color:#e7eef1;position:relative;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
.glow{position:absolute;inset:0;
  background:
    radial-gradient(820px 500px at 82% -10%, rgba(61,220,151,.20), transparent 64%),
    radial-gradient(600px 400px at 4% 108%, rgba(111,211,255,.12), transparent 58%)}
.grid{position:absolute;inset:0;opacity:.30;
  background-image:
    linear-gradient(rgba(255,255,255,.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,.055) 1px, transparent 1px);
  background-size:60px 60px;
  mask-image:radial-gradient(120% 90% at 50% 40%, #000 40%, transparent 100%)}
.edge{position:absolute;left:0;right:0;top:0;height:3px;
  background:linear-gradient(90deg,transparent,#3ddc97,#6fd3ff,transparent);opacity:.75}
.wrap{position:absolute;inset:0;padding:60px 70px;display:flex;flex-direction:column;justify-content:space-between}
.head{display:flex;align-items:center;gap:11px;font-size:17px;font-weight:600}
.dot{width:9px;height:9px;border-radius:50%;background:#3ddc97;box-shadow:0 0 18px rgba(61,220,151,.9)}
.seal{margin-left:14px;font-family:ui-monospace,Menlo,monospace;font-size:11px;letter-spacing:.14em;
  color:#7ce7c1;border:1px solid rgba(61,220,151,.35);border-radius:5px;padding:3px 8px}
.kicker{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;letter-spacing:.2em;
  color:#6b7d84;text-transform:uppercase;margin-bottom:18px}
h1{font-size:66px;line-height:1.14;letter-spacing:-.035em;font-weight:800}
h1 em{font-style:normal;color:#3ddc97}
.sub{margin-top:20px;font-size:19px;color:#94a7ae;line-height:1.55;max-width:600px}
.sub b{color:#e7eef1;font-weight:600}
.foot{display:flex;align-items:flex-end;justify-content:space-between}
.dom{font-family:ui-monospace,Menlo,monospace;font-size:14px;color:#6b7d84}
.stats{display:flex;gap:13px}
.st{background:rgba(255,255,255,.035);border:1px solid #243138;border-radius:11px;padding:11px 16px;min-width:100px}
.st .v{font-family:ui-monospace,Menlo,monospace;font-size:23px;color:#3ddc97;font-weight:600;line-height:1.1}
.st .l{font-size:11.5px;color:#6b7d84;margin-top:4px;letter-spacing:.04em}
`;

// ── 排行榜：一排递减的柱，右侧是文案
const rankHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${base}
.bars{position:absolute;right:64px;bottom:96px;display:flex;align-items:flex-end;gap:13px;height:340px}
.b{width:44px;border-radius:4px 4px 0 0;
  background:linear-gradient(180deg,rgba(61,220,151,.92),rgba(61,220,151,.16));
  box-shadow:0 0 26px -6px rgba(61,220,151,.55)}
.b:last-child{width:16px;background:linear-gradient(180deg,#6fd3ff,rgba(111,211,255,.2))}
</style></head><body>
<div class="glow"></div><div class="grid"></div><div class="edge"></div>
<div class="wrap">
  <div class="head"><span class="dot"></span>码探 CodeDigger<span class="seal">规则 v94</span></div>
  <div>
    <div class="kicker">Leaderboard · 78 repos</div>
    <h1>78 个主流仓库，<br><em>接手代价</em>排名。</h1>
    <p class="sub">最轻的 <b>76 行</b>，最重的 <b>100 万行</b>。<br>28 个一小时能读完，10 个一个人啃不动。</p>
  </div>
  <div class="foot">
    <div class="stats">
      <div class="st"><div class="v">547万</div><div class="l">总行数</div></div>
      <div class="st"><div class="v">1.5h</div><div class="l">读通中位数</div></div>
    </div>
    <div class="dom">codedigger.leongao.me/rank/</div>
  </div>
</div>
<div class="bars">
  <div class="b" style="height:340px"></div><div class="b" style="height:250px"></div>
  <div class="b" style="height:186px"></div><div class="b" style="height:132px"></div>
  <div class="b" style="height:88px"></div><div class="b" style="height:52px"></div>
  <div class="b" style="height:26px"></div><div class="b" style="height:9px"></div>
</div>
</body></html>`;

// ── 体检页：左侧输入框，右侧一张结论卡
const appraiseHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${base}
.field{position:absolute;left:70px;bottom:104px;width:560px;height:62px;border-radius:13px;
  background:#161d21;border:1px solid #2b3740;display:flex;align-items:center;padding:0 20px;
  font-family:ui-monospace,Menlo,monospace;font-size:17px;color:#93a6ad;gap:2px}
.field .p{color:#6b7d84}
.field .caret{width:2px;height:22px;background:#3ddc97;margin-left:3px;animation:none}
.card{position:absolute;right:60px;top:150px;width:330px;border-radius:16px;
  background:linear-gradient(155deg,rgba(22,29,33,.98),rgba(11,17,20,.98));
  border:1px solid rgba(61,220,151,.28);padding:22px 24px;
  box-shadow:0 30px 70px -28px rgba(0,0,0,.92)}
.card .nm{font-family:ui-monospace,Menlo,monospace;font-size:14px;color:#93a6ad}
.card .nm b{color:#e7eef1;font-size:16px}
.badge{display:inline-flex;align-items:center;gap:8px;background:#3ddc97;color:#06231a;
  font-size:15px;font-weight:750;border-radius:999px;padding:7px 17px;margin:14px 0 16px}
.badge i{width:7px;height:7px;border-radius:50%;background:currentColor}
.row{display:flex;justify-content:space-between;font-size:13px;color:#93a6ad;padding:7px 0;
  border-bottom:1px solid #202a2f}
.row:last-child{border-bottom:0}
.row b{color:#e7eef1;font-family:ui-monospace,Menlo,monospace;font-weight:600}
</style></head><body>
<div class="glow"></div><div class="grid"></div><div class="edge"></div>
<div class="wrap">
  <div class="head"><span class="dot"></span>码探 CodeDigger<span class="seal">免费 · 不占服务器</span></div>
  <div>
    <div class="kicker">Repo Checkup</div>
    <h1>输一个仓库，<br>10 秒出<em>该不该接</em>。</h1>
    <p class="sub">不 clone、不排队、不上传。<br><b>2 次 API 调用</b>，全在浏览器里算完。</p>
  </div>
  <div class="foot"><div class="dom">codedigger.leongao.me/appraise/</div></div>
</div>
<div class="field"><span class="p">github.com/</span>owner/name<span class="caret"></span></div>
<div class="card">
  <div class="nm"><b>clsx</b> / lukeed</div>
  <div class="badge"><i></i>可以接</div>
  <div class="row"><span>核心代码</span><b>3 文件 / 83 行</b></div>
  <div class="row"><span>读通要多久</span><b>不到 5 分钟</b></div>
  <div class="row"><span>测试体量</span><b>3.0×</b></div>
</div>
</body></html>`;

// ── 星图：左侧文案，右侧真实的散点缩略（点坐标来自 data.json，不是装饰）
const data = JSON.parse(readFileSync(join(webDir, 'cards', 'data.json'), 'utf8'));
const pts = data.repos
  .map((r) => {
    const cm = r.route?.coreMinutes, pd = r.ext?.pushedDays;
    if (!Number.isFinite(cm) || !Number.isFinite(pd)) return null;
    return { cm, pd, stars: r.ext?.stars ?? 0 };
  })
  .filter(Boolean);
const maxMin = Math.max(...pts.map((p) => p.cm));
const maxPush = Math.max(...pts.map((p) => p.pd), 30);
const maxStars = Math.max(...pts.map((p) => p.stars));
const MW = 470, MH = 330;
const PD = 16;
const mx = (d, ) => PD + (Math.log10(d + 1) / Math.log10(maxPush + 1)) * (MW - PD * 2);
const my = (m) => MH - PD - (Math.sqrt(m) / Math.sqrt(maxMin)) * (MH - PD * 2);
const dots = pts
  .map((p) => {
    const r = 1.8 + Math.sqrt(p.stars / maxStars) * 5.2;
    const c = p.cm <= 30 ? '#3ddc97' : p.pd <= 180 ? '#f5b453' : '#ff7a8a';
    return `<circle cx="${mx(p.pd).toFixed(1)}" cy="${my(p.cm).toFixed(1)}" r="${r.toFixed(1)}" fill="${c}" opacity=".78"/>`;
  })
  .join('');
const midY = my(30), midX = mx(180);

const mapHtml = `<!doctype html><html><head><meta charset="utf-8"><style>${base}
.sc{position:absolute;right:56px;top:126px;width:${MW}px;height:${MH}px;
  border:1px solid #243138;border-radius:14px;background:radial-gradient(120% 100% at 30% 0%,#101b1c,#080d0f)}
.sc svg{display:block;width:100%;height:100%}
.note{position:absolute;right:56px;top:${126 + MH + 14}px;width:${MW}px;display:flex;justify-content:space-between;
  font-family:ui-monospace,Menlo,monospace;font-size:11px;color:#6b7d84}
</style></head><body>
<div class="glow"></div><div class="grid"></div><div class="edge"></div>
<div class="wrap">
  <div class="head"><span class="dot"></span>码探 CodeDigger<span class="seal">规则 v${data.rulesVersion ?? 94}</span></div>
  <div>
    <div class="kicker">Scatter · ${pts.length} repos</div>
    <h1>好不好读，<br><em>和还动不动</em>。</h1>
    <p class="sub" style="max-width:430px">横轴多久没推送，纵轴读通要多久。<br>四个角：首选、省心、<b>硬骨头</b>、雷区。</p>
  </div>
  <div class="foot">
    <div class="stats">
      <div class="st"><div class="v">${pts.length}</div><div class="l">仓库</div></div>
      <div class="st"><div class="v">30 分</div><div class="l">贵不贵的分界</div></div>
    </div>
    <div class="dom">codedigger.leongao.me/cards/map.html</div>
  </div>
</div>
<div class="sc"><svg viewBox="0 0 ${MW} ${MH}" preserveAspectRatio="none">
  <line x1="0" y1="${midY.toFixed(1)}" x2="${MW}" y2="${midY.toFixed(1)}" stroke="#2c4a3e" stroke-width="1" opacity=".55"/>
  <line x1="${midX.toFixed(1)}" y1="0" x2="${midX.toFixed(1)}" y2="${MH}" stroke="#2c4a3e" stroke-width="1" opacity=".55"/>
  ${dots}
</svg></div>
<div class="note"><span>← 还在动</span><span>久未推送 →</span></div>
</body></html>`;

const targets = [
  { html: rankHtml, out: join(webDir, 'rank', 'og.png'), label: 'rank' },
  { html: appraiseHtml, out: join(webDir, 'appraise', 'og.png'), label: 'appraise' },
  { html: mapHtml, out: join(webDir, 'cards', 'map-og.png'), label: 'map' },
];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
for (const t of targets) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 2 });
  await page.setContent(t.html, { waitUntil: 'networkidle0' });
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(t.out, buf);
  console.log(`✓ ${t.label} → ${t.out}（${(buf.length / 1024).toFixed(0)} KB）`);
  await page.close();
}
await browser.close();
