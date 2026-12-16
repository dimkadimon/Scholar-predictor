#!/usr/bin/env bash
# Deploy the Scholar predictor to a fresh Ubuntu VM over SSH.
# Usage: ./deploy.sh user@host [port]
set -euo pipefail

TARGET="${1:?usage: ./deploy.sh user@host [port]}"
PORT="${2:-8765}"
KEY="$HOME/.ssh/scholar_deploy"
SRC="$(cd "$(dirname "$0")" && pwd)"

echo "==> Deploying to $TARGET (port $PORT)"

ssh -i "$KEY" -o StrictHostKeyChecking=no -o ConnectTimeout=10 "$TARGET" 'bash -s' <<EOF
set -e
sudo apt-get update -qq >/dev/null 2>&1 || true
sudo apt-get install -y -qq python3 >/dev/null 2>&1 || true
mkdir -p ~/scholar-predictor
EOF

scp -i "$KEY" -o StrictHostKeyChecking=no -q \
  "$SRC/server.py" "$SRC/index.html" "$SRC/style.css" "$SRC/app.js" \
  "$SRC/model.js" "$SRC/charts.js" "$SRC/parser.js" "$SRC/demo.js" \
  "$TARGET:scholar-predictor/"

ssh -i "$KEY" -o StrictHostKeyChecking=no "$TARGET" bash -s <<EOF
set -e
mkdir -p ~/scholar-predictor/fixtures
EOF
scp -i "$KEY" -o StrictHostKeyChecking=no -q "$SRC/fixtures/sample_profile.html" "$TARGET:scholar-predictor/fixtures/"

ssh -i "$KEY" -o StrictHostKeyChecking=no "$TARGET" bash -s <<EOF
set -e
cd ~/scholar-predictor
# restart via systemd if present, else nohup
if systemctl list-unit-files 2>/dev/null | grep -q '^scholar.service'; then
  sudo systemctl restart scholar
else
  pkill -f 'python3 server.py' 2>/dev/null || true
  PORT=$PORT nohup python3 server.py > server.log 2>&1 &
  sleep 1
fi
echo "--- local preflight:"
curl -s "http://localhost:$PORT/api/health" || true
echo
curl -s "http://localhost:$PORT/api/profile?user=JicwHgAAAAAJ&hl=en" | head -c 400 || true
echo
EOF

echo "==> Done. Public URL: http://$(echo "$TARGET" | sed 's/.*@//'):$PORT/"
