/**
 * 判定卡：把事实层组装成用户能直接做决定的五段结论。
 *
 * 一条铁律：每一句都带来源。
 *   code   —— 代码里数出来的
 *   readme —— 仓库自己说的，未经证实
 *   infer  —— 基于上面两者推出来的判断
 * 混在一起就成了又一个"大模型瞎聊"，分开才有用。
 */
import type { JudgeFacts, RepoShape } from './facts.js';
import { dirLabel } from './label.js';
import { buildRoute, type ReadRoute } from './route.js';

export type Basis = 'code' | 'readme' | 'infer';

export interface CardLine {
  text: string;
  basis: Basis;
  /** 支撑这句的具体数字或路径，供用户回查 */
  evidence?: string;
}

export interface CardSection {
  key: 'problem' | 'core' | 'cost' | 'health' | 'consensus' | 'verdict';
  title: string;
  lines: CardLine[];
}

export interface JudgeCard {
  repoId: string;
  revision: string;
  shape: RepoShape;
  /** 一句话结论，放在最上面 */
  headline: string;
  sections: CardSection[];
  /** 阅读路线：投入预算与够用线。读不了的仓库为 null */
  route?: ReadRoute | null;
}

const SHAPE_LABEL: Record<RepoShape, string> = {
  library: '可安装的库',
  cli: '命令行工具',
  monorepo: '多包仓库',
  'script-collection': '脚本集合',
  app: '应用',
  unsupported: '暂时读不了的仓库',
};

/** README 常见主张与其可核查性 */
const CLAIMS: { id: string; re: RegExp; label: string }[] = [
  { id: 'small', re: /\b(small|tiny|minimal|lightweight|zero[- ]dependency)\b/i, label: '体积小 / 轻量' },
  { id: 'fast', re: /\b(fast|fastest|performant|blazing)\b/i, label: '性能好' },
  { id: 'typed', re: /\b(typescript|type[- ]safe|fully typed)\b/i, label: '类型完整' },
  { id: 'simple', re: /\b(simple|easy|no boilerplate|boilerplate[- ]free)\b/i, label: '用起来简单' },
];

function claimCheck(id: string, facts: JudgeFacts): CardLine {
  const pkg = facts.pkg;
  if (id === 'small') {
    const deps = pkg ? pkg.runtimeDeps.length : 0;
    const lines = facts.size.lines;
    const ok = deps === 0 && lines < 20000;
    return {
      text: ok ? '坐实：运行时依赖 0，全仓约 ${lines} 行'.replace('${lines}', String(lines)) : `可疑：运行时依赖 ${deps} 个，全仓 ${lines} 行`,
      basis: 'code',
      evidence: `runtimeDeps=${deps}, lines=${lines}`,
    };
  }
  if (id === 'typed') {
    return pkg?.hasTypes
      ? { text: '坐实：包内提供了类型声明', basis: 'code', evidence: 'types/buildOutput 存在' }
      : { text: '未坐实：包内没找到类型声明入口，TS 项目需自行补类型', basis: 'code' };
  }
  if (id === 'fast') {
    return { text: '未验证：仓库不含基准测试结论，性能主张无法从代码证实', basis: 'infer' };
  }
  return { text: '未验证：易用性是使用后的判断，代码层面无法证实', basis: 'infer' };
}

