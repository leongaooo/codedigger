/**
 * 外部共识：别人怎么评价这个仓库。
 *
 * 这里只搬 GitHub 的公开数字，不自造评分。
 * 理由很直接——star 是几万人投出来的，我们给一个 0–100 分，
 * 用户凭什么信？能做的是把"共识"和"代码事实"并排放，
 * 两边不一致的时候，那个落差才是判断依据。
 */
import { execFileSync } from 'node:child_process';
import { get as httpsGet } from 'node:https';
import { collectPublishing, type PublishingFacts } from './registry.js';

export interface ConsensusFacts {
  /** false 表示拿不到外部数据，整段结论都不能下 */
  available: boolean;
  reason: string | null;
  repo: string | null;
  stars: number | null;
  forks: number | null;
  watchers: number | null;
  openIssues: number | null;
  archived: boolean | null;
  license: string | null;
  createdAt: string | null;
  ageDays: number | null;
  pushedAt: string | null;
  pushedDays: number | null;
  /** 数据抓取时间，避免把三个月前的 star 当今天的 */
  fetchedAt: string;
  /** 发布节奏（npm / Go / crates / PyPI 的公开数据）：GitHub 不可用时的第二证据源 */
  publishing?: PublishingFacts | null;
}

const cache = new Map<string, { at: number; value: ConsensusFacts }>();
// 一次批量重算 68 个仓库，匿名额度几分钟就烧完。第一张卡撞到限流后，
// 剩下 67 次 API 请求全是白跑，直接转抓页面，省下的是整轮的等待时间。
let apiBlockedUntil = 0;
const TTL = 24 * 3600 * 1000;

/** 从 origin 里解析 owner/name，兼容 ssh 与 https 两种写法 */
function parseRemote(root: string): string | null {
  let url: string;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
  const m = /github\.com[:/]+([^/]+)\/([^/\s]+?)(?:\.git)?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

function getJson(path: string, timeoutMs = 8000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(
      {
        hostname: 'api.github.com',
        path,
        headers: {
          'user-agent': 'codedigger/0.1',
          accept: 'application/vnd.github+json',
          // 有 token 就用：未认证每小时 60 次，18 个仓库批量重算两次就见底了
          ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
        },
        timeout: timeoutMs,
      },
      (res: import('node:http').IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const code = res.statusCode ?? 0;
          if (code === 403 || code === 429) return reject(new Error('GitHub API 限流'));
          if (code === 404) return reject(new Error('仓库不是公开仓库或已改名'));
          if (code < 200 || code >= 300) return reject(new Error(`GitHub 返回 ${code}`));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
          } catch {
            reject(new Error('GitHub 返回内容无法解析'));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('GitHub 请求超时'));
    });
    req.on('error', reject);
  });
}

