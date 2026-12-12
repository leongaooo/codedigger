#!/usr/bin/env bash
# 判定卡生成后同步到 Vercel 站（public 静态，不经过反代）。
# 用法：./scripts/sync-cards.sh [next-blog 路径]
set -euo pipefail

HOST="${CD_HOST:-ubuntu@154.8.178.202}"
KEY="${CD_KEY:-$HOME/.ssh/id_ed25519}"
REMOTE_CARDS="/home/ubuntu/apps/codedigger/web/cards"
LOCAL_WEB="$(cd "$(dirname "$0")/.." && pwd)/web"
BLOG="${1:-$HOME/GitHub/next-blog}"

SSH_OPTS=(-F /dev/null -o BatchMode=yes -i "$KEY")

echo "→ 从服务器拉取判定卡"
rsync -az -e "ssh ${SSH_OPTS[*]}" "$HOST:$REMOTE_CARDS/" "$LOCAL_WEB/cards/"

echo "→ 同步前端静态资源与卡片到 $BLOG/public/codedigger"
mkdir -p "$BLOG/public/codedigger"
rsync -az "$LOCAL_WEB/index.html" "$LOCAL_WEB/style.css" "$LOCAL_WEB/app.js" "$LOCAL_WEB/board.html" "$BLOG/public/codedigger/"
rsync -az "$LOCAL_WEB/assets" "$LOCAL_WEB/cards" "$BLOG/public/codedigger/"

echo "✓ 完成。提交并推送 next-blog 后 Vercel 会自动发布。"