function sectionProblem(facts: JudgeFacts): CardSection {
  const lines: CardLine[] = [];

  if (facts.readme?.lead) {
    // README 开头常是版本公告（gin 第一行就是 "We're excited to announce the release of Gin 1.12.0!"），
    // 拿它当"它解决什么问题"，读者第一眼看到的就是一句废话，所以跳过这类句子。
    const isNote = (t: string) => /announce|released?|changelog|发布|升级/i.test(t) && /\d+\.\d+\.\d+/.test(t);
    // 链接要剥成文字，否则卡片里直接露出 [Go](https://go.dev/) 这种原文
    const plain = (t: string) => t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim();
    const paras = facts.readme.lead
      .split(/\n/)
      .map(plain)
      .filter((l) => l.length > 20);
    const first = paras.find((l) => !isNote(l)) ?? paras[0] ?? facts.readme.lead;
    const sentence = /^(.+?[.!?。！？])\s/.exec(first.trim())?.[1] ?? first.trim();
    lines.push({
      text: `自述：${sentence.slice(0, 180)}`,
      basis: 'readme',
      evidence: facts.readme.path,
    });
  } else if (facts.pkg?.name) {
    lines.push({ text: `无 README 正文可读，只能看到包名 ${facts.pkg.name}`, basis: 'code' });
  }

  if (facts.exportsTop.length > 0) {
    lines.push({
      text: `对外提供 ${facts.exportsTop.length} 个入口：${facts.exportsTop.join('、')}`,
      basis: 'code',
      evidence: facts.core.entries[0]?.path,
    });
  }

  // 核心对照：它说的和它做的是不是一回事
  // Go 的同包文件之间不写 import，Python 的包内也可能是隐式依赖：
  // 引用图一稀疏，按"被引用次数"挑核心就会挑到边角文件（cobra 曾被挑成 doc/man_docs.go），
  // 这时候按体量挑才接近真相。
  const top = facts.files.key[0];
  // 稀疏与否不该看形态，要看引用图本身有没有信息：
  // 最大的入度还不到代码文件数的 5%（且不足 3），说明这张图基本没连上，
  // 这时按引用排会挑到共用小工具；图连得上时（Java 的显式 import 就是）按引用最准
  const sparse = !top || top.inDegree <= 1 || top.inDegree < Math.max(3, facts.size.files * 0.05)
    // 应用型仓库是分层架构，横向引用天然稀少，引用最多的往往是个被各层共用的实体类
    || facts.shape === 'app';
  const heavy = sparse ? (facts.files.largest[0] ?? top) : top;
  if (heavy) {
    lines.push({
      text: sparse
        ? `按体量看，最重的文件是 ${heavy.path}（${heavy.lines} 行）—— 这个仓库的引用关系太稀疏，引用数说明不了核心`
        : `代码侧的重心在 ${heavy.path}（${heavy.lines} 行，被 ${heavy.inDegree} 个文件引用）—— 这是它真正花力气的地方`,
      basis: 'code',
      evidence: heavy.path,
    });
  } else if (facts.core.main[0]) {
    const m = facts.core.main[0];
    lines.push({
      text: `代码重心在 ${m.dir}（${m.lineCount} 行 / ${m.fileCount} 文件），仓库内无文件级引用关系可算`,
      basis: 'code',
      evidence: m.dir,
    });
  }

  const text = (facts.readme?.lead ?? '') + (facts.readme?.title ?? '');
  const hits = CLAIMS.filter((c) => c.re.test(text));
  if (hits.length > 0) {
    for (const c of hits.slice(0, 2)) {
      const r = claimCheck(c.id, facts);
      lines.push({ text: `声称「${c.label}」→ ${r.text}`, basis: r.basis, evidence: r.evidence });
    }
  }

  return { key: 'problem', title: '它到底解决什么问题', lines };
}

