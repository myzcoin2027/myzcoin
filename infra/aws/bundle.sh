#!/usr/bin/env bash
# Builds ~/Downloads/myzcoin-deploy.tgz for infra/aws/deploy.sh (upload it to AWS CloudShell, then:
#   tar xzf myzcoin-deploy.tgz && bash myzcoin-deploy/deploy.sh 2>&1 | tee deploy.log).
# INCLUDE_SECRETS=1 adds backend/.env as backend.env (first run only; deploy.sh moves it to SSM and deletes it).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${OUT:-$HOME/Downloads/myzcoin-deploy.tgz}
TMP=$(mktemp -d); B=$TMP/myzcoin-deploy
trap 'rm -rf "$TMP"' EXIT
(cd "$ROOT/frontend" && VITE_NETWORK=arbitrumOne VITE_BACKEND_URL=/ npm run build --silent >/dev/null)
mkdir -p "$B/backend" "$B/web"
cp "$ROOT/infra/aws/deploy.sh" "$B/"
cp -R "$ROOT/backend/"{Dockerfile,.dockerignore,package.json,package-lock.json,tsconfig.json,src,scripts} "$B/backend/"
cp -R "$ROOT/frontend/dist/." "$B/web/"
if [ "${INCLUDE_SECRETS:-0}" = 1 ]; then cp "$ROOT/backend/.env" "$B/backend.env"; chmod 600 "$B/backend.env"; fi
tar -C "$TMP" -czf "$OUT" myzcoin-deploy
chmod 600 "$OUT"
echo "$OUT ($(du -h "$OUT" | cut -f1))"
