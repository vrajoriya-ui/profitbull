#!/usr/bin/env bash
# ==============================================================================
# PROFIT BULL — GOOGLE CLOUD RUN PERMANENT STATIC OUTBOUND IP PROVISIONING
# ==============================================================================
# Provisions and deploys:
#   1. Dedicated VPC Network + Regional Subnet (asia-south2 / Delhi default)
#   2. ONE Permanently Reserved Regional Static External IPv4 (PREMIUM tier)
#   3. Google Cloud Router + Cloud NAT with MANUAL_ONLY static IP allocation
#   4. Google Cloud Run backend deployment routed 100% through Cloud NAT
#      using Direct VPC Egress (--vpc-egress=all-traffic) or optional
#      Serverless VPC Access Connector (--vpc-connector + --vpc-egress=all-traffic)
#   5. Post-deploy live verification via infra/verify-static-ip.sh
#
# Usage:
#   export PROJECT_ID="your-gcp-project-id"
#   export DEPLOY_VERIFY_TOKEN="$(openssl rand -hex 24)"   # optional for automated verification
#   bash infra/setup-cloud-nat.sh
# ==============================================================================
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID=<your-gcp-project-id>}"
REGION="${REGION:-asia-south2}"
SERVICE_NAME="${SERVICE_NAME:-profit-bull}"
AR_REPO="${AR_REPO:-profit-bull}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
VPC_NETWORK="${VPC_NETWORK:-profit-bull-vpc}"
VPC_SUBNET="${VPC_SUBNET:-profit-bull-subnet}"
VPC_SUBNET_CIDR="${VPC_SUBNET_CIDR:-10.8.0.0/24}"
USE_SERVERLESS_VPC_CONNECTOR="${USE_SERVERLESS_VPC_CONNECTOR:-false}"
VPC_CONNECTOR_NAME="${VPC_CONNECTOR_NAME:-profit-bull-vpc-conn}"
VPC_CONNECTOR_CIDR="${VPC_CONNECTOR_CIDR:-10.9.0.0/28}"
STATIC_IP_NAME="${STATIC_IP_NAME:-profit-bull-angel-static-ip}"
ROUTER_NAME="${ROUTER_NAME:-profit-bull-nat-router}"
NAT_NAME="${NAT_NAME:-profit-bull-cloud-nat}"
DEPLOY_SOURCE="${DEPLOY_SOURCE:-true}"
DEPLOY_VERIFY_TOKEN="${DEPLOY_VERIFY_TOKEN:-}"

echo "=== [1/7] Enabling required Google Cloud APIs in ${PROJECT_ID} ==="
gcloud services enable \
  run.googleapis.com \
  compute.googleapis.com \
  vpcaccess.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  secretmanager.googleapis.com \
  --project="${PROJECT_ID}"

echo "=== [2/7] Ensuring dedicated VPC (${VPC_NETWORK}) and subnet (${VPC_SUBNET}) in ${REGION} ==="
if ! gcloud compute networks describe "${VPC_NETWORK}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud compute networks create "${VPC_NETWORK}" \
    --project="${PROJECT_ID}" \
    --subnet-mode=custom
fi

if ! gcloud compute networks subnets describe "${VPC_SUBNET}" --project="${PROJECT_ID}" --region="${REGION}" >/dev/null 2>&1; then
  gcloud compute networks subnets create "${VPC_SUBNET}" \
    --project="${PROJECT_ID}" \
    --network="${VPC_NETWORK}" \
    --region="${REGION}" \
    --range="${VPC_SUBNET_CIDR}" \
    --enable-private-ip-google-access
fi

if [[ "${USE_SERVERLESS_VPC_CONNECTOR}" == "true" ]]; then
  echo "=== [2b/7] Ensuring Serverless VPC Access Connector (${VPC_CONNECTOR_NAME}) ==="
  if ! gcloud compute networks vpc-access connectors describe "${VPC_CONNECTOR_NAME}" --project="${PROJECT_ID}" --region="${REGION}" >/dev/null 2>&1; then
    gcloud compute networks vpc-access connectors create "${VPC_CONNECTOR_NAME}" \
      --project="${PROJECT_ID}" \
      --region="${REGION}" \
      --network="${VPC_NETWORK}" \
      --range="${VPC_CONNECTOR_CIDR}" \
      --min-instances=2 \
      --max-instances=3
  fi
fi

echo "=== [3/7] Reserving ONE permanent Static External IPv4 (${STATIC_IP_NAME}) in ${REGION} ==="
if ! gcloud compute addresses describe "${STATIC_IP_NAME}" --project="${PROJECT_ID}" --region="${REGION}" >/dev/null 2>&1; then
  gcloud compute addresses create "${STATIC_IP_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --network-tier=PREMIUM
fi

