import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Claim, Hit } from '../schema/types.js';

export interface VerifiedHit extends Hit {
  verified: boolean;
  reason?: string;
}

const norm = (s: string) => s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();

/**
 * 确定性出处校验：不信任模型给出的位置，逐条回到真实文件核对。
 * 1) 文件必须在索引里；2) 行号区间合法；3) 片段内容与文件对应行一致（忽略空白差异）。
 */
export function validateHits(db: DatabaseSync, repoRoot: string, hits: Hit[]): VerifiedHit[] {
  const fileRows = db.prepare('SELECT path, lines FROM files').all() as { path: string; lines: number }[];
  const fileLines = new Map(fileRows.map((r) => [r.path, r.lines]));
  const cache = new Map<string, string[]>();

  return hits.map((hit) => {
    const total = fileLines.get(hit.path);
    if (total === undefined) return { ...hit, verified: false, reason: 'path-not-indexed' };
    if (hit.startLine < 1 || hit.endLine < hit.startLine || hit.endLine > total) {
      return { ...hit, verified: false, reason: 'line-out-of-range' };
    }
    if (!cache.has(hit.path)) {
      try {
        cache.set(hit.path, readFileSync(join(repoRoot, hit.path), 'utf8').split('\n'));
      } catch {
        cache.set(hit.path, []);
      }
    }
    const lines = cache.get(hit.path)!;
    const actual = norm(lines.slice(hit.startLine - 1, hit.endLine).join('\n'));
    const claimed = norm(hit.snippet);
    if (!actual) return { ...hit, verified: false, reason: 'file-unreadable' };
    if (claimed && !actual.includes(claimed) && !claimed.includes(actual)) {
      return { ...hit, verified: false, reason: 'snippet-mismatch' };
    }
    return { ...hit, verified: true };
  });
}

/** 结论级校验：证据必须存在且已校验，否则降级 */
export function auditClaims(claims: Claim[], verified: VerifiedHit[]): Claim[] {
  const ok = new Set(verified.filter((h) => h.verified).map((h) => h.hitId));
  return claims.map((c) => {
    const valid = c.evidenceIds.filter((id) => ok.has(id));
    if (valid.length === c.evidenceIds.length && valid.length > 0) {
      return { ...c, supportStatus: c.supportStatus ?? 'supported' };
    }
    return {
      ...c,
      evidenceIds: valid,
      supportStatus: valid.length > 0 ? 'partial' : 'unsupported',
    };
  });
}