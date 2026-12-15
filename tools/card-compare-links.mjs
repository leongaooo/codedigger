// 给卡页补"并排读"入口：新增的对读组合不在流水线 --pairs 里，
// 重跑出卡不会自动挂上，所以单独补一次（幂等，已存在就跳过）。
//
// 用法：node tools/card-compare-links.mjs

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const CARDS = join(ROOT, 'web/cards');

const PAIRS = [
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

const DISPLAY = {
  'vuejs/core': 'Vue',
  'facebook/react': 'React',
  'reduxjs/redux-toolkit': 'Redux Toolkit',
  'TanStack/query': 'TanStack Query',
  'date-fns/date-fns': 'date-fns',
  'pmndrs/zustand': 'zustand',
  'pmndrs/jotai': 'jotai',
  'pmndrs/valtio': 'valtio',
  'honojs/hono': 'hono',
  'fastify/fastify': 'Fastify',
  'sindresorhus/got': 'got',
  'axios/axios': 'axios',
  'moment/moment': 'Moment',
  'iamkun/dayjs': 'Day.js',
  'eslint/eslint': 'ESLint',
  'prettier/prettier': 'Prettier',
  'biomejs/biome': 'Biome',
  'nuxt/nuxt': 'Nuxt',
  'withastro/astro': 'Astro',
  'vercel/swr': 'SWR',
  'solidjs/solid': 'Solid',
  'sveltejs/svelte': 'Svelte',
};

const nm = (repo) => DISPLAY[repo] || repo.split('/')[1];
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const byRepo = new Map();
for (const [ra, rb] of PAIRS) {
  const slug = ra.replace('/', '-') + '-vs-' + rb.replace('/', '-');
  for (const [me, other] of [[ra, rb], [rb, ra]]) {
    byRepo.set(me, [...(byRepo.get(me) ?? []), { slug, other }]);
  }
}

let touched = 0, added = 0, missing = 0;
for (const [repo, links] of byRepo) {
  const file = join(CARDS, repo.replace('/', '-') + '.html');
  if (!existsSync(file)) {
    console.log(`没有卡页：${repo}`);
    missing++;
    continue;
  }
  let html = readFileSync(file, 'utf8');
  const fresh = links.filter((l) => !html.includes(`./compare/${l.slug}.html`));
  if (!fresh.length) continue;

  const anchors = fresh
    .map(
      (l) => `<a class="nx" href="./compare/${esc(l.slug)}.html">
      <span class="nxh">和 ${esc(nm(l.other))} 并排</span>
      <span class="nxm">对读 →</span>
    </a>`,
    )
    .join('');

  const m = html.match(/<div class="nexts">[\s\S]*?<\/div>/);
  if (!m) {
    console.log(`没有并排读区块，跳过：${repo}`);
    continue;
  }
  const block = m[0];
  const patched = block.replace(/<\/div>$/, `${anchors}\n  </div>`);
  html = html.replace(block, patched);
  writeFileSync(file, html, 'utf8');
  touched++;
  added += fresh.length;
  console.log(`+ ${repo} 补 ${fresh.length} 条`);
}

console.log(`\n改了 ${touched} 张卡、补 ${added} 条入口；缺卡 ${missing} 个`);
