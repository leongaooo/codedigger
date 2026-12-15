#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkRepo, moduleOf } from '../index/walk.js';
import { chunkFile, type Chunk } from '../index/chunk.js';
import { buildRepoMap, repoMapToMarkdown } from '../index/repoMap.js';
import { openDb, clearIndex, insertChunks, insertFile, writeMeta, readMeta } from '../store/db.js';
import { answerQuestion, cardToText } from '../answer/assemble.js';
import { startMultiServer, startServer } from '../server/index.js';
import { openRegistry, listAccesses, removeAccess, listOrphanRepos, listReady, totalUsage } from '../store/registry.js';
import { RepoManager, DEFAULT_LIMITS } from '../repo/manage.js';
import { ExtractiveModel } from '../model/adapter.js';
import { LocalModel, modelAuto } from '../model/local.js';
import { repoMapToVisualSpec } from '../visual/spec.js';
import { collectFacts } from '../judge/facts.js';
import { buildBoard, loadIndexed, readCachedBoard, writeCachedBoard } from '../board/build.js';
import { collectConsensus } from '../judge/consensus.js';
import { recordSnapshot, readSnapshots, starGrowth, listTracked } from '../judge/snapshots.js';
import type { JudgeFacts } from '../judge/facts.js';
import { buildCard, cardToMarkdown } from '../judge/card.js';
import type { JudgeCard } from '../judge/card.js';
import { buildBrief } from '../judge/brief.js';
import { RULES_VERSION } from '../judge/version.js';
import type { RepoBrief } from '../judge/brief.js';
import { renderCardPage, renderIndexPage } from '../cards/page.js';
import { renderComparePage, renderCompareIndex, coreVerdict, readableName } from '../cards/compare.js';
import { renderReportPage } from '../cards/report.js';
import { renderHoursPage } from '../cards/hours.js';
import { renderStatsPage } from '../cards/stats.js';
import type { CompareSide } from '../cards/compare.js';
import type { IndexItem, CardPageInput } from '../cards/page.js';
import type { AnswerCard, RepoMap } from '../schema/types.js';

const argv = process.argv.slice(2);
const command = argv[0];
const flags = new Map<string, string>();
const positional: string[] = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    flags.set(k, v ?? argv[++i] ?? 'true');
  } else positional.push(a);
}

function repoRevision(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return 'no-git';
  }
}

function dbPath(): string {
  return flags.get('db') ?? resolve('out/index.db');
}

function requireRepo(): string {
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
  const revision = flags.get('revision') ?? repoRevision(root);
  const outDir = resolve(flags.get('out') ?? 'out');
  const db = openDb(dbPath(), true);
  clearIndex(db);

  // 索引不把全仓源码常驻内存：逐文件读 → 切块 → 落盘 → 丢弃。
  // 之前是 walkRepo 一次性读完所有 text 再逐文件处理，2 万文件的仓库光源码就吃掉几个 G。
  const files = walkRepo(root, { keepText: false });
  let chunkCount = 0;
  db.exec('BEGIN');
  for (const f of files) {
    const mod = moduleOf(f.path);
    insertFile(db, f, mod);
    let chunks: Chunk[] = [];
    try {
      const text = readFileSync(f.absPath, 'utf8');
      chunks = chunkFile({ ...f, text });
    } catch {
      /* 读不到就只记文件，不编造块 */
    }
    insertChunks(db, f, mod, chunks);
    chunkCount += chunks.length;
  }
  db.exec('COMMIT');
  writeMeta(db, { repoPath: root, repoId, revision, indexedAt: new Date().toISOString() });

  const map = buildRepoMap(repoId, revision, root, files);
  map.stats.chunks = chunkCount;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'repomap.json'), JSON.stringify(map, null, 2));
  writeFileSync(join(outDir, 'repomap.md'), repoMapToMarkdown(map));

  console.log(`索引完成 ${repoId}@${revision}`);
  console.log(`  文件 ${files.length} · 代码块 ${chunkCount} · 模块 ${map.modules.length}`);
  console.log(`  产物 ${join(outDir, 'repomap.json')}`);
}

function cmdMap() {
  const file = resolve('out/repomap.json');
  const map = JSON.parse(readFileSync(file, 'utf8')) as RepoMap;
  if (flags.get('format') === 'md') {
    console.log(repoMapToMarkdown(map));
    return;
  }
  console.log(`${map.repoId}@${map.revision}  ${map.modules.length} 模块 / ${map.stats.files} 文件`);
  for (const m of map.modules) {
    console.log(`- ${m.name.padEnd(12)} ${m.layer.padEnd(6)} ${String(m.fileCount).padStart(3)} 文件  ${m.summary.slice(0, 40)}`);
  }
}

