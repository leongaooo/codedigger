import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { walkRepo, moduleOf } from '../index/walk.js';
import { chunkFile } from '../index/chunk.js';
import { buildRepoMap, repoMapToMarkdown } from '../index/repoMap.js';
import { openDb, clearIndex, insertChunks, insertFile, writeMeta, readMeta } from '../store/db.js';
import { answerQuestion, cardToText } from '../answer/assemble.js';
import { startServer } from '../server/index.js';
import { ExtractiveModel } from '../model/adapter.js';
import { LocalModel, modelAuto } from '../model/local.js';
const argv = process.argv.slice(2);
const command = argv[0];
const flags = new Map();
const positional = [];
for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
        const [k, v] = a.slice(2).split('=');
        flags.set(k, v ?? argv[++i] ?? 'true');
    }
    else
        positional.push(a);
}
function repoRevision(root) {
    try {
        return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    }
    catch {
        return 'no-git';
    }
}
function dbPath() {
    return flags.get('db') ?? resolve('out/index.db');
}
function requireRepo() {
    const p = flags.get('repo') ?? positional[0];
    if (!p) {
        console.error('缺少 --repo <路径>');
        process.exit(1);
    }
    return resolve(p);
}
function cmdIndex() {
    const root = requireRepo();
    const repoId = flags.get('name') ?? basename(root);
    const revision = repoRevision(root);
    const db = openDb(dbPath(), true);
    clearIndex(db);
    const files = walkRepo(root);
    let chunkCount = 0;
    db.exec('BEGIN');
    for (const f of files) {
        const mod = moduleOf(f.path);
        insertFile(db, f, mod);
        const chunks = chunkFile(f);
        insertChunks(db, f, mod, chunks);
        chunkCount += chunks.length;
    }
    db.exec('COMMIT');
    writeMeta(db, { repoPath: root, repoId, revision, indexedAt: new Date().toISOString() });
    const map = buildRepoMap(repoId, revision, root, files);
    map.stats.chunks = chunkCount;
    mkdirSync('out', { recursive: true });
    writeFileSync(join('out', 'repomap.json'), JSON.stringify(map, null, 2));
    writeFileSync(join('out', 'repomap.md'), repoMapToMarkdown(map));
    console.log(`索引完成 ${repoId}@${revision}`);
    console.log(`  文件 ${files.length} · 代码块 ${chunkCount} · 模块 ${map.modules.length}`);
    console.log(`  产物 out/repomap.json, out/repomap.md`);
}
function cmdMap() {
    const file = resolve('out/repomap.json');
    const map = JSON.parse(readFileSync(file, 'utf8'));
    if (flags.get('format') === 'md') {
        console.log(repoMapToMarkdown(map));
        return;
    }
    console.log(`${map.repoId}@${map.revision}  ${map.modules.length} 模块 / ${map.stats.files} 文件`);
    for (const m of map.modules) {
        console.log(`- ${m.name.padEnd(12)} ${m.layer.padEnd(6)} ${String(m.fileCount).padStart(3)} 文件  ${m.summary.slice(0, 40)}`);
    }
}
async function cmdAsk() {
    const question = positional[0];
    if (!question) {
        console.error('用法: codedigger ask "<问题>" --repo <路径>');
        process.exit(1);
    }
    const root = requireRepo();
    const db = openDb(dbPath(), false);
    const meta = readMeta(db);
    if (!meta.repoPath) {
        console.error('索引不存在，请先运行 index');
        process.exit(1);
    }
    const card = await answerQuestion({
        db,
        repoRoot: root,
        repoId: meta.repoId,
        revision: meta.revision,
        question,
        model: await pickModel(),
    });
    if (flags.get('json')) {
        console.log(JSON.stringify(card, null, 2));
    }
    else {
        console.log(cardToText(card));
    }
}
async function cmdEval() {
    const root = requireRepo();
    const db = openDb(dbPath(), false);
    const meta = readMeta(db);
    const suitePath = flags.get('suite') ?? 'eval/questions.json';
    const suite = JSON.parse(readFileSync(suitePath, 'utf8'));
    const evalModel = await pickModel();
    const results = [];
    for (const item of suite) {
        const card = await answerQuestion({
            db, repoRoot: root, repoId: meta.repoId, revision: meta.revision,
            question: item.question, model: evalModel,
        });
        const paths = card.references.map((r) => r.path);
        if (item.expectNone) {
            const pass = card.answerStatus === 'miss' && paths.length === 0;
            results.push({ id: item.id, question: item.question, status: card.answerStatus, hitRecall: 1, citationOk: 1, pass, detail: card.overview.slice(0, 60) });
            continue;
        }
        const recall = item.expectAny.filter((p) => paths.includes(p)).length / item.expectAny.length;
        const citationOk = card.references.length > 0 ? card.references.filter((r) => r.startLine > 0).length / card.references.length : 0;
        const pass = recall > 0 && card.answerStatus !== 'miss';
        results.push({
            id: item.id, question: item.question, status: card.answerStatus,
            hitRecall: recall, citationOk, pass,
            detail: paths.slice(0, 3).join(', ') || '无出处',
        });
    }
    const passCount = results.filter((r) => r.pass).length;
    const avgRecall = results.reduce((n, r) => n + r.hitRecall, 0) / results.length;
    const lines = [
        `# 评估结果 ${meta.repoId}@${meta.revision}`,
        '',
        `用例 ${results.length} · 通过 ${passCount} · 召回均值 ${(avgRecall * 100).toFixed(1)}%`,
        '',
        '| 用例 | 状态 | 召回 | 结果 | 命中出处 |',
        '|---|---|---|---|---|',
        ...results.map((r) => `| ${r.id} | ${r.status} | ${(r.hitRecall * 100).toFixed(0)}% | ${r.pass ? '通过' : '未通过'} | ${r.detail} |`),
        '',
    ];
    mkdirSync('out', { recursive: true });
    writeFileSync(join('out', 'eval-report.md'), lines.join('\n'));
    writeFileSync(join('out', 'eval-report.json'), JSON.stringify(results, null, 2));
    console.log(lines.join('\n'));
}
async function pickModel() {
    const choice = flags.get('model');
    const baseUrl = process.env.CODEDIGGER_LOCAL_URL ?? 'http://127.0.0.1:8080/v1';
    const name = process.env.CODEDIGGER_LOCAL_MODEL ?? 'qwen2.5-0.5b-instruct';
    if (choice === 'extractive')
        return new ExtractiveModel();
    if (choice === 'local')
        return new LocalModel(name, baseUrl);
    const auto = await modelAuto();
    if (auto instanceof ExtractiveModel) {
        console.error('（未检测到本机 llama-server，回退到确定性桩；启动方式见 README「本地模型」）');
    }
    return auto;
}
async function cmdServe() {
    const root = requireRepo();
    const db = openDb(dbPath(), false);
    const meta = readMeta(db);
    if (!meta.repoPath) {
        console.error('索引不存在，请先运行 index');
        process.exit(1);
    }
    const port = Number(flags.get('port') ?? 4173);
    const model = await pickModel();
    const url = await startServer({
        db, repoRoot: root, revision: meta.revision, repoId: meta.repoId, model,
        webRoot: resolve('web'), port, mapFile: resolve('out/repomap.json'),
    });
    console.log(`码探本地服务已启动 ${url}
  仓库 ${meta.repoId}@${meta.revision} · 模型 ${model.id}
  Ctrl+C 结束`);
}
async function main() {
    switch (command) {
        case 'serve': return cmdServe();
        case 'index': return cmdIndex();
        case 'map': return cmdMap();
        case 'ask': return cmdAsk();
        case 'eval': return cmdEval();
        default:
            console.log('用法: codedigger <index|map|ask|eval> [--repo 路径] [--db 路径]');
    }
}
main().catch((err) => {
    console.error(err);
    process.exit(1);
});
