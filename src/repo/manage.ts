import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import https from 'node:https';
import type { DatabaseSync } from 'node:sqlite';
import {
  deleteRepoRow, getRepo, grantAccess, setRepoIndexed, setRepoStatus, upsertRepo, type RepoRow,
} from '../store/registry.js';

export interface Limits {
  maxReposPerSid: number;
  maxSizeKb: number;      // 单仓（GitHub 报告的 size，KB）
  maxFiles: number;
  maxChunks: number;
  maxBytesPerSid: number;
  globalBytes: number;
  cloneTimeoutMs: number;
  indexTimeoutMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxReposPerSid: 2,
  maxSizeKb: 40 * 1024,
  maxFiles: 3000,
  maxChunks: 30000,
  maxBytesPerSid: 80 * 1024 * 1024,
  globalBytes: 20 * 1024 * 1024 * 1024,
  cloneTimeoutMs: 90_000,
  indexTimeoutMs: 120_000,
};

const NAME_RE = /^[A-Za-z0-9_.-]{1,39}$/;

export function parseRepoInput(input: string): { owner: string; name: string } | undefined {
  let text = String(input ?? '').trim();
  if (!text) return undefined;
  text = text.replace(/^git@github\.com:/i, '').replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  text = text.replace(/\.git$/i, '').replace(/\/+$/, '').replace(/^\/+/, '');
  const parts = text.split('/');
  if (parts.length !== 2) return undefined;
  const [owner, name] = parts;
  if (!NAME_RE.test(owner) || !NAME_RE.test(name)) return undefined;
  if (!/^[A-Za-z0-9]/.test(owner) || !/^[A-Za-z0-9]/.test(name)) return undefined;
  return { owner, name };
}

export function repoIdOf(owner: string, name: string): string {
  return createHash('sha256').update(`${owner}/${name}`.toLowerCase()).digest('hex').slice(0, 16);
}

interface GitHubMeta { sizeKb: number; isPrivate: boolean; defaultBranch: string; stars: number }

const metaCache = new Map<string, { at: number; value: GitHubMeta }>();

export function fetchGitHubMeta(owner: string, name: string, timeoutMs = 8000): Promise<GitHubMeta> {
  const key = `${owner}/${name}`.toLowerCase();
  const hit = metaCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600 * 1000) return Promise.resolve(hit.value);
  return new Promise((resolve, reject) => {
    const req = https.get({
      hostname: 'api.github.com',
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      headers: { 'user-agent': 'codedigger/0.1', accept: 'application/vnd.github+json' },
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c as Buffer));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 404) return reject(new Error('仓库不存在或不是公开仓库'));
        if (res.statusCode === 403) return reject(new Error('仓库预检被限流，请稍后再试'));
        if (res.statusCode !== 200) return reject(new Error(`仓库预检失败（${res.statusCode}）`));
        try {
          const data = JSON.parse(body) as { size?: number; private?: boolean; default_branch?: string; stargazers_count?: number };
          const value: GitHubMeta = {
            sizeKb: Number(data.size ?? 0),
            isPrivate: Boolean(data.private),
            defaultBranch: String(data.default_branch ?? 'main'),
            stars: Number(data.stargazers_count ?? 0),
          };
          metaCache.set(key, { at: Date.now(), value });
          resolve(value);
        } catch {
          reject(new Error('仓库预检返回异常'));
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('仓库预检超时')); });
    req.on('error', (err) => reject(err instanceof Error ? err : new Error(String(err))));
  });
}

function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs: number }): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // 可选：用 systemd-run 把子进程压进 cgroup（服务器上用，本机自动跳过）
    const wrapper = process.env.CODEDIGGER_LIMIT_WRAPPER;
    const finalCmd = wrapper ? wrapper : cmd;
    const finalArgs = wrapper ? [...wrapper.split(/\s+/).filter(Boolean), cmd, ...args] : args;
    const child = spawn(finalCmd, finalArgs, {
      cwd: opts.cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GCM_INTERACTIVE: 'never' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += String(d); });
    child.stderr?.on('data', (d) => { stderr += String(d); });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }, opts.timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: String(err) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

function dirSizeBytes(path: string): number {
  let total = 0;
  const stack = [path];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let info;
    try { info = statSync(current); } catch { continue; }
    if (info.isFile()) { total += info.size; continue; }
    if (!info.isDirectory()) continue;
    try {
      for (const name of readdirSync(current)) stack.push(join(current, name));
    } catch { /* 读不到的目录跳过 */ }
  }
  return total;
}

export interface QueueState { running: boolean; waiting: number; current?: string }

export class RepoManager {
  private queue: { owner: string; name: string; id: string; resolve: () => void }[] = [];
  private running = false;
  readonly dataDir: string;
  readonly indexPath: string;

  constructor(
    private readonly registry: DatabaseSync,
    options: { dataDir: string; indexPath: string; limits?: Partial<Limits> },
  ) {
    this.dataDir = options.dataDir;
    this.indexPath = options.indexPath;
    this.limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  }

  readonly limits: Limits;

  dirOf(id: string) { return join(this.dataDir, 'repos', id); }
  srcOf(id: string) { return join(this.dirOf(id), 'src'); }
  dbOf(id: string) { return join(this.dirOf(id), 'index.db'); }
  mapOf(id: string) { return join(this.dirOf(id), 'repomap.json'); }