async function cmdJudge() {
  // 只重建卡片，不重新取外部数据：调模板时零 API 消耗。
  const fromFlag = flags.get('from');
  if (fromFlag) {
    const old = JSON.parse(readFileSync(resolve(fromFlag), 'utf8')) as JudgeFacts;
    const root = old.root;
    const files = walkRepo(root);
    const map = buildRepoMap(basename(root), repoRevision(root), root, files);
    // 外部数据沿用旧的，本地事实按当前规则重算：改判据后不用再打一次 GitHub。
    const facts = collectFacts(root, map, old.consensus, old.starGrowth);
    const card = buildCard(facts);
    const outPath = resolve(fromFlag);
    writeFileSync(outPath, JSON.stringify(facts, null, 2));
    writeFileSync(outPath.replace(/\.json$/, '.md'), cardToMarkdown(card));
    console.log(`重建 ${facts.repoId}@${facts.revision} → ${outPath.replace(/\.json$/, '.md')}`);
    return;
  }
  const root = requireRepo();
  // 老实现无条件读 cwd 下的 out/repomap.json，
  // 换个仓库跑就会把上一个仓库的模块数据套到新仓库头上。
  let map: RepoMap | null = null;
  const mapFlag = flags.get('map');
  if (mapFlag) {
    const cand = JSON.parse(readFileSync(resolve(mapFlag), 'utf8')) as RepoMap;
    if (cand.repoId === basename(root)) map = cand;
    else console.error(`注意：${mapFlag} 属于 ${cand.repoId}，与 --repo 不一致，改为现场重建`);
  }
  if (!map) {
    const files = walkRepo(root);
    map = buildRepoMap(basename(root), repoRevision(root), root, files);
  }
  const storeDir = resolve(flags.get('store') ?? 'out/snapshots');
  const consensus = await collectConsensus(root, flags.get('as'));
  if (consensus) recordSnapshot(storeDir, consensus);
  const base = collectFacts(root, map, consensus);
  const snaps = consensus?.repo ? readSnapshots(storeDir, consensus.repo) : [];
  const maintained = (base.health?.lastCommitDays ?? 999) <= 90;
  const facts = { ...base, starGrowth: starGrowth(snaps, maintained) };
  const outFile = resolve(flags.get('out') ?? 'out/judge.json');
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(facts, null, 2));

  const card = buildCard(facts);
  const mdFile = outFile.replace(/\.json$/, '.md');
  writeFileSync(mdFile, cardToMarkdown(card));
  console.log(`${facts.repoId}@${facts.revision}  ${facts.size.files} 文件 / ${facts.size.lines} 行 / ${facts.size.modules} 模块`);
  console.log(`形态: ${facts.shape}  ← ${facts.shapeEvidence.join('；')}`);
  const p = facts.pkg;
  if (p) console.log(`包: ${p.name ?? '-'}@${p.version ?? '-'}  ${p.kind}  运行时依赖 ${p.runtimeDeps.length}  peer ${p.peerDeps.length}`);
  const h = facts.health;
  if (h && !h.available) console.log(`健康: 不可评 —— ${h.reason}`);
  else if (h) console.log(`健康: 最近提交 ${h.lastCommitDays} 天前  90天 ${h.commits90d} 次  贡献者 ${h.contributors}（首位占 ${h.topContributorShare}%）  tag ${h.tagCount} 个 / ${h.majorVersions} 个大版本`);
  if (facts.core.foundation.length) {
    console.log('先读（地基）:');
    for (const m of facts.core.foundation) console.log(`  - ${m.name.padEnd(12)} ${String(m.lineCount).padStart(5)} 行  被 ${m.inDegree} 处引用  ${m.dir}`);
  }
  console.log('主体:');
  for (const m of facts.core.main) console.log(`  - ${m.name.padEnd(12)} ${String(m.lineCount).padStart(5)} 行  ${m.fileCount} 文件  ${m.summary.slice(0, 34)}`);
  if (facts.core.entries.length) {
    console.log('入口:');
    for (const e of facts.core.entries) console.log(`  - ${e.path}  (${e.module})`);
  }
  if (facts.files.key.length) {
    console.log('关键文件（被引用最多）:');
    for (const f of facts.files.key.slice(0, 5)) console.log(`  - ${f.path.padEnd(34)} ${String(f.lines).padStart(5)} 行  被 ${f.inDegree} 处引用  引用 ${f.outDegree} 处`);
  }
  for (const w of facts.warnings) console.log(`! ${w}`);
  console.log(`→ ${outFile}  |  ${mdFile}`);
}

