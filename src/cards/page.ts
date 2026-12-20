/**
 * 判定卡公开页：把一次判定渲染成不依赖 JS 的静态 HTML。
 *
 * 为什么要静态页：码探目前只有"输入框"一个入口，没人知道它跑过什么，
 * 搜索引擎也抓不到任何内容。把已经判过的仓库沉淀成可索引的页面，
 * 产品才从工具变成一个能被搜到、被转发、被引用的东西。
 *
 * 三条约束：
 *   1. 页面不跑 JS，断网、老浏览器、爬虫看到的都是完整内容。
 *   2. 每条判断都要能回指出处（路径或命令），这是码探唯一的产品主张，页面不能丢。
 *   3. 只写已经算出来的事实，不为了页面好看补一句话。
 */
import type { RepoBrief, BriefLine } from '../judge/brief.js';
import type { JudgeCard } from '../judge/card.js';
import { fmtMinutes } from '../judge/route.js';

const ESC: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/**
 * 出处里的文件路径不只是文字，直接链到 GitHub 对应行的 blob。
 * "能回指源码"如果只写成一句口号，读者没法验证；给个能点开的地址才算数。
 */
function evidenceHtml(ev: string | undefined, ctx?: { repo: string; rev: string }): string {
  if (!ev) return '';
  const isFile = /\.[a-z0-9]{1,8}$/i.test(ev) && !ev.includes(' ') && !ev.includes(':');
  if (isFile && ctx) {
    const ref = ctx.rev && ctx.rev !== 'no-git' ? ctx.rev : 'HEAD';
    const href = `https://github.com/${ctx.repo}/blob/${ref}/${ev}#L1-L30`;
    return `<a class="ev ev-go" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="在 GitHub 上看这个文件">${esc(ev)} ↗</a>`;
  }
  return `<span class="ev">${esc(ev)}</span>`;
}

const SHAPE_LABEL: Record<string, string> = {
  library: '可安装的库',
  cli: '命令行工具',
  monorepo: '多包仓库',
  'script-collection': '脚本集合',
  app: '应用',
  unsupported: '暂时读不了',
};

const BASIS_LABEL: Record<string, string> = {
  code: '代码事实',
  infer: '推断',
  readme: '仓库自述',
  self: '仓库自述',
};

const BASIS_CLASS: Record<string, string> = {
  code: 'b-code',
  infer: 'b-infer',
  self: 'b-self',
};

/** 把判定时真正读到的那几行原文折叠在出处下面：产品主张是"能回指源码"，那就让读者一步点到 */
function snippetHtml(path: string | undefined, snippets: Record<string, string[]> | undefined): string {
  if (!path || !snippets) return '';
  const lines = snippets[path];
  if (!lines || !lines.length) return '';
  const body = lines
    .map((l, i) => `<span class="ln">${String(i + 1).padStart(2, ' ')}</span>${esc(l)}`)
    .join('\n');
  return `
            <details class="src">
              <summary>看它读到的原文 · ${esc(path)}</summary>
              <pre><code>${body}</code></pre>
            </details>`;
}

function lineHtml(
  line: BriefLine,
  idx: number,
  snippets?: Record<string, string[]>,
  allowSnippet = true,
  srcCtx?: { repo: string; rev: string },
): string {
  const n = String(idx + 1).padStart(2, '0');
  const cls = BASIS_CLASS[line.basis] ?? 'b-code';
  return `
      <article class="judge ${cls}">
        <div class="num" aria-hidden="true">${n}</div>
        <div class="body">
          <h2 class="claim">${esc(line.claim)}</h2>
          <p class="detail">${esc(line.detail)}</p>
          <div class="meta">
            <span class="basis">${esc(BASIS_LABEL[line.basis] ?? line.basis)}</span>
            ${evidenceHtml(line.evidence, srcCtx)}
          </div>${allowSnippet ? snippetHtml(line.evidence, snippets) : ''}
        </div>
      </article>`;
}

/**
 * 分享卡片标签。为什么要有：链接发到掘金、微信、X 上，没有 og:image 就是一行灰字，
 * 有图才是"这是个站"；图由 tools/og.mjs 渲染（字必须一个不差，所以不用生成模型）。
 */
export function ogMeta(origin: string, path: string, title: string, desc: string): string {
  const url = `${origin}${path}`;
  return `<meta property="og:type" content="article">
<meta property="og:site_name" content="码探 CodeDigger">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(origin)}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(origin)}/og.png">`;
}

