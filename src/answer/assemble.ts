import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AnswerCard, Claim, Hit, Issue, RepoMap, RepoModule } from '../schema/types.js';
import { search } from '../retrieve/search.js';
import { detectIntent, type Intent } from '../retrieve/terms.js';
import { validateHits, auditClaims, type VerifiedHit } from './citation.js';
import type { ModelAdapter } from '../model/adapter.js';

/** agent 执行阶段：意图识别 → 检索 → 出处校验 → 模型归纳 → 结论整理 */
export interface StageEvent {
  stage: 'intent' | 'retrieve' | 'verify' | 'draft' | 'compose';
  detail?: string;
  ms: number;
}

export interface AskOptions {
  db: DatabaseSync;
  repoRoot: string;
  repoId: string;
  revision: string;
  question: string;
  model: ModelAdapter;
  limit?: number;
  map?: RepoMap;
  /** 上一两轮的提问与命中文件，用于追问时延续语境 */
  history?: { question: string; paths: string[] }[];
  /** 供前端实时展示 agent 每一步做了什么（真实耗时，不是假动画） */
  onStage?: (stage: StageEvent) => void;
}

const INTENT_I18N: Record<Intent, string> = {
  start: '启动流程',
  test: '测试相关',
  config: '配置相关',
  error: '错误处理',
  port: '端口监听',
  default: '通用提问',
};

const DIAG = /重复|冗余|可以合并|优化|风险|问题|建议|瓶颈|该不该|能不能拆|重构/;

/** 「这个仓库由哪些模块组成」这类元问题，直接用仓库结构回答，不走向量检索 */
const STRUCT_ASK = /(模块|结构|组成|分层|架构|目录)/;
const STRUCT_HINT = /哪些|大概|什么|怎么|如何|几个|介绍|概览|overview/i;

function structureAnswer(map: RepoMap, base: Omit<AnswerCard, 'answerStatus' | 'overview' | 'claims' | 'hits' | 'references' | 'relatedModules' | 'trace'>, started: number, modelId: string): AnswerCard {
  const mods = map.modules.filter((m) => m.name !== 'root');
  const shown = mods.slice(0, 8);
  const claims: Claim[] = shown.map((m) => ({
    text: `${m.name}：${(m.summary || `${m.fileCount} 个文件`).replace(/^(口径|说明|备注)[:：]\s*/, '')}${m.entryFiles[0] ? `（入口 ${m.entryFiles[0]}）` : ''}`,
    evidenceIds: [],
    supportStatus: 'supported' as const,
  }));
  const rest = mods.length - shown.length;
  return {
    ...base,
    answerStatus: 'hit',
    overview: `这个仓库按目录分成 ${mods.length} 个模块，规模最大的是 ${mods[0]?.name ?? '—'}${mods[1] ? `、${mods[1].name}` : ''}${rest > 0 ? `；下面列出前 ${shown.length} 个` : ''}。`,
    claims,
    hits: [],
    // 结构题的「出处」就是各模块入口：追问「其中最大的那个」时，上一轮的焦点才落得下来
    references: shown
      .filter((m) => m.entryFiles[0])
      .slice(0, 3)
      .map((m) => ({
        hitId: `struct-${m.name}`, path: m.entryFiles[0], startLine: 1, endLine: 1,
        title: m.name, snippet: '', moduleId: m.name, kind: 'code' as const,
      })),
    relatedModules: shown.map((m) => m.name),
    trace: {
      retrieval: 'hit', generation: 'skipped', citation: 'none',
      revision: base.revision, model: modelId, contextChunks: 0, durationMs: Date.now() - started,
    },
  };
}

