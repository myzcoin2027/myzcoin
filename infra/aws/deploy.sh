#!/usr/bin/env bash
# Myzcoin production hosting on AWS (run in AWS CloudShell, region ap-south-1). Idempotent: safe to re-run.
#
#   https://<cloudfront>/          -> S3 (private, Origin Access Control)   : web app (frontend/dist)
#   https://<cloudfront>/auth/*    -> ALB :80 (CloudFront-only + secret header) -> ECS Fargate backend :8787
#   https://<cloudfront>/health    -> same as /auth/*
#
# The backend task runs the attestation service plus a Redis sidecar (127.0.0.1:6379, no persistence: it only
# holds short-lived challenges and rate-limit counters). Task role myzcoin-attestation-backend is the only
# principal the KMS key policy allows to Sign. Secrets live in SSM Parameter Store (SecureString).
#
# Bundle layout (built by infra/aws/bundle.sh): deploy.sh, backend/ (docker context), web/ (vite dist),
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

log() { echo "[deploy $(date -u +%H:%M:%S)] $*"; }
die() { echo "[deploy] ERROR: $*" >&2; exit 1; }
touch "$STATE" "$PUBLIC_ENV"; chmod 600 "$STATE" "$PUBLIC_ENV"
# shellcheck disable=SC1090
source "$STATE"
save() { grep -v "^$1=" "$STATE" > "$STATE.tmp" || true; echo "$1=$2" >> "$STATE.tmp"; mv "$STATE.tmp" "$STATE"; printf -v "$1" '%s' "$2"; }
for bin in aws docker jq curl openssl; do command -v $bin >/dev/null || die "missing $bin"; done

ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REG=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com
SSM_PREFIX=/$NAME
TASK_ROLE_ARN=arn:aws:iam::$ACCOUNT:role/myzcoin-attestation-backend
EXEC_ROLE=myzcoin-ecs-execution
aws iam get-role --role-name myzcoin-attestation-backend >/dev/null || die "task role myzcoin-attestation-backend not found"

