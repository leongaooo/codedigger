import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
/** 纳入索引的扩展名 → 语言/类型 */
const LANG = {
    '.ts': 'code', '.tsx': 'code', '.js': 'code', '.mjs': 'code', '.cjs': 'code',
    '.json': 'config', '.yml': 'config', '.yaml': 'config', '.toml': 'config',
    '.md': 'doc', '.mdx': 'doc',
};
const IGNORE_DIRS = new Set([
    '.git', 'node_modules', 'dist', 'build', '.next', 'coverage', '.cache',
    '.turbo', '.venv', '__pycache__', '.idea', '.vscode', 'out', 'tmp',
]);
const MAX_BYTES = 240 * 1024;
export function walkRepo(root) {
    const files = [];
    const visit = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir);
        }
        catch {
            return;
        }
        for (const name of entries) {
            if (name.startsWith('.'))
                continue;
            const abs = join(dir, name);
            let st;
            try {
                st = statSync(abs);
            }
            catch {
                continue;
            }
            if (st.isDirectory()) {
                if (IGNORE_DIRS.has(name))
                    continue;
                visit(abs);
                continue;
            }
            const dot = name.lastIndexOf('.');
            if (dot < 0)
                continue;
            const ext = name.slice(dot).toLowerCase();
            const kind = LANG[ext];
            if (!kind)
                continue;
            if (st.size > MAX_BYTES)
                continue;
            let text;
            try {
                text = readFileSync(abs, 'utf8');
            }
            catch {
                continue;
            }
            if (text.includes('\u0000'))
                continue; // 跳过二进制
            files.push({
                path: relative(root, abs).split(sep).join('/'),
                absPath: abs,
                kind,
                ext,
                text,
                lines: text.split('\n').length,
            });
        }
    };
    visit(root);
    files.sort((a, b) => a.path.localeCompare(b.path));
    return files;
}
/** 顶层目录即模块；根目录零散文件归入 root */
export function moduleOf(path) {
    const parts = path.split('/');
    return parts.length > 1 ? parts[0] : 'root';
}
