// 会话 sid 由浏览器自己生成并固定，随请求头带给后端。
// 走 Vercel 反代时 set-cookie 偶尔落不住，会导致每次请求换 sid：
// 明明加成功了，刷新后「我的仓库」还是空的。用请求头传 sid 就不受这条链路影响。
const CD_SID = (() => {
  let v = '';
  try { v = localStorage.getItem('cd-sid') ?? ''; } catch { /* 隐私模式读不到 */ }
  if (!/^[a-f0-9]{32}$/.test(v)) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    v = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('cd-sid', v); } catch { /* 存不了就本次有效 */ }
  }
  return v;
})();

const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const opts = init ? { ...init } : {};
  if (/(^|\/)api\//.test(raw)) {
    const headers = new Headers(opts.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('x-sid', CD_SID);
    opts.headers = headers;
  }
  return nativeFetch(input, opts);
};

const $ = (id) => document.getElementById(id);
const stream = $('stream');
const input = $('question');
const sendBtn = $('send');
const footNote = $('foot-note');
const pop = $('repopop');

const inner = document.createElement('div');
inner.className = 'inner';
const firstIntro = $('intro');
if (firstIntro) inner.append(firstIntro);
stream.append(inner);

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
// 示例问题按「先看懂 → 再跑起来 → 再看机制」分组，避免一次堆八个按钮
const SAMPLE_GROUPS = [
  { label: '看懂结构', items: ['这个仓库大概由哪些模块组成？', '入口文件在哪、启动流程是什么？'] },
  { label: '跑起来', items: ['dev server 是怎么启动的？', '测试怎么跑？', '配置在哪、怎么改？'] },
  { label: '关键机制', items: ['它会监听哪些端口？', '错误和异常是怎么处理的？'] },
];
const RECENT_KEY = 'codedigger-recent';
const SOURCE_TEXT = {
  gitcode: '国内镜像 GitCode',
  codeload: 'GitHub 直连',
  'gh-proxy': '加速代理',
  'github-git': 'GitHub 直连',
};
const SOURCE_SHORT = { gitcode: '镜像', codeload: '直连', 'gh-proxy': '代理', 'github-git': '直连' };
const LAYER_TEXT = { app: '应用', core: '核心', base: '基础', docs: '文档', asset: '资源', other: '其他' };

const state = {
  repos: [],
  activeId: localStorage.getItem('codedigger-active') ?? '',
  pollTimer: null,
  mapOpen: false,
  lastModules: [],
  onlyHits: false,
  mapCache: {},
  turns: [],
};


/* 接口一律带上限：源站（3GB 小机器）偶尔会卡住不返回，
   没有超时的话界面就永远停在骨架屏上，用户只会以为坏了 */
const API_TIMEOUT_MS = 20000;
async function apiFetch(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    return await fetch(url, { ...(init || {}), signal: ctrl.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('接口 20 秒没回话，源站可能忙或断了，等十秒再点一次');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

/* ── 主题 ── */
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('codedigger-theme', theme);
}
$('theme').onclick = () => {
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
};
const storedTheme = localStorage.getItem('codedigger-theme');
const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
setTheme(storedTheme ?? (prefersLight ? 'light' : 'dark'));

/* ── 输入框 ── */
function syncSend() { sendBtn.disabled = input.value.trim().length === 0; }
input.addEventListener('input', syncSend);
syncSend();

function setFoot(text) { footNote.textContent = text; }

const introTemplate = $('intro').cloneNode(true);

function recentQuestions() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((q) => typeof q === 'string').slice(0, 3) : [];
  } catch {
    return [];
  }
}