function sectionCore(facts: JudgeFacts): CardSection {
  const lines: CardLine[] = [];

  for (const m of facts.core.foundation) {
    lines.push({
      text: `先读 ${m.dir}（${m.lineCount} 行 / ${m.fileCount} 文件）：被 ${m.inDegree} 个模块引用，是别人都依赖的地基`,
      basis: 'code',
      evidence: m.dir,
    });
  }

  for (const m of facts.core.main.filter((x) => x.lineCount >= 200 || x.fileCount >= 4)) {
    lines.push({
      text: `主体 ${m.dir}：${m.lineCount} 行纯代码，${m.fileCount} 个文件${m.inDegree > 0 ? `，被 ${m.inDegree} 个模块引用` : ''}`,
      basis: 'code',
      evidence: m.dir,
    });
  }

  for (const e of facts.core.entries.slice(0, 2)) {
    lines.push({ text: `入口 ${e.path}`, basis: 'code', evidence: e.path });
  }

  const rest = facts.files.key.slice(0, 3);
  if (rest.length > 0) {
    lines.push({
      text: `关键文件：${rest.map((f) => `${f.path}（${f.lines} 行，被 ${f.inDegree} 处引用）`).join('；')}`,
      basis: 'code',
    });
  }

  if (lines.length === 0) {
    if (facts.shape === 'unsupported') {
      // 只说"读不了"等于什么也没说：先告诉用户这是什么写的，他才知道要不要去别处看
      const other = (facts.otherLangs ?? []).filter((x) => x.count > 0).slice(0, 3);
      const what = other.length
        ? `仓库主体是 ${other.map((x) => `${x.lang}（${x.count} 个文件）`).join('、')}`
        : '仓库里没有 TS/JS 代码';
      lines.push({
        text: `${what}——我只索引 TS/JS，所以主体、入口、影响面都读不出来`,
        basis: 'code',
      });
    } else {
      lines.push({ text: '仓库内没有可识别的代码模块，无法定位核心', basis: 'code' });
    }
  }

  return { key: 'core', title: '核心在哪，从哪读起', lines };
}

function sectionCost(facts: JudgeFacts): CardSection {
  const lines: CardLine[] = [];
  const pkg = facts.pkg;

  if (!pkg) {
    lines.push({
      text: facts.shape === 'unsupported'
        ? '这不是 npm/TS 生态的仓库，依赖和装法我读不到——package.json 那套口径对它不适用'
        : '没有 package.json，不是一个可安装的包，只能整仓参照或复制代码',
      basis: 'code',
    });
    return { key: 'cost', title: '引入要付什么代价', lines };
  }

  lines.push({
    text: pkg.runtimeDeps.length === 0
      ? '运行时依赖 0 个，不会往你的依赖树里塞东西'
      : `运行时依赖 ${pkg.runtimeDeps.length} 个：${pkg.runtimeDeps.slice(0, 6).join('、')}${pkg.runtimeDeps.length > 6 ? ' 等' : ''}`,
    basis: 'code',
    evidence: (pkg.ecosystem ?? 'npm') === 'java'
      ? 'pom.xml dependencies'
      : (pkg.ecosystem ?? 'npm') === 'go'
        ? 'go.mod require'
        : (pkg.ecosystem ?? 'npm') === 'python'
          ? 'pyproject.toml / requirements.txt'
          : (pkg.ecosystem ?? 'npm') === 'rust'
            ? 'Cargo.toml dependencies'
            : 'package.json dependencies',
  });

  if (pkg.peerDeps.length > 0) {
    lines.push({
      text: `另有 ${pkg.peerDeps.length} 个 peer 依赖需要你自己装：${pkg.peerDeps.join('、')}`,
      basis: 'code',
      evidence: 'package.json peerDependencies',
    });
  }

  if (pkg.riskyScripts.length > 0) {
    lines.push({
      text: `安装时会执行脚本：${pkg.riskyScripts.join('；')} —— npm i 之前值得看一眼`,
      basis: 'code',
      evidence: 'package.json scripts',
    });
  } else {
    const eco = pkg.ecosystem ?? 'npm';
    const manifest = eco === 'go' ? 'go.mod'
      : eco === 'python' ? 'pyproject.toml / requirements.txt'
      : eco === 'rust' ? 'Cargo.toml'
      : eco === 'java' ? 'pom.xml'
      : 'package.json';
    lines.push({
      text: eco === 'npm'
        ? '没有 preinstall/postinstall 之类安装期脚本，npm i 不会额外跑代码'
        : `${manifest} 里没有安装期执行钩子，装依赖只会拉包，不会在你机器上跑代码`,
      basis: 'code',
    });
  }

  if (pkg.engines) {
    let eng = pkg.engines;
    try {
      const o = JSON.parse(pkg.engines) as Record<string, string>;
      eng = Object.entries(o).map(([k, v]) => `${k} ${v}`).join('、');
    } catch {
      /* 保持原样 */
    }
    lines.push({ text: `运行环境要求：${eng}`, basis: 'code', evidence: 'package.json engines' });
  }

  const label = SHAPE_LABEL[facts.shape];
  lines.push({ text: `形态是${label}，${facts.shape === 'library' ? '按包引入即可' : facts.shape === 'script-collection' ? '没有被设计成可引入的 API，要抄只能抄流程' : '需要按它的方式跑起来'}`, basis: 'infer' });

  return { key: 'cost', title: '引入要付什么代价', lines };
}