# ---------- 1. Secrets -> SSM, public config -> $PUBLIC_ENV ----------
ENVF=$HERE/backend.env
envval() { grep -E "^$1=" "$ENVF" | head -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+|[[:space:]]+$//g'; }
if [ -f "$ENVF" ]; then
  log "storing secrets in SSM ($SSM_PREFIX/*) and public config in $PUBLIC_ENV"
  for k in HUMAN_ID_SALT WORLD_ID_RP_SIGNING_KEY; do
    v=$(envval $k); [ -n "$v" ] || die "$k is empty in backend.env"
    aws ssm put-parameter --name "$SSM_PREFIX/$k" --type SecureString --value "$v" --overwrite >/dev/null
    unset v
  done
  : > "$PUBLIC_ENV"
  for k in CHAIN_ID PROTOCOL_CONTRACT KMS_KEY_ID WORLD_ID_APP_ID WORLD_ID_RP_ID WORLD_ID_ACTION WORLD_ID_ENVIRONMENT \
           IDENTITY_PROVIDER VITAL_CHECK CHALLENGE_TTL_SECONDS PROOF_TTL_SECONDS RATE_LIMIT_PER_MINUTE; do
    v=$(envval $k); [ -n "$v" ] && echo "$k=$v" >> "$PUBLIC_ENV"
  done
  rm -f "$ENVF"
fi
grep -q "^PROTOCOL_CONTRACT=0x" "$PUBLIC_ENV" || die "no backend config: include backend.env in the bundle on the first run"
for k in HUMAN_ID_SALT WORLD_ID_RP_SIGNING_KEY; do
  aws ssm get-parameter --name "$SSM_PREFIX/$k" --query Parameter.Name --output text >/dev/null || die "SSM $SSM_PREFIX/$k missing"
done

# ---------- 2. IAM execution role (pull image, write logs, read SSM) ----------
aws iam create-service-linked-role --aws-service-name ecs.amazonaws.com >/dev/null 2>&1 || true
if ! aws iam get-role --role-name $EXEC_ROLE >/dev/null 2>&1; then
  log "creating $EXEC_ROLE"
  aws iam create-role --role-name $EXEC_ROLE --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  sleep 10
fi
aws iam attach-role-policy --role-name $EXEC_ROLE --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
aws iam put-role-policy --role-name $EXEC_ROLE --policy-name myzcoin-read-ssm --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameters\",\"Resource\":\"arn:aws:ssm:$REGION:$ACCOUNT:parameter$SSM_PREFIX/*\"}]}"
EXEC_ROLE_ARN=arn:aws:iam::$ACCOUNT:role/$EXEC_ROLE

# ---------- 3. Image -> ECR ----------
REPO=myzcoin-backend
aws ecr describe-repositories --repository-names $REPO >/dev/null 2>&1 || \
  aws ecr create-repository --repository-name $REPO --image-tag-mutability IMMUTABLE \
    --image-scanning-configuration scanOnPush=true >/dev/null
aws ecr get-login-password | docker login --username AWS --password-stdin "$REG" >/dev/null
TAG=$(date -u +%Y%m%d-%H%M%S)
IMAGE=$REG/$REPO:$TAG
log "building $IMAGE"
docker build -q -t "$IMAGE" "$HERE/backend" >/dev/null
docker push -q "$IMAGE" >/dev/null
docker image prune -af >/dev/null 2>&1 || true
save IMAGE "$IMAGE"

aws logs create-log-group --log-group-name /ecs/$REPO >/dev/null 2>&1 || true
aws logs put-retention-policy --log-group-name /ecs/$REPO --retention-in-days 30

# ---------- 4. Network: default VPC, security groups, ALB ----------
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
[ "$VPC" != None ] || die "no default VPC"
SUBNETS=$(aws ec2 describe-subnets --filters Name=vpc-id,Values=$VPC Name=default-for-az,Values=true --query 'Subnets[].SubnetId' --output text)
SUBNETS_CSV=$(echo $SUBNETS | tr ' ' ',')
sg_id() { aws ec2 describe-security-groups --filters Name=group-name,Values=$1 Name=vpc-id,Values=$VPC --query 'SecurityGroups[0].GroupId' --output text; }
ALB_SG=$(sg_id myzcoin-alb)
if [ "$ALB_SG" = None ]; then
  ALB_SG=$(aws ec2 create-security-group --group-name myzcoin-alb --description "Myzcoin ALB - CloudFront origin-facing only" --vpc-id $VPC --query GroupId --output text)
  CF_PL=$(aws ec2 describe-managed-prefix-lists --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing --query 'PrefixLists[0].PrefixListId' --output text)
  aws ec2 authorize-security-group-ingress --group-id $ALB_SG --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,PrefixListIds=[{PrefixListId=$CF_PL}]" >/dev/null
fi
TASK_SG=$(sg_id myzcoin-backend)
if [ "$TASK_SG" = None ]; then
  TASK_SG=$(aws ec2 create-security-group --group-name myzcoin-backend --description "Myzcoin backend tasks - ALB only" --vpc-id $VPC --query GroupId --output text)
  aws ec2 authorize-security-group-ingress --group-id $TASK_SG --ip-permissions "IpProtocol=tcp,FromPort=8787,ToPort=8787,UserIdGroupPairs=[{GroupId=$ALB_SG}]" >/dev/null
fi

ALB_ARN=$(aws elbv2 describe-load-balancers --names myzcoin-alb --query 'LoadBalancers[0].LoadBalancerArn' --output text 2>/dev/null || echo None)
if [ "$ALB_ARN" = None ]; then
  log "creating ALB"
  # shellcheck disable=SC2086
  ALB_ARN=$(aws elbv2 create-load-balancer --name myzcoin-alb --type application --scheme internet-facing \
    --subnets $SUBNETS --security-groups $ALB_SG --query 'LoadBalancers[0].LoadBalancerArn' --output text)
  aws elbv2 modify-load-balancer-attributes --load-balancer-arn $ALB_ARN \
    --attributes Key=routing.http.drop_invalid_header_fields.enabled,Value=true >/dev/null
fi
ALB_DNS=$(aws elbv2 describe-load-balancers --load-balancer-arns $ALB_ARN --query 'LoadBalancers[0].DNSName' --output text)

TG_ARN=$(aws elbv2 describe-target-groups --names myzcoin-backend --query 'TargetGroups[0].TargetGroupArn' --output text 2>/dev/null || echo None)
if [ "$TG_ARN" = None ]; then
  TG_ARN=$(aws elbv2 create-target-group --name myzcoin-backend --protocol HTTP --port 8787 --vpc-id $VPC --target-type ip \
    --health-check-path /health --health-check-interval-seconds 15 --healthy-threshold-count 2 --matcher HttpCode=200 \
    --query 'TargetGroups[0].TargetGroupArn' --output text)
  aws elbv2 modify-target-group-attributes --target-group-arn $TG_ARN --attributes Key=deregistration_delay.timeout_seconds,Value=15 >/dev/null
fi

[ -n "${ORIGIN_SECRET:-}" ] || save ORIGIN_SECRET "$(openssl rand -hex 24)"
LISTENER=$(aws elbv2 describe-listeners --load-balancer-arn $ALB_ARN --query 'Listeners[?Port==`80`].ListenerArn | [0]' --output text)
if [ "$LISTENER" = None ]; then
  LISTENER=$(aws elbv2 create-listener --load-balancer-arn $ALB_ARN --protocol HTTP --port 80 \
    --default-actions 'Type=fixed-response,FixedResponseConfig={StatusCode=403,ContentType=text/plain,MessageBody=forbidden}' \
    --query 'Listeners[0].ListenerArn' --output text)
fi
if [ "$(aws elbv2 describe-rules --listener-arn $LISTENER --query 'length(Rules[?!IsDefault])' --output text)" = 0 ]; then
  aws elbv2 create-rule --listener-arn $LISTENER --priority 10 \
    --conditions "[{\"Field\":\"http-header\",\"HttpHeaderConfig\":{\"HttpHeaderName\":\"X-Origin-Verify\",\"Values\":[\"$ORIGIN_SECRET\"]}}]" \
    --actions Type=forward,TargetGroupArn=$TG_ARN >/dev/null
fi

# ---------- 5. Web bucket + CloudFront ----------
BUCKET=$NAME-web-$ACCOUNT-$REGION
if ! aws s3api head-bucket --bucket $BUCKET 2>/dev/null; then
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
    --arg s3 "$BUCKET.s3.$REGION.amazonaws.com" --arg oac "$OAC" --arg alb "$ALB_DNS" --arg secret "$ORIGIN_SECRET" \
    --arg co $CACHING_OPTIMIZED --arg h $SECURITY_HEADERS \
    --argjson auth "$(api_behavior '/auth/*')" --argjson health "$(api_behavior '/health')" '{
    CallerReference:$ref, Comment:$comment, Enabled:true, DefaultRootObject:"index.html",
    HttpVersion:"http2and3", IsIPV6Enabled:true, PriceClass:"PriceClass_All",
    ViewerCertificate:{CloudFrontDefaultCertificate:true},
    Origins:{Quantity:2, Items:[
      {Id:"web", DomainName:$s3, OriginAccessControlId:$oac, S3OriginConfig:{OriginAccessIdentity:""}},
      {Id:"api", DomainName:$alb,
       CustomOriginConfig:{HTTPPort:80, HTTPSPort:443, OriginProtocolPolicy:"http-only", OriginReadTimeout:30,
                           OriginSslProtocols:{Quantity:1, Items:["TLSv1.2"]}},
       CustomHeaders:{Quantity:1, Items:[{HeaderName:"X-Origin-Verify", HeaderValue:$secret}]}}]},
    DefaultCacheBehavior:{TargetOriginId:"web", ViewerProtocolPolicy:"redirect-to-https", Compress:true,
      CachePolicyId:$co, ResponseHeadersPolicyId:$h,
      AllowedMethods:{Quantity:2, Items:["GET","HEAD"], CachedMethods:{Quantity:2, Items:["GET","HEAD"]}}},
    CacheBehaviors:{Quantity:2, Items:[$auth, $health]}}' > /tmp/myzcoin-cf.json
  CF_ID=$(aws cloudfront create-distribution --distribution-config file:///tmp/myzcoin-cf.json --query Distribution.Id --output text)
  rm -f /tmp/myzcoin-cf.json
fi
CF_DOMAIN=$(aws cloudfront get-distribution --id $CF_ID --query Distribution.DomainName --output text)
save CF_ID "$CF_ID"; save CF_DOMAIN "$CF_DOMAIN"

aws s3api put-bucket-policy --bucket $BUCKET --policy "$(jq -n --arg b $BUCKET --arg arn arn:aws:cloudfront::$ACCOUNT:distribution/$CF_ID '{
  Version:"2012-10-17", Statement:[{Sid:"CloudFrontOAC", Effect:"Allow", Principal:{Service:"cloudfront.amazonaws.com"},
  Action:"s3:GetObject", Resource:("arn:aws:s3:::"+$b+"/*"), Condition:{StringEquals:{"AWS:SourceArn":$arn}}}]}')"

