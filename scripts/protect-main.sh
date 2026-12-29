#!/usr/bin/env bash
# Protects the main branch: changes only through a pull request, no force push, no deletion. This also holds for admins.
# GitHub allows it for public repositories, and for private ones with a paid plan.
#   scripts/protect-main.sh [OWNER/REPOSITORY] [CHECK...]
# Each CHECK is the name of a CI job that has to pass, for example: verify firestore-emulator. Name one only when CI runs,
# because a check that never runs blocks every merge.
set -euo pipefail
repository="${1:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
shift || true
checks=null
if (($# > 0)); then
  contexts="$(printf '"%s",' "$@")"
  checks="{\"strict\":true,\"contexts\":[${contexts%,}]}"
fi
gh api -X PUT "repos/$repository/branches/main/protection" --input - --jq '"main is protected"' <<JSON
{
  "required_status_checks": $checks,
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