export interface CardPageInput {
  owner: string;
  name: string;
  brief: RepoBrief;
  card: JudgeCard;
  size: { files: number; lines: number; modules: number };
  /** 关键文件的开头若干行，渲染成折叠的"它读到的原文" */
  snippets?: Record<string, string[]>;
  origin: string;
  generatedAt: string;
  /** registry 里的提交号：镜像 clone 没有 .git，brief.revision 会是 no-git */
  revision?: string | null;
  /** 投入相近的几张卡：读者读完这张，最可能接着读的就是它们 */
  nextSteps?: { owner: string; name: string; minutes: number }[];
  /** 这张卡参与的对读：同一类东西并排看，比单看一张更能判断差在哪 */
  compareWith?: { slug: string; other: string }[];
}

export const BASE_CSS = `
:root{
  --page:#070a0c;--bg:#0e1316;--panel:#111a1e;--panel2:#182329;
  --line:#243138;--soft:#1a242a;
  --text:#e7eef1;--muted:#94a7ae;--faint:#6b7d84;
  --green:#3ddc97;--amber:#f5b453;--cyan:#6fd3ff;
  --mono:"SF Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--page);color:var(--text);
  font-family:var(--sans);font-size:15px;line-height:1.7;
  background-image:
    radial-gradient(900px 520px at 82% -12%, rgba(61,220,151,.10), transparent 62%),
    radial-gradient(700px 420px at 8% 0%, rgba(111,211,255,.06), transparent 58%),
    linear-gradient(180deg,#0a0f12,#070a0c 46%);
  background-repeat:no-repeat;background-attachment:fixed;
}
.wrap{max-width:760px;margin:0 auto;padding:0 20px 72px}
a{color:var(--green);text-decoration:none}
a:hover{text-decoration:underline}

/* 顶部细线：一条会呼吸的绿线，给整页一个"活着"的暗示 */
.edge{height:2px;background:linear-gradient(90deg,transparent,#3ddc97,#6fd3ff,transparent);opacity:.55}

.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 0 0;font-size:13px;color:var(--faint)}
.bar .home{display:flex;align-items:center;gap:8px;color:var(--muted);font-weight:600;letter-spacing:.2px}
.bar .dot{width:7px;height:7px;border-radius:50%;background:var(--green);box-shadow:0 0 12px rgba(61,220,151,.8)}

header.hero{padding:34px 0 26px}
.reponame{
  font-family:var(--mono);font-size:13px;letter-spacing:.4px;color:var(--muted);
  display:inline-flex;align-items:center;gap:8px;padding:5px 11px;
  border:1px solid var(--line);border-radius:999px;background:rgba(255,255,255,.02);
}
.reponame b{color:var(--text);font-weight:600}
h1.headline{
  margin:18px 0 0;font-size:clamp(26px,6.2vw,40px);line-height:1.28;
  letter-spacing:-.3px;font-weight:800;text-wrap:balance;
}
.verdict{
  margin:16px 0 0;padding-left:14px;border-left:3px solid var(--green);
  font-size:clamp(15px,2.9vw,18px);line-height:1.55;color:var(--text);font-weight:600;
  max-width:62ch;opacity:.95;
}
.about{margin:14px 0 0;color:var(--muted);font-size:15px;max-width:64ch}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0 0}
.stat{
  font-family:var(--mono);font-size:12px;color:var(--muted);
  border:1px solid var(--soft);border-radius:8px;padding:4px 9px;background:rgba(255,255,255,.015);
}
.stat b{color:var(--text);font-weight:600}

.sectitle{
  margin:40px 0 14px;font-size:12px;letter-spacing:.18em;text-transform:uppercase;
  color:var(--faint);font-family:var(--mono);display:flex;align-items:center;gap:10px;
}
.sectitle:after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--soft),transparent)}

/* 一条判断 = 一个决策单元：左边一条色条，说明这条结论的成色 */
.judge{
  display:grid;grid-template-columns:52px 1fr;gap:14px;
  padding:18px 18px 18px 0;margin:0 0 12px;
  border:1px solid var(--soft);border-left:3px solid var(--line);
  border-radius:12px;background:linear-gradient(180deg,rgba(255,255,255,.022),rgba(255,255,255,.008));
  transition:border-color .2s,border-left-color .2s,background .2s;
}
.judge:hover{border-color:var(--line);border-left-color:currentColor;background:linear-gradient(180deg,rgba(255,255,255,.035),rgba(255,255,255,.01))}
.judge.b-code{color:var(--green)}
.judge.b-infer{color:var(--amber)}
.judge.b-self{color:var(--cyan)}
.num{
  font-family:var(--mono);font-size:26px;font-weight:700;line-height:1;
  text-align:center;padding-top:3px;opacity:.30;
}
.claim{margin:0;font-size:clamp(18px,3.7vw,23px);line-height:1.45;font-weight:700;color:var(--text)}
.detail{margin:8px 0 0;color:var(--muted);font-size:14.5px}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:11px}
.src{margin-top:12px;border:1px solid var(--soft);border-radius:9px;background:rgba(0,0,0,.26);overflow:hidden}
.src summary{cursor:pointer;list-style:none;padding:9px 13px;font-family:var(--mono);font-size:12px;color:var(--faint);transition:color .18s}
.src summary::-webkit-details-marker{display:none}
.src summary::before{content:"▸  ";color:#7ce7c1}
.src[open] summary::before{content:"▾  "}
.src summary:hover{color:var(--text)}
.src pre{margin:0;padding:0 13px 13px;overflow-x:auto;font-family:var(--mono);font-size:11.5px;line-height:1.66;color:#b9c6c1}
.src pre code{font-family:inherit}
.src .ln{display:inline-block;width:2.2em;margin-right:9px;text-align:right;color:rgba(255,255,255,.2);user-select:none}
.basis{
  font-family:var(--mono);font-size:11px;letter-spacing:.04em;
  padding:2px 7px;border-radius:5px;border:1px solid currentColor;opacity:.9;
}
.ev{
  font-family:var(--mono);font-size:11.5px;color:var(--faint);
  background:var(--panel);border:1px solid var(--soft);border-radius:5px;padding:2px 7px;
  max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
a.ev{text-decoration:none;transition:color .18s,border-color .18s}
a.ev:hover{color:#7ce7c1;border-color:rgba(124,231,193,.4)}

/* "这里我不知道"：整页最该被相信的部分，所以给它最克制的样子 */
.unknowns{border:1px dashed var(--line);border-radius:12px;padding:16px 18px;background:rgba(255,255,255,.012)}
.unknowns h3{margin:0 0 8px;font-size:13px;letter-spacing:.02em;color:var(--muted);font-weight:600}
.unknowns ul{margin:0;padding-left:18px;color:var(--muted);font-size:14px}
.unknowns li{margin:4px 0}

/* 读完要多久：三级台阶。左侧竖线把「骨架→主线→边界」串成一条路，
   最后一个台阶故意压暗——它不该抢走读者的注意力。 */
.route{margin:12px 0 0;border:1px solid var(--line);border-radius:14px;overflow:hidden;
  background:linear-gradient(180deg,rgba(255,255,255,.026),rgba(255,255,255,.008))}
.route-step{display:grid;grid-template-columns:26px 1fr auto;gap:12px;align-items:start;
  padding:15px 18px 15px 14px;border-top:1px solid var(--soft);position:relative}
.route-step:first-child{border-top:0}
.route-step::before{content:"";position:absolute;left:26px;top:0;bottom:0;width:1px;
  background:linear-gradient(180deg,rgba(61,220,151,.42),rgba(61,220,151,.06))}
.route-step:first-child::before{top:18px}
.route-step:last-of-type::before{bottom:auto;height:26px}
.route-n{font-family:var(--mono);font-size:10.5px;letter-spacing:.06em;color:var(--faint);
  padding-top:4px;background:var(--page);position:relative;z-index:1;text-align:center}
.route-step[data-k="骨架"] .route-n{color:var(--green)}
.route-step[data-k="主线"] .route-n{color:var(--cyan)}
.route-body{min-width:0}
.route-label{font-size:12px;color:var(--muted);letter-spacing:.04em}
.route-path{font-family:var(--mono);font-size:13.5px;color:var(--text);word-break:break-all;margin-top:2px}
.route-note{color:var(--muted);font-size:13.5px;margin:5px 0 0;line-height:1.6}
.route-meta{font-family:var(--mono);font-size:11.5px;color:var(--faint);text-align:right;white-space:nowrap;padding-top:3px}
.route-meta b{color:var(--cyan);font-weight:600}
.route-step[data-k="边界"]{opacity:.62}
.route-enough{margin:0;padding:14px 18px;border-top:1px solid var(--soft);
  background:rgba(61,220,151,.07);color:var(--text);font-size:14px;line-height:1.65}
.route-foot{margin:0;padding:0 18px 14px;background:rgba(61,220,151,.07);
  color:var(--faint);font-size:11.5px;font-family:var(--mono)}

.nexts{margin:0 0 8px}
.nexts>p{margin:0 0 10px;color:var(--muted);font-size:13.5px}
.nx{display:flex;justify-content:space-between;align-items:baseline;gap:12px;
  padding:11px 14px;margin:0 0 8px;border:1px solid var(--line);border-radius:10px;
  background:var(--panel);color:var(--text);text-decoration:none;
  transition:border-color .15s,transform .15s}
.nx:hover{border-color:rgba(61,220,151,.55);transform:translateX(2px);text-decoration:none}
.nx .nxh{font-weight:600;font-size:14px;overflow-wrap:anywhere}
.nx .nxm{font-family:var(--mono);font-size:11.5px;color:var(--faint);white-space:nowrap}
.nx.ghost{border-style:dashed;background:transparent}
.nx.ghost .nxh{font-weight:500;color:var(--muted)}

.cta{
  margin:44px 0 0;padding:24px;border-radius:14px;
  border:1px solid var(--line);
  background:radial-gradient(600px 200px at 20% 0%,rgba(61,220,151,.10),transparent 70%),linear-gradient(180deg,rgba(255,255,255,.03),rgba(255,255,255,.01));
}
.cta p{margin:0 0 14px;color:var(--muted);font-size:14.5px}
.btn{
  display:inline-flex;align-items:center;gap:8px;
  background:var(--green);color:#06231a;font-weight:700;font-size:14px;
  padding:10px 18px;border-radius:999px;transition:transform .15s,box-shadow .15s;
  box-shadow:0 6px 22px rgba(61,220,151,.22);
}
.btn:hover{transform:translateY(-1px);box-shadow:0 10px 28px rgba(61,220,151,.3);text-decoration:none}
.btn.ghost{background:transparent;color:var(--muted);border:1px solid var(--line);box-shadow:none;margin-left:10px}
.btn.ghost:hover{color:var(--text);border-color:var(--muted)}

footer{margin:40px 0 0;padding-top:18px;border-top:1px solid var(--soft);color:var(--faint);font-size:12.5px;display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between}

@media (max-width:520px){
  .judge{grid-template-columns:38px 1fr;gap:10px;padding:16px 14px 16px 0}
  .num{font-size:20px}
  .btn.ghost{margin-left:0;margin-top:10px}
}
@media print{
  body{background:#fff;color:#111}
  .judge,.unknowns,.cta{border-color:#ddd;background:#fff}
  a{color:#111}
}
`.trim();

