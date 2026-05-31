#!/bin/bash
# Deploy xiaoai-tts-bridge to a remote host over SSH.
#
# Usage:
#   ./deploy.sh user@host [remote_dir]
# Example:
#   ./deploy.sh root@192.168.0.107
#   DEPLOY_HOST=root@192.168.0.107 ./deploy.sh

set -e

HOST="${1:-${DEPLOY_HOST:-}}"
REMOTE_DIR="${2:-${DEPLOY_REMOTE_DIR:-/opt/xiaoai-tts-bridge}}"

if [ -z "$HOST" ]; then
    echo "Usage: $0 user@host [remote_dir]"
    echo "   or: DEPLOY_HOST=user@host $0"
    exit 1
fi

echo "==> Syncing project to $HOST:$REMOTE_DIR ..."
ssh "$HOST" "mkdir -p $REMOTE_DIR"
rsync -avz --exclude='.git' --exclude='__pycache__' --exclude='.env' \
    --exclude='node_modules' --exclude='web/node_modules' \
    ./ "$HOST:$REMOTE_DIR/"

echo "==> Ensuring .env exists on remote..."
ssh "$HOST" "test -f $REMOTE_DIR/.env || cp $REMOTE_DIR/.env.example $REMOTE_DIR/.env"

echo "==> Building and starting Docker container..."
ssh "$HOST" "cd $REMOTE_DIR && docker compose up -d --build"

echo "==> Checking container health..."
ssh "$HOST" "docker ps --filter name=xiaoai-tts-bridge --format '{{.Status}}'"

echo ""
echo "Done! Open the WebUI at http://<host-lan-ip>:8766 to finish setup:"
echo "  - enter Xiaomi account (or passToken), pick your speaker, set the LAN IP"
echo "Or configure via CLI:"
echo "  ssh $HOST 'docker exec xiaoai-tts-bridge python -m xiaoai_bridge.setup'"
