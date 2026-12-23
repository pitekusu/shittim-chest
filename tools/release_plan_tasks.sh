#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Source in a plan step. A bare wait loses failures, while an early exit can
# race a sibling still creating a change set against the failure cleanup.
set -euo pipefail

plan_pids=()
plan_labels=()

start_plan_task() {
  local label="$1"
  shift
  "$@" &
  plan_pids+=("$!")
  plan_labels+=("${label}")
}

wait_plan_tasks() {
  local index failed=0
  for index in "${!plan_pids[@]}"; do
    if ! wait "${plan_pids[index]}"; then
      # Never log the command arguments. Some contain private stack parameters.
      echo "::error::Release plan failed: ${plan_labels[index]}" >&2
      failed=1
    fi
  done
  plan_pids=()
  plan_labels=()
  return "${failed}"
}
