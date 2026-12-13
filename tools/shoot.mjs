/**
 * 窄屏实测：用系统 Chrome 起一个真实 390×844 视口，量每页的横向溢出并截图。
 *
 * 之前一直没做过移动端实测——headless 的 --window-size 有最小宽度，
 * 390 会被按 500 布局再裁切，看截图会误判成"页面溢出"。这里用 CDP 的
 * device metrics 才能真正把视口压到 390。
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const base = process.argv[2] ?? 'file:///Users/gaolimin/GitHub/codedigger/web';
const out = process.argv[3] ?? '/tmp/m390';
const W = Number(process.argv[4] ?? 390);
const H = Number(process.argv[5] ?? 844);
const pages = [
  ['index', `${base}/index.html`],
  ['cards', `${base}/cards/index.html`],
  ['card', `${base}/cards/lukeed-clsx.html`],
  ['compare', `${base}/cards/compare/index.html`],
  ['compare1', `${base}/cards/compare/expressjs-express-vs-fastify-fastify.html`],
  ['hours', `${base}/cards/hours.html`],
  ['filter', `${base}/cards/filter.html`],
  ['report', `${base}/cards/report.html`],
  ['facts', `${base}/cards/facts.html`],
  ['method', `${base}/cards/method.html`],
  ['writing', `${base}/writing/index.html`],
];

mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-first-run', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
let bad = 0;
for (const [name, url] of pages) {
  await page.goto(url, { waitUntil: 'networkidle0', timeout: 30000 });
  const res = await page.evaluate(() => {
    const de = document.documentElement;
    const over = de.scrollWidth - de.clientWidth;
    // 找出真正超出视口的元素（右边的边界比视口宽 2px 以上）
    const list = [];
    const vw = de.clientWidth;
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (r.right > vw + 2 && r.left < vw) {
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed') continue;
        list.push({ tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 40), right: Math.round(r.right) });
      }
    }
    return { over, vw, count: list.length, top: list.slice(0, 6) };
  });
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: false });
  const flag = res.over > 1 ? '✗' : '✓';
  if (res.over > 1) bad++;
  console.log(`${flag} ${name.padEnd(9)} 视口 ${res.vw} 溢出 ${res.over}px 越界元素 ${res.count} 个 ${res.top.map((t) => `${t.tag}.${t.cls}@${t.right}`).join(' ')}`);
}
await browser.close();
console.log(bad ? `\n${bad} 个页面在 ${W}px 下溢出` : `\n${W}px 下全部页面无横向溢出`);
