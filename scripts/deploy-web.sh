#!/usr/bin/env bash
# Deploys the web app to Cloud Run. New revisions get no traffic until --promote REVISION.
#   scripts/deploy-web.sh             build and deploy a tagged candidate
#   scripts/deploy-web.sh --promote REVISION
#   scripts/deploy-web.sh --rollback REVISION
set -euo pipefail
# Git Bash on Windows would otherwise rewrite /app/... in the settings below to a Windows path. Each part is how an
# argument starts, and the settings start with the ^ of gcloud's own delimiter.
export MSYS2_ARG_CONV_EXCL="XVOIS_;httpGet;^"

PROJECT="${XVOIS_GCP_PROJECT:?Set XVOIS_GCP_PROJECT}"
REGION="${XVOIS_GCP_REGION:-asia-southeast1}"
SERVICE="${XVOIS_SERVICE:-xvois-web}"
common=(--project "$PROJECT" --region "$REGION")

case "${1:-}" in
  --promote)
    revision="${2:?Give the tested revision name}"
    if [[ "$revision" != "$SERVICE"-* || ! "$revision" =~ ^[a-z0-9-]+$ ]]; then
      echo "Expected a Cloud Run revision of $SERVICE." >&2
      exit 2
    fi
    gcloud run services update-traffic "$SERVICE" "${common[@]}" --to-revisions "$revision=100"
    exit 0
    ;;
  --rollback)
    gcloud run services update-traffic "$SERVICE" "${common[@]}" --to-revisions "${2:?Give a revision name}=100"
    exit 0
    ;;
  "") ;;
  *)
    echo "Unknown option: $1" >&2
    exit 2
    ;;
esac

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit your changes first, so the live revision matches a commit." >&2
  exit 1
fi
commit="$(git rev-parse --short HEAD)"

# Each secret must exist in Secret Manager first, see docs/self-hosting.md.
secrets=(
  XVOIS_QUOTE_SIGNING_KEY=xvois-quote-signing-key
  XVOIS_AUTH_SECRET=xvois-auth-secret
  XVOIS_SELLER_MASTER_KEY=xvois-seller-master-key
  XVOIS_GOOGLE_CLIENT_SECRET=xvois-google-client-secret
  "XVOIS_MAIL_API_KEY=${XVOIS_MAIL_SECRET:-xvois-mail-api-key}"
  XVOIS_JOB_TOKEN=xvois-job-token
  XVOIS_OPERATOR_TOKEN=xvois-operator-token
)
settings=(
  XVOIS_SELLERS_DIR=/app/deploy/sellers
  XVOIS_STORE=firestore
  XVOIS_FIRESTORE_DATABASE=xvois-orders
  "XVOIS_DEALS=${XVOIS_DEALS:-false}"
  "XVOIS_OFFER_COMPARISON_PILOT=${XVOIS_OFFER_COMPARISON_PILOT:-}"
  "XVOIS_CHECKOUT_STATUS_ENDPOINTS=${XVOIS_CHECKOUT_STATUS_ENDPOINTS:-}"
  "XVOIS_PRICING_CALCULATORS=${XVOIS_PRICING_CALCULATORS:-}"
  # The seller that publishes XVOIS_QUOTE_SIGNING_KEY on its own domain. Every other seller gets a key from the master key.
  "XVOIS_QUOTE_KEY_DOMAIN=${XVOIS_QUOTE_KEY_DOMAIN?Set XVOIS_QUOTE_KEY_DOMAIN, or make it empty when no seller has its own key}"
  XVOIS_QUOTE_KEY_ID=xvois-2026-12
  "XVOIS_PUBLIC_URL=${XVOIS_PUBLIC_URL:-https://xvois.com}"
  "XVOIS_GOOGLE_CLIENT_ID=${XVOIS_GOOGLE_CLIENT_ID:?Set XVOIS_GOOGLE_CLIENT_ID}"
  "XVOIS_MAIL_API_URL=${XVOIS_MAIL_API_URL:?Set XVOIS_MAIL_API_URL}"
  "XVOIS_MAIL_FROM=${XVOIS_MAIL_FROM:?Set XVOIS_MAIL_FROM}"
  "XVOIS_OPERATOR_EMAIL=${XVOIS_OPERATOR_EMAIL:?Set XVOIS_OPERATOR_EMAIL}"
)
if [[ -n "${XVOIS_UCP_PARTNERS_SECRET:-}" ]]; then
  secrets+=("XVOIS_UCP_PARTNERS=$XVOIS_UCP_PARTNERS_SECRET")