RESERVED_IP=$(gcloud compute addresses describe "${STATIC_IP_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format="value(address)")

if [[ -z "${RESERVED_IP}" ]]; then
  echo "ERROR: Failed to resolve reserved static IPv4 address for ${STATIC_IP_NAME}." >&2
  exit 1
fi
echo "Reserved Permanent Static External IPv4: ${RESERVED_IP}"

echo "=== [4/7] Creating Cloud Router (${ROUTER_NAME}) in ${REGION} ==="
if ! gcloud compute routers describe "${ROUTER_NAME}" --project="${PROJECT_ID}" --region="${REGION}" >/dev/null 2>&1; then
  gcloud compute routers create "${ROUTER_NAME}" \
    --project="${PROJECT_ID}" \
    --network="${VPC_NETWORK}" \
    --region="${REGION}"
fi

echo "=== [5/7] Configuring Cloud NAT (${NAT_NAME}) strictly with MANUAL_ONLY reserved IP (${STATIC_IP_NAME}) ==="
# Passing --nat-external-ip-pool sets natIpAllocateOption=MANUAL_ONLY (never auto-allocates shared IPs)
if ! gcloud compute routers nats describe "${NAT_NAME}" --project="${PROJECT_ID}" --router="${ROUTER_NAME}" --region="${REGION}" >/dev/null 2>&1; then
  gcloud compute routers nats create "${NAT_NAME}" \
    --project="${PROJECT_ID}" \
    --router="${ROUTER_NAME}" \
    --region="${REGION}" \
    --nat-external-ip-pool="${STATIC_IP_NAME}" \
    --nat-all-subnet-ip-ranges \
    --enable-logging
else
  gcloud compute routers nats update "${NAT_NAME}" \
    --project="${PROJECT_ID}" \
    --router="${ROUTER_NAME}" \
    --region="${REGION}" \
    --nat-external-ip-pool="${STATIC_IP_NAME}" \
    --nat-all-subnet-ip-ranges \
    --enable-logging
fi

echo "=== [6/7] Deploying Cloud Run (${SERVICE_NAME}) with ALL_TRAFFIC VPC Egress -> Cloud NAT ==="
VPC_FLAGS=()
if [[ "${USE_SERVERLESS_VPC_CONNECTOR}" == "true" ]]; then
  VPC_FLAGS+=(--vpc-connector="${VPC_CONNECTOR_NAME}" --vpc-egress=all-traffic)
  ENV_VPC_EXTRA="VPC_CONNECTOR=${VPC_CONNECTOR_NAME},"
else
  VPC_FLAGS+=(--network="${VPC_NETWORK}" --subnet="${VPC_SUBNET}" --vpc-egress=all-traffic)
  ENV_VPC_EXTRA=""
fi

ENV_VARS="NODE_ENV=production,GCP_REGION=${REGION},ANGEL_RESERVED_STATIC_IP=${RESERVED_IP},ANGEL_REGISTERED_STATIC_IP=${RESERVED_IP},ANGEL_PUBLIC_IP=${RESERVED_IP},VPC_NETWORK=${VPC_NETWORK},VPC_SUBNET=${VPC_SUBNET},${ENV_VPC_EXTRA}VPC_EGRESS_MODE=ALL_TRAFFIC,CLOUD_ROUTER_NAME=${ROUTER_NAME},CLOUD_NAT_NAME=${NAT_NAME},CLOUD_NAT_ALLOCATION_MODE=MANUAL_ONLY,CLOUD_NAT_STATIC_IP_RESOURCE=${STATIC_IP_NAME}"
if [[ -n "${DEPLOY_VERIFY_TOKEN}" ]]; then
  ENV_VARS="${ENV_VARS},DEPLOY_VERIFY_TOKEN=${DEPLOY_VERIFY_TOKEN}"
fi

if [[ "${DEPLOY_SOURCE}" == "true" ]]; then
  if ! gcloud artifacts repositories describe "${AR_REPO}" --project="${PROJECT_ID}" --location="${REGION}" >/dev/null 2>&1; then
    gcloud artifacts repositories create "${AR_REPO}" \
      --project="${PROJECT_ID}" \
      --location="${REGION}" \
      --repository-format=docker
  fi
  IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:${IMAGE_TAG}"
  gcloud builds submit --project="${PROJECT_ID}" --tag="${IMAGE_URI}" .
  gcloud run deploy "${SERVICE_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --image="${IMAGE_URI}" \
    --port=3000 \
    --min-instances=1 \
    --execution-environment=gen2 \
    --allow-unauthenticated \
    "${VPC_FLAGS[@]}" \
    --update-env-vars="${ENV_VARS}"
else
  gcloud run services update "${SERVICE_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    "${VPC_FLAGS[@]}" \
    --update-env-vars="${ENV_VARS}"
fi

SERVICE_URL=$(gcloud run services describe "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format="value(status.url)")

echo "=== [7/7] Running Post-Deploy Static IP Verification against ${SERVICE_URL} ==="
if [[ -n "${DEPLOY_VERIFY_TOKEN}" ]]; then
  PROJECT_ID="${PROJECT_ID}" \
  REGION="${REGION}" \
  SERVICE_NAME="${SERVICE_NAME}" \
  STATIC_IP_NAME="${STATIC_IP_NAME}" \
  ROUTER_NAME="${ROUTER_NAME}" \
  NAT_NAME="${NAT_NAME}" \
  SERVICE_URL="${SERVICE_URL}" \
  DEPLOY_VERIFY_TOKEN="${DEPLOY_VERIFY_TOKEN}" \
  bash infra/verify-static-ip.sh
else
  echo "INFO: Cloud Run deployed to ${SERVICE_URL} with reserved Static IP ${RESERVED_IP}."
  echo "IMPORTANT: Static IP configuration is NOT marked complete until verified from the live backend!"
  echo "Run verification now with an Admin Bearer token or DEPLOY_VERIFY_TOKEN:"
  echo "  PROJECT_ID=${PROJECT_ID} REGION=${REGION} SERVICE_NAME=${SERVICE_NAME} SERVICE_URL=${SERVICE_URL} ADMIN_BEARER_TOKEN=<token> bash infra/verify-static-ip.sh"
fi