log "uploading web app"
aws s3 sync "$HERE/web" s3://$BUCKET/ --delete --only-show-errors --exclude index.html --exclude 'assets/*' --cache-control "public,max-age=300"
aws s3 sync "$HERE/web/assets" s3://$BUCKET/assets/ --delete --only-show-errors --cache-control "public,max-age=31536000,immutable"
aws s3 cp "$HERE/web/index.html" s3://$BUCKET/index.html --only-show-errors --cache-control "no-cache" --content-type "text/html; charset=utf-8"
aws cloudfront create-invalidation --distribution-id $CF_ID --paths "/" "/index.html" >/dev/null

# ---------- 6. ECS task definition + service ----------
aws ecs create-cluster --cluster-name $NAME >/dev/null
LOGCFG() { jq -n --arg g /ecs/$REPO --arg r $REGION --arg p "$1" '{logDriver:"awslogs",options:{"awslogs-group":$g,"awslogs-region":$r,"awslogs-stream-prefix":$p}}'; }
ENV_JSON=$( { cat "$PUBLIC_ENV"; echo "PORT=8787"; echo "AWS_REGION=$REGION"; echo "REDIS_URL=redis://127.0.0.1:6379";
              echo "CORS_ORIGINS=https://$CF_DOMAIN"; echo "TRUST_PROXY=2"; } |
            jq -R 'select(length>0) | capture("^(?<name>[A-Z0-9_]+)=(?<value>.*)$")' | jq -s 'unique_by(.name)')
