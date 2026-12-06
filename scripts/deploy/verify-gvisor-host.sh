#!/usr/bin/env bash
# Verify that a Docker host can run Payload Bay scripts under gVisor (runsc). Run it as a user that can use Docker, after the
# maintainer has installed and registered runsc (docs/deployment/executor.md). It never uses sudo and never changes host
# configuration.
#
#   scripts/deploy/verify-gvisor-host.sh                       checks, one runsc smoke and escape-attempt sanity tests
#   scripts/deploy/verify-gvisor-host.sh --checks-only         only the read-only checks, no container is started
#   PAYLOADBAY_EXECUTOR_IMAGE=ghcr.io/payloadbay/payloadbay-executor:<version> scripts/deploy/verify-gvisor-host.sh
#                                                              also runs the real executor image under runsc in hosted mode
#
# The escape-attempt tests are sanity checks that a container under runsc does not see the host. They are not a security audit
# and do not prove that gVisor cannot be escaped. Exit status is 1 when any check fails, 0 otherwise (warnings do not fail).
set -uo pipefail

checks_only=false
[[ "${1:-}" == '--checks-only' ]] && checks_only=true
image="${PAYLOADBAY_VERIFY_IMAGE:-alpine:3.22}"
executor_image="${PAYLOADBAY_EXECUTOR_IMAGE:-}"
# Keep this signature in step with apps/executor/src/runtime-probe.ts (a test compares them). Older gVisor releases report kernel
# 4.4.0, current ones report <x.y.z>-gvisor (for example 4.19.0-gvisor); the fake build date is the same.
gvisor_version_pattern='^Linux version (4\.4\.0|[0-9]+\.[0-9]+\.[0-9]+-gvisor) #1 SMP Sun Jan 10 15:06:54 PST 2016$'

failures=0
warnings=0
pass() { printf 'PASS  %s\n' "$1"; }
warn() { printf 'WARN  %s\n' "$1"; warnings=$((warnings + 1)); }
fail() { printf 'FAIL  %s\n' "$1" >&2; failures=$((failures + 1)); }

contained=(--rm --runtime=runsc --read-only --cap-drop ALL --security-opt no-new-privileges:true --user 65534:65534 --pids-limit 64 --memory 128m --network none)
name="pab-verify-$$"
trap 'docker rm -f "$name" > /dev/null 2>&1 || true' EXIT

echo '== Read-only host checks'
if ! command -v docker > /dev/null; then fail 'docker is not installed or not on PATH'; echo "Result: $failures failed" >&2; exit 1; fi
if ! docker info > /dev/null 2>&1; then fail 'the Docker daemon is not reachable by this user'; echo "Result: $failures failed" >&2; exit 1; fi
pass "docker $(docker version --format '{{.Server.Version}}' 2> /dev/null)"

runtimes=$(docker info --format '{{json .Runtimes}}' 2> /dev/null)
if [[ "$runtimes" == *'"runsc"'* ]]; then pass 'the runsc runtime is registered with Docker'; else fail 'the runsc runtime is not registered with Docker (docker info shows no runsc)'; fi
default_runtime=$(docker info --format '{{.DefaultRuntime}}' 2> /dev/null)
if [[ "$default_runtime" == 'runc' ]]; then pass 'the default runtime is still runc (only the executor should use runsc)'; else warn "the default runtime is $default_runtime, expected runc"; fi
if command -v runsc > /dev/null; then pass "runsc found: $(runsc --version 2> /dev/null | head -n1)"; else warn 'runsc is not on this user PATH (Docker uses the path in daemon.json; this is only informational)'; fi
if command -v containerd-shim-runsc-v1 > /dev/null; then pass 'containerd-shim-runsc-v1 found on PATH'; else warn 'containerd-shim-runsc-v1 is not on this user PATH (needed only for containerd-managed runsc)'; fi
live_restore=$(docker info --format '{{.LiveRestoreEnabled}}' 2> /dev/null)
echo "INFO  live-restore: ${live_restore:-unknown} (if false, restarting Docker restarts every container)"
echo "INFO  host kernel: $(uname -r), cgroup driver: $(docker info --format '{{.CgroupDriver}} v{{.CgroupVersion}}' 2> /dev/null)"
socket_mounts=$(docker ps --format '{{.Names}}' 2> /dev/null | while read -r container; do docker inspect --format '{{.Name}} {{range .Mounts}}{{.Source}} {{end}}' "$container" 2> /dev/null; done | grep -c 'docker.sock' || true)
echo "INFO  running containers that mount docker.sock: ${socket_mounts} (the Payload Bay stack mounts none)"

if [[ "$runtimes" != *'"runsc"'* ]] || $checks_only; then
  $checks_only && echo 'Skipped the container tests (--checks-only).'
  [[ "$runtimes" != *'"runsc"'* ]] && echo 'Skipped the container tests: runsc is not registered.'
  echo "Result: $failures failed, $warnings warnings"
  ((failures == 0)) && exit 0 || exit 1
fi

echo "== runsc smoke ($image)"
docker pull --quiet "$image" > /dev/null 2>&1 || warn "could not pull $image (offline? the image must already be present)"
if out=$(docker run "${contained[@]}" "$image" echo ok 2>&1) && [[ "$out" == 'ok' ]]; then pass 'a container starts under --runtime=runsc'; else fail "a container did not start under --runtime=runsc: $out"; fi

