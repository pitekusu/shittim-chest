#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

reference="${1:?missing release image reference}"
predicates=(
  https://slsa.dev/provenance/v1
  https://spdx.dev/Document/v2.3
  https://github.com/pitekusu/shittim-chest/attestations/vulnerability-assessment/v1
)

pids=()
for predicate in "${predicates[@]}"; do
  gh attestation verify "oci://${reference}" \
    --bundle-from-oci \
    --deny-self-hosted-runners \
    --repo pitekusu/shittim-chest \
    --signer-digest "${GITHUB_SHA}" \
    --signer-workflow pitekusu/shittim-chest/.github/workflows/release.yml \
    --source-digest "${GITHUB_SHA}" \
    --source-ref refs/heads/main \
    --predicate-type "${predicate}" >/dev/null &
  pids+=("$!")
done

# Wait for every verifier even if an earlier one failed.
result=0
for i in "${!pids[@]}"; do
  if ! wait "${pids[i]}"; then
    echo "::error::Failed to verify ${predicates[i]}" >&2
    result=1
  fi
done
exit "${result}"
