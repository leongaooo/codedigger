# 任意 GitHub 仓库接入方案（多仓库 + 配额 + 过期）

Last updated: 2026-12-05
状态：设计稿，待本人拍板三个数字后实施

## 目标

访客输入 `owner/repo`，服务端拉取公开仓库、建索引、当场可问；同时保证单机（2 vCPU / 3.6G / 48G 可用盘）不被拖垮，仓库不长期堆积。

## 一、身份与归属

- 首期不做登录：浏览器首次访问下发 `sid`（HttpOnly Cookie，随机 128bit），作为"用户"唯一标识；服务端只存 `sha256(sid)`。
- 每个 `sid` 独占自己的仓库，互不可见（`/api/ask` 必须 `repo` 属于该 `sid`）。
- 二期接 GitHub OAuth：登录用户配额翻倍、TTL 延长；未登录仍可用但配额低。

## 二、配额（首版建议值）

| 维度 | 未登录 | 登录（二期） |
|---|---|---|
| 同时持有仓库数 | 2 | 5 |
| 单仓大小上限（GitHub API `size`） | 40 MB | 80 MB |
| 单仓文件数上限 | 3,000 | 6,000 |
| 单仓代码块上限 | 30,000 | 60,000 |
| 单用户磁盘上限 | 80 MB | 200 MB |
| 全站仓库总量 | 20 GB | — |
| 磁盘水位红线 | 已用 > 55 GB 停止接新仓 | 同 |

超限一律"拒绝并说明原因"，不静默截断——截断会让出处校验说谎。

## 三、生命周期（过期与回收）

- **滑动 TTL 7 天**：最后一次提问时间 + 7 天；每次成功 `ask` 刷新。
- **硬上限 30 天**：从创建起算，续期也不超过。
- **手动删除**：仓库卡片上直接删（先解绑再删目录）。
- **夜间 GC**（systemd timer，每天 04:10）：
  1. 删除 TTL 过期、硬上限到期、状态为 `failed` 超过 1 小时的；
  2. 全站超 20 GB 时按"最久未访问"淘汰，直到回落；
  3. 磁盘水位 > 55 GB 时额外清最旧 20%；
  4. 写一行 JSON 日志到 `/var/log/codedigger/gc.log`（删了几个、释放多少）。
- 对外展示"剩余 N 天"，到期前 24 小时在卡片上提示"即将清理，请续期"。

## 四、克隆与索引流水线

严格串行：全局同一时刻只跑 1 个克隆+索引任务，排队。

1. **校验输入**：`^[A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100}$`，去掉 `git@`、`.git`、子路径。
2. **预检元数据**（GitHub API `/repos/{owner}/{repo}`）：
   - 必须 `private: false`、未 `archived` 也可（只读无所谓）；
   - `size` 超配额直接拒，一个字节都不下载；
   - 元数据缓存 24 小时，避免打满匿名 60 req/h。
3. **浅克隆**（安全参数，缺一不可）：

```
git -c core.hooksPath=/dev/null -c filter.lfs.smudge=cat -c filter.lfs.required=false \
    clone --depth 1 --single-branch --no-recurse-submodules \
    --template= --config core.symlinks=false \
    https://github.com/<owner>/<repo>.git <dir>
```

   - 只允许 `https://github.com`，禁 `git://`、`ssh://`、`file://`、带账号的 URL；
   - 90 秒超时，超时 `kill -9` 整个进程组并删目录；
   - 克隆后再核一次磁盘占用，超限即删。
4. **清理克隆残留**：删 `.git`（不保留历史，省 30–50% 空间）、删除全部符号链接（防越界读取）。
5. **建索引**：现有 `index` 命令；文件数/块数超限即中止并标记 `too-large`；上限 120 秒。
6. **落注册表**：状态机 `queued → cloning → indexing → ready | failed(reason)`。

## 五、资源隔离（关键，出事都在这）

- 克隆+索引用 **独立 worker 进程**，由 `systemd-run --scope` 起，带硬限制：

```
systemd-run --scope --uid=codedigger \
  -p MemoryMax=1G -p MemoryHigh=768M -p CPUQuota=100% -p TasksMax=64 \
  -p IOWeight=50 nice -n 15 ionice -c3 <worker>
```

- 主服务（Web）与模型服务不动，继续各占 900M / 1100M 上限。
- 全局并发：克隆 1、索引 1、`ask` 2（模型 `-np 1` 排队）。
- 磁盘水位检查在接单前做，不做"先下载再发现没空间"。

