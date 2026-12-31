#!/usr/bin/env bash
set -euo pipefail

# Exercise the candidate command without reading Git state or contacting Google Cloud.
git() {
  case "$1" in
    status) ;;
    rev-parse) echo "test-commit" ;;
    *) return 1 ;;
  esac
}
export -f git
# A program and not a function: Git Bash on Windows rewrites paths only for programs that it starts.
bin="$(mktemp -d)"
trap 'rm -rf "$bin"' EXIT
cat >"$bin/gcloud" <<'STUB'
#!/usr/bin/env bash
exec node -e 'process.stdout.write(process.argv.slice(1).map((part) => part + "\n").join(""))' -- "$@"
STUB
chmod +x "$bin/gcloud"
export PATH="$bin:$PATH"
export XVOIS_GCP_PROJECT=xvois-test
export XVOIS_GOOGLE_CLIENT_ID=test-client
export XVOIS_MAIL_FROM=mail@example.com
export XVOIS_MAIL_API_URL=https://mail.example/v1/emails
export XVOIS_QUOTE_KEY_DOMAIN=
export XVOIS_OPERATOR_EMAIL=operator@example.com

if bash "${0%/*}/deploy-web.sh" --promote >/dev/null 2>&1; then
  echo "Expected promotion to require the tested revision name" >&2
  exit 1
fi
rendered="$(bash "${0%/*}/deploy-web.sh" --promote xvois-web-00034-vik)"
[[ "$rendered" == *$'\n--to-revisions\nxvois-web-00034-vik=100'* && "$rendered" != *--to-latest* ]]

candidate() {
  XVOIS_DEALS="$1" bash "${0%/*}/deploy-web.sh"
}

for setting in "" true false; do
  rendered="$(candidate "$setting")"
  [[ "$rendered" == *$'\n--no-traffic\n'* ]]
  [[ "$rendered" == *"XVOIS_DEALS=${setting:-false}"* ]] || {
    printf 'Expected candidate command to contain XVOIS_DEALS=%s\n' "${setting:-false}" >&2
    exit 1
  }
  # Without a pilot, because its JSON happens to keep Git Bash from rewriting the settings.
  [[ "$rendered" == *"XVOIS_SELLERS_DIR=/app/deploy/sellers"* && "$rendered" == *"XVOIS_PUBLIC_URL=https://xvois.com"* ]] || {
    echo "Expected the candidate command to keep paths and addresses as they are" >&2
    exit 1
  }
done

# Without this setting the seller that publishes its own key would silently get another one.
if (unset XVOIS_QUOTE_KEY_DOMAIN; candidate false) >/dev/null 2>&1; then
  echo "Expected the candidate command to require XVOIS_QUOTE_KEY_DOMAIN" >&2
  exit 1
fi
rendered="$(XVOIS_QUOTE_KEY_DOMAIN=shop.example XVOIS_MAIL_SECRET=other-mail-key candidate false)"
[[ "$rendered" == *"XVOIS_QUOTE_KEY_DOMAIN=shop.example"* && "$rendered" == *"XVOIS_MAIL_API_KEY=other-mail-key:latest"* ]]
[[ "$rendered" == *"XVOIS_MAIL_API_URL=https://mail.example/v1/emails"* ]]

rendered="$(candidate false)"
[[ "$rendered" == *"XVOIS_MAIL_API_KEY=xvois-mail-api-key:latest"* ]]
# The server gets no secret that its code does not read.
[[ ! "$rendered" =~ XVOIS_(CONSENT|OWNER|SWEEP|ORDERS)_ ]] || {
  echo "Expected the candidate command to leave out secrets and settings that nothing reads" >&2
  exit 1
}
[[ "$rendered" != *TAVILY* ]]
[[ "$rendered" != *XVOIS_VOICE_PROJECT* ]]
[[ "$rendered" != *XVOIS_UCP_* ]]
rendered="$(XVOIS_UCP_PARTNERS_SECRET=ucp-staging XVOIS_UCP_PROFILE_ORIGIN=https://staging.example XVOIS_UCP_ALLOW_SANDBOX=true candidate false)"
[[ "$rendered" == *"XVOIS_UCP_PARTNERS=ucp-staging:latest"* ]]
[[ "$rendered" == *"XVOIS_UCP_PROFILE_ORIGIN=https://staging.example"* && "$rendered" == *"XVOIS_UCP_ALLOW_SANDBOX=true"* ]]
rendered="$(XVOIS_WEB_SEARCH=true candidate false)"
[[ "$rendered" == *"XVOIS_WEB_SEARCH=true"* && "$rendered" == *"TAVILY_API_KEY=xvois-tavily-api-key:latest"* ]]

rendered="$(XVOIS_VOIS_CHAT=true candidate false)"
[[ "$rendered" == *"XVOIS_VOIS_CHAT_BUDGET_USD=5"* && "$rendered" == *"DEEPSEEK_API_KEY=xvois-deepseek-api-key:latest"* ]]
rendered="$(XVOIS_VOICE_ENABLED=true XVOIS_VOICE_PROJECT=voice-project candidate false)"
[[ "$rendered" == *"XVOIS_LIVE_BUDGET_USD=5"* ]]
[[ "$rendered" == *"XVOIS_VOICE_ENABLED=true"* && "$rendered" == *"XVOIS_VOICE_PROJECT=voice-project"* ]] || {
  echo "Expected the candidate command to enable Voice with the requested Vertex project" >&2
  exit 1
}
rendered="$(XVOIS_VOICE_ENABLED=true XVOIS_VOICE_PROJECT=voice-project XVOIS_VOICE_LOCATION=us-east1 XVOIS_VOICE_MODEL=test-model candidate false)"
[[ "$rendered" == *"XVOIS_VOICE_LOCATION=us-east1"* && "$rendered" == *"XVOIS_VOICE_MODEL=test-model"* ]]
if XVOIS_VOICE_ENABLED=true XVOIS_VOICE_PROJECT= candidate false >/dev/null 2>&1; then
  echo "Expected enabled Voice to require a Vertex project" >&2
  exit 1
fi

pilot='[{"domain":"a.example","offers":[{"description":"Pack, __XVOIS_ENV__"}]},{"domain":"b.example","offers":[]}]'
rendered="$(XVOIS_OFFER_COMPARISON_PILOT="$pilot" candidate false)"
settings="$(printf '%s\n' "$rendered" | awk 'previous == "--set-env-vars" {print; exit} {previous = $0}')"
[[ "$settings" == ^*^* ]]
delimiter="${settings#^}"
delimiter="${delimiter%%^*}"
[[ "$pilot" != *"$delimiter"* ]]
[[ "$settings" == *"${delimiter}XVOIS_OFFER_COMPARISON_PILOT=$pilot"* ]]
