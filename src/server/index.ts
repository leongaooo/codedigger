import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { answerQuestion } from '../answer/assemble.js';
import { openDb, readMeta } from '../store/db.js';
import type { ModelAdapter } from '../model/adapter.js';
import type { RepoMap } from '../schema/types.js';
import {
  getRepo, grantAccess, hasAccess, listForSid, removeAccess, renewAccess, touchAccess,
  usageForSid, totalUsage, openRegistry, listFeatured,
} from '../store/registry.js';
import { RepoManager, fetchGitHubMeta, parseRepoInput, repoIdOf } from '../repo/manage.js';
import { collectFacts } from '../judge/facts.js';
import { collectConsensus } from '../judge/consensus.js';
import { recordSnapshot, readSnapshots, starGrowth } from '../judge/snapshots.js';
import { BOARD_TTL, buildBoard, loadIndexed, readCachedBoard, writeCachedBoard } from '../board/build.js';
import { buildCard, cardToMarkdown } from '../judge/card.js';
import { buildBrief } from '../judge/brief.js';
import { RULES_VERSION } from '../judge/version.js';
import type { JudgeCard } from '../judge/card.js';

/**
 * 卡库缓存：CLI 生成静态卡时留下的同一份结论（含 GitHub 元数据与 sha 校验）。
 * 命中它就不再请求 GitHub——既省限额，也保证"工具里的判定"和"卡库里的卡"一字不差。
 */
function readCardCache(dataDir: string, id: string, sha: string | null | undefined) {
  const file = join(dataDir, 'cards-cache', `${id}.json`);
  if (!existsSync(file)) return null;
  try {
    const c = JSON.parse(readFileSync(file, 'utf8')) as {
      v?: number; sha?: string | null; card?: JudgeCard; brief?: unknown;
    };
    if (c.v !== RULES_VERSION || !c.sha || !sha || c.sha !== sha || !c.card) return null;
    return { card: c.card, brief: c.brief, markdown: cardToMarkdown(c.card) };
  } catch {
    return null; // 缓存坏了就当没有，照常重算
  }
}

export interface ServeOptions {
  db: DatabaseSync;
  repoRoot: string;
  webRoot: string;
  model: ModelAdapter;
  port?: number;
  revision: string;
  repoId: string;
  mapFile?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function send(res: ServerResponse, status: number, body: string, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error('body-too-large');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new Error('bad-json');
  }
}

function serveStatic(res: ServerResponse, webRoot: string, pathname: string) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (relative.includes('..')) return send(res, 403, JSON.stringify({ error: 'forbidden' }));
  let file = resolve(join(webRoot, relative));
  if (!file.startsWith(resolve(webRoot)) || !existsSync(file)) {
    // 目录请求（/cards、/cards/）落到该目录的 index.html：
    // 少了这一步，readFileSync 读目录会抛 EISDIR，整个目录就成了 500。
    if (!file.startsWith(resolve(webRoot))) return send(res, 404, JSON.stringify({ error: 'not-found' }));
    file = join(file, 'index.html');
    if (!existsSync(file)) return send(res, 404, JSON.stringify({ error: 'not-found' }));
  } else if (statSync(file).isDirectory()) {
    const index = join(file, 'index.html');
    if (!existsSync(index)) return send(res, 404, JSON.stringify({ error: 'not-found' }));
    file = index;
  }
  send(res, 200, readFileSync(file).toString('utf8'), MIME[extname(file)] ?? 'application/octet-stream');
}

const judgeCache = new Map<string, { card: JudgeCard; markdown: string }>();