## 六、滥用防护

| 面 | 措施 |
|---|---|
| 接口频率 | nginx `limit_req`：`/api/ask` 12r/m burst 6；`/api/repo` 3r/m burst 2；超限 429 |
| 重复克隆 | 同一 `owner/repo` 全站只存一份，命中则按"引用计数"共享，不重复下载；内容相同用 commit sha 判等 |
| 大仓轰炸 | 预检 `size` + 黑名单（chromium、linux、freeCodeCamp 等 >500MB 仓直接提示不可用） |
| 爬取滥用 | 单 `sid` 每小时 `ask` ≤ 60 次；单 IP 每小时建仓 ≤ 5 次 |
| 隐私 | 只服务 public 仓；私仓 clone 必然失败，错误文案统一为"仓库不存在或非公开" |
| 内容安全 | 只解析文本，不执行任何仓库代码；不读 `.env`、密钥类文件名按现有黑名单跳过；不把仓库内容回传给别人 |
| 日志 | 只记 `sid` 哈希、IP 前两段、结果状态；不记问题全文超过 7 天 |

## 七、接口改动

- `POST /api/repo` `{url}` → `{repoId, status}`（异步，轮询或 SSE 推状态）
- `GET /api/repos` → 当前 `sid` 的仓库列表与状态、剩余天数、占用
- `DELETE /api/repo/:id` → 立即删除
- `POST /api/repo/:id/renew` → 续期（每天最多 1 次）
- `GET /api/ask?repo=<id>&q=...` → 现有逻辑，加仓库归属校验
- `GET /api/map?repo=<id>`

前端：首屏加"输入仓库地址"，卡片区列出"我的仓库"，每个显示 状态 / 大小 / 剩余天数 / 删除。

## 八、存储布局

```
/srv/codedigger/
  repos/<sha256(owner/repo)[:16]>/
    src/            # 浅克隆后删 .git 的工作区
    index.db        # SQLite + FTS5
    repomap.json
    meta.json       # owner/repo, sha, size, files, chunks, createdAt, lastAccess, sidHash
  registry.db       # sid ↔ repo 归属、状态、配额计数
```

## 九、失败与降级

- 克隆失败（404/私有/网络）→ 明确文案，不建空仓库占位；
- 索引超限 → 标 `too-large` 并删除，提示"这个仓库太大，暂不支持"；
- 模型超时（60 秒）→ 走"已校验片段直出"兜底，不返回空；
- 磁盘水位破线 → 全局只读模式：已有仓库能问，停止接新仓，页面顶部提示。

## 十、分期

- **P1（本次，1–2 天）**：`/api/repo` + 串行 worker + 配额 + TTL + GC timer + 仓库列表页；单机可上线。
- **P2**：GitHub OAuth、引用计数共享、SSE 进度。
- **P3**：多实例（若真有流量），把克隆/索引搬去独立机器。

## 十一、待拍板

1. 单仓上限 40MB / 3,000 文件够不够（够覆盖 95% 的中小开源项目）。
2. TTL 7 天 + 硬上限 30 天是否可接受。
3. 是否现在就接 GitHub OAuth，还是先纯匿名跑一段看真实使用。

## 上线实况（2026-12-05）

- 已切到多仓模式对外：`serve --data /home/ubuntu/apps/codedigger-data`，示例仓 `leongaooo/ai-graph` 置 featured。
- 拉取改为 tarball 优先（codeload）+ git 克隆兜底：服务器到 GitHub 常有 IP 段连不通（SYN 无响应），单走 git 会卡死。
- 预检前移到 `POST /api/repo`：仓库不存在 / 私有 / 超限当场回绝，不写 access 记录、不占配额。
- 单仓上限由 40MB 收紧到 **8MB**（实测带宽 15–130KB/s，8MB 已是可接受等待上限），文件上限 3000→4000；`CODEDIGGER_MAX_REPO_MB` 可临时放宽。
- nginx 限流拆成三级（页面 120r/m、加仓 3r/m、提问 10r/m），原来的 12r/m 会把前端轮询打进 429。
- GC 已挂 systemd timer（每天 04:10）。
- 示例仓不可被用户删除（DELETE 返回 403）；仓库条不再显示"剩余 null 天"。
- 检索侧补了 40 条中文概念桥接（重试/超时/请求/中间件/重定向…），任意仓库上的中文提问召回明显变好，评估集仍 14/14。

