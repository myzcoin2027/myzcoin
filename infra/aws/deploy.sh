#!/usr/bin/env bash
# Myzcoin production hosting on AWS (run in AWS CloudShell, region ap-south-1). Idempotent: safe to re-run.
#
#   https://<cloudfront>/          -> S3 (private, Origin Access Control)                 : web app (frontend/dist)
#   https://<cloudfront>/auth/*    -> EC2 t4g.micro :8787 (CloudFront-only SG + secret header) : attestation backend
#   https://<cloudfront>/health    -> same as /auth/*
#
# The instance runs the backend under systemd plus Redis/Valkey on 127.0.0.1 (no persistence: short-lived
# challenges and rate-limit counters only). Its instance profile uses role myzcoin-attestation-backend, the only
# principal the KMS key policy allows to Sign. Secrets live in SSM Parameter Store (SecureString); no SSH, no keys:
# management is via SSM Run Command / Session Manager.
#
# Bundle layout (built by infra/aws/bundle.sh): deploy.sh, instance/update.sh, backend/, web/,
# backend.env (first run only; secrets are moved to SSM and the file is deleted).
set -euo pipefail

REGION=ap-south-1
export AWS_DEFAULT_REGION=$REGION AWS_PAGER=""
NAME=myzcoin
HERE=$(cd "$(dirname "$0")" && pwd)
STATE=~/myzcoin-state.env
PUBLIC_ENV=~/myzcoin-backend-public.env
CF_COMMENT="Myzcoin web + attestation API"
EXPECTED_SIGNER=0xD67327932587eC5261627EaC1fc962f6cb2D22b5
ROLE=myzcoin-attestation-backend
INSTANCE_TYPE=t4g.micro

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }
die() { echo "[deploy] ERROR: $*" >&2; exit 1; }
touch "$STATE" "$PUBLIC_ENV"; chmod 600 "$STATE" "$PUBLIC_ENV"
# shellcheck disable=SC1090
source "$STATE"
save() { grep -v "^$1=" "$STATE" > "$STATE.tmp" || true; echo "$1=$2" >> "$STATE.tmp"; mv "$STATE.tmp" "$STATE"; printf -v "$1" '%s' "$2"; }
for bin in aws jq curl openssl tar; do command -v $bin >/dev/null || die "missing $bin"; done

ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
SSM_PREFIX=/$NAME
aws iam get-role --role-name $ROLE >/dev/null || die "role $ROLE not found"

