// 只改卡页的 <head>，不碰正文。
//
// 起因：78 张卡的判定正文是 94 版规则跑出来的，重跑一遍要重新有源码索引。
// 而 title / description / JSON-LD 只依赖 data.json 里已有的字段，
// 可以离线改写，不需要动判定链。
//
// 用法：node tools/seo-head.mjs <cardsDir> [--dry]
// 会原地改写 cardsDir 下 data.json 里列出的每一张卡。

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const dry = process.argv.includes('--dry');
if (!dir) {
  console.error('用法：node tools/seo-head.mjs <cardsDir> [--dry]');
  process.exit(1);
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const endsWithPunct = (s) => /[。！？.!?）)]$/.test(String(s ?? '').trim());

const data = JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8'));
const origin = data.origin || 'https://codedigger.leongao.me';
const nonPath = /^(GitHub 元数据|package\.json|go\.mod|Cargo\.toml)$/i;

const report = [];
let changed = 0;

for (const r of data.repos) {
  const [owner, name] = r.repo.split('/');
  const file = join(dir, `${owner}-${name}.html`);
  let html;
  try {
    html = readFileSync(file, 'utf8');
  } catch {
    report.push(`${r.repo}\tMISSING`);
    continue;
  }

  const scope = r.judgments?.[0]?.evidence?.trim() ?? '';

  const scopeText = scope === '.' ? '仓库根目录' : scope;
  const entryLine = r.judgments?.[1];
  const entryRaw = (entryLine?.evidence ?? '').trim();
  const entryPath = nonPath.test(entryRaw) ? '' : entryRaw;
  const segs = entryPath.split('/').filter(Boolean);
  const shortPath = (() => {
    if (!entryPath) return '';
    for (const c of [segs.slice(-2).join('/'), segs.slice(-1).join('/')]) {
      if (c.length <= 20) return c;
    }
    return segs.at(-1).slice(0, 20);
  })();
  const first = r.judgments?.[0];

  const title = shortPath
    ? `${name} 源码怎么读：先看 ${shortPath}`
    : `${owner}/${name} 值不值得读：${r.judgments?.length ?? 5} 条判断都回指源码`;
  const desc = first
    ? `${owner}/${name}，${r.files} 个文件 ${Number(r.lines).toLocaleString('en-US')} 行${scopeText ? `，主要写在 ${scopeText}` : ''}。${first.claim}${endsWithPunct(first.claim) ? '' : '。'}${shortPath ? `先读 ${entryPath}。` : ''}每条判断都回指源码。`
    : `${owner}/${name} 的代码结构判定。`;

  const before = html;

  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)} · 码探</title>`);
  html = html.replace(
    /<meta name="description" content="[\s\S]*?">/,
    `<meta name="description" content="${esc(desc)}">`
  );
  html = html.replace(
    /<meta property="og:title" content="[\s\S]*?">/,
    `<meta property="og:title" content="${esc(title)}">`
  );
  html = html.replace(
    /<meta property="og:description" content="[\s\S]*?">/,
    `<meta property="og:description" content="${esc(desc)}">`
  );

  // 第一个 ld+json 是 TechArticle：补 lastmod / keywords / 语言，headline 与 title 同源
  html = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/, (m, body) => {
    let obj;
    try {
      obj = JSON.parse(body);
    } catch {
      return m;
    }
    if (obj['@type'] !== 'TechArticle') return m;
    obj.headline = `${owner}/${name} 源码怎么读`;
    obj.dateModified = data.generatedAt;
    obj.inLanguage = 'zh-CN';
    obj.keywords = [owner, name, '源码阅读', '代码结构', '架构'].join(',');
    return `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
  });

  // 第二条：FAQ，让搜索结果能直接出「从哪个文件开始读」
  if (!html.includes('"@type":"FAQPage"')) {
    const faq = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: `${owner}/${name} 的代码主体在哪？`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: `${first?.claim ?? ''}${endsWithPunct(first?.claim) ? '' : '。'}${first?.detail ?? ''}`,
          },
        },
        ...(shortPath
          ? [
              {
                '@type': 'Question',
                name: `${owner}/${name} 的源码从哪个文件开始读？`,
                acceptedAnswer: {
                  '@type': 'Answer',
                  text: `先读 ${entryPath}${entryLine?.detail ? `。${entryLine.detail}` : ''}`,
                },
              },
            ]
          : []),
      ],
    };
    html = html.replace(
      '</head>',
      `<script type="application/ld+json">${JSON.stringify(faq)}</script>\n</head>`
    );
  }

  if (html !== before) {
    changed += 1;
    if (!dry) writeFileSync(file, html);
  }
  report.push(`${r.repo}\t${title.length}\t${desc.length}\t${shortPath || '-'}`);
}

console.log(report.join('\n'));
const canvas = report.filter((l) => !l.includes('MISSING'));
const tLen = canvas.map((l) => Number(l.split('\t')[1]));
const dLen = canvas.map((l) => Number(l.split('\t')[2]));
const stat = (a) => `min ${Math.min(...a)} / max ${Math.max(...a)}`;
console.log(
  `\n${changed}/${data.repos.length} 张已${dry ? '（dry run，未写盘）' : '改写'}；title ${stat(tLen)}；desc ${stat(dLen)}`
);
const longTitle = canvas.filter((l) => Number(l.split('\t')[1]) > 34);
if (longTitle.length) console.log(`title 偏长（>34 汉字）：${longTitle.length} 张\n` + longTitle.slice(0, 8).join('\n'));
