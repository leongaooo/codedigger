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

function renderCard(card, source) {
  const wrap = el('div', 'qa');
  const askBubble = el('div', 'ask', card.question);
  wrap.append(askBubble);

  const cardEl = el('div', 'card');
  const head = el('div', 'card-head');
  head.append(el('span', `status ${card.answerStatus}`, STATUS_TEXT[card.answerStatus] ?? card.answerStatus));
  const sourceTag = source === 'gitcode' ? ' · 国内镜像' : source === 'gh-proxy' ? ' · 加速代理' : '';
  head.append(el('span', 'meta', `${card.repoId}@${card.revision}${sourceTag}`));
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
  if (!state.activeId) {
    setFoot('先在上面加一个 GitHub 仓库，再提问');
    return;
  }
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
      body: JSON.stringify({ question: text, repo: state.activeId }),
    });
    const card = await res.json();
    holder.replaceWith(renderCard(card, state.repos.find((r) => r.id === state.activeId)?.source));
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

$('repo-line').onclick = () => {
  state.detailOpen = !state.detailOpen;
  renderRepoBar();
};

function setMapCollapsed(collapsed) {
  $('map-body').classList.toggle('collapsed', collapsed);
  $('map').classList.toggle('collapsed', collapsed);
  $('map-toggle').textContent = collapsed ? '展开' : '收起';
}

$('map-toggle').onclick = () => {
  setMapCollapsed(!$('map-body').classList.contains('collapsed'));
};

const state = { repos: [], activeId: localStorage.getItem('codedigger-active') ?? '', pollTimer: null, detailOpen: false };

function setFoot(text) { footNote.textContent = text; }

function repoLabel(repo) { return `${repo.owner}/${repo.name}`; }

const SOURCE_TEXT = {
  gitcode: '国内镜像 GitCode',
  codeload: 'GitHub 直连',
  'gh-proxy': '加速代理',
  'github-git': 'GitHub 直连',
};

function sourceText(repo) {
  if (!repo.source) return repo.status === 'ready' ? '未记录' : '拉取中';
  return SOURCE_TEXT[repo.source] ?? repo.source;
}

function chipState(repo) {
  if (repo.status === 'failed') return 'failed';
  if (['queued', 'cloning', 'indexing'].includes(repo.status)) return 'busy';
  return 'ready';
}

function statusLine(repo) {
  if (repo.status === 'queued') return '排队中';
  if (repo.status === 'cloning') return '拉取中';
  if (repo.status === 'indexing') return '建索引中';
  if (repo.status === 'failed') return repo.error || '失败';
  return repo.featured ? '示例仓库' : '已就绪';
}

function renderRepoBar() {
  const list = $('repo-list');
  list.innerHTML = '';
  if (state.repos.length === 0) {
    list.append(el('span', 'repo-empty', '还没有仓库，填 owner/repo 加一个'));
  }
  for (const repo of state.repos) {
    const chip = el('div', `repo-chip${repo.id === state.activeId ? ' on' : ''} ${chipState(repo)}`);
    chip.append(el('span', 'chip-dot'));
    chip.append(el('span', 'chip-name', repoLabel(repo)));
    chip.onclick = () => selectRepo(repo.id);
    chip.title = `${repoLabel(repo)} · ${statusLine(repo)} · 来源 ${sourceText(repo)}`;
    list.append(chip);
  }
  const active = state.repos.find((r) => r.id === state.activeId);
  $('repo-name').textContent = active ? repoLabel(active) : '未选仓库';
  $('repo-rev').textContent = active ? `@${active.sha ?? ''}` : '';
  renderDetail(active);
}