/** 单仓库模式：本地开发与既有 CLI 用法保持不变 */
export function startServer(opts: ServeOptions): Promise<string> {
  const port = opts.port ?? 4173;
  const meta = readMeta(opts.db);
  const map = opts.mapFile ? (JSON.parse(readFileSync(opts.mapFile, 'utf8')) as RepoMap) : undefined;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api/health') {
        send(res, 200, JSON.stringify({
          mode: 'single', repoId: opts.repoId, revision: opts.revision, model: opts.model.id,
          generative: opts.model.generative, repoPath: meta.repoPath, ready: true,
        }));
        return;
      }
      if (url.pathname === '/api/repos') {
        send(res, 200, JSON.stringify({
          repos: [{ id: opts.repoId, owner: opts.repoId, name: '', status: 'ready', sizeKb: 0, files: 0, chunks: 0 }],
          quota: null,
        }));
        return;
      }
      if (url.pathname === '/api/map') {
        send(res, 200, JSON.stringify(map ?? { repoId: opts.repoId, revision: opts.revision, modules: [] }));
        return;
      }
      // 垂直榜：数据不写死，缓存过期就重新抓外部指标
      if (url.pathname === '/api/board') {
        const tag = url.searchParams.get('tag') ?? 'animation';
        const force = url.searchParams.get('refresh') === '1';
        try {
          const cached = readCachedBoard(resolve('out'), tag);
          const fresh = cached && Date.now() - Date.parse(cached.refreshedAt) < BOARD_TTL;
          if (fresh && !force) return send(res, 200, JSON.stringify(cached));
          const board = await buildBoard(resolve('boards'), tag, resolve('out/snapshots'), loadIndexed(resolve('boards'), tag, { judgeDir: resolve('out/board') }), cached);
          writeCachedBoard(resolve('out'), board);
          send(res, 200, JSON.stringify(board));
        } catch (e) {
          const cached = readCachedBoard(resolve('out'), tag);
          if (cached) return send(res, 200, JSON.stringify({ ...cached, stale: true }));
          send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : 'board failed' }));
        }
        return;
      }
      // 判定卡：同一 revision 只算一次，git 统计不必每次重跑
      if (url.pathname === '/api/judge') {
        if (!map) return send(res, 409, JSON.stringify({ error: '没有仓库地图，先跑 index' }));
        const root = (meta.repoPath as string | undefined) ?? opts.repoRoot;
        const cached = judgeCache.get(`${root}@${map.revision}`);
        if (cached) return send(res, 200, JSON.stringify(cached));
        try {
          const consensus = await collectConsensus(root);
          const storeDir = resolve('out/snapshots');
          if (consensus) recordSnapshot(storeDir, consensus);
          const base = collectFacts(root, map, consensus);
          const snaps = consensus?.repo ? readSnapshots(storeDir, consensus.repo) : [];
          const facts = {
            ...base,
            starGrowth: starGrowth(snaps, (base.health?.lastCommitDays ?? 999) <= 90),
          };
          const card = buildCard(facts);
          const payload = { card, brief: buildBrief(facts, card), markdown: cardToMarkdown(card) };
          judgeCache.set(`${root}@${map.revision}`, payload);
          send(res, 200, JSON.stringify(payload));
        } catch (e) {
          send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : 'judge failed' }));
        }
        return;
      }
      if ((url.pathname === '/api/ask' || url.pathname === '/api/ask/stream') && req.method === 'POST') {
        const body = await readJson(req);
        const question = String(body.question ?? '').trim();
        if (!question) return send(res, 400, JSON.stringify({ error: 'question 不能为空' }));
        if (question.length > 500) return send(res, 400, JSON.stringify({ error: '问题过长（上限 500 字）' }));
        const streaming = url.pathname.endsWith('/stream');
        if (streaming) {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          res.write('data: ' + JSON.stringify({ type: 'open', at: Date.now() }) + '\n\n');
        }
        const push = (payload: unknown) => {
          if (streaming) res.write('data: ' + JSON.stringify(payload) + '\n\n');
        };
        // 单仓模式同样要把仓库结构与阶段事件交给答案组装：
        // 少了 map，结构类问题会退化成全文检索；少了 onStage，前端只能把每一步显示成「跳过」
        const card = await answerQuestion({
          db: opts.db, repoRoot: opts.repoRoot, repoId: opts.repoId, revision: opts.revision, question,
          model: opts.model, map,
          onStage: (event) => push({ type: 'stage', ...event }),
        });
        if (streaming) {
          push({ type: 'card', card });
          res.end();
          return;
        }
        send(res, 200, JSON.stringify(card));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, JSON.stringify({ error: 'method-not-allowed' }));
      serveStatic(res, opts.webRoot, url.pathname);
    } catch (error) {
      const message = (error as Error).message;
      send(res, message === 'bad-json' || message === 'body-too-large' ? 400 : 500, JSON.stringify({ error: message }));
    }
  });

  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${port}`));
  });
}

export interface MultiServeOptions {
  dataDir: string;
  indexPath: string;
  webRoot: string;
  model: ModelAdapter;
  port?: number;
  ttlDays?: number;
  maxAgeDays?: number;
  maxReposPerSid?: number;
  maxBytesPerSid?: number;
}

interface LoadedRepo { db: DatabaseSync; map: RepoMap; revision: string; repoId: string; repoRoot: string }

/** 多仓库模式：任意公开 GitHub 仓库 + 匿名会话配额 + 过期 */
export function startMultiServer(opts: MultiServeOptions): Promise<string> {
  const port = opts.port ?? 4173;
  const registry = openRegistry(join(opts.dataDir, 'registry.db'));
  const manager = new RepoManager(registry, { dataDir: opts.dataDir, indexPath: opts.indexPath });
  const ttlMs = (opts.ttlDays ?? 7) * 24 * 3600 * 1000;
  const maxAgeMs = (opts.maxAgeDays ?? 30) * 24 * 3600 * 1000;
  const maxRepos = opts.maxReposPerSid ?? manager.limits.maxReposPerSid;
  const maxBytes = opts.maxBytesPerSid ?? manager.limits.maxBytesPerSid;
  const maxSingleKb = manager.limits.maxSizeKb;
  const cache = new Map<string, LoadedRepo>();

  // ── 可分享快照：一次问答存成只读快照，链接 30 天内有效 ──
  const shareDir = join(opts.dataDir, 'shares');
  const shareTtlMs = 30 * 24 * 3600 * 1000;
  function sharePath(id: string) { return join(shareDir, `${id}.json`); }
  function readShare(id: string) {
    if (!/^[a-f0-9]{10}$/.test(id)) return undefined;
    const file = sharePath(id);
    if (!existsSync(file)) return undefined;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (Date.now() - Number(data.createdAt ?? 0) > shareTtlMs) return undefined;
      return data;
    } catch { return undefined; }
  }

  function sidOf(req: IncomingMessage, res: ServerResponse): string {
    const cookie = req.headers.cookie ?? '';
    const match = cookie.match(/(?:^|;\s*)cd_sid=([a-f0-9]{32})/);
    let sid = match?.[1];
    // 前端也会把 sid 放在 X-Sid 头里：经 Vercel 反代时 cookie 偶尔落不住，
    // 头这层不依赖浏览器存 cookie，sid 才能稳定。
    if (!sid) {
      const head = String(req.headers['x-sid'] ?? '');
      if (/^[a-f0-9]{32}$/.test(head)) sid = head;
    }
    if (!sid) {
      sid = randomBytes(16).toString('hex');
      res.setHeader('set-cookie', `cd_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`);
    }
    return createHash('sha256').update(sid).digest('hex').slice(0, 32);
  }

  function loadRepo(id: string): LoadedRepo | undefined {
    const cached = cache.get(id);
    if (cached) return cached;
    const repo = getRepo(registry, id);
    if (!repo || repo.status !== 'ready') return undefined;
    const db = openDb(manager.dbOf(id), false);
    const meta = readMeta(db);
    const map = JSON.parse(readFileSync(manager.mapOf(id), 'utf8')) as RepoMap;
    const loaded: LoadedRepo = {
      db, map, revision: meta.revision ?? repo.sha ?? 'unknown',
      repoId: `${repo.owner}/${repo.name}`, repoRoot: manager.srcOf(id),
    };
    if (cache.size >= 4) cache.delete(cache.keys().next().value as string);
    cache.set(id, loaded);
    return loaded;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      const sid = sidOf(req, res);

      if (url.pathname === '/api/health') {
        const usage = totalUsage(registry);
        send(res, 200, JSON.stringify({
          mode: 'multi', model: opts.model.id, generative: opts.model.generative, ready: true,
          queue: manager.state(), repos: usage.repos, bytes: usage.bytes,
        }));
        return;
      }

      if (url.pathname === '/api/repos' && req.method === 'GET') {
        const own = listForSid(registry, sid);
        const ownIds = new Set(own.map((r) => r.id));
        const featured = listFeatured(registry).filter((r) => !ownIds.has(r.id));
        const rows = [
          ...own,
          ...featured.map((r) => ({ ...r, accessCreated: r.createdAt, accessLast: r.createdAt })),
        ];
        const now = Date.now();
        send(res, 200, JSON.stringify({
          repos: rows.map((r) => {
            const expiresAt = Math.min(r.accessLast + ttlMs, r.accessCreated + maxAgeMs);
            return {
              id: r.id, owner: r.owner, name: r.name, status: r.status, error: r.error,
              sizeKb: r.sizeKb, files: r.files, chunks: r.chunks, sha: r.sha, expiresAt,
              featured: r.featured === 1,
              source: r.source ?? null,
              daysLeft: r.featured === 1 ? null : Math.max(0, Math.ceil((expiresAt - now) / 86400000)),
            };
          }),
          quota: { maxRepos, maxBytes, maxSingleKb, used: usageForSid(registry, sid) },
        }));
        return;
      }

      if (url.pathname === '/api/repo' && req.method === 'POST') {
        const body = await readJson(req);
        const parsed = parseRepoInput(String(body.url ?? ''));
        if (!parsed) return send(res, 400, JSON.stringify({ error: '请填 owner/repo，例如 vercel/next.js' }));

        const usage = usageForSid(registry, sid);
        const id = repoIdOf(parsed.owner, parsed.name);
        const already = hasAccess(registry, id, sid);
        if (!already && usage.repos >= maxRepos) {
          return send(res, 429, JSON.stringify({ error: `每人最多 ${maxRepos} 个仓库，先删一个再添加` }));
        }
        if (already && usage.bytes >= maxBytes) {
          return send(res, 429, JSON.stringify({ error: '存储额度已满，先删一个仓库' }));
        }
        // 先预检：仓库不存在 / 私有 / 太大，当场回绝，不占配额也不建访问记录
        try {
          const meta = await fetchGitHubMeta(parsed.owner, parsed.name);
          if (meta.isPrivate) return send(res, 400, JSON.stringify({ error: '仓库不存在或不是公开仓库' }));
          if (meta.sizeKb > maxSingleKb) {
            return send(res, 400, JSON.stringify({
              error: `仓库太大（约 ${Math.round(meta.sizeKb / 1024)}MB），单仓上限 ${Math.round(maxSingleKb / 1024)}MB`,
            }));
          }
        } catch (error) {
          const message = (error as Error).message || '仓库预检失败';
          if (/不存在|404|私有/.test(message)) return send(res, 404, JSON.stringify({ error: message }));
          // 预检网络不稳不拦人：直接排队，由拉取阶段的多源链去试
        }
        const { queued } = manager.request(parsed.owner, parsed.name);
        grantAccess(registry, id, sid);
        send(res, 202, JSON.stringify({ id, owner: parsed.owner, name: parsed.name, status: queued ? 'queued' : 'ready' }));
        return;
      }

      const repoMatch = url.pathname.match(/^\/api\/repo\/([a-f0-9]{16})(\/renew)?$/);
      if (repoMatch) {
        const id = repoMatch[1];
        const access = hasAccess(registry, id, sid);
        if (!access) return send(res, 404, JSON.stringify({ error: '仓库不存在' }));
        if (repoMatch[2] && req.method === 'POST') {
          if (Date.now() - access.lastAccess < 12 * 3600 * 1000) {
            return send(res, 429, JSON.stringify({ error: '今天已经续过期了' }));
          }
          renewAccess(registry, id, sid);
          return send(res, 200, JSON.stringify({ ok: true }));
        }
        if (req.method === 'DELETE') {
          if (getRepo(registry, id)?.featured === 1) {
            return send(res, 403, JSON.stringify({ error: '示例仓库不可删除' }));
          }
          removeAccess(registry, id, sid);
          setImmediate(() => {
            const still = getRepo(registry, id);
            if (!still) return;
            const held = listForSid(registry, sid).some((r) => r.id === id);
            if (!held && !hasAccess(registry, id, sid)) manager.removeRepo(id);
          });
          return send(res, 200, JSON.stringify({ ok: true }));
        }
        if (req.method === 'GET') {
          return send(res, 200, JSON.stringify({ repo: getRepo(registry, id) }));
        }
      }

      if (url.pathname === '/api/share') {
        if (req.method === 'POST') {
          const body = await readJson(req);
          const id = String(body.repo ?? '');
          const repoRow = getRepo(registry, id);
          const access = hasAccess(registry, id, sid);
          if (!repoRow || (!access && repoRow.featured !== 1)) return send(res, 404, JSON.stringify({ error: '仓库不存在或不属于你' }));
          const card = body.card;
          if (!card || typeof card !== 'object') return send(res, 400, JSON.stringify({ error: '没有可分享的回答' }));
          const raw = JSON.stringify(card);
          if (raw.length > 200_000) return send(res, 413, JSON.stringify({ error: '回答太长，无法生成快照' }));
          if (!existsSync(shareDir)) mkdirSync(shareDir, { recursive: true });
          const shareId = randomBytes(5).toString('hex');
          writeFileSync(sharePath(shareId), JSON.stringify({
            id: shareId, createdAt: Date.now(),
            repo: { id, owner: repoRow.owner, name: repoRow.name, sha: repoRow.sha ?? null, source: repoRow.source ?? null },
            card,
          }));
          return send(res, 200, JSON.stringify({ id: shareId, path: `?s=${shareId}` }));
        }
        const id = url.searchParams.get('id') ?? '';
        const data = readShare(id);
        if (!data) return send(res, 404, JSON.stringify({ error: '快照不存在或已过期' }));
        return send(res, 200, JSON.stringify(data));
      }

      if (url.pathname === '/api/map' && req.method === 'GET') {
        const id = url.searchParams.get('repo') ?? '';
        const repoRow = getRepo(registry, id);
        if (!hasAccess(registry, id, sid) && repoRow?.featured !== 1) return send(res, 404, JSON.stringify({ error: '仓库不存在' }));
        const repo = loadRepo(id);
        if (!repo) return send(res, 409, JSON.stringify({ error: '仓库还在准备中' }));
        send(res, 200, JSON.stringify(repo.map));
        return;
      }

      // 判定卡：与 map 同一套准入，按仓库 revision 缓存
      if (url.pathname === '/api/board') {
        const tag = url.searchParams.get('tag') ?? 'animation';
        const force = url.searchParams.get('refresh') === '1';
        const dataDir = opts.dataDir;
        try {
          const cached = readCachedBoard(dataDir, tag);
          const fresh = cached && Date.now() - Date.parse(cached.refreshedAt) < BOARD_TTL;
          if (fresh && !force) return send(res, 200, JSON.stringify(cached));
          const board = await buildBoard(
            join(process.cwd(), 'boards'),
            tag,
            join(dataDir, 'snapshots'),
            loadIndexed(join(process.cwd(), 'boards'), tag, { judgeDir: join(process.cwd(), 'out/board') }),
            cached,
          );
          writeCachedBoard(dataDir, board);
          send(res, 200, JSON.stringify(board));
        } catch (e) {
          const cached = readCachedBoard(dataDir, tag);
          if (cached) return send(res, 200, JSON.stringify({ ...cached, stale: true }));
          send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : 'board failed' }));
        }
        return;
      }
      if (url.pathname === '/api/judge' && req.method === 'GET') {
        const id = url.searchParams.get('repo') ?? '';
        const repoRow = getRepo(registry, id);
        if (!hasAccess(registry, id, sid) && repoRow?.featured !== 1) return send(res, 404, JSON.stringify({ error: '仓库不存在' }));
        const repo = loadRepo(id);
        if (!repo) return send(res, 409, JSON.stringify({ error: '仓库还在准备中' }));
        const key = `${repo.repoRoot}@${repo.map.revision}`;
        const cached = judgeCache.get(key);
        if (cached) return send(res, 200, JSON.stringify(cached));
        const fromCards = readCardCache(opts.dataDir, id, repoRow?.sha);
        if (fromCards) {
          judgeCache.set(key, fromCards as never);
          return send(res, 200, JSON.stringify(fromCards));
        }
        try {
          const consensus = await collectConsensus(repo.repoRoot, repoRow ? `${repoRow.owner}/${repoRow.name}` : undefined);
          const storeDir = join(opts.dataDir, 'snapshots');
          if (consensus) recordSnapshot(storeDir, consensus);
          const base = collectFacts(repo.repoRoot, repo.map, consensus);
          const snaps = consensus?.repo ? readSnapshots(storeDir, consensus.repo) : [];
          const facts = {
            ...base,
            starGrowth: starGrowth(snaps, (base.health?.lastCommitDays ?? 999) <= 90),
          };
          const card = buildCard(facts);
          const payload = { card, brief: buildBrief(facts, card), markdown: cardToMarkdown(card) };
          judgeCache.set(key, payload);
          send(res, 200, JSON.stringify(payload));
        } catch (e) {
          send(res, 500, JSON.stringify({ error: e instanceof Error ? e.message : 'judge failed' }));
        }
        return;
      }

      // 问答：普通 JSON 与 SSE 流式共用同一套准入与执行逻辑
      if ((url.pathname === '/api/ask' || url.pathname === '/api/ask/stream') && req.method === 'POST') {
        const streaming = url.pathname.endsWith('/stream');
        const body = await readJson(req);
        const id = String(body.repo ?? url.searchParams.get('repo') ?? '');
        const access = hasAccess(registry, id, sid);
        const featuredRepo = getRepo(registry, id)?.featured === 1;
        if (!access && !featuredRepo) return send(res, 404, JSON.stringify({ error: '仓库不存在或不属于你' }));
        if (access && Date.now() - access.lastAccess > ttlMs) {
          return send(res, 410, JSON.stringify({ error: '这个仓库已过期，重新添加即可继续' }));
        }
        const question = String(body.question ?? '').trim();
        if (!question) return send(res, 400, JSON.stringify({ error: 'question 不能为空' }));
        if (question.length > 500) return send(res, 400, JSON.stringify({ error: '问题过长（上限 500 字）' }));
        const repo = loadRepo(id);
        if (!repo) return send(res, 409, JSON.stringify({ error: '仓库还在准备中，稍等几秒' }));
        const context = Array.isArray(body.context)
          ? body.context.slice(-2).map((turn: { question?: unknown; paths?: unknown }) => ({
            question: String(turn?.question ?? '').slice(0, 300),
            paths: Array.isArray(turn?.paths) ? turn.paths.slice(0, 6).map((p: unknown) => String(p).slice(0, 200)) : [],
          }))
          : [];
        if (streaming) {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          const push = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
          push({ type: 'open', at: Date.now() });
          const card = await answerQuestion({
            db: repo.db, repoRoot: repo.repoRoot, repoId: repo.repoId, revision: repo.revision,
            question, model: opts.model, map: repo.map, history: context,
            onStage: (event) => push({ type: 'stage', ...event }),
          });
          if (access) touchAccess(registry, id, sid);
          push({ type: 'card', card });
          res.end();
          return;
        }
        const card = await answerQuestion({
          db: repo.db, repoRoot: repo.repoRoot, repoId: repo.repoId, revision: repo.revision,
          question, model: opts.model, map: repo.map, history: context,
        });
        if (access) touchAccess(registry, id, sid);
        send(res, 200, JSON.stringify(card));
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, JSON.stringify({ error: 'method-not-allowed' }));
      serveStatic(res, opts.webRoot, url.pathname);
    } catch (error) {
      const message = (error as Error).message;
      send(res, message === 'bad-json' || message === 'body-too-large' ? 400 : 500, JSON.stringify({ error: message }));
    }
  });

  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${port}`));
  });
}