export function renderCardPage(input: CardPageInput): string {
  const { owner, name, brief, card, size, origin, generatedAt } = input;
  const nextSteps = input.nextSteps ?? [];
  const compareWith = input.compareWith ?? [];
  const slug = `${owner}-${name}`;
  const selfUrl = `${origin}/cards/${slug}.html`;
  const repoUrl = `https://github.com/${owner}/${name}`;
  const first = brief.lines[0];

  // 标题写成人会去搜的那句话，而不是我们内部的措辞。
  // 「值不值得读」是我们想说的；「源码怎么读、先看哪个文件」才是有人真的会敲进搜索框的。
  const entryLine = brief.lines.find((l) => l.key === 'entry');
  const entryRaw = (entryLine?.evidence ?? '').trim();
  const entryPath = /^(GitHub 元数据|package\.json|go\.mod|Cargo\.toml)$/i.test(entryRaw) ? '' : entryRaw;
  // 标题要能进搜索结果：先试两级路径，超 20 字符就退到文件名，再不行才截断
  const shortPath = (() => {
    if (!entryPath) return '';
    const segs = entryPath.split('/').filter(Boolean);
    for (const c of [segs.slice(-2).join('/'), segs.slice(-1).join('/')]) {
      if (c.length <= 20) return c;
    }
    return segs.at(-1).slice(0, 20);
  })();
  const scopeRawRaw = (brief.lines.find((l) => l.key === 'scope')?.evidence ?? '').trim();
  // scope 为 "." 时原样拼会得到「主要写在 .」这种半句话，统一说成仓库根目录
  const scopeRaw = scopeRawRaw === '.' ? '仓库根目录' : scopeRawRaw;

  const title = shortPath
    ? `${name} 源码怎么读：先看 ${shortPath}`
    : `${owner}/${name} 值不值得读：${brief.lines.length} 条判断都回指源码`;
  const desc = first
    ? `${owner}/${name}，${size.files} 个文件 ${size.lines.toLocaleString('en-US')} 行${scopeRaw ? `，主要写在 ${scopeRaw}` : ''}。${first.claim}${/[。！？.!?）)]$/.test(first.claim.trim()) ? '' : '。'}${shortPath ? `先读 ${entryPath}。` : ''}每条判断都回指源码。`
    : `${owner}/${name} 的代码结构判定：${card.headline}`;

  // 同一份文件只展开一次：两条判断指向同一个文件时，第二次不再重复贴同一段代码
  const srcCtx = { repo: `${owner}/${name}`, rev: input.revision || brief.revision || '' };
  const seenSrc = new Set<string>();
  const judges = brief.lines
    .map((l, i) => {
      const key = l.evidence ?? '';
      const first = !!key && !seenSrc.has(key);
      if (first) seenSrc.add(key);
      return lineHtml(l, i, input.snippets, first, srcCtx);
    })
    .join('');

  const unknowns = brief.unknowns.length
    ? `
      <h3>这里我不知道</h3>
      <ul>${brief.unknowns.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>`
    : '';

  // 阅读路线：卡片回答"要不要读"，这一段回答"读多久、读到哪算够"。
  // 数字都来自 facts，时间按 40 行/分钟估——估算必须写在页面上，否则读者会当成事实。
  const route = card.route;
  const routeHtml =
    route && route.steps.length
      ? `<div class="sectitle">读完要多久 · 投入预算</div>
  <div class="route">
    ${route.steps
      .map(
        (s, i) => `<div class="route-step" data-k="${esc(s.label)}">
      <div class="route-n">${String(i + 1).padStart(2, '0')}</div>
      <div class="route-body">
        <div class="route-label">${esc(s.label)}</div>
        <div class="route-path">${esc(s.path)}</div>
        <p class="route-note">${esc(s.note)}</p>
      </div>
      <div class="route-meta"><b>${s.lines.toLocaleString('en-US')}</b> 行<br>${s.minutes > 0 ? esc(fmtMinutes(s.minutes)) : '按需'}</div>
    </div>`,
      )
      .join('')}
    <p class="route-enough">${esc(route.enough)}</p>
    <p class="route-foot">全仓读完 ${esc(fmtMinutes(route.allMinutes))} · 时间按 40 行/分钟精读估算，行数是数出来的，分钟数是估的</p>
  </div>`
      : '';

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: `${owner}/${name} 源码怎么读`,
    about: { '@type': 'SoftwareSourceCode', name: `${owner}/${name}`, codeRepository: repoUrl },
    datePublished: generatedAt,
    dateModified: generatedAt,
    inLanguage: 'zh-CN',
    keywords: [owner, name, '源码阅读', '代码结构', '架构'].join(','),
    author: { '@type': 'Organization', name: '码探 CodeDigger' },
    publisher: { '@type': 'Organization', name: '码探 CodeDigger', url: origin },
  };

  // 两条问答单独成块：搜索结果里能直接出「答案」，不用点进来才看到。
  const faqld = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: `${owner}/${name} 的代码主体在哪？`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: `${first?.claim ?? card.headline}${/[。！？.!?）)]$/.test((first?.claim ?? '').trim()) ? '' : '。'}${first?.detail ?? ''}`,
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

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · 码探</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(selfUrl)}">
${ogMeta(origin, `/cards/${slug}.html`, title, desc)}
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(selfUrl)}">
<meta name="twitter:card" content="summary">
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>
<script type="application/ld+json">${JSON.stringify(faqld)}</script>
<style>${BASE_CSS}</style>
</head>
<body>
<div class="edge"></div>
<div class="wrap">

  <div class="bar">
    <a class="home" href="../"><span class="dot"></span>码探 CodeDigger</a>
    <a href="./">全部判定卡</a>
  </div>

  <header class="hero">
    <div class="reponame"><b>${esc(owner)}/${esc(name)}</b> · ${esc(SHAPE_LABEL[card.shape] ?? card.shape)}</div>
    <h1 class="headline">${esc(name)} 值不值得读？</h1>
    <p class="verdict">${esc(card.headline)}</p>
    ${brief.about ? `<p class="about">${esc(brief.about)}</p>` : ''}
    <div class="stats">
      <span class="stat"><b>${size.files}</b> 文件</span>
      <span class="stat"><b>${size.lines.toLocaleString('en-US')}</b> 行代码</span>
      <span class="stat"><b>${size.modules}</b> 模块</span>
      <span class="stat">修订 <b>${esc(input.revision || brief.revision)}</b></span>
      <span class="stat">判定于 <b>${esc(generatedAt)}</b></span>
    </div>
  </header>

  <div class="sectitle">五条判断 · 按决策顺序</div>
  ${judges}

  ${routeHtml}

  ${unknowns ? `<div class="sectitle">边界</div><div class="unknowns">${unknowns}</div>` : ''}

  ${compareWith.length ? `<div class="sectitle">并排读</div>
  <div class="nexts">
    <p>同一类东西摆在两张卡上，比单看一张更能判断差在哪：</p>
    ${compareWith
      .map(
        (c) => `<a class="nx" href="./compare/${esc(c.slug)}.html">
      <span class="nxh">和 ${esc(c.other)} 并排</span>
      <span class="nxm">对读 →</span>
    </a>`,
      )
      .join('')}
  </div>` : ''}

  ${nextSteps.length ? `<div class="sectitle">读完这张，下一步</div>
  <div class="nexts">
    <p>这几张的投入相近，顺手接着读不会打乱节奏：</p>
    ${nextSteps
      .map(
        (n) => `<a class="nx" href="./${esc(n.owner)}-${esc(n.name)}.html">
      <span class="nxh">${esc(n.owner)}/${esc(n.name)}</span>
      <span class="nxm">${fmtMinutes(n.minutes)}</span>
    </a>`,
      )
      .join('')}
    <a class="nx ghost" href="./plan.html">
      <span class="nxh">或者按三周路线走</span>
      <span class="nxm">每周 4 小时 · 10 个仓库</span>
    </a>
  </div>` : ''}

  <div class="cta">
    <p>这张卡是机器读代码读出来的，不是读后感：路径和行号来自检索命中并回读校验，读不到的地方写"不知道"。</p>
    <a class="btn" href="../?repo=${encodeURIComponent(`${owner}/${name}`)}">换个仓库再判一次 →</a>
    <a class="btn ghost" href="${esc(repoUrl)}" rel="nofollow noopener">看源码</a>
    <a class="btn ghost" href="./method.html">这些判断怎么算的</a>
  </div>

  <footer>
    <span>码探 CodeDigger · 只读的代码仓库理解工具</span>
    <a href="../">${esc(origin.replace(/^https?:\/\//, ''))}</a>
  </footer>
</div>
<script id="cd-shot-data" type="application/json">${JSON.stringify({
    repo: `${owner}/${name}`,
    slug: `${owner}-${name}.html`,
    coreLines: card.route?.coreLines ?? null,
    coreMinutes: card.route?.coreMinutes ?? null,
    keyPath: card.route?.steps?.[0]?.path ?? null,
    files: size.files,
  }).replace(/</g, '\u003c')}</script>
<script src="./shot.js" defer></script>
<script>(function(){try{var t=new Date(Date.now()+28800000).toISOString().slice(0,10);fetch("https://abacus.jasoncameron.dev/hit/codedigger-gaolimin/pv-"+t,{mode:"cors"}).catch(function(){})}catch(e){}})()</script>
</body>
</html>`;
}

export interface IndexItem {
  owner: string;
  name: string;
  headline: string;
  firstClaim: string;
  files: number;
  lines: number;
  shape: string;
}

export interface CompareLink {
  slug: string;
  a: string;
  b: string;
}

export function renderIndexPage(
  items: IndexItem[],
  origin: string,
  generatedAt: string,
  compares: CompareLink[] = [],
): string {
  const SHAPE_CN: Record<string, string> = {
    library: '库',
    cli: '命令行',
    monorepo: '多包',
    'script-collection': '脚本',
    app: '应用',
    unsupported: '读不了',
  };
  const order = ['library', 'monorepo', 'app', 'cli', 'script-collection', 'unsupported'];
  const count = new Map<string, number>();
  for (const it of items) count.set(it.shape, (count.get(it.shape) ?? 0) + 1);

  const chips = [
    `<button type="button" class="chip on" data-k="all">全部<b>${items.length}</b></button>`,
    ...order
      .filter((k) => count.get(k))
      .map(
        (k) =>
          `<button type="button" class="chip" data-k="${k}">${SHAPE_CN[k] ?? k}<b>${count.get(k)}</b></button>`,
      ),
  ].join('');

  const rows = items
    .map(
      (it) => `
    <a class="row" data-shape="${esc(it.shape)}" data-q="${esc((it.owner + '/' + it.name + ' ' + it.headline).toLowerCase())}" href="./${esc(it.owner)}-${esc(it.name)}.html">
      <div class="rowhead">
        <span class="rn">${esc(it.owner)}/<b>${esc(it.name)}</b></span>
        <span class="rside"><span class="rk">${SHAPE_CN[it.shape] ?? it.shape}</span><span class="rf">${it.files} 文件 · ${it.lines.toLocaleString('en-US')} 行</span></span>
      </div>
      <div class="rh">${esc(it.headline)}</div>
    </a>`,
    )
    .join('');

  const css = BASE_CSS + `
.list{margin-top:14px}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0 6px;align-items:center}
.chip{
  font-family:var(--mono);font-size:12px;letter-spacing:.02em;color:var(--faint);
  background:rgba(255,255,255,.02);border:1px solid var(--soft);border-radius:999px;
  padding:6px 12px;cursor:pointer;transition:color .18s,border-color .18s,background .18s;
}
.chip b{font-weight:600;margin-left:6px;color:var(--muted)}
.chip:hover{color:var(--text);border-color:var(--line)}
.chip.on{color:var(--text);border-color:rgba(124,231,193,.45);background:rgba(124,231,193,.08)}
.chip.on b{color:#7ce7c1}
.search{
  flex:1 1 180px;min-width:150px;font:inherit;font-size:13px;color:var(--text);
  background:rgba(255,255,255,.02);border:1px solid var(--soft);border-radius:999px;
  padding:7px 14px;outline:none;transition:border-color .18s;
}
.search:focus{border-color:rgba(124,231,193,.4)}
.search::placeholder{color:var(--faint)}
.row{
  display:block;padding:16px 18px;margin:0 0 10px;border-radius:12px;
  border:1px solid var(--soft);color:inherit;
  background:linear-gradient(180deg,rgba(255,255,255,.022),rgba(255,255,255,.008));
  transition:border-color .2s,transform .2s,background .2s;
}
.row:hover{text-decoration:none;border-color:var(--line);transform:translateY(-1px);background:linear-gradient(180deg,rgba(255,255,255,.038),rgba(255,255,255,.012))}
.rowhead{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}
.rn{font-family:var(--mono);font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.rn b{color:var(--text)}
.rside{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.rk{font-family:var(--mono);font-size:10.5px;letter-spacing:.06em;color:#7ce7c1;border:1px solid rgba(124,231,193,.28);border-radius:5px;padding:1px 6px}
.rf{font-family:var(--mono);font-size:11.5px;color:var(--faint)}
.rh{margin-top:7px;font-size:17px;font-weight:700;line-height:1.45;overflow-wrap:anywhere}
.empty{display:none;padding:26px 4px;color:var(--faint);font-size:13.5px}
.duos{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:8px 0 4px}
.duo{
  display:block;padding:15px 16px;border-radius:12px;border:1px solid var(--soft);color:inherit;
  background:linear-gradient(140deg,rgba(61,220,151,.06),rgba(111,211,255,.03) 60%,transparent);
  transition:border-color .2s,transform .2s;
}
.duo:hover{text-decoration:none;border-color:rgba(61,220,151,.45);transform:translateY(-1px)}
.duo .dvs{font-family:var(--mono);font-size:11px;color:var(--faint);letter-spacing:.08em}
.duo .dn{font-size:15px;font-weight:700;margin:5px 0 3px;line-height:1.45}
.duo .dn em{font-style:normal;color:var(--faint);font-weight:400;margin:0 6px}
.duo .dq{font-size:12px;color:var(--muted)}
@media (max-width:560px){.duos{grid-template-columns:1fr}}
`;

  const title = `判定卡库 · ${items.length} 个仓库，每个都给五条判断`;

  const desc = `${items.length} 个真实开源仓库的代码结构判定：值不值得读、从哪读起、引入代价、维护活跃度、改哪里会疼。每条结论回指源码。`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · 码探</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(origin)}/cards/">
${ogMeta(origin, '/cards/', title, desc)}
<style>${css}</style>
</head>
<body>
<div class="edge"></div>
<div class="wrap">
  <div class="bar">
    <a class="home" href="../"><span class="dot"></span>码探 CodeDigger</a>
    <span>${esc(generatedAt)} 更新</span>
  </div>
  <header class="hero">
    <h1 class="headline">判定卡库</h1>
    <p class="about">${items.length} 个真实仓库，每个先出五条判断再谈问题。判断按决策顺序排：值不值得读、从哪读起、能不能直接用、敢不敢依赖、改哪里会疼。每条都带出处，读不到的就写读不到。每张卡后面还有一份投入预算：骨架 → 主线 → 边界，估到分钟，并画出"读到哪算够"的那条线。</p>
  </header>
  ${compares.length ? `<div class="sectitle">对读 · 同类两个，先看哪个</div>
  <div class="duos">${compares
    .map(
      (c) => `<a class="duo" href="./compare/${esc(c.slug)}.html">
    <span class="dvs">并排对照</span>
    <span class="dn">${esc(c.a)}<em>vs</em>${esc(c.b)}</span>
    <span class="dq">体量、主体、五条判断放在一起比</span>
  </a>`,
    )
    .join('')}</div>` : ''}
  <div class="filters">${chips}<input class="search" id="q" type="search" placeholder="搜仓库名或结论" aria-label="搜索"></div>
  <div class="sectitle">按收录顺序</div>
  <div class="list">${rows}</div>
  <div class="empty" id="none">没有匹配的仓库，换个词试试。</div>
  <div class="duos" style="margin:14px 0 22px">
  <a class="duo" href="./plan.html">
    <span class="dvs">三周路线</span>
    <span class="dn">三周读完 ${items.length} 个里的 10 个</span>
    <span class="dq">每周 4 小时，按「小库 → 有状态的库 → 大工程」排，每步一个可验证的产出</span>
  </a>
  <a class="duo" href="./hours.html">
    <span class="dvs">按时间挑</span>
    <span class="dn">你现在有多少时间，就读哪个</span>
    <span class="dq">按读完主体要多久排序：一杯咖啡 / 一个下午 / 一个周末 / 一个项目周期</span>
  </a>
  <a class="duo" href="./report.html">
    <span class="dvs">横向体检</span>
    <span class="dn">把 ${items.length} 个仓库摆在一起看</span>
    <span class="dq">类型分布、主体占比、依赖数量、谁被引用最多</span>
  </a>
  <a class="duo" href="./facts.html">
    <span class="dvs">数字</span>
    <span class="dn">${items.length} 个仓库的数一遍</span>
    <span class="dq">形态分布、读完要多久、装完带进几个依赖、主体多在哪</span>
  </a>
  <a class="duo" href="./method.html">
    <span class="dvs">方法</span>
    <span class="dn">五条判断怎么算出来的</span>
    <span class="dq">口径、边界、规则版本演进</span>
  </a>
  </div>
  <a class="duo" href="./report.html" style="display:none">
    <span class="dvs">横向体检</span>
    <span class="dn">把 ${items.length} 个仓库摆在一起看</span>
    <span class="dq">类型分布、主体占比、依赖数量、谁被引用最多</span>
  </a>
  <div class="cta">
    <p>想看自己的仓库？丢个地址进去，不用注册。</p>
    <a class="btn" href="../">打开码探 →</a>
  </div>
  <footer>
    <span>码探 CodeDigger · 只读的代码仓库理解工具</span>
    <a href="../">${esc(origin.replace(/^https?:\/\//, ''))}</a>
  </footer>
</div>
<script>
(function(){
  var chips=[].slice.call(document.querySelectorAll('.chip'));
  var rows=[].slice.call(document.querySelectorAll('.row'));
  var q=document.getElementById('q');
  var none=document.getElementById('none');
  var k='all',t='';
  function apply(){
    var shown=0;
    rows.forEach(function(r){
      var ok1=(k==='all'||r.getAttribute('data-shape')===k);
      var ok2=!t||(r.getAttribute('data-q')||'').indexOf(t)>=0;
      var on=ok1&&ok2;
      r.style.display=on?'':'none';
      if(on)shown++;
    });
    none.style.display=shown?'none':'block';
  }
  chips.forEach(function(c){
    c.addEventListener('click',function(){
      chips.forEach(function(x){x.classList.remove('on');});
      c.classList.add('on');
      k=c.getAttribute('data-k');
      apply();
    });
  });
  q.addEventListener('input',function(){t=q.value.trim().toLowerCase();apply();});
})();
</script>
</body>
</html>`;
}
