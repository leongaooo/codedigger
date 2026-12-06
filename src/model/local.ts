import { ChatModel } from './chat-client.js';
import type { ModelAdapter } from './adapter.js';
import { ExtractiveModel } from './adapter.js';

const DEFAULT_URL = 'http://127.0.0.1:8080/v1';

/**
 * 本地模型适配器：接本机 llama.cpp 的 `llama-server`（OpenAI 兼容路由）。
 * 模型文件、进程、端口都在本机，不经过任何外部服务。
 */
export class LocalModel extends ChatModel {
  constructor(modelName: string, baseUrl = DEFAULT_URL) {
    const clean = modelName.split('/').pop()!.replace(/\.gguf$/i, '').replace(/-q\d+_k_m$/i, '');
    // 2 核机器上 0.5B 跑满 700 token 要 20s+，超过 4.5 秒就别等了，直接降级到确定性结论
    const timeoutMs = Number(process.env.CODEDIGGER_MODEL_TIMEOUT ?? 4500);
    super({ baseUrl, model: modelName, timeoutMs });
    (this as { id: string }).id = `local:${clean}`;
  }
}

/** 探测本机 llama-server 是否就绪（1 秒超时），就绪则返回模型名 */
export async function probeLocalModel(baseUrl = DEFAULT_URL): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, { signal: controller.signal });
    if (!res.ok) return undefined;
    const payload = (await res.json()) as {
      data?: { id?: string }[];
      models?: { name?: string; model?: string }[];
    };
    return payload.data?.[0]?.id ?? payload.models?.[0]?.name ?? 'local';
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function modelAuto(): Promise<ModelAdapter> {
  const baseUrl = process.env.CODEDIGGER_LOCAL_URL ?? DEFAULT_URL;
  const name = process.env.CODEDIGGER_LOCAL_MODEL;
  const detected = await probeLocalModel(baseUrl);
  if (!detected) return new ExtractiveModel();
  return new LocalModel(name ?? detected, baseUrl);
}