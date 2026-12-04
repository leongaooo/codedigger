import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { answerQuestion } from '../answer/assemble.js';
import { readMeta } from '../store/db.js';
import type { ModelAdapter } from '../model/adapter.js';
import type { RepoMap } from '../schema/types.js';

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

export function startServer(opts: ServeOptions): Promise<string> {
  const port = opts.port ?? 4173;
  const meta = readMeta(opts.db);
  const map = opts.mapFile ? (JSON.parse(readFileSync(opts.mapFile, 'utf8')) as RepoMap) : undefined;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api/health') {
        send(res, 200, JSON.stringify({
          repoId: opts.repoId, revision: opts.revision, model: opts.model.id,
          generative: opts.model.generative, repoPath: meta.repoPath, ready: true,
        }));
        return;
      }
      if (url.pathname === '/api/map') {
        send(res, 200, JSON.stringify(map ?? { repoId: opts.repoId, revision: opts.revision, modules: [] }));
        return;
      }
      if (url.pathname === '/api/ask' && req.method === 'POST') {
        const body = await readJson(req);
        const question = String(body.question ?? '').trim();
        if (!question) {
          send(res, 400, JSON.stringify({ error: 'question 不能为空' }));
          return;
        }
        if (question.length > 500) {
          send(res, 400, JSON.stringify({ error: '问题过长（上限 500 字）' }));
          return;
        }
        const card = await answerQuestion({
          db: opts.db,
          repoRoot: opts.repoRoot,
          repoId: opts.repoId,
          revision: opts.revision,
          question,
          model: opts.model,
        });
        send(res, 200, JSON.stringify(card));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, JSON.stringify({ error: 'method-not-allowed' }));
        return;
      }

      const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
      if (relative.includes('..')) {
        send(res, 403, JSON.stringify({ error: 'forbidden' }));
        return;
      }
      const file = resolve(join(opts.webRoot, relative));
      if (!file.startsWith(resolve(opts.webRoot))) {
        send(res, 403, JSON.stringify({ error: 'forbidden' }));
        return;
      }
      const content = readFileSync(file);
      send(res, 200, content.toString('utf8'), MIME[extname(file)] ?? 'application/octet-stream');
    } catch (error) {
      const message = (error as Error).message;
      const status = message === 'bad-json' || message === 'body-too-large' ? 400 : 500;
      send(res, status, JSON.stringify({ error: message }));
    }
  });

  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${port}`));
  });
}