SECRETS_JSON=$(jq -n --arg p "arn:aws:ssm:$REGION:$ACCOUNT:parameter$SSM_PREFIX" \
  '[{name:"HUMAN_ID_SALT",valueFrom:($p+"/HUMAN_ID_SALT")},{name:"WORLD_ID_RP_SIGNING_KEY",valueFrom:($p+"/WORLD_ID_RP_SIGNING_KEY")}]')
jq -n --arg exec $EXEC_ROLE_ARN --arg task $TASK_ROLE_ARN --arg image "$IMAGE" \
  --argjson env "$ENV_JSON" --argjson secrets "$SECRETS_JSON" --argjson logb "$(LOGCFG backend)" --argjson logr "$(LOGCFG redis)" '{
  family:"myzcoin-backend", networkMode:"awsvpc", requiresCompatibilities:["FARGATE"], cpu:"256", memory:"512",
  runtimePlatform:{cpuArchitecture:"X86_64", operatingSystemFamily:"LINUX"},
  executionRoleArn:$exec, taskRoleArn:$task,
  containerDefinitions:[
    {name:"redis", image:"public.ecr.aws/docker/library/redis:7-alpine", essential:true,
     command:["redis-server","--save","","--appendonly","no","--bind","127.0.0.1","--maxmemory","64mb","--maxmemory-policy","volatile-ttl"],
     healthCheck:{command:["CMD","redis-cli","ping"], interval:10, timeout:3, retries:3, startPeriod:5},
     logConfiguration:$logr},
    {name:"backend", image:$image, essential:true, portMappings:[{containerPort:8787, protocol:"tcp"}],
     dependsOn:[{containerName:"redis", condition:"HEALTHY"}],
     environment:$env, secrets:$secrets,
     healthCheck:{command:["CMD-SHELL","wget -qO- http://127.0.0.1:8787/health >/dev/null || exit 1"], interval:30, timeout:5, retries:3, startPeriod:30},
     logConfiguration:$logb}]}' > /tmp/myzcoin-td.json
