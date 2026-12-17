#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
umask 077

[[ "${ROSTER_ACCOUNT}" =~ ^[0-9]{12}$ ]]
[[ "${GITHUB_SHA}" =~ ^[a-f0-9]{40}$ ]]
[[ "${ROSTER_COMMIT}" =~ ^[a-f0-9]{40}$ ]]
[[ "${ROSTER_DIGEST}" =~ ^[a-f0-9]{64}$ ]]
test "${GITHUB_REPOSITORY}" = pitekusu/shittim-chest
test "${GITHUB_REF}" = refs/heads/main

bucket="shittim-chest-production-records-media-${ROSTER_ACCOUNT}"
key=student-gacha/roster/blue_archive_characters_with_npcs.json
object=(--bucket "${bucket}" --key "${key}" --expected-bucket-owner "${ROSTER_ACCOUNT}")
scratch=$(mktemp -d "${RUNNER_TEMP}/student-gacha-roster.XXXXXXXX")
trap 'rm -r -- "${scratch}"' EXIT
cp -- "${RUNNER_TEMP}/roster-candidate.json" "${scratch}/roster.json"
sha256=$(sha256sum "${scratch}/roster.json" | cut -d' ' -f1)
test "${sha256}" = "${ROSTER_DIGEST}"

checksum_for() {
  openssl dgst -sha256 -binary "$1" | base64 -w0
}

checksum=$(checksum_for "${scratch}/roster.json")
size=$(wc -c < "${scratch}/roster.json")
test "$(aws s3api get-bucket-versioning --bucket "${bucket}" \
  --expected-bucket-owner "${ROSTER_ACCOUNT}" --query Status --output text)" = Enabled

read_head() {
  aws s3api head-object "${object[@]}" --checksum-mode ENABLED
}

read_version() {
  jq -er '
    .VersionId | select(type == "string" and . != "null" and
      (utf8bytelength > 0 and utf8bytelength <= 1024) and (test("[[:cntrl:]]") | not))
  '
}

verify_metadata() {
  jq -e --arg checksum "${2:-$checksum}" --argjson bytes "${3:-$size}" --arg version "$1" '
    .VersionId == $version and .ChecksumSHA256 == $checksum and
    .ChecksumType == "FULL_OBJECT" and .ContentLength == $bytes and
    .ContentType == "application/json" and .CacheControl == "private, no-store" and
    .ServerSideEncryption == "AES256" and
    (.Metadata["source-commit"] | type == "string" and length == 40 and test("^[0-9a-f]{40}$"))
  ' >/dev/null
}

require_current_refs() {
  local refs="repos/${GITHUB_REPOSITORY}/git/ref/heads"
  local main_sha roster_sha
  main_sha=$(gh api "${refs}/main" --jq '.object.sha')
  roster_sha=$(gh api "${refs}/student-gacha-roster" --jq '.object.sha')
  if [[ "${main_sha}" != "${GITHUB_SHA}" || "${roster_sha}" != "${ROSTER_COMMIT}" ]]; then
    echo "main or student-gacha-roster advanced before roster publication" >&2
    return 1
  fi
}

# Publication requires an existing, immutable comparison baseline, even after a failed read.
read_head > "${scratch}/head.json"
previous_version=$(read_version < "${scratch}/head.json")
etag=$(jq -er '.ETag | select(type == "string" and startswith("\"") and endswith("\""))' \
  "${scratch}/head.json")
if verify_metadata "${previous_version}" < "${scratch}/head.json"; then
  version=${previous_version}
  result=already-current
  baseline="${scratch}/roster.json"
