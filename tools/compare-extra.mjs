// 补齐对读页：现有 20 组之外，再加 15 组真实会被拿来比的。
//
// 复用 dist/cards/compare.js —— 和流水线同一套渲染器、同一份 CSS、同一套判定口径。
// 不重跑出卡流程（47 个仓库源码索引已丢，全量重跑会把 78 张卡缩到 31 张）。
//
// 用法：node tools/compare-extra.mjs

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { renderComparePage, renderCompareIndex, coreVerdict, readableName } from '../dist/cards/compare.js';

const ROOT = new URL('..', import.meta.url).pathname;
const CARDS = join(ROOT, 'web/cards');
const CMP = join(CARDS, 'compare');
const ORIGIN = 'https://codedigger.leongao.me';

const data = JSON.parse(readFileSync(join(CARDS, 'data.json'), 'utf8'));
const byRepo = new Map(data.repos.map((r) => [r.repo, r]));

const KEYS = ['scope', 'entry', 'cost', 'life', 'risk'];

function side(r) {
  const [owner, name] = r.repo.split('/');
  return {
    owner,
    name,
    shape: r.shape,
    revision: r.revision ?? '',
    brief: {
      repoId: r.repo,
      revision: r.revision ?? '',
      headline: r.judgments?.[0]?.claim ?? '',
      about: null,
      lines: (r.judgments ?? []).map((j, i) => ({
        key: KEYS[i] ?? 'scope',
        claim: j.claim ?? '',
        detail: j.detail ?? '',
        evidence: j.evidence,
        basis: 'code',
      })),
      unknowns: [],
    },
    size: { files: r.files, lines: r.lines, modules: r.modules },
    route: r.route ?? null,
    ext: r.ext ?? null,
  };
}

// 现有 20 组（顺序即线上索引顺序），用于重建目录并保证不重排
const EXISTING = [
  ['expressjs/express', 'fastify/fastify'],
  ['lodash/lodash', 'moment/moment'],
  ['preactjs/preact', 'vuejs/core'],
  ['alpinejs/alpine', 'jquery/jquery'],
  ['pmndrs/zustand', 'mobxjs/mobx'],
  ['honojs/hono', 'expressjs/express'],
  ['rollup/rollup', 'evanw/esbuild'],
  ['solidjs/solid', 'preactjs/preact'],
  ['pmndrs/zustand', 'pmndrs/valtio'],
  ['iamkun/dayjs', 'date-fns/date-fns'],
  ['expressjs/express', 'tiangolo/fastapi'],
  ['axios/axios', 'sindresorhus/ky'],
  ['vuejs/core', 'sveltejs/svelte'],
  ['tailwindlabs/tailwindcss', 'unocss/unocss'],
  ['unjs/ofetch', 'axios/axios'],
  ['denoland/fresh', 'nuxt/nuxt'],
  ['prisma/prisma', 'drizzle-team/drizzle-orm'],
  ['facebook/react', 'preactjs/preact'],
  ['biomejs/biome', 'prettier/prettier'],
  ['nestjs/nest', 'expressjs/express'],
];

// 新增 15 组：同层可替换、真的有人纠结
const EXTRA = [
  ['axios/axios', 'sindresorhus/got'],
  ['fastify/fastify', 'honojs/hono'],
  ['facebook/react', 'vuejs/core'],
  ['facebook/react', 'solidjs/solid'],
  ['facebook/react', 'sveltejs/svelte'],
  ['vuejs/core', 'solidjs/solid'],
  ['pmndrs/zustand', 'pmndrs/jotai'],
  ['pmndrs/zustand', 'reduxjs/redux-toolkit'],
  ['pmndrs/jotai', 'pmndrs/valtio'],
  ['moment/moment', 'iamkun/dayjs'],
  ['moment/moment', 'date-fns/date-fns'],
  ['eslint/eslint', 'prettier/prettier'],
  ['eslint/eslint', 'biomejs/biome'],
  ['nuxt/nuxt', 'withastro/astro'],
  ['vercel/swr', 'TanStack/query'],
];

const slugOf = (ra, rb) => {
  const [oa, na] = ra.split('/');
  const [ob, nb] = rb.split('/');
  return `${oa}-${na}-vs-${ob}-${nb}`;
};

const made = [];
let skip = 0;
for (const [ra, rb] of [...EXISTING, ...EXTRA]) {
  const A = byRepo.get(ra), B = byRepo.get(rb);
  if (!A || !B) {
    console.log(`跳过 ${ra} vs ${rb}：卡库里没有${!A ? ' ' + ra : ''}${!B ? ' ' + rb : ''}`);
    skip++;
    continue;
  }
  const slug = slugOf(ra, rb);
  const file = join(CMP, `${slug}.html`);
  const a = side(A), b = side(B);
  writeFileSync(file, renderComparePage(a, b, ORIGIN, data.generatedAt), 'utf8');
  made.push({ slug, ra, rb, a, b });
  console.log(`⇄ ${ra} vs ${rb} → ${slug}.html`);
}

// 重建目录：现有 20 组 + 新增，顺序不动
const items = [];
for (const [ra, rb] of [...EXISTING, ...EXTRA]) {
  const A = byRepo.get(ra), B = byRepo.get(rb);
  if (!A || !B) continue;
  const slug = slugOf(ra, rb);
  if (!existsSync(join(CMP, `${slug}.html`))) continue;
  const a = side(A), b = side(B);
  items.push({
    slug,
    a: readableName(a),
    b: readableName(b),
    verdict: coreVerdict(a, b),
  });
}
writeFileSync(join(CMP, 'index.html'), renderCompareIndex(items, ORIGIN, data.generatedAt), 'utf8');
console.log(`\n写出 ${made.length} 页，跳过 ${skip} 组；目录共 ${items.length} 组`);
