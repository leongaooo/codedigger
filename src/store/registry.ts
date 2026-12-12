import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface RepoRow {
  id: string;
  owner: string;
  name: string;
  status: 'queued' | 'cloning' | 'indexing' | 'ready' | 'failed';
  error: string | null;
  sizeKb: number;
  files: number;
  chunks: number;
  sha: string | null;
  dir: string;
  createdAt: number;
  clonedAt: number | null;
  featured: number;
  source: string | null;
}

export interface AccessRow {
  repoId: string;
  sid: string;
  createdAt: number;
  lastAccess: number;
}

export function openRegistry(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS repos (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      size_kb INTEGER NOT NULL DEFAULT 0,
      files INTEGER NOT NULL DEFAULT 0,
      chunks INTEGER NOT NULL DEFAULT 0,
      sha TEXT,
      dir TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      cloned_at INTEGER,
      featured INTEGER NOT NULL DEFAULT 0,
      source TEXT
    );
    CREATE TABLE IF NOT EXISTS access (
      repo_id TEXT NOT NULL,
      sid TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_access INTEGER NOT NULL,
      PRIMARY KEY (repo_id, sid)
    );
    CREATE INDEX IF NOT EXISTS idx_access_sid ON access(sid);
  `);
  try { db.exec('ALTER TABLE repos ADD COLUMN featured INTEGER NOT NULL DEFAULT 0'); } catch { /* 已有列 */ }
  try { db.exec('ALTER TABLE repos ADD COLUMN source TEXT'); } catch { /* 已有列 */ }
  return db;
}

const mapRepo = (r: Record<string, unknown>): RepoRow => ({
  id: String(r.id),
  owner: String(r.owner),
  name: String(r.name),
  status: String(r.status) as RepoRow['status'],
  error: r.error ? String(r.error) : null,
  sizeKb: Number(r.size_kb ?? 0),
  files: Number(r.files ?? 0),
  chunks: Number(r.chunks ?? 0),
  sha: r.sha ? String(r.sha) : null,
  dir: String(r.dir),
  createdAt: Number(r.created_at ?? 0),
  clonedAt: r.cloned_at ? Number(r.cloned_at) : null,
  featured: Number(r.featured ?? 0),
  source: r.source ? String(r.source) : null,
});

export function getRepo(db: DatabaseSync, id: string): RepoRow | undefined {
  const row = db.prepare('SELECT * FROM repos WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapRepo(row) : undefined;
}

export function upsertRepo(db: DatabaseSync, repo: Partial<RepoRow> & { id: string; owner: string; name: string; dir: string }) {
  db.prepare(`
    INSERT INTO repos (id, owner, name, status, error, size_kb, files, chunks, sha, dir, created_at, cloned_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner = excluded.owner, name = excluded.name, status = excluded.status, error = excluded.error,
      size_kb = excluded.size_kb, files = excluded.files, chunks = excluded.chunks,
      sha = excluded.sha, dir = excluded.dir, featured = repos.featured,
      cloned_at = COALESCE(excluded.cloned_at, repos.cloned_at)
  `).run(
    repo.id, repo.owner, repo.name, repo.status ?? 'queued', repo.error ?? null,
    repo.sizeKb ?? 0, repo.files ?? 0, repo.chunks ?? 0, repo.sha ?? null,
    repo.dir, repo.createdAt ?? Date.now(), repo.clonedAt ?? null,
  );
}

export function setRepoStatus(db: DatabaseSync, id: string, status: RepoRow['status'], error?: string | null) {
  db.prepare('UPDATE repos SET status = ?, error = ? WHERE id = ?').run(status, error ?? null, id);
}

export function setRepoIndexed(db: DatabaseSync, id: string, info: { sha?: string; files: number; chunks: number; sizeKb: number }) {
  db.prepare('UPDATE repos SET status = ?, error = NULL, sha = COALESCE(?, sha), files = ?, chunks = ?, size_kb = ?, cloned_at = ? WHERE id = ?')
    .run('ready', info.sha ?? null, info.files, info.chunks, info.sizeKb, Date.now(), id);
}

export function grantAccess(db: DatabaseSync, repoId: string, sid: string) {
  const now = Date.now();
  db.prepare(`
    INSERT INTO access (repo_id, sid, created_at, last_access) VALUES (?, ?, ?, ?)
    ON CONFLICT(repo_id, sid) DO UPDATE SET last_access = excluded.last_access
  `).run(repoId, sid, now, now);
}

export function hasAccess(db: DatabaseSync, repoId: string, sid: string): AccessRow | undefined {
  const row = db.prepare('SELECT * FROM access WHERE repo_id = ? AND sid = ?').get(repoId, sid) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return { repoId: String(row.repo_id), sid: String(row.sid), createdAt: Number(row.created_at), lastAccess: Number(row.last_access) };
}

export function touchAccess(db: DatabaseSync, repoId: string, sid: string) {
  db.prepare('UPDATE access SET last_access = ? WHERE repo_id = ? AND sid = ?').run(Date.now(), repoId, sid);
}

export function renewAccess(db: DatabaseSync, repoId: string, sid: string) {
  touchAccess(db, repoId, sid);
}

export function removeAccess(db: DatabaseSync, repoId: string, sid: string) {
  db.prepare('DELETE FROM access WHERE repo_id = ? AND sid = ?').run(repoId, sid);
}

export function listForSid(db: DatabaseSync, sid: string) {
  const rows = db.prepare(`
    SELECT r.*, a.created_at AS access_created, a.last_access AS access_last
    FROM access a JOIN repos r ON r.id = a.repo_id
    WHERE a.sid = ? ORDER BY a.last_access DESC
  `).all(sid) as Record<string, unknown>[];
  return rows.map((r) => ({
    ...mapRepo(r),
    accessCreated: Number(r.access_created ?? 0),
    accessLast: Number(r.access_last ?? 0),
  }));
}

export function usageForSid(db: DatabaseSync, sid: string): { repos: number; bytes: number } {
  const row = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(r.size_kb), 0) AS kb
    FROM access a JOIN repos r ON r.id = a.repo_id WHERE a.sid = ?
  `).get(sid) as Record<string, unknown>;
  return { repos: Number(row?.n ?? 0), bytes: Number(row?.kb ?? 0) * 1024 };
}

