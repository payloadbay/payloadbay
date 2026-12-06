#!/usr/bin/env bash
# Smoke-test a built executor image under ordinary Docker (no gVisor needed):
#   1. self-hosted on runc starts, answers ready and reports that no hardened runtime was observed;
#   2. hosted on runc refuses to start;
#   3. hosted with runsc configured but not running under gVisor refuses to start.
# Cases 2 and 3 prove the fail-closed behavior; they do not prove isolation under a real gVisor host.
# Usage: smoke-executor.sh <image> [timeout-seconds]
set -euo pipefail

image="${1:?Usage: smoke-executor.sh <image> [timeout-seconds]}"
timeout="${2:-90}"
token="smoke-executor-token-with-32-characters"
name="pab-executor-smoke-$$"
trap 'docker rm -f "$name" > /dev/null 2>&1 || true' EXIT

restricted=(--read-only --cap-drop ALL --security-opt no-new-privileges:true --tmpfs /tmp:size=67108864,mode=1777 --pids-limit 128 --memory 768m)

echo '1/3 self-hosted on runc starts and reports that nothing hardened was observed'
docker run -d --name "$name" "${restricted[@]}" -e "PAYLOADBAY_EXECUTOR_TOKEN=$token" -e PAYLOADBAY_DEPLOYMENT_MODE=self-hosted -e PAYLOADBAY_EXECUTOR_RUNTIME=runc -p 127.0.0.1::8080 "$image" > /dev/null
port=$(docker port "$name" 8080/tcp | head -n1 | sed 's/.*://')
deadline=$((SECONDS + timeout))
body=''
until [[ "$body" == *'"ready":true'* ]]; do
  body=$(curl --silent --max-time 5 "http://127.0.0.1:${port}/health" || true)
  if ((SECONDS >= deadline)); then
    docker logs "$name" >&2 || true
    echo "The executor did not become ready within ${timeout}s." >&2
    exit 1
  fi
  sleep 1
done
if [[ "$body" != *'"configuredMode":"runc"'* || "$body" != *'"observedRuntime":"none"'* || "$body" != *'"hostAttestation":false'* ]]; then
  echo "Unexpected health response: $body" >&2
  exit 1
fi
docker rm -f "$name" > /dev/null

refused() {
  local description="$1" runtime="$2" expected="$3" status output
  echo "$description"
  set +e
  output=$(docker run --rm --name "$name" "${restricted[@]}" -e "PAYLOADBAY_EXECUTOR_TOKEN=$token" -e PAYLOADBAY_DEPLOYMENT_MODE=hosted -e "PAYLOADBAY_EXECUTOR_RUNTIME=$runtime" "$image" 2>&1)
  status=$?
  set -e
  if [[ "$status" == 0 ]]; then echo 'The executor started although hosted isolation is not present.' >&2; exit 1; fi
  if [[ "$output" != *"$expected"* ]]; then
    echo "The executor stopped, but not with the expected reason ($expected):" >&2
    echo "$output" >&2
    exit 1
  fi
}

refused '2/3 hosted on runc refuses to start' runc 'requires PAYLOADBAY_EXECUTOR_RUNTIME=runsc or kata'
refused '3/3 hosted with runsc configured but not under gVisor refuses to start' runsc 'not running under gVisor'

echo 'Executor smoke test passed (ordinary Docker only; real gVisor isolation is not covered).'
