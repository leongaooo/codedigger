/** 确定性检索桩：不编造语义，仅把检索结果结构化陈述，用于链路联调与负例兜底 */
export class ExtractiveModel {
    id = 'extractive-stub';
    generative = false;
    async draft(input) {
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
function firstLine(text) {
    const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
    return line.trim().slice(0, 80);
}
