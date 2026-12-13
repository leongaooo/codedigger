/**
 * 发布节奏：这个库上一次发版是什么时候。
 *
 * 为什么需要它：判定卡第 4 条问「它明年还活着吗」。服务端的仓库是从镜像 clone 的，
 * 没有 .git，git log 全空；GitHub API 匿名每小时 60 次，30 个仓库重算两轮就见底。
 * 结果 30 张卡里 29 张写「不可评估」——这条判断等于没有。
 *
 * 但"还在发版吗"其实不需要 git：包管理器那边的发布时间就是最硬的证据，
 * 而且比最后一次 commit 更贴近使用者的体感（commit 可以是改 README）。
 * npm / Go module proxy / crates.io / PyPI 都提供公开 JSON，不耗 GitHub 额度。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { get as httpsGet } from 'node:https';

export interface PublishingFacts {
  ecosystem: 'npm' | 'go' | 'crates' | 'pypi' | 'jsr';
  name: string;
  latest: string | null;
  publishedAt: string | null;
  /** 距今天数；拿不到时间是 null */
  publishedDays: number | null;
  /** 这个仓库里有几个包（monorepo 只取主体那个） */
  url: string;
}

const cache = new Map<string, { at: number; value: PublishingFacts | null }>();
const TTL = 12 * 3600 * 1000;

function read(root: string, file: string): string | null {
  try {
    return readFileSync(join(root, file), 'utf8');
  } catch {
    return null;
  }
}

function getJson(hostname: string, path: string, timeoutMs = 9000): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Record<string, unknown> | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const req = httpsGet(
      { hostname, path, headers: { 'user-agent': 'codedigger/0.1', accept: 'application/json' } },
      (res) => {
        if ((res.statusCode ?? 0) >= 400) {
          res.resume();
          finish(null);
          return;
        }
        let body = '';
        let bytes = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          bytes += chunk.length;
          // npm 的整包文档能到几十 MB（vite 38MB、tailwindcss 11MB），
          // 但里面大部分是历史版本的 tarball 元数据，我们只要 latest 和时间
          if (bytes > 8 * 1024 * 1024) {
            req.destroy();
            finish(null);
            return;
          }
          body += chunk;
        });
        res.on('end', () => {
          try {
            finish(JSON.parse(body) as Record<string, unknown>);
          } catch {
            finish(null);
          }
        });
      },
    );
    req.on('error', () => finish(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
  });
}

/** 同 getJson，但返回原始文本：npm 的整包文档会到几十 MB，解析成对象没必要 */
function getText(hostname: string, path: string, timeoutMs = 20000): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const req = httpsGet(
      { hostname, path, headers: { 'user-agent': 'codedigger/0.1', accept: 'application/json' } },
      (res) => {
        if ((res.statusCode ?? 0) >= 400) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: string[] = [];
        let bytes = 0;
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          bytes += chunk.length;
          if (bytes > 48 * 1024 * 1024) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => finish(chunks.join('')));
      },
    );
    req.on('error', () => finish(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
  });
}

function daysAgo(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 86400000)) : null;
}

/** npm：取 dist-tags.latest 对应版本的发布时间 */
/** monorepo 的分组目录：packages / packages-engine / packages-presets / apps ...
 *  原先只认 packages|libs|modules|apps 四个字面名，unocss 那种 packages-engine / packages-presets
 *  整个仓库都扫不到（根 package.json 还是 private），第 4 条直接空着。 */
function groupDirs(root: string): string[] {
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  return entries
    .filter((e) => /^(packages?|pkgs?|libs?|modules?|apps?)([-_].*)?$/i.test(e))
    .map((e) => join(root, e))
    .filter((p) => {
      try {
        return readdirSync(p).length > 0;
      } catch {
        return false;
      }
    })
    .sort();
}

