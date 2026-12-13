/**
 * 体检报告：把判定卡的六段压成五条「拿去做决定」的判断。
 *
 * 判定卡是"读一遍"的产物，体检报告是"扫一眼"的产物。
 * 五条的顺序不是逻辑顺序，是决策顺序：
 *   值不值得读 → 从哪开始 → 能不能直接用 → 敢不敢依赖 → 改哪里会疼
 *
 * 两条硬规矩：
 *   1. 标题是判断，不是名词。「主体在 tools/」而不是「仓库结构」。
 *   2. 数字必须有参照物。「11869 行」没有意义，「占全仓 21%」才有。
 */
import type { JudgeFacts } from './facts.js';
import { dirLabel } from './label.js';
import type { Basis, JudgeCard } from './card.js';

export interface BriefLine {
  key: 'scope' | 'entry' | 'cost' | 'life' | 'risk';
  /** 判断句，卡片上最大的那行字 */
  claim: string;
  /** 支撑这句的事实，不带立场 */
  detail: string;
  /** 可回查的路径或数字 */
  evidence?: string;
  basis: Basis;
}

export interface RepoBrief {
  repoId: string;
  revision: string;
  headline: string;
  /** README 自述的一句话，只描述它自己说自己是干什么的，不做转述 */
  about: string | null;
  lines: BriefLine[];
  /** 敢说不知道：这些结论本仓库给不出来，点名而不是装作有 */
  unknowns: string[];
}