function getText(host: string, path: string, timeoutMs = 20000, depth = 0): Promise<string | null> {
  return new Promise((resolve) => {
    const req = httpsGet(
      {
        hostname: host,
        path,
        headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'en' },
        timeout: timeoutMs,
      },
      (res: import('node:http').IncomingMessage) => {
        const code = res.statusCode ?? 0;
        // node 的 https.get 不跟重定向，而 prisma/prisma 这种仓库页会 301（改名/统一域名），
        // 不跟就永远拿不到页面。最多跟三跳。
        const loc = res.headers.location;
        if (code >= 300 && code < 400 && loc && depth < 3) {
          res.resume();
          try {
            const u = new URL(loc, `https://${host}${path}`);
            resolve(getText(u.hostname, u.pathname + u.search, timeoutMs, depth + 1));
          } catch {
            resolve(null);
          }
          return;
        }
        if (code < 200 || code >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on('data', (c: Buffer) => {
          bytes += c.length;
          if (bytes > 4 * 1024 * 1024) {
            req.destroy();
            resolve(null);
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

/**
 * API 限流时的兜底：GitHub 仓库页里内嵌了一份 sideBar 数据，
 * star / fork / watcher / 归档状态 / 创建时间都在，promoted 页面不需要 token。
 * 最新一次提交时间取 commits.atom（一个几十 KB 的 feed）。
 * 这两条都不吃 API 额度，是匿名 60 次/小时被打光后唯一还能说"它还在维护"的证据。
 */
async function scrapeRepo(repo: string): Promise<Omit<ConsensusFacts, 'publishing'> | null> {
  const html = await getText('github.com', `/${repo}`);
  if (!html) return null;
  const num = (key: string): number | null => {
    const m = new RegExp(`"${key}":(\\d+)`).exec(html);
    return m ? Number(m[1]) : null;
  };
  const stars = num('stargazerCount');
  // 抠不到数字就当这条路走不通，不要把 0 写进卡片
  if (stars === null) return null;
  const created = /"createdAt":"([^"]+)"/.exec(html)?.[1] ?? null;
  const lic = /"license":\{"spdxId":"([^"]+)"/.exec(html)?.[1] ?? null;
  const atom = await getText('github.com', `/${repo}/commits.atom`, 15000);
  const pushed = atom ? /<updated>([^<]+)<\/updated>/.exec(atom)?.[1] ?? null : null;
  const now = Date.now();
  const days = (iso: string | null): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 86400000)) : null;
  };
  return {
    available: true,
    reason: null,
    repo,
    stars,
    forks: num('forksCount'),
    watchers: num('watcherCount'),
    openIssues: null,
    archived: /"isArchived":true/.test(html),
    license: lic,
    createdAt: created,
    ageDays: days(created),
    pushedAt: pushed,
    pushedDays: days(pushed),
    fetchedAt: new Date().toISOString(),
  };
}

const empty = (repo: string | null, reason: string): ConsensusFacts => ({
  available: false,
  reason,
  repo,
  stars: null,
  forks: null,
  watchers: null,
  openIssues: null,
  archived: null,
  license: null,
  createdAt: null,
  ageDays: null,
  pushedAt: null,
  pushedDays: null,
  fetchedAt: new Date().toISOString(),
});

/**
 * knownRepo：调用方已知的 owner/name。
 * 国内仓库常从镜像站 clone，origin 指向 gitcode 之类而不是 github，
 * 这时靠 remote 解析会直接拿不到数据，必须允许调用方直接告诉我们要查谁。
 */
export async function collectConsensus(root: string, knownRepo?: string): Promise<ConsensusFacts> {
  // 发布节奏跟 GitHub 无关，先拿：GitHub 被限流时它是唯一能回答"还在维护吗"的证据
  // 仓库名当提示：monorepo 根没有 package.json 时，靠它去 packages/ 下找同名子包
  const hint = knownRepo ? knownRepo.split('/')[1] : null;
  const publishing = await collectPublishing(root, hint);
  const repo = knownRepo && /^[\w.-]+\/[\w.-]+$/.test(knownRepo) ? knownRepo : parseRemote(root);
  if (!repo) return { ...empty(null, '没有 GitHub 远程地址，拿不到外部数据'), publishing };

  const hit = cache.get(repo);
  if (hit && Date.now() - hit.at < TTL) return hit.value;

  const [owner, name] = repo.split('/');
  let data: Record<string, unknown>;
  try {
    if (Date.now() < apiBlockedUntil) throw new Error('GitHub API 限流');
    data = await getJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
  } catch (e) {
    if (e instanceof Error && e.message.includes('限流')) apiBlockedUntil = Date.now() + 10 * 60 * 1000;
    const msg = e instanceof Error ? e.message : 'GitHub 请求失败';
    // API 打不通（多半是匿名 60 次/小时用完了）就改抓仓库页：star 与最新提交时间那里都有。
    // 这条路不吃额度，也不会因为一次批量重算就把整批卡片写成"活跃度无法核实"。
    const scraped = await scrapeRepo(repo);
    if (scraped) {
      const value: ConsensusFacts = { ...scraped, publishing };
      cache.set(repo, { at: Date.now(), value });
      return value;
    }
    // 失败不缓存，网络恢复后下次能重试
    return { ...empty(repo, msg), publishing };
  }

  const n = (k: string): number | null => {
    const v = data[k];
    return typeof v === 'number' ? v : null;
  };
  const at = (k: string): string | null => (typeof data[k] === 'string' ? (data[k] as string) : null);
  const now = Date.now();
  const days = (iso: string | null): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 86400000)) : null;
  };
  const created = at('created_at');
  const pushed = at('pushed_at');
  const lic = data.license as Record<string, unknown> | null | undefined;

  const value: ConsensusFacts = {
    available: true,
    reason: null,
    repo,
    stars: n('stargazers_count'),
    forks: n('forks_count'),
    watchers: n('subscribers_count'),
    openIssues: n('open_issues_count'),
    archived: data.archived === true,
    license: lic && typeof lic.spdx_id === 'string' ? lic.spdx_id : null,
    createdAt: created,
    ageDays: days(created),
    pushedAt: pushed,
    pushedDays: days(pushed),
    fetchedAt: new Date().toISOString(),
    publishing,
  };
  cache.set(repo, { at: Date.now(), value });
  return value;
}