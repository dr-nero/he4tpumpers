#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "$PROJECT_ID" || "$PROJECT_ID" == "(unset)" ]]; then
  echo "Error: set PROJECT_ID or run 'gcloud config set project <PROJECT_ID>' first." >&2
  exit 1
fi
REGION="${REGION:-europe-west3}"
SERVICE_NAME="${SERVICE_NAME:-he4tpumpers-api}"
UPLOAD_BUCKET="${UPLOAD_BUCKET:-${PROJECT_ID}-uploads}"
SERVICE_ACCOUNT="${SERVICE_ACCOUNT:-he4tpumpers-run@${PROJECT_ID}.iam.gserviceaccount.com}"

# Required secrets in Secret Manager: GEMINI_API_KEY, DATABASE_URL
SECRETS="GEMINI_API_KEY=GEMINI_API_KEY:latest,DATABASE_URL=DATABASE_URL:latest"

# Append any optional partner secrets that exist in Secret Manager
for name in GRADIUM_API_KEY TAVILY_API_KEY VONAGE_API_KEY VONAGE_API_SECRET VONAGE_FROM_NUMBER CLICKHOUSE_HOST CLICKHOUSE_PASSWORD; do
  if gcloud secrets describe "$name" --project="$PROJECT_ID" >/dev/null 2>&1; then
    SECRETS="${SECRETS},${name}=${name}:latest"
  fi
done

ENV_VARS="NODE_ENV=production,RUN_INLINE_WORKER=true,UPLOAD_DIR=/app/uploads,LOG_LEVEL=info,WORKER_CONCURRENCY=2,GEMINI_MODEL_FAST=gemini-4-hydrogen,GEMINI_MODEL_REASONING=gemini-4-neon,GEMINI_THINKING_LEVEL=high,CLICKHOUSE_USER=default,CLICKHOUSE_DATABASE=he4tpumpers,CLICKHOUSE_AUTO_INIT=true"

gcloud run deploy "$SERVICE_NAME" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --source=. \
  --service-account="$SERVICE_ACCOUNT" \
  --allow-unauthenticated \
  --execution-environment=gen2 \
  --no-cpu-throttling \
  --min-instances=1 \
  --max-instances=3 \
  --cpu=1 \
  --memory=1Gi \
  --port=8080 \
  --timeout=300 \
  --startup-probe="httpGet.path=/health,httpGet.port=8080,initialDelaySeconds=5,periodSeconds=10,timeoutSeconds=5,failureThreshold=6" \
  --liveness-probe="httpGet.path=/health,httpGet.port=8080,initialDelaySeconds=15,periodSeconds=30,timeoutSeconds=5,failureThreshold=3" \
  --add-volume="name=uploads,type=cloud-storage,bucket=${UPLOAD_BUCKET},mount-path=/app/uploads" \
  --set-env-vars="$ENV_VARS" \
  --set-secrets="$SECRETS" \
  --quiet
