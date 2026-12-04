import type { Hit } from '../schema/types.js';

export interface ModelInput {
  question: string;
  /** 已按相关性排序、且每条都带 hitId 的上下文块 */
  context: { hitId: string; path: string; startLine: number; endLine: number; symbol: string; text: string }[];
  repoId: string;
}

export interface ModelDraft {
  overview: string;
  claims: { text: string; evidenceIds: string[] }[];
  /** 模型可选给出建议；无证据时应为空 */
  suggestion?: string;
  modelId: string;
  degradedReason?: string;
}

export interface ModelAdapter {
  readonly id: string;
  /** 是否具备自然语言归纳能力；纯检索桩返回 false */
  readonly generative: boolean;
  draft(input: ModelInput): Promise<ModelDraft>;
}

/** 确定性检索桩：不编造语义，仅把检索结果结构化陈述，用于链路联调与负例兜底 */
export class ExtractiveModel implements ModelAdapter {
  readonly id = 'extractive-stub';
  readonly generative = false;

  async draft(input: ModelInput): Promise<ModelDraft> {
    const top = input.context.slice(0, 3);
    if (top.length === 0) {
      return { overview: '未检索到相关代码块。', claims: [], modelId: this.id, degradedReason: 'no-context' };
    }
    const modules = [...new Set(top.map((c) => c.path.split('/')[0]))];
    const overview = `在 ${modules.join(' / ')} 中检索到 ${top.length} 处相关代码，最相关的一处在 ${top[0].path}:${top[0].startLine}–${top[0].endLine}（${top[0].symbol}）。`;
    const claims = top.map((c) => ({
      text: `${c.symbol}（${c.path}:${c.startLine}–${c.endLine}）与问题相关，首行内容：${firstLine(c.text)}`,
      evidenceIds: [c.hitId],
    }));
    return { overview, claims, modelId: this.id, degradedReason: 'deterministic-extractive' };
  }
}

function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  return line.trim().slice(0, 80);
}