const RUNS = /\p{Script=Han}+|[a-zA-Z0-9]+/gu;
const HAN = /^\p{Script=Han}/u;
const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
const HAN_FILLER = /它会|它们|他们|它|分别是什么|是什么|为什么|在哪里|在哪儿|在哪个|在哪|放在|哪几个|哪一些|哪些|哪个|哪里|怎么|如何|什么|这个|那个|之间|各自|几个|做了|出来|有没有|请问|的|了|吗|呢/gu;
const EN_FILLER = new Set('the a an is are of to in on for and or what how which where do does it this please'.split(' '));
const HAN_PARTICLES = new Set('是 在 和 与 或 分 里 中'.split(' '));
const CONTEXT = new Set('文件 接口 脚本 逻辑 实现 定义 运行 规则 检查 校验 入口 生成 负责 子命令 仓库 command commands file files script scripts code run js mjs cjs ts tsx md json'.split(' '));

export function* indexTerms(text: string): IterableIterator<string> {
  for (const run of text.match(RUNS) ?? []) {
    if (HAN.test(run)) {
      const chars = [...run];
      for (let idx = 1; idx < chars.length; idx++) yield chars[idx - 1] + chars[idx];
    } else {
      const lower = run.toLowerCase();
      yield lower;
      const parts = run.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(' ');
      if (parts.length > 1) yield* parts.map((part) => part.toLowerCase());
    }
  }
}

export function tokenizeQuery(question: string): string[] {
  const cleaned = question.replace(HAN_FILLER, ' ').replace(/[一二两三四五六七八九十\d]+个/gu, ' ');
  const terms = new Set<string>();
  for (const run of cleaned.split(/(\p{Script=Han}+)/u)) {
    if (!HAN.test(run)) {
      for (const term of indexTerms(run)) {
        if (!EN_FILLER.has(term) && !/^\d+$/.test(term)) terms.add(term);
      }
      continue;
    }
    const words: string[] = [];
    let prefix = '';
    for (const { segment } of SEGMENTER.segment(run)) {
      if (HAN_PARTICLES.has(segment)) continue;
      if ([...segment].length === 1) {
        prefix += segment;
      } else {
        if ([...prefix].length > 1) words.push(prefix);
        else if (prefix && words.length) words[words.length - 1] += prefix;
        words.push(prefix && [...prefix].length === 1 && !words.length ? prefix + segment : segment);
        prefix = '';
      }
    }
    if ([...prefix].length > 1) words.push(prefix);
    else if (prefix && words.length) words[words.length - 1] += prefix;
    for (const word of words) terms.add(word);
  }
  return [...terms];
}

export function matchesTerm(term: string, tokens: Set<string>, text: string): boolean {
  return HAN.test(term) ? text.includes(term) : tokens.has(term);
}

export function queryWeight(term: string): number {
  // 单字（跑/做/看 之类）几乎没有区分度，按弱词处理，别让它拖垮整句的覆盖率
  if (/^\p{Script=Han}$/u.test(term)) return 0.2;
  return CONTEXT.has(term) ? 0.2 : 1;
}

/**
 * 中文提问 → 英文代码术语的桥接词表。
 * 场景约束：使用者用中文提问，但仓库里是英文标识符与文件名，
 * 因此对常见工程概念做一层受控同义扩展；只影响"能否匹配上"，
 * 不改变出处的确定性校验。
 */