function sectionHealth(facts: JudgeFacts): CardSection {
  const h = facts.health;
  const lines: CardLine[] = [];

  // 维护者自己的表态放在最前面：这句话能直接决定"要不要用"。
  const stand = facts.readme?.standing;
  if (stand) {
    lines.push({
      text: `${stand.kind === 'deprecated' ? '仓库声明已弃用' : '仓库已进入维护模式'}：${stand.quote}`,
      basis: 'readme',
      evidence: facts.readme?.path ?? 'README',
    });
  }
  if (facts.consensus?.available && facts.consensus.archived) {
    lines.push({
      text: '仓库已被作者归档（只读）：不会再合入改动，依赖等于冻结',
      basis: 'code',
      evidence: 'GitHub archived',
    });
  }

  // 服务端存的是解压后的源码，没有 .git。这时别放弃——
  // GitHub 的 pushed_at 同样能回答"最近还在动吗"。
  const c = facts.consensus;

  // 发布节奏是第二条独立证据：镜像 clone 没有 .git，GitHub 匿名额度又只有 60/h，
  // 30 个仓库重算两轮就见底。npm / Go / crates / PyPI 的发布时间不占额度，
  // 而且"上一次发版"比"上一次提交"更贴近使用者的体感——commit 可能只是改 README。
  const pub = c?.publishing ?? null;
  const pubLine: CardLine[] = [];
  if (pub && pub.publishedDays !== null) {
    const when = pub.publishedAt ? pub.publishedAt.slice(0, 10) : null;
    pubLine.push({
      text: `最新发布 ${pub.latest ?? '（版本号未取到）'}（${pub.ecosystem}）${when ? `，${when}` : ''}——${pub.publishedDays} 天前`,
      basis: 'code',
      evidence: pub.url,
    });
    const d = pub.publishedDays;
    if (d > 730) pubLine.push({ text: '两年没有新版本，按停滞项目对待：装它等于装一份历史快照', basis: 'infer' });
    else if (d > 365) pubLine.push({ text: '一年多没发版，仍在被使用但基本只做安全修复', basis: 'infer' });
    else if (d > 180) pubLine.push({ text: '半年没发版，处于低频维护', basis: 'infer' });
    else pubLine.push({ text: '近期仍有版本发布，至少在按节奏维护', basis: 'infer' });
  }

  if (!h || !h.available) {
    if (pubLine.length) lines.push(...pubLine);
    if (c?.available && c.pushedDays !== null) {
      lines.push({
        text: `本地没有 git 历史，改用 GitHub 元数据：最近推送在 ${c.pushedDays} 天前`,
        basis: 'code',
        evidence: 'GitHub API pushed_at',
      });
      if (c.pushedDays > 365) lines.push({ text: '一年多没有推送，按停滞项目对待', basis: 'infer' });
      else if (c.pushedDays > 90) lines.push({ text: '近三个月没有推送，处于低活跃状态', basis: 'infer' });
      else lines.push({ text: '近三个月仍有推送，至少说明还在维护', basis: 'infer' });
      lines.push({ text: '提交频率、贡献者集中度、版本 tag 需要完整 git 历史，本仓库没有', basis: 'code' });
    } else if (pubLine.length) {
      // 有发布数据就别写"不可评估"——读者要的是判断，不是我们缺了什么
      lines.push({
        text: `提交频率、贡献者集中度、star 需要完整 git 历史或 GitHub 数据，这个仓库两者都没有（${h?.reason ?? '不是 git 仓库'}）`,
        basis: 'code',
      });
      lines.push({ text: '但发版记录能覆盖大半问题：能持续发布，通常说明还在维护', basis: 'infer' });
    } else {
      lines.push({ text: `不可评估：${h?.reason ?? '不是 git 仓库，且外部元数据也不可用'}`, basis: 'code' });
      lines.push({ text: '这种情况下不要对"是否活跃"下任何结论，换完整克隆再看', basis: 'infer' });
    }
    return { key: 'health', title: '它明年还活着吗', lines };
  }

  const idle = h.lastCommitDays ?? 0;
  lines.push({
    text: `最近一次提交在 ${idle} 天前，近 90 天 ${h.commits90d ?? 0} 次提交、近一年 ${h.commits365d ?? 0} 次`,
    basis: 'code',
    evidence: 'git log',
  });

  if (idle > 365) {
    lines.push({ text: '已经一年没有提交，按停滞项目对待', basis: 'infer' });
  } else if ((h.commits90d ?? 0) === 0) {
    lines.push({ text: '近三个月零提交，处于低活跃状态但仍可能有维护', basis: 'infer' });
  }

  if (h.contributors !== null) {
    const share = h.topContributorShare ?? 0;
    lines.push({
      text: `${h.contributors} 位贡献者，${h.topContributor ?? '首位'} 占 ${share}%`,
      basis: 'code',
      evidence: 'git shortlog',
    });
    if (share >= 80 && (h.contributors ?? 0) <= 3) {
      lines.push({ text: '单人主导（或仅少数人），原作者一旦离开，项目会明显变慢', basis: 'infer' });
    } else if (share <= 40 && (h.contributors ?? 0) >= 20) {
      lines.push({ text: '贡献者分散，不依赖某一个人，是健康的社区结构', basis: 'infer' });
    }
  }

  if (h.tagCount === 0) {
    lines.push({ text: '没有任何版本 tag，只能按 commit 引入，升级风险高', basis: 'code' });
  } else {
    const lt = h.lastTag;
    lines.push({
      text: `${h.tagCount} 个版本 tag，跨 ${h.majorVersions} 个大版本${lt ? `，最新 ${lt.name}${lt.days >= 0 ? `（${lt.days} 天前）` : ''}` : ''}`,
      basis: 'code',
      evidence: 'git tag',
    });
    if (h.majorVersions >= 4) {
      lines.push({ text: '已经历多次大版本迭代，接口趋于稳定，但也意味着历史 breaking change 不少', basis: 'infer' });
    }
  }

  return { key: 'health', title: '它明年还活着吗', lines };
}

