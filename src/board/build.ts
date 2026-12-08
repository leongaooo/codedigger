/**
 * 垂直榜：把一批仓库的外部指标汇总成一张可刷新的榜。
 *
 * 设计约束（来自本人定调）：
 * 1. 不自造评分。分组和排序只依赖 GitHub 上已经成立的事实：star、提交、贡献者、最近推送。
 * 2. 页面不写死数据。每次请求都读服务端缓存，缓存过期就重新抓。
 * 3. 抓取频率要可控。无 token 的 GitHub API 每小时只有 60 次，
 *    一个 15 仓的榜单要 45 次，所以必须按天缓存，不能每次打开页面都抓。
 */
import { get as httpsGet } from 'node:https';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync as fsExists } from 'node:fs';
import { collectConsensus } from '../judge/consensus.js';
import { readHealth } from '../judge/facts.js';
import { readSnapshots, starGrowth } from '../judge/snapshots.js';

export interface PoolRepo {
  repo: string;
  name: string;
  label: string;
  desc: string;
  /** 用途标签，用来筛选，例如 滚动 / 手势 / 转场 */
  tags?: string[];
  /** 一行安装命令，给人直接抄 */
  install?: string;
  /** 什么时候该用它，一句话 */
  hook?: string;
}

export interface BoardPool {
  tag: string;
  kicker: string;
  title: string;
  note: string;
  repos: PoolRepo[];
}

export interface BoardEntry {
  repo: string;
  name: string;
  label: string;
  desc: string;
  stars: number | null;
  forks: number | null;
  contributors: number | null;
  commits90d: number | null;
  pushedDays: number | null;
  archived: boolean | null;
  /** 近 N 天 star 增量；快照不够时为 null */
  growth: number | null;
  growthDays: number | null;
  group: 'live' | 'steady' | 'quiet' | 'stopped' | 'unknown';
  /** 本地已索引时附上，没有就是 null */
  coreFile: string | null;
  coreLines: number | null;
  shape: string | null;
  tags: string[];
  install: string | null;
  hook: string | null;
}

export interface Board {
  tag: string;
  kicker: string;
  title: string;
  note: string;
  refreshedAt: string;
  total: number;
  groups: { key: string; entries: BoardEntry[] }[];
}