function readAbs(p: string): string | null {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

function findPackageJson(root: string, hint: string | null): string | null {
  const direct = read(root, 'package.json');
  if (direct) return direct;
  if (!hint) return null;
  const key = hint.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const group of groupDirs(root)) {
    let entries: string[];
    try {
      entries = readdirSync(group);
    } catch {
      continue;
    }
    // 先找名字完全对得上的，再找被包含的（zod → packages/zod；vite → packages/vite）
    const scored = entries
      .map((dir) => {
        const n = dir.toLowerCase().replace(/[^a-z0-9]/g, '');
        const score = n === key ? 3 : n.includes(key) || key.includes(n) ? 2 : 0;
        return { dir, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    for (const { dir } of scored) {
      const raw = readAbs(join(group, dir, 'package.json'));
      if (raw) return raw;
    }
  }
  return null;
}

async function npm(root: string, hint: string | null): Promise<PublishingFacts | null> {
  // 候选包：根目录的，加上 monorepo 里的子包
  const cands: { name: string; private: boolean; score: number }[] = [];
  const push = (raw: string | null) => {
    if (!raw) return;
    try {
      const pkg = JSON.parse(raw) as { name?: string; private?: boolean };
      if (!pkg.name || !/^(@[\w.-]+\/)?[\w.-]+$/.test(pkg.name)) return;
      const bare = pkg.name.replace(/^@[\w.-]+\//, '');
      const key = (hint ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const n = bare.toLowerCase().replace(/[^a-z0-9]/g, '');
      let score = 0;
      if (key && n === key) score += 6;
      else if (key && (n.includes(key) || key.includes(n))) score += 4;
      // 无 scope 的包才是仓库的主包（vue 而不是 @vue/runtime-core）。
      // 但私有壳不算：biome 根 package.json 叫 biome（private），npm 上同名的是一个
      // 0.3.3 的无关小包，真身是 @biomejs/biome。给私有壳加这 3 分就会查到别人的包。
      if (!pkg.name.startsWith('@') && pkg.private !== true) score += 3;
      // private 只是减分而不是排除：zustand 的根 package.json 标着 private，
      // 但 "zustand" 在 npm 上是公开包，直接跳过会把真包扔掉
      if (pkg.private === true) score -= 2;
      cands.push({ name: pkg.name, private: pkg.private === true, score });
    } catch {
      /* 坏 JSON 直接跳过 */
    }
  };
  push(read(root, 'package.json'));
  // 子包不一定在 packages/ 里：drizzle-orm 的子包直接平铺在仓库根
  // （drizzle-orm/、drizzle-kit/、drizzle-zod/），只看分组目录会漏掉它们，
  // 结果拿私有的根壳去 npm 查，卡上就成了"活跃度无法核实"。
  try {
    for (const entry of readdirSync(root)) {
      push(readAbs(join(root, entry, 'package.json')));
    }
  } catch {
    /* 读不到根就只靠根 package.json */
  }
  // 分组目录下还要再下探一层：prisma 是 packages/3-extensions/sql-orm-client/，
  // biome 是 packages/@biomejs/biome/，只扫 packages/<name>/ 会一个包都拿不到，
  // 最后拿「私有的根壳」去 npm 查，卡上就成了「活跃度无法核实」。
  const deep = (base: string, level: number) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(base);
    } catch {
      return;
    }
    for (const dir of entries) {
      const sub = join(base, dir);
      const man = readAbs(join(sub, 'package.json'));
      if (man) push(man);
      else if (level > 0) deep(sub, level - 1);
    }
  };
  for (const group of groupDirs(root)) deep(group, 1);
  // 私有的跳过；分数高的优先，同分取名字短的（vue 优于 vue-router）
  const pick = cands.sort((a, b) => b.score - a.score || a.name.length - b.name.length)[0];
  if (!pick) return null;
  // 一个候选都不沾边就别查了：prisma 重构后仓库里全是 @repo/* 内部包，
  // 0 分候选拿去 npm 查，只会碰到别人的同名包（biome → 一个 0.3.3 的环境变量小工具）
  if (pick.score <= 0) return null;
  const pkg = { name: pick.name };
  // 先打 /latest：几百字节，返回的就是 dist-tags.latest 那份 manifest。
  // 以前直接拉整包文档，pnpm 这种包几百 MB 的量级读不完就退回搜索接口，
  // 搜索索引一旧，卡上就成了「最新版本 3.3.1，两年以上没发版」（真身 12.x）。
  const man = await getText('registry.npmmirror.com', `/${pkg.name.replace('/', '%2f')}/latest`, 15000);
  // 先按 JSON 取顶层 version：axios 的 package.json 里有 scripts.version = "npm run build && git add package.json"，
  // 纯正则谁先出现就抓谁，卡上就成了「最新版本 npm run build && git add package.json」。
  // 0.0.0 是 monorepo 里没发版的占位，不是真版本，当没有处理。
  let quick: string | null = null;
  if (man) {
    try {
      const j = JSON.parse(man) as { version?: unknown };
      if (typeof j.version === 'string') quick = j.version;
    } catch {
      quick = /"version"\s*:\s*"([^"]+)"/.exec(man)?.[1] ?? null;
    }
  }
  if (quick && !/^\d+\.\d+\.\d+/.test(quick)) quick = null;
  if (quick === '0.0.0') quick = null;
  const raw2 = quick ? null : await getText('registry.npmmirror.com', `/${pkg.name.replace('/', '%2f')}`, 20000);
  if (process.env.DBG_PUB) console.error('[pub]', root, 'pick=', pick.name, 'cands=', cands.length, 'quick=', quick, 'raw2=', raw2 ? raw2.length : 0);
  // drizzle-orm 的全量文档 64MB，超过读取上限直接放弃，卡上就成了"活跃度无法核实"——
  // 明明它一周发三个版本。搜索接口返回的是几百字节的小 JSON，带最新版本和发布时间，
  // 拿它兜底比把上限抬到 64MB 诚实（也不用为了一个字段下载 60MB）。
  if (quick) {
    // 版本号有了；发布时间再试着从整包文档里抠（抠不到就只报版本，不编天数）
    let publishedAt: string | null = null;
    const doc = await getText('registry.npmmirror.com', `/${pkg.name.replace('/', '%2f')}`, 20000);
    if (doc) {
      // time 是 {"created":..,"modified":..,"12.29.0":"2026-.."}；版本号做键、值是 ISO 时间的那处才是
      const t = new RegExp(`"${quick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"(\\d{4}-\\d{2}-\\d{2}T[^"]+)"`).exec(doc);
      if (t) publishedAt = new Date(t[1]).toISOString();
    }
    return {
      ecosystem: 'npm',
      name: pkg.name,
      latest: quick,
      publishedAt,
      publishedDays: daysAgo(publishedAt),
      url: `https://www.npmjs.com/package/${pkg.name}`,
    };
  }
  if (!raw2) {
    const s = await getText(
      'registry.npmmirror.com',
      `/-/v1/search?text=${encodeURIComponent(pkg.name)}&size=10`,
      15000,
    );
    if (!s) return null;
    try {
      const parsed = JSON.parse(s) as { objects?: { package?: { name?: string; version?: string; date?: string } }[] };
      const hit = (parsed.objects ?? [])
        .map((o) => o.package)
        .find((x) => x?.name === pkg.name);
      if (!hit?.version) return null;
      const publishedAt = hit.date ? new Date(hit.date).toISOString() : null;
      return {
        ecosystem: 'npm',
        name: pkg.name,
        latest: hit.version,
        publishedAt,
        publishedDays: daysAgo(publishedAt),
        url: `https://www.npmjs.com/package/${pkg.name}`,
      };
    } catch {
      return null;
    }
  }
  // 大文档不整体 parse：只抠 dist-tags.latest 和该版本的 time
  let latest: string | null = null;
  const tagHit = /"dist-tags"\s*:\s*\{[^}]*?"latest"\s*:\s*"([^"]+)"/.exec(raw2);
  if (tagHit) latest = tagHit[1];
  let publishedAt: string | null = null;
  if (latest) {
    const esc = latest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const t = new RegExp(`"${esc}"\\s*:\\s*"(\\d{4}-[^"]+Z)"`).exec(raw2);
    if (t) publishedAt = t[1];
  }
  // 0.0.0 是 monorepo 根壳没发版的占位：headlessui 的根 package.json 叫 headlessui，
  // npm 上同名包就是 0.0.0，真包在 @headlessui/react。宁可这条留空（卡上写"活跃度无法核实"），
  // 也不能把 0.0.0 和 2283 天当成它的发版节奏写进开放数据。
  if (!latest || latest === '0.0.0' || !/^\d+\.\d+\.\d+/.test(latest)) return null;
  return {
    ecosystem: 'npm',
    name: pkg.name,
    latest,
    publishedAt,
    publishedDays: daysAgo(publishedAt),
    url: `https://www.npmjs.com/package/${pkg.name}`,
  };
}