/**
 * 外部共识。数字全部来自 GitHub 公开数据，不自造评分。
 * 这一段的真正价值是"共识与代码事实是否一致"——不一致时，用户该信代码。
 */
function sectionConsensus(facts: JudgeFacts): CardSection {
  const c = facts.consensus;
  const lines: CardLine[] = [];
  const title = '别人怎么看它';

  if (!c) {
    lines.push({ text: '没有取外部数据，这一段跳过', basis: 'code' });
    return { key: 'consensus', title, lines };
  }
  if (!c.available) {
    lines.push({ text: `拿不到 GitHub 数据：${c.reason}`, basis: 'code' });
    if (c.repo) lines.push({ text: `仓库地址是 ${c.repo}，可以手动核一眼 star 与归档状态`, basis: 'code' });
    return { key: 'consensus', title, lines };
  }

  const fmt = (n: number | null) => (n === null ? '—' : n.toLocaleString('en-US'));
  lines.push({
    text: `${fmt(c.stars)} star · ${fmt(c.forks)} fork · ${fmt(c.watchers)} watch · ${fmt(c.openIssues)} 个未关闭 issue`,
    basis: 'code',
    evidence: `GitHub API · ${c.repo} · 抓取于 ${c.fetchedAt.slice(0, 10)}`,
  });

  if (c.createdAt) {
    const years = c.ageDays !== null ? (c.ageDays / 365).toFixed(1) : null;
    lines.push({
      text: `创建于 ${c.createdAt.slice(0, 10)}${years ? `，已累计 ${years} 年` : ''}${typeof c.pushedDays === 'number' ? `，最近推送在 ${c.pushedDays} 天前` : ''}`,
      basis: 'code',
    });
  }

  if (c.license) lines.push({ text: `许可证 ${c.license}`, basis: 'code' });
  if (c.archived) lines.push({ text: '仓库已被作者归档：只读，不会再有任何维护', basis: 'code' });

  // 以下是共识与事实的对照，属于推断
  const stars = c.stars ?? 0;
  const idle = facts.health?.lastCommitDays ?? null;

  if (c.archived) {
    lines.push({ text: '归档仓库可以读、可以抄，但不要指望修 bug 或跟进新版本', basis: 'infer' });
  } else if (stars >= 10000 && idle !== null && idle > 365) {
    lines.push({
      text: `star 很高但已 ${idle} 天没有提交——star 是历史积累，代表曾经的信任，不代表现在有人维护`,
      basis: 'infer',
    });
  } else if (stars >= 10000 && idle !== null && idle <= 90) {
    lines.push({ text: '外部共识与代码事实一致：关注度高，且确实还在维护', basis: 'infer' });
  } else if (stars < 100) {
    lines.push({
      text: `star 只有 ${fmt(c.stars)}，说明被验证的次数有限——不是质量差，而是踩坑的人少，出问题时能搜到的答案也少`,
      basis: 'infer',
    });
  }

  const g = facts.starGrowth;
  if (g) {
    const sign = g.delta >= 0 ? '+' : '';
    lines.push({
      text: `最近 ${g.days} 天 ${sign}${g.delta} star（日均 ${sign}${g.perDay}），样本 ${g.samples} 条`,
      basis: 'code',
      evidence: `${g.from} → ${g.to}`,
    });
    if (g.delta <= 0 && g.maintained) {
      lines.push({ text: '还在提交，但 star 不涨了：说明功能已经稳定，新用户增长停了，不是没人管', basis: 'infer' });
    } else if (g.delta > 0 && g.perDay >= 5) {
      lines.push({ text: 'star 仍在明显增长，说明当下还有人在持续采纳它', basis: 'infer' });
    }
  } else if (facts.consensus?.available) {
    lines.push({ text: 'star 只有累计数，没有趋势——趋势要攒够快照才能算', basis: 'infer' });
  }

  const contributors = facts.health?.contributors ?? null;
  if (stars >= 5000 && contributors !== null && contributors <= 5) {
    lines.push({
      text: `${fmt(c.stars)} star 但只有 ${contributors} 位贡献者：关注度来自少数人，单点风险高`,
      basis: 'infer',
    });
  }

  return { key: 'consensus', title, lines };
}

