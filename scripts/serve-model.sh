#!/bin/sh
# 本机启动 llama.cpp 模型服务（默认端口 8080，只监听 127.0.0.1）
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODEL="${CODEDIGGER_MODEL_PATH:-$ROOT/models/qwen2.5-0.5b-instruct-q4_k_m.gguf}"
SERVER="${LLAMA_SERVER:-/opt/homebrew/opt/llama.cpp/bin/llama-server}"
[ -f "$MODEL" ] || { echo "模型文件不存在：$MODEL"; exit 1; }
[ -x "$SERVER" ] || { echo "未找到 llama-server（macOS: brew install llama.cpp）"; exit 1; }
exec "$SERVER" -m "$MODEL" --host 127.0.0.1 --port "${PORT:-8080}" -c 8192 -np 1 --jinja
