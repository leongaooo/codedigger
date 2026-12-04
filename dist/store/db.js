import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { indexTerms } from '../retrieve/terms.js';
export function openDb(path, fresh = false) {
    mkdirSync(dirname(path), { recursive: true });
    if (fresh && existsSync(path))
        rmSync(path);
    const db = new DatabaseSync(path);
    db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY, module TEXT NOT NULL, kind TEXT NOT NULL, lines INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL, module TEXT NOT NULL, kind TEXT NOT NULL,
      start_line INTEGER NOT NULL, end_line INTEGER NOT NULL,
      symbol TEXT NOT NULL, text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(path);
    CREATE INDEX IF NOT EXISTS idx_chunks_module ON chunks(module);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      symbol, body, path, chunk_id UNINDEXED, tokenize = 'unicode61'
    );
  `);
    return db;
}
export function writeMeta(db, meta) {
    const stmt = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)');
    for (const [k, v] of Object.entries(meta))
        stmt.run(k, String(v));
}
export function readMeta(db) {
    const rows = db.prepare('SELECT key,value FROM meta').all();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
export function insertFile(db, file, moduleName) {
    db.prepare('INSERT OR REPLACE INTO files(path,module,kind,lines) VALUES(?,?,?,?)').run(file.path, moduleName, file.kind, file.lines);
}
export function insertChunks(db, file, moduleName, chunks) {
    const ins = db.prepare('INSERT INTO chunks(path,module,kind,start_line,end_line,symbol,text) VALUES(?,?,?,?,?,?,?)');
    const fts = db.prepare('INSERT INTO chunks_fts(symbol,body,path,chunk_id) VALUES(?,?,?,?)');
    const pathTerms = [...new Set(indexTerms(file.path))].join(' ');
    for (const c of chunks) {
        const res = ins.run(file.path, moduleName, file.kind, c.startLine, c.endLine, c.symbol, c.text);
        fts.run([...indexTerms(c.symbol)].join(' '), [...indexTerms(c.text)].join(' '), pathTerms, Number(res.lastInsertRowid));
    }
}
export function clearIndex(db) {
    db.exec('DELETE FROM chunks; DELETE FROM chunks_fts; DELETE FROM files; DELETE FROM meta;');
}