fi
if [[ -n "${XVOIS_BUYER_CHECKOUT_CLIENTS_SECRET:-}" ]]; then
  secrets+=("XVOIS_BUYER_CHECKOUT_CLIENTS=$XVOIS_BUYER_CHECKOUT_CLIENTS_SECRET")
fi
if [[ -n "${XVOIS_UCP_PROFILE_ORIGIN:-}" ]]; then
  settings+=("XVOIS_UCP_PROFILE_ORIGIN=$XVOIS_UCP_PROFILE_ORIGIN")
fi
if [[ "${XVOIS_UCP_ALLOW_SANDBOX:-false}" == true ]]; then
  settings+=(XVOIS_UCP_ALLOW_SANDBOX=true)
fi
if [[ "${XVOIS_VOICE_ENABLED:-false}" == true ]]; then
  settings+=(
    XVOIS_VOICE_ENABLED=true
    "XVOIS_VOICE_PROJECT=${XVOIS_VOICE_PROJECT:?Set XVOIS_VOICE_PROJECT to the Vertex AI project}"
  )
  if [[ -n "${XVOIS_VOICE_LOCATION:-}" ]]; then
    settings+=("XVOIS_VOICE_LOCATION=$XVOIS_VOICE_LOCATION")
  fi
  if [[ -n "${XVOIS_VOICE_MODEL:-}" ]]; then
    settings+=("XVOIS_VOICE_MODEL=$XVOIS_VOICE_MODEL")
  fi
  if [[ -n "${XVOIS_VOIS_MODEL:-}" ]]; then
    settings+=("XVOIS_VOIS_MODEL=$XVOIS_VOIS_MODEL")
  fi
  # The most that Gemini Live may cost in a day, for Vois and seller pages together. Afterwards the browser and typing go on.
  settings+=("XVOIS_LIVE_BUDGET_USD=${XVOIS_LIVE_BUDGET_USD:-5}")
fi
# The live agents can use a model for free-form questions. Off by default, because each question then costs money.
if [[ "${XVOIS_AGENT_MODEL:-false}" == true ]]; then
  settings+=(XVOIS_AGENT_MODEL=true "XVOIS_AGENT_MODEL_BUDGET_USD=${XVOIS_AGENT_MODEL_BUDGET_USD:-5}")
fi
# DeepSeek reads what buyers say to Vois. Without it, fixed rules do. The budget is per month.
if [[ "${XVOIS_VOIS_CHAT:-false}" == true ]]; then
  settings+=("XVOIS_VOIS_CHAT_BUDGET_USD=${XVOIS_VOIS_CHAT_BUDGET_USD:-5}")
fi
if [[ "${XVOIS_AGENT_MODEL:-false}" == true || "${XVOIS_VOIS_CHAT:-false}" == true ]]; then
  secrets+=(DEEPSEEK_API_KEY=xvois-deepseek-api-key)
fi
# The search page can look for websites that have not joined. Without it, it finds agents and opens addresses.
if [[ "${XVOIS_WEB_SEARCH:-false}" == true ]]; then
  settings+=(XVOIS_WEB_SEARCH=true)
  secrets+=(TAVILY_API_KEY=xvois-tavily-api-key)
fi
join() {
  local IFS=,
  echo "$*"
}

# gcloud's alternate delimiter keeps the commas in pilot JSON inside its env value.
delimiter=__XVOIS_ENV__
while [[ "${settings[*]}" == *"$delimiter"* ]]; do
  delimiter="_$delimiter"
done
printf -v env_settings "%s$delimiter" "${settings[@]}"
env_settings="^$delimiter^${env_settings%"$delimiter"}"

gcloud run deploy "$SERVICE" "${common[@]}" \
  --source . \
  --build-service-account "projects/$PROJECT/serviceAccounts/xvois-builder@$PROJECT.iam.gserviceaccount.com" \
  --service-account "xvois-web@$PROJECT.iam.gserviceaccount.com" \
  --allow-unauthenticated \
  --no-traffic \
  --tag candidate \
  --min-instances "${XVOIS_MIN_INSTANCES:-0}" \
  --max-instances 2 \
  --memory 1Gi \
  --labels "commit=$commit" \
  --startup-probe "httpGet.path=/api/health,periodSeconds=5,timeoutSeconds=4,failureThreshold=12" \
  --set-env-vars "$env_settings" \
  --set-secrets "$(join "${secrets[@]/%/:latest}")"

echo "Candidate for commit $commit is up without traffic. Test its 'candidate' URL, then run: $0 --promote REVISION"
