/**
 * star 快照：按天记一条，用来算"最近还在涨吗"。
 *
 * GitHub 只给累计总数，不给趋势。累计 6 万 star 可能是三年前攒的，
 * 也可能是这个月涨起来的——这两件事对"现在该不该参考它"完全不同。
 * 所以从今天起每天记一条，攒够跨度再给结论。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsensusFacts } from './consensus.js';

export interface StarSnapshot {
  /** YYYY-MM-DD，本地日期 */
  at: string;
  repo: string;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
}

export interface StarGrowth {
  /** 覆盖天数 */
  days: number;
  /** 样本条数 */
  samples: number;
  delta: number;
  perDay: number;
  from: string;
  to: string;
  /** 期间是否还在维护，用于把"涨"和"活跃"区分开 */
  maintained: boolean;
}

const today = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

function fileOf(storeDir: string, repo: string): string {
  return join(storeDir, `${repo.replace(/\//g, '__')}.jsonl`);
}

export function readSnapshots(storeDir: string, repo: string): StarSnapshot[] {
  const file = fileOf(storeDir, repo);
  if (!existsSync(file)) return [];
  const out: StarSnapshot[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line) as StarSnapshot;
      if (s.at && typeof s.stars === 'number') out.push(s);
    } catch {
      /* 坏行跳过，不影响其它记录 */
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** 记录一条。同一天重复跑只保留最后一次，不会把曲线打花。 */
export function recordSnapshot(storeDir: string, c: ConsensusFacts): StarSnapshot | null {
  if (!c.available || !c.repo || c.stars === null) return null;
  const snap: StarSnapshot = {
    at: today(),
    repo: c.repo,
    stars: c.stars,
    forks: c.forks ?? 0,
    watchers: c.watchers ?? 0,
    openIssues: c.openIssues ?? 0,
  };
  const existing = readSnapshots(storeDir, c.repo).filter((s) => s.at !== snap.at);
  existing.push(snap);
  if (!existsSync(storeDir)) mkdirSync(storeDir, { recursive: true });
  writeFileSync(fileOf(storeDir, c.repo), existing.map((s) => JSON.stringify(s)).join('\n') + '\n');
  return snap;
}

/**
 * 算增速。跨度不足 3 天不给结论——两天之差说明不了任何趋势，
 * 硬算出来只会让人误以为看到了走向。
 */
export function starGrowth(snaps: StarSnapshot[], maintained: boolean): StarGrowth | null {
  if (snaps.length < 2) return null;
  const first = snaps[0];
  const last = snaps[snaps.length - 1];
  const ms = Date.parse(last.at) - Date.parse(first.at);
  if (!Number.isFinite(ms)) return null;
  const days = Math.round(ms / 86400000);
  if (days < 3) return null;
  const delta = last.stars - first.stars;
  return {
    days,
    samples: snaps.length,
    delta,
    perDay: Math.round((delta / days) * 10) / 10,
    from: first.at,
    to: last.at,
    maintained,
  };
}

/** 列出已记录过快照的仓库名 */
export function listTracked(storeDir: string): string[] {
  if (!existsSync(storeDir)) return [];
  return readdirSync(storeDir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => f.replace(/\.jsonl$/, '').replace(/__/g, '/'));
}