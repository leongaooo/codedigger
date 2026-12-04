const $ = (id) => document.getElementById(id);
const stream = $('stream');
const input = $('question');
const sendBtn = $('send');
const footNote = $('foot-note');

const STATUS_TEXT = { hit: '已匹配', partial: '部分匹配', miss: '未匹配', unavailable: '无法确认' };
const REASON_TEXT = {
  'model-claims-empty': '模型这次没给出可用结论，上面是已校验的代码片段',
  'no-context': '上下文不足，未调用模型',
  'retrieval-empty': '仓库里没有相关内容',
  'citation-failed': '出处校验未通过，按规则不出结论',
};

const TRACE_LABEL = {
  retrieval: { hit: '检索命中', empty: '检索为空' },
  generation: { ok: '已生成', skipped: '跳过', degraded: '降级' },
  citation: { verified: '出处已校验', unverified: '出处未通过', none: '无出处' },
};
const SAMPLES = [
  'MCP 工具是怎么注册和对外暴露的？',
  '评估脚本怎么运行、断言了什么？',
  '证据哈希是怎么算出来的？',
  '这个仓库大概由哪些模块组成？',
];

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('codedigger-theme', theme);
}

$('theme').onclick = () => {
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
};
setTheme(localStorage.getItem('codedigger-theme') ?? 'dark');

function syncSend() {
  sendBtn.disabled = input.value.trim().length === 0;
}
input.addEventListener('input', syncSend);
syncSend();

function renderSamples() {
  const host = $('samples');
  if (!host) return;
  for (const text of SAMPLES) {
    const chip = el('button', 'sample', text);
    chip.type = 'button';
    chip.onclick = () => ask(text);
    host.append(chip);
  }
}

function traceBlock(trace) {
  const box = el('details', 'trace');
  box.append(el('summary', null, '技术详情'));
  const body = el('div', 'trace-body');
  const rows = [
    ['检索', TRACE_LABEL.retrieval[trace.retrieval] ?? trace.retrieval],
    ['生成', TRACE_LABEL.generation[trace.generation] ?? trace.generation],
    ['出处', TRACE_LABEL.citation[trace.citation] ?? trace.citation],
    ['版本', trace.revision],
    ['模型', trace.model],
    ['上下文', `${trace.contextChunks} 块`],
    ['耗时', `${trace.durationMs} ms`],
  ];
  for (const [key, value] of rows) body.append(el('div', null, `${key}｜${value}`));
  box.append(body);
  return box;
}

function renderCard(card) {
  const wrap = el('div', 'qa');
  const askBubble = el('div', 'ask', card.question);
  wrap.append(askBubble);

  const cardEl = el('div', 'card');
  const head = el('div', 'card-head');
  head.append(el('span', `status ${card.answerStatus}`, STATUS_TEXT[card.answerStatus] ?? card.answerStatus));
  head.append(el('span', 'meta', `${card.repoId}@${card.revision}`));
  cardEl.append(head);

  if (card.answerStatus === 'miss' || card.answerStatus === 'unavailable') {
    const panel = el('div', 'miss-panel');
    panel.append(el('div', 'big', card.answerStatus === 'miss' ? '仓库内未找到相关内容' : '检索到的片段未通过校验'));
    panel.append(el('div', null, card.overview));
    cardEl.append(panel);
    cardEl.append(traceBlock(card.trace));
    wrap.append(cardEl);
    return wrap;
  }

  cardEl.append(el('p', 'overview', card.overview));

  if (card.claims.length > 0) {
    const list = el('ul', 'claims');
    for (const claim of card.claims) {
      const item = el('li', `claim ${claim.supportStatus === 'supported' ? '' : 'unsupported'}`);
      item.append(el('span', 'dot'));
      item.append(el('p', null, claim.text));
      list.append(item);
    }
    cardEl.append(list);
  }

  if (card.references.length > 0) {
    const refs = el('ul', 'refs');
    for (const ref of card.references) {
      const item = el('li');
      item.append(el('span', 'ref-path', ref.path));
      item.append(el('span', 'ref-lines', `${ref.startLine}–${ref.endLine}`));
      item.append(el('span', 'ref-sym', ref.title));
      refs.append(item);
    }
    cardEl.append(refs);
  }

  cardEl.append(traceBlock(card.trace));
  wrap.append(cardEl);
  return wrap;
}

function highlightModules(modules) {
  const set = new Set(modules ?? []);
  for (const node of document.querySelectorAll('.mod')) {
    node.classList.toggle('hot', set.has(node.dataset.name));
  }
}

async function ask(question) {
  const text = question.trim();
  if (!text) return;
  $('intro')?.remove();
  input.value = '';
  syncSend();

  const pending = el('div', 'card');
  const head = el('div', 'card-head');
  head.append(el('span', 'status hit', '正在检索'));
  pending.append(head);
  const loading = el('div', 'loading', '在仓库里找相关代码 ');
  const dots = el('span', 'typing');
  dots.append(el('i'), el('i'), el('i'));
  loading.append(dots);
  pending.append(loading);
  const holder = el('div', 'qa');
  holder.append(el('div', 'ask', text));
  holder.append(pending);
  stream.append(holder);
  holder.scrollIntoView({ block: 'start', behavior: 'smooth' });

  try {
    const res = await fetch('api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: text }),
    });
    const card = await res.json();
    holder.replaceWith(renderCard(card));
    highlightModules(card.relatedModules);
    const humanReason = REASON_TEXT[String(card.degradedReason).split(':')[0]];
    if (humanReason) footNote.textContent = humanReason;
    else footNote.textContent = '只读 · 不生成本地修改';
    holder.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (error) {
    pending.remove();
    const fail = el('div', 'card');
    fail.append(el('div', 'miss-panel', `请求失败：${error.message}`));
    holder.append(fail);
  }
}

$('composer').onsubmit = (event) => {
  event.preventDefault();
  ask(input.value);
};

$('map-toggle').onclick = () => {
  const body = $('map-body');
  const collapsed = body.classList.toggle('collapsed');
  $('map-toggle').textContent = collapsed ? '展开' : '收起';
};

async function boot() {
  renderSamples();
  try {
    const health = await (await fetch('api/health')).json();
    $('repo-name').textContent = health.repoId;
    $('repo-rev').textContent = health.revision;
    $('model-line').textContent = health.generative ? health.model : `${health.model}（无模型）`;
  } catch {
    $('repo-name').textContent = '服务未就绪';
  }
  try {
    const map = await (await fetch('api/map')).json();
    const body = $('map-body');
    for (const mod of map.modules ?? []) {
      const node = el('div', 'mod');
      node.dataset.name = mod.name;
      const top = el('div', 'mod-top');
      top.append(el('span', 'mod-name', mod.name));
      top.append(el('span', 'mod-layer', mod.layer));
      top.append(el('span', 'mod-count', `${mod.fileCount} 文件`));
      node.append(top);
      if (mod.summary) node.append(el('div', 'mod-sum', mod.summary));
      body.append(node);
    }
  } catch {
    $('map-body').textContent = '仓库结构未生成';
  }
}

boot();