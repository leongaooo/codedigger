/**
 * RepoMap → VisualSpec v0.2。
 *
 * 码探知道一个仓库由哪些模块组成、谁依赖谁、每条依赖从哪个文件看出来的；
 * AI Graph 要的是一份带来源与行号的 spec。这里就是两边的握手点：
 * 每个模块、每条依赖、每个数字，都能在 repomap.json 里点到具体行，
 * 图只是同一份事实的投影，不是另画一份。
 *
 * 协议：https://github.com/leongaooo/ai-graph/blob/main/docs/visual-spec-v0.2.md
 */
import { createHash } from 'node:crypto';
import type { RepoMap, RepoModule } from '../schema/types.js';

type Layer = RepoModule['layer'];

const LAYER_ORDER: Layer[] = ['app', 'core', 'base', 'asset', 'docs', 'other'];

const LAYER_LABEL: Record<Layer, string> = {
  app: '应用',
  core: '核心',
  base: '基础',
  asset: '素材',
  docs: '文档',
  other: '其他',
};

/** 一张图放得下的模块数；超出的按行数截断，并在图上说明。 */
const MAX_MODULES = 12;

/**
 * 构建产物不是仓库结构。索引层目前会把 out/、dist/ 这类目录当模块，
 * 图里出现"---out"这种条目就是它漏出来的，这里先挡掉。
 */
const BUILD_DIRS = new Set(['out', 'dist', 'build', 'coverage', 'node_modules', 'next', 'out-dir']);

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const fmtNum = (value: number) => (value >= 10000 ? `${(value / 1000).toFixed(1)}k` : String(value));
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'repo';

interface Locator {
  id: string;
  lineStart: number;
  lineEnd: number;
  textHash: string;
  excerpt: string;
}

interface Source {
  id: string;
  uri: string;
  title: string;
  date: string;
  sha256: string;
  locators: Locator[];
}

export interface VisualSpecOptions {
  /** repomap.json 在磁盘上的位置，用于写出可追溯的 uri */
  mapUri?: string;
  /** 生成日期，YYYY-MM-DD */
  date?: string;
  seed?: number;
}

/** 在 repomap.json 文本里定位一段内容，产出可校验的 locator。 */
class LocatorIndex {
  private readonly lines: string[];
  private readonly out: Locator[] = [];

  constructor(text: string) {
    this.lines = text.split(/\r?\n/);
  }

  /** 从某一行开始，向后最多 span 行，得到一段定位。 */
  slice(id: string, startLine: number, span: number): Locator {
    const start = Math.max(1, Math.min(startLine, this.lines.length));
    const end = Math.min(this.lines.length, start + span - 1);
    const body = this.lines.slice(start - 1, end).join('\n');
    const locator: Locator = {
      id,
      lineStart: start,
      lineEnd: end,
      textHash: sha256(body),
      excerpt: (this.lines[start - 1] ?? '').trim().slice(0, 120),
    };
    this.out.push(locator);
    return locator;
  }

  /** 找到第一处包含 needle 的行，取该行起 span 行。 */
  find(id: string, needle: string, span = 1): Locator | undefined {
    const at = this.lines.findIndex((line) => line.includes(needle));
    if (at < 0) return undefined;
    return this.slice(id, at + 1, span);
  }

  all(): Locator[] {
    return this.out;
  }
}

function pickModules(map: RepoMap): { shown: RepoModule[]; hidden: number } {
  const sorted = map.modules
    .filter((m) => !BUILD_DIRS.has(m.name.replace(/^-+/, '')))
    .sort((a, b) => {
      const byLayer = LAYER_ORDER.indexOf(a.layer) - LAYER_ORDER.indexOf(b.layer);
      return byLayer !== 0 ? byLayer : b.lineCount - a.lineCount;
    });
  if (sorted.length <= MAX_MODULES) return { shown: sorted, hidden: 0 };
  return { shown: sorted.slice(0, MAX_MODULES), hidden: sorted.length - MAX_MODULES };
}

/**
 * 主入口。mapText 是 repomap.json 的文本内容，用来算行号与哈希——
 * 传文本而不是重新序列化，是为了和磁盘上的那份逐字节一致。
 */
