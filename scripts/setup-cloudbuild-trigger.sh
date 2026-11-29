#!/usr/bin/env bash
set -euo pipefail

# Creates (or prints setup steps for) the Cloud Build trigger that automatically
# runs tests, builds the container image, and deploys to Cloud Run on push to main.
#
# Prerequisites (one-time GitHub App authorization in GCP Console):
#   1st-gen: Cloud Build -> Triggers -> Manage Repositories (1st gen) -> Connect Repository
#   2nd-gen: Cloud Build -> Repositories (2nd gen) -> Create Host Connection + Link Repo
#            Then pass CB_REPOSITORY="projects/<PROJECT_ID>/locations/<REGION>/connections/<CONN>/repositories/<REPO>"

PROJECT_ID="${PROJECT_ID:-$(gcloud config get-value project 2>/dev/null || true)}"
if [[ -z "$PROJECT_ID" || "$PROJECT_ID" == "(unset)" ]]; then
  echo "Error: set PROJECT_ID or run 'gcloud config set project <PROJECT_ID>' first." >&2
  exit 1
fi

PROJECT_NUMBER="${PROJECT_NUMBER:-$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')}"
REGION="${REGION:-europe-west3}"
TRIGGER_NAME="${TRIGGER_NAME:-deploy-he4tpumpers-main}"
REPO_OWNER="${REPO_OWNER:-dr-nero}"
REPO_NAME="${REPO_NAME:-he4tpumpers}"
SERVICE_NAME="${SERVICE_NAME:-he4tpumpers-api}"
AR_REPO="${AR_REPO:-cloud-run-source-deploy}"
BUILD_SA="${BUILD_SA:-projects/${PROJECT_ID}/serviceAccounts/${PROJECT_NUMBER}-compute@developer.gserviceaccount.com}"

COMMON_ARGS=(
  --project="$PROJECT_ID"
  --region="$REGION"
  --name="$TRIGGER_NAME"
  --description="Test, build, and deploy ${SERVICE_NAME} to Cloud Run on merge to main"
  --branch-pattern='^main$'
  --build-config=cloudbuild.yaml
  --service-account="$BUILD_SA"
  --substitutions="_REGION=${REGION},_SERVICE_NAME=${SERVICE_NAME},_AR_REPO=${AR_REPO}"
  --include-logs-with-status
)

if [[ -n "${CB_REPOSITORY:-}" ]]; then
  # 2nd-gen Cloud Build repository resource
  gcloud builds triggers create github \
    "${COMMON_ARGS[@]}" \
    --repository="$CB_REPOSITORY"
else
  # 1st-gen connected GitHub repository
  gcloud builds triggers create github \
    "${COMMON_ARGS[@]}" \
    --repo-owner="$REPO_OWNER" \
    --repo-name="$REPO_NAME"
fi