/** Go：module proxy 的 @latest 带 Time（RFC3339） */
async function go(root: string, _hint: string | null): Promise<PublishingFacts | null> {
  const raw = read(root, 'go.mod');
  if (!raw) return null;
  const m = /^module\s+(\S+)/m.exec(raw);
  if (!m) return null;
  const mod = m[1];
  // Go module proxy 要求大写字母转成 !小写（github.com/Owner/Repo → github.com/!owner/!repo）
  const escaped = mod.replace(/[A-Z]/g, (c) => '!' + c.toLowerCase());
  // proxy.golang.org 在大陆连不上（实测超时 000），先走七牛的 goproxy.cn，再退回官方
  let doc = await getJson('goproxy.cn', `/${escaped}/@latest`);
  if (!doc) doc = await getJson('proxy.golang.org', `/${escaped}/@latest`);
  if (!doc) return null;
  const latest = typeof doc['Version'] === 'string' ? (doc['Version'] as string) : null;
  const publishedAt = typeof doc['Time'] === 'string' ? (doc['Time'] as string) : null;
  return { ecosystem: 'go', name: mod, latest, publishedAt, publishedDays: daysAgo(publishedAt), url: `https://pkg.go.dev/${mod}` };
}

/** Rust：crates.io 的最新稳定版时间 */
async function crates(root: string, _hint: string | null): Promise<PublishingFacts | null> {
  const raw = read(root, 'Cargo.toml');
  if (!raw) return null;
  const m = /^\s*name\s*=\s*"([^"]+)"/m.exec(raw);
  if (!m) return null;
  const name = m[1];
  const doc = await getJson('crates.io', `/api/v1/crates/${name}`);
  if (!doc) return null;
  const versions = (doc['versions'] ?? []) as Array<Record<string, unknown>>;
  const newest = versions.find((v) => typeof v['created_at'] === 'string') ?? null;
  const publishedAt = newest ? (newest['created_at'] as string) : null;
  const latest = newest && typeof newest['num'] === 'string' ? (newest['num'] as string) : null;
  return { ecosystem: 'crates', name, latest, publishedAt, publishedDays: daysAgo(publishedAt), url: `https://crates.io/crates/${name}` };
}

