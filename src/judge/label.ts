/**
 * 目录名的展示形态。
 *
 * Java/Kotlin 的模块名是包名，v72 起我们把 dir 补成了真实路径
 * （src/main/java/org/springframework/samples/petclinic/owner/）。
 * 完整路径在 forty 字符以上，标题里会折三行，读者反而抓不住重点；
 * 而「先读」那条本来就写着完整文件路径，定位信息没有丢。
 * 所以 Java 包只显示「owner 包」，其余目录按原样。
 */
export function dirLabel(dir: string): string {
  const raw = dir ?? '';
  const d = raw.replace(/\/+$/, '');
  if (!d || d === '.') return '仓库根目录';
  const m = /^src\/(main|test)\/(java|kotlin)\/(.+)$/.exec(d);
  if (m) {
    const segs = m[3].split('/');
    return `${segs[segs.length - 1]} 包`;
  }
  // 保留尾斜杠：「主体在 source/」比「主体在 source」更像一个目录（v73 削掉后被读者读成文件名）
  return raw;
}