function sectionVerdict(facts: JudgeFacts): CardSection {
  const lines: CardLine[] = [];
  const h = facts.health;
  const pkg = facts.pkg;
  const reds: string[] = [];

  if (h && !h.available) reds.push('维护活跃度无法核实');
  if (h?.available && (h.lastCommitDays ?? 0) > 365) reds.push('一年内无提交');
  if (h?.available && h.tagCount === 0) reds.push('没有版本 tag');
  if (h?.available && (h.topContributorShare ?? 0) >= 80 && (h.contributors ?? 0) <= 3) reds.push('几乎单人维护');
  if (pkg?.riskyScripts.length) reds.push('安装期执行脚本');
  // 类型声明是 JS 世界的问题：Go / Rust 天生有类型，Python 用注解而不是 .d.ts
  if (pkg && !pkg.hasTypes && facts.shape === 'library' && (pkg.ecosystem ?? 'npm') === 'npm') reds.push('无类型声明');

  // 第一句必须回答"我要拿它干什么"，而不是"它没毛病"。
  // 上一版 5 个仓库全输出"没有发现硬伤"，是废话，拿不去做决定。
  const USE: Record<string, string> = {
    library: '当库读：抄它的 API 设计和入口导出，看它把什么东西暴露给使用者',
    monorepo: '当工程范本读：抄包怎么切、边界怎么划，而不是单个包里的实现',
    cli: '当命令行工具读：抄参数设计和错误提示，它没有可引入的 API',
    'script-collection': '只能当流程读：抄它怎么把几步串起来，它不是库也没有稳定 API',
    app: '当应用仓读：抄目录划分和页面组织，具体业务逻辑对你没用',
    unsupported: '读不了：主体不是 TS/JS，只有外部指标可参考',
  };
  // 第一条必须带上这个仓库自己的数字，否则 15 张卡的结论会长得一模一样，
  // 读者看完等于什么都没看到。
  const k = facts.files.key[0];
  if (k && k.inDegree >= 3) {
    lines.push({
      text: `先读 ${k.path}：${k.lines} 行，全仓有 ${k.inDegree} 处引用指向它，这是它的地基`,
      basis: 'code',
      evidence: k.path,
    });
  } else if (facts.core.entries[0]) {
    // 入度只有 1 就不能叫地基，那是巧合。
    lines.push({
      text: `全仓没有集中的地基文件（引用最多的一处也只被 ${k?.inDegree ?? 0} 个文件用到），从入口 ${facts.core.entries[0].path} 开始读`,
      basis: 'code',
      evidence: facts.core.entries[0].path,
    });
  }
  lines.push({ text: `怎么用它：${USE[facts.shape] ?? '按参考样本对待'}`, basis: 'infer' });

  if (facts.shape === 'unsupported') {
    // 读不了的仓库不能给"可以直接用"这类正面结论——那是虚假的安心，比不给结论更糟。
    lines.push({
      text: '这份报告没读到一行代码，只有外部指标——别拿它做技术选型，先看 README，或者换一个 JS/TS 仓库再试',
      basis: 'infer',
    });
  } else if (reds.length === 0) {
    lines.push({
      text: '静态读下来没看到硬伤——但这只覆盖我读得到的语言与文件，选型还得结合你的场景',
      basis: 'infer',
    });
  } else {
    lines.push({ text: `但有这几处要先知道：${reds.join('、')}`, basis: 'infer' });
  }

  if (facts.shape === 'script-collection') {
    lines.push({ text: '别指望把它当库引入：它是脚本集合，能借鉴的是流程编排，不是 API 设计', basis: 'infer' });
  }
  if (facts.shape === 'app') {
    lines.push({ text: '应用仓没有对外 API，参考价值在目录划分与工程配置，不在具体实现', basis: 'infer' });
  }

  return { key: 'verdict', title: '一句话结论', lines };
}