function renderDetail(repo) {
  const box = $('repo-detail');
  $('repo-line').classList.toggle('open', state.detailOpen);
  if (!repo || !state.detailOpen) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '';
  const rows = [
    ['状态', statusLine(repo)],
    ['来源', sourceText(repo)],
    ['版本', repo.sha ? repo.sha : '—'],
    repo.featured ? ['说明', '公共示例仓，不计入配额'] : ['有效期', repo.daysLeft == null ? '—' : `剩余 ${repo.daysLeft} 天`],
    ['规模', repo.status === 'ready' ? `${repo.files} 文件 · ${repo.chunks} 代码块` : '—'],
  ];
  const grid = el('div', 'detail-grid');
  for (const [key, value] of rows) {
    const row = el('div', 'detail-row');
    row.append(el('span', 'detail-key', key));
    row.append(el('span', 'detail-val', String(value)));
    grid.append(row);
  }
  box.append(grid);
  if (!repo.featured) {
    const actions = el('div', 'detail-actions');
    const renew = el('button', 'ghost small', '续期 7 天');
    renew.onclick = async () => {
      const res = await fetch(`api/repo/${repo.id}/renew`, { method: 'POST' });
      if (!res.ok) { $('repo-error').textContent = '今天已经续过期了'; return; }
      $('repo-error').textContent = '';
      await refreshRepos();
    };
    const del = el('button', 'ghost small danger', '删除仓库');
    del.onclick = async () => {
      await fetch(`api/repo/${repo.id}`, { method: 'DELETE' });
      if (state.activeId === repo.id) state.activeId = '';
      await refreshRepos();
      loadMap();
    };
    actions.append(renew, del);
    box.append(actions);
  }
}

function selectRepo(id) {
  state.activeId = id;
  localStorage.setItem('codedigger-active', id);
  renderRepoBar();
  loadMap();
}

async function refreshRepos() {
  const data = await (await fetch('api/repos')).json();
  state.repos = data.repos ?? [];
  if (data.quota?.maxRepos) {
    const used = data.quota.used?.repos ?? state.repos.filter((r) => !r.featured).length;
    const cap = data.quota.maxSingleKb ? Math.round(data.quota.maxSingleKb / 1024) : 0;
    $('repo-quota').textContent = cap && cap < 512
      ? `${used}/${data.quota.maxRepos} 个仓库 · 单仓上限 ${cap}MB`
      : `${used}/${data.quota.maxRepos} 个仓库`;
  }
  if (!state.repos.some((r) => r.id === state.activeId)) {
    state.activeId = state.repos.find((r) => r.status === 'ready')?.id ?? state.repos[0]?.id ?? '';
    localStorage.setItem('codedigger-active', state.activeId);
  }
  renderRepoBar();
  const busy = state.repos.some((r) => ['queued', 'cloning', 'indexing'].includes(r.status));
  if (busy && !state.pollTimer) {
    state.pollTimer = setInterval(async () => {
      await refreshRepos();
      if (!state.repos.some((r) => ['queued', 'cloning', 'indexing'].includes(r.status))) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        loadMap();
      }
    }, 2500);
  }
}

async function loadMap() {
  const body = $('map-body');
  body.innerHTML = '';
  const repo = state.repos.find((r) => r.id === state.activeId);
  if (!repo) { body.append(el('div', 'map-empty', '先加一个仓库')); return; }
  if (repo.status !== 'ready') { body.append(el('div', 'map-empty', statusLine(repo))); return; }
  try {
    const map = await (await fetch(`api/map?repo=${repo.id}`)).json();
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
    body.append(el('div', 'map-empty', '仓库结构未生成'));
  }
}

$('repo-form').onsubmit = async (event) => {
  event.preventDefault();
  const url = $('repo-input').value.trim();
  if (!url) return;
  $('repo-error').textContent = '';
  const res = await fetch('api/repo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  let data = {};
  try { data = await res.json(); } catch { /* nginx 限流等返回非 JSON */ }
  if (!res.ok) {
    $('repo-error').textContent = data.error ?? (res.status === 429 ? '操作太频繁，等一分钟再试' : '添加失败');
    return;
  }
  $('repo-input').value = '';
  state.activeId = data.id;
  localStorage.setItem('codedigger-active', data.id);
  await refreshRepos();
  loadMap();
};

async function boot() {
  renderSamples();
  if (window.innerWidth <= 900) setMapCollapsed(true);
  try {
    const health = await (await fetch('api/health')).json();
    $('model-line').textContent = health.generative ? health.model : `${health.model}（无模型）`;
  } catch {
    $('repo-name').textContent = '服务未就绪';
  }
  try {
    await refreshRepos();
    await loadMap();
  } catch {
    $('map-body').textContent = '仓库列表读取失败';
  }
}

boot();
