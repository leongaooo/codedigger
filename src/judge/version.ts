/**
 * 判定规则版本。
 *
 * 每个仓库的判定结果会按这个版本号缓存；改了 facts / route / card / brief 里任何
 * 影响输出的逻辑，都必须把它加一，否则 cache 会命中旧结果，改了半天看不到变化。
 *
 * v35 起第 4 条判断接了包管理器发布时间（npm / Go / crates.io / PyPI）。
 */
export const RULES_VERSION = 61;