export function buildCard(facts: JudgeFacts): JudgeCard {
  const headlineParts = [
    `${facts.repoId} 是${SHAPE_LABEL[facts.shape]}`,
    facts.core.main[0] ? `主体在 ${dirLabel(facts.core.main[0].dir)}` : null,
    // CLI 项目的标题必须说入口：esbuild 的标题一度是「最重的是 internal/linker/linker.go」，
    // 正文说「入口是 cmd/esbuild/main.go」——一个是链接器实现，一个是命令行入口，两回事。
    facts.shape === 'cli' && facts.pkg?.binPaths?.length ? `入口是 ${facts.pkg.binPaths[0]}` : null,
    // 只有 2 处以上引用才算得上地基；稀疏图与多包仓库里排第一的引用数说明不了核心。
    // 这两种形态改说「最重的文件」，否则标题说 A 是地基、正文说 B 最重，自相矛盾
    (() => {
      const top = facts.files.key[0];
      const big = facts.files.largest[0];
      // 与正文同一判据：入度不到文件数的 5%（且不足 3）说明图没连上，才退回体量
      // CLI 的标题已经在说入口了，再补一句「最重的是 linker.go」，读者会以为该先读链接器。
      if (facts.shape === 'cli' && facts.pkg?.binPaths?.length) return null;
      const sparse = !top || top.inDegree <= 1
        || top.inDegree < Math.max(3, facts.size.files * 0.05)
        || facts.shape === 'app';
      // 被普遍引用但只有几十行的，是共用的工具函数，不是"地基"：
      // gin 的 bytesconv.go 只有 22 行，说它是整个框架的地基，读者立刻不信。
      // 只占全仓 1% 的文件也说不上是"地基"：lodash 的 lib/common/util.js 41 行、占 19k 行的 0.2%，
      // 卡在 40 行阈值上方混了过去，把单文件库的主体讲成了一个小工具。
      // 入口豁免要和 brief 同源：xstate 的 packages/core/src/index.ts 只有 251 行（0.8%），
      // TanStack/table 的 table-core/src/index.ts 147 行（0.3%），但都被上百个文件引用。
      // 不豁免，标题说「最重的是 stateUtils.ts」、正文说「先读 index.ts」，审计直接报冲突。
      const mainDir = (facts.core.main[0]?.dir ?? '').replace(/\/+$/, '');
      const entryIndex = !!top && /(^|\/)index\.[cm]?[jt]sx?$/.test(top.path) && top.inDegree >= 20
        && (!mainDir || mainDir === '.' || top.path.startsWith(mainDir + '/'));
      const tooSmall = !!top && !entryIndex && (top.lines < 40 || top.lines / Math.max(1, facts.size.lines) < 0.01);
      // 与第 2 条判断同一个来源（facts.readFirst）：标题说 A 最重、正文让人先读 B，
      // 是最容易被读者抓到的不一致。
      if (sparse || tooSmall) return facts.readFirst ? `最重的是 ${facts.readFirst.path}` : (big ? `最重的是 ${big.path}` : null);
      return top.inDegree >= 2 ? `地基是 ${top.path}` : null;
    })(),
  ].filter(Boolean);

  return {
    repoId: facts.repoId,
    revision: facts.revision,
    shape: facts.shape,
    headline: headlineParts.join('，'),
    sections: [
      sectionProblem(facts),
      sectionCore(facts),
      sectionCost(facts),
      sectionHealth(facts),
      sectionConsensus(facts),
      sectionVerdict(facts),
    ],
    route: buildRoute(facts),
  };
}