export function listAccesses(db: DatabaseSync) {
  return db.prepare('SELECT * FROM access').all() as { repo_id: string; sid: string; created_at: number; last_access: number }[];
}

export function listFeatured(db: DatabaseSync): RepoRow[] {
  const rows = db.prepare('SELECT * FROM repos WHERE featured = 1 ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map(mapRepo);
}

/**
 * 判定卡库要的是"所有判过的仓库"，不只是精选。
 * 精选是给首页默认列表用的，收录范围不该被它限制。
 */
export function listReady(db: DatabaseSync): RepoRow[] {
  const rows = db
    .prepare("SELECT * FROM repos WHERE status = 'ready' ORDER BY created_at ASC")
    .all() as Record<string, unknown>[];
  return rows.map(mapRepo);
}

export function setFeatured(db: DatabaseSync, id: string, featured: boolean) {
  db.prepare('UPDATE repos SET featured = ? WHERE id = ?').run(featured ? 1 : 0, id);
}

export function listOrphanRepos(db: DatabaseSync): RepoRow[] {
  const rows = db.prepare('SELECT * FROM repos WHERE id NOT IN (SELECT DISTINCT repo_id FROM access)').all() as Record<string, unknown>[];
  return rows.map(mapRepo);
}

export function deleteRepoRow(db: DatabaseSync, id: string) {
  db.prepare('DELETE FROM repos WHERE id = ?').run(id);
}

export function totalUsage(db: DatabaseSync): { repos: number; bytes: number } {
  const row = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size_kb), 0) AS kb FROM repos').get() as Record<string, unknown>;
  return { repos: Number(row?.n ?? 0), bytes: Number(row?.kb ?? 0) * 1024 };
}

export function setRepoSource(db: DatabaseSync, id: string, source: string): void {
  db.prepare('UPDATE repos SET source = ? WHERE id = ?').run(source, id);
}
