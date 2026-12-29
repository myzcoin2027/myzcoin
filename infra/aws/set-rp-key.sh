#!/usr/bin/env bash
# Stores the World ID RP signer private key in SSM (hidden prompt, never echoed) and (re)starts the backend.
# Run in AWS CloudShell (ap-south-1) after infra/aws/deploy.sh:  bash set-rp-key.sh
set -euo pipefail
export AWS_DEFAULT_REGION=ap-south-1 AWS_PAGER=""
# shellcheck disable=SC1090
source ~/myzcoin-state.env
read -rsp "World ID RP signer PRIVATE key (64 hex, optional 0x; input hidden): " K; echo
K=${K#0x}
[[ $K =~ ^[0-9a-fA-F]{64}$ ]] || { unset K; echo "Not a 32-byte hex private key (an address is only 40 hex)."; exit 1; }
aws ssm put-parameter --name /myzcoin/WORLD_ID_RP_SIGNING_KEY --type SecureString --overwrite --value "0x$K" >/dev/null
unset K
echo "Stored in SSM. Restarting backend..."
aws ecs update-service --cluster myzcoin --service myzcoin-backend --desired-count 1 --force-new-deployment >/dev/null
aws ecs wait services-stable --cluster myzcoin --services myzcoin-backend
for _ in $(seq 1 30); do
  H=$(curl -fsS --max-time 10 "https://$CF_DOMAIN/health" 2>/dev/null || true)
  echo "$H" | jq -e '.ok == true' >/dev/null 2>&1 && break
  sleep 10
done
echo "$H" | jq -e '.ok == true and .attestationSigner == "0xD67327932587eC5261627EaC1fc962f6cb2D22b5"' >/dev/null \
  || { echo "Backend not healthy; see: aws logs tail /ecs/myzcoin-backend --since 10m"; exit 1; }
echo "$H" | jq -c .
echo "OK: https://$CF_DOMAIN/"
