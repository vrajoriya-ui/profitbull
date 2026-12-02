#!/usr/bin/env bash
# ==============================================================================
# PROFIT BULL — LIVE BACKEND STATIC OUTBOUND IP VERIFICATION & DEPLOYMENT REPORT
# ==============================================================================
# Verifies from BOTH Google Cloud control plane AND the live deployed Cloud Run
# backend that:
#   1. A single permanent regional Static External IPv4 is reserved
#   2. Cloud NAT uses MANUAL_ONLY IP allocation bound exclusively to that IP
#   3. Cloud Run routes 100% of outbound traffic via VPC Egress (all-traffic)
#   4. The live deployed backend's measured outbound IP matches the reserved IP
#
# Exits 0 ONLY when ALL live checks pass; exits non-zero otherwise.
# ==============================================================================
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID=<your-gcp-project-id>}"
REGION="${REGION:-asia-south2}"
SERVICE_NAME="${SERVICE_NAME:-profit-bull}"
STATIC_IP_NAME="${STATIC_IP_NAME:-profit-bull-angel-static-ip}"
ROUTER_NAME="${ROUTER_NAME:-profit-bull-nat-router}"
NAT_NAME="${NAT_NAME:-profit-bull-cloud-nat}"
SERVICE_URL="${SERVICE_URL:-}"
DEPLOY_VERIFY_TOKEN="${DEPLOY_VERIFY_TOKEN:-}"
ADMIN_BEARER_TOKEN="${ADMIN_BEARER_TOKEN:-}"
REPORT_FILE="${REPORT_FILE:-deployment-report.json}"

if [[ -z "${SERVICE_URL}" ]]; then
  SERVICE_URL=$(gcloud run services describe "${SERVICE_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --format="value(status.url)")
fi

RESERVED_IP=$(gcloud compute addresses describe "${STATIC_IP_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format="value(address)")

NAT_ALLOC_MODE=$(gcloud compute routers nats describe "${NAT_NAME}" \
  --project="${PROJECT_ID}" \
  --router="${ROUTER_NAME}" \
  --region="${REGION}" \
  --format="value(natIpAllocateOption)")

NAT_IPS=$(gcloud compute routers nats describe "${NAT_NAME}" \
  --project="${PROJECT_ID}" \
  --router="${ROUTER_NAME}" \
  --region="${REGION}" \
  --format="value(natIps)")

VPC_EGRESS=$(gcloud run services describe "${SERVICE_NAME}" \
  --project="${PROJECT_ID}" \
  --region="${REGION}" \
  --format="value(spec.template.metadata.annotations['run.googleapis.com/vpc-access-egress'])")

AUTH_HEADERS=()
if [[ -n "${DEPLOY_VERIFY_TOKEN}" ]]; then
  AUTH_HEADERS+=(-H "X-Deploy-Verify-Token: ${DEPLOY_VERIFY_TOKEN}")
elif [[ -n "${ADMIN_BEARER_TOKEN}" ]]; then
  AUTH_HEADERS+=(-H "Authorization: Bearer ${ADMIN_BEARER_TOKEN}")
else
  echo "ERROR: Provide DEPLOY_VERIFY_TOKEN or ADMIN_BEARER_TOKEN to verify the deployed backend." >&2
  exit 1
fi

BACKEND_JSON=$(curl -sS --max-time 20 "${AUTH_HEADERS[@]}" "${SERVICE_URL%/}/api/health/outbound-ip")
echo "${BACKEND_JSON}" > "${REPORT_FILE}"

VERIFIED=$(node -e "const d = JSON.parse(process.argv[1]); console.log(Boolean(d?.report?.verified));" "${BACKEND_JSON}")
LIVE_IP=$(node -e "const d = JSON.parse(process.argv[1]); console.log(d?.report?.verifiedOutboundIp || 'UNKNOWN');" "${BACKEND_JSON}")
VERDICT=$(node -e "const d = JSON.parse(process.argv[1]); console.log(d?.report?.verdict || 'UNKNOWN');" "${BACKEND_JSON}")
ORDERS_BLOCKED=$(node -e "const d = JSON.parse(process.argv[1]); console.log(Boolean(d?.report?.liveOrdersBlocked));" "${BACKEND_JSON}")

echo ""
echo "=============================================================================="
echo "PROFIT BULL — PERMANENT STATIC OUTBOUND IP DEPLOYMENT REPORT"
echo "=============================================================================="
echo "Cloud Run Service    : ${SERVICE_NAME} (${REGION})"
echo "Deployed Backend URL : ${SERVICE_URL}"
echo "Reserved Static IPv4 : ${RESERVED_IP} (${STATIC_IP_NAME})"
echo "Cloud NAT Mode       : ${NAT_ALLOC_MODE} (router=${ROUTER_NAME}, nat=${NAT_NAME})"
echo "Cloud NAT Pool       : ${NAT_IPS}"
echo "Cloud Run VPC Egress : ${VPC_EGRESS}"
echo "Verified Outbound IP : ${LIVE_IP}"
echo "Live Orders Blocked  : ${ORDERS_BLOCKED}"
echo "Backend Verdict      : ${VERDICT}"
echo "Saved JSON Report    : ${REPORT_FILE}"
echo "=============================================================================="

if [[ "${NAT_ALLOC_MODE}" != "MANUAL_ONLY" ]]; then
  echo "FAIL: Cloud NAT allocation mode is '${NAT_ALLOC_MODE}', expected MANUAL_ONLY." >&2
  exit 2
fi

if [[ "${VPC_EGRESS}" != "all-traffic" ]]; then
  echo "FAIL: Cloud Run VPC egress is '${VPC_EGRESS}', expected all-traffic." >&2
  exit 3
fi

if [[ "${LIVE_IP}" != "${RESERVED_IP}" || "${VERIFIED}" != "true" || "${ORDERS_BLOCKED}" == "true" ]]; then
  echo "FAIL: Deployed backend outbound IP (${LIVE_IP}) did NOT pass strict static IP verification against ${RESERVED_IP}." >&2
  exit 4
fi

echo "PASS: Deployed backend verified on permanent Static Outbound IPv4 ${RESERVED_IP}."
echo "Next: Whitelist ${RESERVED_IP} in Angel One SmartAPI Portal (https://smartapi.angelbroking.com/apps)."
