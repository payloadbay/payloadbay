#!/usr/bin/env bash
# Smoke-test a running single-container instance: wait for the setup page, then check the API answers.
# Usage: smoke-single.sh <base-url> [timeout-seconds]
set -euo pipefail

base="${1:?Usage: smoke-single.sh <base-url> [timeout-seconds]}"
timeout="${2:-120}"
base="${base%/}"

deadline=$((SECONDS + timeout))
setup_status=000
until [[ "$setup_status" == '200' ]]; do
  setup_status=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 "$base/setup" || true)
  if [[ "$setup_status" == '200' ]]; then break; fi
  if ((SECONDS >= deadline)); then
    echo "The setup page did not return 200 within ${timeout}s (last status $setup_status)." >&2
    exit 1
  fi
  sleep 2
done

# The health endpoint requires authentication. An anonymous request must reach the API and be refused with a JSON body.
health_body=$(mktemp)
trap 'rm -f "$health_body"' EXIT
health_status=$(curl --silent --output "$health_body" --write-out '%{http_code}' --max-time 10 "$base/api/v1/health" || true)
if [[ "$health_status" != '200' && "$health_status" != '401' ]]; then
  echo "The API health endpoint returned $health_status; expected 200 or 401." >&2
  exit 1
fi
if ! grep -q '^[[:space:]]*{' "$health_body"; then
  echo 'The API health endpoint did not return a JSON object.' >&2
  exit 1
fi

echo "Smoke test passed: /setup 200, /api/v1/health $health_status."