/** Python：PyPI 的 releases 里挑最新的上传时间 */
async function pypi(root: string, _hint: string | null): Promise<PublishingFacts | null> {
  const pyproject = read(root, 'pyproject.toml');
  const setup = read(root, 'setup.py');
  if (!pyproject && !setup) return null;
  let name: string | null = null;
  const m = pyproject ? /^\s*name\s*=\s*"([^"]+)"/m.exec(pyproject) : null;
  if (m) name = m[1];
  if (!name && setup) {
    const s = /name\s*=\s*["']([^"']+)["']/.exec(setup);
    if (s) name = s[1];
  }
  if (!name) return null;
  const doc = await getJson('pypi.org', `/pypi/${name}/json`);
  if (!doc) return null;
  const info = (doc['info'] ?? {}) as Record<string, unknown>;
  const urls = (doc['urls'] ?? []) as Array<Record<string, unknown>>;
  const publishedAt = urls.length && typeof urls[0]['upload_time_iso_8601'] === 'string'
    ? (urls[0]['upload_time_iso_8601'] as string)
    : null;
  const latest = typeof info['version'] === 'string' ? (info['version'] as string) : null;
  return { ecosystem: 'pypi', name, latest, publishedAt, publishedDays: daysAgo(publishedAt), url: `https://pypi.org/project/${name}/` };
}

/**
 * 顺序有讲究：monorepo 根目录常常没有 package.json（zod 的根只有 pnpm 配置），
 * 这时 go/crates/pypi 也不会命中，返回 null——不要为了"有数据"随便找一个子包冒充。
 */
/** JSR（Deno 的包仓库）：deno.json 里的 name 就是包名，meta.json 带每个版本的 createdAt。
 *  denoland/fresh 这类仓库根目录没有 package.json，npm 那条路整条走不通。 */
async function jsr(root: string, hint: string | null): Promise<PublishingFacts | null> {
  const cands: { name: string; score: number }[] = [];
  const push = (raw: string | null) => {
    if (!raw) return;
    try {
      const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as { name?: string };
      const name = cfg.name;
      if (!name || !/^@[\w.-]+\/[\w.-]+$/.test(name)) return;
      const bare = name.replace(/^@[\w.-]+\//, '');
      const key = (hint ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const n = bare.toLowerCase().replace(/[^a-z0-9]/g, '');
      let score = 0;
      if (key && n === key) score += 6;
      else if (key && (n.includes(key) || key.includes(n))) score += 4;
      cands.push({ name, score });
    } catch {
      /* 带注释或坏 JSON 的配置直接跳过 */
    }
  };
  push(read(root, 'deno.json'));
  push(read(root, 'jsr.json'));
  for (const group of groupDirs(root)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(group);
    } catch {
      continue;
    }
    for (const dir of entries) {
      push(readAbs(join(group, dir, 'deno.json')));
      push(readAbs(join(group, dir, 'jsr.json')));
    }
  }
  const pick = cands.sort((a, b) => b.score - a.score || a.name.length - b.name.length)[0];
  if (!pick) return null;
  const doc = await getJson('jsr.io', `/${pick.name}/meta.json`, 12000);
  if (!doc) return null;
  const latest = typeof doc['latest'] === 'string' ? (doc['latest'] as string) : null;
  const versions = doc['versions'] as Record<string, { createdAt?: string }> | undefined;
  const publishedAt = latest && versions && versions[latest] ? versions[latest].createdAt ?? null : null;
  return {
    ecosystem: 'jsr',
    name: pick.name,
    latest,
    publishedAt,
    publishedDays: daysAgo(publishedAt),
    url: `https://jsr.io/${pick.name}`,
  };
}

export async function collectPublishing(root: string, pkgHint: string | null = null): Promise<PublishingFacts | null> {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < TTL) return hit.value;

  let value: PublishingFacts | null = null;
  for (const probe of [npm, go, crates, pypi, jsr]) {
    try {
      value = await probe(root, pkgHint);
    } catch {
      value = null;
    }
    if (value) break;
  }
  cache.set(root, { at: Date.now(), value });
  return value;
}