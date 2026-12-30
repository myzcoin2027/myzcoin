#!/usr/bin/env bash
# Stores the World ID RP signer private key in SSM (hidden prompt, never echoed) and (re)starts the backend.
# Run in AWS CloudShell (ap-south-1) after infra/aws/deploy.sh (EC2):  bash set-rp-key.sh
set -euo pipefail
export AWS_DEFAULT_REGION=ap-south-1 AWS_PAGER=""
# shellcheck disable=SC1090
source ~/myzcoin-state.env
read -rsp "World ID RP signer PRIVATE key (64 hex, optional 0x; input hidden): " K; echo
K=${K#0x}
[[ $K =~ ^[0-9a-fA-F]{64}$ ]] || { unset K; echo "Not a 32-byte hex private key (an address is only 40 hex)."; exit 1; }
aws ssm put-parameter --name /myzcoin/WORLD_ID_RP_SIGNING_KEY --type SecureString --overwrite --value "0x$K" >/dev/null
unset K
echo "Stored in SSM. Reloading backend on $INSTANCE_ID..."
CID=$(aws ssm send-command --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript \
  --parameters "{\"commands\":[\"/usr/local/sbin/myzcoin-update $ART\"]}" --query Command.CommandId --output text)
for _ in $(seq 1 60); do
  S=$(aws ssm get-command-invocation --command-id "$CID" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || echo Pending)
  case $S in Pending|InProgress|Delayed) sleep 5;; *) break;; esac
done
[ "$S" = Success ] || { aws ssm get-command-invocation --command-id "$CID" --instance-id "$INSTANCE_ID" --query StandardErrorContent --output text; exit 1; }
for _ in $(seq 1 30); do
  H=$(curl -fsS --max-time 10 "https://$CF_DOMAIN/health" 2>/dev/null || true)
  echo "$H" | jq -e '.ok == true' >/dev/null 2>&1 && break
  sleep 10
done
echo "$H" | jq -e '.ok == true and .attestationSigner == "0xD67327932587eC5261627EaC1fc962f6cb2D22b5"' >/dev/null \
  || { echo "Backend not healthy; see: aws ssm start-session --target $INSTANCE_ID  then  journalctl -u myzcoin-backend -n 50"; exit 1; }
echo "$H" | jq -c .
echo "OK: https://$CF_DOMAIN/"
