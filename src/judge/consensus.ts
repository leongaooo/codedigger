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
    data = await getJson(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'GitHub 请求失败';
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