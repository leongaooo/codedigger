/**
 * 码探 CodeDigger 产物 schema。
 * 口径对齐 Feature 仓 docs/artifact-schema.md：
 * - 结论与出处分列，每条结论必须挂已校验的 hitId
 * - 检索为空时走 miss 降级，不编造文件或行号
 */

export type RetrievalStatus = 'hit' | 'empty' | 'error';
export type GenerationStatus = 'ok' | 'timeout' | 'error' | 'skipped';
export type CitationStatus = 'verified' | 'unverified' | 'none';
export type AnswerStatus = 'hit' | 'partial' | 'miss' | 'unavailable';
export type SupportStatus = 'supported' | 'partial' | 'unsupported';
export type Priority = 'low' | 'mid' | 'high';

export interface Hit {
  hitId: string;
  path: string;
  startLine: number;
  endLine: number;
  /** 片段标题：符号名，或文件首行说明 */
  title: string;
  snippet: string;
  moduleId: string;
  kind: 'code' | 'doc' | 'config';
  score?: { type: 'keyword'; value: number };
}

export interface Claim {
  text: string;
  evidenceIds: string[];
  supportStatus: SupportStatus;
}

export interface Issue {
  issueId: string;
  title: string;
  priority: Priority;
  /** 现象：问题点与影响 */
  point: string;
  location: { hitId: string; path: string; startLine: number; endLine: number };
  /** 改进方向：仅文字描述 + 位置回指，不含补丁 */
  suggestion: string;
  evidenceIds: string[];
  refs: string[];
  supportStatus: SupportStatus;
}

export interface Trace {
  retrieval: RetrievalStatus;
  generation: GenerationStatus;
  citation: CitationStatus;
  revision: string;
  model: string;
  contextChunks: number;
  durationMs: number;
}

export interface AnswerCard {
  question: string;
  repoId: string;
  revision: string;
  modelId: string;
  createdAt: string;
  answerStatus: AnswerStatus;
  overview: string;
  claims: Claim[];
  hits: Hit[];
  issues?: Issue[];
  references: Hit[];
  relatedModules: string[];
  trace: Trace;
  degradedReason?: string;
}

export interface RepoModule {
  name: string;
  dir: string;
  summary: string;
  entryFiles: string[];
  dependsOn: string[];
  layer: 'app' | 'core' | 'base' | 'docs' | 'asset' | 'other';
  fileCount: number;
  lineCount: number;
}

export interface RepoMap {
  repoId: string;
  revision: string;
  indexedAt: string;
  modules: RepoModule[];
  edges: { from: string; to: string; kind: 'imports' | 'uses'; evidence: string }[];
  stats: { files: number; chunks: number; lines: number };
}