else
  result=published
  baseline="${scratch}/previous.json"
  jq -e '.ContentLength > 0 and .ContentLength <= 262144' "${scratch}/head.json" >/dev/null
  aws s3api get-object "${object[@]}" --checksum-mode ENABLED "--version-id=${previous_version}" \
    "${baseline}" > "${scratch}/previous-meta.json"
  verify_metadata "${previous_version}" "$(checksum_for "${baseline}")" "$(wc -c < "${baseline}")" \
    < "${scratch}/previous-meta.json"
  jq -e --arg etag "${etag}" '.ETag == $etag' "${scratch}/previous-meta.json" >/dev/null
  renames=$(python3 -m tools.maintain_student_gacha_roster validate-publication \
    "${baseline}" "${scratch}/roster.json")
  [[ "${renames}" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]
  metadata=$(jq -cn --arg sha "${ROSTER_COMMIT}" --arg previous "${previous_version}" \
    --arg renames "${renames}" \
    '{"source-commit":$sha, "previous-version":($previous | @base64), renames:$renames}')
fi

python3 -m tools.student_roster_report "${baseline}" "${scratch}/roster.json" \
  > "${scratch}/report.md"
require_current_refs
if [[ "${result}" == published ]]; then
  if AWS_MAX_ATTEMPTS=1 aws s3api put-object "${object[@]}" --if-match "${etag}" \
    --body "${scratch}/roster.json" --checksum-algorithm SHA256 --checksum-sha256 "${checksum}" \
    --content-type application/json --cache-control 'private, no-store' --server-side-encryption AES256 \
    --metadata "${metadata}" > "${scratch}/put.json" 2> "${scratch}/put.error"; then
    jq -e --arg checksum "${checksum}" '.ChecksumSHA256 == $checksum' \
      "${scratch}/put.json" >/dev/null
    version=$(read_version < "${scratch}/put.json")
  else
    # A timeout may follow a successful write. Reconcile through the same strict readback below.
    read_head > "${scratch}/head.json"
    version=$(read_version < "${scratch}/head.json")
    verify_metadata "${version}" < "${scratch}/head.json"
    result=reconciled
  fi
  test "${version}" != "${previous_version}"
fi

aws s3api get-object "${object[@]}" --checksum-mode ENABLED "--version-id=${version}" \
  "${scratch}/published.json" > "${scratch}/version.json"
verify_metadata "${version}" < "${scratch}/version.json"
if [[ "${result}" != already-current ]]; then
  jq -e --argjson expected "${metadata}" '.Metadata == $expected' \
    "${scratch}/version.json" >/dev/null
fi
cmp -- "${scratch}/roster.json" "${scratch}/published.json"
read_head | verify_metadata "${version}"

# On a retry, the stored version may have been published from an earlier identical commit.
source_commit=$(jq -er '.Metadata["source-commit"]' "${scratch}/version.json")
{
  echo "Student Gacha roster: ${result}"
  echo
  echo "- Main commit: \`${GITHUB_SHA}\`"
  echo "- Roster commit: \`${source_commit}\`"
  echo "- SHA-256: \`${sha256}\`"
  printf -- '- S3 version: <code>%s</code>\n' "$(jq -nr --arg version "${version}" '$version | @html')"
  echo
  cat -- "${scratch}/report.md"
} >> "${GITHUB_STEP_SUMMARY}"

jq -n --arg version "${version}" --arg sha256 "${sha256}" --arg commit "${source_commit}" \
  '{version:$version, sha256:$sha256, commit:$commit}' > "${scratch}/event.json"
if AWS_MAX_ATTEMPTS=1 aws lambda invoke \
     --function-name shittim-chest-production-records-roster-announcement \
     --invocation-type RequestResponse --cli-read-timeout 210 \
     --payload "fileb://${scratch}/event.json" "${scratch}/response.json" > "${scratch}/invoke.json" &&
   jq -es 'length == 1 and (.[0] | .StatusCode == 200 and (has("FunctionError") | not))' \
     "${scratch}/invoke.json" >/dev/null &&
   state=$(jq -ers 'select(length == 1) | .[0] | select(keys == ["state"]) | .state |
     select(. == "posted_and_verified" or . == "already_posted" or . == "unchanged")' \
     "${scratch}/response.json"); then
  printf '\nDiscord 通知結果　%s\n' "${state}" >> "${GITHUB_STEP_SUMMARY}"
else
  echo "名簿の配信は完了しましたが、Discord の通知結果を確認できませんでした。" \
    >> "${GITHUB_STEP_SUMMARY}"
  exit 1
fi
