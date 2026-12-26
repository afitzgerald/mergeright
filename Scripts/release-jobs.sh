#!/usr/bin/env bash
# Sourced by release.sh. A job owns its log and process group, including any
# grandchildren (Cargo, Buildx, Xcode). Only the parent restores the source tree.
release_pids=
last_job=
release_logs=

init_release_logs() {
    release_logs=$1/logs
    mkdir -p "$release_logs"
    printf 'stage\tstart_seconds\tduration_seconds\texit_code\n' > "$release_logs/stages.tsv"
}

run_with_slot() {
    local slot=$1
    shift
    if command -v "$slot" >/dev/null; then "$slot" "$@"; else "$@"; fi
}

report_step() {
    local rc=$1 name=$2 start=$3 log=$4
    local elapsed=$((SECONDS-start))
    printf '%s\t%d\t%d\t%d\n' "$name" "$start" "$elapsed" "$rc" >> "$release_logs/stages.tsv"
    if (( rc == 0 )); then
        printf '[release] %s finished in %ss\n' "$name" "$elapsed" >&3
    else
        printf '[release] %s FAILED in %ss (exit %s, %s)\n' "$name" "$elapsed" "$rc" "$log" >&3
        if [[ -t 3 ]]; then tail -30 "$log" >&3; fi
    fi
}

release_step() (
    set -euo pipefail
    # Bash 3 can unwind function locals before the EXIT trap on pipeline errors.
    # These variables live only in this subshell.
    stage_name=$1 stage_start=$SECONDS stage_log="$release_logs/$1.log"
    shift
    printf '[release] %s started (%s)\n' "$stage_name" "$stage_log"
    exec 3>&1
    trap 'exit 143' TERM
    trap 'exit 130' INT
    trap 'report_step "$?" "$stage_name" "$stage_start" "$stage_log"' EXIT
    if [[ -t 1 ]]; then
        exec >"$stage_log" 2>&1
        "$@"
    else
        # Keep tool output visible to CI and anyone following a redirected log.
        # Use a subshell so a failing command stops the stage before tee exits.
        (set -e; "$@") 2>&1 | tee "$stage_log"
    fi
)

start_job() {
    # Bash 3.2 has no wait -n. Use job control only to give each worker its
    # own process group. Its children must stay in that group for cancellation.
    set -m
    (set +m; release_step "$@") &
    last_job=$!
    release_pids="$release_pids $last_job"
    set +m
    # Serial workers need the same cancellation path when a user interrupts.
    if [[ ${RELEASE_SERIAL:-0} = 1 ]]; then wait_for_jobs "$last_job"; fi
}

# With a PID, return when that prerequisite finishes. Check every worker so
# an early failure stops the other builds before any upload can start.
wait_for_jobs() {
    local until_pid=${1:-} pid pending
    while [[ -n $release_pids ]]; do
        pending=
        for pid in $release_pids; do
            if kill -0 "$pid" 2>/dev/null; then
                pending="$pending $pid"
            else
                wait "$pid"
            fi
        done
        release_pids=$pending
        if [[ -n $until_pid && "$pending " != *" $until_pid "* ]]; then break; fi
        if [[ -n $pending ]]; then sleep 0.25; fi
    done
}

run_job() {
    start_job "$@"
    wait_for_jobs "$last_job"
}

# An export may already have reached TestFlight when its sibling fails.
# Let both uploads report their outcome before deciding whether to publish.
wait_for_exports() {
    local pid result=0
    for pid in $release_pids; do
        wait "$pid" || result=$?
    done
    release_pids=
    return "$result"
}

cancel_jobs() {
    local pid
    for pid in $release_pids; do
        kill -TERM -- "-$pid" 2>/dev/null || true
    done
    for pid in $release_pids; do
        wait "$pid" 2>/dev/null || true
    done
    release_pids=
}
