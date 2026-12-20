#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把掘金上自己发的文章抓成本地 html 正文，用于在 codedigger.leongao.me 上自存。

用法：
  python3 scripts/import-juejin.py fetch   # 抓正文到 /tmp/arts/<no>.html
  python3 scripts/import-juejin.py build   # 生成 web/writing/<slug>.html 并改写索引链接
说明：掘金页面是服务端渲染的，curl 带普通 UA 就能拿到 .markdown-body，不需要登录。
"""
import io
import json
import os
import re
import subprocess
from urllib.parse import unquote
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web')
TMP = '/tmp/arts'
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/120.0 Safari/537.36')
SITE = 'https://codedigger.leongao.me'

ALLOWED = {'p', 'h2', 'h3', 'h4', 'blockquote', 'pre', 'code', 'strong', 'em', 'b', 'i',
           'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'br', 'hr', 'a'}


def load_meta():
    """元信息来自 scripts/juejin-articles.json（从写作索引里抽过一次，落盘保存）。
    不再从 index.html 解析：索引链接在 2026-12-20 已换成本地页，掘金 URL 只留在 manifest 里。"""
    path = os.path.join(ROOT, 'scripts', 'juejin-articles.json')
    arts = json.load(io.open(path, encoding='utf-8'))
    return sorted(arts, key=lambda d: -d['no'])


def slug_of(art):
    return art.get('slug') or ('juejin-%s' % art['url'].rsplit('/', 1)[-1])


def fetch():
    os.makedirs(TMP, exist_ok=True)
    for art in load_meta():
        path = os.path.join(TMP, '%d.html' % art['no'])
        if os.path.exists(path):
            continue
        subprocess.run(['curl', '-s', '-m', '25', '-A', UA, art['url'], '-o', '/tmp/_jj.html'], check=True)
        raw = io.open('/tmp/_jj.html', encoding='utf-8', errors='replace').read()
        start = raw.find('class="article-viewer markdown-body')
        end = raw.find('</article>', start) if start >= 0 else -1
        body = raw[start:end] if start >= 0 and end > start else ''
        body = body[body.find('>') + 1:] if body else ''
        io.open(path, 'w', encoding='utf-8').write(body)
        print(art['no'], len(body), art['title'][:24])


TAG_RE = re.compile(r'<\s*(/?)([a-zA-Z0-9]+)([^>]*)>')


def clean(html):
    html = re.sub(r'<(script|style|svg|iframe)[^>]*>.*?</\1>', '', html, flags=re.S)
    html = re.sub(r'<!--.*?-->', '', html, flags=re.S)
    out = []
    pos = 0
    for m in TAG_RE.finditer(html):
        out.append(html[pos:m.start()])
        pos = m.end()
        close, name, attrs = m.group(1), m.group(2).lower(), m.group(3)
        if name not in ALLOWED:
            continue
        if close:
            out.append('</%s>' % name)
            continue
        keep = ''
        if name == 'img':
            src = re.search(r'src="([^"]+)"', attrs)
            alt = re.search(r'alt="([^"]*)"', attrs)
            if not src:
                continue
            keep = ' src="%s"' % src.group(1)
            if alt:
                keep = keep + ' alt="%s"' % alt.group(1)
            keep += ' loading="lazy"'
        elif name == 'a':
            href = re.search(r'href="([^"]+)"', attrs)
            if not href:
                continue
            u = unquote(href.group(1))
            m2 = re.search(r'link\.juejin\.cn\?target=([^&]+)', u)
            if m2:
                u = unquote(m2.group(1))
            u = u.split('?')[0]
            keep = ' href="%s"' % u
        out.append('<%s%s>' % (name, keep))
    out.append(html[pos:])
    s = ''.join(out)
    s = re.sub(r'<(p|li|h2|h3|h4|td|th|blockquote)>\s*</\1>', '', s)
    s = re.sub(r'<(p|h2|h3|h4)[^>]*>\s*(<br\s*/?>)?\s*</\1>', '', s)
    s = re.sub(r'\n{3,}', '\n\n', s)
    return s.strip()


def localize_images(html, slug):
    """把正文里的图下到 web/writing/img/，src 换成相对路径。掘金的图带签名有效期，不搬会烂。"""
    imgdir = os.path.join(WEB, 'writing', 'img')
    os.makedirs(imgdir, exist_ok=True)
    n = [0]

    def repl(m):
        tag = m.group(0)
        src = re.search(r'src="([^"]+)"', tag)
        if not src:
            return tag
        url = src.group(1).replace('&#x26;', '&')
        n[0] += 1
        name = '%s-%d%s' % (slug, n[0], '.webp' if '.webp' in url else '.png')
        path = os.path.join(imgdir, name)
        if not os.path.exists(path):
            subprocess.run(['curl', '-s', '-m', '30', '-A', UA, url, '-o', path], check=False)
        if not os.path.exists(path) or os.path.getsize(path) < 500:
            return tag
        return '<img src="img/%s" alt="%s" loading="lazy">' % (
            name, (re.search(r'alt="([^"]*)"', tag) or [None, ''])[1] if re.search(r'alt="([^"]*)"', tag) else '')

    return re.sub(r'<img[^>]*>', repl, html)


def build():
    tpl = io.open(os.path.join(WEB, 'writing', 'no-timeout-hang.html'), encoding='utf-8').read()
    # 拆模板：head 段、body 外壳、结尾
    head_start = tpl.index('<title>')
    body_mark = tpl.index('<body>')
    nav_start = tpl.index('<div class="nav">')
    nav_end = tpl.index('</div>', nav_start) + 6
    css = tpl[tpl.index('<style>'):tpl.index('</style>')]
    css += ('.foot{margin-top:52px;padding-top:18px;border-top:1px solid var(--line);'
            'font-size:13.5px;color:var(--faint)}\n'
            'hr.sep{border:0;border-top:1px solid var(--line);margin:0 0 30px}\n'
            'img{max-width:100%;height:auto;border-radius:8px;margin:16px 0}\n'
            '</style>')
    head_head = tpl[:head_start]
    nav = tpl[nav_start:nav_end]
    tail = tpl[tpl.index('</div>\n</body>') if '</div>\n</body>' in tpl else len(tpl) - 400:]
    mapping = {}
    for art in load_meta():
        src = os.path.join(TMP, '%d.html' % art['no'])
        if not os.path.exists(src):
            print('缺正文', art['no'])
            continue
        slug = slug_of(art) + '.html'
        body = clean(io.open(src, encoding='utf-8').read())
        body = localize_images(body, slug_of(art))
        # 正文开头如果是一级/二级标题且和标题重复，删掉（掘金正文常自带一个标题）
        m0 = re.match(r'\s*<h[12]>(.*?)</h[12]>\s*', body, re.S)
        if m0:
            t0 = re.sub(r'<[^>]+>', '', m0.group(1)).strip()
            if t0 and (t0[:8] == art['title'][:8] or art['title'][:8] in t0):
                body = body[m0.end():]
        url = '%s/writing/%s' % (SITE, slug)
        desc = art['hook']
        if len(desc) > 118:
            cut = max(desc.rfind('。', 0, 118), desc.rfind('；', 0, 118))
            desc = desc[:cut + 1] if cut > 40 else desc[:118]
        head = (head_head +
                '<title>%s · 码探</title>\n' % art['title'] +
                '<meta name="description" content="%s">\n' % desc.replace('"', '&quot;') +
                '<meta property="og:type" content="article">\n'
                '<meta property="og:site_name" content="码探 CodeDigger">\n'
                '<meta property="og:title" content="%s">\n' % art['title'].replace('"', '&quot;') +
                '<meta property="og:description" content="%s">\n' % desc.replace('"', '&quot;') +
                '<meta property="og:url" content="%s">\n' % url +
                '<meta property="og:image" content="%s/og.png">\n' % SITE +
                '<link rel="canonical" href="%s">\n' % url +
                '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Crect width=\'24\' height=\'24\' rx=\'6\' fill=\'%230c1713\'/%3E%3Ccircle cx=\'12\' cy=\'12\' r=\'5\' fill=\'%233ddc97\'/%3E%3C/svg%3E">\n' +
                css + '\n</head>\n')
        meta = '<div class="meta">%s · %s</div>\n' % (art['date'], art['tag'])
        h1 = '<h1>%s</h1>\n' % art['title']
        lede = '<p class="lede">%s</p>\n' % art['hook']
        foot = ('<div class="foot">\n'
                '<p>这篇最早发在掘金（<a href="%s" rel="nofollow">原链接</a>）。这里是同一篇的自存版本，'
                '站里所有数字都能在 <a href="../dataset/">数据集页</a> 或 <a href="../cards/">判定卡</a> 里对上。</p>\n'
                '</div>\n' % art['url'])
        page = (head + '<body>\n<div class="wrap">\n' + nav + '\n' + meta + h1 + lede +
                '<hr class="sep">\n' + body + '\n' + foot + '</div>\n'
                '<script>(function(){try{var t=new Date(Date.now()+28800000).toISOString().slice(0,10);fetch("https://abacus.jasoncameron.dev/hit/codedigger-gaolimin/pv-"+t,{mode:"cors"}).catch(function(){})}catch(e){}})()</script>\n'
                '</body>\n</html>\n')
        io.open(os.path.join(WEB, 'writing', slug), 'w', encoding='utf-8').write(page)
        mapping[art['url']] = slug
        print('写', slug, len(page))
    io.open('/tmp/art_map.json', 'w', encoding='utf-8').write(json.dumps(mapping, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    {'fetch': fetch, 'build': build}[sys.argv[1]]()