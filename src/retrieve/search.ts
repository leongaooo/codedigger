import { basename, dirname, extname, join, normalize } from 'node:path/posix';
import type { DatabaseSync } from 'node:sqlite';
import type { Hit } from '../schema/types.js';
import { expandTerm, detectIntent, indexTerms, matchesTerm, queryWeight, tokenizeQuery, type Intent } from './terms.js';

export { tokenizeQuery } from './terms.js';

export interface SearchOptions {
  limit?: number;
  maxPerFile?: number;
  /** 上一轮的焦点文件；同一文件里继续找时加权 */
  focusPaths?: string[];
  intent?: Intent;
  /** 空结果时的宽容模式：丢掉代码里根本不存在的提问词再检索一次 */
  relax?: boolean;
}

interface Candidate {
  id: number;
  path: string;
  module: string;
  kind: Hit['kind'];
  startLine: number;
  endLine: number;
  symbol: string;
  text: string;
}

type FtsCandidate = Candidate & { bodyTerms: string; pathTerms: string; symbolTerms: string; bm: number };
/** 一个提问词 + 其英文代码术语变体；命中任一变体视为该词命中 */
type QueryUnit = { primary: string; weight: number; variants: string[] };
type Scored = { row: Candidate; score: number };

const MIN_COVERAGE = 0.55;
const ALIAS_CREDIT = 0.8;
const SECONDARY_PATH = /(^|\/)(test|tests|__tests__|spec|playground|examples?|benchmarks?|fixtures?|e2e)\//;
const COMMAND_LINE = /^\s*(?:[$>]\s*)?(?:node|deno|bun|python3?|ruby|bash|sh|tsx)\s+/;

