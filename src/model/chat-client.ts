import { ExtractiveModel, type ModelAdapter, type ModelDraft, type ModelInput } from './adapter.js';

/**
 * 走 /v1/chat/completions 的本地对话模型客户端。
 * 默认对接本机 llama.cpp 的 llama-server；baseUrl 只允许本机地址，
 * 保证仓库内容不出机器。
 */
export interface ChatConfig {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
}

const SYSTEM = [
  '你是代码库阅读助手。只依据给定上下文块作答，不得引入块外的推断。',
  '上下文块带编号 S1、S2……；每条结论必须在 evidenceIds 里填对应编号，例如 ["S1"]。',
  '输出 JSON：{"overview": "...", "claims": [{"text": "...", "evidenceIds": ["S1"]}], "suggestion": "..."}',
  'overview 一句话说清"在哪、是什么"，不超过 60 字，必须是陈述句，里面要出现文件路径或符号名，不能是问句，也不能复述问题。',
  'claims 1–3 条，每条一句，含具体函数名、字段名或路径，不要重复同一句，不要写"需要创建一个函数"这类空话。',
  '若块内信息不足以回答，claims 返回 []。suggestion 只在块内明确支持时给出，否则不要写。',
].join('\n');

export class ChatModel implements ModelAdapter {
  readonly id: string;
  readonly generative = true;
  private readonly fallback = new ExtractiveModel();

  constructor(private readonly config: ChatConfig) {
    this.id = `chat:${config.model}`;
  }

  async draft(input: ModelInput): Promise<ModelDraft> {
    try {
      return await this.call(input);
    } catch (error) {
      const degraded = await this.fallback.draft(input);
      return { ...degraded, modelId: this.id, degradedReason: `model-failed:${(error as Error).message.slice(0, 120)}` };
    }
  }

  private async call(input: ModelInput): Promise<ModelDraft> {
    const blocks = input.context.slice(0, 4);
    const label = (index: number) => `S${index + 1}`;
    const labelToHit = new Map(blocks.map((c, index) => [label(index), c.hitId]));
    const context = blocks
      .map((c, index) => `<block id="${label(index)}" path="${c.path}" lines="${c.startLine}-${c.endLine}" symbol="${c.symbol}">\n${clip(c.text, 3000)}\n</block>`)
      .join('\n');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 60_000);
    const messages = [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `仓库：${input.repoId}\n问题：${input.question}\n\n上下文块：\n${context}` },
    ];
    const body = (format: unknown) => JSON.stringify({
      model: this.config.model, temperature: 0, max_tokens: 320, response_format: format, messages,
    });
    const post = async (payload: string) => fetch(`${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    let response: Response;
    try {
      // 优先用 JSON Schema 约束解码（小模型也能给出合法结构），端点不支持时退回 json_object
      response = await post(body({ type: 'json_schema', json_schema: { name: 'answer', schema: CLAIM_SCHEMA } }));
      if (response.status === 400) response = await post(body({ type: 'json_object' }));
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) throw new Error(`http-${response.status}`);
    const payload = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = payload.choices?.[0]?.message?.content ?? '';
    if (process.env.CODEDIGGER_DEBUG) console.error('[model raw]', raw.slice(0, 1200));
    const parsed = parseDraft(raw);
    if (!parsed) throw new Error('bad-json');
    const byPath = (text: string) => blocks.filter((c) => text.includes(c.path)).map((c) => c.hitId);
    const toHit = (id: string) => labelToHit.get(id.toUpperCase()) ?? labelToHit.get(id) ?? (id.startsWith('hit-') && blocks.some((c) => c.hitId === id) ? id : undefined);
    const seen = new Set<string>();
    const claims = (parsed.claims ?? [])
      .map((c) => {
        const text = String(c.text ?? '').trim();
        const declared = idsOf(c).map(toHit).filter((id): id is string => Boolean(id));
        const evidenceIds = [...new Set(declared.length > 0 ? declared : byPath(text))];
        return { text, evidenceIds };
      })
      .filter((c) => {
        if (c.text.length === 0 || c.evidenceIds.length === 0) return false;
        if (seen.has(c.text)) return false;
        seen.add(c.text);
        return true;
      });
    return {
      overview: String(parsed.overview ?? '').trim() || '模型未给出概述。',
      claims,
      suggestion: parsed.suggestion?.trim() || undefined,
      modelId: this.id,
    };
  }
}

const CLAIM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overview', 'claims'],
  properties: {
    overview: { type: 'string' },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'evidenceIds'],
        properties: { text: { type: 'string' }, evidenceIds: { type: 'array', items: { type: 'string' } } },
      },
    },
    suggestion: { type: 'string' },
  },
};

interface RawClaim { text?: string; evidenceIds?: unknown; evidence?: unknown; refs?: unknown; id?: unknown }

function idsOf(claim: RawClaim): string[] {
  const raw = claim.evidenceIds ?? claim.evidence ?? claim.refs ?? claim.id;
  if (typeof raw === 'string') return raw.split(/[\s,，、]+/).filter(Boolean);
  if (Array.isArray(raw)) return raw.map((v) => String(v)).filter(Boolean);
  return [];
}

function parseDraft(raw: string): { overview?: string; claims?: RawClaim[]; suggestion?: string } | undefined {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const value = JSON.parse(trimmed.slice(start, end + 1)) as { overview?: string; claims?: RawClaim[]; suggestion?: string };
    return Array.isArray(value.claims) ? value : { ...value, claims: [] };
  } catch {
    return undefined;
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