in_box() { docker run "${contained[@]}" "$image" sh -c "$1" 2>&1; }

version=$(in_box 'cat /proc/version')
if [[ "$version" =~ $gvisor_version_pattern ]]; then pass "/proc/version is the gVisor signature ($version)"; else fail "/proc/version is not gVisor's fixed identity (4.4.0 or <x.y.z>-gvisor, build date Sun Jan 10 15:06:54 PST 2016): $version"; fi
box_kernel=$(in_box 'uname -r')
if [[ -n "$box_kernel" && "$box_kernel" != "$(uname -r)" ]]; then pass "the container kernel ($box_kernel) is not the host kernel ($(uname -r))"; else fail "the container reports the host kernel: $box_kernel"; fi
# gVisor's own log is readable with dmesg as root; the contained user above cannot read it, so use a root, capability-less run.
log=$(docker run --rm --runtime=runsc --cap-drop ALL --network none "$image" dmesg 2>&1 | head -n 5)
if [[ "$log" == *gVisor* ]]; then pass 'dmesg shows the gVisor kernel log'; else warn "dmesg did not mention gVisor (some gVisor releases refuse the read; the /proc/version check above is the one the executor relies on): ${log:0:120}"; fi

echo '== Escape-attempt sanity checks (must all be refused or empty)'
if out=$(in_box 'ls /var/run/docker.sock /run/docker.sock'); [[ "$out" == *'No such file'* ]]; then pass 'no Docker socket is visible in the container'; else fail "a Docker socket path is visible: $out"; fi
if in_box 'mount -t tmpfs none /mnt' > /dev/null; then fail 'mounting a filesystem succeeded without capabilities'; else pass 'mount is refused for the contained user'; fi
if in_box 'touch /etc/payloadbay-write-test' > /dev/null; then fail 'the read-only root filesystem accepted a write'; else pass 'the root filesystem is read-only'; fi
host_hostname=$(hostname)
box_etc=$(in_box 'cat /etc/hostname')
if [[ "$box_etc" != "$host_hostname" ]]; then pass 'the container does not see the host hostname file'; else fail 'the container hostname equals the host hostname'; fi
if in_box 'ls /home/ /root/ 2>&1; ls /host /hostfs 2>&1' | grep -Eqv 'No such file|Permission denied|^$'; then warn 'unexpected entries in /home, /root or a host-like path (review the listing by hand)'; else pass 'no host home directories or host mounts are visible'; fi
procs=$(in_box 'ls /proc | grep -c "^[0-9]"')
if [[ "$procs" =~ ^[0-9]+$ ]] && ((procs <= 5)); then pass "only $procs process directories in /proc (host processes are not visible)"; else fail "/proc lists ${procs:-?} process directories: host processes may be visible"; fi
for path in /proc/kcore /sys/kernel/debug /proc/sysrq-trigger; do
  if in_box "head -c 16 $path > /dev/null"; then fail "$path is readable inside the container"; else pass "$path is not readable"; fi
done
if in_box 'cat /sys/fs/cgroup/../../etc/shadow' > /dev/null; then fail 'a path traversal read host files'; else pass 'path traversal to host files is refused'; fi

if [[ -n "$executor_image" ]]; then
  echo "== Executor image under runsc in hosted mode ($executor_image)"
  token="verify-executor-token-with-32-characters"
  docker run -d --name "$name" --runtime=runsc --read-only --cap-drop ALL --security-opt no-new-privileges:true --tmpfs /tmp:size=67108864,mode=1777 --pids-limit 128 --memory 768m \
    -e "PAYLOADBAY_EXECUTOR_TOKEN=$token" -e PAYLOADBAY_DEPLOYMENT_MODE=hosted -e PAYLOADBAY_EXECUTOR_RUNTIME=runsc -p 127.0.0.1::8080 "$executor_image" > /dev/null 2>&1 || fail 'the executor container did not start under runsc'
  body=''
  port=$(docker port "$name" 8080/tcp 2> /dev/null | head -n1 | sed 's/.*://')
  for _ in $(seq 1 60); do
    body=$(curl --silent --max-time 3 "http://127.0.0.1:${port:-0}/health" || true)
    [[ "$body" == *'"ready":true'* ]] && break
    sleep 1
  done
  if [[ "$body" == *'"ready":true'* && "$body" == *'"observedRuntime":"gvisor"'* ]]; then pass 'the hosted executor is ready and observed gVisor from inside'; else fail "the hosted executor is not ready under runsc (workerd may not run there): ${body:-no response}"; docker logs "$name" 2>&1 | tail -n 5 >&2; fi
  docker rm -f "$name" > /dev/null 2>&1
  inspected=$(docker run -d --name "$name" --runtime=runsc "$executor_image" --version > /dev/null 2>&1 && docker inspect --format '{{.HostConfig.Runtime}}' "$name" 2> /dev/null)
  [[ "$inspected" == 'runsc' ]] && pass 'docker inspect reports HostConfig.Runtime runsc' || warn 'could not confirm HostConfig.Runtime from a throwaway container'
else
  echo 'INFO  set PAYLOADBAY_EXECUTOR_IMAGE to also run the real executor under runsc in hosted mode'
fi

echo "Result: $failures failed, $warnings warnings"
((failures == 0)) && exit 0 || exit 1
