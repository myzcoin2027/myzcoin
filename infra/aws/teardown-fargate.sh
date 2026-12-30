#!/usr/bin/env bash
# One-off: removes the old ALB + ECS Fargate backend after infra/aws/deploy.sh moved the API to EC2.
# Refuses to run unless CloudFront's API origin already points at the EC2 instance and /health is OK through it.
# Run in AWS CloudShell (ap-south-1):  bash myzcoin-deploy/teardown-fargate.sh
set -euo pipefail
export AWS_DEFAULT_REGION=ap-south-1 AWS_PAGER=""
# shellcheck disable=SC1090
source ~/myzcoin-state.env
log() { echo "[teardown $(date -u +%H:%M:%S)] $*"; }

ORIGIN=$(aws cloudfront get-distribution-config --id "$CF_ID" --query "DistributionConfig.Origins.Items[?Id=='api'].DomainName | [0]" --output text)
[[ $ORIGIN == ec2-*.compute.amazonaws.com ]] || { echo "CloudFront API origin is $ORIGIN, not EC2; aborting"; exit 1; }
curl -fsS --max-time 10 "https://$CF_DOMAIN/health" | jq -e '.ok == true' >/dev/null || { echo "EC2 backend not healthy via CloudFront; aborting"; exit 1; }
log "API served by $ORIGIN; removing Fargate stack"

if [ "$(aws ecs describe-services --cluster myzcoin --services myzcoin-backend --query 'length(services[?status==`ACTIVE`])' --output text 2>/dev/null)" = 1 ]; then
  aws ecs update-service --cluster myzcoin --service myzcoin-backend --desired-count 0 >/dev/null
  aws ecs delete-service --cluster myzcoin --service myzcoin-backend --force >/dev/null
  aws ecs wait services-inactive --cluster myzcoin --services myzcoin-backend
fi
for td in $(aws ecs list-task-definitions --family-prefix myzcoin-backend --query 'taskDefinitionArns[]' --output text); do
  aws ecs deregister-task-definition --task-definition "$td" >/dev/null
done
TDS=$(aws ecs list-task-definitions --family-prefix myzcoin-backend --status INACTIVE --query 'taskDefinitionArns[]' --output text)
[ -z "$TDS" ] || aws ecs delete-task-definitions --task-definitions $TDS >/dev/null 2>&1 || true
aws ecs delete-cluster --cluster myzcoin >/dev/null 2>&1 || true
log "ECS removed"

ALB=$(aws elbv2 describe-load-balancers --names myzcoin-alb --query 'LoadBalancers[0].LoadBalancerArn' --output text 2>/dev/null || echo None)
if [ "$ALB" != None ]; then
  aws elbv2 delete-load-balancer --load-balancer-arn "$ALB"
  aws elbv2 wait load-balancers-deleted --load-balancer-arns "$ALB"
fi
TG=$(aws elbv2 describe-target-groups --names myzcoin-backend --query 'TargetGroups[0].TargetGroupArn' --output text 2>/dev/null || echo None)
[ "$TG" = None ] || for _ in $(seq 1 30); do aws elbv2 delete-target-group --target-group-arn "$TG" 2>/dev/null && break; sleep 10; done
log "ALB removed"

VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text)
for name in myzcoin-backend myzcoin-alb; do
  SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=$name Name=vpc-id,Values=$VPC --query 'SecurityGroups[0].GroupId' --output text)
  [ "$SG" = None ] && continue
  for _ in $(seq 1 30); do aws ec2 delete-security-group --group-id "$SG" 2>/dev/null && break; sleep 10; done
done
log "security groups removed"

aws ecr delete-repository --repository-name myzcoin-backend --force >/dev/null 2>&1 || true
aws logs delete-log-group --log-group-name /ecs/myzcoin-backend 2>/dev/null || true
if aws iam get-role --role-name myzcoin-ecs-execution >/dev/null 2>&1; then
  aws iam detach-role-policy --role-name myzcoin-ecs-execution --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy || true
  aws iam delete-role-policy --role-name myzcoin-ecs-execution --policy-name myzcoin-read-ssm || true
  aws iam delete-role --role-name myzcoin-ecs-execution
fi
aws iam update-assume-role-policy --role-name myzcoin-attestation-backend --policy-document \
  '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}'
grep -v '^IMAGE=' ~/myzcoin-state.env > ~/myzcoin-state.env.tmp && mv ~/myzcoin-state.env.tmp ~/myzcoin-state.env
chmod 600 ~/myzcoin-state.env
log "ECR, logs, execution role removed; myzcoin-attestation-backend now trusts EC2 only"
curl -fsS --max-time 10 "https://$CF_DOMAIN/health" | jq -c .