const CONCEPTS: Record<string, string[]> = {
  评估: ['eval', 'evaluate', 'benchmark', 'report'],
  评测: ['eval', 'benchmark'],
  断言: ['assert', 'expect', 'check'],
  测试: ['test', 'spec', 'tests', 'vitest', 'jest'],
  用例: ['test', 'spec', 'describe', 'it', 'expect', 'vitest', 'jest'],
  跑: ['run', 'test', 'script', 'npm'],
  执行: ['run', 'exec', 'execSync'],
  运行: ['run', 'start', 'exec'],
  命令: ['command', 'cmd', 'script', 'npm', 'pnpm'],
  入口: ['cli', 'index', 'main', 'entry', 'bin', 'bin.js'],
  启动: ['start', 'serve', 'dev', 'boot', 'init', 'launch', 'main', 'listen'],
  开发: ['dev', 'develop', 'development'],
  服务器: ['server', 'serve'],
  服务: ['service', 'server', 'serve'],
  本地: ['local', 'localhost'],
  环境: ['env', 'environment', 'mode'],
  生产: ['prod', 'production'],
  部署: ['deploy', 'deployment'],
  端口: ['port', 'listen', 'host'],
  监听: ['listen', 'server', 'on'],
  地址: ['host', 'address', 'url', 'hostname'],
  引导: ['bootstrap', 'init', 'setup'],
  构建: ['build', 'bundle', 'rollup', 'esbuild', 'compile'],
  发布: ['release', 'publish', 'version'],
  安装: ['install', 'setup'],
  引入: ['import', 'require'],
  配置: ['config', 'settings', 'env'],
  依赖: ['depend', 'deps', 'package'],
  脚本: ['script', 'bin', 'cli'],
  模块: ['module', 'lib', 'src'],
  重试: ['retry', 'retries', 'backoff'],
  超时: ['timeout', 'deadline'],
  请求: ['request', 'req', 'fetch', 'http'],
  响应: ['response', 'res', 'reply'],
  错误: ['error', 'exception', 'catch'],
  处理: ['handle', 'handler', 'catch', 'try', 'middleware'],
  捕获: ['catch', 'capture'],
  容错: ['catch', 'fallback', 'retry'],
  异常: ['error', 'exception', 'throw'],
  报错: ['error', 'throw', 'fail'],
  重定向: ['redirect', 'location'],
  代理: ['proxy', 'agent'],
  流式: ['stream', 'pipe', 'chunked'],
  解析: ['parse', 'parser'],
  序列化: ['serialize', 'stringify', 'json'],
  格式化: ['format', 'formatter', 'pretty'],
  校验: ['validate', 'validation', 'check'],
  删除: ['delete', 'remove', 'unlink'],
  创建: ['create', 'new', 'init'],
  初始化: ['init', 'initialize', 'setup', 'bootstrap'],
  性能: ['performance', 'perf', 'optimize', 'benchmark'],
  优化: ['optimize', 'optimization', 'perf', 'improve'],
  预构建: ['optimize', 'optimizer', 'prebundle', 'deps'],
  热更新: ['hmr', 'hot', 'update'],
  资源: ['asset', 'assets', 'public', 'static'],
  静态: ['static', 'public', 'asset'],
  图片: ['image', 'img', 'asset'],
  插件: ['plugin', 'extension', 'hook', 'definePlugin'],
  自定义: ['custom', 'define', 'user'],
  扩展: ['extend', 'extension', 'expand'],
  新增: ['add', 'create', 'new'],
  加: ['add', 'create', 'extend'],
  中间件: ['middleware'],
  事件: ['event', 'emit', 'listener'],
  状态: ['state', 'status'],
  存储: ['store', 'storage', 'save'],
  队列: ['queue', 'worker', 'job'],
  并发: ['concurrency', 'parallel', 'pool'],
  定时: ['cron', 'timer', 'schedule'],
  加密: ['encrypt', 'cipher', 'crypto'],
  签名: ['sign', 'signature', 'hmac'],
  令牌: ['token', 'jwt'],
  过滤: ['filter', 'exclude', 'ignore'],
  转换: ['convert', 'transform', 'map'],
  提取: ['extract', 'read', 'get'],
  合并: ['merge', 'combine', 'concat'],
  目录: ['dir', 'directory', 'folder'],
  文件名: ['filename', 'basename'],
  命令行: ['cli', 'command', 'argv'],
  帮助: ['help', 'usage'],
  文档: ['doc', 'docs', 'readme'],
  路由器: ['router', 'route'],
  渲染: ['render', 'draw', 'paint'],
  编译: ['compile', 'build'],
  检索: ['search', 'retrieve', 'query'],
  缓存: ['cache'],
  日志: ['log', 'logger'],
  权限: ['permission', 'acl'],
  登录: ['login', 'signin', 'auth'],
  鉴权: ['auth', 'authenticate', 'token'],
  数据库: ['database', 'db', 'sql'],
  迁移: ['migrate', 'migration'],
  支付: ['payment', 'pay'],
  注册: ['register', 'signup'],
  输入: ['input', 'argv'],
  输出: ['output', 'stdout', 'write'],
  参数: ['arg', 'option', 'flag'],
  版本: ['version', 'revision'],
  哈希: ['hash', 'digest'],
  证据: ['evidence', 'proof'],
  流程: ['pipeline', 'flow', 'process'],
  权重: ['weight'],
  加权: ['weight', 'score'],
  打分: ['score', 'scoring'],
  评分: ['score'],
  排序: ['rank', 'sort', 'order'],
  阈值: ['threshold', 'gate'],
  命中: ['hit', 'match'],
  匹配: ['match', 'matches'],
  召回: ['recall', 'coverage'],
  覆盖率: ['coverage'],
  分块: ['chunk'],
  行号: ['line'],
  符号: ['symbol'],
  查询词: ['query', 'term'],
  关键词: ['keyword', 'term'],
};

export type Intent = 'start' | 'test' | 'config' | 'error' | 'port' | 'default';

/** 意图：决定检索时偏向哪类文件/符号，避免“启动流程”落到零散引用上 */
export function detectIntent(question: string): Intent {
  // 先判测试：「测试怎么跑」既像测试又像运行，语义上问的是测试
  if (/测试|用例|断言|test|spec|coverage/i.test(question)) return 'test';
  if (/启动|入口|怎么运行|运行起来|命令行|command|cli|bootstrap/i.test(question)) return 'start';
  // 端口/监听：真正回答它的代码一定出现 listen( / .port，光有 host、port 变量名的文件不算
  if (/端口|监听|\blisten\b|\bports?\b/i.test(question)) return 'port';
  if (/配置|选项|参数|config|option|setting|环境变量/i.test(question)) return 'config';
  if (/错误|异常|失败|重试|error|exception|throw|retry/i.test(question)) return 'error';
  return 'default';
}

export function expandTerm(term: string): string[] {
  return CONCEPTS[term] ?? [];
}