export async function answerQuestion(opts: AskOptions): Promise<AnswerCard> {
  const started = Date.now();
  const { db, repoRoot, repoId, revision, question, model } = opts;
  const history = (opts.history ?? []).slice(-2).filter((turn) => turn?.question);
  const focusPaths = [...new Set(history.flatMap((turn) => turn.paths ?? []))].slice(0, 6);
  const limit = opts.limit ?? 6;
  const intent = detectIntent(question);
  const stage = (name: StageEvent['stage'], detail?: string) => opts.onStage?.({ stage: name, detail, ms: Date.now() - started });
  // 换了问题类型（比如从“怎么启动”切到“怎么测”）就先放掉上一轮的焦点文件，否则会被上文带偏
  const prevIntent = history.length > 0 ? detectIntent(history[history.length - 1].question) : null;
  if (prevIntent && prevIntent !== intent) focusPaths.length = 0;
  stage('intent', `${INTENT_I18N[intent]} · ${question.length} 字`);
  const base = {
    question,
    repoId,
    revision,
    modelId: model.id,
    createdAt: new Date().toISOString(),
  };
  // 结构类元问题：仓库结构本身就是答案。放在检索之前，省一次全文扫描，
  // 也让「运行轨迹」只留下真正发生过的事
  if (opts.map && STRUCT_ASK.test(question) && STRUCT_HINT.test(question) && (opts.map.modules.length ?? 0) > 1) {
    const structural = structureAnswer(opts.map, base, started, model.id);
    stage('retrieve', '按仓库结构直读，不走检索');
    stage('compose', `整理出 ${structural.claims.length} 个模块 · 按目录直答，不走模型`);
    return structural;
  }
  // 「其中最大的那个呢」这种短指代，单看本句检索不到东西，把上一问一起带上
  const anaphora = question.length <= 16 && /其中|那个|这个|它|它们|上面|刚才|第一|最大/.test(question) && !/[\w./-]{3,}/.test(question);
  const searchText = anaphora && history.length > 0 ? `${history[history.length - 1].question} ${question}` : question;
  let hits = search(db, searchText, { limit, maxPerFile: 2, focusPaths, intent });
  hits = preferMainChain(hits, opts.map, question);
  stage('retrieve', `${hits.length} 处候选 · ${new Set(hits.map((h) => h.path)).size} 个文件`);

  // 启动类问题常把不同子包的同名入口混在一起（vite 的 bin 和 create-vite 的 start）；
  // 只保留最相关那个子包内的命中，避免读者被无关包带走
  if (intent === 'start' && hits.length > 2) {
    const pkgOf = (path: string) => path.match(/^packages\/[^/]+/)?.[0] ?? path.split('/')[0];
    const topPkg = pkgOf(hits[0].path);
    const same = hits.filter((hit) => pkgOf(hit.path) === topPkg);
    if (same.length >= 2) hits = same;
  }

  let relaxed = false;
  if (hits.length === 0) {
    // 整句检索不到时，先丢掉代码里压根不存在的提问词重试（最忠于原问句）；
    // 仍为空、且问题类型没变，才把上一问拼进来，用于接「它 / 这个」这类指代
    const loose = search(db, question, { limit, maxPerFile: 2, focusPaths, intent, relax: true });
    if (loose.length > 0) {
      hits = loose;
      relaxed = true;
    } else if (history.length > 0 && (!prevIntent || prevIntent === intent)) {
      hits = search(db, `${history[history.length - 1].question} ${question}`, { limit, maxPerFile: 2, focusPaths, intent, relax: true });
      relaxed = hits.length > 0;
    }
  }
  if (hits.length === 0) {
    return {
      ...base,
      answerStatus: 'miss',
      overview: '仓库内未找到相关内容，已按负例降级，不编造文件或出处。',
      claims: [],
      hits: [],
      references: [],
      relatedModules: [],
      trace: {
        retrieval: 'empty', generation: 'skipped', citation: 'none',
        revision, model: model.id, contextChunks: 0, durationMs: Date.now() - started,
      },
      degradedReason: 'retrieval-empty',
    };
  }

  const verified = validateHits(db, repoRoot, hits);
  const good = verified.filter((h) => h.verified);
  stage('verify', `通过 ${good.length}/${verified.length} · 逐条回源核对行号`);
  const dropped = verified.filter((h) => !h.verified);
  if (good.length === 0) {
    return {
      ...base,
      answerStatus: 'unavailable',
      overview: '检索到疑似片段，但出处校验未通过，按规则不输出结论。',
      claims: [],
      hits: verified,
      references: [],
      relatedModules: [...new Set(verified.map((h) => h.moduleId))],
      trace: {
        retrieval: 'hit', generation: 'skipped', citation: 'unverified',
        revision, model: model.id, contextChunks: verified.length, durationMs: Date.now() - started,
      },
      degradedReason: `citation-failed:${dropped.map((h) => h.reason).join(',')}`,
    };
  }

  // 只有说明性文字、没有实现代码：老实说「实现不在这里」，不要拿 README/CHANGELOG 硬答
  const docAskHere = /文档|说明|readme|\bdocs?\b/i.test(question);
  const structureHere = /模块|结构|架构|整体|组成|分几|负责什么|仓库/.test(question);
  const codeHits = good.filter((h) => h.kind !== 'doc');
  if (codeHits.length === 0 && !docAskHere && !structureHere) {
    const doc = good[0];
    const changelogOnly = /(^|\/)(change|changes|changelog|history|releases?)[^/]*\.mdx?$/i.test(doc.path);
    return {
      ...base,
      answerStatus: 'partial',
      overview: changelogOnly
        ? '仓内只有变更记录，没有对应的实现代码；这块实现可能由依赖包承担，不在此仓库内。'
        : `仓内只找到说明性文字（${doc.path}:${doc.startLine}），没有对应的实现代码；这块实现可能由依赖包承担，不在此仓库内。`,
      claims: [],
      hits: good,
      references: changelogOnly ? [] : good.slice(0, 2),
      relatedModules: [...new Set(good.map((h) => h.moduleId))].filter((m) => m && m !== 'root'),
      trace: {
        retrieval: 'hit', generation: 'skipped', citation: 'verified',
        revision, model: model.id, contextChunks: good.length, durationMs: Date.now() - started,
      },
      degradedReason: 'doc-only',
    };
  }

  // 问「支持哪些 X」时，如果命中的主要是示例素材（assets/、demos/、*.scene.json），
  // 说明这个词只出现在演示数据里，不是仓库能力：宁可说无法确认，也别把素材讲成功能
  const capAsk = /支持哪些|支持什么|有哪些功能|是否支持|能不能|有没有|有无/.test(question);
  const materialish = (path: string) => /^assets\//.test(path) || /^demos\//.test(path) || /\.(scene|spec|plate)\.json$/i.test(path);
  const materialCount = good.filter((h) => materialish(h.path)).length;
  const topScore = Number(good[0].score?.value ?? 0);
  if (capAsk && (materialCount * 2 >= good.length || topScore < 0.55)) {
    const sample = good.filter((h) => materialish(h.path)).slice(0, 2).map((h) => h.path);
    stage('verify', `通过 ${good.length}/${verified.length} · 命中都落在示例素材`);
    return {
      ...base,
      answerStatus: 'unavailable',
      overview: `只在示例素材里出现了相关内容（${sample.join('、')}），代码里没找到对应实现，无法确认仓库是否支持这件事。`,
      claims: [],
      hits: good,
      references: [],
      relatedModules: [...new Set(good.map((h) => h.moduleId))].filter((m) => m && m !== 'root'),
      trace: {
        retrieval: 'hit', generation: 'skipped', citation: 'none',
        revision, model: model.id, contextChunks: good.length, durationMs: Date.now() - started,
      },
      degradedReason: 'material-only',
    };
  }

  stage('draft', `${model.id} · 上下文 ${good.length} 段`);
  const draft = await model.draft({
    question,
    repoId,
    context: good.map((h) => ({
      hitId: h.hitId, path: h.path, startLine: h.startLine, endLine: h.endLine,
      symbol: h.title, text: h.snippet,
    })),
  });

  const cleaned = sanitizeDraft(question, draft.overview, draft.claims as Claim[], good);
  const auditedClaims = auditClaims(cleaned.claims, good);
  const citedIds = new Set(auditedClaims.flatMap((c) => c.evidenceIds));
  // 出处区 = 结论引用到的位置 + 检索最相关的前两处（都是已校验的真实位置，不虚构）
  let references = [
    ...good.filter((h) => citedIds.has(h.hitId)),
    ...good.slice(0, 2).filter((h) => !citedIds.has(h.hitId)),
  ];
  // 接地检查：结论必须带上被引片段里的标识符或明确位置，否则视为模型的自说自话
  const groundedClaims = auditedClaims.filter((c) => isGrounded(c, good));
  // 代码碎片冒充结论：以 import/export/括号或省略号开头的行，读起来不是结论
  const JUNK_CLAIM = /^[\s{(\[<]|^(import|export|const|let|var|function|class|return|if|for|while)\b|\.\.\./;
  const WEAK_CLAIM = /与问题相关|首行内容|相关内容[:：]|见下方/;
  // 英文结论要么是完整一句（≥4 个词），要么带标识符；「file url」这类碎片不算结论
  const readableEn = (text: string) => /[\u4e00-\u9fa5]/.test(text)
    || text.trim().split(/\s+/).length >= 4
    || /[A-Za-z]+[_A-Z][A-Za-z0-9]*/.test(text);
  let finalClaims = groundedClaims.filter((c) => !WEAK_CLAIM.test(c.text) && !JUNK_CLAIM.test(c.text) && readableEn(c.text));
  const supportedRaw = finalClaims.filter((c) => c.supportStatus !== 'unsupported');
  // 小模型偶尔整条结论都不可用：此时用已校验的命中片段直出，宁少不多，不编造
  // 结论里至少要出现标识符或位置；全是“file url”这种散词时，改用已校验命中直出的写法
  const IDENT = /[A-Za-z_$][A-Za-z0-9_$]{2,}/;
  const identified = supportedRaw.filter((c) => IDENT.test(c.text) || /[\w.-]+\.[a-z]{2,4}:\d+/.test(c.text)).length;
  // 流程类问题由代码结构说话：模型给不出调用顺序，统一用链路式结论
  const flowAsk = intent === 'start' || intent === 'port';
  const weakClaims = flowAsk || supportedRaw.length === 0 || identified * 2 < supportedRaw.length;
  let synthesized = weakClaims ? synthesizeClaims(good, intent) : [];
  if (synthesized.length > 0) finalClaims = synthesized;
  // 只有一条结论时补上并列命中，读者才看得到「同主题还有哪些地方」
  if (synthesized.length === 0 && supportedRaw.length < 2 && good.length >= 3) {
    const cited = new Set(finalClaims.flatMap((claim) => claim.evidenceIds));
    const extra = synthesizeClaims(good, intent).filter((claim) => !claim.evidenceIds.some((id) => cited.has(id)));
    if (extra.length > 0) finalClaims = [...finalClaims, ...extra].slice(0, 3);
  }
  const supported = finalClaims.filter((c) => c.supportStatus !== 'unsupported');

  const issues = buildIssues(question, draft.suggestion, good);

  stage('compose', `结论 ${finalClaims.length} 条 · 出处 ${new Set(good.map((h) => h.path)).size} 个文件`);
  const answerStatus: AnswerCard['answerStatus'] =
    relaxed || supported.length === 0 ? 'partial'
      : dropped.length > 0 || auditedClaims.some((c) => c.supportStatus === 'partial') ? 'partial'
        : 'hit';

  const scripted = testScriptAnswer(repoRoot, question, good);
  const narrated = scripted
    ? undefined
    : narrateOverview(cleaned.overview, intent, question, repoId, finalClaims, good);
  if (scripted) {
    finalClaims = scripted.claims;
    const byId = new Map(good.map((h) => [h.hitId, h]));
    const cited = scripted.claims.flatMap((c) => c.evidenceIds)
      .map((id) => byId.get(id))
      .filter((hit): hit is VerifiedHit => Boolean(hit));
    if (cited.length > 0) references = cited.slice(0, 3);
    // 覆盖掉前面按模型结论算的计数，别让轨迹说「结论 3 条」而卡里只有 1 条
    stage('compose', `结论 ${finalClaims.length} 条 · 出处 ${new Set(references.map((r) => r.path)).size} 个文件`);
  }
  const overviewText = scripted?.overview
    ?? narrated
    ?? ((intent === 'start' || intent === 'port') && synthesized.length > 0 && good.length >= 2
      ? startChainOverview(good, intent === 'port' ? '监听位置' : '启动链路') ?? cleaned.overview
      : cleaned.overview);

  return {
    ...base,
    answerStatus,
    overview: overviewText,
    claims: finalClaims,
    hits: good,
    issues,
    references: references.length > 0 ? references : good.slice(0, 3),
    relatedModules: [...new Set(good.map((h) => h.moduleId))].filter((m) => m && m !== 'root'),
    trace: {
      retrieval: 'hit',
      generation: draft.degradedReason === 'no-context' ? 'skipped' : 'ok',
      citation: dropped.length === 0 ? 'verified' : 'unverified',
      revision,
      model: draft.modelId,
      contextChunks: good.length,
      durationMs: Date.now() - started,
    },
    // 结论已由命中补齐时不算降级，否则前端会误提示「模型没给出结论」
    degradedReason: finalClaims.length > 0 ? undefined : draft.degradedReason,
  };
}



const IDENT = /[A-Za-z_][A-Za-z0-9_-]{3,}/g;
const PATH_REF = /[\w./-]+\.[a-z]{1,5}:\d+/i;

/** 结论是否落在被引片段上：含明确位置，或与被引片段共享至少一个标识符 */
function isGrounded(claim: Claim, hits: VerifiedHit[]): boolean {
  if (PATH_REF.test(claim.text)) return true;
  const cited = hits.filter((h) => claim.evidenceIds.includes(h.hitId));
  if (cited.length === 0) return false;
  const claimIds = new Set((claim.text.match(IDENT) ?? []).map((t) => t.toLowerCase()));
  if (claimIds.size === 0) return false;
  return cited.some((h) => (h.snippet.match(IDENT) ?? []).some((t) => claimIds.has(t.toLowerCase())));
}

const SIGNATURE = /^(export\s+)?(default\s+)?(async\s+)?(function|class|const|let|var|interface|type|enum|public|private|protected|static|def|export default function)\b/;
const CHANGELOG_LIKE = /^v?\d+\.\d+|#\d{3,}|due to|bug in|changelog|^\d{4}-\d{2}-\d{2}/i;

/** 从已校验片段里取一句真正描述这一段的文字：紧邻声明的注释首句，否则函数/类签名 */
/** 签名压缩成「名字()」，避免把参数表塞进说明句 */
function cleanSignature(line: string): string {
  let text = line
    .replace(/^export\s+(default\s+)?/, '')
    .replace(/^(async|declare)\s+/, '')
    .replace(/\s*\{$/, '')
    .trim();
  const paren = text.indexOf('(');
  if (paren > 0) text = `${text.slice(0, paren).trim()}()`;
  return text.length > 60 ? `${text.slice(0, 58)}…` : text;
}

/** JSDoc 说明文字在第 2 行起：从注释块结束符向上取整块，取第一句 */
function jsdocLine(lines: string[], endIndex: number): string {
  for (let i = endIndex; i >= Math.max(0, endIndex - 14); i--) {
    const raw = lines[i];
    if (!/\*\/$/.test(raw) && !/^\/\*\*/.test(raw) && !/^\*/.test(raw)) return '';
    const text = raw
      .replace(/^(\*+\/?|\/\*\*?)\s*/, '')
      .replace(/\*\/$/, '')
      .trim();
    if (!text || text.startsWith('@') || /^\*+$/.test(raw)) continue;
    if (text.length < 10) continue;
    if (CHANGELOG_LIKE.test(text)) return '';
    return text.length > 90 ? `${text.slice(0, 88)}…` : text;
  }
  return '';
}

function describeHit(hit: VerifiedHit): string {
  const lines = hit.snippet.split('\n').map((line) => line.trim());
  const sigIndex = lines.findIndex((line) => SIGNATURE.test(line));
  if (sigIndex >= 0) {
    for (let i = sigIndex - 1; i >= Math.max(0, sigIndex - 4); i--) {
      const raw = lines[i];
      if (!raw) continue;
      if (raw === '*/') {
        const doc = jsdocLine(lines, i - 1);
        if (doc) return doc;
        break;
      }
      const isComment = /^(\*|\/\/|#)/.test(raw);
      if (!isComment) break;
      const text = raw.replace(/^(\*|\/\/|#)+\s*/, '').trim();
      if (!text || text.length < 10 || text.length > 90) continue;
      if (text.startsWith('@') || CHANGELOG_LIKE.test(text)) continue;
      return text;
    }
    // 只有签名时不写说明：符号名已经表达了同样的信息，写出来只是重复
    return '';
  }
  return '';
}

/** 模型给不出可用结论时的兜底：只用已校验命中的首行文字，不生成任何新内容 */
/**
 * 启动链路的分档：入口脚本里的入口函数 → 创建实例 → 监听/启动。
 * 只看文件名不够（cli.ts 里的 convertBase 也是 cli 文件），要同时看符号。
 */
const ENTRY_SYMBOL = /^(start|serve|run|main|cli|bootstrap)$/i;
const CREATOR_SYMBOL = /create(Server|App|ViteServer)|^_?createServer$/i;
const RUNTIME_SYMBOL = /listen$|^(serve|start)$/i;
const BOOT_SYMBOL = /^(main|bootstrap)$/i;

function startChainRank(hit: Hit): number {
  const isEntryFile = /(^|\/)bin\//.test(hit.path) || /(^|\/)cli\.[cm]?[jt]s$/.test(hit.path);
  if (isEntryFile && ENTRY_SYMBOL.test(hit.title)) return 0;
  if (/(^|\/)bin\//.test(hit.path)) return 1;
  // 包顶层 index 导出里的 createServer 是对外 API 包装，不在内部启动链路上
  if (CREATOR_SYMBOL.test(hit.title)) {
    // 下划线的 _createServer 才是内部实现；index 桶文件里的 createServer 是对外包装
    if (/^_/.test(hit.title)) return 2;
    return /(^|\/)index\.[cm]?[jt]s$/.test(hit.path) ? 4 : 2;
  }
  if (RUNTIME_SYMBOL.test(hit.title)) return 3;
  if (BOOT_SYMBOL.test(hit.title)) return 4;
  return 5;
}

/** 主链路优先：文档和演练场不该排在真正干活的产品代码前面 */
function preferMainChain(hits: Hit[], map: RepoMap | undefined, question: string): Hit[] {
  if (!map || hits.length < 2) return hits;
  const layerOf = new Map<string, RepoModule['layer']>();
  for (const mod of map.modules) {
    layerOf.set(mod.name, mod.layer);
    layerOf.set(mod.dir, mod.layer);
  }
  const docAsk = /文档|说明|readme|\bdocs?\b/i.test(question);
  const factor = (layer: RepoModule['layer'] | undefined): number => {
    if (!layer) return 1;
    if (layer === 'docs') return docAsk ? 1.1 : 0.62;
    if (layer === 'other') return 0.8;
    if (layer === 'core' || layer === 'app') return 1.12;
    return 1;
  };
  return [...hits]
    .map((hit) => ({ hit, score: (hit.score?.value ?? 0) * factor(layerOf.get(hit.moduleId)) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.hit);
}

/** 流程类问题：按调用顺序排，同一文件里的同名函数只保留第一次出现（一个函数常被切成多块） */
/** 端口类：真的在绑端口（resolveHostname / httpServer.listen）比热更新里顺手 listen 的更该在前 */
function portBindRank(hit: Hit): number {
  // tryListen 是失败后的兜底重试，排在真正绑定端口的位置之后
  if (/tryListen/i.test(hit.title)) return 4;
  return /resolveHostname|httpServer\.listen|server\.listen\(|listen\(\s*port|\.listen\(\s*this\./i.test(
    `${hit.title}\n${hit.snippet}`,
  )
    ? 2
    : 3;
}

function flowChain<T extends Hit>(hits: T[], size = 3, keep: (hit: T) => boolean = () => true, rank?: (hit: T) => number): T[] {
  // 只有真正落在「入口/创建/监听」三档的命中才算链上的一步，其余不硬塞进流程
  return hits.filter((hit) => keep(hit) && startChainRank(hit) <= 3)
    .sort((a, b) => startChainRank(a) - startChainRank(b) || (rank ? rank(a) - rank(b) : 0))
    .filter((hit, index, list) => list.findIndex((other) => other.title === hit.title && other.path === hit.path) === index)
    .slice(0, size);
}

/** 启动/监听类：把命中串成一条链，读者先看到流程再看到文件 */

// 概述第一句是读者最先读到的东西。小模型常给「代码里最关键的是 fixtureDir…」这类机械句，
// 这里只在识别到机械句式时，用已校验的结构信息改写成自然叙述；有把握的模型输出不动。
const MECH_OVERVIEW = /^(代码里)?最关键的?是|^最核心的是|^关键(的)?(实现|代码)?是|^最重要的是/;

function topicOf(question: string): string {
  let text = question.replace(/[？?！!。.,，]/g, '').replace(/^(请问|想问下|我想知道|帮我看看)/, '').trim();
  // 先在最靠前的疑问成分处截断，留下真正被问的名词短语
  text = text.split(/怎么|如何|是什么|是啥|干什么|做什么|有哪些|哪些|在哪|哪里|为啥|为什么|是不是|有没有|是|由|有/)[0] ?? text;
  // 再清掉残留的口语尾巴（可能叠两层，比如「里面都」）
  for (let i = 0; i < 2; i += 1) {
    text = text.replace(/(里面|内部|之中|中|大概|都|这个|那个|一下|具体|主要|的|了)\s*$/, '').trim();
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > 14 ? `${text.slice(0, 14)}…` : text;
}


// 「测试怎么跑」这类问题，答案就在 package.json 的 scripts 里。
// 与其让模型从一堆用例文件里猜，不如直接读脚本、把命令原样给出来。
function testScriptAnswer(repoRoot: string, question: string, hits: VerifiedHit[]) {
  if (!/测试|用例|test/i.test(question)) return undefined;
  if (!/怎么跑|如何跑|怎么执行|如何执行|怎么测|如何测|命令|跑测试|运行测试/.test(question)) return undefined;
  const pkgHit = hits.find((hit) => hit.path === 'package.json');
  if (!pkgHit) return undefined;
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    return undefined;
  }
  const entries = Object.entries(scripts).filter(([name, cmd]) => /test/i.test(name) || /test/i.test(String(cmd)));
  if (entries.length === 0) {
    return { overview: '这个仓库的 package.json 里没有 test 类脚本，测试可能由外部流程或依赖承担，仓内没有可直接执行的测试命令。', claims: [] as Claim[] };
  }
  const lines = entries.slice(0, 3).map(([name, cmd]) => `npm run ${name} → ${cmd}`);
  const text = lines.length === 1 ? `测试命令：${lines[0]}` : `测试命令：${lines.join('；')}`;
  // 脚本本身（如 tools/runtime/test.mjs）也列进出处，比只给 package.json 有用
  const scriptPaths = entries.flatMap(([, cmd]) => String(cmd).match(/[\w./-]+\.(?:mjs|cjs|js|ts)/g) ?? []);
  const scriptHit = hits.find((hit) => scriptPaths.some((p) => hit.path.endsWith(p.replace(/^\.\//, ''))));
  return {
    overview: `测试入口写在 package.json 的 scripts 里，直接执行即可：${lines[0]}。`,
    claims: [{
      text, supportStatus: 'supported' as const,
      evidenceIds: [pkgHit.hitId, ...(scriptHit ? [scriptHit.hitId] : [])],
    }],
  };
}

function narrateOverview(
  cleaned: string, intent: string, question: string, repoId: string,
  claims: Claim[], hits: VerifiedHit[],
): string | undefined {
  // 只重写「通用提问 / 错误处理」这两类；启动、端口、测试、配置各有专门的句式
  if (intent !== 'default' && intent !== 'error') return undefined;
  if (!MECH_OVERVIEW.test(cleaned.trim())) return undefined;
  const topic = topicOf(question);
  // 抽不出主题词（「其中最大的那个呢」）就别硬套句式，保留原来的话更自然
  if (!topic) return undefined;
  const paths = [...new Set(hits.map((h) => h.path))];
  if (claims.length <= 1) {
    const top = hits[0];
    if (!top) return undefined;
    return `「${topic}」对应的实现在 ${top.path}:${top.startLine}–${top.endLine}，下面这条结论也出自这段代码。`;
  }
  const dirs = [...new Set(paths.map((p) => (p.includes('/') ? p.split('/')[0] : p)))].slice(0, 3);
  const where = dirs.length > 1 ? `${dirs.slice(0, -1).join('、')} 和 ${dirs[dirs.length - 1]}` : dirs[0];
  // 句式按命中形态轮换，避免每张卡都是同一句话
  const sameAsTopic = dirs.length === 1 && dirs[0] === topic;
  if (sameAsTopic) {
    return `「${topic}」本身就是这个仓库里的一个目录，下面 ${claims.length} 条结论都取自其中的文件，位置可以逐条打开核对。`;
  }
  if (dirs.length === 1) {
    return `和「${topic}」有关的代码集中在 ${where} 目录，没有散到别处；下面 ${claims.length} 条结论都来自这里的 ${paths.length} 个文件。`;
  }
  if (claims.length <= 2) {
    return `这个问题在 ${repoId} 里能对上 ${paths.length} 个文件，主要落在 ${where}，下面把最直接的一处放在最前面。`;
  }
  return `围绕「${topic}」的实现分布在 ${where}；下面 ${claims.length} 条结论对应 ${paths.length} 个已经被校验过的位置。`;
}

function startChainOverview(hits: VerifiedHit[], label = '启动链路'): string | undefined {
  const portCode = (hit: Hit) => {
    const text = `${hit.title}\n${hit.snippet}`;
    // sharedWorker.port 是 MessagePort，不是网络端口
    if (/\.port\.(postMessage|addEventListener|close|onmessage)/.test(text)) return false;
    return /listen\s*\(|serverPort|\bport\s*[:=]/.test(text);
  };
  const chain = flowChain(hits, 3, label === '监听位置' ? portCode : undefined, label === '监听位置' ? portBindRank : undefined);
  if (chain.length < 2) return undefined;
  const seen = new Set<string>();
  const steps = chain.map((hit) => `${hit.path.split('/').pop() ?? hit.path} ${hit.title}()`)
    .filter((step) => (seen.has(step) ? false : (seen.add(step), true)));
  // 概述必须跟链首说同一件事，否则会出现「链从 vite.js 开始，却说最相关的是别的文件」
  const top = chain[0];
  return `${label}：${steps.join(' → ')}。起点在 ${top.path}:${top.startLine}–${top.endLine}（${top.title}）。`;
}

function synthesizeClaims(hits: VerifiedHit[], intent: Intent = 'default'): Claim[] {
  // 跨行太多的块（整份 JSON 之类）不当作结论条目
  const compact = hits.filter((h) => h.endLine - h.startLine <= 120);
  let pool = compact.length > 0 ? compact : hits;
  // 结论条挂在这种名字上看不出任何信息（preamble / index / default），有别的候选就让位
  // 三条结论都叫 preamble 时读者看不出差别；listen 这类有意义的重复要保留（不同文件各有一处）
  const distinct = pool.filter((h, i, list) => !LOW_INFO_SYMBOL.test(h.title)
    || list.findIndex((o) => o.title === h.title) === i);
  if (distinct.length >= 2) pool = distinct;
  const informative = pool.filter((h) => !LOW_INFO_SYMBOL.test(h.title));
  if (informative.length >= 2) pool = informative;
  // 启动类问题按调用链排：入口脚本 → 创建实例 → 监听，读起来才是一条流程
  const flow = intent === 'start' || intent === 'port';
  // 端口类只留真的碰端口的片段，避免 onVisibilityChange 这种沾到 .port 的行混进链路
  const portCode = (hit: Hit) => {
    const text = `${hit.title}\n${hit.snippet}`;
    // sharedWorker.port 是 MessagePort，不是网络端口
    if (/\.port\.(postMessage|addEventListener|close|onmessage)/.test(text)) return false;
    return /listen\s*\(|serverPort|\bport\s*[:=]/.test(text);
  };
  let chainified = false;
  if (flow) {
    const isPort = intent === 'port';
    const chain = flowChain(pool, 3, isPort ? portCode : undefined, isPort ? portBindRank : undefined);
    // 少于两步就不算流程，别把互不相关的命中硬编成 ①②③
    if (chain.length >= 2) {
      pool = chain;
      chainified = true;
    }
  }
  const top = pool.slice(0, 3);
  const titleCount = new Map<string, number>();
  for (const h of top) titleCount.set(h.title, (titleCount.get(h.title) ?? 0) + 1);
  return top.map((h, index) => {
    const head = describeHit(h);
    // 没有注释可引用时只给「符号（位置）」，不硬凑一句同义复述
    // package.json 这种配置命中：给脚本内容比给「package.json:1–95」有用
    const script = /(^|\/)package\.json$/.test(h.path) ? scriptLine(h.snippet) : undefined;
    const body = script ?? (head ? `${h.title}（${h.path}：${head}）` : `${h.title}（${h.path}:${h.startLine}–${h.endLine}）`);
    return {
      claimId: `claim-s${index + 1}`,
      // 流程类问题按步骤编号：①②③ 让三条命中读起来是一条链，而不是三个孤立位置
      text: chainified
        ? `${'①②③④⑤'[index] ?? `${index + 1}.`} ${fileRole(h.path)}${(titleCount.get(h.title) ?? 0) > 1 ? `·${h.path.split('/').pop()}` : ''}·${body}`
        : body,
      evidenceIds: [h.hitId],
      supportStatus: 'supported' as const,
    };
  });
}

const LOW_INFO_SYMBOL = /^(preamble|index|default|module|init|setup|main|test|tests|utils?|constants?|types?|hooks?)$/i;

/** 从 package.json 片段里取出一条可执行的测试/启动脚本 */
function scriptLine(snippet: string): string | undefined {
  const m = /"(test|dev|start|build)"\s*:\s*"([^"]{1,80})"/.exec(snippet);
  if (!m) return undefined;
  const name = m[1] === 'test' ? 'npm test' : m[1] === 'start' ? 'npm start' : `npm run ${m[1]}`;
  return `${name} → ${m[2]}（package.json scripts.${m[1]}）`;
}

/** 字符二元组重合度：抓"换了个说法把问题复述一遍"这类现象 */
function similarity(a: string, b: string): number {
  const grams = (text: string) => {
    const set = new Set<string>();
    for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2));
    return set;
  };
  const left = grams(a);
  const right = grams(b);
  if (left.size === 0 || right.size === 0) return 0;
  let hit = 0;
  for (const gram of left) if (right.has(gram)) hit++;
  return hit / Math.min(left.size, right.size);
}

const META_TALK = /如何在(代码库|仓库|代码|项目)(中|里)/;
/** 桩模型/模型的通用套话：「在 X 中检索到 3 处相关代码」，没有信息量，不如用确定性描述 */
const STUB_OVERVIEW = /检索到\s*\d+\s*处相关代码|最相关的一处在/;

/** 文件在仓库里扮演的角色，用来说明「答案在哪种地方」 */
function fileRole(path: string): string {
  if (/__tests__|(^|\/)(test|tests)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) return '测试用例';
  if (/\/middlewares?\//.test(path)) return '中间件';
  if (/\/plugins?\//.test(path)) return '插件';
  if (/\/optimizer\//.test(path)) return '依赖预构建';
  if (/(^|\/)bin\/|(^|\/)cli\.[cm]?[jt]s$/.test(path)) return '命令行入口';
  if (/\/server\//.test(path)) return '开发服务器';
  if (/(^|\/)(http|https|net|socket|tcp)s?\.[cm]?[jt]s$/.test(path)) return '网络服务';
  if (/\/client\//.test(path)) return '浏览器客户端';
  if (/\.md$/i.test(path)) return '文档';
  if (/\/types?\//.test(path)) return '类型定义';
  if (/config/.test(path)) return '配置';
  return '代码';
}

/** 概述必须锚定到具体位置或符号，否则就是空话或跑题，退回确定性描述 */
function isAnchored(text: string): boolean {
  if (!text) return false;
  if (text.includes('？') || text.includes('?')) return false;
  return PATH_REF.test(text) || /[A-Za-z][A-Za-z0-9_.-]{3,}/.test(text) || /[\u4e00-\u9fa5]{2,6}\(/.test(text);
}

function isMetaTalk(text: string): boolean {
  return META_TALK.test(text) && !PATH_REF.test(text);
}

const FILLER_CLAIM = /^[.…·\-—\s]*$|^同上$|^略$|^无$/;

/** 小模型常出现两类坏输出：概述照抄问题、结论是占位或复述问题。这里只做降级，不改写语义。 */
function sanitizeDraft(question: string, overview: string, claims: Claim[], hits: VerifiedHit[]) {
  const norm = (text: string) => text.replace(/[\s。？?！!，,、]/g, '');
  const q = norm(question);
  const isEcho = (text: string) => {
    const t = norm(text);
    return t.length === 0 || t === q || (q.length > 8 && (t.includes(q) || q.includes(t))) || similarity(t, q) >= 0.72;
  };
  const JUNK_SNIPPET = /首行内容[：:]\s*[{\[<(]|首行内容[：:]\s*["'`]|首行内容[：:]\s*$/;
  const kept = claims.filter((c) => c.text.length >= 6
    && !FILLER_CLAIM.test(c.text.trim())
    && !JUNK_SNIPPET.test(c.text)
    && !isEcho(c.text));
  // 与概述同义（或包含关系）的结论并入概述，避免同一句话在卡里出现两次
  const overviewNorm = norm(overview);
  const distinct = kept.filter((c) => {
    const t = norm(c.text);
    if (t === overviewNorm) return false;
    const near = Math.abs(t.length - overviewNorm.length) / Math.max(t.length, overviewNorm.length, 1) < 0.2;
    return !(near && similarity(t, overviewNorm) >= 0.9);
  });
  // 概述里出现的路径必须真在已校验命中里，避免小模型编出一个不存在的位置
  const knownPaths = new Set(hits.map((hit) => hit.path));
  const mentioned = (overview.match(/[\w.@-]+(?:\s*\/\s*[\w.@-]+)+\.\w{1,5}/g) ?? [])
    .map((path) => path.replace(/\s*\/\s*/g, '/'));
  const hallucinatedPath = mentioned.some((path) => !knownPaths.has(path) && ![...knownPaths].some((known) => known.endsWith(`/${path}`)));
  const top = hits[0];
  const fileCount = new Set(hits.map((hit) => hit.path)).size;
  // 命中 package.json 时，答的就是里面那条命令，别再讲「最关键的是 package.json」
  const topScript = top && /(^|\/)package\.json$/.test(top.path) ? scriptLine(top.snippet) : undefined;
  const topScriptLabel = topScript?.startsWith('npm test')
    ? '测试命令'
    : topScript?.startsWith('npm start') || topScript?.startsWith('npm run dev')
      ? '启动命令'
      : '构建命令';
  const fallbackOverview = top
    ? topScript
      ? `${topScriptLabel}：${topScript}；同主题共 ${hits.length} 处，分布在 ${fileCount} 个文件。`
      : `${fileRole(top.path)}里最关键的是 ${top.title}（${top.path}:${top.startLine}）${describeHit(top) ? `，${describeHit(top)}` : ''}；同主题共 ${hits.length} 处，分布在 ${fileCount} 个文件。`
    : '模型未给出可用概述。';
  const tidyOverview = overview
    .replace(/```[\w-]*\s*```/g, '')
    .replace(/[，。；]?\s*[\u4e00-\u9fa5A-Za-z]{0,8}(示例|例子|如下)[:：]?。?$/, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[，。；]?\s*[\u4e00-\u9fa5A-Za-z]{0,8}(示例|例子|如下)[:：]?$/, '')
    .replace(/[：:，,、\s]+$/, '')
    .trim();
  return {
    overview: isEcho(tidyOverview) || isMetaTalk(tidyOverview) || STUB_OVERVIEW.test(tidyOverview) || !isAnchored(tidyOverview) || hallucinatedPath
      ? fallbackOverview
      : tidyOverview,
    claims: distinct,
  };
}

/** 诊断类：只有模型给出建议、且建议有已校验出处时才成条；否则不出建议 */
function buildIssues(question: string, suggestion: string | undefined, hits: VerifiedHit[]): Issue[] | undefined {
  if (!DIAG.test(question) || !suggestion) return undefined;
  const anchor = hits[0];
  if (!anchor) return undefined;
  return [{
    issueId: 'issue-1',
    title: `${anchor.title} 可能需要收敛`,
    priority: 'low',
    point: `命中 ${anchor.path}:${anchor.startLine}–${anchor.endLine}（${anchor.title}）。`,
    location: { hitId: anchor.hitId, path: anchor.path, startLine: anchor.startLine, endLine: anchor.endLine },
    suggestion,
    evidenceIds: [anchor.hitId],
    refs: [`${anchor.path}:${anchor.startLine}–${anchor.endLine}`],
    supportStatus: 'partial',
  }];
}

export function cardToText(card: AnswerCard): string {
  const out: string[] = [];
  out.push(`Q: ${card.question}`);
  out.push(`状态: ${card.answerStatus}  (检索 ${card.trace.retrieval} / 生成 ${card.trace.generation} / 出处 ${card.trace.citation})`);
  out.push('');
  out.push(card.overview);
  if (card.claims.length) {
    out.push('', '结论：');
    for (const c of card.claims) {
      out.push(`- [${c.supportStatus}] ${c.text}`);
    }
  }
  if (card.issues?.length) {
    out.push('', '诊断：');
    for (const i of card.issues) {
      out.push(`- (${i.priority}) ${i.title} @ ${i.location.path}:${i.location.startLine}–${i.location.endLine}`);
      out.push(`  现象：${i.point}`);
      out.push(`  建议：${i.suggestion}`);
    }
  }
  if (card.references.length) {
    out.push('', '出处：');
    for (const r of card.references) out.push(`- ${r.path}:${r.startLine}–${r.endLine}  ${r.title}`);
  }
  out.push('', `耗时 ${card.trace.durationMs}ms · 模型 ${card.modelId}${card.degradedReason ? ` · ${card.degradedReason}` : ''}`);
  return out.join('\n');
}