function referencePaths(line: string): string[] {
  return [...line.matchAll(/\]\(([^\s)#]+)(?:#[^\s)]*)?\)|`([^`\n]+)`/g)]
    .map((match) => match[1] ?? match[2])
    .filter((path) => !path.startsWith('/') && /^(?:[\w.@-]+\/)*[\w.@-]+\.[\w-]+$/.test(path));
}

interface Ctx {
  name: Set<string>; fileName: string;
  symbol: Set<string>; symbolText: string;
  path: Set<string>; pathText: string;
  body: Set<string>; bodyText: string;
}
interface MatchInfo { matched: boolean; viaAlias: boolean; inName: boolean; inSymbol: boolean; inPath: boolean; used: string[] }

function matchUnit(unit: QueryUnit, ctx: Ctx, consumed: Set<string>): MatchInfo {
  const probe = (variant: string) => ({
    name: matchesTerm(variant, ctx.name, ctx.fileName),
    symbol: matchesTerm(variant, ctx.symbol, ctx.symbolText),
    path: matchesTerm(variant, ctx.path, ctx.pathText),
    body: matchesTerm(variant, ctx.body, ctx.bodyText),
  });
  const literal = probe(unit.primary);
  const literalHit = literal.name || literal.symbol || literal.path || literal.body;
  let chosen: { key: string; probe: ReturnType<typeof probe> } | undefined;
  if (literalHit) chosen = { key: unit.primary, probe: literal };
  for (const variant of unit.variants) {
    if (chosen) break;
    if (consumed.has(variant)) continue;
    const p = probe(variant);
    if (p.name || p.symbol || p.path || p.body) chosen = { key: variant, probe: p };
  }
  if (!chosen) return { matched: false, viaAlias: false, inName: false, inSymbol: false, inPath: false, used: [] };
  return {
    matched: true,
    viaAlias: !literalHit,
    inName: chosen.probe.name,
    inSymbol: chosen.probe.symbol,
    inPath: chosen.probe.path,
    used: [chosen.key],
  };
}

function sumMatched(text: string, units: QueryUnit[]): number {
  const tokens = new Set(indexTerms(text));
  return units
    .filter((unit) => [unit.primary, ...unit.variants].some((v) => matchesTerm(v, tokens, text)))
    .reduce((sum, unit) => sum + unit.weight, 0);
}

/** 该提问词在索引里有没有出现过（任一变体命中一次即可） */
function unitExists(db: DatabaseSync, unit: QueryUnit): boolean {
  const terms = [unit.primary, ...unit.variants].flatMap((term) => [...indexTerms(term)]);
  if (terms.length === 0) return false;
  const probe = terms.map((term) => `"${term}"`).join(' OR ');
  return !!db.prepare('SELECT 1 FROM chunks_fts WHERE chunks_fts MATCH ? LIMIT 1').get(probe);
}

export function search(db: DatabaseSync, question: string, opts: SearchOptions = {}): Hit[] {
  // 这些词在哪个仓库里都能对上，命中它们不构成「答上了」，按弱词处理
  const GENERIC_HAN = new Set([
    '方式', '方法', '情况', '内容', '东西', '问题', '地方', '时候', '部分', '功能',
    '支持', '作用', '相关', '具体', '一般', '大概', '代码', '文件', '项目', '仓库',
    '里面', '内部', '之间', '哪些', '什么', '怎么',
  ]);
  let hanCore = 0;
  let hanMissing = 0;
  let latinHit = 0;
  let units: QueryUnit[] = tokenizeQuery(question).map((term) => {
    const unit: QueryUnit = {
      primary: term,
      weight: queryWeight(term),
      variants: expandTerm(term).filter((variant) => variant !== term),
    };
    if (GENERIC_HAN.has(term)) unit.weight = 0.2;
    // 中文词在英文代码里常常一个都对不上（「开发服务器」），按弱词处理，别让整句覆盖率归零
    if (unit.weight === 1 && /^\p{Script=Han}/u.test(term)) {
      hanCore += 1;
      if (!unitExists(db, unit)) {
        hanMissing += 1;
        unit.weight = 0.2;
      }
    }
    return unit;
  });
  for (const unit of units) {
    if (unit.weight === 1 && !/^\p{Script=Han}/u.test(unit.primary) && unitExists(db, unit)) latinHit += 1;
  }
  // 中文实词全都不在索引里（「支持哪些支付方式」），剩下的只是「仓库/支持」这类泛词，
  // 命中它们是巧合而不是答案：直接当没找到，宁缺不编。
  // 但只要还有英文/标识符核心词真实命中（「MCP runtime 和 Agent 怎么通信」），就照常检索。
  if (hanCore > 0 && hanMissing === hanCore && latinHit === 0) return [];
  if (opts.relax) units = units.filter((unit) => unitExists(db, unit));
  if (units.length === 0) return [];
  const coreUnits = units.filter((unit) => unit.weight === 1);
  if (coreUnits.length === 0) return [];
  const hanOnly = units.every(({ primary }) => /^\p{Script=Han}/u.test(primary));
  // 明确问文档时，文档块单独一条放行标准，否则会被代码覆盖率门槛挡掉
  const docAsk = /文档|说明|readme|\bdocs?\b/i.test(question);
  const coreCount = coreUnits.length;
  const total = units.reduce((sum, unit) => sum + unit.weight, 0);

  const match = units
    .flatMap((unit) => [unit.primary, ...unit.variants])
    .map((term) => `"${[...indexTerms(term)].join(' ')}"`)
    .join(' OR ');

  const rows = db.prepare(`
    SELECT c.id, c.path, c.module, c.kind, c.start_line AS startLine,
           c.end_line AS endLine, c.symbol, c.text, chunks_fts.body AS bodyTerms,
           chunks_fts.path AS pathTerms, chunks_fts.symbol AS symbolTerms,
           bm25(chunks_fts, 4, 1, 2) AS bm
    FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.chunk_id
    WHERE chunks_fts MATCH ?
    ORDER BY bm, c.id
    LIMIT 500
  `).all(match) as unknown as FtsCandidate[];

  const scored = new Map<number, Scored>();
  const referenceScores = new Map<string, number>();
  for (const row of rows) {
    const fileName = basename(row.path, extname(row.path));
    const ctx: Ctx = {
      name: new Set(indexTerms(fileName)),
      fileName,
      symbol: new Set(row.symbolTerms.split(' ')),
      symbolText: row.symbol,
      path: new Set(row.pathTerms.split(' ')),
      pathText: row.path,
      body: new Set(row.bodyTerms.split(' ')),
      bodyText: row.text,
    };
    let covered = 0;
    let core = 0;
    let structure = 0;
    let namedCore = 0;
    const consumed = new Set<string>();
    for (const unit of units) {
      const m = matchUnit(unit, ctx, consumed);
      if (!m.matched) continue;
      for (const key of m.used) consumed.add(key);
      const credit = unit.weight * (m.viaAlias ? ALIAS_CREDIT : 1);
      covered += credit;
      if (unit.weight === 1) core++;
      if (m.inName && unit.weight === 1) namedCore++;
      structure += credit * (m.inName ? 1 : m.inSymbol && row.kind === 'code' ? 0.85 : m.inPath ? 0.45 : m.inSymbol ? 0.3 : 0);
    }
    const coverage = covered / total;
    if (core === 0) continue;
    const relevance = Math.max(0, -row.bm);
    const structureCoverage = structure / total;
    const lines = row.text.split('\n');
    const usage = row.kind === 'code'
      ? sumMatched(lines.filter((line) => COMMAND_LINE.test(line) && line.trim().split(/\s+/).includes(row.path)).join('\n'), units) / total
      : 0;
    const intent = opts.intent ?? detectIntent(question);
    const startBoost = intent === 'start'
      ? (/^package\.json$|(^|\/)(bin|cli)\.(m?js|cjs|ts)$|(^|\/)(main|index)\.(m?js|cjs|ts)$/.test(row.path) ? 1.24 : 1)
        * (/createServer|^listen$|^start$|^serve$|bootstrap|^main$/i.test(row.symbol) ? 1.18 : 1)
      : 1;
    const configBoost = intent === 'config' && /(^|\/)(vite|rollup|webpack|babel|tsconfig)\.[\w.]+$|\/config\.[cm]?[jt]s$|\.(json|toml|ya?ml)$/.test(row.path) ? 1.2 : 1;
    const portBoost = intent === 'port' && /listen\s*\(|\.listen\b|\.port\b|\bport\s*[:=]|serverPort/.test(`${row.symbol}\n${row.text}`) ? 1.55 : 1;
    const errorBoost = intent === 'error' && /throw|catch|Error|retry|fail/i.test(`${row.symbol} ${row.text.slice(0, 400)}`) ? 1.12 : 1;
    const testIntent = intent === 'test';
    // 问的是「怎么跑/命令」时，package.json 的 scripts 才是答案，用例正文只是证据
    const runCmdAsk = /怎么跑|如何跑|怎么执行|如何执行|命令|运行|启动/.test(question);
    // 问测试时优先真正的用例文件，其次仓库脚本；测试脚手架（setup/config）不该排在最前
    const testBoost = !testIntent ? 1
      : runCmdAsk && /^package\.json$/.test(row.path) ? 1.8
      : /(__tests|(^|\/)(test|tests)\/|\.(test|spec)\.[cm]?[jt]sx?$)/.test(row.path) ? (runCmdAsk ? 1.1 : 2.2)
      : /^package\.json$/.test(row.path) ? 1.3
      : /(vitest|jest|setup)\.?[\w-]*\.(config|setup)?[cm]?[jt]s$/.test(row.path) ? (runCmdAsk ? 0.9 : 0.6) : 1;
    // 类型声明和测试夹具里没有实现，正文命中它们基本等于答偏：除非用户就是在问类型/接口
    const typeAsk = /类型|接口|声明|d\.ts|typings?/i.test(question);
    const declPenalty = testIntent || typeAsk ? 1
      : /\.d\.ts$/.test(row.path) ? 0.6
      : /(__tests?[a-z_]*__|__mocks?__|\/fixtures?\/)/.test(row.path) ? 0.7
      : 1;
    // monorepo 里的脚手架/模板/演练场（packages/create-*、templates、playground）不是产品实现
    // 没问文档时，说明性文字不该压过实现代码；但「仓库分哪几个模块」这类问题，README 就是答案
    const structureAsk = /模块|结构|架构|整体|组成|分几|负责什么|仓库/.test(question);
    // CHANGELOG/History 记录的是「改了什么」，不是「怎么实现」，几乎不会是答案
    const changelogAsk = /更新|变更|版本|changelog|release/i.test(question);
    const changelogPenalty = !changelogAsk && /(^|\/)(change|changes|changelog|history|releases?)[^/]*\.mdx?$/i.test(row.path) ? 0.5 : 1;
    const docPenalty = !docAsk && !structureAsk && row.kind === 'doc' ? 0.7 : 1;
    const scaffoldPenalty = /\/(create-[\w-]+|templates?|playground|examples?|demos?|fixtures?)\//.test(row.path) ? 0.65 : 1;
    const focus = opts.focusPaths?.some((path) => row.path === path || row.path.startsWith(`${dirname(path)}/`)) ? 1.22 : 1;
    const score = (0.52 * coverage + 0.33 * structureCoverage + 0.05 * relevance / (1 + relevance)
      + (namedCore >= 2 ? 0.16 : 0) + 0.2 * usage
      + (row.kind === 'code' ? 0.06 * coverage : 0)) * (SECONDARY_PATH.test(row.path) ? (testIntent ? 0.95 : 0.72) : 1)
      * focus * startBoost * configBoost * errorBoost * testBoost * portBoost * declPenalty * scaffoldPenalty * docPenalty * changelogPenalty * (docAsk && row.kind === 'doc' ? 1.5 : 1);
    const docPass = docAsk && row.kind === 'doc' && core >= 1 && coverage >= 0.3;
    if (docPass || ((!hanOnly || core >= Math.min(2, coreCount)) && (coverage + 0.4 * structureCoverage >= MIN_COVERAGE || namedCore >= 2))) {
      scored.set(row.id, { row, score });
    }

    // 文档中的相对路径引用，作为指向真实文件的间接证据
    if (row.kind !== 'doc' || coverage < 0.35) continue;
    const headingMatches = sumMatched(row.symbol, units) > 0;
    for (const line of lines) {
      const refs = referencePaths(line);
      if (refs.length === 0) continue;
      if (sumMatched(line, units) <= 0) continue;
      for (const ref of refs) {
        const named = sumMatched(basename(ref, extname(ref)), coreUnits) > 0;
        const contextualRef = refs.length === 1 && headingMatches && named;
        if (coverage < (hanOnly ? 0.48 : 0.42) && !contextualRef) continue;
        const relative = normalize(join(dirname(row.path), ref));
        for (const target of new Set([relative, normalize(ref)])) {
          if (target === row.path || target.startsWith('../')) continue;
          const score = 0.55 * coverage + 0.12 + (contextualRef ? 0.15 : 0);
          referenceScores.set(target, Math.max(referenceScores.get(target) ?? 0, score));
        }
      }
    }
  }

  const loadTarget = db.prepare(`
    SELECT id, path, module, kind, start_line AS startLine, end_line AS endLine, symbol, text
    FROM chunks WHERE path = ? AND kind <> 'doc' ORDER BY start_line
  `);
  for (const [path, referenceScore] of referenceScores) {
    const targets = loadTarget.all(path) as unknown as Candidate[];
    let best: Scored | undefined;
    for (const row of targets) {
      const local = sumMatched(`${row.symbol}\n${row.text}`, units) / total;
      const score = Math.max(scored.get(row.id)?.score ?? 0, referenceScore + 0.1 * local);
      if (!best || score > best.score) best = { row, score };
    }
    if (best) scored.set(best.row.id, best);
  }

  const perFile = new Map<string, number>();
  const hits: Hit[] = [];
  const ranked = [...scored.values()];
  while (ranked.length && hits.length < (opts.limit ?? 6)) {
    const priority = ({ row, score }: Scored) => score * (0.75 ** (perFile.get(row.path) ?? 0));
    ranked.sort((left, right) => priority(right) - priority(left) || left.row.id - right.row.id);
    const { row, score } = ranked.shift()!;
    const count = perFile.get(row.path) ?? 0;
    if (count >= (opts.maxPerFile ?? 2)) continue;
    perFile.set(row.path, count + 1);
    hits.push({
      hitId: `hit-${hits.length + 1}`,
      path: row.path,
      startLine: row.startLine,
      endLine: row.endLine,
      title: row.symbol,
      snippet: row.text,
      moduleId: row.module,
      kind: row.kind,
      score: { type: 'keyword', value: Number(score.toFixed(4)) },
    });
  }
  return hits;
}