#!/usr/bin/env bash
# Public-surface gate for text that will be posted to GitHub (PR body, comment,
# etc.). Git hooks cover repository content and commit messages; this covers the
# text path used by `gh pr comment` / `gh pr edit` / `gh pr create`.
#
# Usage:
#   scripts/pr-text-gate.sh "PR comment" path/to/body.md
#   scripts/pr-text-gate.sh "PR comment" < path/to/body.md
#
# Exit 0 when clean, 1 when a private/local marker is found. Matched lines are
# not printed, so a credential is not echoed to the terminal.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
label="${1:-PR text}"
file="${2:-}"

if [ -n "$file" ]; then
  text="$(cat "$file")"
else
  text="$(cat)"
fi

private_re='(/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|192\.168\.[0-9]+\.[0-9]+|10\.10\.10\.[0-9]+|GITHUB_TOKEN|ghp_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|BEGIN (RSA|OPENSSH|EC|DSA) PRIVATE KEY)'
profile_count_re='([0-9]+[[:space:]]+profiles?|profiles?[[:space:]]*:[[:space:]]*[0-9]+)'

fail=0
note() { printf '%s\n' "$*" >&2; }

if printf '%s\n' "$text" | grep -qEI "$private_re"; then
  note "public-surface ERROR: private/local marker found in $label"
  fail=1
fi
if printf '%s\n' "$text" | grep -qEi "$profile_count_re"; then
  note "public-surface ERROR: fixed profile count found in $label"
  fail=1
fi

local_denylist="$ROOT/.private-sanitize.txt"
local_handles=()
if [ -f "$local_denylist" ]; then
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    if printf '%s\n' "$text" | grep -Fwq -- "$name"; then
      note "public-surface ERROR: local example or private marker found in $label"
      fail=1
    fi
    case "$name" in
      *[!A-Za-z0-9_-]*) continue ;;
    esac
    local_handles+=("@$name")
  done < "$local_denylist"
fi
handle_re=''
if [ "${#local_handles[@]}" -gt 0 ]; then
  handle_re="$(printf '%s\n' "${local_handles[@]}" | paste -sd'|' -)"
fi
if [ -n "$handle_re" ] && printf '%s\n' "$text" | grep -qEi -- "($handle_re)([.:]|[^A-Za-z0-9_-]|$)"; then
  note "public-surface ERROR: local profile handle found in $label"
  fail=1
fi

exit "$fail"
