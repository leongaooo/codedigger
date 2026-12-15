#!/usr/bin/env python3
# 逐条验证 data.json 里的 route.keyPath 是否真的存在于对应仓库。
# 用 raw.githubusercontent.com 的 HEAD 请求，不消耗 GitHub API 额度。
# 用法：python3 tools/verify-keypaths.py   （仓库根目录执行）
# 输出：存在 / 不存在的清单，并写 /tmp/keypath_check.json
# 注意：仓库很大时 raw 可能超时（lodash 实测），超时是网络问题不是 404，
#       可用 `curl /repos/{repo}/contents/{dir}?ref=HEAD` 兜底确认。
import json, urllib.request, concurrent.futures, sys

d = json.load(open('web/cards/data.json'))
rows = [(r['repo'], r['route']['keyPath']) for r in d['repos'] if r.get('route',{}).get('keyPath')]

def check(item):
    repo, path = item
    url = f"https://raw.githubusercontent.com/{repo}/HEAD/{path}"
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent':'Mozilla/5.0'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return (repo, path, r.status)
    except urllib.error.HTTPError as e:
        return (repo, path, e.code)
    except Exception as e:
        return (repo, path, f'ERR {type(e).__name__}')

with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
    res = list(ex.map(check, rows))

ok = [r for r in res if r[2] == 200]
bad = [r for r in res if r[2] != 200]
print(f"总计 {len(res)}  存在 {len(ok)}  异常 {len(bad)}")
for repo, path, code in bad:
    print(f"  {code}  {repo}  ::  {path}")
json.dump([{'repo':a,'path':b,'code':c} for a,b,c in res], open('/tmp/keypath_check.json','w'), ensure_ascii=False, indent=1)