TD_ARN=$(aws ecs register-task-definition --cli-input-json file:///tmp/myzcoin-td.json --query taskDefinition.taskDefinitionArn --output text)
rm -f /tmp/myzcoin-td.json
log "task definition $TD_ARN"

NETCFG="awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$TASK_SG],assignPublicIp=ENABLED}"

# ---------- 7. Real KMS Sign probe as the task role (before any traffic is served) ----------
log "KMS sign probe (one-off task as myzcoin-attestation-backend)"
PROBE=$(aws ecs run-task --cluster $NAME --task-definition $TD_ARN --launch-type FARGATE --network-configuration "$NETCFG" \
  --overrides '{"containerOverrides":[{"name":"backend","command":["node","--import","tsx","scripts/kms-address.ts"]}]}' \
  --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster $NAME --tasks $PROBE
PROBE_EXIT=$(aws ecs describe-tasks --cluster $NAME --tasks $PROBE --query "tasks[0].containers[?name=='backend'].exitCode | [0]" --output text)
aws logs get-log-events --log-group-name /ecs/$REPO --log-stream-name "backend/backend/${PROBE##*/}" --query 'events[].message' --output text | tail -5 || true
[ "$PROBE_EXIT" = 0 ] || die "KMS sign probe failed (exit $PROBE_EXIT)"

if [ "$(aws ecs describe-services --cluster $NAME --services myzcoin-backend --query 'length(services[?status==`ACTIVE`])' --output text)" = 1 ]; then
  aws ecs update-service --cluster $NAME --service myzcoin-backend --task-definition $TD_ARN --force-new-deployment >/dev/null
else
  aws ecs create-service --cluster $NAME --service-name myzcoin-backend --task-definition $TD_ARN --desired-count 1 \
    --launch-type FARGATE --network-configuration "$NETCFG" \
    --load-balancers targetGroupArn=$TG_ARN,containerName=backend,containerPort=8787 --health-check-grace-period-seconds 60 \
    --deployment-configuration 'deploymentCircuitBreaker={enable=true,rollback=true},maximumPercent=200,minimumHealthyPercent=100' >/dev/null
fi
log "waiting for service to become stable"
aws ecs wait services-stable --cluster $NAME --services myzcoin-backend

log "waiting for CloudFront ($CF_DOMAIN)"
H=""
for _ in $(seq 1 60); do
  H=$(curl -fsS --max-time 10 "https://$CF_DOMAIN/health" 2>/dev/null || true)
  if echo "$H" | jq -e '.ok == true' >/dev/null 2>&1; then break; fi
  sleep 20
done
echo "$H" | jq -e '.ok == true' >/dev/null 2>&1 || die "health not reachable via CloudFront"
echo "$H" | jq -c .
[ "$(echo "$H" | jq -r .attestationSigner)" = "$EXPECTED_SIGNER" ] || die "attestation signer mismatch"
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$CF_DOMAIN/")" = 200 ] || die "web app not served"
[ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://$ALB_DNS/health" || true)" != 200 ] || die "ALB reachable without CloudFront"
log "DONE  web: https://$CF_DOMAIN/   api: https://$CF_DOMAIN/auth/*   image: $IMAGE"