# ---------- 1. Secrets -> SSM, public config -> $PUBLIC_ENV ----------
ENVF=$HERE/backend.env
envval() { grep -E "^$1=" "$ENVF" | head -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+|[[:space:]]+$//g'; }
if [ -f "$ENVF" ]; then
  log "storing secrets in SSM ($SSM_PREFIX/*) and public config in $PUBLIC_ENV"
  for k in HUMAN_ID_SALT; do
    v=$(envval $k); [ -n "$v" ] || die "$k is empty in backend.env"
    aws ssm put-parameter --name "$SSM_PREFIX/$k" --type SecureString --value "$v" --overwrite >/dev/null
    unset v
  done
  : > "$PUBLIC_ENV"
  for k in CHAIN_ID PROTOCOL_CONTRACT KMS_KEY_ID IDENTITY_PROVIDER VITAL_CHECK CHALLENGE_TTL_SECONDS PROOF_TTL_SECONDS RATE_LIMIT_PER_MINUTE; do
    v=$(envval $k); [ -n "$v" ] && echo "$k=$v" >> "$PUBLIC_ENV"
  done
  rm -f "$ENVF"
fi
grep -q "^PROTOCOL_CONTRACT=0x" "$PUBLIC_ENV" || die "no backend config: include backend.env in the bundle on the first run"
# World ID was removed: drop its settings and bind each activation to the wallet.
sed -i '/^WORLD_ID_/d; /^IDENTITY_PROVIDER=/d' "$PUBLIC_ENV"
echo "IDENTITY_PROVIDER=wallet" >> "$PUBLIC_ENV"
[ -n "${ORIGIN_SECRET:-}" ] || save ORIGIN_SECRET "$(openssl rand -hex 24)"
aws ssm put-parameter --name "$SSM_PREFIX/ORIGIN_SECRET" --type SecureString --value "$ORIGIN_SECRET" --overwrite >/dev/null
for k in HUMAN_ID_SALT; do
  aws ssm get-parameter --name "$SSM_PREFIX/$k" --query Parameter.Name --output text >/dev/null || die "SSM $SSM_PREFIX/$k missing"
done

# ---------- 2. Private artifacts bucket (backend release + public config; never served) ----------
ART=$NAME-artifacts-$ACCOUNT-$REGION
if ! aws s3api head-bucket --bucket $ART >/dev/null 2>&1; then
  log "creating bucket $ART"
  aws s3api create-bucket --bucket $ART --create-bucket-configuration LocationConstraint=$REGION >/dev/null
  aws s3api put-public-access-block --bucket $ART --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
fi
save ART "$ART"

# ---------- 3. IAM: instance profile on the KMS-authorised role ----------
TRUST=$(aws iam get-role --role-name $ROLE --query Role.AssumeRolePolicyDocument --output json)
if ! echo "$TRUST" | jq -e '[.Statement[].Principal.Service] | flatten | index("ec2.amazonaws.com")' >/dev/null; then
  log "allowing EC2 to assume $ROLE"
  SERVICES=$(echo "$TRUST" | jq -c '[.Statement[].Principal.Service // empty] | flatten | . + ["ec2.amazonaws.com"] | unique')
  aws iam update-assume-role-policy --role-name $ROLE --policy-document \
    "$(jq -nc --argjson s "$SERVICES" '{Version:"2012-10-17",Statement:[{Effect:"Allow",Principal:{Service:$s},Action:"sts:AssumeRole"}]}')"
fi
aws iam attach-role-policy --role-name $ROLE --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam put-role-policy --role-name $ROLE --policy-name myzcoin-ec2-runtime --policy-document "$(jq -nc \
  --arg art "arn:aws:s3:::$ART/*" --arg ssm "arn:aws:ssm:$REGION:$ACCOUNT:parameter$SSM_PREFIX/*" '{Version:"2012-10-17",Statement:[
    {Effect:"Allow",Action:"s3:GetObject",Resource:$art},
    {Effect:"Allow",Action:["ssm:GetParameter","ssm:GetParameters"],Resource:$ssm}]}')"
if ! aws iam get-instance-profile --instance-profile-name $NAME-backend >/dev/null 2>&1; then
  log "creating instance profile $NAME-backend"
  aws iam create-instance-profile --instance-profile-name $NAME-backend >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name $NAME-backend --role-name $ROLE
  sleep 15
fi

# ---------- 4. Network: security group (CloudFront origin-facing only) + Elastic IP ----------
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
[ "$VPC" != None ] || die "no default VPC"
SUBNETS=$(aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC Name=default-for-az,Values=true \
  --query 'sort_by(Subnets,&AvailabilityZone)[].SubnetId' --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$NAME-ec2 Name=vpc-id,Values=$VPC --query 'SecurityGroups[0].GroupId' --output text)
if [ "$SG" = None ]; then
  SG=$(aws ec2 create-security-group --group-name $NAME-ec2 --description "Myzcoin backend EC2 - CloudFront origin-facing only" \
    --vpc-id $VPC --query GroupId --output text)
  CF_PL=$(aws ec2 describe-managed-prefix-lists --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
    --query 'PrefixLists[0].PrefixListId' --output text)
  aws ec2 authorize-security-group-ingress --group-id $SG --ip-permissions \
    "IpProtocol=tcp,FromPort=8787,ToPort=8787,PrefixListIds=[{PrefixListId=$CF_PL,Description=CloudFront}]" >/dev/null
fi

EIP_ALLOC=$(aws ec2 describe-addresses --filters Name=tag:Name,Values=$NAME-backend --query 'Addresses[0].AllocationId' --output text)
if [ "$EIP_ALLOC" = None ]; then
  EIP_ALLOC=$(aws ec2 allocate-address --domain vpc \
    --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$NAME-backend}]" --query AllocationId --output text)
fi

# ---------- 5. Instance (Amazon Linux 2023 arm64, IMDSv2 only, encrypted gp3, standard CPU credits) ----------
INSTANCE=$(aws ec2 describe-instances --filters Name=tag:Name,Values=$NAME-backend \
  Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[0].InstanceId | [0]' --output text)
if [ "$INSTANCE" = None ]; then
  AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
  log "launching $INSTANCE_TYPE ($AMI)"
  INSTANCE=None
  for SUBNET in $SUBNETS; do  # t4g capacity varies per AZ: try each default subnet
    INSTANCE=$(aws ec2 run-instances --image-id $AMI --instance-type $INSTANCE_TYPE --subnet-id $SUBNET --security-group-ids $SG \
      --iam-instance-profile Name=$NAME-backend --associate-public-ip-address \
      --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1,HttpEndpoint=enabled \
      --credit-specification CpuCredits=standard --disable-api-termination \
      --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=8,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' \
      --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME-backend}]" "ResourceType=volume,Tags=[{Key=Name,Value=$NAME-backend}]" \
      --query 'Instances[0].InstanceId' --output text 2>/tmp/myzcoin-run.err) && break
    grep -q InsufficientInstanceCapacity /tmp/myzcoin-run.err || { cat /tmp/myzcoin-run.err >&2; die "run-instances failed"; }
    log "no $INSTANCE_TYPE capacity in $SUBNET, trying next AZ"; INSTANCE=None
  done
  rm -f /tmp/myzcoin-run.err
  [ "$INSTANCE" != None ] || die "no $INSTANCE_TYPE capacity in any AZ"
fi
save INSTANCE_ID "$INSTANCE"
[ "$(aws ec2 describe-instances --instance-ids $INSTANCE --query 'Reservations[0].Instances[0].State.Name' --output text)" != stopped ] \
  || aws ec2 start-instances --instance-ids $INSTANCE >/dev/null
aws ec2 wait instance-running --instance-ids $INSTANCE
aws ec2 associate-address --allocation-id $EIP_ALLOC --instance-id $INSTANCE --allow-reassociation >/dev/null
EIP=$(aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query 'Addresses[0].PublicIp' --output text)
for _ in $(seq 1 20); do
  API_DNS=$(aws ec2 describe-instances --instance-ids $INSTANCE --query 'Reservations[0].Instances[0].PublicDnsName' --output text)
  [[ $API_DNS == ec2-${EIP//./-}.* ]] && break; sleep 3
done
[[ $API_DNS == ec2-${EIP//./-}.* ]] || die "instance public DNS ($API_DNS) does not match Elastic IP $EIP"
save EIP "$EIP"; save API_DNS "$API_DNS"
log "instance $INSTANCE  $EIP  $API_DNS"

# ---------- 6. Release -> artifacts bucket, then update.sh on the instance via SSM ----------
{ cat "$PUBLIC_ENV"; echo "NODE_ENV=production"; echo "PORT=8787"; echo "AWS_REGION=$REGION"
  echo "REDIS_URL=redis://127.0.0.1:6379"; echo "TRUST_PROXY=1"
  echo "CORS_ORIGINS=https://${CF_DOMAIN:-$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='$CF_COMMENT'].DomainName | [0]" --output text)}"
} | awk -F= '!seen[$1]++' > /tmp/myzcoin-public.env
grep -q '^CORS_ORIGINS=https://d' /tmp/myzcoin-public.env || die "CloudFront domain unknown (first-ever run: create the distribution first)"
tar -C "$HERE/backend" -czf /tmp/myzcoin-backend.tgz package.json package-lock.json tsconfig.json src scripts
aws s3 cp --only-show-errors /tmp/myzcoin-backend.tgz s3://$ART/backend.tgz
aws s3 cp --only-show-errors /tmp/myzcoin-public.env s3://$ART/backend-public.env
aws s3 cp --only-show-errors "$HERE/instance/update.sh" s3://$ART/update.sh
rm -f /tmp/myzcoin-backend.tgz /tmp/myzcoin-public.env

log "waiting for SSM agent"
for _ in $(seq 1 60); do
  [ "$(aws ssm describe-instance-information --filters Key=InstanceIds,Values=$INSTANCE --query 'InstanceInformationList[0].PingStatus' --output text)" = Online ] && break
  sleep 10
done
run_on_instance() {  # $1 = shell command; prints output, fails on non-zero exit
  local cid status
  cid=$(aws ssm send-command --instance-ids $INSTANCE --document-name AWS-RunShellScript --timeout-seconds 600 \
    --parameters "$(jq -nc --arg c "$1" '{commands:[$c],executionTimeout:["1800"]}')" --query Command.CommandId --output text)
  for _ in $(seq 1 180); do
    status=$(aws ssm get-command-invocation --command-id $cid --instance-id $INSTANCE --query Status --output text 2>/dev/null || echo Pending)
    case $status in Pending|InProgress|Delayed) sleep 10;; *) break;; esac
  done
  aws ssm get-command-invocation --command-id $cid --instance-id $INSTANCE --query '[StandardOutputContent,StandardErrorContent]' --output text
  [ "$status" = Success ]
}
log "running update.sh on the instance (first run installs Node + Redis: ~3 min)"
run_on_instance "aws s3 cp --only-show-errors s3://$ART/update.sh /usr/local/sbin/myzcoin-update && chmod 700 /usr/local/sbin/myzcoin-update && /usr/local/sbin/myzcoin-update $ART" \
  || die "update.sh failed on $INSTANCE"
aws ssm delete-parameter --name "$SSM_PREFIX/WORLD_ID_RP_SIGNING_KEY" >/dev/null 2>&1 || true

# ---------- 7. Web bucket + CloudFront (API origin -> instance :8787) ----------
BUCKET=$NAME-web-$ACCOUNT-$REGION
if ! aws s3api head-bucket --bucket $BUCKET >/dev/null 2>&1; then
  log "creating bucket $BUCKET"
  aws s3api create-bucket --bucket $BUCKET --create-bucket-configuration LocationConstraint=$REGION >/dev/null
  aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
fi

OAC=$(aws cloudfront list-origin-access-controls --query "OriginAccessControlList.Items[?Name=='myzcoin-web'].Id | [0]" --output text)
if [ "$OAC" = None ] || [ -z "$OAC" ]; then
  OAC=$(aws cloudfront create-origin-access-control --origin-access-control-config \
    Name=myzcoin-web,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3 --query OriginAccessControl.Id --output text)
fi

api_origin() {
  jq -n --arg dns "$API_DNS" --arg secret "$ORIGIN_SECRET" '{Id:"api", DomainName:$dns, OriginPath:"",
    CustomOriginConfig:{HTTPPort:8787, HTTPSPort:443, OriginProtocolPolicy:"http-only", OriginReadTimeout:30, OriginKeepaliveTimeout:5,
                        OriginSslProtocols:{Quantity:1, Items:["TLSv1.2"]}},
    CustomHeaders:{Quantity:1, Items:[{HeaderName:"X-Origin-Verify", HeaderValue:$secret}]}}'
}
CF_ID=$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='$CF_COMMENT'].Id | [0]" --output text)
if [ "$CF_ID" = None ] || [ -z "$CF_ID" ]; then
  log "creating CloudFront distribution"
  CACHING_OPTIMIZED=658327ea-f89d-4fab-a63d-7e88639e58f6
  CACHING_DISABLED=4135ea2d-6df8-44a3-9df3-4b5a84be39ad
  ALL_VIEWER_EXCEPT_HOST=b689b0a8-53d0-40ab-baf2-68738e2966ac
  SECURITY_HEADERS=67f7725c-6f97-4210-82d7-5512b31e9d03
  api_behavior() {
    jq -n --arg p "$1" --arg c $CACHING_DISABLED --arg o $ALL_VIEWER_EXCEPT_HOST --arg h $SECURITY_HEADERS '{
      PathPattern:$p, TargetOriginId:"api", ViewerProtocolPolicy:"https-only", Compress:true,
      CachePolicyId:$c, OriginRequestPolicyId:$o, ResponseHeadersPolicyId:$h,
      AllowedMethods:{Quantity:7,Items:["GET","HEAD","OPTIONS","PUT","POST","PATCH","DELETE"],
                      CachedMethods:{Quantity:2,Items:["GET","HEAD"]}}}'
  }
  jq -n --arg ref "$NAME-$(date +%s)" --arg comment "$CF_COMMENT" \
    --arg s3 "$BUCKET.s3.$REGION.amazonaws.com" --arg oac "$OAC" --argjson api "$(api_origin)" \
    --arg co $CACHING_OPTIMIZED --arg h $SECURITY_HEADERS \
    --argjson auth "$(api_behavior '/auth/*')" --argjson health "$(api_behavior '/health')" '{
    CallerReference:$ref, Comment:$comment, Enabled:true, DefaultRootObject:"index.html",
    HttpVersion:"http2and3", IsIPV6Enabled:true, PriceClass:"PriceClass_All",
    ViewerCertificate:{CloudFrontDefaultCertificate:true},
    Origins:{Quantity:2, Items:[
      {Id:"web", DomainName:$s3, OriginAccessControlId:$oac, S3OriginConfig:{OriginAccessIdentity:""}}, $api]},
    DefaultCacheBehavior:{TargetOriginId:"web", ViewerProtocolPolicy:"redirect-to-https", Compress:true,
      CachePolicyId:$co, ResponseHeadersPolicyId:$h,
      AllowedMethods:{Quantity:2, Items:["GET","HEAD"], CachedMethods:{Quantity:2, Items:["GET","HEAD"]}}},
    CacheBehaviors:{Quantity:2, Items:[$auth, $health]}}' > /tmp/myzcoin-cf.json
  CF_ID=$(aws cloudfront create-distribution --distribution-config file:///tmp/myzcoin-cf.json --query Distribution.Id --output text)
  rm -f /tmp/myzcoin-cf.json
else
  aws cloudfront get-distribution-config --id $CF_ID > /tmp/myzcoin-cfg.json
  ETAG=$(jq -r .ETag /tmp/myzcoin-cfg.json)
  CUR=$(jq -c '.DistributionConfig.Origins.Items[] | select(.Id=="api") | [.DomainName, .CustomOriginConfig.HTTPPort, .CustomHeaders.Items[0].HeaderValue]' /tmp/myzcoin-cfg.json)
  if [ "$CUR" != "$(jq -nc --arg d "$API_DNS" --arg s "$ORIGIN_SECRET" '[$d,8787,$s]')" ]; then
    log "pointing CloudFront API origin at $API_DNS:8787 (was $(echo "$CUR" | jq -r '.[0]'))"
    jq --argjson api "$(api_origin)" '.DistributionConfig | .Origins.Items |= map(if .Id=="api" then (. * $api) else . end)' \
      /tmp/myzcoin-cfg.json > /tmp/myzcoin-cf.json
    aws cloudfront update-distribution --id $CF_ID --if-match "$ETAG" --distribution-config file:///tmp/myzcoin-cf.json >/dev/null
    rm -f /tmp/myzcoin-cf.json
  fi
  rm -f /tmp/myzcoin-cfg.json
fi
CF_DOMAIN=$(aws cloudfront get-distribution --id $CF_ID --query Distribution.DomainName --output text)
save CF_ID "$CF_ID"; save CF_DOMAIN "$CF_DOMAIN"

aws s3api put-bucket-policy --bucket $BUCKET --policy "$(jq -n --arg b $BUCKET --arg arn arn:aws:cloudfront::$ACCOUNT:distribution/$CF_ID '{
  Version:"2012-10-17", Statement:[{Sid:"CloudFrontOAC", Effect:"Allow", Principal:{Service:"cloudfront.amazonaws.com"},
  Action:"s3:GetObject", Resource:("arn:aws:s3:::"+$b+"/*"), Condition:{StringEquals:{"AWS:SourceArn":$arn}}}]}')"

if [ -d "$HERE/web" ]; then
  log "uploading web app"
  aws s3 sync "$HERE/web" s3://$BUCKET/ --delete --only-show-errors --exclude index.html --exclude 'assets/*' --cache-control "public,max-age=300"
  aws s3 sync "$HERE/web/assets" s3://$BUCKET/assets/ --delete --only-show-errors --cache-control "public,max-age=31536000,immutable"
  aws s3 cp "$HERE/web/index.html" s3://$BUCKET/index.html --only-show-errors --cache-control "no-cache" --content-type "text/html; charset=utf-8"
  aws cloudfront create-invalidation --distribution-id $CF_ID --paths "/" "/index.html" >/dev/null
fi

log "waiting for CloudFront deployment ($CF_DOMAIN)"
aws cloudfront wait distribution-deployed --id $CF_ID
H=""
for _ in $(seq 1 30); do
  H=$(curl -fsS --max-time 10 "https://$CF_DOMAIN/health" 2>/dev/null || true)
  if echo "$H" | jq -e '.ok == true' >/dev/null 2>&1; then break; fi
  sleep 10
done
echo "$H" | jq -e '.ok == true' >/dev/null 2>&1 || die "health not reachable via CloudFront"
echo "$H" | jq -c .
[ "$(echo "$H" | jq -r .attestationSigner)" = "$EXPECTED_SIGNER" ] || die "attestation signer mismatch"
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$CF_DOMAIN/")" = 200 ] || die "web app not served"
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://$EIP:8787/health" || true)" != 200 ] || die "instance reachable without CloudFront"
log "DONE  web: https://$CF_DOMAIN/   api: https://$CF_DOMAIN/auth/*   instance: $INSTANCE ($EIP)"
