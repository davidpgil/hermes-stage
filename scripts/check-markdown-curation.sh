#!/usr/bin/env bash
# Markdown curation gate: project docs stay bounded and readable.
# Usage: scripts/check-markdown-curation.sh [file ...]
# With no arguments, checks every tracked markdown file.
set -euo pipefail

fail=0
note() { printf '%s\n' "$*" >&2; }

max_line=1000
max_bytes_default=49152    # 48 KiB
max_bytes_readme=20480     # 20 KiB
max_bytes_changelog=262144 # 256 KiB

check_file() {
  local path="$1"
  [ -f "$path" ] || return 0
  local size limit
  size="$(wc -c < "$path")"
  limit="$max_bytes_default"
  case "$path" in
    README.md) limit="$max_bytes_readme" ;;
    CHANGELOG.md) limit="$max_bytes_changelog" ;;
  esac
  if [ "$size" -gt "$limit" ]; then
    note "markdown curation ERROR: $path is $size bytes (limit $limit); trim or split it"
    fail=1
  fi
  local long
  long="$(awk -v max="$max_line" 'length($0) > max { printf "%d:%d\n", NR, length($0); exit }' "$path")"
  if [ -n "$long" ]; then
    note "markdown curation ERROR: $path has a line longer than $max_line chars at $long; wrap it"
    fail=1
  fi
}

if [ "$#" -eq 0 ]; then
  mapfile -d '' files < <(git ls-files -z -- '*.md')
else
  files=("$@")
fi

for path in "${files[@]}"; do
  check_file "$path"
done

if [ "$fail" -ne 0 ]; then
  note 'markdown curation: fix the files instead of bypassing with --no-verify.'
  exit 1
fi
