#!/bin/sh
set -eu
cd "$(dirname "$0")"
# 仓库内直接使用源码，Trae 发布暂存区只包含 public/。
src=public
if [ -f ../app/index.html ] && [ -f ../app/prompts.js ]; then src=../app; fi
test -f "$src/prompts.js"
mkdir -p dist
cp server.js toolbox.js article.js feedback.js package.json run.sh dist/
rm -rf ./dist/public
cp -R "$src" dist/public
chmod 755 dist/run.sh
echo "build ok: dist/ (Node service + public/)"