const BASIS_MARK: Record<Basis, string> = {
  code: '',
  readme: ' `自述`',
  infer: ' `推断`',
};

export function cardToMarkdown(card: JudgeCard): string {
  const out: string[] = [];
  out.push(`# 判定卡 · ${card.repoId}@${card.revision}`);
  out.push('');
  out.push(`> ${card.headline}`);
  out.push('');
  for (const s of card.sections) {
    out.push(`## ${s.title}`);
    out.push('');
    for (const l of s.lines) {
      out.push(`- ${l.text}${BASIS_MARK[l.basis]}`);
    }
    out.push('');
  }
  out.push('来源标记：无标记＝代码里数出来的；`自述`＝仓库自己说的，未证实；`推断`＝基于以上事实的判断。');
  if (card.route) {
    out.push('');
    out.push('## 读完要多久');
    out.push('');
    for (const s of card.route.steps) {
      out.push(
        `- **${s.label}**：\`${s.path}\` ${s.lines.toLocaleString('en-US')} 行 · ${s.minutes > 0 ? `${Math.round(s.minutes)} 分钟` : '按需'}——${s.note}`,
      );
    }
    out.push('');
    out.push(`> ${card.route.enough}`);
    out.push('');
    out.push('时间按 40 行/分钟精读估算，行数是数出来的，分钟数是估的。');
  }
  return out.join('\n');
}