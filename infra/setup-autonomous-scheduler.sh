#!/usr/bin/env bash
# ==============================================================================
# PROFIT BULL — 24/7 AUTONOMOUS TRADING CLOUD SCHEDULER & RECOVERY SETUP
# ==============================================================================
# Creates a Google Cloud Scheduler job that pings POST /api/internal/autonomous-tick
# every 1 minute (Mon–Fri, IST) so the backend Auto Trading daemon stays warm,
# recovers automatically after redeployments or cold starts, and reconciles
# open positions even when 0 Admin or Subscriber users are logged in.
#
# Usage:
#   PROJECT_ID="your-gcp-project" \
#   REGION="asia-south2" \
#   SERVICE_URL="https://profit-bull-xxxx.a.run.app" \
#   AUTONOMOUS_SCHEDULER_SECRET="your-strong-random-secret" \
#   bash infra/setup-autonomous-scheduler.sh
# ==============================================================================

set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID}"
REGION="${REGION:-asia-south2}"
SERVICE_URL="${SERVICE_URL:?Set SERVICE_URL (e.g. https://profit-bull-xxxx.a.run.app)}"
AUTONOMOUS_SCHEDULER_SECRET="${AUTONOMOUS_SCHEDULER_SECRET:?Set AUTONOMOUS_SCHEDULER_SECRET}"
JOB_NAME="${JOB_NAME:-profit-bull-autonomous-tick}"
SECRET_NAME="${SECRET_NAME:-profit-bull-autonomous-scheduler-secret}"

echo "==> Ensuring Cloud Scheduler & Secret Manager APIs are enabled..."
gcloud services enable cloudscheduler.googleapis.com secretmanager.googleapis.com \
  --project="${PROJECT_ID}"

echo "==> Storing AUTONOMOUS_SCHEDULER_SECRET in Google Secret Manager (${SECRET_NAME})..."
if ! gcloud secrets describe "${SECRET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud secrets create "${SECRET_NAME}" \
    --replication-policy="automatic" \
    --project="${PROJECT_ID}"
fi
printf '%s' "${AUTONOMOUS_SCHEDULER_SECRET}" | gcloud secrets versions add "${SECRET_NAME}" \
  --data-file=- \
  --project="${PROJECT_ID}"

TARGET_URI="${SERVICE_URL%/}/api/internal/autonomous-tick"
SCHEDULE="* 9-23 * * 1-5"
TIME_ZONE="Asia/Kolkata"

echo "==> Creating or updating Cloud Scheduler job '${JOB_NAME}' -> ${TARGET_URI}..."
if gcloud scheduler jobs describe "${JOB_NAME}" --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "${JOB_NAME}" \
    --location="${REGION}" \
    --project="${PROJECT_ID}" \
    --schedule="${SCHEDULE}" \
    --time-zone="${TIME_ZONE}" \
    --uri="${TARGET_URI}" \
    --http-method="POST" \
    --update-headers="Content-Type=application/json,X-Autonomous-Secret=${AUTONOMOUS_SCHEDULER_SECRET}" \
    --message-body='{"source":"cloud-scheduler"}' \
    --attempt-deadline="60s"
else
  gcloud scheduler jobs create http "${JOB_NAME}" \
    --location="${REGION}" \
    --project="${PROJECT_ID}" \
    --schedule="${SCHEDULE}" \
    --time-zone="${TIME_ZONE}" \
    --uri="${TARGET_URI}" \
    --http-method="POST" \
    --headers="Content-Type=application/json,X-Autonomous-Secret=${AUTONOMOUS_SCHEDULER_SECRET}" \
    --message-body='{"source":"cloud-scheduler"}' \
    --attempt-deadline="60s"
fi

echo "==> Done! Cloud Scheduler will trigger 24/7 autonomous recovery & scan ticks every minute (Mon-Fri IST)."
echo "    Remember to deploy Cloud Run with minScale=1 and cpu-throttling=false (see infra/cloud-run-service.yaml)."
