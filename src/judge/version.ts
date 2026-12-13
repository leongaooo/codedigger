/**
 * 判定规则版本。
 *
 * 每个仓库的判定结果会按这个版本号缓存；改了 facts / route / card / brief 里任何
 * 影响输出的逻辑，都必须把它加一，否则 cache 会命中旧结果，改了半天看不到变化。
 *
 * v35 起第 4 条判断接了包管理器发布时间（npm / Go / crates.io / PyPI）。
 * v62 三处：Rust 测试文件不当实现、生成文件（generated.rs 这类）不当实现、
 * npm 探针改打 /latest 并下探两层分组目录（否则 prisma/biome 查不到自己的包）。
 */
// 66：「先读哪一份」只留一个来源（facts.readFirst），标题与第 2 条判断共用。
// 64：改文案与选择逻辑必须升版本——缓存按版本号命中，不升版本等于没改（这轮踩过）。
// 63：largest 跳过「类型表」——非空行里大半是 interface/type 字段的 TS 文件
//     不参与「全仓最大的一份」。v62 修完生成文件后，prisma 与 drizzle 的「先读」
//     仍分别指向 sql-orm-client/src/types.ts、snapshots 相关的类型堆叠。
export const RULES_VERSION = 80;
