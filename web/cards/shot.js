/* 判定卡的「存成图片」：不引任何依赖，画一张 1000×596 的卡，直接给下载。
   每张判定卡页面底部塞一段 <script id="cd-shot-data" type="application/json">，这里读它。 */
(function () {
  var node = document.getElementById('cd-shot-data');
  if (!node || !window.HTMLCanvasElement) return;

  var d;
  try { d = JSON.parse(node.textContent); } catch (e) { return; }
  if (!d || !d.repo) return;

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'cd-shot-btn';
  btn.textContent = '存成图片';
  btn.style.cssText = [
    'position:fixed', 'right:22px', 'bottom:22px', 'z-index:60',
    'font:600 13.5px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
    'padding:11px 16px', 'border-radius:99px', 'cursor:pointer',
    'color:#3ddc97', 'background:#0e1316', 'border:1px solid rgba(61,220,151,.45)',
    'box-shadow:0 6px 24px rgba(0,0,0,.45)'
  ].join(';');
  btn.onmouseenter = function () { btn.style.borderColor = 'rgba(61,220,151,.85)'; };
  btn.onmouseleave = function () { btn.style.borderColor = 'rgba(61,220,151,.45)'; };
  document.body.appendChild(btn);

  function nf(n) { return Number(n).toLocaleString('en-US'); }
  function mins(m) {
    if (!Number.isFinite(m) || m <= 0) return '不到 1 分钟';
    if (m < 60) return Math.max(3, Math.round(m / 5) * 5) + ' 分钟';
    var h = m / 60;
    var shown = h >= 10 ? Math.round(h) : Math.round(h * 10) / 10;
    return String(shown).replace(/\.0$/, '') + ' 小时';
  }

  function draw() {
    var W = 1000, H = 596, PAD = 68;
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var c = cv.getContext('2d');
    var F = '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif';
    var M = 'ui-monospace,SFMono-Regular,Menlo,monospace';

    c.fillStyle = '#070a0c'; c.fillRect(0, 0, W, H);
    var rg = c.createRadialGradient(W * 0.8, -120, 0, W * 0.8, -120, 900);
    rg.addColorStop(0, 'rgba(61,220,151,.15)'); rg.addColorStop(1, 'rgba(61,220,151,0)');
    c.fillStyle = rg; c.fillRect(0, 0, W, H);
    var lg = c.createLinearGradient(0, 0, W, 0);
    lg.addColorStop(0, 'rgba(61,220,151,0)'); lg.addColorStop(0.45, '#3ddc97');
    lg.addColorStop(0.75, '#6fd3ff'); lg.addColorStop(1, 'rgba(111,211,255,0)');
    c.fillStyle = lg; c.fillRect(0, 0, W, 3);

    c.fillStyle = '#3ddc97';
    c.beginPath(); c.arc(PAD + 5, 60, 5, 0, 6.2832); c.fill();
    c.fillStyle = '#e7eef1'; c.font = '600 21px ' + F;
    c.fillText('码探 CodeDigger', PAD + 20, 67);
    c.fillStyle = '#65777e'; c.font = '13px ' + M;
    c.textAlign = 'right'; c.fillText('判定卡 · 2026-12-13 实测', W - PAD, 67); c.textAlign = 'left';

    c.fillStyle = '#65777e'; c.font = '14px ' + M;
    c.fillText('REPO CARD', PAD, 138);

    c.fillStyle = '#e7eef1'; c.font = '700 52px ' + F;
    var nm = String(d.repo);
    while (c.measureText(nm).width > W - PAD * 2 && nm.length > 6) nm = nm.slice(0, -1);
    c.fillText(nm, PAD, 196);

    if (d.movedTo && String(d.movedTo).toLowerCase() !== String(d.repo).toLowerCase()) {
      c.fillStyle = '#f5b453'; c.font = '15px ' + F;
      c.fillText('已迁移到 ' + d.movedTo + ' · 2026-12-20 核对', PAD, 224);
    }

    c.fillStyle = '#93a6ad'; c.font = '27px ' + F;
    c.fillText('主体 ', PAD, 262);
    var w1 = c.measureText('主体 ').width;
    c.fillStyle = '#e7eef1'; c.font = '700 27px ' + F;
    c.fillText(nf(d.coreLines || 0) + ' 行', PAD + w1, 262);
    var w2 = w1 + c.measureText(nf(d.coreLines || 0) + ' 行').width;
    c.fillStyle = '#93a6ad'; c.font = '27px ' + F;
    c.fillText('，一个人读通约 ', PAD + w2, 262);
    var w3 = w2 + c.measureText('，一个人读通约 ').width;
    c.fillStyle = '#3ddc97'; c.font = '700 27px ' + F;
    c.fillText(mins(d.coreMinutes), PAD + w3, 262);

    var bx = PAD, by = 316, bw = W - PAD * 2, bh = 150;
    c.fillStyle = '#0e1316';
    c.beginPath();
    if (c.roundRect) c.roundRect(bx, by, bw, bh, 14); else c.rect(bx, by, bw, bh);
    c.fill(); c.strokeStyle = '#2b3740'; c.lineWidth = 1; c.stroke();

    var cols = [
      { k: '主体行数', v: nf(d.coreLines || 0), s: '只算代码，不含测试与文档' },
      { k: '全仓文件', v: nf(d.files || 0), s: 'GitHub 树接口条目' },
      { k: '先读这个', v: String(d.keyPath || '见判定卡'), s: '路径可直接打开', mono: true }
    ];
    var cw = bw / 3;
    cols.forEach(function (col, i) {
      var x = bx + cw * i + 26;
      if (i) {
        c.strokeStyle = '#202a2f';
        c.beginPath(); c.moveTo(bx + cw * i, by + 26); c.lineTo(bx + cw * i, by + bh - 26); c.stroke();
      }
      c.fillStyle = '#6b7d84'; c.font = '13px ' + M;
      c.fillText(col.k, x, by + 44);
      if (col.mono) {
        c.fillStyle = '#e7eef1'; c.font = '600 19px ' + M;
        var segs = String(col.v).split('/');
        var t = String(col.v);
        while (c.measureText(t).width > cw - 52 && segs.length > 2) {
          segs.shift(); t = '…/' + segs.join('/');
        }
        if (c.measureText(t).width > cw - 52) {
          var base = segs[segs.length - 1];
          var dot = base.lastIndexOf('.');
          var ext = dot > 0 ? base.slice(dot) : '';
          var stem = dot > 0 ? base.slice(0, dot) : base;
          t = '…' + stem + ext;
          while (c.measureText(t).width > cw - 52 && stem.length > 3) {
            stem = stem.slice(0, -1);
            t = '…' + stem + '…' + ext;
          }
        }
        c.fillText(t, x, by + 82);
      } else {
        c.fillStyle = '#e7eef1'; c.font = '700 34px ' + F;
        c.fillText(col.v, x, by + 88);
      }
      c.fillStyle = '#6b7d84'; c.font = '12px ' + F;
      c.fillText(col.s, x, by + 118);
    });

    c.fillStyle = '#93a6ad'; c.font = '17px ' + F;
    c.fillText('按每分钟 40 行精读。同一把尺量了 78 个热门仓库，star 数只能解释约 12% 的差异。', PAD, 502);

    c.fillStyle = '#3ddc97'; c.font = '600 16px ' + M;
    c.fillText('codedigger.leongao.me/cards/' + String(d.slug || ''), PAD, 548);

    return cv;
  }

  btn.addEventListener('click', function () {
    var t0 = btn.textContent;
    btn.textContent = '正在出图…';
    setTimeout(function () {
      try {
        var cv = draw();
        cv.toBlob(function (blob) {
          if (!blob) { btn.textContent = t0; return; }
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = String(d.repo).replace('/', '-') + '-card.png';
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
          btn.textContent = '已保存';
          setTimeout(function () { btn.textContent = t0; }, 1600);
        }, 'image/png');
      } catch (e) {
        btn.textContent = '出图失败';
        setTimeout(function () { btn.textContent = t0; }, 2000);
      }
    }, 30);
  });
})();