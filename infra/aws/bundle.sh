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
mkdir -p "$B/backend" "$B/web" "$B/instance"
cp "$ROOT/infra/aws/"{deploy.sh,set-rp-key.sh,teardown-fargate.sh} "$B/"
cp "$ROOT/infra/aws/instance/update.sh" "$B/instance/"
cp -R "$ROOT/backend/"{package.json,package-lock.json,tsconfig.json,src,scripts} "$B/backend/"
cp -R "$ROOT/frontend/dist/." "$B/web/"
if [ "${INCLUDE_SECRETS:-0}" = 1 ]; then cp "$ROOT/backend/.env" "$B/backend.env"; chmod 600 "$B/backend.env"; fi
COPYFILE_DISABLE=1 tar --no-xattrs -C "$TMP" -czf "$OUT" myzcoin-deploy
chmod 600 "$OUT"
echo "$OUT ($(du -h "$OUT" | cut -f1))"
