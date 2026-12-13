#!/usr/bin/env node
// 生成全站分享图（Open Graph，1200×630）。
// 为什么不用文生图：OG 图里的字必须一个不差，生成模型会写错字或造字；
// 用 HTML + Chrome 截图，字是渲染出来的，且可以随版本号重出。
//
// 用法：node tools/og.mjs [outPath]
// 依赖：puppeteer-core + 系统 Chrome（与 tools/shoot.mjs 一致）

import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const out = resolve(process.argv[2] ?? join(new URL('.', import.meta.url).pathname, '..', 'web', 'og.png'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1200px;height:630px;overflow:hidden}
body{
  background:#070a0c;color:#e7eef1;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  position:relative;
}
.glow{position:absolute;inset:0;
  background:
    radial-gradient(760px 460px at 78% -8%, rgba(61,220,151,.20), transparent 62%),
    radial-gradient(560px 380px at 6% 106%, rgba(111,211,255,.13), transparent 60%);
}
.grid{position:absolute;inset:0;opacity:.30;
  background-image:
    linear-gradient(rgba(255,255,255,.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,.055) 1px, transparent 1px);
  background-size:60px 60px;
  mask-image:radial-gradient(120% 90% at 50% 40%, #000 40%, transparent 100%);
}
.edge{position:absolute;left:0;right:0;top:0;height:3px;
  background:linear-gradient(90deg,transparent,#3ddc97,#6fd3ff,transparent);opacity:.75}
.wrap{position:absolute;inset:0;padding:62px 72px;display:flex;flex-direction:column;justify-content:space-between}
.head{display:flex;align-items:center;gap:11px;font-size:17px;font-weight:600;letter-spacing:.01em}
.dot{width:9px;height:9px;border-radius:50%;background:#3ddc97;box-shadow:0 0 18px rgba(61,220,151,.9)}
.head .seal{margin-left:14px;font-family:ui-monospace,Menlo,monospace;font-size:11px;letter-spacing:.14em;
  color:#7ce7c1;border:1px solid rgba(61,220,151,.35);border-radius:5px;padding:3px 8px}
.mid{max-width:660px}
.kicker{font-family:ui-monospace,Menlo,monospace;font-size:12.5px;letter-spacing:.2em;color:#6b7d84;text-transform:uppercase;margin-bottom:20px}
h1{font-size:74px;line-height:1.12;letter-spacing:-.035em;font-weight:800}
h1 em{font-style:normal;color:#3ddc97}
.sub{margin-top:22px;font-size:20px;color:#94a7ae;line-height:1.5}
.sub b{color:#e7eef1;font-weight:600}
.foot{display:flex;align-items:flex-end;justify-content:space-between}
.stats{display:flex;gap:14px}
.st{background:rgba(255,255,255,.035);border:1px solid #243138;border-radius:11px;padding:11px 16px;min-width:104px}
.st .v{font-family:ui-monospace,Menlo,monospace;font-size:24px;color:#3ddc97;font-weight:600;line-height:1.1}
.st .l{font-size:11.5px;color:#6b7d84;margin-top:4px;letter-spacing:.04em}
.dom{font-family:ui-monospace,Menlo,monospace;font-size:14px;color:#6b7d84}
.cards{position:absolute;right:58px;top:88px;width:360px;height:440px;perspective:1000px}
.deck{position:absolute;inset:0;transform-style:preserve-3d;transform:rotateY(-24deg) rotateX(11deg) rotateZ(-6deg)}
.cd{position:absolute;width:286px;height:174px;border-radius:14px;
  background:linear-gradient(150deg,rgba(20,32,38,.96),rgba(11,17,20,.96));
  border:1px solid rgba(61,220,151,.20);
  box-shadow:0 26px 60px -24px rgba(0,0,0,.9), inset 0 1px 0 rgba(255,255,255,.05);
  padding:16px 18px}
.cd i{display:block;height:7px;border-radius:4px;background:rgba(255,255,255,.09);margin-bottom:9px}
.cd i.w1{width:62%}.cd i.w2{width:44%}.cd i.w3{width:78%}.cd i.w4{width:34%}
.cd .tag{font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:#7ce7c1;letter-spacing:.08em;
  border:1px solid rgba(61,220,151,.28);border-radius:5px;padding:2px 7px;display:inline-block;margin-bottom:12px}
.cd:nth-child(1){top:0;left:56px;opacity:.5}
.cd:nth-child(2){top:58px;left:40px;opacity:.74}
.cd:nth-child(3){top:116px;left:24px;opacity:1;border-color:rgba(61,220,151,.5)}
.cd:nth-child(4){top:174px;left:8px;opacity:.4}
</style></head><body>
<div class="glow"></div><div class="grid"></div><div class="edge"></div>
<div class="wrap">
  <div class="head"><span class="dot"></span>码探 CodeDigger<span class="seal">只读 · 不执行</span></div>
  <div class="mid">
    <div class="kicker">Codebase judgment, not book reports</div>
    <h1>65 个仓库，<br><em>值得读哪几个？</em></h1>
    <p class="sub">每张卡五条判断，<b>每条都能回指源码</b>。<br>不调模型写读后感，不猜它明年还活不活。</p>
  </div>
  <div class="foot">
    <div class="stats">
      <div class="st"><div class="v">65</div><div class="l">判定卡</div></div>
      <div class="st"><div class="v">16</div><div class="l">组对读</div></div>
      <div class="st"><div class="v">v61</div><div class="l">规则版本</div></div>
    </div>
    <div class="dom">codedigger.leongao.me</div>
  </div>
</div>
<div class="cards"><div class="deck">
  <div class="cd"><span class="tag">值不值得读</span><i class="w1"></i><i class="w3"></i><i class="w2"></i></div>
  <div class="cd"><span class="tag">从哪读起</span><i class="w2"></i><i class="w4"></i><i class="w1"></i></div>
  <div class="cd"><span class="tag">改哪里会疼</span><i class="w3"></i><i class="w1"></i><i class="w2"></i><i class="w4"></i></div>
  <div class="cd"><span class="tag">读完要多久</span><i class="w1"></i><i class="w2"></i></div>
</div></div>
</body></html>`;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 2 });
await page.setContent(html, { waitUntil: 'networkidle0' });
const buf = await page.screenshot({ type: 'png' });
await browser.close();
writeFileSync(out, buf);
console.log(`✓ ${out}（${(buf.length / 1024).toFixed(0)} KB）`);