function cmdVisual() {
  // 输出 AI Graph 的 VisualSpec：让仓库结构图变成可校验、可复现的产物，
  // 而不是前端临时拼的一堆 div。图由 ai-graph 仓库编译，这里只负责把事实写成 spec。
  const root = requireRepo();
  const repoId = flags.get('name') ?? basename(root);
  const revision = flags.get('revision') ?? repoRevision(root);
  const files = walkRepo(root);
  const map = buildRepoMap(repoId, revision, root, files);
  const mapText = `${JSON.stringify(map, null, 2)}\n`;
  const outDir = resolve(flags.get('out-dir') ?? 'out');
  mkdirSync(outDir, { recursive: true });
  const mapFile = join(outDir, 'repomap.json');
  writeFileSync(mapFile, mapText);
  // spec 里的出处写成相对路径 sources/repomap.json，所以这份文件在输出目录里也要有一份同名副本，
  // 让 ai-graph 的校验能按 spec 所在目录读到它——否则 spec 搬到别的机器就校验不过。
  mkdirSync(join(outDir, 'sources'), { recursive: true });
  writeFileSync(join(outDir, 'sources', 'repomap.json'), mapText);
  const spec = repoMapToVisualSpec(map, mapText, {
    // 出参要能给别人看：出处写成仓库内的相对路径（sources/repomap.json）。
    // 以前默认拼 file://<构建机绝对路径>，部署后页面上会露出 /tmp/gen 这种本机路径，
    // 读者照着它找不到任何东西——等于把"可回指源码"这条承诺作废。
    mapUri: flags.get('map-uri') ?? 'sources/repomap.json',
    date: new Date().toISOString().slice(0, 10),
  });
  const specFile = join(outDir, `${String(spec.id)}.visual.json`);
  writeFileSync(specFile, `${JSON.stringify(spec, null, 2)}\n`);
  console.log(`${specFile}\n${map.modules.length} 模块 / ${map.edges.length} 依赖 / ${(spec.view as { elements: unknown[] }).elements.length} 可见元素`);

  // --render <ai-graph 仓库路径>：构建期调对方的编译器出 SVG。
  // 运行时仍然零依赖——这里只在生成静态资源时用一次 ai-graph。
  const aiGraph = flags.get('render');
  if (!aiGraph) return;
  const graphRoot = resolve(aiGraph);
  const compileDir = join(outDir, 'out');
  const result = spawnSync('node', ['tools/runtime/cli.mjs', 'compile', specFile, compileDir, 'both'], {
    cwd: graphRoot, encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error(`编译失败（${graphRoot}）：\n${result.stdout ?? ''}${result.stderr ?? ''}`);
    process.exit(1);
  }
  // 静态资源按 repoId 命名，前端 fetch(api/map) 拿到 repoId 后直接拼。
  const slug = String(map.repoId).replace(/[^\w.-]+/g, '__').replace(/^_+|_+$/g, '');
  const here = dirname(fileURLToPath(import.meta.url));
  const assetDir = resolve(here, '..', '..', 'web', 'assets', 'maps');
  mkdirSync(assetDir, { recursive: true });
  let copied = 0;
  for (const [variant, suffix] of [['desktop', ''], ['mobile', '.mobile']] as const) {
    const from = join(compileDir, `${String(spec.id)}${suffix}.svg`);
    if (!existsSync(from)) continue;
    copyFileSync(from, join(assetDir, `${slug}${suffix}.svg`));
    copied += 1;
  }
  console.log(`渲染 ${copied} 个 SVG → ${assetDir}/${slug}{,.mobile}.svg`);

  // 同时产出一个"展台"：静态 SVG 是印刷品，这份 HTML 是产品里第一眼看到的东西。
  // 两者内容等价，只是后者有光、有呼吸、能被鼠标挑起来。
  // 两套展台：桌面与移动各出一版。手机不是把桌面图缩一缩——编码维度不同，
  // 桌面用高度，手机用宽度（铺满屏，56% 就是屏幕一半），所以必须各生成一份。
  // 第三份：剖面。地景说"哪个模块最重"，剖面说"分几层、每层里谁占大头"，
  // 两个问题不一样，所以不是同一张图换个皮肤，是两种产物并存。
  for (const [profile, suffix] of [['desktop', '.stage.html'], ['mobile', '.stage.mobile.html'], ['section', '.stage.section.html']]) {
    const r = spawnSync('node', ['tools/runtime/cli.mjs', 'stage', specFile, join(assetDir, `${slug}${suffix}`), profile], {
      cwd: graphRoot, encoding: 'utf8',
    });
    if (r.status === 0) console.log(`展台 → ${assetDir}/${slug}${suffix}`);
    else console.warn(`展台（${profile}）生成跳过：${r.stderr?.trim() ?? ''}`);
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
  } else {
    console.log(cardToText(card));
  }
}

async function cmdEval() {
  const root = requireRepo();
  const db = openDb(dbPath(), false);
  const meta = readMeta(db);
  const suitePath = flags.get('suite') ?? 'eval/questions.json';
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as {
    id: string; question: string; expectAny: string[]; expectNone?: boolean;
  }[];
  const evalModel = await pickModel();
  const mapPath = resolve('out/repomap.json');
  const evalMap = existsSync(mapPath) ? (JSON.parse(readFileSync(mapPath, 'utf8')) as RepoMap) : undefined;
  const results: {
    id: string; question: string; status: string; hitRecall: number; citationOk: number;
    pass: boolean; detail: string;
  }[] = [];

  for (const item of suite) {
    const card: AnswerCard = await answerQuestion({
      db, repoRoot: root, repoId: meta.repoId, revision: meta.revision,
      question: item.question, model: evalModel, map: evalMap,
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
  if (choice === 'extractive') return new ExtractiveModel();
  if (choice === 'local') return new LocalModel(name, baseUrl);
  const auto = await modelAuto();
  if (auto instanceof ExtractiveModel) {
    console.error('（未检测到本机 llama-server，回退到确定性桩；启动方式见 README「本地模型」）');
  }
  return auto;
}

async function cmdServe() {
  const dataDir = flags.get('data');
  if (dataDir) {
    const port = Number(flags.get('port') ?? 4173);
    const model = await pickModel();
    const url = await startMultiServer({
      dataDir: resolve(dataDir),
      indexPath: resolve(flags.get('self') ?? 'dist/cli/index.js'),
      webRoot: resolve('web'),
      port,
      model,
      ttlDays: Number(flags.get('ttl-days') ?? 7),
      maxAgeDays: Number(flags.get('max-age-days') ?? 30),
      maxReposPerSid: Number(flags.get('max-repos') ?? DEFAULT_LIMITS.maxReposPerSid),
    });
    console.log(`码探服务（多仓库）已启动 ${url}
  数据目录 ${resolve(dataDir)} · 模型 ${model.id}
  配额 每会话 ${flags.get('max-repos') ?? DEFAULT_LIMITS.maxReposPerSid} 个仓库 · 有效期 ${flags.get('ttl-days') ?? 7} 天（上限 ${flags.get('max-age-days') ?? 30} 天）
  Ctrl+C 结束`);
    return;
  }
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

function cmdGc() {
  const dataDir = resolve(flags.get('data') ?? 'data');
  const ttlMs = Number(flags.get('ttl-days') ?? 7) * 86400000;
  const maxAgeMs = Number(flags.get('max-age-days') ?? 30) * 86400000;
  const globalLimit = Number(flags.get('global-gb') ?? 20) * 1024 * 1024 * 1024;
  const registry = openRegistry(join(dataDir, 'registry.db'));
  const manager = new RepoManager(registry, { dataDir, indexPath: resolve('dist/cli/index.js') });
  const now = Date.now();
  const removed: string[] = [];

  for (const a of listAccesses(registry)) {
    const stale = now - a.last_access > ttlMs || now - a.created_at > maxAgeMs;
    if (stale) {
      removeAccess(registry, a.repo_id, a.sid);
      removed.push(`${a.repo_id}(过期)`);
    }
  }
  for (const repo of listOrphanRepos(registry)) {
    manager.removeRepo(repo.id);
    removed.push(`${repo.owner}/${repo.name}(无归属)`);
  }
  let usage = totalUsage(registry);
  if (usage.bytes > globalLimit) {
    const oldest = listAccesses(registry).sort((x, y) => x.last_access - y.last_access);
    for (const a of oldest) {
      if (usage.bytes <= globalLimit * 0.8) break;
      removeAccess(registry, a.repo_id, a.sid);
      if (!listAccesses(registry).some((x) => x.repo_id === a.repo_id)) manager.removeRepo(a.repo_id);
      removed.push(`${a.repo_id}(容量回收)`);
      usage = totalUsage(registry);
    }
  }
  const after = totalUsage(registry);
  const line = JSON.stringify({
    at: new Date().toISOString(), removed: removed.length, ids: removed.slice(0, 50),
    repos: after.repos, bytes: after.bytes,
  });
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  writeFileSync(join(dataDir, 'logs', 'gc.log'), `${line}\n`, { flag: 'a' });
  console.log(line);
}

/**
 * 记一条 star 快照。每天跑一次即可，同一天重复跑不会重复计数。
 * 支持直接给路径，也支持 --discover 扫一层目录（服务器上按仓库目录批量采）。
 */
async function cmdBoard() {
  const poolDir = resolve(flags.get('pool') ?? 'boards');
  const tag = flags.get('tag') ?? 'animation';
  const outDir = resolve(flags.get('out') ?? 'out');
  const snapDir = resolve(flags.get('store') ?? 'out/snapshots');
  const localRoot = flags.get('local-root');
  const judgeDir = flags.get('judge-dir');

  const indexed = loadIndexed(poolDir, tag, { judgeDir, localRoot });
  // 上次结果兜底：抓不到就沿用旧值
  const prev = readCachedBoard(outDir, tag);

  const board = await buildBoard(poolDir, tag, snapDir, indexed, prev);
  writeCachedBoard(outDir, board);
  console.log(`${board.title} · ${board.total} 个仓库 · 刷新于 ${board.refreshedAt}`);
  for (const g of board.groups) {
    console.log(`  ${g.key.padEnd(8)} ${String(g.entries.length).padStart(2)} 个`);
    for (const e of g.entries) {
      console.log(`    ${e.name.padEnd(24)} ${String(e.stars ?? '-').padStart(7)} star · 90天 ${String(e.commits90d ?? '-').padStart(4)} 提交 · ${String(e.contributors ?? '-').padStart(3)} 贡献者`);
    }
  }
}

async function cmdSnap() {
  const storeDir = resolve(flags.get('store') ?? 'out/snapshots');
  const roots: string[] = positional.map((p) => resolve(p));

  // 服务端存的是解压后的源码，没有 .git，按路径采不了。
  // 直接从 registry 读 owner/name，采集不依赖本地仓库。
  const regPath = flags.get('registry');
  if (regPath) {
    const db = openRegistry(resolve(regPath));
    const rows = db.prepare("select owner, name from repos where status = 'ready'").all() as { owner: string; name: string }[];
    let n = 0;
    for (const r of rows) {
      const c = await collectConsensus(process.cwd(), `${r.owner}/${r.name}`);
      if (!c.available) {
        console.log(`跳过 ${r.owner}/${r.name}：${c.reason ?? '取不到数据'}`);
        continue;
      }
      recordSnapshot(storeDir, c);
      const snaps = readSnapshots(storeDir, `${r.owner}/${r.name}`);
      const g = starGrowth(snaps, true);
      console.log(`${r.owner}/${r.name}  ${c.stars} star${g ? ` · 近 ${g.days} 天 ${g.delta >= 0 ? '+' : ''}${g.delta}` : ` · ${snaps.length} 条样本`}`);
      n++;
    }
    console.log(`已记录 ${n}/${rows.length} 个仓库 → ${storeDir}`);
    return;
  }

  const discover = flags.get('discover');
  if (discover) {
    const base = resolve(discover);
    if (existsSync(base)) {
      for (const name of readdirSync(base)) {
        const dir = join(base, name);
        try {
          if (existsSync(join(dir, '.git'))) roots.push(dir);
        } catch {
          /* 不是目录就跳过 */
        }
      }
    }
  }

  if (roots.length === 0) {
    if (flags.get('list')) {
      const tracked = listTracked(storeDir);
      console.log(tracked.length === 0 ? '还没有任何快照' : tracked.join('\n'));
      return;
    }
    console.error('用法: codedigger snap <仓库路径...> [--discover 目录] [--store 快照目录]');
    process.exit(1);
  }

  let ok = 0;
  for (const root of roots) {
    const c = await collectConsensus(root);
    if (!c.available) {
      console.log(`跳过 ${root}：${c.reason ?? '取不到外部数据'}`);
      continue;
    }
    recordSnapshot(storeDir, c);
    const snaps = readSnapshots(storeDir, c.repo as string);
    const g = starGrowth(snaps, true);
    const tail = g ? ` · 近 ${g.days} 天 ${g.delta >= 0 ? '+' : ''}${g.delta}（${snaps.length} 条样本）` : ` · ${snaps.length} 条样本`;
    console.log(`${c.repo}  ${c.stars} star${tail}`);
    ok++;
  }
  console.log(`已记录 ${ok}/${roots.length} 个仓库 → ${storeDir}`);
}

/**
 * 生成公开判定卡库：把 registry 里所有 ready 的仓库渲染成静态 HTML。
 *
 * 为什么放 CLI 而不是服务端路由：判定要读整个仓库、建引用图，vite 这种
 * 两千文件的仓库一次要几十秒。挂在请求路径上会把首屏拖死，所以离线生成、
 * 线上只发文件。缓存按仓库 sha 比对，仓库没变就不重算。
 */
async function cmdCards() {
  const dbFile = resolve(flags.get('db') ?? 'out/registry.db');
  const outDir = resolve(flags.get('out') ?? 'web/cards');
  const cacheDir = resolve(flags.get('cache') ?? 'out/cards-cache');
  const origin = (flags.get('origin') ?? 'https://codedigger.leongao.me').replace(/\/+$/, '');
  const only = flags.get('only');

  const db = openRegistry(dbFile);
  const repos = listReady(db).filter((r) => !only || `${r.owner}/${r.name}` === only);
  if (!repos.length) {
    console.log('registry 里没有 ready 的仓库');
    return;
  }

  mkdirSync(outDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  // 判定规则一改，旧缓存就是错的（sha 没变但结论应该变）。
  // 版本号放在 judge/version.ts，服务端复用同一份卡缓存时也要认它。

  const reposRoot = flags.get('repos') ? resolve(flags.get('repos') as string) : null;

  const generatedAt = new Date().toISOString().slice(0, 10);
  const indexItems: IndexItem[] = [];
  const packedByTag = new Map<string, { side: CompareSide }>();
  // 卡页要写"读完这张，下一步"，就得知道全部 65 张的投入——所以先攒齐再落盘，
  // 不能像以前那样边算边写（写到第一张时，后面 64 张的时间还不知道）。
  const cardJobs: { file: string; minutes: number; input: CardPageInput }[] = [];
  let ok = 0;

  for (const repo of repos) {
    const tag = `${repo.owner}/${repo.name}`;
    const cacheFile = join(cacheDir, `${repo.id}.json`);
    // 外部元数据在循环入口就读一次：判定时复用它当 consensus，写 data.json 时也要用
    // （版本、star、最近推送）。命中缓存时不重算 facts，只能从这里拿。
    const extPath = join(cacheDir, `${repo.id}.ext.json`);
    let extCached: { sha?: string; at?: number; data?: any } | null = null;
    try {
      extCached = existsSync(extPath) ? JSON.parse(readFileSync(extPath, 'utf8')) : null;
    } catch {
      extCached = null;
    }
    const extFresh =
      !!extCached && !!extCached.sha && !!repo.sha && extCached.sha === repo.sha && Date.now() - (extCached.at ?? 0) < 6 * 3600e3;
    let packed: { v?: number; sha: string | null; card: JudgeCard; brief: RepoBrief; size: { files: number; lines: number; modules: number } } | null = null;

    if (existsSync(cacheFile)) {
      try {
        const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
        // sha 一致才复用：仓库更新过就必须重算，否则页面在讲旧代码
        if (cached.v === RULES_VERSION && cached.sha && repo.sha && cached.sha === repo.sha) packed = cached;
      } catch {
        /* 缓存坏了当没有 */
      }
    }

    if (!packed) {
      try {
        // registry.dir 存的是这台仓库的产物目录（index.db / repomap.json 都在里面），
        // 真正的源码在它下面的 src/。拿产物目录当根去扫描，会漏掉 go.mod、README 这些
        // 决定"是不是库、怎么装"的文件，判定会整体跑偏。
        // 换机器复算时 registry 里存的仍是原机器的绝对路径；--repos 允许指向本机副本。
        const base = reposRoot ? join(reposRoot, repo.id) : repo.dir;
        const root = existsSync(join(base, 'src')) ? join(base, 'src') : base;
        if (!existsSync(root)) {
          console.log(`跳过 ${tag}：目录不存在 ${root}`);
          continue;
        }
        const files = walkRepo(root);
        // 用 owner/name 做标识：vite 的包名是 @vitejs/vite-monorepo，
        // 拿包名当主语，读者根本认不出这是哪个仓库。
        const map = buildRepoMap(`${repo.owner}/${repo.name}`, repoRevision(root), root, files);
        // 外部元数据（GitHub star/推送、npm 发布时间）单独缓存一层：
        // 它跟"判定规则改不改"无关，却要看网络和限额。以前混在 verdict 缓存里，
        // 一升规则版本 65 个仓库全部重打 GitHub，匿名额度一次就打光，
        // 下次跑就有一半卡片变成"活跃度无法核实"。按 sha + 6 小时复用。
        const extFile = extPath;
        let consensus: Awaited<ReturnType<typeof collectConsensus>> | null = null;
        if (extFresh && extCached?.data) consensus = extCached.data;
        if (!consensus) {
          try {
            // 必须显式传 owner/name：镜像源 clone 下来的仓库没有 .git，
            // 让它在本地找 remote 会永远拿不到 star / 推送时间，活跃度那条就废了。
            consensus = await collectConsensus(root, `${repo.owner}/${repo.name}`);
            if (consensus && (consensus.available || consensus.publishing)) {
              writeFileSync(extFile, JSON.stringify({ sha: repo.sha, at: Date.now(), data: consensus }));
              // 本轮刚采到的要立刻回填，否则 data.json 里这一轮全是 null，
              // 得等下一次重跑才生效（缓存命中时入口那行才读得到）。
              extCached = { sha: repo.sha ?? undefined, at: Date.now(), data: consensus };
            }
          } catch {
            // 拿不到外部元数据不影响判定：活跃度那一条会自己降级成"无法核实"
            consensus = null;
          }
        }
        const facts = collectFacts(root, map, consensus ?? undefined);
        const card = buildCard(facts);
        const brief = buildBrief(facts, card);
        packed = { v: RULES_VERSION, sha: repo.sha, card, brief, size: facts.size };
        // 拿不到外部元数据时不要把结果写进缓存：否则一次限流会把"活跃度无法核实"
        // 钉死在这张卡上，直到仓库下一次提交才会重算。宁可下次再请求一次。
        if (consensus && consensus.available) {
          writeFileSync(cacheFile, JSON.stringify(packed, null, 2));
        }
      } catch (error) {
        console.log(`跳过 ${tag}：${(error as Error).message}`);
        continue;
      }
    }

    // 把判定依据里出现过的文件开头若干行读出来，卡片上就能展开"它读到的原文"。
    // 只读前 30 行：够看出这是什么文件，又不会让页面变成源码阅读器。
    const snippetPaths = Array.from(
      new Set(
        [...packed.brief.lines, ...packed.card.sections.flatMap((sec) => sec.lines)]
          .map((l) => l.evidence)
          .filter(
            (e): e is string =>
              !!e && /\.(ts|tsx|js|jsx|mjs|cjs|go|rs|java|py|kt|kts|rb|php|cs|c|h|cpp|hpp|swift)$/i.test(e),
          ),
      ),
    ).slice(0, 6);
    const repoRoot = existsSync(join(repo.dir, 'src')) ? join(repo.dir, 'src') : repo.dir;
    const snippets: Record<string, string[]> = {};
    for (const rel of snippetPaths) {
      try {
        const text = readFileSync(join(repoRoot, rel), 'utf8');
        const head = text.split(/\r?\n/).slice(0, 30);
        if (head.join('').trim()) snippets[rel] = head;
      } catch {
        /* 读不到就不展开，页面不编造内容 */
      }
    }

    const file = join(outDir, `${repo.owner}-${repo.name}.html`);
    cardJobs.push({
      file,
      minutes: packed.card.route?.coreMinutes ?? 0,
      input: {
        owner: repo.owner,
        name: repo.name,
        brief: packed.brief,
        card: packed.card,
        size: packed.size,
        snippets,
        origin,
        generatedAt,
        revision: repo.sha,
      },
    });
    packedByTag.set(tag, {
      side: {
        owner: repo.owner,
        name: repo.name,
        shape: packed.card.shape,
        revision: repo.sha ?? '',
        brief: packed.brief,
        size: packed.size,
        ext: extCached?.data
          ? {
              version: extCached.data.publishing?.latest ?? null,
              publishedDays: extCached.data.publishing?.publishedDays ?? null,
              stars: extCached.data.stars ?? null,
              pushedDays: extCached.data.pushedDays ?? null,
            }
          : null,
        route: packed.card.route
          ? {
              coreLines: packed.card.route.coreLines,
              coreMinutes: packed.card.route.coreMinutes,
              keyPath: packed.card.route.steps[0]?.path ?? '—',
              keyLines: packed.card.route.steps[0]?.lines ?? 0,
            }
          : null,
      },
    });
    indexItems.push({
      owner: repo.owner,
      name: repo.name,
      headline: packed.card.headline,
      firstClaim: packed.brief.lines[0]?.claim ?? '',
      files: packed.size.files,
      lines: packed.size.lines,
      shape: packed.card.shape,
    });
    ok++;
    console.log(`✓ ${tag} → ${file}`);
  }

  // 对读配对先算出来，只算不写：卡页下面就要落盘，而卡页要挂「和谁并排读」的入口。
  // 页面生成本身仍留在后面，顺序是"先配对 → 写卡页 → 写对读页"。
  const pairSpec = (flags.get('pairs') ?? 'express,fastify;lodash,moment;preact,core;alpine,jquery;zustand,mobx;hono,express;rollup,esbuild;solid,preact;zustand,valtio;dayjs,date-fns;express,fastapi;axios,ky;core,svelte;tailwindcss,unocss;ofetch,axios;fresh,nuxt;prisma,drizzle-orm;react,preact;biome,prettier;nest,express').trim();
  const pairByName = new Map<string, { tag: string; side: CompareSide }>();
  for (const [tag, v] of packedByTag) pairByName.set(v.side.name, { tag, side: v.side });
  const pairSpecs = pairSpec
    .split(';')
    .map((g) => g.split(',').map((n) => n.trim()).filter(Boolean))
    .filter((g) => g.length === 2);
  const validPairs: { slug: string; na: string; nb: string; A: { tag: string; side: CompareSide }; B: { tag: string; side: CompareSide } }[] = [];
  const pairsByRepo = new Map<string, { slug: string; other: string }[]>();
  for (const [na, nb] of pairSpecs) {
    const A = pairByName.get(na);
    const B = pairByName.get(nb);
    if (!A || !B) {
      console.log(`跳过对读 ${na} vs ${nb}：卡库里没有${!A ? ' ' + na : ''}${!B ? ' ' + nb : ''}`);
      continue;
    }
    const slug = `${A.side.owner}-${A.side.name}-vs-${B.side.owner}-${B.side.name}`;
    validPairs.push({ slug, na, nb, A, B });
    const ka = `${A.side.owner}/${A.side.name}`;
    const kb = `${B.side.owner}/${B.side.name}`;
    pairsByRepo.set(ka, [...(pairsByRepo.get(ka) ?? []), { slug, other: readableName(B.side) }]);
    pairsByRepo.set(kb, [...(pairsByRepo.get(kb) ?? []), { slug, other: readableName(A.side) }]);
  }

  // 卡页落盘：按投入排序后，为每张挑"前后各两张"作为下一步。
  // 只按时间相邻，不按"相关度"编造关系——同档位的卡本来就适合接着读。
  const ordered = [...cardJobs].sort((a, b) => a.minutes - b.minutes || a.input.name.localeCompare(b.input.name));
  ordered.forEach((job, i) => {
    const near = [ordered[i - 2], ordered[i - 1], ordered[i + 1], ordered[i + 2]].filter(
      (x): x is (typeof ordered)[number] => !!x && x.minutes > 0,
    );
    writeFileSync(
      job.file,
      renderCardPage({
        ...job.input,
        nextSteps: near.slice(0, 4).map((n) => ({
          owner: n.input.owner,
          name: n.input.name,
          minutes: n.minutes,
        })),
        compareWith: pairsByRepo.get(`${job.input.owner}/${job.input.name}`) ?? [],
      }),
    );
  });

  // 对读页：两份卡并排。只做同类的组合——跨类摆在一起，数字可比但结论不可比，
  // 那会给人一种"我替你比过了"的错觉。
  // 对读只挑「同类、读者真会纠结」的组合：一个框架选型、一个工具取舍、一个老库对照、一个 DOM 操作方式
  const compareLinks: { slug: string; a: string; b: string; verdict: string }[] = [];
  const compareDir = join(outDir, 'compare');
  if (pairSpecs.length) mkdirSync(compareDir, { recursive: true });
  for (const { slug, na, nb, A, B } of validPairs) {
    writeFileSync(join(compareDir, `${slug}.html`), renderComparePage(A.side, B.side, origin, generatedAt));
    compareLinks.push({ slug, a: readableName(A.side), b: readableName(B.side), verdict: coreVerdict(A.side, B.side) });
    console.log(`⇄ ${na} vs ${nb} → ${join(compareDir, `${slug}.html`)}`);
  }

  // 对读目录：20 组并排读的入口。之前只有首页散着几个链接，
  // 想找"这两个是不是已经比过了"没有地方可查。
  if (compareLinks.length) {
    writeFileSync(join(compareDir, 'index.html'), renderCompareIndex(compareLinks, origin, generatedAt));
    console.log(`⇄ 对读目录 → ${join(compareDir, 'index.html')}（${compareLinks.length} 组）`);
  }

  // 横向体检：18 张卡放一起才看得出规律，单张卡看不出。
  writeFileSync(
    join(outDir, 'report.html'),
    renderReportPage(
      [...packedByTag.values()].map(({ side }) => ({
        owner: side.owner,
        name: side.name,
        shape: side.shape,
        files: side.size.files,
        lines: side.size.lines,
        modules: side.size.modules,
        brief: side.brief,
        coreLines: side.route?.coreLines ?? null,
        coreMinutes: side.route?.coreMinutes ?? null,
      })),
      origin,
      generatedAt,
    ),
  );

  // 「这个周末读哪个」：把投入预算排成一条时间刻度。
  // 判定卡回答"怎么样"，这一页回答"我现在有 3 小时，能读完哪些"。
  writeFileSync(
    join(outDir, 'hours.html'),
    renderHoursPage(
      [...packedByTag.values()]
        .map(({ side }) => side)
        .filter((side) => side.route)
        .map((side) => ({
          owner: side.owner,
          name: side.name,
          lines: side.size.lines,
          coreLines: side.route?.coreLines ?? 0,
          coreMinutes: side.route?.coreMinutes ?? 0,
          keyPath: side.route?.keyPath ?? '—',
          keyLines: side.route?.keyLines ?? 0,
        })),
      origin,
      generatedAt,
    ),
  );

  // 「65 个仓库的数字」：把卡库当成一份数据集统计一次。
  // 单张卡说"它怎么样"，这一页说"65 个放在一起能看出什么"。
  writeFileSync(
    join(outDir, 'facts.html'),
    renderStatsPage(
      [...packedByTag.values()].map(({ side }) => {
        const firstClaim = side.brief.lines[0]?.claim ?? '';
        const dirMatch = /主体在 ([^，]+)，/.exec(firstClaim);
        const depMatch =
          /运行时依赖 (\d+) 个/.exec(side.brief.lines[2]?.claim ?? '') ??
          /会带进 (\d+) 个运行时依赖/.exec(side.brief.lines[2]?.claim ?? '') ??
          /同时装上 (\d+) 个 install_requires/.exec(side.brief.lines[2]?.claim ?? '');
        return {
          owner: side.owner,
          name: side.name,
          shape: side.shape,
          lines: side.size.lines,
          coreLines: side.route?.coreLines ?? 0,
          coreMinutes: side.route?.coreMinutes ?? 0,
          mainDir: dirMatch ? dirMatch[1].trim() : '',
          deps: depMatch ? Number(depMatch[1]) : null,
        };
      }),
      origin,
      generatedAt,
      RULES_VERSION,
    ),
  );

  // 卡库数据开放：65 张卡的五条判断本来就是结构化读出来的，把机器可读的那份也放出去。
  // 只放"事实 + 判断结论"，不放代码片段；附一句许可，别人做自己的统计不用来问。
  const dataset = {
    generator: '码探 CodeDigger',
    rulesVersion: RULES_VERSION,
    generatedAt,
    origin,
    license: 'CC BY 4.0（署名：码探 CodeDigger / codedigger.leongao.me）',
    count: indexItems.length,
    repos: [...packedByTag.values()].map(({ side }) => ({
      repo: `${side.owner}/${side.name}`,
      url: `https://github.com/${side.owner}/${side.name}`,
      card: `${origin}/cards/${side.owner}-${side.name}.html`,
      shape: side.shape,
      files: side.size.files,
      lines: side.size.lines,
      modules: side.size.modules,
      revision: side.revision || null,
      ext: side.ext ?? null,
      route: side.route
        ? {
            coreLines: side.route.coreLines,
            coreMinutes: side.route.coreMinutes,
            keyPath: side.route.keyPath,
            keyLines: side.route.keyLines,
          }
        : null,
      judgments: side.brief.lines.map((l) => ({
        claim: l.claim,
        detail: l.detail,
        evidence: l.evidence ?? null,
      })),
    })),
  };
  writeFileSync(join(outDir, 'data.json'), JSON.stringify(dataset, null, 2) + '\n');

  writeFileSync(join(outDir, 'index.html'), renderIndexPage(indexItems, origin, generatedAt, compareLinks));

  // sitemap 跟着卡一起生成：卡是内容，sitemap 是让爬虫知道这些内容存在的那张纸。
  // 每条带 lastmod：没有 lastmod 的 sitemap，爬虫第二次来就没有理由重抓。
  const lastmod = generatedAt;
  const url = (loc: string) => `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`;
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${origin}/cards/</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq></url>`,
    ...indexItems.map((r) => url(`${origin}/cards/${r.owner}-${r.name}.html`)),
    ...(compareLinks.length ? [url(`${origin}/cards/compare/`)] : []),
    ...compareLinks.map((c) => url(`${origin}/cards/compare/${c.slug}.html`)),
    url(`${origin}/cards/report.html`),
    url(`${origin}/cards/method.html`),
    url(`${origin}/cards/hours.html`),
    url(`${origin}/cards/filter.html`),
    url(`${origin}/cards/facts.html`),
    url(`${origin}/cards/plan.html`),
    '</urlset>',
    '',
  ].join('\n');
  writeFileSync(join(outDir, 'sitemap.xml'), sitemap);

  console.log(`\n${ok}/${repos.length} 张卡 → ${outDir}（索引 ${join(outDir, 'index.html')}）`);
}

async function main() {
  switch (command) {
    case 'serve': return cmdServe();
    case 'index': return cmdIndex();
    case 'map': return cmdMap();
    case 'visual': return cmdVisual();
    case 'judge': return cmdJudge();
    case 'board': return cmdBoard();
    case 'snap': return cmdSnap();
    case 'cards': return cmdCards();
    case 'ask': return cmdAsk();
    case 'eval': return cmdEval();
    case 'gc': return cmdGc();
    default:
      console.log('用法: codedigger <index|map|visual|ask|eval|cards> [--repo 路径] [--db 路径]');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});