  state(): QueueState { return { running: this.running, waiting: this.queue.length, current: this.queue[0]?.id }; }

  request(owner: string, name: string): { id: string; queued: boolean } {
    const id = repoIdOf(owner, name);
    const existing = getRepo(this.registry, id);
    if (existing && existing.status === 'ready' && existsSync(this.dbOf(id))) {
      return { id, queued: false };
    }
    if (existing && (existing.status === 'queued' || existing.status === 'cloning' || existing.status === 'indexing')) {
      return { id, queued: true };
    }
    const dir = this.dirOf(id);
    mkdirSync(dir, { recursive: true });
    upsertRepo(this.registry, { id, owner, name, dir, status: 'queued', error: null });
    this.queue.push({ owner, name, id, resolve: () => undefined });
    void this.pump();
    return { id, queued: true };
  }

  private async pump() {
    if (this.running) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = true;
    try {
      await this.build(job.owner, job.name, job.id);
    } catch (error) {
      const message = (error as Error).message || '未知错误';
      setRepoStatus(this.registry, job.id, 'failed', message);
      this.cleanup(job.id);
    } finally {
      this.running = false;
      void this.pump();
    }
  }

  private cleanup(id: string) {
    try { rmSync(join(this.dirOf(id), 'src'), { recursive: true, force: true }); } catch { /* noop */ }
  }

  private async build(owner: string, name: string, id: string): Promise<void> {
    const src = this.srcOf(id);
    setRepoStatus(this.registry, id, 'cloning');
    mkdirSync(this.dirOf(id), { recursive: true });
    rmSync(src, { recursive: true, force: true });

    const meta = await fetchGitHubMeta(owner, name);
    if (meta.isPrivate) throw new Error('仓库不存在或不是公开仓库');
    if (meta.sizeKb > this.limits.maxSizeKb) {
      throw new Error(`仓库太大（约 ${Math.round(meta.sizeKb / 1024)}MB），暂不支持，上限 ${Math.round(this.limits.maxSizeKb / 1024)}MB`);
    }

    const clone = await run('git', [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'filter.lfs.smudge=cat',
      '-c', 'filter.lfs.required=false',
      'clone', '--depth', '1', '--single-branch', '--no-recurse-submodules',
      '--template=', '--config', 'core.symlinks=false',
      `https://github.com/${owner}/${name}.git`, src,
    ], { timeoutMs: this.limits.cloneTimeoutMs });
    if (clone.code !== 0) {
      throw new Error(`克隆失败：${(clone.stderr || clone.stdout).split('\n').filter(Boolean).slice(-1)[0] ?? '未知原因'}`);
    }

    const rev = await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: src, timeoutMs: 5000 });
    const sha = rev.code === 0 ? rev.stdout.trim() : 'no-git';
    rmSync(join(src, '.git'), { recursive: true, force: true });

    const bytes = dirSizeBytes(src);
    if (bytes > this.limits.maxSizeKb * 1024) {
      throw new Error(`仓库内容超过上限（${Math.round(bytes / 1024 / 1024)}MB），暂不支持`);
    }

    setRepoStatus(this.registry, id, 'indexing');
    const index = await run(process.execPath, [
      '--experimental-sqlite', this.indexPath,
      'index', '--repo', src, '--db', this.dbOf(id), '--out', this.dirOf(id),
      '--name', `${owner}/${name}`, '--revision', sha,
    ], { timeoutMs: this.limits.indexTimeoutMs });
    if (index.code !== 0) {
      throw new Error(`建索引失败：${(index.stderr || index.stdout).split('\n').filter(Boolean).slice(-1)[0] ?? '未知原因'}`);
    }

    const map = JSON.parse(readFileSync(this.mapOf(id), 'utf8')) as { stats?: { files?: number; chunks?: number } };
    const files = Number(map.stats?.files ?? 0);
    const chunks = Number(map.stats?.chunks ?? 0);
    if (files > this.limits.maxFiles || chunks > this.limits.maxChunks) {
      throw new Error(`仓库结构过大（${files} 文件 / ${chunks} 代码块），暂不支持`);
    }
    setRepoIndexed(this.registry, id, { sha, files, chunks, sizeKb: Math.round(bytes / 1024) });
  }

  removeRepo(id: string) {
    this.cleanup(id);
    try { rmSync(this.dbOf(id), { force: true }); } catch { /* noop */ }
    try { rmSync(this.mapOf(id), { force: true }); } catch { /* noop */ }
    try { rmSync(this.dirOf(id), { recursive: true, force: true }); } catch { /* noop */ }
    deleteRepoRow(this.registry, id);
  }

  accessFor(owner: string, name: string, sid: string): RepoRow | undefined {
    const id = repoIdOf(owner, name);
    const repo = getRepo(this.registry, id);
    if (!repo) return undefined;
    grantAccess(this.registry, id, sid);
    return repo;
  }

  writeMeta(id: string, meta: Record<string, unknown>) {
    writeFileSync(join(this.dirOf(id), 'meta.json'), JSON.stringify(meta, null, 2));
  }
}