export function repoMapToVisualSpec(
  map: RepoMap,
  mapText: string,
  options: VisualSpecOptions = {}
): Record<string, unknown> {
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  const seed = options.seed ?? 20261206;
  const index = new LocatorIndex(mapText);
  const id = `repo-layers-${slug(map.repoId)}`;

  const { shown, hidden } = pickModules(map);
  const totalLines = shown.reduce((n, m) => n + m.lineCount, 0) || 1;
  const biggest = [...shown].sort((a, b) => b.lineCount - a.lineCount)[0];

  const levels: Record<string, unknown>[] = [];
  const entities: Record<string, unknown>[] = [];
  const relations: Record<string, unknown>[] = [];
  const metrics: Record<string, unknown>[] = [];
  const unknowns: Record<string, unknown>[] = [];
  const bands: Record<string, unknown>[] = [];
  const elements: Record<string, unknown>[] = [];

  // ── 分层：只画真实存在的层
  const usedLayers = LAYER_ORDER.filter((layer) => shown.some((m) => m.layer === layer));
  for (const layer of usedLayers) {
    const levelId = `l-${layer}`;
    levels.push({ id: levelId, label: LAYER_LABEL[layer], layer });
    bands.push({
      id: `band-${layer}`,
      ref: levelId,
      label: LAYER_LABEL[layer],
      nodes: shown.filter((m) => m.layer === layer).map((m) => `node-${slug(m.name)}`),
    });
  }

  // ── 模块
  for (const mod of shown) {
    const nodeId = `node-${slug(mod.name)}`;
    const loc = index.find(`loc-${slug(mod.name)}`, `"name": "${mod.name}"`, 6);
    const entity: Record<string, unknown> = {
      id: `ent-${slug(mod.name)}`,
      label: mod.name,
      kind: 'module',
      layer: mod.layer,
      fileCount: mod.fileCount,
      lineCount: mod.lineCount,
      // 模块说明来自索引里的仓库摘要，带上它就是"图里能读出一句人话"
      // 原文整段带上，截断交给布局器按卡片实际宽度处理
      ...(mod.summary ? { summary: mod.summary } : {}),
      status: loc ? 'supported' : 'inferred',
    };
    if (loc) entity.sourceRefs = [loc.id];
    else entity.reason = 'repomap.json 里没有找到这个模块的条目';
    entities.push(entity);

    elements.push({
      id: nodeId,
      ref: entity.id,
      kind: 'node',
      status: entity.status,
      lineStyle: entity.status === 'supported' ? 'solid' : 'dashed',
    });

    // 数字单独进 metrics：图上标的是"多少行"，不是形容词
    metrics.push({
      id: `m-${slug(mod.name)}-lines`,
      label: `${mod.name} 行数`,
      value: mod.lineCount,
      unit: '行',
      ...(loc ? { sourceRefs: [loc.id] } : {}),
    });
  }

  // ── 依赖边
  const moduleIds = new Set(shown.map((m) => slug(m.name)));
  for (const [i, edge] of map.edges.entries()) {
    if (!moduleIds.has(slug(edge.from)) || !moduleIds.has(slug(edge.to))) continue;
    const relationId = `r-${slug(edge.from)}-${slug(edge.to)}-${i}`;
    const loc = index.find(`loc-edge-${i}`, `"evidence": "${edge.evidence}"`, 1);
    const relation: Record<string, unknown> = {
      id: relationId,
      from: `ent-${slug(edge.from)}`,
      to: `ent-${slug(edge.to)}`,
      label: edge.kind,
      status: loc ? 'supported' : 'inferred',
    };
    if (loc) relation.sourceRefs = [loc.id];
    else relation.reason = 'repoMap 记录了这条依赖，但 repomap.json 里没有对应行';
    relations.push(relation);

    elements.push({
      id: `edge-${slug(edge.from)}-${slug(edge.to)}-${i}`,
      ref: relationId,
      kind: 'edge',
      status: relation.status,
      lineStyle: relation.status === 'supported' ? 'solid' : 'dashed',
      label: edge.evidence,
    });
  }

  // ── 没有依赖边的模块：不猜，标成未知
  const withEdges = new Set(map.edges.flatMap((e) => [e.from, e.to]));
  const isolated = shown.filter((m) => !withEdges.has(m.name) && m.layer !== 'docs');
  for (const mod of isolated.slice(0, 4)) {
    unknowns.push({
      id: `u-${slug(mod.name)}`,
      label: `${mod.name} 的对外依赖`,
      text: `索引里没有看到 ${mod.name} 与其他模块之间的 import，可能是入口脚本或纯数据目录。`,
      status: 'unknown',
      lineStyle: 'dashed',
    });
  }

  // ── 结论
  const claims: Record<string, unknown>[] = [
    {
      id: 'c-main',
      text: `${map.repoId} 由 ${shown.length} 个模块组成：${biggest.name} 体量最大（${biggest.fileCount} 文件 / ${biggest.lineCount} 行），依赖边集中在 ${[...withEdges].join('、') || '少数模块'}。`,
      status: 'inferred',
      reason: '由 repomap.json 的模块与依赖条目汇总得出，单条记录不足以单独support',
    },
  ];

  if (biggest.lineCount / totalLines >= 0.4) {
    claims.push({
      id: 'c-skew',
      text: `${biggest.name} 一个模块占全图 ${Math.round((biggest.lineCount / totalLines) * 100)}% 的代码行。`,
      status: 'inferred',
      reason: '按模块行数求和后取占比',
    });
  }

  // ── 总量指标
  const statsLoc = index.find('loc-stats', '"files":', 1);
  metrics.push({
    id: 'm-files',
    label: '文件总数',
    value: map.stats.files,
    unit: '个',
    ...(statsLoc ? { sourceRefs: [statsLoc.id] } : {}),
  });
  metrics.push({
    id: 'm-total-lines',
    label: '代码行总数',
    value: map.stats.lines,
    unit: '行',
    ...(statsLoc ? { sourceRefs: [statsLoc.id] } : {}),
  });

  const sources: Source[] = [
    {
      id: 'src-map',
      uri: options.mapUri ?? `repomap://${map.repoId}`,
      title: `RepoMap · ${map.repoId}@${map.revision}`,
      date,
      sha256: sha256(mapText),
      locators: index.all(),
    },
  ];

  const shownNames = shown.map((m) => m.name).join('、');

  return {
    protocol: 'ai-graph/visual-spec@0.2',
    version: '0.2',
    id,
    seed,
    intent: {
      text: `把 ${map.repoId}@${map.revision} 的模块分层、体量占比和依赖方向画成一张能回指证据的图。`,
      question: '这个仓库由哪些模块组成，谁依赖谁，哪里最重？',
      audience: '接手这个仓库的工程师 / 面试官 / 代码审查者',
      constraints: ['不补索引里没有的模块', '没有依赖证据就画虚线', '数字必须能在 repomap.json 里点到行'],
      mainConclusion: { claimRef: 'c-main', text: `${map.repoId} 是 ${shown.length} 个模块的结构，${biggest.name} 占最大体量。` },
    },
    sources,
    semantic: {
      entities,
      relations,
      claims,
      metrics,
      unknowns,
      inferences: [],
      levels,
    },
    view: {
      grammar: 'layers',
      focus: 'c-main',
      bands,
      edges: relations.map((r) => ({ id: `edge-${String(r.id).slice(2)}`, ref: r.id })),
      elements,
    },
    copy: {
      title: map.repoId,
      subtitle: `${map.revision} · ${map.stats.files} 文件 · ${fmtNum(map.stats.lines)} 行 · ${shown.length} 模块 · ${map.edges.length} 条依赖 · ${date}`,
    },
    acceptance: [
      {
        id: 'a-bands',
        text: '每个模块都落在一条分层带上，没有游离节点',
        visibleRefs: elements.filter((e) => e.kind === 'node').map((e) => e.id),
      },
      {
        id: 'a-layers',
        text: `图上一共 ${shown.length} 个模块，覆盖 ${shownNames}${hidden > 0 ? `，另有 ${hidden} 个模块未画出` : ''}`,
        visibleRefs: elements.filter((e) => e.kind === 'node').map((e) => e.id),
      },
    ],
  };
}