// 无 token 时每小时只有 60 次额度，一个 15 仓的榜单要 45 次，抓两次就空了。
// 有 GITHUB_TOKEN 就带上，没有也能跑，只是刷新要更省着用。
const HEADERS: Record<string, string> = {
  'user-agent': 'codedigger/0.1',
  accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

/** 只要响应头：GitHub 用 Link 里的 last 页码告诉我们总数，省掉真正的分页请求 */
function ghHead(path: string): Promise<Record<string, string | string[] | undefined>> {
  return new Promise((resolve, reject) => {
    const req = httpsGet({ hostname: 'api.github.com', path, headers: HEADERS }, (res) => {
      res.resume();
      const code = res.statusCode ?? 500;
      if (code >= 400) {
        reject(new Error(`HTTP ${code}`));
        return;
      }
      resolve(res.headers);
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('请求超时')));
  });
}

function lastPage(h: Record<string, string | string[] | undefined>): number {
  const link = h.link;
  const raw = Array.isArray(link) ? link.join(',') : link;
  if (!raw) return 1;
  const m = /[?&]page=(\d+)>\s*;\s*rel="last"/.exec(raw);
  return m ? Number(m[1]) : 1;
}

async function countOf(repo: string, suffix: string): Promise<number | null> {
  try {
    const [owner, name] = repo.split('/');
    const h = await ghHead(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${suffix}`);
    return lastPage(h);
  } catch {
    return null;
  }
}

/** 90 天提交量：先按天窗口查一次，再用 Link 的 last 页数得到总数 */
async function commits90d(repo: string): Promise<number | null> {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  return countOf(repo, `/commits?per_page=1&since=${encodeURIComponent(since)}`);
}

function groupOf(e: BoardEntry): BoardEntry['group'] {
  const c = e.commits90d;
  // 先看多久没动了，这是最硬的判据
  if (e.pushedDays != null && e.pushedDays > 365) return 'stopped';
  if (c == null) return 'unknown';
  if (c >= 50) return 'live';
  if (c > 0) return 'steady';
  return e.pushedDays != null && e.pushedDays > 365 ? 'stopped' : 'quiet';
}

export function readPool(poolDir: string, tag: string): BoardPool {
  const p = join(poolDir, `${tag}.json`);
  if (!existsSync(p)) throw new Error(`没有这个榜：${tag}`);
  return JSON.parse(readFileSync(p, 'utf8')) as BoardPool;
}

/**
 * 生成榜单。indexed 是本地已索引仓库的映射：仓库 id → 核心文件信息。
 * 没索引的仓库照样能上榜，只是没有"先读哪一段"这条。
 */

/**
 * 组装"已拆过的仓库"映射：本地目录（算健康度）+ 已跑出的判定卡（提供先读文件）。
 * CLI 与服务器共用，避免线上榜单丢掉"先读哪一段"这一列。
 */
export function loadIndexed(
  poolDir: string,
  tag: string,
  opts: { judgeDir?: string; localRoot?: string } = {},
): Map<string, { coreFile: string | null; coreLines: number | null; shape: string | null; localPath?: string }> {
  const indexed = new Map<string, { coreFile: string | null; coreLines: number | null; shape: string | null; localPath?: string }>();
  const pool = readPool(poolDir, tag);
  const byName = new Map(pool.repos.map((r) => [r.name, r.repo]));

  if (opts.localRoot) {
    for (const [name, repo] of byName) {
      const p = join(resolve(opts.localRoot), name);
      if (existsSync(p)) indexed.set(repo, { coreFile: null, coreLines: null, shape: null, localPath: p });
    }
  }

  if (opts.judgeDir && existsSync(resolve(opts.judgeDir))) {
    for (const f of readdirSync(resolve(opts.judgeDir)).filter((x) => x.endsWith('.json'))) {
      try {
        const facts = JSON.parse(readFileSync(join(resolve(opts.judgeDir), f), 'utf8')) as {
          root?: string;
          repoId?: string;
          shape?: string;
          files?: { key?: { path: string; lines: number; inDegree?: number }[] };
        };
        const name = facts.repoId ?? (facts.root ? basename(facts.root) : '');
        const repo = byName.get(name);
        if (!repo) continue;
        // 引用数不到 3 的不算地基，跟判定卡口径一致
        const k = facts.files?.key?.find((x) => (x.inDegree ?? 0) >= 3) ?? undefined;
        const cur = indexed.get(repo) ?? { coreFile: null, coreLines: null, shape: null };
        indexed.set(repo, {
          ...cur,
          shape: facts.shape ?? cur.shape,
          coreFile: k && k.path ? k.path : cur.coreFile,
          coreLines: k ? k.lines : cur.coreLines,
        });
      } catch { /* 坏文件跳过 */ }
    }
  }
  return indexed;
}

export async function buildBoard(
  poolDir: string,
  tag: string,
  snapshotDir: string,
  indexed: Map<string, { coreFile: string | null; coreLines: number | null; shape: string | null; localPath?: string }>,
  /** 上一次的结果。抓取失败时沿用旧值，别把榜单打成一片"数据不全" */
  prev?: Board | null,
): Promise<Board> {
  const pool = readPool(poolDir, tag);
  const entries: BoardEntry[] = [];
  const prevMap = new Map<string, BoardEntry>();
  if (prev) for (const g of prev.groups) for (const e of g.entries) prevMap.set(e.repo, e);

  for (const r of pool.repos) {
    const c = await collectConsensus(process.cwd(), r.repo);
    const snaps = c.repo ? readSnapshots(snapshotDir, c.repo) : [];
    // star 有三级来源：GitHub 接口 → 每日快照 → 上次结果。
    // 快照就是为这一刻存的，接口挂了榜单也不该整片空白。
    const lastSnap = snaps.length ? snaps[snaps.length - 1] : null;
    const g = starGrowth(snaps, (c.pushedDays ?? 999) <= 90);
    const idx = indexed.get(r.repo) ?? null;
    const old = prevMap.get(r.repo);
    const local = idx?.localPath && fsExists(join(idx.localPath, '.git')) ? readHealth(idx.localPath) : null;

    const e: BoardEntry = {
      repo: r.repo,
      name: r.name,
      label: r.label,
      desc: r.desc,
      stars: c.stars ?? lastSnap?.stars ?? old?.stars ?? null,
      forks: c.forks ?? lastSnap?.forks ?? old?.forks ?? null,
      // 本地有完整 git 历史时直接算：比 API 准（API 只算关联了 GitHub 账号的人），
      // 而且一次 HTTP 都不用发。
      contributors: local?.contributors ?? (await countOf(r.repo, '/contributors?per_page=1&anon=0')) ?? old?.contributors ?? null,
      commits90d: local?.commits90d ?? (await commits90d(r.repo)) ?? old?.commits90d ?? null,
      // 本地 git 的最近提交时间比 pushed_at 更贴近代码有没有人改
      pushedDays: local?.lastCommitDays ?? c.pushedDays ?? old?.pushedDays ?? null,
      archived: c.archived ?? old?.archived ?? null,
      growth: g ? g.delta : old?.growth ?? null,
      growthDays: g ? g.days : old?.growthDays ?? null,
      group: 'unknown',
      tags: r.tags ?? [],
      install: r.install ?? null,
      hook: r.hook ?? null,
      coreFile: idx?.coreFile ?? null,
      coreLines: idx?.coreLines ?? null,
      shape: idx?.shape ?? null,
    };
    e.group = groupOf(e);
    entries.push(e);
  }

  const order = ['live', 'steady', 'quiet', 'stopped', 'unknown'];
  const groups = order
    .map((key) => ({
      key,
      entries: entries
        .filter((e) => e.group === key)
        .sort((a, b) => (b.commits90d ?? -1) - (a.commits90d ?? -1) || (b.stars ?? 0) - (a.stars ?? 0)),
    }))
    .filter((g) => g.entries.length > 0);

  return {
    tag: pool.tag,
    kicker: pool.kicker,
    title: pool.title,
    note: pool.note,
    refreshedAt: new Date().toISOString(),
    total: entries.length,
    groups,
  };
}

export function boardPath(dataDir: string, tag: string): string {
  return join(dataDir, 'boards', `${tag}.json`);
}

export function readCachedBoard(dataDir: string, tag: string): Board | null {
  const p = boardPath(dataDir, tag);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Board;
  } catch {
    return null;
  }
}

export function writeCachedBoard(dataDir: string, board: Board): void {
  const p = boardPath(dataDir, board.tag);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(board, null, 2));
}

/** 缓存多久算过期。按天刷新，既跟上变化又不打爆没有 token 的配额 */
export const BOARD_TTL = 12 * 3600 * 1000;