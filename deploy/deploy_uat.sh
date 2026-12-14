#!/usr/bin/env bash
###############################################################################
# deploy_uat.sh — SocialHub 部署到境内服务器（43.139.173.157）
#
# 用法:  bash deploy/deploy_uat.sh [--build-only]
#
# 步骤:
#   1. 本地构建前端（npm run build）
#   2. rsync 仓库到服务器 ~/socialhub/
#   3. 服务器上 docker compose build + up -d（首次）或重启（更新）
#   4. 健康检查 /api/health
#
# 注意: 不碰 HK 生产，不碰 quanterm 任何服务。
###############################################################################
set -euo pipefail
export TERM="${TERM:-xterm}"

HOST="ubuntu@43.139.173.157"
KEY="$HOME/.ssh/quanterm_key.pem"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_ONLY=0
[[ "${1:-}" == "--build-only" ]] && BUILD_ONLY=1

echo "==> [1/4] 本地构建前端"
NODE_BIN="$(command -v node || echo "$HOME/.workbuddy/binaries/node/versions/22.12.0/bin")"
PATH="$NODE_BIN:$HOME/.workbuddy/binaries/node/versions/22.12.0/bin:$PATH" bash -c "cd '$ROOT/frontend' && npm install --legacy-peer-deps && npm run build"

if [[ "$BUILD_ONLY" == "1" ]]; then
  echo "==> --build-only: 构建完成，跳过部署"
  exit 0
fi

echo "==> [2/4] 同步代码到 $HOST:~/socialhub/"
rsync -az --delete \
  --exclude '.git' --exclude 'node_modules' --exclude '.venv' \
  --exclude '*.db' --exclude '.env' --exclude 'data/' --exclude 'media/' --exclude 'backend/media/' \
  -e "ssh -i $KEY" \
  "$ROOT/" "$HOST:~/socialhub/"

echo "==> [3/4] 服务器构建并启动容器"
ssh -i "$KEY" "$HOST" bash -s <<'REMOTE'
set -euo pipefail
cd ~/socialhub/deploy
if [[ ! -f .env ]]; then
  # 首次部署：生成随机访问令牌并提示
  TOKEN="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
  cat > .env <<EOT
SOCIAL_AUTH_TOKEN=$TOKEN
DATABASE_URL=sqlite:////srv/data/socialhub.db
EOT
  mkdir -p ../data
  chmod 600 .env
  echo "[deploy] 首次部署，已生成访问令牌：$TOKEN"
fi
docker compose up -d --build
sleep 2
curl -fsS http://127.0.0.1:8800/api/health && echo " <- health OK"
REMOTE

ssh -i "$KEY" "$HOST" 'mkdir -p ~/socialhub/data/media'

echo "==> [4/4] 完成。访问 https://43.139.173.157/social/"