function remember(question) {
  const next = [question, ...recentQuestions().filter((q) => q !== question)].slice(0, 6);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

function sampleChip(text) {
  const chip = el('button', 'sample', text);
  chip.type = 'button';
  chip.onclick = () => ask(text);
  return chip;
}

// 当前仓库自己的模块名，示例问题就能贴着这个仓库问，而不是通用套话
function repoGroups() {
  const modules = state.mapCache[state.activeId];
  if (!Array.isArray(modules) || modules.length === 0) return [];
  const top = modules.filter((m) => m.name !== 'root').slice(0, 2).map((m) => m.name);
  if (top.length === 0) return [];
  const items = top.map((name) => `${name} 里面都是什么？`);
  items.push('这些模块之间是怎么串起来的？');
  return [{ label: '这个仓库', items }];
}

async function loadSamplesMap() {
  const repo = state.repos.find((r) => r.id === state.activeId);
  if (!repo || repo.status !== 'ready' || state.mapCache[repo.id]) return;
  try {
    const map = await apiFetch(`api/map?repo=${repo.id}`).then((r) => r.json());
    state.mapCache[repo.id] = map.modules ?? [];
    if (!inner.querySelector('.intro')?.isConnected) return;
    const host = $('samples');
    if (host) renderSamples(host);
  } catch { /* 拉不到就用通用示例 */ }
}

function renderSamples(host) {
  host.innerHTML = '';
  // 手机屏只留三个最有用的入口，其余靠打字问
  if (typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches) {
    const picks = [];
    const mine = repoGroups()[0];
    if (mine) picks.push(mine.items[0]);
    for (const group of SAMPLE_GROUPS) {
      for (const text of group.items) if (picks.length < 3) picks.push(text);
    }
    const chips = el('div', 'sample-chips');
    for (const text of picks.slice(0, 3)) chips.append(sampleChip(text));
    host.append(chips);
    return;
  }
  for (const group of [...repoGroups(), ...SAMPLE_GROUPS]) {
    const row = el('div', 'sample-group');
    row.append(el('span', 'sample-label', group.label));
    const chips = el('div', 'sample-chips');
    for (const text of group.items) chips.append(sampleChip(text));
    row.append(chips);
    host.append(row);
  }
  const shown = new Set(SAMPLE_GROUPS.flatMap((g) => g.items));
  const recent = recentQuestions().filter((q) => !shown.has(q));
  if (recent.length > 0) {
    const row = el('div', 'sample-group recent');
    row.append(el('span', 'sample-label', '上次问过'));
    const chips = el('div', 'sample-chips');
    for (const text of recent) chips.append(sampleChip(text));
    row.append(chips);
    host.append(row);
  }
}

function renderGuide() {
  const intro = inner.querySelector('.intro');
  if (!intro) return;
  syncJudgeCta();
  intro.querySelector('.guide')?.remove();
  const repo = state.repos.find((r) => r.id === state.activeId);
  let text = '';
  let action = '';
  if (!repo) text = '还没选仓库 · 选一个现有仓库，或粘贴任意公开 GitHub 链接';
  action = '打开仓库列表';
  if (repo && repo.status !== 'ready') {
    text = `${repoLabel(repo)} 正在准备索引，好了就能提问`;
    action = '';
  }
  if (!text) return;
  const box = el('div', 'guide');
  box.append(el('span', 'guide-text', text));
  if (action) {
    const btn = el('button', 'guide-btn', action);
    btn.type = 'button';
    btn.onclick = () => setPop(true);
    box.append(btn);
  }
  const samples = intro.querySelector('.samples');
  intro.insertBefore(box, samples);
}

function renderTourEntry(intro) {
  if (intro.querySelector('.tour-entry')) return;
  const row = el('div', 'tour-entry');
  const btn = el('button', 'tour-start', '看一遍演示 ▸');
  btn.type = 'button';
  btn.onclick = () => startTour();
  row.append(el('span', 'tour-entry-text', '第一次来？'), btn);
  intro.append(row);
}

/* ── 体检报告：选好仓库就自动出结论，不用先想问题 ──
   定位判断见 docs/product-value-thesis.md：
   图的对手是文字，输入框的对手是「打开就看」。
   报告只做一件事——把「值不值得读 / 从哪开始 / 能不能用 / 敢不敢依赖 / 改哪会疼」
   这五句最容易拖着不做判断的话，提前替用户说掉，并给出可回查的路径。 */
let briefSeq = 0;
const briefCache = new Map();

function briefHost() {
  return inner.querySelector('.intro .report');
}

function briefSkeleton(host, intro) {
  host.hidden = false;
  host.innerHTML = '';
  intro?.querySelector('.jcard')?.removeAttribute('hidden');
  const sk = el('div', 'rp-skeleton');
  for (let i = 0; i < 3; i++) sk.append(el('div', 'sk'));
  host.append(sk);
}

function renderBrief(brief, host, intro, route) {
  host.hidden = false;
  host.innerHTML = '';

  const head = el('div', 'rp-head');
  head.append(el('span', 'rp-kicker', '体检报告'));
  // 镜像仓库没有 .git，revision 会是 no-git：别把这个内部标记甩给访客看
  const rev = brief.revision && !/^(no-git|unknown)$/i.test(String(brief.revision))
    ? `@${String(brief.revision).slice(0, 7)}` : '';
  head.append(el('span', 'rp-repo', `${brief.repoId}${rev}`));
  host.append(head);
  host.append(el('p', 'rp-headline', brief.headline));
  if (brief.about) host.append(el('p', 'rp-about', brief.about));

  const list = el('ol', 'rp-list');
  (brief.lines || []).forEach((line, i) => {
    const li = el('li', 'rp-item');
    li.style.setProperty('--i', String(i));
    li.append(el('span', 'rp-idx', String(i + 1).padStart(2, '0')));
    const body = el('div', 'rp-body');
    const claim = el('b', 'rp-claim', line.claim);
    if (line.basis === 'infer') claim.append(el('span', 'rp-tag', '推断'));
    if (line.basis === 'readme') claim.append(el('span', 'rp-tag', '自述'));
    body.append(claim);
    if (line.detail) body.append(el('span', 'rp-detail', line.detail));
    if (line.evidence) body.append(el('code', 'rp-ev', line.evidence));
    li.append(body);
    list.append(li);
  });
  host.append(list);

  if (route && (route.steps || []).length) {
    const box = el('div', 'rp-route');
    box.append(el('div', 'rp-route-k', '读完要多久'));
    route.steps.forEach((st) => {
      const r = el('div', `rp-rrow${st.label === '边界' ? ' dim' : ''}`);
      r.append(el('span', 'rp-rlabel', st.label));
      r.append(el('span', 'rp-rpath', st.path));
      r.append(el('b', 'rp-rmin', st.basis === 'code' ? fmtMin(st.minutes) : '按需'));
      box.append(r);
    });
    if (route.enough) box.append(el('p', 'rp-renough', route.enough));
    host.append(box);
  }

  if (brief.unknowns?.length) {
    const un = el('div', 'rp-unknown');
    un.append(el('b', '', '这里我不知道'));
    const ul = el('ul');
    brief.unknowns.forEach((u) => ul.append(el('li', '', u)));
    un.append(ul);
    host.append(un);
  }

  const foot = el('div', 'rp-foot');
  const more = el('button', 'rp-more', '看完整判定卡');
  more.type = 'button';
  more.addEventListener('click', () => openJudge());
  foot.append(more);
  foot.append(el('span', 'rp-hint', '想改哪块，直接在下面追问'));
  host.append(foot);

  // 报告就是入口：引导卡让位，样例收成一行
  intro?.querySelector('.jcard')?.setAttribute('hidden', '');
  intro?.querySelector('.samples')?.classList.add('compact');
}

async function loadBrief() {
  const host = briefHost();
  if (!host) return;
  const intro = host.closest('.intro');
  const repo = state.repos.find((r) => r.id === state.activeId);
  if (!repo || repo.status !== 'ready') {
    host.hidden = true;
    host.innerHTML = '';
    intro?.querySelector('.jcard')?.removeAttribute('hidden');
    intro?.querySelector('.samples')?.classList.remove('compact');
    return;
  }
  if (host.dataset.repo === repo.id) return;
  host.dataset.repo = repo.id;

  const seq = ++briefSeq;
  briefSkeleton(host, intro);
  try {
    let data = briefCache.get(repo.id);
    if (!data) {
      const res = await apiFetch(`api/judge?repo=${encodeURIComponent(repo.id)}`);
      if (!res.ok) throw new Error(String(res.status));
      data = await res.json();
      briefCache.set(repo.id, data);
    }
    if (seq !== briefSeq) return;
    if (!data?.brief) throw new Error('no brief');
    renderBrief(data.brief, host, intro, data.card?.route);
  } catch (e) {
    if (seq !== briefSeq) return;
    host.hidden = true;
    host.innerHTML = '';
    host.removeAttribute('data-repo');
    intro?.querySelector('.jcard')?.removeAttribute('hidden');
    intro?.querySelector('.samples')?.classList.remove('compact');
    // 别静默失败：卡住了要说一句，否则用户以为页面坏了
    const he = document.getElementById('hero-err');
    if (he) he.textContent = (e && e.message) || '简报没取到，稍后再点一次';
  }
}

function newChat() {
  state.turns = [];
  inner.innerHTML = '';
  const intro = introTemplate.cloneNode(true);
  inner.append(intro);
  renderSamples($('samples'));
  renderGuide();
  renderTourEntry(intro);
  loadBrief();
  setFoot('只读 · 不生成修改');
  stream.scrollTop = 0;
}

$('new-chat').onclick = newChat;

/* ── 仓库状态描述 ── */
function repoLabel(repo) { return repo.name ? `${repo.owner}/${repo.name}` : repo.owner; }
// 顶栏空间只够一个词，优先给仓库名：owner 在个人仓库里几乎恒定，截断它才是有用信息
function repoShort(repo) { return repo.name || repo.owner; }
function sourceText(repo) {
  if (!repo.source) return repo.status === 'ready' ? '上线前缓存（未记录）' : '拉取中';
  return SOURCE_TEXT[repo.source] ?? repo.source;
}
function sourceShort(repo) {
  if (!repo.source) return '';
  return SOURCE_SHORT[repo.source] ?? '';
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

/* ── 顶栏仓库选择器 ── */
function renderPicker() {
  const active = state.repos.find((r) => r.id === state.activeId);
  $('pick-dot').className = `pick-dot ${active ? chipState(active) : ''}`;
  $('repo-name').textContent = active ? repoShort(active) : '未选择仓库';
  $('repo-rev').textContent = active && active.sha ? `@${active.sha}` : '';
}

function curCell(key, value, mono) {
  const cell = el('div', 'cur-cell');
  cell.append(el('span', 'cur-k', key));
  cell.append(el('span', `cur-v${mono ? ' mono' : ''}`, value));
  return cell;
}

function renderPop() {
  const active = state.repos.find((r) => r.id === state.activeId);
  const cur = $('pop-cur');
  cur.innerHTML = '';
  cur.classList.toggle('empty', !active);
  if (!active) {
    cur.textContent = '还没有选中的仓库，下面加一个（owner/repo）';
  } else {
    const grid = el('div', 'cur-grid');
    grid.append(curCell('状态', statusLine(active)));
    grid.append(curCell('来源', sourceText(active)));
    grid.append(curCell('版本', active.sha || '—', true));
    grid.append(curCell('规模', active.status === 'ready' ? `${active.files} 文件 · ${active.chunks} 块` : '—'));
    grid.append(active.featured
      ? curCell('说明', '公共示例仓，不计配额')
      : curCell('有效期', active.daysLeft == null ? '—' : `剩余 ${active.daysLeft} 天`));
    cur.append(grid);
    const actions = el('div', 'cur-actions');
    if (!active.featured) {
      const renew = el('button', 'ghost small', '续期 7 天');
      renew.type = 'button';
      renew.onclick = async () => {
        const res = await apiFetch(`api/repo/${active.id}/renew`, { method: 'POST' });
        if (!res.ok) { $('repo-error').textContent = '今天已经续过期了'; return; }
        $('repo-error').textContent = '';
        await refreshRepos();
      };
      const del = el('button', 'ghost small danger', '删除仓库');
      del.type = 'button';
      del.onclick = async () => {
        await apiFetch(`api/repo/${active.id}`, { method: 'DELETE' });
        if (state.activeId === active.id) state.activeId = '';
        await refreshRepos();
        if (state.mapOpen) loadMap();
      };
      actions.append(renew, del);
    } else {
      actions.append(el('span', 'cur-note', '示例仓常驻，不占个人配额'));
    }
    cur.append(actions);
  }

  const list = $('pop-list');
  list.innerHTML = '';
  for (const repo of state.repos) {
    const row = el('button', `pop-row ${chipState(repo)}${repo.id === state.activeId ? ' on' : ''}`);
    row.type = 'button';
    row.append(el('span', 'row-dot'));
    row.append(el('span', 'row-name', repoLabel(repo)));
    row.append(el('span', 'row-src', sourceShort(repo)));
    row.append(el('span', 'row-check', repo.id === state.activeId ? '✓' : ''));
    row.onclick = () => selectRepo(repo.id);
    list.append(row);
  }
}

function setPop(open) {
  pop.hidden = !open;
  $('repo-line').classList.toggle('open', open);
  $('repo-line').setAttribute('aria-expanded', String(open));
}

$('repo-line').onclick = (event) => {
  event.stopPropagation();
  setPop(pop.hidden);
};

pop.addEventListener('click', (event) => event.stopPropagation());
document.addEventListener('click', () => setPop(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { setPop(false); closeDrawer(); closeLightbox(); }
});

/* ── 结构抽屉 ── */
function openDrawer() {
  state.mapOpen = true;
  $('drawer').classList.add('open');
  $('map-btn').classList.add('on');
  if (window.innerWidth <= 900) $('scrim').hidden = false;
  loadMap();
}
function closeDrawer() {
  state.mapOpen = false;
  $('drawer').classList.remove('open');
  $('map-btn').classList.remove('on');
  $('scrim').hidden = true;
}
$('map-btn').onclick = () => (state.mapOpen ? closeDrawer() : openDrawer());
$('map-close').onclick = closeDrawer;
$('scrim').onclick = closeDrawer;

/* ── 问答卡片 ── */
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

function refLink(repo, ref) {
  if (!repo || !repo.sha) return null;
  return `https://github.com/${repo.owner}/${repo.name}/blob/${repo.sha}/${ref.path}#L${ref.startLine}-L${ref.endLine}`;
}

function renderCard(card, repo, followUp, agent) {
  const source = repo?.source;
  const wrap = el('div', 'qa');
  wrap.append(el('div', 'ask', card.question));

  const cardEl = el('div', 'card');
  const head = el('div', 'card-head');
  head.append(el('span', `status ${card.answerStatus}`, STATUS_TEXT[card.answerStatus] ?? card.answerStatus));
  const sourceTag = source === 'gitcode' ? ' · 国内镜像' : source === 'gh-proxy' ? ' · 加速代理' : '';
  const rev2 = card.revision && !/^(no-git|unknown)$/i.test(String(card.revision))
    ? `@${String(card.revision).slice(0, 7)}` : '';
  head.append(el('span', 'meta', `${card.repoId}${rev2}${followUp ? ' · 结合上文' : ''}${sourceTag}`));
  cardEl.append(head);
  // 跑完的轨迹留在卡里：这是 agent 真实做过的事，也是排查答案可信度的线索
  if (agent) cardEl.append(agent);

  if (card.answerStatus === 'miss' || card.answerStatus === 'unavailable') {
    const panel = el('div', 'miss-panel');
    const bigText = card.answerStatus === 'miss'
      ? '仓库内未找到相关内容'
      : card.degradedReason === 'material-only'
        ? '仓库里没找到对应实现'
        : '检索到的片段未通过校验';
    panel.append(el('div', 'big', bigText));
    panel.append(el('div', null, card.overview));
    cardEl.append(panel);
    const tryRow = el('div', 'try');
    tryRow.append(el('span', 'try-label', '换个问法'));
    for (const text of ['这个仓库的入口文件在哪？', '这个仓库大概由哪些模块组成？', '依赖是怎么声明的？']) {
      const chip = el('button', 'sample small', text);
      chip.type = 'button';
      chip.onclick = () => ask(text);
      tryRow.append(chip);
    }
    cardEl.append(tryRow);
    cardEl.append(traceBlock(card.trace));
    wrap.append(cardEl);
    return wrap;
  }

  cardEl.append(el('p', 'overview', card.overview));

  const hitById = new Map((card.hits ?? []).map((hit) => [hit.hitId, hit]));
  if (card.claims.length > 0) {
    const list = el('ul', 'claims');
    const folded = card.claims.length > 4;
    if (folded) list.classList.add('folded');
    let index = -1;
    for (const claim of card.claims) {
      index += 1;
      const hide = folded && index >= 4;
      const item = el('li', `claim ${claim.supportStatus === 'supported' ? '' : 'unsupported'}${hide ? ' claim-fold' : ''}`);
      item.append(el('span', 'dot'));
      const hit = (claim.evidenceIds ?? []).map((id) => hitById.get(id)).find(Boolean);
      if (!hit) {
        item.append(el('p', null, claim.text));
        list.append(item);
        continue;
      }
      const details = el('details', 'snippet');
      details.append(el('summary', null, claim.text));
      const meta = el('div', 'snippet-meta');
      meta.append(el('span', null, `${hit.path}:${hit.startLine}–${hit.endLine}`));
      details.append(meta);
      const lines = hit.snippet.split('\n');
      const shown = lines.slice(0, 24).join('\n');
      details.append(el('pre', 'code', shown + (lines.length > 24 ? `\n… 共 ${lines.length} 行，完整内容见下方链接` : '')));
      item.append(details);
      list.append(item);
    }
    cardEl.append(list);
    if (folded) {
      const more = el('button', 'claims-more', `展开其余 ${card.claims.length - 4} 条`);
      more.type = 'button';
      more.onclick = () => {
        const open = list.classList.toggle('folded');
        more.textContent = open ? `展开其余 ${card.claims.length - 4} 条` : '收起';
      };
      cardEl.append(more);
    }
  }

  if (card.references.length > 0) {
    const refs = el('ul', 'refs');
    for (const ref of card.references) {
      const item = el('li');
      const url = refLink(repo, ref);
      if (url) {
        const link = el('a', 'ref-path', ref.path);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.title = '在 GitHub 上打开这段代码';
        item.append(link);
      } else {
        item.append(el('span', 'ref-path', ref.path));
      }
      const lineText = ref.startLine === ref.endLine ? `${ref.startLine}` : `${ref.startLine}–${ref.endLine}`;
      item.append(el('span', 'ref-lines', lineText));
      // 符号名和文件名一样时不再重复显示，免得出现「package.json package.json」
      const base = ref.path.split('/').pop() ?? '';
      item.append(el('span', 'ref-sym', ref.title === ref.path || ref.title === base ? '' : ref.title));
      refs.append(item);
    }
    cardEl.append(refs);
  }

  // 快照页没有结构图数据，chips 点了没反应，不如不显示
  if ((card.relatedModules ?? []).length > 0 && !document.body.classList.contains('snapshot')) {
    const row = el('div', 'modchips');
    row.append(el('span', 'modchips-label', '涉及模块'));
    for (const name of card.relatedModules.slice(0, 6)) {
      const chip = el('button', 'modchip', name);
      chip.type = 'button';
      chip.title = '在结构图里定位这个模块';
      chip.onclick = () => focusModule(name);
      row.append(chip);
    }
    cardEl.append(row);
  }

  cardEl.append(traceBlock(card.trace));
  if (card.route && (card.route.steps ?? []).length > 0) {
    cardEl.append(renderRoute(card.route));
  }

  if (!document.body.classList.contains('snapshot')) {
    const actions = el('div', 'card-actions');
    const share = el('button', 'share-btn', '分享这个回答');
    share.type = 'button';
    share.onclick = () => shareCard(card, share);
    actions.append(share);

    // 贴到 issue / 周报里时，纯文本比截图好用
    const md = el('button', 'share-btn ghost-btn', '复制为 Markdown');
    md.type = 'button';
    md.onclick = async () => {
      try {
        await navigator.clipboard.writeText(shareMarkdown(card, repo));
        md.textContent = '已复制';
        setTimeout(() => { md.textContent = '复制为 Markdown'; }, 1800);
      } catch {
        md.textContent = '复制失败';
        setTimeout(() => { md.textContent = '复制为 Markdown'; }, 1800);
      }
    };
    actions.append(md);

    const link = el('button', 'share-btn ghost-btn', '复制本问链接');
    link.type = 'button';
    link.onclick = async () => {
      const url = `${location.origin}${location.pathname}?repo=${encodeURIComponent(card.repoId)}&q=${encodeURIComponent(card.question)}`;
      try {
        await navigator.clipboard.writeText(url);
        link.textContent = '已复制';
        setTimeout(() => { link.textContent = '复制本问链接'; }, 1800);
      } catch {
        link.textContent = '复制失败';
        setTimeout(() => { link.textContent = '复制本问链接'; }, 1800);
      }
    };
    actions.append(link);
    cardEl.append(actions);
  }
  wrap.append(cardEl);
  return wrap;
}

function shareMarkdown(card, repo) {
  const sha = String(repo?.sha ?? card.revision ?? '').slice(0, 7);
  const lines = [
    `# ${card.question}`,
    '',
    `> ${repo?.owner ?? ''}/${repo?.name ?? ''}@${sha} · 码探 CodeDigger`,
    '',
    card.overview ?? '',
    '',
  ];
  if ((card.claims ?? []).length > 0) {
    lines.push('## 结论', '');
    card.claims.forEach((claim, index) => {
      const mark = claim.supportStatus === 'supported' ? '' : '（未通过校验）';
      lines.push(`${index + 1}. ${claim.text}${mark}`);
    });
    lines.push('');
  }
  if ((card.references ?? []).length > 0) {
    lines.push('## 出处', '');
    for (const ref of card.references) {
      lines.push(`- \`${ref.path}:${ref.startLine}-${ref.endLine}\` ${ref.title ?? ''}`.trimEnd());
    }
    lines.push('');
  }
  lines.push('—— 结论只来自仓库里的真实代码，每条都可回源核对。');
  return lines.join('\n');
}

function shareLinkBox(url) {
  const box = el('div', 'share-link');
  box.append(el('span', 'share-link-label', '快照链接（30 天有效）'));
  const input = el('input');
  input.readOnly = true;
  input.value = url;
  input.onfocus = () => input.select();
  box.append(input);
  return box;
}

async function shareCard(card, btn) {
  btn.disabled = true;
  btn.textContent = '生成中…';
  try {
    const res = await apiFetch('api/share', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: state.activeId, card }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { btn.textContent = data.error ?? '生成失败'; return; }
    const url = new URL(data.path, location.href).href;
    btn.disabled = false;
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = '链接已复制';
      btn.classList.add('done');
    } catch {
      btn.replaceWith(shareLinkBox(url));
    }
  } catch {
    btn.disabled = false;
    btn.textContent = '网络错误，再试一次';
  }
}

async function openSnapshot(id) {
  document.body.classList.add('snapshot');
  $('composer').hidden = true;
  $('repo-line').disabled = true;
  $('foot-note').textContent = '只读快照 · 30 天有效';
  inner.innerHTML = '';
  const res = await apiFetch(`api/share?id=${encodeURIComponent(id)}`);
  if (!res.ok) {
    const box = el('div', 'snap-banner');
    box.append(el('span', null, '这个快照不存在或已过期'));
    const back = el('button', 'guide-btn', '去问自己的仓库');
    back.type = 'button';
    back.onclick = () => { location.href = location.pathname; };
    box.append(back);
    inner.append(box);
    return;
  }
  const data = await res.json();
  const repo = data.repo ?? {};
  const banner = el('div', 'snap-banner');
  const when = new Date(data.createdAt ?? Date.now()).toLocaleDateString('zh-CN');
  banner.append(el('span', null, `分享的快照 · ${repo.owner}/${repo.name}@${String(repo.sha ?? '').slice(0, 7)} · ${when}`));
  const again = el('button', 'guide-btn', '再问一遍这个问题');
  again.type = 'button';
  again.onclick = () => {
    const q = encodeURIComponent(data.card?.question ?? '');
    const r = encodeURIComponent(repo.id ?? '');
    location.href = `${location.pathname}?repo=${r}&q=${q}`;
  };
  banner.append(again);
  const back = el('button', 'guide-btn', '去问自己的仓库');
  back.type = 'button';
  back.onclick = () => { location.href = location.pathname; };
  banner.append(back);
  $('repo-name').textContent = `${repo.owner}/${repo.name}`;
  $('repo-rev').textContent = String(repo.sha ?? '').slice(0, 7);
  inner.append(banner);
  inner.append(renderCard(data.card, repo, false, null));
}


/* ── 演示导览：一条不冷场的串场路径 ── */
const waitFor = (sel, ms = 8000) => new Promise((resolve) => {
  const found = document.querySelector(sel);
  if (found) return resolve(found);
  const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, ms);
  const observer = new MutationObserver(() => {
    const node = document.querySelector(sel);
    if (node) { clearTimeout(timer); observer.disconnect(); resolve(node); }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

let tourState = null;
let tourAuto = false;

function tourClear() {
  document.querySelectorAll('.tour-spot, .tour-tip').forEach((n) => n.remove());
  document.removeEventListener('keydown', tourState?.onKey ?? (() => {}));
  tourState = null;
}

function tourNext() { clearTimeout(tourState?.timer); tourState?.resolve?.('next'); }

// 自动播：每步停留一会儿自己走，适合展台/录屏时脱手
function tourArm(ms) {
  if (!tourState) return;
  clearTimeout(tourState.timer);
  if (tourAuto && ms > 0) tourState.timer = setTimeout(() => tourState?.resolve?.('next'), ms);
}

function tourPlace(spot, tip, node, text, last) {
  const pad = 8;
  const r = node.getBoundingClientRect();
  spot.style.top = `${r.top - pad}px`;
  spot.style.left = `${r.left - pad}px`;
  spot.style.width = `${r.width + pad * 2}px`;
  spot.style.height = `${r.height + pad * 2}px`;
  tip.innerHTML = '';
  tip.append(el('p', null, text));
  const actions = el('div', 'tour-actions');
  const skip = el('button', 'tour-skip', '结束');
  skip.type = 'button';
  skip.onclick = () => { tourClear(); };
  const auto = el('button', `tour-skip${tourAuto ? ' on' : ''}`, tourAuto ? '暂停' : '自动播');
  auto.type = 'button';
  auto.onclick = () => {
    tourAuto = !tourAuto;
    auto.textContent = tourAuto ? '暂停' : '自动播';
    auto.classList.toggle('on', tourAuto);
    tourArm(tourAuto ? 1600 : 0);
  };
  const next = el('button', 'tour-next', last ? '知道了' : '下一步');
  next.type = 'button';
  next.onclick = last ? () => { tourClear(); } : () => tourNext();
  actions.append(skip, auto, next);
  tip.append(actions);

  const below = r.bottom + pad + 12;
  const tipH = 118;
  const top = below + tipH < window.innerHeight ? below : Math.max(12, r.top - pad - tipH - 12);
  const tipW = Math.min(328, window.innerWidth - 24);
  tip.style.width = `${tipW}px`;
  tip.style.top = `${top}px`;
  tip.style.left = `${Math.min(Math.max(12, r.left - pad), window.innerWidth - tipW - 12)}px`;
}

async function startTour() {
  tourClear();
  const spot = el('div', 'tour-spot');
  const tip = el('div', 'tour-tip');
  document.body.append(spot, tip);
  tourState = { resolve: null };
  const step = (target) => new Promise((resolve) => { tourState.resolve = resolve; tourState.target = target; });

  const steps = [
    ['.cap', '我们只读代码：结论必须回到文件与行号，检索和校验过程全程可见。'],
    ['.repopick', '当前仓库在这里显示；换仓库、加任意公开 GitHub 仓库也都从这儿进。'],
    ['.samples', '示例问题会跟着这个仓库的结构走，不是写死的文案。', 'ask'],
    ['.agent', '提问后 agent 会逐步推进：理解问题 → 检索 → 核对出处 → 归纳 → 整理结论，每步都显示真实耗时。'],
    ['.claims', '每条结论都能展开看命中的真实代码；下面还能一键跳到结构图里的对应模块。'],
    ['.share-btn', '满意就生成一个只读快照链接，直接发出去演示。', null, true],
  ];

  for (const [sel, text, action, last] of steps) {
    const node = await waitFor(sel, 10000);
    if (!node) break;
    tourPlace(spot, tip, node, text, last);
    const pending = step(sel);
    tourArm(last ? 6000 : 3000);
    const result = await pending;
    clearTimeout(tourState?.timer);
    if (result === 'exit') break;
    if (action === 'ask') {
      const chip = document.querySelector('.samples .sample') ?? document.querySelector('.sample');
      const q = chip?.textContent?.trim();
      spot.style.opacity = '0';
      tip.style.opacity = '0';
      if (q) await ask(q);
      await new Promise((r) => setTimeout(r, 300));
      spot.style.opacity = '1';
      tip.style.opacity = '1';
    }
  }
  tourClear();
}

function focusModule(name) {
  if (!state.mapOpen) openDrawer();
  const scroll = () => {
    const node = [...document.querySelectorAll('.mod')].find((n) => n.dataset.name === name);
    if (!node) return;
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1600);
  };
  if (state.mapOpen) requestAnimationFrame(scroll);
  else setTimeout(scroll, 260);
}

function highlightModules(modules) {
  const set = new Set(modules ?? []);
  for (const node of document.querySelectorAll('.mod')) {
    node.classList.toggle('hot', set.has(node.dataset.name));
  }
}

const STAGES = [
  ['intent', '理解问题'],
  ['retrieve', '检索代码'],
  ['verify', '核对出处'],
  ['draft', '归纳答案'],
  ['compose', '整理结论'],
];

function traceLive() {
  const box = el('div', 'agent');
  box.append(el('div', 'agent-title', 'Agent 运行轨迹'));
  const list = el('ul', 'agent-steps');
  for (const [key, label] of STAGES) {
    const row = el('li', 'agent-step');
    row.dataset.stage = key;
    row.append(el('span', 'agent-dot'));
    row.append(el('span', 'agent-label', label));
    const detail = el('span', 'agent-detail', '');
    row.append(detail);
    list.append(row);
  }
  box.append(list);
  return box;
}

function stageUpdate(box, event) {
  const row = box.querySelector(`.agent-step[data-stage="${event.stage}"]`);
  if (!row) return;
  row.classList.add('done');
  const detail = row.querySelector('.agent-detail');
  detail.textContent = `${event.detail ?? ''}${event.detail ? ' · ' : ''}${event.ms} ms`;
}

/** 逐字显示概述：先给结论，再给句子，避免整块文字突然砸下来 */
function typeOverview(node) {
  const text = node.textContent ?? '';
  if (!text) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  node.textContent = '';
  node.classList.add('typing-text');
  let i = 0;
  const step = () => {
    i = Math.min(text.length, i + 2);
    node.textContent = text.slice(0, i);
    if (i < text.length) setTimeout(step, 14);
    else node.classList.remove('typing-text');
  };
  setTimeout(step, 60);
}

function revealClaims(root) {
  const items = root.querySelectorAll('.claim');
  items.forEach((item, index) => {
    item.style.animationDelay = `${index * 70}ms`;
    item.classList.add('rise');
  });
  // 动画只是入场修饰，跑完就摘掉，避免在低性能环境里停在透明态
  setTimeout(() => items.forEach((item) => item.classList.remove('rise')), items.length * 70 + 600);
}

async function askSse(payload, onStage) {
  const res = await fetch('api/ask/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.error ?? `请求失败（${res.status}）`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let card = null;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf('\n\n');
    while (cut >= 0) {
      const raw = buffer.slice(0, cut).trim();
      buffer = buffer.slice(cut + 2);
      cut = buffer.indexOf('\n\n');
      if (!raw.startsWith('data:')) continue;
      const event = JSON.parse(raw.slice(5).trim());
      if (event.type === 'stage') onStage?.(event);
      if (event.type === 'card') card = event.card;
    }
  }
  if (!card) throw new Error('连接中断，没有拿到答案');
  return card;
}

async function ask(question) {
  const text = question.trim();
  if (!text) return;
  if (document.body.classList.contains('snapshot')) return;
  if (!state.activeId) {
    setPop(true);
    $('repo-error').textContent = '先加一个 GitHub 仓库，再提问';
    return;
  }
  $('intro')?.remove();
  input.value = '';
  input.disabled = true;
  sendBtn.disabled = true;

  const pending = el('div', 'card live');
  const head = el('div', 'card-head');
  head.append(el('span', 'status hit', '正在思考'));
  pending.append(head);
  const agent = traceLive();
  pending.append(agent);
  const holder = el('div', 'qa');
  holder.append(el('div', 'ask', text));
  holder.append(pending);
  inner.append(holder);
  holder.scrollIntoView({ block: 'start', behavior: 'smooth' });

  const followUp = state.turns.length > 0;
  try {
    const card = await askSse(
      { question: text, repo: state.activeId, context: state.turns.slice(-2) },
      (event) => stageUpdate(agent, event),
    );
    // 只保留真正发生过的阶段：结构类问题按目录直答时，核对出处本来就不需要跑，
    // 留一行灰字「跳过」只会让人以为链路漏了东西
    for (const row of [...agent.querySelectorAll('.agent-step')]) {
      if (!row.classList.contains('done')) row.remove();
    }
    if (!agent.querySelector('.agent-step')) agent.remove();
    remember(text);
    state.turns.push({ question: text, paths: (card.references ?? []).map((ref) => ref.path) });
    const rendered = renderCard(card, state.repos.find((r) => r.id === state.activeId), followUp, agent);
    holder.replaceWith(rendered);
    const overview = rendered.querySelector('.overview');
    if (overview) typeOverview(overview);
    revealClaims(rendered);
    highlightModules(card.relatedModules);
    state.lastModules = card.relatedModules ?? [];
    if (state.mapOpen) loadMap();
    const humanReason = REASON_TEXT[String(card.degradedReason).split(':')[0]];
    setFoot(humanReason ?? '只读 · 不生成修改');
    rendered.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (error) {
    pending.remove();
    const message = String(error?.message ?? '');
    const offline = /404|Failed to fetch|NetworkError|Load failed/.test(message);
    const human = offline
      ? '线上主站跑在静态托管上，没有开索引后端，所以追问这一块用不了。要看一个仓库读通要多久，体检页在浏览器里现算，不需要后端。'
      : /429|too many|频率/.test(message)
      ? '问得太快了，等十几秒再试一次'
      : /409|准备中/.test(message)
        ? '这个仓库还在建索引，几十秒后再问'
        : /410|过期/.test(message)
          ? '这个仓库已过期，重新添加一次就能继续'
          : `这次没跑通（${message.slice(0, 60)}），稍后重试`;
    const fail = el('div', 'card');
    const panel = el('div', 'miss-panel');
    panel.append(el('div', 'big', offline ? '这一块线上没有开' : '这次没有拿到结果'));
    panel.append(el('div', null, human));
    fail.append(panel);
    const row = el('div', 'try');
    if (offline) {
      const go = document.createElement('a');
      go.className = 'sample small';
      go.href = 'appraise/?repo=' + encodeURIComponent(state.activeId || '');
      go.textContent = '去体检页现算这个仓库';
      row.append(go);
    } else {
      const retry = el('button', 'sample small', '再试一次');
      retry.type = 'button';
      retry.onclick = () => { fail.remove(); ask(text); };
      row.append(retry);
    }
    fail.append(row);
    holder.append(fail);
  } finally {
    input.disabled = false;
    syncSend();
    input.focus();
  }
}
$('composer').onsubmit = (event) => {
  event.preventDefault();
  ask(input.value);
};

function selectRepo(id) {
  const changed = state.activeId !== id;
  state.activeId = id;
  localStorage.setItem('codedigger-active', id);
  renderPicker();
  renderPop();
  setPop(false);
  if (changed) newChat();
  if (state.mapOpen) loadMap();
}

async function refreshRepos() {
  const data = await (await apiFetch('api/repos')).json();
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
  renderPicker();
  renderPop();
  renderGuide();
  loadSamplesMap();
  loadBrief();

  const busy = state.repos.some((r) => ['queued', 'cloning', 'indexing'].includes(r.status));
  if (busy && !state.pollTimer) {
    state.pollTimer = setInterval(async () => {
      await refreshRepos();
      if (!state.repos.some((r) => ['queued', 'cloning', 'indexing'].includes(r.status))) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (state.mapOpen) loadMap();
      }
    }, 2500);
  }
}

function cleanSummary(text) {
  const t = String(text ?? '').trim();
  if (!t || t === '---' || t === '--') return '';
  if (t.includes('http') || t.includes('](')) return '';
  // 提交信息式摘要（英文 + 冒号 + 行短）不是模块说明
  if (t.length < 90 && /^[\w.\-]+(.{0,24})?:\s/.test(t) && !/[\u4e00-\u9fa5]/.test(t)) return '';
  return t;
}

/* ── 结构图：入口按钮 + 全屏浮层 ── */
function mapSlugOf(id) {
  return String(id ?? '').replace(/[^\w.-]+/g, '__').replace(/^_+|_+$/g, '');
}

function mapUrlOf(slug) {
  return `assets/maps/${slug}${window.innerWidth <= 640 ? '.mobile' : ''}.svg`;
}

// 展台（stage）是一份带光的 HTML；静态 SVG 是它的印刷版。
// 手机不再退化成静态竖长图——移动端有独立展台：宽度=行数占比，横屏刚好铺满，
// 手指拨开光带才看得到模块名。触屏没有 hover，但"按住"本身就是交互。
const stageProbe = {};
const isNarrow = () => window.innerWidth <= 760;
// 两种读法：地景看"哪个模块最重"，剖面看"分几层、每层谁占大头"。
// 剖面已改成 canvas 2D 的切片图（层是实体条、层内切格），不依赖 WebGL2，
// 竖屏也排得下，所以手机默认就是剖面；想要"光之地层"再切地景。
let lbView = 'section';
const stageFile = (view = lbView) =>
  (view === 'section' ? '.stage.section.html'
   : isNarrow() ? '.stage.mobile.html' : '.stage.html');

async function hasStage(slug, view = lbView) {
  const key = slug + stageFile(view);
  if (key in stageProbe) return stageProbe[key];
  try {
    const res = await fetch(`assets/maps/${slug}${stageFile(view)}`, { method: 'HEAD' });
    stageProbe[key] = res.ok;
  } catch { stageProbe[key] = false; }
  return stageProbe[key];
}

let lbMode = 'stage';
function renderLightbox() {
  const { slug, map, modules } = lbState;
  const img = $('lb-img'), frame = $('lb-frame'), stage = document.querySelector('.lb-stage');
  const svg = `assets/maps/${slug}${isNarrow() ? '.mobile' : ''}.svg`;
  const useStage = lbMode === 'stage';
  const src = `assets/maps/${slug}${stageFile()}`;

  img.hidden = useStage;
  frame.hidden = !useStage;
  if (useStage) {
    if (frame.getAttribute('src') !== src) frame.src = src;
    stage.classList.remove('lb-tall');
    stage.scrollTop = 0;
  } else {
    frame.removeAttribute('src');
    img.src = svg;
    img.alt = `${map.repoId ?? '仓库'} 的仓库结构图`;
    stage.classList.remove('lb-tall');
    stage.scrollTop = 0;
    img.onload = () => {
      if (img.naturalHeight / img.naturalWidth > 1.15) stage.classList.add('lb-tall');
    };
  }
  // 只有宽屏、且剖面与地景两份都在时，才给"换一种读法"
  const canSwitch = !isNarrow();
  $('lb-view').hidden = !canSwitch || lbMode !== 'stage';
  $('lb-view').textContent = lbView === 'section' ? '地景' : '剖面';
  $('lb-flat').hidden = !(lbMode === 'stage');
  $('lb-flat').textContent = '静态图';
  $('lb-title').textContent = `${map.repoId ?? '仓库'} · 结构图`;
  const dl = $('lb-dl');
  dl.href = svg;
  dl.download = `${slug}-structure.svg`;
  $('lb-foot').textContent = `${modules.length} 个模块 · 每个模块与每条依赖都可回指 repomap.json`;
}

const lbState = { slug: '', map: {}, modules: [] };
// 展台里的光靠 WebGL2。机器关了硬件加速、显卡太老、跑在虚拟机里，
// 就别把人丢进一个"光没点着"的黑框——直接给静态图。
let webgl2OK = null;
function canWebgl2() {
  if (webgl2OK !== null) return webgl2OK;
  try { webgl2OK = !!document.createElement('canvas').getContext('webgl2'); }
  catch { webgl2OK = false; }
  return webgl2OK;
}

async function openLightbox(slug, map, modules) {
  lbState.slug = slug; lbState.map = map; lbState.modules = modules;
  // 剖面优先；没有就退回地景；都没有才用静态图。
  // 剖面是 2D，只有地景需要 WebGL2，所以不能一刀切地按 WebGL2 拦。
  const needGL = lbView !== 'section';
  let stage = (!needGL || canWebgl2()) ? await hasStage(slug, lbView) : false;
  if (!stage && !isNarrow() && lbView === 'section') {
    lbView = 'flat-view';
    stage = await hasStage(slug, 'flat-view');
  }
  lbMode = stage ? 'stage' : 'flat';
  renderLightbox();
  $('lightbox').hidden = false;
}
$('lb-flat').onclick = () => { lbMode = lbMode === 'stage' ? 'flat' : 'stage'; renderLightbox(); };
$('lb-view').onclick = async () => {
  const next = lbView === 'section' ? 'flat-view' : 'section';
  if (next !== 'section' && !canWebgl2()) return;
  if (!(await hasStage(lbState.slug, next))) return;
  lbView = next;
  renderLightbox();
};
function closeLightbox() {
  $('lightbox').hidden = true;
  $('lb-img').removeAttribute('src');
  $('lb-frame').removeAttribute('src');
}
$('lb-close').onclick = closeLightbox;
$('lightbox').onclick = (event) => { if (event.target === $('lightbox')) closeLightbox(); };

// 只在静态图真的存在时才显示入口，避免 404 破图。
function mapEntry(map, modules) {
  const slug = mapSlugOf(map.repoId);
  if (!slug || modules.length === 0) return null;
  const btn = el('button', 'map-open');
  btn.type = 'button';
  btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
  btn.append(el('span', null, '看结构图'));
  btn.append(el('span', 'mo-hint', '分层 · 依赖'));
  btn.onclick = () => openLightbox(slug, map, modules);
  const probe = new Image();
  probe.onload = () => { btn.dataset.ready = '1'; };
  probe.onerror = () => { btn.remove(); };
  probe.src = mapUrlOf(slug);
  return btn;
}

async function loadMap() {
  const body = $('map-body');
  body.innerHTML = '';
  const repo = state.repos.find((r) => r.id === state.activeId);
  $('drawer-title').textContent = repo ? `仓库结构 · ${repoLabel(repo)}` : '仓库结构';
  if (!repo) { body.append(el('div', 'map-empty', '先加一个仓库')); return; }
  if (repo.status !== 'ready') { body.append(el('div', 'map-empty', statusLine(repo))); return; }
  try {
    const map = await (await apiFetch(`api/map?repo=${repo.id}`)).json();
    const modules = map.modules ?? [];
    state.mapCache[repo.id] = modules;
    if (modules.length === 0) body.append(el('div', 'map-empty', '这个仓库还没生成结构'));
    if (modules.length > 0) {
      const entry = mapEntry(map, modules);
      if (entry) body.append(entry);
      const meta = el('div', 'map-meta');
      meta.append(el('span', null, `${repo.files ?? '—'} 文件`));
      meta.append(el('span', null, `${modules.length} 个模块`));
      const hits = new Set(state.lastModules ?? []);
      if (hits.size > 0) {
        const filter = el('button', `map-filter${state.onlyHits ? ' on' : ''}`, `只看命中 ${hits.size}`);
        filter.type = 'button';
        filter.onclick = () => {
          state.onlyHits = !state.onlyHits;
          body.classList.toggle('only-hit', state.onlyHits);
          filter.classList.toggle('on', state.onlyHits);
        };
        meta.append(filter);
      }
      meta.append(el('span', 'map-tip', '点模块可带入提问'));
      body.append(meta);
      body.classList.toggle('only-hit', state.onlyHits);
    }
    for (const mod of modules) {
      const node = el('div', 'mod');
      node.dataset.name = mod.name;
      const top = el('div', 'mod-top');
      top.append(el('span', 'mod-name', mod.name));
      const layerText = LAYER_TEXT[mod.layer];
      if (layerText && layerText !== '其他') top.append(el('span', 'mod-layer', layerText));
      top.append(el('span', 'mod-count', `${mod.fileCount} 文件`));
      node.append(top);
      const summary = cleanSummary(mod.summary);
      if (summary) node.append(el('div', 'mod-sum', summary));
      if ((state.lastModules ?? []).includes(mod.name)) {
        node.classList.add('hot');
        top.append(el('span', 'mod-hit', '本次答案命中'));
      }
      node.title = `点击把问题填进输入框`;
      node.onclick = () => {
        closeDrawer();
        input.value = `${mod.name} 这个模块是怎么组织的？`;
        syncSend();
        input.focus();
      };
      body.append(node);
    }
  } catch {
    body.append(el('div', 'map-empty', '仓库结构未生成'));
  }
}

/**
 * 添加仓库：弹窗里的表单和首屏的输入框走同一条路。
 * 首屏那个是给第一次来的人用的——他们不知道"我的仓库"藏在顶部下拉里，
 * 点了「判定」才发现没仓库可选。返回 true 表示加成功。
 */
async function addRepo(url, errBox, inputEl) {
  if (!url) return false;
  if (errBox) errBox.textContent = '';
  const res = await apiFetch('api/repo', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  let data = {};
  try { data = await res.json(); } catch { /* nginx 限流等返回非 JSON */ }
  if (!res.ok) {
    if (errBox) errBox.textContent = data.error ?? (res.status === 429 ? '操作太频繁，等一分钟再试' : '添加失败');
    return false;
  }
  if (inputEl) inputEl.value = '';
  state.activeId = data.id;
  localStorage.setItem('codedigger-active', data.id);
  await refreshRepos();
  return true;
}

// 「我的仓库」添加：线上没有后端索引（/api 已下线），所以统一交给浏览器端体检页现算，
// 不再假装在排队，也不让人对着一个永远失败的输入框。
$('repo-form').onsubmit = (event) => {
  event.preventDefault();
  const input = $('repo-input');
  const raw = (input.value || '').trim();
  const hit = raw.match(/github\.com\/([^\/\s]+)\/([^\/\s?#]+)/);
  const repo = hit ? `${hit[1]}/${hit[2]}` : raw.replace(/^https?:\/\//, '').replace(/^github\.com\//, '').replace(/\/$/, '');
  const box = $('repo-error');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    if (box) box.textContent = '写成 owner/name，比如 sindresorhus/p-map';
    input.focus();
    return;
  }
  setPop(false);
  location.href = 'appraise/?repo=' + encodeURIComponent(repo);
};

// 首屏输入框：添加成功后直接等首屏报告自己刷新，不弹窗
const heroForm = $('hero-form');
if (heroForm) {
  // 线上主域名跑在静态托管上，没有 /api 后端；索引又必须在服务端跑。
  // 所以这里统一交给浏览器端的体检页：它自己调 GitHub 公开接口，不需要后端。
  heroForm.onsubmit = (event) => {
    event.preventDefault();
    const value = $('hero-input').value.trim();
    if (!value) { $('hero-input').focus(); return; }
    location.href = 'appraise/?repo=' + encodeURIComponent(value);
  };
}

// 键盘：⌘/Ctrl+K 或 / 聚焦提问，Esc 收起浮层
document.addEventListener('keydown', (event) => {
  const typing = /^(input|textarea)$/i.test(document.activeElement?.tagName ?? '');
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    input.focus();
    input.select();
    return;
  }
  if (event.key === '/' && !typing) {
    event.preventDefault();
    input.focus();
    return;
  }
  if (event.key === 'Escape') {
    if (state.mapOpen) closeDrawer();
    if (!$('repopop').hidden) setPop(false);
  }
});

/* ── 自动演示：?demo=1 依次问三个问题，适合录屏或展台脱手播放 ── */
const DEMO_SCRIPT = [
  '这个仓库大概由哪些模块组成？',
  'MCP 工具是怎么注册的？',
  '测试怎么跑？',
];

async function runDemo(step = 2200) {
  let stopped = false;
  const pill = el('div', 'demo-pill');
  pill.append(el('span', 'demo-dot'));
  pill.append(el('span', null, '自动演示中'));
  const stop = el('button', 'demo-stop', '停止');
  stop.type = 'button';
  stop.onclick = () => { stopped = true; pill.remove(); };
  pill.append(stop);
  document.body.append(pill);

  for (const question of DEMO_SCRIPT) {
    if (stopped) return;
    input.value = question;
    await ask(question);
    await new Promise((resolve) => setTimeout(resolve, step));
  }
  pill.remove();
}

// ?repo=<id>&q=<问题> 能直接打开一个已经问好的结果，方便贴给同事
async function openDeepLink(params) {
  const wantQ = (params.get('q') ?? '').trim();
  if (!wantQ) return;
  const wantRepo = params.get('repo') ?? '';
  const target = state.repos.find((r) => r.id === wantRepo);
  if (target?.status === 'ready') {
    selectRepo(target.id);
  } else if (wantRepo) {
    setPop(true);
    $('repo-error').textContent = '这条链接里的仓库不在你的列表里，先添加它，或换一个仓库再问';
  }
  input.value = wantQ;
  history.replaceState(null, '', location.pathname + (state.activeId ? `?repo=${state.activeId}` : ''));
  await ask(wantQ);
}

async function boot() {
  const params = new URLSearchParams(location.search);
  const shareId = params.get('s');
  if (shareId) { await openSnapshot(shareId); return; }
  renderSamples($('samples'));
  renderTourEntry($('intro'));
  try {
    await refreshRepos();
  } catch {
    $('repo-name').textContent = '服务未就绪';
  }
  if (params.get('demo')) {
    await runDemo();
    return;
  }
  await openDeepLink(params);
}

boot();
/* ── 判定卡：把 /api/judge 的五段结论画成可读的证据清单 ──
   设计取向：先给一句结论，再按证据强度分层。
   代码事实是实心点，仓库自述是空心环，推断是三角——
   用户扫一眼就能知道哪句能信到什么程度。 */
const JUDGE_SHAPE = {
  library: '可安装的库',
  cli: '命令行工具',
  monorepo: '多包仓库',
  'script-collection': '脚本集合',
  app: '应用',
};

const judgeBox = $('judge');
const judgeBody = $('judge-body');
let judgeMarkdown = '';
let judgeLoading = false;

function judgeDot(basis) {
  const i = el('i', `basis ${basis}`);
  return i;
}

function fmtMin(m) {
  if (!Number.isFinite(m) || m <= 0) return '不到 1 分钟';
  if (m < 60) return `约 ${Math.max(3, Math.round(m / 5) * 5)} 分钟`;
  const h = m / 60;
  const shown = h >= 10 ? Math.round(h) : Math.round(h * 10) / 10;
  return `约 ${String(shown).replace(/\.0$/, '')} 小时`;
}

/** 读完要多久：三级台阶 + 够用线。行数是数出来的，分钟是估的，卡面必须分开写 */
function renderRoute(route) {
  const box = el('section', 'jroute');
  box.append(el('h3', 'jtitle', '读完要多久'));
  const steps = el('div', 'jrsteps');
  route.steps.forEach((st, i) => {
    const row = el('div', `jrstep${st.label === '边界' ? ' dim' : ''}`);
    row.style.setProperty('--i', String(i));
    row.append(el('span', 'jrn', String(i + 1).padStart(2, '0')));
    const mid = el('div', 'jrmid');
    mid.append(el('span', 'jrlabel', st.label));
    mid.append(el('span', 'jrpath', st.path));
    mid.append(el('span', 'jrnote', st.note));
    row.append(mid);
    const meta = el('div', 'jrmeta');
    meta.append(el('b', null, `${st.lines.toLocaleString('zh-CN')} 行`));
    meta.append(el('span', 'jrmin', st.basis === 'code' ? fmtMin(st.minutes) : '按需'));
    row.append(meta);
    steps.append(row);
  });
  box.append(steps);
  const enough = el('div', 'jrenough');
  enough.append(el('span', 'jreline'));
  enough.append(el('p', 'jretext', route.enough));
  box.append(enough);
  box.append(el('p', 'jrfoot', '行数是数出来的，分钟数按 40 行/分钟精读折算，是估的'));
  return box;
}

function renderJudge(payload) {
  const card = payload.card;
  judgeMarkdown = payload.markdown ?? '';
  $('judge-repo').textContent = card.repoId;
  $('judge-shape').textContent = JUDGE_SHAPE[card.shape] ?? card.shape;
  judgeBody.innerHTML = '';

  const head = el('div', 'judge-headline');
  head.append(el('p', 'judge-line', card.headline));
  judgeBody.append(head);

  card.sections.forEach((sec, i) => {
    const block = el('section', 'jblock');
    block.style.setProperty('--i', String(i));
    block.append(el('h3', 'jtitle', sec.title));
    const list = el('ul', 'jlist');
    sec.lines.forEach((line) => {
      const li = el('li', 'jitem');
      li.append(judgeDot(line.basis));
      const text = el('span', 'jtext', line.text);
      li.append(text);
      if (line.evidence) {
        const ev = el('code', 'jevidence', line.evidence);
        li.append(ev);
      }
      list.append(li);
    });
    block.append(list);
    judgeBody.append(block);
  });

  if (card.route && (card.route.steps ?? []).length > 0) {
    judgeBody.append(renderRoute(card.route));
  }

  if (!document.body.classList.contains('snapshot')) {
    const actions = el('div', 'card-actions');
    const img = el('button', 'share-btn', '存成图片');
    img.type = 'button';
    img.onclick = () => saveJudgeImage(card, img);
    actions.append(img);
    const md = el('button', 'share-btn ghost-btn', '复制 Markdown');
    md.type = 'button';
    md.onclick = async () => {
      try {
        await navigator.clipboard.writeText(judgeMarkdown);
        md.textContent = '已复制';
        setTimeout(() => { md.textContent = '复制 Markdown'; }, 1800);
      } catch {
        md.textContent = '复制失败';
        setTimeout(() => { md.textContent = '复制 Markdown'; }, 1800);
      }
    };
    actions.append(md);
    judgeBody.append(actions);
  }
}

async function openJudge() {
  if (judgeLoading) return;
  const repo = state.repos.find((r) => r.id === state.activeId);
  if (!repo) {
    setFoot('先选一个仓库，再出判定卡');
    setPop(true);
    return;
  }
  judgeBox.hidden = false;
  requestAnimationFrame(() => judgeBox.classList.add('on'));
  judgeLoading = true;
  judgeBody.innerHTML = '';
  $('judge-repo').textContent = repoLabel(repo);
  $('judge-shape').textContent = '正在核对代码…';
  const skeleton = el('div', 'judge-skeleton');
  for (let i = 0; i < 5; i++) skeleton.append(el('div', 'sk'));
  judgeBody.append(skeleton);

  try {
    const q = state.activeId ? `?repo=${encodeURIComponent(state.activeId)}` : '';
    const res = await apiFetch(`api/judge${q}`);
    if (!res.ok) throw new Error(String(res.status));
    renderJudge(await res.json());
  } catch (e) {
    judgeBody.innerHTML = '';
    const err = el('div', 'judge-err');
    err.append(el('p', '', '这个仓库还没跑过索引，出不了判定卡。'));
    err.append(el('p', 'faint', '先把仓库加进来索引一次，再回来点判定。'));
    judgeBody.append(err);
    $('judge-shape').textContent = '未就绪';
  } finally {
    judgeLoading = false;
  }
}

function closeJudge() {
  judgeBox.classList.remove('on');
  setTimeout(() => { judgeBox.hidden = true; }, 220);
}

$('judge-open')?.addEventListener('click', openJudge);

// 首屏 CTA 会被 newChat 重新克隆，用委托最稳
document.addEventListener('click', (e) => {
  const t = e.target instanceof Element ? e.target.closest('#jcard-go') : null;
  if (t) {
    e.preventDefault();
    openJudge();
  }
});

/** 首屏 CTA 上标出当前仓库，避免用户不知道这张卡是给谁出的 */
function syncJudgeCta() {
  const box = $('jcard-repo');
  if (!box) return;
  const repo = state.repos.find((r) => r.id === state.activeId);
  box.textContent = repo ? repoLabel(repo) : '未选仓库';
}
$('judge-close')?.addEventListener('click', closeJudge);
$('judge-copy')?.addEventListener('click', async () => {
  if (!judgeMarkdown) return;
  try {
    await navigator.clipboard.writeText(judgeMarkdown);
    setFoot('判定卡 Markdown 已复制');
  } catch {
    setFoot('复制失败，可长按选择文本');
  }
});

/**
 * 判定卡导出成图片。
 * 群里/朋友圈真正会被点开的是图，链接没人点——所以分享按钮旁边要有一个「存成图片」。
 * 纯 Canvas 手绘，不引第三方库；版式按 4:5 竖图设计，微信和小红书都放得下。
 */
function judgeImage(card) {
  const W = 1080;
  const H = 1350;
  const PAD = 72;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const SANS = '"PingFang SC","Hiragino Sans GB","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif';
  const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';

  // 底色：深绿黑 + 左上角一点辉光，跟站内同一个调子
  ctx.fillStyle = '#08110f';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.18, -60, 40, W * 0.18, -60, 780);
  glow.addColorStop(0, 'rgba(62,224,176,0.22)');
  glow.addColorStop(1, 'rgba(62,224,176,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H * 0.6);

  // 细网格
  ctx.strokeStyle = 'rgba(120,255,214,0.045)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 54) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let y = 0; y < H; y += 54) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }

  // 中文避头尾：这些字符不放到行首，宁可悬挂出一点点
  const NO_START = '，。、；：？！）】》」』”’,.;:?!)]}%';
  const wrap = (text, maxWidth, font) => {
    ctx.font = font;
    const out = [];
    let line = '';
    for (const ch of String(text)) {
      if (ctx.measureText(line + ch).width > maxWidth && line && !NO_START.includes(ch)) {
        out.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    if (line) out.push(line);
    return out;
  };

  let y = PAD + 20;

  // 顶栏
  ctx.font = `600 24px ${SANS}`;
  ctx.fillStyle = 'rgba(62,224,176,0.92)';
  ctx.fillText('码探 · 判定卡', PAD, y);
  ctx.font = `20px ${MONO}`;
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.textAlign = 'right';
  ctx.fillText('codedigger.leongao.me', W - PAD, y);
  ctx.textAlign = 'left';
  y += 56;

  // 仓库名 + 形态
  ctx.font = `700 52px ${SANS}`;
  ctx.fillStyle = '#f2fffb';
  const repoLines = wrap(card.repoId, W - PAD * 2 - 140, `700 52px ${SANS}`);
  ctx.fillText(repoLines[0], PAD, y + 34);
  y += 62;

  const shapeMap = { library: '库', cli: '命令行工具', app: '应用', monorepo: '多包仓库', 'script-collection': '脚本集' };
  const shapeText = shapeMap[card.shape] ?? card.shape;
  ctx.font = `500 22px ${SANS}`;
  const badgeW = ctx.measureText(shapeText).width + 34;
  ctx.strokeStyle = 'rgba(62,224,176,0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(PAD, y, badgeW, 42, 21);
  ctx.stroke();
  ctx.fillStyle = 'rgba(62,224,176,0.92)';
  ctx.fillText(shapeText, PAD + 17, y + 28);
  if (card.revision) {
    ctx.font = `20px ${MONO}`;
    ctx.fillStyle = 'rgba(255,255,255,0.34)';
    ctx.fillText(String(card.revision).slice(0, 7), PAD + badgeW + 18, y + 28);
  }
  y += 74;

  // 一句话结论
  const headFont = `500 33px ${SANS}`;
  const headLines = wrap(card.headline, W - PAD * 2, headFont).slice(0, 2);
  ctx.font = headFont;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  for (const ln of headLines) {
    ctx.fillText(ln, PAD, y + 34);
    y += 48;
  }
  y += 20;

  // 分隔线
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(W - PAD, y); ctx.stroke();
  y += 46;

  // 五段：序号 + 标题 + 第一条正文，按剩余空间均分，避免底部留大洞
  const sections = (Array.isArray(card.sections) ? card.sections : []).slice(0, 5);
  const INDENT = 58;
  const bodyFont = `23px ${SANS}`;
  const BLOCK_HEAD = 56;
  const blocks = sections.map((sec) => {
    const first = sec.lines && sec.lines[0];
    const lines = first ? wrap(first.text, W - PAD * 2 - INDENT, bodyFont).slice(0, 2) : [];
    return { title: sec.title, lines };
  });
  const totalH = blocks.reduce((s, b) => s + BLOCK_HEAD + b.lines.length * 36, 0);
  const avail = H - 96 - 34 - 26 - y;
  const gap = blocks.length
    ? Math.min(56, Math.max(20, (avail - totalH) / blocks.length))
    : 0;

  blocks.forEach((b, i) => {
    ctx.font = `600 19px ${MONO}`;
    ctx.fillStyle = 'rgba(62,224,176,0.42)';
    ctx.fillText(String(i + 1).padStart(2, '0'), PAD, y + 19);

    ctx.font = `600 26px ${SANS}`;
    ctx.fillStyle = 'rgba(126,255,214,0.96)';
    ctx.fillText(b.title, PAD + INDENT, y + 20);
    y += BLOCK_HEAD;

    ctx.font = bodyFont;
    ctx.fillStyle = 'rgba(233,252,247,0.74)';
    for (const ln of b.lines) {
      ctx.fillText(ln, PAD + INDENT, y);
      y += 36;
    }

    y += gap;
    if (i < blocks.length - 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(PAD + INDENT, y - gap + 12);
      ctx.lineTo(W - PAD, y - gap + 12);
      ctx.stroke();
    }
  });

  // 页脚上方：一句可信度说明，顺手填掉版心底部空白
  const noteY = H - 96 - 34 - 24;
  ctx.font = `19px ${SANS}`;
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillText('五条判断都能在站内点回源码行 · 标「推断」的是判断，不是代码事实', PAD, noteY);

  // 页脚
  const footY = H - 96;
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.beginPath(); ctx.moveTo(PAD, footY - 34); ctx.lineTo(W - PAD, footY - 34); ctx.stroke();
  ctx.font = `600 26px ${SANS}`;
  ctx.fillStyle = 'rgba(62,224,176,0.95)';
  ctx.fillText('丢一个 GitHub 仓库，出五条判断', PAD, footY);
  ctx.font = `20px ${SANS}`;
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.textAlign = 'right';
  ctx.fillText('JS/TS · Go · Python · Rust · Java', W - PAD, footY);
  ctx.textAlign = 'left';
  return canvas;
}

function saveJudgeImage(card, btn) {
  try {
    const canvas = judgeImage(card);
    canvas.toBlob((blob) => {
      if (!blob) { btn.textContent = '导出失败'; return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${String(card.repoId).replace(/[\\/]/g, '-')}-判定卡.png`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      btn.textContent = '已存下';
      setTimeout(() => { btn.textContent = '存成图片'; }, 1800);
    }, 'image/png');
  } catch {
    btn.textContent = '导出失败';
    setTimeout(() => { btn.textContent = '存成图片'; }, 1800);
  }
}

// 移动端入口菜单
(() => {
  const t = document.getElementById('nav-toggle');
  const n = document.getElementById('mnav');
  if (!t || !n) return;
  const close = () => { n.classList.remove('open'); t.setAttribute('aria-expanded', 'false'); };
  t.addEventListener('click', (e) => {
    e.stopPropagation();
    const on = n.classList.toggle('open');
    t.setAttribute('aria-expanded', String(on));
  });
  n.addEventListener('click', (e) => { if (e.target.closest('a')) close(); });
  document.addEventListener('click', (e) => {
    if (!n.classList.contains('open')) return;
    if (n.contains(e.target) || t.contains(e.target)) return;
    close();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
})();