function pct(part: number, whole: number): number {
  if (!whole || whole <= 0) return 0;
  return Math.round((part / whole) * 100);
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/** 值不值得读：主体模块在全仓的占比 */
/**
 * 文档型仓库：代码只有几百行、文件却上百个，说明主体是 markdown / 配置，不是代码。
 * 这时"主体占全仓 88%"这种话是废话——分母本身就只剩骨架，得先告诉用户该读文档。
 */
function isContentHeavy(facts: JudgeFacts): boolean {
  return facts.size.lines < 300 && facts.size.files > 50;
}

function lineScope(facts: JudgeFacts): BriefLine | null {
  const main = facts.core.main[0];
  if (isContentHeavy(facts)) {
    return {
      key: 'scope',
      claim: `这个仓库的主体不是代码：${facts.size.files} 个文件里只有 ${fmt(facts.size.lines)} 行源码`,
      detail: `别按读代码的思路打开它；价值在文档、规则和配置里，直接从 ${facts.readme?.path ?? '根目录'} 进`,
      evidence: facts.readme?.path ?? '仓库根目录',
      basis: 'code',
    };
  }

  const whole = facts.size.lines;
  if (!main || !whole) return null;
  const share = pct(main.lineCount, whole);
  // 单模块仓库的主模块 dir 是 "."：写成「主体在 .」读者会以为哪里出错了
  const where = dirLabel(main.dir);
  // 模块级 inDegree 为 0 时别写成"被 0 个模块引用"——那是在陈述抽取能力的缺陷，不是仓库的事实
  const refs = main.inDegree > 0 ? ` · 被 ${main.inDegree} 个模块引用` : '';
  return {
    key: 'scope',
    claim: `主体在 ${where}，${fmt(main.lineCount)} 行`,
    detail: `${main.fileCount} 个文件${refs} · 占全仓 ${share}%（分母 ${fmt(whole)} 行，只算代码，不含测试与文档）`,
    // evidence 必须是能被审计核对的真实路径，不能是展示用的「owner 包」
    evidence: main.dir,
    basis: 'code',
  };
}

/** 从哪开始：地基文件还是入口文件，二选一并说明为什么 */
function lineEntry(facts: JudgeFacts): BriefLine | null {
  // 文档型仓库里指一个 index.ts 当入口是错的：用户该按目录挑，不该按文件读
  if (isContentHeavy(facts) && facts.core.main[0]) {
    const m = facts.core.main[0];
    return {
      key: 'entry',
      claim: '按目录读，别按文件读',
      detail: `${m.summary || `${m.dir} 下有 ${m.fileCount} 个文件`}；每个目录是一份独立内容，挑你当下用得上的那份`,
      evidence: m.dir,
      basis: 'code',
    };
  }

  // CLI 的阅读入口是 bin 指的那个文件，不是 src/index.ts：
  // 用户敲命令跑的是它，实现是顺着它往下展开的。
  if (facts.shape === 'cli' && facts.pkg?.binPaths?.length) {
    const b = facts.pkg.binPaths[0];
    return {
      key: 'entry',
      claim: `入口是 ${b}，敲命令跑的就是它`,
      detail: '命令行工具从 bin 指向的文件开始，真正的实现顺着它往下展开',
      evidence: b,
      basis: 'code',
    };
  }

  const key = facts.files.key[0];
  const entry = facts.core.entries[0];

  // 多包仓库与稀疏图里「被引用最多」往往是个共用小工具，不是骨架。
  // 这时指最重的文件，并把引用最多的那个降级成对照，免得跟标题打架
  // 「先读哪一份」只认 facts.readFirst（facts.ts 里算好的唯一答案）：
  // 主体目录里够重的优先，否则全仓最大。标题与正文共用它，避免两处口径打架。
  const mainDir = (facts.core.main[0]?.dir ?? '').replace(/\/+$/, '');
  const bigEntry = facts.readFirst ?? facts.files.largest[0];
  const bigWhere = facts.readFirst?.inMain ? '主体里最大的一份' : '全仓最大的一份';
  // 判据同 card：图没连上时才按体量兜底，图连得上就按引用走
  // 试过把 5% 的相对线封顶 20（想让 shadcn 的 22 处引用通过），全量跑完 5 张卡变化、
  // 4 张变差：vite 先读从 css.ts 变成 2208 行的 utils.ts、TanStack/query 变成 utils.ts、
  // svelte/kit 变成错误文案表。「被引用最多」在大仓库里几乎总是工具文件，不是骨架。
  // 所以这条线保持原样，shadcn 的问题改在源头排示例目录。
  const graphThin = !key || key.inDegree <= 1
    || key.inDegree < Math.max(3, facts.size.files * 0.05) || facts.shape === 'app';
  const minHeavy = facts.shape === 'app' ? 100 : 400;
  // 引用最多的那个文件可能只有二十行的小工具（gin 的 bytesconv 就是）：
  // 这时"先读它"是错的，读者会以为整个框架就这么点东西。
  // 图不薄但 key 太小时，改用全仓最大的文件当入口。
  // 同 card：40 行是绝对下限，1% 是相对下限。lodash 的 util.js 41 行占全仓 0.2%，
  // 它被 8 处引用，但让读者"先读"一个 41 行的工具，等于把整个库说小了。
  // 但入口是例外：TanStack/table 的 packages/table-core/src/index.ts 只有 147 行，
  // 占全仓 0.34%，被 122 个文件引用——它就是公开 API 的出口，读者顺着它往下走最快。
  // 按 1% 判小，会让先读退到 cellSelectionFeature.utils.ts（1,500 行的单功能工具）。
  const entryIndex = !!key && /(^|\/)index\.[cm]?[jt]sx?$/.test(key.path) && key.inDegree >= 20
    && (!mainDir || mainDir === '.' || key.path.startsWith(mainDir + '/'));
  const keyTooSmall = !!key && !entryIndex && (key.lines < 40 || key.lines / Math.max(1, facts.size.lines) < 0.01);
  if (bigEntry && (graphThin || keyTooSmall) && bigEntry.lines >= minHeavy) {
    // 「先读最大的那份」和「它静态引用数是 0」并列会被读成自相矛盾（solid 的
    // server.ts 7,705 行、0 引用）。0 引用的最大文件几乎都是入口，得当场说清。
    const isolated = bigEntry.inDegree === 0;
    // 主体目录里没有足够重的文件时（prisma 的 3-targets 有 803 个文件，最重的一份不到千行），
    // 只能退回全仓最大——那份往往在另一个子系统里（prisma 是 2-sql-family 的 PSL 解释器，
    // drizzle 是 drizzle-kit 的差异比对）。不点破，读者会觉得「主体在 A、先读 B」自相矛盾。
    const outsideMain =
      mainDir && mainDir !== '.' && !bigEntry.path.startsWith(mainDir + '/')
        ? `；它不在主体目录 ${mainDir} 里，是另一个自成一体的子系统`
        : '';
    return {
      key: 'entry',
      claim: isolated
        ? `先读 ${bigEntry.path}：${bigWhere}，独立入口`
        : `先读 ${bigEntry.path}：${bigWhere}`,
      detail: isolated
        ? `${fmt(bigEntry.lines)} 行；仓库里没有文件引用它——${
            facts.shape === 'monorepo'
              ? '多包仓库跨包调用静态图看不见'
              : facts.shape === 'app'
                ? '入口由路由和构建配置挂载'
                : '入口由使用方或框架调起'
          }，从它往下读${outsideMain}`
        // 引用数太低时不该拿它做对照：nest 全仓最高的入度只有 3 处（instance-wrapper），
        // 说"被引用最多的是它，那是被复用的工具"会把 DI 容器最核心的一份说成工具。
        // 跨包别名解析不到时，图本来就稀，这时只说体量。
        : key && key.path !== bigEntry.path && key.inDegree >= 10
          ? `${fmt(bigEntry.lines)} 行；被引用最多的是 ${key.path}（${key.inDegree} 处），那是被复用的工具，不是骨架${outsideMain}`
          : `${fmt(bigEntry.lines)} 行，从它往下读${outsideMain}`,
      evidence: bigEntry.path,
      basis: 'code',
    };
  }

  if (key && key.inDegree >= 2 && key.lines >= 40) {
    // 按引用选的「地基」也可能落在主体之外（rxjs 的 observable-polyfill、
    // react-router 的 integration/），而且这个分支不带体量说明，读者更没线索。
    const keyOutside =
      mainDir && mainDir !== '.' && !key.path.startsWith(mainDir + '/')
        ? `；它不在主体目录 ${mainDir} 里，是另一个自成一体的子系统`
        : '';
    return {
      key: 'entry',
      claim: entryIndex
        ? `先读 ${key.path}：${key.lines} 行的公开入口`
        : `先读 ${key.path}：${key.lines} 行的地基`,
      detail: entryIndex
        ? `全仓 ${key.inDegree} 处引用指向它——对外的东西都从这里出去，它一改，这些地方都要跟着动${keyOutside}`
        : `全仓 ${key.inDegree} 处引用指向它，它一改，这些地方都要跟着动${keyOutside}`,
      evidence: key.path,
      basis: 'code',
    };
  }
  // 入口也可能是发布产物：vuejs/router 的 packages/router/index.cjs 是 rollup 打出来的，
  // 真正的入口是 src/index.ts。同一份 entries 里 cjs/mjs 排后，不单独判重。
  const entryPick = entry
    ? facts.core.entries.find((e) => !/\.(cjs|mjs)$/i.test(e.path) && !/(^|\/)(dist|build)\//.test(e.path)) ?? entry
    : entry;
  if (entryPick) {
    return {
      key: 'entry',
      claim: `从 ${entryPick.path} 读起，它是这个仓库的入口`,
      detail: '没有哪个文件被集中引用，说明逻辑是顺着流程铺开的，跟着入口往里走更快',
      evidence: entryPick.path,
      basis: 'code',
    };
  }
  return null;
}

/** 能不能直接用：依赖代价 + 形态决定的接入方式 */

/** 技术栈是陌生仓库的第一问，五条判断里只有成本那一条容得下它 */
const FRAMEWORKS: [RegExp, string][] = [
  [/^@angular\/core$/, 'Angular'],
  [/^next$/, 'Next.js'],
  [/^nuxt$/, 'Nuxt'],
  [/^@nestjs\/core$/, 'NestJS'],
  [/^react$/, 'React'],
  [/^vue$/, 'Vue'],
  [/^svelte$/, 'Svelte'],
  [/^solid-js$/, 'Solid'],
  [/^astro$/, 'Astro'],
  [/^electron$/, 'Electron'],
  [/^@tauri-apps\/api$/, 'Tauri'],
  [/^express$/, 'Express'],
  [/^fastify$/, 'Fastify'],
  [/^koa$/, 'Koa'],
  [/^hono$/, 'Hono'],
];

function detectFramework(facts: JudgeFacts): string | null {
  const deps = facts.pkg?.runtimeDeps ?? [];
  for (const [re, name] of FRAMEWORKS) {
    if (deps.some((d) => re.test(d))) return name;
  }
  return null;
}

function lineCost(facts: JudgeFacts): BriefLine | null {
  const pkg = facts.pkg;
  const deps = pkg?.runtimeDeps.length ?? 0;
  const shape = facts.shape;

  let claim: string;
  let basis: Basis = 'code';
  if (shape === 'library') {
    // Python 仓库不能照抄 npm 的口径：fastapi 说的是 pip install，`7 个运行时依赖`在 pip 世界里
    // 是 install_requires，说"带进"读者会以为是 npm 的传递依赖树。
    const eco = pkg?.ecosystem ?? 'npm';
    const install = eco === 'python' ? 'pip install' : eco === 'go' ? 'go get' : eco === 'rust' ? 'cargo add' : '装';
    const phrase = eco === 'npm' ? '直接装' : install;
    claim = deps === 0
      ? `${phrase}就行，运行时依赖 0 个`
      : eco === 'python'
        ? `${install} ${pkg?.name ?? '这个包'}，同时装上 ${deps} 个 install_requires`
        : `${phrase}就行，会带进 ${deps} 个运行时依赖`;
  } else if (shape === 'cli') {
    claim = `是命令行工具，装完在终端用，不进你的代码`;
  } else if (shape === 'monorepo') {
    // 「多包仓库，按子包取用」在 50 张卡里出现 27 次——一半的卡第 3 条是同一句话，等于没判断。
    // 改成指名子包分布：哪几个包真的有内容，根包是否根本发不出去。
    const subs = pkg?.subPackages ?? [];
    const heavy = subs.filter((x) => x.lines > 0);
    // npm 探针找到的真包（publishing.name）比 package.json 里的 private 标记可信：
    // biome 根包叫 biome（private），对外发的其实是 @biomejs/biome；
    // pnpm 根包叫 monorepo-root，对外发的是 pnpm 本身。只看子包 private 字段，
    // 卡上就会出现「都不对外发布」这种一眼假的结论。
    const pubName = facts.consensus?.publishing?.name ?? null;
    const pubVer = facts.consensus?.publishing?.latest ?? null;
    const top = heavy[0];
    const npmish = (pkg?.ecosystem ?? 'npm') === 'npm';
    claim =
      pkg?.ecosystem === 'java'
        ? '多模块仓库，按模块引入，别把整个 reactor 拖进去'
        : pkg?.ecosystem === 'rust'
        ? '多 crate 仓库，按 crate 引入，别整仓拖进去'
        : pkg?.ecosystem === 'go'
          ? '多模块仓库，按模块 import，别整仓拖进去'
          : pkg?.ecosystem === 'python'
            ? '多包仓库，按子包安装，别整仓拖进去'
            : !npmish
              ? '多包仓库，按子包取用，别整仓引入'
              : subs.length < 2 && pubName && pubName !== pkg?.name
                // pnpm 的子包在 pnpm/、packages/ 这些目录里，readSubPackages 一个都没读到，
                // 于是"装根包 monorepo-root"这种话就出去了——根包根本不发。
                ? `根目录是工作区壳；对外发的是 ${pubName}${pubVer ? ` ${pubVer}` : ''}，装它`
              : subs.length < 2 && pkg?.name
                // 没有 npm 探针证据时不要再替它认安装目标：pnpm 的根包叫 monorepo-root，
                // 子包一个都没被 readSubPackages 读到，写"装根包"就是编。
                ? `工作区根包是 ${pkg.name}，读子包没读出对外发布的那份，按 README 的安装方式来`
                : subs.length < 2
                  ? '多包仓库，按子包取用，别整仓引入'
              : pkg?.private && pubName
                ? `根包是 private 壳；对外发的是 ${pubName}${pubVer ? ` ${pubVer}` : ''}，装它就行`
              : pkg?.private && top
                // 别拿"最重的子包"当安装目标：unocss 最重的是 preset-wind4，
                // 但用户真正要装的是 unocss / @unocss/core。行数不等于该装谁。
                ? (() => {
                    const pub = subs.filter((x) => !x.private);
                    const biggest = pub.sort((a, b) => b.lines - a.lines)[0];
                    return pub.length && biggest
                      ? `根包是 private 壳；${subs.length} 个子包里 ${pub.length} 个对外发布，最大的是 ${biggest.name ?? biggest.dir}`
                      : `根包是 private 壳；${subs.length} 个子包都不对外发布`;
                  })()
                : top && heavy.length < subs.length
                  ? `${subs.length} 个子包里只有 ${heavy.length} 个有代码，内容在 ${top.dir}（${fmt(top.lines)} 行）`
                  : top
                    ? `${subs.length} 个子包都有代码，最重的是 ${top.dir}（${fmt(top.lines)} 行）`
                    : '多包仓库，按子包取用，别整仓引入';
  } else if (shape === 'script-collection') {
    claim = '能抄的是流程，不是 API';
    basis = 'infer';
  } else if (shape === 'unsupported') {
    return null;
  } else {
    // graphql-js 这种仓库根 package.json 是 private 壳（发布目录另算），
    // 但它实实在在发到了 npm。光凭 package.json 说"是应用不是库"会被人在评论区打脸。
    const pubName = facts.consensus?.publishing?.name ?? null;
    claim = facts.hasDeno && !pkg
      ? 'Deno 项目：按模块分包，没有统一入口'
      : pubName && pubName === pkg?.name && pkg?.private === true
        ? `源码就是 npm 上 ${pubName} 的发布源，不用另找库`
        : '是应用不是库，要用得先把它跑起来';
  }

  const bits: string[] = [];
  if (shape === 'script-collection') {
    bits.push(`对外导出 ${facts.exportsTop.length} 个，只能按目录跑脚本`);
  }
  if (pkg?.riskyScripts.length) bits.push(`带 ${pkg.riskyScripts.join('/')} 安装期脚本`);
  if (pkg?.engines) bits.push(`运行环境 ${pkg.engines.replace(/[{}"]/g, '').replace(/:/g, ' ')}`);
  // 「带类型声明」只对 npm/TS 有意义，对 Java 说这个等于废话
  if (pkg?.hasTypes && (pkg.ecosystem ?? 'npm') === 'npm') bits.push('带类型声明');

  // 没有 package.json 时不能套用"npm i 很安全"这类话术——那是在替一个没核实的装法背书
  if (!pkg) {
    return {
      key: 'cost',
      claim,
      detail: facts.shape === 'unsupported'
        ? '这不是 npm/TS 生态的仓库，package.json 那套口径对它不适用，依赖和装法都读不到'
        : '没找到 package.json，依赖和安装方式都无从核对；先读 README 或找子目录里的包定义',
      evidence: facts.readme?.path ?? '仓库根目录',
      basis: 'infer',
    };
  }

  const fw = detectFramework(facts);
  if (fw) bits.unshift(`${fw} 项目`);
  // 只说"带进 15 个依赖"是用来吓人的；把名字列出来，读者才能判断这些包自己认不认识。
  const named = (pkg.runtimeDeps ?? []).slice(0, 3);
  if (deps > 0 && named.length) {
    bits.push(`主要是 ${named.join(' / ')}${deps > named.length ? ` 等 ${deps} 个` : ''}`);
  }

  // 各生态的包定义文件名不同：对 Cargo 说 package.json 是硬伤
  const MANIFEST: Record<string, string> = {
    rust: 'Cargo.toml',
    go: 'go.mod',
    python: 'pyproject.toml',
    java: 'pom.xml',
    npm: 'package.json',
  };
  const manifest = MANIFEST[pkg.ecosystem ?? 'npm'] ?? 'package.json';
  // 包定义不在根目录时要说清在哪，否则用户 cd 到根目录装依赖会扑空
  if (pkg.dir) bits.unshift(`包定义在 ${pkg.dir}/${manifest}`);

  return {
    key: 'cost',
    claim,
    detail: bits.length
      ? bits.join(' · ')
      : (pkg.ecosystem ?? 'npm') === 'npm'
        ? '没有安装期脚本，npm i 不会额外执行代码'
        : '依赖声明里没有安装期钩子，装依赖只会拉包',
    evidence: pkg.dir ? `${pkg.dir}/${manifest}` : manifest,
    basis,
  };
}

/** 敢不敢依赖：活跃度，拿不到就说拿不到 */
function lineLife(facts: JudgeFacts): BriefLine | null {
  const h = facts.health;
  const c = facts.consensus;
  // 发布节奏：不占 GitHub 额度，是"还在发版吗"最硬的一条外部证据。
  // GitHub 元数据可用时也不丢——commit 可以只改 README，发版不能。
  const pub = facts.consensus?.publishing ?? null;
  const pubNote =
    pub && pub.publishedDays !== null
      ? `最新版本 ${pub.latest ?? '未知'}（${pub.publishedDays} 天前发布）`
      : '';

  // 维护者自己说"别用了"，这句话的分量高于任何 star 数和推送时间。
  const stand = facts.readme?.standing;
  if (stand) {
    const stars = c?.available && c.stars !== null ? `${fmt(c.stars)} star` : '';
    const push = c?.available && c.pushedDays !== null ? (c.pushedDays === 0 ? '今天有推送' : `${c.pushedDays} 天前有推送`) : '';
    return {
      key: 'life',
      claim: stand.kind === 'deprecated' ? '仓库自己声明已弃用' : '仓库自己说明：已进入维护模式',
      detail: `README 原话：「${stand.quote}」${[stars, push].filter(Boolean).length ? ` · 数据上${[stars, push].filter(Boolean).join('，')}` : ''}${pubNote ? ` · ${pubNote}` : ''}`,
      evidence: facts.readme?.path ?? 'README',
      basis: 'readme',
    };
  }
  // 归档（只读）是比"多久没推送"更硬的事实：作者已经关掉这个项目了。
  if (c?.available && c.archived) {
    const stars = c.stars !== null ? `${fmt(c.stars)} star` : '';
    return {
      key: 'life',
      claim: '仓库已被作者归档，只读',
      detail: `${[stars, '归档后不会再合入改动，依赖它等于依赖一份冻结的代码', pubNote].filter(Boolean).join(' · ')}`,
      evidence: 'GitHub archived',
      basis: 'code',
    };
  }
  if (h?.available && h.lastCommitDays !== null) {
    const d = h.lastCommitDays;
    const word = d <= 30 ? '还在动' : d <= 180 ? '在动，但节奏慢' : '基本停了';
    const extra = h.commits90d !== null ? `近三个月 ${h.commits90d} 次提交` : '';
    return {
      key: 'life',
      claim: `最近一次提交在 ${d} 天前，${word}`,
      detail: [extra, h.contributors ? `${h.contributors} 位贡献者` : '', h.lastTag ? `最新 tag ${h.lastTag.name}（${h.lastTag.days} 天前）` : pubNote]
        .filter(Boolean)
        .join(' · ') || '没有更多可用的历史信息',
      evidence: 'git log',
      basis: 'code',
    };
  }
  if (c?.available && c.stars !== null) {
    const age = c.ageDays !== null ? `${(c.ageDays / 365).toFixed(1)} 年` : '未知';
    const forks = `${c.forks ?? 0} fork`;
    const when = c.pushedDays === 0 ? '今天有推送' : c.pushedDays === 1 ? '昨天有推送' : `${c.pushedDays} 天前有推送`;
    if (c.pushedDays !== null && c.pushedDays <= 90) {
      return {
        key: 'life',
        claim: `${fmt(c.stars)} star，${when}`,
        detail: `${forks} · 已存在 ${age} · 提交频率要完整 git 历史才算得出${pubNote ? ` · ${pubNote}` : ''}`,
        evidence: 'GitHub 元数据',
        basis: 'code',
      };
    }
    if (c.pushedDays !== null) {
      return {
        key: 'life',
        claim: `${fmt(c.stars)} star，但已经 ${c.pushedDays} 天没推送`,
        detail: `${forks} · 已存在 ${age} · 长期不动要按停更对待`,
        evidence: 'GitHub 元数据',
        basis: 'code',
      };
    }
    return {
      key: 'life',
      claim: `${fmt(c.stars)} star，推送时间没拿到`,
      detail: `${forks} · 已存在 ${age} · 只凭 star 判断不了维护状态${pubNote ? ` · ${pubNote}` : ''}`,
      evidence: 'GitHub 元数据',
      basis: 'code',
    };
  }
  // 发布节奏是第三证据源：镜像 clone 没有 .git，GitHub 匿名 60/h 又不够 30 个仓库用，
  // 但 npm / Go / crates / PyPI 的发布时间不占额度，而且比"最后一次 commit"更贴近使用体感。
  if (pub && pub.publishedDays !== null) {
    const d = pub.publishedDays;
    // 分档要跟天数对得上：216 天不是"一年多"，只是"七个多月"。
    const word =
      d <= 90 ? `还在发版（${d} 天前）`
      : d <= 180 ? `近半年发过版（${d} 天前）`
      : d <= 365 ? `半年多没发版（${d} 天前）`
      : d <= 730 ? `一年多没发版（${d} 天前）`
      : '两年以上没发版，按停更对待';
    const tone = d > 365 ? '这通常意味着它只在被需要时做安全修复' : d <= 90 ? '有发布节奏，至少说明还在维护' : '低频维护，别指望新特性';
    return {
      key: 'life',
      claim: `${pub.latest ? `最新版本 ${pub.latest}` : '有发布记录'}，${word}`,
      detail: `${pub.ecosystem} 上的发布时间${pub.publishedAt ? `（${pub.publishedAt.slice(0, 10)}）` : ''} · ${tone} · 提交频率与贡献者仍需完整 git 历史`,
      evidence: pub.url,
      basis: 'code',
    };
  }
  // 「活跃度无法核实」是懒惰的诚实：读者不知道是仓库奇怪，还是我们能力不够。
  // Java 项目本来就不发 npm，自建工具也没有包——这两种要各自说清为什么核实不了。
  const eco = facts.pkg?.ecosystem;
  if (eco === 'java') {
    return {
      key: 'life',
      claim: 'Java 项目不走 npm，版本要看 pom.xml',
      detail: '这个仓库不发到任何我能查的包源（npm / PyPI / crates / Go / JSR），发版节奏得看 pom.xml 里的 version 与 GitHub Releases',
      evidence: 'pom.xml',
      basis: 'infer',
    };
  }
  if (!facts.pkg) {
    return {
      key: 'life',
      claim: '它不是包，没有发布节奏可查',
      detail: '仓库里没有包定义（package.json / pyproject.toml / Cargo.toml 等），所以既没有版本号也没有发包记录；维护状态只能看最后一次提交',
      evidence: '仓库根目录',
      basis: 'infer',
    };
  }
  return {
    key: 'life',
    claim: '活跃度无法核实',
    detail: h?.reason ?? '既没有完整 git 历史，也拿不到外部元数据',
    evidence: 'git log',
    basis: 'infer',
  };
}

/** 改哪里会疼：最大的文件 vs 引用它的人 */
// 抓取环境导致的缺失（没有 .git、不是 TS/JS）不进风险条目：
// 那是我们的数据缺口，不是仓库的毛病，而且这些问题已经在 unknowns 里说过了。
// 只留下"仓库本身就有问题"这类警告。
const isRepoFault = (w: string) => !/git 仓库|git 不可用|不是 TS\/JS|没找到包定义/.test(w);

function lineRisk(facts: JudgeFacts): BriefLine | null {
  const warn = facts.warnings.find(isRepoFault);
  if (warn) {
    return {
      key: 'risk',
      claim: '有一处会绊住你，先说在前面',
      detail: warn,
      basis: 'code',
    };
  }
  // 和「先读哪一份」用同一把尺：构建脚本不当实现。shadcn/ui 的 02 条已改到
  // apps/v4/registry/config.ts，05 条若仍说"全仓最大的是 scripts/build-registry.mts"，
  // 同一张卡里两句话自己打架。
  // 只排 scripts/ 与 tasks/：tools/ 里有真实现（ai-graph 的 tools/lib/state-layout.mjs
  // 就是最重的一份，排掉它，05 条会去说 eval/run-eval.mjs，那是评测脚本）。
  // 先在同主体目录里找，找不到再退到全仓——否则 shadcn/ui 会跳到另一个包的 codemod。
  const auxRe = /(^|\/)(scripts?|tasks?)\//i;
  const topBig = facts.files.largest[0];
  const mainOf = (facts.core.main[0]?.dir ?? '').replace(/\/+$/, '');
  const pickBig = topBig && auxRe.test(topBig.path)
    ? (facts.files.largest.find((f) => !auxRe.test(f.path) && mainOf && mainOf !== '.' && f.path.startsWith(mainOf + '/'))
      ?? facts.files.largest.find((f) => !auxRe.test(f.path))
      ?? topBig)
    : topBig;
  const big = pickBig;
  // 换成主体里那份时，"全仓最大"就不再成立（shadcn/ui 全仓最大的是 scripts 里的构建脚本，
  // 被排掉后 05 条说的是 1,088 行的 registry/config.ts），字面必须跟着改。
  const bigLabel = big === topBig ? '全仓最大的' : '主体里最重的';
  if (!big) return null;
  // 影响面小不等于死代码：库里的公开 API 往往只从一个入口被引用。
  // 所以引用少时说的是"改起来安全"，不猜"没人用"。
  // 0 引用多半是抽取缺陷而非事实：命令行注册、路由挂载、装饰器都是动态调用，静态图看不见。
  // 这种时候只能陈述数字，不能替用户下"没人用"的结论。
  if (big.inDegree === 0) {
    return {
      key: 'risk',
      claim: `${bigLabel} ${big.path}，静态引用数是 0`,
      detail: `${fmt(big.lines)} 行；${
        facts.pkg?.ecosystem === 'java'
          ? 'Spring 的 Controller / Service 由框架按注解装配，没有谁 import 它'
          : facts.pkg?.ecosystem === 'go'
            ? 'Go 库的入口由外部调用方 import，包内静态图天然看不到这类引用'
            : '引用数看不到动态调用（命令行注册、路由挂载、装饰器）'
      }——别据此认为它没用，先 grep 一下谁在调`,
      evidence: big.path,
      basis: 'infer',
    };
  }
  if (big.inDegree <= 3) {
    // 为什么引用少，要看这是什么形态的仓库：同一个数字，在 monorepo 里是跨包，
    // 在库里是外部调用方，在应用里是路由。套同一句话就会闹笑话
    // （express 明明是个库，却被说成"多包仓库里跨包调用看不见"）。
    const reason = facts.shape === 'monorepo'
      ? '多包仓库里跨包调用、动态注册，静态图看不见'
      : facts.shape === 'app'
        ? '应用的文件是被路由和框架回调调起来的，静态图只看得见 import'
        : facts.pkg?.ecosystem === 'go'
          ? '库的入口由外部调用方 import，仓内静态图看不到这些调用'
          : facts.pkg?.ecosystem === 'java'
            ? '由注解装配，没有谁 import 它'
            : '库的入口是给使用方 require 的，仓内静态图看不到外部引用';
    return {
      key: 'risk',
      claim: `${bigLabel} ${big.path}，静态引用只有 ${big.inDegree} 处`,
      detail: `${fmt(big.lines)} 行，是最大的单文件；引用少不等于不重要——${reason}，改前先 grep 一遍调用点`,
      evidence: big.path,
      basis: 'code',
    };
  }
  return {
    key: 'risk',
    claim: `改 ${big.path} 会连累 ${big.inDegree} 处`,
    detail: `${fmt(big.lines)} 行，是${big === topBig ? '全仓最大的单文件' : '主体里最重的单文件'}；它被 ${big.inDegree} 个文件引用，动之前先看这 ${big.inDegree} 处能不能一起改`,
    evidence: big.path,
    basis: 'code',
  };
}


/** README 首段常混着徽章、链接、安装步骤，先清成一句话再截断 */
function aboutOf(facts: JudgeFacts): string | null {
  const lead = facts.readme?.lead;
  if (!lead) return null;
  // 星号与下划线是强调标记，删掉而不是换成空格，否则 "(*Tourism" 会变成 "( Tourism"
  let words = lead
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/-{3,}/g, ' ')
    .replace(/[>#|=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

  // README 常把标题原样重复一遍当正文开头（trip 就是 "TRIP TRIP (...)"）
  while (words.length > 2 && words[0].toLowerCase() === words[1].toLowerCase()) words = words.slice(1);

  const clean = words.join(' ');
  if (!clean) return null;
  // 只要第一句：README 第二句往后往往是特性列表和安装步骤，塞进首屏会把五条判断挤出去。
  // 中文句号后面不跟空格，英文句号后面才跟，所以要分开找，否则中文整段会被当成一句。
  // README 开头常是版本公告而不是项目自述（gin 第一句就是 "We're excited to announce the release of Gin 1.12.0!"）。
  // 拿公告当自述，首屏第一条判断就废了，所以跳过这类句子取下一句。
  const isAnnouncement = (s: string) => /announce|released?|changelog|发布/i.test(s) && /\d+\.\d+\.\d+/.test(s);

  const head = clean.slice(0, 400);
  const parts: string[] = [];
  let from = 0;
  const cuts = /[。！？]|[.!?](?=\s|$)/g;
  let m2: RegExpExecArray | null;
  while ((m2 = cuts.exec(head)) !== null) {
    const end = m2.index + 1;
    const seg = head.slice(from, end).trim();
    if (seg) parts.push(seg);
    from = end;
  }
  const sentence = parts.find((s) => !isAnnouncement(s)) ?? parts[0] ?? clean;
  if (sentence.length <= 120) return sentence;
  // 超长就截到词边界，别把词切成两半
  const clipped = sentence.slice(0, 118);
  const at = clipped.lastIndexOf(' ');
  return `${(at > 60 ? clipped.slice(0, at) : clipped).trimEnd()}…`;
}

export function buildBrief(facts: JudgeFacts, card: JudgeCard): RepoBrief {
  const lines = [lineScope, lineEntry, lineCost, lineLife, lineRisk]
    .map((fn) => fn(facts))
    .filter((x): x is BriefLine => x !== null);

  const unknowns: string[] = [];
  if (!facts.health?.available) {
    // 有发布数据时，别再说"活跃度无法评估"——第 4 条已经给出了版本和时间，
    // 两句话放在同一页上会自相矛盾。缺的只是提交频率与贡献者。
    const pub = facts.consensus?.publishing;
    unknowns.push(
      pub && pub.publishedDays !== null
        ? `没有 git 历史：提交频率与贡献者数无法统计（发版节奏已从 ${pub.ecosystem} 补到）`
        : facts.health?.reason ?? '没有 git 历史，活跃度与贡献者无法评估',
    );
  }
  if (!facts.consensus?.available) unknowns.push('拿不到外部共识（star / fork / 归档状态），不代表它没人用');
  if (!facts.pkg) {
    unknowns.push(facts.shape === 'unsupported'
      ? '这不是 npm/TS 生态的仓库，依赖与运行环境我读不到'
      : '没有 package.json，依赖与运行环境无法核对');
  }
  if (!facts.files.key.length && !facts.core.entries.length) unknowns.push('没有识别出入口或地基文件，这份报告偏薄');

  return {
    repoId: card.repoId,
    revision: card.revision,
    headline: card.headline,
    about: aboutOf(facts),
    lines,
    unknowns,
  };
}