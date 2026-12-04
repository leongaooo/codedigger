import { ExtractiveModel, type ModelAdapter, type ModelDraft, type ModelInput } from './adapter.js';

/**
 * OpenAI 兼容端点适配器（/v1/chat/completions）。
 * 只从环境变量读配置，不落盘、不写死任何密钥：
 *   CODEDIGGER_BASE_URL  例：https://host/v1
 *   CODEDIGGER_API_KEY
 *   CODEDIGGER_MODEL     例：gpt-6.2-sol
 */
export interface OpenAIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

const SYSTEM = [
  '你是代码库阅读助手。只允许依据给定上下文块作答，不得引入上下文之外的推断。',
  '输出严格 JSON：{"overview": string, "claims": [{"text": string, "evidenceIds": string[]}], "suggestion": string}',
  '每条 claim 必须带至少一个 evidenceIds（取上下文块的 id）；上下文不足以回答时 claims 返回空数组。',
  'overview 不超过 80 字，说清"在哪、是什么"。claims 2–4 条，每条一句话，落到具体符号与行为。',
  'suggestion 只给方向性建议，且仅在上下文支持时给出；否则省略该字段。',
].join('\n');

export class OpenAIModel implements ModelAdapter {
  readonly id: string;
  readonly generative = true;
  private readonly fallback = new ExtractiveModel();

  constructor(private readonly config: OpenAIConfig) {
    this.id = `openai:${config.model}`;
  }

  async draft(input: ModelInput): Promise<ModelDraft> {
    try {
      return await this.call(input);
    } catch (error) {
      const degraded = await this.fallback.draft(input);
      return { ...degraded, modelId: this.id, degradedReason: `openai-failed:${(error as Error).message.slice(0, 120)}` };
    }
  }

  private async call(input: ModelInput): Promise<ModelDraft> {
    const context = input.context
      .map((c) => `<block id="${c.hitId}" path="${c.path}" lines="${c.startLine}-${c.endLine}" symbol="${c.symbol}">\n${clip(c.text, 4000)}\n</block>`)
      .join('\n');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 60_000);
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `仓库：${input.repoId}\n问题：${input.question}\n\n上下文块：\n${context}` },
          ],
        }),
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) throw new Error(`http-${response.status}`);
    const payload = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = payload.choices?.[0]?.message?.content ?? '';
    const parsed = JSON.parse(raw) as { overview?: string; claims?: { text?: string; evidenceIds?: string[] }[]; suggestion?: string };
    const allowed = new Set(input.context.map((c) => c.hitId));
    const claims = (parsed.claims ?? [])
      .map((c) => ({ text: String(c.text ?? '').trim(), evidenceIds: (c.evidenceIds ?? []).filter((id) => allowed.has(id)) }))
      .filter((c) => c.text.length > 0 && c.evidenceIds.length > 0);
    return {
      overview: String(parsed.overview ?? '').trim() || '模型未给出概述。',
      claims,
      suggestion: parsed.suggestion?.trim() || undefined,
      modelId: this.id,
    };
  }
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

export function modelFromEnv(): ModelAdapter {
  const baseUrl = process.env.CODEDIGGER_BASE_URL;
  const apiKey = process.env.CODEDIGGER_API_KEY;
  const model = process.env.CODEDIGGER_MODEL;
  if (baseUrl && apiKey && model) return new OpenAIModel({ baseUrl, apiKey, model });
  return new ExtractiveModel();
}