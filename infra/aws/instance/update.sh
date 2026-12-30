#!/usr/bin/env bash
# Runs ON the EC2 instance as root (via SSM Run Command from infra/aws/deploy.sh). Idempotent.
# Installs Node 22 (official arm64 tarball, SHA-256 checked) + Redis/Valkey (localhost only), pulls the backend release
# and public config from the private artifacts bucket, secrets from SSM, proves KMS signing, then (re)starts systemd.
#   usage: update.sh <artifacts-bucket>
set -euo pipefail
exec 9>/var/lock/myzcoin-update.lock; flock 9
ART=${1:?artifacts bucket}
export AWS_DEFAULT_REGION=ap-south-1 AWS_PAGER=""
APP=/opt/myzcoin ETC=/etc/myzcoin NODE=/opt/node
log() { echo "[update $(date -u +%H:%M:%S)] $*"; }
retry() { local n=0; until "$@"; do n=$((n+1)); [ $n -ge 10 ] && return 1; sleep 6; done; }

if ! swapon --show=NAME --noheadings | grep -q /swapfile; then
  log "swap 1G"
  [ -f /swapfile ] || { fallocate -l 1G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; }
  swapon /swapfile; grep -q '^/swapfile' /etc/fstab || echo '/swapfile swap swap defaults 0 0' >> /etc/fstab
fi

if ! "$NODE/bin/node" -v 2>/dev/null | grep -q '^v22\.'; then
  log "installing Node 22"
  SUMS=$(retry curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)
  LINE=$(echo "$SUMS" | grep -E ' node-v22\.[0-9.]+-linux-arm64\.tar\.xz$')
  FILE=${LINE##* }
  retry curl -fsSL -o "/tmp/$FILE" "https://nodejs.org/dist/latest-v22.x/$FILE"
  (cd /tmp && echo "$LINE" | sha256sum -c --quiet)
  rm -rf "$NODE.new"; mkdir -p "$NODE.new"; tar -xJf "/tmp/$FILE" -C "$NODE.new" --strip-components 1
  rm -rf "$NODE"; mv "$NODE.new" "$NODE"; rm -f "/tmp/$FILE"
fi
export PATH=$NODE/bin:$PATH

REDIS=""
for svc in valkey redis6 redis; do systemctl cat "$svc.service" >/dev/null 2>&1 && { REDIS=$svc; break; }; done
if [ -z "$REDIS" ]; then
  log "installing Redis"
  if retry dnf install -y -q valkey; then REDIS=valkey; else retry dnf install -y -q redis6; REDIS=redis6; fi
fi
CONF=$(ls /etc/$REDIS/$REDIS.conf /etc/$REDIS.conf 2>/dev/null | head -1 || true)
[ -n "$CONF" ] || { echo "no $REDIS config found" >&2; exit 1; }
if ! grep -q '^# myzcoin' "$CONF"; then
  # Short-lived challenges + rate-limit counters only: no persistence, bounded memory, loopback only.
  printf '\n# myzcoin\nbind 127.0.0.1 -::1\nprotected-mode yes\nport 6379\nsave ""\nappendonly no\nmaxmemory 64mb\nmaxmemory-policy volatile-ttl\n' >> "$CONF"
fi
systemctl enable -q "$REDIS"; systemctl restart "$REDIS"

id myzcoin >/dev/null 2>&1 || useradd --system --home-dir $APP --shell /sbin/nologin myzcoin
mkdir -p $APP/releases $ETC; chmod 700 $ETC

REL=$APP/releases/$(date -u +%Y%m%d-%H%M%S)
log "release $REL"
mkdir -p "$REL"
aws s3 cp --only-show-errors "s3://$ART/backend.tgz" /tmp/myzcoin-backend.tgz
tar -xzf /tmp/myzcoin-backend.tgz -C "$REL"; rm -f /tmp/myzcoin-backend.tgz
(cd "$REL" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error && npm cache clean --force >/dev/null 2>&1)
chown -R root:root "$REL"; chmod -R a+rX,go-w "$REL"

umask 077
aws s3 cp --only-show-errors "s3://$ART/backend-public.env" $ETC/backend.env.new
aws ssm get-parameters --with-decryption --names /myzcoin/HUMAN_ID_SALT /myzcoin/WORLD_ID_RP_SIGNING_KEY /myzcoin/ORIGIN_SECRET \
  --query 'Parameters[].[Name,Value]' --output text | while IFS=$'\t' read -r name value; do
  key=${name#/myzcoin/}; [ "$key" = ORIGIN_SECRET ] && key=ORIGIN_VERIFY_SECRET
  echo "$key=$value"
done >> $ETC/backend.env.new
for k in HUMAN_ID_SALT WORLD_ID_RP_SIGNING_KEY ORIGIN_VERIFY_SECRET; do
  grep -q "^$k=." $ETC/backend.env.new || { rm -f $ETC/backend.env.new; echo "SSM secret for $k missing" >&2; exit 1; }
done
mv $ETC/backend.env.new $ETC/backend.env
umask 022

log "KMS sign probe as the instance role"
(cd "$REL" && set -a && . $ETC/backend.env && set +a && runuser -u myzcoin -- "$NODE/bin/node" --import tsx scripts/kms-address.ts)

ln -sfn "$REL" $APP/current.new && mv -T $APP/current.new $APP/current
cat > /etc/systemd/system/myzcoin-backend.service <<EOF
[Unit]
Description=Myzcoin attestation backend
After=network-online.target $REDIS.service
Wants=network-online.target $REDIS.service

[Service]
User=myzcoin
WorkingDirectory=$APP/current
EnvironmentFile=$ETC/backend.env
ExecStart=$NODE/bin/node --import tsx src/server.ts
Restart=always
RestartSec=3
MemoryMax=600M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q myzcoin-backend
systemctl restart myzcoin-backend

SECRET=$(grep '^ORIGIN_VERIFY_SECRET=' $ETC/backend.env | cut -d= -f2-)
H=""
for _ in $(seq 1 30); do
  if H=$(curl -fsS --max-time 5 -H "x-origin-verify: $SECRET" http://127.0.0.1:8787/health 2>/dev/null); then break; fi
  sleep 2
done
unset SECRET
echo "$H" | grep -q '"ok":true' || { journalctl -u myzcoin-backend -n 30 --no-pager; echo "backend unhealthy" >&2; exit 1; }
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/health)" = 403 ] || { echo "origin secret not enforced" >&2; exit 1; }
log "healthy: $H"

ls -1dt $APP/releases/* | tail -n +4 | xargs -r rm -rf
